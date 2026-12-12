import { latestClosedSession } from './trading-calendar.mjs';
import { SYMBOLS } from './market.mjs';
import { FUND_GROUPS } from './funds.mjs';

const timeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
});

export const BUILTIN_SOURCES = Object.freeze(['Fear & Greed', ...SYMBOLS]);
const isSourceRecord = r => Boolean(r && typeof r === 'object' && typeof r.symbol === 'string');

export const isSourceFresh = (r, expectedDate) =>
  Boolean(expectedDate && r && r.fresh !== false && !r.missingDates?.length && r.date && r.date >= expectedDate);

export const isSourceHealthy = (r, expectedDate) => Boolean(r?.ok && isSourceFresh(r, expectedDate));

export function isFundsHealthy(funds) {
  if (!funds) return true;
  if (funds.ok === false || funds.complete === false || funds.performance?.ok === false || funds.performance?.complete === false) return false;
  return !Array.isArray(funds.groups) || funds.groups.every(g => g.ok !== false && g.performanceOk !== false && g.performanceComplete !== false);
}

export function describeFundsIssues(funds, { useGroupTitles = true, incompleteText = '历史收益尚未到齐' } = {}) {
  if (!funds) return [];
  const issues = [];
  if (Array.isArray(funds.groups)) {
    for (const g of funds.groups) {
      const label = useGroupTitles
        ? (Object.hasOwn(FUND_GROUPS, g.groupId) ? FUND_GROUPS[g.groupId].title : null) || g.groupId || '场内'
        : (g.groupId ? g.groupId + ' ' : '场内');
      if (g.ok === false) issues.push(label + '基金更新失败，已保留本地数据');
      else if (g.performanceOk === false) issues.push(label + '基金历史收益更新失败，已保留本地数据');
      else if (g.performanceComplete === false) issues.push(label + '基金历史收益尚未到齐');
    }
  }
  if (!issues.length) {
    if (funds.ok === false || funds.performance?.ok === false) issues.push('场内基金更新失败，已保留本地数据');
    else if (funds.complete === false || funds.performance?.complete === false) issues.push('场内基金' + incompleteText);
  }
  return issues;
}

