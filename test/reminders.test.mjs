import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker from '../reminders/worker.mjs';
import { nextDue } from '../reminders/due.mjs';
import { dispatch } from '../reminders/delivery.mjs';

test('到期日包含当天，短月、休市及上月跨年顺延遵循美股日历', () => {
  assert.equal(nextDue(31, '2024-02-01'), '2024-02-29');
  assert.equal(nextDue(31, '2026-02-01'), '2026-02-02');
  assert.equal(nextDue(31, '2026-02-03'), '2026-03-02');
  assert.equal(nextDue(31, '2023-01-01'), '2023-01-03');
  assert.equal(nextDue(25, '2026-12-25'), '2026-12-28');
  assert.equal(nextDue(15, '2026-12-15'), '2026-12-15');
  assert.equal(nextDue(15, '2026-12-16'), '2027-01-15');
});

const sqlite = await import('node:sqlite').catch(() => null);
const integration = (name, fn) => test(name, { skip: !sqlite && 'Requires node:sqlite' }, async t => {
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(await readFile(new URL('../reminders/schema.sql', import.meta.url), 'utf8'));
  const DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return { bind: (...args) => ({
        first: () => statement.get(...args), all: () => ({ results: statement.all(...args) }),
        run: () => statement.run(...args)
      }) };
    },
    batch: statements => statements.map(s => s.all())
  };
  const env = { DB, SITE_URL: 'https://site.test/DCA-tool/', API_URL: 'https://api.test',
    WEBHOOK_SECRET: 'private', BOT_NAME: 'reminder_bot', BOT_TOKEN: 'fake', SMTP_AUTH_CODE: 'fake', FROM_EMAIL: 'test@163.com' };
  const messages = [];
  env.connectSMTP = t.mock.fn(() => smtpSocket(messages));
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.match(url, /^https:\/\/api\.telegram\.org\//);
    messages.push(JSON.parse(opts.body));
    return Response.json({ ok: true });
  });
  const post = (path, data, headers) => worker.fetch(new Request(env.API_URL + path, {
    method: 'POST', headers: { Origin: 'https://site.test', 'Content-Type': 'application/json', ...headers },
    body: data instanceof URLSearchParams ? data : JSON.stringify(data)
  }), env);
  const subscribe = (overrides = {}, headers) => post('/subscribe',
    { channel: 'email', email: 'me@example.org', symbols: ['QQQ','SPY'], buyDay: 31, lang: 'zh', ...overrides }, headers);
  const account = (key, action, fields = {}) => post('/manage', new URLSearchParams({ key, action, ...fields }));
  const plan = () => db.prepare('SELECT * FROM plans').get();
  await fn({ env, db, post, messages, subscribe, account, plan });
});

integration('邮件确认、替换旧计划、暂停恢复和退订均要求有效凭证', async ({ subscribe, messages, post, account, plan }) => {
  assert.equal((await subscribe({}, { Origin: 'https://other.test' })).status, 403);
  assert.equal((await subscribe({ symbols: ['<script>'] })).status, 400);
  assert.equal((await subscribe({ buyDay: 32 })).status, 400);
  const { id } = await (await subscribe()).json();
  const code = mailCode(messages[0]);
  const confirm = () => post('/verify', { id, code });
  await post('/confirm', new URLSearchParams({ key: id, action: 'confirm' }));
  assert.equal(plan(), undefined);
  const responses = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 410]);
  const original = plan().token;
  assert.notEqual(original, id);
  assert.equal((await responses.find(r => r.ok).json()).url, 'https://api.test/manage#' + original);
  await account(original, 'pause');
  assert.equal(plan().paused, 1);
  await account(original, 'save', { symbols: 'SMH', buyDay: '9' });
  assert.equal(plan().symbols, '["SMH"]');
  assert.equal(plan().paused, 1);
  await account(original, 'resume');
  assert.equal(plan().paused, 0);
  const next = await (await subscribe({ buyDay: 8 })).json();
  await post('/verify', { id: next.id, code: mailCode(messages[1]) });
  await account(original, 'delete');
  assert.equal(plan().buyDay, 8);
  await account(plan().token, 'delete');
  assert.equal(plan(), undefined);
  await subscribe();
  assert.equal((await subscribe()).status, 429);
});

integration('Telegram 仅允许验证过的私聊绑定，支持管理和停止', async ({ subscribe, messages, post, plan }) => {
  const { url } = await (await subscribe({ channel: 'telegram' })).json();
  const start = '/start ' + new URL(url).searchParams.get('start');
  const chat = (text, type = 'private', secret = 'private') => post('/telegram',
    { update_id: 123, message: { chat: { type, id: 42 }, text } }, { 'X-Telegram-Bot-Api-Secret-Token': secret });
  assert.equal((await chat(start, 'private', 'wrong')).status, 403);
  await chat(start, 'group');
  assert.equal(plan(), undefined);
  await chat(start);
  assert.equal(plan().target, '42');
  await chat('/manage');
  assert.ok(messages.at(-1).text.includes('/manage#' + plan().token));
  await chat('/stop');
  await chat(start);
  assert.equal(plan(), undefined);
});

