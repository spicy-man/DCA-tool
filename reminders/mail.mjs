import { money, planAmounts, planDetails, planTitle } from '../public/js/domain/reminder-plan.mjs';

export const escapeHtml = value => String(value).replace(/[&<>"']/g, c =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);

export function table(headers, rows) {
  const row = (values, head) => '<tr>' + values.map((value, i) => {
    const tag = head ? 'th' : 'td';
    return `<${tag} style="text-align:${i ? 'right' : 'left'};padding:10px 5px;border-bottom:1px solid #dfe5eb;${head ? 'color:#506271;background:#f5f6fa;font-weight:500' : 'color:#19374a'}">${escapeHtml(value)}</${tag}>`;
  }).join('') + '</tr>';
  return `<table width="100%" cellspacing="0" style="border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums;margin:16px 0">${row(headers,true)}${rows.map(r => row(r,false)).join('')}</table>`;
}

export function summary(plan, en) {
  const amounts = planAmounts(plan);
  const columns = en ? ['Asset','Weight','Fear'] : ['标的','配比','恐慌加投'];
  if (amounts.size) columns.push('1N');
  const rows = plan.items.map(i => [i.symbol, i.weight + '%', i.fearCount ? i.fearCount + 'N' : '—',
    ...(amounts.size ? [money(amounts.get(i.symbol))] : [])]);
  return { title: planTitle(plan,en), note: planDetails(plan,en), columns, rows };
}

function strategyBlock(title, note, panels) {
  const cells = panels.map(({ label, value, lines }, index) => `
    <td class="status-cell" valign="top" width="33%" style="vertical-align:top;padding:0 ${index === 2 ? 0 : '18px'} 0 ${index ? '18px' : 0};${index ? 'border-left:1px solid #dfe5eb;' : ''}color:#607487;font-size:12px;line-height:1.7;font-variant-numeric:tabular-nums">
      <div>${escapeHtml(label)}</div>
      <div style="font-weight:700;color:#19374a;font-size:17px;line-height:1.45;margin:5px 0 6px;overflow-wrap:anywhere">${escapeHtml(value)}</div>
      ${lines.map(line => '<div>' + escapeHtml(line) + '</div>').join('')}
    </td>`).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;border-top:1px solid #dfe5eb">
    <tr><td style="padding:14px 0;color:#19374a;font-weight:700">${escapeHtml(title)}</td>
      <td align="right" style="font-size:12px;color:#607487">${escapeHtml(note)}</td></tr>
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;table-layout:fixed">
      <tr>${cells}</tr>
    </table>`;
}

export function mail(en, subject, detail, { code, manage, footerLead, footer } = {}) {
  const { title, note, columns, rows, panels } = detail;
  const action = en ? 'Manage or unsubscribe' : '管理或取消订阅';
  const label = en ? 'Disclaimer' : '免责声明';
  const disclaimer = en
    ? 'This tool and the DCA strategies shown are for education, research and reference only. They do not constitute investment advice or guarantee returns. Past signals do not predict future returns. Losses may persist, and buying more during declines may require additional funds. Data may be delayed, missing or inaccurate. Signals exclude trading fees, taxes, slippage and exchange rate effects. Make your own decisions based on your finances and risk tolerance. You bear the investment risk.'
    : '本工具及所示定投策略仅供学习、研究与参考，不构成投资建议或收益承诺。历史信号不代表未来收益，策略可能持续亏损，下跌加投也可能增加资金需求。数据可能延迟、缺失或有误，信号计算未计入交易费用、税费、滑点及汇率影响。请结合自身财务状况与风险承受能力独立判断，并自行承担投资风险。';
  const footerText = [footerLead, footer].filter(Boolean).join(en ? ' ' : '');
  const text = [code ? (en ? 'Your DCA verification code is ' + code + '.' : 'DCA 订阅验证码：' + code) : subject,
    title, note, ...(panels || []).map(p => [p.label, p.value, ...p.lines].join('\n')), columns?.join(' · '), ...((rows || []).map(r => r.join(' · '))), footerText,
    manage && action + '\n' + manage, '\n' + label + ' ' + disclaimer].filter(Boolean).join('\n');
  const html = `<!doctype html><html lang="${en?'en':'zh'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  ${panels ? `<style>@media only screen and (max-width:760px){
    .status-cell{display:block!important;width:100%!important;box-sizing:border-box;padding:12px 0!important;border-left:none!important}
    .status-cell+.status-cell{border-top:1px solid #dfe5eb}
    .signal-card{padding:16px!important}
  }</style>` : ''}</head>
  <body style="margin:0;background:#f5f6fa;color:#20333f;font:14px/1.65 Arial,'PingFang SC','Microsoft YaHei',sans-serif">
  <div style="max-width:${panels ? 940 : 540}px;padding:24px 12px;margin:auto">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;margin-bottom:14px">
      <tr>
        <td valign="middle" style="font-size:16px;font-weight:bold;color:#19374a;white-space:nowrap"><span style="display:inline-block;vertical-align:middle;background:#19374a;color:white;border-radius:6px;padding:6px 8px;font-size:13px;line-height:16px">DCA</span><span style="vertical-align:middle;padding-left:10px">${en?'DCA Tool':'定投助手'}</span></td>
        ${manage ? `<td align="right" valign="middle" style="padding-left:10px"><a href="${escapeHtml(manage)}" style="display:inline-block;padding:7px 12px;font-size:13px;line-height:18px;text-align:center;background:#19374a;color:white;text-decoration:none;border-radius:6px">${action}</a></td>` : ''}
      </tr>
    </table>
    <div class="signal-card" style="background:white;border:1px solid #dfe5eb;border-radius:10px;padding:22px">
      ${panels ? strategyBlock(title, note, panels) : `<h1 style="font-size:20px;margin:0 0 16px;color:#19374a">${escapeHtml(subject)}</h1>
      ${code ? `<div style="background:#edf6f5;color:#106376;border-radius:6px;padding:14px;margin-bottom:18px;font-weight:bold;font-size:29px;letter-spacing:6px;text-align:center">${escapeHtml(code)}</div>` : ''}
      <strong>${escapeHtml(title)}</strong><div style="font-size:13px;color:#506271">${escapeHtml(note)}</div>
      ${rows ? table(columns,rows) : ''}`}
      <p style="font-size:13px;color:#506271;${panels ? 'border-top:1px solid #dfe5eb;padding-top:14px;margin:18px 0 0' : ''}">${footerLead ? `<strong style="color:#19374a">${escapeHtml(footerLead)}</strong>${en ? ' ' : ''}` : ''}${escapeHtml(footer).replaceAll('\n','<br>')}</p>
    </div>
    <p style="margin:16px 4px 0;padding-top:12px;border-top:1px solid #dfe5eb;color:#7d8994;font-size:10px;line-height:1.8"><strong style="margin-right:6px;font-weight:600;color:#607487">${label}</strong> ${escapeHtml(disclaimer)}</p>
  </div></body></html>`;
  return { text, html };
}
