import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { NASDAQ_FUNDS, normalizeFundQuotes, premiumRate, sortFunds } from '../public/js/domain/funds.mjs';
import { initFundComparison } from '../public/js/features/funds/comparison.mjs';
import { FUND_QUOTES_URL, TENCENT_QUOTES_URL, parseFundProfile, parseTencentQuotes, fetchFundSnapshot } from '../server/fund-quotes.mjs';
import { refreshFunds } from '../server/updater.mjs';

const now = Date.parse('2026-10-26T08:00:00Z');
const payload = () => ({ rc: 0, data: { diff: NASDAQ_FUNDS.map(({ code }) => ({
  f12: code, f2: 1.661, f441: 1.4495, f3: -0.42, f6: 900000000,
  f38: 200000000, f124: Date.parse('2026-10-26T07:00:00Z') / 1000
})) } });
const profile = '<th>净资产规模</th><td>346.82亿元（截止至：2026年06月30日）' +
  '<th>管理费率</th><td>0.80%（每年）</td><th>托管费率</th><td>0.20%（每年）</td>';
function tencent() {
  return NASDAQ_FUNDS.map(({ code }) => {
    const fields = Array(88).fill('');
    for (const [index, value] of Object.entries({ 2: code, 3: '1.661', 30: '20261026150000',
      32: '-0.42', 57: '92924.9249', 72: '22954410164', 77: '14.59', 78: '1.4495', 82: 'CNY' })) fields[index] = value;
    return `v_${code.startsWith('5') ? 'sh' : 'sz'}${code}="${fields.join('~')}";`;
  }).join('\n');
}

test('腾讯备用源校验溢价口径、人民币、完整名单和成交额单位', () => {
  const rows = parseTencentQuotes(tencent(), now);
  assert.equal(rows[0].price, 1.661);
  assert.equal(rows[0].iopv, 1.4495);
  assert.equal(rows[0].amount, 929249249);
  assert.equal(rows[0].quoteDate, '2026-10-26');
  assert.throws(() => parseTencentQuotes(tencent().replace('~14.59~', '~1.59~'), now));
  assert.throws(() => parseTencentQuotes(tencent().replace('~CNY~', '~USD~'), now));
  assert.throws(() => parseTencentQuotes(tencent().split('\n').slice(1).join('\n'), now));
});

test('主源延迟落后缓存时尝试备用源，两源均倒退时拒绝替换', async () => {
  const previous = { rows: parseTencentQuotes(tencent().replaceAll('20261026150000', '20261026151500'), now) };
  const saved = structuredClone(previous);
  let backupCalls = 0;
  const options = { now, previous, fetchText: async url => {
    if (url === FUND_QUOTES_URL) return JSON.stringify(payload());
    if (url === TENCENT_QUOTES_URL) {
      backupCalls++;
      return tencent().replaceAll('20261026150000', '20261026153000');
    }
    return profile;
  } };
  const next = await fetchFundSnapshot(options);
  assert.equal(backupCalls, 1);
  assert.equal(next.quoteSource, '腾讯财经');
  assert.equal(next.rows[0].quoteTime, '2026-10-26T07:30:00.000Z');
  await assert.rejects(fetchFundSnapshot({ ...options, fetchText: async url =>
    url === FUND_QUOTES_URL ? JSON.stringify(payload()) : tencent() }), /基金行情时间倒退/);
  assert.deepEqual(previous, saved);
});

test('溢价以价格和IOPV计算，缺失/零净值不产生虚假溢价；全部12只校验', () => {
  assert.equal(NASDAQ_FUNDS.length, 12);
  const rows = normalizeFundQuotes(payload(), now);
  assert.equal(rows[0].premium.toFixed(2), '14.59');
  assert.equal(rows[0].quoteDate, '2026-10-26');
  for (const value of [0, null, '', '-', undefined]) {
    const p = payload(); p.data.diff[0].f441 = value;
    assert.equal(normalizeFundQuotes(p, now)[0].premium, null);
  }
  assert.equal(premiumRate(1, 0), null);
  const p = payload(); p.data.diff[0].f2 = null;
  assert.throws(() => normalizeFundQuotes(p, now));
  p.data.diff.shift(); assert.throws(() => normalizeFundQuotes(p, now));
  const dup = payload(); dup.data.diff.push(dup.data.diff[0]);
  assert.throws(() => normalizeFundQuotes(dup, now));
  assert.throws(() => normalizeFundQuotes(payload(), now - 86400000));
  assert.throws(() => normalizeFundQuotes(payload(), now + 16 * 86400000));
});

