import { applyStaticI18n, isEn, t } from '../i18n/index.mjs';

const titlesZh = {
  'monthly_dca_logic.svg': '月跌幅金字塔 · 定投逻辑',
  'fear_dca_logic.svg': '恐慌买入 · 加投逻辑',
  'monthly_dca_logic_en.svg': '月跌幅金字塔 · 定投逻辑',
  'fear_dca_logic_en.svg': '恐慌买入 · 加投逻辑'
};
const titlesEn = {
  'monthly_dca_logic.svg': t('diagram.monthlyTitle'),
  'fear_dca_logic.svg': t('diagram.fearTitle'),
  'monthly_dca_logic_en.svg': t('diagram.monthlyTitle'),
  'fear_dca_logic_en.svg': t('diagram.fearTitle')
};

export function initDiagramViewer() {
  applyStaticI18n();
  const image = new URLSearchParams(window.location.search).get('image');
  const titles = isEn() ? titlesEn : titlesZh;
  if (Object.hasOwn(titles, image)) {
    const diagram = document.getElementById('diagram');
    document.title = diagram.alt = titles[image];
    const resolvedImage = isEn() && !image.endsWith('_en.svg')
      ? image.replace('.svg', '_en.svg')
      : image;
    diagram.src = './diagrams/' + resolvedImage;
    diagram.hidden = false;
  } else if (isEn()) {
    document.title = t('diagram.defaultTitle');
    const diagram = document.getElementById('diagram');
    if (diagram) diagram.alt = t('diagram.defaultAlt');
  }
}
