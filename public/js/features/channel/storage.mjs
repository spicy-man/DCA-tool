import {
  ANCHOR_MODES,
  CHANNEL_SYMBOLS,
  SAMPLE_WINDOWS,
  getChannelAssetMeta,
  isValidChannelSymbol,
  normalizeCustomAnchor
} from '../../domain/log-channel.mjs';
import { KD_DEFAULTS, normalizeKDOptions } from '../../domain/kd-strategy.mjs';

export const STORAGE_KEY = 'seeker.logChannel.v3';
export const LEGACY_KEYS = ['seeker.logChannel.v2', 'seeker.logChannel.v1'];
export const SCHEMA_VERSION = 4;
export const KD_STORAGE_KEY = 'seeker.kd.v1';
export const KD_STORAGE_VERSION = 2;
export const VALID_TABS = new Set([...CHANNEL_SYMBOLS, 'COMPARE']);

const BOOL_FLAGS = ['showOrigLine', 'showPivot', 'showProjection', 'showResidual', 'showKD'];
const roundClamp = (val, min, max) => (typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.round(val * 10) / 10)) : null);
// The upper bound depends on the loaded history. Apply it when evaluating the model.
const storedSlope = value => roundClamp(value, -50, Number.MAX_VALUE);
const validAnchor = (val, fallback) => (Object.hasOwn(ANCHOR_MODES, val) ? val : fallback);
const validTab = (tab, syms) => typeof tab === 'string' && (VALID_TABS.has(tab) || (isValidChannelSymbol(tab) && syms && Object.hasOwn(syms, tab)));

function getDefaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function collectSymbolKeys(symbolsObj) {
  const keys = new Set(CHANNEL_SYMBOLS);
  if (symbolsObj && typeof symbolsObj === 'object') {
    for (const k of Object.keys(symbolsObj)) if (isValidChannelSymbol(k)) keys.add(k);
  }
  return keys;
}

function sanitizeSymbolConfig(sym, raw, fallback) {
  const base = fallback || createDefaultSymbolConfig(sym);
  if (!raw || typeof raw !== 'object') return base;
  const anchorMode = validAnchor(raw.anchorMode, base.anchorMode);
  return {
    slopePct: storedSlope(raw.slopePct) ?? base.slopePct,
    followHistSlope: Boolean(raw.followHistSlope),
    anchorMode,
    userPreferredAnchor: validAnchor(raw.userPreferredAnchor, anchorMode),
    offsetPct: roundClamp(raw.offsetPct, -40, 60) ?? base.offsetPct,
    customAnchor: normalizeCustomAnchor(raw.customAnchor)
  };
}

export function createDefaultSymbolConfig(sym) {
  return {
    slopePct: getChannelAssetMeta(sym).defaultSlope,
    followHistSlope: true,
    anchorMode: ANCHOR_MODES.fullPivot,
    userPreferredAnchor: ANCHOR_MODES.recent7y,
    offsetPct: 0,
    customAnchor: null
  };
}

export function createDefaultChannelState() {
  const symbols = {};
  for (const sym of CHANNEL_SYMBOLS) symbols[sym] = createDefaultSymbolConfig(sym);
  return {
    activeTab: 'SPY', windowId: '15y',
    showOrigLine: false, showPivot: false, showProjection: true, showResidual: true, showKD: true,
    hoverT: null, symbols
  };
}

function cloneChannelState(state) {
  const symbols = {};
  for (const sym of collectSymbolKeys(state.symbols)) {
    const src = state.symbols?.[sym] || createDefaultSymbolConfig(sym);
    symbols[sym] = { ...src, customAnchor: src.customAnchor ? { ...src.customAnchor } : null };
  }
  return { ...state, symbols };
}

