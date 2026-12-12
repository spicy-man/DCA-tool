import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdir,mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {refreshAll,recoverSentiment,parseCNN,CNN_URL,ARCHIVE_URL} from '../server/updater.mjs';
import {withDataLock} from '../server/storage.mjs';
import {latestClosedSession,sessionClose,isTradingDay} from '../public/js/domain/trading-calendar.mjs';
import {normalizeYahoo,SYMBOLS} from '../public/js/domain/market.mjs';
import {parseCSV,SOURCE_CNN,SOURCE_HISTORY,SOURCE_FALLBACK} from '../public/js/domain/sentiment.mjs';
import {healthSummary} from '../public/js/domain/data-health.mjs';
import {createServer} from '../server/http-server.mjs';
const now=Date.parse('2025-01-06T23:00:00Z');
const dates=['2025-01-02','2025-01-03','2025-01-06'];
const csv=ds=>'Date,Fear Greed,Rating\n2021-01-29,40,Fear\n'+ds.map(d=>d+',50,Neutral').join('\n')+'\n';
function yahoo(symbol,ds=dates){return {chart:{result:[{meta:{symbol,currency:'USD'},timestamp:ds.map(d=>Date.parse(d+'T15:00:00Z')/1000),indicators:{quote:[{open:ds.map(()=>100),high:ds.map(()=>110),low:ds.map(()=>90),close:ds.map(()=>100),volume:ds.map(()=>10)}],adjclose:[{adjclose:ds.map(()=>95)}]}}],error:null}};}
const cnn=ds=>({fear_and_greed_historical:{data:ds.map(d=>({x:Date.parse(d+'T00:00:00Z'),y:50}))}});
async function dir(t){const d=await mkdtemp(path.join(os.tmpdir(),'dca-backend-'));t.after(()=>rm(d,{recursive:true,force:true}));return d;}
async function seed(d){await writeFile(path.join(d,'fear-greed.csv'),csv(dates.slice(0,2)));for(const symbol of SYMBOLS)await writeFile(path.join(d,symbol.toLowerCase()+'.json'),JSON.stringify(normalizeYahoo(yahoo(symbol,dates.slice(0,2)),symbol,now)));}
function source(url){if(url===CNN_URL)return JSON.stringify(cnn(dates));if(url===ARCHIVE_URL)return csv(dates);return JSON.stringify(yahoo(new URL(url).pathname.split('/').at(-1)));}
const opts=d=>({dataDir:d,now,wait:async()=>{}});
test('Yahoo失败记录HTTP、网络或校验原因，不泄露原错误且保留行情', async t => {
 const d=await dir(t);await seed(d);
 const file=path.join(d,'spy.json');const saved=await readFile(file,'utf8');
 const cases=[
  [()=>{throw Error('HTTP 429 private-secret');}, /Yahoo Finance 接口返回 429/, 1],
  [()=>{throw Error('timeout private-secret');}, /Yahoo Finance 请求超时/, 2],
  [()=>{throw Error('private-secret');}, /Yahoo Finance 网络连接失败/, 2],
  [()=>'<html>private-secret</html>', /响应不是有效 JSON/, 2],
  [()=>JSON.stringify(yahoo('SPY',[dates[0],dates[2]])), /上游缺失已有历史日期/, 2],
  [()=>{const p=yahoo('SPY');p.chart.result[0].meta.currency='CNY';return JSON.stringify(p);}, /Yahoo 行情标识或币种不匹配/, 2]
 ];
 for(const [respond,diagnostic,attempts] of cases){
  let calls=0;
  const status=await refreshAll({...opts(d),sources:['SPY'],fetchText:async()=>{calls++;return respond();}});
  const entry=status.results.find(r=>r.symbol==='SPY');
  assert.equal(entry.ok,false);assert.match(entry.error,diagnostic);
  assert.doesNotMatch(entry.error,/private-secret/);assert.equal(calls,attempts);
  assert.equal(await readFile(file,'utf8'),saved);
 }
 const recovered=await refreshAll({...opts(d),sources:['SPY'],fetchText:async url=>source(url)});
 assert.equal(recovered.results.find(r=>r.symbol==='SPY').ok,true);
});
test('交易日历：夏冬时、收盘缓冲、周末及未来调度',()=>{
 assert.equal(sessionClose('2026-10-16'),Date.parse('2026-10-16T20:00Z'));
 assert.equal(sessionClose('2026-11-02'),Date.parse('2026-11-02T21:00Z'));
 assert.equal(latestClosedSession(Date.parse('2026-10-16T20:00:59Z')),'2026-10-15');
 assert.equal(latestClosedSession(Date.parse('2026-10-16T20:01Z')),'2026-10-16');
 assert.equal(latestClosedSession(Date.parse('2026-10-17T02:17Z')),'2026-10-16');
 assert.equal(latestClosedSession(Date.parse('2026-10-19T10:00Z')),'2026-10-16');
});
test('交易日历：节日补休、特殊休市及提前收盘',()=>{
 for(const d of ['1994-04-27','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25','2025-01-09'])assert.equal(isTradingDay(d),false,d);
 assert.equal(isTradingDay('2021-12-31'),true);
 assert.equal(sessionClose('2026-11-27'),Date.parse('2026-11-27T18:00Z'));
 assert.equal(sessionClose('2026-12-24'),Date.parse('2026-12-24T18:00Z'));
 assert.equal(sessionClose('2025-07-03'),Date.parse('2025-07-03T17:00Z'));
});
test('跨纽约午夜后，昨夜已收盘数据可读；当天未收盘不纳入',()=>{
 assert.equal(normalizeYahoo(yahoo('SPY'),'SPY',Date.parse('2025-01-07T06:00Z')).anchorDate,'2025-01-06');
 assert.equal(normalizeYahoo(yahoo('SPY'),'SPY',Date.parse('2025-01-06T20:00Z')).anchorDate,'2025-01-03');
});
test('指数与全部ETF更新成功，写入可追溯状态并保留早期历史',async t=>{
 const d=await dir(t);await seed(d);const status=await refreshAll({...opts(d),fetchText:async url=>source(url)});
 assert.equal(status.complete,true);assert.equal(status.expectedDate,'2025-01-06');
 assert.equal(status.results[0].source,'CNN');
 assert.ok((await readFile(path.join(d,'fear-greed.csv'),'utf8')).includes('2021-01-29'));
 assert.deepEqual(JSON.parse(await readFile(path.join(d,'status.json'),'utf8')),status);
 for(const symbol of SYMBOLS){const data=JSON.parse(await readFile(path.join(d,symbol.toLowerCase()+'.json'),'utf8'));assert.equal(data.symbol,symbol);assert.equal(data.rows.at(-1).close,100);}assert.deepEqual(status.results.map(r=>r.symbol),['Fear & Greed',...SYMBOLS]);
});
test('HTTP 成功但仍是昨天的数据，任务不得宣称已到齐',async t=>{
 const d=await dir(t);await seed(d);
 const status=await refreshAll({...opts(d),sentimentSource:'archive',fetchText:async url=>url===ARCHIVE_URL?csv(dates.slice(0,2)):JSON.stringify(yahoo(new URL(url).pathname.split('/').at(-1),dates.slice(0,2)))});
 assert.equal(status.complete,false);assert.ok(status.results.every(r=>r.ok&&!r.fresh));
 assert.match(healthSummary(status,now),/等待更新/);
 assert.ok(status.results.every(r=>r.message.includes('2025-01-06')));
});