integration('纽约早八点开始，重复调度只发一次，失败后重试，暂停不发送', async ({ env, db, messages, plan, account }) => {
  const now = Date.parse('2026-02-02T13:00:00Z');
  db.exec(`INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due)
    VALUES ('0123456789abcdef0123456789abcdef','email','me@example.org','["QQQ","SPY"]',31,'zh','2026-02-02')`);
  await dispatch(env, now - 1);
  assert.equal(messages.length, 0);
  env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '550 denied'));
  await dispatch(env, now);
  await dispatch(env, now + 120000);
  assert.equal(messages.length, 0);
  await Promise.all([dispatch(env, now + 1800000), dispatch(env, now + 1800000)]);
  assert.equal(messages.length, 1);
  assert.match(messages[0].textContent, /QQQ, SPY/);
  assert.equal(plan().due, '2026-03-02');
  await account(plan().token, 'pause');
  await dispatch(env, Date.parse('2028-03-02T13:00:00Z'));
  assert.equal(messages.length, 1);
});

integration('积压的邮件不挤占 TG 发送名额', async ({ env, db, messages }) => {
  const insert = db.prepare('INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,\'["SPY"]\',1,\'zh\',?)');
  for (let i = 0; i < 15; i++) insert.run(String(i), 'email', i + '@example.org', '2026-01-02');
  insert.run('tg', 'telegram', '42', '2026-02-02');
  await dispatch(env, Date.parse('2026-02-02T13:00:00Z'));
  assert.ok(messages.some(m => m.chat_id === '42'));
});

integration('Telegram 退订回执失败及旧更新重放不影响重新绑定', async ({ post, subscribe, plan }) => {
  const chat = (text, update_id) => post('/telegram', { update_id, message: { chat: { type: 'private', id: 42 }, text } },
    { 'X-Telegram-Bot-Api-Secret-Token': 'private' });
  const start = async id => chat('/start ' + (await (await subscribe({ channel: 'telegram' })).json()).url.split('=')[1], id);
  await start(1);
  globalThis.fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  assert.equal((await chat('/stop', 2)).status, 200);
  assert.equal(plan(), undefined);
  await start(3);
  await chat('/stop', 2);
  assert.equal(plan().target, '42');
});

integration('投递中重新确认同计划不会导致当天重复发送', async ({ db, env, plan, subscribe, messages, post }) => {
  const now = Date.parse('2026-02-02T13:00:00Z');
  db.exec(`INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due)
    VALUES ('0123456789abcdef0123456789abcdef','email','me@example.org','["QQQ","SPY"]',31,'zh','2026-02-02')`);
  const { id } = await (await subscribe()).json();
  env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '250 accepted', async () => {
    await post('/verify', { id, code: mailCode(messages[0]) });
  }));
  await dispatch(env, now);
  assert.equal(plan().lastSent, '2026-02-02');
});

integration('未配置的渠道在写入订阅和消耗额度前关闭', async ({ env, db, subscribe, messages }) => {
  delete env.BOT_TOKEN;
  assert.equal((await subscribe({ channel: 'telegram' })).status, 503);
  delete env.SMTP_AUTH_CODE;
  assert.equal((await subscribe()).status, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM limits_daily').get().n, 0);
  assert.equal(messages.length, 0);
  env.SMTP_AUTH_CODE = 'fake';
  assert.equal((await subscribe()).status, 200);
});

function smtpSocket(messages, result = '250 accepted', onData, commands = [], auth = '235 ok') {
  let server;
  const reply = line => server.enqueue(new TextEncoder().encode(line + '\r\n'));
  const replies = ['250 AUTH LOGIN', '334 user', '334 password', auth, '250 ok', '250 ok', '354 go'];
  return {
    closed: Promise.resolve(),
    async close() { server.close(); },
    readable: new ReadableStream({ start(controller) { server = controller; reply('220 ready'); } }),
    writable: new WritableStream({ async write(bytes) {
      const command = new TextDecoder().decode(bytes);
      commands.push(command);
      if (command === 'QUIT\r\n') return;
      if (commands.length === 1) {
        server.enqueue(new TextEncoder().encode('250-hello\r'));
        server.enqueue(new TextEncoder().encode('\n250-SIZE 10000\r\n'));
      }
      if (replies.length) return reply(replies.shift());
      const [headers] = command.split('\r\n\r\n');
      const boundary = headers.match(/boundary="([^"]+)"/)[1];
      const parts = command.split('--' + boundary).slice(1,-1).map(part =>
        Buffer.from(part.split('\r\n\r\n')[1], 'base64').toString());
      const subject = headers.match(/Subject: =\?UTF-8\?B\?(.+?)\?=/)[1];
      await onData?.();
      if (result.startsWith('250')) messages.push({
        subject: Buffer.from(subject, 'base64').toString(),
        textContent: parts[0], html: parts[1]
      });
      reply(result);
    } })
  };
}

