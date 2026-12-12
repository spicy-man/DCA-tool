import { SYMBOLS } from './market.mjs';
import { KD_DEFAULTS, calculateKDSeries, kdMultiple, kdTierLevel, normalizeKDOptions } from './kd-strategy.mjs';

export const MS_PER_DAY = 86400000;
export const MS_PER_YEAR = MS_PER_DAY * 365.25;
export const MIN_CHANNEL_VIEW_SPAN = 30 / 365.25;
export const CHANNEL_SYMBOLS = [...SYMBOLS];
export const CUSTOM_SYMBOL_RE = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_CHANNEL_TABS = new Set(['COMPARE']);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round1 = v => Math.round(v * 10) / 10;
const getBasePivot = (dataset, mode) => (mode === ANCHOR_MODES.fullPivot ? dataset.pivots.full : dataset.pivots.recent7y);
const dateToT = (dataset, date, fallbackT) => {
  const ms = parseIsoDateUtc(date);
  return Number.isFinite(ms) ? (ms - dataset.baseMs) / MS_PER_YEAR : fallbackT;
};
const meanPoint = pts => {
  let st = 0, sy = 0;
  for (const p of pts) { st += p.t; sy += p.lnP; }
  return { t: st / pts.length, lnP: sy / pts.length };
};

export function isValidChannelSymbol(symbol) {
  return typeof symbol === 'string' && !UNSAFE_KEYS.has(symbol) && !RESERVED_CHANNEL_TABS.has(symbol) && CUSTOM_SYMBOL_RE.test(symbol);
}

const makeAsset = (symbol, shortName, descTag, defaultSlope, minSlope, maxSlope, presetVals) => ({
  symbol, shortName, descTag, defaultSlope, minSlope, maxSlope,
  presets: presetVals.map((value, i) => ({ label: `${['保守', '中性', '乐观'][i]} ${value}%`, value }))
});

export const CHANNEL_ASSETS = {
  SPY: makeAsset('SPY', '标普 500', '美股大盘基准', 10.0, 5, 18, [9.0, 10.0, 11.0]),
  QQQ: makeAsset('QQQ', '纳斯达克 100', '科技成长核心', 15.0, 8, 24, [13.5, 15.0, 16.5]),
  VGT: makeAsset('VGT', '信息技术', '信息技术板块', 16.5, 8, 26, [15.0, 16.5, 18.0]),
  SMH: makeAsset('SMH', '半导体', '高周期高波动', 18.0, 10, 32, [16.0, 18.0, 20.0]),
  'BRK-B': makeAsset('BRK-B', '伯克希尔 B', '无分红全留存复利', 10.0, 5, 18, [9.0, 10.0, 11.5])
};

export function getChannelAssetMeta(symbol) {
  return Object.hasOwn(CHANNEL_ASSETS, symbol)
    ? CHANNEL_ASSETS[symbol]
    : makeAsset(symbol, symbol, '自定义标的', 10.0, 0, 25, [8.0, 10.0, 12.0]);
}

export const SAMPLE_WINDOWS = {
  '15y': { id: '15y', label: '近 15 年', years: 15 },
  '10y': { id: '10y', label: '近 10 年', years: 10 },
  all: { id: 'all', label: '各自全历史', years: null }
};

export const PRICE_BASES = {
  price: { id: 'price', label: '拆股复权（不含息）', field: 'sourceClose' },
  totalReturn: { id: 'totalReturn', label: '前复权（含股息）', field: 'close' }
};

export const ANCHOR_MODES = { recent7y: 'recent7y', fullPivot: 'fullPivot' };

export const CHANNEL_TIERS = [
  { k: -2.0, code: '−2.0σ', desc: '极端黄金坑', color: '#065f46' },
  { k: -1.5, code: '−1.5σ', desc: '优质击球区', color: '#047857' },
  { k: -1.0, code: '−1.0σ', desc: '常规回调买点', color: '#059669' },
  { k: -0.5, code: '−0.5σ', desc: '温和左侧', color: '#0284c7' },
  { k: 0.0, code: '0.0σ', desc: '合理中枢', color: '#19374a' },
  { k: 1.0, code: '+1.0σ', desc: '偏贵警戒', color: '#d97706' },
  { k: 2.0, code: '+2.0σ', desc: '过热减仓', color: '#b91c1c' }
];

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const Z_CRITICAL_95 = 1.959963984540054;
const T_CRITICAL_95_TABLE = [12.7062047, 4.3026527, 3.1824463, 2.7764451, 2.5705818, 2.4469119, 2.3646243, 2.3060041, 2.2621572, 2.2281389];

