const DAY_MS = 86400000;
const CASH_ANNUAL_RATE = 0.03;
const NAV_ROUNDING_TOLERANCE = 1e-12;
const withoutNAVRoundoff = v => (Math.abs(v) <= NAV_ROUNDING_TOLERANCE ? 0 : v);
const yearsBetween = (start, end) => (Date.parse(end) - Date.parse(start)) / DAY_MS / 365;

const STRATEGY_DEFS = [
  ['regular', '普通定投'],
  ['pyramid', '月跌幅金字塔'],
  ['combined', '月跌幅金字塔＋恐慌加投']
];
const KD_STRATEGY_DEFS = [
  ['kd', '加权K定投'],
  ['kdFear', '加权K定投＋恐慌加投']
];

export function findLatestPeakRecovery(curve, metric = 'equity') {
  let peak = null, active = false, completed = null;
  const episode = (end, recovered) => ({
    start: peak.date, end: end.date, value: peak[metric], recovered,
    days: (Date.parse(end.date) - Date.parse(peak.date)) / DAY_MS
  });
  for (const point of curve) {
    if (point.invested <= 0) continue;
    if (!peak) { peak = point; continue; }
    const tol = Math.max(1, Math.abs(peak[metric]), Math.abs(point[metric])) * 1e-10;
    if (point[metric] >= peak[metric] - tol) {
      if (active) completed = episode(point, true);
      active = false;
      peak = point;
    } else {
      active = true;
    }
  }
  return active ? episode(curve.at(-1), false) : completed;
}

export function moneyWeightedReturn(deposits, end, finalValue) {
  if (!deposits.length || !Number.isFinite(finalValue) || finalValue <= 0) return null;
  const flows = deposits.map(f => ({ amount: f.amount, years: yearsBetween(f.date, end) }));
  if (flows.some(f => !Number.isFinite(f.amount) || f.amount <= 0 || !Number.isFinite(f.years) || f.years < 0)) return null;
  if (!flows.some(f => f.years > 0)) return null;
  const scale = Math.max(finalValue, ...flows.map(f => f.amount));
  const residual = r => flows.reduce((s, f) => s + (f.amount / scale) * Math.exp(r * f.years), 0) - finalValue / scale;
  let low = -36, high = 700;
  if (residual(low) > 0 || residual(high) < 0) return null;
  for (let i = 0; i < 160; i++) {
    const mid = (low + high) / 2;
    if (residual(mid) > 0) high = mid; else low = mid;
  }
  const result = Math.expm1((low + high) / 2);
  return Number.isFinite(result) && result > -1 ? result : null;
}

export function riskAdjustedMetrics(curve, maxDrawdown) {
  const first = curve.findIndex(p => p.invested > 0);
  if (first < 0) return { sharpe: null, sortino: null, mar: null };
  const active = curve.slice(first);
  const returns = active.map((p, i) => withoutNAVRoundoff(p.nav / (i ? active[i - 1].nav : 1) - 1));
  const valid = returns.every(Number.isFinite) && active.every(p => p.nav > 0);
  let sharpe = null, sortino = null;
  if (valid && returns.length >= 2) {
    const mean = returns.reduce((s, v) => s + v, 0) / returns.length;
    const variance = returns.reduce((s, v) => s + (v - mean) ** 2, 0) / returns.length;
    const downside = returns.reduce((s, v) => s + Math.min(v, 0) ** 2, 0) / returns.length;
    const vol = Math.sqrt(variance);
    if (vol > NAV_ROUNDING_TOLERANCE * Math.max(1, Math.abs(mean))) sharpe = (mean / vol) * Math.sqrt(252);
    if (downside > 0) sortino = (mean / Math.sqrt(downside)) * Math.sqrt(252);
  }
  const years = yearsBetween(active[0].date, active.at(-1).date);
  const cagr = valid && years > 0 ? Math.expm1(Math.log(active.at(-1).nav) / years) : null;
  const mar = Number.isFinite(cagr) && maxDrawdown > NAV_ROUNDING_TOLERANCE ? cagr / maxDrawdown : null;
  return { sharpe, sortino, mar };
}

function monthlyPeak(orders) {
  const months = new Map();
  for (const { date, amount } of orders) months.set(date.slice(0, 7), (months.get(date.slice(0, 7)) || 0) + amount);
  return Math.max(0, ...months.values());
}

function sharedFunding(orderLists) {
  const funding = new Map();
  for (const orders of orderLists) {
    const daily = new Map();
    for (const { date, amount } of orders) daily.set(date, (daily.get(date) || 0) + amount);
    for (const [date, amount] of daily) funding.set(date, Math.max(funding.get(date) || 0, amount));
  }
  return funding;
}

const fundingPeak = deposits => (deposits ? monthlyPeak([...deposits].map(([date, amount]) => ({ date, amount }))) : null);