test('已收盘日价格为空：保留有效历史，明确缺失日期，不用即时价格补齐',async t=>{
 const d=await dir(t);await seed(d);
 const status=await refreshAll({...opts(d),fetchText:async url=>{
  if(!url.includes('/SPY?'))return source(url);
  const payload=yahoo('SPY');const result=payload.chart.result[0];
  result.meta.regularMarketPrice=123;
  result.indicators.quote[0].close[2]=null;
  result.indicators.adjclose[0].adjclose[2]=null;
  return JSON.stringify(payload);
 }});
 const spy=status.results.find(r=>r.symbol==='SPY');
 assert.equal(status.complete,false);assert.equal(spy.ok,true);assert.equal(spy.fresh,false);
 assert.equal(spy.date,'2025-01-03');assert.match(spy.message,/Yahoo 日线价格或复权价格缺失：2025-01-06/);
 const saved=JSON.parse(await readFile(path.join(d,'spy.json'),'utf8'));
 assert.equal(saved.rows.length,2);assert.equal(saved.rows.at(-1).sourceClose,100);
 assert.match(healthSummary(status,now),/来源数据未到齐/);
 assert.doesNotMatch(healthSummary(status,Date.parse('2025-01-07T23:00Z')),/来源数据未到齐/);
});

test('本地已保存最新完整日线后，上游最新日线回退为空值时保留完整快照且不误报历史缺失',async t=>{
 const d=await dir(t);await seed(d);
 const first=await refreshAll({...opts(d),fetchText:async url=>source(url)});
 const original=await readFile(path.join(d,'qqq.json'),'utf8');
 const second=await refreshAll({...opts(d),now:now+3600000,sources:['QQQ'],fetchText:async()=>{
  const payload=yahoo('QQQ');const result=payload.chart.result[0];
  result.indicators.quote[0].close[2]=null;
  result.indicators.adjclose[0].adjclose[2]=null;
  return JSON.stringify(payload);
 }});
 const qqq=second.results.find(r=>r.symbol==='QQQ');
 assert.equal(second.complete,true);assert.equal(second.requestedComplete,true);
 assert.equal(qqq.ok,true);assert.equal(qqq.fresh,true);assert.equal(qqq.date,'2025-01-06');
 assert.equal(qqq.lastSuccessAt,first.checkedAt);
 assert.equal(await readFile(path.join(d,'qqq.json'),'utf8'),original);
 const missingHistory=await refreshAll({...opts(d),now:now+7200000,sources:['QQQ'],fetchText:async()=>{
  const payload=yahoo('QQQ',[dates[0],dates[2]]);const result=payload.chart.result[0];
  result.indicators.quote[0].close[1]=null;
  result.indicators.adjclose[0].adjclose[1]=null;
  return JSON.stringify(payload);
 }});
 const failed=missingHistory.results.find(r=>r.symbol==='QQQ');
 assert.equal(failed.ok,false);assert.equal(failed.fresh,true);
 assert.equal(failed.error,'Yahoo Finance 数据校验失败：上游缺失已有历史日期，已保留原数据');
});

test('CNN 被拒且备用存档滞后时保留两项诊断，不把抓取成功当作数据已更新',async t=>{
 const d=await dir(t);await seed(d);
 const status=await refreshAll({...opts(d),fetchText:async url=>{
  if(url===CNN_URL)throw Error('数据接口返回 418');
  if(url===ARCHIVE_URL)return csv(dates.slice(0,2));
  return source(url);
 }});
 const sentiment=status.results[0];
 assert.equal(status.complete,false);assert.equal(sentiment.ok,true);assert.equal(sentiment.fresh,false);
 assert.match(sentiment.message,/CNN 接口返回 418/);
 assert.match(sentiment.message,/来源有效数据截至 2025-01-03/);
});
test('CNN 不可用自动回退存档，不重复尝试被拒接口',async t=>{
 const d=await dir(t);await seed(d);let calls=0;
 const status=await refreshAll({...opts(d),fetchText:async url=>{if(url===CNN_URL){calls++;throw Error('HTTP 403');}return source(url);}});
 assert.equal(status.complete,true);assert.equal(calls,1);assert.equal(status.results[0].source,'whit3rabbit/fear-greed-data');
});
test('CNN 日期滞后仍使用官方数据，报告缺失日期且不请求存档',async t=>{
 const d=await dir(t);await seed(d);const calls=[];
 const status=await refreshAll({...opts(d),fetchText:async url=>{calls.push(url);return url===CNN_URL?JSON.stringify(cnn(dates.slice(0,2))):source(url);}});
 assert.equal(status.complete,false);assert.equal(status.results[0].source,'CNN');
 assert.equal(status.results[0].ok,true);assert.equal(status.results[0].fresh,false);
 assert.match(status.results[0].message,/尚缺 2025-01-06/);
 assert.equal(calls.includes(ARCHIVE_URL),false);
});

test('CNN 网络重试耗尽才回退存档，成功状态明确报告回退原因',async t=>{
 const d=await dir(t);await seed(d);const calls=[];
 const status=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{
  calls.push(url);if(url===CNN_URL)throw Error('timeout private-secret');return source(url);
 }});
 assert.deepEqual(calls,[CNN_URL,CNN_URL,ARCHIVE_URL]);
 assert.equal(status.results[0].ok,true);assert.equal(status.results[0].fresh,true);
 assert.equal(status.results[0].warning,'CNN 请求超时；已使用 GitHub 存档');
 assert.doesNotMatch(JSON.stringify(status),/private-secret/);
});

