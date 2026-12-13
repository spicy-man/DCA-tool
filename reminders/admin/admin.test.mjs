import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import worker from './worker.mjs';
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
  assert.equal(board.mail.length,2);
  db.prepare("UPDATE plans SET due='2999-01-01' WHERE channel='email:QQQ'").run();
  assert.equal((await (await post('/dashboard',{},config)).json()).subscribers.find(r=>r.scope==='email:QQQ').phase,'expected');
  const id=by('email:QQQ').id;
  assert.deepEqual(await (await post('/reveal',{id},config)).json(),{email});
  assert.equal((await post('/reveal',{id:'nope'},config)).status,400);
  assert.equal((await post('/reveal',{},config)).status,400);
  assert.equal((await post('/reveal',{id},{...config,ADMIN_WRITES:'off'})).status,200);
});

test('发送日历按检查日统计，排队和重试不虚增，暂停和过期单独处理',async t=>{
  const {db,config}=fixture(t);
  const {nyDate}=await import('../../public/js/domain/trading-calendar.mjs');
  const now=Date.now(),today=nyDate(now),later=nyDate(now+5*86400000),far=nyDate(now+40*86400000);
  db.prepare("UPDATE plans SET due=? WHERE channel='email:QQQ'").run(later);
  db.prepare("UPDATE plans SET due=?,retryAt=? WHERE channel='email:portfolio'").run(today,now+60000);
  db.prepare("UPDATE plans SET due='2000-01-01' WHERE channel='email'").run();
  db.prepare('INSERT INTO confirmations(token) VALUES(?)').run(token);
  let board=await (await post('/dashboard',{},config)).json();
  assert.deepEqual(board.calendar.map(d=>[d.date,d.expected,d.waiting,d.task]),[[today,0,1,0],[later,1,0,0]]);
  assert.equal(board.overdue,1);
  assert.equal(board.subscribers.find(r=>r.scope==='email:portfolio').phase,'retry');
  db.prepare("UPDATE plans SET paused=1 WHERE channel='email:QQQ'").run();
  db.prepare("UPDATE plans SET due=? WHERE channel='email:portfolio'").run(far);
  board=await (await post('/dashboard',{},config)).json();
  assert.deepEqual(board.calendar,[]);
  assert.equal(board.subscribers.find(r=>r.scope==='email:QQQ').phase,'paused');
  assert.equal(board.truncated,false);
});