export function tCritical95(df) {
  if (!Number.isFinite(df) || df < 1) return Z_CRITICAL_95;
  if (df <= 10) return T_CRITICAL_95_TABLE[Math.round(df) - 1];
  const z = Z_CRITICAL_95, z2 = z * z, z3 = z2 * z, z5 = z3 * z2, z7 = z5 * z2;
  return z + (z3 + z) / (4 * df) + (5 * z5 + 16 * z3 + 3 * z) / (96 * df * df) + (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df * df * df);
}

export function computeEmpiricalStats(residuals, sigma, targetRes) {
  if (!Array.isArray(residuals) || !residuals.length) return { in1sPct: 0, in2sPct: 0, percentilePct: 50 };
  const n = residuals.length, tol = 1e-12, hasSigma = Number.isFinite(sigma) && sigma > 0;
  const lim1 = hasSigma ? sigma : tol, lim2 = hasSigma ? 2 * sigma : tol;
  let in1 = 0, in2 = 0, less = 0, equal = 0;
  for (const r of residuals) {
    const absR = Math.abs(r);
    if (absR <= lim1) in1++;
    if (absR <= lim2) in2++;
    if (r < targetRes - tol) less++;
    else if (Math.abs(r - targetRes) <= tol) equal++;
  }
  return { in1sPct: (in1 / n) * 100, in2sPct: (in2 / n) * 100, percentilePct: ((less + 0.5 * equal) / n) * 100 };
}

function splitIsoDate(dateStr) {
  if (typeof dateStr !== 'string') throw Error('无效日期格式');
  const match = dateStr.match(ISO_DATE_RE);
  if (!match) throw Error(`无效日期格式: ${dateStr}`);
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw Error(`非法日历日期: ${dateStr}`);
  }
  return { year, month, day };
}

const daysInUtcMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function parseIsoDateUtc(dateStr) {
  const { year, month, day } = splitIsoDate(dateStr);
  return Date.UTC(year, month - 1, day);
}

export const formatIsoDateUtc = ms => new Date(ms).toISOString().slice(0, 10);

export function subtractCalendarYears(dateStr, years) {
  const { year, month, day } = splitIsoDate(dateStr);
  const targetYear = year - years;
  return formatIsoDateUtc(Date.UTC(targetYear, month - 1, Math.min(day, daysInUtcMonth(targetYear, month))));
}

export function addCalendarMonths(dateStr, months) {
  const { year, month, day } = splitIsoDate(dateStr);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12 + 12) % 12 + 1;
  return formatIsoDateUtc(Date.UTC(targetYear, targetMonth - 1, Math.min(day, daysInUtcMonth(targetYear, targetMonth))));
}

