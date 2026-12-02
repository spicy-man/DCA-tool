import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectLocale,
  getLocale,
  setLocale,
  t,
  strategyName
} from '../public/js/i18n/index.mjs';
import { EN_MESSAGES } from '../public/js/i18n/messages-en.mjs';
import { healthSummary } from '../public/js/domain/data-health.mjs';
import { SOURCE_CNN, SOURCE_HISTORY, SOURCE_FALLBACK } from '../public/js/domain/sentiment.mjs';
import { sourceLabel, sentimentLabel } from '../public/js/ui/labels.mjs';
import { createTradingScale } from '../public/js/charts/geometry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HAS_CJK = /[\u4e00-\u9fff]/;

test('detectLocale applies 3-tier priority: ?lang= > localStorage > navigator.languages', () => {
  assert.equal(detectLocale({}), 'zh');

  assert.equal(detectLocale({ languages: ['en-US', 'zh-CN'] }), 'en');
  assert.equal(detectLocale({ languages: ['ja-JP'] }), 'en');
  assert.equal(detectLocale({ language: 'fr-FR', languages: [] }), 'en');
  assert.equal(detectLocale({ languages: ['zh-CN', 'en-US'] }), 'zh');
  assert.equal(detectLocale({ language: 'zh-TW', languages: [] }), 'zh');

  assert.equal(detectLocale({ storage: 'en', languages: ['zh-CN'] }), 'en');
  assert.equal(detectLocale({ storage: 'zh', languages: ['en-US'] }), 'zh');

  assert.equal(detectLocale({ search: '?lang=en', storage: 'zh', languages: ['zh-CN'] }), 'en');
  assert.equal(detectLocale({ search: '?foo=1&lang=zh-CN', storage: 'en', languages: ['en-US'] }), 'zh');
  assert.equal(detectLocale({ search: '?lang=invalid', storage: 'en', languages: ['zh-CN'] }), 'en');
});

test('detectLocale ignores Node global navigator and partial mock windows, reading window.navigator only', tCtx => {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  tCtx.after(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  });

  delete globalThis.window;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en-US', languages: ['en-US'] }
  });
  assert.equal(detectLocale(), 'zh');

  Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
  assert.equal(detectLocale(), 'zh');

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { navigator: { language: 'en-US', languages: ['en-US'] } }
  });
  assert.equal(detectLocale(), 'en');
});

test('every data-i18n and data-i18n-attr key in HTML exists in EN_MESSAGES without stray CJK', async () => {
  const htmlFiles = ['public/index.html', 'public/channel.html', 'public/diagram.html'];
  const keys = new Set();

  for (const rel of htmlFiles) {
    const html = await fs.readFile(path.join(ROOT, rel), 'utf8');
    for (const match of html.matchAll(/\bdata-(?:i18n|i18n-title|i18n-description)="([^"]+)"/g)) {
      keys.add(match[1].trim());
    }
    for (const match of html.matchAll(/\bdata-i18n-attr="([^"]+)"/g)) {
      for (const pair of match[1].split(',')) {
        const idx = pair.indexOf(':');
        assert.ok(idx > 0, `${rel} invalid data-i18n-attr entry: ${pair}`);
        keys.add(pair.slice(idx + 1).trim());
      }
    }
  }

  assert.ok(keys.size > 40, 'Expected substantial i18n keys in HTML files');
  for (const key of keys) {
    assert.ok(Object.hasOwn(EN_MESSAGES, key), `Missing EN_MESSAGES key: ${key}`);
    if (key !== 'lang.toggle') {
      assert.equal(HAS_CJK.test(EN_MESSAGES[key]), false, `EN_MESSAGES[${key}] contains CJK: ${EN_MESSAGES[key]}`);
    }
  }

  for (const [key, value] of Object.entries(EN_MESSAGES)) {
    if (key === 'lang.toggle') continue;
    assert.equal(HAS_CJK.test(value), false, `EN_MESSAGES[${key}] contains CJK: ${value}`);
  }
  assert.equal(t('app.name'), 'DCA Tool');
  assert.equal(t('app.title'), 'DCA Tool');
});

