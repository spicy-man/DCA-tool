import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { sessionClose } from '../public/js/domain/trading-calendar.mjs';
import { SYMBOLS } from '../public/js/domain/market.mjs';
import { FUND_GROUPS } from '../public/js/domain/funds.mjs';
import { atomicWrite, readOptional } from './storage.mjs';

export const MARKET_SNAPSHOT_FILES = Object.freeze(['fear-greed.csv', ...SYMBOLS.map(s => s.toLowerCase() + '.json')]);
export const FUND_SNAPSHOT_FILES = Object.freeze(Object.values(FUND_GROUPS).map(g => g.snapshotFile));
export const MARKET_FLOAT_ABS_TOL = 1e-6;
export const MARKET_FLOAT_REL_TOL = 5e-6;
const MARKET_FLOAT_FIELDS = new Set([
  'sourceOpen', 'sourceHigh', 'sourceLow', 'sourceClose',
  'adjClose', 'factor', 'open', 'high', 'low', 'close'
]);

const normalizeEol = text => (text == null ? text : text.replaceAll('\r\n', '\n'));
const parseJson = text => { try { return JSON.parse(text); } catch { return null; } };

function parseChangedPair(previousText, nextText) {
  if (nextText === null || nextText === undefined) return { resolved: false };
  if (previousText === null || previousText === undefined) return { resolved: true };
  if (normalizeEol(previousText) === normalizeEol(nextText)) return { resolved: false };
  const previous = parseJson(previousText), next = parseJson(nextText);
  if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object') return { resolved: true };
  return { previous, next };
}

function approxEqualNumber(a, b) {
  if (a === b) return true;
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return false;
  const diff = Math.abs(a - b);
  return diff <= MARKET_FLOAT_ABS_TOL || diff / Math.max(Math.abs(a), Math.abs(b)) <= MARKET_FLOAT_REL_TOL;
}

function rowsSubstantivelyEqual(prevRows, nextRows) {
  if (!Array.isArray(prevRows) || !Array.isArray(nextRows) || prevRows.length !== nextRows.length) return false;
  for (let i = 0; i < prevRows.length; i++) {
    const prevRow = prevRows[i], nextRow = nextRows[i];
    if (!prevRow || !nextRow || typeof prevRow !== 'object' || typeof nextRow !== 'object') return false;
    const prevKeys = Object.keys(prevRow);
    if (prevKeys.length !== Object.keys(nextRow).length) return false;
    for (const key of prevKeys) {
      if (!Object.prototype.hasOwnProperty.call(nextRow, key)) return false;
      const equal = MARKET_FLOAT_FIELDS.has(key)
        ? approxEqualNumber(prevRow[key], nextRow[key])
        : isDeepStrictEqual(prevRow[key], nextRow[key]);
      if (!equal) return false;
    }
  }
  return true;
}

/**
 * 判断美股行情 JSON 快照相对基准是否存在除 fetchedAt 与 Yahoo float32 级微抖动外的实质变化。
 */
export function hasSubstantiveMarketChange(previousText, nextText) {
  const pair = parseChangedPair(previousText, nextText);
  if ('resolved' in pair) return pair.resolved;
  const { previous, next } = pair;
  if (!Array.isArray(previous.rows) || !Array.isArray(next.rows)) return true;

  const { fetchedAt: _pf, anchorFactor: prevAnchorFactor, rows: prevRows, ...prevMeta } = previous;
  const { fetchedAt: _nf, anchorFactor: nextAnchorFactor, rows: nextRows, ...nextMeta } = next;
  if (!isDeepStrictEqual(prevMeta, nextMeta)) return true;
  if (prevAnchorFactor !== nextAnchorFactor && !approxEqualNumber(prevAnchorFactor, nextAnchorFactor)) return true;
  return !rowsSubstantivelyEqual(prevRows, nextRows);
}

function normalizeFundSnapshot(snapshot, previous) {
  const prevRowsByCode = new Map((previous?.rows || []).map(row => [row.code, row]));
  const rows = (snapshot.rows || []).map(({ profileCheckedAt, ...rest }) => {
    const prevRow = prevRowsByCode.get(rest.code);
    // Eastmoney post-close CDN nodes can jitter `shares` even when quoteDate/quoteTime have not changed.
    if (prevRow && prevRow.quoteDate === rest.quoteDate && prevRow.quoteTime === rest.quoteTime) delete rest.shares;
    return rest;
  });
  const { checkedAt, lastAttemptAt, performance, ...rest } = snapshot;
  const cleanPerf = performance ? (({ checkedAt: _c, lastAttemptAt: _l, ...p }) => p)(performance) : null;
  return { ...rest, rows, performance: cleanPerf };
}