integration('163 使用隐式 TLS，中文主题及验证码完整，拒绝地址注入', async ({ env, subscribe, messages }) => {
  for (const email of ['a@b.com\r\nRCPT TO:<x@y.com>', 'a,b@b.com', 'a@b.com\0']) {
    assert.equal((await subscribe({ email })).status, 400);
  }
  const commands = [];
  env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '250 ok', null, commands));
  assert.equal((await subscribe()).status, 200);
  assert.equal(env.connectSMTP.mock.callCount(), 1);
  assert.deepEqual(env.connectSMTP.mock.calls[0].arguments, [{ hostname: 'smtp.163.com', port: 465 }, { secureTransport: 'on' }]);
  assert.deepEqual(commands.slice(0, 7), ['EHLO api.test', 'AUTH LOGIN', btoa(env.FROM_EMAIL),
    btoa(env.SMTP_AUTH_CODE), 'MAIL FROM:<test@163.com>', 'RCPT TO:<me@example.org>', 'DATA'].map(line => line + '\r\n'));
  assert.ok(commands[7].endsWith('\r\n.\r\n'));
  assert.equal(messages[0].subject, 'DCA 定投提醒验证码');
  assert.match(messages[0].textContent, /验证码：\d{6}\r\nQQQ, SPY · 每月 31 日/);
  assert.doesNotMatch(messages[0].textContent, /https?:/);
});

integration('SMTP 拒收和网络错误仅记录阶段和状态，不泄露授权码、地址或链接', async ({ subscribe, env, messages }) => {
  const original = console.warn;
  const logs = [];
  console.warn = (...args) => logs.push(args);
  const sensitive = 'me@example.org ' + env.SMTP_AUTH_CODE + ' /confirm#secret';
  try {
    const commands = [];
    env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '', null, commands, '535 ' + sensitive));
    assert.equal((await subscribe()).status, 503);
    assert.equal(commands.length, 4);
    env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '554 ' + sensitive));
    assert.equal((await subscribe()).status, 503);
    env.connectSMTP.mock.mockImplementationOnce(() => { throw Error(sensitive); });
    assert.equal((await subscribe()).status, 503);
    assert.deepEqual(logs, [
      ['SMTP delivery failed', 'auth', 535, 'failure'],
      ['SMTP delivery failed', 'accept', 554, 'failure'],
      ['SMTP delivery failed', 'connect', 0, 'failure']
    ]);
  } finally {
    console.warn = original;
  }
});

const mailCode = message => message.textContent.match(/\b[0-9]{6}\b/)[0];

integration('验证码限次跨日不重置，错误请求不激活，超时和重放不可用', async ({ db, subscribe, post, messages, plan }) => {
  const { id } = await (await subscribe({ lang: 'en' })).json();
  const code = mailCode(messages[0]);
  const wrong = code === '000000' ? '000001' : '000000';
  assert.equal((await post('/verify', { id, code }, { Origin: 'https://other.test' })).status, 403);
  assert.equal((await post('/verify', { id, code: 123456 })).status, 400);
  assert.equal((await post('/verify', { id: '*', code })).status, 400);
  assert.equal((await post('/verify', { id: 'f'.repeat(32), code })).status, 410);
  const tries = await Promise.all(Array.from({length: 6}, () => post('/verify', {id, code: wrong})));
  assert.deepEqual(tries.map(r => r.status).sort(), [422,422,422,422,429,429]);
  assert.equal((await post('/verify', {id,code})).status, 429);
  assert.equal(db.prepare("SELECT used FROM limits_daily WHERE bucket=?").get('otp:' + id).used, 5);
  assert.equal(plan(), undefined);
  const next = await (await subscribe()).json();
  db.exec('UPDATE pending SET expires=0');
  assert.equal((await post('/verify', {id:next.id,code:mailCode(messages[1])})).status, 410);
  assert.equal(plan(), undefined);
});

