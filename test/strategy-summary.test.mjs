import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeFunding, summarizePortfolioFunding, nextMonthlyPlan, estimateMonthlyBuy } from '../public/js/domain/strategy-summary.mjs';
import { calculatePyramidSignals } from '../public/js/domain/pyramid-strategy.mjs';

const market = dates => dates.map(date => ({ date, high: 100, close: 100 }));

test('预计买入按下期执行窗口内的已知行情估算，复用档位边界并剔除过期高点', () => {
  assert.equal(estimateMonthlyBuy([], 1000, '2026-11-25'), null);
  assert.equal(estimateMonthlyBuy(market(['2026-10-26']), 2000, '2026-11-25', '2026-10-26'), null);
  assert.equal(estimateMonthlyBuy(market(['2026-10-26']), 2000, '2026-11-25', '2026-10-27'), null);
  assert.equal(estimateMonthlyBuy(market(['2026-10-26', '2026-10-27']), 2000, '2026-11-25', '2026-10-26').multiple, 1);
  for (const [close, multiple] of [[100, 1], [95.01, 1], [95, 2], [90, 4], [85, 6], [1, 38]]) {
    const rows = [
      { date: '2026-01-01', high: 1000, close: 1000 },
      { date: '2026-02-28', high: 100, close: 100 },
      { date: '2026-03-31', high: 100, close }
    ];
    const result = estimateMonthlyBuy(rows, 123.45, '2026-03-31');
    assert.equal(result.date, '2026-03-31');
    assert.equal(result.multiple, multiple);
    assert.equal(result.amount, 123.45 * multiple);
  }
});

test('下期窗口按实际预计执行日回溯，包含截止日；无已知行情时待定', () => {
  const rows = [
    { date: '2026-01-29', high: 200, close: 200 },
    { date: '2026-01-30', high: 100, close: 95 }
  ];
  const plan = nextMonthlyPlan(rows, calculatePyramidSignals(rows, { buyDay: 31 }), 31);
  assert.equal(plan.expectedDate, '2026-02-02');
  assert.equal(estimateMonthlyBuy(rows, 1000, plan.expectedDate).cutoff, '2026-01-02');
  // February's plan rolls into March; the estimate must use March 2's cutoff.
  const february = market(['2026-02-27']);
  const march = nextMonthlyPlan(february, calculatePyramidSignals(february, { buyDay: 31 }), 31);
  assert.equal(march.expectedDate, '2026-03-02');
  assert.equal(estimateMonthlyBuy(february, 1000, march.expectedDate).cutoff, '2026-02-02');
  assert.equal(estimateMonthlyBuy(february, 1000, '2026-03-31'), null);
  for (const [expected, cutoff] of [['2024-03-31', '2024-02-29'], ['2025-03-31', '2025-02-28'], ['2026-01-02', '2025-12-02']]) {
    const bars = [{ date: cutoff, high: 100, close: 100 }, { date: expected, high: 95, close: 95 }];
    const estimate = estimateMonthlyBuy(bars, 1000, expected);
    assert.equal(estimate.cutoff, cutoff);
    assert.equal(estimate.multiple, 2);
  }
});

test('执行月合计顺延月度及同日恐慌信号，月均包含零投入月份', () => {
  const rows = market(['2026-01-30', '2026-02-02', '2026-02-27', '2026-03-02', '2026-03-31']);
  const monthly = calculatePyramidSignals(rows, { buyDay: 31, baseAmount: 123.45 }).map(s => ({ ...s, type: 'monthly' }));
  const signals = [...monthly, { date: '2026-03-02', type: 'fear', amount: 123.45 }];
  const result = summarizeFunding(signals, rows, { start: '2026-01-01', end: '2026-03-31' });
  assert.equal(result.start, '2026-01-30');
  assert.equal(result.months, 3);
  assert.equal(result.count, 4);
  assert.ok(Math.abs(result.monthlyAmount - 370.35) < 1e-9);
  assert.equal(result.fearAmount, 123.45);
  assert.ok(Math.abs(result.total - 493.8) < 1e-9);
  assert.ok(Math.abs(result.average - 164.6) < 1e-9);
  assert.ok(Math.abs(result.peak - 370.35) < 1e-9);
  assert.deepEqual(result.peakMonths, ['2026-03']);
  const feb = summarizeFunding(signals, rows, { start: '2026-02-01', end: '2026-02-28' });
  assert.equal(feb.total, 123.45);
  assert.equal(feb.months, 1);
});

