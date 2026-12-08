import { KD_DEFAULTS, normalizeKDOptions, calculateKDSeries, kdMultiple, kdTierLevel } from '../../domain/kd-strategy.mjs';
import { chartInsets, createTradingScale, chartFont, periodKey, setupCanvas, drawCrosshair, drawXTicks, monotoneTangents } from '../../charts/geometry.mjs';
import { appEvents, events } from '../../services/events.mjs';
import { downloadCSV, formatCSV } from '../../ui/download.mjs';
import { formatMoney as money, tableRow, readStorage, writeStorage } from '../../ui/format.mjs';
import { tooltipContent, positionTooltip } from '../../ui/tooltip.mjs';
import { bi } from '../../i18n/index.mjs';

const $ = id => document.getElementById(id);
const storageKey = 'seeker.kd.v1';
const storageVersion = 2;
const number = v => (v == null ? '—' : v.toFixed(2));
const multiple = v => v.toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'N';

let options = { ...KD_DEFAULTS }, review = null, latestChart = null, activeRange = null, plotFrame = null;
let cachedLayout = null, staticLayer = null, hoverDate = null, hoverPointer = null;
let boundPlot = null, observedWrap = null, replayBound = false;

export const getKDOptions = () => ({ ...options });
export const readKDTierFactor = value => normalizeKDOptions({ tierFactor: Number(value) }).tierFactor;

function renderTiers() {
  const header = document.createElement('th');
  header.textContent = bi('投入金额', 'Buy Size');
  const tiers = Array.from({ length: 10 }, (_, level) => {
    const td = document.createElement('td');
    td.textContent = multiple(kdMultiple(90 - level * 10, options.tierFactor));
    return td;
  });
  $('kd-tier-row').replaceChildren(header, ...tiers);
  const highest = kdMultiple(0, options.tierFactor), base = review?.baseAmount;
  const cash = base == null ? '' : bi(`；按当前N计算为 $${money(base * highest)}`, ` ($${money(base * highest)} at current N)`);
  $('kd-risk').textContent = bi(
    `当前系数 ${options.tierFactor}，单笔最高 ${multiple(highest)}${cash}。若多个计划顺延至同月，单月需求可能更高。`,
    `At factor ${options.tierFactor}, max single buy is ${multiple(highest)}${cash}. Two rolled-over monthly orders in one month may total higher.`
  );
}

function syncFactorControl(preserveInput = false) {
  const input = $('main-kd-tier-factor'), error = $('main-kd-factor-error');
  if (input) {
    if (!preserveInput) input.value = String(options.tierFactor);
    input.setAttribute('aria-invalid', 'false');
  }
  if (error) error.textContent = '';
}

function saveOptions({ notify = true } = {}) {
  renderTiers();
  writeStorage(storageKey, JSON.stringify({ ...options, version: storageVersion }));
  if (notify) appEvents.dispatchEvent(new CustomEvent(events.strategySettings));
}

export function setKDTierFactor(value, source, { notify = true } = {}) {
  options = { ...options, tierFactor: readKDTierFactor(value) };
  syncFactorControl(source === 'main-kd-tier-factor');
  saveOptions({ notify });
}

function sampleKDPoints(states, { start, end, frequency = 'daily' }) {
  const points = [], buckets = frequency === 'daily' ? null : new Map();
  let previousWeek = null, lastDate = null, lastState = null;
  for (const [date, state] of states) {
    if (date < start) continue;
    if (date > end) break;
    if (!state) continue;
    if (buckets) { buckets.set(periodKey(date, frequency), { date, ...state }); continue; }
    lastDate = date; lastState = state;
    if (state.signalDate !== previousWeek) { points.push({ date, ...state }); previousWeek = state.signalDate; }
  }
  if (buckets) return [...buckets.values()];
  if (lastDate && points.at(-1)?.date !== lastDate) points.push({ date: lastDate, ...lastState });
  return points;
}

function countKDObservations(states, { start, end, frequency = 'daily' }) {
  let count = 0;
  const buckets = frequency === 'daily' ? null : new Set();
  for (const [date, state] of states) {
    if (date < start) continue;
    if (date > end) break;
    if (state) { if (buckets) buckets.add(periodKey(date, frequency)); else count++; }
  }
  return buckets ? buckets.size : count;
}

