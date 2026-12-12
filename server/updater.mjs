import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { fetchPublicText, yahooURL } from './network.mjs';
import { normalizeYahoo, SYMBOLS, validSymbol, filterMarketHistory, HISTORY_STARTS, findMissingTradingDays } from '../public/js/domain/market.mjs';
import { readCustomSymbols, writeCustomSymbolsWithStatus, syncRequestedComplete, isReservedSymbolFile, restoreSnapshotFile } from './symbols.mjs';
import { parseCSV, rating, OFFICIAL_START, SOURCE_CNN, SOURCE_HISTORY, SOURCE_FALLBACK } from '../public/js/domain/sentiment.mjs';
import { isStatusComplete, isSourceHealthy } from '../public/js/domain/data-health.mjs';
import { latestClosedSession } from '../public/js/domain/trading-calendar.mjs';
import { readOptional, readJsonOptional, backupFile, atomicWrite, preserveHistory, withDataLock } from './storage.mjs';
import { loadHistoricalSupplement, mergeHistoricalSupplement } from './sentiment-history.mjs';
import { fetchFundSnapshot } from './fund-quotes.mjs';
import { fetchFundPerformance } from './fund-performance.mjs';
import { FUND_GROUPS, getFundGroup } from '../public/js/domain/funds.mjs';
import { readBuiltinDataText, readBuiltinDataJson, readMergedStatus } from './data-layer.mjs';

export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../public/data/', import.meta.url));
export const LOCAL_DATA_DIR = fileURLToPath(new URL('../.local-data/', import.meta.url));
export const ARCHIVE_URL = 'https://raw.githubusercontent.com/whit3rabbit/fear-greed-data/main/fear-greed.csv';
export const CNN_URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata/2021-02-01';

const pending = new Map();
const latestDateStr = (groups, field) => groups.map(g => g[field]).filter(v => typeof v === 'string' && v).sort().at(-1) ?? null;

export function summarizeFundGroups(groups) {
  const fundErrors = groups.map(g => g.error).filter(Boolean);
  return {
    ok: groups.every(g => g.ok !== false),
    checkedAt: latestDateStr(groups, 'checkedAt'),
    count: groups.reduce((sum, g) => sum + g.count, 0),
    performanceDate: latestDateStr(groups, 'performanceDate'),
    performanceOk: groups.every(g => g.performanceOk !== false),
    performanceComplete: groups.every(g => g.performanceOk !== false && g.performanceComplete !== false),
    ...(fundErrors.length ? { error: fundErrors.join('；') } : {})
  };
}

async function updateFundGroup({ dataDir, baseDataDir = null, fetchText = fetchPublicText, now = Date.now() }, group) {
  const file = path.join(dataDir, group.snapshotFile);
  const previous = await readBuiltinDataJson(dataDir, baseDataDir, group.snapshotFile);
  let next;
  try {
    next = await fetchFundSnapshot({ fetchText, now, previous, funds: group.funds });
    next.performance = await fetchFundPerformance({
      fetchText, now, previous: previous?.performance,
      quoteDate: next.rows.map(row => row.quoteDate).sort()[0], funds: group.funds,
      benchmarkSymbol: group.benchmark.symbol,
      loadBenchmarkSnapshot: async () => {
        const text = await readBuiltinDataText(dataDir, baseDataDir, (group.homeSymbol || group.benchmark.symbol).toLowerCase() + '.json');
        return text ? JSON.parse(text) : null;
      }
    });
  } catch {
    next = {
      ...(previous || { version: 1, source: '东方财富 / 天天基金', rows: [], checkedAt: null }),
      ok: false, lastAttemptAt: new Date(now).toISOString(), error: '本次基金更新失败，已保留上次有效快照'
    };
  }
  next.groupId = group.id;
  await atomicWrite(file, JSON.stringify(next, null, 2) + '\n');
  return next;
}

async function updateFunds(options) {
  const groups = options.group ? [getFundGroup(options.group)] : Object.values(FUND_GROUPS);
  const snapshots = [];
  for (const group of groups) snapshots.push(await updateFundGroup(options, group));
  return {
    ...snapshots[0],
    complete: snapshots.every(s => s.ok && s.performance?.ok && s.performance?.complete),
    groups: snapshots.map(s => ({
      groupId: s.groupId, ok: s.ok, count: s.rows.length, checkedAt: s.checkedAt ?? null,
      performanceDate: s.performance?.endDate, performanceOk: s.performance?.ok ?? null,
      performanceComplete: s.performance?.complete, error: s.error || s.performance?.error
    }))
  };
}