export function buildChannelDataset(symbol, rows, { windowId = '15y', priceBasis = 'totalReturn', rollingAnchorYears = 7 } = {}) {
  if (!isValidChannelSymbol(symbol)) throw Error(`不支持的通道标的: ${symbol}`);
  const meta = getChannelAssetMeta(symbol);
  const winCfg = SAMPLE_WINDOWS[windowId] ?? SAMPLE_WINDOWS['15y'];
  const basisCfg = PRICE_BASES[priceBasis] ?? PRICE_BASES.totalReturn;
  if (!Array.isArray(rows) || !rows.length) throw Error(`${symbol} 缺少历史行情数据`);

  const validRows = [];
  for (const row of rows) {
    if (!row || typeof row.date !== 'string' || !ISO_DATE_RE.test(row.date)) continue;
    const price = Number(row[basisCfg.field]);
    if (Number.isFinite(price) && price > 0) validRows.push({ date: row.date, price });
  }
  validRows.sort((a, b) => a.date.localeCompare(b.date));
  if (validRows.length < 3) throw Error(`${symbol} 有效行情点数不足`);

  const latestDate = validRows.at(-1).date;
  const sliced = winCfg.years ? validRows.filter(row => row.date >= subtractCalendarYears(latestDate, winCfg.years)) : validRows;
  if (sliced.length < 3) throw Error(`${symbol} 在所选样本窗口内数据不足`);

  const startDate = sliced[0].date, endDate = sliced.at(-1).date, baseMs = parseIsoDateUtc(startDate), endMs = parseIsoDateUtc(endDate);
  const proj6mDate = addCalendarMonths(endDate, 6), proj12mDate = addCalendarMonths(endDate, 12);
  const points = sliced.map(row => {
    const ms = parseIsoDateUtc(row.date);
    return { date: row.date, ms, t: (ms - baseMs) / MS_PER_YEAR, price: row.price, lnP: Math.log(row.price) };
  });

  const n = points.length;
  const { t: meanTAll, lnP: meanYAll } = meanPoint(points);
  let sxx = 0, sxy = 0, syy = 0, peakPrice = 0, peakDate = startDate;
  for (const p of points) {
    const dt = p.t - meanTAll, dy = p.lnP - meanYAll;
    sxx += dt * dt; sxy += dt * dy; syy += dy * dy;
    if (p.price >= peakPrice) { peakPrice = p.price; peakDate = p.date; }
  }
  if (sxx <= 0) throw Error(`${symbol} 时间跨度为零，无法拟合回归`);

  const bOrig = sxy / sxx, aOrig = meanYAll - bOrig * meanTAll, gOrig = Math.exp(bOrig) - 1, slopePct = gOrig * 100;
  let sse = 0;
  const origResiduals = points.map(p => {
    const res = p.lnP - (aOrig + bOrig * p.t);
    sse += res * res;
    return res;
  });
  const r2 = syy > 0 ? 1 - sse / syy : 1, sigma = Math.sqrt(sse / (n - 2));
  const tEnd = points[n - 1].t, tProj = (parseIsoDateUtc(proj12mDate) - baseMs) / MS_PER_YEAR, latestPrice = points[n - 1].price;
  const fitEnd = Math.exp(aOrig + bOrig * tEnd), resEnd = origResiduals[n - 1], zEnd = sigma > 0 ? resEnd / sigma : 0;

  const mDiffs = n - 1, spanYears = tEnd > 0 ? tEnd : 1e-6, totalLnReturn = points[n - 1].lnP - points[0].lnP;
  const muAnn = totalLnReturn / spanYears, cagr = Math.exp(muAnn) - 1, meanDailyRet = totalLnReturn / mDiffs;
  let retSse = 0;
  for (let i = 1; i < n; i++) {
    const dr = (points[i].lnP - points[i - 1].lnP) - meanDailyRet;
    retSse += dr * dr;
  }
  const annVol = Math.sqrt((retSse / Math.max(1, mDiffs - 1)) * (mDiffs / spanYears));
  const driftSe = annVol / Math.sqrt(spanYears), tCrit95 = tCritical95(mDiffs - 1);

  const recentCutoff = subtractCalendarYears(endDate, rollingAnchorYears);
  const recentPts = points.filter(pt => pt.date >= recentCutoff);
  const anchorFallback = recentPts.length < 2, anchorSource = anchorFallback ? points : recentPts;
  const { t: meanTRecent, lnP: meanYRecent } = meanPoint(anchorSource);
  const origSlopeRounded = Number(slopePct.toFixed(1));

  return {
    ...meta,
    windowId: winCfg.id, windowLabel: winCfg.label, priceBasis: basisCfg.id, priceBasisLabel: basisCfg.label,
    startDate, endDate, proj6mDate, proj12mDate, baseMs, endMs, tEnd, tProj, pointCount: n, points,
    peakPrice, peakDate,
    minSlope: Math.max(slopePct < 0 ? -50 : 0, Math.min(meta.minSlope, Math.floor(slopePct) - 2)),
    maxSlope: Math.max(meta.maxSlope, Math.ceil(slopePct) + 2),
    presets: [
      ...meta.presets.map(preset => ({ ...preset, isOrig: false })),
      { label: `按历史 (${origSlopeRounded.toFixed(1)}%)`, value: origSlopeRounded, isOrig: true }
    ],
    orig: {
      a: aOrig, b: bOrig, slope: gOrig, slopePct, r2, sigma, fitEnd, resEnd, zEnd, latestPrice,
      empirical: computeEmpiricalStats(origResiduals, sigma, resEnd)
    },
    returnStats: {
      spanYears, cagr, cagrPct: cagr * 100, annVol, annVolPct: annVol * 100, driftSe, tCrit95,
      cagrCiLowPct: (Math.exp(muAnn - tCrit95 * driftSe) - 1) * 100,
      cagrCiHighPct: (Math.exp(muAnn + tCrit95 * driftSe) - 1) * 100
    },
    recentWindow: { startDate: anchorSource[0].date, endDate: anchorSource.at(-1).date, count: anchorSource.length, anchorFallback },
    pivots: {
      full: { t: meanTAll, lnP: meanYAll, price: Math.exp(meanYAll), date: formatIsoDateUtc(baseMs + meanTAll * MS_PER_YEAR) },
      recent7y: { t: meanTRecent, lnP: meanYRecent, price: Math.exp(meanYRecent), date: formatIsoDateUtc(baseMs + meanTRecent * MS_PER_YEAR) }
    }
  };
}

