export const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>订阅管理 · DCA</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f6fa;color:#19374a;font:14px/1.6 system-ui,"PingFang SC",sans-serif}
main{max-width:1240px;margin:auto;padding:0 22px 52px}
.layout{display:grid;grid-template-columns:150px 1fr;gap:22px;align-items:start}.layout>*{min-width:0}
nav{position:sticky;top:12px;display:flex;flex-direction:column;gap:4px}
nav button{text-align:left;border-color:transparent;background:transparent}nav button.on{background:#19374a;color:white}
.pane[hidden]{display:none}select{font:inherit;border:1px solid #cedae3;border-radius:6px;background:white;padding:7px 10px;color:#19374a}
.bars{display:grid;grid-template-columns:70px 1fr auto;gap:6px 10px;align-items:center;font-size:12px;font-variant-numeric:tabular-nums}.bars p{grid-column:1/-1}
.bar{height:10px;border-radius:5px;background:#e4e9ef;overflow:hidden;display:flex}.bar i{display:block;height:100%}
.a{background:#116c5e}.f{background:#a1392c}.e{background:#9db4c4}.w{background:#d6a23a}.t{background:#19374a}
header,.row,.tools,form{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{border-bottom:1px solid #dbe3eb;padding:20px 0;margin-bottom:22px}
.logo{color:white;background:#19374a;border-radius:6px;padding:4px 9px;font-weight:750}
h1,h2,h3,p{margin:0}h1{font-size:19px}h2{font-size:16px}h3{font-size:15px}
small,.muted{color:#607487;font-size:12px}.push{margin-left:auto}
section,article,dialog{border:1px solid #dce4eb;background:white;border-radius:10px;padding:20px;margin:14px 0}
article{background:#fbfcfe;margin-bottom:0;padding:16px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.grid div{border-left:1px solid #dce4eb;padding-left:16px}.grid div:first-child{border:none;padding:0}
strong{display:block;font-size:26px;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.row{justify-content:space-between}.line{border-top:1px solid #e3e9ee;margin-top:16px;padding-top:12px}
input,button{font:inherit;border:1px solid #cedae3;border-radius:6px;background:white;padding:7px 13px;color:#19374a}
input{flex:1;min-width:0;font-size:16px}button{cursor:pointer;font-size:13px;font-weight:550}
button:disabled{opacity:.48;cursor:default}button:hover{border-color:#106376}
.primary{background:#19374a;color:white}.danger,.bad{color:#a1392c}.ok{color:#116c5e}
.tools,form{margin-top:12px;gap:8px}.scroll{overflow:auto}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:13px}
td,th{padding:10px 12px 10px 0;text-align:left;border-bottom:1px solid #e4e9ef;white-space:nowrap}
th{font-weight:500;color:#607487}#notice{margin:10px 0}dialog{margin:auto;color:#19374a;width:min(410px,92vw)}
dialog::backdrop{background:#19374a66}dialog p{margin:16px 0}
@media(max-width:650px){.layout{grid-template-columns:1fr}nav{position:static;flex-direction:row;overflow:auto}nav button{white-space:nowrap}main{padding:0 12px 24px}section{padding:14px}.grid{grid-template-columns:1fr 1fr}.grid div:nth-child(3){padding:0;border:0}.push{margin-left:0}header{gap:8px}strong{font-size:22px}.bars{grid-template-columns:48px 1fr}.bars span:nth-of-type(2n){grid-column:1/-1}.bars span:nth-of-type(2n):not(.bad){color:#607487}}
</style></head><body><main>
<header><span class="logo">DCA</span><h1>订阅管理</h1><small id="access" class="push">正在验证</small><button id="refresh">刷新</button></header>
<div id="notice" role="status"></div>
<div class="layout"><nav id="nav">
<button data-tab="home" class="on">总览</button><button data-tab="subs">订阅</button><button data-tab="calendar">发送日历</button>
<button data-tab="mail">邮件记录</button><button data-tab="system">系统状态</button><button data-tab="audit">操作日志</button></nav>
<div>
<div class="pane" data-pane="home"><section><div class="grid" id="metrics"></div><div class="line muted" id="health"></div></section>
<section><h2>近 14 天邮件趋势</h2><div id="trend" class="bars line"></div></section>
<section><div class="row"><h2>查询邮件订阅</h2><button id="clear" hidden>清除查询</button></div>
<form id="search" autocomplete="off"><input type="email" id="address" aria-label="完整邮箱地址" placeholder="输入完整邮箱地址" required maxlength="254"><button class="primary">查询</button></form>
<div id="results"></div></section>
<section><div class="row"><h2 id="heading">最近投递和操作</h2><small>保留 30 天 · 北京时间</small></div><div id="events" class="scroll"></div></section></div>
<div class="pane" data-pane="subs" hidden><section><div class="row"><h2>订阅列表</h2><small>邮箱默认脱敏，管理单条订阅须二次确认</small></div>
<div class="tools"><select id="fscope" aria-label="方案类型"><option value="">全部方案</option><option value="single">单标的</option><option value="portfolio">组合</option><option value="email">日期提醒</option></select>
<select id="fphase" aria-label="状态"><option value="">全部状态</option><option value="expected">预计</option><option value="waiting">等待行情</option><option value="task">已确定发送</option><option value="retry">冷却/重试中</option><option value="queued">确认邮件排队</option><option value="paused">已暂停</option></select>
<input id="ftext" aria-label="按脱敏邮箱或方案筛选" placeholder="筛选脱敏邮箱或方案" maxlength="60"></div>
<div id="subs" class="scroll"></div></section></div>
<div class="pane" data-pane="calendar" hidden><section><div class="row"><h2>未来 30 天发送日历</h2><small>按美东交易日 · 日发信额度 290</small></div><div id="calendar" class="bars line"></div>
<p class="muted line">预计：日期未到，仅为计划日；等待行情：已到检查日，待行情信号；已确定：日期提醒或确认邮件已排入发送。预计数是上限估算，不含验证码和确认邮件占用的额度。</p></section></div>
<div class="pane" data-pane="mail" hidden><section><div class="row"><h2>邮件记录</h2><small>近 100 条 · 保留 30 天 · 北京时间</small></div><div id="mail" class="scroll"></div>
<p class="muted line">SMTP 已接收表示发件服务器已收下邮件，收件箱状态未知。未记录的历史投递无法追溯。</p></section></div>
<div class="pane" data-pane="system" hidden><section><h2>系统状态</h2><div id="system" class="line"></div></section></div>
<div class="pane" data-pane="audit" hidden><section><div class="row"><h2>操作日志</h2><small>管理员操作 · 近 100 条</small></div><div id="audit" class="scroll"></div></section></div>
</div></div>
<dialog id="confirm"><h2>确认操作</h2><p id="question"></p><div class="tools"><button id="cancel">返回</button><button class="primary" id="apply">确认</button></div></dialog>
</main><script src="/app.js" defer></script></body></html>`;

export const client = String.raw`(() => {
  'use strict';
  const $ = id=>document.getElementById(id);
  const scope = name=>name==='email'?'日期提醒':name==='email:portfolio'?'组合定投':name.replace(/^email:/,'');
  const date = value=>value ? new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '暂无记录';
  const phases = {expected:'预计',waiting:'等待行情',task:'已确定发送',retry:'冷却/重试中',queued:'确认邮件排队',paused:'已暂停'};
  const names = {verification:'验证码',confirmation:'确认邮件',signal:'策略信号',calendar:'日期提醒',admin:'管理操作',
    resend:'补发确认邮件',pause:'暂停',resume:'恢复',delete:'取消订阅',reset:'重置验证码申请额度',
    accepted:'SMTP 已接收',failed:'发送失败',applied:'已执行',quota:'发信额度已用完'};
  function add(parent,tag,text,cls='') {
    const e=document.createElement(tag);
    e.textContent=text;
    e.className=cls;
    parent.append(e);
    return e;
  }
  let email='', overview, board, pending, busy=false;
  function events(rows,box=$('events')) {
    box.replaceChildren();
    if (!rows.length) return add(box,'p','暂无记录','line muted');
    const t=add(box,'table','');
    const tr=add(t,'tr','');
    for (const h of ['时间','方案','类型','状态','详情']) add(tr,'th',h);
    for (const row of rows) {
      const line=add(t,'tr','');
      add(line,'td',date(row.at));
      add(line,'td',scope(row.scope));
      add(line,'td',names[row.kind]);
      add(line,'td',names[row.state],row.state==='failed'?'bad':'ok');
      add(line,'td',[row.kind==='confirmation'?'第 '+row.attempt+' 次':'',names[row.detail]||row.detail].filter(Boolean).join(' · ')||'—');
    }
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
      const key=new Date(r.day*86400000).toISOString().slice(5,10);
      const d=days.get(key)||{a:0,f:0};d[r.state==='failed'?'f':'a']+=r.n;days.set(key,d);
    }
    bars($('trend'),[...days].map(([label,d])=>({label,total:d.a+d.f,parts:[[d.a,'a'],[d.f,'f']],note:'接收 '+d.a+' · 失败 '+d.f,warn:d.f>0})));
    bars($('calendar'),info.calendar.map(d=>({label:d.date.slice(5),total:Math.max(d.total,1),parts:[[d.task,'t'],[d.waiting,'w'],[d.expected,'e']],
      note:d.total+' 封 · 预计 '+d.expected+' · 等待行情 '+d.waiting+' · 已确定 '+d.task+(d.warn?' · 接近额度上限':''),warn:d.warn})));
    if (!info.calendar.length) add($('calendar'),'p','未来 30 天没有计划发送','muted');
    if (info.overdue) add($('calendar'),'p','其中含 '+info.overdue+' 份检查日已过的方案，已计入今日待处理。','muted line');
    renderSubs();
    events(info.mail,$('mail'));
    events(info.audit,$('audit'));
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
    const head=add(t,'tr','');
    for (const h of ['邮箱','方案','状态','下一检查日','最近提醒','']) add(head,'th',h);
    for (const r of rows) {
      const line=add(t,'tr','');
      add(line,'td',r.account);add(line,'td',r.title);
      add(line,'td',phases[r.phase],r.phase==='paused'?'muted':r.phase==='retry'?(r.scope==='email'?'bad':'muted'):'');
      add(line,'td',r.due);add(line,'td',r.last?.replace(':monthly','（仅月度）')||'暂无记录');
      const cell=add(line,'td','');
      const b=add(cell,'button','查看并管理');
      b.onclick=()=>{
        pending={reveal:r.id};
        $('question').textContent=r.account+' · '+r.title+'：将显示完整邮箱并进入该邮箱的管理页，确认继续？';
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
      const row=add(box,'div','','row line');
      add(row,'span',k,'muted');add(row,'strong',v,bad?'bad':'').style.fontSize='15px';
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
    for (const [title,value,note] of [
      ['订阅邮箱',info.people,info.plans+' 份方案 · 暂停 '+info.paused],
      ['启用方案',info.active,'全部单标的 '+info.single+' · 组合 '+info.portfolio+' · 日期 '+info.calendar],
      ['今日发信尝试',info.used+' / 290','剩余 '+info.remaining+' · 08:00 重置'],
      ['今日发送失败',info.failed,'确认队列 '+info.queued+' · 已尝试 '+info.processing]]) {
      const cell=add(box,'div','');
      add(cell,'small',title);add(cell,'strong',value);add(cell,'small',note);
    }
    $('health').textContent='最近调度完成 '+date(info.finished)+'　可用行情截至 '+(info.market?.price||'未知')+'　恐慌指数截至 '+(info.market?.score||'未知')
      +(info.market?.error?'　行情获取失败（'+info.market.error+'）':'')
      +(info.market?.missing?.length?'　缺少行情 '+info.market.missing.join('、'):'');
    $('health').classList.toggle('bad', !info.market?.score || info.market.error || info.market.missing?.length || !info.finished || Date.now()-info.finished>360000);
    showSystem(info);
    if (!email) events(info.events);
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
      if (p.retry>Date.now()) add(card,'p','正式提醒正在处理或等待重试 · 最早重新检查 '+date(p.retry),'muted');
      add(card,'p','同类方案最近确认邮件（近 100 条记录） · '+(job?(job.attempts?'处理中或待重试 · 已尝试 '+job.attempts+' 次 · 最早重试 '+date(job.retryAt):'等待发送'):last?names[last.state]+' · '+date(last.at):'暂无记录'),'muted');
      const tools=add(card,'div','','tools');
      if (!job) action(tools,info.account,'resend',p);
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
    $('heading').textContent='最近投递和操作';
    if (overview) events(overview.events);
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
  $('cancel').onclick=()=>$('confirm').close();
  $('confirm').onclose=()=>{pending=null;};
  $('apply').onclick=()=>{
    const data=pending;
    $('confirm').close();
    if (data.reveal) return run(async()=>{
      const found=await api('/reveal',{id:data.reveal});
      const info=await api('/lookup',{email:found.email});
      $('address').value=found.email;
      email=found.email;showPlans(info);tab('home');
    });
    run(async()=>{
      await api('/change',data);
      $('notice').className='ok';
      $('notice').textContent=data.action==='resend'?'确认邮件已加入队列。':'操作已完成。';
      await refresh();
    });
  };
  function tab(name) {
    for (const b of document.querySelectorAll('#nav button')) b.classList.toggle('on',b.dataset.tab===name);
    for (const p of document.querySelectorAll('.pane')) p.hidden=p.dataset.pane!==name;
  }
  for (const b of document.querySelectorAll('#nav button')) b.onclick=()=>tab(b.dataset.tab);
  for (const id of ['fscope','fphase']) $(id).onchange=renderSubs;
  $('ftext').oninput=renderSubs;
  run(refresh);
})();`;
