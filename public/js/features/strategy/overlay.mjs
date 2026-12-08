import { updateBacktest, initBacktest } from './backtest.mjs';
import { calculateKDSignals } from '../../domain/kd-strategy.mjs';
import { getKDOptions } from './kd.mjs';
import { SIGNAL_STRATEGIES, selectSignalHistory, signalName, formatMultiple } from '../../domain/signal-view.mjs';
import { appEvents, events } from '../../services/events.mjs';
import { invalidateAllMarketSnapshots, seedMarketRows } from '../../services/market-store.mjs';
import { evaluateFearStrategy } from '../../domain/fear-strategy.mjs';
import { renderStrategySummary } from './summary.mjs';
import { allocateWeightedAmounts } from '../../domain/strategy-summary.mjs';
import { calculatePyramidSignals } from '../../domain/pyramid-strategy.mjs';
import { downloadCSV, formatCSV } from '../../ui/download.mjs';
import { formatMoney, tableRow } from '../../ui/format.mjs';
import { tooltipContent, positionTooltip } from '../../ui/tooltip.mjs';
import { initAllocationDialog } from './allocation-dialog.mjs';
import { bi, isEn, strategyName } from '../../i18n/index.mjs';
import {
  activeSymbol, getAllocationState, getSentimentRows, getSignalStrategy, loadStrategySettings,
  saveStrategySettings, setAllocationState, setSignalSentiment, setSignalStrategy, setStrategyParams,
  setSymbolParams, signalSettings, symbolParams, syncControlsForSymbol, validBaseAmount, validFearBuyCount
} from './settings.mjs';

export { allocateWeightedAmounts, signalSettings, getSignalStrategy, setSignalSentiment };

const $ = id => document.getElementById(id);
const cache = new WeakMap();
let current = [], allCurrent = [], market = null, viewRange = null, candleMap = new Map();

export const getVisibleSignals = () => current;
export const signalForDate = date => current.filter(s => s.date === date);

