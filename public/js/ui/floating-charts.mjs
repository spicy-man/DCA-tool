import { appEvents, events } from '../services/events.mjs';
import { el } from './format.mjs';
import { bi } from '../i18n/index.mjs';

export function initFloatingCharts() {
  const $ = id => document.getElementById(id);
  const media = matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)');
  const panel = $('floating-charts'), body = $('floating-charts-body'), header = $('floating-charts-header');
  const title = $('floating-charts-title'), ticker = $('floating-charts-symbol');
  const wraps = ['price-wrap', 'chart-wrap'].map($);
  const anchors = wraps.map(wrap => {
    const a = el('div', { class: 'floating-chart-anchor', hidden: true, text: bi('图表已移至右下角小窗，返回主图后恢复显示。', 'Charts moved to the floating window; return to main chart to restore.') });
    wrap.before(a);
    return a;
  });
  let floating = false, dismissed = false, scheduled = false, drag = null, position = null;
  const moved = wraps.map(() => false);
  const clamp = (v, min, max) => Math.max(min, Math.min(v, Math.max(min, max)));
  const isHidden = w => {
    const c = w.closest?.('#sentiment-chart-collapse');
    return w.hidden || Boolean(c?.hidden || c?.hasAttribute?.('data-closing')) || Boolean(w.classList?.contains?.('is-concealed'));
  };

  function place(left, top) {
    const r = panel.getBoundingClientRect();
    position = { left: clamp(left, 12, innerWidth - r.width - 12), top: clamp(top, 12, innerHeight - r.height - 12) };
    Object.assign(panel.style, { left: position.left + 'px', top: position.top + 'px', right: 'auto', bottom: 'auto' });
  }
  function restore() {
    if (!floating) return;
    floating = false; drag = null; panel.hidden = true;
    for (const id of ['price-tooltip', 'tooltip']) $(id).hidden = true;
    wraps.forEach((w, i) => { if (moved[i]) { anchors[i].after(w); anchors[i].hidden = true; moved[i] = false; } });
  }
  function show(visible) {
    if (floating && wraps.every((_, i) => moved[i] === visible[i])) return;
    for (const id of ['price-tooltip', 'tooltip']) $(id).hidden = true;
    const entering = wraps.map((_, i) => visible[i] && !moved[i]);
    wraps.forEach((w, i) => {
      if (entering[i]) {
        const s = getComputedStyle(w);
        Object.assign(anchors[i].style, { height: w.getBoundingClientRect().height + 'px', marginTop: s.marginTop, marginBottom: s.marginBottom });
        anchors[i].hidden = false; moved[i] = true;
      } else if (!visible[i] && moved[i]) { anchors[i].after(w); anchors[i].hidden = true; moved[i] = false; }
    });
    if (entering[0]) wraps.forEach((w, i) => { if (moved[i]) body.append(w); });
    else if (entering[1]) body.append(wraps[1]);
    floating = true; panel.hidden = false;
    if (position) place(position.left, position.top);
  }
  function sync() {
    const passed = (moved[0] ? anchors[0] : wraps[0]).getBoundingClientRect().bottom <= 0;
    if (!passed) dismissed = false;
    const visible = wraps.map(w => !isHidden(w));
    if (!media.matches || !passed || dismissed || visible.every(v => !v)) restore(); else show(visible);
    if (floating && position) place(position.left, position.top);
    ticker.value = $('symbol').value;
    title.textContent = $('frequency').selectedOptions[0].textContent;
  }
  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(() => { scheduled = false; sync(); }); } };
  const dismiss = () => { dismissed = true; restore(); };

  $('floating-charts-close').addEventListener('click', dismiss);
  $('floating-charts-return').addEventListener('click', () => {
    dismiss();
    document.querySelector('.price-card').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
  ticker.addEventListener('change', () => {
    const src = $('symbol'); src.value = ticker.value; src.dispatchEvent(new Event('change', { bubbles: true })); schedule();
  });
  header.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, select, option')) return;
    const r = panel.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, id: e.pointerId };
    header.setPointerCapture(e.pointerId); e.preventDefault();
  });
  header.addEventListener('pointermove', e => { if (drag?.id === e.pointerId) place(drag.left + e.clientX - drag.x, drag.top + e.clientY - drag.y); });
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) header.addEventListener(t, () => { drag = null; });
  panel.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.target !== ticker) dismiss();
    if (e.target !== title || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const r = panel.getBoundingClientRect(), step = e.shiftKey ? 40 : 10;
    place(r.left + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0), r.top + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0));
    e.preventDefault();
  });
  for (const id of ['symbol', 'frequency']) $(id).addEventListener('change', schedule);
  appEvents.addEventListener(events.chartVisibility, schedule);
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', schedule, { passive: true });
  media.addEventListener('change', schedule);
  sync();
}
