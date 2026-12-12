import { estimateMonthlyBuy } from '../public/js/domain/strategy-summary.mjs';
import { kdMultiple } from '../public/js/domain/kd-strategy.mjs';
import { pyramidMultiple } from '../public/js/domain/pyramid-strategy.mjs';
import { money, planAmounts } from '../public/js/domain/reminder-plan.mjs';
import { nextDue } from './due.mjs';

export const monthlyMultiple = (plan, day) => plan.strategy === 'kdFear'
  ? (day.k === null ? 1 : kdMultiple(day.k, plan.tierFactor))
  : pyramidMultiple(day.drawdown).multiple;

function size(symbol, multiple, amounts) {
  const amount = amounts.get(symbol);
  return symbol + ' ' + Number(multiple.toFixed(1)) + 'N' + (amount === undefined ? '' : ' · ' + money(amount * multiple));
}

// Limit the view to the signal date even when a delayed send sees a newer feed.
export function monthlyStatus(plan, feed, date) {
  const next = nextDue(plan.buyDay, new Date(Date.parse(date) + 86400000).toISOString().slice(0,10));
  const entries = plan.items.map(({symbol}) => {
    const history = feed.assets[symbol] || {};
    const dates = Object.keys(history).filter(d => d <= date).sort();
    const asOf = dates.at(-1);
    const recent = dates.findLast(d => history[d].days.includes(plan.buyDay));
    const last = history[recent];
    const previous = last && monthlyMultiple(plan, last) * last.days.filter(d => d === plan.buyDay).length;
    let estimate;
    if (asOf && plan.strategy === 'kdFear') {
      estimate = monthlyMultiple(plan, history[asOf]);
    } else if (asOf && recent && asOf > recent) {
      const prices = dates.map(d => ({ date: d, high: history[d].high, close: history[d].close }));
      if (prices.every(p => Number.isFinite(p.high) && Number.isFinite(p.close))) {
        estimate = estimateMonthlyBuy(prices, 1, next, recent)?.multiple;
      }
    }
    return { symbol, recent, asOf, previous, estimate };
  });
  return { next, entries };
}

export function statusPanels(plan, result, en, signalDate) {
  const amounts = planAmounts(plan);
  const { next, entries } = result.status;
  function column(label, date, key, sameDate) {
    const ready = date && sameDate && entries.every(i => Number.isFinite(i[key]));
    if (!ready) return { label, value: date || (en ? 'Unavailable' : '暂无信号'),
      lines: date ? [en ? 'Estimate pending' : '等待行情更新'] : [] };
    const total = amounts.size ? entries.reduce((sum, i) => sum + amounts.get(i.symbol) * i[key], 0) : null;
    const prefix = key === 'previous' ? (en ? 'Total ' : '合计 ') : (en ? 'Est. ' : '暂估 ');
    return { label, value: date + (total === null ? '' : ' · ' + prefix + money(total)),
      lines: entries.map(i => size(i.symbol, i[key], amounts)) };
  }
  const recent = entries[0].recent;
  const fear = { label: en ? 'Fear buy status' : '恐慌加投状态', value: en ? 'Disabled' : '未启用恐慌加投', lines: [] };
  const extras = result.rows.filter(r => r.extra);
  if (plan.items.some(i => i.fearCount)) {
    if (result.score === undefined) fear.value = en ? 'No index reading' : '当日暂无指数';
    else {
      const threshold = plan.fearThreshold;
      const trigger = result.armed
        ? (en ? `Armed below ${threshold}` : `等待下穿 ${threshold} 点`)
        : (en ? `Waiting recovery to ${threshold + 5}` : `等待回升至 ${threshold + 5} 点重置`);
      fear.label = en ? `Fear Status (${signalDate})` : `恐慌加投状态（${signalDate}）`;
      fear.value = trigger + (en ? ' · Now ' : ' · 当前 ') + result.score.toFixed(2);
      fear.lines.push(extras.length
        ? (en ? 'Triggered · Pending next open fill' : '已触发加投 · 执行日待确认')
        : (en ? 'No pending extra buys' : '暂无待确认加投'));
      fear.lines.push(...extras.map(i => size(i.symbol, i.extra, amounts)));
    }
  }
  return [
    column(en ? 'Last monthly signal' : '最近一次月度信号', recent, 'previous', entries.every(i => i.recent === recent)),
    column(en ? 'Next monthly plan (est.)' : '下一笔月度计划（预计）', next, 'estimate', entries.every(i => i.asOf === entries[0].asOf)),
    fear
  ];
}
