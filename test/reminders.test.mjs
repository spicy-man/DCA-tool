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
    WEBHOOK_SECRET: 'private', BOT_NAME: 'reminder_bot', BOT_TOKEN: 'fake', BREVO_KEY: 'fake', FROM_EMAIL: 'test@example.org' };
  const messages = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.match(url, /^https:\/\/api\.(telegram\.org|brevo\.com)\//);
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
  assert.equal((await subscribe()).status, 200);
  const key = messages[0].textContent.split('#')[1];
  const confirm = () => post('/confirm', new URLSearchParams({ key, action: 'confirm' }));
  await post('/confirm', new URLSearchParams({ key }));
  assert.equal(plan(), undefined);
  await Promise.all([confirm(), confirm()]);
  const original = plan().token;
  assert.notEqual(original, key);
  await account(original, 'pause');
  assert.equal(plan().paused, 1);
  await account(original, 'save', { symbols: 'SMH', buyDay: '9' });
  assert.equal(plan().symbols, '["SMH"]');
  assert.equal(plan().paused, 1);
  await account(original, 'resume');
  assert.equal(plan().paused, 0);
  await subscribe({ buyDay: 8 });
  await post('/confirm', new URLSearchParams({ key: messages[1].textContent.split('#')[1], action: 'confirm' }));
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
  globalThis.fetch.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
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
  await subscribe();
  const key = messages[0].textContent.split('#')[1];
  globalThis.fetch.mock.mockImplementationOnce(async () => {
    await post('/confirm', new URLSearchParams({ key, action: 'confirm' }));
    return Response.json({ ok: true });
  });
  await dispatch(env, now);
  assert.equal(plan().lastSent, '2026-02-02');
});

integration('未配置的渠道在写入订阅和消耗额度前关闭', async ({ env, db, subscribe, messages }) => {
  delete env.BOT_TOKEN;
  assert.equal((await subscribe({ channel: 'telegram' })).status, 503);
  delete env.BREVO_KEY;
  assert.equal((await subscribe()).status, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pending').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM limits_daily').get().n, 0);
  assert.equal(messages.length, 0);
  env.BREVO_KEY = 'fake';
  assert.equal((await subscribe()).status, 200);
});

integration('Brevo 异常仅记录状态码和预定义分类，不泄露密钥、邮箱或确认链接', async ({ subscribe, env }) => {
  const original = console.warn;
  const logs = [];
  console.warn = (...args) => logs.push(args);
  const sensitive = 'me@example.org ' + env.BREVO_KEY + ' /confirm#secret';
  try {
    const cases = [
      [403, () => Response.json({ code: 'permission_denied', message: 'Your SMTP account is not yet activated ' + sensitive }, { status: 403 })],
      [502, () => new Response(sensitive, { status: 502 })],
      [0, () => { throw new DOMException(sensitive, 'TimeoutError'); }]
    ];
    for (const [status, error] of cases) {
      globalThis.fetch.mock.mockImplementationOnce(error);
      const response = await subscribe();
      assert.equal(response.status, 503);
      assert.equal(await response.text(), '');
      assert.equal(logs.at(-1)?.[0], 'Brevo delivery failed');
      assert.equal(logs.at(-1)[1], status);
    }
    assert.equal(logs.length, 3);
    assert.match(JSON.stringify(logs[0]), /activat/i);
    assert.match(JSON.stringify(logs[2]), /timeout/i);
    assert.doesNotMatch(JSON.stringify(logs), /example.org|fake|secret|confirm#|Your SMTP/);
  } finally {
    console.warn = original;
  }
});
