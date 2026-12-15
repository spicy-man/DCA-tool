import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import worker from './worker.mjs';
import { page, client } from './view.mjs';
import { digest, deliveryEvent } from '../history.mjs';

const issuer='https://demo.cloudflareaccess.com', audience='1'.repeat(64), origin='https://admin.example.org';
const owner='admin@example.org', email='subscriber@example.org', token='e'.repeat(32);
const keys=await generateKeyPair('RS256');
const cert={...await exportJWK(keys.publicKey),kid:'test',alg:'RS256'};
const sign=(claims={},key=keys.privateKey)=>new SignJWT({iss:issuer,aud:[audience],email:owner,type:'app',sub:'user',
  exp:Math.floor(Date.now()/1000)+300,...claims}).setIssuedAt().setProtectedHeader({alg:'RS256',kid:'test'}).sign(key);
const jwt=await sign();
const env={ADMIN_ORIGIN:origin,ACCESS_ISSUER:issuer,ACCESS_AUD:audience,ADMIN_EMAIL:owner};
const get=(path,token=jwt,config=env)=>worker.fetch(new Request(origin+path,{headers:{'Cf-Access-Jwt-Assertion':token}}),config);
const post=(path,body,config,extra={})=>{
  const text=JSON.stringify(body);
  return worker.fetch(new Request(origin+path,{method:'POST',body:text,headers:{
    'Cf-Access-Jwt-Assertion':jwt,Origin:origin,'X-DCA-Admin':'1','Content-Type':'application/json','Content-Length':String(Buffer.byteLength(text)),...extra
  }}),config);
};

test.before(t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    if (String(url).endsWith('/reminder-signals.json')) return Response.json({version:1,assets:{QQQ:{'2026-12-11':{}}},scores:[]});
    assert.equal(String(url),issuer+'/cdn-cgi/access/certs');
    return Response.json({keys:[cert]});
  });
});

test('只接受指定管理员、签发方、应用和有效签名',async()=>{
  const badKey=await generateKeyPair('RS256');
  for (const bad of ['', 'invalid',await sign({},badKey.privateKey),await sign({exp:1}),
    await sign({iss:'https://other.cloudflareaccess.com'}),await sign({aud:['bad']}),
    await sign({email:'other@example.org'}),await sign({type:'org'}),await sign({sub:''})]) {
    assert.equal((await get('/',bad)).status,403);
  }
  for (const field of Object.keys(env)) assert.equal((await get('/',jwt,{...env,[field]:''})).status,403);
  assert.equal((await get('/',jwt,{...env,ADMIN_ORIGIN:'https://different.example.org'})).status,403);
  assert.equal((await get('/',await sign({email:''}),{...env,ADMIN_EMAIL:' '})).status,403);
  assert.equal((await get('/app.js','')).status,403);
  for (const path of ['/summary','/lookup','/change']) {
    const result=await post(path,{email},env,{'Cf-Access-Jwt-Assertion':await sign({email:'other@example.org'})});
    assert.equal(result.status,403);
    assert.equal(result.headers.has('Access-Control-Allow-Origin'),false);
  }
  const ui=await get('/');
  assert.equal(ui.status,200);
  assert.match(ui.headers.get('cache-control'),/no-store/);
  assert.match(ui.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await get('/?email=private')).status,404);
  assert.equal((await get('/change')).status,404);
});

test('跨站、缺少确认、默认只读和不合法请求不能写库',async()=>{
  const data={action:'reset',email,confirmed:true};
  const write={...env,ADMIN_WRITES:'on'};
  for(const headers of [{Origin:'https://other.example.org'},{'X-DCA-Admin':''},{'Content-Type':'text/plain'},{'Cf-Access-Jwt-Assertion':''}]) {
    assert.equal((await post('/change',data,write,headers)).status,403);
  }
  assert.equal((await post('/change',data,env)).status,403);
  assert.equal((await post('/change',{...data,confirmed:false},write)).status,403);
  assert.equal((await post('/lookup',{email:'invalid'},env)).status,400);
  assert.equal((await post('/lookup',{email},env,{'Content-Length':'3000'})).status,413);
});

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
  db.exec('PRAGMA foreign_keys=ON');
  const insert=db.prepare("INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,25,'zh','2026-12-14')");
  const strategy={kind:'single',strategy:'kdFear',total:12345,tierFactor:1.5,buyDay:25,fearThreshold:10,items:[{symbol:'QQQ',weight:100,fearCount:1}]};
  insert.run(token,'email:QQQ',email,JSON.stringify(strategy));
  insert.run('a'.repeat(32),'email:portfolio',email,JSON.stringify({...strategy,kind:'portfolio'}));
  insert.run('b'.repeat(32),'email','other@example.org','["SPY"]');
  const DB={
    prepare(sql){
      const statement=db.prepare(sql);
      const wrap=(...args)=>({first:()=>statement.get(...args),all:()=>({results:statement.all(...args)}),run:()=>{
        const total=()=>db.prepare('SELECT total_changes() AS n').get().n;
        const before=total();
        statement.run(...args);
        return {meta:{changes:total()-before}};
      }});
      return {...wrap(),bind:wrap};
    },
    batch:statements=>statements.map(st=>st.run())
  };
  return {db,config:{...env,DB,ADMIN_WRITES:'on'}};
}

