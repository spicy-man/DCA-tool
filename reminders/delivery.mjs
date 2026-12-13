import { dispatchStrategies } from './strategy-delivery.mjs';
import { mail } from './mail.mjs';
import { nextDue } from './due.mjs';
import { send, nyDate, manageUrl } from './shared.mjs';

const nyHour = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', hour: 'numeric'
});

export async function dispatch(env, now = Date.now()) {
  await dispatchStrategies(env, now).catch(() => console.warn('Strategy feed unavailable'));
  if (Number(nyHour.format(now)) < 8) return;
  const today = nyDate(now);
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  // One atomic claim. Failed or interrupted sends become eligible again after the lease.
  const lease = now + 30 * 60_000;
  const { results } = await env.DB.prepare(`
    UPDATE plans SET retryAt = ? WHERE token IN (
      SELECT token FROM (SELECT token FROM plans WHERE channel='email' AND paused=0 AND due<=? AND retryAt<=?
        ORDER BY retryAt, due LIMIT 4)
      UNION ALL
      SELECT token FROM (SELECT token FROM plans WHERE channel='telegram' AND paused=0 AND due<=? AND retryAt<=?
        ORDER BY retryAt, due LIMIT 4)
    ) RETURNING *
  `).bind(lease, today, now, today, now).all();

  await Promise.all(results.map(async plan => {
    if (plan.lastSent !== today) {
      const symbols = JSON.parse(plan.symbols).join(', ');
      const manage = manageUrl(env, plan.token);
      const en = plan.lang === 'en';
      const subject = en ? 'DCA monthly reminder' : 'DCA 每月定投提醒';
      const text = en
        ? `${symbols} · Due ${plan.due} (New York)\n${env.SITE_URL}\n\nManage or unsubscribe\n${manage}`
        : `${symbols} · 定投到期日 ${plan.due}（纽约时间）\n${env.SITE_URL}\n\n管理或取消订阅\n${manage}`;
      try {
        const body = plan.channel === 'email' ? mail(en, subject, { title: symbols,
          note: (en ? 'Due ' : '计划日期 ') + plan.due + (en ? ' (New York)' : '（纽约时间）') },
          { manage, footer: en ? 'Calendar reminder only. No order has been placed.' : '仅提醒计划到期，未执行交易。' }) : text;
        await send(env, plan.channel, plan.target, subject, body, now, {scope: plan.channel, kind:'calendar'});
      } catch {
        console.warn('DCA reminder delivery failed, retry scheduled', plan.channel);
        return;
      }
    }
    await env.DB.prepare(`
      UPDATE plans SET lastSent = ?, due = CASE WHEN buyDay = ? THEN ? ELSE due END, retryAt = 0
      WHERE channel = ? AND target = ? AND retryAt = ?
    `).bind(today, plan.buyDay, nextDue(plan.buyDay, tomorrow), plan.channel, plan.target, lease).run();
  }));
}