test('覆盖范围裁剪、空行情、零信号和并列最高月份', () => {
  const rows = market(['2025-12-31', '2026-03-31']);
  assert.equal(summarizeFunding([], [], { start: '2026-01-01', end: '2026-03-31' }), null);
  assert.equal(summarizeFunding([], rows, { start: '2024-01-01', end: '2024-12-31' }), null);
  const zero = summarizeFunding([], rows, { start: '2025-12-01', end: '2026-04-30' });
  assert.equal(zero.months, 4);
  assert.equal(zero.total, 0);
  assert.equal(zero.average, 0);
  assert.deepEqual(zero.peakMonths, []);
  assert.equal(zero.annualPeak, 0);
  assert.deepEqual(zero.peakYears, []);
  const result = summarizeFunding([
    { date: '2026-01-05', type: 'monthly', amount: 100 },
    { date: '2026-02-05', type: 'fear', amount: 100 }
  ], rows, { start: '2026-01-01', end: '2026-02-28' });
  assert.deepEqual(result.peakMonths, ['2026-01', '2026-02']);
  const floatTie = summarizeFunding([
    { date: '2026-01-05', type: 'monthly', amount: 0.1 },
    { date: '2026-01-12', type: 'fear', amount: 0.2 },
    { date: '2026-02-05', type: 'monthly', amount: 0.3 }
  ], rows, { start: '2026-01-01', end: '2026-02-28' });
  assert.deepEqual(floatTie.peakMonths, ['2026-01', '2026-02']);
});

test('历史资金需求在选区内按信号的自然年加总，保留并列年份', () => {
  const rows = market(['2024-01-02', '2026-03-31']);
  const signals = [
    { date: '2024-01-02', type: 'monthly', amount: 900 },
    { date: '2024-12-31', type: 'monthly', amount: 200 },
    { date: '2025-01-02', type: 'monthly', amount: 100 },
    { date: '2025-02-03', type: 'fear', amount: 200 },
    { date: '2026-01-02', type: 'monthly', amount: 300 },
    { date: '2026-03-31', type: 'monthly', amount: 900 }
  ];
  const result = summarizeFunding(signals, rows, { start: '2024-12-01', end: '2026-02-28' });
  assert.equal(result.annualPeak, 300);
  assert.deepEqual(result.peakYears, ['2025', '2026']);
});

test('下一月度计划覆盖28至31日、平闰年二月和跨年', () => {
  for (const year of [2024, 2025]) {
    for (const buyDay of [28, 29, 30, 31]) {
      const rows = market([year + '-01-31']);
      const signals = calculatePyramidSignals(rows, { buyDay });
      const plan = nextMonthlyPlan(rows, signals, buyDay);
      assert.equal(plan.scheduledDate, year + '-02-' + Math.min(buyDay, year === 2024 ? 29 : 28));
    }
  }
  const rows = market(['2025-12-31']);
  assert.equal(nextMonthlyPlan(rows, calculatePyramidSignals(rows), 1).scheduledDate, '2026-01-01');
  assert.equal(nextMonthlyPlan([], [], 31), null);
});

test('休市待执行计划保留所属月份，顺延执行后才推进', () => {
  const rows = market(['2026-01-30']);
  assert.equal(nextMonthlyPlan(rows, calculatePyramidSignals(rows, { buyDay: 31 }), 31).scheduledDate, '2026-01-31');
  rows.push(...market(['2026-02-02']));
  assert.equal(nextMonthlyPlan(rows, calculatePyramidSignals(rows, { buyDay: 31 }), 31).scheduledDate, '2026-02-28');
  rows.push(...market(['2026-03-02']));
  assert.equal(nextMonthlyPlan(rows, calculatePyramidSignals(rows, { buyDay: 31 }), 31).scheduledDate, '2026-03-31');
});

test('预计定投日顺延周末及交易所节假日，保留原计划日', () => {
  const october = market(['2026-10-19']);
  const sunday = nextMonthlyPlan(october, calculatePyramidSignals(october, { buyDay: 25 }), 25);
  assert.equal(sunday.scheduledDate, '2026-10-25');
  assert.equal(sunday.expectedDate, '2026-10-26');
  const december = market(['2026-12-21']);
  const christmas = nextMonthlyPlan(december, calculatePyramidSignals(december, { buyDay: 25 }), 25);
  assert.equal(christmas.scheduledDate, '2026-12-25');
  assert.equal(christmas.expectedDate, '2026-12-28');
});