export function updateSignals(data, nextRange, { syncBacktest = true, seedStore = true } = {}) {
  const previousSymbol = market?.symbol;
  market = data; viewRange = nextRange;
  const strategyParams = signalSettings(), viewStrategy = getSignalStrategy();
  if (!data || !nextRange) {
    renderStrategySummary(null, null, strategyParams, [], null, { strategy: viewStrategy, kdOptions: getKDOptions() });
    updateBacktest(null); current = []; allCurrent = []; candleMap = new Map();
    const layer = $('signal-layer'); layer.replaceChildren(); layer.dataset.layout = '';
    $('signal-note').textContent = ''; $('signal-total').textContent = ''; $('signal-table').replaceChildren();
    return;
  }
  if (seedStore && !nextRange.replay && data.symbol && data.rows?.length) seedMarketRows(data.symbol, data.rows);
  if (data.symbol && data.symbol !== previousSymbol) syncControlsForSymbol(data.symbol);

  const activeParams = signalSettings(), sentimentRows = getSentimentRows();
  let computed = cache.get(data.rows);
  if (!computed) cache.set(data.rows, (computed = new Map()));
  const key = `${activeParams.buyDay}:${activeParams.baseAmount}`;
  if (!computed.has(key)) computed.set(key, activeParams.baseAmount === 0 ? [] : calculatePyramidSignals(data.rows, activeParams));

  const replayRows = nextRange.replay ? data.rows.filter(r => r.date <= nextRange.end) : data.rows;
  const rawFear = evaluateFearStrategy(replayRows, nextRange.replay ? sentimentRows.filter(r => r.date <= nextRange.end) : sentimentRows,
    { ...activeParams, baseAmount: activeParams.baseAmount || 1, fearBuyCount: Math.max(1, activeParams.fearBuyCount) });
  const fear = activeParams.baseAmount === 0 || !activeParams.fearEnabled ? { ...rawFear, signals: [], pending: [], disabled: !activeParams.fearEnabled } : rawFear;
  const kdOptions = getKDOptions(), fullMonthlySignals = computed.get(key);
  const fullKdSignals = syncBacktest || viewStrategy === 'kdFear' ? calculateKDSignals(data.rows, fullMonthlySignals, { ...kdOptions, baseAmount: activeParams.baseAmount }) : [];
  const monthlySignals = nextRange.replay ? fullMonthlySignals.filter(s => s.date <= nextRange.end) : fullMonthlySignals;
  const kdSignals = nextRange.replay ? fullKdSignals.filter(s => s.date <= nextRange.end) : fullKdSignals;
  const history = selectSignalHistory(viewStrategy, { monthlySignals, fearSignals: fear.signals, kdSignals, baseAmount: activeParams.baseAmount });

  renderStrategySummary(data, nextRange, activeParams, history, fear, { strategy: viewStrategy, kdOptions });
  if (syncBacktest) {
    updateBacktest({ rows: data.rows, monthlySignals, kdSignals, fearSignals: fear.signals, range: nextRange, baseAmount: activeParams.baseAmount, symbol: data.symbol, sentiment: sentimentRows, strategy: viewStrategy });
  }
  allCurrent = history.filter(r => r.date >= nextRange.start && r.date <= nextRange.end);
  current = activeParams.enabled && nextRange.frequency === 'daily' ? allCurrent : [];
  candleMap = new Map(data.rows.map(r => [r.date, r]));

  const stratLabel = isEn() ? strategyName(viewStrategy) : SIGNAL_STRATEGIES[viewStrategy];
  const fearSuffix = ['combined', 'kdFear'].includes(viewStrategy)
    ? (activeParams.fearEnabled ? bi(` + F&G 跌破 ${activeParams.fearThreshold}`, ` + F&G < ${activeParams.fearThreshold}`) : bi('（未启用恐慌加投）', ' (Fear overlay off)'))
    : '';
  $('signal-note').textContent = nextRange.frequency !== 'daily' ? bi('买入信号仅在 1 日 K 线显示', 'Buy signals display on Daily charts only')
    : !activeParams.enabled ? bi('买入信号已隐藏', 'Buy signals hidden')
      : activeParams.baseAmount === 0 ? bi('当前标的 1N = 0.00，不生成买入信号', 'Base N is 0.00; no buy signals generated')
        : bi(`当前区间 ${allCurrent.length} 笔 · ${stratLabel} · 每月 ${activeParams.buyDay} 日${fearSuffix}`, `${allCurrent.length} signals in range · ${stratLabel} · Day ${activeParams.buyDay} monthly${fearSuffix}`);

  const usesKD = viewStrategy === 'kdFear';
  $('strategy-heading').textContent = bi(`${stratLabel}买入信号`, `${stratLabel} Signals`);
  $('signal-pyramid-explanation').hidden = usesKD;
  $('signal-strategy-rule').textContent = usesKD
    ? bi('按已收盘周线加权K分档，恐慌信号独立加投。月度信号收盘确认后，在下一可用交易日开盘成交。', 'Scales monthly buys by completed-week Weighted K; Fear signals stack independently. Monthly signals confirm at close and fill next open.')
    : bi('月跌幅金字塔与恐慌加投独立累加。月度按信号日展示，在下一可用交易日开盘成交。', 'Dip Pyramid DCA and Fear Buy-the-Dip stack independently. Signals display on trigger date and fill at the next trading day\'s open.');
  renderSignalTable();
}