export function refreshFunds(options = {}) {
  const dataDir = path.resolve(options.dataDir || DEFAULT_DATA_DIR);
  const baseDataDir = options.baseDataDir ? path.resolve(options.baseDataDir) : null;
  return withDataLock(dataDir, async () => {
    const status = await readMergedStatus(dataDir, baseDataDir) || { version: 1, complete: false, results: [] };
    return updateFundsAndStatus({ ...options, dataDir, baseDataDir, now: options.now ?? Date.now() }, status);
  });
}

const legacySentimentSource = date => (date >= OFFICIAL_START ? SOURCE_CNN : SOURCE_HISTORY);
const csv = rows => {
  const includeSource = rows.some(r => r.source && r.source !== legacySentimentSource(r.date));
  const header = includeSource ? 'Date,Fear Greed,Rating,Source\n' : 'Date,Fear Greed,Rating\n';
  return header + rows.map(r => (includeSource
    ? [r.date, r.score, r.label || rating(r.score), r.source || legacySentimentSource(r.date)]
    : [r.date, r.score, r.label || rating(r.score)]).join(',')).join('\n') + '\n';
};

export function parseCNN(payload, now = Date.now()) {
  const entries = payload?.fear_and_greed_historical?.data;
  if (!Array.isArray(entries) || !entries.length) throw Error('CNN 缺少历史数据');
  const today = new Date(now).toISOString().slice(0, 10);
  // Match fetch_cnn.py (UTC dates) + build_combined.py (keep last entry per date); validate before dedup.
  const byDate = new Map();
  for (const entry of entries) {
    if (!Number.isFinite(entry?.x) || !Number.isFinite(entry?.y) || !Number.isFinite(new Date(entry.x).getTime()) ||
        entry.y < 0 || entry.y > 100) throw Error('CNN 日期或分数无效');
    const date = new Date(entry.x).toISOString().slice(0, 10);
    if (date > today) throw Error('指数数据包含未来日期');
    const rawLabel = typeof entry.rating === 'string' ? entry.rating.replace(/[\r\n,]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (date >= OFFICIAL_START) {
      byDate.set(date, { date, score: entry.y, label: rawLabel || rating(entry.y), source: SOURCE_CNN });
    }
  }
  const rows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) throw Error('CNN 没有可用历史数据');
  return rows;
}

function validateSentimentAge(rows, now) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (rows.at(-1).date > today) throw Error('指数数据包含未来日期');
  if ((Date.parse(today) - Date.parse(rows.at(-1).date)) / 86400000 > 7) throw Error('指数数据已超过 7 天未更新');
}

async function retry(task, wait) {
  try {
    return await task();
  } catch (error) {
    // Never attempt to work around an explicit access denial or rate limit.
    if (/\b(401|403|418|429)\b/.test(error.message)) throw error;
    await wait(1500);
    return task();
  }
}

const readMarketJson = (dataDir, baseDataDir, symbol) => {
  const fileName = symbol.toLowerCase() + '.json';
  return SYMBOLS.includes(symbol)
    ? readBuiltinDataJson(dataDir, baseDataDir, fileName)
    : readJsonOptional(path.join(dataDir, fileName));
};

async function snapshot(dataDir, symbol, now = Date.now(), baseDataDir = null) {
  if (symbol === 'Fear & Greed') {
    const text = await readBuiltinDataText(dataDir, baseDataDir, 'fear-greed.csv');
    if (!text) return null;
    const today = new Date(now).toISOString().slice(0, 10);
    const rows = parseCSV(text).filter(row => row.date <= today);
    return rows.length ? { date: rows.at(-1).date, count: rows.length } : null;
  }
  const data = await readMarketJson(dataDir, baseDataDir, symbol);
  if (!data) return null;
  if (data.symbol !== symbol || !data.rows?.length) throw Error('本地行情格式无效');
  const rows = filterMarketHistory(symbol, data.rows);
  const missingDates = SYMBOLS.includes(symbol) ? findMissingTradingDays(rows) : [];
  return { date: data.anchorDate, count: rows.length, ...(missingDates.length ? { missingDates } : {}) };
}

