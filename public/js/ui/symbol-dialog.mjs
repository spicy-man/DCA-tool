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

export function createSymbolDialog({
  select,
  extraSelects = [],
  builtinSymbols = SYMBOLS,
  normalizeSymbols = list => (Array.isArray(list) ? list : []),
  isDuplicate = sym => Array.from(select?.options || []).some(opt => opt.value === sym),
  onSync,
  onAdded,
  onRemoved
} = {}) {
  const $ = id => document.getElementById(id);
  const controls = [select, ...extraSelects].filter(Boolean);
  let busy = false;
  let dialogBound = false;
  let localEnabled = false;

  const setMessage = text => {
    const message = $('symbol-message');
    if (message) message.textContent = text;
  };
  const setBusy = value => {
    busy = value;
    for (const node of [$('symbol-submit'), $('custom-symbol')]) if (node) node.disabled = value;
    for (const btn of $('custom-symbol-list')?.querySelectorAll('button') || []) btn.disabled = value;
  };
  async function runAction(waitText, fn) {
    if (busy) return;
    setBusy(true);
    setMessage(waitText);
    try { await fn(); } catch (err) { setMessage(err.message); } finally { setBusy(false); }
  }
  function bindDialog() {
    if (dialogBound) return;
    const dialog = $('symbol-dialog');
    if (!dialog) return;
    dialogBound = true;
    enableDialogLightDismiss(dialog);
    bindDialogExitFallback(dialog);
  }
  function sync(list) {
    const symbols = normalizeSymbols(list);
    for (const control of controls) {
      for (const opt of Array.from(control.options)) {
        if (!builtinSymbols.includes(opt.value) && !symbols.includes(opt.value)) opt.remove();
      }
      for (const sym of symbols) {
        if (!Array.from(control.options).some(opt => opt.value === sym)) control.add(new Option(sym, sym));
      }
    }
    $('custom-symbol-list')?.replaceChildren(...symbols.map(sym => {
      const btn = el('button', { type: 'button', text: bi('删除', 'Remove'), 'aria-label': bi(`删除 ${sym}`, `Remove ${sym}`), disabled: busy });
      btn.addEventListener('click', () => remove(sym));
      return el('li', null, el('strong', { text: sym }), btn);
    }));
    onSync?.(symbols);
    return symbols;
  }
  const remove = sym => runAction(bi(`正在删除 ${sym}…`, `Removing ${sym}…`), async () => {
    const result = await requestCustomSymbols('DELETE', sym, bi('删除失败，请稍后重试', 'Failed to remove ticker. Please try again later.'));
    await onRemoved?.(sym, result, sync);
    setMessage(bi(`${sym} 已删除`, `${sym} removed`));
  });

  function enableLocal() {
    if (localEnabled) return;
    const btnAdd = $('add-symbol');
    if (!btnAdd) return;
    localEnabled = true;
    btnAdd.disabled = false;
    $('add-symbol-hint')?.removeAttribute('title');
    $('add-symbol-hint')?.removeAttribute('tabindex');
    btnAdd.addEventListener('click', () => $('symbol-dialog')?.showModal?.());
    bindDialog();
    $('symbol-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = $('custom-symbol');
      if (busy || !input) return;
      const sym = input.value.trim().toUpperCase();
      input.value = sym;
      if (isDuplicate(sym)) {
        setMessage(bi(`${sym} 已在标的列表中`, `${sym} is already in the list`));
        return;
      }
      await runAction(bi(`正在获取 ${sym} 完整历史行情，请稍候…`, `Fetching full history for ${sym}, please wait…`), async () => {
        const result = await requestCustomSymbols('POST', sym, bi('添加失败，请稍后重试', 'Failed to add ticker. Please try again later.'));
        await onAdded?.(result, sync);
        input.value = '';
        setMessage(bi(`${result.symbol} 已添加`, `${result.symbol} added`));
      });
    });
  }

  return { bindDialog, enableLocal, sync, setMessage };
}

export async function initSymbolDialog({ deploymentInfo } = {}) {
  const $ = id => document.getElementById(id);
  const select = $('symbol'), floatSelect = $('floating-charts-symbol');
  const controller = createSymbolDialog({
    select,
    extraSelects: [floatSelect],
    builtinSymbols: SYMBOLS,
    onSync(symbols) {
      const selected = select.value;
      if (selected && !SYMBOLS.includes(selected) && !symbols.includes(selected)) {
        select.value = SYMBOLS[0];
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      floatSelect.value = select.value;
    },
    onRemoved(sym, result, sync) {
      invalidateSymbolCache(sym);
      sync(result.symbols);
      appEvents.dispatchEvent(new Event(events.sourceHealth));
    },
    onAdded(result, sync) {
      invalidateSymbolCache(result.symbol);
      sync(result.symbols);
      appEvents.dispatchEvent(new Event(events.sourceHealth));
      select.value = result.symbol;
      select.dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { forceRefresh: true } }));
      floatSelect.value = result.symbol;
    }
  });

  const mode = (deploymentInfo ?? await getDeploymentInfo()).mode;
  if (mode !== 'local') return;
  controller.enableLocal();
  try {
    const response = await fetch('./data/custom-symbols.json', { cache: 'no-store' });
    if (response.ok) controller.sync(await response.json());
    else if (response.status === 404) controller.sync([]);
    else throw Error(bi('无法读取标的列表', 'Unable to load ticker list'));
  } catch {
    controller.setMessage(bi('自定义标的列表读取失败，请刷新页面后重试。', 'Failed to load custom ticker list. Please refresh the page.'));
  }
}