export function signalTooltipRows(signal) {
  if (Array.isArray(signal)) return signal.flatMap(signalTooltipRows);
  const amt = formatMoney(signal.amount);
  if (signal.type === 'fear') return [
    [bi('信号类型', 'Signal Type'), bi('恐慌加投', 'Fear Buy-the-Dip')],
    [bi('指数信号日', 'F&G Date'), signal.signalDate],
    [bi('F&G 下穿', 'F&G Cross'), `${signal.previousScore.toFixed(2)} → ${signal.score.toFixed(2)}`],
    [bi('触发 / 重置', 'Trigger / Rearm'), `${signal.fearThreshold} / ${signal.rearmThreshold}`],
    [bi('买入（N）', 'Size (N)'), `${signal.multiple}N`],
    [bi('投入金额', 'Amount'), amt]
  ];
  if (signal.strategy === 'regular') return [
    [bi('信号类型', 'Signal Type'), bi('普通定投', 'Regular DCA')],
    [bi('定投所属月份', 'Plan Month'), signal.scheduledMonth],
    [bi('计划定投日', 'Scheduled Date'), signal.scheduledDate],
    [bi('买入（N）', 'Size (N)'), '1N'],
    [bi('投入金额', 'Amount'), amt],
    [bi('成交口径', 'Execution'), bi('信号收盘后，下一交易日开盘', 'Confirm at close, fill next open')]
  ];
  if (signal.strategy === 'kd') return [
    [bi('信号类型', 'Signal Type'), bi('加权K定投', 'Weighted K DCA')],
    [bi('定投所属月份', 'Plan Month'), signal.scheduledMonth],
    [bi('计划定投日', 'Scheduled Date'), signal.scheduledDate],
    [bi('使用的周收盘', 'Weekly Bar'), signal.signalWeek ?? bi('无已完成周线', 'No completed weeks')],
    [bi('月K', 'Monthly K'), signal.monthK?.toFixed(2) ?? '—'],
    [bi('季度K', 'Quarterly K'), signal.quarterK?.toFixed(2) ?? '—'],
    [bi('加权K', 'Weighted K'), signal.weightedK?.toFixed(2) ?? '—'],
    [bi('买入（N）', 'Size (N)'), `${formatMultiple(signal.multiple)}N`],
    [bi('投入金额', 'Amount'), amt],
    [bi('成交口径', 'Execution'), bi('信号收盘后，下一交易日开盘', 'Confirm at close, fill next open')]
  ];
  return [
    [bi('信号类型', 'Signal Type'), bi('月度定投', 'Monthly DCA')],
    [bi('定投所属月份', 'Plan Month'), signal.scheduledMonth],
    [bi('计划定投日', 'Scheduled Date'), signal.scheduledDate],
    [bi('近月高点', '1M Rolling High'), signal.monthHigh.toFixed(2)],
    [bi('距高点回撤', 'Drawdown'), `${(signal.drawdown * 100).toFixed(2)}%`],
    [bi('买入（N）', 'Size (N)'), `${signal.multiple}N`],
    [bi('投入金额', 'Amount'), amt]
  ];
}

export function showMarketTooltip(tip, row, { x, y, width, symbol, frequency, signal = signalForDate(row.date) }) {
  const freqLabel = { daily: bi('日线', 'Daily'), weekly: bi('周线', 'Weekly'), monthly: bi('月线', 'Monthly') }[frequency];
  tooltipContent(tip, {
    title: `${symbol} · ${row.date}`,
    rows: [
      [bi('开盘价', 'Open'), row.open.toFixed(2)], [bi('最高价', 'High'), row.high.toFixed(2)],
      [bi('最低价', 'Low'), row.low.toFixed(2)], [bi('收盘价', 'Close'), row.close.toFixed(2)],
      ...(signal ? signalTooltipRows(signal) : [])
    ],
    footer: `${bi('前复权 · ', 'Adjusted · ')}${freqLabel}`
  });
  positionTooltip(tip, x, y, width);
}

export function drawSignalMarkers(frame) {
  const layer = $('signal-layer');
  if (!frame || !current.length) { layer.replaceChildren(); layer.dataset.layout = ''; return; }
  const points = current.map(signal => ({ signal, x: frame.x(signal.date), row: candleMap.get(signal.date) })).filter(p => p.row);
  const floating = !!layer.closest('.floating-charts');
  const layout = JSON.stringify([market.symbol, frame.w, frame.h, frame.bottom, floating, points.map(({ signal, x, row }) => [signal, row, x, frame.y(row.low)])]);
  if (layer.dataset.layout === layout) return;
  layer.dataset.layout = layout; layer.replaceChildren();

  const dense = points.some((p, i) => i && p.x > points[i - 1].x && p.x - points[i - 1].x < 54);
  const sameDateCounts = new Map(), totalsByDate = new Map();
  for (const { signal } of points) totalsByDate.set(signal.date, (totalsByDate.get(signal.date) || 0) + 1);

  for (const p of points) {
    const slot = sameDateCounts.get(p.signal.date) || 0;
    sameDateCounts.set(p.signal.date, slot + 1);
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'buy-marker' + (p.signal.type === 'fear' ? ' is-fear' : '') + (dense ? ' is-compact' : '');
    marker.textContent = 'buy ' + p.signal.multiple.toLocaleString('en-US', { maximumFractionDigits: 4 }) + 'N';
    marker.dataset.date = p.signal.date; marker.dataset.type = p.signal.type; marker.dataset.multiple = p.signal.multiple;
    const enLabel = p.signal.type === 'fear' ? 'Fear Buy' : (p.signal.strategy === 'kd' ? 'Weighted K' : 'Monthly Dip');
    marker.setAttribute('aria-label', bi(
      `${p.signal.date} ${signalName(p.signal)} 买入 ${formatMultiple(p.signal.multiple)}N，${p.signal.amount.toFixed(2)}`,
      `${p.signal.date} ${enLabel} buy ${formatMultiple(p.signal.multiple)}N, $${p.signal.amount.toFixed(2)}`
    ));
    marker.style.left = p.x + 'px';
    marker.style.top = (floating
      ? Math.min(frame.h - frame.bottom - 12 - (totalsByDate.get(p.signal.date) - 1) * 12, frame.y(p.row.low) + 3) + slot * 12
      : Math.min(frame.h - frame.bottom - 47, frame.y(p.row.low) + 8) + slot * 24) + 'px';

    const show = () => showMarketTooltip($('price-tooltip'), p.row, {
      x: p.x, y: Math.min(frame.h - 32, frame.y(p.row.low)), width: frame.w, symbol: market.symbol, frequency: 'daily', signal: p.signal
    });
    for (const evt of ['pointerenter', 'focus', 'click']) marker.addEventListener(evt, show);
    marker.addEventListener('pointerleave', e => { if (!e.relatedTarget?.closest?.('#price-tooltip')) $('price-tooltip').hidden = true; });
    marker.addEventListener('blur', () => { $('price-tooltip').hidden = true; });
    layer.append(marker);
  }
}