async function updateETF(symbol, { dataDir, baseDataDir = null, fetchText, now }) {
  const file = path.join(dataDir, symbol.toLowerCase() + '.json');
  const previous = await readMarketJson(dataDir, baseDataDir, symbol);
  let text;
  try {
    text = await fetchText(yahooURL(symbol));
  } catch (error) {
    error.publicMessage = sourceFailure('Yahoo Finance', error) + '；已保留上次有效数据';
    throw error;
  }
  let next, incompleteDates, missingDates;
  const latest = latestClosedSession(now, 0);
  try {
    const payload = JSON.parse(text);
    next = normalizeYahoo(payload, symbol, now);
    const result = payload.chart.result[0], completeDates = new Set(next.rows.map(r => r.date));
    incompleteDates = (result.timestamp || []).flatMap((timestamp, i) => {
      const date = new Date(timestamp * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      if (completeDates.has(date)) return [];
      const quote = result.indicators.quote[0];
      const values = [quote.open?.[i], quote.high?.[i], quote.low?.[i], quote.close?.[i], result.indicators.adjclose[0].adjclose?.[i]];
      return date <= latest && (!HISTORY_STARTS[symbol] || date >= HISTORY_STARTS[symbol]) && values.some(v => v == null) ? [date] : [];
    });
    if (previous?.rows) {
      const previousRows = filterMarketHistory(symbol, previous.rows);
      const tailIncomplete = new Set(incompleteDates.filter(date => date > next.anchorDate));
      if (tailIncomplete.size && previousRows.some(r => tailIncomplete.has(r.date))) {
        preserveHistory(previousRows.filter(r => !tailIncomplete.has(r.date)), next.rows);
        const retainedMissing = SYMBOLS.includes(symbol) ? findMissingTradingDays(previousRows) : [];
        return {
          date: previous.anchorDate, count: previousRows.length, source: 'Yahoo Finance', retained: true,
          ...(retainedMissing.length ? { missingDates: retainedMissing, warning: 'Yahoo 日线缺失交易日：' + retainedMissing.slice(-5).join('、') } : {})
        };
      }
      preserveHistory(previousRows, next.rows);
    }
    missingDates = SYMBOLS.includes(symbol) ? findMissingTradingDays(next.rows) : [];
  } catch (error) {
    const message = validationFailure('Yahoo Finance', error);
    error.publicMessage = message.includes('已保留') ? message : message + '；已保留上次有效数据';
    throw error;
  }
  await atomicWrite(file, JSON.stringify(next));
  const missingSet = new Set(missingDates), extraIncomplete = incompleteDates.filter(date => !missingSet.has(date)), warnings = [];
  if (missingDates.length) warnings.push('Yahoo 日线缺失交易日：' + missingDates.slice(-5).join('、'));
  if (extraIncomplete.length) warnings.push('Yahoo 日线价格或复权价格缺失：' + extraIncomplete.slice(-5).join('、'));
  return {
    date: next.anchorDate, count: next.rows.length, source: 'Yahoo Finance',
    ...(missingDates.length ? { missingDates } : {}),
    ...(warnings.length ? { warning: warnings.join('；') } : {})
  };
}

function sourceFailure(name, error) {
  const code = error.message.match(/\b([45]\d{2})\b/)?.[1];
  if (code) return name + ' 接口返回 ' + code;
  return name + (/timeout|timed out|超时/i.test(error.message) ? ' 请求超时' : ' 网络连接失败');
}

const VALIDATION_REASONS = new Set([
  '恢复存档缺少早期历史', 'CNN 缺少历史数据', 'CNN 日期或分数无效', 'CNN 没有可用历史数据',
  'CSV 列名不匹配', 'CSV 数据无效或日期重复', '没有可用数据',
  '上游缺失已有历史日期，已保留原数据', '指数数据包含未来日期', '指数数据已超过 7 天未更新',
  '缺少 2021 年以前历史存档，请先使用 archive 初始化',
  'Yahoo 行情标识或币种不匹配', '行情缺少 OHLC 或复权因子',
  '行情价格无效或日期重复', 'OHLC 范围异常', '成交量异常', '无完整交易日数据'
]);

function validationFailure(name, error) {
  // These diagnostics come from our parsers, never from an upstream response.
  const reason = error instanceof SyntaxError ? '响应不是有效 JSON'
    : VALIDATION_REASONS.has(error.message) ? error.message : '数据格式无效';
  return name + ' 数据校验失败：' + reason;
}

function sentimentFailure(warnings) {
  const error = Error('指数更新失败');
  // Only fixed diagnostics reach the public status; never expose raw network errors.
  error.publicMessage = warnings.join('；') + '；已保留本地数据';
  return error;
}

async function updateSentiment({ dataDir, baseDataDir = null, fetchText, now, sentimentSource, wait, recovering }) {
  const file = path.join(dataDir, 'fear-greed.csv');
  const saved = await readBuiltinDataText(dataDir, baseDataDir, 'fear-greed.csv');
  const today = new Date(now).toISOString().slice(0, 10);
  let previous = [];
  if (recovering) {
    // A bad row must not remove history that can still be read.
    for (const line of saved.split(/\r?\n/)) {
      if (!/^\d{4}-\d{2}-\d{2},/.test(line)) continue;
      const header = line.split(',').length === 4 ? 'Date,Fear Greed,Rating,Source' : 'Date,Fear Greed,Rating';
      try {
        const [row] = parseCSV(header + '\n' + line);
        if (row.date <= today) previous.push(row);
      } catch { /* The original bytes will be backed up before replacement. */ }
    }
  } else if (saved !== null) {
    try {
      previous = parseCSV(saved).filter(row => row.date <= today);
    } catch {
      throw sentimentFailure(['本地 fear-greed.csv 无法解析，请检查文件或运行 npm run update-data -- --recover-sentiment <数据目录>']);
    }
  }
  const supplement = await loadHistoricalSupplement();
  let selected, cnnNetworkFailed = false;
  const warnings = [];

  if (sentimentSource !== 'archive') {
    let text;
    try {
      text = await retry(() => fetchText(CNN_URL), wait);
    } catch (error) {
      cnnNetworkFailed = true;
      warnings.push(sourceFailure('CNN', error));
      if (sentimentSource === 'cnn') throw sentimentFailure(warnings);
    }
    if (!cnnNetworkFailed) {
      try {
        const tail = parseCNN(JSON.parse(text), now);
        preserveHistory(previous.filter(r => r.date >= tail[0].date), tail);
        if (!previous.some(r => r.date < OFFICIAL_START)) throw Error('缺少 2021 年以前历史存档，请先使用 archive 初始化');
        const rows = mergeHistoricalSupplement([...previous.filter(r => r.date < tail[0].date), ...tail], supplement);
        validateSentimentAge(rows, now);
        selected = { rows, source: 'CNN' };
      } catch (error) {
        throw sentimentFailure([validationFailure('CNN', error)]);
      }
    }
  }

  if (sentimentSource === 'archive' || (sentimentSource === 'auto' && cnnNetworkFailed)) {
    let text;
    try {
      text = await retry(() => fetchText(ARCHIVE_URL), wait);
    } catch (error) {
      throw sentimentFailure([...warnings, sourceFailure('备用存档', error)]);
    }
    try {
      const prevByDate = new Map(previous.map(row => [row.date, row]));
      const parsedArchive = parseCSV(text).map(row => {
        if (row.date < OFFICIAL_START) return { ...row, source: SOURCE_HISTORY };
        const prev = prevByDate.get(row.date);
        const keepOfficial = sentimentSource === 'auto' && prev?.source === SOURCE_CNN && prev?.score === row.score;
        return { ...row, source: keepOfficial ? SOURCE_CNN : SOURCE_FALLBACK };
      });
      if (recovering && parsedArchive[0].date >= OFFICIAL_START) throw Error('恢复存档缺少早期历史');
      const rows = mergeHistoricalSupplement(parsedArchive, supplement);
      validateSentimentAge(rows, now);
      preserveHistory(previous, rows);
      selected = { rows, source: 'whit3rabbit/fear-greed-data' };
    } catch (error) {
      throw sentimentFailure([...warnings, validationFailure('备用存档', error)]);
    }
  }

  const { rows, source } = selected;
  if (recovering) {
    try {
      await backupFile(file);
    } catch {
      throw sentimentFailure(['无法备份损坏的 fear-greed.csv，已停止恢复']);
    }
  }
  await atomicWrite(file, csv(rows));
  return {
    date: rows.at(-1).date, count: rows.length, source,
    ...(warnings.length ? { warning: warnings.join('；') + '；已使用 GitHub 存档' } : {})
  };
}

function buildSuccessEntry(symbol, value, expectedDate, checkedAt, last) {
  const { retained, ...rest } = value;
  const fresh = value.date >= expectedDate && !value.missingDates?.length;
  return {
    symbol, ...rest, ok: true, fresh,
    ...(value.date < expectedDate ? {
      message: (value.warning ? value.warning + '；' : '') + '来源有效数据截至 ' + value.date + '，尚缺 ' + expectedDate + ' 的完整数据'
    } : {}),
    expectedDate, checkedAt,
    lastSuccessAt: retained && last?.lastSuccessAt ? last.lastSuccessAt : checkedAt
  };
}

// Only explicit, directory-scoped recovery may replace an unreadable CSV.
export function recoverSentiment({ dataDir, fetchText, now, wait }) {
  const target = path.resolve(dataDir);
  return withDataLock(target, async () => {
    const saved = await readOptional(path.join(target, 'fear-greed.csv'));
    if (saved === null) throw Error('指定目录中没有 fear-greed.csv');
    try {
      parseCSV(saved);
    } catch {
      return run({ dataDir: target, fetchText, now, wait, sources: ['Fear & Greed'],
        sentimentSource: 'archive', recovering: true });
    }
    throw Error('fear-greed.csv 可正常解析，无需恢复');
  });
}

export function refreshAll(options = {}) {
  const dataDir = path.resolve(options.dataDir || DEFAULT_DATA_DIR);
  const baseDataDir = options.baseDataDir ? path.resolve(options.baseDataDir) : null;
  if (pending.has(dataDir)) return pending.get(dataDir);
  const promise = withDataLock(dataDir, () => run({ ...options, dataDir, baseDataDir, recovering: false })).finally(() => pending.delete(dataDir));
  pending.set(dataDir, promise);
  return promise;
}

export async function addCustomSymbol(symbol, options = {}) {
  if (!validSymbol(symbol) || isReservedSymbolFile(symbol)) throw Error('请输入有效的美股代码，例如 VOO、AAPL 或 BRK-B');
  const dataDir = path.resolve(options.dataDir || DEFAULT_DATA_DIR);
  const baseDataDir = options.baseDataDir ? path.resolve(options.baseDataDir) : null;
  const now = options.now ?? Date.now();
  return withDataLock(dataDir, async () => {
    const symbols = await readCustomSymbols(dataDir);
    if (SYMBOLS.includes(symbol) || symbols.includes(symbol)) return { symbol, symbols };
    if (symbols.length >= 30) throw Error('自定义标的最多支持 30 个');
    const cacheFile = path.join(dataDir, symbol.toLowerCase() + '.json');
    const prevCacheText = await readOptional(cacheFile);
    let value;
    try {
      value = await updateETF(symbol, { dataDir, fetchText: options.fetchText || fetchPublicText, now });
    } catch {
      throw Error('无法添加：请确认代码有效、属于美元美股股票或 ETF，并检查行情数据源连接');
    }
    const nextSymbols = [...symbols, symbol];
    try {
      await writeCustomSymbolsWithStatus(dataDir, nextSymbols, status => {
        const expectedDate = status.expectedDate || latestClosedSession(now);
        const entry = buildSuccessEntry(symbol, value, expectedDate, new Date(now).toISOString());
        status.results = [...(status.results || []).filter(r => r.symbol !== symbol), entry];
        status.complete = isStatusComplete(status.results, expectedDate, nextSymbols);
        syncRequestedComplete(status);
      }, { baseDataDir });
    } catch (error) {
      await restoreSnapshotFile(cacheFile, prevCacheText);
      throw error;
    }
    return { symbol, symbols: nextSymbols };
  });
}

async function run({
  dataDir, baseDataDir = null, fetchText = fetchPublicText, now = Date.now(), wait = sleep,
  skipFresh = false, catchUp = false, includeFunds = false, sources,
  recovering = false, sentimentSource = process.env.FEAR_GREED_SOURCE || 'auto'
}) {
  const customSymbols = await readCustomSymbols(dataDir);
  const symbols = [...SYMBOLS, ...customSymbols];
  sources = sources ? [...new Set([...sources, ...(SYMBOLS.every(s => sources.includes(s)) ? symbols : [])])] : ['Fear & Greed', ...symbols];
  if (!['auto', 'cnn', 'archive'].includes(sentimentSource)) throw Error('FEAR_GREED_SOURCE 必须为 auto、cnn 或 archive');
  if (!sources.length || sources.some(symbol => !['Fear & Greed', ...symbols].includes(symbol))) throw Error('更新来源无效');
  const expectedDate = latestClosedSession(now), checkedAt = new Date(now).toISOString();
  const old = await readMergedStatus(dataDir, baseDataDir, customSymbols);
  if (catchUp) {
    for (const symbol of ['Fear & Greed', ...symbols]) {
      if (sources.includes(symbol)) continue;
      if (!isSourceHealthy(old?.results?.find(r => r.symbol === symbol), expectedDate)) sources.push(symbol);
    }
  }
  const context = { dataDir, baseDataDir, fetchText, now, expectedDate, sentimentSource, wait, recovering };

  const results = await Promise.all(['Fear & Greed', ...symbols].map(async symbol => {
    const last = old?.results?.find(r => r.symbol === symbol);
    if (!sources.includes(symbol)) return last || { symbol, ok: false, fresh: false, date: null, checkedAt: null };
    try {
      const current = symbol === 'Fear & Greed' ? null : await snapshot(dataDir, symbol, now, baseDataDir);
      if (skipFresh && symbol !== 'Fear & Greed' && current?.date >= expectedDate && !current?.missingDates?.length &&
          last?.ok && last.fresh !== false && !last.missingDates?.length && last.date === current.date && last.expectedDate === expectedDate) {
        return { ...last, ...current, skipped: true };
      }
      const value = symbol === 'Fear & Greed' ? await updateSentiment(context) : await retry(() => updateETF(symbol, context), wait);
      return buildSuccessEntry(symbol, value, expectedDate, checkedAt, last);
    } catch (error) {
      let cached;
      try { cached = await snapshot(dataDir, symbol, now, baseDataDir); } catch {}
      return {
        symbol, ok: false, fresh: !!cached && cached.date >= expectedDate && !cached.missingDates?.length,
        ...cached, expectedDate, checkedAt, lastSuccessAt: last?.lastSuccessAt || null,
        source: last?.source || null, error: error.publicMessage || '更新失败，保留上次有效数据'
      };
    }
  }));

  const status = {
    version: 1, checkedAt, expectedDate, requestedSources: sources,
    requestedComplete: results.filter(r => sources.includes(r.symbol)).every(r => isSourceHealthy(r, expectedDate)),
    complete: isStatusComplete(results, expectedDate, customSymbols),
    results, ...(old?.funds ? { funds: old.funds } : {})
  };
  await atomicWrite(path.join(dataDir, 'status.json'), JSON.stringify(status, null, 2) + '\n');
  if (includeFunds) await updateFundsAndStatus({ dataDir, baseDataDir, fetchText, now }, status);
  return status;
}

// Both callers hold the data lock. A single-group refresh only replaces that group's result.
async function updateFundsAndStatus(options, status) {
  const funds = await updateFunds(options);
  const groups = options.group ? Object.keys(FUND_GROUPS).map(id =>
    funds.groups.find(g => g.groupId === id) || status.funds?.groups?.find(g => g.groupId === id)
  ).filter(Boolean) : funds.groups;
  const summary = summarizeFundGroups(groups);
  status.funds = {
    ok: summary.ok, complete: summary.ok && summary.performanceComplete && groups.length === Object.keys(FUND_GROUPS).length,
    checkedAt: summary.checkedAt, lastAttemptAt: new Date(options.now).toISOString(),
    performance: { ok: summary.performanceOk, complete: summary.performanceComplete, endDate: summary.performanceDate },
    ...(summary.error ? { error: summary.error } : {}),
    groups
  };
  await atomicWrite(path.join(options.dataDir, 'status.json'), JSON.stringify(status, null, 2) + '\n');
  return funds;
}