function runSimulation({ dates, active, buysBySymbol, allOrders, commonDeposits, baseDenom, checkCash = false }) {
  const totalOrderAmount = allOrders.reduce((s, o) => s + o.amount, 0);
  const shares = active.map(() => 0), lastClose = active.map(() => 0);
  let cash = 0, cashInterest = 0, previousDate = null, invested = 0, units = 0, peak = 1, maxDrawdown = 0, equity = 0;
  const curve = [], deposits = [];

  for (const date of dates) {
    if (previousDate && cash > 0) {
      const interest = cash * Math.expm1(Math.log1p(CASH_ANNUAL_RATE) * yearsBetween(previousDate, date));
      cash += interest; cashInterest += interest;
    }
    previousDate = date;

    let openingStock = 0, dayBuy = 0;
    const dayRows = active.map((item, k) => {
      const row = item.rowByDate.get(date);
      openingStock += shares[k] * (row ? (row.open ?? row.close) : lastClose[k]);
      dayBuy += row ? (buysBySymbol[k].get(date) || 0) : 0;
      return row;
    });
    const openingNAV = units > 0 ? (openingStock + cash) / units : 1;
    const deposit = commonDeposits ? (commonDeposits.get(date) || 0) : dayBuy;
    if (deposit > 0) {
      units += deposit / openingNAV;
      cash += deposit;
      invested += deposit;
      deposits.push({ date, amount: deposit });
    }
    if (checkCash && dayBuy > cash + Math.max(1, invested) * 1e-10) throw Error('回测可用资金不足');
    cash -= dayBuy;
    if (Math.abs(cash) < Math.max(1, invested) * 1e-12) cash = 0;

    let closingStock = 0;
    for (let k = 0; k < active.length; k++) {
      const row = dayRows[k], amount = row ? (buysBySymbol[k].get(date) || 0) : 0;
      if (amount > 0) shares[k] += amount / (row.open ?? row.close);
      if (row) lastClose[k] = row.close;
      closingStock += shares[k] * lastClose[k];
    }
    equity = closingStock + cash;
    const nav = units > 0 ? equity / units : 1;
    if (![equity, invested, cash, cashInterest, units, nav, ...shares].every(Number.isFinite)) {
      throw Error('回测金额超出可计算范围，请调小定投金额');
    }
    peak = Math.max(peak, nav);
    if (units > 0) maxDrawdown = Math.max(maxDrawdown, 1 - nav / peak);
    curve.push({ date, equity, invested, profit: equity - invested, nav });
  }

  const profit = equity - invested;
  return {
    monthlyBought: totalOrderAmount,
    maxMonthly: monthlyPeak(allOrders),
    invested, equity, profit, cash, cashInterest,
    capitalReturn: invested > 0 ? profit / invested : null,
    xirr: moneyWeightedReturn(deposits, dates.at(-1), equity),
    maxDrawdown: invested > 0 ? withoutNAVRoundoff(maxDrawdown) : null,
    ...riskAdjustedMetrics(curve, maxDrawdown),
    trades: baseDenom > 0 ? Number((totalOrderAmount / baseDenom).toFixed(2)) : 0,
    curve
  };
}

function validateMarketRows(rows, { allowFallbackOpen = false } = {}) {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], open = allowFallbackOpen ? (row.open ?? row.close) : row.open;
    if ((i && row.date <= rows[i - 1].date) || !Number.isFinite(Date.parse(row.date)) ||
        !Number.isFinite(open) || open <= 0 || !Number.isFinite(row.close) || row.close <= 0) {
      throw Error('回测需要日期递增且价格有效的完整日线');
    }
  }
}

function mapNextDayOrders(signals, rows, index, inRange, { missingError = null, keepSignal = false } = {}) {
  const orders = [];
  let deferred = 0;
  for (const signal of signals) {
    const i = index.get(signal.date);
    if (i === undefined) { if (missingError) throw Error(missingError); continue; }
    const fill = rows[i + 1];
    if (fill && inRange(fill.date)) orders.push(keepSignal ? { ...signal, signalDate: signal.date, date: fill.date } : { date: fill.date, amount: signal.amount });
    else if (inRange(signal.date)) deferred++;
  }
  return { orders, deferred };
}

function orderMap(orders) {
  const map = new Map();
  for (const o of orders) map.set(o.date, (map.get(o.date) || 0) + o.amount);
  return map;
}