test('CNN 响应或历史校验失败不回退、不重试、不覆盖本地，并报告具体原因',async t=>{
 const cases=[
  ['<html>private-secret</html>','响应不是有效 JSON'],
  [JSON.stringify({}),'CNN 缺少历史数据'],
  [JSON.stringify({fear_and_greed_historical:{data:[{x:Date.parse(dates[0]),y:null}]}}),'CNN 日期或分数无效'],
  [JSON.stringify({fear_and_greed_historical:{data:[{x:Date.parse(dates[0]),y:101}]}}),'CNN 日期或分数无效'],
  [JSON.stringify(cnn([dates[0],dates[2]])),'上游缺失已有历史日期']
 ];
 for(const [payload,reason] of cases){
  const d=await dir(t);await seed(d);const original=await readFile(path.join(d,'fear-greed.csv'),'utf8');const calls=[];
  const status=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{calls.push(url);return payload;}});
  assert.deepEqual(calls,[CNN_URL]);assert.equal(status.results[0].ok,false);
  assert.ok(status.results[0].error.includes('CNN 数据校验失败：'+reason));
  assert.match(status.results[0].error,/已保留本地数据/);
  assert.doesNotMatch(status.results[0].error,/private-secret/);
  assert.equal(await readFile(path.join(d,'fear-greed.csv'),'utf8'),original);
 }
});

test('CNN 缺少早期历史时明确要求存档初始化，不因校验失败自动切源',async t=>{
 const d=await dir(t);const calls=[];
 const status=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{calls.push(url);return source(url);}});
 assert.deepEqual(calls,[CNN_URL]);assert.equal(status.results[0].ok,false);
 assert.match(status.results[0].error,/请先使用 archive 初始化/);
 await assert.rejects(readFile(path.join(d,'fear-greed.csv')), {code:'ENOENT'});
 const initialized=await refreshAll({...opts(d),sources:['Fear & Greed'],sentimentSource:'archive',fetchText:async url=>source(url)});
 assert.equal(initialized.requestedComplete,true);
});

test('网络回退后存档历史校验失败，区分两源原因并保留本地数据',async t=>{
 const d=await dir(t);await seed(d);const original=await readFile(path.join(d,'fear-greed.csv'),'utf8');
 const status=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{
  if(url===CNN_URL)throw Error('HTTP 503 private-secret');
  return csv([dates[0],dates[2]]);
 }});
 assert.equal(status.results[0].ok,false);
 assert.match(status.results[0].error,/CNN 接口返回 503；备用存档 数据校验失败：上游缺失已有历史日期/);
 assert.doesNotMatch(status.results[0].error,/private-secret/);
 assert.equal(await readFile(path.join(d,'fear-greed.csv'),'utf8'),original);
});
test('部分来源失败不影响其他源，保留失败源原始字节',async t=>{
 const d=await dir(t);await seed(d);const original=await readFile(path.join(d,'qqq.json'),'utf8');let attempts=0;
 const status=await refreshAll({...opts(d),fetchText:async url=>{if(url.includes('/QQQ?')){attempts++;throw Error('HTTP 403');}return source(url);}});
 assert.equal(status.complete,false);assert.equal(status.results[1].fresh,true);assert.equal(status.results[2].ok,false);assert.equal(attempts,1);
 assert.equal(await readFile(path.join(d,'qqq.json'),'utf8'),original);
});
test('已到齐的补抓及FNG单独刷新均跳过ETF且不覆盖检查状态，指数接收同日修订；手动更新请求各源',async t=>{
 const d=await dir(t);await seed(d);await refreshAll({...opts(d),fetchText:async url=>source(url)});
 const originalSpy=await readFile(path.join(d,'spy.json'),'utf8');
 const result=await refreshAll({...opts(d),skipFresh:true,fetchText:async url=>{
  assert.equal(url,CNN_URL);const payload=cnn(dates);payload.fear_and_greed_historical.data.at(-1).y=28;return JSON.stringify(payload);
 }});
 assert.equal(result.complete,true);assert.ok(result.results.slice(1).every(r=>r.skipped));
 assert.equal(result.results[0].skipped,undefined);
 assert.match(await readFile(path.join(d,'fear-greed.csv'),'utf8'),/2025-01-06,28,/);
 let calls=0;
 const fngOnly=await refreshAll({...opts(d),now:now+6*3600000,skipFresh:true,sources:['Fear & Greed'],fetchText:async url=>{
  calls++;assert.equal(url,CNN_URL);
  const revised=cnn(dates);revised.fear_and_greed_historical.data.at(-1).y=22;
  return JSON.stringify(revised);
 }});
 assert.equal(calls,1);assert.equal(fngOnly.complete,true);
 assert.match(await readFile(path.join(d,'fear-greed.csv'),'utf8'),/2025-01-06,22,/);
 assert.equal(await readFile(path.join(d,'spy.json'),'utf8'),originalSpy);
 assert.deepEqual(fngOnly.results.slice(1),result.results.slice(1));
 calls=0;await refreshAll({...opts(d),fetchText:async url=>{calls++;return source(url);}});assert.equal(calls,SYMBOLS.length+1);
});
test('进程内合并并发；跨进程锁阻止第二个写入者，结束释放锁',async t=>{
 const d=await dir(t);await seed(d);let release;const gate=new Promise(r=>{release=r;});
 const first=refreshAll({...opts(d),fetchText:async url=>{await gate;return source(url);}});
 assert.equal(first,refreshAll({...opts(d)}));release();await first;
 await withDataLock(d,async()=>{await assert.rejects(withDataLock(d,async()=>{}),/已有数据更新任务/);});
 await withDataLock(d,async()=>{});
 const lockFile=path.join(d,'.refresh.lock');
 await writeFile(lockFile,JSON.stringify({pid:999999,startedAt:new Date().toISOString()}));
 await withDataLock(d,async()=>{assert.equal(JSON.parse(await readFile(lockFile,'utf8')).pid,process.pid);});
 await writeFile(lockFile,JSON.stringify({pid:process.pid,startedAt:new Date(Date.now()-20*60*1000).toISOString()}));
 await assert.rejects(withDataLock(d,async()=>{}),{code:'ELOCKED'});
 await rm(lockFile);
 await writeFile(lockFile,'busy');
 await assert.rejects(withDataLock(d,async()=>{}),{code:'ELOCKED'});
 await withDataLock(d,async()=>{},{staleMs:100,now:Date.now()+1000});
});

