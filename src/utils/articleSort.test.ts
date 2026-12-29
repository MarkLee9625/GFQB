import { describe, it, expect } from 'vitest';
import { sortArticlesByPriority, getForewordOrder, FOREWORD_TITLE } from './articleSort';
import type { Article } from '../types';

function make(overrides: Partial<Article>): Article {
    return {
        id: 1,
        title: '文章',
        category: '工法',
        content: '',
        order: 1000,
        ...overrides,
    } as Article;
}

describe('sortArticlesByPriority', () => {
    it('封面始终第一、封底始终最后，其余按 order 升序', () => {
        const list = [
            make({ id: 1, title: '封底', category: '封底', order: 99999 }),
            make({ id: 2, title: '正文B', order: 102000 }),
            make({ id: 3, title: '封面', category: '封面', order: 0 }),
            make({ id: 4, title: '正文A', order: 100999 }),
        ];
        expect(sortArticlesByPriority(list).map(a => a.title)).toEqual(['封面', '正文A', '正文B', '封底']);
    });
});

describe('getForewordOrder', () => {
    it('取所有正文/论文最小 order 减一，保证紧跟在封面之后', () => {
        const list = [
            make({ id: 1, title: '封面', category: '封面', order: 0 }),
            make({ id: 2, title: '正文A', order: 100999 }),
            make({ id: 3, title: '正文B', order: 102999 }),
            make({ id: 4, title: '封底', category: '封底', order: 99999 }),
        ];
        const order = getForewordOrder(list);
        expect(order).toBe(100998);

        const withForeword = sortArticlesByPriority([
            ...list,
            make({ id: 5, title: FOREWORD_TITLE, category: '特别报道', order }),
        ]);
        expect(withForeword[0].category).toBe('封面');
        expect(withForeword[1].title).toBe(FOREWORD_TITLE);
        expect(withForeword[withForeword.length - 1].category).toBe('封底');
    });

    it('再次计算时跳过已有的卷首语本身', () => {
        const list = [
            make({ id: 1, title: '封面', category: '封面', order: 0 }),
            make({ id: 2, title: FOREWORD_TITLE, category: '特别报道', order: 1000 }),
            make({ id: 3, title: '正文A', order: 2000 }),
        ];
        expect(getForewordOrder(list)).toBe(1999);
    });

    it('除封面封底外没有其他文章时返回 1', () => {
        const list = [
            make({ id: 1, title: '封面', category: '封面', order: 0 }),
            make({ id: 2, title: '封底', category: '封底', order: 99999 }),
        ];
        expect(getForewordOrder(list)).toBe(1);
    });
});
