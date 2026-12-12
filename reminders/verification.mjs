// A public challenge id binds the code to one request. The database stores only
// a salted digest, namespaced so the legacy /confirm route cannot redeem it.
export async function codeKey(id, code) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id + ':' + code));
  return 'otp:' + id + ':' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

export function newCode() {
  const random = new Uint32Array(1);
  do crypto.getRandomValues(random); while (random[0] >= 4294000000);
  return String(random[0] % 1000000).padStart(6, '0');
}

export async function checkCode(env, id, code, now) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
      typeof code !== 'string' || !/^[0-9]{6}$/.test(code)) return { status: 400 };
  const pending = await env.DB.prepare("SELECT * FROM pending WHERE (channel='email' OR channel GLOB 'email:*') AND token GLOB ? AND expires>?")
    .bind('otp:' + id + ':*', now).first();
  if (!pending) return { status: 410 };
  // Count before comparing, atomically, for the entire challenge lifetime.
  const attempt = await env.DB.prepare(`
    INSERT INTO limits_daily VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET used=used+1 WHERE used<5 RETURNING used
  `).bind('otp:' + id, pending.expires).first();
  if (!attempt) return { status: 429 };
  if (pending.token !== await codeKey(id, code)) return { status: attempt.used === 5 ? 429 : 422 };
  return { pending };
}