test('K线第二轮强制请求并接收复权修订，不因日期已到齐跳过',async t=>{
 const d=await dir(t);await seed(d);
 const first=await refreshAll({...opts(d),fetchText:async url=>source(url)});
 let calls=0;
 const status=await refreshAll({...opts(d),sources:SYMBOLS,fetchText:async url=>{
  calls++;assert.notEqual(url,CNN_URL);assert.notEqual(url,ARCHIVE_URL);
  const payload=JSON.parse(source(url));payload.chart.result[0].indicators.adjclose[0].adjclose[0]=80;
  return JSON.stringify(payload);
 }});
 assert.equal(calls,SYMBOLS.length);assert.equal(status.complete,true);
 assert.deepEqual(status.results[0],first.results[0]);
 const saved=JSON.parse(await readFile(path.join(d,'spy.json'),'utf8'));
 assert.ok(Math.abs(saved.rows[0].close-100*80/95)<1e-9);
});

test('catchUp 在仅选中 FNG 且跨过收盘后自动补抓滞后 ETF',async t=>{
 const d=await dir(t);await seed(d);
 await refreshAll({...opts(d),fetchText:async url=>source(url)});
 let calls=0;
 const afterNextClose=Date.parse('2025-01-07T21:10:00Z');
 const status=await refreshAll({
  ...opts(d),
  now:afterNextClose,
  catchUp:true,
  sources:['Fear & Greed'],
  fetchText:async url=>{calls++;return source(url);}
 });
 assert.equal(calls,1+SYMBOLS.length);
 assert.deepEqual(status.requestedSources,['Fear & Greed',...SYMBOLS]);
});
test('本地 HTTP：部署模式、快照、跨站保护、方法及冷却防重复刷新',async t=>{
 const d=await dir(t);await seed(d);let calls=0;
 const server=createServer({dataDir:d,refresh:async()=>{calls++;return {complete:true,results:[{symbol:'SPY',ok:true,fresh:true,date:'2025-01-06'}]};}});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 const deployment=await (await fetch(base+'/deployment.json')).json();
 assert.equal(deployment.mode,'local');
 assert.equal(deployment.version,JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version);
 assert.equal((await fetch(base+'/data/spy.json')).status,200);
 assert.equal((await fetch(base+'/api/refresh')).status,405);
 assert.equal((await fetch(base+'/api/refresh',{method:'POST',headers:{Origin:'https://untrusted.example'}})).status,403);
 assert.equal((await fetch(base+'/api/refresh',{method:'POST',headers:{Origin:'null'}})).status,403);
 await withDataLock(d,async()=>{
  const s=createServer({dataDir:d});s.listen(0,'127.0.0.1');await once(s,'listening');t.after(()=>new Promise(r=>s.close(r)));
  const localBase='http://127.0.0.1:'+s.address().port;
  const locked=await fetch(localBase+'/api/refresh',{method:'POST'});
  assert.equal(locked.status,409);
  assert.match((await locked.json()).error,/已有数据更新任务/);
  const addLocked=await fetch(localBase+'/api/symbols',{method:'POST',body:JSON.stringify({symbol:'VOO'})});
  assert.equal(addLocked.status,409);
  const delLocked=await fetch(localBase+'/api/symbols',{method:'DELETE',body:JSON.stringify({symbol:'VOO'})});
  assert.equal(delLocked.status,409);
 });
 assert.equal((await fetch(base+'/api/refresh',{method:'POST'})).status,200);
 assert.equal((await fetch(base+'/api/refresh',{method:'POST'})).status,200);assert.equal(calls,1);
 assert.equal((await fetch(base+'/data/.refresh.lock')).status,403);
});


test('刷新全部或部分失败可立即重试，成功后才进入冷却，并发仍合并', async t => {
  for (const partial of [false, true]) {
    let calls = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const server = createServer({ refresh: async () => {
      calls++;
      if (calls === 1) {
        await gate;
        return { complete: false, results: [
          { symbol: 'SPY', ok: partial, fresh: partial },
          { symbol: 'QQQ', ok: false, fresh: false }
        ] };
      }
      return { complete: true, results: [{ symbol: 'SPY', ok: true, fresh: true }] };
    } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = 'http://127.0.0.1:' + server.address().port + '/api/refresh';
    const first = fetch(url, { method: 'POST' });
    // Wait until the request enters refresh, without depending on a fixed delay.
    while (!calls) await new Promise(resolve => setImmediate(resolve));
    release();
    assert.equal((await first).status, partial ? 200 : 502);
    assert.equal((await fetch(url, { method: 'POST' })).status, 200);
    assert.equal(calls, 2);
    await fetch(url, { method: 'POST' });
    assert.equal(calls, 2);
  }
});


test('基金历史收益失败时允许立即重试，历史补齐后才进入刷新冷却', async t => {
  let calls = 0;
  const server = createServer({ refresh: async () => {
    calls++;
    return { complete: true, results: [{ symbol: 'QQQ', ok: true, fresh: true }],
      funds: { ok: true, performance: { ok: true, complete: calls > 1 } } };
  } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/refresh';
  await fetch(url, { method: 'POST' });
  await fetch(url, { method: 'POST' });
  assert.equal(calls, 2);
  await fetch(url, { method: 'POST' });
  assert.equal(calls, 2);
});

test('ETF单独成功不能掩盖指数滞后，也不能刷新指数检查时间', async t => {
 const d=await dir(t);await seed(d);
 const first=await refreshAll({...opts(d),fetchText:async url=>url===CNN_URL?JSON.stringify(cnn(dates.slice(0,2))):url===ARCHIVE_URL?csv(dates.slice(0,2)):source(url)});
 const next=await refreshAll({...opts(d),now:now+3600000,sources:SYMBOLS,fetchText:async url=>source(url)});
 assert.equal(next.requestedComplete,true);assert.equal(next.complete,false);
 assert.deepEqual(next.results[0],first.results[0]);
 const text=healthSummary(next,now+3600000);
 assert.match(text,/整体数据：未全部到齐/);
 assert.match(text,/检查：2025-01-06 18:00:00 EST/);
 assert.match(text,/检查：2025-01-06 19:00:00 EST/);
});

test('跨交易日重新判断未选来源的日期，不沿用旧 fresh=true', async t => {
 const d=await dir(t);await seed(d);await refreshAll({...opts(d),fetchText:async url=>source(url)});
 const tomorrow=Date.parse('2025-01-07T23:00Z');
 const next=await refreshAll({...opts(d),now:tomorrow,sources:SYMBOLS,fetchText:async url=>JSON.stringify(yahoo(new URL(url).pathname.split('/').at(-1),[...dates,'2025-01-07']))});
 assert.equal(next.results[0].fresh,true);assert.equal(next.requestedComplete,true);assert.equal(next.complete,false);
});

test('补抓缺失指数能够恢复，失败时不覆盖快照且保留两源原因', async t => {
 const d=await dir(t);await seed(d);const original=await readFile(path.join(d,'fear-greed.csv'),'utf8');
 let cnnCalls=0;
 const failed=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{if(url===CNN_URL){cnnCalls++;throw Error('HTTP 418');}throw Error('HTTP 403');}});
 assert.equal(cnnCalls,1);assert.equal(failed.complete,false);
 assert.match(failed.results[0].error,/CNN 接口返回 418；备用存档 接口返回 403/);
 assert.equal(await readFile(path.join(d,'fear-greed.csv'),'utf8'),original);
 const recovered=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>source(url)});
 assert.equal(recovered.requestedComplete,true);assert.equal(recovered.results[0].date,dates.at(-1));
});

