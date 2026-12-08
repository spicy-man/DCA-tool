import { loadMarketSnapshot } from './data-client.mjs';

const snapshots = new Map(), seededRows = new Map(), loadingSymbols = new Set(), failedSymbols = new Set(), symbolEpochs = new Map(), listeners = new Set();
let globalEpoch = 0;

export const notifyMarketStoreChange = () => { for (const listener of listeners) listener(); };
export const onMarketStoreChange = listener => (listeners.add(listener), () => listeners.delete(listener));
export const getMarketSnapshot = symbol => snapshots.get(symbol) ?? null;
export const getMarketRows = symbol => snapshots.get(symbol)?.rows ?? seededRows.get(symbol) ?? null;
export const hasMarketSnapshot = symbol => snapshots.has(symbol);
export const isMarketLoading = symbol => loadingSymbols.has(symbol);
export const clearFailedMarketSymbols = () => failedSymbols.clear();

function commitEntry(symbol, rows, notify, apply) {
  const prevRows = getMarketRows(symbol);
  symbolEpochs.set(symbol, (symbolEpochs.get(symbol) || 0) + 1);
  loadingSymbols.delete(symbol);
  failedSymbols.delete(symbol);
  apply();
  if (notify && prevRows !== rows) notifyMarketStoreChange();
}

export function setMarketSnapshot(symbol, data, { notify = true } = {}) {
  commitEntry(symbol, data?.rows, notify, () => { snapshots.set(symbol, data); seededRows.delete(symbol); });
}

export function seedMarketRows(symbol, rows, { notify = true } = {}) {
  if (rows?.length && !snapshots.has(symbol)) commitEntry(symbol, rows, notify, () => seededRows.set(symbol, rows));
}

export function invalidateMarketSymbol(symbol) {
  symbolEpochs.set(symbol, (symbolEpochs.get(symbol) || 0) + 1);
  snapshots.delete(symbol); seededRows.delete(symbol); loadingSymbols.delete(symbol); failedSymbols.delete(symbol);
  notifyMarketStoreChange();
}

export function invalidateAllMarketSnapshots({ notify = true } = {}) {
  globalEpoch++;
  snapshots.clear(); seededRows.clear(); loadingSymbols.clear(); failedSymbols.clear();
  if (notify) notifyMarketStoreChange();
}

export function ensureMarketSnapshots(symbols) {
  if (typeof fetch !== 'function') return;
  for (const symbol of symbols) {
    if (getMarketRows(symbol)?.length || loadingSymbols.has(symbol) || failedSymbols.has(symbol)) continue;
    loadingSymbols.add(symbol);
    const epoch = globalEpoch, symbolEpoch = symbolEpochs.get(symbol) || 0;
    const isStale = () => epoch !== globalEpoch || symbolEpoch !== (symbolEpochs.get(symbol) || 0);
    loadMarketSnapshot(symbol)
      .then(snap => {
        if (isStale() || getMarketRows(symbol)?.length) return;
        if (snap?.rows?.length) snapshots.set(symbol, snap); else failedSymbols.add(symbol);
      })
      .catch(() => { if (!isStale() && !getMarketRows(symbol)?.length) failedSymbols.add(symbol); })
      .finally(() => { if (!isStale()) { loadingSymbols.delete(symbol); notifyMarketStoreChange(); } });
  }
}
