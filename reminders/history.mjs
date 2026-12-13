// Same representation as the existing per-address throttle.
export async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).join('.');
}

export async function deliveryEvent(env, now, target, event, state, detail = '') {
  try {
    const {scope, kind, attempt = 1} = event;
    const entry = env.DB.prepare(`INSERT INTO reminder_events(at,recipient,scope,kind,state,detail,attempt)
      VALUES (?,?,?,?,?,?,?)`).bind(now, await digest(target), scope, kind, state, detail, attempt);
    if (env.eventBatch) env.eventBatch.push(entry);
    else await entry.run();
  } catch {
    // A telemetry error after SMTP acceptance must never trigger another send.
    console.warn('Reminder event unavailable');
  }
}

export async function heartbeat(env, name, now) {
  try {
    await env.DB.prepare(`INSERT INTO reminder_health(name,at) VALUES (?,?)
      ON CONFLICT(name) DO UPDATE SET at=max(at,excluded.at)`).bind(name, now).run();
  } catch { console.warn('Reminder heartbeat unavailable'); }
}
