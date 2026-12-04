const DAY_MS = 86400000;
const CASH_ANNUAL_RATE = 0.03;
// Unit NAV ratios can carry small errors from share and unit arithmetic.
const NAV_ROUNDING_TOLERANCE = 1e-12;
const withoutNAVRoundoff = value => Math.abs(value) <= NAV_ROUNDING_TOLERANCE ? 0 : value;
const yearsBetween = (start, end) => (Date.parse(end) - Date.parse(start)) / DAY_MS / 365;

// Latest high-water-mark drawdown: keep the last completed episode until a new
// one starts. Ignore the empty account before its first contribution.
export function findLatestPeakRecovery(curve, metric = 'equity') {
  let peak = null;
  let active = false;
  let completed = null;
  const episode = (end, recovered) => ({
    start: peak.date, end: end.date, value: peak[metric], recovered,
    days: (Date.parse(end.date) - Date.parse(peak.date)) / DAY_MS
  });
  for (const point of curve) {
    if (point.invested <= 0) continue;
    if (!peak) { peak = point; continue; }
    const tolerance = Math.max(1, Math.abs(peak[metric]), Math.abs(point[metric])) * 1e-10;
    if (point[metric] >= peak[metric] - tolerance) {
      if (active) completed = episode(point, true);
      active = false;
      peak = point;
    } else {
      active = true;
    }
  }
  return active ? episode(curve.at(-1), false) : completed;
}

// Only contributions and one terminal valuation: a monotonic future-value equation.
// Solve in log(1+r) space to support negative and very large annualized returns.
export function moneyWeightedReturn(deposits, end, finalValue) {
  if (!deposits.length || !Number.isFinite(finalValue) || finalValue <= 0) return null;
  const flows = deposits.map(flow => ({ amount: flow.amount, years: yearsBetween(flow.date, end) }));
  if (flows.some(flow => !Number.isFinite(flow.amount) || flow.amount <= 0 || !Number.isFinite(flow.years) || flow.years < 0)) return null;
  if (!flows.some(flow => flow.years > 0)) return null;
  const scale = Math.max(finalValue, ...flows.map(flow => flow.amount));
  const residual = logRate => flows.reduce((sum, flow) => sum + flow.amount / scale * Math.exp(logRate * flow.years), 0) - finalValue / scale;
  let low = -36;
  let high = 700;
  if (residual(low) > 0 || residual(high) < 0) return null;
  for (let i = 0; i < 160; i++) {
    const mid = (low + high) / 2;
    if (residual(mid) > 0) high = mid;
    else low = mid;
  }
  const result = Math.expm1((low + high) / 2);
  return Number.isFinite(result) && result > -1 ? result : null;
}

// Time-weighted daily unit NAV removes the effect of external deposits.
// Use a 0% hurdle for Sharpe/Sortino and 252 trading observations per year.
export function riskAdjustedMetrics(curve, maxDrawdown) {
  const first = curve.findIndex(point => point.invested > 0);
  if (first < 0) return { sharpe: null, sortino: null, mar: null };
  const active = curve.slice(first);
  const returns = active.map((point, i) => withoutNAVRoundoff(point.nav / (i ? active[i - 1].nav : 1) - 1));
  const valid = returns.every(Number.isFinite) && active.every(point => point.nav > 0);
  let sharpe = null;
  let sortino = null;
  if (valid && returns.length >= 2) {
    const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
    const downside = returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / returns.length;
    const volatility = Math.sqrt(variance);
    if (volatility > NAV_ROUNDING_TOLERANCE * Math.max(1, Math.abs(mean))) {
      sharpe = mean / volatility * Math.sqrt(252);
    }
    if (downside > 0) sortino = mean / Math.sqrt(downside) * Math.sqrt(252);
  }
  const years = yearsBetween(active[0].date, active.at(-1).date);
  const cagr = valid && years > 0 ? Math.expm1(Math.log(active.at(-1).nav) / years) : null;
  const mar = Number.isFinite(cagr) && maxDrawdown > NAV_ROUNDING_TOLERANCE ? cagr / maxDrawdown : null;
  return { sharpe, sortino, mar };
}

