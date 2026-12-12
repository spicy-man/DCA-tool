import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ANCHOR_MODES,
  CHANNEL_SYMBOLS,
  MIN_CHANNEL_VIEW_SPAN,
  MS_PER_YEAR,
  addCalendarMonths,
  buildChannelDataset,
  buildChannelKDSeries,
  buildChannelKDTiers,
  classifyChannelKD,
  classifyChannelZ,
  computeEmpiricalStats,
  constrainChannelView,
  createShiftedCustomAnchor,
  evaluateChannelModel,
  getFullChannelViewBounds,
  interpolateLnPrice,
  isValidChannelSymbol,
  panChannelView,
  parseIsoDateUtc,
  solveEndpointChannel,
  subtractCalendarYears,
  tCritical95,
  zoomChannelView
} from '../public/js/domain/log-channel.mjs';
import { calculateKDSeries, kdMultiple } from '../public/js/domain/kd-strategy.mjs';
import { hitTestChannelHandle } from '../public/js/features/channel/charts.mjs';
import {
  KD_STORAGE_KEY,
  SCHEMA_VERSION,
  STORAGE_KEY,
  createDefaultChannelState,
  loadChannelKDOptions,
  loadChannelState,
  parseChannelKDOptions,
  parseChannelState,
  probeChannelStorage,
  saveChannelKDOptions,
  saveChannelState
} from '../public/js/features/channel/storage.mjs';

function makeSyntheticSeries({ startYear = 2012, years = 14, basePrice = 100, annualGrowth = 0.12 } = {}) {
  const rows = [];
  const totalDays = Math.round(years * 365.25);
  const startMs = Date.UTC(startYear, 0, 2);
  for (let d = 0; d <= totalDays; d += 7) {
    const ms = startMs + d * 86400000;
    const date = new Date(ms).toISOString().slice(0, 10);
    const t = d / 365.25;
    const price = basePrice * Math.pow(1 + annualGrowth, t);
    rows.push({ date, sourceClose: price, close: price * 1.05 });
  }
  return rows;
}

test('对数回归在无噪声指数序列上精确还原年化斜率与零残差', () => {
  const rows = makeSyntheticSeries({ annualGrowth: 0.14 });
  const ds = buildChannelDataset('QQQ', rows, { windowId: 'all', priceBasis: 'price' });

  assert.ok(Math.abs(ds.orig.slopePct - 14.0) < 1e-6);
  assert.ok(ds.orig.r2 > 0.999999);
  assert.ok(ds.orig.sigma < 1e-9);
  assert.equal(ds.startDate, rows[0].date);
  assert.equal(ds.endDate, rows.at(-1).date);
});

test('Constrained OLS 旋转支点不变性：任意修改斜率，拟合线必严格经过所选质心', () => {
  const rows = makeSyntheticSeries({ annualGrowth: 0.15 }).map((row, idx) => ({
    ...row,
    sourceClose: row.sourceClose * Math.exp(0.08 * Math.sin(idx / 5))
  }));
  const ds = buildChannelDataset('SPY', rows, { windowId: '15y', priceBasis: 'price' });

  for (const anchorMode of [ANCHOR_MODES.recent7y, ANCHOR_MODES.fullPivot]) {
    for (const slopePct of [7.5, 11.0, 14.5, 18.0]) {
      const m = evaluateChannelModel(ds, { slopePct, anchorMode, keepOrigSigma: true });
      assert.ok(Math.abs(m.lnFit(m.pivot.t) - m.pivot.lnP) < 1e-12);
      assert.ok(Math.abs(m.priceFit(m.pivot.t) - m.pivot.price) < 1e-9);
    }
  }
});