test('基础、金字塔超额和恐慌投入独立拆分，避免加投倍数重复计算基础金额', () => {
  const rows = market(['2026-02-02', '2026-03-02']);
  const signals = [
    { type: 'monthly', date: '2026-02-02', amount: 100.25, baseAmount: 100.25, multiple: 1 },
    { type: 'monthly', date: '2026-03-02', amount: 401, baseAmount: 100.25, multiple: 4 },
    { type: 'monthly', date: '2026-03-02', amount: 200.5, baseAmount: 100.25, multiple: 2 },
    { type: 'fear', date: '2026-03-02', amount: 100.25 }
  ];
  const result = summarizeFunding(signals, rows, { start: '2026-02-01', end: '2026-03-31' });
  assert.equal(result.regularAmount, 300.75);
  assert.equal(result.pyramidExtraAmount, 401);
  assert.equal(result.fearAmount, 100.25);
  assert.equal(result.monthlyCount, 3);
  assert.equal(result.pyramidCount, 2);
  assert.equal(result.fearCount, 1);
  assert.equal(result.total, result.regularAmount + result.pyramidExtraAmount + result.fearAmount);
  const zero = summarizeFunding([], rows, { start: '2026-02-01', end: '2026-03-31' });
  for (const key of ['regularAmount', 'pyramidExtraAmount', 'monthlyCount', 'pyramidCount', 'fearAmount', 'fearCount']) assert.equal(zero[key], 0);
  const march = summarizeFunding(signals, rows, { start: '2026-03-01', end: '2026-03-31' });
  assert.equal(march.regularAmount, 200.5);
  assert.equal(march.pyramidExtraAmount, 401);
  const portfolio = summarizePortfolioFunding({
    items: [
      { symbol: 'SPY', rows: market(['2026-01-02', '2026-02-02']), baseAmount: 600, fearBuyCount: 2 },
      { symbol: 'QQQ', rows: market(['2026-01-02', '2026-02-02']), baseAmount: 400, fearBuyCount: 3 }
    ],
    sentiment: [
      { date: '2026-01-02', score: 16 },
      { date: '2026-01-30', score: 9 }
    ],
    buyDay: 1,
    fearThreshold: 10
  });
  assert.equal(portfolio.peak, 3400);
  assert.equal(portfolio.total, 3400);
  assert.deepEqual(portfolio.peakMonths, ['2026-02']);
  assert.deepEqual(portfolio.peakBreakdown, [
    { symbol: 'SPY', amount: 1800 },
    { symbol: 'QQQ', amount: 1600 }
  ]);
  assert.equal(portfolio.backtest.results.length, 3);
  assert.equal(portfolio.backtest.results[2].invested, 3400);
  assert.equal(portfolio.backtest.results[0].invested, 3400);
  assert.equal(portfolio.backtest.results[0].cash > 0, true);
  assert.equal(portfolio.backtest.results[2].curve.length, rows.length);

  const actualPortfolio = summarizePortfolioFunding({
    items: [
      { symbol: 'SPY', rows: market(['2026-01-02', '2026-02-02']), baseAmount: 600, fearBuyCount: 2 },
      { symbol: 'QQQ', rows: market(['2026-01-02', '2026-02-02']), baseAmount: 400, fearBuyCount: 0 }
    ],
    sentiment: [
      { date: '2026-01-02', score: 16 },
      { date: '2026-01-30', score: 9 }
    ],
    buyDay: 1,
    fearThreshold: 10,
    mode: 'actual',
    totalBaseAmount: 1000
  });
  assert.equal(actualPortfolio.peak, 2200);
  assert.deepEqual(actualPortfolio.peakBreakdown, [
    { symbol: 'SPY', amount: 1800 },
    { symbol: 'QQQ', amount: 400 }
  ]);
  assert.equal(actualPortfolio.backtest.mode, 'actual');
  assert.equal(actualPortfolio.backtest.results[0].invested, 1000);
  assert.equal(actualPortfolio.backtest.results[1].invested, 1000);
  assert.equal(actualPortfolio.backtest.results[2].invested, 2200);
});