function renderSignalTable() {
  if (!$('signal-table').closest('details').open) return;
  $('signal-table').replaceChildren(...allCurrent.slice().reverse().map(s => {
    const metricLabel = s.type === 'fear' ? '—'
      : s.strategy === 'kd' ? `${bi('加权K ', 'Weighted K ')}${s.weightedK?.toFixed(2) ?? bi('无周线，按1N', 'No weekly bar, 1N')}`
        : s.strategy === 'regular' ? bi('固定1N', 'Fixed 1N') : (s.drawdown * 100).toFixed(2) + '%';
    const typeLabel = s.type === 'fear'
      ? `${bi('恐慌加投 · F&G ', 'Fear Buy · F&G ')}${s.score.toFixed(2)}`
      : `${isEn() ? (s.strategy === 'kd' ? 'Weighted K' : s.strategy === 'regular' ? 'Regular' : 'Monthly Dip') : signalName(s)} · ${s.scheduledMonth}`;
    return tableRow([s.date, typeLabel, metricLabel, formatMultiple(s.multiple) + 'N', formatMoney(s.amount)]);
  }));
  const totalAmount = formatMoney(allCurrent.reduce((sum, s) => sum + s.amount, 0));
  $('signal-total').textContent = bi(`当前区间 ${allCurrent.length} 笔 · 合计 ${totalAmount}`, `${allCurrent.length} signals in range · Total ${totalAmount}`);
}

function apply() {
  const rawBaseAmount = String($('base-amount').value ?? '').trim(), rawFearInput = String($('fear-buy-count').value ?? '').trim();
  const buyDay = Number($('buy-day').value), baseAmount = Number(rawBaseAmount);
  const fearThreshold = Number($('fear-threshold').value), rawFearCount = Number(rawFearInput);
  const err = !Number.isInteger(buyDay) || buyDay < 1 || buyDay > 31 ? bi('定投日须为 1–31 的整数', 'Monthly DCA Day must be an integer from 1 to 31')
    : !rawBaseAmount || !validBaseAmount(baseAmount) ? bi('N 请输入 0 或不小于 0.01 的有效金额', 'Enter 0 or a valid amount ≥ 0.01 for N')
      : !Number.isFinite(fearThreshold) || fearThreshold <= 0 || fearThreshold > 95 ? bi('F&G 阈值请输入大于 0 且不超过 95 的数值', 'Fear Threshold must be > 0 and ≤ 95')
        : !rawFearInput || (rawFearCount !== 0 && !validFearBuyCount(rawFearCount, baseAmount))
          ? bi('恐慌加投倍数须为 0（不启用）或不小于 1 的整数，且加投金额须在可计算范围内', 'Fear Multiplier must be 0 (off) or an integer ≥ 1 within computable range') : '';
  if (err) { $('signal-error').textContent = err; return; }
  $('signal-error').textContent = '';

  const symbol = activeSymbol(market?.symbol || 'SPY'), fearEnabled = rawFearCount !== 0;
  const fearBuyCount = fearEnabled ? rawFearCount : symbolParams(symbol).fearBuyCount;
  setSymbolParams(symbol, { baseAmount, fearBuyCount, fearEnabled });
  const alloc = getAllocationState();
  setAllocationState({ ...alloc, fearEnabled: { ...alloc.fearEnabled, [symbol]: fearEnabled } });
  setStrategyParams({ buyDay, baseAmount, fearThreshold, fearBuyCount, fearEnabled, enabled: $('signals-enabled').checked });
  saveStrategySettings();
  appEvents.dispatchEvent(new CustomEvent(events.strategySettings));
}

