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
    (SELECT count(*) FROM reminder_events WHERE at>=? AND state='failed') AS failed,
    (SELECT at FROM reminder_health WHERE name='started') AS started,
    (SELECT at FROM reminder_health WHERE name='finished') AS finished`)
    .bind('mail:' + dayBucket(now), dayBucket(now)*DAY).first();
  const events = await query(db, 'SELECT at,scope,kind,state,detail,attempt FROM reminder_events WHERE at>=? ORDER BY at DESC,id DESC LIMIT 30', now-30*DAY);
  return { ...counts, ...volumes, events, remaining: Math.max(0,290-volumes.used) };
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
          AND detail='resend' AND state='applied' AND at>?) ON CONFLICT(token) DO NOTHING`).bind(...params,recipient,scope,now-60000);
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