function simulate(rows, orders, commonDeposits, baseAmount) {
  const buys = new Map();
  const funding = commonDeposits || new Map();
  for (const order of orders) {
    buys.set(order.date, (buys.get(order.date) || 0) + order.amount);
    if (!commonDeposits) funding.set(order.date, (funding.get(order.date) || 0) + order.amount);
  }
  let shares = 0;
  let cash = 0;
  let cashInterest = 0;
  let previousDate = null;
  let invested = 0;
  let units = 0;
  let peak = 1;
  let maxDrawdown = 0;
  const curve = [];
  const deposits = [];
  for (const row of rows) {
    // Prior cash accrues over actual calendar days, including market closures.
    // Today's new funding earns no interest before today's valuation.
    if (previousDate && cash > 0) {
      const interest = cash * Math.expm1(Math.log1p(CASH_ANNUAL_RATE) * yearsBetween(previousDate, row.date));
      cash += interest;
      cashInterest += interest;
    }
    previousDate = row.date;
    // Value existing assets at the open before minting units for today's inflow.
    const openingEquity = shares * row.open + cash;
    const openingNAV = units > 0 ? openingEquity / units : 1;
    const deposit = funding.get(row.date) || 0;
    if (deposit) {
      units += deposit / openingNAV;
      cash += deposit;
      invested += deposit;
      deposits.push({ date: row.date, amount: deposit });
    }
    const amount = buys.get(row.date) || 0;
    if (amount > cash + Math.max(1, invested) * 1e-10) throw Error('回测可用资金不足');
    cash -= amount;
    if (Math.abs(cash) < Math.max(1, invested) * 1e-12) cash = 0;
    shares += amount / row.open;
    const equity = shares * row.close + cash;
    const nav = units > 0 ? equity / units : 1;
    peak = Math.max(peak, nav);
    if (units > 0) maxDrawdown = Math.max(maxDrawdown, 1 - nav / peak);
    curve.push({ date: row.date, equity, invested, profit: equity - invested, nav });
    if (![equity, invested, shares, units, nav].every(Number.isFinite)) throw Error('回测金额超出可计算范围，请调小定投金额');
  }
  const equity = curve.at(-1).equity;
  return {
    invested, equity, profit: equity - invested, cash, cashInterest,
    capitalReturn: invested ? (equity - invested) / invested : null,
    xirr: moneyWeightedReturn(deposits, rows.at(-1).date, equity),
    maxDrawdown: invested ? withoutNAVRoundoff(maxDrawdown) : null,
    ...riskAdjustedMetrics(curve, maxDrawdown),
    trades: baseAmount > 0 ? Number((orders.reduce((sum, order) => sum + order.amount, 0) / baseAmount).toFixed(2)) : 0, curve
  };
}

// Each strategy receives the same external inflow on a funding date. Use the
// greatest same-day total across the participating strategies, not their sum.
function sharedFunding(orderLists) {
  const funding = new Map();
  for (const orders of orderLists) {
    const daily = new Map();
    for (const { date, amount } of orders) daily.set(date, (daily.get(date) || 0) + amount);
    for (const [date, amount] of daily) funding.set(date, Math.max(funding.get(date) || 0, amount));
  }
  return funding;
}

function monthlyPeak(orders) {
  const months = new Map();
  for (const { date, amount } of orders) {
    const month = date.slice(0, 7);
    months.set(month, (months.get(month) || 0) + amount);
  }
  return Math.max(0, ...months.values());
}

function fundingPeak(deposits) {
  return deposits ? monthlyPeak([...deposits].map(([date, amount]) => ({ date, amount }))) : null;
}

function validateMarketRows(rows, { allowFallbackOpen = false } = {}) {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const open = allowFallbackOpen ? (row.open ?? row.close) : row.open;
    if ((i && row.date <= rows[i - 1].date) || !Number.isFinite(Date.parse(row.date)) ||
        !Number.isFinite(open) || open <= 0 || !Number.isFinite(row.close) || row.close <= 0) {
      throw Error('回测需要日期递增且价格有效的完整日线');
    }
  }
}

