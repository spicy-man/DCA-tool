import { SYMBOLS } from '../../domain/market.mjs';
import { calculateKDSignals, calculateKDSeries, kdMultiple } from '../../domain/kd-strategy.mjs';
import { evaluateFearStrategy } from '../../domain/fear-strategy.mjs';
import { calculatePyramidSignals } from '../../domain/pyramid-strategy.mjs';
import { allocateWeightedAmounts, estimateMonthlyBuy, nextMonthlyPlan, summarizePortfolioFunding, validTotalAmount, validWeight } from '../../domain/strategy-summary.mjs';
import { appEvents, events } from '../../services/events.mjs';
import { clearFailedMarketSymbols, ensureMarketSnapshots, getMarketRows, isMarketLoading, onMarketStoreChange } from '../../services/market-store.mjs';
import { el, formatMoney } from '../../ui/format.mjs';
import { bindDialogExitFallback, closeDialog, enableDialogLightDismiss } from '../../ui/dialog-utils.mjs';
import { getKDOptions, readKDTierFactor, setKDTierFactor } from './kd.mjs';
import { formatFearStatus } from './summary.mjs';
import { drawBacktestChart, renderBacktestTable } from './backtest-view.mjs';
import { bi } from '../../i18n/index.mjs';
import {
  STRATEGY_DEFAULTS, activeSymbol, getAllocationState, getSentimentRows, onSentimentChange,
  saveStrategySettings, setAllocationState, setStrategyParams, setSymbolParams, signalSettings,
  symbolParams, syncControlsForSymbol, validAllocationFearCount, validBaseAmount
} from './settings.mjs';

const $ = id => document.getElementById(id);
let disposePrevious = null;

function availableSymbolOptions() {
  const opts = $('symbol')?.options;
  return opts?.length
    ? Array.from(opts).map(o => ({ symbol: o.value, label: o.textContent || o.text || o.value }))
    : SYMBOLS.map(symbol => ({ symbol, label: symbol }));
}

