import { rating, SOURCE_CNN, SOURCE_HISTORY, SOURCE_FALLBACK } from '../domain/sentiment.mjs';
import { isEn } from '../i18n/index.mjs';

const sentimentNames = {
  'Extreme Fear': '极度恐慌',
  Fear: '恐慌',
  Neutral: '中性',
  Greed: '贪婪',
  'Extreme Greed': '极度贪婪'
};
const sourceNamesZh = {
  [SOURCE_CNN]: 'CNN 官方接口',
  [SOURCE_HISTORY]: '历史存档',
  [SOURCE_FALLBACK]: '第三方备用存档'
};
const sourceNamesEn = {
  [SOURCE_CNN]: 'CNN Official API',
  [SOURCE_HISTORY]: 'Historical archive',
  [SOURCE_FALLBACK]: 'Fallback archive'
};
export const sentimentLabel = score => {
  const key = rating(score);
  return isEn() ? key : sentimentNames[key];
};
export const sourceLabel = source => (isEn() ? sourceNamesEn : sourceNamesZh)[source] || source;