integration('独立页面与网站跨域验证共用接口，发送失败不能留下可用验证码', async ({ env, db, post, subscribe, messages }) => {
  const html = await worker.fetch(new Request(env.API_URL + '/reminders'), env);
  assert.match(await html.text(), /one-time-code/);
  assert.match(html.headers.get('Content-Security-Policy'), /connect-src 'self'/);
  env.connectSMTP.mock.mockImplementationOnce(() => smtpSocket(messages, '554 denied'));
  assert.equal((await subscribe()).status, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending').get().n, 0);
  const headers = {Origin:env.API_URL};
  const {id} = await (await subscribe({}, headers)).json();
  const result = await post('/verify', {id,code:mailCode(messages[0])}, headers);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Access-Control-Allow-Origin'), env.API_URL);
  assert.equal((await post('/verify', {id,code:mailCode(messages[0])})).status, 410);
});

integration('并发确认落败时不删除此后新申请的验证码', async ({ db, env, subscribe, messages, post }) => {
  const { id } = await (await subscribe()).json();
  const batch = env.DB.batch;
  env.DB.batch = statements => {
    db.exec("DELETE FROM pending; INSERT INTO pending VALUES ('new','email','me@example.org','[]',15,'zh',9999999999999)");
    return batch(statements);
  };
  assert.equal((await post('/verify', { id, code: mailCode(messages[0]) })).status, 410);
  assert.equal(db.prepare('SELECT token FROM pending').get().token, 'new');
});

const portfolio = {
  kind: 'portfolio', strategy: 'kdFear', buyDay: 15, tierFactor: 1.5, fearThreshold: 10, total: 10000,
  items: [{ symbol: 'QQQ', weight: 60, fearCount: 2 }, { symbol: 'SPY', weight: 40, fearCount: 0 }]
};
const single = { ...portfolio, kind: 'single', total: undefined, items: [{ symbol: 'QQQ', weight: 100, fearCount: 1 }] };

integration('组合和单标的分开订阅，重订只旋转对应密钥，未授权时不存金额', async ({ db, subscribe, post, account, messages }) => {
  async function activate(plan) {
    const response = await subscribe({ plan });
    const {id} = await response.json();
    const message = messages.at(-1);
    assert.match(message.html, /定投助手/);
    assert.ok(message.html.includes(mailCode(message)));
    const res = await post('/verify',{id,code:mailCode(message)});
    return (await res.json()).url.split('#')[1];
  }
  for (const bad of [{...portfolio, items: []}, {...portfolio, tierFactor: 4}, {...portfolio, total: -5},
    {...portfolio,items: [single.items[0], single.items[0]]}, {...single,items:[{...single.items[0],symbol:'FAKE'}]}]) {
    assert.equal((await subscribe({plan:bad})).status,400);
  }
  const key = await activate(portfolio);
  assert.match(messages[0].html, /6,000.00/);
  assert.match(await (await account(key, '')).text(), /组合定投/);
  assert.equal((await account(key, 'save', {symbols:'SPY',buyDay:7})).status,400);
  await account(key,'pause');
  const other = await activate({...single,unrequested:99999});
  const rows = () => db.prepare('SELECT * FROM plans ORDER BY channel').all();
  assert.equal(rows().length,2);
  assert.equal(rows()[0].token,other);
  assert.doesNotMatch(rows()[0].symbols,/total|99999/);
  assert.equal(rows()[1].paused,1);
  const updated = await activate({...portfolio, strategy:'combined',buyDay:9});
  assert.notEqual(key,updated);
  await account(key,'delete');
  assert.equal(rows()[1].buyDay,9);
  assert.equal(rows()[1].paused,0);
  await account(updated,'delete');
  assert.equal(rows().length,1);
  assert.equal(rows()[0].token,other);
});

integration('收盘信号按组合汇总，行情缺失时延后，非月度日独立恐慌加投且同日去重', async ({env,db,messages}) => {
  const now = Date.parse('2026-12-15T22:00:00Z');
  const date = '2026-12-15';
  const day = {k:85,drawdown:0.15,days:[15]};
  const feed = {version:1,assets:{QQQ:{[date]:day}},scores:[{date:'2026-12-14',score:17},{date,score:9}]};
  db.prepare('INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,?,?,?)')
    .run('a'.repeat(32),'email:portfolio','me@example.org',JSON.stringify(portfolio),15,'zh',date);
  globalThis.fetch.mock.mockImplementation(async url=>{
    assert.equal(url,'https://site.test/DCA-tool/reminder-signals.json');
    return Response.json(feed);
  });
  await dispatch(env,now-7200000);
  assert.equal(globalThis.fetch.mock.callCount(),0);
  await dispatch(env,now);
  assert.equal(messages.length,0);
  feed.assets.SPY = {[date]:{...day,k:95}};
  await Promise.all([dispatch(env,now+1800000),dispatch(env,now+1800000)]);
  assert.equal(messages.length,1);
  assert.match(messages[0].textContent,/计划合计 25,000.00/);
  assert.match(messages[0].html,/QQQ.*SPY/s);
  assert.match(messages[0].html,/href="https:\/\/api.test\/manage#/);
  for(const [offset,score] of [[1,11],[2,9],[3,16],[6,8]]){
    const d='2026-12-'+(15+offset);
    feed.scores.push({date:d,score});
    for(const symbol of ['SPY','QQQ']) feed.assets[symbol][d]={...day,days:[]};
    await dispatch(env,now+offset*86400000);
    assert.equal(messages.length,offset===6?2:1);
  }
  assert.match(messages[1].textContent,/计划合计 12,000.00/);
});

import { initialCheck, evaluateSession } from '../reminders/strategy-delivery.mjs';
import { closedScores, signalHistory } from '../scripts/reminder-signals.mjs';

test('盘中指数不冒充收盘值，历史缺失不阻塞月度信号，休市日可独立触发恐慌加投', () => {
  assert.equal(initialCheck(single,'2026-12-19'),'2026-12-19');
  const scores = [{date:'2026-12-14',score:14},{date:'2026-12-15',score:8}];
  assert.deepEqual(closedScores(scores,{date:'2026-12-15',lastSuccessAt:'2026-12-15T19:00:00Z'}),scores.slice(0,1));
  const date='2026-12-15';
  const feed = { scores:scores.slice(0,1), assets:{ QQQ:{[date]:{k:90,drawdown:0.1,days:[15]}} } };
  assert.equal(evaluateSession(single,feed,date).rows[0].monthly,1);
  feed.scores.push({date:'2026-12-16',score:16});
  const result=evaluateSession({...single,strategy:'combined'},feed,date);
  assert.equal(result.rows[0].monthly,4);
  assert.equal(result.rows[0].extra,0);
  assert.equal(result.total,null);
  feed.scores.push({date:'2026-12-19',score:9});
  assert.equal(evaluateSession(single,feed,'2026-12-19').rows[0].extra,1);
});

integration('方案信号发送期间重订不会重复发送，过旧的游标可自动恢复', async ({ db,env,messages,subscribe,post }) => {
  const now=Date.parse('2026-12-15T22:00:00Z');
  const {id}=await (await subscribe({plan:single})).json();
  const code=mailCode(messages.shift());
  db.prepare('INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,?,?,?)')
    .run('a'.repeat(32),'email:QQQ','me@example.org',JSON.stringify(single),15,'zh','2025-01-04');
  const feed={ version:1,assets:{QQQ:{'2026-12-15':{k:85,drawdown:0,days:[15]}}},scores:[{date:'2026-12-15',score:11}] };
  globalThis.fetch.mock.mockImplementation(async()=>Response.json(feed));
  env.connectSMTP.mock.mockImplementationOnce(()=>smtpSocket(messages,'250 ok',async()=>{
    await post('/verify',{id,code});
    db.exec("UPDATE plans SET due='2026-12-15'");
  }));
  await dispatch(env,now);
  await dispatch(env,now+1800000);
  assert.equal(messages.length,1);
  assert.equal(db.prepare('SELECT lastSent FROM plans').get().lastSent,'2026-12-15');
});

test('行情摘要按主站策略保留跨月顺延日期', () => {
  const rows=['2026-01-30','2026-02-02','2026-02-03'].map(date=>({date,high:110,low:90,close:100}));
  const day=signalHistory(rows)['2026-02-02'];
  assert.deepEqual(day.days.sort((a,b)=>a-b),[1,2,31]);
});

import { signalMail } from '../reminders/strategy-delivery.mjs';

test('邮件右栏对齐主站的指数日期、读数和待确认状态，免责声明置底', async () => {
  const date = '2026-12-11';
  const plan = {...portfolio, buyDay:11};
  const history = {[date]:{k:75,drawdown:0,days:[11]}};
  const render = (scores, en=false) => {
    const result = evaluateSession(plan,{scores,assets:{QQQ:history,SPY:history}},date);
    return signalMail(plan,result,date,en,'https://api.test/manage#demo').body;
  };
  const scores = [{date,score:24.457},{date:'2026-12-14',score:8}];
  const {html,text} = render(scores);
  const site = await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const disclaimer = site.match(/data-i18n="disclaimer.body">([^<]+)</)[1];
  for (const body of [html,text]) {
    assert.match(body,/恐慌加投状态（2026-12-11）[\s\S]*等待下穿 10 点 · 当前 24.46[\s\S]*暂无待确认加投/);
    assert.ok(body.includes('/manage#demo') && body.indexOf('免责声明') > body.indexOf('/manage#demo'));
  }
  const header = html.split('<div class="signal-card"')[0];
  assert.match(header, /定投助手[\s\S]*<td align="right" valign="middle" style="padding-left:10px"><a href="https:\/\/api.test\/manage#demo"[^>]*>管理或取消订阅<\/a>/);
  assert.equal(html.match(/管理或取消订阅/g).length, 1);
  assert.ok(text.endsWith('免责声明 ' + disclaimer));
  assert.match(html, /<p style="[^"]*border-top:1px solid #dfe5eb[^"]*color:#7d8994;font-size:10px;line-height:1.8"><strong style="[^"]*font-weight:600;color:#607487">免责声明<\/strong>/);
  assert.ok(html.includes('免责声明</strong> ' + disclaimer + '</p>'));
  assert.match(render(scores,true).text,/Fear Status \(2026-12-11\)\nArmed below 10 · Now 24.46\nNo pending extra buys[\s\S]*Disclaimer /);
  const missing = render([{date:'2026-12-10',score:24}]).text;
  assert.match(missing,/恐慌加投状态\n当日暂无指数/);
  assert.doesNotMatch(missing,/当前 24|暂无待确认加投/);
});

test('策略邮件对齐三栏，月度与加投分开显示倍数和金额，暂估不使用未来行情', () => {
  const plan = {...single, total:80, buyDay:25};
  const date = '2026-12-11';
  const feed = { scores:[{date:'2026-12-10',score:14},{date,score:9}],assets:{QQQ:{
    '2026-11-25':{k:85,drawdown:0,days:[25]},
    [date]:{k:75,drawdown:0,days:[11]},
    '2026-12-28':{k:15,drawdown:0,days:[25]}
  }}};
  const render = p => signalMail(p,evaluateSession(p,feed,date),date,false,'https://api.test/manage#demo').body;
  const {text,html}=render(plan);
  for (const body of [text,html]) {
    assert.match(body,/最近一次月度信号[\s\S]*2026-11-25 · 合计 120.00[\s\S]*QQQ 1.5N · 120.00/);
    assert.match(body,/下一笔月度计划（预计）[\s\S]*2026-12-28 · 暂估 184.00[\s\S]*QQQ 2.3N · 184.00/);
    assert.match(body,/恐慌加投状态（2026-12-11）[\s\S]*等待回升至 15 点重置 · 当前 9.00[\s\S]*已触发加投 · 执行日待确认[\s\S]*QQQ 1N · 80.00/);
    assert.match(body,/计划合计 80.00/);
  }
  assert.equal(html.match(/class="status-cell"/g).length,3);
  const privateMail=render({...plan,total:undefined});
  assert.match(privateMail.html,/QQQ 2.3N/);
  assert.doesNotMatch(privateMail.text+privateMail.html,/184\.00|120\.00|80\.00|计划合计/);
});

test('金字塔月度信号当天暂无下期估计，未开启加投的文案与主站一致', () => {
  const plan={...single,strategy:'combined',total:80,items:[{...single.items[0],fearCount:0}]};
  const date='2026-12-15';
  const result=evaluateSession(plan,{assets:{QQQ:{[date]:{drawdown:0.1,k:20,days:[15],high:100,close:90}}}},date);
  const {text}=signalMail(plan,result,date,false,'https://api.test/manage#demo').body;
  assert.match(text,/QQQ 4N · 320.00/);
  assert.match(text,/2027-01-15\n等待行情更新/);
  assert.match(text,/未启用恐慌加投/);
});

integration('指数晚到不阻塞月度计划，补齐后只发额外加投且不重复月度', async ({env,db,messages,plan}) => {
  const now=Date.parse('2026-12-15T22:00:00Z');
  const date='2026-12-15';
  const feed={version:1,assets:{QQQ:{'2026-12-14':{k:90,drawdown:0,days:[14]},[date]:{k:95,drawdown:0,days:[15]}}},scores:[{date:'2026-12-11',score:16}]};
  db.prepare('INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,?,?,?)')
    .run('a'.repeat(32),'email:QQQ','me@example.org',JSON.stringify({...single,total:80}),15,'zh','2026-12-14');
  globalThis.fetch.mock.mockImplementation(async()=>Response.json(feed));
  await dispatch(env,now);
  await dispatch(env,now+1800000);
  assert.equal(messages.length,1);
  assert.match(messages[0].textContent,/月度定投信号 · 计划合计 80.00/);
  assert.equal(plan().due,'2026-12-14');
  feed.assets.QQQ['2026-12-14']={k:90,drawdown:0,days:[14]};
  feed.scores.push({date,score:8});
  for(const offset of [3600000,3720000,3840000]) await dispatch(env,now+offset);
  assert.equal(messages.length,2);
  assert.match(messages[1].textContent,/恐慌加投信号 · 计划合计 80.00/);
  assert.equal(plan().lastSent,date);
  assert.equal(plan().due,'2026-12-16');
});

import { deliverConfirmations } from '../reminders/confirmations.mjs';
import { runInNewContext } from 'node:vm';

integration('管理落地页只自动提交完整凭证，缺失时保留订阅并提示复制链接', async ({env,account,subscribe,post,messages}) => {
  const {id} = await (await subscribe({plan:portfolio})).json();
  const {url} = await (await post('/verify',{id,code:mailCode(messages[0])})).json();
  const html = await (await worker.fetch(new Request(env.API_URL + '/manage'), env)).text();
  const script = html.match(/<script>([\s\S]+?)<\/script>/)[1];
  for (const hash of ['', '#bad', new URL(url).hash]) {
    let submitted, error;
    const form = { elements:{key:{}}, submit(){submitted = this.elements.key.value;}, replaceWith(msg){error = msg;} };
    runInNewContext(script,{location:{hash},document:{getElementById:id=>id==='access' && form}});
    if (hash.length === 33) assert.match(await (await account(submitted,'')).text(),/已启用/);
    else {
      assert.equal(submitted,undefined);
      assert.match(error,/链接不完整/);
    }
  }
});

integration('无信号日立即发一封组合确认邮件，使用共同收盘日，不触发交易或改变进度', async ({env,subscribe,messages,plan,post,db}) => {
  const day = {k:75,drawdown:0,days:[11]};
  const history = {'2025-11-25':{...day,days:[25]},'2025-12-11':day};
  globalThis.fetch.mock.mockImplementation(async()=>Response.json({version:1, scores:[],
    assets:{QQQ:{...history,'2025-12-12':day},SPY:history}}));
  const {id}=await (await subscribe({plan:{...portfolio,buyDay:25}})).json();
  const payload={id,code:mailCode(messages[0])};
  const tasks=[];
  const response=await worker.fetch(new Request(env.API_URL+'/verify',{
    method:'POST',headers:{Origin:'https://site.test','Content-Type':'application/json'},body:JSON.stringify(payload)
  }),env,{waitUntil:task=>tasks.push(task)});
  const {url}=await response.json();
  const before=plan();
  assert.equal(tasks.length,1);
  await Promise.all([...tasks,deliverConfirmations(env,Date.now())]);
  assert.equal((await post('/verify',payload)).status,410);
  assert.equal(messages.length,2);
  const m=messages[1];
  assert.equal(m.subject,'DCA 订阅成功');
  assert.equal(m.html.match(/class="status-cell"/g).length,3);
  assert.ok(m.html.includes(url));
  assert.match(m.textContent,/行情截至 2025-12-11[\s\S]*QQQ 2.3N · 13,800.00[\s\S]*订阅已确认。以上是最近收盘时的方案预览/);
  assert.match(m.html,/<strong[^>]*>订阅已确认。<\/strong>以上是最近收盘时的方案预览/);
  assert.doesNotMatch(m.textContent,/本邮件仅确认订阅|未执行交易/);
  assert.doesNotMatch(m.textContent,/预计执行日|恐慌加投信号|计划合计/);
  assert.deepEqual(plan(),before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM confirmations').get().n,0);
});

integration('确认邮件失败可重试，重订替换任务，行情不可用时只发参数，退订清队列', async ({env,subscribe,post,plan,account,messages,db})=>{
  const activate=async()=>{
    const {id}=await (await subscribe({plan:single,lang:'en'})).json();
    assert.equal((await post('/verify',{id,code:mailCode(messages.at(-1))})).status,200);
    return plan().token;
  };
  globalThis.fetch.mock.mockImplementation(async()=>new Response(null,{status:503}));
  const old=await activate();
  const now=Date.now();
  env.connectSMTP.mock.mockImplementationOnce(()=>smtpSocket(messages,'554 denied'));
  await deliverConfirmations(env,now);
  assert.equal(plan().token,old);
  await deliverConfirmations(env,now+100);
  assert.equal(messages.length,1);
  const fresh=await activate();
  assert.notEqual(fresh,old);
  await deliverConfirmations(env,now+200);
  await deliverConfirmations(env,now+600000);
  assert.equal(messages.length,3);
  assert.ok(messages[2].html.includes(fresh));
  assert.doesNotMatch(messages[2].textContent,/Planned total|1N ·|10,000.00/);
  assert.match(messages[2].textContent,/Market data is unavailable/);
  await account(await activate(),'delete');
  assert.equal(db.prepare('SELECT count(*) AS n FROM confirmations').get().n,0);
});

integration('确认邮件失败按阶梯退避重试，覆盖超过 22 小时后再放弃', async ({env,subscribe,post,plan,messages,db})=>{
  const {id}=await (await subscribe({plan:single,lang:'zh'})).json();
  assert.equal((await post('/verify',{id,code:mailCode(messages[0])})).status,200);
  const key=plan().token;
  const delays=[5,15,60,180,360,720];
  let now=Date.now();
  for (let i=0;i<delays.length;i++) {
    env.connectSMTP.mock.mockImplementationOnce(()=>smtpSocket(messages,'535 auth'));
    await deliverConfirmations(env,now);
    const job=db.prepare('SELECT attempts,retryAt FROM confirmations WHERE token=?').get(key);
    assert.equal(job.attempts,i+1);
    assert.equal(job.retryAt,now+delays[i]*60000);
    await deliverConfirmations(env,job.retryAt-1);
    assert.equal(db.prepare('SELECT attempts FROM confirmations WHERE token=?').get(key).attempts,i+1);
    now=job.retryAt;
  }
  env.connectSMTP.mock.mockImplementationOnce(()=>smtpSocket(messages,'535 auth'));
  await deliverConfirmations(env,now);
  assert.equal(db.prepare('SELECT * FROM confirmations WHERE token=?').get(key),undefined);
});

integration('暂停正式提醒仍能收到确认回执并恢复订阅', async ({env,subscribe,post,plan,account,messages})=>{
  const {id}=await (await subscribe()).json();
  const {url}=await (await post('/verify',{id,code:mailCode(messages[0])})).json();
  const key=new URL(url).hash.slice(1);
  await account(key,'pause');
  await deliverConfirmations(env,Date.now());
  assert.equal(plan().paused,1);
  assert.equal(messages.length,2);
  assert.ok(messages[1].html.includes(url));
  assert.match(messages[1].textContent,/每月日期提醒已保存/);
  await account(key,'resume');
  assert.equal(plan().paused,0);
});

integration('发送记录不含邮箱、验证码、管理密钥和金额；记录故障不导致重复发信',async({db,subscribe,messages,env})=>{
  assert.equal((await subscribe({plan:portfolio})).status,200);
  const first=db.prepare('SELECT * FROM reminder_events').get();
  assert.equal(first.kind,'verification');
  assert.equal(first.state,'accepted');
  assert.equal(first.scope,'email:portfolio');
  assert.doesNotMatch(JSON.stringify(first),/@|manage#|10,000|验证码/);
  env.connectSMTP.mock.mockImplementationOnce(()=>smtpSocket(messages,'550 denied'));
  assert.equal((await subscribe()).status,503);
  const failed=db.prepare("SELECT * FROM reminder_events WHERE state='failed'").get();
  assert.equal(failed.detail,'accept 550');
  db.exec('DROP TABLE reminder_events');
  assert.equal((await subscribe()).status,200);
  assert.equal(messages.length,2);
});

integration('整点调度更新心跳，清理 30 天以前的记录；监控表缺失不影响原有清理',async({db,env})=>{
  const scheduledTime=Date.parse('2026-12-12T16:00:00Z');
  const cutoff=scheduledTime-30*86400000;
  const log=db.prepare("INSERT INTO reminder_events VALUES(NULL,?,'hash','email','calendar','accepted','',1)");
  log.run(cutoff-1);
  log.run(cutoff);
  await worker.scheduled({scheduledTime},env);
  assert.deepEqual(db.prepare('SELECT at FROM reminder_events').all().map(row=>row.at),[cutoff]);
  assert.deepEqual(db.prepare('SELECT name FROM reminder_health WHERE at=? ORDER BY name').all(scheduledTime).map(row=>row.name),['finished','started']);
  db.exec("DROP TABLE reminder_events; DROP TABLE reminder_health; INSERT INTO limits_daily VALUES ('expired',1,1)");
  await worker.scheduled({scheduledTime},env);
  assert.equal(db.prepare('SELECT count(*) AS n FROM limits_daily').get().n,0);
});

integration('整点满载时保留正式投递容量，确认分批处理，记录合并写入',async({db,env,messages})=>{
  const date='2026-12-15';
  const scheduledTime=Date.parse(date+'T22:00:00Z');
  const day={k:85,drawdown:0.15,days:[15]};
  const feed={version:1,assets:{QQQ:{[date]:day},SPY:{[date]:day}},scores:[{date,score:9}]};
  globalThis.fetch.mock.mockImplementation(async url=>url.includes('telegram.org')?Response.json({ok:true}):Response.json(feed));
  const insert=db.prepare("INSERT INTO plans(token,channel,target,symbols,buyDay,lang,due) VALUES (?,?,?,?,15,'zh',?)");
  for(let i=0;i<4;i++){
    const target='test'+i+'@example.org';
    insert.run('s'+i,'email:portfolio',target,JSON.stringify(portfolio),date);
    insert.run('m'+i,'email',target,'["QQQ"]',date);
    insert.run('t'+i,'telegram',String(i),'["QQQ"]',date);
    db.prepare('INSERT INTO confirmations(token) VALUES(?)').run('s'+i);
  }
  let queries=0;
  const {prepare,batch}=env.DB;
  env.DB.prepare=sql=>{queries++;return prepare(sql);};
  env.DB.batch=entries=>{queries-=entries.length-1;return batch(entries);};
  await worker.scheduled({scheduledTime},env);
  assert.equal(messages.length,10);
  assert.equal(db.prepare('SELECT count(*) n FROM reminder_events').get().n,10);
  assert.equal(db.prepare('SELECT count(*) n FROM confirmations').get().n,2);
  assert.equal(db.prepare('SELECT count(*) n FROM plans WHERE lastSent IS NOT NULL').get().n,12);
  assert.ok(queries+globalThis.fetch.mock.callCount()<=50);
});

integration('无 Content-Length 的超大流式 POST 返回 413',async({env})=>{
  const bigStream=new ReadableStream({
    start(controller){
      controller.enqueue(new TextEncoder().encode('x'.repeat(70000)));
      controller.close();
    }
  });
  const chunked=new Request('https://api.test/manage',{method:'POST',body:bigStream,duplex:'half'});
  assert.equal((await worker.fetch(chunked,env)).status,413);
});