test('汇总和查询脱敏，补发只排单一计划，重复、跨邮箱和过期操作被拒绝',async t=>{
  const {db,config}=fixture(t);
  await deliveryEvent(config, Date.now(), email,{scope:'email:QQQ',kind:'confirmation'},'accepted');
  const info=await (await post('/summary',{},config)).json();
  assert.deepEqual([info.people,info.plans,info.single,info.portfolio,info.calendar],[2,3,1,1,1]);
  assert.equal(info.market.price,'2026-12-11');
  assert.deepEqual(info.market.missing,['SPY','VGT','SMH','BRK-B']);
  const find=async()=> (await post('/lookup',{email},config)).json();
  const hit=await find();
  assert.equal(hit.plans.length,2);
  assert.equal(hit.events[0].state,'accepted');
  for(const field of [token,email,'12345','other@example.org','/manage#']) assert.ok(!JSON.stringify([hit,info]).includes(field));
  const id=hit.plans.find(p=>p.scope==='email:QQQ').id;
  const act=(action,opts={})=>post('/change',{email,action,id,confirmed:true,...opts},config);
  assert.equal((await act('resend',{email:'other@example.org'})).status,400);
  assert.equal((await act('resend')).status,200);
  assert.equal(db.prepare('SELECT token FROM confirmations').get().token,token);
  assert.equal((await act('resend')).status,409);
  db.exec('DELETE FROM confirmations');
  assert.equal((await act('resend')).status,409);
  assert.equal((await act('pause')).status,200);
  assert.equal((await act('delete')).status,400);
  const paused=(await find()).plans.find(p=>p.paused);
  assert.equal((await act('resume',{id:paused.id})).status,200);
  db.prepare('INSERT INTO confirmations(token) VALUES(?)').run(token);
  assert.equal((await act('delete')).status,200);
  assert.equal(db.prepare('SELECT * FROM confirmations').get(),undefined);
  assert.equal((await find()).plans.length,1);
  assert.equal(db.prepare("SELECT count(*) n FROM reminder_events WHERE kind='admin'").get().n,4);
});