export function initStrategyOverlay({ includeSubmodules = true } = {}) {
  if (includeSubmodules) initBacktest();
  market = viewRange = null; current = []; allCurrent = []; candleMap = new Map();
  const initialParams = loadStrategySettings();

  const syncStatusSwitch = () => {
    const kd = getSignalStrategy() === 'kdFear';
    $('status-strategy-combined').setAttribute('aria-pressed', String(!kd));
    $('status-strategy-kdFear').setAttribute('aria-pressed', String(kd));
  };
  syncStatusSwitch();
  for (const [id, strategy] of [['status-strategy-combined', 'combined'], ['status-strategy-kdFear', 'kdFear']]) {
    $(id).addEventListener('click', () => {
      if (getSignalStrategy() === strategy) return;
      setSignalStrategy(strategy); syncStatusSwitch();
      updateSignals(market, viewRange, { syncBacktest: false, seedStore: false });
      appEvents.dispatchEvent(new CustomEvent(events.strategyView, { detail: getSignalStrategy() }));
    });
  }

  invalidateAllMarketSnapshots({ notify: false });
  $('price-tooltip').addEventListener('pointerleave', () => { $('price-tooltip').hidden = true; });
  $('signal-table').closest('details').addEventListener('toggle', renderSignalTable);
  if (isEn() && $('buy-day')?.options) for (const opt of Array.from($('buy-day').options)) opt.textContent = opt.value;

  $('fear-threshold').value = initialParams.fearThreshold;
  $('fear-buy-count').value = initialParams.fearEnabled ? initialParams.fearBuyCount : 0;
  $('buy-day').value = initialParams.buyDay;
  $('base-amount').value = initialParams.baseAmount;
  $('signals-enabled').checked = initialParams.enabled;
  appEvents.dispatchEvent(new CustomEvent(events.symbolSettings));

  $('symbol').addEventListener('change', () => syncControlsForSymbol(activeSymbol(market?.symbol || 'SPY')));
  for (const id of ['buy-day', 'base-amount', 'fear-threshold', 'fear-buy-count', 'signals-enabled']) {
    $(id).addEventListener(['base-amount', 'fear-threshold', 'fear-buy-count'].includes(id) ? 'input' : 'change', apply);
  }
  if (includeSubmodules) initAllocationDialog();

  $('signal-download').addEventListener('click', () => {
    if (!market || !allCurrent.length) return;
    const viewStrategy = getSignalStrategy();
    downloadCSV(`${market.symbol}-${viewStrategy}-dca-signals.csv`, formatCSV([
      ['Symbol', 'Date', 'BuyDay', 'BaseAmountUSD', 'MonthCutoff', 'MonthHigh', 'Drawdown', 'Multiple', 'AmountUSD',
        'SignalType', 'SignalDate', 'FearScore', 'FearThreshold', 'RearmThreshold', 'ScheduledMonth', 'ScheduledDate',
        'Strategy', 'MonthK', 'QuarterK', 'WeightedK', 'SignalWeek'],
      ...allCurrent.map(s => [
        market.symbol, s.date, s.buyDay, s.baseAmount,
        ...(s.strategy === 'regular' ? ['', '', ''] : [s.cutoff, s.monthHigh, s.drawdown]),
        s.multiple, s.amount, s.type, s.signalDate ?? '', s.score ?? '', s.fearThreshold ?? '', s.rearmThreshold ?? '',
        s.scheduledMonth ?? '', s.scheduledDate ?? '', viewStrategy, s.monthK ?? '', s.quarterK ?? '', s.weightedK ?? '', s.signalWeek ?? ''
      ])
    ]));
  });
}
