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

const brevoCodes = new Set([
  'unauthorized', 'permission_denied', 'not_enough_credits', 'invalid_parameter',
  'missing_parameter', 'invalid_request', 'bad_request', 'method_not_allowed',
  'out_of_range', 'duplicate_parameter', 'too_many_requests', 'internal_error',
  'account_not_activated', 'access_denied', 'not_acceptable', 'forbidden'
]);
const brevoReasons = [
  [/activat|suspend|validat.*account|account.*validat|account.*review/i, 'activation'],
  [/\bip\b|ip address|whitelist/i, 'ip'],
  [/sender|domain|dkim|dmarc|from email/i, 'sender'],
  [/key|credential/i, 'key'],
  [/permission|scope|access denied/i, 'permission'],
  [/credit|quota|balance/i, 'credit'],
  [/parameter|attribute|field|format/i, 'parameter']
];

async function sendEmail(env, target, subject, text) {
  let response;
  try {
    response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-key': env.BREVO_KEY },
      body: JSON.stringify({ sender: { name: 'DCA', email: env.FROM_EMAIL }, to: [{ email: target }], subject, textContent: text }),
      signal: AbortSignal.timeout(8000)
    });
    if (!response) throw Error('Missing response');
  } catch (error) {
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    console.warn('Brevo delivery failed', 0, 'unknown', timeout ? 'timeout' : 'network');
    throw Error('Delivery failed');
  }
  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const detail = await response.json().catch(() => null);
  const code = brevoCodes.has(detail?.code) ? detail.code : 'unknown';
  const message = typeof detail?.message === 'string' ? detail.message : '';
  const reason = brevoReasons.find(([pattern]) => pattern.test(message))?.[1] ?? 'unknown';
  console.warn('Brevo delivery failed', response.status, code, reason);
  throw Error('Delivery failed');
}

export async function send(env, channel, target, subject, text, now) {
  if (channel === 'email') {
    if (!await reserve(env, 'mail', 290, now)) throw Error('Mail quota reached');
    return sendEmail(env, target, subject, text);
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
