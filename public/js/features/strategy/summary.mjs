import { estimateMonthlyBuy, nextMonthlyPlan, summarizeFunding } from '../../domain/strategy-summary.mjs';
import { calculatePyramidSignals } from '../../domain/pyramid-strategy.mjs';
import { resetPlanEstimateHelp } from '../../ui/plan-estimate-help.mjs';
import { calculateKDSeries, kdMultiple, kdTierLevel, KD_DEFAULTS } from '../../domain/kd-strategy.mjs';
import { SIGNAL_STRATEGIES, signalName, formatMultiple } from '../../domain/signal-view.mjs';
import { formatMoney as money } from '../../ui/format.mjs';
import { bi, isEn, strategyName } from '../../i18n/index.mjs';

const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dateWithWeekday = date => {
  const day = new Date(date + 'T12:00:00Z').getUTCDay();
  return bi(`${date}（周${'日一二三四五六'[day]}）`, `${date} (${EN_WEEKDAYS[day]})`);
};
const athDrawdownNote = rows => {
  const ath = rows.reduce((p, r) => Math.max(p, r.high), 0);
  const dd = ath > 0 ? Math.max(0, 1 - rows.at(-1).close / ath) : 0;
  return bi('自 ATH 回撤 ', 'Drawdown from ATH: ') + (dd * 100).toFixed(2) + '%';
};

export function formatFearStatus(states, threshold) {
  const { latest, armed, rearmThreshold } = states[0];
  const trigger = armed ? bi(`等待下穿 ${threshold} 点`, `Armed below ${threshold}`) : bi(`等待回升至 ${rearmThreshold} 点重置`, `Waiting recovery to ${rearmThreshold}`);
  const pendingLines = states.filter(s => s.pending.length).map(({ symbol, pending }) => `${symbol} ${money(pending.reduce((sum, s) => sum + s.amount, 0))}`);
  return {
    heading: bi(`恐慌加投状态（${latest.date}）`, `Fear Status (${latest.date})`),
    status: `${trigger}${bi(' · 当前 ', ' · Now ')}${latest.score.toFixed(2)}`,
    detail: pendingLines.length ? [bi('已触发加投 · 执行日待确认', 'Triggered · Pending next open fill'), ...pendingLines].join('\n') : bi('暂无待确认加投', 'No pending extra buys')
  };
}

