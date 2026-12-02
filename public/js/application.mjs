import { setSignalSentiment, signalSettings } from './features/strategy/overlay.mjs';
import { appEvents, events } from './services/events.mjs';
import {
  loadSentimentRows,
  loadSourceHealth,
  getDeploymentInfo,
  requestSourceRefresh
} from './services/data-client.mjs';
import { createAppUpdateWatcher } from './ui/app-update.mjs';
import { healthSummary } from './domain/data-health.mjs';
import { sentimentLabel, sourceLabel } from './ui/labels.mjs';
import { downloadCSV, formatCSV } from './ui/download.mjs';
import { tooltipContent, positionTooltip } from './ui/tooltip.mjs';
import { canTransitionDisplay } from './ui/dialog-utils.mjs';
import { drawSentiment, drawOverview } from './charts/sentiment.mjs';
import { periodKey } from './charts/geometry.mjs';
import { attachChartNavigation, constrainWindow, navigatorState } from './charts/navigation.mjs';
import { loadMarket, renderMarket, drawPrice, setMarketHover, invalidateMarket, hasLoadedMarket } from './features/market/chart.mjs';
import { drawKDChart, setKDHover, getKDOptions, invalidateKDChart } from './features/strategy/kd.mjs';
import { aggregate, selectRange, rating } from './domain/sentiment.mjs';
import { getLocale, isEn, t } from './i18n/index.mjs';

