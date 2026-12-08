import {
  MS_PER_YEAR,
  classifyChannelZ,
  createShiftedCustomAnchor,
  formatIsoDateUtc,
  getFullChannelViewBounds,
  interpolateLnPrice,
  parseIsoDateUtc,
  solveEndpointChannel
} from '../../domain/log-channel.mjs';
import { kdMultiple } from '../../domain/kd-strategy.mjs';
import { monotoneTangents } from '../../charts/geometry.mjs';
import { bi, isEn } from '../../i18n/index.mjs';

const FONT_STACK = '"Inter Variable", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const isMobileViewport = () => (globalThis.innerWidth || 1024) < 640;

function setupHiDPI(canvas, cssHeight) {
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2.5);
  const cssWidth = Math.max(280, canvas.parentElement?.clientWidth || 720);
  canvas.style.width = cssWidth + 'px';
  canvas.style.height = cssHeight + 'px';
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width: cssWidth, height: cssHeight };
}

function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawLine(ctx, x1, y1, x2, y2, color, lw = 1, dash = null) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function drawDot(ctx, x, y, r, fill, stroke = null, lw = 1.5) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

function drawPill(ctx, x, y, text, bg, { fg = '#ffffff', border = null, r = 4, padX = 5, h = 18, font = `700 10.5px ${FONT_STACK}`, align = 'left' } = {}) {
  ctx.save();
  ctx.font = font;
  const w = ctx.measureText(text).width + padX * 2;
  ctx.fillStyle = bg;
  drawRoundRect(ctx, x, y, w, h, r);
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = fg;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, align === 'center' ? x + w / 2 : x + padX, y + h / 2);
  ctx.restore();
  return w;
}

function drawRightLabels(ctx, items, padLeft, plotW, padTop, plotH, minGap, font) {
  ctx.font = font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let prevY = -Infinity;
  for (const item of items) {
    let y = Math.max(item.y, prevY + minGap);
    if (y >= padTop + 4 && y <= padTop + plotH - 4) {
      ctx.fillStyle = item.color;
      ctx.fillText(item.text, padLeft + plotW + 6, y);
      prevY = y;
    }
  }
}

function computeLogTicks(yMin, yMax) {
  const minVal = Math.max(0.01, yMin), maxVal = Math.max(minVal * 1.1, yMax);
  const startPow = Math.floor(Math.log10(minVal)) - 1, endPow = Math.ceil(Math.log10(maxVal)) + 1;
  const candidates = [];
  for (let p = startPow; p <= endPow; p++) {
    const scale = 10 ** p;
    for (const m of [1, 1.5, 2, 3, 4, 5, 6, 8]) {
      const val = Number((m * scale).toPrecision(4));
      if (val >= minVal * 0.98 && val <= maxVal * 1.02) candidates.push(val);
    }
  }
  const minGap = (Math.log(maxVal) - Math.log(minVal)) / 7.8;
  const out = [];
  let last = -Infinity;
  for (const val of candidates) {
    const lv = Math.log(val);
    if (lv - last >= minGap) { out.push(val); last = lv; }
  }
  return out;
}

function computeTimeTicks(baseMs, tMin, tMax, plotW, isMobile = false) {
  const spanYears = Math.max(0.01, tMax - tMin);
  const startDate = formatIsoDateUtc(baseMs + tMin * MS_PER_YEAR);
  const endDate = formatIsoDateUtc(baseMs + tMax * MS_PER_YEAR);
  const raw = [];
  if (spanYears > 4) {
    const sy = Number(startDate.slice(0, 4)), ey = Number(endDate.slice(0, 4));
    const step = spanYears > 24 ? 4 : (spanYears > 14 ? 2 : 1);
    for (let y = sy; y <= ey; y++) {
      if (y === sy || (y - sy) % step === 0) {
        const t = (parseIsoDateUtc(`${y}-01-01`) - baseMs) / MS_PER_YEAR;
        if (t >= tMin && t <= tMax) raw.push({ t, label: String(y) });
      }
    }
  } else if (spanYears > 0.35) {
    const stepM = spanYears > 1.8 ? 6 : (spanYears > 0.9 ? 3 : (spanYears > 0.5 ? 2 : 1));
    let y = Number(startDate.slice(0, 4)), m = Number(startDate.slice(5, 7));
    const ey = Number(endDate.slice(0, 4)), em = Number(endDate.slice(5, 7));
    while (y < ey || (y === ey && m <= em)) {
      if ((m - 1) % stepM === 0) {
        const t = (parseIsoDateUtc(`${y}-${String(m).padStart(2, '0')}-01`) - baseMs) / MS_PER_YEAR;
        if (t >= tMin && t <= tMax) raw.push({ t, label: m === 1 ? String(y) : `${y}-${String(m).padStart(2, '0')}` });
      }
      if (++m > 12) { m = 1; y++; }
    }
  } else {
    const stepYears = (spanYears > 0.18 ? 14 : 7) / 365.25;
    let prevYear = '';
    for (let t = Math.ceil(tMin / stepYears) * stepYears; t <= tMax + 1e-6; t += stepYears) {
      if (t < tMin) continue;
      const iso = formatIsoDateUtc(baseMs + t * MS_PER_YEAR);
      const yr = iso.slice(0, 4);
      raw.push({ t, label: !prevYear || yr !== prevYear ? iso : iso.slice(5) });
      prevYear = yr;
    }
  }
  const minGapPx = isMobile ? 48 : 58;
  const ticks = [];
  let lastX = -Infinity;
  for (const tick of raw) {
    const px = ((tick.t - tMin) / spanYears) * plotW;
    if (px - lastX >= minGapPx) { ticks.push(tick); lastX = px; }
  }
  return ticks;
}

