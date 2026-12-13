import { getDeploymentInfo, loadMarketSnapshot, loadSourceHealth, requestSourceRefresh } from '../../services/data-client.mjs';
import { createAppUpdateWatcher } from '../../ui/app-update.mjs';
import { healthSummary } from '../../domain/data-health.mjs';
import { bindDialogCommands, bindDialogExitFallback, closeDialog, enableDialogLightDismiss } from '../../ui/dialog-utils.mjs';
import { el } from '../../ui/format.mjs';
import { createSymbolDialog } from '../../ui/symbol-dialog.mjs';
import {
  ANCHOR_MODES, CHANNEL_SYMBOLS, MS_PER_YEAR, SAMPLE_WINDOWS,
  buildChannelDataset, buildChannelKDSeries, buildChannelKDTiers, classifyChannelKD, classifyChannelZ,
  constrainChannelView, evaluateChannelModel, formatIsoDateUtc, getFullChannelViewBounds,
  interpolateLnPrice, isValidChannelSymbol
} from '../../domain/log-channel.mjs';
import { kdMultiple, normalizeKDOptions } from '../../domain/kd-strategy.mjs';
import {
  drawLogChannelKD, drawLogChannelLower, drawLogChannelUpper, drawValuationThermometer
} from './charts.mjs';
import { createChannelInteraction } from './interaction.mjs';
import {
  KD_STORAGE_KEY, STORAGE_KEY, VALID_TABS, createDefaultChannelState, createDefaultSymbolConfig,
  loadChannelKDOptions, loadChannelState, parseChannelState, probeChannelStorage, saveChannelKDOptions, saveChannelState
} from './storage.mjs';
import { applyStaticI18n, bi, getLocale, isEn } from '../../i18n/index.mjs';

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

  const rawSnapshots = new Map(), datasets = new Map(), kdSeriesMap = new Map(), loadErrors = new Map();
  let customSymbols = [], customSymbolsReady = false;
  let pendingInitialSymbol = !CHANNEL_SYMBOLS.includes(state.activeTab) && isValidChannelSymbol(state.activeTab) ? state.activeTab : null;
  const getAllSymbols = () => [...CHANNEL_SYMBOLS, ...customSymbols];
  let kdOptions = loadChannelKDOptions(), hoverDate = null, viewRange = null, lastGeom = null;
  let lastResumeCheck = 0, resumeChecking = false, initialSettled = false;
  let moreSettingsOpen = false, resetConfirmTimer = null, snapshotLoadId = 0;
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

  const clearHoverState = () => { state.hoverT = null; hoverDate = null; if (tooltipEl) tooltipEl.hidden = true; };

  function resetInteractionState() {
    lastGeom = viewRange = null;
    interaction?.reset();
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
    interaction.clearHoverHandle();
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
    const { activeHandle, pinnedHandle } = interaction.getHandleState();
    lastGeom = drawLogChannelUpper(upperCanvas, model, {
      showOrigLine: state.showOrigLine, showPivot: state.showPivot, showProjection: state.showProjection,
      viewRange, hoverT: state.hoverT, lockedYBounds,
      activeHandle, pinnedHandle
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

  const interaction = createChannelInteraction({
    upperCanvas,
    chartCanvases,
    isCompareActive: () => state.activeTab === 'COMPARE',
    getActiveModel: () => evaluateSymbol(state.activeTab),
    getActiveConfig: () => state.symbols[state.activeTab],
    getActiveFullBounds,
    getViewRange: () => viewRange,
    getLastGeom: () => lastGeom,
    getShowProjection: () => state.showProjection,
    getHoverT: () => state.hoverT,
    setHover: (targetT, dateStr) => { state.hoverT = targetT; hoverDate = dateStr; },
    clearHoverState,
    onViewChange: applyViewRange,
    onTooltip: renderTooltip,
    onRedrawDual: renderDualCharts,
    onFreezeHistSlope: () => freezeHistSlope(state.activeTab),
    onPersist: persistState,
    onRenderAll: renderAll
  });

  symbolSelect.addEventListener('change', e => selectSymbol(e.target.value));
  $('btn-compare-open')?.addEventListener('click', openCompareDialog);
  if (compareDialog) { enableDialogLightDismiss(compareDialog); bindDialogExitFallback(compareDialog); }
  bindDialogCommands(document);

  const setWindow = id => {
    if (!Object.hasOwn(SAMPLE_WINDOWS, id) || state.windowId === id) return;
    state.windowId = id; interaction.cancelPendingWheel(); viewRange = null; persistState(); rebuildDatasets(); renderAll();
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
  const symbolDialog = createSymbolDialog({
    select: symbolSelect,
    builtinSymbols: CHANNEL_SYMBOLS,
    normalizeSymbols: list => [...new Set((Array.isArray(list) ? list : [])
      .map(r => String(r || '').trim().toUpperCase())
      .filter(s => isValidChannelSymbol(s) && !CHANNEL_SYMBOLS.includes(s)))],
    isDuplicate: sym => getAllSymbols().includes(sym),
    onSync(symbols) {
      customSymbols = symbols;
      for (const sym of customSymbols) if (!state.symbols[sym]) state.symbols[sym] = createDefaultSymbolConfig(sym);
      customSymbolsReady = true;
      const requestedInitial = pendingInitialSymbol; pendingInitialSymbol = null;
      if (requestedInitial && getAllSymbols().includes(requestedInitial) && state.activeTab === requestedInitial) symbolSelect.value = state.activeTab;
      else if (!getAllSymbols().includes(state.activeTab)) selectSymbol(CHANNEL_SYMBOLS[0]);
      else symbolSelect.value = state.activeTab;
    },
    onRemoved(sym, result, sync) {
      for (const map of [rawSnapshots, datasets, kdSeriesMap, loadErrors]) map.delete(sym);
      sync(result.symbols); rebuildDatasets(); renderAll(); void loadHealth();
      if (loadingAll) void loadAllSnapshots({ useCurrentList: true });
    },
    async onAdded(result, sync) {
      sync(result.symbols);
      selectSymbol(result.symbol); void loadHealth();
      if (loadingAll) void loadAllSnapshots({ useCurrentList: true });
      else await loadBatch([result.symbol], ++snapshotLoadId);
    }
  });
  symbolDialog.bindDialog();

  async function loadCustomSymbolsList(loadId) {
    try {
      const res = await fetch('./data/custom-symbols.json', { cache: 'no-store' });
      if (loadId !== snapshotLoadId) return;
      if (res.ok) { const list = await res.json(); if (loadId === snapshotLoadId) symbolDialog.sync(list); }
      else if (res.status === 404) symbolDialog.sync([]);
      else throw Error(bi('无法读取标的列表', 'Unable to load ticker list'));
    } catch {
      if (loadId !== snapshotLoadId) return;
      customSymbolsReady = true; pendingInitialSymbol = null;
      if (!getAllSymbols().includes(state.activeTab)) selectSymbol(CHANNEL_SYMBOLS[0]);
      symbolDialog.setMessage(bi('自定义标的列表读取失败，请刷新页面后重试。', 'Failed to load custom ticker list. Please refresh the page.'));
    }
  }

  deploymentReady.then(info => {
    const local = info.mode === 'local', title = local ? bi('更新数据', 'Refresh data') : bi('仅本地部署可更新数据', 'Data refresh is only available in local mode');
    if (refreshBtn) { refreshBtn.disabled = !local; refreshBtn.title = title; }
    if (refreshHint) { refreshHint.title = title; refreshHint.tabIndex = local ? -1 : 0; }
    if (local) symbolDialog.enableLocal();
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
      if (refreshResult?.errors?.length && !health?.funds && statusEl && !isEn()) statusEl.textContent += '\n' + refreshResult.errors.join('；');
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
