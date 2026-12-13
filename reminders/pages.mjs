import { escapeHtml, summary, table } from './mail.mjs';
import { SYMBOLS } from '../public/js/domain/market.mjs';

export function page(content, lang = 'zh') {
  return new Response(`<!doctype html><html lang="${lang}"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>DCA · ${lang === 'en' ? 'Monthly reminder' : '每月定投提醒'}</title>
    <style>
      *{box-sizing:border-box}
      body{font:14px/1.7 Inter,system-ui,"PingFang SC",sans-serif;color:#20333f;background:#f5f6fa;margin:6vh auto;padding:16px;max-width:540px}
      header{display:flex;align-items:center;gap:10px;font-size:16px;font-weight:700;color:#19374a;letter-spacing:1px;margin-bottom:16px}
      header span{font-size:12px;letter-spacing:0;padding:4px 7px;border-radius:6px;background:#19374a;color:#fff}
      main{background:white;padding:24px;border-radius:10px;border:1px solid #dfe5eb}
      button,input,label{font:inherit;margin:.35rem .25rem .35rem 0;accent-color:#19374a}
      button{border:1px solid #19374a;padding:8px 14px;color:white;background:#19374a;border-radius:5px;cursor:pointer}
      label{display:inline-block} button[value=delete]{color:#993c36;background:white;border-color:#dfe5eb}
      h1{font-size:20px;margin:0 0 16px;color:#19374a} small,p{color:#506271} a{color:#106376}
      input[type=number]{width:5em;padding:5px;border:1px solid #dfe5eb;border-radius:5px}
      small{display:block;font-size:13px;margin:10px 0} td,th{overflow-wrap:anywhere}
    </style><header><span>DCA</span>${lang === 'en' ? 'DCA Tool' : '定投助手'}</header><main>${content}</main></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}

// Fragments keep bearer credentials out of request URLs and access logs.
export function landing() {
  return page(`<form id="access" method="post"><input type="hidden" name="key">
    <button>查看订阅 / View subscription</button></form>
    <script>
      const form = document.getElementById('access');
      const key = location.hash.slice(1);
      if (/^[a-f0-9]{32}$/.test(key)) {
        form.elements.key.value = key;
        form.submit();
      } else {
        form.replaceWith('链接不完整，请从最新邮件复制完整链接并在浏览器打开。 / Incomplete link. Copy the full link from the latest email into your browser.');
      }
    </script>`);
}

export function planPage(plan, confirm = false, saved = false) {
  const en = plan.lang === 'en';
  const labels = JSON.parse(plan.symbols);
  const button = (name, zh, eng) => `<button name="action" value="${name}">${en ? eng : zh}</button>`;
  const status = plan.paused ? (en ? 'Paused' : '已暂停') : (en ? 'Active' : '已启用');
  if (plan.channel.startsWith('email:')) {
    const info = summary(labels, en);
    return page(`<h1>${escapeHtml(info.title)}</h1>
      <p>${status} · ${escapeHtml(info.note)}</p>${table(info.columns, info.rows)}
      <small>${en ? 'To update parameters, edit your plan on the site and subscribe again with the same address.'
        : '要修改参数，请在主站调整方案，再用同一邮箱订阅更新。'}</small>
      <form method="post"><input type="hidden" name="key" value="${plan.token}">
      ${plan.paused ? button('resume','恢复','Resume') : button('pause','暂停','Pause')}
      ${button('delete','取消订阅','Unsubscribe')}</form>`, plan.lang);
  }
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

// Standalone subscription page, also usable before the Pages entry is enabled.
export function reminderPage() {
  const response = page(`<h1>每月日期提醒</h1><p>此处只提醒定投日期。按策略接收信号，请从主站当前方案订阅。</p>
    <style>
      fieldset{border:none;padding:0;margin:1rem 0}
      input:not([type=checkbox]),select{box-sizing:border-box;width:100%;padding:.5rem;border:1px solid #dfe5eb;border-radius:6px}
      input[name=code]{letter-spacing:.4em;font-size:1.2rem}
      button:disabled{opacity:.55} small{display:block;color:#506271}
      a{color:#07675f} #status{margin:.6rem 0;overflow-wrap:anywhere}
    </style>
    <form id="plan" method="post">
      <fieldset><legend>投资标的（可多选）</legend>
      ${SYMBOLS.map(s => '<label><input type="checkbox" name="symbol" value="' + s + '"' + (s === 'QQQ' ? ' checked' : '') + '>' + s + '</label>').join('')}
      </fieldset>
      <label style="width:100%">每月定投日<select name="day">${Array.from({length:31}, (_, i) =>
        '<option value="' + (i+1) + '"' + (i === 14 ? ' selected' : '') + '>' + (i+1) + ' 日</option>').join('')}</select></label>
      <small>纽约时间上午 8 点起发送。短月取月末，休市顺延至下个交易日。</small>
      <label style="width:100%">邮箱地址<input type="email" name="email" autocomplete="email" required maxlength="254"></label>
      <small>仅保存邮箱、标的、日期、语言和投递状态。确认后替换该邮箱原计划，可随时退订。</small>
      <button>发送验证码</button>
    </form>
    <form id="verify" method="post" hidden>
      <p id="summary"></p>
      <label>邮箱验证码<input name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
      <small>30 分钟内有效，最多尝试 5 次。请勿分享验证码。</small>
      <button>确认订阅</button> <a id="restart" href="/reminders">重新申请</a>
    </form>
    <div id="status" role="status"></div>
    <form id="manage" method="post" action="/manage" hidden>
      <input type="hidden" name="key"><button>管理或取消订阅</button>
    </form>
    <script>
      const plan = document.getElementById('plan'), verify = document.getElementById('verify');
      const statusBox = document.getElementById('status'), manage = document.getElementById('manage');
      let id;
      const storageKey = 'dca.pending';
      function forget() {
        try { sessionStorage.removeItem(storageKey); } catch {}
      }
      function showCode(pending) {
        id = pending.id;
        plan.hidden = true;
        verify.hidden = false;
        document.getElementById('summary').textContent = pending.summary;
        statusBox.textContent = '验证码已发送，请查收邮件。';
        verify.elements.code.focus();
      }
      document.getElementById('restart').onclick = forget;
      try {
        const pending = JSON.parse(sessionStorage.getItem(storageKey));
        if (pending?.until > Date.now()) showCode(pending);
        else forget();
      } catch {}

      async function submitRequest(form, path, data) {
        const button = form.querySelector('button');
        if (button.disabled) return;
        button.disabled = true;
        statusBox.textContent = form === plan ? '正在发送…' : '正在验证…';
        try {
          const res = await fetch(path, {method:'POST', headers:{'Content-Type':'application/json'},
            body:JSON.stringify(data), signal:AbortSignal.timeout(25000)});
          if (!res.ok) {
            if (form === verify && [410,429].includes(res.status)) { forget(); id = null; }
            statusBox.textContent = res.status === 429 ? (form === plan ? '申请过多，请稍后再试。' : '尝试次数已用完，请重新申请。')
              : res.status === 410 ? '验证码已过期或已使用，请重新申请。'
              : res.status === 422 ? '验证码有误，请重新输入。'
              : res.status === 400 ? '请检查标的、邮箱和验证码格式。' : '服务暂时不可用，请稍后重试。';
            return;
          }
          const result = await res.json();
          form.hidden = true;
          if (form === plan) {
            const pending = { id:result.id, until:Date.now()+1800000,
              summary:data.symbols.join(', ') + ' · 每月 ' + data.buyDay + ' 日' };
            try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch {}
            showCode(pending);
          } else {
            forget();
            verify.reset();
            manage.elements.key.value = new URL(result.url).hash.slice(1);
            manage.hidden = false;
            statusBox.textContent = '订阅成功，请保管好确认邮件中的私密管理链接。';
          }
        } catch { statusBox.textContent = '请求失败，请检查网络后重试。'; }
        finally { button.disabled = form === verify && !id; }
      }
      plan.onsubmit = e => {
        e.preventDefault();
        const data = new FormData(plan);
        submitRequest(plan, '/subscribe', {channel:'email',lang:'zh',email:data.get('email'),
          symbols:data.getAll('symbol'),buyDay:Number(data.get('day'))});
      };
      verify.onsubmit = e => {
        e.preventDefault();
        submitRequest(verify, '/verify', {id,code:verify.elements.code.value});
      };
    </script>`);
  response.headers.set('Content-Security-Policy', response.headers.get('Content-Security-Policy') + "; connect-src 'self'");
  response.headers.set('Referrer-Policy', 'same-origin');
  response.headers.set('X-Robots-Tag', 'noindex');
  return response;
}