function findVisiblePointSlice(points, tMin, tMax) {
  if (!points?.length) return { startIdx: 0, endIdx: -1 };
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < tMin) lo = mid + 1; else hi = mid;
  }
  const startIdx = Math.max(0, lo - 1);
  lo = startIdx; hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].t > tMax) hi = mid - 1; else lo = mid;
  }
  return { startIdx, endIdx: Math.min(points.length - 1, lo + 1) };
}

function findNearestPoint(points, targetT) {
  if (!points?.length) return null;
  if (targetT <= points[0].t) return points[0];
  if (targetT >= points.at(-1).t) return points.at(-1);
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= targetT) lo = mid; else hi = mid;
  }
  return Math.abs(points[lo].t - targetT) <= Math.abs(points[hi].t - targetT) ? points[lo] : points[hi];
}

function formatAxisPrice(val) {
  if (val >= 1000) return String(Math.round(val));
  if (val >= 10) return Number.isInteger(val) ? String(val) : val.toFixed(1);
  return val.toFixed(2).replace(/\.?0+$/, '');
}

export function createChannelGeom(model, { width, isMobile, showProjection, viewRange = null }) {
  const padLeft = isMobile ? 40 : 46;
  const padRight = isMobile ? 52 : 70;
  const plotW = Math.max(140, width - padLeft - padRight);
  const fullBounds = getFullChannelViewBounds(model.dataset, showProjection);
  const isZoomed = Boolean(viewRange && Number.isFinite(viewRange.tMin) && Number.isFinite(viewRange.tMax));
  return {
    padLeft, padRight, plotW,
    tMin: isZoomed ? viewRange.tMin : fullBounds.tMin,
    tMax: isZoomed ? viewRange.tMax : fullBounds.tMax,
    fullBounds, isZoomed
  };
}

function beginTimeChart(canvas, model, cssH, padTop, padBottom, { showProjection, viewRange, geom = null }) {
  const isMobile = isMobileViewport();
  const { ctx, width, height } = setupHiDPI(canvas, cssH);
  const g = geom || createChannelGeom(model, { width, isMobile, showProjection, viewRange });
  const { padLeft, plotW, tMin, tMax } = g;
  const plotH = height - padTop - padBottom;
  const ds = model.dataset, tEnd = ds.tEnd;
  const xOf = t => padLeft + ((t - tMin) / (tMax - tMin)) * plotW;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(padLeft, padTop, plotW, plotH);
  ctx.clip();

  if (showProjection) {
    const bgLeft = Math.max(padLeft, xOf(tEnd));
    if (padLeft + plotW > bgLeft) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(bgLeft, padTop, padLeft + plotW - bgLeft, plotH);
    }
  }
  const timeTicks = computeTimeTicks(ds.baseMs, tMin, tMax, plotW, isMobile);
  return { ctx, width, height, geom: g, padLeft, plotW, padTop, plotH, ds, tEnd, tMin, tMax, xOf, timeTicks, isMobile };
}

function drawTimeGridAndToday(s) {
  const { ctx, padTop, plotH, timeTicks, xOf, tEnd } = s;
  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 1;
  for (const tick of timeTicks) {
    const x = Math.round(xOf(tick.t)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, padTop); ctx.lineTo(x, padTop + plotH); ctx.stroke();
  }
  drawLine(ctx, xOf(tEnd), padTop, xOf(tEnd), padTop + plotH, '#64748b', 1, [3, 3]);
}

