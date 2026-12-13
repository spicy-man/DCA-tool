const encoder = new TextEncoder();
const base64 = value => btoa(String.fromCharCode(...encoder.encode(value)));

export function validMailbox(value) {
  if (typeof value !== 'string' || value.length > 254) return false;
  const [local, domain, extra] = value.split('@');
  return extra === undefined && local.length <= 64 && /^[a-zA-Z0-9_+%.'-]+$/.test(local)
    && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..')
    && !!domain && domain.includes('.') && domain.split('.').every(label =>
      /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}

function message(from, to, subject, content) {
  const boundary = 'dca-' + crypto.randomUUID();
  const part = (type, text) => ['Content-Type: text/' + type + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    base64(text.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g).join('\r\n')];
  const mime = typeof content === 'string' ? part('plain', content) : [
    'Content-Type: multipart/alternative; boundary="' + boundary + '"', '',
    '--' + boundary, ...part('plain', content.text),
    '--' + boundary, ...part('html', content.html), '--' + boundary + '--'
  ];
  return [
    'From: DCA <' + from + '>', 'To: <' + to + '>',
    'Date: ' + new Date().toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + crypto.randomUUID() + '@163.com>',
    'Subject: =?UTF-8?B?' + base64(subject) + '?=',
    'MIME-Version: 1.0', ...mime, '.'
  ].join('\r\n');
}

async function conversation(socket, env, target, subject, text, state) {
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  let buffer = '';
  async function step(stage, expected, command) {
    state.stage = stage;
    if (command) await writer.write(encoder.encode(command + '\r\n'));
    for (let lines = 0; lines < 64; lines++) {
      while (!buffer.includes('\r\n')) {
        const { done, value } = await reader.read();
        if (done) throw Error('SMTP EOF');
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 16384) throw Error('SMTP reply too large');
      }
      const end = buffer.indexOf('\r\n');
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const match = /^(\d{3})([ -]|$)/.exec(line);
      if (!match || Number(match[1]) !== expected) {
        state.code = match ? Number(match[1]) : 0;
        throw Error('SMTP rejected');
      }
      if (match[2] !== '-') return;
    }
    throw Error('SMTP reply too long');
  }

  await step('greeting', 220);
  await step('hello', 250, 'EHLO ' + new URL(env.API_URL).hostname);
  await step('auth', 334, 'AUTH LOGIN');
  await step('auth', 334, base64(env.FROM_EMAIL));
  await step('auth', 235, base64(env.SMTP_AUTH_CODE));
  await step('sender', 250, 'MAIL FROM:<' + env.FROM_EMAIL + '>');
  await step('recipient', 250, 'RCPT TO:<' + target + '>');
  await step('data', 354, 'DATA');
  await step('accept', 250, message(env.FROM_EMAIL, target, subject, text));
  // The final 250 commits delivery. A broken QUIT must not cause a retry.
  writer.write(encoder.encode('QUIT\r\n')).catch(() => {});
}

export async function sendEmail(env, target, subject, text) {
  if (!env.SMTP_AUTH_CODE || !validMailbox(env.FROM_EMAIL) || !validMailbox(target)) throw Error('Invalid mail settings');
  const state = { stage: 'connect', code: 0 };
  let socket, timer;
  try {
    const connect = env.connectSMTP ?? (await import('cloudflare:sockets')).connect;
    socket = connect({ hostname: 'smtp.163.com', port: 465 }, { secureTransport: 'on' });
    socket.closed.catch(() => {});
    const session = conversation(socket, env, target, subject, text, state);
    session.catch(() => {});
    await Promise.race([
      session,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('timeout')), 15000);
      })
    ]);
  } catch (error) {
    console.warn('SMTP delivery failed', state.stage, state.code, error?.message === 'timeout' ? 'timeout' : 'failure');
    throw Object.assign(Error('Delivery failed'), { smtpStage: state.stage, smtpCode: state.code });
  } finally {
    clearTimeout(timer);
    socket?.close().catch(() => {});
  }
}
