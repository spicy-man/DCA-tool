import { getDeploymentInfo } from '../services/data-client.mjs';
import { appEvents, events } from '../services/events.mjs';
import { SYMBOLS } from '../domain/market.mjs';
import { invalidateSymbolCache } from '../features/market/chart.mjs';
import { bindDialogExitFallback, enableDialogLightDismiss } from './dialog-utils.mjs';
import { el } from './format.mjs';
import { bi } from '../i18n/index.mjs';

export async function requestCustomSymbols(method, symbol, fallbackError) {
  const response = await fetch('./api/symbols', {
    method, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol })
  });
  if (response.status === 405) {
    throw Error(bi(
      '本地服务尚未更新，请停止旧服务并重新运行 start.cmd，再刷新页面后重试',
      'Local server needs restart; stop the old process, run npm start, and refresh.'
    ));
  }
  let result = null;
  try { result = await response.json(); } catch {}
  if (!response.ok) throw Error(result?.error || fallbackError);
  if (!result || !Array.isArray(result.symbols) || (method === 'POST' && !result.symbol)) throw Error(fallbackError);
  return result;
}

export async function initSymbolDialog({ deploymentInfo } = {}) {
  const $ = id => document.getElementById(id);
  const select = $('symbol'), dialog = $('symbol-dialog'), input = $('custom-symbol');
  const message = $('symbol-message'), submit = $('symbol-submit'), floatSelect = $('floating-charts-symbol');
  let busy = false;
  const setBusy = value => {
    busy = value;
    submit.disabled = input.disabled = value;
    for (const btn of $('custom-symbol-list').querySelectorAll('button')) btn.disabled = value;
  };
  function sync(symbols) {
    const selected = select.value;
    for (const control of [select, floatSelect]) {
      for (const opt of Array.from(control.options)) {
        if (!SYMBOLS.includes(opt.value) && !symbols.includes(opt.value)) opt.remove();
      }
    }
    for (const sym of symbols) {
      if (Array.from(select.options).some(opt => opt.value === sym)) continue;
      select.add(new Option(sym, sym));
      floatSelect.add(new Option(sym, sym));
    }
    $('custom-symbol-list').replaceChildren(...symbols.map(sym => {
      const btn = el('button', { type: 'button', text: bi('删除', 'Remove'), 'aria-label': bi('删除 ', 'Remove ') + sym, disabled: busy });
      btn.addEventListener('click', () => remove(sym));
      return el('li', null, el('strong', { text: sym }), btn);
    }));
    if (selected && !SYMBOLS.includes(selected) && !symbols.includes(selected)) {
      select.value = SYMBOLS[0];
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    floatSelect.value = select.value;
  }
  async function runAction(waitText, fn) {
    if (busy) return;
    setBusy(true);
    message.textContent = waitText;
    try { await fn(); } catch (err) { message.textContent = err.message; } finally { setBusy(false); }
  }
  const remove = sym => runAction(bi(`正在删除 ${sym}…`, `Removing ${sym}…`), async () => {
    const result = await requestCustomSymbols('DELETE', sym, bi('删除失败，请稍后重试', 'Failed to remove ticker; try again later'));
    invalidateSymbolCache(sym);
    sync(result.symbols);
    appEvents.dispatchEvent(new Event(events.sourceHealth));
    message.textContent = bi(`${sym} 已删除`, `${sym} removed`);
  });

  const mode = (deploymentInfo ?? await getDeploymentInfo()).mode;
  if (mode !== 'local') return;
  $('add-symbol').disabled = false;
  $('add-symbol-hint').removeAttribute('title');
  $('add-symbol-hint').removeAttribute('tabindex');
  try {
    const response = await fetch('./data/custom-symbols.json', { cache: 'no-store' });
    if (response.ok) sync(await response.json());
    else if (response.status === 404) sync([]);
    else throw Error(bi('无法读取标的列表', 'Unable to load ticker list'));
  } catch {
    message.textContent = bi('自定义标的列表读取失败，请刷新页面后重试。', 'Failed to load custom tickers; refresh and try again.');
  }
  $('add-symbol').addEventListener('click', () => dialog.showModal());
  enableDialogLightDismiss(dialog);
  bindDialogExitFallback(dialog);
  $('symbol-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const sym = input.value.trim().toUpperCase();
    input.value = sym;
    if (Array.from(select.options).some(opt => opt.value === sym)) {
      message.textContent = bi(`${sym} 已在标的列表中`, `${sym} is already in your ticker list`);
      return;
    }
    await runAction(bi(`正在获取 ${sym} 完整历史行情，请稍候…`, `Fetching full history for ${sym}…`), async () => {
      const result = await requestCustomSymbols('POST', sym, bi('添加失败，请稍后重试', 'Failed to add ticker; try again later'));
      invalidateSymbolCache(result.symbol);
      sync(result.symbols);
      appEvents.dispatchEvent(new Event(events.sourceHealth));
      select.value = result.symbol;
      select.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { forceRefresh: true } }));
      input.value = '';
      floatSelect.value = result.symbol;
      message.textContent = bi(`${result.symbol} 已添加`, `${result.symbol} added`);
    });
  });
}
