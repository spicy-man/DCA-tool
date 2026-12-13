import { digest, heartbeat } from './history.mjs';
import { reminderPlan } from '../public/js/domain/reminder-plan.mjs';
import { deliverConfirmations } from './confirmations.mjs';
import { initialCheck } from './strategy-delivery.mjs';
import { mail, summary } from './mail.mjs';
import { validMailbox } from './smtp.mjs';
import { SYMBOLS } from '../public/js/domain/market.mjs';
import { nextDue } from './due.mjs';
import { dispatch } from './delivery.mjs';
import { manageUrl, nyDate, reserve, send } from './shared.mjs';
import { checkCode, codeKey, newCode } from './verification.mjs';
import { landing, page, planPage, reminderPage } from './pages.mjs';

const token = () => crypto.randomUUID().replaceAll('-', '');
const validKey = key => /^[0-9a-f]{32}$/.test(key);
const expired = () => page('<p>链接已失效，请从网站重新订阅。<br>Link expired. Please subscribe again.</p>');
const ok = () => new Response('OK');
const reject = status => new Response(null, { status });
const MAX_BODY = 65536;

async function readBody(req, limit = MAX_BODY) {
  const length = Number(req.headers.get('Content-Length'));
  if (length > limit) throw Object.assign(Error('Payload too large'), { status: 413 });
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw Object.assign(Error('Payload too large'), { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}
const readJson = async req => JSON.parse(await readBody(req)) ?? {};

function validPlan(symbols, day) {
  return Number.isInteger(day) && day >= 1 && day <= 31 && Array.isArray(symbols)
    && symbols.length > 0 && new Set(symbols).size === symbols.length && symbols.every(s => SYMBOLS.includes(s));
}

async function subscribe(req, env, now) {
  const data = await readJson(req);
  const { channel, email, lang } = data;
  const plan = reminderPlan(data.plan);
  if (data.plan !== undefined && (!plan || channel !== 'email')) return reject(400);
  const symbols = plan ? plan.items.map(i => i.symbol) : data.symbols;
  const buyDay = plan ? plan.buyDay : data.buyDay;
  const scope = plan ? 'email:' + (plan.kind === 'single' ? symbols[0] : 'portfolio') : channel;
  if (channel === 'email' && typeof email !== 'string') return reject(400);
  if (!['email','telegram'].includes(channel) || !['zh','en'].includes(lang) || !validPlan(symbols, buyDay)) return reject(400);
  if (channel === 'telegram' && (!env.BOT_NAME || !env.BOT_TOKEN || !env.WEBHOOK_SECRET)) return reject(503);
  if (channel === 'email' && (!env.SMTP_AUTH_CODE || !validMailbox(env.FROM_EMAIL))) return reject(503);
  const target = channel === 'email' ? email.trim().toLowerCase() : null;
  if (target !== null && !validMailbox(target)) return reject(400);
  const ip = await digest(req.headers.get('CF-Connecting-IP') || 'local');
  if (!await reserve(env, 'ip:' + ip, 12, now, 3600000)) return reject(429);
  if (target && (!await reserve(env, 'address:' + await digest(target), 3, now)
    || !await reserve(env, 'verify', 100, now))) return reject(429);

  const id = token();
  const code = target ? newCode() : null;
  const key = target ? await codeKey(id, code) : id;
  await env.DB.prepare('INSERT INTO pending VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(key, scope, target, JSON.stringify(plan || symbols), buyDay, lang, now + 1800000).run();
  if (!target) return Response.json({ ok: true, url: 'https://t.me/' + env.BOT_NAME + '?start=' + key });
  const en = lang === 'en';
  const details = symbols.join(', ') + (en ? ' · Monthly day ' : ' · 每月 ') + buyDay + (en ? '' : ' 日');
  const subject = en ? 'DCA verification code' : 'DCA 定投提醒验证码';
  const body = mail(en, subject, plan ? summary(plan, en) : { title: details, note: en ? 'Calendar reminder' : '日期提醒' },
    { code, footer: en ? 'Enter this code within 30 minutes on the subscription page. Never share it. Ignore unsolicited requests.'
      : '请在 30 分钟内回到订阅页面输入验证码。请勿转发，若非本人操作请忽略。' });
  try {
    await send(env, channel, target, subject, body, now, {scope, kind:'verification'});
  } catch (error) {
    await env.DB.prepare('DELETE FROM pending WHERE token=?').bind(key).run();
    throw error;
  }
  return Response.json({ ok: true, id });
}

async function verify(req, env, now, ctx) {
  const { id, code } = await readJson(req);
  const { status, pending } = await checkCode(env, id, code, now);
  if (!pending) return reject(status);
  const plan = await activate(env, pending, pending.target, now);
  if (!plan) return reject(410);
  ctx?.waitUntil(deliverConfirmations(env, now, plan.token).catch(() => console.warn('Confirmation deferred')));
  return Response.json({ ok: true, url: manageUrl(env, plan.token) });
}

// Consume the challenge and rotate the management key in a single D1 transaction.
async function activate(env, challenge, target, now) {
  const key = token();
  const due = challenge.channel.startsWith('email:') ? initialCheck(JSON.parse(challenge.symbols), nyDate(now)) : nextDue(challenge.buyDay, nyDate(now));
  const [result] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due)
      SELECT ?,channel,?,symbols,buyDay,lang,? FROM pending WHERE token=? AND expires>?
      ON CONFLICT(channel,target) DO UPDATE SET token=excluded.token,symbols=excluded.symbols,
      buyDay=excluded.buyDay,lang=excluded.lang,due=excluded.due,paused=0 RETURNING *`)
      .bind(key, target, due, challenge.token, now),
    env.DB.prepare(`DELETE FROM pending WHERE (token=? OR (channel=? AND target=?))
      AND EXISTS (SELECT 1 FROM plans WHERE token=?)`)
      .bind(challenge.token, challenge.channel, target, key),
    env.DB.prepare(`INSERT INTO confirmations(token)
      SELECT token FROM plans WHERE token=? AND (channel='email' OR channel GLOB 'email:*')
      ON CONFLICT(token) DO UPDATE SET retryAt=0,attempts=0`).bind(key)
  ]);
  return result.results[0];
}

async function telegram(req, env, now) {
  if (!env.WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return reject(403);
  const { message, update_id } = await readJson(req);
  if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.chat.id)) return ok();
  const target = String(message.chat.id);
  const text = message.text || '';
  const replyToChat = async body => {
    try {
      await send(env, 'telegram', target, 'DCA', body, now);
    } catch {
      console.warn('Telegram acknowledgement failed');
    }
    return ok();
  };
  if (text === '/stop') {
    if (!Number.isSafeInteger(update_id)) return reject(400);
    const bucket = 'stop:' + update_id;
    const [removed] = await env.DB.batch([
      env.DB.prepare(`DELETE FROM plans WHERE channel='telegram' AND target=?
        AND NOT EXISTS(SELECT 1 FROM limits_daily WHERE bucket=?) RETURNING token`).bind(target, bucket),
      env.DB.prepare('INSERT OR IGNORE INTO limits_daily VALUES (?,1,?)').bind(bucket, now + 2 * 86400000)
    ]);
    return removed.results.length ? replyToChat('已取消订阅 / Unsubscribed') : ok();
  }
  let plan;
  if (text === '/manage' || text === '/start') {
    plan = await env.DB.prepare("SELECT * FROM plans WHERE channel='telegram' AND target=?").bind(target).first();
  } else if (text.startsWith('/start ') && validKey(text.slice(7))) {
    const pending = await env.DB.prepare("SELECT * FROM pending WHERE channel='telegram' AND token=? AND expires>?")
      .bind(text.slice(7), now).first();
    if (pending) plan = await activate(env, pending, target, now);
    if (!plan) return replyToChat('链接失效 / Link expired. /manage');
  } else return ok();
  const reply = plan
    ? JSON.parse(plan.symbols).join(', ') + (plan.lang === 'en' ? ' · Monthly day ' : ' · 每月 ') + plan.buyDay
      + '\n/manage · /stop\n' + manageUrl(env, plan.token)
    : '请从网站重新订阅 / Subscribe on the website\n' + env.SITE_URL;
  return replyToChat(reply);
}

async function account(req, env, confirm, now) {
  const form = new URLSearchParams(await readBody(req));
  const key = form.get('key');
  const action = form.get('action');
  if (!validKey(key)) return expired();
  if (confirm) {
    const pending = await env.DB.prepare("SELECT * FROM pending WHERE channel='email' AND token=? AND expires>?")
      .bind(key, now).first();
    if (!pending) return expired();
    if (action !== 'confirm') return planPage(pending, true);
    const plan = await activate(env, pending, pending.target, now);
    if (!plan) return expired();
    return page(`<a href="/manage#${plan.token}">已订阅，管理提醒 / Subscribed, manage plan</a>
      <script>location.replace('/manage#${plan.token}')</script>`);
  }
  const plan = await env.DB.prepare('SELECT * FROM plans WHERE token=?').bind(key).first();
  if (!plan) return expired();
  if (!action) return planPage(plan);
  if (action === 'delete') {
    await env.DB.prepare('DELETE FROM plans WHERE token=?').bind(key).run();
    return page('<p>已取消订阅 / Unsubscribed</p>');
  }
  if (action === 'save') {
    if (plan.channel.startsWith('email:')) return reject(400);
    const symbols = form.getAll('symbols');
    const day = Number(form.get('buyDay'));
    if (!validPlan(symbols, day)) return page('<p>请返回选择标的和日期 / Go back and select symbols and day.</p>');
    await env.DB.prepare('UPDATE plans SET symbols=?,buyDay=?,due=? WHERE token=?')
      .bind(JSON.stringify(symbols), day, nextDue(day, nyDate(now)), key).run();
  } else if (action === 'pause' || action === 'resume') {
    await env.DB.prepare('UPDATE plans SET paused=?,due=? WHERE token=?')
      .bind(Number(action === 'pause'), plan.channel.startsWith('email:') ? initialCheck(JSON.parse(plan.symbols), nyDate(now)) : nextDue(plan.buyDay, nyDate(now)), key).run();
  } else return reject(400);
  const updated = await env.DB.prepare('SELECT * FROM plans WHERE token=?').bind(key).first();
  return updated ? planPage(updated, false, true) : expired();
}

export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && Number(req.headers.get('Content-Length')) > 65536) return reject(413);
    const site = new URL(env.SITE_URL).origin;
    const origin = req.headers.get('Origin') === new URL(env.API_URL).origin ? new URL(env.API_URL).origin : site;
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' };
    try {
      const now = Date.now();
      if (path === '/reminders' && req.method === 'GET') return reminderPage();
      if (path === '/subscribe' || path === '/verify') {
        if (req.headers.get('Origin') !== origin) return reject(403);
        if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
        if (req.method !== 'POST' || !req.headers.get('Content-Type')?.startsWith('application/json')) return reject(400);
        const response = await (path === '/subscribe' ? subscribe(req, env, now) : verify(req, env, now, ctx));
        return new Response(response.body, { status: response.status, headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      if (path === '/telegram' && req.method === 'POST') return await telegram(req, env, now);
      if (path === '/confirm' || path === '/manage') {
        if (req.method === 'GET') return landing();
        if (req.method === 'POST') return await account(req, env, path === '/confirm', now);
      }
      return reject(404);
    } catch (error) {
      if (error?.status === 413) return new Response(null, { status: 413, headers: cors });
      return new Response(null, { status: error instanceof SyntaxError ? 400 : 503, headers: cors });
    }
  },
  async scheduled(event, env) {
    const now = event.scheduledTime;
    await heartbeat(env, 'started', now);
    // Keep the scheduled run within the D1 request budget even when all queues are full.
    const run = Object.assign(Object.create(env), {eventBatch:[]});
    try {
      await dispatch(run, now);
      await deliverConfirmations(run, now).catch(() => console.warn('Confirmation queue unavailable'));
    } finally {
      if (run.eventBatch.length) {
        try { await env.DB.batch(run.eventBatch); }
        catch { console.warn('Reminder history unavailable'); }
      }
    }
    await heartbeat(env, 'finished', now);
    if (new Date(now).getUTCMinutes() === 0) {
      await env.DB.batch(['pending','limits_daily'].map(table =>
        env.DB.prepare('DELETE FROM ' + table + ' WHERE expires<=?').bind(now)));
      try {
        await env.DB.prepare('DELETE FROM reminder_events WHERE at<?').bind(now - 30 * 86400000).run();
      } catch { console.warn('Reminder history cleanup unavailable'); }
    }
  }
};