test('组合资金摘要按成交日统计，包含起点跨界，排除末尾未成交信号', () => {
  const rows = market(['2026-01-30', '2026-02-02', '2026-02-27', '2026-03-02', '2026-03-03', '2026-03-30']);
  const funding = summarizePortfolioFunding({
    items: [{ symbol: 'SPY', rows, baseAmount: 100, fearBuyCount: 1 }],
    sentiment: [{ date: '2026-02-02', score: 16 }],
    buyDay: 30,
    mode: 'actual'
  });
  assert.equal(funding.constrainedByFear, true);
  assert.equal(funding.total, 200);
  assert.equal(funding.count, 2);
  assert.equal(funding.average, 100);
  assert.equal(funding.peak, 100);
  assert.deepEqual(funding.peakMonths, ['2026-02', '2026-03']);
  assert.deepEqual(funding.peakBreakdown, [{ symbol: 'SPY', amount: 100 }]);
  assert.equal(funding.backtest.results[2].invested, funding.total);

  const pending = summarizePortfolioFunding({
    items: [{ symbol: 'SPY', rows: market(['2026-03-30']), baseAmount: 100, fearBuyCount: 1 }],
    sentiment: [{ date: '2026-03-30', score: 16 }],
    buyDay: 30
  });
  assert.equal(pending.total, 0);
  assert.equal(pending.count, 0);
  assert.deepEqual(pending.peakMonths, []);
  assert.equal(pending.annualPeak, 0);
  assert.deepEqual(pending.peakYears, []);
  assert.equal(pending.backtest.results[2].invested, 0);
});

test('组合年度峰值合计各标的成交金额，跨年成交归入次年', () => {
  const rows = market(['2025-12-30', '2025-12-31', '2026-01-02', '2026-01-30', '2026-02-02', '2026-02-27', '2026-03-02', '2026-03-31']);
  const funding = summarizePortfolioFunding({
    items: [
      { symbol: 'SPY', rows, baseAmount: 100, fearBuyCount: 0 },
      { symbol: 'QQQ', rows, baseAmount: 50, fearBuyCount: 0 }
    ],
    sentiment: [{ date: '2025-12-30', score: 50 }],
    buyDay: 31
  });
  assert.equal(funding.peak, 150);
  assert.equal(funding.annualPeak, 450);
  assert.deepEqual(funding.peakYears, ['2026']);
});

test('组合资金与回测共用投入标的的重叠区间，起点保留跨界成交', () => {
  const items = [
    { symbol: 'SPY', rows: market(['2026-01-02', '2026-01-05', '2026-02-02', '2026-02-03', '2026-03-02', '2026-03-03']), baseAmount: 100, fearBuyCount: 0 },
    { symbol: 'SMH', rows: market(['2026-02-03', '2026-03-02']), baseAmount: 50, fearBuyCount: 0 },
    { symbol: 'QQQ', rows: market(['2026-04-01']), baseAmount: 0, fearBuyCount: 1 }
  ];
  const funding = summarizePortfolioFunding({ items, sentiment: [], mode: 'actual' });
  assert.equal(funding.start, '2026-02-03');
  assert.equal(funding.end, '2026-03-02');
  assert.equal(funding.months, 2);
  assert.equal(funding.backtest.start, funding.start);
  assert.equal(funding.backtest.end, funding.end);
  const regular = funding.backtest.results.find(result => result.id === 'regular');
  assert.deepEqual(regular.curve.map(({ date }) => date), ['2026-02-03', '2026-03-02']);
  assert.equal(regular.curve[0].invested, 100);
  assert.equal(funding.total, funding.backtest.results.find(result => result.id === 'combined').monthlyBought);

  const withFear = [items[0], { ...items[1], fearBuyCount: 1 }];
  for (const [date, start] of [['2026-01-02', '2026-02-03'], ['2026-02-28', '2026-03-02']]) {
    const clipped = summarizePortfolioFunding({ items: withFear, sentiment: [{ date, score: 60 }] });
    assert.equal(clipped.start, start);
    assert.equal(clipped.backtest.start, start);
    assert.equal(clipped.end, '2026-03-02');
  }
  assert.equal(summarizePortfolioFunding({ items: withFear, sentiment: [{ date: '2026-03-03', score: 60 }] }), null);
  assert.equal(summarizePortfolioFunding({ items: [items[0], { ...items[1], rows: market(['2026-04-01']) }] }), null);
});

