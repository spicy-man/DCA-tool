import { latestClosedSession } from './trading-calendar.mjs';
import { SYMBOLS } from './market.mjs';
import { FUND_GROUPS } from './funds.mjs';

const timeFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
});

export const BUILTIN_SOURCES = Object.freeze(['Fear & Greed', ...SYMBOLS]);

function isSourceRecord(record) {
  return Boolean(record && typeof record === 'object' && typeof record.symbol === 'string');
}

export function isSourceFresh(record, expectedDate) {
  return Boolean(
    expectedDate &&
    record &&
    record.fresh !== false &&
    !record.missingDates?.length &&
    record.date &&
    record.date >= expectedDate
  );
}

export function isSourceHealthy(record, expectedDate) {
  return Boolean(record?.ok && isSourceFresh(record, expectedDate));
}

export function isFundsHealthy(funds) {
  if (!funds) return true;
  if (funds.ok === false || funds.complete === false) return false;
  if (funds.performance?.ok === false || funds.performance?.complete === false) return false;
  if (Array.isArray(funds.groups)) {
    return funds.groups.every(g => g.ok !== false && g.performanceOk !== false && g.performanceComplete !== false);
  }
  return true;
}

export function describeFundsIssues(funds, { useGroupTitles = true, incompleteText = '历史收益尚未到齐' } = {}) {
  if (!funds) return [];
  const issues = [];
  if (Array.isArray(funds.groups) && funds.groups.length) {
    for (const group of funds.groups) {
      const label = useGroupTitles
        ? (Object.hasOwn(FUND_GROUPS, group.groupId) ? FUND_GROUPS[group.groupId].title : null) || group.groupId || '场内'
        : (group.groupId ? group.groupId + ' ' : '场内');
      if (group.ok === false) issues.push(label + '基金更新失败，已保留本地数据');
      else if (group.performanceOk === false) issues.push(label + '基金历史收益更新失败，已保留本地数据');
      else if (group.performanceComplete === false) issues.push(label + '基金历史收益尚未到齐');
    }
  }
  if (!issues.length) {
    if (funds.ok === false || funds.performance?.ok === false) {
      issues.push('场内基金更新失败，已保留本地数据');
    } else if (funds.complete === false || funds.performance?.complete === false) {
      issues.push('场内基金' + incompleteText);
    }
  }
  return issues;
}

export function formatNewYorkTime(value, { locale = 'zh' } = {}) {
  const emptyText = locale === 'en' ? 'Not checked' : '尚未检查';
  if (value == null || value === '') return emptyText;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return emptyText;
  const p = Object.fromEntries(timeFormat.formatToParts(date).map(part => [part.type, part.value]));
  return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second + ' ' + p.timeZoneName;
}

export function isStatusComplete(results, expectedDate, extraSymbols = []) {
  if (!Array.isArray(results) || !expectedDate) return false;
  if (results.some(r => !isSourceRecord(r))) return false;
  const bySymbol = new Map(results.map(r => [r.symbol, r]));
  const required = [...BUILTIN_SOURCES, ...extraSymbols];
  return required.every(symbol => isSourceHealthy(bySymbol.get(symbol), expectedDate)) &&
    results.every(result => isSourceHealthy(result, expectedDate));
}

