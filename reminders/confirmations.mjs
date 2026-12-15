import { mail, summary } from './mail.mjs';
import { manageUrl, send } from './shared.mjs';
import { confirmationDetail } from './strategy-delivery.mjs';

async function receipt(env, row, now) {
  const en = row.lang === 'en';
  const subject = en ? 'DCA subscription confirmed' : 'DCA 订阅成功';
  const manage = manageUrl(env, row.token);
  const plan = JSON.parse(row.symbols);
  let detail, footer;
  if (row.channel === 'email') {
    detail = { title: plan.join(', '), note: en ? 'Day ' + row.buyDay : '每月 ' + row.buyDay + ' 日' };
    footer = en ? 'Your calendar reminder has been saved.' : '每月日期提醒已保存。';
  } else {
    try {
      detail = await confirmationDetail(env, plan, en, now);
      footer = en ? 'Subscription confirmed. This snapshot is not a new trading signal. No order has been placed.'
        : '订阅已确认。以上是最近收盘时的方案预览，下一笔计划为暂估。本邮件仅确认订阅，未执行交易。';
    } catch {
      detail = summary(plan, en);
      footer = en ? 'Subscription confirmed. Market data is unavailable. Only your settings are shown.'
        : '订阅已确认。行情暂不可用，以上仅显示订阅参数。';
    }
  }
  return { subject, body: mail(en, subject, detail, { manage, footer }) };
}

const BACKOFF_MIN = [5, 15, 60, 180, 360, 720];

// Verification and Cron can race. Claim only the current key, independently of signal receipts.
export async function deliverConfirmations(env, now, key = null) {
  const lease = now + BACKOFF_MIN[0] * 60000;
  const { results } = await env.DB.prepare(`UPDATE confirmations SET retryAt=?,attempts=attempts+1
    WHERE token IN (SELECT token FROM confirmations WHERE retryAt<=? AND (? IS NULL OR token=?)
    ORDER BY retryAt LIMIT 2) RETURNING token,attempts`).bind(lease, now, key, key).all();
  await Promise.all(results.map(async ({token, attempts}) => {
    const row = await env.DB.prepare('SELECT * FROM plans WHERE token=?').bind(token).first();
    if (row) {
      try {
        const { subject, body } = await receipt(env, row, now);
        const current = await env.DB.prepare('SELECT 1 FROM plans WHERE token=?').bind(token).first();
        if (current) await send(env, 'email', row.target, subject, body, now, {scope: row.channel, kind:'confirmation', attempt: attempts});
      } catch {
        console.warn('Confirmation delivery failed', attempts);
        if (attempts <= BACKOFF_MIN.length) {
          const nextRetry = now + BACKOFF_MIN[attempts - 1] * 60000;
          if (nextRetry !== lease) {
            await env.DB.prepare('UPDATE confirmations SET retryAt=? WHERE token=? AND retryAt=?')
              .bind(nextRetry, token, lease).run();
          }
          return;
        }
      }
    }
    await env.DB.prepare('DELETE FROM confirmations WHERE token=? AND retryAt=?').bind(token, lease).run();
  }));
}