/**
 * 判断国内场内 ETF 快照相对基准是否存在除时间戳及停盘后份额节点抖动外的实质变化。
 */
export function hasSubstantiveFundChange(previousText, nextText) {
  const pair = parseChangedPair(previousText, nextText);
  if ('resolved' in pair) return pair.resolved;
  const { previous, next } = pair;
  if (previous.ok !== true || next.ok !== true) return true;
  if (previous.performance?.ok !== true || next.performance?.ok !== true) return true;
  return !isDeepStrictEqual(normalizeFundSnapshot(previous, previous), normalizeFundSnapshot(next, previous));
}

function normalizeStatusSnapshot(status) {
  const { checkedAt, requestedSources, requestedComplete, funds, results, ...rest } = status;
  const cleanFunds = funds ? (({ checkedAt: _fc, lastAttemptAt: _fa, groups, ...f }) => ({
    ...f,
    ...(Array.isArray(groups) ? { groups: groups.map(({ checkedAt: _gc, ...g }) => g) } : {})
  }))(funds) : undefined;
  return {
    ...rest,
    ...(cleanFunds ? { funds: cleanFunds } : {}),
    results: (results || []).map(({ checkedAt, lastSuccessAt, ...entry }) => {
      // The first post-close check releases the score to reminder-signals.json
      // even when the numeric value has not changed since the intraday poll.
      if (entry.symbol === 'Fear & Greed' && /^\d{4}-\d{2}-\d{2}$/.test(entry.date)) {
        entry.closedForReminders = Date.parse(lastSuccessAt || checkedAt) >= sessionClose(entry.date);
      }
      return entry;
    })
  };
}

/**
 * 判断 status.json 相对基准是否存在除轮询时间戳和调度子集字段外的实质状态变化。
 */
export function hasSubstantiveStatusChange(previousText, nextText, hasMarketDataChanges = false) {
  if (nextText === null || nextText === undefined) return false;
  if (hasMarketDataChanges) return true;
  const pair = parseChangedPair(previousText, nextText);
  if ('resolved' in pair) return pair.resolved;
  if (pair.previous.complete !== true || pair.next.complete !== true) return true;
  return !isDeepStrictEqual(normalizeStatusSnapshot(pair.previous), normalizeStatusSnapshot(pair.next));
}

/**
 * 在提交前还原仅包含轮询时间戳或非实质抖动的快照文件，减少无意义提交与部署。
 */
export async function pruneRedundantSnapshotWrites({ dataDir, readBaseline, restoreBaseline }) {
  const reverted = [], kept = [];
  let marketChanged = false;

  async function checkFile(name, { isSubstantive, onKeep, trackChanged }) {
    const file = path.join(dataDir, name);
    const currentText = await readOptional(file);
    if (currentText === null) return;
    const baselineText = await readBaseline(name);
    if (baselineText !== null && normalizeEol(currentText) === normalizeEol(baselineText)) return;
    if (baselineText !== null && !isSubstantive(baselineText, currentText)) {
      if (restoreBaseline) await restoreBaseline(name, baselineText);
      else await atomicWrite(file, baselineText);
      reverted.push(name);
      return;
    }
    if (trackChanged) marketChanged = true;
    if (onKeep()) kept.push(name);
  }

  for (const name of MARKET_SNAPSHOT_FILES) {
    await checkFile(name, {
      isSubstantive: (prev, next) => !name.endsWith('.json') || hasSubstantiveMarketChange(prev, next),
      onKeep: () => name.endsWith('.json'),
      trackChanged: true
    });
  }
  for (const name of FUND_SNAPSHOT_FILES) {
    await checkFile(name, { isSubstantive: hasSubstantiveFundChange, onKeep: () => true });
  }
  await checkFile('status.json', {
    isSubstantive: (prev, next) => hasSubstantiveStatusChange(prev, next, marketChanged),
    onKeep: () => true
  });

  return { marketChanged, reverted, kept };
}

export function readGitHeadSnapshot(name, cwd = process.cwd()) {
  try {
    return execFileSync('git', ['show', `HEAD:public/data/${name}`], {
      cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
      windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
}
