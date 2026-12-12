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

export async function send(env, channel, target, subject, text, now) {
  const email = channel === 'email';
  if (email && !await reserve(env, 'mail', 290, now)) throw Error('Mail quota reached');
  const response = await fetch(email ? 'https://api.brevo.com/v3/smtp/email'
    : 'https://api.telegram.org/bot' + env.BOT_TOKEN + '/sendMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(email && { 'api-key': env.BREVO_KEY }) },
    body: JSON.stringify(email
      ? { sender: { name: 'DCA', email: env.FROM_EMAIL }, to: [{ email: target }], subject, textContent: text }
      : { chat_id: target, text: subject + '\n\n' + text, link_preview_options: { is_disabled: true } }),
    signal: AbortSignal.timeout(8000)
  });
  if (email || !response.ok) await response.body?.cancel();
  if (!response.ok || (!email && !(await response.json()).ok)) throw Error('Delivery failed');
}