// Signals are computed on full history; only fills inside the selected window enter
// this fresh account. Monthly close-based decisions fill at the following open.
export function compareStrategies({ rows, monthlySignals, fearSignals, kdSignals = null, range, baseAmount, mode = 'actual' }) {
  if (!['actual', 'equal'].includes(mode)) throw Error('回测供资口径无效');
  if (!Number.isFinite(baseAmount) || (baseAmount !== 0 && baseAmount < 0.01)) throw Error('回测定投金额无效');
  validateMarketRows(rows);
  const daily = rows.filter(row => row.date >= range.start && row.date <= range.end);
  if (!daily.length) return null;
  const start = daily[0].date;
  const end = daily.at(-1).date;
  const index = new Map(rows.map((row, i) => [row.date, i]));
  const inRange = date => date >= start && date <= end;
  let deferredMonthly = 0;
  const monthly = [];
  for (const signal of monthlySignals) {
    const i = index.get(signal.date);
    if (i === undefined) throw Error('月度信号缺少对应行情');
    const fill = rows[i + 1];
    if (fill && inRange(fill.date)) monthly.push({ date: fill.date, amount: signal.amount });
    else if (inRange(signal.date)) deferredMonthly++;
  }
  const fear = fearSignals.filter(signal => inRange(signal.date)).map(signal => ({ date: signal.date, amount: signal.amount }));
  const kd = [];
  let deferredKD = 0;
  for (const signal of kdSignals ?? []) {
    const i = index.get(signal.date);
    if (i === undefined) throw Error('加权K信号缺少对应行情');
    const fill = rows[i + 1];
    if (fill && inRange(fill.date)) kd.push({ ...signal, signalDate: signal.date, date: fill.date });
    else if (inRange(signal.date)) deferredKD++;
  }
  for (const order of [...monthly, ...fear, ...kd]) {
    if (!index.has(order.date) || !Number.isFinite(order.amount) || order.amount <= 0) throw Error('回测买入信号无效');
  }
  const combined = [...monthly, ...fear].sort((a, b) => a.date.localeCompare(b.date));
  const strategies = [
    { id: 'regular', name: '普通定投', orders: monthly.map(order => ({ ...order, amount: baseAmount })) },
    { id: 'pyramid', name: '月跌幅金字塔', orders: monthly },
    { id: 'combined', name: '月跌幅金字塔＋恐慌加投', orders: combined }
  ];
  if (kdSignals !== null) {
    strategies.push(
      { id: 'kd', name: '加权K定投', orders: kd },
      { id: 'kdFear', name: '加权K定投＋恐慌加投', orders: [...kd, ...fear] }
    );
  }
  const commonDeposits = mode === 'equal' ? sharedFunding(strategies.map(strategy => strategy.orders)) : null;
  return {
    start, end, mode, deferredMonthly, deferredKD, kdOrders: kd,
    fundingPeak: fundingPeak(commonDeposits),
    results: strategies.map(({ id, name, orders }) => ({
      id, name,
      monthlyBought: orders.reduce((sum, order) => sum + order.amount, 0),
      maxMonthly: monthlyPeak(orders),
      ...simulate(daily, orders, commonDeposits, baseAmount)
    }))
  };
}

// Portfolio summaries and backtests must use the same fill dates and range.
export function buildPortfolioOrders({ rows, monthlySignals = [], fearSignals = [], start, end }) {
  const index = new Map(rows.map((row, i) => [row.date, i]));
  const inRange = date => date >= start && date <= end;
  const monthly = [];
  for (const signal of monthlySignals) {
    const i = index.get(signal.date);
    if (i === undefined) continue;
    const fill = rows[i + 1];
    if (fill && inRange(fill.date)) monthly.push({ date: fill.date, amount: signal.amount });
  }
  const fear = fearSignals
    .filter(signal => inRange(signal.date) && index.has(signal.date))
    .map(signal => ({ date: signal.date, amount: signal.amount }));
  return { monthly, fear };
}

