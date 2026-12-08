import { calculatePyramidSignals, previousMonthCutoff, pyramidMultiple } from './pyramid-strategy.mjs';
import { buildPortfolioOrders, comparePortfolioStrategies } from './backtest.mjs';
import { evaluateFearStrategy } from './fear-strategy.mjs';
import { calculateKDSignals } from './kd-strategy.mjs';
import { daysInMonth, isTradingDay } from './trading-calendar.mjs';

export const validTotalAmount = v => Number.isFinite(v) && v >= 0.01 && Number.isFinite(v * 3 ** 9);
export const validWeight = v => Number.isFinite(v) && v >= 0 && v <= 10000;

export function allocateWeightedAmounts(total, entries) {
  const amounts = new Map();
  if (!validTotalAmount(total)) return amounts;
  const positive = entries.filter(e => e.weight > 0 && validWeight(e.weight));
  if (!positive.length) return amounts;
  const sumWeight = positive.reduce((s, e) => s + e.weight, 0);
  const targetCents = Math.abs(sumWeight - 100) < 1e-6 ? Math.round(total * 100) : Math.round(total * sumWeight);
  if (!Number.isSafeInteger(targetCents)) {
    for (const e of positive) amounts.set(e.symbol, Math.round(total * e.weight) / 100);
    return amounts;
  }
  const parts = positive.map((e, index) => {
    const exact = total * e.weight, cents = Math.floor(exact);
    return { symbol: e.symbol, index, cents, remainder: exact - cents };
  });
  const rem = targetCents - parts.reduce((s, p) => s + p.cents, 0);
  if (rem > 0) {
    const ranked = [...parts].sort((a, b) => (b.remainder - a.remainder) || (a.index - b.index));
    for (let i = 0; i < rem && i < ranked.length; i++) ranked[i].cents += 1;
  }
  for (const p of parts) amounts.set(p.symbol, p.cents / 100);
  return amounts;
}

export function estimateMonthlyBuy(rows, baseAmount, expectedDate, lastExecutionDate) {
  if (!rows.length) return null;
  const latest = rows.at(-1);
  if (lastExecutionDate && latest.date <= lastExecutionDate) return null;
  const cutoff = previousMonthCutoff(expectedDate);
  const known = rows.filter(r => r.date >= cutoff && r.date <= expectedDate);
  if (!known.length) return null;
  const drawdown = Math.max(0, 1 - latest.close / Math.max(...known.map(r => r.high)));
  const { multiple } = pyramidMultiple(drawdown);
  return { date: latest.date, cutoff, drawdown, multiple, amount: baseAmount * multiple };
}

