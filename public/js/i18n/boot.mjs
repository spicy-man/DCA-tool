(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const norm = v => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return s === 'en' || s.startsWith('en-') ? 'en' : s === 'zh' || s.startsWith('zh-') ? 'zh' : null;
  };
  let locale = null;
  try { locale = norm(new URLSearchParams(window.location.search).get('lang')); } catch {}
  if (!locale) try { locale = norm(localStorage.getItem('dca.locale.v1')); } catch {}
  if (!locale && typeof navigator !== 'undefined') {
    const p = Array.isArray(navigator.languages) && navigator.languages.length ? navigator.languages[0] : navigator.language;
    if (typeof p === 'string' && p.trim()) locale = /^zh(?:-|$)/i.test(p.trim()) ? 'zh' : 'en';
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
