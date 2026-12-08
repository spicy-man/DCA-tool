let reset = () => {};
export const resetPlanEstimateHelp = () => reset();

export function initPlanEstimateHelp() {
  const help = document.getElementById('next-plan-help'), button = document.getElementById('next-plan-help-trigger'), note = document.getElementById('next-plan-estimate-note');
  let hovered = false, focused = false, pinned = false, dismissed = false;

  function position() {
    const rect = button.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
    const margin = 12, gap = 8, rightLeft = rect.right + gap, rightSpace = vw - rightLeft - margin;
    const clampTop = t => Math.max(gap, Math.min(t, vh - note.offsetHeight - gap)) + 'px';
    if (rightSpace >= 200) {
      note.style.left = rightLeft + 'px'; note.style.maxWidth = rightSpace + 'px';
      note.style.top = clampTop(rect.top + rect.height / 2 - note.offsetHeight / 2);
      return;
    }
    const maxW = Math.max(0, vw - margin * 2);
    note.style.maxWidth = maxW + 'px';
    note.style.left = Math.max(margin, Math.min(rect.left, vw - Math.min(note.offsetWidth, maxW) - margin)) + 'px';
    const below = rect.bottom + gap, above = rect.top - note.offsetHeight - gap;
    note.style.top = below + note.offsetHeight <= vh - gap || above < gap ? clampTop(below) : above + 'px';
  }

  function update() {
    const visible = !help.hidden && !dismissed && (hovered || focused || pinned);
    note.hidden = !visible;
    button.setAttribute('aria-expanded', String(visible));
    if (visible) position();
  }

  reset = () => { hovered = focused = pinned = false; dismissed = true; update(); };
  help.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') { hovered = true; dismissed = false; update(); } });
  help.addEventListener('pointerleave', () => { hovered = false; update(); });
  button.addEventListener('focus', () => { focused = button.matches(':focus-visible'); dismissed = false; update(); });
  button.addEventListener('blur', () => { focused = pinned = false; update(); });
  button.addEventListener('click', () => { pinned = !pinned; dismissed = !pinned; update(); });
  document.addEventListener('pointerdown', e => { if (!help.contains(e.target)) reset(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') reset(); });
  window.addEventListener('resize', () => { if (!note.hidden) position(); });
  window.addEventListener('scroll', () => { if (!note.hidden) position(); }, true);
}