function drawSeries(ctx, pts, startIdx, endIdx, stride, xOf, yVal, color, lw) {
  const visibleCount = endIdx - startIdx + 1;
  if (visibleCount <= 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = startIdx; i <= endIdx; i += stride) {
    const x = xOf(pts[i].t), y = yVal(i);
    i === startIdx ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  if ((endIdx - startIdx) % stride !== 0) ctx.lineTo(xOf(pts[endIdx].t), yVal(endIdx));
  ctx.stroke();
  ctx.restore();
}

function finishTimeChart(s, withBottomTickMarks = false) {
  const { ctx, padLeft, padTop, plotW, plotH, timeTicks, xOf } = s;
  ctx.restore();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.strokeRect(padLeft + 0.5, padTop + 0.5, plotW, plotH);
  ctx.fillStyle = '#475569';
  ctx.font = `11px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const tick of timeTicks) {
    const x = xOf(tick.t);
    ctx.fillText(tick.label, x, padTop + plotH + 7);
    if (withBottomTickMarks) drawLine(ctx, x, padTop + plotH, x, padTop + plotH + 4, '#cbd5e1', 1);
  }
}

export function drawLogChannelUpper(canvas, model, {
  showOrigLine = false, showPivot = false, showProjection = true,
  viewRange = null, hoverT = null, lockedYBounds = null, activeHandle = null, pinnedHandle = null
} = {}) {
  const isMobile = isMobileViewport();
  const s = beginTimeChart(canvas, model, isMobile ? 310 : 440, 20, 30, { showProjection, viewRange });
  const { ctx, geom, padLeft, plotW, padTop, plotH, ds, tEnd, tMin, tMax, xOf } = s;
  const pts = ds.points, tLineEnd = showProjection ? ds.tProj : tEnd, sigma = model.sigmaUsed;
  const { startIdx, endIdx } = findVisiblePointSlice(pts, tMin, tMax);

  let lnYMin, lnYMax;
  if (lockedYBounds && Number.isFinite(lockedYBounds.lnYMin) && Number.isFinite(lockedYBounds.lnYMax)) {
    ({ lnYMin, lnYMax } = lockedYBounds);
  } else {
    lnYMin = Infinity; lnYMax = -Infinity;
    for (let i = startIdx; i <= endIdx; i++) {
      if (pts[i].lnP < lnYMin) lnYMin = pts[i].lnP;
      if (pts[i].lnP > lnYMax) lnYMax = pts[i].lnP;
    }
    const tL = Math.max(0, Math.min(tLineEnd, tMin)), tR = Math.max(tL, Math.min(tLineEnd, tMax));
    const probes = [
      model.lnFit(tL) - 2 * sigma, model.lnFit(tL) + 2 * sigma,
      model.lnFit(tR) - 2 * sigma, model.lnFit(tR) + 2 * sigma,
      ...(showOrigLine ? [model.origLnFit(tL), model.origLnFit(tR)] : [])
    ];
    for (const v of probes) { if (v < lnYMin) lnYMin = v; if (v > lnYMax) lnYMax = v; }
    const span = Math.max(0.1, lnYMax - lnYMin);
    lnYMin -= span * 0.06;
    lnYMax += span * 0.07;
  }
  const yOfLn = lnV => padTop + ((lnYMax - lnV) / (lnYMax - lnYMin)) * plotH;

  const yTicks = computeLogTicks(Math.exp(lnYMin), Math.exp(lnYMax));
  for (const val of yTicks) {
    const y = Math.round(yOfLn(Math.log(val))) + 0.5;
    drawLine(ctx, padLeft, y, padLeft + plotW, y, '#eef2f6', 1);
  }
  drawTimeGridAndToday(s);

  const fillBand = (t0, hiK, loK, fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(xOf(t0), yOfLn(model.lnFit(t0) + hiK * sigma));
    ctx.lineTo(xOf(tLineEnd), yOfLn(model.lnFit(tLineEnd) + hiK * sigma));
    ctx.lineTo(xOf(tLineEnd), yOfLn(model.lnFit(tLineEnd) + loK * sigma));
    ctx.lineTo(xOf(t0), yOfLn(model.lnFit(t0) + loK * sigma));
    ctx.closePath();
    ctx.fill();
  };
  fillBand(0, 2, -2, 'rgba(104, 127, 142, 0.04)');
  fillBand(0, 1, -1, 'rgba(104, 127, 142, 0.055)');
  fillBand(Math.max(0, tEnd - 2), -1, -2, 'rgba(77, 139, 120, 0.10)');

  if (showOrigLine) drawLine(ctx, xOf(0), yOfLn(model.origLnFit(0)), xOf(tLineEnd), yOfLn(model.origLnFit(tLineEnd)), '#94a3b8', 1.5, [4, 4]);
  for (const [k, color, lw, dash] of [
    [2, '#c47a6d', 1.25, [5, 4]], [-2, '#4d8b78', 1.25, [5, 4]],
    [1, '#a0b2be', 1.15, [4, 4]], [-1, '#a0b2be', 1.15, [4, 4]],
    [0, activeHandle === 'centerline' ? '#19374a' : '#334e5e', activeHandle === 'centerline' ? 2.8 : 2.2, null]
  ]) {
    drawLine(ctx, xOf(0), yOfLn(model.lnFit(0) + k * sigma), xOf(tLineEnd), yOfLn(model.lnFit(tLineEnd) + k * sigma), color, lw, dash);
  }

  ctx.save();
  ctx.font = `600 10px ${FONT_STACK}`;
  const tw = ctx.measureText(ds.endDate).width;
  const bxDate = Math.max(padLeft + 4, Math.min(padLeft + plotW - tw - 12, xOf(tEnd) - tw / 2 - 4));
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fillRect(bxDate, padTop + 4, tw + 8, 16);
  ctx.fillStyle = '#475569'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(ds.endDate, bxDate + 4, padTop + 12);
  ctx.restore();

  const visibleCount = Math.max(0, endIdx - startIdx + 1);
  const stride = visibleCount > plotW * 2 ? Math.floor(visibleCount / (plotW * 1.8)) : 1;
  drawSeries(ctx, pts, startIdx, endIdx, stride, xOf, i => yOfLn(pts[i].lnP), '#19374a', 1.5);

  if (showPivot) {
    const px = xOf(model.pivot.t), py = yOfLn(model.pivot.lnP);
    drawDot(ctx, px, py, 10, 'rgba(234, 88, 12, 0.2)');
    drawDot(ctx, px, py, 5.2, '#fff7ed', '#ea580c', 2.2);
    drawDot(ctx, px, py, 2.1, '#ea580c');
    const lbl = `${bi('基准点', 'Anchor')} (${model.pivot.date.slice(0, 7)}, $${model.pivot.price.toFixed(2)})`;
    ctx.font = `600 10.5px ${FONT_STACK}`;
    const pw = ctx.measureText(lbl).width + 12, ph = 20;
    const lx = Math.max(padLeft + 6, Math.min(padLeft + plotW - pw - 6, px - pw / 2));
    const ly = py + 15 + ph > padTop + plotH - 6 ? py - ph - 15 : py + 15;
    drawLine(ctx, px, py + (ly > py ? 6 : -6), px, ly > py ? ly : ly + ph, 'rgba(234, 88, 12, 0.65)', 1);
    drawPill(ctx, lx, ly, lbl, 'rgba(255, 247, 237, 0.96)', { fg: '#9a3412', border: '#fb923c', r: 5, padX: 6, h: ph, font: `600 10.5px ${FONT_STACK}` });
  }

  const lastX = xOf(tEnd), lastY = yOfLn(Math.log(model.latestPrice));
  drawDot(ctx, lastX, lastY, 4.3, '#ffffff', '#19374a', 2.1);
  const curTxt = '$' + model.latestPrice.toFixed(2);
  ctx.font = `700 10.5px ${FONT_STACK}`;
  const cw = ctx.measureText(curTxt).width + 10, ch = 18;
  let cx = showProjection ? lastX + 7 : lastX - cw - 7;
  if (cx + cw > padLeft + plotW - 3) cx = lastX - cw - 7;
  drawPill(ctx, cx, Math.max(padTop + 4, Math.min(padTop + plotH - ch - 4, lastY - ch / 2)), curTxt, 'rgba(25, 55, 74, 0.92)');

  if (hoverT !== null && hoverT >= tMin && hoverT <= tMax) {
    const hx = xOf(hoverT);
    drawLine(ctx, hx, padTop, hx, padTop + plotH, 'rgba(25, 55, 74, 0.35)', 1, [2, 2]);
    drawDot(ctx, hx, yOfLn(model.lnFit(hoverT)), 3.2, '#334e5e');
    if (hoverT >= 0 && hoverT <= tEnd) drawDot(ctx, hx, yOfLn(interpolateLnPrice(pts, hoverT)), 4.2, '#19374a', '#ffffff', 1.5);
  }

  finishTimeChart(s, true);

  ctx.fillStyle = '#475569'; ctx.font = `11px ${FONT_STACK}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const val of yTicks) {
    const y = yOfLn(Math.log(val));
    if (y >= padTop + 4 && y <= padTop + plotH - 4) {
      ctx.fillText(formatAxisPrice(val), padLeft - 7, y);
      drawLine(ctx, padLeft - 3, y, padLeft, y, '#cbd5e1', 1);
    }
  }

  const tLabelR = Math.max(0, Math.min(tLineEnd, tMax));
  drawRightLabels(ctx, [
    { y: yOfLn(model.lnFit(tLabelR) + 2 * sigma), text: '+2σ', color: '#b3675a' },
    { y: yOfLn(model.lnFit(tLabelR) + sigma), text: '+1σ', color: '#7e93a2' },
    { y: yOfLn(model.lnFit(tLabelR)), text: bi('中枢', 'Fair'), color: '#334e5e' },
    { y: yOfLn(model.lnFit(tLabelR) - sigma), text: '−1σ', color: '#7e93a2' },
    { y: yOfLn(model.lnFit(tLabelR) - 2 * sigma), text: '−2σ', color: '#3f7a68' }
  ], padLeft, plotW, padTop, plotH, 13, `600 10.5px ${FONT_STACK}`);

  const tHL = Math.max(0, tMin), tHR = Math.min(tLineEnd, tMax);
  const makeHandle = t => {
    const lnP = model.lnFit(t), y = yOfLn(lnP);
    return { x: xOf(t), y, t, lnP, visible: y >= padTop - 10 && y <= padTop + plotH + 10 };
  };
  const handles = tHR > tHL + 0.02 ? { left: makeHandle(tHL), right: makeHandle(tHR) } : { left: null, right: null };
  for (const side of ['left', 'right']) {
    const h = handles[side];
    if (!h?.visible) continue;
    ctx.save();
    if (activeHandle === side) {
      drawDot(ctx, h.x, h.y, 11, 'rgba(25, 55, 74, 0.16)');
      drawDot(ctx, h.x, h.y, 6, '#19374a', '#ffffff', 2);
    } else if (pinnedHandle === side) {
      drawDot(ctx, h.x, h.y, 5, '#fff7ed', '#ea580c', 2);
    } else {
      ctx.globalAlpha = 0.78;
      drawDot(ctx, h.x, h.y, 4.5, '#ffffff', '#475569', 1.6);
    }
    ctx.restore();
  }
  return { ...geom, padTop, plotH, lnYMin, lnYMax, tLineEnd, handles };
}

