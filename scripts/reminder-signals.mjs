import { sessionClose } from '../public/js/domain/trading-calendar.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SYMBOLS, filterMarketHistory } from '../public/js/domain/market.mjs';
import { parseCSV } from '../public/js/domain/sentiment.mjs';
import { calculateKDSeries } from '../public/js/domain/kd-strategy.mjs';
import { calculatePyramidSignals } from '../public/js/domain/pyramid-strategy.mjs';

// Keep historical calculations in the Pages build, outside the Worker CPU budget.
// The feed contains only public market data. The user's settings stay in D1.
export function signalHistory(rows) {
  const states = calculateKDSeries(rows);
  const history = {};
  // Include an extra month for the rolling high and holiday carryovers.
  const recent = rows.slice(-150);
  for (let buyDay = 1; buyDay <= 31; buyDay++) {
    for (const s of calculatePyramidSignals(recent, { buyDay })) {
      const day = history[s.date] ??= { k: states.get(s.date)?.weightedK ?? null, drawdown: s.drawdown, days: [] };
      day.days.push(buyDay);
    }
  }
  return Object.fromEntries(recent.slice(-90).map(({ date, high, close }) =>
    [date, { ...history[date], high, close }]));
}

export function closedScores(scores, record) {
  const checked = Date.parse(record.lastSuccessAt || (record.ok ? record.checkedAt : ''));
  if (!Number.isFinite(checked)) return [];
  return scores.filter(s => s.date <= record.date && sessionClose(s.date) <= checked)
    .map(({date, score}) => ({date, score}));
}

export async function buildReminderSignals(output, status) {
  const read = name => readFile(path.join(output, 'data', name), 'utf8');
  const feed = { version: 1, assets: {}, scores: [] };
  const usable = name => status.results.some(r => r.symbol === name && r.date && !r.missingDates?.length && (r.ok || r.lastSuccessAt));
  for (const symbol of SYMBOLS.filter(usable)) {
    const snapshot = JSON.parse(await read(symbol.toLowerCase() + '.json'));
    if (snapshot.symbol !== symbol || !snapshot.rows?.length) throw Error('Invalid reminder snapshot: ' + symbol);
    feed.assets[symbol] = signalHistory(filterMarketHistory(symbol, snapshot.rows));
  }
  if (usable('Fear & Greed')) {
    feed.scores = closedScores(parseCSV(await read('fear-greed.csv')), status.results.find(r => r.symbol === 'Fear & Greed'));
  }
  await writeFile(path.join(output, 'reminder-signals.json'), JSON.stringify(feed));
}
