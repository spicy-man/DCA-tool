import { appEvents, events } from '../../services/events.mjs';
import { normalizeStatusStrategy } from '../../domain/signal-view.mjs';
import { validTotalAmount, validWeight } from '../../domain/strategy-summary.mjs';
import { readStorage, writeStorage } from '../../ui/format.mjs';

const $ = id => document.getElementById(id);
const storageKey = 'seeker.pyramid.v1';
const symbolStorageKey = 'seeker.symbol.v1';
const strategyViewKey = 'seeker.strategyView.v1';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const STRATEGY_DEFAULTS = Object.freeze({
  buyDay: 1, baseAmount: 2000, enabled: true, fearThreshold: 10, fearBuyCount: 0, fearEnabled: false
});

let strategyParams = { ...STRATEGY_DEFAULTS };
let fallback = { baseAmount: STRATEGY_DEFAULTS.baseAmount, fearBuyCount: 0, fearEnabled: false };
let bySymbol = {};
let allocation = { totalAmount: STRATEGY_DEFAULTS.baseAmount, weights: {}, fearEnabled: {}, plan: 'kdFear' };
let viewStrategy = 'kdFear';
let sentimentRows = [];
const sentimentListeners = new Set();

export const onSentimentChange = listener => (sentimentListeners.add(listener), () => sentimentListeners.delete(listener));
export const validBaseAmount = v => Number.isFinite(v) && (v === 0 || (v >= 0.01 && Number.isFinite(v * 3 ** 9)));
export const validFearBuyCount = (c, base) => Number.isSafeInteger(c) && c >= 1 && Number.isFinite(base * c);
export const validAllocationFearCount = (raw, base) => raw.trim() !== '' && (Number(raw) === 0 || validFearBuyCount(Number(raw), base));
export const normalizeAllocationPlan = p => (p === 'pyramidFear' || p === 'combined' ? 'combined' : 'kdFear');
export const activeSymbol = (fb = 'SPY') => $('symbol')?.value || fb;

const pickSafeEntries = (obj, accept) => {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) if (!UNSAFE_KEYS.has(k) && accept(v)) out[k] = v;
  return out;
};

function normalizeSymbolEntry(entry, baseFallback) {
  if (!entry || !validBaseAmount(entry.baseAmount)) return null;
  const hasFear = validFearBuyCount(entry.fearBuyCount, entry.baseAmount);
  return {
    baseAmount: entry.baseAmount,
    fearBuyCount: hasFear ? entry.fearBuyCount : baseFallback.fearBuyCount,
    fearEnabled: typeof entry.fearEnabled === 'boolean' ? entry.fearEnabled : (hasFear || baseFallback.fearEnabled)
  };
}

export function symbolParams(symbol) {
  const entry = symbol && bySymbol[symbol];
  const baseAmount = entry && validBaseAmount(entry.baseAmount) ? entry.baseAmount : fallback.baseAmount;
  const fearBuyCount = entry && validFearBuyCount(entry.fearBuyCount, baseAmount) ? entry.fearBuyCount
    : (validFearBuyCount(fallback.fearBuyCount, baseAmount) ? fallback.fearBuyCount : STRATEGY_DEFAULTS.fearBuyCount);
  const fearEnabled = entry && typeof entry.fearEnabled === 'boolean' ? entry.fearEnabled : fallback.fearEnabled;
  return { baseAmount, fearBuyCount, fearEnabled };
}

export function saveStrategySettings() {
  writeStorage(storageKey, JSON.stringify({ ...strategyParams, ...fallback, bySymbol, allocation }));
}

