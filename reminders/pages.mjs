import { SYMBOLS } from '../public/js/domain/market.mjs';

export function page(content, lang = 'zh') {
  return new Response(`<!doctype html><html lang="${lang}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>DCA · ${lang === 'en' ? 'Monthly reminder' : '每月定投提醒'}</title>
    <style>
      body{font:16px/1.65 system-ui;color:#122d35;background:#edf4f4;margin:6vh auto;padding:1rem;max-width:28rem}
      main{background:white;padding:1.5rem;border-radius:18px;box-shadow:0 10px 32px #153f4912}
      button,input,label{font:inherit;margin:.35rem .25rem .35rem 0;accent-color:#07675f}
      button{border:none;padding:.55rem .9rem;color:white;background:#07675f;border-radius:9px;cursor:pointer}
      label{display:inline-block} button[value=delete]{background:#993c36} h1{font-size:1.3rem}
    </style><main><strong>DCA</strong>${content}</main></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}

// Fragments keep bearer credentials out of request URLs and access logs.
export function landing() {
  return page(`<form method="post"><input type="hidden" name="key">
    <button>查看订阅 / View subscription</button></form>
    <script>document.querySelector('input').value=location.hash.slice(1);document.forms[0].submit()</script>`);
}

export function planPage(plan, confirm = false, saved = false) {
  const en = plan.lang === 'en';
  const labels = JSON.parse(plan.symbols);
  const button = (name, zh, eng) => `<button name="action" value="${name}">${en ? eng : zh}</button>`;
  const status = plan.paused ? (en ? 'Paused' : '已暂停') : (en ? 'Active' : '已启用');
  return page(`<h1>${en ? 'Monthly reminder' : '每月定投提醒'} · ${plan.channel}</h1>
    <p>${confirm ? (en ? 'Confirm to replace any existing plan.' : '确认订阅后将替换此邮箱的原计划。')
      : (saved ? (en ? 'Saved · ' : '已保存 · ') : '') + status}</p>
    <form method="post"><input type="hidden" name="key" value="${plan.token}">
    ${confirm ? labels.join(', ') : SYMBOLS.map(s => `<label><input type="checkbox" name="symbols" value="${s}" ${labels.includes(s) ? 'checked' : ''}>${s}</label>`).join(' ')}
    <p>${en ? 'Day of month' : '每月定投日'} <input type="number" name="buyDay" min="1" max="31" required value="${plan.buyDay}" ${confirm ? 'readonly' : ''}></p>
    <p>${en ? 'From 8 AM New York time. Short months use month-end. Market holidays roll forward.' : '纽约时间早上 8 点起发送。短月取月末，休市顺延。'}</p>
    ${confirm ? button('confirm','确认订阅','Confirm subscription') :
      button('save','保存修改','Save') + (plan.paused ? button('resume','恢复','Resume') : button('pause','暂停','Pause')) +
      button('delete','取消订阅','Unsubscribe')}</form>
    <small>${en ? 'Keep this private link. Anyone with it can manage this plan.' : '请保管好此私密链接，持有链接即可管理订阅。'}</small>`, plan.lang);
}
