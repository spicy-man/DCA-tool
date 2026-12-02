import { EN_MESSAGES } from './messages-en.mjs';

export const LOCALE_STORAGE_KEY = 'dca.locale.v1';

const STRATEGY_NAMES = {
  zh: {
    regular: '普通定投',
    pyramid: '月跌幅金字塔',
    combined: '月跌幅金字塔＋恐慌加投',
    pyramidFear: '月跌幅金字塔＋恐慌加投',
    kd: '加权K定投',
    kdFear: '加权K定投＋恐慌加投'
  },
  en: {
    regular: 'Regular DCA',
    pyramid: 'Dip Pyramid DCA',
    combined: 'Dip Pyramid + Fear',
    pyramidFear: 'Dip Pyramid + Fear',
    kd: 'Weighted K DCA',
    kdFear: 'Weighted K + Fear'
  }
};

let overrideLocale = null;

export function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const lower = value.trim().toLowerCase();
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh' || lower.startsWith('zh-')) return 'zh';
  return null;
}

export function detectLocale({ search, storage, languages, language } = {}) {
  const rawSearch = search !== undefined
    ? search
    : (typeof globalThis.location !== 'undefined' ? globalThis.location.search : '');
  if (rawSearch) {
    try {
      const fromUrl = normalizeLocale(new URLSearchParams(rawSearch).get('lang'));
      if (fromUrl) return fromUrl;
    } catch {}
  }

  let stored = storage;
  if (stored === undefined) {
    try {
      stored = globalThis.localStorage?.getItem(LOCALE_STORAGE_KEY);
    } catch {
      stored = null;
    }
  }
  const fromStorage = normalizeLocale(stored);
  if (fromStorage) return fromStorage;

  const navLanguages = languages !== undefined
    ? languages
    : (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.languages : null);
  const navLanguage = language !== undefined
    ? language
    : (typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.language : '');

  const primary = Array.isArray(navLanguages) && navLanguages.length
    ? navLanguages.find(item => typeof item === 'string' && item.trim())
    : navLanguage;

  if (typeof primary === 'string' && primary.trim()) {
    return /^zh(?:-|$)/i.test(primary.trim()) ? 'zh' : 'en';
  }
  return 'zh';
}

export function getLocale() {
  if (overrideLocale) return overrideLocale;
  const fromDoc = typeof globalThis.document !== 'undefined'
    ? normalizeLocale(globalThis.document.documentElement?.dataset?.locale)
    : null;
  if (fromDoc) return fromDoc;
  return detectLocale();
}

export function setLocale(locale) {
  overrideLocale = normalizeLocale(locale);
  if (typeof globalThis.document !== 'undefined' && globalThis.document.documentElement) {
    const resolved = getLocale();
    globalThis.document.documentElement.lang = resolved === 'en' ? 'en' : 'zh-CN';
    globalThis.document.documentElement.dataset.locale = resolved;
  }
  return getLocale();
}

export function isEn() {
  return getLocale() === 'en';
}

export function t(key, vars = {}) {
  const template = Object.hasOwn(EN_MESSAGES, key) ? EN_MESSAGES[key] : key;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => (
    Object.hasOwn(vars, name) ? String(vars[name]) : ''
  ));
}

export function strategyName(id, zhFallback = '') {
  const table = isEn() ? STRATEGY_NAMES.en : STRATEGY_NAMES.zh;
  return table[id] || zhFallback || id;
}

export function explicitUrlLocale() {
  if (typeof globalThis.location === 'undefined') return null;
  try {
    return normalizeLocale(new URLSearchParams(globalThis.location.search).get('lang'));
  } catch {
    return null;
  }
}

export function localizeUrl(href) {
  const explicit = explicitUrlLocale();
  if (!explicit || typeof href !== 'string' || typeof globalThis.location === 'undefined') return href;
  try {
    const url = new URL(href, globalThis.location.href);
    if (url.origin !== globalThis.location.origin) return href;
    url.searchParams.set('lang', explicit);
    const base = new URL('./', globalThis.location.href);
    const relative = url.pathname.startsWith(base.pathname)
      ? './' + url.pathname.slice(base.pathname.length)
      : url.pathname;
    return relative + url.search + url.hash;
  } catch {
    return href;
  }
}