export function comparePortfolioStrategies({ items, startDate, endDate = null, mode = 'equal', totalBaseAmount = 0 }) {
  if (!['actual', 'equal'].includes(mode)) throw Error('回测供资口径无效');
  if (!items?.length || !startDate) return null;
  const active = [];
  const dateSet = new Set();
  for (const item of items) {
    const { symbol, rows, monthlySignals = [], fearSignals = [], kdSignals = null, baseAmount } = item;
    if (!rows?.length || !Number.isFinite(baseAmount) || baseAmount < 0.01) continue;
    validateMarketRows(rows, { allowFallbackOpen: true });
    const daily = rows.filter(row => row.date >= startDate && (!endDate || row.date <= endDate));
    if (!daily.length) return null;
    const start = daily[0].date;
    const end = daily.at(-1).date;
    const { monthly, fear } = buildPortfolioOrders({ rows, monthlySignals, fearSignals, start, end });
    const regular = monthly.map(order => ({ date: order.date, amount: baseAmount }));
    const combined = [...monthly, ...fear].sort((a, b) => a.date.localeCompare(b.date));
    const kd = kdSignals === null
      ? null
      : buildPortfolioOrders({ rows, monthlySignals: kdSignals, start, end }).monthly;
    const rowByDate = new Map(daily.map(row => [row.date, row]));
    for (const row of daily) dateSet.add(row.date);
    active.push({
      symbol,
      baseAmount,
      rowByDate,
      ordersByStrategy: {
        regular,
        pyramid: monthly,
        combined,
        kd,
        kdFear: kd === null ? null : [...kd, ...fear]
      }
    });
  }
  if (!active.length || !dateSet.size) return null;
  const dates = [...dateSet].sort();
  const start = dates[0];
  const end = dates.at(-1);
  const baseDenom = totalBaseAmount > 0 ? totalBaseAmount : active.reduce((sum, item) => sum + item.baseAmount, 0);

  const strategies = [
    { id: 'regular', name: '普通定投' },
    { id: 'pyramid', name: '月跌幅金字塔' },
    { id: 'combined', name: '月跌幅金字塔＋恐慌加投' }
  ];
  if (active.every(item => item.ordersByStrategy.kd !== null)) {
    strategies.push({ id: 'kd', name: '加权K定投' }, { id: 'kdFear', name: '加权K定投＋恐慌加投' });
  }
  const orderLists = strategies.map(({ id }) => active.flatMap(item => item.ordersByStrategy[id]));
  const commonDeposits = mode === 'equal' ? sharedFunding(orderLists) : null;

  const results = strategies.map(({ id, name }, strategyIndex) => {
    const buysBySymbol = active.map(item => {
      const map = new Map();
      for (const order of item.ordersByStrategy[id]) {
        map.set(order.date, (map.get(order.date) || 0) + order.amount);
      }
      return map;
    });
    const totalOrderAmount = active.reduce(
      (sum, item) => sum + (item.ordersByStrategy[id]).reduce((s, order) => s + order.amount, 0),
      0
    );
    const shares = active.map(() => 0);
    const lastClose = active.map(() => 0);
    let cash = 0;
    let cashInterest = 0;
    let previousDate = null;
    let invested = 0;
    let units = 0;
    let peak = 1;
    let maxDrawdown = 0;
    const curve = [];
    const deposits = [];
    let equity = 0;

    for (const date of dates) {
      if (previousDate && cash > 0) {
        const interest = cash * Math.expm1(Math.log1p(CASH_ANNUAL_RATE) * yearsBetween(previousDate, date));
        cash += interest;
        cashInterest += interest;
      }
      previousDate = date;
      let openingStockValue = 0;
      for (let k = 0; k < active.length; k++) {
        const row = active[k].rowByDate.get(date);
        const openPrice = row ? (row.open ?? row.close) : lastClose[k];
        openingStockValue += shares[k] * openPrice;
      }
      const openingEquity = openingStockValue + cash;
      const openingNAV = units > 0 ? openingEquity / units : 1;
      let dayBuyAmount = 0;
      for (let k = 0; k < active.length; k++) {
        const row = active[k].rowByDate.get(date);
        const amount = row ? (buysBySymbol[k].get(date) || 0) : 0;
        dayBuyAmount += amount;
      }
      const deposit = commonDeposits ? (commonDeposits.get(date) || 0) : dayBuyAmount;
      if (deposit > 0) {
        units += deposit / openingNAV;
        cash += deposit;
        invested += deposit;
        deposits.push({ date, amount: deposit });
      }
      cash -= dayBuyAmount;
      if (Math.abs(cash) < Math.max(1, invested) * 1e-12) cash = 0;
      for (let k = 0; k < active.length; k++) {
        const row = active[k].rowByDate.get(date);
        const amount = row ? (buysBySymbol[k].get(date) || 0) : 0;
        if (amount > 0) {
          shares[k] += amount / (row.open ?? row.close);
        }
      }
      let closingStockValue = 0;
      for (let k = 0; k < active.length; k++) {
        const row = active[k].rowByDate.get(date);
        if (row) lastClose[k] = row.close;
        closingStockValue += shares[k] * lastClose[k];
      }
      equity = closingStockValue + cash;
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
      id,
      name,
      monthlyBought: totalOrderAmount,
      maxMonthly: monthlyPeak(orderLists[strategyIndex]),
      invested,
      equity,
      profit,
      cash,
      cashInterest,
      capitalReturn: invested > 0 ? profit / invested : null,
      xirr: moneyWeightedReturn(deposits, end, equity),
      maxDrawdown: invested > 0 ? withoutNAVRoundoff(maxDrawdown) : null,
      ...riskAdjustedMetrics(curve, maxDrawdown),
      trades: baseDenom > 0 ? Number((totalOrderAmount / baseDenom).toFixed(2)) : 0,
      curve
    };
  });

  return { start, end, mode, results, fundingPeak: fundingPeak(commonDeposits) };
}