test('净资产来自披露规模，不用市价乘份额；缺失费率不被转换为零', () => {
  assert.deepEqual(parseFundProfile(profile), { netAssets: 34682000000, scaleDate: '2026-06-30', annualFee: 1 });
  assert.deepEqual(parseFundProfile('接口繁忙'), { netAssets: null, scaleDate: null, annualFee: null });
});

test('排序折价在前，未知数据无论方向都排最后，不修改快照顺序', () => {
  const rows = [{ code: 'a', premium: null }, { code: 'b', premium: 10 }, { code: 'c', premium: -2 }];
  assert.deepEqual(sortFunds(rows).map(r => r.code), ['c', 'b', 'a']);
  assert.deepEqual(sortFunds(rows, 'premium', 'desc').map(r => r.code), ['b', 'c', 'a']);
  assert.equal(rows[0].code, 'a');
});

test('双排序仅在第一条件相同时比较第二条件，分别支持升降序与缺失值', () => {
  const rows = [
    { code: 'a', annualFee: 0.6, netAssets: 100 },
    { code: 'b', annualFee: 0.6, netAssets: 20 },
    { code: 'c', annualFee: 1, netAssets: 1000 },
    { code: 'd', annualFee: null, netAssets: 30 },
    { code: 'e', annualFee: null, netAssets: 200 },
    { code: 'f', annualFee: 0.6, netAssets: null }
  ];
  const codes = (direction, secondary) => sortFunds(rows, 'annualFee', direction, secondary).map(r => r.code);
  assert.deepEqual(codes('asc', { key: 'netAssets', direction: 'desc' }), ['a', 'b', 'f', 'c', 'e', 'd']);
  assert.deepEqual(codes('asc', { key: 'netAssets', direction: 'asc' }), ['b', 'a', 'f', 'c', 'd', 'e']);
  assert.deepEqual(codes('desc', { key: 'netAssets', direction: 'desc' }), ['c', 'a', 'b', 'f', 'e', 'd']);
  assert.deepEqual(codes('asc', { key: 'annualFee', direction: 'desc' }), ['a', 'b', 'f', 'c', 'd', 'e']);
});

test('表头支持成交额、净值和日期排序，第二条件可用于同日行情', () => {
  const rows = [{ code: 'b', quoteDate: '2026-10-26', amount: 100, iopv: 2 },
    { code: 'a', quoteDate: '2026-10-26', amount: 20, iopv: 3 },
    { code: 'c', quoteDate: '2026-10-23', amount: null, iopv: null }];
  assert.deepEqual(sortFunds(rows, 'quoteDate', 'desc', { key: 'amount', direction: 'asc' }).map(r => r.code), ['a', 'b', 'c']);
  assert.deepEqual(sortFunds(rows, 'iopv', 'desc').map(r => r.code), ['a', 'b', 'c']);
  assert.deepEqual(sortFunds(rows, 'code', 'asc').map(r => r.code), ['a', 'b', 'c']);
});

