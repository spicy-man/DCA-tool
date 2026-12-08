import { setSignalSentiment, signalSettings } from './features/strategy/overlay.mjs';
import { appEvents, events } from './services/events.mjs';
import { loadSentimentRows, loadSourceHealth, getDeploymentInfo, requestSourceRefresh } from './services/data-client.mjs';
import { createAppUpdateWatcher } from './ui/app-update.mjs';
import { healthSummary } from './domain/data-health.mjs';
import { sentimentLabel, sourceLabel } from './ui/labels.mjs';
import { downloadCSV, formatCSV } from './ui/download.mjs';
import { tableRow, waitAnimations } from './ui/format.mjs';
import { tooltipContent, positionTooltip } from './ui/tooltip.mjs';
import { canTransitionDisplay } from './ui/dialog-utils.mjs';
import { drawSentiment, drawOverview } from './charts/sentiment.mjs';
import { periodKey } from './charts/geometry.mjs';
import { attachChartNavigation, constrainWindow, navigatorState } from './charts/navigation.mjs';
import { loadMarket, renderMarket, drawPrice, setMarketHover, invalidateMarket, hasLoadedMarket } from './features/market/chart.mjs';
import { drawKDChart, setKDHover, getKDOptions, invalidateKDChart } from './features/strategy/kd.mjs';
import { aggregate, selectRange, rating } from './domain/sentiment.mjs';
import { bi, getLocale, isEn, t } from './i18n/index.mjs';