export function normalizeCustomAnchor(customAnchor) {
  if (!customAnchor || typeof customAnchor !== 'object') return null;
  const anchorDate = typeof customAnchor.anchorDate === 'string' ? customAnchor.anchorDate.trim() : '';
  if (!ISO_DATE_RE.test(anchorDate)) return null;
  try {
    if (!Number.isFinite(parseIsoDateUtc(anchorDate))) return null;
  } catch { return null; }
  const anchorPrice = customAnchor.anchorPrice;
  return typeof anchorPrice === 'number' && Number.isFinite(anchorPrice) && anchorPrice > 0 ? { anchorDate, anchorPrice } : null;
}

export function evaluateChannelModel(dataset, {
  slopePct, followHistSlope = false, anchorMode = ANCHOR_MODES.recent7y, keepOrigSigma = true, offsetPct = 0, customAnchor = null
} = {}) {
  // Short histories can round annual growth to -100%. Keep the original log coefficients.
  const effectiveSlope = followHistSlope ? dataset.orig.slopePct : (Number.isFinite(slopePct) ? slopePct : dataset.defaultSlope);
  const g = followHistSlope ? dataset.orig.slope : Math.max(-0.99, effectiveSlope / 100);
  const bStar = followHistSlope ? dataset.orig.b : Math.log(1 + g);
  const normalizedAnchor = anchorMode === ANCHOR_MODES.fullPivot ? ANCHOR_MODES.fullPivot : ANCHOR_MODES.recent7y;
  const basePivot = getBasePivot(dataset, normalizedAnchor);
  const validAnchor = normalizeCustomAnchor(customAnchor);

  let aStar, lnOffset, effectiveOffsetPct, pivotOut;
  if (validAnchor) {
    const anchorT = (parseIsoDateUtc(validAnchor.anchorDate) - dataset.baseMs) / MS_PER_YEAR;
    const anchorLnP = Math.log(validAnchor.anchorPrice);
    aStar = anchorLnP - bStar * anchorT;
    lnOffset = aStar + bStar * basePivot.t - basePivot.lnP;
    effectiveOffsetPct = round1((Math.exp(lnOffset) - 1) * 100);
    pivotOut = { t: anchorT, date: validAnchor.anchorDate, lnP: anchorLnP, price: validAnchor.anchorPrice };
  } else {
    const clampedOffsetPct = Number.isFinite(offsetPct) ? clamp(offsetPct, -40, 60) : 0;
    lnOffset = Math.log(1 + clampedOffsetPct / 100);
    const pivotLnP = basePivot.lnP + lnOffset;
    aStar = followHistSlope && normalizedAnchor === ANCHOR_MODES.fullPivot && !clampedOffsetPct
      ? dataset.orig.a : pivotLnP - bStar * basePivot.t;
    effectiveOffsetPct = clampedOffsetPct;
    pivotOut = { t: basePivot.t, date: basePivot.date, lnP: pivotLnP, price: basePivot.price * (1 + clampedOffsetPct / 100) };
  }

  const lnFit = t => aStar + bStar * t;
  const priceFit = t => Math.exp(aStar + bStar * t);
  const origLnFit = t => dataset.orig.a + dataset.orig.b * t;

  let sseMod = 0;
  const residuals = dataset.points.map(pt => {
    const r = pt.lnP - lnFit(pt.t);
    sseMod += r * r;
    return r;
  });
  const sigmaRecalc = Math.sqrt(sseMod / Math.max(1, dataset.points.length - 1));
  const sigmaOrig = dataset.orig.sigma, sigmaUsed = keepOrigSigma ? sigmaOrig : sigmaRecalc;
  const latestPrice = dataset.orig.latestPrice, fitEnd = priceFit(dataset.tEnd), resEnd = residuals.at(-1);
  const zEnd = sigmaUsed > 0 ? resEnd / sigmaUsed : 0;

  let closestIdx = 0, minDist = Infinity;
  CHANNEL_TIERS.forEach((tier, idx) => {
    const dist = Math.abs(zEnd - tier.k);
    if (dist < minDist) { minDist = dist; closestIdx = idx; }
  });
  const g6 = Math.exp(bStar * 0.5), g12 = Math.exp(bStar);
  const tiers = CHANNEL_TIERS.map((tier, idx) => {
    const mult = Math.exp(tier.k * sigmaUsed), pNow = fitEnd * mult;
    return {
      ...tier, mult, devCenter: mult - 1, pNow, p6m: pNow * g6, p12m: pNow * g12,
      diffPct: pNow / latestPrice - 1, diffUsd: pNow - latestPrice,
      isCurrent: idx === closestIdx, isHit: tier.k <= -0.5 && latestPrice <= pNow
    };
  });

  return {
    dataset, symbol: dataset.symbol, anchorMode: normalizedAnchor, keepOrigSigma: Boolean(keepOrigSigma),
    slopePct: effectiveSlope, g, bStar, aStar, offsetPct: effectiveOffsetPct, lnOffset,
    customAnchor: validAnchor, isCustomAnchored: Boolean(validAnchor), basePivot, pivot: pivotOut,
    lnFit, priceFit, origLnFit, residuals, sigmaOrig, sigmaRecalc, sigmaUsed,
    bandUp1sPct: (Math.exp(sigmaUsed) - 1) * 100, bandDown1sPct: (Math.exp(-sigmaUsed) - 1) * 100,
    empirical: computeEmpiricalStats(residuals, sigmaUsed, resEnd),
    latestPrice, fitEnd, origFitEnd: dataset.orig.fitEnd, resEnd, zEnd, origZEnd: dataset.orig.zEnd,
    devPct: latestPrice / fitEnd - 1,
    priceM10: fitEnd * Math.exp(-sigmaUsed), priceM15: fitEnd * Math.exp(-1.5 * sigmaUsed), priceM20: fitEnd * Math.exp(-2 * sigmaUsed),
    tiers
  };
}