test('更新在锁内原子保存；网络/缺失/日期倒退保留旧行情并记录失败', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dca-funds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { dataDir: dir, now,
    fetchText: async url => url === FUND_QUOTES_URL ? JSON.stringify(payload()) : profile };
  const first = await refreshFunds(options);
  assert.equal(first.ok, true);
  assert.equal(first.rows.length, 12);
  assert.equal(first.rows[0].netAssets, 34682000000);
  let failed = await refreshFunds({ ...options, now: now + 1000, fetchText: async () => { throw Error('private URL'); } });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.rows, first.rows);
  assert.equal(failed.checkedAt, first.checkedAt);
  assert.doesNotMatch(JSON.stringify(failed), /private URL/);
  const old = payload(); old.data.diff.forEach(r => { r.f124 -= 86400; });
  failed = await refreshFunds({ ...options, fetchText: async () => JSON.stringify(old) });
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.rows, first.rows);
  // Missing profile data retains independently dated disclosures, but current quotes can update.
  const recovered = await refreshFunds({ ...options, fetchText: async url => {
    if (url === FUND_QUOTES_URL) return JSON.stringify(payload());
    throw Error('profile unavailable');
  } });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.rows[0].netAssets, first.rows[0].netAssets);
  assert.equal(recovered.error, undefined);
  const { groups, complete, ...saved } = recovered;
  assert.equal(groups.length, 2);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'nasdaq100-etfs.json'), 'utf8')), saved);
  await writeFile(path.join(dir, '.refresh.lock'), 'busy');
  await assert.rejects(refreshFunds(options), { code: 'ELOCKED' });
});

test('东方财富不可用时使用腾讯，真实来源写入快照', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dca-funds-backup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = await refreshFunds({ dataDir: dir, now, fetchText: async url => {
    if (url === FUND_QUOTES_URL) throw Error('network unavailable');
    return url === TENCENT_QUOTES_URL ? tencent() : profile;
  } });
  assert.equal(result.ok, true);
  assert.equal(result.quoteSource, '腾讯财经');
  assert.equal(result.rows[0].netAssets, 34682000000);
});

test('基金对比页切回前台遵守冷却并跳过未变更快照重绘，离线失败保留当前列表', async t => {
  const nodes = new Map();
  const element = () => ({
    textContent: '', value: '', href: '', hidden: false, children: [], options: [], listeners: {},
    classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, closest() { return this; },
    replaceChildren(...values) { this.children = values; },
    append(...values) { this.children.push(...values); },
    addEventListener(key, fn) { this.listeners[key] = fn; },
    querySelector() { return element(); }
  });
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const docListeners = {};
  const doc = {
    visibilityState: 'visible',
    body: { dataset: { fundGroup: 'nasdaq100' } },
    getElementById: $,
    createElement: element,
    querySelectorAll: () => [],
    addEventListener(key, fn) { docListeners[key] = fn; }
  };
  let now = 2_000_000;
  t.mock.method(Date, 'now', () => now);
  const nav = { onLine: true };
  for (const [key, value] of Object.entries({ document: doc, navigator: nav })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  let snapshot = {
    version: 1,
    groupId: 'nasdaq100',
    ok: true,
    checkedAt: '2026-10-26T07:05:00Z',
    rows: [{ code: '513100', manager: '国泰', price: 1.5, iopv: 1.4, premium: 7.14, amount: 5e8, netAssets: 1e10, annualFee: 0.6, quoteDate: '2026-10-26' }],
    performance: { version: 2, ok: true, complete: true, endDate: '2026-10-26', benchmark: { code: 'QQQ', price: 500, quoteDate: '2026-10-26' }, funds: {} }
  };
  let fetches = 0;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches++;
    if (fail) throw Error('offline');
    return { ok: true, json: async () => snapshot };
  });

  initFundComparison();
  for (let i = 0; i < 20 && $('fund-table').children.length === 0; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(fetches, 1);
  assert.equal($('fund-table').children.length, 1);
  const initialRow = $('fund-table').children[0];

  // Within cooldown / offline skips fetch.
  now += 30_000;
  await docListeners.visibilitychange();
  now += 40_000;
  nav.onLine = false;
  await docListeners.visibilitychange();
  nav.onLine = true;
  assert.equal(fetches, 1);

  // Offline error after cooldown keeps existing table intact.
  now += 70_000;
  fail = true;
  await docListeners.visibilitychange();
  assert.equal(fetches, 2);
  assert.equal($('fund-table').children[0], initialRow);
  assert.equal($('fund-empty').hidden, true);

  // Identical snapshot skips DOM replacement.
  fail = false;
  now += 70_000;
  await docListeners.visibilitychange();
  assert.equal(fetches, 3);
  assert.equal($('fund-table').children[0], initialRow);

  // Advanced checkedAt re-renders with updated data.
  snapshot = { ...snapshot, checkedAt: '2026-10-27T07:05:00Z', rows: [{ ...snapshot.rows[0], price: 1.6 }] };
  now += 70_000;
  await docListeners.visibilitychange();
  assert.equal(fetches, 4);
  assert.notEqual($('fund-table').children[0], initialRow);
});