export function hitTestChannelHandle(canvas, geom, clientX, clientY, model = null) {
  if (!canvas || !geom?.handles) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left, y = clientY - rect.top;
  for (const side of ['left', 'right']) {
    const h = geom.handles[side];
    if (h && h.visible !== false && Math.hypot(x - h.x, y - h.y) <= 16) return side;
  }
  if (x >= geom.padLeft && x <= geom.padLeft + geom.plotW && y >= geom.padTop && y <= geom.padTop + geom.plotH) {
    if (model && Number.isFinite(geom.lnYMin) && Number.isFinite(geom.lnYMax) && geom.lnYMax > geom.lnYMin) {
      const tAtX = geom.tMin + ((x - geom.padLeft) / geom.plotW) * (geom.tMax - geom.tMin);
      const maxChannelT = Number.isFinite(geom.tLineEnd) ? geom.tLineEnd : (geom.handles?.right?.t ?? Infinity);
      if (tAtX >= 0 && tAtX <= maxChannelT) {
        const centerY = geom.padTop + ((geom.lnYMax - model.lnFit(tAtX)) / (geom.lnYMax - geom.lnYMin)) * geom.plotH;
        if (Math.abs(y - centerY) <= 12) return 'centerline';
      }
    }
    return 'body';
  }
  return null;
}

