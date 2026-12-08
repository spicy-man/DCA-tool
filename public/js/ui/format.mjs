export const formatMoney = value =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatPercent = value =>
  value === null ? '—' : (Math.abs(value) < 0.00005 ? 0 : value * 100).toFixed(2) + '%';

export const formatRatio = value =>
  value === null || !Number.isFinite(value) ? '—' : value.toFixed(2);

export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'class' || key === 'className') node.className = val;
      else if (key === 'text' || key === 'textContent') node.textContent = val;
      else if (key === 'dataset' && typeof val === 'object') Object.assign(node.dataset, val);
      else if (key === 'style' && typeof val === 'object') Object.assign(node.style, val);
      else if (val === true && (key === 'disabled' || key === 'hidden' || key === 'checked' || key === 'open')) node[key] = true;
      else if (val === true) node.setAttribute(key, '');
      else if (key === 'type' || (key !== 'style' && key !== 'list' && key in node)) node[key] = val;
      else node.setAttribute(key, String(val));
    }
  }
  for (const c of children.flat()) {
    if (c !== undefined && c !== null && c !== false) node.append(c);
  }
  return node;
}

export function tableRow(cells) {
  const tr = document.createElement('tr');
  for (const item of cells) {
    const td = document.createElement('td');
    if (item && typeof item === 'object' && !('nodeType' in item)) {
      if (item.class) td.className = item.class;
      if (item.colSpan) td.colSpan = item.colSpan;
      if (item.node) td.append(item.node);
      else td.textContent = String(item.text ?? '');
    } else if (item && typeof item === 'object') {
      td.append(item);
    } else {
      td.textContent = String(item ?? '');
    }
    tr.append(td);
  }
  return tr;
}

export function readStorage(key) {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key); } catch { return null; }
}

export function writeStorage(key, value) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); return true; } catch { return false; }
}

export function waitAnimations(animations, timeoutMs = 400) {
  if (!animations?.length) return Promise.resolve();
  let timer;
  return Promise.race([
    Promise.allSettled(animations.map(a => a.finished)),
    new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })
  ]).finally(() => clearTimeout(timer));
}