function updateChartMeta(states, range) {
  const frequency = range?.frequency || 'daily';
  const freqLabel = { daily: bi('日线视图', 'Daily view'), weekly: bi('周线视图', 'Weekly view'), monthly: bi('月线视图', 'Monthly view') }[frequency];
  const observationCount = countKDObservations(states, { start: range.start, end: range.end, frequency });
  if ($('kd-sample-note')) {
    $('kd-sample-note').textContent = bi(
      `按已收盘周线更新 · ${freqLabel} · 月K ${options.monthWeight}% / 季度K ${options.quarterWeight}%`,
      `Updated on completed weekly bars · ${freqLabel} · Monthly K ${options.monthWeight}% / Quarterly K ${options.quarterWeight}%`
    );
  }
  if ($('kd-observations')) {
    $('kd-observations').textContent = bi(`${observationCount.toLocaleString()} 条记录`, `${observationCount.toLocaleString('en-US')} records`);
  }
}

function matchedPoint(frame, date) {
  if (!date || !frame) return null;
  if (frame.frequency === 'daily') {
    if (date < frame.start || date > frame.end) return null;
    const state = frame.states?.get(date) ?? latestChart?.states?.get(date);
    return state ? { date, ...state } : null;
  }
  return frame.pointMap?.get(periodKey(date, frame.frequency)) ?? null;
}

function drawStaticKDLayer(c, layout) {
  const { left, right, top, pw, ph, w, h, y, xs, curves, xTicks } = layout;
  c.save();
  c.strokeStyle = '#e5eaf0'; c.lineWidth = 1; c.setLineDash([3, 4]);
  c.font = chartFont(11); c.fillStyle = '#607487'; c.textAlign = 'left'; c.textBaseline = 'middle';
  for (const tick of [0, 20, 40, 60, 80, 100]) {
    const py = y(tick);
    c.beginPath(); c.moveTo(left, py); c.lineTo(w - right, py); c.stroke();
    c.fillText(String(tick), w - right + 10, py);
  }
  c.restore();

  c.save();
  c.beginPath(); c.rect(left, top, pw, ph); c.clip();
  c.lineJoin = 'round'; c.setLineDash([]);
  for (const { color, lineWidth, ys, tangents } of curves) {
    if (xs.length === 1) {
      c.fillStyle = color; c.beginPath(); c.arc(xs[0], ys[0], Math.max(2, lineWidth + 0.5), 0, Math.PI * 2); c.fill();
      continue;
    }
    c.strokeStyle = color; c.lineWidth = lineWidth; c.beginPath(); c.moveTo(xs[0], ys[0]);
    for (let i = 0; i < xs.length - 1; i++) {
      const step = xs[i + 1] - xs[i];
      if (step <= 0) { c.lineTo(xs[i + 1], ys[i + 1]); continue; }
      const third = step / 3;
      c.bezierCurveTo(xs[i] + third, ys[i] + tangents[i] * third, xs[i + 1] - third, ys[i + 1] - tangents[i + 1] * third, xs[i + 1], ys[i + 1]);
    }
    c.stroke();
  }
  c.restore();

  c.font = chartFont(10); c.textBaseline = 'alphabetic';
  drawXTicks(c, xTicks, h, 9);
}

export function invalidateKDChart() { cachedLayout = null; plotFrame = null; }

