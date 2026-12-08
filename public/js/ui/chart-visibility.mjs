import { appEvents, events } from '../services/events.mjs';
import { readStorage, writeStorage } from './format.mjs';
import { bi } from '../i18n/index.mjs';

const storageKey = 'seeker.priceChartRevealed.v1';

export function initChartVisibility() {
  const $ = id => document.getElementById(id), button = $('price-visibility-toggle'), note = $('price-visibility-note');
  let revealed = readStorage(storageKey) === '1';

  function apply() {
    for (const id of ['price-chart', 'signal-layer', 'price-scale-toggle', 'price-quote']) if ($(id)) $(id).inert = !revealed;
    for (const id of ['price-wrap', 'price-quote']) $(id).classList.toggle('is-concealed', !revealed);
    $('price-quote').setAttribute('aria-hidden', String(!revealed));
    if (note) { note.inert = revealed; note.setAttribute('aria-hidden', String(revealed)); }
    $('price-tooltip').hidden = true;
    button.setAttribute('aria-pressed', String(revealed));
    const label = revealed ? bi('隐藏主图', 'Hide Market Chart') : bi('显示主图', 'Show Market Chart');
    button.setAttribute('aria-label', label); button.title = label;
    appEvents.dispatchEvent(new Event(events.chartVisibility));
  }

  button.addEventListener('click', () => { revealed = !revealed; writeStorage(storageKey, revealed ? '1' : '0'); apply(); });
  $('price-visibility-reveal')?.addEventListener('click', () => { if (!revealed) { revealed = true; writeStorage(storageKey, '1'); apply(); } });
  apply();
}
