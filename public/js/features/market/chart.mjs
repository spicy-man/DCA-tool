import { appEvents, events } from '../../services/events.mjs';
import { loadMarketSnapshot } from '../../services/data-client.mjs';
import { getMarketSnapshot, hasMarketSnapshot, invalidateAllMarketSnapshots, invalidateMarketSymbol, notifyMarketStoreChange, setMarketSnapshot } from '../../services/market-store.mjs';
import { updateSignals, drawSignalMarkers, showMarketTooltip } from '../strategy/overlay.mjs';
import { createTradingScale, createPriceAxis, candleMetrics, paintCandle, chartInsets, chartFont, periodKey, setupCanvas, drawCrosshair, drawXTicks } from '../../charts/geometry.mjs';
import { aggregateOHLC } from '../../domain/market.mjs';
import { downloadCSV, formatCSV } from '../../ui/download.mjs';
import { tableRow, readStorage, writeStorage } from '../../ui/format.mjs';
import { tooltipContent, positionTooltip } from '../../ui/tooltip.mjs';
import { bi } from '../../i18n/index.mjs';

const $ = id => document.getElementById(id);
const symbolStorageKey = 'seeker.symbol.v1';
const priceScaleStorageKey = 'seeker.priceScale.v1';
let viewRange, browsingRange, shown = [], frame, active = -1, hoverDate = null, hoverY = null, loading = false, requestID = 0, loadedSymbol = null, logScale = true;

export async function loadMarket(force = false, { notifyStoreOnFail = false } = {}) {
  const id = ++requestID, symbol = $('symbol').value;
  loading = true;
  $('price-title').textContent = symbol + bi(' · 前复权 K 线', ' · Adjusted Candlestick');
  $('price-close').textContent = '—';
  $('price-asof').textContent = bi(`正在读取 ${symbol} 行情…`, `Loading ${symbol} market data…`);

  try {
    if (force || !hasMarketSnapshot(symbol)) {
      const data = await loadMarketSnapshot(symbol);
      if (id !== requestID) return;
      setMarketSnapshot(symbol, data);
    }
    if (id !== requestID) return;
    loading = false; loadedSymbol = symbol;
    appEvents.dispatchEvent(new CustomEvent(events.marketCalendar, { detail: getMarketSnapshot(symbol).rows.map(r => r.date) }));
    renderMarket(browsingRange);
  } catch (error) {
    if (id !== requestID) return;
    loadedSymbol = null; shown = [];
    $('price-asof').textContent = error.message;
    $('price-close').textContent = '—'; $('price-change').textContent = '—';
    $('price-observations').textContent = bi('0 根 K 线', '0 bars');
    $('price-table').replaceChildren();
    updateSignals(null, null);
    loading = false;
    drawPrice();
    if (notifyStoreOnFail) notifyMarketStoreChange();
  }
}

export const hasLoadedMarket = () => hasMarketSnapshot($('symbol').value) && loadedSymbol === $('symbol').value;

export function invalidateSymbolCache(symbol) {
  if ($('symbol')?.value === symbol) { requestID++; loading = false; loadedSymbol = null; }
  invalidateMarketSymbol(symbol);
}

export async function invalidateMarket({ preserveOnError = false, onCommit = null } = {}) {
  if (!preserveOnError) {
    loadedSymbol = null; invalidateAllMarketSnapshots({ notify: false });
    return loadMarket(true, { notifyStoreOnFail: true });
  }
  if (loading) return false;
  const id = ++requestID, symbol = $('symbol').value;
  try {
    const data = await loadMarketSnapshot(symbol);
    if (id !== requestID) return false;
    invalidateAllMarketSnapshots({ notify: false }); setMarketSnapshot(symbol, data); loadedSymbol = symbol;
    const dates = data.rows.map(r => r.date);
    if (onCommit) { if (!onCommit(dates)) renderMarket(browsingRange); }
    else { appEvents.dispatchEvent(new CustomEvent(events.marketCalendar, { detail: dates })); renderMarket(browsingRange); }
    return true;
  } catch { return false; }
}