export function drawKDChart() {
  const canvas = $('kd-plot');
  if (!canvas || $('kd-wrap')?.hidden) { plotFrame = null; return null; }
  const ctx = setupCanvas(canvas, { requireSize: true });
  if (!ctx) { plotFrame = null; return null; }
  const { c, w, h, dpr, pixelWidth, pixelHeight } = ctx;
  c.clearRect(0, 0, w, h);

  if (!latestChart || !activeRange) { cachedLayout = null; plotFrame = null; return null; }
  const { states, rows } = latestChart, { start, end, frequency = 'daily' } = activeRange;
  const { left, right } = chartInsets(w), top = 10, bottom = 32, pw = w - left - right, ph = h - top - bottom;
  if (!(pw > 0 && ph > 0)) { plotFrame = null; return null; }

  let layout = cachedLayout;
  if (!layout || layout.states !== states || layout.start !== start || layout.end !== end ||
      layout.frequency !== frequency || layout.calendarRef !== activeRange.calendar ||
      layout.w !== w || layout.h !== h || layout.dpr !== dpr) {
    const calendar = activeRange.calendar?.length ? activeRange.calendar : rows.filter(r => r.date >= start && r.date <= end).map(r => r.date);
    const points = sampleKDPoints(states, { start, end, frequency });
    if (!calendar.length || !points.length) { cachedLayout = null; plotFrame = null; return null; }
    const scale = createTradingScale(calendar, frequency, left, pw), x = scale.x, y = v => top + ((100 - v) / 100) * ph;
    const pointMap = frequency === 'daily' ? null : new Map(points.map(p => [periodKey(p.date, frequency), p]));
    const xs = Float64Array.from(points, p => x(p.date));
    const curves = [['monthK', '#0d9488', 1], ['quarterK', '#2563eb', 1], ['weightedK', '#c26e2b', 2.2]].map(([key, color, lineWidth]) => {
      const ys = Float64Array.from(points, p => y(p[key]));
      return { key, color, lineWidth, ys, tangents: monotoneTangents(xs, ys) };
    });
    layout = { states, start, end, frequency, calendarRef: activeRange.calendar, dpr, left, right, top, bottom, pw, ph, w, h, x, y, scale, points, pointMap, xs, curves, xTicks: scale.ticks(w < 500 ? 3 : 6), staticCanvas: null };
    if (typeof document !== 'undefined' && typeof c.drawImage === 'function') {
      if (!staticLayer || staticLayer.ownerDocument !== document || typeof staticLayer.getContext !== 'function') staticLayer = document.createElement('canvas');
      if (typeof staticLayer?.getContext === 'function') {
        if (staticLayer.width !== pixelWidth) staticLayer.width = pixelWidth;
        if (staticLayer.height !== pixelHeight) staticLayer.height = pixelHeight;
        const sc = staticLayer.getContext('2d');
        if (sc) {
          if (typeof sc.setTransform === 'function') sc.setTransform(dpr, 0, 0, dpr, 0, 0); else sc.scale(dpr, dpr);
          sc.clearRect(0, 0, w, h); drawStaticKDLayer(sc, layout); layout.staticCanvas = staticLayer;
        }
      }
    }
    cachedLayout = layout;
  }

  const { x, y } = layout;
  plotFrame = layout;
  if (layout.staticCanvas) c.drawImage(layout.staticCanvas, 0, 0, w, h);
  else drawStaticKDLayer(c, layout);

  if (hoverDate) {
    const point = matchedPoint(layout, hoverDate), crossX = x(point ? point.date : hoverDate);
    drawCrosshair(c, crossX, top, h - bottom, left, w - right, point ? y(point.weightedK) : hoverPointer?.y ?? null);
    if (point) {
      for (const [key, color, radius, bordered] of [['monthK', '#0d9488', 2.5, false], ['quarterK', '#2563eb', 2.5, false], ['weightedK', '#c26e2b', 4, true]]) {
        c.beginPath(); c.arc(crossX, y(point[key]), radius, 0, Math.PI * 2); c.fillStyle = color; c.fill();
        if (bordered) { c.strokeStyle = '#ffffff'; c.lineWidth = 1.5; c.stroke(); }
      }
    }
  }
  return plotFrame;
}

export function setKDHover(date, pointer = null) {
  hoverDate = date; hoverPointer = pointer;
  const tip = $('kd-tooltip');
  if (!date || !plotFrame || !latestChart || $('kd-wrap')?.hidden || $('kd-chart-collapse')?.inert) {
    if (tip) tip.hidden = true;
    drawKDChart();
    return;
  }
  const point = matchedPoint(plotFrame, date);
  if (tip) {
    if (point) {
      const bandLow = (9 - kdTierLevel(point.weightedK)) * 10, mult = kdMultiple(point.weightedK, options.tierFactor);
      tooltipContent(tip, {
        title: point.date,
        rows: [
          [bi('加权K', 'Weighted K'), number(point.weightedK)],
          [bi('月K', 'Monthly K'), number(point.monthK)],
          [bi('季度K', 'Quarterly K'), number(point.quarterK)],
          [bi('分档倍率', 'Tier Multiplier'), `${multiple(mult)}${bi('（', ' (')}${bandLow}–${bandLow + 10}${bi('）', ')')}`],
          [bi('周收盘', 'Weekly Bar'), point.signalDate]
        ],
        footer: point.full ? undefined : bi('处于指标预热期', 'Indicator warmup period')
      });
    } else {
      tooltipContent(tip, { title: date, rows: [[bi('加权K', 'Weighted K'), bi('该日期无可用周线指标', 'No weekly K data for this date')]] });
    }
    positionTooltip(tip, pointer?.x ?? plotFrame.x(point ? point.date : date), point ? plotFrame.y(point.weightedK) : pointer?.y ?? 60, plotFrame.w);
  }
  drawKDChart();
}

