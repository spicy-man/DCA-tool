import { bi, getLocale } from '../i18n/index.mjs';
import { REMINDER_API } from '../reminder-config.mjs';
import { bindDialogExitFallback, enableDialogLightDismiss } from './dialog-utils.mjs';
import { el } from './format.mjs';
import { getSignalStrategy } from '../features/strategy/settings.mjs';
import { money, planAmounts, planDetails, planTitle, reminderPlan } from '../domain/reminder-plan.mjs';

const $ = id => document.getElementById(id);
const number = id => $(id).value === '' ? NaN : Number($(id).value);

function currentSymbol() {
  return {
    kind: 'single', strategy: getSignalStrategy(), buyDay: number('buy-day'),
    tierFactor: number('main-kd-tier-factor'), fearThreshold: number('fear-threshold'),
    total: number('base-amount'),
    items: [{ symbol: $('symbol').value, weight: 100, fearCount: number('fear-buy-count') }]
  };
}

function renderSummary(plan) {
  const en = getLocale() === 'en';
  const amounts = planAmounts(plan);
  const table = el('table');
  const row = (tag, values) => el('tr', null, values.map(text => el(tag, { text })));
  table.append(el('thead', null, row('th', [bi('标的','Asset'),bi('配比','Weight'), '1N', bi('恐慌加投','Fear') ])),
    el('tbody', null, plan.items.map(item => row('td', [item.symbol, item.weight + '%',
      amounts.has(item.symbol) ? money(amounts.get(item.symbol)) : '—', item.fearCount ? item.fearCount + 'N' : '—']))));
  $('reminder-summary').replaceChildren(el('strong', { text: planTitle(plan,en) }),
    el('p', { text: planDetails(plan,en) }), table);
}

export function initReminderDialog() {
  if (!REMINDER_API) return;
  const api = REMINDER_API.replace(/\/$/, '');
  const open = $('reminder-open'), portfolio = $('allocation-reminder');
  const dialog = $('reminder-dialog'), form = $('reminder-form'), verify = $('reminder-verify');
  const result = $('reminder-result'), restart = $('reminder-restart');
  const email = form.elements.email, include = form.elements.amount;
  let plan, key, challenge, request;
  bindDialogExitFallback(dialog);
  enableDialogLightDismiss(dialog);
  open.hidden = portfolio.hidden = false;

  const verifySubmit = verify.querySelector('button[type="submit"]');
  function forget() {
    challenge = null;
    try { sessionStorage.removeItem(key); } catch {}
  }
  function showCode(id) {
    challenge = id;
    if (verifySubmit) verifySubmit.disabled = false;
    form.hidden = true;
    verify.hidden = false;
    verify.elements.code.focus();
    result.textContent = bi('验证码已发送，请查收邮件。','Check your inbox for the code.');
  }
  function reset() {
    request?.abort();
    request = challenge = null;
    for (const f of [form, verify]) {
      f.reset();
      f.querySelector('fieldset').disabled = false;
    }
    if (verifySubmit) verifySubmit.disabled = false;
    verify.hidden = form.hidden = true;
    result.replaceChildren();
    $('reminder-summary').replaceChildren();
  }
  function present(raw) {
    reset();
    plan = reminderPlan(raw);
    dialog.showModal();
    if (!plan) {
      result.textContent = bi('请检查参数。仅支持内置标的，参与订阅的标的金额须至少为 0.01。','Check your settings. Only built-in assets with at least 0.01 per asset are supported.');
      return;
    }
    renderSummary(plan);
    key = 'dca.pending.' + api + '.' + (plan.kind === 'single' ? plan.items[0].symbol : 'portfolio');
    $('reminder-scope').textContent = plan.kind === 'single'
      ? bi('确认后只更新此邮箱下该标的的单独方案。','Confirmation updates only this asset’s individual plan.')
      : bi('确认后只更新此邮箱的组合方案。','Confirmation updates only the portfolio for this email.');
    form.hidden = false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved?.until > Date.now() && saved.snapshot === JSON.stringify(plan)) {
        include.checked = saved.amount;
        showCode(saved.id);
        return;
      }
    } catch {}
    email.focus();
  }
  open.addEventListener('click', () => present(currentSymbol()));
  portfolio.addEventListener('reminder-plan', event => present(event.detail));
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
  restart.addEventListener('click', () => {
    forget();
    verify.reset();
    verify.hidden = true;
    form.hidden = false;
    result.replaceChildren();
    email.focus();
  });

  async function submit(event) {
    event.preventDefault();
    const sending = event.currentTarget === form;
    if (request || !plan || (!sending && !challenge)) return;
    const controller = new AbortController();
    request = controller;
    const timer = setTimeout(() => controller.abort(), 25000);
    const payload = sending ? {
      channel: 'email', lang: getLocale(), email: email.value.trim(),
      plan: { ...plan, total: include.checked ? plan.total : undefined }
    } : { id: challenge, code: verify.elements.code.value };
    const controls = event.currentTarget.querySelector('fieldset');
    controls.disabled = true;
    result.textContent = sending ? bi('正在发送…','Sending…') : bi('正在验证…','Verifying…');
    try {
      const response = await fetch(api + (sending ? '/subscribe' : '/verify'), {
        method: 'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify(payload),
        referrerPolicy: 'no-referrer', signal: controller.signal
      });
      const data = response.ok ? await response.json() : null;
      if (controller !== request || !dialog.open) return;
      if (!sending && response.status === 422) {
        result.textContent = bi('验证码有误，请重新输入。','Incorrect code. Try again.');
        controls.disabled = false;
        verify.elements.code.select();
      } else if (!sending && [410,429].includes(response.status)) {
        forget();
        result.textContent = response.status === 429 ? bi('尝试次数已用完，请重新申请。','Too many attempts. Start over.')
          : bi('验证码已使用或过期，请重新申请。','Code used or expired. Start over.');
      } else if (response.status === 429) {
        result.textContent = bi('申请过多，请稍后重试。','Too many requests. Try again later.');
      } else if (response.status === 400) {
        result.textContent = bi('请检查邮箱和方案参数。','Check your email and plan settings.');
      } else if (!data?.ok) throw Error();
      else if (sending) {
        if (!/^[a-f0-9]{32}$/.test(data.id)) throw Error();
        try {
          sessionStorage.setItem(key, JSON.stringify({ id:data.id, until:Date.now()+1800000,
            snapshot:JSON.stringify(plan), amount:include.checked }));
        } catch {}
        showCode(data.id);
      } else {
        const url = new URL(data.url);
        if (url.origin !== new URL(api).origin || url.pathname !== '/manage' || !/^#[a-f0-9]{32}$/.test(url.hash)) throw Error();
        forget();
        verify.reset();
        verify.hidden = true;
        const manage = el('form', { method:'post', action:api + '/manage', target:'_blank', rel:'noopener noreferrer' },
          el('input', { type:'hidden', name:'key', value:url.hash.slice(1) }),
          el('button', { type:'submit', text:bi('管理或取消订阅','Manage or unsubscribe') }));
        result.replaceChildren(bi('订阅已生效。','Subscribed. '), manage);
      }
    } catch {
      if (request === controller) result.textContent = bi('请求失败，请稍后重试。','Request failed. Try again later.');
    } finally {
      clearTimeout(timer);
      if (controller === request) {
        controls.disabled = false;
        if (!sending && !challenge && verifySubmit) verifySubmit.disabled = true;
        request = null;
      }
    }
  }
  form.addEventListener('submit', submit);
  verify.addEventListener('submit', submit);
}