const Z_BANDS = [
  [-1.5, '深度低估', 'badge-deep-under', 'is-good', 'z-good', '#065f46'],
  [-0.75, '击球区', 'badge-buy-zone', 'is-good', 'z-good', '#059669'],
  [0.5, '合理中枢', 'badge-fair', '', '', '#19374a'],
  [1.25, '略偏贵', 'badge-expensive', 'is-warn', 'z-warn', '#d97706'],
  [Infinity, '过热', 'badge-overheat', 'is-hot', 'z-hot', '#b91c1c']
];

export function classifyChannelZ(z) {
  const [, label, badgeClass, valueClass, pillClass, dotColor] = Z_BANDS.find(([max], i) => (i < 2 ? z <= max : z < max)) || Z_BANDS[4];
  return { label, badgeClass, valueClass, pillClass, dotColor };
}

export function interpolateLnPrice(points, tQuery) {
  if (!points?.length) return 0;
  if (tQuery <= points[0].t) return points[0].lnP;
  if (tQuery >= points.at(-1).t) return points.at(-1).lnP;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= tQuery) lo = mid; else hi = mid;
  }
  const p0 = points[lo], p1 = points[hi], span = p1.t - p0.t;
  return p0.lnP + (span > 0 ? (tQuery - p0.t) / span : 0) * (p1.lnP - p0.lnP);
}

