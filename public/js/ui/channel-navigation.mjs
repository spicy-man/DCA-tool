import { localizeUrl } from '../i18n/index.mjs';

export function initChannelNavigation() {
  const symbol = document.getElementById('symbol');
  const link = document.getElementById('channel-entry');
  if (!symbol || !link) return;
  const update = () => {
    const raw = symbol.value
      ? `./channel.html?symbol=${encodeURIComponent(symbol.value)}`
      : './channel.html';
    link.href = localizeUrl(raw);
  };
  symbol.addEventListener('change', update);
  update();
}
