import { createTradingScale, chartInsets, chartFont, setupCanvas, drawCrosshair, drawXTicks } from './geometry.mjs';
import { OFFICIAL_START, SOURCE_FALLBACK } from '../domain/sentiment.mjs';
import { bi } from '../i18n/index.mjs';

export const chartContext = setupCanvas;

export function drawSentiment(canvas, { visible, windowRange, hover = -1, crossDate = null, crossY = null, threshold = 10 }) {
  const { c, w, h } = setupCanvas(canvas);
  if (!windowRange) return null;

  const { left, right } = chartInsets(w), top = 10, bottom = 32, pw = w - left - right, ph = h - top - bottom;
  if (pw <= 0 || ph <= 0) return null;
  const start = Date.parse(windowRange.start), end = Date.parse(windowRange.end);
  const scale = createTradingScale(windowRange.calendar, windowRange.frequency, left, pw);
  const x = scale.x, y = v => top + ((100 - v) / 100) * ph;
  const plot = { left, right, top, bottom, pw, ph, x, y, w, h, start, end, scale };

  c.save();
  c.font = chartFont(8); c.textAlign = 'right'; c.textBaseline = 'middle';
  for (const [lo, hi, color, label] of [
    [75, 100, '#eaf5f1', 'Extreme greed'], [55, 75, '#f2f8f5', 'Greed'],
    [45, 55, '#f7f8f8', 'Neutral'], [25, 45, '#fcf8ef', 'Fear'], [0, 25, '#fcf1eb', 'Extreme fear']
  ]) {
    c.fillStyle = color; c.fillRect(left, y(hi), w - left, y(lo) - y(hi));
    c.fillStyle = '#87948f'; c.fillText(label, w - 5, y((lo + hi) / 2));
  }
  c.font = chartFont(10); c.textAlign = 'left';
  for (const tick of [0, 25, 75, 100]) {
    c.strokeStyle = '#ffffff99'; c.lineWidth = 0.6;
    c.beginPath(); c.moveTo(left, y(tick)); c.lineTo(w, y(tick)); c.stroke();
  }
  c.restore();

  c.font = chartFont(10);
  c.save(); c.strokeStyle = '#d05b4b'; c.lineWidth = 1.2; c.setLineDash([]);
  c.beginPath(); c.moveTo(left, y(threshold)); c.lineTo(w - right, y(threshold)); c.stroke(); c.restore();

  const cutoff = Date.parse(OFFICIAL_START);
  if (cutoff > start && cutoff < end) {
    c.save(); c.setLineDash([4, 4]); c.strokeStyle = '#819da8';
    c.beginPath(); c.moveTo(x(OFFICIAL_START), top); c.lineTo(x(OFFICIAL_START), h - bottom); c.stroke(); c.restore();
    const hasFallback = visible.some(r => r.date >= OFFICIAL_START && r.source === SOURCE_FALLBACK);
    c.fillStyle = '#5d7b88'; c.textAlign = 'left';
    c.fillText(hasFallback ? bi('CNN / 备用存档 →', 'CNN / Fallback →') : bi('CNN 官方数据 →', 'CNN Official →'), x(OFFICIAL_START) + 6, top + 12);
  }

  if (visible.length) {
    c.strokeStyle = '#273e46'; c.lineWidth = 1.25; c.lineJoin = 'round';
    c.beginPath();
    visible.forEach((r, i) => (i ? c.lineTo(x(r.date), y(r.score)) : c.moveTo(x(r.date), y(r.score))));
    c.stroke();
  }
  drawXTicks(c, scale.ticks(w < 500 ? 3 : 6), h, 9);

  const activeRow = hover >= 0 ? visible[hover] : null;
  const activeDate = crossDate || activeRow?.date;
  if (activeDate) {
    const cy = Number.isFinite(crossY) ? crossY : (!crossDate && activeRow ? y(activeRow.score) : null);
    drawCrosshair(c, x(activeDate), top, h - bottom, left, w - right, cy);
  }
  if (activeRow) {
    c.fillStyle = '#19374a';
    c.beginPath(); c.arc(x(activeRow.date), y(activeRow.score), 3, 0, Math.PI * 2); c.fill();
  }
  return visible.length ? plot : null;
}

export function drawOverview(canvas, rows, bounds = null) {
  const { c, w, h } = setupCanvas(canvas);
  if (!rows.length) return;
  c.strokeStyle = '#91a8b5'; c.lineWidth = 0.8; c.beginPath();
  const start = bounds?.start ?? Date.parse(rows[0].date);
  const span = (bounds?.end ?? Date.parse(rows.at(-1).date)) - start;
  rows.forEach((r, i) => {
    const px = span > 0 ? ((Date.parse(r.date) - start) / span) * w : w / 2;
    const py = 3 + ((100 - r.score) / 100) * (h - 6);
    i ? c.lineTo(px, py) : c.moveTo(px, py);
  });
  c.stroke();
}