export function computeEndpointRotate(canvas, geom, model, { fixedT, fixedLnP, dragT }, clientY, anchorMode) {
  if (!canvas || !geom?.plotH || !model?.dataset) {
    return { slopePct: model?.slopePct ?? 10, offsetPct: model?.offsetPct ?? 0, customAnchor: model?.customAnchor ?? null };
  }
  const y = clientY - canvas.getBoundingClientRect().top;
  const targetLnP = geom.lnYMax - ((y - geom.padTop) / geom.plotH) * (geom.lnYMax - geom.lnYMin);
  return solveEndpointChannel(model.dataset, { fixedT, fixedLnP, dragT, targetLnP, anchorMode });
}

export function computeBodyDragAnchor(geom, startClientY, currentClientY, model, { startAnchorDate, startAnchorPrice, anchorMode } = {}) {
  if (!geom?.plotH || !Number.isFinite(geom.lnYMax) || !Number.isFinite(geom.lnYMin) || !model?.dataset) {
    return { customAnchor: model?.customAnchor || null, offsetPct: model?.offsetPct ?? 0 };
  }
  const deltaLn = -((currentClientY - startClientY) / geom.plotH) * (geom.lnYMax - geom.lnYMin);
  return createShiftedCustomAnchor(model.dataset, {
    baseAnchorDate: startAnchorDate, baseAnchorPrice: startAnchorPrice, deltaLn, slopePct: model.slopePct, anchorMode
  });
}