test('日期边界计算正确处理闰年 2 月 29 日与月末对齐', () => {
  assert.equal(subtractCalendarYears('2024-02-29', 7), '2017-02-28');
  assert.equal(subtractCalendarYears('2024-02-29', 4), '2020-02-29');
  assert.equal(addCalendarMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(addCalendarMonths('2027-08-31', 6), '2028-02-29');
  assert.equal(addCalendarMonths('2026-11-25', 12), '2027-11-25');
});

test('样本窗口切换、复权口径切换、σ 口径与 7 档入场矩阵推演一致', () => {
  const rows = makeSyntheticSeries({ startYear: 2005, years: 20, annualGrowth: 0.1 });
  const dsAll = buildChannelDataset('VGT', rows, { windowId: 'all', priceBasis: 'price' });
  const ds10y = buildChannelDataset('VGT', rows, { windowId: '10y', priceBasis: 'totalReturn' });

  assert.ok(ds10y.pointCount < dsAll.pointCount);
  assert.ok(ds10y.orig.latestPrice > dsAll.orig.latestPrice);

  const mOrigSig = evaluateChannelModel(dsAll, { slopePct: 8.0, anchorMode: 'recent7y', keepOrigSigma: true });
  const mRecalcSig = evaluateChannelModel(dsAll, { slopePct: 8.0, anchorMode: 'recent7y', keepOrigSigma: false });
  assert.ok(mRecalcSig.sigmaUsed > mOrigSig.sigmaUsed);

  const tierZero = mOrigSig.tiers.find(t => t.k === 0);
  assert.ok(tierZero);
  assert.ok(Math.abs(tierZero.pNow - mOrigSig.fitEnd) < 1e-9);
  assert.ok(Math.abs(tierZero.p6m - tierZero.pNow * Math.sqrt(1.08)) < 1e-9);
  assert.ok(Math.abs(tierZero.p12m - tierZero.pNow * 1.08) < 1e-9);
  assert.equal(classifyChannelZ(-1.6).label, '深度低估');
  assert.equal(classifyChannelZ(1.5).label, '过热');
  assert.ok(Number.isFinite(interpolateLnPrice(dsAll.points, dsAll.tEnd * 0.5)));
});

test('默认增速、前复权默认口径与手动上下平移通道计算严格精确', () => {
  const rows = makeSyntheticSeries({ startYear: 2012, years: 14, annualGrowth: 0.14 });
  const dsDefault = buildChannelDataset('QQQ', rows);
  assert.equal(dsDefault.priceBasis, 'totalReturn');
  assert.equal(dsDefault.defaultSlope, 15.0);

  const mBase = evaluateChannelModel(dsDefault, { slopePct: 15.0, anchorMode: 'recent7y', offsetPct: 0 });
  const mUp = evaluateChannelModel(dsDefault, { slopePct: 15.0, anchorMode: 'recent7y', offsetPct: 10 });
  const mDown = evaluateChannelModel(dsDefault, { slopePct: 15.0, anchorMode: 'recent7y', offsetPct: -10 });

  assert.ok(Math.abs(mUp.fitEnd / mBase.fitEnd - 1.1) < 1e-12);
  assert.ok(Math.abs(mDown.fitEnd / mBase.fitEnd - 0.9) < 1e-12);
  assert.ok(mUp.zEnd < mBase.zEnd && mBase.zEnd < mDown.zEnd);

  const mClamped = evaluateChannelModel(dsDefault, { slopePct: 15.0, offsetPct: 999 });
  assert.equal(mClamped.offsetPct, 60);
});

test('端点旋转求解器固定对侧端点并按年化斜率与平移边界裁剪', () => {
  const rows = makeSyntheticSeries({ annualGrowth: 0.14 });
  const ds = buildChannelDataset('QQQ', rows, { windowId: 'all', priceBasis: 'totalReturn' });
  const m0 = evaluateChannelModel(ds, { slopePct: 15.0, anchorMode: 'recent7y', offsetPct: 0 });

  // Drag right endpoint upward: slope rises and left endpoint stays pinned.
  const rightUp = solveEndpointChannel(ds, {
    fixedT: 0,
    fixedLnP: m0.lnFit(0),
    dragT: ds.tEnd,
    targetLnP: m0.lnFit(ds.tEnd) + 0.18,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.ok(rightUp.slopePct > 15.0, '右端上拖应提高年化增速');
  assert.ok(rightUp.customAnchor?.anchorDate && rightUp.customAnchor?.anchorPrice > 0);
  const mRightUp = evaluateChannelModel(ds, {
    slopePct: rightUp.slopePct,
    customAnchor: rightUp.customAnchor,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.ok(
    Math.abs(Math.exp(mRightUp.lnFit(0) - m0.lnFit(0)) - 1) < 0.003,
    '右端旋转时左端点应保持固定'
  );

  // Steep upward rotation (> +60% relative to basePivot) still pins left end via customAnchor.
  const steepRightUp = solveEndpointChannel(ds, {
    fixedT: 0,
    fixedLnP: m0.lnFit(0),
    dragT: ds.tEnd,
    targetLnP: m0.lnFit(ds.tEnd) + 1.15,
    anchorMode: ANCHOR_MODES.recent7y
  });
  const mSteepRightUp = evaluateChannelModel(ds, {
    slopePct: steepRightUp.slopePct,
    customAnchor: steepRightUp.customAnchor,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.ok(
    Math.abs(Math.exp(mSteepRightUp.lnFit(0) - m0.lnFit(0)) - 1) < 0.003,
    '大角度旋转时借助绝对锚点仍应固定左端点'
  );

  // Drag left endpoint upward: slope decreases and right endpoint stays pinned.
  const leftUp = solveEndpointChannel(ds, {
    fixedT: ds.tEnd,
    fixedLnP: m0.lnFit(ds.tEnd),
    dragT: 0,
    targetLnP: m0.lnFit(0) + 0.18,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.ok(leftUp.slopePct < 15.0, '左端上拖应降低年化增速');
  const mLeftUp = evaluateChannelModel(ds, {
    slopePct: leftUp.slopePct,
    customAnchor: leftUp.customAnchor,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.ok(
    Math.abs(Math.exp(mLeftUp.lnFit(ds.tEnd) - m0.lnFit(ds.tEnd)) - 1) < 0.003,
    '左端旋转时右端点应保持固定'
  );

  // Extreme upward and downward drags clamp within valid slider/offset bounds.
  const extremeUp = solveEndpointChannel(ds, {
    fixedT: 0,
    fixedLnP: m0.lnFit(0),
    dragT: ds.tEnd,
    targetLnP: m0.lnFit(ds.tEnd) + 20,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.equal(extremeUp.slopePct, ds.maxSlope);
  assert.ok(extremeUp.offsetPct >= -40 && extremeUp.offsetPct <= 60);

  const extremeDown = solveEndpointChannel(ds, {
    fixedT: 0,
    fixedLnP: m0.lnFit(0),
    dragT: ds.tEnd,
    targetLnP: m0.lnFit(ds.tEnd) - 20,
    anchorMode: ANCHOR_MODES.recent7y
  });
  assert.equal(extremeDown.slopePct, ds.minSlope);
  assert.ok(extremeDown.offsetPct >= -40 && extremeDown.offsetPct <= 60);
});

test('全部 5 只内置标的真实数据快照均能成功建模且无缺失 sourceClose', async () => {
  for (const sym of CHANNEL_SYMBOLS) {
    const url = new URL(`../public/data/${sym.toLowerCase()}.json`, import.meta.url);
    const data = JSON.parse(await readFile(url, 'utf8'));
    const ds = buildChannelDataset(sym, data.rows, { windowId: '15y', priceBasis: 'price' });
    const m = evaluateChannelModel(ds, { slopePct: ds.defaultSlope, anchorMode: 'recent7y', keepOrigSigma: true });
    assert.ok(ds.pointCount > 3000, `${sym} 样本点数应大于 3000`);
    assert.ok(Number.isFinite(m.zEnd), `${sym} Z-Score 应为有限值`);
    assert.ok(m.sigmaUsed > 0, `${sym} 波动率应大于 0`);
    assert.ok(m.slopePct >= ds.minSlope && m.slopePct <= ds.maxSlope, `${sym} 默认斜率应在滑块范围内`);
  }
});

test('安全合规：新增前端模块严禁使用 innerHTML / outerHTML / insertAdjacentHTML / document.write', async () => {
  const files = [
    '../public/js/channel-page.mjs',
    '../public/js/features/channel/page.mjs',
    '../public/js/features/channel/charts.mjs',
    '../public/js/features/channel/storage.mjs',
    '../public/js/ui/channel-navigation.mjs'
  ];
  for (const rel of files) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(/, rel);
  }
  const html = await readFile(new URL('../public/channel.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /\bOLS\b|Constrained OLS|波动带宽|拆股复权/);
});

test('绝对时间-价格锚点在切换样本窗口与追加新交易日后保持零漂移', () => {
  const baseRows = makeSyntheticSeries({ startYear: 2010, years: 16, annualGrowth: 0.14 });
  const customAnchor = { anchorDate: '2020-06-15', anchorPrice: 365.4321 };
  const targetMs = parseIsoDateUtc('2025-05-01');

  const ds15y = buildChannelDataset('QQQ', baseRows, { windowId: '15y', priceBasis: 'totalReturn' });
  const ds10y = buildChannelDataset('QQQ', baseRows, { windowId: '10y', priceBasis: 'totalReturn' });
  const m15 = evaluateChannelModel(ds15y, { slopePct: 16.5, customAnchor });
  const m10 = evaluateChannelModel(ds10y, { slopePct: 16.5, customAnchor });
  const p15 = m15.priceFit((targetMs - ds15y.baseMs) / MS_PER_YEAR);
  const p10 = m10.priceFit((targetMs - ds10y.baseMs) / MS_PER_YEAR);
  assert.ok(Math.abs(p15 / p10 - 1) < 1e-9, '切换 15y / 10y 窗口应完全保留同一日历价格中枢');

  // Append 90 future days with deviated price action so rolling pivots move.
  const futureRows = [...baseRows];
  const lastMs = parseIsoDateUtc(baseRows[baseRows.length - 1].date);
  for (let d = 7; d <= 91; d += 7) {
    const date = new Date(lastMs + d * 86400000).toISOString().slice(0, 10);
    futureRows.push({ date, sourceClose: baseRows[baseRows.length - 1].sourceClose * 1.45, close: 999 });
  }
  const dsFuture = buildChannelDataset('QQQ', futureRows, { windowId: '15y', priceBasis: 'totalReturn' });
  const mFuture = evaluateChannelModel(dsFuture, { slopePct: 16.5, customAnchor });
  const pFuture = mFuture.priceFit((targetMs - dsFuture.baseMs) / MS_PER_YEAR);
  assert.ok(Math.abs(pFuture / p15 - 1) < 1e-6, '行情快照新增 90 天后绝对锚定通道不应漂移');

  const shifted = createShiftedCustomAnchor(ds15y, {
    baseAnchorDate: customAnchor.anchorDate,
    baseAnchorPrice: customAnchor.anchorPrice,
    slopePct: 16.5,
    deltaLn: Math.log(1.1)
  });
  assert.equal(shifted.customAnchor.anchorDate, customAnchor.anchorDate);
  assert.ok(Math.abs(shifted.customAnchor.anchorPrice / (customAnchor.anchorPrice * 1.1) - 1) < 1e-4);

  // Cross-date anchor (e.g. 2013 price shifted slightly downward) must not clamp upward against 2023 basePivot.price.
  const crossDateShifted = createShiftedCustomAnchor(ds15y, {
    baseAnchorDate: '2013-01-15',
    baseAnchorPrice: 65,
    slopePct: 15.0,
    deltaLn: -0.002
  });
  assert.equal(crossDateShifted.customAnchor.anchorDate, '2013-01-15');
  assert.ok(crossDateShifted.customAnchor.anchorPrice < 65 && crossDateShifted.customAnchor.anchorPrice > 64.5);
});

test('浏览器持久化：往返保存、旧版 v3 迁移、脏字段严格过滤与写入失败回退', () => {
  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: k => { map.delete(k); }
    };
  }

  const mem = createMemoryStorage();
  assert.equal(probeChannelStorage(mem), true);

  const state = createDefaultChannelState();
  state.activeTab = 'QQQ';
  state.windowId = '10y';
  state.symbols.QQQ.slopePct = 17.8;
  state.symbols.QQQ.anchorMode = ANCHOR_MODES.fullPivot;
  state.symbols.QQQ.customAnchor = { anchorDate: '2021-03-15', anchorPrice: 325.125 };
  state.symbols.SPY.slopePct = 11.5;

  const saveRes = saveChannelState(state, mem);
  assert.equal(saveRes.ok, true);

  const loaded = loadChannelState(mem);
  assert.equal(loaded.loadedFromKey, STORAGE_KEY);
  assert.equal(loaded.storageReadable, true);
  assert.equal(loaded.state.activeTab, 'QQQ');
  assert.equal(loaded.state.windowId, '10y');
  assert.equal(loaded.state.symbols.QQQ.slopePct, 17.8);
  assert.equal(loaded.state.symbols.QQQ.anchorMode, ANCHOR_MODES.fullPivot);
  assert.deepEqual(loaded.state.symbols.QQQ.customAnchor, { anchorDate: '2021-03-15', anchorPrice: 325.125 });
  assert.equal(loaded.state.symbols.SPY.slopePct, 11.5);
  assert.equal(loaded.state.symbols.SPY.anchorMode, ANCHOR_MODES.fullPivot);
  assert.equal(loaded.state.symbols.SPY.followHistSlope, true);

  const fast = buildChannelDataset('FAST', makeSyntheticSeries({ years: 2, annualGrowth: 1.3 }));
  assert.ok(fast.maxSlope > 120);
  for (const slopePct of [120, fast.maxSlope]) {
    state.symbols.FAST = { ...state.symbols.SPY, followHistSlope: false, slopePct };
    assert.ok(saveChannelState(state, mem).ok);
    const restored = loadChannelState(mem).state.symbols.FAST;
    assert.equal(restored.slopePct, slopePct);
    assert.equal(evaluateChannelModel(fast, restored).tiers[3].p12m,
      evaluateChannelModel(fast, state.symbols.FAST).tiers[3].p12m);
  }

  // Legacy flat v3 schema migration
  const legacyRaw = JSON.stringify({
    windowId: 'all',
    anchorMode: ANCHOR_MODES.fullPivot,
    slopes: { SPY: 9.5, QQQ: 16.0 },
    offsets: { QQQ: -7.5 }
  });
  const migrated = parseChannelState(legacyRaw);
  assert.equal(migrated.windowId, 'all');
  assert.equal(migrated.symbols.SPY.slopePct, 9.5);
  assert.equal(migrated.symbols.SPY.followHistSlope, false);
  assert.equal(migrated.symbols.QQQ.slopePct, 16.0);
  assert.equal(migrated.symbols.QQQ.offsetPct, -7.5);
  assert.equal(migrated.symbols.QQQ.anchorMode, ANCHOR_MODES.fullPivot);
  assert.equal(migrated.symbols.QQQ.followHistSlope, false);

  // Reject corrupt non-number values (null / "" / false / NaN) and invalid calendar/negative anchors without losing valid symbols
  const corruptRaw = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    activeTab: 'UNKNOWN',
    symbols: {
      QQQ: { slopePct: null, offsetPct: '', customAnchor: { anchorDate: 'bad-date', anchorPrice: 100 } },
      SPY: { slopePct: false, offsetPct: NaN, customAnchor: { anchorDate: '2023-02-30', anchorPrice: 120 } },
      VGT: { slopePct: 17.2, customAnchor: { anchorDate: '2023-05-26', anchorPrice: 410 } }
    }
  });
  const sanitized = parseChannelState(corruptRaw);
  assert.equal(sanitized.activeTab, 'SPY');
  assert.equal(sanitized.symbols.QQQ.slopePct, 15);
  assert.equal(sanitized.symbols.QQQ.offsetPct, 0);
  assert.equal(sanitized.symbols.QQQ.customAnchor, null);
  assert.equal(sanitized.symbols.SPY.slopePct, 10);
  assert.equal(sanitized.symbols.SPY.customAnchor, null);
  assert.equal(sanitized.symbols.VGT.slopePct, 17.2);
  assert.deepEqual(sanitized.symbols.VGT.customAnchor, { anchorDate: '2023-05-26', anchorPrice: 410 });

  // Simulate QuotaExceededError / private storage block
  const failingStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {}
  };
  assert.equal(probeChannelStorage(failingStorage), false);
  assert.equal(saveChannelState(state, failingStorage).ok, false);
});

test('年化复利 95% 统计置信区间、非对称 1σ 偏离与经验覆盖/分位数计算严谨准确', async () => {
  assert.ok(Math.abs(tCritical95(1) - 12.7062047) < 1e-6);
  assert.ok(Math.abs(tCritical95(10) - 2.2281389) < 1e-6);
  assert.ok(tCritical95(30) > 2.04 && tCritical95(30) < 2.05);
  assert.ok(tCritical95(5000) >= 1.9599 && tCritical95(5000) < 1.961);

  const flatEmp = computeEmpiricalStats([0, 0, 0, 0], 0, 0);
  assert.equal(flatEmp.in1sPct, 100);
  assert.equal(flatEmp.in2sPct, 100);
  assert.equal(flatEmp.percentilePct, 50);

  const rankedEmp = computeEmpiricalStats([-0.2, -0.1, 0, 0.1, 0.25], 0.15, 0.25);
  assert.equal(rankedEmp.in1sPct, 60);
  assert.equal(rankedEmp.in2sPct, 100);
  assert.equal(rankedEmp.percentilePct, 90);

  const cleanRows = makeSyntheticSeries({ annualGrowth: 0.12 });
  const dsClean = buildChannelDataset('SPY', cleanRows, { windowId: 'all', priceBasis: 'totalReturn' });
  assert.ok(Math.abs(dsClean.returnStats.cagrPct - 12.0) < 1e-6);
  assert.ok(dsClean.returnStats.annVolPct < 1e-9);
  assert.ok(Math.abs(dsClean.returnStats.cagrCiLowPct - 12.0) < 1e-6);
  assert.ok(Math.abs(dsClean.returnStats.cagrCiHighPct - 12.0) < 1e-6);

  const spyUrl = new URL('../public/data/spy.json', import.meta.url);
  const spyData = JSON.parse(await readFile(spyUrl, 'utf8'));
  const dsSpy15 = buildChannelDataset('SPY', spyData.rows, { windowId: '15y', priceBasis: 'totalReturn' });
  const rs = dsSpy15.returnStats;
  assert.ok(rs.cagrCiLowPct < rs.cagrPct && rs.cagrPct < rs.cagrCiHighPct);
  assert.ok(rs.annVolPct > 5 && rs.tCrit95 >= 1.9599);
  assert.ok(rs.cagrCiHighPct - rs.cagrCiLowPct > 10, '15 年美股样本的年化复利 95% 置信区间宽度应大于 10 个百分点');

  const mSpy = evaluateChannelModel(dsSpy15, { slopePct: dsSpy15.defaultSlope, anchorMode: 'recent7y' });
  const tierPlus1 = mSpy.tiers.find(t => t.k === 1.0);
  const tierMinus1 = mSpy.tiers.find(t => t.k === -1.0);
  assert.ok(mSpy.bandUp1sPct > Math.abs(mSpy.bandDown1sPct));
  assert.ok(Math.abs(mSpy.bandUp1sPct - tierPlus1.devCenter * 100) < 1e-12);
  assert.ok(Math.abs(mSpy.bandDown1sPct - tierMinus1.devCenter * 100) < 1e-12);
  assert.ok(mSpy.empirical.in1sPct >= 0 && mSpy.empirical.in1sPct <= mSpy.empirical.in2sPct);
  assert.ok(mSpy.empirical.percentilePct > 0 && mSpy.empirical.percentilePct < 100);
  assert.ok(dsSpy15.orig.empirical.in2sPct > 90 && dsSpy15.orig.empirical.in2sPct <= 100);
});

test('边界修复：负历史斜率、非法复权回退及 followHistSlope 持久化往返兼容', () => {
  const negRows = makeSyntheticSeries({ startYear: 2015, years: 8, basePrice: 200, annualGrowth: -0.06 });
  for (const sym of CHANNEL_SYMBOLS) {
    const dsSym = buildChannelDataset(sym, negRows, { windowId: 'all' });
    assert.ok(dsSym.presets[1].label.startsWith('中性 '), `${sym} 第二个预设应为中性`);
  }
  const dsNeg = buildChannelDataset('SPY', negRows, { windowId: 'all', priceBasis: 'invalidBasis' });
  assert.equal(dsNeg.priceBasis, 'totalReturn', '非法 priceBasis 应回退至默认的 totalReturn');
  assert.ok(dsNeg.orig.slopePct < 0 && dsNeg.minSlope < 0, '负历史斜率应保留负值下限');

  const mNeg = evaluateChannelModel(dsNeg, { slopePct: dsNeg.orig.slopePct, anchorMode: 'fullPivot' });
  assert.ok(Math.abs(mNeg.slopePct - dsNeg.orig.slopePct) < 1e-6);
  assert.ok(mNeg.fitEnd > 0 && Number.isFinite(mNeg.zEnd));

  const map = new Map();
  const mem = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); }
  };
  const state = createDefaultChannelState();
  state.symbols.SPY.slopePct = -6.2;
  state.symbols.SPY.followHistSlope = true;
  state.symbols.SPY.anchorMode = ANCHOR_MODES.fullPivot;
  state.symbols.QQQ.followHistSlope = false;
  assert.equal(saveChannelState(state, mem).ok, true);

  const reloaded = loadChannelState(mem);
  assert.equal(reloaded.state.symbols.SPY.slopePct, -6.2);
  assert.equal(reloaded.state.symbols.SPY.followHistSlope, true);
  assert.equal(reloaded.state.symbols.QQQ.followHistSlope, false);
});

test('加权K指标整合：跨样本窗口数值与主页全历史周线口径一致、十档高亮及系数持久化', async () => {
  const spyUrl = new URL('../public/data/spy.json', import.meta.url);
  const spyData = JSON.parse(await readFile(spyUrl, 'utf8'));
  const fullKD = calculateKDSeries(spyData.rows);

  const ds15y = buildChannelDataset('SPY', spyData.rows, { windowId: '15y', priceBasis: 'totalReturn' });
  const ds10y = buildChannelDataset('SPY', spyData.rows, { windowId: '10y', priceBasis: 'totalReturn' });
  const kd15 = buildChannelKDSeries(spyData.rows, ds15y, { tierFactor: 2 });
  const kd10 = buildChannelKDSeries(spyData.rows, ds10y, { tierFactor: 2 });

  const fullLatest = fullKD.get(ds15y.endDate);
  assert.ok(fullLatest && kd15.latest && kd10.latest);
  assert.equal(kd15.latest.weightedK, fullLatest.weightedK);
  assert.equal(kd10.latest.weightedK, fullLatest.weightedK);
  assert.equal(kd15.latest.multiple, kdMultiple(fullLatest.weightedK, 2));
  assert.ok(kd15.points.length > kd10.points.length && kd10.points.length > 400);

  const tiers = buildChannelKDTiers(1.5, 25.0);
  assert.equal(tiers.length, 10);
  assert.equal(tiers.filter(t => t.isCurrent).length, 1);
  assert.equal(tiers.find(t => t.isCurrent).rangeLabel, '20–30');
  assert.equal(tiers.find(t => t.isCurrent).multiple, kdMultiple(25.0, 1.5));
  assert.equal(classifyChannelKD(18).label, '极低 · 重仓区');
  assert.equal(classifyChannelKD(92).label, '高位区间');

  const map = new Map();
  const mem = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); }
  };
  assert.equal(saveChannelKDOptions({ tierFactor: 1.8 }, mem), true);
  assert.equal(loadChannelKDOptions(mem).tierFactor, 1.8);
  assert.equal(parseChannelKDOptions('invalid').tierFactor, 1.5);
  assert.equal(
    parseChannelKDOptions(JSON.stringify({ monthWeight: 40, quarterWeight: 60, period: 9, signal: 3, tierFactor: 2 })).tierFactor,
    1.5
  );
  assert.equal(KD_STORAGE_KEY, 'seeker.kd.v1');

  const state = createDefaultChannelState();
  state.showKD = false;
  saveChannelState(state, mem);
  assert.equal(loadChannelState(mem).state.showKD, false);

  const html = await readFile(new URL('../public/channel.html', import.meta.url), 'utf8');
  for (const id of ['channel-kd-canvas', 'channel-kd-tiers', 'channel-kd-factor', 'comp-kd-factor']) {
    assert.ok(html.includes(id), `channel.html 应包含 ${id}`);
  }
  assert.ok(!html.includes('kpi5-kd'), 'channel.html 不应再包含第四张加权K摘要卡');
});

test('图表缩放与平移视口数学：锚点保真、边界裁剪与自动回正', async () => {
  const rows = makeSyntheticSeries({ startYear: 2012, years: 15, annualGrowth: 0.12 });
  const ds = buildChannelDataset('QQQ', rows, { windowId: '15y', priceBasis: 'totalReturn' });
  const bounds = getFullChannelViewBounds(ds, true);
  assert.ok(bounds.tMin < 0 && bounds.tMax > ds.tProj);

  // Anchor point under cursor ratio=0.7 remains invariant after zoom
  const ratio = 0.7;
  const fullAnchorT = bounds.tMin + (bounds.tMax - bounds.tMin) * ratio;
  const z1 = zoomChannelView(null, ratio, 0.5, bounds);
  assert.ok(z1 && z1.tMax - z1.tMin < bounds.tMax - bounds.tMin);
  const z1AnchorT = z1.tMin + (z1.tMax - z1.tMin) * ratio;
  assert.ok(Math.abs(z1AnchorT - fullAnchorT) < 1e-9, '缩放锚点时间应保持精确不变');

  // Extreme zoom in clamps at MIN_CHANNEL_VIEW_SPAN
  const zMin = zoomChannelView(z1, 0.5, 1e-6, bounds);
  assert.ok(Math.abs((zMin.tMax - zMin.tMin) - MIN_CHANNEL_VIEW_SPAN) < 1e-9);

  // Zooming back out past full span snaps cleanly to null
  assert.equal(zoomChannelView(z1, 0.5, 4.0, bounds), null);

  // Panning shifts window and clamps cleanly at left/right boundaries
  assert.equal(panChannelView(null, 0.2, bounds), null);
  const pLeft = panChannelView(z1, -10, bounds);
  assert.equal(pLeft.tMin, bounds.tMin);
  assert.ok(Math.abs((pLeft.tMax - pLeft.tMin) - (z1.tMax - z1.tMin)) < 1e-9);

  const pRight = panChannelView(z1, 10, bounds);
  assert.equal(pRight.tMax, bounds.tMax);
  assert.ok(Math.abs((pRight.tMax - pRight.tMin) - (z1.tMax - z1.tMin)) < 1e-9);
  assert.equal(constrainChannelView({ tMin: bounds.tMin, tMax: bounds.tMax }, bounds), null);

  const html = await readFile(new URL('../public/channel.html', import.meta.url), 'utf8');
  for (const id of [
    'btn-zoom-reset',
    'channel-zoom-range',
    'channel-symbol',
    'add-symbol',
    'symbol-dialog',
    'btn-more-settings',
    'btn-compare-open',
    'channel-compare-dialog',
    'status',
    'refresh',
    'channel-price-close'
  ]) {
    assert.ok(html.includes(id), `channel.html 应包含 ${id}`);
  }
  assert.ok(!html.includes('btn-zoom-in') && !html.includes('btn-zoom-out'), 'channel.html 不应包含 +/- 缩放按钮');
  assert.match(html, /<dialog id="channel-compare-dialog" closedby="any"/);
  assert.doesNotMatch(html, /id="channel-compare-dialog"[^>]*\b(role="dialog"|aria-modal)/);

  const indexHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /id="add-symbol"[\s\S]*?M12 5v14M5 12h14/);

  // Custom symbol dataset & persistence support
  const dsCustom = buildChannelDataset('AAPL', rows, { windowId: '15y', priceBasis: 'totalReturn' });
  assert.equal(dsCustom.symbol, 'AAPL');
  assert.equal(dsCustom.defaultSlope, 10.0);
  const customState = createDefaultChannelState();
  customState.activeTab = 'AAPL';
  customState.symbols.AAPL = {
    slopePct: 14.5,
    followHistSlope: false,
    anchorMode: ANCHOR_MODES.fullPivot,
    userPreferredAnchor: ANCHOR_MODES.recent7y,
    offsetPct: 0,
    customAnchor: null
  };
  const customStorageMap = new Map();
  const customMem = {
    getItem: k => (customStorageMap.has(k) ? customStorageMap.get(k) : null),
    setItem: (k, v) => { customStorageMap.set(k, String(v)); },
    removeItem: k => { customStorageMap.delete(k); }
  };
  assert.equal(saveChannelState(customState, customMem).ok, true);
  const reloadedCustom = loadChannelState(customMem).state;
  assert.equal(reloadedCustom.activeTab, 'AAPL');
  assert.equal(reloadedCustom.symbols.AAPL.slopePct, 14.5);

  // Reserved tab 'COMPARE' must not be treated as a valid custom ticker or persisted under state.symbols
  assert.equal(isValidChannelSymbol('COMPARE'), false);
  const legacyCompare = parseChannelState(JSON.stringify({
    activeTab: 'COMPARE',
    symbols: { COMPARE: { slopePct: 12 }, SPY: { slopePct: 11 } }
  }));
  assert.equal(Object.hasOwn(legacyCompare.symbols, 'COMPARE'), false);
});

test('主图命中测试仅在中枢线与可见端点触发通道调整，空白区及越界区仅返回 body', () => {
  const rows = makeSyntheticSeries({ startYear: 2012, years: 14, annualGrowth: 0.12 });
  const ds = buildChannelDataset('SPY', rows, { windowId: '15y', priceBasis: 'totalReturn' });
  const model = evaluateChannelModel(ds, { slopePct: 12.0, anchorMode: 'fullPivot' });

  const mockCanvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 440 })
  };
  const padLeft = 46;
  const plotW = 684;
  const padTop = 20;
  const plotH = 390;
  const tMin = -0.2;
  const tMax = ds.tEnd + 1.0;
  const tLineEnd = ds.tEnd;
  const lnYMin = Math.log(40);
  const lnYMax = Math.log(800);
  const xOf = t => padLeft + ((t - tMin) / (tMax - tMin)) * plotW;
  const yOfLn = lnV => padTop + ((lnYMax - lnV) / (lnYMax - lnYMin)) * plotH;

  const geom = {
    padLeft,
    plotW,
    padTop,
    plotH,
    tMin,
    tMax,
    tLineEnd,
    lnYMin,
    lnYMax,
    handles: {
      left: { x: xOf(0), y: yOfLn(model.lnFit(0)), t: 0, lnP: model.lnFit(0), visible: true },
      right: { x: xOf(tLineEnd), y: yOfLn(model.lnFit(tLineEnd)), t: tLineEnd, lnP: model.lnFit(tLineEnd), visible: true }
    }
  };

  // Visible endpoints hit 'left' and 'right'
  assert.equal(hitTestChannelHandle(mockCanvas, geom, geom.handles.left.x + 4, geom.handles.left.y - 4, model), 'left');
  assert.equal(hitTestChannelHandle(mockCanvas, geom, geom.handles.right.x - 4, geom.handles.right.y + 4, model), 'right');

  // Off-screen invisible handle is NOT hit even within 16px
  const hiddenRightGeom = {
    ...geom,
    handles: {
      ...geom.handles,
      right: { ...geom.handles.right, y: padTop - 13, visible: false }
    }
  };
  assert.notEqual(
    hitTestChannelHandle(mockCanvas, hiddenRightGeom, geom.handles.right.x, padTop + 1, model),
    'right'
  );

  // Midpoint near centerline hits 'centerline'
  const midT = ds.tEnd * 0.5;
  const midX = xOf(midT);
  const midCenterY = yOfLn(model.lnFit(midT));
  assert.equal(hitTestChannelHandle(mockCanvas, geom, midX, midCenterY + 6, model), 'centerline');

  // Blank area far above/below centerline returns 'body'
  assert.equal(hitTestChannelHandle(mockCanvas, geom, midX, padTop + 10, model), 'body');
  assert.equal(hitTestChannelHandle(mockCanvas, geom, midX, padTop + plotH - 10, model), 'body');

  // Extrapolated centerline beyond tLineEnd in right margin returns 'body', not 'centerline'
  const outT = tLineEnd + 0.5;
  assert.equal(hitTestChannelHandle(mockCanvas, geom, xOf(outT), yOfLn(model.lnFit(outT)), model), 'body');
});