test('CNN瞬时失败重试一次，严格CNN模式保留安全的拒绝原因', async t => {
 const d=await dir(t);await seed(d);let calls=0;
 const recovered=await refreshAll({...opts(d),sources:['Fear & Greed'],fetchText:async url=>{calls++;if(calls===1)throw Error('timeout');return source(url);}});
 assert.equal(calls,2);assert.equal(recovered.requestedComplete,true);
 assert.equal(recovered.results[0].source,'CNN');
 const failed=await refreshAll({...opts(d),sentimentSource:'cnn',sources:['Fear & Greed'],fetchText:async()=>{throw Error('HTTP 418 private-secret');}});
 assert.match(failed.results[0].error,/CNN 接口返回 418/);assert.doesNotMatch(failed.results[0].error,/private-secret/);
});


test('与上游一致：实时尾点按UTC日期合并，保留输入中同日最后值及评级，拒绝空分数', () => {
 const payload=cnn(dates);payload.fear_and_greed_historical.data.push({x:Date.parse('2025-01-06T19:40:15Z'),y:99,rating:'extreme greed'});
 const rows=parseCNN(payload,Date.parse('2025-01-06T20:00Z'));
 assert.equal(rows.length,3);assert.equal(rows.at(-1).score,99);assert.equal(rows.at(-1).label,'extreme greed');
 payload.fear_and_greed_historical.data.push({x:Date.parse('2025-01-07T01:40Z'),y:51});
 assert.equal(parseCNN(payload).at(-1).date,'2025-01-07');
 payload.fear_and_greed_historical.data.push({x:Date.parse('2025-01-06'),y:52});
 assert.equal(parseCNN(payload).find(r=>r.date==='2025-01-06').score,52);
 const bad=cnn(dates);bad.fear_and_greed_historical.data[0].y=null;assert.throws(()=>parseCNN(bad,now));
});

test('CNN滚动窗口保留更早历史，修订重叠日期，缺少窗口内已有日期拒绝替换', async t => {
 const d=await dir(t);await seed(d);
 const result=await refreshAll({...opts(d),sources:['Fear & Greed'],sentimentSource:'cnn',fetchText:async()=>{
  const payload=cnn(dates.slice(1));payload.fear_and_greed_historical.data[0].y=27.2;
  payload.fear_and_greed_historical.data.push({x:Date.parse('2025-01-06T23:40Z'),y:99});
  return JSON.stringify(payload);
 }});
 assert.equal(result.requestedComplete,true);
 const saved=await readFile(path.join(d,'fear-greed.csv'),'utf8');
 assert.match(saved,/2021-01-29/);assert.match(saved,/2025-01-02/);assert.match(saved,/2025-01-03,27.2,/);assert.match(saved,/2025-01-06,99,/);
 const failed=await refreshAll({...opts(d),sources:['Fear & Greed'],sentimentSource:'cnn',fetchText:async()=>JSON.stringify(cnn([dates[0],dates[2]]))});
 assert.equal(failed.requestedComplete,false);assert.equal(await readFile(path.join(d,'fear-greed.csv'),'utf8'),saved);
});

test('CNN失败后备用源允许上游盘中日期，不用收盘日期拒绝有效新值', async t => {
 const d=await dir(t);await seed(d);
 const status=await refreshAll({...opts(d),now:Date.parse('2025-01-06T20:00Z'),sources:['Fear & Greed'],fetchText:async url=>{
  if(url===CNN_URL)throw Error('HTTP 418');
  assert.equal(url,ARCHIVE_URL);return csv(dates).replace('2025-01-06,50,Neutral','2025-01-06,22,fear');
 }});
 assert.equal(status.requestedComplete,true);
 assert.match(await readFile(path.join(d,'fear-greed.csv'),'utf8'),/2025-01-06,22,fear/);
});

for(const sentimentSource of ['cnn','archive']) {
 test(`${sentimentSource} 与上游一致：恰好7天允许，超过7天拒写并保留原文件`, async t => {
  const d=await dir(t);await seed(d);
  const options={...opts(d),sentimentSource,sources:['Fear & Greed'],fetchText:async url=>source(url)};
  const boundary=await refreshAll({...options,now:Date.parse('2025-01-13T23:00Z')});
  assert.equal(boundary.results[0].ok,true);
  const original=await readFile(path.join(d,'fear-greed.csv'),'utf8');
  const stale=await refreshAll({...options,now:Date.parse('2025-01-14T00:00Z')});
  assert.equal(stale.results[0].ok,false);assert.match(stale.results[0].error,/超过 7 天/);
  assert.equal(await readFile(path.join(d,'fear-greed.csv'),'utf8'),original);
 });
}