export function drawLogChannelLower(canvas, model, { showProjection = true, viewRange = null, hoverT = null, geom = null } = {}) {
  const isMobile = isMobileViewport();
  const s = beginTimeChart(canvas, model, isMobile ? 160 : 185, 12, 28, { showProjection, viewRange, geom });
  const { ctx, padLeft, plotW, padTop, plotH, ds, tEnd, tMin, tMax, xOf } = s;
  const pts = ds.points, sigma = model.sigmaUsed, hasSigma = Number.isFinite(sigma) && sigma > 0;
  const toZ = r => (hasSigma ? r / sigma : 0);
  const zSeries = model.residuals.map(toZ);
  const { startIdx, endIdx } = findVisiblePointSlice(pts, tMin, tMax);

  let minZ = -2.35, maxZ = 2.35;
  for (let i = startIdx; i <= endIdx; i++) {
    if (zSeries[i] < minZ) minZ = zSeries[i];
    if (zSeries[i] > maxZ) maxZ = zSeries[i];
  }
  const padZ = (maxZ - minZ) * 0.12;
  minZ -= padZ; maxZ += padZ;
  const yOf = z => padTop + ((maxZ - z) / (maxZ - minZ)) * plotH;

  const spanZ = maxZ - minZ, step = spanZ > 8 ? 2 : (spanZ > 4.5 ? 1 : 0.5), zTicks = [];
  for (let v = Math.ceil(minZ / step) * step; v <= maxZ + 1e-6; v += step) {
    const rounded = Math.round(v * 10) / 10, val = Math.abs(rounded) < 1e-9 ? 0 : rounded;
    zTicks.push(val);
    const y = Math.round(yOf(val)) + 0.5;
    drawLine(ctx, padLeft, y, padLeft + plotW, y, '#eef2f6', 1);
  }
  drawTimeGridAndToday(s);

  const visibleCount = Math.max(0, endIdx - startIdx + 1);
  const stride = visibleCount > plotW * 2 ? Math.floor(visibleCount / (plotW * 1.8)) : 1;
  if (visibleCount > 0) {
    for (const [tz, above, fill] of [
      [0, true, 'rgba(196, 122, 109, 0.10)'], [0, false, 'rgba(77, 139, 120, 0.10)'],
      [1, true, 'rgba(196, 122, 109, 0.14)'], [-1, false, 'rgba(77, 139, 120, 0.15)']
    ]) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(padLeft, above ? padTop : yOf(tz), plotW, Math.max(0, above ? yOf(tz) - padTop : padTop + plotH - yOf(tz)));
      ctx.clip();
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(xOf(pts[startIdx].t), yOf(tz));
      for (let i = startIdx; i <= endIdx; i += stride) ctx.lineTo(xOf(pts[i].t), yOf(zSeries[i]));
      if ((endIdx - startIdx) % stride !== 0) ctx.lineTo(xOf(pts[endIdx].t), yOf(zSeries[endIdx]));
      ctx.lineTo(xOf(pts[endIdx].t), yOf(tz));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  for (const [zv, color, lw, dash] of [
    [2, '#c47a6d', 1.15, [5, 4]], [-2, '#4d8b78', 1.15, [5, 4]],
    [1, '#a0b2be', 1.0, [4, 4]], [-1, '#a0b2be', 1.0, [4, 4]], [0, '#334e5e', 1.2, null]
  ]) drawLine(ctx, padLeft, yOf(zv), padLeft + plotW, yOf(zv), color, lw, dash);

  drawSeries(ctx, pts, startIdx, endIdx, stride, xOf, i => yOf(zSeries[i]), '#19374a', 1.45);
  drawDot(ctx, xOf(tEnd), yOf(hasSigma ? model.zEnd : 0), 4.2, '#19374a', '#ffffff', 1.5);

  if (hoverT !== null && hoverT >= tMin && hoverT <= tMax) {
    const hx = xOf(hoverT);
    drawLine(ctx, hx, padTop, hx, padTop + plotH, 'rgba(25, 55, 74, 0.35)', 1, [2, 2]);
    if (hoverT >= 0 && hoverT <= tEnd) {
      drawDot(ctx, hx, yOf(toZ(interpolateLnPrice(pts, hoverT) - model.lnFit(hoverT))), 3.8, '#19374a', '#ffffff', 1.5);
    }
  }

  finishTimeChart(s);

  ctx.fillStyle = '#475569'; ctx.font = `11px ${FONT_STACK}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const val of zTicks) {
    const y = yOf(val);
    if (y >= padTop + 4 && y <= padTop + plotH - 4) {
      const mag = Math.abs(val);
      ctx.fillText(val === 0 ? '0' : `${val > 0 ? '+' : '−'}${Number.isInteger(mag) ? mag : mag.toFixed(1)}σ`, padLeft - 7, y);
    }
  }
  const fmtPct = k => {
    if (!hasSigma || k === 0) return '0%';
    const pct = (Math.exp(k * sigma) - 1) * 100, r = Math.round(pct);
    return r === 0 ? `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%` : `${r > 0 ? '+' : '−'}${Math.abs(r)}%`;
  };
  drawRightLabels(ctx, [
    { y: yOf(2), text: fmtPct(2), color: '#b3675a' },
    { y: yOf(1), text: fmtPct(1), color: '#7e93a2' },
    { y: yOf(0), text: '0%', color: '#334e5e' },
    { y: yOf(-1), text: fmtPct(-1), color: '#7e93a2' },
    { y: yOf(-2), text: fmtPct(-2), color: '#3f7a68' }
  ], padLeft, plotW, padTop, plotH, 11, `600 10px ${FONT_STACK}`);
}

export function drawValuationThermometer(canvas, models) {
  const isMobile = isMobileViewport(), rowH = isMobile ? 54 : 52, padTop = 36, padBottom = 26;
  const { ctx, width, height } = setupHiDPI(canvas, padTop + models.length * rowH + padBottom);
  const padLeft = isMobile ? 96 : 136, padRight = isMobile ? 14 : 24;
  const plotW = Math.max(140, width - padLeft - padRight);
  const xOfZ = z => padLeft + ((Math.max(-2.5, Math.min(2.5, z)) + 2.5) / 5) * plotW;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const en = isEn();
  const plotTop = padTop, plotH = models.length * rowH;
  for (const [from, to, fill, zh, enLbl] of [
    [-2.5, -1.5, 'rgba(5, 150, 105, 0.16)', '黄金坑', 'Deep Value'],
    [-1.5, -0.75, 'rgba(16, 185, 129, 0.09)', '击球区', 'Buy Zone'],
    [-0.75, 0.5, 'rgba(241, 245, 249, 0.65)', '合理中枢', 'Fair Value'],
    [0.5, 1.25, 'rgba(245, 158, 11, 0.11)', '偏贵区', 'Rich'],
    [1.25, 2.5, 'rgba(220, 38, 38, 0.13)', '过热区', 'Overheated']
  ]) {
    const x0 = xOfZ(from), x1 = xOfZ(to);
    ctx.fillStyle = fill;
    ctx.fillRect(x0, plotTop, x1 - x0, plotH);
    if (!isMobile || x1 - x0 > 40) {
      ctx.fillStyle = '#607487'; ctx.font = `600 10.5px ${FONT_STACK}`; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(en ? enLbl : zh, (x0 + x1) / 2, plotTop - 16);
    }
  }

  for (const tv of [-2.5, -2.0, -1.5, -1.0, -0.5, 0, 0.5, 1.0, 1.5, 2.0, 2.5]) {
    const x = Math.round(xOfZ(tv)) + 0.5, isZero = tv === 0, isMajor = Number.isInteger(tv);
    drawLine(ctx, x, plotTop, x, plotTop + plotH, isZero ? '#334155' : (isMajor ? 'rgba(100,116,139,0.35)' : 'rgba(148,163,184,0.22)'), isZero ? 1.5 : 1, isZero ? null : [3, 3]);
    if (!isMobile || isMajor || Math.abs(tv) === 2.5) {
      ctx.fillStyle = isZero ? '#19374a' : '#607487'; ctx.font = `${isZero ? '700' : '600'} 10.5px ${FONT_STACK}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(tv === 0 ? '0σ' : `${tv > 0 ? '+' : ''}${tv.toFixed(1)}σ`, x, plotTop - 3);
    }
  }

  ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1;
  ctx.strokeRect(padLeft + 0.5, plotTop + 0.5, plotW, plotH);

  models.forEach((m, idx) => {
    const cy = plotTop + idx * rowH + rowH / 2, st = classifyChannelZ(m.zEnd);
    if (idx > 0) drawLine(ctx, padLeft, plotTop + idx * rowH + 0.5, padLeft + plotW, plotTop + idx * rowH + 0.5, 'rgba(203, 213, 225, 0.65)', 1);
    const isManual = Boolean(m.isCustomAnchored || Math.abs(m.offsetPct) >= 0.05 || Math.abs(m.slopePct - m.dataset.orig.slopePct) >= 0.05 || m.anchorMode !== 'fullPivot');
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#19374a'; ctx.font = `700 13px ${FONT_STACK}`;
    ctx.fillText(isManual ? `${m.symbol}${en ? ' (adj)' : ' ·手调'}` : m.symbol, padLeft - 12, cy - 8);
    ctx.fillStyle = '#607487'; ctx.font = `500 10.5px ${FONT_STACK}`;
    ctx.fillText(`$${m.latestPrice.toFixed(2)} · ${m.slopePct.toFixed(1)}%`, padLeft - 12, cy + 9);
    drawLine(ctx, padLeft + 6, cy, padLeft + plotW - 6, cy, 'rgba(148, 163, 184, 0.35)', 2);

    const xNew = xOfZ(m.zEnd);
    drawDot(ctx, xNew, cy, 7, st.dotColor, '#ffffff', 2);
    const pillTxt = `${m.zEnd >= 0 ? '+' : ''}${m.zEnd.toFixed(2)}σ`;
    ctx.font = `700 10.5px ${FONT_STACK}`;
    const pw = ctx.measureText(pillTxt).width + 10, ph = 18;
    let lx = xNew + 11;
    if (lx + pw > padLeft + plotW - 4) lx = xNew - pw - 11;
    if (lx < padLeft + 4) lx = xNew + 11;
    drawPill(ctx, lx, cy - ph / 2, pillTxt, st.dotColor, { r: 9, align: 'center', h: ph });
  });

  const outOfRange = models.some(m => Math.abs(m.zEnd) > 2.5);
  ctx.fillStyle = '#607487'; ctx.font = `500 10.5px ${FONT_STACK}`; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
  ctx.fillText(
    outOfRange
      ? bi('注：超出 ±2.5σ 范围的点位在边界处显示并标注实际数值', 'Note: Points beyond ±2.5σ are clamped at the boundary with exact σ shown')
      : bi('横轴范围：−2.5σ（极端黄金坑）← 0σ 合理中枢 → +2.5σ（极端过热）', 'Scale: −2.5σ (Deep Bargain) ← 0σ Fair Value → +2.5σ (Overheated)'),
    padLeft + plotW, plotTop + plotH + 7
  );
}