export function solveEndpointChannel(dataset, { fixedT, fixedLnP, dragT, targetLnP, anchorMode = ANCHOR_MODES.recent7y } = {}) {
  if (!dataset || ![fixedT, fixedLnP, dragT, targetLnP].every(Number.isFinite) || Math.abs(dragT - fixedT) < 1e-6) {
    return { slopePct: dataset?.defaultSlope ?? 10, offsetPct: 0, customAnchor: null };
  }
  const slopePct = clamp(round1((Math.exp((targetLnP - fixedLnP) / (dragT - fixedT)) - 1) * 100), dataset.minSlope, dataset.maxSlope);
  const bClamped = Math.log(1 + Math.max(-0.99, slopePct / 100));
  const basePivot = getBasePivot(dataset, anchorMode);
  const anchorT = dateToT(dataset, basePivot.date, basePivot.t);
  const anchorPrice = Number(clamp(Math.exp(fixedLnP + bClamped * (anchorT - fixedT)), basePivot.price * 0.2, basePivot.price * 5).toFixed(4));
  return {
    slopePct,
    offsetPct: clamp(round1((anchorPrice / basePivot.price - 1) * 100), -40, 60),
    customAnchor: { anchorDate: basePivot.date, anchorPrice }
  };
}

export function createShiftedCustomAnchor(dataset, { baseAnchorDate, baseAnchorPrice, deltaLn, slopePct, anchorMode = ANCHOR_MODES.recent7y } = {}) {
  if (!dataset) return { customAnchor: null, offsetPct: 0 };
  const basePivot = getBasePivot(dataset, anchorMode);
  const validBase = normalizeCustomAnchor({ anchorDate: baseAnchorDate, anchorPrice: baseAnchorPrice });
  const anchorDate = validBase ? validBase.anchorDate : basePivot.date;
  const startPrice = validBase ? validBase.anchorPrice : basePivot.price;
  const bSlope = Math.log(1 + Math.max(-0.99, (Number.isFinite(slopePct) ? slopePct : dataset.defaultSlope) / 100));
  const anchorT = dateToT(dataset, anchorDate, basePivot.t);
  const refPrice = basePivot.price * Math.exp(bSlope * (anchorT - basePivot.t));
  const anchorPrice = Number(clamp(startPrice * Math.exp(Number.isFinite(deltaLn) ? deltaLn : 0), refPrice * 0.2, refPrice * 5).toFixed(4));
  const equivAtBase = Math.exp(Math.log(anchorPrice) + bSlope * (basePivot.t - anchorT));
  return {
    customAnchor: { anchorDate, anchorPrice },
    offsetPct: clamp(round1((equivAtBase / basePivot.price - 1) * 100), -40, 60)
  };
}

const KD_BANDS = [
  [20, '极低 · 重仓区', 'is-good', '#065f46'],
  [40, '低位 · 加码区', 'is-good', '#047857'],
  [80, '常规区间', '', '#c26e2b'],
  [90, '偏高区间', 'is-warn', '#b45309'],
  [Infinity, '高位区间', 'is-hot', '#b91c1c']
];

export function classifyChannelKD(value) {
  if (!Number.isFinite(value)) return { label: '—', valueClass: '', dotColor: '#607487' };
  const [, label, valueClass, dotColor] = KD_BANDS.find(([max]) => value < max);
  return { label, valueClass, dotColor };
}