test('本地 HTTP：非法 URI 编码返回 400，目录路径返回 404，PWA 资源类型正确', async t => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(base + '/%E0%A4%A')).status, 400);
  assert.equal((await fetch(base + '/js')).status, 404);
  const manifestRes = await fetch(base + '/manifest.webmanifest');
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type'), /application\/manifest\+json/);
  const iconRes = await fetch(base + '/icons/apple-touch-icon.png');
  assert.equal(iconRes.status, 200);
  assert.equal(iconRes.headers.get('content-type'), 'image/png');
  const fontRes = await fetch(base + '/fonts/inter-latin-wght-normal.woff2');
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
  const quoteFontRes = await fetch(base + '/fonts/noto-serif-sc-quote-wght.woff2');
  assert.equal(quoteFontRes.status, 200);
  assert.equal(quoteFontRes.headers.get('content-type'), 'font/woff2');
});

test('本地写接口校验 Host 允许列表与 Sec-Fetch-Site，防御 DNS Rebinding', async t => {
  const server = createServer({
    allowedHosts: ['dca.local'],
    refresh: async () => ({ complete: true, results: [{ symbol: 'SPY', ok: true, fresh: true }] }),
    addSymbol: async symbol => ({ symbol, symbols: [symbol] })
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const sendRaw = (pathName, headers, body = '') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathName, method: 'POST', headers }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

  assert.equal(await sendRaw('/api/refresh', {
    Host: 'evil.example:' + port,
    Origin: 'http://evil.example:' + port,
    'Sec-Fetch-Site': 'same-origin'
  }), 403);
  assert.equal(await sendRaw('/api/symbols', {
    Host: 'evil.example:' + port,
    Origin: 'http://evil.example:' + port,
    'Sec-Fetch-Site': 'same-origin'
  }, '{"symbol":"VOO"}'), 403);
  assert.equal(await sendRaw('/api/refresh', {
    Host: 'localhost:' + port,
    'Sec-Fetch-Site': 'same-site'
  }), 403);
  assert.equal(await sendRaw('/api/refresh', {
    Host: 'dca.local:' + port,
    Origin: 'http://dca.local:' + port,
    'Sec-Fetch-Site': 'same-origin'
  }), 200);
});

test('/api/refresh 汇总场内基金及历史收益失败状态至 errors，全部失败返回 502', async t => {
  let mode = 'group-fail';
  const server = createServer({
    refresh: async () => {
      if (mode === 'group-fail') {
        return {
          complete: true,
          results: [{ symbol: 'SPY', ok: true, fresh: true }],
          funds: {
            ok: true,
            complete: false,
            groups: [
              { groupId: 'nasdaq100', ok: true, performanceComplete: false },
              { groupId: 'sp500', ok: false, performanceComplete: false }
            ]
          }
        };
      }
      if (mode === 'perf-ok-false-but-complete') {
        return {
          ok: true,
          complete: false,
          results: [{ symbol: 'SPY', ok: true, fresh: true }],
          funds: {
            ok: true,
            complete: false,
            performance: { ok: false, complete: true },
            groups: [
              { groupId: 'nasdaq100', ok: true, performanceOk: false, performanceComplete: true },
              { groupId: 'sp500', ok: true, performanceOk: true, performanceComplete: true }
            ]
          }
        };
      }
      if (mode === 'group0-fail-group1-ok') {
        return {
          complete: false,
          results: [{ symbol: 'SPY', ok: false, fresh: false }],
          funds: {
            ok: false,
            complete: false,
            performance: { ok: false, complete: false },
            groups: [
              { groupId: 'nasdaq100', ok: false, performanceOk: false, performanceComplete: false },
              { groupId: 'sp500', ok: true, performanceOk: true, performanceComplete: true }
            ]
          }
        };
      }
      if (mode === 'perf-fail') {
        return {
          complete: true,
          results: [{ symbol: 'SPY', ok: true, fresh: true }],
          funds: { ok: true, performance: { ok: false, complete: false } }
        };
      }
      return {
        complete: false,
        results: [{ symbol: 'SPY', ok: false, fresh: false }],
        funds: { ok: false, complete: false, performance: { ok: false, complete: false } }
      };
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/refresh';

  const r1 = await fetch(url, { method: 'POST' });
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.ok(b1.errors.some(e => e.includes('nasdaq100') && e.includes('历史收益')));
  assert.ok(b1.errors.some(e => e.includes('sp500') && e.includes('基金更新失败')));

  mode = 'perf-ok-false-but-complete';
  const r1b = await fetch(url, { method: 'POST' });
  assert.equal(r1b.status, 200);
  const b1b = await r1b.json();
  assert.ok(b1b.errors.some(e => e.includes('nasdaq100') && e.includes('历史收益更新失败')));

  mode = 'group0-fail-group1-ok';
  const r1c = await fetch(url, { method: 'POST' });
  assert.equal(r1c.status, 200);
  const b1c = await r1c.json();
  assert.ok(b1c.errors.some(e => e.includes('SPY')));
  assert.ok(b1c.errors.some(e => e.includes('nasdaq100') && e.includes('基金更新失败')));

  mode = 'perf-fail';
  const r2 = await fetch(url, { method: 'POST' });
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.ok(b2.errors.some(e => e.includes('场内基金更新失败')));

  mode = 'all-fail';
  const r3 = await fetch(url, { method: 'POST' });
  assert.equal(r3.status, 502);
  const b3 = await r3.json();
  assert.match(b3.error, /SPY.*场内基金更新失败/);
});

test('损坏的 status.json 与行情 JSON 缓存可由上游拉取自动恢复', async t => {
  const d = await dir(t);
  await seed(d);
  await writeFile(path.join(d, 'status.json'), '{corrupted');
  await writeFile(path.join(d, 'spy.json'), '{corrupted');
  const status = await refreshAll({ ...opts(d), fetchText: async url => source(url) });
  assert.equal(status.complete, true);
  const spy = JSON.parse(await readFile(path.join(d, 'spy.json'), 'utf8'));
  assert.equal(spy.symbol, 'SPY');
  assert.ok(spy.rows.length > 0);
});

test('sameOrigin 允许配置 IPv6 HOST 并拒绝带路径或查询的畸形 Host 头', async t => {
  const previousHost = process.env.HOST;
  process.env.HOST = 'fd00::1';
  t.after(() => {
    if (previousHost === undefined) delete process.env.HOST;
    else process.env.HOST = previousHost;
  });
  const server = createServer({
    refresh: async () => ({ complete: true, results: [{ symbol: 'SPY', ok: true, fresh: true }] })
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const sendRaw = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/refresh', method: 'POST', headers }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });

  assert.equal(await sendRaw({
    Host: `[fd00::1]:${port}`,
    Origin: `http://[fd00::1]:${port}`,
    'Sec-Fetch-Site': 'same-origin'
  }), 200);
  assert.equal(await sendRaw({
    Host: `127.0.0.1:${port}/evil`,
    'Sec-Fetch-Site': 'same-origin'
  }), 403);
  assert.equal(await sendRaw({
    Host: `127.0.0.1:${port}?x=1`,
    'Sec-Fetch-Site': 'same-origin'
  }), 403);
});

test('refreshAll(includeFunds) 将场内基金失败状态落盘至 status.json 并由 healthSummary 展示', async t => {
  const d = await dir(t);
  await seed(d);
  const status = await refreshAll({
    ...opts(d),
    includeFunds: true,
    fetchText: async url => {
      if (url.includes('eastmoney.com') || url.includes('qt.gtimg.cn')) throw Error('fund offline');
      return source(url);
    }
  });
  assert.equal(status.complete, true);
  assert.equal(status.funds.ok, false);
  assert.equal(status.funds.complete, false);
  const saved = JSON.parse(await readFile(path.join(d, 'status.json'), 'utf8'));
  assert.equal(saved.funds.ok, false);
  assert.equal(saved.funds.groups.length, 2);
  const summary = healthSummary(saved, now);
  assert.match(summary, /场内基金：/);
  assert.match(summary, /纳斯达克100基金更新失败/);
  assert.match(summary, /标普500基金更新失败/);
  assert.doesNotMatch(summary, /整体数据：已到齐/);
});

test('内置标的漏掉尚未入库的交易日时标记为不完整，并在补齐后恢复到齐', async t => {
  const d = await dir(t);
  await writeFile(path.join(d, 'fear-greed.csv'), csv(dates));
  for (const symbol of SYMBOLS) {
    await writeFile(path.join(d, symbol.toLowerCase() + '.json'),
      JSON.stringify(normalizeYahoo(yahoo(symbol, [dates[0]]), symbol, now)));
  }
  const gapped = await refreshAll({
    ...opts(d),
    fetchText: async url => url.includes('/SPY?')
      ? JSON.stringify(yahoo('SPY', [dates[0], dates[2]]))
      : source(url)
  });
  const spy = gapped.results.find(r => r.symbol === 'SPY');
  assert.equal(gapped.complete, false);
  assert.equal(gapped.requestedComplete, false);
  assert.equal(spy.ok, true);
  assert.equal(spy.fresh, false);
  assert.deepEqual(spy.missingDates, ['2025-01-03']);
  assert.match(spy.warning, /2025-01-03/);
  const summary = healthSummary(gapped, now);
  assert.match(summary, /数据不完整/);
  assert.match(summary, /整体数据：未全部到齐/);

  const healed = await refreshAll({
    ...opts(d),
    skipFresh: true,
    catchUp: true,
    sources: ['Fear & Greed'],
    fetchText: async url => source(url)
  });
  assert.equal(healed.complete, true);
  assert.equal(healed.results.find(r => r.symbol === 'SPY').fresh, true);
  assert.equal(healed.results.find(r => r.symbol === 'SPY').missingDates, undefined);
});

for (const sentimentSource of ['cnn', 'archive']) {
  test(`${sentimentSource} 拒绝未来日期并清理旧快照中已存在的未来异常点`, async t => {
    const d = await dir(t);
    await seed(d);
    const original = await readFile(path.join(d, 'fear-greed.csv'), 'utf8');
    const future = ['2025-01-02', '2025-01-03', '2025-01-06', '2099-01-01'];
    const rejected = await refreshAll({
      ...opts(d),
      sentimentSource,
      sources: ['Fear & Greed'],
      fetchText: async url => url === CNN_URL ? JSON.stringify(cnn(future)) : csv(future)
    });
    assert.equal(rejected.results[0].ok, false);
    assert.match(rejected.results[0].error, /未来日期/);
    assert.equal(await readFile(path.join(d, 'fear-greed.csv'), 'utf8'), original);

    await writeFile(path.join(d, 'fear-greed.csv'), csv(future));
    const recovered = await refreshAll({
      ...opts(d),
      sentimentSource,
      sources: ['Fear & Greed'],
      fetchText: async url => source(url)
    });
    assert.equal(recovered.results[0].ok, true);
    assert.equal(recovered.results[0].date, '2025-01-06');
    assert.doesNotMatch(await readFile(path.join(d, 'fear-greed.csv'), 'utf8'), /2099-01-01/);
  });
}

test('情绪备用存档写入并持久化 Fallback archive 渠道，后续 CNN 恢复后还原为 CNN official', async t => {
  const d = await dir(t);
  await seed(d);
  // Seed initial official CNN rows for dates[0..1], then fail CNN so dates[2] comes from fallback archive.
  await refreshAll({ ...opts(d), now: Date.parse('2025-01-03T23:00:00Z'), sources: ['Fear & Greed'], fetchText: async url => {
    if (url === CNN_URL) return JSON.stringify(cnn(dates.slice(0, 2)));
    return source(url);
  } });
  const fallbackRun = await refreshAll({ ...opts(d), sources: ['Fear & Greed'], fetchText: async url => {
    if (url === CNN_URL) throw Error('HTTP 403');
    return source(url);
  } });
  assert.equal(fallbackRun.results[0].source, 'whit3rabbit/fear-greed-data');
  const csvAfterFallback = await readFile(path.join(d, 'fear-greed.csv'), 'utf8');
  assert.ok(csvAfterFallback.startsWith('Date,Fear Greed,Rating,Source\n'));
  const parsedFallback = parseCSV(csvAfterFallback);
  assert.equal(parsedFallback.find(r => r.date === '2021-01-29').source, SOURCE_HISTORY);
  assert.equal(parsedFallback.find(r => r.date === dates[0]).source, SOURCE_CNN);
  assert.equal(parsedFallback.find(r => r.date === dates[2]).source, SOURCE_FALLBACK);

  // Subsequent CNN recovery restores CNN official and compacts back to 3-column CSV when no fallback rows remain.
  const recoveredRun = await refreshAll({ ...opts(d), sources: ['Fear & Greed'], fetchText: async url => source(url) });
  assert.equal(recoveredRun.results[0].source, 'CNN');
  const csvAfterCnn = await readFile(path.join(d, 'fear-greed.csv'), 'utf8');
  assert.ok(csvAfterCnn.startsWith('Date,Fear Greed,Rating\n'));
  const parsedCnn = parseCSV(csvAfterCnn);
  assert.equal(parsedCnn.find(r => r.date === dates[2]).source, SOURCE_CNN);
});

test('局部刷新保留已有 status.funds，本地 HTTP 拦截隐藏子目录、限制 deployment.json 方法且 HEAD 无响应体', async t => {
  const d = await dir(t);
  await seed(d);
  const existingFunds = {
    ok: true,
    complete: true,
    checkedAt: '2025-01-06T08:00:00.000Z',
    lastAttemptAt: '2025-01-06T08:00:00.000Z',
    performance: { ok: true, complete: true, endDate: '2025-01-06' },
    groups: [{ groupId: 'nasdaq100', ok: true, count: 12, checkedAt: '2025-01-06T08:00:00.000Z', performanceDate: '2025-01-06' }]
  };
  await writeFile(path.join(d, 'status.json'), JSON.stringify({
    version: 1,
    checkedAt: '2025-01-06T08:00:00.000Z',
    expectedDate: '2025-01-06',
    complete: true,
    results: [],
    funds: existingFunds
  }));
  const partial = await refreshAll({ ...opts(d), includeFunds: false, sources: ['Fear & Greed'], fetchText: async url => source(url) });
  assert.deepEqual(partial.funds, existingFunds);
  const savedStatus = JSON.parse(await readFile(path.join(d, 'status.json'), 'utf8'));
  assert.deepEqual(savedStatus.funds, existingFunds);

  await mkdir(path.join(d, '.hidden'), { recursive: true });
  await writeFile(path.join(d, '.hidden', 'secret.txt'), 'nope');
  const s = createServer({ publicDir: d, dataDir: d, appVersion: '3.2.3' });
  await new Promise(resolve => s.listen(0, '127.0.0.1', resolve));
  t.after(() => s.close());
  const base = `http://127.0.0.1:${s.address().port}`;

  const hiddenRes = await fetch(`${base}/.hidden/secret.txt`);
  assert.equal(hiddenRes.status, 403);
  const hiddenDataRes = await fetch(`${base}/data/.hidden/secret.txt`);
  assert.equal(hiddenDataRes.status, 403);

  const postDeploy = await fetch(`${base}/deployment.json`, { method: 'POST' });
  assert.equal(postDeploy.status, 405);
  assert.equal(postDeploy.headers.get('allow'), 'GET, HEAD');

  const headCustom = await fetch(`${base}/data/custom-symbols.json`, { method: 'HEAD' });
  assert.equal(headCustom.status, 200);
  assert.equal(await headCustom.text(), '');

  // #19: parseCNN handles ratings containing commas without splitting columns
  const commaRows = parseCNN({
    fear_and_greed_historical: { data: [{ x: Date.parse('2025-01-06T00:00:00Z'), y: 42, rating: 'Fear, Low' }] }
  }, now);
  assert.equal(commaRows.length, 1);
  assert.equal(commaRows[0].score, 42);
  assert.equal(commaRows[0].label, 'Fear Low');

  // #24: concurrent stale lock reclaim keeps mutual exclusion and ownership-checked release
  const lockDir = await dir(t);
  const lockFile = path.join(lockDir, '.refresh.lock');
  await writeFile(lockFile, JSON.stringify({ pid: 999999, token: 'dead', startedAt: new Date(0).toISOString() }));
  let active = 0;
  let maxActive = 0;
  const results = await Promise.allSettled([1, 2, 3].map(() => withDataLock(lockDir, async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 30));
    active -= 1;
  })));
  assert.equal(maxActive, 1);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});

test('#6 损坏的情绪 CSV 仅显式恢复，存档失败保留原件，成功备份并保护可读日期', async t => {
  const d = await dir(t);
  const file = path.join(d, 'fear-greed.csv');
  const damaged = csv(dates) + '2025-99-01,30,Fear\n';
  await writeFile(file, damaged);
  const backups = async () => (await readdir(d)).filter(name => name.endsWith('.bak'));
  let calls = 0;
  const options = { ...opts(d), fetchText: async url => {
    calls++;
    assert.equal(url, ARCHIVE_URL);
    return csv(dates);
  } };
  const normal = await refreshAll({ ...options, sources: ['Fear & Greed'], sentimentSource: 'archive' });
  assert.match(normal.results[0].error, /fear-greed\.csv.*--recover-sentiment/);
  assert.equal(calls, 0);
  for (const body of ['broken', csv(dates.slice(1)), csv(['2024-12-01'])]) {
    const failed = await recoverSentiment({ ...options, fetchText: async () => body });
    assert.equal(failed.results[0].ok, false);
    assert.equal(await readFile(file, 'utf8'), damaged);
    assert.deepEqual(await backups(), []);
  }
  for (const badHeader of [csv(dates).replace('Date', 'bad'), csv(dates).split('\n').slice(1).join('\n')]) {
    await writeFile(file, badHeader);
    const truncated = await recoverSentiment({ ...options, fetchText: async () => csv(dates.slice(1)) });
    assert.match(truncated.results[0].error, /缺失已有历史日期/);
    assert.equal(await readFile(file, 'utf8'), badHeader);
    assert.deepEqual(await backups(), []);
  }
  await writeFile(file, damaged);
  const result = await recoverSentiment(options);
  assert.equal(result.results[0].ok, true);
  assert.deepEqual(result.requestedSources, ['Fear & Greed']);
  assert.equal(calls, 1);
  const names = await backups();
  assert.equal(names.length, 1);
  assert.equal(await readFile(path.join(d, names[0]), 'utf8'), damaged);
  const restored = await readFile(file, 'utf8');
  assert.equal(parseCSV(restored).at(-1).source, SOURCE_FALLBACK);
  await assert.rejects(recoverSentiment(options), /无需恢复/);
  assert.equal(await readFile(file, 'utf8'), restored);
  assert.equal(calls, 1);
});