export function nextMonthlyPlan(rows, monthlySignals, buyDay) {
  if (!Array.isArray(rows) || !rows.length || !Number.isInteger(buyDay) || buyDay < 1 || buyDay > 31) return null;
  const last = Array.isArray(monthlySignals) ? monthlySignals.at(-1) : null;
  const sourceMonth = /^\d{4}-\d{2}$/.test(last?.scheduledMonth || '') ? last.scheduledMonth
    : (/^\d{4}-\d{2}-\d{2}$/.test(rows[0]?.date || '') ? rows[0].date.slice(0, 7) : null);
  if (!sourceMonth) return null;
  let [year, month] = sourceMonth.split('-').map(Number);
  if (last?.scheduledMonth && ++month === 13) { year++; month = 1; }
  const scheduledMonth = `${year}-${String(month).padStart(2, '0')}`;
  const scheduledDate = `${scheduledMonth}-${String(Math.min(buyDay, daysInMonth(year, month))).padStart(2, '0')}`;
  let expectedDate = scheduledDate;
  while (!isTradingDay(expectedDate)) expectedDate = new Date(Date.parse(expectedDate + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  return { scheduledMonth, scheduledDate, expectedDate };
}

function summarizeBuckets(monthly, start, end) {
  const monthIndex = d => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
  const annual = new Map();
  for (const [m, amt] of monthly) annual.set(m.slice(0, 4), (annual.get(m.slice(0, 4)) || 0) + amt);
  const peak = Math.max(0, ...monthly.values()), annualPeak = Math.max(0, ...annual.values());
  const topKeys = (map, max) => (max > 0 ? [...map].filter(([, v]) => Math.abs(v - max) < 1e-9).map(([k]) => k).sort() : []);
  return { months: monthIndex(end) - monthIndex(start) + 1, peak, peakMonths: topKeys(monthly, peak), annualPeak, peakYears: topKeys(annual, annualPeak) };
}

export function summarizeFunding(signals, rows, { start, end }) {
  if (!rows.length) return null;
  start = start > rows[0].date ? start : rows[0].date;
  end = end < rows.at(-1).date ? end : rows.at(-1).date;
  if (start > end) return null;
  const monthly = new Map();
  let monthlyAmount = 0, fearAmount = 0, regularAmount = 0, monthlyCount = 0, pyramidCount = 0, fearCount = 0, count = 0;
  for (const s of signals) {
    if (s.date < start || s.date > end) continue;
    if (s.type === 'fear') { fearAmount += s.amount; fearCount++; }
    else {
      monthlyAmount += s.amount;
      const base = s.baseAmount ?? s.amount / (s.multiple || 1);
      regularAmount += base; monthlyCount++;
      if (s.amount > base) pyramidCount++;
    }
    monthly.set(s.date.slice(0, 7), (monthly.get(s.date.slice(0, 7)) || 0) + s.amount);
    count++;
  }
  const total = monthlyAmount + fearAmount, buckets = summarizeBuckets(monthly, start, end);
  return {
    start, end, ...buckets, count, total, monthlyAmount, regularAmount,
    pyramidExtraAmount: monthlyAmount - regularAmount, monthlyCount, pyramidCount, fearAmount, fearCount,
    average: total / buckets.months
  };
}

export function summarizePortfolioFunding({ items, sentiment, buyDay = 1, fearThreshold = 10, mode = 'equal', totalBaseAmount = 0, kdOptions = null, plan = 'combined' }) {
  if (!items?.length) return null;
  if (plan === 'pyramidFear') plan = 'combined';
  if (!['combined', 'kdFear'].includes(plan)) throw Error('组合定投方案无效');
  if (plan === 'kdFear' && kdOptions === null) throw Error('加权K组合缺少有效参数');
  const activeItems = items.filter(i => i?.rows?.length && Number.isFinite(i?.baseAmount) && i.baseAmount >= 0.01);
  if (!activeItems.length) return null;
  const needsFear = activeItems.some(i => (i.fearBuyCount ?? 1) > 0);
  if (needsFear && !sentiment?.length) return null;
  let startDate = needsFear ? sentiment[0].date : activeItems[0].rows[0].date;
  let endDate = activeItems[0].rows.at(-1).date;
  for (const { rows } of activeItems) {
    if (rows[0].date > startDate) startDate = rows[0].date;
    if (rows.at(-1).date < endDate) endDate = rows.at(-1).date;
  }
  if (startDate > endDate) return null;

  const backtestItems = activeItems.map(({ symbol, rows, baseAmount, fearBuyCount = 1 }) => {
    const monthlySignals = calculatePyramidSignals(rows, { buyDay, baseAmount });
    const fearSignals = fearBuyCount > 0 ? evaluateFearStrategy(rows, sentiment, { baseAmount, fearThreshold, fearBuyCount }).signals : [];
    const kdSignals = kdOptions === null ? null : calculateKDSignals(rows, monthlySignals, { ...kdOptions, baseAmount });
    return { symbol, rows, monthlySignals, fearSignals, baseAmount, kdSignals };
  });
  const backtest = comparePortfolioStrategies({ items: backtestItems, startDate, endDate, mode, totalBaseAmount });
  if (!backtest) return null;
  const { start, end } = backtest, monthly = new Map(), byMonthSymbol = new Map();
  let total = 0, count = 0;
  for (const { symbol, rows, monthlySignals, fearSignals, kdSignals } of backtestItems) {
    const orders = buildPortfolioOrders({ rows, monthlySignals: plan === 'kdFear' ? kdSignals : monthlySignals, fearSignals, start, end });
    for (const o of [...orders.monthly, ...orders.fear]) {
      const m = o.date.slice(0, 7);
      monthly.set(m, (monthly.get(m) || 0) + o.amount);
      if (!byMonthSymbol.has(m)) byMonthSymbol.set(m, new Map());
      const symMap = byMonthSymbol.get(m);
      symMap.set(symbol, (symMap.get(symbol) || 0) + o.amount);
      total += o.amount; count++;
    }
  }
  const buckets = summarizeBuckets(monthly, start, end), peakMonth = buckets.peakMonths[0] || null;
  const peakBreakdown = peakMonth
    ? activeItems.map(({ symbol }) => ({ symbol, amount: byMonthSymbol.get(peakMonth)?.get(symbol) || 0 })).filter(e => e.amount > 0)
    : [];
  return { plan, constrainedByFear: needsFear, start, end, ...buckets, count, total, average: total / buckets.months, peakBreakdown, backtest };
}