export function renderMarket(nextRange, { syncBacktest = true } = {}) {
  if (syncBacktest) browsingRange = nextRange;
  viewRange = nextRange;
  if (!nextRange || loading) return;
  const symbol = $('symbol').value, data = getMarketSnapshot(symbol);
  if (!data) return;

  updateSignals(data, nextRange, { syncBacktest });
  shown = aggregateOHLC(data.rows.filter(r => r.date >= nextRange.start && r.date <= nextRange.end), nextRange.frequency);
  active = -1; hoverDate = hoverY = null;
  $('price-tooltip').hidden = true;
  $('price-title').textContent = symbol + (nextRange.replay ? bi(' · 日线复盘', ' · Daily Replay') : bi(' · 前复权 K 线', ' · Adjusted Candlestick'));
  $('price-asof').textContent = (nextRange.replay ? bi('复盘至 ', 'Replay through ') + nextRange.end : bi('Yahoo Finance · 数据截至 ', 'Yahoo Finance · Through ') + data.anchorDate) +
    ((Date.now() - Date.parse(data.anchorDate)) / 864e5 > 7 ? bi(' · 行情超过 7 天未更新', ' · Stale (>7 days)') : '');

  const last = shown.at(-1), previous = shown.at(-2);
  const pct = last && previous ? (last.close / previous.close - 1) * 100 : null;
  const roundedPct = pct !== null ? Number(pct.toFixed(2)) : null;
  $('price-close').textContent = last ? last.close.toFixed(2) : '—';
  $('price-change').textContent = last
    ? (roundedPct !== null ? `${roundedPct > 0 ? '+' : ''}${(roundedPct === 0 ? 0 : pct).toFixed(2)}%` : '—')
    : bi('当前区间无行情', 'No data in range');
  $('price-observations').textContent = bi(`${shown.length.toLocaleString()} 根 K 线`, `${shown.length.toLocaleString('en-US')} bars`);
  $('price-anchor').textContent = bi(
    `${symbol} 可用历史：${data.rows[0].date} — ${data.anchorDate} · 复权基准：${data.anchorDate} · 更新：${data.fetchedAt?.slice(0, 10) || '—'}`,
    `${symbol} available history: ${data.rows[0].date} — ${data.anchorDate} · Adj. Anchor: ${data.anchorDate} · Updated: ${data.fetchedAt?.slice(0, 10) || '—'}`
  );
  $('price-source').href = `https://finance.yahoo.com/quote/${symbol}/history/`;

  if ($('price-table').closest('details').open) renderPriceTable();
  if (!shown.length) {
    $('price-empty').textContent = bi(
      `当前区间无 ${symbol} 行情；可用历史始于 ${data.rows[0].date}。`,
      `No ${symbol} bars in selected range; available history starts ${data.rows[0].date}.`
    );
  }
  drawPrice();
}

const renderPriceTable = () => $('price-table').replaceChildren(
  ...shown.slice().reverse().map(r => tableRow([r.date, ...[r.open, r.high, r.low, r.close].map(n => n.toFixed(2)), r.volume == null ? '—' : r.volume.toLocaleString()]))
);

export function drawPrice(crossDate) {
  const canvas = $('price-chart'), { c, w, h, dpr } = setupCanvas(canvas);
  c.fillStyle = '#dbdbdb'; c.fillRect(0, 0, w, h); frame = null;
  $('price-empty').hidden = shown.length > 0 || loading;
  const clearSignals = () => { $('signal-layer').replaceChildren(); $('signal-layer').dataset.layout = ''; };
  if (!viewRange || !shown.length) { clearSignals(); return; }

  const { left, right } = chartInsets(w), top = 24 + (document.querySelector('#price-wrap .chart-toolbar')?.offsetHeight || 0), bottom = 32;
  const pw = w - left - right, ph = h - top - bottom;
  if (pw <= 0 || ph <= 0) { clearSignals(); return; }

  const lowest = shown.reduce((b, r) => (r.low < b.low ? r : b)), highest = shown.reduce((b, r) => (r.high > b.high ? r : b));
  const priceAxis = createPriceAxis(lowest.low, highest.high, top, ph, logScale);
  const scale = createTradingScale(viewRange.calendar, viewRange.frequency, left, pw), x = scale.x, y = priceAxis.y;
  frame = { left, right, top, bottom, pw, ph, start: Date.parse(viewRange.start), end: Date.parse(viewRange.end), w, h, x, y, scale, logScale };
  canvas.dataset.priceScale = logScale ? 'log' : 'linear';

  c.font = chartFont(11); c.textAlign = 'left';
  for (const price of priceAxis.ticks()) {
    const py = y(price);
    if (py <= h - bottom - 4) { c.fillStyle = '#555555'; c.fillText(price.toFixed(2), w - right + 10, py + 4); }
  }

  c.save(); c.beginPath(); c.rect(left, top, pw, ph); c.clip();
  const metrics = candleMetrics(scale.spacing, dpr);
  canvas.dataset.barSpacing = scale.spacing.toFixed(3);
  canvas.dataset.bodyPixels = metrics.body; canvas.dataset.wickPixels = metrics.wick;

  c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
  for (const r of shown) paintCandle(c, { x: x(r.date), openY: y(r.open), closeY: y(r.close), highY: y(r.high), lowY: y(r.low), up: r.close >= r.open }, metrics, dpr);
  c.restore();

  c.save(); c.setLineDash([1, 3]); c.strokeStyle = '#444444'; c.lineWidth = 0.8;
  c.beginPath(); c.moveTo(left, y(shown.at(-1).close)); c.lineTo(w - right, y(shown.at(-1).close)); c.stroke(); c.restore();

  const cross = crossDate || hoverDate || (active >= 0 ? shown[active]?.date : null);
  if (cross) drawCrosshair(c, x(cross), top, h - bottom, left, w - right, hoverY, '#859aa5');
  c.restore();

  c.save(); c.font = chartFont(11); c.textAlign = 'left'; c.textBaseline = 'middle'; c.setLineDash([]);
  for (const [row, value, labelY] of [[highest, highest.high, Math.max(12, y(highest.high) - 12)], [lowest, lowest.low, Math.min(h - bottom - 12, y(lowest.low) - 2)]]) {
    const text = value.toFixed(2), width = c.measureText(text).width + 12, pointX = x(row.date);
    const labelX = Math.max(left + 2, Math.min(pointX + 8 + width < w - right ? pointX + 8 : pointX - 8 - width, w - right - width - 2));
    c.strokeStyle = '#607487'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(pointX, y(value)); c.lineTo(Math.max(labelX + 4, Math.min(pointX, labelX + width - 4)), labelY); c.stroke();
    c.fillStyle = '#f3f6f8'; c.fillRect(labelX, labelY - 9, width, 18);
    c.fillStyle = '#19374a'; c.fillText(text, labelX + 6, labelY);
  }
  c.restore();
  drawSignalMarkers(frame);
  drawXTicks(c, scale.ticks(w < 500 ? 3 : 6), h, 10, '#666666');
}