function createChannelPageHarness({ search = '', storageSeed = {}, deploymentMode = 'local', customSymbols = [], snapshots = {} } = {}) {
  const elements = new Map();
  const clearCalls = [];

  function makeClassList(initial = '') {
    const set = new Set(String(initial).split(/\s+/).filter(Boolean));
    return {
      add: (...cls) => cls.forEach(c => set.add(c)),
      remove: (...cls) => cls.forEach(c => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains: c => set.has(c),
      toString: () => [...set].join(' ')
    };
  }

  function makeNode(tag, id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      value: '',
      min: '',
      max: '',
      step: '',
      textContent: '',
      className: '',
      dataset: {},
      style: {},
      children: [],
      options: [],
      width: 600,
      height: 300,
      clientWidth: 600,
      clientHeight: 300,
      classList: makeClassList(),
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const event = ev.target ? ev : { ...ev, target: node };
        for (const fn of listeners.get(ev.type) || []) fn(event);
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      replaceChildren(...nodes) {
        this.children = nodes.flat();
        this.textContent = this.children.map(c => (typeof c === 'string' ? c : c?.textContent ?? '')).join('');
      },
      append(...nodes) {
        for (const child of nodes.flat()) {
          if (child === null || child === undefined) continue;
          this.children.push(child);
          this.textContent += typeof child === 'string' ? child : (child?.textContent ?? '');
        }
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      add(opt) {
        this.options.push(opt);
      },
      showModal() { this.open = true; },
      close() { this.open = false; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 300 }; },
      getContext() {
        return {
          save() {},
          restore() {},
          setTransform() {},
          scale() {},
          clearRect(x, y, w, h) { clearCalls.push({ id, x, y, w, h }); },
          fillRect() {},
          strokeRect() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          quadraticCurveTo() {},
          arc() {},
          closePath() {},
          fill() {},
          stroke() {},
          setLineDash() {},
          clip() {},
          rect() {},
          roundRect() {},
          createLinearGradient() { return { addColorStop() {} }; },
          measureText(t) { return { width: String(t || '').length * 7 }; },
          fillText() {}
        };
      }
    };
    if (id) elements.set(id, node);
    return node;
  }

  const ids = [
    'channel-symbol', 'add-symbol', 'add-symbol-hint', 'symbol-dialog', 'symbol-form',
    'custom-symbol', 'custom-symbol-list', 'symbol-message', 'symbol-submit',
    'btn-compare-open', 'channel-compare-dialog', 'status', 'refresh', 'refresh-hint',
    'channel-asof', 'channel-price-close', 'channel-price-sub', 'channel-storage-badge',
    'btn-symbol-reset', 'btn-reset-slopes', 'channel-tooltip', 'channel-chart-card',
    'channel-upper-canvas', 'channel-lower-canvas', 'channel-kd-canvas', 'channel-thermo-canvas',
    'channel-slope-slider', 'channel-slope-badge', 'channel-preset-row', 'channel-window-select',
    'btn-more-settings', 'channel-more-settings', 'btn-anchor-recent', 'btn-anchor-full',
    'channel-anchor-note', 'channel-offset-slider', 'channel-offset-val', 'channel-offset-pill',
    'channel-offset-pill-text', 'chk-show-orig-line', 'chk-show-pivot', 'chk-show-proj',
    'btn-residual-toggle', 'channel-residual-wrap', 'btn-kd-toggle', 'channel-kd-wrap',
    'channel-kd-tiers', 'channel-kd-factor', 'channel-kd-factor-error', 'btn-zoom-reset',
    'channel-zoom-range', 'comp-window-select', 'comp-anchor-select', 'comp-kd-factor',
    'comp-kd-factor-error', 'lg-orig-wrap', 'lg-pivot-wrap', 'kpi2-fit', 'kpi2-foot',
    'kpi3-dev', 'kpi3-foot', 'kpi4-buy', 'kpi4-foot', 'channel-chart-title',
    'channel-table-subtitle', 'th-now-date', 'th-6m-date', 'th-12m-date',
    'channel-entry-tbody', 'channel-method-summary', 'channel-method-stats',
    'channel-comp-tbody', 'comp-best-summary', 'btn-offset-reset', 'btn-offset-reset-drawer'
  ];
  for (const id of ids) makeNode('div', id);

  const selectEl = elements.get('channel-symbol');
  for (const sym of CHANNEL_SYMBOLS) {
    selectEl.options.push({ value: sym, text: sym, remove() { selectEl.options = selectEl.options.filter(o => o !== this); } });
  }
  selectEl.value = CHANNEL_SYMBOLS[0];

  const storageMap = new Map(Object.entries(storageSeed));
  const localStorageMock = {
    getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: k => storageMap.delete(k)
  };

  let currentUrl = `http://127.0.0.1:4173/channel.html${search}`;
  const docMock = {
    documentElement: { lang: 'zh-CN', setAttribute() {} },
    body: makeNode('body'),
    visibilityState: 'visible',
    getElementById: id => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: tag => makeNode(tag),
    createTextNode: text => ({ textContent: String(text ?? '') }),
    addEventListener() {}
  };

  const prev = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    history: Object.getOwnPropertyDescriptor(globalThis, 'history'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    Option: Object.getOwnPropertyDescriptor(globalThis, 'Option'),
    innerWidth: Object.getOwnPropertyDescriptor(globalThis, 'innerWidth'),
    devicePixelRatio: Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio')
  };

  Object.defineProperty(globalThis, 'document', { configurable: true, value: docMock });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      devicePixelRatio: 1,
      innerWidth: 1200,
      navigator: { language: 'zh-CN', languages: ['zh-CN'] },
      addEventListener() {},
      removeEventListener() {}
    }
  });
  Object.defineProperty(globalThis, 'innerWidth', { configurable: true, value: 1200 });
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorageMock });
  Object.defineProperty(globalThis, 'Option', {
    configurable: true,
    value: class MockOption {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
      remove() {
        selectEl.options = selectEl.options.filter(o => o !== this);
      }
    }
  });
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: {
      get href() { return currentUrl; },
      get search() { return new URL(currentUrl).search; },
      get pathname() { return new URL(currentUrl).pathname; },
      get hash() { return new URL(currentUrl).hash; }
    }
  });
  Object.defineProperty(globalThis, 'history', {
    configurable: true,
    value: {
      replaceState(_s, _t, nextPath) {
        currentUrl = new URL(nextPath, 'http://127.0.0.1:4173').href;
      }
    }
  });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async url => {
      const s = String(url);
      if (s.includes('deployment.json')) {
        return { ok: true, status: 200, json: async () => ({ mode: deploymentMode }) };
      }
      if (s.includes('custom-symbols.json')) {
        return { ok: true, status: 200, json: async () => customSymbols };
      }
      if (s.includes('status.json')) {
        return { ok: true, status: 200, json: async () => ({ results: [] }) };
      }
      const m = s.match(/\/data\/([a-z0-9-]+)\.json/i);
      if (m) {
        const sym = m[1].toUpperCase();
        if (snapshots[sym]) {
          return { ok: true, status: 200, json: async () => snapshots[sym] };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });

  return {
    elements,
    clearCalls,
    getUrl: () => currentUrl,
    restore() {
      for (const [k, desc] of Object.entries(prev)) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    }
  };
}

