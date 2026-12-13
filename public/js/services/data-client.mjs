import { parseCSV } from '../domain/sentiment.mjs';
import { filterMarketHistory } from '../domain/market.mjs';
import { getFundGroup } from '../domain/funds.mjs';
import { bi } from '../i18n/index.mjs';

let cachedDataBaseUrl = null;

function normalizeDataBaseUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^https?:\/\/[^/\s]+/i.test(trimmed) ? trimmed : null;
}

export function setDataBaseUrl(url) {
  cachedDataBaseUrl = normalizeDataBaseUrl(url);
}

async function fetchData(file) {
  if (!cachedDataBaseUrl) return fetch(`./data/${file}`, { cache: 'no-store' });
  try {
    const opts = { cache: 'no-store' };
    if (typeof AbortSignal?.timeout === 'function') opts.signal = AbortSignal.timeout(8000);
    const res = await fetch(`${cachedDataBaseUrl}/data/${file}`, opts);
    if (res.ok) return res;
  } catch {}
  return fetch(`./data/${file}`, { cache: 'no-store' });
}

export async function loadFundSnapshot(groupId = 'nasdaq100') {
  const group = getFundGroup(groupId);
  const res = await fetchData(group.snapshotFile);
  if (!res.ok) throw Error(bi('暂无基金快照，请运行每日基金更新', 'No fund snapshot available'));
  const value = await res.json();
  if (value.version !== 1 || !Array.isArray(value.rows) || (value.groupId && value.groupId !== group.id)) {
    throw Error(bi('基金快照格式无效', 'Invalid fund snapshot format'));
  }
  return value;
}

export async function loadSentimentRows() {
  const res = await fetchData('fear-greed.csv');
  if (!res.ok) throw Error(bi('无法读取本地数据', 'Unable to load local F&G data'));
  return parseCSV(await res.text());
}

export async function loadMarketSnapshot(symbol) {
  const res = await fetchData(symbol.toLowerCase() + '.json');
  if (!res.ok) throw Error(bi('本地行情尚未就绪，请点击“更新数据”', 'Market data not ready yet; click Refresh Data'));
  const data = await res.json();
  if (data.symbol !== symbol || !data.rows?.length) throw Error(bi('行情文件格式无效', 'Invalid market data format'));
  data.rows = filterMarketHistory(symbol, data.rows);
  if (!data.rows.length) throw Error(bi('暂无当前基金改制后的有效行情', 'No valid post-conversion market history'));
  return data;
}

export async function getDeploymentInfo() {
  try {
    const res = await fetch('./deployment.json', { cache: 'no-store' });
    if (!res.ok) {
      cachedDataBaseUrl = null;
      return { mode: 'static', version: null };
    }
    const payload = await res.json();
    const mode = payload?.mode === 'local' ? 'local' : 'static';
    const version = typeof payload?.version === 'string' && payload.version.trim() ? payload.version.trim() : null;
    const dataBaseUrl = mode === 'local' ? null : normalizeDataBaseUrl(payload?.dataBaseUrl);
    cachedDataBaseUrl = dataBaseUrl;
    return { mode, version, ...(dataBaseUrl ? { dataBaseUrl } : {}) };
  } catch {
    cachedDataBaseUrl = null;
    return { mode: 'static', version: null };
  }
}

export async function loadSourceHealth() {
  try {
    const res = await fetchData('status.json');
    return res.ok ? res.json() : null;
  } catch {
    return null;
  }
}

export async function requestSourceRefresh() {
  const res = await fetch('./api/refresh', { method: 'POST' });
  const fallbackError = bi('更新失败，已保留本地数据', 'Refresh failed; local data preserved');
  let result = null;
  try {
    result = typeof res.json === 'function' ? await res.json() : (typeof res.text === 'function' ? ((t => (t ? JSON.parse(t) : null))(await res.text())) : null);
  } catch { throw Error(fallbackError); }
  if (!res.ok) throw Error(result?.error || fallbackError);
  return result;
}
