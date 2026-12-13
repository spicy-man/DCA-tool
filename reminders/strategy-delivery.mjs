import { nextDue } from './due.mjs';
import { isTradingDay, latestClosedSession, nyDate, sessionClose } from '../public/js/domain/trading-calendar.mjs';
import { evaluateFearStrategy } from '../public/js/domain/fear-strategy.mjs';
import { monthlyMultiple, monthlyStatus, statusPanels } from './strategy-status.mjs';
import { money, planAmounts, reminderPlan } from '../public/js/domain/reminder-plan.mjs';
import { manageUrl, send } from './shared.mjs';
import { mail } from './mail.mjs';

const nextDate = date => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
export function firstSession(date) {
  while (!isTradingDay(date)) date = nextDate(date);
  return date;
}

export function initialCheck(snapshot, today) {
  return snapshot.items.some(i => i.fearCount) ? today : firstSession(today);
}

// Each strategy's due date is the first close not yet evaluated, including
// non-monthly sessions. Only advance after every required series is available.
function sessionStatus(plan, feed, date, { monthlySent = false, preview = false }) {
  const amounts = planAmounts(plan);
  let fear = false, score, armed;
  if (plan.items.some(i => i.fearCount)) {
    const scores = feed.scores.filter(s => s.date <= date);
    // A later observation proves the intervening date is a gap. Never reuse
    // yesterday's score as today's trigger or stall subsequent monthly orders.
    if (scores.at(-1)?.date === date) {
      score = scores.at(-1).score;
      const state = evaluateFearStrategy([{ date: scores[0].date }], scores, { fearThreshold: plan.fearThreshold });
      armed = state.armed;
      fear = state.pending.at(-1)?.signalDate === date;
    }
  }
  const trading = isTradingDay(date);
  const rows = plan.items.map(item => {
    const day = trading ? feed.assets[item.symbol]?.[date] : { k:null, drawdown:0, days:[] };
    if (!day || !Number.isFinite(day.drawdown) || !(day.k === null || Number.isFinite(day.k))) throw Error('Waiting for prices');
    const orders = day.days.filter(d => d === plan.buyDay).length;
    const monthly = monthlySent ? 0 : orders * monthlyMultiple(plan, day);
    const extra = fear ? item.fearCount : 0;
    const amount = amounts.has(item.symbol) ? amounts.get(item.symbol) * (monthly + extra) : null;
    return { ...item, monthly, extra, amount };
  });
  if (!preview && !rows.some(r => r.monthly || r.extra)) return null;
  return { rows, score, armed, status: monthlyStatus(plan, feed, date), total: amounts.size ? rows.reduce((s, r) => s + r.amount, 0) : null };
}

export function evaluateSession(plan, feed, date, monthlySent = false) {
  return sessionStatus(plan, feed, date, { monthlySent });
}

function strategyDetail(plan, result, date, en) {
  const scope = plan.kind === 'portfolio' ? (en ? 'Portfolio status' : '组合策略状态') : plan.items[0].symbol;
  const strategy = plan.strategy === 'kdFear' ? (en ? 'Weighted K' : '加权K定投') : (en ? 'Dip pyramid' : '月跌幅金字塔');
  return { title: scope + ' · ' + strategy, note: (en ? 'As of ' : '行情截至 ') + date,
    panels: statusPanels(plan, result, en, date) };
}

export function signalMail(plan, result, date, en, manage) {
  const subject = (en ? 'DCA signals · ' : '定投信号 · ') + date;
  const detail = strategyDetail(plan, result, date, en);
  const monthly = result.rows.some(r => r.monthly), extra = result.rows.some(r => r.extra);
  const trigger = monthly && extra ? (en ? 'Monthly + fear buy' : '月度定投与恐慌加投')
    : monthly ? (en ? 'Monthly signal' : '月度定投信号') : (en ? 'Fear buy' : '恐慌加投信号');
  const footer = trigger + (result.total == null ? '' : (en ? ' · Planned total ' : ' · 计划合计 ') + money(result.total))
    + (en ? ' · Next session ' : ' · 预计执行日 ') + firstSession(nextDate(date))
    + (en ? '\nEstimates may change. No order has been placed.' : '\n下一笔月度计划为暂估，实际倍数以信号日收盘数据为准。未执行交易。');
  return { subject, body: mail(en, subject, detail, { manage, footer }) };
}

