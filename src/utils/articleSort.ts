import type { Article } from '../types';
import { isSpecialCategory } from '../constants';

/** 应用自产的卷首语标题（用于识别、去重与定位） */
export const FOREWORD_TITLE = '本期导读 / 卷首语';

/**
 * 按优先级排序文章：
 * 封面（category='封面'）在最前，封底（category='封底'）在最后，
 * 其余文章按 order 字段升序排列。
 */
export function sortArticlesByPriority(articles: Article[]): Article[] {
  return [...articles].sort((a, b) => {
    if (a.category === '封面') return -1;
    if (b.category === '封面') return 1;
    if (a.category === '封底') return 1;
    if (b.category === '封底') return -1;
    return (Number(a.order) || 0) - (Number(b.order) || 0);
  });
}

/**
 * 计算卷首语应得的 order：严格小于所有正文/论文的 order。
 * 封面、封底由 sortArticlesByPriority 固定排在最前、最后，
 * 因此卷首语会紧跟封面，排在所有正文之前。
 */
export function getForewordOrder(articles: Article[]): number {
  let minOther = Number.POSITIVE_INFINITY;
  for (const a of articles) {
    if (isSpecialCategory(a.category) || a.title === FOREWORD_TITLE) continue;
    const order = Number(a.order) || 0;
    if (order < minOther) minOther = order;
  }
  return Number.isFinite(minOther) ? minOther - 1 : 1;
}