export function syncControlsForSymbol(symbol, { notify = true } = {}) {
  strategyParams = { ...strategyParams, ...symbolParams(symbol) };
  if ($('buy-day')) $('buy-day').value = strategyParams.buyDay;
  if ($('base-amount')) $('base-amount').value = strategyParams.baseAmount;
  if ($('fear-threshold')) $('fear-threshold').value = strategyParams.fearThreshold;
  if ($('fear-buy-count')) $('fear-buy-count').value = strategyParams.fearEnabled ? strategyParams.fearBuyCount : 0;
  if ($('signals-enabled')) $('signals-enabled').checked = strategyParams.enabled;
  if ($('signal-error')) $('signal-error').textContent = '';
  if (notify) appEvents.dispatchEvent(new CustomEvent(events.symbolSettings));
}

export const signalSettings = () => ({ ...strategyParams });
export const getSignalStrategy = () => viewStrategy;
export function setSignalStrategy(next) { viewStrategy = normalizeStatusStrategy(next); writeStorage(strategyViewKey, viewStrategy); }
export const getAllocationState = () => allocation;
export const setAllocationState = next => { allocation = next; };
export const setSymbolParams = (symbol, entry) => { bySymbol[symbol] = entry; };
export const setStrategyParams = next => { strategyParams = next; };
export const getSentimentRows = () => sentimentRows;
export function setSignalSentiment(rows, { notify = true } = {}) {
  sentimentRows = rows;
  for (const listener of sentimentListeners) listener();
  if (notify) appEvents.dispatchEvent(new CustomEvent(events.strategySettings));
}

export function loadStrategySettings() {
  strategyParams = { ...STRATEGY_DEFAULTS };
  fallback = { baseAmount: STRATEGY_DEFAULTS.baseAmount, fearBuyCount: STRATEGY_DEFAULTS.fearBuyCount, fearEnabled: STRATEGY_DEFAULTS.fearEnabled };
  bySymbol = {};
  allocation = { totalAmount: STRATEGY_DEFAULTS.baseAmount, weights: {}, fearEnabled: {}, plan: 'kdFear' };
  viewStrategy = normalizeStatusStrategy(readStorage(strategyViewKey));

  let initialSymbol = $('symbol')?.value || 'SPY';
  try {
    const savedSymbol = readStorage(symbolStorageKey);
    if (savedSymbol && Array.from($('symbol')?.options || []).some(o => o.value === savedSymbol)) initialSymbol = savedSymbol;
    const saved = JSON.parse(readStorage(storageKey));
    if (saved && Number.isInteger(saved.buyDay) && saved.buyDay >= 1 && saved.buyDay <= 31 && validBaseAmount(saved.baseAmount)) {
      fallback = normalizeSymbolEntry(saved, STRATEGY_DEFAULTS);
      strategyParams = {
        ...STRATEGY_DEFAULTS,
        buyDay: saved.buyDay,
        ...fallback,
        enabled: saved.enabled !== false,
        fearThreshold: Number.isFinite(saved.fearThreshold) && saved.fearThreshold > 0 && saved.fearThreshold <= 95 ? saved.fearThreshold : 10
      };
      bySymbol = pickSafeEntries(saved.bySymbol, e => Boolean(normalizeSymbolEntry(e, fallback)));
      for (const sym of Object.keys(bySymbol)) bySymbol[sym] = normalizeSymbolEntry(bySymbol[sym], fallback);

      const fallbackTotal = validTotalAmount(fallback.baseAmount) ? fallback.baseAmount : STRATEGY_DEFAULTS.baseAmount;
      const alloc = saved.allocation && typeof saved.allocation === 'object' ? saved.allocation : null;
      allocation = alloc ? {
        totalAmount: validTotalAmount(alloc.totalAmount) ? alloc.totalAmount : fallbackTotal,
        weights: pickSafeEntries(alloc.weights, validWeight),
        fearEnabled: pickSafeEntries(alloc.fearEnabled, v => typeof v === 'boolean'),
        plan: normalizeAllocationPlan(alloc.plan)
      } : { totalAmount: fallbackTotal, weights: {}, fearEnabled: {}, plan: 'kdFear' };
    }
  } catch {}

  strategyParams = { ...strategyParams, ...symbolParams(initialSymbol) };
  return strategyParams;
}
