export const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>订阅管理 · DCA</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f6fa;color:#19374a;font:14px/1.6 system-ui,"PingFang SC",sans-serif}
main{max-width:1180px;margin:auto;padding:0 20px 44px}
header,.row,.tools,form,.seg{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header{border-bottom:1px solid #dbe3eb;padding:16px 0;margin-bottom:16px}
.logo{color:white;background:#19374a;border-radius:6px;padding:3px 9px;font-weight:750;letter-spacing:.3px}
h1,h2,h3,p{margin:0}h1{font-size:18px}h2{font-size:15px}h3{font-size:14px}
small,.muted{color:#607487;font-size:12px}.push{margin-left:auto}
section,article,dialog{border:1px solid #dce4eb;background:white;border-radius:10px;padding:18px;margin:14px 0}
section>*{min-width:0}
article{background:#fbfcfe;margin:12px 0 0;padding:14px}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.grid div{border-left:1px solid #dce4eb;padding-left:16px}.grid div:first-child{border:none;padding:0}
.split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:14px;margin:14px 0}
.split section{margin:0}
strong{display:block;font-size:25px;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.row{justify-content:space-between}.line{border-top:1px solid #e3e9ee;margin-top:14px;padding-top:12px}
input,button,select,.btn{font:inherit;border:1px solid #cedae3;border-radius:6px;background:white;padding:6px 11px;color:#19374a}
input{flex:1;min-width:160px;font-size:14px}button,.btn{cursor:pointer;font-size:13px;font-weight:550;text-decoration:none}
button:disabled{opacity:.48;cursor:default}button:hover,.btn:hover{border-color:#106376}
.primary,.seg button.on{background:#19374a;color:white;border-color:#19374a}.danger,.bad{color:#a1392c}.ok{color:#116c5e}
.seg{gap:4px}.seg button{padding:4px 10px;font-size:12px}
.tools{margin-top:12px;gap:8px}.search{gap:6px;margin:0}
.search input{width:230px;flex:0 1 230px}
.bars{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:6px 10px;align-items:center;font-size:12px;font-variant-numeric:tabular-nums}.bars p{grid-column:1/-1}
.bar{height:9px;border-radius:5px;background:#e4e9ef;overflow:hidden;display:flex}.bar i{display:block;height:100%}
.a{background:#116c5e}.f{background:#a1392c}.e{background:#9db4c4}.w{background:#d6a23a}.t{background:#19374a}
.sys{margin-top:10px}.sys summary{cursor:pointer;color:#607487;font-size:12px;user-select:none}
.sys-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 18px;margin-top:10px}
.sys-item{display:flex;justify-content:space-between;gap:8px;border-top:1px solid #eef2f6;padding-top:8px;font-size:12px}
.sys-item b{font-weight:600;text-align:right}
.scroll{overflow:auto;max-inline-size:100%;margin-top:10px}
table{border-collapse:separate;border-spacing:0;width:100%;font-variant-numeric:tabular-nums;font-size:13px}
td,th{padding:9px 12px 9px 0;text-align:left;border-bottom:1px solid #e4e9ef;white-space:nowrap}
thead th{font-weight:500;color:#607487;background:white}
#notice{margin:8px 0;font-size:13px}dialog{margin:auto;color:#19374a;width:min(410px,92vw)}
dialog::backdrop{background:#19374a66}dialog p{margin:14px 0}
@media(max-width:860px){.split{grid-template-columns:1fr}.sys-grid{grid-template-columns:1fr 1fr}}
@media(max-width:650px){main{padding:0 12px 24px}section{padding:14px}.grid{grid-template-columns:1fr 1fr}.grid div:nth-child(3){padding:0;border:0}.sys-grid{grid-template-columns:1fr}.push{margin-left:0}.search,.search input{width:100%;flex:1 1 auto}strong{font-size:21px}.bars{grid-template-columns:46px 1fr}.bars span:nth-of-type(2n){grid-column:1/-1}.bars span:nth-of-type(2n):not(.bad){color:#607487}}
</style></head><body><main>
<header><span class="logo">DCA</span><h1>订阅管理</h1><small id="access" class="push">正在验证</small><a id="mailbox" class="btn" target="_blank" rel="noopener noreferrer" hidden>发信邮箱</a><button id="retry-all" hidden>重试全部待发</button><button id="refresh">刷新</button></header>
<div id="notice" role="status"></div>
<section>
  <div class="grid" id="metrics"></div>
  <div class="line muted" id="health"></div>
  <details class="sys"><summary>展开系统状态详情</summary><div id="system" class="sys-grid"></div></details>
</section>
<div class="split">
  <section><div class="row"><h2>近 14 天邮件趋势</h2><small>纽约时间</small></div><div id="trend" class="bars line"></div></section>
  <section><div class="row"><h2>未来 30 天发送日历</h2><small>美东交易日 · 额度 290/日</small></div><div id="calendar" class="bars line"></div>
    <p class="muted line">预计为计划日上限估算，等待行情表示已到检查日，已确定为日期提醒。</p></section>
</div>
<section>
  <div class="row">
    <h2>订阅与管理</h2>
    <form id="search" class="search" autocomplete="off"><input type="email" id="address" aria-label="完整邮箱地址" placeholder="输入完整邮箱查询" required maxlength="254"><button class="primary">查询</button><button type="button" id="clear" hidden>收起</button></form>
  </div>
  <div id="results"></div>
  <div class="tools">
    <select id="fscope" aria-label="方案类型"><option value="">全部方案</option><option value="single">单标的</option><option value="portfolio">组合</option><option value="email">日期提醒</option></select>
    <select id="fphase" aria-label="状态"><option value="">全部状态</option><option value="expected">预计</option><option value="waiting">等待行情</option><option value="task">已确定发送</option><option value="retry">冷却/重试中</option><option value="queued">确认邮件排队</option><option value="paused">已暂停</option></select>
    <input id="ftext" aria-label="按脱敏邮箱或方案筛选" placeholder="筛选脱敏邮箱或方案" maxlength="60">
  </div>
  <div id="subs" class="scroll" tabindex="0" role="region" aria-label="订阅列表"></div>
</section>
<section>
  <div class="row">
    <h2 id="heading">最近投递记录</h2>
    <div id="log-tabs" class="seg"><button type="button" data-log="mail" class="on">邮件记录</button><button type="button" data-log="audit">操作日志</button></div>
    <small>近 100 条 · 保留 30 天 · 纽约时间</small>
  </div>
  <div id="events" class="scroll" tabindex="0" role="region" aria-label="投递与操作记录"></div>
</section>
<dialog id="confirm"><h2>确认操作</h2><p id="question"></p><div class="tools"><button id="cancel">返回</button><button class="primary" id="apply">确认</button></div></dialog>
</main><script src="/app.js" defer></script></body></html>`;

export const client = String.raw`(() => {
  'use strict';
  const $ = id=>document.getElementById(id);
  const scope = name=>name==='email'?'日期提醒':name==='email:portfolio'?'组合定投':name.replace(/^email:/,'');
  const nyFmt = new Intl.DateTimeFormat('en-US',{
    timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'short'
  });
  const nyParts = value=>Object.fromEntries(nyFmt.formatToParts(value).map(p=>[p.type,p.value]));
  const date = value=>{
    if (!value) return '暂无记录';
    const p=nyParts(value);
    return p.year+'-'+p.month+'-'+p.day+' '+p.hour+':'+p.minute+':'+p.second+' '+p.timeZoneName;
  };
  const resetTime = ()=>{
    const p=nyParts((Math.floor(Date.now()/86400000)+1)*86400000);
    return p.hour+':'+p.minute+' '+p.timeZoneName;
  };
  const phases = {expected:'预计',waiting:'等待行情',task:'已确定发送',retry:'冷却/重试中',queued:'确认邮件排队',paused:'已暂停'};
  const names = {verification:'验证码',confirmation:'确认邮件',signal:'策略信号',calendar:'日期提醒',admin:'管理操作',
    resend:'补发确认邮件',retry:'立即重试',retry_all:'一键重试全部',pause:'暂停',resume:'恢复',delete:'取消订阅',reset:'重置验证码申请额度',
    accepted:'SMTP 已接收',failed:'发送失败',applied:'已执行',quota:'发信额度已用完'};
  function add(parent,tag,text,cls='') {
    const e=document.createElement(tag);
    e.textContent=text;
    if (cls) e.className=cls;
    parent.append(e);
    return e;
  }
  let email='', overview, board, pending, busy=false, logTab='mail';
  function events(rows,box=$('events')) {
    box.replaceChildren();
    if (!rows.length) return add(box,'p','暂无记录','line muted');
    const t=add(box,'table','');
    const thead=add(t,'thead','');
    const tr=add(thead,'tr','');
    for (const h of ['时间','方案','类型','状态','详情']) add(tr,'th',h);
    const tbody=add(t,'tbody','');
    for (const row of rows) {
      const line=add(tbody,'tr','');
      add(line,'td',date(row.at));
      add(line,'td',scope(row.scope));
      add(line,'td',names[row.kind]);
      add(line,'td',names[row.state],row.state==='failed'?'bad':'ok');
      add(line,'td',[row.kind==='confirmation'?'第 '+row.attempt+' 次':'',names[row.detail]||row.detail].filter(Boolean).join(' · ')||'—');
    }
  }
  function renderLogs() {
    if (email) return;
    $('log-tabs').hidden=false;
    for (const b of document.querySelectorAll('#log-tabs button')) b.classList.toggle('on',b.dataset.log===logTab);
    $('heading').textContent=logTab==='audit'?'管理员操作日志':'最近投递记录';
    const rows=board ? (logTab==='audit'?board.audit:board.mail) : (overview?.events||[]);
    events(rows);
  }
  function bars(box,rows) {
    box.replaceChildren();
    if (!rows.length) return add(box,'small','暂无记录','muted');
    const top=Math.max(1,...rows.map(r=>r.total));
    for (const r of rows) {
      add(box,'span',r.label);
      const bar=add(box,'div','','bar');
      for (const [n,c] of r.parts) if (n) { const i=add(bar,'i',''); i.className=c; i.style.width=(n/top*100)+'%'; i.title=n; }
      add(box,'span',r.note,r.warn?'bad':'');
    }
  }
  function showBoard(info) {
    board=info;
    const days=new Map();
    for (const r of info.trend) {
      const key=typeof r.day==='string'?r.day.slice(5):new Date(r.day*86400000).toISOString().slice(5,10);
      const d=days.get(key)||{a:0,f:0};d[r.state==='failed'?'f':'a']+=r.n;days.set(key,d);
    }
    bars($('trend'),[...days].map(([label,d])=>({label,total:d.a+d.f,parts:[[d.a,'a'],[d.f,'f']],note:'接收 '+d.a+' · 失败 '+d.f,warn:d.f>0})));
    bars($('calendar'),info.calendar.map(d=>({label:d.date.slice(5),total:Math.max(d.total,1),parts:[[d.task,'t'],[d.waiting,'w'],[d.expected,'e']],
      note:d.total+' 封 · 预计 '+d.expected+' · 等待 '+d.waiting+' · 确定 '+d.task+(d.warn?' · 接近上限':''),warn:d.warn})));
    if (!info.calendar.length) add($('calendar'),'p','未来 30 天没有计划发送','muted');
    if (info.overdue) add($('calendar'),'p','其中含 '+info.overdue+' 份检查日已过的方案，已计入今日待处理。','muted line');
    renderSubs();
    renderLogs();
  }
  function renderSubs() {
    const box=$('subs');
    box.replaceChildren();
    if (!board) return;
    const kind=$('fscope').value,state=$('fphase').value,text=$('ftext').value.trim().toLowerCase();
    const rows=board.subscribers.filter(r=>(!kind||(kind==='single'?r.scope.startsWith('email:')&&r.scope!=='email:portfolio':kind==='portfolio'?r.scope==='email:portfolio':r.scope==='email'))
      &&(!state||r.phase===state)&&(!text||(r.account+' '+r.title).toLowerCase().includes(text)));
    if (!rows.length) return add(box,'p','没有符合条件的订阅','line muted');
    const t=add(box,'table','');
    const thead=add(t,'thead','');
    const head=add(thead,'tr','');
    for (const h of ['邮箱','方案','状态','下一检查日','最近提醒','']) add(head,'th',h);
    const tbody=add(t,'tbody','');
    for (const r of rows) {
      const line=add(tbody,'tr','');
      add(line,'td',r.account);add(line,'td',r.title);
      add(line,'td',phases[r.phase],r.phase==='paused'?'muted':r.phase==='retry'?(r.scope==='email'?'bad':'muted'):'');
      add(line,'td',r.due);add(line,'td',r.last?.replace(':monthly','（仅月度）')||'暂无记录');
      const cell=add(line,'td','');
      const b=add(cell,'button','查看并管理');
      b.onclick=()=>{
        pending={reveal:r.id};
        $('question').textContent=r.account+' · '+r.title+'：将显示完整邮箱并展开该邮箱的管理卡片，确认继续？';
        $('confirm').showModal();
      };
    }
    if (board.truncated) add(box,'p','仅显示前 1000 份方案。','line muted');
  }
  function showSystem(info) {
    const box=$('system');
    box.replaceChildren();
    const m=info.market;
    for (const [k,v,bad] of [
      ['最近调度完成',date(info.finished),!info.finished||Date.now()-info.finished>360000],
      ['最近调度开始',date(info.started),false],
      ['行情数据截至',m?.price||'未知',!m?.price||m.missing?.length>0],
      ['恐慌指数截至',m?.score||'未知',!m?.score],
      ['行情获取',m?.error?'失败（'+m.error+'）':'正常',!!m?.error],
      ['缺少行情',m?.missing?.length?m.missing.join('、'):'无',m?.missing?.length>0],
      ['确认邮件队列',info.queued+' 份 · 已尝试 '+info.processing,false],
      ['今日发信额度',info.used+' / 290 · 剩余 '+info.remaining,info.remaining<30],
      ['管理写入',info.writes?'已开启':'只读',false]]) {
      const row=add(box,'div','','sys-item');
      add(row,'span',k,'muted');add(row,'b',v,bad?'bad':'');
    }
  }
  async function api(path,body={}) {
    const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-DCA-Admin':'1'},
      body:JSON.stringify(body),redirect:'error',cache:'no-store'});
    if (!response.ok) throw Error(response.status===409?'未变更。任务可能已排队、刚刚补发过或方案已更新。':'请求失败，请刷新页面并核对权限。');
    return response.json();
  }
  function showSummary(info) {
    overview=info;
    $('access').textContent=info.writes?'管理员 · 可操作':'管理员 · 只读';
    const box=$('metrics');
    box.replaceChildren();
    const boxLink=$('mailbox');
    if (boxLink) {
      boxLink.hidden=!info.mailbox;
      if (info.mailbox) boxLink.href=info.mailbox;
    }
    const waiting=(info.processing||0)+(info.cooling||0);
    const retryAll=$('retry-all');
    if (retryAll) {
      retryAll.hidden=!info.writes || !waiting;
      retryAll.textContent='重试全部待发（'+waiting+'）';
    }
    for (const [title,value,note] of [
      ['订阅邮箱',info.people,info.plans+' 份方案 · 暂停 '+info.paused],
      ['启用方案',info.active,'单标的 '+info.single+' · 组合 '+info.portfolio+' · 日期 '+info.calendar],
      ['今日发信尝试',info.used+' / 290','剩余 '+info.remaining+' · '+resetTime()+' 重置'],
      ['今日发送失败',info.failed,'确认队列 '+info.queued+' · 待重试 '+waiting]]) {
      const cell=add(box,'div','');
      add(cell,'small',title);add(cell,'strong',value);add(cell,'small',note);
    }
    $('health').textContent='最近调度完成 '+date(info.finished)+'　可用行情截至 '+(info.market?.price||'未知')+'　恐慌指数截至 '+(info.market?.score||'未知')
      +(info.market?.error?'　行情获取失败（'+info.market.error+'）':'')
      +(info.market?.missing?.length?'　缺少行情 '+info.market.missing.join('、'):'');
    $('health').classList.toggle('bad', !info.market?.score || info.market.error || info.market.missing?.length || !info.finished || Date.now()-info.finished>360000);
    showSystem(info);
    if (!email && !board) events(info.events);
  }
  function action(parent,account,key,plan) {
    if (!overview.writes) return;
    const b=add(parent,'button',names[key],key==='delete'?'danger':'');
    b.onclick=()=>{
      pending={action:key,id:plan?.id,email,confirmed:true};
      $('question').textContent=account+' · '+(plan?.title||'当前邮箱')+'，确认'+names[key]+'？'+
        (key==='delete'?'此操作会删除该订阅及待发确认邮件，原管理链接将失效。':'');
      $('confirm').showModal();
    };
  }
  function showPlans(info) {
    const box=$('results');
    box.replaceChildren();
    $('clear').hidden=false;
    $('log-tabs').hidden=true;
    const row=add(box,'div','','row line');
    add(row,'h3',info.account+' · '+info.plans.length+' 份方案');
    add(row,'span','申请验证码 '+info.used+'/3 · 待验证 '+info.pending.length,'muted');
    if (info.used) action(row,info.account,'reset');
    for (const p of info.plans) {
      const card=add(box,'article','');
      const top=add(card,'div','','row');
      add(top,'h3',p.title);
      add(top,'span',p.paused?'已暂停':'已启用',p.paused?'muted':'ok');
      add(card,'p',p.settings);
      add(card,'p',p.items.map(i=>i.symbol+(i.weight?' '+i.weight+'% · 加投 '+i.fear+'N':'')).join('　'),'muted');
      add(card,'p','下一检查日 '+p.due+' · 最近正式提醒 '+(p.last?.replace(':monthly','（仅月度）')||'暂无记录'),'muted');
      const job=p.confirmation;
      const last=info.events.find(e=>e.kind==='confirmation' && e.scope===p.scope);
      if (p.retry>Date.now()) add(card,'p','正式提醒冷却或等待重试 · 最早重新检查 '+date(p.retry),'muted');
      add(card,'p','最近确认邮件 · '+(job?(job.attempts?'处理中或待重试 · 已尝试 '+job.attempts+' 次 · 最早重试 '+date(job.retryAt):'等待发送'):last?names[last.state]+' · '+date(last.at):'暂无记录'),'muted');
      const tools=add(card,'div','','tools');
      if (!job || job.attempts>0) action(tools,info.account,'resend',p);
      if (p.retry>Date.now()) action(tools,info.account,'retry',p);
      action(tools,info.account,p.paused?'resume':'pause',p);
      action(tools,info.account,'delete',p);
    }
    $('heading').textContent='该邮箱最近投递和操作';
    events(info.events);
  }
  async function run(task) {
    if (busy) return;
    busy=true;
    $('notice').textContent='';
    document.querySelectorAll('button').forEach(b=>b.disabled=true);
    try { await task(); }
    catch (e) { $('notice').textContent=e.message; $('notice').className='bad'; }
    finally { busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false); }
  }
  async function refresh() {
    const [info,data]=await Promise.allSettled([api('/summary'),api('/dashboard')]);
    if (info.status==='fulfilled') showSummary(info.value);
    if (data.status==='fulfilled') showBoard(data.value);
    if (info.status==='rejected') throw info.reason;
    if (data.status==='rejected') throw data.reason;
    if (email) showPlans(await api('/lookup',{email}));
  }
  function clear() {
    email='';$('address').value='';$('clear').hidden=true;$('results').replaceChildren();
    renderLogs();
  }
  $('search').onsubmit=e=>{
    e.preventDefault();
    const value=$('address').value.trim();
    run(async()=>{
      clear();
      if (!overview) await refresh();
      const info=await api('/lookup',{email:value});
      email=value;showPlans(info);
    });
  };
  $('clear').onclick=clear;
  $('refresh').onclick=()=>run(refresh);
  if ($('retry-all')) $('retry-all').onclick=()=>{
    const waiting=(overview?.processing||0)+(overview?.cooling||0);
    pending={action:'retry_all',confirmed:true};
    $('question').textContent='将清除当前 '+waiting+' 项待重试邮件的冷却时间，交由下一次定时调度立即重发，确认继续？';
    $('confirm').showModal();
  };
  $('cancel').onclick=()=>$('confirm').close();
  $('confirm').onclose=()=>{pending=null;};
  $('apply').onclick=()=>{
    const data=pending;
    $('confirm').close();
    if (data.reveal) return run(async()=>{
      const found=await api('/reveal',{id:data.reveal});
      const info=await api('/lookup',{email:found.email});
      $('address').value=found.email;
      email=found.email;showPlans(info);
    });
    run(async()=>{
      await api('/change',data);
      $('notice').className='ok';
      $('notice').textContent=data.action==='resend'?'确认邮件已加入队列。':
        data.action==='retry'||data.action==='retry_all'?'已清除冷却，将在下一次调度时立即重发。':'操作已完成。';
      await refresh();
    });
  };
  for (const b of document.querySelectorAll('#log-tabs button')) b.onclick=()=>{logTab=b.dataset.log;renderLogs();};
  for (const id of ['fscope','fphase']) $(id).onchange=renderSubs;
  $('ftext').oninput=renderSubs;
  run(refresh);
})();`;