export function initApplication({ deploymentInfo } = {}) {
  const $ = id => document.getElementById(id);
  const iso = time => new Date(time).toISOString().slice(0, 10);
  let rows = [], visible = [], plot, hover = -1, windowRange, crossDate, crossY = null, customWindow = null;
  let lastPreset = '12', marketCalendar = [], calendar = [];

  const bounds = () => ({ start: Date.parse(calendar[0]?.date), end: Date.parse(calendar.at(-1)?.date) });

  function syncCalendar() {
    const previousEnd = calendar.at(-1)?.date, followLatest = !windowRange || windowRange.end === previousEnd;
    const marketStart = marketCalendar[0], marketEnd = marketCalendar.at(-1);
    calendar = [...new Set([...rows.map(r => r.date), ...marketCalendar])]
      .filter(d => !marketCalendar.length || (d >= marketStart && d <= marketEnd))
      .sort().map(date => ({ date }));
    if (!calendar.length) return;
    const limits = bounds();
    if (customWindow) {
      const span = customWindow.end - customWindow.start;
      customWindow = constrainWindow(followLatest ? { start: limits.end - span, end: limits.end } : customWindow, limits);
    }
    $('timeline').min = limits.start; $('timeline').max = limits.end;
    $('timeline').value = customWindow?.end ?? (followLatest ? limits.end : Math.max(limits.start, Math.min(limits.end, Date.parse(windowRange.end))));
  }

  const isFearEnabled = () => { const { fearEnabled, fearBuyCount } = signalSettings(); return Boolean(fearEnabled && fearBuyCount > 0); };
  const isKDEnabled = () => getKDOptions().tierFactor > 1;

  function createChartCollapse({ collapseId, wrapId, toggleId, labelId, tooltipId, initialCollapsed = false, onExpand = () => {}, onCollapse = () => {} }) {
    let collapsed = initialCollapsed, visibilityToken = 0;
    function apply({ animate = true } = {}) {
      const token = ++visibilityToken, collapse = $(collapseId), wrap = $(wrapId), label = $(labelId);
      if (label) label.textContent = collapsed ? bi('展开图表', t('kd.expand')) : bi('折叠图表', t('kd.collapse'));
      $(toggleId)?.setAttribute?.('aria-expanded', String(!collapsed));
      if (!collapse || !wrap) { if (collapsed) onCollapse(); else onExpand(); return; }
      if (!collapsed) {
        collapse.removeAttribute?.('data-closing'); collapse.inert = false; wrap.hidden = false; collapse.hidden = false;
        onExpand(); return;
      }
      if ($(tooltipId)) $(tooltipId).hidden = true;
      const inFlow = !wrap.parentElement || (collapse.contains ? collapse.contains(wrap) : wrap.parentElement === collapse);
      const finishCollapse = () => {
        if (token !== visibilityToken || !collapsed) return;
        collapse.removeAttribute?.('data-closing'); collapse.inert = true; collapse.hidden = true; wrap.hidden = true;
        onCollapse();
      };
      if (!animate || !inFlow || !collapse.getAnimations) { finishCollapse(); return; }
      collapse.inert = true;
      if (canTransitionDisplay()) collapse.hidden = true; else collapse.setAttribute?.('data-closing', '');
      const animations = collapse.getAnimations();
      if (!animations.length) { finishCollapse(); return; }
      waitAnimations(animations, 400).then(finishCollapse);
    }
    return {
      isCollapsed: () => collapsed,
      setCollapsed: (next, opts) => { collapsed = Boolean(next); apply(opts); },
      toggle: () => { collapsed = !collapsed; apply(); },
      apply
    };
  }

  let lastFearEnabled = isFearEnabled(), lastKDEnabled = isKDEnabled();
  const sentimentCollapse = createChartCollapse({
    collapseId: 'sentiment-chart-collapse', wrapId: 'chart-wrap', toggleId: 'sentiment-chart-toggle',
    labelId: 'sentiment-chart-toggle-label', tooltipId: 'tooltip', initialCollapsed: !lastFearEnabled,
    onExpand: () => { if (rows.length && windowRange) draw(); appEvents.dispatchEvent(new Event(events.chartVisibility)); },
    onCollapse: () => { plot = null; appEvents.dispatchEvent(new Event(events.chartVisibility)); }
  });
  const kdCollapse = createChartCollapse({
    collapseId: 'kd-chart-collapse', wrapId: 'kd-wrap', toggleId: 'kd-chart-toggle',
    labelId: 'kd-chart-toggle-label', tooltipId: 'kd-tooltip', initialCollapsed: !lastKDEnabled,
    onExpand: () => drawKDChart(), onCollapse: () => setKDHover(null)
  });

  function draw() {
    if ($('chart-wrap').hidden) { plot = null; return; }
    plot = drawSentiment($('chart'), { visible, windowRange, hover, crossDate, crossY, threshold: signalSettings().fearThreshold });
  }

  function mini() {
    for (const [canvasID, timelineID] of [['mini', 'timeline'], ['backtest-mini', 'backtest-timeline']]) {
      const canvas = $(canvasID);
      drawOverview(canvas, rows, bounds());
      if (!windowRange || !calendar.length) continue;
      const state = navigatorState({ start: Date.parse(windowRange.start), end: Date.parse(windowRange.end) }, bounds(), canvas.clientWidth);
      const timeline = $(timelineID);
      timeline.min = state.min; timeline.max = state.max; timeline.value = state.value;
      timeline.style.setProperty('--window-width', state.thumbWidth + 'px');
      timeline.setAttribute('aria-valuetext', windowRange.start + bi(' 至 ', ' to ') + windowRange.end);
    }
  }

  function render() {
    if (!calendar.length) return;
    const end = iso(Number($('timeline').value)), freq = $('frequency').value;
    const selected = customWindow
      ? calendar.filter(r => r.date >= iso(customWindow.start) && r.date <= iso(customWindow.end))
      : $('range').value === 'sentiment'
        ? (rows.length ? calendar.filter(r => r.date >= rows[0].date && r.date <= end) : selectRange(calendar, 'all', end))
        : selectRange(calendar, $('range').value, end);

    windowRange = { start: customWindow ? iso(customWindow.start) : selected[0]?.date || end, end: customWindow ? iso(customWindow.end) : selected.at(-1)?.date || end, frequency: freq, calendar: selected.map(r => r.date) };
    visible = aggregate(rows.filter(r => r.date >= windowRange.start && r.date <= windowRange.end), freq);
    hover = -1; crossDate = crossY = null; $('tooltip').hidden = true;

    const last = visible.at(-1);
    $('score').textContent = last ? Math.round(last.score) : '—';
    $('score').title = last ? last.score.toFixed(2) : '';
    $('rating').textContent = last ? sentimentLabel(last.score) : (rows.length ? bi('当前区间无指数记录', 'No F&G records in range') : bi('情绪指数暂不可用', 'F&G Index unavailable'));
    $('date-range').textContent = `${windowRange.start} – ${windowRange.end}`;
    $('sample-note').textContent = {
      daily: bi('日线数据 · 周末及缺失日期不补值', 'Daily data · Weekends and missing dates are not filled'),
      weekly: bi('周线 · 取每周末次记录，非平均值', 'Weekly · Last record per week, not averaged'),
      monthly: bi('月线 · 取每月末次记录，非平均值', 'Monthly · Last record per month, not averaged')
    }[freq];
    $('observations').textContent = bi(`${visible.length.toLocaleString()} 条记录`, `${visible.length.toLocaleString('en-US')} records`);

    if ($('data-table').closest('details').open) renderDataTable();
    draw(); mini(); renderMarket(windowRange);
  }

  const renderDataTable = () => $('data-table').replaceChildren(
    ...visible.slice().reverse().map(r => tableRow([r.date, r.score.toFixed(2), sentimentLabel(r.score), sourceLabel(r.source)]))
  );

  $('data-table').closest('details').addEventListener('toggle', () => { if ($('data-table').closest('details').open) renderDataTable(); });

  let sentimentRequestID = 0;
  async function load() {
    const id = ++sentimentRequestID;
    const nextRows = await loadSentimentRows();
    if (id !== sentimentRequestID) return;
    rows = nextRows; syncCalendar(); setSignalSentiment(rows); render(); await loadHealth();
  }

  $('range').addEventListener('change', () => {
    if ($('range').value === 'custom') return;
    lastPreset = $('range').value;
    if (lastPreset === 'sentiment' && calendar.length) $('timeline').value = bounds().end;
    customWindow = null; render();
  });
  $('frequency').addEventListener('change', render);

  function applyLayout() {
    const expanded = $('layout').value === 'expanded';
    for (const id of ['chart-wrap', 'price-wrap', 'kd-wrap']) $(id)?.classList.toggle('expanded', expanded);
    draw(); drawPrice(); drawKDChart();
  }
  $('layout').addEventListener('change', applyLayout);
  applyLayout(); sentimentCollapse.apply({ animate: false }); kdCollapse.apply({ animate: false });
  $('sentiment-chart-toggle').addEventListener('click', () => sentimentCollapse.toggle());
  $('kd-chart-toggle')?.addEventListener('click', () => kdCollapse.toggle());

  $('latest').addEventListener('click', () => {
    if (!calendar.length) return;
    if (customWindow) {
      const span = customWindow.end - customWindow.start;
      customWindow = constrainWindow({ start: bounds().end - span, end: bounds().end }, bounds());
    }
    $('timeline').value = bounds().end; render();
  });

  for (const id of ['timeline', 'backtest-timeline']) {
    $(id).addEventListener('input', e => {
      if (!windowRange || !calendar.length) return;
      const end = Number(e.currentTarget.value), span = Date.parse(windowRange.end) - Date.parse(windowRange.start);
      applyWindow({ start: end - span, end });
    });
  }

  function showSentimentHover(date, pointer = null) {
    if (sentimentCollapse.isCollapsed() || $('chart-wrap').hidden) { $('tooltip').hidden = true; return; }
    crossDate = date;
    hover = date && windowRange ? visible.findIndex(r => periodKey(r.date, windowRange.frequency) === periodKey(date, windowRange.frequency)) : -1;
    const row = visible[hover];
    crossY = pointer?.y ?? (row && plot ? plot.y(row.score) : null);
    const tip = $('tooltip');
    if (!date || !windowRange) { tip.hidden = true; draw(); return; }
    tooltipContent(tip, {
      title: row?.date || date,
      rows: row ? [[bi('情绪指数', 'F&G Score'), row.score.toFixed(2)], [bi('市场情绪', 'Sentiment'), sentimentLabel(row.score)], [bi('来源', 'Source'), sourceLabel(row.source)]]
        : [[bi('情绪指数', 'F&G Score'), bi('该日期无指数记录', 'No F&G record for this date')]]
    });
    positionTooltip(tip, pointer?.x ?? plot?.x(date) ?? $('chart').clientWidth / 2, crossY ?? 60, $('chart').clientWidth);
    draw();
  }

  const hideHover = () => { showSentimentHover(null); setMarketHover(null); setKDHover(null); };
  $('chart').addEventListener('pointermove', e => {
    if (!plot || !visible.length) return;
    const rect = $('chart').getBoundingClientRect(), mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (mx < plot.left || mx > plot.w - plot.right || my < plot.top || my > plot.h - plot.bottom) { hideHover(); return; }
    const date = plot.scale.dateAt(mx);
    showSentimentHover(date, { x: mx, y: my }); setMarketHover(date); setKDHover(date);
  });
  $('chart').addEventListener('pointerleave', hideHover);

  const appUpdates = createAppUpdateWatcher();
  const deploymentReady = deploymentInfo ? Promise.resolve(deploymentInfo) : getDeploymentInfo();
  let loadedHealthKey = null, lastResumeCheck = 0, resumeChecking = false, initialLoadSettled = false;
  const healthKey = h => (h ? JSON.stringify([h.checkedAt, h.expectedDate]) : null);

  async function loadHealth() {
    try {
      const health = await loadSourceHealth();
      loadedHealthKey = healthKey(health);
      if (health) lastResumeCheck = Date.now();
      $('status').textContent = healthSummary(health, Date.now(), { locale: getLocale() });
      return health;
    } catch {
      $('status').textContent = bi('无法检查数据更新状态，请核对各图的数据日期。', t('refresh.healthLoadFailed'));
      return null;
    }
  }

  deploymentReady.then(info => {
    const local = info.mode === 'local', btn = $('refresh');
    btn.disabled = !local;
    btn.title = local ? bi('更新数据', t('refresh.buttonLabel')) : bi('仅本地部署可更新数据', t('refresh.localOnly'));
    $('refresh-hint').title = btn.title;
    $('refresh-hint').tabIndex = local ? -1 : 0;
    void appUpdates.checkForUpdate(info);
  });

  $('refresh').addEventListener('click', async () => {
    const btn = $('refresh'), { mode } = await deploymentReady;
    if (mode !== 'local' || btn.disabled) return;
    btn.disabled = true; btn.querySelector('span').textContent = bi('检查中…', t('refresh.checking'));
    try {
      $('status').textContent = bi('正在同步情绪指数与 ETF 行情…', t('refresh.syncing'));
      let refreshError = null, refreshResult = null;
      try {
        try { refreshResult = await requestSourceRefresh(); } catch (err) { refreshError = err; }
        try { await load(); } catch (err) { setSignalSentiment([]); refreshError ||= err; }
      } finally { await invalidateMarket(); }
      if (refreshError) throw refreshError;
      const health = await loadHealth();
      if (refreshResult?.errors?.length && !health?.funds && !isEn()) $('status').textContent += '\n' + refreshResult.errors.join('；');
    } catch (error) {
      $('status').textContent = error.message || bi('检查失败，已保留本地数据。', t('refresh.failedKeepLocal'));
    } finally {
      btn.disabled = false; btn.querySelector('span').textContent = bi('更新数据', t('refresh.buttonLabel'));
    }
  });

  $('download').addEventListener('click', () => {
    if (!visible.length) return;
    downloadCSV(`fear-greed-${visible[0].date}-${visible.at(-1).date}.csv`, formatCSV([
      ['Date', 'Fear Greed', 'Rating', 'Source'],
      ...visible.map(r => [r.date, r.score, r.label || rating(r.score), r.source])
    ]));
  });

  const resizeObserver = new ResizeObserver(() => { if (calendar.length) { draw(); mini(); } });
  resizeObserver.observe($('chart-wrap')); resizeObserver.observe($('mini'));

  appEvents.addEventListener(events.marketHover, e => {
    showSentimentHover(e.detail);
    if (kdCollapse.isCollapsed() || $('kd-wrap').hidden) { if ($('kd-tooltip')) $('kd-tooltip').hidden = true; }
    else setKDHover(e.detail);
  });
  appEvents.addEventListener(events.kdHover, e => { showSentimentHover(e.detail); setMarketHover(e.detail); });

  const applyWindow = view => { customWindow = constrainWindow(view, bounds()); $('range').value = 'custom'; render(); };
  const resetWindow = () => { if (!calendar.length) return; customWindow = null; $('range').value = lastPreset; $('timeline').value = bounds().end; render(); };

  for (const id of ['price-chart', 'kd-plot', 'chart']) {
    attachChartNavigation($(id), {
      getWindow: () => (calendar.length && windowRange ? customWindow || { start: Date.parse(windowRange.start), end: Date.parse(windowRange.end) } : null),
      getBounds: bounds, onChange: applyWindow, onReset: resetWindow
    });
  }
  appEvents.addEventListener(events.marketCalendar, e => { marketCalendar = [...new Set(e.detail)].sort(); syncCalendar(); if (calendar.length) render(); });
  appEvents.addEventListener(events.strategySettings, () => {
    const fearActive = isFearEnabled(), kdActive = isKDEnabled();
    if (fearActive !== lastFearEnabled) { lastFearEnabled = fearActive; sentimentCollapse.setCollapsed(!fearActive); }
    else if (rows.length) draw();
    if (kdActive !== lastKDEnabled) { lastKDEnabled = kdActive; kdCollapse.setCollapsed(!kdActive); }
  });
  appEvents.addEventListener(events.symbolSettings, () => { lastFearEnabled = isFearEnabled(); sentimentCollapse.setCollapsed(!lastFearEnabled); });
  appEvents.addEventListener(events.sourceHealth, loadHealth);

  document.addEventListener?.('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || resumeChecking || !initialLoadSettled) return;
    if (globalThis.navigator?.onLine === false || Date.now() - lastResumeCheck < 60000) return;
    resumeChecking = true; lastResumeCheck = Date.now();
    const expectedID = sentimentRequestID;
    try {
      const [health] = await Promise.all([loadSourceHealth(), appUpdates.checkForUpdate()]);
      if (expectedID !== sentimentRequestID) return;
      const nextKey = healthKey(health), healthChanged = Boolean(nextKey && nextKey !== loadedHealthKey);
      if (!healthChanged && rows.length && hasLoadedMarket()) return;
      let nextRows = null;
      if (healthChanged || !rows.length) {
        nextRows = await loadSentimentRows();
        if (expectedID !== sentimentRequestID) return;
      }
      let committed = false;
      const refreshed = await invalidateMarket({
        preserveOnError: true,
        onCommit(dates) {
          if (expectedID !== sentimentRequestID) return true;
          sentimentRequestID++; committed = true;
          if (nextRows) { rows = nextRows; setSignalSentiment(rows, { notify: false }); }
          marketCalendar = [...new Set(dates)].sort(); syncCalendar();
          if (calendar.length) { render(); return true; }
          return false;
        }
      });
      if (!refreshed || !committed) return;
      if (nextKey) loadedHealthKey = nextKey;
      if (health) $('status').textContent = healthSummary(health, Date.now(), { locale: getLocale() });
    } catch {} finally { resumeChecking = false; }
  });

  const redrawChartsForFonts = () => {
    if (calendar.length && windowRange) draw();
    if (hasLoadedMarket() && windowRange) drawPrice(crossDate);
    invalidateKDChart(); drawKDChart();
  };
  document?.fonts?.ready?.then?.(redrawChartsForFonts)?.catch?.(() => {});
  document?.fonts?.addEventListener?.('loadingdone', redrawChartsForFonts);

  loadMarket();
  load().catch(err => {
    $('status').textContent = bi(`${err.message}。请检查本地数据文件后刷新页面。`, `${err.message}. Check local data files and refresh.`);
  }).finally(() => { initialLoadSettled = true; if (!lastResumeCheck) lastResumeCheck = Date.now(); });
}
