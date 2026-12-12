import { SYMBOLS } from '../domain/market.mjs';
import { bi, getLocale } from '../i18n/index.mjs';
import { REMINDER_API } from '../reminder-config.mjs';
import { bindDialogExitFallback, enableDialogLightDismiss } from './dialog-utils.mjs';
import { el } from './format.mjs';

async function requestReminder(plan, signal) {
  const response = await fetch(REMINDER_API.replace(/\/$/, '') + '/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(plan),
    referrerPolicy: 'no-referrer',
    signal
  });
  if (response.status === 429) return null;
  if (!response.ok) throw Error();
  const result = await response.json();
  if (result?.ok !== true) throw Error();
  if (plan.channel === 'email') return el('span', { text: bi('请打开验证邮件，确认订阅。', 'Open the verification email to confirm.') });
  const link = new URL(result.url);
  if (link.origin !== 'https://t.me' || !link.searchParams.get('start')) throw Error();
  return el('a', {
    href: link.href, target: '_blank', rel: 'noopener noreferrer',
    text: bi('打开 Telegram 并点击 Start 确认 ↗', 'Open Telegram and tap Start to confirm ↗')
  });
}

export function initReminderDialog() {
  if (!REMINDER_API) return;
  const $ = id => document.getElementById(id);
  const open = $('reminder-open'), dialog = $('reminder-dialog'), form = $('reminder-form');
  const result = $('reminder-result'), submit = form.querySelector('[type=submit]');
  const email = form.elements.email, emailToggle = form.querySelector('[value=email]');
  const inputs = form.querySelectorAll('fieldset, select');
  bindDialogExitFallback(dialog);
  enableDialogLightDismiss(dialog);
  open.hidden = false;

  const completed = new Map();
  let request;
  function sync() {
    email.hidden = email.disabled = !emailToggle.checked;
    submit.disabled = false;
    result.replaceChildren();
  }

  open.addEventListener('click', () => {
    form.reset();
    completed.clear();
    sync();
    $('reminder-symbols').replaceChildren(...SYMBOLS.map(value =>
      el('label', null, el('input', { type: 'checkbox', name: 'symbol', value, checked: value === $('symbol').value }), value)
    ));
    form.elements.buyDay.replaceChildren(...Array.from($('buy-day').options, opt => new Option(opt.text, opt.value)));
    form.elements.buyDay.value = $('buy-day').value;
    dialog.showModal();
  });

  dialog.addEventListener('close', () => {
    request?.abort();
    completed.clear();
    form.reset();
    result.replaceChildren();
    for (const input of inputs) input.disabled = false;
  });
  form.addEventListener('input', sync);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = new FormData(form);
    const symbols = data.getAll('symbol'), channels = data.getAll('channel');
    if (!symbols.length || !channels.length) {
      result.textContent = bi('请至少选择一个标的和一种接收方式。', 'Select at least one asset and one delivery method.');
      return;
    }
    const plan = { symbols, buyDay: Number(data.get('buyDay')), lang: getLocale() };
    const controller = new AbortController();
    request = controller;
    submit.disabled = true;
    for (const input of inputs) input.disabled = true;
    result.replaceChildren();
    const timeout = setTimeout(() => controller.abort(), 20000);
    const sent = await Promise.all(channels.map(async channel => {
      const payload = { ...plan, channel };
      if (channel === 'email') payload.email = data.get('email').trim();
      const key = JSON.stringify(payload);
      const name = channel === 'email' ? bi('邮件', 'Email') : 'Telegram';
      const row = el('p', null, name + ' · ', bi('发送中…', 'Sending…'));
      result.append(row);
      try {
        const content = completed.get(key) || await requestReminder(payload, controller.signal);
        if (!content) {
          row.lastChild.replaceWith(bi('请求过多，请稍后重试。', 'Too many requests. Try again later.'));
          return false;
        }
        row.lastChild.replaceWith(content);
        if (!controller.signal.aborted) completed.set(key, content);
        return true;
      } catch {
        row.lastChild.replaceWith(bi('请求失败，请重试。', 'Request failed. Please try again.'));
        return false;
      }
    }));
    clearTimeout(timeout);
    if (controller !== request || !dialog.open) return;
    for (const input of inputs) input.disabled = false;
    submit.disabled = sent.every(Boolean);
    result.scrollIntoView({ block: 'nearest' });
  });
}