export function initApplication({ deploymentInfo } = {}) {
  const $ = id => document.getElementById(id);
  const iso = time => new Date(time).toISOString().slice(0, 10);

  let rows = [];
  let visible = [];
  let plot;
  let hover = -1;
  let windowRange;
  let crossDate;
  let crossY = null;
  let customWindow = null;
  let lastPreset = '12';
  let marketCalendar = [];
  let calendar = [];

  const bounds = () => ({
    start: Date.parse(calendar[0]?.date),
    end: Date.parse(calendar.at(-1)?.date)
  });

  function syncCalendar() {
    const previousEnd = calendar.at(-1)?.date;
    const followLatest = !windowRange || windowRange.end === previousEnd;
    const marketStart = marketCalendar[0];
    const marketEnd = marketCalendar.at(-1);
    calendar = [...new Set([...rows.map(row => row.date), ...marketCalendar])]
      .filter(date => !marketCalendar.length || (date >= marketStart && date <= marketEnd))
      .sort().map(date => ({ date }));
    if (!calendar.length) return;
    const limits = bounds();
    if (customWindow) {
      const span = customWindow.end - customWindow.start;
      customWindow = constrainWindow(followLatest
        ? { start: limits.end - span, end: limits.end }
        : customWindow, limits);
    }
    $('timeline').min = limits.start;
    $('timeline').max = limits.end;
    $('timeline').value = customWindow?.end ?? (followLatest
      ? limits.end : Math.max(limits.start, Math.min(limits.end, Date.parse(windowRange.end))));
  }

  const isFearEnabled = () => {
    const { fearEnabled, fearBuyCount } = signalSettings();
    return Boolean(fearEnabled && fearBuyCount > 0);
  };
  const isKDEnabled = () => getKDOptions().tierFactor > 1;

  function createChartCollapse({
    collapseId,
    wrapId,
    toggleId,
    labelId,
    tooltipId,
    initialCollapsed = false,
    onExpand = () => {},
    onCollapse = () => {}
  }) {
    let collapsed = initialCollapsed;
    let visibilityToken = 0;

    function apply({ animate = true } = {}) {
      const token = ++visibilityToken;
      const collapse = $(collapseId);
      const wrap = $(wrapId);
      const toggle = $(toggleId);
      const label = $(labelId);
      if (label) {
        label.textContent = isEn()
          ? (collapsed ? t('kd.expand') : t('kd.collapse'))
          : (collapsed ? '展开图表' : '折叠图表');
      }
      toggle?.setAttribute?.('aria-expanded', String(!collapsed));
      if (!collapse || !wrap) {
        if (collapsed) onCollapse();
        else onExpand();
        return;
      }

      if (!collapsed) {
        collapse.removeAttribute?.('data-closing');
        collapse.inert = false;
        wrap.hidden = false;
        collapse.hidden = false;
        onExpand();
        return;
      }

      if ($(tooltipId)) $(tooltipId).hidden = true;
      const inFlow = !wrap.parentElement || (collapse.contains ? collapse.contains(wrap) : wrap.parentElement === collapse);
      const finishCollapse = () => {
        if (token !== visibilityToken || !collapsed) return;
        collapse.removeAttribute?.('data-closing');
        collapse.inert = true;
        collapse.hidden = true;
        wrap.hidden = true;
        onCollapse();
      };

      if (!animate || !inFlow || !collapse.getAnimations) {
        finishCollapse();
        return;
      }

      collapse.inert = true;
      if (canTransitionDisplay()) {
        collapse.hidden = true;
      } else {
        collapse.setAttribute?.('data-closing', '');
      }

      const animations = collapse.getAnimations();
      if (!animations.length) {
        finishCollapse();
        return;
      }

      let timer;
      Promise.race([
        Promise.allSettled(animations.map(animation => animation.finished)),
        new Promise(resolve => { timer = setTimeout(resolve, 400); })
      ]).then(() => {
        clearTimeout(timer);
        finishCollapse();
      });
    }

    return {
      isCollapsed: () => collapsed,
      setCollapsed(next, options) {
        collapsed = Boolean(next);
        apply(options);
      },
      toggle() {
        collapsed = !collapsed;
        apply();
      },
      apply
    };
  }

  let lastFearEnabled = isFearEnabled();
  let lastKDEnabled = isKDEnabled();
  const sentimentCollapse = createChartCollapse({
    collapseId: 'sentiment-chart-collapse',
    wrapId: 'chart-wrap',
    toggleId: 'sentiment-chart-toggle',
    labelId: 'sentiment-chart-toggle-label',
    tooltipId: 'tooltip',
    initialCollapsed: !lastFearEnabled,
    onExpand: () => {
      if (rows.length && windowRange) draw();
      appEvents.dispatchEvent(new Event(events.chartVisibility));
    },
    onCollapse: () => {
      plot = null;
      appEvents.dispatchEvent(new Event(events.chartVisibility));
    }
  });
  const kdCollapse = createChartCollapse({
    collapseId: 'kd-chart-collapse',
    wrapId: 'kd-wrap',
    toggleId: 'kd-chart-toggle',
    labelId: 'kd-chart-toggle-label',
    tooltipId: 'kd-tooltip',
    initialCollapsed: !lastKDEnabled,
    onExpand: () => { drawKDChart(); },
    onCollapse: () => { setKDHover(null); }
  });

  function draw() {
    if ($('chart-wrap').hidden) {
      plot = null;
      return;
    }
    plot = drawSentiment($('chart'), {
      visible,
      windowRange,
      hover,
      crossDate,
      crossY,
      threshold: signalSettings().fearThreshold
    });
  }

  function mini() {
    for (const [canvasID, timelineID] of [['mini', 'timeline'], ['backtest-mini', 'backtest-timeline']]) {
      const canvas = $(canvasID);
      drawOverview(canvas, rows, bounds());
      if (!windowRange || !calendar.length) continue;
      const state = navigatorState({
        start: Date.parse(windowRange.start),
        end: Date.parse(windowRange.end)
      }, bounds(), canvas.clientWidth);
      const timeline = $(timelineID);
      timeline.min = state.min;
      timeline.max = state.max;
      timeline.value = state.value;
      timeline.style.setProperty('--window-width', state.thumbWidth + 'px');
      timeline.setAttribute('aria-valuetext', windowRange.start + (isEn() ? ' to ' : ' 至 ') + windowRange.end);
    }
  }

  function render() {
    if (!calendar.length) return;
    const end = iso(Number($('timeline').value));
    const selected = customWindow
      ? calendar.filter(r => r.date >= iso(customWindow.start) && r.date <= iso(customWindow.end))
      : $('range').value === 'sentiment'
        ? (rows.length ? calendar.filter(r => r.date >= rows[0].date && r.date <= end) : selectRange(calendar, 'all', end))
        : selectRange(calendar, $('range').value, end);

    windowRange = {
      start: customWindow ? iso(customWindow.start) : selected[0]?.date || end,
      end: customWindow ? iso(customWindow.end) : selected.at(-1)?.date || end,
      frequency: $('frequency').value
    };
    windowRange.calendar = selected.map(row => row.date);
    const raw = rows.filter(row => row.date >= windowRange.start && row.date <= windowRange.end);

    visible = aggregate(raw, $('frequency').value);
    hover = -1;
    crossDate = null;
    crossY = null;
    $('tooltip').hidden = true;

    const last = visible.at(-1);
    if (last) {
      $('score').textContent = Math.round(last.score);
      $('score').title = last.score.toFixed(2);
      $('rating').textContent = sentimentLabel(last.score);
    } else {
      $('score').textContent = '—';
      $('score').title = '';
      $('rating').textContent = isEn()
        ? (rows.length ? 'No F&G records in range' : 'F&G Index unavailable')
        : (rows.length ? '当前区间无指数记录' : '情绪指数暂不可用');
    }

    $('date-range').textContent = windowRange.start + ' – ' + windowRange.end;
    $('sample-note').textContent = isEn()
      ? ($('frequency').value === 'daily'
          ? 'Daily data · Weekends and missing dates are not filled'
          : $('frequency').value === 'weekly'
            ? 'Weekly · Last record per week, not averaged'
            : 'Monthly · Last record per month, not averaged')
      : ($('frequency').value === 'daily'
          ? '日线数据 · 周末及缺失日期不补值'
          : $('frequency').value === 'weekly'
            ? '周线 · 取每周末次记录，非平均值'
            : '月线 · 取每月末次记录，非平均值');
    $('observations').textContent = isEn()
      ? `${visible.length.toLocaleString('en-US')} records`
      : visible.length.toLocaleString() + ' 条记录';

    if ($('data-table').closest('details').open) renderDataTable();
    draw();
    mini();
    renderMarket(windowRange);
  }

  function renderDataTable() {
    $('data-table').replaceChildren(
      ...visible
        .slice()
        .reverse()
        .map(r => {
          const tr = document.createElement('tr');
          for (const value of [r.date, r.score.toFixed(2), sentimentLabel(r.score), sourceLabel(r.source)]) {
            const td = document.createElement('td');
            td.textContent = value;
            tr.append(td);
          }
          return tr;
        })
    );
  }

  $('data-table').closest('details').addEventListener('toggle', () => {
    if ($('data-table').closest('details').open) renderDataTable();
  });

  let sentimentRequestID = 0;

  async function load() {
    const id = ++sentimentRequestID;
    const nextRows = await loadSentimentRows();
    if (id !== sentimentRequestID) return;
    rows = nextRows;
    syncCalendar();
    setSignalSentiment(rows);
    render();
    await loadHealth();
  }

  $('range').addEventListener('change', () => {
    if ($('range').value === 'custom') return;
    lastPreset = $('range').value;
    if (lastPreset === 'sentiment' && calendar.length) $('timeline').value = bounds().end;
    customWindow = null;
    render();
  });

  $('frequency').addEventListener('change', render);

  function applyLayout() {
    const expanded = $('layout').value === 'expanded';
    $('chart-wrap').classList.toggle('expanded', expanded);
    $('price-wrap').classList.toggle('expanded', expanded);
    $('kd-wrap')?.classList.toggle('expanded', expanded);
    draw();
    drawPrice();
    drawKDChart();
  }

  $('layout').addEventListener('change', applyLayout);
  applyLayout();
  sentimentCollapse.apply({ animate: false });
  kdCollapse.apply({ animate: false });
  $('sentiment-chart-toggle').addEventListener('click', () => sentimentCollapse.toggle());
  $('kd-chart-toggle')?.addEventListener('click', () => kdCollapse.toggle());

  $('latest').addEventListener('click', () => {
    if (!calendar.length) return;
    if (customWindow) {
      const span = customWindow.end - customWindow.start;
      customWindow = constrainWindow({ start: bounds().end - span, end: bounds().end }, bounds());
    }
    $('timeline').value = bounds().end;
    render();
  });

  for (const id of ['timeline', 'backtest-timeline']) {
    $(id).addEventListener('input', event => {
      if (!windowRange || !calendar.length) return;
      const end = Number(event.currentTarget.value);
      const span = Date.parse(windowRange.end) - Date.parse(windowRange.start);
      applyWindow({ start: end - span, end });
    });
  }

  function showSentimentHover(date, pointer = null) {
    if (sentimentCollapse.isCollapsed() || $('chart-wrap').hidden) {
      $('tooltip').hidden = true;
      return;
    }
    crossDate = date;
    hover = date && windowRange
      ? visible.findIndex(row => periodKey(row.date, windowRange.frequency) === periodKey(date, windowRange.frequency))
      : -1;
    const row = visible[hover];
    crossY = pointer?.y ?? (row && plot ? plot.y(row.score) : null);
    const tip = $('tooltip');
    if (!date || !windowRange) {
      tip.hidden = true;
      draw();
      return;
    }
    tooltipContent(tip, {
      title: row?.date || date,
      rows: row ? [
        [isEn() ? 'F&G Score' : '情绪指数', row.score.toFixed(2)],
        [isEn() ? 'Sentiment' : '市场情绪', sentimentLabel(row.score)],
        [isEn() ? 'Source' : '来源', sourceLabel(row.source)]
      ] : [[isEn() ? 'F&G Score' : '情绪指数', isEn() ? 'No F&G record for this date' : '该日期无指数记录']]
    });
    positionTooltip(tip, pointer?.x ?? plot?.x(date) ?? $('chart').clientWidth / 2,
      crossY ?? 60, $('chart').clientWidth);
    draw();
  }

  $('chart').addEventListener('pointermove', e => {
    if (!plot || !visible.length) return;
    const rect = $('chart').getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < plot.left || mx > plot.w - plot.right || my < plot.top || my > plot.h - plot.bottom) {
      hideHover();
      return;
    }
    const date = plot.scale.dateAt(mx);
    showSentimentHover(date, { x: mx, y: my });
    setMarketHover(date);
    setKDHover(date);
  });

  function hideHover() {
    showSentimentHover(null);
    setMarketHover(null);
    setKDHover(null);
  }

  $('chart').addEventListener('pointerleave', hideHover);

  const appUpdates = createAppUpdateWatcher();
  const deploymentReady = deploymentInfo ? Promise.resolve(deploymentInfo) : getDeploymentInfo();
  let loadedHealthKey = null;
  let lastResumeCheck = 0;
  let resumeChecking = false;
  let initialLoadSettled = false;
  const healthKey = health => (health ? JSON.stringify([health.checkedAt, health.expectedDate]) : null);

  async function loadHealth() {
    try {
      const health = await loadSourceHealth();
      loadedHealthKey = healthKey(health);
      if (health) lastResumeCheck = Date.now();
      $('status').textContent = healthSummary(health, Date.now(), { locale: getLocale() });
      return health;
    } catch {
      $('status').textContent = isEn() ? t('refresh.healthLoadFailed') : '无法检查数据更新状态，请核对各图的数据日期。';
      return null;
    }
  }

  deploymentReady.then(info => {
    const mode = info.mode;
    const button = $('refresh');
    button.disabled = mode !== 'local';
    button.title = isEn()
      ? (mode === 'local' ? t('refresh.buttonLabel') : t('refresh.localOnly'))
      : (mode === 'local' ? '更新数据' : '仅本地部署可更新数据');
    $('refresh-hint').title = button.title;
    $('refresh-hint').tabIndex = mode === 'local' ? -1 : 0;
    void appUpdates.checkForUpdate(info);
  });

  $('refresh').addEventListener('click', async () => {
    const button = $('refresh');
    const { mode } = await deploymentReady;
    if (mode !== 'local' || button.disabled) return;
    button.disabled = true;
    button.querySelector('span').textContent = isEn() ? t('refresh.checking') : '检查中…';
    try {
      $('status').textContent = isEn() ? t('refresh.syncing') : '正在同步情绪指数与 ETF 行情…';
      let refreshError = null;
      let refreshResult = null;
      try {
        try {
          refreshResult = await requestSourceRefresh();
        } catch (error) {
          refreshError = error;
        }
        try {
          await load();
        } catch (error) {
          // Do not combine newly read market data with an unverified old index.
          setSignalSentiment([]);
          refreshError ||= error;
        }
      } finally {
        // A failed refresh can still have written some snapshots.
        await invalidateMarket();
      }
      if (refreshError) throw refreshError;
      const health = await loadHealth();
      if (refreshResult?.errors?.length && !health?.funds && !isEn()) {
        $('status').textContent += '\n' + refreshResult.errors.join('；');
      }
    } catch (error) {
      $('status').textContent = error.message || (isEn() ? t('refresh.failedKeepLocal') : '检查失败，已保留本地数据。');
    } finally {
      button.disabled = false;
      button.querySelector('span').textContent = isEn() ? t('refresh.buttonLabel') : '更新数据';
    }
  });

  $('download').addEventListener('click', () => {
    if (!visible.length) return;
    const csv = formatCSV([
      ['Date', 'Fear Greed', 'Rating', 'Source'],
      ...visible.map(r => [r.date, r.score, r.label || rating(r.score), r.source])
    ]);
    downloadCSV('fear-greed-' + visible[0].date + '-' + visible.at(-1).date + '.csv', csv);
  });

  const resizeObserver = new ResizeObserver(() => {
    if (calendar.length) {
      draw();
      mini();
    }
  });
  resizeObserver.observe($('chart-wrap'));
  resizeObserver.observe($('mini'));

  appEvents.addEventListener(events.marketHover, event => {
    showSentimentHover(event.detail);
    if (kdCollapse.isCollapsed() || $('kd-wrap').hidden) {
      if ($('kd-tooltip')) $('kd-tooltip').hidden = true;
    } else {
      setKDHover(event.detail);
    }
  });

  appEvents.addEventListener(events.kdHover, event => {
    showSentimentHover(event.detail);
    setMarketHover(event.detail);
  });

  function applyWindow(view) {
    customWindow = constrainWindow(view, bounds());
    $('range').value = 'custom';
    render();
  }

  function resetWindow() {
    if (!calendar.length) return;
    customWindow = null;
    $('range').value = lastPreset;
    $('timeline').value = bounds().end;
    render();
  }

  for (const id of ['price-chart', 'kd-plot', 'chart']) {
    attachChartNavigation($(id), {
      getWindow: () =>
        calendar.length && windowRange
          ? customWindow || { start: Date.parse(windowRange.start), end: Date.parse(windowRange.end) }
          : null,
      getBounds: bounds,
      onChange: applyWindow,
      onReset: resetWindow
    });
  }

  appEvents.addEventListener(events.marketCalendar, event => {
    marketCalendar = [...new Set(event.detail)].sort();
    syncCalendar();
    if (calendar.length) render();
  });

  appEvents.addEventListener(events.strategySettings, () => {
    const fearActive = isFearEnabled();
    if (fearActive !== lastFearEnabled) {
      lastFearEnabled = fearActive;
      sentimentCollapse.setCollapsed(!fearActive);
    } else if (rows.length) {
      draw();
    }
    const kdActive = isKDEnabled();
    if (kdActive !== lastKDEnabled) {
      lastKDEnabled = kdActive;
      kdCollapse.setCollapsed(!kdActive);
    }
  });

  appEvents.addEventListener(events.symbolSettings, () => {
    const fearActive = isFearEnabled();
    lastFearEnabled = fearActive;
    sentimentCollapse.setCollapsed(!fearActive);
  });

  appEvents.addEventListener(events.sourceHealth, loadHealth);

  // Standalone PWAs keep the page alive across backgrounding; refresh snapshots on resume when status advances.
  document.addEventListener?.('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || resumeChecking || !initialLoadSettled) return;
    if (globalThis.navigator?.onLine === false || Date.now() - lastResumeCheck < 60000) return;
    resumeChecking = true;
    lastResumeCheck = Date.now();
    const expectedID = sentimentRequestID;
    try {
      const [health] = await Promise.all([
        loadSourceHealth(),
        appUpdates.checkForUpdate()
      ]);
      if (expectedID !== sentimentRequestID) return;
      const nextKey = healthKey(health);
      const healthChanged = Boolean(nextKey && nextKey !== loadedHealthKey);
      const needsSentimentRetry = !rows.length;
      const needsMarketRetry = !hasLoadedMarket();
      if (!healthChanged && !needsSentimentRetry && !needsMarketRetry) return;

      let nextRows = null;
      if (healthChanged || needsSentimentRetry) {
        nextRows = await loadSentimentRows();
        if (expectedID !== sentimentRequestID) return;
      }

      let committed = false;
      const refreshed = await invalidateMarket({
        preserveOnError: true,
        onCommit(dates) {
          if (expectedID !== sentimentRequestID) return true;
          sentimentRequestID++;
          committed = true;
          if (nextRows) {
            rows = nextRows;
            setSignalSentiment(rows, { notify: false });
          }
          marketCalendar = [...new Set(dates)].sort();
          syncCalendar();
          if (calendar.length) {
            render();
            return true;
          }
          return false;
        }
      });
      if (!refreshed || !committed) return;
      if (nextKey) loadedHealthKey = nextKey;
      if (health) $('status').textContent = healthSummary(health, Date.now(), { locale: getLocale() });
    } catch {
      // Keep existing rendered snapshots when offline or refresh fails on resume.
    } finally {
      resumeChecking = false;
    }
  });

  const redrawChartsForFonts = () => {
    if (calendar.length && windowRange) draw();
    if (hasLoadedMarket() && windowRange) drawPrice(crossDate);
    invalidateKDChart();
    drawKDChart();
  };
  document?.fonts?.ready?.then?.(redrawChartsForFonts)?.catch?.(() => {});
  document?.fonts?.addEventListener?.('loadingdone', redrawChartsForFonts);

  loadMarket();
  load().catch(error => {
    $('status').textContent = isEn()
      ? `${error.message}. Check local data files and refresh.`
      : error.message + '。请检查本地数据文件后刷新页面。';
  }).finally(() => {
    initialLoadSettled = true;
    if (!lastResumeCheck) lastResumeCheck = Date.now();
  });
}