function updateToggleButton(btn, locale) {
  if (!btn) return;
  if (locale === 'en') {
    btn.textContent = '中文';
    btn.setAttribute('lang', 'zh-CN');
    btn.setAttribute('aria-label', '切换到中文');
    btn.setAttribute('title', '切换到中文');
  } else {
    btn.textContent = 'EN';
    btn.setAttribute('lang', 'en');
    btn.setAttribute('aria-label', 'Switch to English');
    btn.setAttribute('title', 'Switch to English');
  }
  if (!btn.dataset?.i18nBound) {
    if (btn.dataset) btn.dataset.i18nBound = '1';
    btn.addEventListener('click', () => {
      const next = getLocale() === 'en' ? 'zh' : 'en';
      try {
        globalThis.localStorage?.setItem(LOCALE_STORAGE_KEY, next);
      } catch {}
      try {
        if (typeof globalThis.location !== 'undefined' && typeof globalThis.history?.replaceState === 'function') {
          const url = new URL(globalThis.location.href);
          if (url.searchParams.has('lang')) {
            url.searchParams.delete('lang');
            globalThis.history.replaceState(null, '', url.pathname + url.search + url.hash);
          }
        }
      } catch {}
      if (typeof globalThis.location?.reload === 'function') {
        globalThis.location.reload();
      } else {
        setLocale(next);
      }
    });
  }
}

export function applyStaticI18n(root = typeof globalThis.document !== 'undefined' ? globalThis.document : null) {
  if (!root) return getLocale();
  const locale = getLocale();
  const docEl = root.documentElement;
  if (docEl) {
    docEl.lang = locale === 'en' ? 'en' : 'zh-CN';
    if (docEl.dataset) docEl.dataset.locale = locale;
  }

  if (locale === 'en') {
    const titleKey = docEl?.dataset?.i18nTitle || root.body?.dataset?.i18nTitle;
    if (titleKey && Object.hasOwn(EN_MESSAGES, titleKey)) {
      root.title = t(titleKey);
    }
    const descKey = docEl?.dataset?.i18nDescription || root.body?.dataset?.i18nDescription;
    if (descKey && Object.hasOwn(EN_MESSAGES, descKey) && typeof root.querySelector === 'function') {
      const descMeta = root.querySelector('meta[name="description"]');
      if (descMeta) descMeta.setAttribute('content', t(descKey));
      const appTitleMeta = root.querySelector('meta[name="apple-mobile-web-app-title"]');
      if (appTitleMeta) appTitleMeta.setAttribute('content', t('app.name'));
    }
    if (typeof root.querySelector === 'function') {
      const badge = root.querySelector('.version-badge');
      const verMeta = root.querySelector('meta[name="app-version"]');
      const version = verMeta?.getAttribute('content');
      if (badge && version) badge.setAttribute('aria-label', 'Version ' + version);
    }
    if (typeof root.querySelectorAll === 'function') {
      for (const el of root.querySelectorAll('[data-i18n]')) {
        const key = el.dataset?.i18n;
        if (key && Object.hasOwn(EN_MESSAGES, key)) {
          el.textContent = t(key);
        }
      }
      for (const el of root.querySelectorAll('[data-i18n-attr]')) {
        const spec = el.dataset?.i18nAttr || '';
        for (const pair of spec.split(',')) {
          const idx = pair.indexOf(':');
          if (idx <= 0) continue;
          const attr = pair.slice(0, idx).trim();
          const key = pair.slice(idx + 1).trim();
          if (attr && key && Object.hasOwn(EN_MESSAGES, key)) {
            el.setAttribute(attr, t(key));
          }
        }
      }
    }
  }

  if (typeof root.querySelectorAll === 'function') {
    for (const link of root.querySelectorAll('a.brand, a.channel-nav-link, a.channel-back, footer a[href^="./"]')) {
      const href = link.getAttribute('href');
      if (href) link.setAttribute('href', localizeUrl(href));
    }
  }

  const toggle = typeof root.getElementById === 'function' ? root.getElementById('lang-toggle') : null;
  updateToggleButton(toggle, locale);

  if (docEl?.classList) {
    docEl.classList.remove('i18n-loading');
  }
  return locale;
}