export function compareStrategies({ rows, monthlySignals, fearSignals, kdSignals = null, range, baseAmount, mode = 'actual' }) {
  if (!['actual', 'equal'].includes(mode)) throw Error('回测供资口径无效');
  if (!Number.isFinite(baseAmount) || (baseAmount !== 0 && baseAmount < 0.01)) throw Error('回测定投金额无效');
  validateMarketRows(rows);
  const daily = rows.filter(row => row.date >= range.start && row.date <= range.end);
  if (!daily.length) return null;
  const start = daily[0].date, end = daily.at(-1).date, index = new Map(rows.map((r, i) => [r.date, i]));
  const inRange = d => d >= start && d <= end;
  const { orders: monthly, deferred: deferredMonthly } = mapNextDayOrders(monthlySignals, rows, index, inRange, { missingError: '月度信号缺少对应行情' });
  const fear = fearSignals.filter(s => inRange(s.date)).map(s => ({ date: s.date, amount: s.amount }));
  const { orders: kd, deferred: deferredKD } = mapNextDayOrders(kdSignals ?? [], rows, index, inRange, { missingError: '加权K信号缺少对应行情', keepSignal: true });
  for (const order of [...monthly, ...fear, ...kd]) {
    if (!index.has(order.date) || !Number.isFinite(order.amount) || order.amount <= 0) throw Error('回测买入信号无效');
  }

  const ordersById = {
    regular: monthly.map(o => ({ ...o, amount: baseAmount })),
    pyramid: monthly,
    combined: [...monthly, ...fear].sort((a, b) => a.date.localeCompare(b.date)),
    kd,
    kdFear: [...kd, ...fear]
  };
  const defs = kdSignals !== null ? [...STRATEGY_DEFS, ...KD_STRATEGY_DEFS] : STRATEGY_DEFS;
  const commonDeposits = mode === 'equal' ? sharedFunding(defs.map(([id]) => ordersById[id])) : null;
  const active = [{ rowByDate: new Map(daily.map(r => [r.date, r])) }], dates = daily.map(r => r.date);

  return {
    start, end, mode, deferredMonthly, deferredKD, kdOrders: kd,
    fundingPeak: fundingPeak(commonDeposits),
    results: defs.map(([id, name]) => ({
      id, name,
      ...runSimulation({ dates, active, buysBySymbol: [orderMap(ordersById[id])], allOrders: ordersById[id], commonDeposits, baseDenom: baseAmount, checkCash: true })
    }))
  };
}

export function buildPortfolioOrders({ rows, monthlySignals = [], fearSignals = [], start, end }) {
  const index = new Map(rows.map((r, i) => [r.date, i]));
  const inRange = d => d >= start && d <= end;
  return {
    monthly: mapNextDayOrders(monthlySignals, rows, index, inRange).orders,
    fear: fearSignals.filter(s => inRange(s.date) && index.has(s.date)).map(s => ({ date: s.date, amount: s.amount }))
  };
}

export function comparePortfolioStrategies({ items, startDate, endDate = null, mode = 'equal', totalBaseAmount = 0 }) {
  if (!['actual', 'equal'].includes(mode)) throw Error('回测供资口径无效');
  if (!items?.length || !startDate) return null;
  const active = [], dateSet = new Set();
  for (const { symbol, rows, monthlySignals = [], fearSignals = [], kdSignals = null, baseAmount } of items) {
    if (!rows?.length || !Number.isFinite(baseAmount) || baseAmount < 0.01) continue;
    validateMarketRows(rows, { allowFallbackOpen: true });
    const daily = rows.filter(r => r.date >= startDate && (!endDate || r.date <= endDate));
    if (!daily.length) return null;
    const start = daily[0].date, end = daily.at(-1).date;
    const { monthly, fear } = buildPortfolioOrders({ rows, monthlySignals, fearSignals, start, end });
    const kd = kdSignals === null ? null : buildPortfolioOrders({ rows, monthlySignals: kdSignals, start, end }).monthly;
    for (const r of daily) dateSet.add(r.date);
    active.push({
      symbol, baseAmount, rowByDate: new Map(daily.map(r => [r.date, r])),
      ordersByStrategy: {
        regular: monthly.map(o => ({ date: o.date, amount: baseAmount })),
        pyramid: monthly,
        combined: [...monthly, ...fear].sort((a, b) => a.date.localeCompare(b.date)),
        kd,
        kdFear: kd === null ? null : [...kd, ...fear]
      }
    });
  }
  if (!active.length || !dateSet.size) return null;
  const dates = [...dateSet].sort(), start = dates[0], end = dates.at(-1);
  const baseDenom = totalBaseAmount > 0 ? totalBaseAmount : active.reduce((s, i) => s + i.baseAmount, 0);
  const defs = active.every(i => i.ordersByStrategy.kd !== null) ? [...STRATEGY_DEFS, ...KD_STRATEGY_DEFS] : STRATEGY_DEFS;
  const orderLists = defs.map(([id]) => active.flatMap(i => i.ordersByStrategy[id]));
  const commonDeposits = mode === 'equal' ? sharedFunding(orderLists) : null;

  return {
    start, end, mode, fundingPeak: fundingPeak(commonDeposits),
    results: defs.map(([id, name], idx) => ({
      id, name,
      ...runSimulation({
        dates, active,
        buysBySymbol: active.map(i => orderMap(i.ordersByStrategy[id])),
        allOrders: orderLists[idx], commonDeposits, baseDenom
      })
    }))
  };
}
