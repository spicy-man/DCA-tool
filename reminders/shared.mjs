import { deliveryEvent } from './history.mjs';
import { sendEmail } from './smtp.mjs';
export { nyDate } from '../public/js/domain/trading-calendar.mjs';
export const manageUrl = (env, token) => env.API_URL + '/manage#' + token;

export async function reserve(env, name, max, now, period = 86400000) {
  const window = Math.floor(now / period);
  const bucket = name + ':' + window;
  const result = await env.DB.prepare(`
    INSERT INTO limits_daily VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET used = used + 1 WHERE used < ?
    RETURNING used
  `).bind(bucket, (window + 1) * period, max).first();
  if (name === 'mail' && result?.used === 250) console.warn('DCA daily email budget: 250 of 290 used');
  return Boolean(result);
}

export async function send(env, channel, target, subject, text, now, event) {
  if (channel === 'email') {
    let reason = 'database';
    try {
      const allowed = await reserve(env, 'mail', 290, now);
      reason = allowed ? 'smtp' : 'quota';
      if (!allowed) throw Error('Mail quota reached');
      await sendEmail(env, target, subject, text);
    } catch (error) {
      const detail = error.smtpStage ? error.smtpStage + ' ' + error.smtpCode : reason;
      await deliveryEvent(env, now, target, event, 'failed', detail);
      throw error;
    }
    await deliveryEvent(env, now, target, event, 'accepted');
    return;
  }
  const response = await fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/sendMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: target, text: subject + '\n\n' + text, link_preview_options: { is_disabled: true } }),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) await response.body?.cancel();
  if (!response.ok || !(await response.json()).ok) throw Error('Delivery failed');
}