async function flushAsync(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

test('#32 切至读取失败标的后清空上一标的图表、摘要与参考价，切回正常标的可恢复', async t => {
  const spyRows = makeSyntheticSeries({ startYear: 2012, years: 14, basePrice: 120, annualGrowth: 0.12 });
  const harness = createChannelPageHarness({
    deploymentMode: 'static',
    snapshots: { SPY: { symbol: 'SPY', rows: spyRows } }
  });
  t.after(() => harness.restore());

  const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
  initLogChannelPage();
  await flushAsync();

  const { elements, clearCalls } = harness;
  assert.notEqual(elements.get('channel-price-close').textContent, '$—');
  assert.ok(elements.get('channel-entry-tbody').children.length > 0);
  assert.ok(elements.get('channel-preset-row').children.length > 0);

  // Switch to QQQ (404 failed snapshot)
  clearCalls.length = 0;
  const selectEl = elements.get('channel-symbol');
  selectEl.value = 'QQQ';
  selectEl.dispatchEvent({ type: 'change' });

  assert.equal(elements.get('channel-price-close').textContent, '$—');
  assert.equal(elements.get('kpi2-fit').textContent, '—');
  assert.equal(elements.get('kpi3-dev').textContent, '—');
  assert.equal(elements.get('kpi4-buy').textContent, '—');
  assert.equal(elements.get('channel-entry-tbody').children.length, 0);
  assert.equal(elements.get('channel-preset-row').children.length, 0);
  assert.equal(elements.get('channel-kd-tiers').children.length, 0);
  assert.equal(elements.get('channel-method-summary').textContent, '—');
  assert.equal(elements.get('btn-anchor-recent').disabled, true);
  assert.equal(elements.get('btn-anchor-full').disabled, true);
  assert.ok(clearCalls.some(c => c.id === 'channel-upper-canvas'));
  assert.ok(clearCalls.some(c => c.id === 'channel-lower-canvas'));
  assert.ok(clearCalls.some(c => c.id === 'channel-kd-canvas'));

  // Switch back to SPY -> restored
  selectEl.value = 'SPY';
  selectEl.dispatchEvent({ type: 'change' });
  assert.notEqual(elements.get('channel-price-close').textContent, '$—');
  assert.ok(elements.get('channel-entry-tbody').children.length > 0);
  assert.equal(elements.get('btn-anchor-recent').disabled, false);
});

test('#33 本地模式首载带 ?symbol=AAPL 或缓存自定义标的时不回退到 SPY', async t => {
  const spyRows = makeSyntheticSeries({ startYear: 2012, years: 14, basePrice: 120, annualGrowth: 0.12 });
  const aaplRows = makeSyntheticSeries({ startYear: 2012, years: 14, basePrice: 80, annualGrowth: 0.18 });
  const harness = createChannelPageHarness({
    search: '?symbol=AAPL',
    deploymentMode: 'local',
    customSymbols: ['AAPL'],
    snapshots: {
      SPY: { symbol: 'SPY', rows: spyRows },
      AAPL: { symbol: 'AAPL', rows: aaplRows }
    }
  });
  t.after(() => harness.restore());

  const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
  initLogChannelPage();
  await flushAsync();

  const { elements } = harness;
  assert.equal(elements.get('channel-symbol').value, 'AAPL');
  assert.match(elements.get('channel-chart-title').textContent, /^AAPL\b/);
  assert.notEqual(elements.get('channel-price-close').textContent, '$—');
});

test('#33 静态模式或未登记的自定义标的在清单就绪后回退到 SPY', async t => {
  const spyRows = makeSyntheticSeries({ startYear: 2012, years: 14, basePrice: 120, annualGrowth: 0.12 });
  const harness = createChannelPageHarness({
    search: '?symbol=AAPL',
    deploymentMode: 'static',
    snapshots: { SPY: { symbol: 'SPY', rows: spyRows } }
  });
  t.after(() => harness.restore());

  const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
  initLogChannelPage();
  await flushAsync();

  assert.equal(harness.elements.get('channel-symbol').value, 'SPY');
  assert.match(harness.getUrl(), /symbol=SPY/);
});

test('#34 横向对比不将正偏离标的标为安全边际最高或相对便宜，且标注手调状态', async t => {
  const makeOverheatedRows = (base, growth) => {
    const rows = makeSyntheticSeries({ startYear: 2012, years: 14, basePrice: base, annualGrowth: growth });
    // Push latest close well above trendline so zEnd > 0 for all symbols
    const last = rows[rows.length - 1];
    rows[rows.length - 1] = { ...last, sourceClose: last.sourceClose * 1.4, close: last.close * 1.4 };
    return rows;
  };
  const customState = createDefaultChannelState();
  customState.symbols.QQQ.followHistSlope = false;
  customState.symbols.QQQ.slopePct = 18.0;

  const harness = createChannelPageHarness({
    deploymentMode: 'static',
    storageSeed: { [STORAGE_KEY]: JSON.stringify(customState) },
    snapshots: {
      SPY: { symbol: 'SPY', rows: makeOverheatedRows(100, 0.11) },
      QQQ: { symbol: 'QQQ', rows: makeOverheatedRows(100, 0.15) }
    }
  });
  t.after(() => harness.restore());

  const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
  initLogChannelPage();
  await flushAsync();

  harness.elements.get('btn-compare-open').dispatchEvent({ type: 'click' });

  const summaryText = harness.elements.get('comp-best-summary').textContent;
  assert.match(summaryText, /相对各自通道偏离最低/);
  assert.doesNotMatch(summaryText, /安全边际最高/);
  assert.match(summaryText, /含手调参数/);

  const tbody = harness.elements.get('channel-comp-tbody');
  assert.equal(tbody.children.length, 2);
  const allRowText = tbody.children.map(r => r.textContent).join('\n');
  assert.match(allRowText, /偏离最低/);
  assert.doesNotMatch(allRowText, /相对便宜/);
  assert.match(allRowText, /手调/);
  for (const row of tbody.children) {
    assert.notEqual(row.className, 'row-buy');
  }
});

test('#8 历史模式保留陡降样本的原始拟合，手调仍有下限', async t => {
  const rows = ['2026-01-01', '2026-04-01', '2026-07-01'].map((date, i) => ({ date, close: [100, 65, 35][i] }));
  const ds = buildChannelDataset('AAPL', rows);
  const harness = createChannelPageHarness({
    search: '?symbol=AAPL', customSymbols: ['AAPL'], snapshots: { AAPL: { symbol: 'AAPL', rows } }
  });
  t.after(() => harness.restore());
  const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
  initLogChannelPage();
  await flushAsync();
  const el = id => harness.elements.get(id);
  assert.equal(el('kpi2-fit').textContent, '$36.07');
  assert.equal(el('channel-slope-badge').textContent, ds.orig.slopePct.toFixed(1) + '%');
  const slider = el('channel-slope-slider');
  assert.ok(Number(slider.min) <= Number(slider.value));
  el('btn-compare-open').dispatchEvent({ type: 'click' });
  assert.ok(el('channel-comp-tbody').children[0].textContent.includes('$36.07'));
  slider.value = '-70';
  slider.dispatchEvent({ type: 'input' });
  assert.equal(el('channel-slope-badge').textContent, '-50.0%');
  assert.equal(el('kpi2-fit').textContent, '$51.40');
});

test('#8 极短样本年化舍入到 -100% 时仍按对数回归外推', () => {
  const ds = buildChannelDataset('TEST', [100, 65, 35].map((close, i) => ({ date: '2026-01-0' + (5 + i), close })));
  const m = evaluateChannelModel(ds, { followHistSlope: true, anchorMode: ANCHOR_MODES.fullPivot });
  assert.equal(ds.orig.slopePct, -100);
  assert.equal(m.fitEnd, ds.orig.fitEnd);
  assert.equal(m.zEnd, ds.orig.zEnd);
  const center = m.tiers.find(tier => tier.k === 0);
  for (const [years, value] of [[0.5, center.p6m], [1, center.p12m]]) {
    assert.ok(Math.abs(value / Math.exp(ds.orig.a + ds.orig.b * (ds.tEnd + years)) - 1) < 1e-10);
  }
});

for (const method of ['POST', 'DELETE']) {
  test('#7 首载期间 ' + method + ' 保留内置行情并忽略迟到的旧批次', async t => {
    const add = method === 'POST';
    const rows = makeSyntheticSeries();
    const harness = createChannelPageHarness({
      customSymbols: add ? [] : ['AAPL'],
      snapshots: { SPY: { symbol: 'SPY', rows }, AAPL: { symbol: 'AAPL', rows } }
    });
    t.after(() => harness.restore());
    const el = id => harness.elements.get(id);
    el('custom-symbol-list').querySelectorAll = () => [];
    const original = globalThis.fetch;
    let release, spyRequests = 0;
    const pending = new Promise(resolve => { release = resolve; });
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (url, opts) => {
      if (url === './api/symbols') {
        assert.equal(opts.method, method);
        return { ok: true, json: async () => ({ symbol: 'AAPL', symbols: add ? ['AAPL'] : [] }) };
      }
      if (url.endsWith('/spy.json') && ++spyRequests === 1) {
        await pending;
        return { ok: true, json: async () => ({ symbol: 'SPY', rows: makeSyntheticSeries({ basePrice: 1 }) }) };
      }
      return original(url, opts);
    } });
    const { initLogChannelPage } = await import('../public/js/features/channel/page.mjs');
    initLogChannelPage();
    await flushAsync();
    assert.equal(spyRequests, 1);
    if (add) {
      el('custom-symbol').value = 'AAPL';
      el('symbol-form').dispatchEvent({ type: 'submit', preventDefault() {} });
    } else {
      el('custom-symbol-list').children[0].children.at(-1).dispatchEvent({ type: 'click' });
    }
    await flushAsync();
    assert.equal(el('channel-symbol').value, add ? 'AAPL' : 'SPY');
    assert.notEqual(el('channel-price-close').textContent, '$—');
    el('channel-symbol').value = 'SPY';
    el('channel-symbol').dispatchEvent({ type: 'change' });
    const price = el('channel-price-close').textContent;
    assert.notEqual(price, '$—');
    release();
    await flushAsync();
    assert.equal(el('channel-price-close').textContent, price);
    el('btn-compare-open').dispatchEvent({ type: 'click' });
    assert.equal(el('channel-comp-tbody').children.length, add ? 2 : 1);
  });
}