export function setMarketHover(date, pointer = null) {
  hoverDate = date;
  active = date && viewRange ? shown.findIndex(r => periodKey(r.date, viewRange.frequency) === periodKey(date, viewRange.frequency)) : -1;
  const row = shown[active];
  hoverY = pointer?.y ?? (row && frame ? frame.y(row.close) : null);
  const tip = $('price-tooltip');
  if (!date || !frame || !viewRange) { tip.hidden = true; drawPrice(); return; }
  const pos = { x: pointer?.x ?? frame.x(date), y: hoverY ?? frame.top + 50, width: frame.w, symbol: $('symbol').value, frequency: viewRange.frequency };
  if (row) showMarketTooltip(tip, row, pos);
  else { tooltipContent(tip, { title: `${pos.symbol} · ${date}`, rows: [[bi('行情', 'Market'), bi('该日期无行情记录', 'No bar for this date')]] }); positionTooltip(tip, pos.x, pos.y, pos.width); }
  drawPrice();
}

const hide = () => { setMarketHover(null); appEvents.dispatchEvent(new CustomEvent(events.marketHover, { detail: null })); };

export function initMarketChart() {
  appEvents.addEventListener(events.replayRange, e => {
    if (!browsingRange || loading) return;
    const range = e.detail || browsingRange;
    renderMarket(range, { syncBacktest: false });
    $('date-range').textContent = `${range.start} – ${range.end}`;
  });
  const symbolSelect = $('symbol'), scaleToggle = $('price-scale-toggle');
  const saved = readStorage(symbolStorageKey);
  if (Array.from(symbolSelect.options).some(o => o.value === saved)) symbolSelect.value = saved;
  logScale = readStorage(priceScaleStorageKey) !== 'linear';
  scaleToggle.setAttribute('aria-pressed', String(logScale));

  scaleToggle.addEventListener('click', () => {
    logScale = !logScale; scaleToggle.setAttribute('aria-pressed', String(logScale));
    writeStorage(priceScaleStorageKey, logScale ? 'log' : 'linear');
    $('price-tooltip').hidden = true; drawPrice();
  });
  $('price-table').closest('details').addEventListener('toggle', () => { if ($('price-table').closest('details').open) renderPriceTable(); });

  $('price-chart').addEventListener('pointermove', e => {
    if (!frame || !shown.length) return;
    const rect = $('price-chart').getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (mx < frame.left || mx > frame.w - frame.right || my < frame.top || my > frame.h - frame.bottom) { hide(); return; }
    const date = frame.scale.dateAt(mx);
    setMarketHover(date, { x: mx, y: my });
    appEvents.dispatchEvent(new CustomEvent(events.marketHover, { detail: date }));
  });
  $('price-chart').addEventListener('pointerleave', e => { if (!e.relatedTarget?.closest?.('#price-tooltip')) hide(); });

  symbolSelect.addEventListener('change', e => {
    writeStorage(symbolStorageKey, symbolSelect.value);
    shown = []; updateSignals(null, null); $('price-tooltip').hidden = true; drawPrice();
    loadMarket(e?.detail?.forceRefresh === true);
  });
  $('price-download').addEventListener('click', () => {
    if (!shown.length) return;
    const data = getMarketSnapshot($('symbol').value);
    downloadCSV(`${data.symbol}-qfq-${viewRange.frequency}.csv`, formatCSV([
      ['Date', 'Open', 'High', 'Low', 'Close', 'Volume', 'Adjustment', 'AnchorDate'],
      ...shown.map(r => [r.date, r.open, r.high, r.low, r.close, r.volume ?? '', 'QFQ', data.anchorDate])
    ]));
  });
  appEvents.addEventListener(events.strategySettings, () => { if (browsingRange) renderMarket(browsingRange); });
  appEvents.addEventListener(events.strategyView, () => { hide(); drawPrice(); });
  new ResizeObserver(() => { $('price-tooltip').hidden = true; drawPrice(); }).observe($('price-wrap'));
}