export function parseChannelState(rawJson, defaults = createDefaultChannelState()) {
  const next = cloneChannelState(defaults);
  if (typeof rawJson !== 'string' || !rawJson) return next;
  let parsed;
  try { parsed = JSON.parse(rawJson); } catch { return next; }
  if (!parsed || typeof parsed !== 'object') return next;

  if (validTab(parsed.activeTab, parsed.symbols)) next.activeTab = parsed.activeTab;
  if (Object.hasOwn(SAMPLE_WINDOWS, parsed.windowId)) next.windowId = parsed.windowId;
  for (const k of BOOL_FLAGS) if (typeof parsed[k] === 'boolean') next[k] = parsed[k];

  if (parsed.symbols && typeof parsed.symbols === 'object') {
    for (const sym of collectSymbolKeys(parsed.symbols)) {
      if (!Object.hasOwn(parsed.symbols, sym)) continue;
      const base = next.symbols[sym] || createDefaultSymbolConfig(sym);
      next.symbols[sym] = sanitizeSymbolConfig(sym, parsed.symbols[sym], base);
    }
    return next;
  }

  // Legacy flat schema (v1 / v2 / v3) migration
  const legacyAnchor = validAnchor(parsed.anchorMode, ANCHOR_MODES.recent7y);
  const legacyPreferred = validAnchor(parsed.userPreferredAnchor, legacyAnchor);
  for (const sym of CHANNEL_SYMBOLS) {
    const cfg = next.symbols[sym];
    cfg.followHistSlope = false;
    cfg.anchorMode = legacyAnchor;
    cfg.userPreferredAnchor = legacyPreferred;
    const slope = storedSlope(parsed.slopes?.[sym]);
    if (slope !== null) cfg.slopePct = slope;
    const offset = roundClamp(parsed.offsets?.[sym], -40, 60);
    if (offset !== null) cfg.offsetPct = offset;
  }
  return next;
}

export function probeChannelStorage(storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function' || typeof storage.removeItem !== 'function') return false;
  try {
    storage.setItem('seeker.logChannel.__probe__', '1');
    storage.removeItem('seeker.logChannel.__probe__');
    return true;
  } catch { return false; }
}

export function loadChannelState(storage = getDefaultStorage()) {
  const defaults = createDefaultChannelState();
  if (!storage || typeof storage.getItem !== 'function') return { state: defaults, loadedFromKey: null, storageReadable: false };
  try {
    for (const key of [STORAGE_KEY, ...LEGACY_KEYS]) {
      const raw = storage.getItem(key);
      if (typeof raw === 'string' && raw.trim()) {
        return { state: parseChannelState(raw, defaults), loadedFromKey: key, storageReadable: true };
      }
    }
    return { state: defaults, loadedFromKey: null, storageReadable: true };
  } catch {
    return { state: defaults, loadedFromKey: null, storageReadable: false };
  }
}

export function saveChannelState(state, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function' || typeof storage.getItem !== 'function') {
    return { ok: false, error: 'storage unavailable' };
  }
  try {
    const savedAt = Date.now(), symbols = {};
    for (const sym of collectSymbolKeys(state.symbols)) {
      const raw = state.symbols && Object.hasOwn(state.symbols, sym) ? state.symbols[sym] : null;
      symbols[sym] = sanitizeSymbolConfig(sym, raw, createDefaultSymbolConfig(sym));
    }
    const payload = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      updatedAt: savedAt,
      activeTab: validTab(state.activeTab, symbols) ? state.activeTab : 'SPY',
      windowId: Object.hasOwn(SAMPLE_WINDOWS, state.windowId) ? state.windowId : '15y',
      showOrigLine: Boolean(state.showOrigLine),
      showPivot: Boolean(state.showPivot),
      showProjection: Boolean(state.showProjection),
      showResidual: Boolean(state.showResidual),
      showKD: state.showKD !== false,
      symbols
    });
    storage.setItem(STORAGE_KEY, payload);
    return storage.getItem(STORAGE_KEY) === payload
      ? { ok: true, savedAt }
      : { ok: false, error: 'write verification failed' };
  } catch (err) {
    return { ok: false, error: err?.message || 'storage write failed' };
  }
}

export function parseChannelKDOptions(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson) return { ...KD_DEFAULTS };
  try {
    const saved = JSON.parse(rawJson);
    if (!saved || typeof saved !== 'object') return { ...KD_DEFAULTS };
    const { version, ...stored } = saved;
    const prev = normalizeKDOptions({ tierFactor: 2, ...stored });
    const formerDefaults = version === undefined && prev.monthWeight === 40 && prev.quarterWeight === 60
      && prev.period === 9 && prev.signal === 3 && prev.tierFactor === 2;
    return formerDefaults ? { ...KD_DEFAULTS } : { ...KD_DEFAULTS, tierFactor: prev.tierFactor };
  } catch { return { ...KD_DEFAULTS }; }
}

export function loadChannelKDOptions(storage = getDefaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return { ...KD_DEFAULTS };
  try { return parseChannelKDOptions(storage.getItem(KD_STORAGE_KEY)); } catch { return { ...KD_DEFAULTS }; }
}

export function saveChannelKDOptions(kdOptions, storage = getDefaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    const { tierFactor } = normalizeKDOptions(kdOptions);
    storage.setItem(KD_STORAGE_KEY, JSON.stringify({ ...KD_DEFAULTS, tierFactor, version: KD_STORAGE_VERSION }));
    return true;
  } catch { return false; }
}
