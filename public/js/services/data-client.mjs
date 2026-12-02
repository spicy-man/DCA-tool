import { parseCSV } from '../domain/sentiment.mjs';
import { filterMarketHistory } from '../domain/market.mjs';
import { getFundGroup } from '../domain/funds.mjs';
import { isEn } from '../i18n/index.mjs';

export async function loadFundSnapshot(groupId = 'nasdaq100') {
  const group = getFundGroup(groupId);
  const response = await fetch('./data/' + group.snapshotFile, { cache: 'no-store' });
  if (!response.ok) throw Error(isEn() ? 'No fund snapshot available' : '暂无基金快照，请运行每日基金更新');
  const value = await response.json();
  if (value.version !== 1 || !Array.isArray(value.rows) || (value.groupId && value.groupId !== group.id)) throw Error(isEn() ? 'Invalid fund snapshot format' : '基金快照格式无效');
  return value;
}

// URLs resolve relative to the page, so both localhost and GitHub Pages subpaths work.
export async function loadSentimentRows() {
  const response = await fetch('./data/fear-greed.csv', { cache: 'no-store' });
  if (!response.ok) throw Error(isEn() ? 'Unable to load local F&G data' : '无法读取本地数据');
  return parseCSV(await response.text());
}

export async function loadMarketSnapshot(symbol) {
  const response = await fetch('./data/' + symbol.toLowerCase() + '.json', { cache: 'no-store' });
  if (!response.ok) throw Error(isEn() ? 'Market data not ready yet; click Refresh Data' : '本地行情尚未就绪，请点击“更新数据”');
  const data = await response.json();
  if (data.symbol !== symbol || !data.rows?.length) throw Error(isEn() ? 'Invalid market data format' : '行情文件格式无效');
  data.rows = filterMarketHistory(symbol, data.rows);
  if (!data.rows.length) throw Error(isEn() ? 'No valid post-conversion market history' : '暂无当前基金改制后的有效行情');
  return data;
}

export async function getDeploymentInfo() {
  try {
    const response = await fetch('./deployment.json', { cache: 'no-store' });
    if (!response.ok) return { mode: 'static', version: null };
    const payload = await response.json();
    const version = typeof payload?.version === 'string' && payload.version.trim()
      ? payload.version.trim()
      : null;
    return {
      mode: payload?.mode === 'local' ? 'local' : 'static',
      version
    };
  } catch {
    return { mode: 'static', version: null };
  }
}

export async function loadSourceHealth() {
  const response = await fetch('./data/status.json', { cache: 'no-store' });
  return response.ok ? response.json() : null;
}

export async function requestSourceRefresh() {
  const response = await fetch('./api/refresh', { method: 'POST' });
  const fallbackError = isEn() ? 'Refresh failed; local data preserved' : '更新失败，已保留本地数据';
  let result = null;
  if (typeof response.json === 'function') {
    try {
      result = await response.json();
    } catch {
      throw Error(fallbackError);
    }
  } else if (typeof response.text === 'function') {
    const text = await response.text();
    try {
      result = text ? JSON.parse(text) : null;
    } catch {
      throw Error(fallbackError);
    }
  }
  if (!response.ok) throw Error(result?.error || fallbackError);
  return result;
}