test('额度重置只影响目标邮箱当天的申请计数',async t=>{
  const {config,db}=fixture(t);
  const today=Math.floor(Date.now()/86400000);
  const key='address:'+await digest(email)+':'+today;
  for (const name of [key,'mail:'+today,'verify:'+today,'ip:local','otp:example']) db.prepare('INSERT INTO limits_daily VALUES (?,3,9999999999999)').run(name);
  assert.equal((await post('/change',{email,action:'reset',confirmed:true},config)).status,200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM limits_daily').get().n,4);
  assert.equal(db.prepare('SELECT * FROM limits_daily WHERE bucket=?').get(key),undefined);
});

test('失败冷却中的确认邮件和正式提醒支持单条与一键立即重试',async t=>{
  const {db,config}=fixture(t);
  const now=Date.now();
  const port='a'.repeat(32), cal='b'.repeat(32);
  db.prepare('INSERT INTO confirmations(token,retryAt,attempts) VALUES (?,?,2)').run(token,now+900000);
  db.prepare('INSERT INTO confirmations(token,retryAt,attempts) VALUES (?,?,0)').run(port,0);
  db.prepare('UPDATE plans SET retryAt=? WHERE token=?').run(now+1800000,token);
  db.prepare('UPDATE plans SET retryAt=?,paused=1 WHERE token=?').run(now+1800000,cal);

  const info=await (await post('/summary',{},config)).json();
  assert.equal(info.processing,1);
  assert.equal(info.cooling,1);

  const hit=await (await post('/lookup',{email},config)).json();
  const qqqId=hit.plans.find(p=>p.scope==='email:QQQ').id;
  const portId=hit.plans.find(p=>p.scope==='email:portfolio').id;

  assert.equal((await post('/change',{email,action:'resend',id:portId,confirmed:true},config)).status,409);
  assert.equal((await post('/change',{email,action:'resend',id:qqqId,confirmed:true},config)).status,200);
  assert.deepEqual({...db.prepare('SELECT retryAt,attempts FROM confirmations WHERE token=?').get(token)},{retryAt:0,attempts:0});
  assert.equal((await post('/change',{email,action:'resend',id:qqqId,confirmed:true},config)).status,409);

  assert.equal((await post('/change',{email,action:'retry',id:portId,confirmed:true},config)).status,409);
  assert.equal((await post('/change',{email,action:'retry',id:qqqId,confirmed:true},config)).status,200);
  assert.equal(db.prepare('SELECT retryAt FROM plans WHERE token=?').get(token).retryAt,0);
  assert.equal((await post('/change',{email,action:'retry',id:qqqId,confirmed:true},config)).status,409);

  db.prepare('UPDATE confirmations SET retryAt=?,attempts=3 WHERE token=?').run(now+3600000,token);
  db.prepare('UPDATE plans SET retryAt=? WHERE token=?').run(now+1800000,port);
  assert.equal((await post('/change',{action:'retry_all',confirmed:true},config)).status,200);
  assert.deepEqual({...db.prepare('SELECT retryAt,attempts FROM confirmations WHERE token=?').get(token)},{retryAt:0,attempts:0});
  assert.equal(db.prepare('SELECT retryAt FROM plans WHERE token=?').get(port).retryAt,0);
  assert.ok(db.prepare('SELECT retryAt FROM plans WHERE token=?').get(cal).retryAt>now);
  assert.equal((await post('/change',{action:'retry_all',confirmed:true},config)).status,409);
});

test('行情获取失败时返回具体原因',async t=>{
  const {config}=fixture(t);
  const original=globalThis.fetch;
  const run=async impl=>{
    globalThis.fetch=async url=>String(url).endsWith('/reminder-signals.json')?impl():original(url);
    try { return (await (await post('/summary',{},config)).json()).market; } finally { globalThis.fetch=original; }
  };
  assert.equal((await run(()=>new Response('x',{status:503}))).error,'HTTP 503');
  assert.equal((await run(()=>Response.json({version:1})) ).error,'数据格式不符');
  assert.equal((await run(()=>new Response('not json'))).error,'解析失败');
  assert.equal((await run(()=>{throw new TypeError('fail');})).error,'网络失败');
  assert.equal((await run(()=>{throw new DOMException('t','TimeoutError');})).error,'请求超时');
  const seen=[];
  const prevFetch=globalThis.fetch;
  globalThis.fetch=async url=>{seen.push(String(url));return Response.json({version:1,assets:{QQQ:{'2026-12-11':{}}},scores:[]});};
  try {
    await post('/summary',{},{...config,DATA_URL:'https://dca-data.example.workers.dev/'});
  } finally { globalThis.fetch=prevFetch; }
  assert.equal(seen.at(-1),'https://dca-data.example.workers.dev/reminder-signals.json');
  const bound=[];
  const res=await (await post('/summary',{},{...config,DATA:{fetch:async req=>{
    bound.push(req.url);
    return Response.json({version:1,assets:{QQQ:{'2026-12-12':{}}},scores:[{date:'2026-12-12',score:20}]});
  }}})).json();
  assert.deepEqual(bound,['https://dca-data/reminder-signals.json']);
  assert.equal(res.market.price,'2026-12-12');
  assert.equal(res.market.score,'2026-12-12');
  assert.equal(res.mailbox,null);
  assert.equal((await (await post('/summary',{},{...config,MAILBOX_URL:'javascript:alert(1)'})).json()).mailbox,null);
  assert.equal((await (await post('/summary',{},{...config,MAILBOX_URL:'http://mail.example.com/'})).json()).mailbox,null);
  assert.equal((await (await post('/summary',{},{...config,MAILBOX_URL:'https://mail.example.com/'})).json()).mailbox,'https://mail.example.com/');
});

test('总览数据默认脱敏，区分预计、等待行情和已确定任务，完整邮箱仅按单条引用返回',async t=>{
  const {db,config}=fixture(t);
  const day=Date.now();
  db.prepare("UPDATE plans SET due='2000-01-01' WHERE channel='email:QQQ'").run();
  db.prepare("UPDATE plans SET due='2000-01-01' WHERE channel='email'").run();
  db.prepare('INSERT INTO confirmations(token) VALUES(?)').run('a'.repeat(32));
  await deliveryEvent(config,day,email,{scope:'email:QQQ',kind:'confirmation'},'accepted');
  await deliveryEvent(config,day,email,{scope:'email:QQQ',kind:'confirmation'},'failed');
  const board=await (await post('/dashboard',{},config)).json();
  const text=JSON.stringify(board);
  for (const secret of [token,email,'other@example.org','12345']) assert.ok(!text.includes(secret));
  const by=scope=>board.subscribers.find(r=>r.scope===scope);
  assert.equal(by('email:QQQ').phase,'waiting');
  assert.equal(by('email').phase,'task');
  assert.equal(by('email:portfolio').phase,'queued');
  assert.match(by('email').account,/^o\*\*\*@example\.org$/);
  assert.equal(board.trend.reduce((n,r)=>n+r.n,0),2);
  assert.match(board.trend[0].day,/^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!page.includes('北京时间') && !client.includes('Asia/Shanghai'));
  assert.equal(board.mail.length,2);
  db.prepare("UPDATE plans SET due='2999-01-01' WHERE channel='email:QQQ'").run();
  assert.equal((await (await post('/dashboard',{},config)).json()).subscribers.find(r=>r.scope==='email:QQQ').phase,'expected');
  const id=by('email:QQQ').id;
  assert.deepEqual(await (await post('/reveal',{id},config)).json(),{email});
  assert.equal((await post('/reveal',{id:'nope'},config)).status,400);
  assert.equal((await post('/reveal',{},config)).status,400);
  assert.equal((await post('/reveal',{id},{...config,ADMIN_WRITES:'off'})).status,200);
});

test('发送日历按检查日统计，排队和重试不虚增，逾期归入今天且保留计数提示',async t=>{
  const {db,config}=fixture(t);
  const {nyDate}=await import('../../public/js/domain/trading-calendar.mjs');
  const now=Date.now(),today=nyDate(now),later=nyDate(now+5*86400000),far=nyDate(now+40*86400000);
  db.prepare("UPDATE plans SET due=? WHERE channel='email:QQQ'").run(later);
  db.prepare("UPDATE plans SET due=?,retryAt=? WHERE channel='email:portfolio'").run(today,now+60000);
  db.prepare("UPDATE plans SET due='2000-01-01' WHERE channel='email'").run();
  db.prepare('INSERT INTO confirmations(token) VALUES(?)').run(token);
  let board=await (await post('/dashboard',{},config)).json();
  assert.deepEqual(board.calendar.map(d=>[d.date,d.expected,d.waiting,d.task]),[[today,0,1,1],[later,1,0,0]]);
  assert.equal(board.overdue,1);
  assert.equal(board.subscribers.find(r=>r.scope==='email:portfolio').phase,'retry');
  db.prepare("UPDATE plans SET paused=1 WHERE channel='email:QQQ'").run();
  db.prepare("UPDATE plans SET due=? WHERE channel='email:portfolio'").run(far);
  board=await (await post('/dashboard',{},config)).json();
  assert.deepEqual(board.calendar.map(d=>[d.date,d.expected,d.waiting,d.task]),[[today,0,0,1]]);
  db.prepare("UPDATE plans SET paused=1 WHERE channel='email'").run();
  board=await (await post('/dashboard',{},config)).json();
  assert.deepEqual(board.calendar,[]);
  assert.equal(board.overdue,0);
  assert.equal(board.subscribers.find(r=>r.scope==='email:QQQ').phase,'paused');
  assert.equal(board.truncated,false);
});

test('坏数据容错、方案暂停后仍可 reveal 且不写日志、1000 行截断与排序稳定',async t=>{
  const {db,config}=fixture(t);
  db.prepare("UPDATE plans SET symbols='{bad json' WHERE channel='email:QQQ'").run();
  const first=await (await post('/dashboard',{},config)).json();
  assert.equal(first.subscribers.find(r=>r.scope==='email:QQQ').title,'未知方案');
  const qqqId=first.subscribers.find(r=>r.scope==='email:QQQ').id;
  db.prepare("UPDATE plans SET paused=1 WHERE channel='email:QQQ'").run();
  assert.deepEqual(await (await post('/reveal',{id:qqqId},{...config,ADMIN_WRITES:'off'})).json(),{email});
  assert.equal(db.prepare("SELECT count(*) n FROM reminder_events WHERE kind='admin'").get().n,0);
  const insert=db.prepare("INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,25,'zh','2026-12-14')");
  for (let i=0;i<1002;i++) {
    const pad=String(i).padStart(4,'0');
    insert.run('t'.repeat(28)+pad,'email:SYM'+pad,'same@example.org','["SPY"]');
  }
  const large=await (await post('/dashboard',{},config)).json();
  assert.equal(large.subscribers.length,1000);
  assert.equal(large.truncated,true);
  const scopes=large.subscribers.filter(r=>r.account==='s***@example.org').map(r=>r.scope);
  assert.deepEqual(scopes,[...scopes].sort());
});

test('前端单页筛选、日志切换与就地查看并管理流程（失败不污染输入框）',async()=>{
  class Elem {
    constructor(tag,id='',attrs={}) {
      this.tag=tag;this.id=id;this.attrs=attrs;this.dataset={};this.children=[];this.textContent='';this.value='';
      this.hidden=false;this.disabled=false;this.className='';this.style={};this.open=false;
      this.classList={toggle:(c,on)=>{
        const set=new Set(this.className.split(/\s+/).filter(Boolean));
        if (on) set.add(c); else set.delete(c);
        this.className=[...set].join(' ');
      }};
    }
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){this.children=[...nodes];}
    showModal(){this.open=true;}
    close(){this.open=false;this.onclose?.();}
    all(pred,out=[]){if(pred(this))out.push(this);for(const c of this.children)c.all(pred,out);return out;}
  }
  const byId=new Map();
  const mk=(tag,id='',attrs={})=>{const e=new Elem(tag,id,attrs);if(id)byId.set(id,e);return e;};
  const root=mk('div');
  const logTabs=mk('div','log-tabs');
  for (const name of ['mail','audit']) {
    const b=mk('button');b.dataset.log=name;if(name==='mail')b.className='on';logTabs.append(b);
  }
  root.append(logTabs);
  for (const id of ['access','mailbox','retry-all','refresh','notice','metrics','health','trend','clear','search','address','results',
    'heading','events','fscope','fphase','ftext','subs','calendar','system','confirm','question','cancel','apply']) {
    root.append(mk(id==='confirm'?'dialog':id==='retry-all'?'button':id==='mailbox'?'a':'div',id));
  }
  let failLookup=false;
  const changes=[];
  const fetchMock=async (path,init={})=>{
    if (path==='/summary') return {ok:true,status:200,json:async()=>({people:2,plans:3,active:2,paused:1,single:1,portfolio:1,calendar:1,
      used:1,remaining:289,queued:1,processing:1,cooling:1,failed:1,started:Date.now(),finished:Date.now(),events:[],writes:true,
      mailbox:'https://mail.example.com/',market:{price:'2026-12-11',score:'2026-12-11',missing:[]}})};
    if (path==='/dashboard') return {ok:true,status:200,json:async()=>({today:'2026-12-13',truncated:false,overdue:1,limit:232,
      trend:[],calendar:[{date:'2026-12-13',expected:0,waiting:1,task:1,total:2,warn:false}],
      mail:[{at:Date.now(),scope:'email:QQQ',kind:'signal',state:'accepted',detail:'',attempt:1}],
      audit:[{at:Date.now(),scope:'email:QQQ',kind:'admin',state:'applied',detail:'pause',attempt:1}],
      subscribers:[
        {id:'id-qqq',account:'a***@example.org',scope:'email:QQQ',paused:false,phase:'waiting',due:'2026-12-13',last:null,retry:0,title:'QQQ 恐慌加投'},
        {id:'id-port',account:'b***@example.org',scope:'email:portfolio',paused:true,phase:'paused',due:'2026-12-20',last:null,retry:0,title:'组合定投'},
        {id:'id-cal',account:'c***@example.org',scope:'email',paused:false,phase:'task',due:'2026-12-13',last:null,retry:0,title:'日期提醒'}
      ]})};
    if (path==='/reveal') return {ok:true,status:200,json:async()=>({email:'alice@example.org'})};
    if (path==='/lookup') {
      if (failLookup) return {ok:false,status:503,json:async()=>({})};
      return {ok:true,status:200,json:async()=>({account:'a***@example.org',used:0,pending:[],events:[],plans:[
        {id:'ref-qqq',scope:'email:QQQ',paused:false,due:'2026-12-13',last:null,retry:Date.now()+600000,title:'QQQ 恐慌加投',settings:'每25日',items:[{symbol:'QQQ',weight:100,fear:1}],confirmation:{attempts:1,retryAt:Date.now()+300000}}
      ]})};
    }
    if (path==='/change') {
      changes.push(JSON.parse(init.body));
      return {ok:true,status:200,json:async()=>({ok:true})};
    }
    return {ok:false,status:404,json:async()=>({})};
  };
  const document={
    getElementById:id=>byId.get(id),
    createElement:tag=>new Elem(tag),
    querySelectorAll:sel=>{
      if (sel==='button') return root.all(e=>e.tag==='button');
      if (sel==='#log-tabs button') return logTabs.children;
      return [];
    }
  };
  vm.runInNewContext(client,{document,fetch:fetchMock,Date,Math,Map,Set,Array,Object,Promise,Error,JSON});
  await new Promise(r=>setTimeout(r,10));
  assert.equal(byId.get('heading').textContent,'最近投递记录');
  assert.equal(byId.get('mailbox').hidden,false);
  assert.equal(byId.get('mailbox').href,'https://mail.example.com/');
  assert.match(byId.get('health').textContent,/E[SD]T/);
  assert.match(byId.get('metrics').all(e=>e.tag==='small').map(e=>e.textContent).join(' '),/(19|20):00 E[SD]T 重置/);
  logTabs.children[1].onclick();
  assert.equal(byId.get('heading').textContent,'管理员操作日志');
  logTabs.children[0].onclick();
  assert.equal(byId.get('heading').textContent,'最近投递记录');
  assert.equal(byId.get('mailbox').hidden,false);
  assert.equal(byId.get('mailbox').href,'https://mail.example.com/');

  const subRows=()=>byId.get('subs').all(e=>e.tag==='tr').slice(1);
  assert.equal(subRows().length,3);
  byId.get('fscope').value='single';byId.get('fscope').onchange();
  assert.equal(subRows().length,1);
  byId.get('fscope').value='';byId.get('fphase').value='paused';byId.get('fphase').onchange();
  assert.equal(subRows().length,1);
  byId.get('fphase').value='';byId.get('ftext').value='日期';byId.get('ftext').oninput();
  assert.equal(subRows().length,1);
  byId.get('ftext').value='';byId.get('ftext').oninput();
  assert.equal(subRows().length,3);

  failLookup=true;
  subRows()[0].all(e=>e.tag==='button')[0].onclick();
  assert.equal(byId.get('confirm').open,true);
  byId.get('apply').onclick();
  await new Promise(r=>setTimeout(r,10));
  assert.equal(byId.get('address').value,'');
  assert.equal(byId.get('notice').className,'bad');

  failLookup=false;
  subRows()[0].all(e=>e.tag==='button')[0].onclick();
  byId.get('apply').onclick();
  await new Promise(r=>setTimeout(r,10));
  assert.equal(byId.get('address').value,'alice@example.org');
  assert.equal(byId.get('log-tabs').hidden,true);
  assert.equal(byId.get('results').all(e=>e.tag==='article').length,1);
  const cardButtons=byId.get('results').all(e=>e.tag==='button').map(b=>b.textContent);
  assert.ok(cardButtons.includes('补发确认邮件'));
  assert.ok(cardButtons.includes('立即重试'));
  assert.equal(byId.get('retry-all').hidden,false);
  assert.equal(byId.get('retry-all').textContent,'重试全部待发（2）');
  byId.get('retry-all').onclick();
  assert.equal(byId.get('confirm').open,true);
  byId.get('apply').onclick();
  await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(changes.at(-1),{action:'retry_all',confirmed:true});
  byId.get('clear').onclick();
  assert.equal(byId.get('address').value,'');
  assert.equal(byId.get('log-tabs').hidden,false);
});
