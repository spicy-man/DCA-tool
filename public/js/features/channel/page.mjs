import { getDeploymentInfo, loadMarketSnapshot, loadSourceHealth, requestSourceRefresh } from '../../services/data-client.mjs';
import { createAppUpdateWatcher } from '../../ui/app-update.mjs';
import { healthSummary } from '../../domain/data-health.mjs';
import { bindDialogCommands, bindDialogExitFallback, closeDialog, enableDialogLightDismiss } from '../../ui/dialog-utils.mjs';
import { el } from '../../ui/format.mjs';
import { requestCustomSymbols } from '../../ui/symbol-dialog.mjs';
import {
  ANCHOR_MODES, CHANNEL_SYMBOLS, MS_PER_YEAR, SAMPLE_WINDOWS,
  buildChannelDataset, buildChannelKDSeries, buildChannelKDTiers, classifyChannelKD, classifyChannelZ,
  constrainChannelView, evaluateChannelModel, formatIsoDateUtc, getFullChannelViewBounds,
  interpolateLnPrice, isValidChannelSymbol, panChannelView, parseIsoDateUtc, zoomChannelView
} from '../../domain/log-channel.mjs';
import { kdMultiple, normalizeKDOptions } from '../../domain/kd-strategy.mjs';
import {
  computeBodyDragAnchor, computeEndpointRotate, drawLogChannelKD, drawLogChannelLower,
  drawLogChannelUpper, drawValuationThermometer, hitTestChannelHandle, resolveChannelHover
} from './charts.mjs';
import {
  KD_STORAGE_KEY, STORAGE_KEY, VALID_TABS, createDefaultChannelState, createDefaultSymbolConfig,
  loadChannelKDOptions, loadChannelState, parseChannelState, probeChannelStorage, saveChannelKDOptions, saveChannelState
} from './storage.mjs';
import { applyStaticI18n, bi, getLocale } from '../../i18n/index.mjs';

const SHORT_NAMES_EN = { SPY: 'S&P 500', QQQ: 'Nasdaq 100', VGT: 'Info Tech', SMH: 'Semiconductors', 'BRK-B': 'Berkshire B' };
const Z_LABELS_EN = { '深度低估': 'Deep Value', '击球区': 'Buy Zone', '合理中枢': 'Fair Value', '略偏贵': 'Rich', '过热': 'Overheated' };
const TIER_DESC_EN = {
  '极端黄金坑': 'Extreme Bargain', '优质击球区': 'Prime Buy Zone', '常规回调买点': 'Standard Pullback',
  '温和左侧': 'Mild Discount', '合理中枢': 'Fair Value', '偏贵警戒': 'Elevated / Caution', '过热减仓': 'Overheated'
};
const localizeMap = (map, key, fallback = key) => bi(fallback, map[key] || fallback);
const localizePreset = p => bi(p.label, p.isOrig ? `Hist. (${p.value.toFixed(1)}%)` : p.label.replace('保守', 'Conservative').replace('中性', 'Neutral').replace('乐观', 'Optimistic'));

const fmtPrice = v => (Number.isFinite(v) ? '$' + v.toFixed(2) : '—');
const fmtPct = (v, showPlus = true) => (Number.isFinite(v) ? `${showPlus && v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%` : '—');
const fmtSigned = (v, digits = 2) => (Number.isFinite(v) ? (v >= 0 ? '+' : '') + v.toFixed(digits) : '—');
const fmtRate = (v, signed = false) => {
  if (!Number.isFinite(v)) return '—';
  const r = Math.round(v * 10) / 10;
  if (Math.abs(r) < 0.05) return '0.0%';
  return `${r < 0 ? '−' : (signed && r > 0 ? '+' : '')}${Math.abs(r).toFixed(1)}%`;
};
const fmtKDMult = v => (Number.isFinite(v) ? `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}N` : '—');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const tryRelease = (canvas, pid) => {
  try { if (pid !== undefined && canvas?.hasPointerCapture?.(pid)) canvas.releasePointerCapture(pid); } catch {}
};

function resolveTabFromQuery(search) {
  const param = new URLSearchParams(search || '').get('symbol');
  const upper = param?.trim().toUpperCase();
  return upper && (VALID_TABS.has(upper) || isValidChannelSymbol(upper)) ? upper : null;
}

