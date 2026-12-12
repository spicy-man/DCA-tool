import { SYMBOLS } from './market.mjs';
import { allocateWeightedAmounts, validTotalAmount, validWeight } from './strategy-summary.mjs';

// Only these fields can leave the browser. Amounts require a separate opt-in.
export function reminderPlan(raw) {
  if (!raw || !['single', 'portfolio'].includes(raw.kind) || !['combined', 'kdFear'].includes(raw.strategy)
    || !Number.isInteger(raw.buyDay) || raw.buyDay < 1 || raw.buyDay > 31
    || !Number.isFinite(raw.fearThreshold) || raw.fearThreshold <= 0 || raw.fearThreshold > 95
    || !Number.isFinite(raw.tierFactor) || raw.tierFactor < 1 || raw.tierFactor > 3
    || !Array.isArray(raw.items) || !raw.items.length || raw.items.length > SYMBOLS.length
    || (raw.kind === 'single' && raw.items.length !== 1)
    || (raw.total !== undefined && !validTotalAmount(raw.total))) return null;
  const items = [], seen = new Set();
  for (const item of raw.items) {
    if (!item || !SYMBOLS.includes(item.symbol) || seen.has(item.symbol)
      || !validWeight(item.weight) || item.weight <= 0 || (raw.kind === 'single' && item.weight !== 100)
      || !Number.isSafeInteger(item.fearCount) || item.fearCount < 0) return null;
    seen.add(item.symbol);
    items.push({ symbol: item.symbol, weight: item.weight, fearCount: item.fearCount });
  }
  const { kind, strategy, buyDay, fearThreshold, tierFactor, total } = raw;
  const plan = { kind, strategy, buyDay, fearThreshold, tierFactor, items };
  if (total !== undefined) {
    plan.total = total;
    const amounts = planAmounts(plan);
    if (items.some(i => !validTotalAmount(amounts.get(i.symbol))
      || !Number.isFinite(amounts.get(i.symbol) * (3 ** 9 + i.fearCount)))) return null;
  }
  return plan;
}

export function planAmounts(plan) {
  if (plan.total === undefined) return new Map();
  return plan.kind === 'single' ? new Map([[plan.items[0].symbol, plan.total]])
    : allocateWeightedAmounts(plan.total, plan.items);
}

export const money = value => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function planTitle(plan, en) {
  const scope = plan.kind === 'portfolio' ? (en ? 'Portfolio' : '组合定投') : plan.items[0].symbol;
  const strategy = plan.strategy === 'kdFear' ? (en ? 'Weighted K' : '加权 K') : (en ? 'Dip pyramid' : '月跌幅金字塔');
  return scope + ' · ' + strategy;
}

export function planDetails(plan, en) {
  const parts = [en ? 'Day ' + plan.buyDay : '每月 ' + plan.buyDay + ' 日'];
  if (plan.strategy === 'kdFear') parts.push((en ? 'Factor ' : '分档系数 ') + plan.tierFactor);
  if (plan.items.some(i => i.fearCount)) parts.push('F&G < ' + plan.fearThreshold);
  return parts.join(' · ');
}