export function formatNewYorkTime(value, { locale = 'zh' } = {}) {
  const emptyText = locale === 'en' ? 'Not checked' : '尚未检查';
  if (value == null || value === '') return emptyText;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return emptyText;
  const p = Object.fromEntries(timeFormat.formatToParts(date).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
}

export function isStatusComplete(results, expectedDate, extraSymbols = []) {
  if (!Array.isArray(results) || !expectedDate || results.some(r => !isSourceRecord(r))) return false;
  const bySymbol = new Map(results.map(r => [r.symbol, r]));
  return [...BUILTIN_SOURCES, ...extraSymbols].every(s => isSourceHealthy(bySymbol.get(s), expectedDate)) &&
    results.every(r => isSourceHealthy(r, expectedDate));
}

const DIAG_EN = [
  ['第三方备用存档', 'Fallback GitHub archive used'], ['GitHub 存档', 'Fallback GitHub archive used'],
  ['缺失交易日', 'Missing trading session(s)'], ['价格或复权价格缺失', 'Incomplete OHLC or adjusted close'],
  ['已保留上次有效数据', 'Preserved last valid snapshot'], ['尚无检查记录', 'Not checked yet; refresh data']
];

export function healthSummary(status, now = Date.now(), { locale = 'zh' } = {}) {
  const en = locale === 'en', expected = latestClosedSession(now), bi = (zh, enTxt) => (en ? enTxt : zh);
  if (!Array.isArray(status?.results) || !status.results.length) {
    return bi(`尚无自动更新记录；应有数据截至 ${expected}。`, `No automatic update record yet; expected data through ${expected}.`);
  }
  const validResults = status.results.filter(isSourceRecord);
  const translateDiagnostic = text => (!en || typeof text !== 'string' ? text : (DIAG_EN.find(([k]) => text.includes(k))?.[1] || 'Data check warning'));
  const description = r => {
    const fresh = isSourceFresh(r, expected);
    const state = !r.ok ? bi('最近更新失败', 'Last update failed')
      : !fresh ? (r.date && r.date >= expected ? bi('数据不完整', 'Incomplete data')
        : r.expectedDate === expected && r.message ? bi('来源数据未到齐，等待更新', 'Upstream incomplete, awaiting update')
          : bi('等待更新', 'Pending update')) : '';
    const issue = translateDiagnostic((r.ok ? r.warning : r.error)?.replace('，已保留原数据；已保留上次有效数据', '，已保留上次有效数据'));
    const rawSource = !fresh || !r.ok || r.source === 'whit3rabbit/fear-greed-data'
      ? (r.source === 'whit3rabbit/fear-greed-data' ? bi('第三方备用存档', 'Fallback GitHub archive') : r.source) : '';
    const detail = [state, rawSource && !issue?.includes(rawSource) ? rawSource : '', issue].filter(Boolean).join(bi('；', '; '));
    return (r.date || bi('无数据', 'No data')) + (detail ? (en ? ` (${detail})` : `（${detail}）`) : '');
  };

  const results = [...validResults];
  for (const symbol of BUILTIN_SOURCES) {
    if (!results.some(r => r.symbol === symbol)) {
      results.push({ symbol, ok: false, date: null, checkedAt: null, error: bi('尚无检查记录，请更新数据', 'Not checked yet; refresh data') });
    }
  }
  const lines = results.filter(r => r.symbol === 'Fear & Greed')
    .map(r => bi('恐慌与贪婪指数：', 'Fear & Greed: ') + description(r) + bi('；检查：', '; checked: ') + formatNewYorkTime(r.checkedAt, { locale }));

  const tickerGroups = new Map();
  for (const r of results.filter(r => r.symbol !== 'Fear & Greed')) {
    const validTime = r.checkedAt != null && r.checkedAt !== '' && Number.isFinite(Date.parse(r.checkedAt));
    const healthy = isSourceHealthy(r, expected) && !r.warning && validTime;
    const key = healthy ? JSON.stringify(['healthy', r.date, r.source])
      : (validTime ? JSON.stringify(['issue', description(r), formatNewYorkTime(r.checkedAt, { locale })]) : r.symbol);
    if (!tickerGroups.has(key)) tickerGroups.set(key, []);
    tickerGroups.get(key).push(r);
  }
  for (const group of tickerGroups.values()) {
    let checked = formatNewYorkTime(group[0].checkedAt, { locale });
    if (group.length > 1) {
      const times = group.map(r => Date.parse(r.checkedAt));
      const first = formatNewYorkTime(Math.min(...times), { locale }), last = formatNewYorkTime(Math.max(...times), { locale });
      checked = first === last ? first : first + bi(' ～ ', ' – ') + last;
    }
    lines.push(group.map(r => r.symbol).join(' / ') + bi('：', ': ') + description(group[0]) + bi('；检查：', '; checked: ') + checked);
  }

  const fundsIssues = en ? [] : describeFundsIssues(status.funds);
  if (fundsIssues.length) lines.push('场内基金：' + fundsIssues.join('；'));
  const allFresh = validResults.length === status.results.length &&
    BUILTIN_SOURCES.every(s => validResults.some(r => r.symbol === s)) &&
    validResults.every(r => isSourceFresh(r, expected));
  const fundsOk = !fundsIssues.length, complete = allFresh && validResults.every(r => r.ok) && fundsOk;
  const overall = complete ? bi('已到齐', 'All current')
    : allFresh ? (fundsOk ? bi('已到齐（最近更新失败，继续使用已保存数据）', 'All current (last refresh failed; using saved snapshots)') : '美股与情绪指数已到齐（场内基金部分更新失败或未到齐）')
      : bi('未全部到齐', 'Incomplete');
  return en
    ? `${lines.join('.\n')}.\nOverall status: ${overall}; expected through ${expected} (all times ET).`
    : `${lines.join('。\n')}。\n整体数据：${overall}；应有数据截至 ${expected}；时间均为纽约时间。`;
}

export function hasBlockingDataGap(status, now = Date.now(), graceMinutes = 120) {
  if (!Array.isArray(status?.results) || !status.results.length || status.results.some(r => !isSourceRecord(r))) return true;
  const requiredDate = latestClosedSession(now, graceMinutes);
  const bySymbol = new Map(status.results.map(r => [r.symbol, r]));
  const expectedDate = latestClosedSession(now);
  return BUILTIN_SOURCES.some(s => !bySymbol.has(s)) || status.results.some(r => {
    // The updater marks yesterday's complete snapshot stale against today's close.
    if (requiredDate < expectedDate && r.date === requiredDate && (r.expectedDate ?? status.expectedDate) === expectedDate) {
      return !r.ok || !!r.missingDates?.length;
    }
    return !isSourceHealthy(r, requiredDate);
  });
}
