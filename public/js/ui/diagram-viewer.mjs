import { applyStaticI18n, isEn, t } from '../i18n/index.mjs';

const TITLES = {
  'monthly_dca_logic.svg': ['月跌幅金字塔 · 定投逻辑', 'diagram.monthlyTitle'],
  'fear_dca_logic.svg': ['恐慌买入 · 加投逻辑', 'diagram.fearTitle'],
  'monthly_dca_logic_en.svg': ['月跌幅金字塔 · 定投逻辑', 'diagram.monthlyTitle'],
  'fear_dca_logic_en.svg': ['恐慌买入 · 加投逻辑', 'diagram.fearTitle']
};

export function initDiagramViewer() {
  applyStaticI18n();
  const image = new URLSearchParams(window.location.search).get('image');
  const diagram = document.getElementById('diagram');
  if (Object.hasOwn(TITLES, image)) {
    const [zh, enKey] = TITLES[image];
    document.title = diagram.alt = isEn() ? t(enKey) : zh;
    diagram.src = './diagrams/' + (isEn() && !image.endsWith('_en.svg') ? image.replace('.svg', '_en.svg') : image);
    diagram.hidden = false;
  } else if (isEn()) {
    document.title = t('diagram.defaultTitle');
    if (diagram) diagram.alt = t('diagram.defaultAlt');
  }
}