test('English strategy SVG diagrams exist and contain zero CJK characters', async () => {
  for (const rel of ['public/diagrams/monthly_dca_logic_en.svg', 'public/diagrams/fear_dca_logic_en.svg']) {
    const svg = await fs.readFile(path.join(ROOT, rel), 'utf8');
    assert.match(svg, /<svg\b/);
    assert.equal(HAS_CJK.test(svg), false, `${rel} still contains CJK characters`);
  }
});

test('healthSummary with locale en returns CJK-free status text across error and fund branches', () => {
  const emptySummary = healthSummary(null, Date.parse('2026-04-16T21:00:00Z'), { locale: 'en' });
  assert.equal(HAS_CJK.test(emptySummary), false, emptySummary);

  const summary = healthSummary({
    results: [
      { symbol: 'Fear & Greed', ok: false, date: '2026-04-15', checkedAt: '2026-04-16T20:30:00Z', error: '更新失败，已保留上次有效数据' },
      { symbol: 'SPY', ok: true, date: '2026-04-15', checkedAt: '2026-04-16T20:30:00Z', source: 'Yahoo Finance', fresh: true },
      { symbol: 'QQQ', ok: true, date: '2026-04-14', checkedAt: '2026-04-16T20:30:00Z', source: 'Yahoo Finance', fresh: false, warning: '行情滞后，已保留上次有效数据' }
    ],
    funds: {
      ok: false,
      groups: [{ groupId: 'cn-broad', ok: false }]
    }
  }, Date.parse('2026-04-16T21:00:00Z'), { locale: 'en' });

  assert.equal(HAS_CJK.test(summary), false, `healthSummary(en) leaked CJK:\n${summary}`);
  assert.match(summary, /Fear & Greed:/);
  assert.doesNotMatch(summary, /场内/);
});

test('sourceLabel, sentimentLabel, and strategyName localize properly and restore locale', tCtx => {
  const prev = getLocale();
  tCtx.after(() => setLocale(prev));

  setLocale('zh');
  assert.equal(sourceLabel(SOURCE_CNN), 'CNN 官方接口');
  assert.equal(sourceLabel(SOURCE_HISTORY), '历史存档');
  assert.equal(sourceLabel(SOURCE_FALLBACK), '第三方备用存档');
  assert.equal(sentimentLabel(15), '极度恐慌');
  assert.equal(strategyName('combined'), '月跌幅金字塔＋恐慌加投');

  setLocale('en');
  assert.equal(sourceLabel(SOURCE_CNN), 'CNN Official API');
  assert.equal(sourceLabel(SOURCE_HISTORY), 'Historical archive');
  assert.equal(sourceLabel(SOURCE_FALLBACK), 'Fallback archive');
  assert.equal(sentimentLabel(15), 'Extreme Fear');
  assert.equal(strategyName('pyramid'), 'Dip Pyramid DCA');
  assert.equal(strategyName('combined'), 'Dip Pyramid + Fear');
  assert.equal(strategyName('kd'), 'Weighted K DCA');
  assert.equal(strategyName('kdFear'), 'Weighted K + Fear');
});

test('createTradingScale formats x-axis date ticks according to active locale', tCtx => {
  const prev = getLocale();
  tCtx.after(() => setLocale(prev));

  const calendar = ['2025-11-03', '2026-02-02', '2026-06-01', '2026-11-25'];
  setLocale('zh');
  const zhTicks = createTradingScale(calendar, 'daily', 0, 600).ticks(4);
  assert.ok(zhTicks.some(tick => HAS_CJK.test(tick.label)), 'Expected CJK ticks in zh locale');

  setLocale('en');
  const enTicks = createTradingScale(calendar, 'daily', 0, 600).ticks(4);
  assert.ok(enTicks.length >= 2);
  for (const tick of enTicks) {
    assert.equal(HAS_CJK.test(tick.label), false, `Expected CJK-free English tick, got: ${tick.label}`);
  }
});
