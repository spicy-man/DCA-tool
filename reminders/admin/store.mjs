import { digest } from '../history.mjs';
import { nextDue } from '../due.mjs';
import { nyDate } from '../../public/js/domain/trading-calendar.mjs';
import { initialCheck } from '../strategy-delivery.mjs';
import { validMailbox } from '../smtp.mjs';
import { planDetails, planTitle } from '../../public/js/domain/reminder-plan.mjs';

const DAY = 86400000;
const mailOnly = "(channel='email' OR channel GLOB 'email:*')";
const mask = email => email.slice(0,1) + '***@' + email.split('@')[1];
const dayBucket = now => Math.floor(now / DAY);
const query = async (db, sql, ...params) => (await db.prepare(sql).bind(...params).all()).results;
const reject = () => { throw new RangeError('Invalid request'); };

export async function overview(db, now) {
  const counts = await db.prepare(`SELECT count(DISTINCT target) AS people, count(*) AS plans,
    count(*) FILTER(WHERE paused=0) AS active, count(*) FILTER(WHERE paused=1) AS paused,
    count(*) FILTER(WHERE channel='email:portfolio') AS portfolio,
    count(*) FILTER(WHERE channel GLOB 'email:*' AND channel!='email:portfolio') AS single,
    count(*) FILTER(WHERE channel='email') AS calendar FROM plans WHERE ${mailOnly}`).first();
  const volumes = await db.prepare(`SELECT
    coalesce((SELECT used FROM limits_daily WHERE bucket=?),0) AS used,
    (SELECT count(*) FROM confirmations) AS queued,
    (SELECT count(*) FROM confirmations WHERE attempts>0) AS processing,
    (SELECT count(*) FROM plans WHERE ${mailOnly} AND paused=0 AND retryAt>?) AS cooling,
    (SELECT count(*) FROM reminder_events WHERE at>=? AND state='failed') AS failed,
    (SELECT at FROM reminder_health WHERE name='started') AS started,
    (SELECT at FROM reminder_health WHERE name='finished') AS finished`)
    .bind('mail:' + dayBucket(now), now, dayBucket(now)*DAY).first();
  const events = await query(db, 'SELECT at,scope,kind,state,detail,attempt FROM reminder_events WHERE at>=? ORDER BY at DESC,id DESC LIMIT 30', now-30*DAY);
  return { ...counts, ...volumes, events, remaining: Math.max(0,290-volumes.used) };
}

const PHASE_LIMIT = 232;
const revealId = row => digest(row.token);
async function readable(db, limit = -1) {
  return query(db, `SELECT p.channel,p.token,p.target,p.paused,p.buyDay,p.symbols,p.due,p.lastSent,p.retryAt,
    EXISTS(SELECT 1 FROM confirmations c WHERE c.token=p.token) AS queued
    FROM plans p WHERE ${mailOnly.replaceAll('channel','p.channel')} ORDER BY p.due,p.target,p.channel,p.token LIMIT ?`, limit);
}

function safeTitle(row) {
  if (row.channel === 'email') return '日期提醒';
  try { return planTitle(JSON.parse(row.symbols), false); } catch { return '未知方案'; }
}

function phase(row, today, now) {
  if (row.paused) return 'paused';
  if (row.queued) return 'queued';
  if (row.due > today) return 'expected';
  if (row.retryAt > now) return 'retry';
  return row.channel === 'email' ? 'task' : 'waiting';
}

export async function dashboard(db, now) {
  const today = nyDate(now), last = nyDate(now + 30 * DAY);
  const found = await readable(db, 1001), rows = found.slice(0, 1000);
  const subscribers = await Promise.all(rows.map(async row => ({
    id: await revealId(row), account: mask(row.target), scope: row.channel, paused: !!row.paused,
    phase: phase(row, today, now), due: row.due, last: row.lastSent, retry: row.retryAt, title: safeTitle(row)
  })));
  const grouped = await query(db, `SELECT CASE WHEN due<? THEN ? ELSE due END AS day, channel='email' AS dated, count(*) AS n FROM plans
    WHERE ${mailOnly} AND paused=0 AND due<=? GROUP BY day, dated ORDER BY day`, today, today, last);
  const days = new Map();
  for (const row of grouped) {
    const day = days.get(row.day) || { date: row.day, expected: 0, waiting: 0, task: 0 };
    day[row.day > today ? 'expected' : row.dated ? 'task' : 'waiting'] += row.n;
    days.set(row.day, day);
  }
  const overdue = (await db.prepare(`SELECT count(*) AS n FROM plans WHERE ${mailOnly} AND paused=0 AND due<?`).bind(today).first()).n;
  const calendar = [...days.values()].map(day => ({ ...day, total: day.expected + day.waiting + day.task,
    warn: day.expected + day.waiting + day.task > PHASE_LIMIT }));
  const trendRows = await query(db, `SELECT at, state FROM reminder_events
    WHERE at>=? AND kind!='admin' AND state IN ('accepted','failed') ORDER BY at`, now - 14 * DAY);
  const trendMap = new Map();
  for (const row of trendRows) {
    const day = nyDate(row.at), key = day + ':' + row.state;
    const item = trendMap.get(key) || { day, state: row.state, n: 0 };
    item.n++;
    trendMap.set(key, item);
  }
  const trend = [...trendMap.values()];
  const mail = await query(db, `SELECT at,scope,kind,state,detail,attempt FROM reminder_events
    WHERE at>=? AND kind!='admin' ORDER BY at DESC,id DESC LIMIT 100`, now - 30 * DAY);
  const audit = await query(db, `SELECT at,scope,kind,state,detail,attempt FROM reminder_events
    WHERE at>=? AND kind='admin' ORDER BY at DESC,id DESC LIMIT 100`, now - 30 * DAY);
  return { today, subscribers, truncated: found.length > 1000, calendar, overdue, limit: PHASE_LIMIT, trend, mail, audit };
}