function syncQuerySymbol(tab) {
  if (!globalThis.history?.replaceState || !globalThis.location) return;
  try {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('symbol', tab);
    globalThis.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {}
}

export function initLogChannelPage() {
  const $ = id => document.getElementById(id);
  if (!$('channel-symbol')) return;
  applyStaticI18n();

  const { state, loadedFromKey, storageReadable } = loadChannelState();
  let storageAvailable = storageReadable && probeChannelStorage();
  const queryTab = resolveTabFromQuery(globalThis.location?.search);
  let openCompareOnReady = queryTab === 'COMPARE';
  if (queryTab && queryTab !== 'COMPARE') state.activeTab = queryTab;
  else if (!CHANNEL_SYMBOLS.includes(state.activeTab) && !isValidChannelSymbol(state.activeTab)) state.activeTab = 'SPY';
  if (!state.symbols[state.activeTab]) state.symbols[state.activeTab] = createDefaultSymbolConfig(state.activeTab);
  if (loadedFromKey && loadedFromKey !== STORAGE_KEY && storageAvailable) saveChannelState(state);

  const rawSnapshots = new Map(), datasets = new Map(), kdSeriesMap = new Map(), loadErrors = new Map(), activeTouches = new Map();
  let customSymbols = [], customSymbolsReady = false;
  let pendingInitialSymbol = !CHANNEL_SYMBOLS.includes(state.activeTab) && isValidChannelSymbol(state.activeTab) ? state.activeTab : null;
  const getAllSymbols = () => [...CHANNEL_SYMBOLS, ...customSymbols];
  let kdOptions = loadChannelKDOptions(), hoverDate = null, viewRange = null, lastGeom = null;
  let dragState = null, panState = null, pinchState = null, wheelPendingView = null, wheelRaf = 0;
  let clearHoverTimer = null, hoverHandle = null, lastResumeCheck = 0, resumeChecking = false, initialSettled = false;
  let moreSettingsOpen = false, resetConfirmTimer = null, customBusy = false, snapshotLoadId = 0;
  const appUpdates = createAppUpdateWatcher();

  const symbolSelect = $('channel-symbol'), compareDialog = $('channel-compare-dialog'), statusEl = $('status');
  const refreshBtn = $('refresh'), refreshHint = $('refresh-hint'), tooltipEl = $('channel-tooltip');
  const upperCanvas = $('channel-upper-canvas'), lowerCanvas = $('channel-lower-canvas'), kdCanvas = $('channel-kd-canvas');
  const thermoCanvas = $('channel-thermo-canvas'), slopeSlider = $('channel-slope-slider'), offsetSlider = $('channel-offset-slider');
  const chartCanvases = [upperCanvas, lowerCanvas, kdCanvas].filter(Boolean);

  function syncKDFactorInputs(preserveId = null) {
    for (const id of ['channel-kd-factor', 'comp-kd-factor']) {
      const input = $(id), errEl = $(id + '-error');
      if (!input) continue;
      if (preserveId !== id) input.value = String(kdOptions.tierFactor);
      input.setAttribute('aria-invalid', 'false');
      if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    }
  }

  function rebuildKDSeriesOnly() {
    for (const [sym, ds] of datasets.entries()) {
      const snap = rawSnapshots.get(sym);
      if (!snap?.rows?.length) continue;
      try { kdSeriesMap.set(sym, buildChannelKDSeries(snap.rows, ds, kdOptions)); } catch { kdSeriesMap.delete(sym); }
    }
  }

  function rebuildDatasets() {
    datasets.clear();
    kdSeriesMap.clear();
    for (const sym of getAllSymbols()) {
      const snap = rawSnapshots.get(sym);
      if (!snap?.rows?.length) continue;
      try {
        const ds = buildChannelDataset(sym, snap.rows, { windowId: state.windowId, priceBasis: 'totalReturn', rollingAnchorYears: 7 });
        datasets.set(sym, ds);
        try { kdSeriesMap.set(sym, buildChannelKDSeries(snap.rows, ds, kdOptions)); } catch { kdSeriesMap.delete(sym); }
        loadErrors.delete(sym);
      } catch (err) {
        loadErrors.set(sym, err?.message || bi('计算失败', 'Calculation failed'));
      }
    }
  }

  const isHistFollowActive = sym => {
    const cfg = state.symbols[sym];
    return Boolean(cfg?.followHistSlope && cfg.customAnchor === null && Math.abs(cfg.offsetPct) < 0.05 && cfg.anchorMode === ANCHOR_MODES.fullPivot);
  };

  function freezeHistSlope(sym) {
    const cfg = state.symbols[sym];
    if (!cfg?.followHistSlope) return;
    const ds = datasets.get(sym);
    if (ds) cfg.slopePct = clamp(Math.round(ds.orig.slopePct * 10) / 10, ds.minSlope, ds.maxSlope);
    cfg.followHistSlope = false;
  }

  function updateStorageBadge() {
    const badge = $('channel-storage-badge');
    if (!badge) return;
    badge.hidden = storageAvailable;
    badge.textContent = storageAvailable ? '' : bi('当前浏览器禁止本地缓存，调整仅本次有效', 'Local storage disabled in this browser; adjustments apply to this session only');
    if (!storageAvailable) badge.className = 'channel-storage-badge is-warn';
  }

  function persistState() {
    const res = saveChannelState(state);
    storageAvailable = res.ok;
    updateStorageBadge();
    return res.ok;
  }

  function clearResetConfirm() {
    clearTimeout(resetConfirmTimer);
    resetConfirmTimer = null;
    const btn = $('btn-reset-slopes');
    if (!btn) return;
    delete btn.dataset.confirming;
    btn.classList.remove('is-confirming');
    btn.textContent = bi('恢复默认', 'Reset Defaults');
  }

  function evaluateSymbol(sym) {
    const ds = datasets.get(sym);
    if (!ds) return null;
    const cfg = state.symbols[sym] || createDefaultSymbolConfig(sym);
    const rawSlope = Number.isFinite(cfg.slopePct) ? cfg.slopePct : ds.defaultSlope;
    return evaluateChannelModel(ds, {
      followHistSlope: isHistFollowActive(sym), slopePct: clamp(rawSlope, ds.minSlope, ds.maxSlope),
      anchorMode: cfg.anchorMode, keepOrigSigma: true, offsetPct: cfg.offsetPct, customAnchor: cfg.customAnchor
    });
  }

  function clearCanvas(canvas) {
    const ctx = canvas?.getContext?.('2d');
    if (!ctx) return;
    ctx.save?.();
    ctx.setTransform?.(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width || 0, canvas.height || 0);
    ctx.restore?.();
  }

  const cancelPendingWheel = () => {
    if (wheelRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(wheelRaf);
    wheelRaf = 0;
    wheelPendingView = null;
  };
  const clearScheduledHover = () => { if (clearHoverTimer) { clearTimeout(clearHoverTimer); clearHoverTimer = null; } };
  const clearHoverState = () => { state.hoverT = null; hoverDate = null; if (tooltipEl) tooltipEl.hidden = true; };

  function resetInteractionState() {
    lastGeom = dragState = panState = pinchState = hoverHandle = viewRange = null;
    activeTouches.clear();
    cancelPendingWheel();
    clearScheduledHover();
    clearHoverState();
    for (const c of chartCanvases) c.classList.remove('is-handle-hover', 'is-dragging', 'is-panning', 'is-pannable');
  }

  function clearSingleView(sym) {
    resetInteractionState();
    updateZoomUI();
    for (const c of chartCanvases) clearCanvas(c);
    const texts = [
      ['channel-price-close', '$—'], ['channel-price-sub', '—'], ['kpi2-fit', '—'], ['kpi2-foot', '—'],
      ['kpi3-dev', '—'], ['kpi3-foot', '—'], ['kpi4-buy', '—'], ['kpi4-foot', '—'],
      ['channel-chart-title', bi(`${sym} 价格通道`, `${sym} Price Channel`)],
      ['channel-slope-badge', '—'], ['channel-offset-val', '—'], ['channel-anchor-note', ''],
      ['channel-table-subtitle', '—'], ['th-now-date', bi('当下参考价', 'Current Ref')],
      ['th-6m-date', bi('6 个月后', 'In 6 Months')], ['th-12m-date', bi('12 个月后', 'In 12 Months')],
      ['channel-method-summary', '—'], ['channel-method-stats', '']
    ];
    for (const [id, val] of texts) { const n = $(id); if (n) n.textContent = val; }
    if ($('kpi3-dev')) $('kpi3-dev').className = '';
    for (const id of ['channel-preset-row', 'channel-kd-tiers', 'channel-entry-tbody']) $(id)?.replaceChildren();
    for (const id of ['btn-symbol-reset', 'channel-offset-pill']) { const n = $(id); if (n) n.hidden = true; }
  }

  function syncSharedControls() {
    $('channel-window-select').value = state.windowId;
    $('comp-window-select').value = state.windowId;
    const allSyms = getAllSymbols();
    const awaiting = !customSymbolsReady && pendingInitialSymbol && state.activeTab === pendingInitialSymbol;
    if (!allSyms.includes(state.activeTab) && !awaiting) state.activeTab = CHANNEL_SYMBOLS[0];
    if (allSyms.includes(state.activeTab)) symbolSelect.value = state.activeTab;

    const statSyms = allSyms.filter(sym => {
      const cfg = state.symbols[sym] || (state.symbols[sym] = createDefaultSymbolConfig(sym));
      return cfg.customAnchor === null && Math.abs(cfg.offsetPct) < 0.05;
    });
    const statModes = new Set(statSyms.map(sym => state.symbols[sym].anchorMode));
    $('comp-anchor-select').disabled = statSyms.length === 0;
    $('comp-anchor-select').value = statModes.size === 1 ? [...statModes][0] : 'mixed';

    const loaded = datasets.has(state.activeTab);
    for (const id of ['channel-slope-slider', 'channel-offset-slider', 'btn-anchor-recent', 'btn-anchor-full', 'btn-offset-reset-drawer']) {
      const n = $(id); if (n) n.disabled = !loaded;
    }
  }

  function updateLoadStatus() {
    const asof = $('channel-asof');
    if (!asof) return;
    const ds = datasets.get(state.activeTab), err = loadErrors.get(state.activeTab);
    asof.textContent = ds
      ? bi(`Yahoo Finance · 数据截至 ${ds.endDate}`, `Yahoo Finance · As of ${ds.endDate}`)
      : (err ? bi(`${state.activeTab} 读取失败：${err}`, `${state.activeTab} failed to load: ${err}`) : bi('正在读取本地行情快照…', 'Loading local market snapshot…'));
  }

  function renderSingleView(sym, { lockedYBounds = null } = {}) {
    const m = evaluateSymbol(sym);
    if (!m) { clearSingleView(sym); return; }
    const ds = m.dataset, st = classifyChannelZ(m.zEnd), cfg = state.symbols[sym], histActive = isHistFollowActive(sym);

    slopeSlider.min = String(Math.min(ds.minSlope, Math.floor(m.slopePct)));
    slopeSlider.max = String(ds.maxSlope);
    slopeSlider.step = Math.abs(m.slopePct * 2 - Math.round(m.slopePct * 2)) < 0.01 ? '0.5' : '0.1';
    slopeSlider.value = m.slopePct.toFixed(1);
    $('channel-slope-badge').textContent = `${m.slopePct.toFixed(1)}%`;

    $('channel-preset-row').replaceChildren(...ds.presets.map(preset => {
      const matched = preset.isOrig
        ? histActive
        : (!histActive && !m.isCustomAnchored && Math.abs(m.offsetPct) < 0.05 && Math.abs(preset.value - m.slopePct) < 0.06);
      const btn = el('button', { type: 'button', class: `channel-chip-btn${matched ? ' is-active' : ''}`, text: localizePreset(preset) });
      btn.addEventListener('click', () => {
        Object.assign(cfg, {
          slopePct: preset.value, followHistSlope: Boolean(preset.isOrig),
          anchorMode: preset.isOrig ? ANCHOR_MODES.fullPivot : cfg.userPreferredAnchor,
          customAnchor: null, offsetPct: 0
        });
        persistState(); renderAll();
      });
      return btn;
    }));
    if ($('btn-symbol-reset')) $('btn-symbol-reset').hidden = histActive;

    $('btn-more-settings').setAttribute('aria-expanded', String(moreSettingsOpen));
    $('channel-more-settings').hidden = !moreSettingsOpen;
    $('btn-anchor-recent').setAttribute('aria-pressed', String(cfg.anchorMode === ANCHOR_MODES.recent7y));
    $('btn-anchor-full').setAttribute('aria-pressed', String(cfg.anchorMode === ANCHOR_MODES.fullPivot));

    const hasCustomPos = m.isCustomAnchored || Math.abs(m.offsetPct) >= 0.05;
    const clampedOff = clamp(m.offsetPct, -40, 60);
    offsetSlider.step = Math.abs(clampedOff * 2 - Math.round(clampedOff * 2)) < 0.01 ? '0.5' : '0.1';
    offsetSlider.value = clampedOff.toFixed(1);
    $('channel-offset-val').textContent = `${m.offsetPct > 0 ? '+' : ''}${m.offsetPct.toFixed(1)}%`;
    $('channel-offset-pill').hidden = !hasCustomPos;
    if (hasCustomPos) {
      $('channel-offset-pill-text').textContent = m.isCustomAnchored
        ? bi(`已手调通道（相对基准 ${fmtSigned(m.offsetPct, 1)}%）`, `Custom anchor (${fmtSigned(m.offsetPct, 1)}% vs. base)`)
        : bi(`已手动平移 ${fmtSigned(m.offsetPct, 1)}%`, `Manual shift ${fmtSigned(m.offsetPct, 1)}%`);
    }

    $('channel-anchor-note').textContent = m.isCustomAnchored
      ? bi(`当前通道已锁定绝对锚点（${m.customAnchor.anchorDate} · $${m.customAnchor.anchorPrice.toFixed(2)}），切窗口或行情更新不会漂移；点击基准按钮或「复位」可还原统计锚点。`,
          `Locked to absolute anchor (${m.customAnchor.anchorDate} · $${m.customAnchor.anchorPrice.toFixed(2)}); window changes or data updates will not drift it. Click a preset or Reset to restore statistical anchoring.`)
      : (cfg.anchorMode === ANCHOR_MODES.recent7y
        ? bi(`以近 7 年均值（${ds.recentWindow.startDate} ~ ${ds.recentWindow.endDate}）作为中枢锚点。`, `Anchored to trailing 7Y mean (${ds.recentWindow.startDate} ~ ${ds.recentWindow.endDate}).`)
        : bi(`以全窗口均值（${ds.startDate} ~ ${ds.endDate}）作为保守压力测算锚点。`, `Anchored to full-window mean (${ds.startDate} ~ ${ds.endDate}) as a conservative stress test.`));

    $('chk-show-orig-line').checked = state.showOrigLine;
    $('chk-show-pivot').checked = state.showPivot;
    $('chk-show-proj').checked = state.showProjection;
    $('lg-orig-wrap').hidden = !state.showOrigLine;
    $('lg-pivot-wrap').hidden = !state.showPivot;

    const zLabel = localizeMap(Z_LABELS_EN, st.label);
    if ($('channel-price-close')) $('channel-price-close').textContent = fmtPrice(m.latestPrice);
    if ($('channel-price-sub')) {
      const dd = fmtPct(m.latestPrice / ds.peakPrice - 1);
      $('channel-price-sub').textContent = bi(`距高点 ${dd} · ${zLabel}`, `${dd} from peak · ${zLabel}`);
    }
    $('kpi2-fit').textContent = fmtPrice(m.fitEnd);
    const anchorTag = m.isCustomAnchored ? bi(`手调锚定 (${m.customAnchor.anchorDate})`, `Custom (${m.customAnchor.anchorDate})`)
      : (cfg.anchorMode === ANCHOR_MODES.recent7y ? bi('近 7 年均值', 'Trailing 7Y mean') : bi('全周期均值', 'Full-window mean'));
    const offsetTag = !m.isCustomAnchored && hasCustomPos ? bi(` · 平移 ${fmtSigned(m.offsetPct, 1)}%`, ` · Shift ${fmtSigned(m.offsetPct, 1)}%`) : '';
    $('kpi2-foot').textContent = bi(`按 ${m.slopePct.toFixed(1)}% 增速 · ${anchorTag}${offsetTag}`, `${m.slopePct.toFixed(1)}% CAGR · ${anchorTag}${offsetTag}`);

    const kpi3Dev = $('kpi3-dev');
    kpi3Dev.textContent = `${m.devPct >= 0 ? bi('偏高', 'Above') : bi('折价', 'Below')} ${fmtPct(Math.abs(m.devPct), false)}`;
    kpi3Dev.className = '';
    $('kpi3-foot').textContent = `${zLabel} · z = ${fmtSigned(m.zEnd, 2)}`;
    $('kpi4-buy').textContent = fmtPrice(m.priceM10);
    const sp10 = fmtPct(m.priceM10 / m.latestPrice - 1);
    $('kpi4-foot').textContent = bi(`距现价 ${sp10} · −1.5σ ${fmtPrice(m.priceM15)}`, `${sp10} vs. spot · −1.5σ ${fmtPrice(m.priceM15)}`);

    const kdLatest = kdSeriesMap.get(sym)?.latest || null;
    $('channel-chart-title').textContent = bi(`${m.symbol} 价格通道（${m.slopePct.toFixed(1)}% · ±1σ / ±2σ）`, `${m.symbol} Price Channel (${m.slopePct.toFixed(1)}% · ±1σ / ±2σ)`);
    for (const [btnId, wrapId, on] of [['btn-residual-toggle', 'channel-residual-wrap', state.showResidual], ['btn-kd-toggle', 'channel-kd-wrap', state.showKD]]) {
      const btn = $(btnId), wrap = $(wrapId);
      if (!btn || !wrap) continue;
      btn.setAttribute('aria-expanded', String(on));
      btn.textContent = on ? bi('收起', 'Collapse') : bi('展开', 'Expand');
      wrap.hidden = !on;
    }

    const kdTiersEl = $('channel-kd-tiers');
    if (kdTiersEl) {
      kdTiersEl.replaceChildren(...buildChannelKDTiers(kdOptions.tierFactor, kdLatest?.weightedK ?? null).map(tier => el('div', {
        class: `channel-kd-tier${tier.isBuyZone ? ' is-buy-tier' : ''}${tier.isCurrent ? ' is-current' : ''}`
      }, el('span', { class: 'channel-kd-tier-range' }, tier.rangeLabel, tier.isCurrent && el('span', { class: 'channel-now-tag', text: bi('当前', 'Now') })),
      el('strong', { class: 'channel-kd-tier-mult', text: fmtKDMult(tier.multiple) }))));
    }

    $('channel-table-subtitle').textContent = bi(`按 ${m.slopePct.toFixed(1)}% 年化增速外推；蓝色高亮行为当前价格所处区间。`, `Projected at ${m.slopePct.toFixed(1)}% annualized growth; blue highlight indicates the current price band.`);
    $('th-now-date').textContent = bi(`当下参考价 (${ds.endDate.slice(0, 7)})`, `Current Ref (${ds.endDate.slice(0, 7)})`);
    $('th-6m-date').textContent = bi(`6 个月后 (${ds.proj6mDate.slice(0, 7)})`, `In 6 Months (${ds.proj6mDate.slice(0, 7)})`);
    $('th-12m-date').textContent = bi(`12 个月后 (${ds.proj12mDate.slice(0, 7)})`, `In 12 Months (${ds.proj12mDate.slice(0, 7)})`);

    $('channel-entry-tbody').replaceChildren(...m.tiers.map(tier => {
      const rowCls = tier.isCurrent ? 'row-current' : (tier.k <= -1.0 ? 'row-buy' : '');
      const diffCls = tier.diffPct < -0.004 ? 'is-good' : (tier.diffPct > 0.004 ? 'is-hot' : '');
      const diffUsd = `${tier.diffUsd >= 0 ? '+' : ''}${tier.diffUsd.toFixed(1)}`;
      return el('tr', { class: rowCls || null },
        el('th', { scope: 'row' }, el('div', { class: 'channel-tier-cell' },
          el('span', { class: 'channel-tier-dot', style: `background:${tier.color}` }),
          el('span', { class: 'channel-tier-name', text: tier.code }),
          el('span', { class: 'channel-tier-desc', text: localizeMap(TIER_DESC_EN, tier.desc) }),
          tier.isCurrent && el('span', { class: 'channel-now-tag', text: bi('当前', 'Now') })
        )),
        el('td', { text: tier.k === 0 ? '0.0%' : fmtPct(tier.devCenter) }),
        el('td', { class: 'is-strong', text: fmtPrice(tier.pNow) }),
        el('td', { class: diffCls }, el('strong', { text: fmtPct(tier.diffPct) }), el('span', { class: 'channel-sub-delta', text: ` (${diffUsd})` })),
        el('td', { class: 'is-strong', text: fmtPrice(tier.p6m) }),
        el('td', { class: 'is-strong', text: fmtPrice(tier.p12m) })
      );
    }));

    const rs = ds.returnStats;
    $('channel-method-summary').textContent = bi(
      `样本区间：${ds.startDate} 至 ${ds.endDate}（共 ${ds.pointCount} 个交易日，约 ${rs.spanYears.toFixed(1)} 年）· 区间趋势年化约 ${ds.orig.slopePct.toFixed(1)}% · 拟合优度 ${ds.orig.r2.toFixed(3)} · 1σ 偏离幅度 ${fmtRate(m.bandDown1sPct, true)} / ${fmtRate(m.bandUp1sPct, true)}（对数 σ = ${m.sigmaUsed.toFixed(3)}）。`,
      `Sample: ${ds.startDate} to ${ds.endDate} (${ds.pointCount} trading days, ~${rs.spanYears.toFixed(1)} yrs) · Hist. trend slope ~${ds.orig.slopePct.toFixed(1)}%/yr · R² ${ds.orig.r2.toFixed(3)} · 1σ band ${fmtRate(m.bandDown1sPct, true)} / ${fmtRate(m.bandUp1sPct, true)} (log σ = ${m.sigmaUsed.toFixed(3)}).`
    );

    const statsEl = $('channel-method-stats');
    if (statsEl) {
      const curEmp = m.empirical, origEmp = ds.orig.empirical;
      const isPureOrig = !m.isCustomAnchored && Math.abs(m.offsetPct) < 0.05 && m.anchorMode === ANCHOR_MODES.fullPivot && Math.abs(m.slopePct - ds.orig.slopePct) < 0.05;
      const cov = isPureOrig
        ? bi(`当前通道样本内 ±1σ / ±2σ 实际覆盖 ${curEmp.in1sPct.toFixed(1)}% / ${curEmp.in2sPct.toFixed(1)}% 交易日`,
            `Current channel empirical coverage: ±1σ ${curEmp.in1sPct.toFixed(1)}% / ±2σ ${curEmp.in2sPct.toFixed(1)}% of trading days`)
        : bi(`当前通道历史覆盖 ±1σ ${curEmp.in1sPct.toFixed(1)}% / ±2σ ${curEmp.in2sPct.toFixed(1)}%（纯历史趋势线为 ${origEmp.in1sPct.toFixed(1)}% / ${origEmp.in2sPct.toFixed(1)}%）`,
            `Current channel coverage: ±1σ ${curEmp.in1sPct.toFixed(1)}% / ±2σ ${curEmp.in2sPct.toFixed(1)}% (pure historical trend: ${origEmp.in1sPct.toFixed(1)}% / ${origEmp.in2sPct.toFixed(1)}%)`);
      statsEl.textContent = bi(
        `统计参考：区间首尾年化复利 ${fmtRate(rs.cagrPct)}（日收益年化波动率 ${rs.annVolPct.toFixed(1)}%，按收益率差分估算年化复利 95% 统计置信区间 ${fmtRate(rs.cagrCiLowPct)} ~ ${fmtRate(rs.cagrCiHighPct)}）· 当前收盘位于当前通道第 ${curEmp.percentilePct.toFixed(1)}% 历史分位 · ${cov}。`,
        `Stats ref: endpoint CAGR ${fmtRate(rs.cagrPct)} (ann. vol ${rs.annVolPct.toFixed(1)}%, 95% diff-CAGR CI ${fmtRate(rs.cagrCiLowPct)} ~ ${fmtRate(rs.cagrCiHighPct)}) · Current close at ${curEmp.percentilePct.toFixed(1)}th percentile · ${cov}.`
      );
    }
    renderDualCharts(m, { lockedYBounds });
  }

  function getActiveFullBounds() {
    const ds = state.activeTab === 'COMPARE' ? null : datasets.get(state.activeTab);
    return ds ? getFullChannelViewBounds(ds, state.showProjection) : null;
  }

  function updateZoomUI() {
    const isZoomed = Boolean(viewRange);
    for (const c of chartCanvases) c.classList.toggle('is-pannable', isZoomed);
    if ($('btn-zoom-reset')) $('btn-zoom-reset').hidden = !isZoomed;
    const zr = $('channel-zoom-range');
    if (!zr) return;
    const ds = datasets.get(state.activeTab);
    if (isZoomed && ds) {
      zr.textContent = `${formatIsoDateUtc(ds.baseMs + Math.max(0, viewRange.tMin) * MS_PER_YEAR).slice(0, 7)} ~ ${formatIsoDateUtc(ds.baseMs + viewRange.tMax * MS_PER_YEAR).slice(0, 7)}`;
      zr.hidden = false;
    } else { zr.hidden = true; zr.textContent = ''; }
  }

  function applyViewRange(nextView) {
    const bounds = getActiveFullBounds();
    viewRange = bounds ? constrainChannelView(nextView, bounds) : null;
    hoverHandle = null;
    upperCanvas.classList.remove('is-handle-hover');
    clearHoverState();
    updateZoomUI();
    if (state.activeTab !== 'COMPARE') renderDualCharts(evaluateSymbol(state.activeTab));
  }

  function renderDualCharts(model, { lockedYBounds = null } = {}) {
    if (!model) {
      lastGeom = null;
      for (const c of chartCanvases) clearCanvas(c);
      updateZoomUI();
      return;
    }
    updateZoomUI();
    const dragSide = dragState?.mode === 'left' || dragState?.mode === 'right' ? dragState.mode : null;
    lastGeom = drawLogChannelUpper(upperCanvas, model, {
      showOrigLine: state.showOrigLine, showPivot: state.showPivot, showProjection: state.showProjection,
      viewRange, hoverT: state.hoverT, lockedYBounds,
      activeHandle: dragSide || hoverHandle,
      pinnedHandle: dragSide ? (dragSide === 'left' ? 'right' : 'left') : null
    });
    if (state.showResidual) drawLogChannelLower(lowerCanvas, model, { showProjection: state.showProjection, viewRange, hoverT: state.hoverT, geom: lastGeom });
    if (state.showKD && kdCanvas) {
      drawLogChannelKD(kdCanvas, model, kdSeriesMap.get(model.symbol) || null, {
        showProjection: state.showProjection, viewRange, hoverT: state.hoverT, hoverDate, geom: lastGeom, tierFactor: kdOptions.tierFactor
      });
    }
  }

  function stepSlope(sym, delta) {
    freezeHistSlope(sym);
    const ds = datasets.get(sym);
    state.symbols[sym].slopePct = clamp(Math.round((state.symbols[sym].slopePct + delta) * 2) / 2, ds.minSlope, ds.maxSlope);
    persistState();
    renderAll();
  }

  function renderCompareView() {
    const models = getAllSymbols().map(evaluateSymbol).filter(Boolean);
    if (!models.length) {
      $('channel-comp-tbody')?.replaceChildren();
      $('comp-best-summary')?.replaceChildren(bi('暂无可用于横向对比的标的模型。', 'No available channel models for comparison.'));
      clearCanvas(thermoCanvas);
      return;
    }
    let bestM = models[0], bestKD = null;
    for (const m of models) {
      if (m.zEnd < bestM.zEnd) bestM = m;
      const latest = kdSeriesMap.get(m.symbol)?.latest;
      if (latest && (!bestKD || latest.weightedK < bestKD.latest.weightedK)) bestKD = { symbol: m.symbol, latest };
    }
    const anyCustomized = models.some(m => !isHistFollowActive(m.symbol));
    const bestLabel = localizeMap(Z_LABELS_EN, classifyChannelZ(bestM.zEnd).label);
    const summaryNodes = [
      bi('相对各自通道偏离最低：', 'Lowest channel deviation: '),
      el('strong', { text: bestM.symbol }),
      bi(`（z = ${fmtSigned(bestM.zEnd, 2)} · ${bestLabel}）`, ` (z = ${fmtSigned(bestM.zEnd, 2)} · ${bestLabel})`),
      ...(anyCustomized ? [bi(' · 含手调参数', ' · Includes manual adjustments')] : []),
      ...(bestKD ? [
        bi(' ｜ 加权K最低：', ' | Lowest weighted K: '),
        el('strong', { text: bestKD.symbol }),
        bi(`（${bestKD.latest.weightedK.toFixed(1)} · ${fmtKDMult(bestKD.latest.multiple)}）`, ` (${bestKD.latest.weightedK.toFixed(1)} · ${fmtKDMult(bestKD.latest.multiple)})`)
      ] : [])
    ];
    $('comp-best-summary').replaceChildren(...summaryNodes);
    drawValuationThermometer(thermoCanvas, models);

    $('channel-comp-tbody').replaceChildren(...models.map(m => {
      const st = classifyChannelZ(m.zEnd), stLabel = localizeMap(Z_LABELS_EN, st.label);
      const isBest = m.symbol === bestM.symbol, isBuyHighlight = isBest && m.zEnd <= -0.75;
      const hasCustomPos = m.isCustomAnchored || Math.abs(m.offsetPct) >= 0.05;
      const hasCustomSlope = !isHistFollowActive(m.symbol) && Math.abs(m.slopePct - m.dataset.orig.slopePct) >= 0.05;
      const kdLatest = kdSeriesMap.get(m.symbol)?.latest || null;

      const tickerBtn = el('button', { type: 'button', class: 'channel-ticker-jump', 'aria-label': bi(`查看 ${m.symbol} 通道详情`, `View ${m.symbol} channel details`) },
        el('span', { class: 'channel-tier-dot', style: `background:${st.dotColor}` }),
        el('div', { class: 'channel-ticker-meta' },
          el('div', { class: 'channel-tier-name' }, `${m.symbol} ↗`, isBest && el('span', { class: `channel-badge ${isBuyHighlight ? 'badge-buy-zone' : 'badge-fair'}`, text: bi('偏离最低', 'Lowest z') })),
          el('div', { class: 'channel-tier-desc', text: localizeMap(SHORT_NAMES_EN, m.dataset.shortName) })
        )
      );
      tickerBtn.addEventListener('click', () => { selectSymbol(m.symbol); closeDialog(compareDialog); });

      const stepBtn = (delta, text, zh, en) => {
        const b = el('button', { type: 'button', class: 'channel-step-btn', 'aria-label': bi(`${zh} ${m.symbol} 预期增速`, `${en} expected growth for ${m.symbol}`), text });
        b.addEventListener('click', () => stepSlope(m.symbol, delta));
        return b;
      };

      const fitNote = hasCustomPos ? bi(`手调 ${fmtSigned(m.offsetPct, 1)}%`, `Custom ${fmtSigned(m.offsetPct, 1)}%`)
        : (m.anchorMode === ANCHOR_MODES.recent7y ? bi('近7年锚点', '7Y anchor') : null);

      return el('tr', { class: isBuyHighlight ? 'row-buy' : null },
        el('th', { scope: 'row' }, tickerBtn),
        el('td', { class: 'is-center' },
          el('div', { class: 'channel-inline-slope' }, stepBtn(-0.5, '−', '降低', 'Decrease'), el('span', { class: 'channel-inline-val', text: `${m.slopePct.toFixed(1)}%` }), stepBtn(0.5, '+', '提高', 'Increase')),
          el('div', { class: 'channel-hist-note', text: `${hasCustomSlope ? bi('手调 · ', 'Custom · ') : ''}${bi('历史', 'Hist.')} ${m.dataset.orig.slopePct.toFixed(1)}%` })
        ),
        el('td', { class: 'is-strong', text: fmtPrice(m.latestPrice) }),
        el('td', null, fmtPrice(m.fitEnd), fitNote && el('div', { class: 'channel-hist-note', text: fitNote })),
        el('td', null, el('strong', { class: st.valueClass, text: fmtPct(m.devPct) }), el('span', { class: 'channel-sub-delta', text: ` (z=${fmtSigned(m.zEnd, 2)})` })),
        el('td', null, kdLatest
          ? [el('strong', { class: classifyChannelKD(kdLatest.weightedK).valueClass || null, text: kdLatest.weightedK.toFixed(1) }),
            el('span', { class: 'channel-sub-delta', text: ` (${fmtKDMult(kdLatest.multiple)})` }),
            el('div', { class: 'channel-hist-note', text: bi(`月 ${kdLatest.monthK.toFixed(1)} · 季 ${kdLatest.quarterK.toFixed(1)}`, `M ${kdLatest.monthK.toFixed(1)} · Q ${kdLatest.quarterK.toFixed(1)}`) })]
          : el('span', { class: 'channel-sub-delta', text: '—' })),
        el('td', null, el('strong', { class: 'is-good', text: fmtPrice(m.priceM10) }), el('span', { class: 'channel-sub-delta', text: ` (${fmtPct(m.priceM10 / m.latestPrice - 1)})` })),
        el('td', null, el('span', { class: `channel-badge ${st.badgeClass}`, text: stLabel }))
      );
    }));
  }

  function renderAll({ lockedYBounds = null } = {}) {
    syncSharedControls();
    updateLoadStatus();
    updateStorageBadge();
    renderSingleView(state.activeTab, { lockedYBounds });
    if (compareDialog?.open) renderCompareView();
  }

  function selectSymbol(sym) {
    if (!getAllSymbols().includes(sym)) return;
    pendingInitialSymbol = null;
    if (!state.symbols[sym]) state.symbols[sym] = createDefaultSymbolConfig(sym);
    resetInteractionState();
    clearResetConfirm();
    state.activeTab = sym;
    syncQuerySymbol(sym);
    persistState();
    renderAll();
  }

  function openCompareDialog() {
    if (!compareDialog) return;
    if (!compareDialog.open) compareDialog.showModal?.();
    renderCompareView();
    globalThis.requestAnimationFrame?.(() => { if (compareDialog.open) renderCompareView(); });
  }

  const ttRow = (label, val, cls = null, plain = false, extraCls = '') => el('div', { class: `channel-tt-row${extraCls}` },
    el('span', { text: label }), el(plain ? 'span' : 'strong', { class: cls, text: val })
  );

  function renderTooltip(model, clientX, clientY, hover) {
    const t = hover.targetT, fitP = model.priceFit(t), pM10 = fitP * Math.exp(-model.sigmaUsed), pM20 = fitP * Math.exp(-2 * model.sigmaUsed);
    const nodes = [el('div', { class: 'channel-tt-head' },
      el('span', { class: 'channel-tt-date', text: hover.dateStr }),
      el('span', { class: 'channel-tt-tag', text: hover.isProjection ? bi('未来推演', 'Projected') : bi(`${model.symbol} 收盘`, `${model.symbol} Close`) })
    )];
    if (!hover.isProjection) {
      const actP = hover.snappedPoint ? hover.snappedPoint.price : Math.exp(interpolateLnPrice(model.dataset.points, t));
      const z = model.sigmaUsed > 0 ? (Math.log(actP) - model.lnFit(t)) / model.sigmaUsed : 0;
      const kdState = kdSeriesMap.get(model.symbol)?.byDate.get(hover.dateStr);
      nodes.push(
        ttRow(bi(`${model.symbol} 收盘价`, `${model.symbol} Close`), fmtPrice(actP)),
        ttRow(bi('合理中枢', 'Fair Trend'), fmtPrice(fitP)),
        ttRow(bi('偏离 / Z 值', 'Dev / Z-score'), `${fmtPct(actP / fitP - 1)} (z=${fmtSigned(z, 2)})`, z <= -0.75 ? 'is-good' : (z >= 0.75 ? 'is-hot' : null)),
        ...(kdState ? [
          ttRow(bi('加权K / 倍率', 'Weighted K / Mult'), `${kdState.weightedK.toFixed(1)} (${fmtKDMult(kdMultiple(kdState.weightedK, kdOptions.tierFactor))})`, kdState.weightedK < 40 ? 'is-good' : (kdState.weightedK >= 90 ? 'is-hot' : null)),
          ttRow(bi('月K / 季度K', 'Monthly / Quarterly K'), `${kdState.monthK.toFixed(1)} / ${kdState.quarterK.toFixed(1)}`, null, true)
        ] : []),
        ttRow('−1σ / −2σ', `${fmtPrice(pM10)} / ${fmtPrice(pM20)}`, null, true, ' channel-tt-foot')
      );
    } else {
      nodes.push(
        ttRow(bi('推演中枢 (0σ)', 'Proj. Trend (0σ)'), fmtPrice(fitP)),
        ttRow(bi('−1.0σ 常规买点', '−1.0σ Pullback'), fmtPrice(pM10), 'is-good'),
        ttRow(bi('−1.5σ 击球区', '−1.5σ Buy Zone'), fmtPrice(fitP * Math.exp(-1.5 * model.sigmaUsed)), 'is-good'),
        ttRow(bi('−2.0σ 黄金坑', '−2.0σ Bargain'), fmtPrice(pM20), 'is-good')
      );
    }
    tooltipEl.replaceChildren(...nodes);
    tooltipEl.hidden = false;
    const cardRect = $('channel-chart-card').getBoundingClientRect(), tipW = tooltipEl.offsetWidth || 236, tipH = tooltipEl.offsetHeight || 128;
    let left = clientX - cardRect.left + 16;
    if (left + tipW > cardRect.width - 10) left = clientX - cardRect.left - tipW - 16;
    tooltipEl.style.left = `${Math.max(8, left)}px`;
    tooltipEl.style.top = `${clamp(clientY - cardRect.top - tipH / 2, 40, cardRect.height - tipH - 12)}px`;
  }

  function clearHover() {
    clearScheduledHover();
    const hadHandle = Boolean(hoverHandle);
    hoverHandle = null;
    upperCanvas.classList.remove('is-handle-hover');
    if (state.hoverT === null && !hadHandle) return;
    clearHoverState();
    if (state.activeTab !== 'COMPARE') renderDualCharts(evaluateSymbol(state.activeTab));
  }

  function handlePointer(canvas, clientX, clientY) {
    if (state.activeTab === 'COMPARE' || dragState || panState || pinchState) return;
    clearScheduledHover();
    const model = evaluateSymbol(state.activeTab);
    const hover = model ? resolveChannelHover(canvas, lastGeom, model, clientX, state.showProjection) : null;
    if (!hover) { clearHover(); return; }
    state.hoverT = hover.targetT;
    hoverDate = hover.dateStr;
    renderDualCharts(model);
    renderTooltip(model, clientX, clientY, hover);
  }

  function updateHandleHover(clientX, clientY, model) {
    const hit = model && lastGeom ? hitTestChannelHandle(upperCanvas, lastGeom, clientX, clientY, model) : null;
    const nextHandle = hit === 'left' || hit === 'right' || hit === 'centerline' ? hit : null;
    const changed = nextHandle !== hoverHandle;
    hoverHandle = nextHandle;
    upperCanvas.classList.toggle('is-handle-hover', Boolean(hoverHandle));
    return { hit, changed };
  }

  symbolSelect.addEventListener('change', e => selectSymbol(e.target.value));
  $('btn-compare-open')?.addEventListener('click', openCompareDialog);
  if (compareDialog) { enableDialogLightDismiss(compareDialog); bindDialogExitFallback(compareDialog); }
  bindDialogCommands(document);

  const setWindow = id => {
    if (!Object.hasOwn(SAMPLE_WINDOWS, id) || state.windowId === id) return;
    state.windowId = id; cancelPendingWheel(); viewRange = null; persistState(); rebuildDatasets(); renderAll();
  };
  $('channel-window-select').addEventListener('change', e => setWindow(e.target.value));
  $('comp-window-select').addEventListener('change', e => setWindow(e.target.value));
  $('btn-symbol-reset')?.addEventListener('click', () => {
    if (state.activeTab !== 'COMPARE') { state.symbols[state.activeTab] = createDefaultSymbolConfig(state.activeTab); persistState(); renderAll(); }
  });

  for (const slider of [slopeSlider, offsetSlider]) {
    for (const evt of ['mousedown', 'touchstart', 'keydown']) slider.addEventListener(evt, () => { slider.step = '0.5'; }, { passive: true });
  }
  slopeSlider.addEventListener('input', e => {
    const val = Number(e.target.value);
    if (state.activeTab === 'COMPARE' || !datasets.has(state.activeTab) || !Number.isFinite(val)) return;
    const ds = datasets.get(state.activeTab);
    Object.assign(state.symbols[state.activeTab], { slopePct: clamp(val, ds.minSlope, ds.maxSlope), followHistSlope: false });
    persistState(); renderAll();
  });
  offsetSlider.addEventListener('input', e => {
    const ds = state.activeTab === 'COMPARE' ? null : datasets.get(state.activeTab), val = Number(e.target.value);
    if (!ds || !Number.isFinite(val)) return;
    const pct = clamp(Math.round(val * 2) / 2, -40, 60), cfg = state.symbols[state.activeTab];
    freezeHistSlope(state.activeTab);
    if (Math.abs(pct) < 0.05) { cfg.offsetPct = 0; cfg.customAnchor = null; }
    else {
      const bp = cfg.anchorMode === ANCHOR_MODES.fullPivot ? ds.pivots.full : ds.pivots.recent7y;
      cfg.offsetPct = pct;
      cfg.customAnchor = { anchorDate: bp.date, anchorPrice: Number((bp.price * (1 + pct / 100)).toFixed(4)) };
    }
    persistState(); renderAll();
  });

  $('btn-more-settings').addEventListener('click', () => {
    moreSettingsOpen = !moreSettingsOpen;
    $('btn-more-settings').setAttribute('aria-expanded', String(moreSettingsOpen));
    $('channel-more-settings').hidden = !moreSettingsOpen;
  });

  for (const [id, mode] of [['btn-anchor-recent', ANCHOR_MODES.recent7y], ['btn-anchor-full', ANCHOR_MODES.fullPivot]]) {
    $(id).addEventListener('click', () => {
      if (state.activeTab === 'COMPARE') return;
      freezeHistSlope(state.activeTab);
      Object.assign(state.symbols[state.activeTab], { anchorMode: mode, userPreferredAnchor: mode, customAnchor: null, offsetPct: 0 });
      persistState(); renderAll();
    });
  }
  for (const id of ['btn-offset-reset', 'btn-offset-reset-drawer']) {
    $(id).addEventListener('click', () => {
      if (state.activeTab === 'COMPARE') return;
      freezeHistSlope(state.activeTab);
      Object.assign(state.symbols[state.activeTab], { offsetPct: 0, customAnchor: null });
      persistState(); renderAll();
    });
  }
  for (const [id, key, clampView] of [['chk-show-orig-line', 'showOrigLine', false], ['chk-show-pivot', 'showPivot', false], ['chk-show-proj', 'showProjection', true]]) {
    $(id).addEventListener('change', e => {
      state[key] = Boolean(e.target.checked);
      if (clampView) viewRange = constrainChannelView(viewRange, getActiveFullBounds());
      persistState(); renderAll();
    });
  }
  $('btn-zoom-reset')?.addEventListener('click', () => applyViewRange(null));
  for (const [id, key] of [['btn-residual-toggle', 'showResidual'], ['btn-kd-toggle', 'showKD']]) {
    $(id)?.addEventListener('click', () => { state[key] = !state[key]; persistState(); renderAll(); });
  }

  for (const id of ['channel-kd-factor', 'comp-kd-factor']) {
    const input = $(id), errEl = $(id + '-error');
    input?.addEventListener('input', () => {
      try {
        kdOptions = normalizeKDOptions({ ...kdOptions, tierFactor: Number(input.value) });
        syncKDFactorInputs(id); saveChannelKDOptions(kdOptions); rebuildKDSeriesOnly(); renderAll();
      } catch (err) {
        input.setAttribute('aria-invalid', 'true');
        if (errEl) {
          errEl.hidden = false;
          errEl.textContent = bi(`${err.message}。仍沿用当前有效系数 ${kdOptions.tierFactor}。`, `Weighted K Factor must be between 1 and 3. Keeping current factor ${kdOptions.tierFactor}.`);
        }
      }
    });
  }

  $('comp-anchor-select').addEventListener('change', e => {
    const val = e.target.value;
    if (!Object.hasOwn(ANCHOR_MODES, val)) return;
    for (const sym of getAllSymbols()) {
      const cfg = state.symbols[sym] || (state.symbols[sym] = createDefaultSymbolConfig(sym));
      if (cfg.customAnchor !== null || Math.abs(cfg.offsetPct) >= 0.05) continue;
      freezeHistSlope(sym); cfg.anchorMode = val; cfg.userPreferredAnchor = val;
    }
    persistState(); renderAll();
  });

  $('btn-reset-slopes').addEventListener('click', () => {
    const btn = $('btn-reset-slopes');
    if (btn.dataset.confirming !== '1') {
      btn.dataset.confirming = '1'; btn.classList.add('is-confirming');
      btn.textContent = bi('再次点击确认重置', 'Click again to confirm reset');
      clearTimeout(resetConfirmTimer); resetConfirmTimer = setTimeout(clearResetConfirm, 4000);
      return;
    }
    clearResetConfirm();
    for (const sym of getAllSymbols()) state.symbols[sym] = createDefaultSymbolConfig(sym);
    persistState(); renderAll();
  });

  function isInsidePlotX(canvas, clientX) {
    if (!lastGeom) return false;
    const x = clientX - canvas.getBoundingClientRect().left;
    return x >= lastGeom.padLeft && x <= lastGeom.padLeft + lastGeom.plotW;
  }

  function scheduleWheelView(nextView) {
    wheelPendingView = nextView;
    if (typeof requestAnimationFrame !== 'function') { wheelPendingView = null; applyViewRange(nextView); return; }
    if (!wheelRaf) wheelRaf = requestAnimationFrame(() => {
      wheelRaf = 0; const target = wheelPendingView; wheelPendingView = null;
      if (target !== undefined) applyViewRange(target);
    });
  }

  function beginPinchOrTouch(canvas) {
    const pts = [...activeTouches.values()].filter(p => p.canvas === canvas);
    pinchState = null;
    if (panState?.canvas === canvas && panState.isTouch) { panState = null; canvas.classList.remove('is-panning'); }
    const bounds = getActiveFullBounds();
    if (!bounds || !lastGeom) return;
    if (pts.length >= 2) {
      const [a, b] = pts, rect = canvas.getBoundingClientRect();
      pinchState = {
        canvas, baseView: viewRange ? { ...viewRange } : { ...bounds },
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        ratio: clamp(((a.x + b.x) / 2 - rect.left - lastGeom.padLeft) / lastGeom.plotW, 0, 1)
      };
      clearHoverState();
    } else if (pts.length === 1 && viewRange) {
      panState = { canvas, pointerId: pts[0].id, isTouch: true, startX: pts[0].x, startView: { ...viewRange }, moved: false };
    }
  }

  function handleSharedMove(canvas, event) {
    if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      activeTouches.set(event.pointerId, { id: event.pointerId, canvas, x: event.clientX, y: event.clientY });
      if (pinchState?.canvas === canvas) {
        const pts = [...activeTouches.values()].filter(p => p.canvas === canvas);
        if (pts.length >= 2 && lastGeom) {
          const bounds = getActiveFullBounds(), [a, b] = pts, rect = canvas.getBoundingClientRect();
          const ratio = clamp(((a.x + b.x) / 2 - rect.left - lastGeom.padLeft) / lastGeom.plotW, 0, 1);
          const zoomed = zoomChannelView(pinchState.baseView, pinchState.ratio, pinchState.distance / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), bounds);
          applyViewRange(zoomed ? panChannelView(zoomed, pinchState.ratio - ratio, bounds) : null);
          return true;
        }
      }
      if (panState?.canvas === canvas && panState.pointerId === event.pointerId && lastGeom) {
        const dx = event.clientX - panState.startX;
        if (panState.moved || Math.abs(dx) > 4) {
          panState.moved = true; canvas.classList.add('is-panning');
          applyViewRange(panChannelView(panState.startView, -dx / lastGeom.plotW, getActiveFullBounds()));
        }
        return true;
      }
      if (!viewRange) handlePointer(canvas, event.clientX, event.clientY);
      return true;
    }
    if (panState?.canvas === canvas && event.pointerId === panState.pointerId && lastGeom) {
      const dx = event.clientX - panState.startX;
      if (!panState.moved && Math.abs(dx) <= 3) return true;
      panState.moved = true; clearHoverState(); canvas.classList.add('is-panning');
      applyViewRange(panChannelView(panState.startView, -dx / lastGeom.plotW, getActiveFullBounds()));
      return true;
    }
    return false;
  }

  function finishDrag(event = null, { force = false } = {}) {
    if (event?.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      const entry = activeTouches.get(event.pointerId);
      activeTouches.delete(event.pointerId);
      tryRelease(entry?.canvas, event.pointerId);
      beginPinchOrTouch(entry.canvas);
      if (!activeTouches.size && !viewRange) { clearScheduledHover(); clearHoverTimer = setTimeout(clearHover, 1800); }
    } else if (force && activeTouches.size) { activeTouches.clear(); pinchState = null; }

    let endedPan = false, endedPanCanvas = null;
    if (panState && (force || event?.pointerId === undefined || event.pointerId === panState.pointerId)) {
      endedPanCanvas = panState.canvas; const pid = panState.pointerId;
      panState = null; endedPan = true;
      endedPanCanvas?.classList.remove('is-panning');
      tryRelease(endedPanCanvas, pid);
    }

    const canSync = Boolean(!force && event?.type === 'pointerup' && event?.pointerType === 'mouse' && Number.isFinite(event.clientX) && state.activeTab !== 'COMPARE' && lastGeom);
    const endingDrag = dragState && (force || event?.pointerId === undefined || event.pointerId === dragState.pointerId);
    if (!endingDrag) {
      if (endedPan && state.activeTab !== 'COMPARE') {
        const hadHover = Boolean(hoverHandle), hadCross = state.hoverT !== null;
        const outside = !canSync || (endedPanCanvas && !isInsidePlotX(endedPanCanvas, event.clientX));
        if (hadHover) { hoverHandle = null; upperCanvas.classList.remove('is-handle-hover'); }
        if (outside && hadCross) clearHoverState();
        if (hadHover || (outside && hadCross)) renderDualCharts(evaluateSymbol(state.activeTab));
      }
      return;
    }

    const { pointerId, moved: didMove, mode } = dragState;
    const wasHandle = mode === 'left' || mode === 'right', prevHover = hoverHandle;
    dragState = null; hoverHandle = null;
    upperCanvas.classList.remove('is-dragging', 'is-handle-hover');
    tryRelease(upperCanvas, pointerId);

    if (didMove) {
      persistState(); renderAll();
      if (canSync) {
        const model = evaluateSymbol(state.activeTab);
        if (updateHandleHover(event.clientX, event.clientY, model).changed) renderDualCharts(model);
      }
      return;
    }
    if (state.activeTab === 'COMPARE') return;
    const model = evaluateSymbol(state.activeTab);
    const { hit } = canSync ? updateHandleHover(event.clientX, event.clientY, model) : updateHandleHover(NaN, NaN, null);
    let cleared = false;
    if (!hit && state.hoverT !== null) { clearHoverState(); cleared = true; }
    if (wasHandle || prevHover !== hoverHandle || cleared) renderDualCharts(model);
  }

  for (const canvas of chartCanvases) {
    const isUpper = canvas === upperCanvas;
    canvas.addEventListener('wheel', event => {
      if (state.activeTab === 'COMPARE' || !lastGeom || !isInsidePlotX(canvas, event.clientX)) return;
      const bounds = getActiveFullBounds();
      if (!bounds) return;
      event.preventDefault();
      if (dragState || panState || pinchState) return;
      const scale = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? canvas.clientHeight : 1);
      const dx = event.deltaX * scale, dy = event.deltaY * scale;
      const curView = wheelPendingView !== null ? wheelPendingView : viewRange;
      if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        if (curView) scheduleWheelView(panChannelView(curView, (event.shiftKey ? (dy || dx) : dx) / lastGeom.plotW, bounds));
      } else if (dy) {
        const ratio = (event.clientX - canvas.getBoundingClientRect().left - lastGeom.padLeft) / lastGeom.plotW;
        scheduleWheelView(zoomChannelView(curView, ratio, Math.exp(clamp(dy, -500, 500) * 0.002), bounds));
      }
    }, { passive: false });

    canvas.addEventListener('dblclick', event => {
      if (state.activeTab === 'COMPARE' || !isInsidePlotX(canvas, event.clientX)) return;
      event.preventDefault(); cancelPendingWheel(); applyViewRange(null);
    });

    canvas.addEventListener('keydown', event => {
      if (state.activeTab === 'COMPARE') return;
      const bounds = getActiveFullBounds();
      if (!bounds) return;
      const acts = {
        ArrowLeft: () => viewRange && panChannelView(viewRange, -0.2, bounds),
        ArrowRight: () => viewRange && panChannelView(viewRange, 0.2, bounds),
        '+': () => zoomChannelView(viewRange, 0.5, 0.78, bounds), '=': () => zoomChannelView(viewRange, 0.5, 0.78, bounds),
        ArrowUp: () => zoomChannelView(viewRange, 0.5, 0.78, bounds),
        '-': () => viewRange && zoomChannelView(viewRange, 0.5, 1.28, bounds),
        ArrowDown: () => viewRange && zoomChannelView(viewRange, 0.5, 1.28, bounds)
      };
      if (event.key === 'Home' || event.key === '0') { if (viewRange) { event.preventDefault(); applyViewRange(null); } return; }
      const next = acts[event.key]?.();
      if (next !== undefined) { event.preventDefault(); applyViewRange(next); }
    });

    canvas.addEventListener('pointerdown', event => {
      if (state.activeTab === 'COMPARE' || !lastGeom) return;
      if (!isUpper && !isInsidePlotX(canvas, event.clientX)) return;
      if (isUpper) clearScheduledHover();
      if (event.pointerType === 'touch') {
        if ((isUpper && !isInsidePlotX(canvas, event.clientX)) || activeTouches.size >= 2) return;
        activeTouches.set(event.pointerId, { id: event.pointerId, canvas, x: event.clientX, y: event.clientY });
        try { canvas.setPointerCapture?.(event.pointerId); } catch {}
        beginPinchOrTouch(canvas);
        if (activeTouches.size === 1 && !viewRange) handlePointer(canvas, event.clientX, event.clientY);
        return;
      }
      if ((event.pointerType !== 'mouse' && event.pointerType !== 'pen') || event.button !== 0) return;
      if (!isUpper) {
        if (!viewRange) return;
        panState = { canvas, pointerId: event.pointerId, isTouch: false, startX: event.clientX, startView: { ...viewRange }, moved: false };
      } else {
        const model = evaluateSymbol(state.activeTab);
        const hit = model ? hitTestChannelHandle(upperCanvas, lastGeom, event.clientX, event.clientY, model) : null;
        if (!hit) return;
        if (hit === 'left' || hit === 'right') {
          const fixedH = lastGeom.handles?.[hit === 'left' ? 'right' : 'left'], dragH = lastGeom.handles?.[hit];
          if (!fixedH || !dragH) return;
          hoverHandle = hit; upperCanvas.classList.add('is-handle-hover');
          dragState = {
            mode: hit, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
            fixedT: fixedH.t, fixedLnP: fixedH.lnP, dragT: dragH.t, geom: { ...lastGeom },
            lockedYBounds: { lnYMin: lastGeom.lnYMin, lnYMax: lastGeom.lnYMax }, lastSaveAt: 0, moved: false
          };
          renderDualCharts(model, { lockedYBounds: dragState.lockedYBounds });
        } else if (hit === 'body') {
          if (!viewRange) return;
          panState = { canvas: upperCanvas, pointerId: event.pointerId, isTouch: false, startX: event.clientX, startView: { ...viewRange }, moved: false };
        } else {
          const anchorMs = parseIsoDateUtc(model.basePivot.date);
          const anchorT = Number.isFinite(anchorMs) ? (anchorMs - model.dataset.baseMs) / MS_PER_YEAR : model.basePivot.t;
          dragState = {
            mode: viewRange ? 'auto' : 'body', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
            startView: viewRange ? { ...viewRange } : null, startAnchorDate: model.basePivot.date,
            startAnchorPrice: Math.exp(model.lnFit(anchorT)), geom: { ...lastGeom },
            lockedYBounds: { lnYMin: lastGeom.lnYMin, lnYMax: lastGeom.lnYMax }, lastSaveAt: 0, moved: false
          };
        }
      }
      try { canvas.setPointerCapture?.(event.pointerId); } catch {}
    });

    canvas.addEventListener('pointermove', event => {
      if (handleSharedMove(canvas, event)) return;
      if (isUpper && dragState && event.pointerId === dragState.pointerId) {
        const dx = event.clientX - dragState.startX, dy = event.clientY - dragState.startY;
        if (!dragState.moved) {
          if (dragState.mode === 'auto') {
            if (Math.hypot(dx, dy) <= 4) return;
            if (Math.abs(dx) >= Math.abs(dy) && dragState.startView) {
              panState = { canvas: upperCanvas, pointerId: dragState.pointerId, isTouch: false, startX: dragState.startX, startView: dragState.startView, moved: true };
              dragState = null; hoverHandle = null;
              upperCanvas.classList.remove('is-handle-hover'); upperCanvas.classList.add('is-panning');
              applyViewRange(panChannelView(panState.startView, -dx / lastGeom.plotW, getActiveFullBounds()));
              return;
            }
            dragState.mode = 'body';
          } else if (dragState.mode === 'body' ? (Math.abs(dy) <= 4 || Math.abs(dy) < Math.abs(dx)) : Math.abs(dy) <= 3) return;
        }
        dragState.moved = true; clearHoverState(); upperCanvas.classList.add('is-dragging');
        const cfg = state.symbols[state.activeTab], model = evaluateSymbol(state.activeTab);
        if (model) {
          if (dragState.mode === 'left' || dragState.mode === 'right') {
            const { slopePct, offsetPct, customAnchor } = computeEndpointRotate(upperCanvas, dragState.geom, model, dragState, event.clientY, cfg.anchorMode);
            Object.assign(cfg, { slopePct, followHistSlope: false, offsetPct, customAnchor });
          } else {
            freezeHistSlope(state.activeTab);
            const { customAnchor, offsetPct } = computeBodyDragAnchor(dragState.geom, dragState.startY, event.clientY, model, dragState);
            Object.assign(cfg, { customAnchor, offsetPct });
          }
        }
        if (Date.now() - dragState.lastSaveAt >= 120) { dragState.lastSaveAt = Date.now(); persistState(); }
        renderAll({ lockedYBounds: dragState.lockedYBounds });
        return;
      }
      if (isUpper && event.pointerType === 'mouse' && state.activeTab !== 'COMPARE' && lastGeom) {
        const model = evaluateSymbol(state.activeTab);
        if (updateHandleHover(event.clientX, event.clientY, model).changed) {
          if (hoverHandle === 'left' || hoverHandle === 'right') clearHoverState();
          renderDualCharts(model);
        }
        if (hoverHandle === 'left' || hoverHandle === 'right') return;
      }
      handlePointer(canvas, event.clientX, event.clientY);
    });

    for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(evt, finishDrag);
    canvas.addEventListener('mouseleave', () => { if ((!isUpper || !dragState) && !panState) clearHover(); });
  }

  globalThis.addEventListener?.('pointerup', event => finishDrag(event));
  globalThis.addEventListener?.('blur', () => finishDrag(null, { force: true }));
  globalThis.addEventListener?.('pagehide', () => finishDrag(null, { force: true }));
  globalThis.addEventListener?.('storage', event => {
    if (event.key === KD_STORAGE_KEY || event.key === null) {
      kdOptions = loadChannelKDOptions(); syncKDFactorInputs(); rebuildKDSeriesOnly();
      if (event.key === KD_STORAGE_KEY) { renderAll(); return; }
    }
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    const prevWindow = state.windowId;
    const remote = event.key === STORAGE_KEY ? parseChannelState(event.newValue) : createDefaultChannelState();
    for (const k of ['windowId', 'showOrigLine', 'showPivot', 'showProjection', 'showResidual', 'showKD', 'symbols']) state[k] = remote[k];
    if (state.windowId !== prevWindow) { viewRange = null; rebuildDatasets(); }
    else viewRange = constrainChannelView(viewRange, getActiveFullBounds());
    renderAll();
  });

  let resizeTimer = null;
  globalThis.addEventListener?.('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (compareDialog?.open) {
        const models = getAllSymbols().map(evaluateSymbol).filter(Boolean);
        if (models.length) drawValuationThermometer(thermoCanvas, models);
      }
      renderDualCharts(evaluateSymbol(state.activeTab));
    }, 60);
  });

  const deploymentReady = getDeploymentInfo();
  const setCustomBusy = value => {
    customBusy = value;
    for (const n of [$('symbol-submit'), $('custom-symbol')]) if (n) n.disabled = value;
    for (const b of $('custom-symbol-list')?.querySelectorAll('button') || []) b.disabled = value;
  };
  const withCustomBusy = async (waitText, fn) => {
    if (customBusy) return;
    setCustomBusy(true);
    if ($('symbol-message')) $('symbol-message').textContent = waitText;
    try { await fn(); } catch (err) { if ($('symbol-message')) $('symbol-message').textContent = err.message; } finally { setCustomBusy(false); }
  };

  function syncCustomSymbols(list) {
    customSymbols = [...new Set((Array.isArray(list) ? list : []).map(r => String(r || '').trim().toUpperCase()).filter(s => isValidChannelSymbol(s) && !CHANNEL_SYMBOLS.includes(s)))];
    for (const sym of customSymbols) if (!state.symbols[sym]) state.symbols[sym] = createDefaultSymbolConfig(sym);
    for (const opt of Array.from(symbolSelect.options)) if (!CHANNEL_SYMBOLS.includes(opt.value) && !customSymbols.includes(opt.value)) opt.remove();
    for (const sym of customSymbols) if (!Array.from(symbolSelect.options).some(o => o.value === sym)) symbolSelect.add(new Option(sym, sym));

    $('custom-symbol-list')?.replaceChildren(...customSymbols.map(sym => {
      const btn = el('button', { type: 'button', text: bi('删除', 'Remove'), 'aria-label': bi(`删除 ${sym}`, `Remove ${sym}`), disabled: customBusy });
      btn.addEventListener('click', () => removeCustomSymbol(sym));
      return el('li', null, el('strong', { text: sym }), btn);
    }));

    customSymbolsReady = true;
    const requestedInitial = pendingInitialSymbol; pendingInitialSymbol = null;
    if (requestedInitial && getAllSymbols().includes(requestedInitial) && state.activeTab === requestedInitial) symbolSelect.value = state.activeTab;
    else if (!getAllSymbols().includes(state.activeTab)) selectSymbol(CHANNEL_SYMBOLS[0]);
    else symbolSelect.value = state.activeTab;
  }

  const removeCustomSymbol = sym => withCustomBusy(bi(`正在删除 ${sym}…`, `Removing ${sym}…`), async () => {
    const result = await requestCustomSymbols('DELETE', sym, bi('删除失败，请稍后重试', 'Failed to remove ticker. Please try again later.'));
    for (const map of [rawSnapshots, datasets, kdSeriesMap, loadErrors]) map.delete(sym);
    syncCustomSymbols(result.symbols); rebuildDatasets(); renderAll(); void loadHealth();
    if (loadingAll) void loadAllSnapshots({ useCurrentList: true });
    if ($('symbol-message')) $('symbol-message').textContent = bi(`${sym} 已删除`, `${sym} removed`);
  });

  async function loadCustomSymbolsList(loadId) {
    try {
      const res = await fetch('./data/custom-symbols.json', { cache: 'no-store' });
      if (loadId !== snapshotLoadId) return;
      if (res.ok) { const list = await res.json(); if (loadId === snapshotLoadId) syncCustomSymbols(list); }
      else if (res.status === 404) syncCustomSymbols([]);
      else throw Error(bi('无法读取标的列表', 'Unable to load ticker list'));
    } catch {
      if (loadId !== snapshotLoadId) return;
      customSymbolsReady = true; pendingInitialSymbol = null;
      if (!getAllSymbols().includes(state.activeTab)) selectSymbol(CHANNEL_SYMBOLS[0]);
      if ($('symbol-message')) $('symbol-message').textContent = bi('自定义标的列表读取失败，请刷新页面后重试。', 'Failed to load custom ticker list. Please refresh the page.');
    }
  }

  if ($('symbol-dialog')) { enableDialogLightDismiss($('symbol-dialog')); bindDialogExitFallback($('symbol-dialog')); }

  deploymentReady.then(info => {
    const local = info.mode === 'local', title = local ? bi('更新数据', 'Refresh data') : bi('仅本地部署可更新数据', 'Data refresh is only available in local mode');
    if (refreshBtn) { refreshBtn.disabled = !local; refreshBtn.title = title; }
    if (refreshHint) { refreshHint.title = title; refreshHint.tabIndex = local ? -1 : 0; }
    const btnAdd = $('add-symbol');
    if (local && btnAdd) {
      btnAdd.disabled = false;
      $('add-symbol-hint')?.removeAttribute('title'); $('add-symbol-hint')?.removeAttribute('tabindex');
      btnAdd.addEventListener('click', () => $('symbol-dialog')?.showModal?.());
      $('symbol-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const input = $('custom-symbol');
        if (customBusy || !input) return;
        const sym = input.value.trim().toUpperCase();
        input.value = sym;
        if (getAllSymbols().includes(sym)) {
          if ($('symbol-message')) $('symbol-message').textContent = bi(`${sym} 已在标的列表中`, `${sym} is already in the list`);
          return;
        }
        await withCustomBusy(bi(`正在获取 ${sym} 完整历史行情，请稍候…`, `Fetching full history for ${sym}, please wait…`), async () => {
          const result = await requestCustomSymbols('POST', sym, bi('添加失败，请稍后重试', 'Failed to add ticker. Please try again later.'));
          syncCustomSymbols(result.symbols);
          selectSymbol(result.symbol); void loadHealth();
          if (loadingAll) void loadAllSnapshots({ useCurrentList: true });
          else await loadBatch([result.symbol], ++snapshotLoadId);
          input.value = '';
          if ($('symbol-message')) $('symbol-message').textContent = bi(`${result.symbol} 已添加`, `${result.symbol} added`);
        });
      });
    }
    void appUpdates.checkForUpdate(info);
  });

  async function loadHealth() {
    if (!statusEl) return null;
    try {
      await deploymentReady;
      const health = await loadSourceHealth();
      statusEl.textContent = healthSummary(health, Date.now(), { locale: getLocale() });
      return health;
    } catch {
      statusEl.textContent = bi('无法检查数据更新状态，请核对各图的数据日期。', 'Unable to check data freshness status. Please verify chart dates manually.');
      return null;
    }
  }

  refreshBtn?.addEventListener('click', async () => {
    const { mode } = await deploymentReady;
    if (mode !== 'local' || refreshBtn.disabled) return;
    refreshBtn.disabled = true;
    const srSpan = refreshBtn.querySelector('span');
    if (srSpan) srSpan.textContent = bi('检查中…', 'Checking…');
    try {
      if (statusEl) statusEl.textContent = bi('正在同步情绪指数与 ETF 行情…', 'Syncing sentiment index and ETF market data…');
      let refreshError = null, refreshResult = null;
      try { refreshResult = await requestSourceRefresh(); } catch (err) { refreshError = err; } finally { await loadAllSnapshots(); }
      if (refreshError) throw refreshError;
      const health = await loadHealth();
      if (refreshResult?.errors?.length && !health?.funds && statusEl && !bi(false, true)) statusEl.textContent += '\n' + refreshResult.errors.join('；');
    } catch (error) {
      if (statusEl) statusEl.textContent = error.message || bi('检查失败，已保留本地数据。', 'Refresh failed. Local data preserved.');
    } finally {
      refreshBtn.disabled = false;
      if (srSpan) srSpan.textContent = bi('更新数据', 'Refresh data');
    }
  });

  let loadingAll = false;
  async function loadAllSnapshots({ useCurrentList = false } = {}) {
    const loadId = ++snapshotLoadId;
    loadingAll = true;
    try {
      await loadCurrentList(loadId, useCurrentList);
    } finally {
      if (loadId === snapshotLoadId) loadingAll = false;
    }
  }

  async function loadCurrentList(loadId, useCurrentList) {
    const { mode } = await deploymentReady;
    if (loadId !== snapshotLoadId) return;
    if (mode === 'local' && !useCurrentList) {
      await loadCustomSymbolsList(loadId);
      if (loadId !== snapshotLoadId) return;
    } else if (!customSymbolsReady) {
      customSymbolsReady = true; pendingInitialSymbol = null;
      if (!getAllSymbols().includes(state.activeTab)) {
        state.activeTab = CHANNEL_SYMBOLS[0]; symbolSelect.value = state.activeTab; syncQuerySymbol(state.activeTab); persistState();
      }
    }
    await loadBatch(getAllSymbols(), loadId);
    if (loadId !== snapshotLoadId) return;
    lastResumeCheck = Date.now();
    if (openCompareOnReady) { openCompareOnReady = false; openCompareDialog(); }
  }

  async function loadBatch(allSyms, loadId) {
    const results = await Promise.allSettled(allSyms.map(async sym => ({ sym, snapshot: await loadMarketSnapshot(sym) })));
    if (loadId !== snapshotLoadId) return;
    results.forEach((result, idx) => {
      const sym = allSyms[idx];
      if (result.status === 'fulfilled') { rawSnapshots.set(sym, result.value.snapshot); loadErrors.delete(sym); }
      else loadErrors.set(sym, result.reason?.message || bi('读取失败', 'Load failed'));
    });
    rebuildDatasets(); renderAll();
  }

  document.addEventListener?.('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || resumeChecking || !initialSettled) return;
    if (globalThis.navigator?.onLine === false || Date.now() - lastResumeCheck < 60000) return;
    resumeChecking = true; lastResumeCheck = Date.now();
    try { await Promise.all([loadAllSnapshots(), loadHealth(), appUpdates.checkForUpdate()]); } finally { resumeChecking = false; }
  });

  syncKDFactorInputs(); renderAll(); void loadHealth();
  void loadAllSnapshots().finally(() => { initialSettled = true; if (!lastResumeCheck) lastResumeCheck = Date.now(); });
}