test('组合方案切换使预算和峰值跟随跌幅＋恐慌或KD＋恐慌，回测仍保留全部策略', () => {
  const rows=['2024-01-02','2024-01-03','2024-01-04','2024-02-01','2024-02-02','2024-02-05'].map(date=>({date,open:100,high:110,low:90,close:100}));
  const base={items:[{symbol:'SPY',rows,baseAmount:1000,fearBuyCount:2}],sentiment:[{date:'2024-01-02',score:20},{date:'2024-01-03',score:8}],buyDay:1,fearThreshold:10,mode:'actual',totalBaseAmount:1000,kdOptions:{monthWeight:80,quarterWeight:20,period:9,signal:3,tierFactor:1.5}};
  const pyramid=summarizePortfolioFunding({...base,plan:'pyramidFear'}),kd=summarizePortfolioFunding({...base,plan:'kdFear'});
  assert.equal(pyramid.backtest.results.length,5);
  assert.equal(kd.backtest.results.length,5);
  assert.equal(pyramid.total,pyramid.backtest.results.find(result=>result.id==='combined').monthlyBought);
  assert.equal(kd.total,kd.backtest.results.find(result=>result.id==='kdFear').monthlyBought);
  assert.ok(kd.total>pyramid.total);
  assert.equal(pyramid.annualPeak, pyramid.total);
  assert.equal(kd.annualPeak, kd.total);
  assert.ok(kd.peak>=pyramid.peak);
  assert.equal(kd.peakBreakdown[0].symbol,'SPY');
  assert.throws(()=>summarizePortfolioFunding({...base,plan:'invalid'}),/方案无效/);
});

test('全 0 倍恐慌加投不强制截断至 F&G 起点，且无情绪数据时仍正常测算', () => {
  const rows = [
    { date: '2010-12-01', open: 120, high: 121, low: 119, close: 120 },
    { date: '2010-12-02', open: 120, high: 121, low: 119, close: 120 },
    { date: '2011-01-03', open: 127, high: 128, low: 126, close: 127 },
    { date: '2011-01-04', open: 127, high: 128, low: 126, close: 127 }
  ];
  const noSentiment = summarizePortfolioFunding({
    items: [{ symbol: 'SPY', rows, baseAmount: 1000, fearBuyCount: 0 }],
    sentiment: [],
    buyDay: 1,
    mode: 'actual'
  });
  assert.ok(noSentiment);
  assert.equal(noSentiment.constrainedByFear, false);
  assert.equal(noSentiment.start, '2010-12-01');
  assert.equal(noSentiment.backtest.start, '2010-12-01');
  assert.equal(noSentiment.total, 2000);

  const withSentiment = summarizePortfolioFunding({
    items: [{ symbol: 'SPY', rows, baseAmount: 1000, fearBuyCount: 0 }],
    sentiment: [{ date: '2011-01-03', score: 60 }],
    buyDay: 1,
    mode: 'actual'
  });
  assert.equal(withSentiment.constrainedByFear, false);
  assert.equal(withSentiment.start, '2010-12-01');
  assert.equal(withSentiment.backtest.start, '2010-12-01');

  const mixed = summarizePortfolioFunding({
    items: [
      { symbol: 'SPY', rows, baseAmount: 600, fearBuyCount: 0 },
      { symbol: 'QQQ', rows, baseAmount: 400, fearBuyCount: 1 }
    ],
    sentiment: [{ date: '2011-01-03', score: 60 }],
    buyDay: 1,
    mode: 'actual'
  });
  assert.equal(mixed.constrainedByFear, true);
  assert.equal(mixed.start, '2011-01-03');
  assert.equal(mixed.backtest.start, '2011-01-03');
  assert.equal(summarizePortfolioFunding({
    items: [{ symbol: 'SPY', rows, baseAmount: 1000, fearBuyCount: 1 }],
    sentiment: [],
    buyDay: 1
  }), null);
});

test('nextMonthlyPlan 拒绝非法 buyDay 或空行情，且信号缺少 scheduledMonth 时不误跳月', () => {
  const rows = market(['2026-01-02']);
  assert.equal(nextMonthlyPlan([], [], 15), null);
  assert.equal(nextMonthlyPlan(null, [], 15), null);
  for (const badDay of [0, 32, 1.5, NaN, '15']) {
    assert.equal(nextMonthlyPlan(rows, [], badDay), null);
  }
  const malformedSignal = nextMonthlyPlan(rows, [{}], 15);
  assert.equal(malformedSignal?.scheduledMonth, '2026-01');
  assert.equal(nextMonthlyPlan(rows, null, 15)?.scheduledMonth, '2026-01');
});