export async function reveal(db, id) {
  if (typeof id !== 'string' || id.length > 128) reject();
  for (const row of await query(db, `SELECT token,target FROM plans WHERE ${mailOnly}`)) if (await revealId(row) === id) return { email: row.target };
  return reject();
}

function address(value) {
  if (typeof value !== 'string' || !validMailbox(value.trim())) reject();
  return value.trim().toLowerCase();
}

const ref = row => digest(JSON.stringify([row.token,row.paused,row.buyDay,row.symbols]));
const addressKey = (recipient, now) => 'address:' + recipient + ':' + dayBucket(now);

export async function lookup(db, value, now) {
  const email = address(value);
  const recipient = await digest(email);
  const rows = await query(db, `SELECT channel,token,paused,buyDay,symbols,due,lastSent,retryAt
    FROM plans WHERE target=? AND ${mailOnly} ORDER BY channel`, email);
  const plans = await Promise.all(rows.map(async row => {
    const data = JSON.parse(row.symbols);
    const job = await db.prepare('SELECT attempts,retryAt FROM confirmations WHERE token=?').bind(row.token).first();
    const strategy = row.channel !== 'email';
    return {
      id: await ref(row), scope:row.channel, paused:!!row.paused, due:row.due, last:row.lastSent, retry:row.retryAt,
      title: strategy ? planTitle(data,false) : '日期提醒',
      settings: strategy ? planDetails(data,false) : '每月 ' + row.buyDay + ' 日',
      items: strategy ? data.items.map(i => ({symbol:i.symbol,weight:i.weight,fear:i.fearCount})) : data.map(symbol=>({symbol})),
      confirmation: job || null
    };
  }));
  const quota = await db.prepare('SELECT used FROM limits_daily WHERE bucket=?').bind(addressKey(recipient,now)).first();
  const events = await query(db, `SELECT at,scope,kind,state,detail,attempt FROM reminder_events
    WHERE recipient=? AND at>=? ORDER BY at DESC,id DESC LIMIT 100`, recipient, now-30*DAY);
  const pending = await query(db, 'SELECT channel,expires FROM pending WHERE target=? AND expires>?',email,now);
  return {account:mask(email),plans,events,used:quota?.used || 0,pending};
}

// Only one exact address and one current plan can be targeted. The browser never receives the bearer key.
export async function change(db, input, now) {
  const {action,id} = input;
  if (action === 'retry_all') {
    const guard = `NOT EXISTS(SELECT 1 FROM reminder_events WHERE kind='admin' AND detail='retry_all' AND state='applied' AND at>?)`;
    const [confirmRes, planRes] = await db.batch([
      db.prepare(`UPDATE confirmations SET retryAt=0,attempts=0 WHERE attempts>0 AND ${guard}`).bind(now - 60000),
      db.prepare(`UPDATE plans SET retryAt=0 WHERE ${mailOnly} AND paused=0 AND retryAt>? AND ${guard}`).bind(now, now - 60000)
    ]);
    const changed = confirmRes.meta.changes + planRes.meta.changes;
    if (changed > 0) {
      await db.prepare(`INSERT INTO reminder_events(at,recipient,scope,kind,state,detail,attempt)
        VALUES (?,'all','email','admin','applied','retry_all',?)`).bind(now, changed).run();
    }
    return changed > 0;
  }
  const email = address(input.email);
  const recipient = await digest(email);
  let stmt, scope = 'email';
  if (action === 'reset') {
    stmt = db.prepare('DELETE FROM limits_daily WHERE bucket=?').bind(addressKey(recipient,now));
  } else {
    const rows = await query(db, `SELECT token,channel,paused,buyDay,symbols FROM plans WHERE target=? AND ${mailOnly}`, email);
    let row;
    for (const item of rows) if (await ref(item) === id) row = item;
    if (!row) reject();
    scope = row.channel;
    const match = 'token=? AND target=? AND channel=? AND paused=? AND symbols=? AND buyDay=?';
    const params = [row.token,email,scope,row.paused,row.symbols,row.buyDay];
    if (action === 'resend') {
      stmt = db.prepare(`INSERT INTO confirmations(token) SELECT token FROM plans WHERE ${match}
        AND NOT EXISTS(SELECT 1 FROM reminder_events WHERE recipient=? AND scope=? AND kind='admin'
          AND detail='resend' AND state='applied' AND at>?)
        ON CONFLICT(token) DO UPDATE SET retryAt=0,attempts=0 WHERE attempts>0`).bind(...params,recipient,scope,now-60000);
    } else if (action === 'retry') {
      stmt = db.prepare(`UPDATE plans SET retryAt=0 WHERE ${match} AND retryAt>?`).bind(...params,now);
    } else if (action === 'delete') {
      stmt = db.prepare('DELETE FROM plans WHERE '+match).bind(...params);
    } else if ((action==='pause' && !row.paused) || (action==='resume' && row.paused)) {
      const today = nyDate(now);
      const due = scope === 'email' ? nextDue(row.buyDay,today) : initialCheck(JSON.parse(row.symbols),today);
      stmt = db.prepare('UPDATE plans SET paused=?,due=? WHERE '+match).bind(Number(action==='pause'),due,...params);
    } else reject();
  }
  const [result] = await db.batch([stmt, db.prepare(`INSERT INTO reminder_events(at,recipient,scope,kind,state,detail,attempt)
    SELECT ?,?,?,'admin','applied',?,1 WHERE changes()=1`).bind(now,recipient,scope,action)]);
  return result.meta.changes > 0;
}