export function healthSummary(status, now = Date.now(), { locale = 'zh' } = {}) {
  const en = locale === 'en';
  const expected = latestClosedSession(now);
  if (!Array.isArray(status?.results) || !status.results.length) {
    return en
      ? `No automatic update record yet; expected data through ${expected}.`
      : '尚无自动更新记录；应有数据截至 ' + expected + '。';
  }
  const validResults = status.results.filter(isSourceRecord);
  const hasInvalidEntry = validResults.length !== status.results.length;
  const translateDiagnostic = text => {
    if (!en || typeof text !== 'string') return text;
    if (text.includes('第三方备用存档') || text.includes('GitHub 存档')) return 'Fallback GitHub archive used';
    if (text.includes('缺失交易日')) return 'Missing trading session(s)';
    if (text.includes('价格或复权价格缺失')) return 'Incomplete OHLC or adjusted close';
    if (text.includes('已保留上次有效数据')) return 'Preserved last valid snapshot';
    if (text.includes('尚无检查记录')) return 'Not checked yet; refresh data';
    return 'Data check warning';
  };
  const description = r => {
    const fresh = isSourceFresh(r, expected);
    const state = !r.ok
      ? (en ? 'Last update failed' : '最近更新失败')
      : !fresh
        ? (r.date && r.date >= expected
            ? (en ? 'Incomplete data' : '数据不完整')
            : r.expectedDate === expected && r.message
              ? (en ? 'Upstream incomplete, awaiting update' : '来源数据未到齐，等待更新')
              : (en ? 'Pending update' : '等待更新'))
        : '';
    const issueRaw = (r.ok ? r.warning : r.error)
      ?.replace('，已保留原数据；已保留上次有效数据', '，已保留上次有效数据');
    const issue = translateDiagnostic(issueRaw);
    const rawSource = !fresh || !r.ok || r.source === 'whit3rabbit/fear-greed-data'
      ? (r.source === 'whit3rabbit/fear-greed-data' ? (en ? 'Fallback GitHub archive' : '第三方备用存档') : r.source) : '';
    const source = rawSource && !issue?.includes(rawSource) ? rawSource : '';
    const detail = [state, source, issue].filter(Boolean).join(en ? '; ' : '；');
    const suffix = detail ? (en ? ` (${detail})` : '（' + detail + '）') : '';
    return (r.date || (en ? 'No data' : '无数据')) + suffix;
  };
  const results = [...validResults];
  for (const symbol of BUILTIN_SOURCES) {
    if (!results.some(r => r.symbol === symbol)) {
      results.push({ symbol, ok: false, date: null, checkedAt: null, error: en ? 'Not checked yet; refresh data' : '尚无检查记录，请更新数据' });
    }
  }
  const lines = results.filter(r => r.symbol === 'Fear & Greed')
    .map(r => (en ? 'Fear & Greed: ' : '恐慌与贪婪指数：') + description(r) + (en ? '; checked: ' : '；检查：') + formatNewYorkTime(r.checkedAt, { locale }));
  // Healthy tickers share a date even when checked in different batches.
  // Tickers with identical diagnostics and the same valid check time also group together.
  const tickerGroups = new Map();
  for (const r of results.filter(r => r.symbol !== 'Fear & Greed')) {
    const validTime = r.checkedAt != null && r.checkedAt !== '' && Number.isFinite(Date.parse(r.checkedAt));
    const healthy = isSourceHealthy(r, expected) && !r.warning && validTime;
    const key = healthy
      ? JSON.stringify(['healthy', r.date, r.source])
      : validTime
        ? JSON.stringify(['issue', description(r), formatNewYorkTime(r.checkedAt, { locale })])
        : r.symbol;
    if (!tickerGroups.has(key)) tickerGroups.set(key, []);
    tickerGroups.get(key).push(r);
  }
  if (tickerGroups.size) {
    lines.push(...[...tickerGroups.values()].map(group => {
      let checked = formatNewYorkTime(group[0].checkedAt, { locale });
      if (group.length > 1) {
        const times = group.map(r => Date.parse(r.checkedAt));
        const first = formatNewYorkTime(Math.min(...times), { locale });
        const last = formatNewYorkTime(Math.max(...times), { locale });
        checked = first === last ? first : first + (en ? ' – ' : ' ～ ') + last;
      }
      return group.map(r => r.symbol).join(' / ') + (en ? ': ' : '：') + description(group[0]) + (en ? '; checked: ' : '；检查：') + checked;
    }));
  }
  const fundsIssues = en ? [] : describeFundsIssues(status.funds);
  if (fundsIssues.length) {
    lines.push('场内基金：' + fundsIssues.join('；'));
  }
  const hasAllSymbols = BUILTIN_SOURCES.every(symbol =>
    validResults.some(r => r.symbol === symbol));
  const allFresh = !hasInvalidEntry && hasAllSymbols && validResults.every(r => isSourceFresh(r, expected));
  const fundsOk = !fundsIssues.length;
  const complete = allFresh && validResults.every(r => r.ok) && fundsOk;
  const overall = en
    ? (complete
        ? 'All current'
        : allFresh
          ? 'All current (last refresh failed; using saved snapshots)'
          : 'Incomplete')
    : (complete
        ? '已到齐'
        : allFresh
          ? (fundsOk
              ? '已到齐（最近更新失败，继续使用已保存数据）'
              : '美股与情绪指数已到齐（场内基金部分更新失败或未到齐）')
          : '未全部到齐');
  return en
    ? lines.join('.\n') + '.\nOverall status: ' + overall + '; expected through ' + expected + ' (all times ET).'
    : lines.join('。\n') + '。\n整体数据：' + overall +
      '；应有数据截至 ' + expected + '；时间均为纽约时间。';
}

export function hasBlockingDataGap(status, now = Date.now(), graceMinutes = 120) {
  if (!Array.isArray(status?.results) || !status.results.length) return true;
  if (status.results.some(r => !isSourceRecord(r))) return true;
  const requiredDate = latestClosedSession(now, graceMinutes);
  const bySymbol = new Map(status.results.map(r => [r.symbol, r]));
  for (const symbol of BUILTIN_SOURCES) {
    if (!bySymbol.has(symbol)) return true;
  }
  return status.results.some(r => !isSourceHealthy(r, requiredDate));
}