export function renderStrategySummary(data, range, settings, signals = [], fear = null, { strategy = 'kdFear', kdOptions = KD_DEFAULTS } = {}) {
  const set = (id, value) => { document.getElementById(id).textContent = value; };
  const stateLabels = {
    kd: bi('最新可用加权K', 'Latest Weighted K'),
    regular: bi('定投规则', 'DCA Schedule'),
    pyramid: bi('当前近月回撤', 'Current 1M Drawdown')
  };
  set('strategy-state-label', stateLabels[strategy] || bi('恐慌加投状态', 'Fear Buy-the-Dip Status'));

  const help = document.getElementById('next-plan-help');
  help.hidden = true;
  resetPlanEstimateHelp();
  document.getElementById('next-plan-estimate-note').hidden = true;
  set('next-plan-estimate-note', '');

  const rows = range?.replay ? data?.rows?.filter(row => row.date <= range.end) : data?.rows;
  if (!rows?.length || !range) {
    for (const id of ['recent-signal', 'next-plan', 'fear-state', 'funding-range']) set(id, bi('等待行情数据', 'Waiting for market data'));
    for (const id of ['recent-signal-note', 'next-plan-estimate', 'fear-state-note', 'funding-split', 'funding-average-note', 'funding-peak-note', 'funding-annual-peak-note']) set(id, '');
    for (const id of ['funding-total', 'funding-average', 'funding-peak', 'funding-annual-peak']) set(id, '—');
    return;
  }

  const lastDate = rows.at(-1).date, latest = signals.at(-1);
  const locSigName = s => {
    if (!isEn()) return signalName(s);
    if (s.type === 'fear') return 'Fear Buy';
    return strategy === 'kd' || strategy === 'kdFear' ? 'Weighted K' : (strategy === 'regular' ? 'Regular' : 'Monthly Dip');
  };
  if (latest) {
    const sameDate = signals.filter(s => s.date === latest.date);
    const total = sameDate.reduce((sum, s) => sum + s.amount, 0);
    set('recent-signal', latest.date);
    set('recent-signal-note', sameDate.map(s => `${locSigName(s)} ${formatMultiple(s.multiple)}N`).join(bi(' ＋ ', ' + ')) + ' · ' + money(total));
  } else {
    set('recent-signal', bi('暂无信号', 'No signals'));
    set('recent-signal-note', bi('完整可用历史内尚未产生买入信号', 'No buy signals generated in available history'));
  }

  const monthlySignals = signals.filter(s => s.type === 'monthly');
  const scheduleSignals = monthlySignals.length || settings.baseAmount > 0
    ? monthlySignals
    : calculatePyramidSignals(data.rows, { buyDay: settings.buyDay, baseAmount: 1 }).filter(s => !range.replay || s.date <= range.end);
  const plan = nextMonthlyPlan(rows, scheduleSignals, settings.buyDay);
  set('next-plan', dateWithWeekday(plan.expectedDate));

  const usesKD = strategy === 'kd' || strategy === 'kdFear';
  const kdState = usesKD ? calculateKDSeries(data.rows, kdOptions).get(lastDate) : null;
  const kdMult = kdState ? kdMultiple(kdState.weightedK, kdOptions.tierFactor) : 1;
  const estimate = strategy === 'regular' ? { multiple: 1, amount: settings.baseAmount }
    : usesKD ? { multiple: kdMult, amount: settings.baseAmount * kdMult }
      : estimateMonthlyBuy(rows, settings.baseAmount, plan.expectedDate, scheduleSignals.at(-1)?.date);

  set('next-plan-estimate', settings.baseAmount === 0
    ? bi('当前N为0，不执行买入', 'Base N is 0; no buys scheduled')
    : estimate
      ? `${strategy === 'regular' ? bi('固定买入 ', 'Fixed ') : bi('暂估买入 ', 'Est. ')}${formatMultiple(estimate.multiple)}N · ${money(estimate.amount)}`
      : bi('金额待定，等待下期窗口内的新完整日线', 'Pending next-window daily bars'));

  if (estimate && usesKD) {
    let firstLine = bi('暂无已完成周线，暂按1N', 'No completed weekly bars yet; using 1N');
    if (kdState) {
      const level = kdTierLevel(kdState.weightedK), bandLow = (9 - level) * 10;
      firstLine = bi(`加权K ${kdState.weightedK.toFixed(2)}，第 ${level} 档（${bandLow}–${bandLow + 10}）`, `Weighted K ${kdState.weightedK.toFixed(2)}, Tier ${level} (${bandLow}–${bandLow + 10})`);
    }
    set('next-plan-estimate-note', `${firstLine}\n${athDrawdownNote(rows)}`);
    help.hidden = false;
  } else if (estimate && strategy !== 'regular') {
    set('next-plan-estimate-note', `${bi(`当前自${estimate.cutoff.slice(5)}窗口高点回撤`, `Drawdown from ${estimate.cutoff.slice(5)} window high: `)}${(estimate.drawdown * 100).toFixed(2)}%\n${athDrawdownNote(rows)}`);
    help.hidden = false;
  }

  if (strategy === 'kd') {
    set('fear-state', kdState ? kdState.weightedK.toFixed(2) : bi('暂无已收盘周线', 'No completed weekly bars'));
    set('fear-state-note', kdState
      ? bi(`月K ${kdState.monthK.toFixed(2)} / 季度K ${kdState.quarterK.toFixed(2)} · ${kdOptions.monthWeight}% / ${kdOptions.quarterWeight}% · 系数 ${kdOptions.tierFactor} · 周收盘 ${kdState.signalDate}${kdState.full ? '' : ' · 指标预热期'}`,
          `Monthly K ${kdState.monthK.toFixed(2)} / Quarterly K ${kdState.quarterK.toFixed(2)} · ${kdOptions.monthWeight}%/${kdOptions.quarterWeight}% · Factor ${kdOptions.tierFactor} · Week ${kdState.signalDate}${kdState.full ? '' : ' · Warmup'}`)
      : bi('暂按1N，不叠加恐慌买入', 'Using 1N; Fear overlay off'));
  } else if (strategy === 'regular') {
    set('fear-state', bi('每月固定1N', 'Fixed 1N Monthly'));
    set('fear-state-note', bi('不依据回撤或K值调整，不叠加恐慌买入', 'No drawdown or K scaling; Fear overlay off'));
  } else if (strategy === 'pyramid') {
    const now = estimateMonthlyBuy(rows, settings.baseAmount, lastDate);
    set('fear-state', now ? (now.drawdown * 100).toFixed(2) + '%' : bi('等待行情', 'Waiting for data'));
    set('fear-state-note', bi('相对前一个日历月窗口高点；不叠加恐慌买入', 'vs. prior 1-calendar-month high; Fear overlay off'));
  } else if (fear?.disabled) {
    set('fear-state', bi('未启用恐慌加投', 'Fear Overlay Disabled'));
    set('fear-state-note', '');
  } else if (!fear?.latest) {
    set('fear-state', bi('暂无指数记录', 'F&G Data Unavailable'));
    set('fear-state-note', bi('等待指数数据后判断加投状态', 'Waiting for Fear & Greed Index data'));
  } else {
    const { heading, status, detail } = formatFearStatus([{ ...fear, symbol: data.symbol }], settings.fearThreshold);
    set('strategy-state-label', heading); set('fear-state', status); set('fear-state-note', detail);
  }

  const funding = summarizeFunding(signals, rows, range);
  if (!funding) {
    set('funding-range', bi('当前区间无行情，无法统计', 'No market data in selected range'));
    for (const id of ['funding-total', 'funding-average', 'funding-peak', 'funding-annual-peak']) set(id, '—');
    for (const id of ['funding-split', 'funding-average-note', 'funding-peak-note', 'funding-annual-peak-note']) set(id, '');
    return;
  }

  const missingFearData = ['combined', 'kdFear'].includes(strategy) && fear && !fear.disabled && !fear.latest && settings.baseAmount > 0;
  set('funding-range', `${isEn() ? strategyName(strategy) : SIGNAL_STRATEGIES[strategy]} · ${funding.start} — ${funding.end} · ${bi(`${funding.count} 笔信号`, `${funding.count} signals`)}${missingFearData ? bi(' · 暂无指数，未含恐慌加投', ' · F&G unavailable (Fear buys excluded)') : ''}`);
  const fundingMoney = v => `${money(v)}${bi('（', ' (')}${settings.baseAmount > 0 ? (v / settings.baseAmount).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '0'}N${bi('）', ')')}`;
  set('funding-total', fundingMoney(funding.total));
  set('funding-average', fundingMoney(funding.average));
  set('funding-peak', fundingMoney(funding.peak));
  set('funding-annual-peak', fundingMoney(funding.annualPeak));
  set('funding-split', [
    `${bi('基础定投 ', 'Base DCA ')}${fundingMoney(funding.regularAmount)} · ${funding.monthlyCount}${bi(' 笔', ' buys')}`,
    strategy === 'regular' ? null : `${usesKD ? bi('加权K额外投入 ', 'Weighted K Extra ') : bi('月跌幅金字塔加投 ', 'Dip Pyramid Extra ')}${fundingMoney(funding.pyramidExtraAmount)} · ${funding.pyramidCount}${bi(' 笔', ' scaled')}`,
    !['combined', 'kdFear'].includes(strategy) ? null : missingFearData ? bi('恐慌加投 暂无指数数据，无法统计', 'Fear Extra: F&G data unavailable') : `${bi('恐慌加投 ', 'Fear Extra ')}${fundingMoney(funding.fearAmount)} · ${funding.fearCount}${bi(' 笔', ' buys')}`
  ].filter(Boolean).join('\n'));
  set('funding-average-note', bi(`覆盖 ${funding.months} 个自然月，包含零投入月份`, `Across ${funding.months} calendar months (includes $0 months)`));
  set('funding-peak-note', funding.peak > 0
    ? funding.peakMonths[0] + (funding.peakMonths.length > 1 ? bi(` 等 ${funding.peakMonths.length} 个月并列`, ` (+${funding.peakMonths.length - 1} tied)`) : '')
    : bi('区间内无投入信号', 'No buy signals in range'));
  set('funding-annual-peak-note', funding.peakYears.length
    ? (isEn() ? funding.peakYears.join(', ') : funding.peakYears.join('、') + ' 年')
    : bi('区间内无投入信号', 'No buy signals in range'));
}
