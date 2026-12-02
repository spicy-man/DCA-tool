let reset = () => {};

export function resetPlanEstimateHelp() { reset(); }

export function initPlanEstimateHelp() {
  const help = document.getElementById('next-plan-help');
  const button = document.getElementById('next-plan-help-trigger');
  const note = document.getElementById('next-plan-estimate-note');
  let hovered = false;
  let focused = false;
  let pinned = false;
  let dismissed = false;

  function position() {
    const rect = button.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const margin = 12;
    const gap = 8;
    const rightLeft = rect.right + gap;
    const rightSpace = viewportWidth - rightLeft - margin;

    if (rightSpace >= 200) {
      note.style.left = rightLeft + 'px';
      note.style.maxWidth = rightSpace + 'px';
      note.style.top = Math.max(gap, Math.min(rect.top + rect.height / 2 - note.offsetHeight / 2, viewportHeight - note.offsetHeight - gap)) + 'px';
      return;
    }

    const maxWidth = Math.max(0, viewportWidth - margin * 2);
    note.style.maxWidth = maxWidth + 'px';
    const noteWidth = Math.min(note.offsetWidth, maxWidth);
    const left = Math.max(margin, Math.min(rect.left, viewportWidth - noteWidth - margin));
    note.style.left = left + 'px';

    const belowTop = rect.bottom + gap;
    const aboveTop = rect.top - note.offsetHeight - gap;
    const top = belowTop + note.offsetHeight <= viewportHeight - gap || aboveTop < gap
      ? Math.max(gap, Math.min(belowTop, viewportHeight - note.offsetHeight - gap))
      : aboveTop;
    note.style.top = top + 'px';
  }

  function update() {
    const visible = !help.hidden && !dismissed && (hovered || focused || pinned);
    note.hidden = !visible;
    button.setAttribute('aria-expanded', String(visible));
    if (visible) position();
  }

  reset = () => {
    hovered = focused = pinned = false;
    dismissed = true;
    update();
  };
  help.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse') return;
    hovered = true;
    dismissed = false;
    update();
  });
  help.addEventListener('pointerleave', () => {
    hovered = false;
    update();
  });
  button.addEventListener('focus', () => {
    focused = button.matches(':focus-visible');
    dismissed = false;
    update();
  });
  button.addEventListener('blur', () => {
    focused = pinned = false;
    update();
  });
  button.addEventListener('click', () => {
    pinned = !pinned;
    dismissed = !pinned;
    update();
  });
  document.addEventListener('pointerdown', event => {
    if (!help.contains(event.target)) reset();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') reset();
  });
  window.addEventListener('resize', () => { if (!note.hidden) position(); });
  window.addEventListener('scroll', () => { if (!note.hidden) position(); }, true);
}