function renderAllocationStatus(items, buyDay, fearThreshold, message, selectedPlan, kdOptions) {
  const plan = $('allocation-next-plan');
  if (!plan) return;
  const detail = $('allocation-next-detail'), recent = $('allocation-recent-signal'), recentDetail = $('allocation-recent-detail');
  const fearHeading = $('allocation-fear-heading'), fearState = $('allocation-fear-state'), fearDetail = $('allocation-fear-detail');
  plan.textContent = recent.textContent = fearState.textContent = message;
  detail.textContent = recentDetail.textContent = fearDetail.textContent = '';
  fearHeading.textContent = bi('恐慌加投状态', 'Fear Buy-the-Dip Status');
  if (!items.length) return;

  const useKD = selectedPlan === 'kdFear', sentimentRows = getSentimentRows(), history = [];
  const plans = items.map(({ symbol, rows, baseAmount }) => {
    const monthlySignals = calculatePyramidSignals(rows, { buyDay, baseAmount });
    const signals = useKD ? calculateKDSignals(rows, monthlySignals, { ...kdOptions, baseAmount }) : monthlySignals;
    const lastSignal = signals.at(-1);
    if (lastSignal) history.push({ symbol, date: lastSignal.date, amount: signals.reduce((s, sig) => sig.date === lastSignal.date ? s + sig.amount : s, 0) });
    const { expectedDate } = nextMonthlyPlan(rows, monthlySignals, buyDay);
    const kdState = useKD ? calculateKDSeries(rows, kdOptions).get(rows.at(-1).date) : null;
    const estimate = useKD
      ? { amount: baseAmount * (kdState ? kdMultiple(kdState.weightedK, kdOptions.tierFactor) : 1) }
      : estimateMonthlyBuy(rows, baseAmount, expectedDate, lastSignal?.date);
    return { symbol, expectedDate, amount: estimate?.amount, asOf: rows.at(-1).date };
  });

  const sameDate = plans.every(p => p.expectedDate === plans[0].expectedDate);
  const sameAsOf = plans.every(p => p.asOf === plans[0].asOf);
  const complete = sameDate && sameAsOf && plans.every(p => Number.isFinite(p.amount));
  plan.textContent = (sameDate ? plans[0].expectedDate : bi('各标的预计日期不同', 'Dates vary by asset')) +
    (complete ? bi(' · 暂估 ', ' · Est. ') + formatMoney(plans.reduce((s, p) => s + p.amount, 0)) : bi(' · 合计待定', ' · Total pending'));
  detail.textContent = plans.map(({ symbol, expectedDate, amount, asOf }) => [
    symbol, sameDate ? '' : expectedDate, Number.isFinite(amount) ? formatMoney(amount) : bi('金额待定', 'Pending'),
    sameAsOf ? '' : bi(`（行情截至 ${asOf}）`, `(through ${asOf})`)
  ].filter(Boolean).join(' ')).join('\n');

  const enabled = items.filter(i => i.fearBuyCount > 0);
  const states = sentimentRows.length ? enabled.map(i => ({ symbol: i.symbol, ...evaluateFearStrategy(i.rows, sentimentRows, { ...i, fearThreshold }) })) : [];
  const latestDate = history.reduce((d, s) => (s.date > d ? s.date : d), '');
  const recentSignals = history.filter(s => s.date === latestDate);
  recent.textContent = latestDate
    ? `${latestDate}${bi(' · 合计 ', ' · Total ')}${formatMoney(recentSignals.reduce((s, x) => s + x.amount, 0))}`
    : bi('暂无月度信号', 'No monthly signals yet');
  recentDetail.textContent = recentSignals.map(({ symbol, amount }) => `${symbol} ${formatMoney(amount)}`).join('\n');

  if (!states.length) {
    fearState.textContent = enabled.length ? bi('等待指数数据', 'Waiting for F&G data') : bi('未启用恐慌加投', 'Fear overlay disabled');
    return;
  }
  const fearStatus = formatFearStatus(states, fearThreshold);
  fearHeading.textContent = fearStatus.heading; fearState.textContent = fearStatus.status; fearDetail.textContent = fearStatus.detail;
}