export function buildChannelKDTiers(tierFactor = KD_DEFAULTS.tierFactor, latestWeightedK = null) {
  const { tierFactor: factor } = normalizeKDOptions({ tierFactor });
  const currentLevel = Number.isFinite(latestWeightedK) ? kdTierLevel(latestWeightedK) : -1;
  return Array.from({ length: 10 }, (_, level) => {
    const bandLow = (9 - level) * 10, bandHigh = (10 - level) * 10;
    return { level, bandLow, bandHigh, rangeLabel: `${bandLow}–${bandHigh}`, multiple: kdMultiple(bandLow, factor), isCurrent: level === currentLevel, isBuyZone: level >= 6 };
  });
}

export function buildChannelKDSeries(fullRows, dataset, kdOptions = KD_DEFAULTS) {
  const options = normalizeKDOptions(kdOptions);
  if (!Array.isArray(fullRows) || !fullRows.length || !dataset?.points?.length) {
    return { options, byDate: new Map(), points: [], latest: null };
  }
  const states = calculateKDSeries(fullRows, options), byDate = new Map(), points = [];
  let prevWeek = null, lastPt = null, lastState = null;
  for (const pt of dataset.points) {
    const state = states.get(pt.date);
    if (!state) continue;
    byDate.set(pt.date, state);
    lastPt = pt; lastState = state;
    if (state.signalDate !== prevWeek) { points.push({ date: pt.date, t: pt.t, ...state }); prevWeek = state.signalDate; }
  }
  if (lastPt && points.at(-1)?.date !== lastPt.date) points.push({ date: lastPt.date, t: lastPt.t, ...lastState });
  const latestState = states.get(dataset.endDate) ?? null;
  return {
    options, byDate, points,
    latest: latestState ? { ...latestState, date: dataset.endDate, tierLevel: kdTierLevel(latestState.weightedK), multiple: kdMultiple(latestState.weightedK, options.tierFactor) } : null
  };
}

export function getFullChannelViewBounds(dataset, showProjection = true) {
  if (!dataset) return { tMin: 0, tMax: 1 };
  const tSpan = Math.max(1, dataset.tEnd);
  return { tMin: -tSpan * 0.015, tMax: showProjection ? dataset.tProj + tSpan * 0.015 : dataset.tEnd + tSpan * 0.02 };
}

export function constrainChannelView(view, bounds, minSpan = MIN_CHANNEL_VIEW_SPAN) {
  if (!view || !bounds || ![view.tMin, view.tMax, bounds.tMin, bounds.tMax].every(Number.isFinite)) return null;
  const fullSpan = bounds.tMax - bounds.tMin;
  if (fullSpan <= 0) return null;
  const span = clamp(view.tMax - view.tMin, Math.min(minSpan, fullSpan), fullSpan);
  if (span >= fullSpan * 0.998) return null;
  const tMin = clamp(view.tMin, bounds.tMin, bounds.tMax - span);
  return { tMin, tMax: tMin + span };
}

export function zoomChannelView(currentView, ratio, factor, bounds) {
  if (!bounds || !Number.isFinite(bounds.tMin) || !Number.isFinite(bounds.tMax)) return null;
  const fullSpan = bounds.tMax - bounds.tMin;
  if (fullSpan <= 0 || !Number.isFinite(factor) || factor <= 0) return null;
  const r = clamp(Number.isFinite(ratio) ? ratio : 0.5, 0, 1);
  const base = currentView || bounds, baseSpan = base.tMax - base.tMin, anchorT = base.tMin + baseSpan * r;
  const nextSpan = clamp(baseSpan * factor, Math.min(MIN_CHANNEL_VIEW_SPAN, fullSpan), fullSpan);
  return constrainChannelView({ tMin: anchorT - nextSpan * r, tMax: anchorT + nextSpan * (1 - r) }, bounds);
}

export function panChannelView(currentView, fraction, bounds) {
  if (!currentView || !bounds || !Number.isFinite(fraction)) return null;
  const delta = (currentView.tMax - currentView.tMin) * fraction;
  return constrainChannelView({ tMin: currentView.tMin + delta, tMax: currentView.tMax + delta }, bounds);
}