export function resolveChannelHover(canvas, geom, model, clientX, showProjection) {
  if (!canvas || !geom || !model) return null;
  const x = clientX - canvas.getBoundingClientRect().left;
  const { padLeft, plotW, tMin, tMax } = geom;
  if (x < padLeft || x > padLeft + plotW) return null;
  const ds = model.dataset;
  const clampedT = Math.max(0, Math.min(showProjection ? ds.tProj : ds.tEnd, tMin + ((x - padLeft) / plotW) * (tMax - tMin)));
  const snappedPoint = clampedT <= ds.tEnd + 0.015 ? findNearestPoint(ds.points, clampedT) : null;
  const targetT = snappedPoint ? snappedPoint.t : clampedT;
  return {
    targetT,
    snappedPoint,
    isProjection: targetT > ds.tEnd + 1e-4,
    dateStr: snappedPoint ? snappedPoint.date : formatIsoDateUtc(ds.baseMs + targetT * MS_PER_YEAR)
  };
}

export function drawLogChannelKD(canvas, model, kdData, {
  showProjection = true, viewRange = null, hoverT = null, hoverDate = null, geom = null, tierFactor = 1.5
} = {}) {
  const isMobile = isMobileViewport();
  const s = beginTimeChart(canvas, model, isMobile ? 160 : 185, 12, 28, { showProjection, viewRange, geom });
  const { ctx, padLeft, plotW, padTop, plotH, tEnd, tMin, tMax, xOf } = s;
  const yOf = k => padTop + ((100 - k) / 100) * plotH;

  ctx.fillStyle = 'rgba(77, 139, 120, 0.08)';
  ctx.fillRect(padLeft, yOf(30), plotW, yOf(0) - yOf(30));
  ctx.fillStyle = 'rgba(77, 139, 120, 0.09)';
  ctx.fillRect(padLeft, yOf(20), plotW, yOf(0) - yOf(20));

  for (const tick of [0, 20, 40, 60, 80, 100]) {
    const y = Math.round(yOf(tick)) + 0.5;
    drawLine(ctx, padLeft, y, padLeft + plotW, y, '#eef2f6', 1);
  }
  drawTimeGridAndToday(s);
  for (const [val, color, lw, dash] of [
    [80, '#c47a6d', 1.1, [4, 4]], [50, '#cbd5e1', 1.0, [3, 3]], [20, '#4d8b78', 1.15, [4, 4]]
  ]) drawLine(ctx, padLeft, yOf(val), padLeft + plotW, yOf(val), color, lw, dash);

  const kdPts = kdData?.points || [];
  const { startIdx, endIdx } = findVisiblePointSlice(kdPts, tMin, tMax);
  const visibleKdPts = endIdx >= startIdx ? kdPts.slice(startIdx, endIdx + 1) : [];
  if (visibleKdPts.length) {
    const xs = Float64Array.from(visibleKdPts, p => xOf(p.t));
    for (const [key, color, lineWidth] of [['monthK', '#0d9488', 1.1], ['quarterK', '#2563eb', 1.1], ['weightedK', '#c26e2b', 2.0]]) {
      const ys = Float64Array.from(visibleKdPts, p => yOf(p[key]));
      const tangents = monotoneTangents(xs, ys);
      ctx.save();
      if (xs.length === 1) {
        drawDot(ctx, xs[0], ys[0], Math.max(2, lineWidth + 0.5), color);
      } else {
        ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.lineJoin = 'round';
        ctx.beginPath(); ctx.moveTo(xs[0], ys[0]);
        for (let i = 0; i < xs.length - 1; i++) {
          const step = xs[i + 1] - xs[i];
          if (step <= 0) ctx.lineTo(xs[i + 1], ys[i + 1]);
          else {
            const third = step / 3;
            ctx.bezierCurveTo(xs[i] + third, ys[i] + tangents[i] * third, xs[i + 1] - third, ys[i + 1] - tangents[i + 1] * third, xs[i + 1], ys[i + 1]);
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    const latestState = kdData?.latest || kdPts.at(-1);
    if (latestState && Number.isFinite(latestState.weightedK) && tEnd >= tMin && tEnd <= tMax) {
      const lx = xOf(tEnd), ly = yOf(latestState.weightedK);
      drawDot(ctx, lx, ly, 4.2, '#c26e2b', '#ffffff', 1.6);
      const valTxt = latestState.weightedK.toFixed(1);
      ctx.font = `700 10.5px ${FONT_STACK}`;
      const bw = ctx.measureText(valTxt).width + 10, bh = 18;
      let bx = showProjection ? lx + 7 : lx - bw - 7;
      if (bx + bw > padLeft + plotW - 3) bx = lx - bw - 7;
      drawPill(ctx, bx, Math.max(padTop + 4, Math.min(padTop + plotH - bh - 4, ly - bh / 2)), valTxt, '#c26e2b');
    }
  }

  if (hoverT !== null && hoverT >= tMin && hoverT <= tMax) {
    const hx = xOf(hoverT);
    drawLine(ctx, hx, padTop, hx, padTop + plotH, 'rgba(25, 55, 74, 0.35)', 1, [2, 2]);
    if (hoverT >= 0 && hoverT <= tEnd && kdPts.length) {
      const hState = (hoverDate && kdData?.byDate?.get(hoverDate)) || findNearestPoint(kdPts, hoverT);
      if (hState) {
        drawDot(ctx, hx, yOf(hState.monthK), 2.5, '#0d9488');
        drawDot(ctx, hx, yOf(hState.quarterK), 2.5, '#2563eb');
        drawDot(ctx, hx, yOf(hState.weightedK), 4, '#c26e2b', '#ffffff', 1.5);
      }
    }
  }

  finishTimeChart(s);

  ctx.fillStyle = '#475569'; ctx.font = `11px ${FONT_STACK}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const tick of [0, 20, 40, 60, 80, 100]) {
    const y = yOf(tick);
    if (y >= padTop + 4 && y <= padTop + plotH - 4) ctx.fillText(String(tick), padLeft - 7, y);
  }
  const fmtMult = v => kdMultiple(v, tierFactor).toLocaleString('en-US', { maximumFractionDigits: 1 }) + 'N';
  drawRightLabels(ctx, [
    [95, '#94a3b8'], [65, '#64748b'], [35, '#c26e2b'], [15, '#3f7a68'], [5, '#065f46']
  ].map(([val, color]) => ({ y: yOf(val), text: fmtMult(val), color })), padLeft, plotW, padTop, plotH, 12, `600 10px ${FONT_STACK}`);
}