const hideKDHover = () => { setKDHover(null); appEvents.dispatchEvent(new CustomEvent(events.kdHover, { detail: null })); };

export function initKDControls() {
  if (!$('kd-panel')) return;
  options = { ...KD_DEFAULTS };
  try {
    const saved = JSON.parse(readStorage(storageKey) || 'null');
    if (saved) {
      const { version, ...storedOptions } = saved;
      const previous = normalizeKDOptions({ tierFactor: 2, ...storedOptions });
      const formerDefaults = version === undefined && previous.monthWeight === 40 && previous.quarterWeight === 60 &&
        previous.period === 9 && previous.signal === 3 && previous.tierFactor === 2;
      if (!formerDefaults) options = { ...KD_DEFAULTS, tierFactor: previous.tierFactor };
    }
  } catch {}
  syncFactorControl(); renderTiers();

  const factorInput = $('main-kd-tier-factor');
  factorInput?.addEventListener('input', () => {
    try { setKDTierFactor(factorInput.value, 'main-kd-tier-factor'); }
    catch (error) {
      factorInput.setAttribute('aria-invalid', 'true');
      if ($('main-kd-factor-error')) {
        $('main-kd-factor-error').textContent = bi(`${error.message}。仍显示上一次有效参数的结果。`, 'Weighted K Factor must be between 1 and 3. Showing last valid factor.');
      }
    }
  });

  const plot = $('kd-plot');
  if (plot && boundPlot !== plot) {
    boundPlot = plot;
    plot.addEventListener('pointermove', event => {
      if (!plotFrame?.points.length) return;
      const rect = plot.getBoundingClientRect(), mx = event.clientX - rect.left, my = event.clientY - rect.top;
      if (mx < plotFrame.left || mx > plotFrame.w - plotFrame.right || my < plotFrame.top || my > plotFrame.h - plotFrame.bottom) {
        hideKDHover(); return;
      }
      const date = plotFrame.scale.dateAt(mx);
      setKDHover(date, { x: mx, y: my });
      appEvents.dispatchEvent(new CustomEvent(events.kdHover, { detail: date }));
    });
    plot.addEventListener('pointerleave', hideKDHover);
  }

  const wrap = $('kd-wrap');
  if (wrap && observedWrap !== wrap && typeof ResizeObserver !== 'undefined') {
    observedWrap = wrap;
    new ResizeObserver(() => { if (latestChart) drawKDChart(); }).observe(wrap);
  }
  if (!replayBound) {
    replayBound = true;
    appEvents.addEventListener(events.replayRange, event => {
      if (!latestChart || !event.detail || event.detail === activeRange) return;
      activeRange = event.detail; hoverDate = hoverPointer = null;
      if ($('kd-tooltip')) $('kd-tooltip').hidden = true;
      updateChartMeta(latestChart.states, activeRange); drawKDChart();
    });
  }
  $('kd-download').addEventListener('click', exportOrders);
}

