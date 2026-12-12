import { SYMBOLS } from '../public/js/domain/market.mjs';
import { nextDue } from './due.mjs';
import { dispatch } from './delivery.mjs';
import { manageUrl, nyDate, reserve, send } from './shared.mjs';
import { landing, page, planPage } from './pages.mjs';

const token = () => crypto.randomUUID().replaceAll('-', '');
const validKey = key => /^[0-9a-f]{32}$/.test(key);
const expired = () => page('<p>链接已失效，请从网站重新订阅。<br>Link expired. Please subscribe again.</p>');
const ok = () => new Response('OK');
const reject = status => new Response(null, { status });

function validPlan(symbols, day) {
  return Number.isInteger(day) && day >= 1 && day <= 31 && Array.isArray(symbols)
    && symbols.length > 0 && new Set(symbols).size === symbols.length && symbols.every(s => SYMBOLS.includes(s));
}

async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))).join('.');
}

async function subscribe(req, env, now) {
  const { channel, email, symbols, buyDay, lang } = await req.json() ?? {};
  if (channel === 'email' && typeof email !== 'string') return reject(400);
  if (!['email','telegram'].includes(channel) || !['zh','en'].includes(lang) || !validPlan(symbols, buyDay)) return reject(400);
  if (channel === 'telegram' && (!env.BOT_NAME || !env.BOT_TOKEN || !env.WEBHOOK_SECRET)) return reject(503);
  if (channel === 'email' && (!env.BREVO_KEY || !env.FROM_EMAIL)) return reject(503);
  const target = channel === 'email' ? email.trim().toLowerCase() : null;
  if (target !== null && (target.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(target))) return reject(400);
  const ip = await digest(req.headers.get('CF-Connecting-IP') || 'local');
  if (!await reserve(env, 'ip:' + ip, 12, now, 3600000)) return reject(429);
  if (target && (!await reserve(env, 'address:' + await digest(target), 3, now)
    || !await reserve(env, 'verify', 100, now))) return reject(429);

  const key = token();
  await env.DB.prepare('INSERT INTO pending VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(key, channel, target, JSON.stringify(symbols), buyDay, lang, now + 1800000).run();
  if (!target) return Response.json({ ok: true, url: 'https://t.me/' + env.BOT_NAME + '?start=' + key });
  const en = lang === 'en';
  const link = env.API_URL + '/confirm#' + key;
  await send(env, channel, target, en ? 'Confirm your DCA reminder' : '确认 DCA 定投提醒',
    (en ? 'Review and confirm within 30 minutes. Ignore this email if you did not request it.'
      : '请在 30 分钟内查看并确认订阅。若非本人操作，请忽略此邮件。') + '\n' + link, now);
  return Response.json({ ok: true });
}

// Consume the challenge and rotate the management key in a single D1 transaction.
async function activate(env, challenge, target, now) {
  const key = token();
  const due = nextDue(challenge.buyDay, nyDate(now));
  const [result] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due)
      SELECT ?,channel,?,symbols,buyDay,lang,? FROM pending WHERE token=? AND expires>?
      ON CONFLICT(channel,target) DO UPDATE SET token=excluded.token,symbols=excluded.symbols,
      buyDay=excluded.buyDay,lang=excluded.lang,due=excluded.due,paused=0 RETURNING *`)
      .bind(key, target, due, challenge.token, now),
    env.DB.prepare('DELETE FROM pending WHERE token=? OR (channel=? AND target=?)')
      .bind(challenge.token, challenge.channel, target)
  ]);
  return result.results[0];
}

async function telegram(req, env, now) {
  if (!env.WEBHOOK_SECRET || req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) return reject(403);
  const { message, update_id } = await req.json() ?? {};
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
  const form = new URLSearchParams(await req.text());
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
    const symbols = form.getAll('symbols');
    const day = Number(form.get('buyDay'));
    if (!validPlan(symbols, day)) return page('<p>请返回选择标的和日期 / Go back and select symbols and day.</p>');
    await env.DB.prepare('UPDATE plans SET symbols=?,buyDay=?,due=? WHERE token=?')
      .bind(JSON.stringify(symbols), day, nextDue(day, nyDate(now)), key).run();
  } else if (action === 'pause' || action === 'resume') {
    await env.DB.prepare('UPDATE plans SET paused=?,due=? WHERE token=?')
      .bind(Number(action === 'pause'), nextDue(plan.buyDay, nyDate(now)), key).run();
  } else return reject(400);
  const updated = await env.DB.prepare('SELECT * FROM plans WHERE token=?').bind(key).first();
  return updated ? planPage(updated, false, true) : expired();
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && Number(req.headers.get('Content-Length')) > 65536) return reject(413);
    const origin = new URL(env.SITE_URL).origin;
    const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' };
    try {
      const now = Date.now();
      if (path === '/subscribe') {
        if (req.headers.get('Origin') !== origin) return reject(403);
        if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
        if (req.method !== 'POST' || !req.headers.get('Content-Type')?.startsWith('application/json')) return reject(400);
        const response = await subscribe(req, env, now);
        return new Response(response.body, { status: response.status, headers: { ...cors, 'Content-Type': 'application/json' } });
      }
      if (path === '/telegram' && req.method === 'POST') return await telegram(req, env, now);
      if (path === '/confirm' || path === '/manage') {
        if (req.method === 'GET') return landing();
        if (req.method === 'POST') return await account(req, env, path === '/confirm', now);
      }
      return reject(404);
    } catch (error) {
      return new Response(null, { status: error instanceof SyntaxError ? 400 : 503, headers: cors });
    }
  },
  async scheduled(event, env) {
    const now = event.scheduledTime;
    await dispatch(env, now);
    if (new Date(now).getUTCMinutes() === 0) {
      await env.DB.batch(['pending','limits_daily'].map(table =>
        env.DB.prepare('DELETE FROM ' + table + ' WHERE expires<=?').bind(now)));
    }
  }
};