async function loadFeed(env) {
  const base = (env.DATA_URL || env.SITE_URL).replace(/\/?$/, '/');
  const response = env.DATA?.fetch
    ? await env.DATA.fetch(new Request('https://dca-data/reminder-signals.json'))
    : await fetch(new URL('reminder-signals.json', base).href, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('Signal feed unavailable');
  const feed = await response.json();
  if (feed.version !== 1) throw Error('Unknown signal feed');
  return feed;
}

export async function confirmationDetail(env, plan, en, now) {
  const feed = await loadFeed(env);
  const closed = latestClosedSession(now);
  const histories = plan.items.map(item => feed.assets[item.symbol]);
  const date = Object.keys(histories[0]).sort().findLast(d => d <= closed && isTradingDay(d)
    && histories.every(history => history[d]));
  if (!date) throw Error('No common close');
  return strategyDetail(plan, sessionStatus(plan, feed, date, { preview: true }), date, en);
}

export async function dispatchStrategies(env, now) {
  const today = nyDate(now);
  const closed = !isTradingDay(today) && now >= sessionClose(today) ? today : latestClosedSession(now);
  const lease = now + 30 * 60000;
  const { results } = await env.DB.prepare(`UPDATE plans SET retryAt=? WHERE token IN (
    SELECT token FROM plans WHERE channel GLOB 'email:*' AND paused=0 AND due<=? AND retryAt<=?
    ORDER BY retryAt, due LIMIT 4) RETURNING *`).bind(lease, closed, now).all();
  if (!results.length) return;
  const feed = await loadFeed(env);
  for (const row of results) {
    try {
      const plan = reminderPlan(JSON.parse(row.symbols));
      const starts = plan.items.map(i => Object.keys(feed.assets[i.symbol] || {}).sort()[0]);
      if (starts.some(start => !start)) throw Error('Missing price series');
      let date = row.due;
      // Some non-trading dates have an F&G release. Skip only days already
      // covered by a later observation without inventing a price bar.
      while (!isTradingDay(date) && date < closed && !feed.scores.some(s => s.date === date)) date = nextDate(date);
      if (isTradingDay(date) && starts.some(start => start > date)) {
        console.warn('Reminder outside price history, resuming at latest close');
        date = latestClosedSession(now);
      }
      // Keep the index cursor on the missing day. A monthly receipt also
      // covers intervening sessions during an extended sentiment outage.
      const waiting = plan.items.some(i => i.fearCount) && (!feed.scores.length || feed.scores.at(-1).date < date);
      const receipt = row.lastSent?.endsWith(':monthly') ? row.lastSent.slice(0, 10) : null;
      if (waiting) {
        const from = receipt && receipt >= date ? nextDate(receipt) : date;
        const monthlyDate = nextDue(plan.buyDay, from);
        if (monthlyDate > closed || monthlyDate === row.lastSent) continue;
        date = monthlyDate;
      }
      const signal = evaluateSession(plan, feed, date, Boolean(receipt && date <= receipt));
      const sending = signal && row.lastSent !== date;
      if (sending) {
        const { subject, body } = signalMail(plan, signal, date, row.lang === 'en', manageUrl(env, row.token));
        await send(env, 'email', row.target, subject, body, now, {scope: row.channel, kind:'signal'});
      }
      if (waiting) {
        if (sending) await env.DB.prepare('UPDATE plans SET lastSent=? WHERE channel=? AND target=? AND retryAt=?')
          .bind(date + ':monthly', row.channel, row.target, lease).run();
        continue;
      }
      const next = initialCheck(plan, nextDate(date));
      const complete = receipt && date <= receipt ? date === receipt : Boolean(sending);
      await env.DB.prepare(`UPDATE plans SET due=CASE WHEN token=? AND due=? THEN ? ELSE due END,
        lastSent=CASE WHEN ? THEN ? ELSE lastSent END, retryAt=0
        WHERE channel=? AND target=? AND retryAt=?`)
        .bind(row.token, row.due, next, Number(complete), date, row.channel, row.target, lease).run();
    } catch {
      console.warn('Strategy signal deferred');
    }
  }
}