function exportOrders() {
  if (!review) return;
  const { symbol, start, end, baseAmount, orders } = review;
  downloadCSV(`KD_${symbol}_${start}_${end}.csv`, formatCSV([
    [bi('加权K定投', 'Weighted K DCA'), symbol], [bi('回测起始', 'Backtest Start'), start], [bi('回测结束', 'Backtest End'), end],
    [bi('月K权重', 'Monthly K Weight'), options.monthWeight], [bi('季度K权重', 'Quarterly K Weight'), options.quarterWeight],
    ['Period', options.period], ['Signal', options.signal], [bi('分档系数', 'Tier Factor'), options.tierFactor],
    [bi('口径', 'Basis'), bi('周线K使用Yahoo源High/Low/Close；账户使用前复权价格；月度信号收盘确认，下一交易日开盘成交', 'Weekly K uses Yahoo High/Low/Close; account uses dividend-adjusted prices; monthly signals confirm at close and fill next open')],
    [bi('投入公式', 'Formula'), bi('N × round(系数^档位, 1位小数)，档位0至9', 'N * round(factor^tier, 1 decimal), tiers 0-9')],
    [],
    bi(['信号日', '计划所属月', '使用的周收盘', '月K', '季度K', '加权K', '倍率', '加权K金额', '普通1N', '成交日', '状态'],
      ['SignalDate', 'PlanMonth', 'WeeklyBar', 'MonthlyK', 'QuarterlyK', 'WeightedK', 'Multiple', 'WeightedK_USD', 'Regular_1N', 'FillDate', 'Status']),
    ...orders.map(o => [
      o.date, o.scheduledMonth, o.signalWeek, o.monthK, o.quarterK, o.weightedK, o.multiple, o.amount, baseAmount, o.fillDate,
      o.fillDate ? bi('已成交', 'Filled') : bi('待成交（区间外不执行）', 'Pending (outside range)')
    ])
  ]));
}

export function renderKDReview(context, result) {
  if (!$('kd-panel')) return;
  if (!result || !Array.isArray(context?.kdSignals)) {
    review = latestChart = activeRange = cachedLayout = hoverDate = hoverPointer = null;
    if ($('kd-tooltip')) $('kd-tooltip').hidden = true;
    $('kd-status').textContent = bi('等待行情', 'Waiting for market data');
    for (const id of ['kd-latest', 'kd-rating', 'kd-observations']) if ($(id)) $(id).textContent = '—';
    $('kd-orders').replaceChildren(); $('kd-download').disabled = true;
    renderTiers(); drawKDChart();
    return;
  }

  const { start, end, kdOrders } = result, { symbol, baseAmount, rows, kdSignals } = context;
  const orderKey = (date, month) => `${date}:${month}`;
  const fills = new Map(kdOrders.map(o => [orderKey(o.signalDate, o.scheduledMonth), o.date]));
  const orders = kdSignals.reduce((acc, s) => {
    const fillDate = fills.get(orderKey(s.date, s.scheduledMonth));
    if (fillDate || (s.date >= start && s.date <= end)) acc.push({ ...s, fillDate });
    return acc;
  }, []);

  review = { symbol, start, end, baseAmount, orders };
  $('kd-download').disabled = false; renderTiers();
  const states = calculateKDSeries(rows, options), state = states.get(end);

  $('kd-latest').textContent = number(state?.weightedK);
  if ($('kd-rating')) {
    $('kd-rating').textContent = state
      ? `${bi('第 ', 'Tier ')}${kdTierLevel(state.weightedK)}${bi(' 档 · ', ' · ')}${multiple(kdMultiple(state.weightedK, options.tierFactor))}`
      : bi('尚无已完成周线 · 1N', 'No weekly bars · 1N');
  }
  $('kd-status').textContent = bi('指标范围 0–100，数值越低对应买入档位越高', 'Range 0–100; lower values map to higher DCA tiers');
  $('kd-orders').replaceChildren(...orders.map(o => tableRow([
    o.date, o.scheduledMonth, o.signalWeek ?? bi('暂无', 'None'), number(o.monthK), number(o.quarterK),
    number(o.weightedK), multiple(o.multiple), money(o.amount), money(baseAmount), o.fillDate ?? bi('待成交', 'Pending')
  ])));

  latestChart = { states, rows };
  activeRange = context.range?.start && context.range?.end
    ? context.range
    : { start, end, frequency: context.range?.frequency || 'daily', calendar: rows.filter(r => r.date >= start && r.date <= end).map(r => r.date) };
  updateChartMeta(states, activeRange);
  hoverDate = hoverPointer = null;
  if ($('kd-tooltip')) $('kd-tooltip').hidden = true;
  drawKDChart();
}