test('国内ETF对比页把溢价率与年费率排在前面且不使用会在iOS显示为emoji的箭头', async t => {
  const pub = new URL('../public/', import.meta.url);
  const html = await readFile(new URL('funds.html', pub), 'utf8');
  const sorts = [...html.matchAll(/data-fund-sort="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(sorts.slice(0, 4), ['code', 'premium', 'annualFee', 'netAssets']);
  assert.doesNotMatch(html, /[↕↗]/);
  const nodes = new Map();
  const element = () => ({
    textContent: '', value: '', href: '', hidden: false, title: '', children: [], options: [], listeners: {},
    dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, setAttribute(name, value) { this['attr:' + name] = value; }, removeAttribute(name) { delete this['attr:' + name]; }, closest() { return this; },
    replaceChildren(...values) { this.children = values; },
    append(...values) { this.children.push(...values); },
    addEventListener(key, fn) { this.listeners[key] = fn; },
    querySelector() { return this.indicator || (this.indicator = element()); }
  });
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const headerButtons = ['code', 'premium', 'annualFee', 'netAssets'].map(key => {
    const button = element();
    button.dataset = { fundSort: key };
    button.indicator = element();
    return button;
  });
  const metaDesc = element();
  const doc = {
    title: '',
    visibilityState: 'visible',
    body: { dataset: { fundGroup: 'nasdaq100' } },
    getElementById: $,
    createElement: element,
    querySelector: selector => (selector === 'meta[name="description"]' ? metaDesc : null),
    querySelectorAll: () => headerButtons,
    addEventListener() {}
  };
  const loc = { search: '?group=sp500' };
  let popstate;
  const addEventListener = (type, listener) => { if (type === 'popstate') popstate = listener; };
  for (const [key, value] of Object.entries({ document: doc, location: loc, addEventListener, navigator: { onLine: true } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const snapshot = {
    version: 1,
    groupId: 'sp500',
    ok: true,
    checkedAt: '2026-10-26T07:05:00Z',
    rows: [{
      code: '513500', manager: '博时', price: 1.5, iopv: 1.4, premium: 7.14,
      amount: 5e8, netAssets: 1e10, scaleDate: '2026-06-30', annualFee: 0.6,
      profileCheckedAt: '2026-10-26T07:00:00Z', quoteDate: '2026-10-26'
    }],
    performance: {
      version: 2, ok: true, complete: true, endDate: '2026-10-26',
      benchmark: { code: 'SPY', price: 500, quoteDate: '2026-10-26', periods: {} },
      rows: [{ code: '513500', ok: true, periods: { 1: { status: 'ok', return: 25, startDate: '2025-10-26', endDate: '2026-10-26' } } }]
    }
  };
  const requested = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(url);
    return { ok: true, json: async () => snapshot };
  });
  initFundComparison();
  for (let i = 0; i < 20 && $('fund-table').children.length === 0; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(requested.some(u => u.includes('sp500-etfs.json')));
  assert.equal(doc.title, '标普500 ETF 对比 · 定投助手');
  assert.equal($('fund-heading').textContent, '场内ETF对比');
  assert.equal($('fund-group-sp500')['attr:aria-current'], 'page');
  assert.equal($('fund-group-nasdaq100')['attr:aria-current'], undefined);
  assert.match($('fund-method').textContent, /本页数据仅作国内场内 ETF 对比参考/);
  assert.doesNotMatch($('fund-method').textContent, /上方美股定投回测/);
  assert.match(metaDesc['attr:content'], /标普500 ETF/);
  assert.equal($('fund-table-scroll')['attr:aria-label'], '标普500 ETF 对比，可横向滚动');
  assert.equal($('benchmark-fee-source').textContent, 'SPY 总费用率：State Street 官方披露');
  const cells = $('fund-table').children[0].children;
  assert.equal(cells[1].textContent, '+7.14%');
  assert.equal(cells[2].textContent, '0.60%');
  assert.match(cells[2].title, /管理费＋托管费/);
  assert.equal(cells[3].textContent, '100.00');
  assert.equal(cells[3].children[0].textContent, '截至 2026-06-30');
  assert.equal(cells[4].textContent, '1.500');
  assert.equal(cells[5].textContent, '1.4000');
  assert.equal(cells[6].textContent, '5.00');
  assert.equal(cells[7].textContent, '2026-10-26');
  assert.equal(cells[8].textContent, '+25.00%');
  assert.match(cells[8].title, /2025-10-26 至 2026-10-26/);
  assert.equal(headerButtons[1].indicator.textContent, '↑1');
  assert.equal(headerButtons[2].indicator.textContent, '');

  // Unknown query param safely falls back to nasdaq100, and clicking group tab switches in-place.
  loc.search = '?group=unknown';
  doc.body.dataset.fundGroup = 'nasdaq100';
  requested.length = 0;
  initFundComparison();
  assert.equal(doc.title, '纳斯达克100 ETF 对比 · 定投助手');
  assert.equal($('fund-heading').textContent, '场内ETF对比');
  assert.equal($('fund-group-nasdaq100')['attr:aria-current'], 'page');
  assert.equal($('fund-group-sp500')['attr:aria-current'], undefined);
  assert.ok(requested.some(u => u.includes('nasdaq100-etfs.json')));
  requested.length = 0;
  let prevented = false;
  $('fund-lowest-name').textContent = 'waiting';
  $('fund-group-sp500').listeners.click({ button: 0, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(doc.title, '标普500 ETF 对比 · 定投助手');
  assert.equal($('fund-group-sp500')['attr:aria-current'], 'page');
  assert.equal($('fund-group-nasdaq100')['attr:aria-current'], undefined);
  assert.ok(requested.some(u => u.includes('sp500-etfs.json')));
  for (let i = 0; i < 20 && !$('fund-lowest-name').textContent.includes('博时'); i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal($('fund-table').children.length, 1);
  assert.match($('fund-lowest-name').textContent, /博时/);

  loc.search = '';
  popstate();
  assert.equal(doc.title, '纳斯达克100 ETF 对比 · 定投助手');
  assert.match(requested.at(-1), /nasdaq100-etfs/);
  loc.search = '?group=sp500';
  popstate();
  assert.match(requested.at(-1), /sp500-etfs/);
  await new Promise(resolve => setImmediate(resolve));
  assert.match($('fund-lowest-name').textContent, /博时/);

  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }));
  $('fund-group-nasdaq100').listeners.click({ button: 0, preventDefault() {} });
  const assertEmptyGroup = () => {
    for (const id of ['fund-table', 'fund-benchmark']) assert.equal($(id).children.length, 0);
    for (const id of ['fund-lowest', 'fund-turnover', 'fund-date']) assert.equal($(id).textContent, '—');
    assert.doesNotMatch($('fund-lowest-name').textContent, /博时/);
    assert.match($('fund-coverage').textContent, /^0 . 12 /);
    assert.doesNotMatch($('fund-performance-status').textContent, /2026-10-26/);
  };
  assertEmptyGroup();
  assert.equal($('fund-empty').hidden, true);
  await new Promise(resolve => setImmediate(resolve));
  assertEmptyGroup();
  assert.equal($('fund-empty').hidden, false);
  assert.match($('fund-updated').textContent, /失败/);

  // Initial snapshot failure clears loading text in #fund-performance-status.
  $('fund-performance-status').textContent = '正在读取历史涨幅…';
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }));
  initFundComparison();
  for (let i = 0; i < 20 && !$('fund-updated').textContent.includes('失败'); i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.match($('fund-updated').textContent, /基金快照读取失败/);
  assert.match($('fund-performance-status').textContent, /历史涨幅暂不可用/);
});
