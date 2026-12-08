import { getKDOptions } from '../features/strategy/kd.mjs';
import { signalSettings } from '../features/strategy/overlay.mjs';
import { kdMultiple } from '../domain/kd-strategy.mjs';
import { appEvents, events } from '../services/events.mjs';
import { bindDialogExitFallback, enableDialogLightDismiss } from './dialog-utils.mjs';
import { tableRow } from './format.mjs';
import { bi, isEn, localizeUrl } from '../i18n/index.mjs';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format;

export function renderKDExplanation() {
  const $ = id => document.getElementById(id), o = getKDOptions(), { baseAmount: base } = signalSettings();
  const fmt = n => n.toLocaleString('en-US', { maximumFractionDigits: 10 });
  $('strategy-kd-parameters').textContent = bi(
    `当前设置：月K ${o.monthWeight}% · 季度K ${o.quarterWeight}% · Period ${o.period} · Signal ${o.signal} · 分档系数 ${o.tierFactor} · N = ${money(base)}`,
    `Current settings: Monthly K ${o.monthWeight}% · Quarterly K ${o.quarterWeight}% · Period ${o.period} · Signal ${o.signal} · Tier Factor ${o.tierFactor} · N = ${money(base)}`
  );
  $('strategy-kd-calendar').textContent = bi(
    `分别回看 ${o.period} 个日历月与 ${o.period} 个日历季度，计算窗口内包含的实际周K线根数；再按 ${o.signal} 个月／${o.signal} 个季度包含的实际周K线根数平滑K。`,
    `Looks back ${o.period} calendar months and ${o.period} calendar quarters using completed weekly bars inside each window, then smooths K over ${o.signal} months / ${o.signal} quarters of actual weekly bars.`
  );
  $('strategy-kd-weighted').textContent = bi(`加权K = 月K × ${o.monthWeight}% + 季度K × ${o.quarterWeight}%`, `Weighted K = Monthly K × ${o.monthWeight}% + Quarterly K × ${o.quarterWeight}%`);
  $('strategy-kd-tiers').replaceChildren(...Array.from({ length: 10 }, (_, level) => {
    const lower = 90 - 10 * level, upper = 100 - 10 * level, mult = kdMultiple(lower, o.tierFactor);
    return tableRow([`${lower} ≤ K ${level === 0 ? '≤' : '<'} ${upper}`, level, `${fmt(mult)}N`, money(base * mult)]);
  }));
  const weighted = (40 * o.monthWeight + 60 * o.quarterWeight) / 100, mult = kdMultiple(weighted, o.tierFactor), highest = kdMultiple(0, o.tierFactor);
  $('strategy-kd-example').textContent = bi(
    `假设月K=40、季度K=60，则加权K=${fmt(weighted)}，本次买入 ${fmt(mult)}N，即 ${money(base * mult)}。同一次普通定投买入 1N。`,
    `Suppose Monthly K = 40 and Quarterly K = 60. Weighted K = ${fmt(weighted)}, so the buy size is ${fmt(mult)}N (${money(base * mult)}), compared to 1N in Regular DCA.`
  );
  $('strategy-kd-funding').textContent = bi(
    `当前系数 ${o.tierFactor}，最低 K 档单笔买入 ${fmt(highest)}N（${money(base * highest)}）。同月有多笔顺延计划时，分别计入每笔买入金额。`,
    `At factor ${o.tierFactor}, the lowest K tier buys ${fmt(highest)}N (${money(base * highest)}). If two rolled-over monthly plans execute in the same calendar month, each order counts separately.`
  );
}

export function initStrategyDialog() {
  const $ = id => document.getElementById(id), strategyDialog = $('strategy-dialog');
  const tabs = ['kd', 'pyramid', 'fear'].map(name => ({ name, tab: $('strategy-tab-' + name), panel: $('strategy-' + name + '-panel') }));
  let activeIndex = 0;

  function renderActive() {
    const { name } = tabs[activeIndex];
    if (name === 'kd') { renderKDExplanation(); return; }
    const { buyDay, baseAmount, fearThreshold, fearBuyCount, fearEnabled } = signalSettings(), base = ` · N = ${money(baseAmount)}`;
    if (name === 'pyramid') {
      $('strategy-pyramid-parameters').textContent = bi(`当前设置：每月 ${buyDay} 日${base}`, `Current settings: Day ${buyDay} monthly${base}`);
    } else {
      const amount = fearEnabled ? fearBuyCount + 'N' : bi('0 倍（已停用）', '0× (disabled)');
      $('strategy-fear-parameters').textContent = bi(`当前设置：阈值 ${fearThreshold} · 加投 ${amount}${base}`, `Current settings: Threshold ${fearThreshold} · Extra buy ${amount}${base}`);
    }
  }

  function selectTab(index) {
    activeIndex = index;
    tabs.forEach(({ tab, panel }, i) => {
      const sel = i === index;
      tab.setAttribute('aria-selected', String(sel)); tab.setAttribute('tabindex', sel ? '0' : '-1'); panel.hidden = !sel;
    });
    renderActive(); tabs[index].panel.scrollTop = 0;
  }

  tabs.forEach(({ tab }, index) => {
    tab.addEventListener('click', () => selectTab(index));
    tab.addEventListener('keydown', e => {
      const map = { ArrowLeft: (index - 1 + tabs.length) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 };
      if (!Object.hasOwn(map, e.key)) return;
      e.preventDefault(); selectTab(map[e.key]); tabs[map[e.key]].tab.focus();
    });
  });
  selectTab(activeIndex);
  appEvents.addEventListener(events.strategySettings, () => { if ($('strategy-dialog') === strategyDialog && strategyDialog.open) renderActive(); });
  const open = () => { renderActive(); strategyDialog.showModal(); tabs[activeIndex].panel.scrollTop = 0; };
  $('strategy-help').addEventListener('click', open);
  bindDialogExitFallback(strategyDialog); enableDialogLightDismiss(strategyDialog);

  strategyDialog.querySelectorAll('.strategy-diagram-original').forEach(btn => {
    btn.addEventListener('click', () => {
      const viewer = new URL('../../diagram.html', import.meta.url);
      viewer.searchParams.set('image', isEn() ? btn.dataset.image.replace('.svg', '_en.svg') : btn.dataset.image);
      window.open(localizeUrl(viewer.href), '_blank', 'noopener,noreferrer');
    });
  });
  return open;
}