export function initAllocationDialog() {
  disposePrevious?.();
  disposePrevious = null;
  const dialog = $('allocation-dialog'), openBtn = $('allocation-open');
  if (!dialog || !openBtn) return;

  const form = $('allocation-form'), planButtons = { combined: $('allocation-plan-pyramidFear'), kdFear: $('allocation-plan-kdFear') };
  const totalInput = $('allocation-total'), buyDayInput = $('allocation-buy-day'), thresholdInput = $('allocation-fear-threshold');
  const tierFactorInput = $('allocation-kd-tier-factor'), tierFactorError = $('allocation-kd-factor-error');
  const bulkFearInput = $('allocation-bulk-fear-count'), list = $('allocation-list'), summary = $('allocation-summary');
  const backtestMode = $('allocation-backtest-mode'), backtestPlot = $('allocation-backtest-plot');
  const tabEquity = $('allocation-tab-equity'), tabProfit = $('allocation-tab-profit'), scaleToggle = $('allocation-scale-toggle');
  const message = $('allocation-message');

  let inputs = new Map(), allocSeriesMode = 'profit', allocLogScale = true, lastBacktest = null;
  let lastTotal = STRATEGY_DEFAULTS.baseAmount, previewTierFactor = getKDOptions().tierFactor, previewTimer = null, isOpen = false;
  let selectedPlan = getAllocationState().plan;

  const cancelScheduledPreview = () => { if (previewTimer !== null) { clearTimeout(previewTimer); previewTimer = null; } };
  const runPreviewNow = () => { cancelScheduledPreview(); updatePreview(); };
  const schedulePreview = () => { cancelScheduledPreview(); previewTimer = setTimeout(() => { previewTimer = null; if (inputs.size) updatePreview(); }, 130); };
  const refreshIfOpen = () => { if ((dialog.open ?? isOpen) && inputs.size) runPreviewNow(); };

  const unsubStore = onMarketStoreChange(refreshIfOpen), unsubSent = onSentimentChange(refreshIfOpen);
  disposePrevious = () => { isOpen = false; cancelScheduledPreview(); unsubStore(); unsubSent(); };

  function validateTierFactor() {
    try {
      const value = readKDTierFactor(tierFactorInput.value);
      tierFactorInput.setAttribute('aria-invalid', 'false'); tierFactorError.textContent = '';
      return value;
    } catch (error) {
      tierFactorInput.setAttribute('aria-invalid', 'true');
      tierFactorError.textContent = bi(`${error.message}。仍显示上一次有效系数的预览。`, 'Weighted K Factor must be between 1 and 3. Preview uses last valid factor.');
      return null;
    }
  }

  const planName = p => (p === 'kdFear' ? bi('加权K定投', 'Weighted K DCA') : bi('月跌幅金字塔', 'Dip Pyramid DCA'));
  const selectPlan = plan => {
    selectedPlan = plan;
    for (const [val, btn] of Object.entries(planButtons)) btn.setAttribute('aria-pressed', String(val === selectedPlan));
  };
  const redrawAllocationChart = result => drawBacktestChart(backtestPlot, result, {
    seriesMode: allocSeriesMode, logScale: allocLogScale, baseAmount: lastTotal,
    principalLegend: $('allocation-principal-legend'), titlePrefix: bi('配比组合', 'Portfolio: ')
  });

  function parseAllocationForm() {
    const total = Number(totalInput.value), buyDay = Number(buyDayInput.value), fearThreshold = Number(thresholdInput.value);
    const totalValid = validTotalAmount(total);
    const buyDayValid = Number.isInteger(buyDay) && buyDay >= 1 && buyDay <= 31;
    const thresholdValid = Number.isFinite(fearThreshold) && fearThreshold > 0 && fearThreshold <= 95;
    const entries = [...inputs].map(([symbol, info]) => {
      const raw = info.input.value.trim(), weight = raw === '' ? 0 : Number(raw);
      const fearRaw = info.fearCountInput.value, fearCount = Number(fearRaw);
      return { symbol, info, raw, weight, fearRaw, fearCount, weightValid: validWeight(weight) };
    });
    const allocatedAmounts = totalValid ? allocateWeightedAmounts(total, entries) : new Map();
    return { total, buyDay, fearThreshold, totalValid, buyDayValid, thresholdValid, entries, allocatedAmounts };
  }

  function updatePreview() {
    const kdOptions = { ...getKDOptions(), tierFactor: previewTierFactor };
    $('allocation-status-heading').textContent = bi('组合策略状态 · ', 'Portfolio Status · ') + planName(selectedPlan);
    if ($('allocation-kd-funding')) {
      $('allocation-kd-funding').textContent = bi('另一方案资金需求待有效组合参数与行情就绪后显示。', 'Alternate strategy capital stats will appear once valid weights and market data load.');
    }
    const { total, buyDay, fearThreshold, totalValid, buyDayValid, thresholdValid, entries, allocatedAmounts } = parseAllocationForm();
    let sumWeight = 0, hasInvalid = false;
    const activeItems = [];
    for (const { symbol, info, raw, weight, fearRaw, fearCount, weightValid } of entries) {
      if (!validAllocationFearCount(fearRaw, 0)) hasInvalid = true;
      if (raw === '' || weight === 0) info.preview.textContent = totalValid ? '1N = 0.00' : bi('等待总金额', 'Enter Total 1N');
      else if (!weightValid) { info.preview.textContent = bi('配比无效', 'Invalid weight'); hasInvalid = true; }
      else {
        sumWeight += weight;
        if (!totalValid) info.preview.textContent = bi('等待总金额', 'Enter Total 1N');
        else {
          const computed = allocatedAmounts.get(symbol) ?? 0;
          if (validBaseAmount(computed) && validAllocationFearCount(fearRaw, computed)) {
            info.preview.textContent = '1N = ' + formatMoney(computed);
            if (computed >= 0.01) activeItems.push({ symbol, baseAmount: computed, fearBuyCount: fearCount });
          } else { info.preview.textContent = bi('金额无效', 'Invalid amount'); hasInvalid = true; }
        }
      }
    }

    const roundedSum = Math.round(sumWeight * 100) / 100;
    summary.textContent = roundedSum === 0 ? bi('配比合计：0%（剩余 100% 未分配）', 'Total Weight: 0% (100% unallocated)')
      : Math.abs(roundedSum - 100) < 1e-6 ? bi('配比合计：100%', 'Total Weight: 100%')
        : roundedSum < 100
          ? bi(`配比合计：${roundedSum}%（剩余 ${Math.round((100 - roundedSum) * 100) / 100}% 未分配）`, `Total Weight: ${roundedSum}% (${Math.round((100 - roundedSum) * 100) / 100}% unallocated)`)
          : bi(`配比合计：${roundedSum}%（已超出 100%）`, `Total Weight: ${roundedSum}% (exceeds 100%)`);

    const estimatePeak = $('allocation-estimate-peak'), estimateNote = $('allocation-estimate-note');
    if (!estimatePeak || !estimateNote) return;
    const setEstimate = (avgText, peakText, annualText, noteText, backtest = null) => {
      if ($('allocation-estimate-average')) $('allocation-estimate-average').textContent = avgText;
      estimatePeak.textContent = peakText;
      if ($('allocation-estimate-annual-peak')) $('allocation-estimate-annual-peak').textContent = annualText;
      estimateNote.textContent = noteText;
      const backtestWrap = $('allocation-backtest-wrap'), backtestResults = $('allocation-backtest-results');
      if (!backtestWrap || !backtestResults) return;
      lastBacktest = backtest; lastTotal = totalValid ? total : STRATEGY_DEFAULTS.baseAmount;
      if (!backtest?.results?.length) {
        backtestWrap.hidden = true; backtestResults.replaceChildren(); backtestPlot?.replaceChildren();
        return;
      }
      backtestWrap.hidden = false;
      if ($('allocation-backtest-period')) {
        const years = ((Date.parse(backtest.end) - Date.parse(backtest.start)) / (365.25 * 86400000)).toFixed(1);
        $('allocation-backtest-period').textContent = bi(`组合回测 · ${backtest.start} — ${backtest.end} · ${years}年`, `Portfolio Backtest · ${backtest.start} — ${backtest.end} · ${years}Y`);
      }
      renderBacktestTable(backtestResults, backtest.results);
      redrawAllocationChart(backtest);
    };

    const needsFear = activeItems.some(i => i.fearBuyCount > 0);
    if (!totalValid || !buyDayValid || !thresholdValid || hasInvalid) {
      renderAllocationStatus([], buyDay, fearThreshold, bi('请检查组合参数', 'Check portfolio inputs'), selectedPlan);
      setEstimate('—', '—', '—', bi('请输入有效的定投日、阈值、总金额、配比和加投倍数后自动测算', 'Enter valid DCA day, threshold, total amount, weights, and multipliers to preview'));
      return;
    }
    if (!activeItems.length) {
      renderAllocationStatus([], buyDay, fearThreshold, bi('暂无投入标的', 'No allocated assets'), selectedPlan);
      setEstimate('0.00 (0N)', '0.00 (0N)', '0.00 (0N)', bi('当前配比下各标的均为 0.00，无买入资金需求', 'All weights are 0% under current settings; no capital required'));
      return;
    }
    ensureMarketSnapshots(activeItems.map(i => i.symbol));
    if (activeItems.some(i => !getMarketRows(i.symbol)?.length && isMarketLoading(i.symbol))) {
      const calc = bi('正在测算…', 'Calculating…');
      renderAllocationStatus([], buyDay, fearThreshold, bi('正在读取行情', 'Loading market data'), selectedPlan);
      setEstimate(calc, calc, calc, bi('正在读取各标的历史行情数据…', 'Loading historical market data for portfolio assets…'));
      return;
    }
    const items = activeItems.map(i => ({ ...i, rows: getMarketRows(i.symbol) }));
    const missingMarket = items.some(i => !i.rows?.length), sentimentRows = getSentimentRows();
    renderAllocationStatus(missingMarket ? [] : items, buyDay, fearThreshold, bi('等待各标的行情', 'Waiting for market data'), selectedPlan, kdOptions);
    const noData = bi('暂无数据', 'Unavailable');
    if (missingMarket || (needsFear && !sentimentRows.length)) {
      setEstimate(noData, noData, noData, needsFear
        ? bi('等待恐慌指数与各标的历史行情就绪后自动测算', 'Waiting for Fear & Greed Index and asset market data')
        : bi('等待各标的历史行情就绪后自动测算', 'Waiting for asset historical market data'));
      return;
    }
    const mode = backtestMode?.value === 'actual' ? 'actual' : 'equal';
    const funding = summarizePortfolioFunding({ items, sentiment: sentimentRows, buyDay, fearThreshold, mode, totalBaseAmount: total, kdOptions, plan: selectedPlan });
    if (!funding) {
      setEstimate(noData, noData, noData, bi('当前设置下，组合标的没有共同的可回测区间。', 'No overlapping history for the portfolio under the current settings.'));
      return;
    }

    const otherId = selectedPlan === 'kdFear' ? 'combined' : 'kdFear', other = funding.backtest?.results.find(s => s.id === otherId);
    if (other && $('allocation-kd-funding')) {
      const shared = mode === 'equal'
        ? bi(`五策略共同供资的历史最大单月外部入金为 ${formatMoney(funding.backtest.fundingPeak)}。`, ` Peak single-month external deposit across all 5 shared-funding accounts: ${formatMoney(funding.backtest.fundingPeak)}.`)
        : '';
      $('allocation-kd-funding').textContent = bi(
        `另一方案（${planName(otherId)}）：累计买入 ${formatMoney(other.monthlyBought)}，月均 ${formatMoney(other.monthlyBought / funding.months)}，单月最高买入 ${formatMoney(other.maxMonthly)}。${shared}`,
        `Alternate (${planName(otherId)}): Total bought ${formatMoney(other.monthlyBought)}, monthly avg ${formatMoney(other.monthlyBought / funding.months)}, max month ${formatMoney(other.maxMonthly)}.${shared}`
      );
    }

    const fmtFunding = v => `${formatMoney(v)}${bi('（', ' (')}${(v / total).toLocaleString('en-US', { maximumFractionDigits: 2 })}N${bi('）', ')')}`;
    const [avgText, peakText, annualText] = [funding.average, funding.peak, funding.annualPeak].map(fmtFunding);
    if (funding.peak > 0) {
      const mLabel = funding.peakMonths[0] + (funding.peakMonths.length > 1 ? bi(` 等 ${funding.peakMonths.length} 个月`, ` (+${funding.peakMonths.length - 1} tied)`) : '');
      const breakdown = funding.peakBreakdown.map(e => `${e.symbol} ${formatMoney(e.amount)}`).join(bi(' ＋ ', ' + '));
      setEstimate(avgText, peakText, annualText, bi(
        `峰值月份 ${mLabel}（${breakdown}）\n测算方案 ${planName(selectedPlan)} · 区间 ${funding.start.slice(0, 7)} — ${funding.end.slice(0, 7)}（${funding.months} 个月）· 累计买入 ${formatMoney(funding.total)}`,
        `Peak month ${mLabel} (${breakdown})\nPlan: ${planName(selectedPlan)} · ${funding.start.slice(0, 7)} — ${funding.end.slice(0, 7)} (${funding.months} mos) · Total bought ${formatMoney(funding.total)}`
      ), funding.backtest);
    } else {
      setEstimate(avgText, peakText, annualText, bi(`${funding.start.slice(0, 7)} — ${funding.end.slice(0, 7)} 区间内无成交买入`, `No orders filled between ${funding.start.slice(0, 7)} — ${funding.end.slice(0, 7)}`), funding.backtest);
    }
  }

  function renderList() {
    const allocation = getAllocationState();
    inputs = new Map();
    list.replaceChildren(...availableSymbolOptions().map(({ symbol, label }) => {
      const savedWeight = allocation.weights[symbol], params = symbolParams(symbol), savedFear = allocation.fearEnabled?.[symbol];
      const input = el('input', {
        type: 'number', min: '0', max: '10000', step: 'any', inputMode: 'decimal', placeholder: '0',
        class: 'allocation-weight-input', 'aria-label': symbol + bi(' 配比百分比', ' allocation %'),
        value: validWeight(savedWeight) ? String(savedWeight) : '0'
      });
      const preview = el('span', { class: 'allocation-preview' });
      const fearCountInput = el('input', {
        type: 'number', min: '0', step: '1', inputMode: 'numeric',
        'aria-label': symbol + bi(' 恐慌加投倍数', ' fear multiplier'),
        value: String((typeof savedFear === 'boolean' ? savedFear : params.fearEnabled) ? params.fearBuyCount : 0)
      });
      for (const n of [input, fearCountInput]) n.addEventListener('input', () => { message.textContent = ''; schedulePreview(); });
      inputs.set(symbol, { input, preview, fearCountInput });
      return el('li', null,
        el('span', { class: 'allocation-symbol-label', text: label }),
        el('label', { class: 'allocation-weight-wrap' }, input, el('span', { text: '%' })),
        preview,
        el('label', { class: 'allocation-fear-count' }, fearCountInput, bi('倍', '×'))
      );
    }));
    runPreviewNow();
  }

  const subscribe = $('allocation-reminder');
  if (subscribe) subscribe.onclick = () => {
    const tierFactor = validateTierFactor();
    if (tierFactor === null) return;
    const { total, buyDay, fearThreshold, entries } = parseAllocationForm();
    const items = entries.filter(e => e.weight !== 0).map(e => ({
      symbol: e.symbol, weight: e.weight, fearCount: e.fearRaw.trim() ? e.fearCount : NaN
    }));
    subscribe.dispatchEvent(new CustomEvent('reminder-plan', { detail: {
      kind: 'portfolio', strategy: selectedPlan, total, buyDay, fearThreshold, tierFactor, items
    } }));
  };

  openBtn.addEventListener('click', () => {
    const allocation = getAllocationState(), params = signalSettings();
    clearFailedMarketSymbols(); selectPlan(allocation.plan);
    buyDayInput.value = String(params.buyDay); thresholdInput.value = String(params.fearThreshold);
    previewTierFactor = getKDOptions().tierFactor; tierFactorInput.value = String(previewTierFactor);
    tierFactorInput.setAttribute('aria-invalid', 'false'); tierFactorError.textContent = '';
    bulkFearInput.value = '';
    totalInput.value = String(validTotalAmount(allocation.totalAmount) ? allocation.totalAmount : (validTotalAmount(params.baseAmount) ? params.baseAmount : STRATEGY_DEFAULTS.baseAmount));
    message.textContent = ''; isOpen = true; dialog.showModal?.(); renderList();
  });

  $('allocation-cancel').addEventListener('click', () => { isOpen = false; cancelScheduledPreview(); closeDialog(dialog); });
  dialog.addEventListener('close', () => { isOpen = false; cancelScheduledPreview(); });
  bindDialogExitFallback(dialog); enableDialogLightDismiss(dialog);

  for (const input of [totalInput, buyDayInput, thresholdInput]) input.addEventListener('input', () => { message.textContent = ''; schedulePreview(); });
  for (const [plan, btn] of Object.entries(planButtons)) btn.addEventListener('click', () => { if (plan !== selectedPlan) { selectPlan(plan); message.textContent = ''; runPreviewNow(); } });
  tierFactorInput.addEventListener('input', () => { const v = validateTierFactor(); if (v !== null && v !== previewTierFactor) { previewTierFactor = v; schedulePreview(); } });

  $('allocation-apply-fear-count').addEventListener('click', () => {
    const raw = bulkFearInput.value;
    if (!validAllocationFearCount(raw, 0)) { message.textContent = bi('统一恐慌加投倍数须为不小于 0 的整数', 'Bulk Fear Multiplier must be an integer ≥ 0'); return; }
    for (const { fearCountInput } of inputs.values()) fearCountInput.value = String(Number(raw));
    message.textContent = ''; runPreviewNow();
  });
  backtestMode?.addEventListener('change', runPreviewNow);

  for (const [btn, mode] of [[tabEquity, 'equity'], [tabProfit, 'profit']]) {
    btn?.addEventListener('click', () => {
      if (allocSeriesMode === mode) return;
      allocSeriesMode = mode;
      tabEquity?.setAttribute('aria-selected', String(allocSeriesMode === 'equity'));
      tabProfit?.setAttribute('aria-selected', String(allocSeriesMode === 'profit'));
      if (lastBacktest) redrawAllocationChart(lastBacktest);
    });
  }
  scaleToggle?.addEventListener('click', () => {
    allocLogScale = !allocLogScale; scaleToggle.setAttribute('aria-pressed', String(allocLogScale));
    if (lastBacktest) redrawAllocationChart(lastBacktest);
  });

  form.addEventListener('submit', event => {
    event.preventDefault(); cancelScheduledPreview();
    const tierFactor = validateTierFactor();
    if (tierFactor === null) return;
    const { total, buyDay, fearThreshold, totalValid, buyDayValid, thresholdValid, entries, allocatedAmounts } = parseAllocationForm();
    if (!buyDayValid) { message.textContent = bi('定投日须为 1–31 的整数', 'Monthly DCA Day must be an integer from 1 to 31'); return; }
    if (!thresholdValid) { message.textContent = bi('F&G 阈值请输入大于 0 且不超过 95 的数值', 'Fear Threshold must be > 0 and ≤ 95'); return; }
    if (!totalValid) { message.textContent = bi('总定投金额请输入不小于 0.01 的有效数值', 'Total Base Amount must be at least 0.01'); return; }

    const allocation = getAllocationState(), nextWeights = { ...allocation.weights }, nextFear = { ...allocation.fearEnabled }, updates = [];
    for (const { symbol, weight, fearRaw, fearCount, weightValid } of entries) {
      if (!weightValid) { message.textContent = bi(`${symbol} 配比请输入 0 至 10000 之间的有效百分比`, `${symbol} weight must be between 0 and 10000`); return; }
      const computed = weight === 0 ? 0 : (allocatedAmounts.get(symbol) ?? 0);
      if (!validAllocationFearCount(fearRaw, computed)) {
        message.textContent = bi(`${symbol} 恐慌加投倍数须为不小于 0 的整数，且不能超出有效计算范围`, `${symbol} fear multiplier must be an integer ≥ 0 within computable range`);
        return;
      }
      if (!validBaseAmount(computed)) {
        message.textContent = bi(`${symbol} 折算后的定投金额（${computed.toFixed(2)}）超出有效计算范围`, `${symbol} allocated amount (${computed.toFixed(2)}) exceeds computable range`);
        return;
      }
      const fearEnabled = fearCount > 0;
      nextWeights[symbol] = weight; nextFear[symbol] = fearEnabled;
      updates.push([symbol, computed, fearEnabled ? fearCount : symbolParams(symbol).fearBuyCount, fearEnabled]);
    }
    setAllocationState({ totalAmount: total, weights: nextWeights, fearEnabled: nextFear, plan: selectedPlan });
    for (const [symbol, baseAmount, fearBuyCount, fearEnabled] of updates) setSymbolParams(symbol, { baseAmount, fearBuyCount, fearEnabled });
    setStrategyParams({ ...signalSettings(), buyDay, fearThreshold });
    syncControlsForSymbol(activeSymbol(), { notify: false });
    saveStrategySettings(); isOpen = false; closeDialog(dialog);
    setKDTierFactor(tierFactor, undefined, { notify: false });
    appEvents.dispatchEvent(new CustomEvent(events.strategySettings));
  });
}
