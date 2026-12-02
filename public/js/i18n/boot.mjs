(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  function normalize(value) {
    if (typeof value !== 'string') return null;
    const lower = value.trim().toLowerCase();
    if (lower === 'en' || lower.startsWith('en-')) return 'en';
    if (lower === 'zh' || lower.startsWith('zh-')) return 'zh';
    return null;
  }

  let locale = null;
  try {
    const param = new URLSearchParams(window.location.search).get('lang');
    locale = normalize(param);
  } catch {}

  if (!locale) {
    try {
      locale = normalize(localStorage.getItem('dca.locale.v1'));
    } catch {}
  }

  if (!locale && typeof navigator !== 'undefined') {
    const preferred = Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages[0]
      : navigator.language;
    if (typeof preferred === 'string' && preferred.trim()) {
      locale = /^zh(?:-|$)/i.test(preferred.trim()) ? 'zh' : 'en';
    }
  }

  locale = locale || 'zh';
  const root = document.documentElement;
  root.lang = locale === 'en' ? 'en' : 'zh-CN';
  root.dataset.locale = locale;

  if (locale === 'en') {
    root.classList.add('i18n-loading');
    window.setTimeout(() => root.classList.remove('i18n-loading'), 800);
  }
})();
