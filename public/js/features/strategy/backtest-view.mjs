import { chartInsets, createTradingScale, createProfitAxis } from '../../charts/geometry.mjs';
import { formatMoney, formatPercent, formatRatio } from '../../ui/format.mjs';
import { bi, isEn, strategyName } from '../../i18n/index.mjs';

export const STRATEGY_COLORS = Object.freeze(['#607487', '#0d9488', '#2563eb', '#c26e2b', '#a64b77']);

export function renderBacktestTable(tbody, results) {
  if (!tbody) return;
  tbody.replaceChildren(...results.map((s, i) => {
    const tr = document.createElement('tr');
    const values = [
      strategyName(s.id, s.name), formatMoney(s.invested), formatMoney(s.cash - s.cashInterest),
      formatMoney(s.equity), formatMoney(s.profit - s.cashInterest), formatMoney(s.cashInterest),
      formatMoney(s.profit), formatPercent(s.capitalReturn), formatPercent(s.xirr),
      formatPercent(s.maxDrawdown), formatRatio(s.sharpe), formatRatio(s.sortino), formatRatio(s.mar), s.trades
    ];
    values.forEach((value, idx) => {
      const cell = document.createElement(idx === 0 ? 'th' : 'td');
      if (idx === 0) { cell.scope = 'row'; cell.style.setProperty('--strategy-color', STRATEGY_COLORS[i]); }
      cell.textContent = value;
      tr.append(cell);
    });
    return tr;
  }));
}

export function drawBacktestChart(svg, result, {
  seriesMode, logScale, baseAmount, principalLegend, widthFallback = 820, height = 220,
  top = 16, bottomPadding = 34, tickLabelOffset = 8, calendar = null, titlePrefix = '', onAfterSeries = null
}) {
  if (!svg) return;
  svg.replaceChildren();
  if (!result?.results?.length) return;
  svg.dataset.scale = logScale ? 'log' : 'linear';
  svg.dataset.series = seriesMode;
  const showEquity = seriesMode === 'equity', showPrincipal = showEquity && result.mode === 'equal';
  if (principalLegend) principalLegend.hidden = !showPrincipal;

  const add = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    svg.append(node);
    return node;
  };

  const metric = p => (showEquity ? p.equity : p.profit), principalCurve = result.results[0].curve;
  if (!principalCurve?.length) return;
  const all = [...result.results.flatMap(s => s.curve.map(metric)), ...(showPrincipal ? principalCurve.map(p => p.invested) : [])];
  const width = Math.max(320, svg.clientWidth || widthFallback);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const { left, right } = chartInsets(width), bottom = height - bottomPadding, pw = width - left - right;
  const scale = createTradingScale(calendar?.length ? calendar : principalCurve.map(p => p.date), 'daily', left, pw);
  const x = scale.x, axis = createProfitAxis(all, top, bottom, logScale, baseAmount), y = axis.y;

  add('title', {}, showEquity
    ? (showPrincipal ? bi(`${titlePrefix}五种策略的累计资产与投入本金`, `${titlePrefix}Ending equity and invested principal across 5 strategies`)
      : bi(`${titlePrefix}五种策略的累计资产`, `${titlePrefix}Ending equity across 5 strategies`))
    : bi(`${titlePrefix}五种策略的累计盈亏，已扣除累计投入本金`, `${titlePrefix}Cumulative profit & loss across 5 strategies (net of principal)`));

  for (const val of axis.ticks) {
    const py = y(val);
    add('line', { x1: left, x2: width - right, y1: py, y2: py, stroke: '#e5eaf0', 'stroke-dasharray': '3 4' });
    add('text', { x: width - right + 10, y: py + 4, 'text-anchor': 'start', fill: '#607487', 'font-size': 11 },
      val.toLocaleString(isEn() ? 'en-US' : 'zh-CN', { notation: 'compact', maximumFractionDigits: 1 }));
  }

  const toPath = (pts, getVal) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(2)},${y(getVal(p)).toFixed(2)}`).join(' ');
  if (showPrincipal) {
    add('path', { d: toPath(principalCurve, p => p.invested), fill: 'none', stroke: '#94a3b8', 'stroke-width': 1.6, 'stroke-dasharray': '5 4', 'vector-effect': 'non-scaling-stroke' });
  }
  result.results.forEach((s, i) => {
    add('path', { d: toPath(s.curve, metric), fill: 'none', stroke: STRATEGY_COLORS[i], 'stroke-width': 2, 'data-strategy': s.id, 'aria-label': strategyName(s.id, s.name), 'vector-effect': 'non-scaling-stroke' });
    const last = s.curve.at(-1);
    add('circle', { cx: x(last.date), cy: y(metric(last)), r: 3, fill: STRATEGY_COLORS[i] });
  });

  onAfterSeries?.({ add, x, y, width, height, left, right, top, bottom, scale, principalCurve, showEquity });

  for (const tick of scale.ticks(width < 500 ? 3 : 6)) {
    add('text', { x: Math.max(tick.label.length * 4 + 2, tick.x).toFixed(2), y: height - tickLabelOffset, 'text-anchor': 'middle', fill: '#607487', 'font-size': 11 }, tick.label);
  }
}
