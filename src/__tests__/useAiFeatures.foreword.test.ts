import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('../../services/aiService', () => ({
    generateForeword: vi.fn(async () => '<p>新成稿</p>'),
    extractGlobalKnowledgeGraph: vi.fn(),
    buildSuperContextForGraph: vi.fn(),
    validateGraphQuality: vi.fn(),
}));
vi.mock('../../src/utils/toast', () => ({
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock('../../src/utils/graphRenderer', () => ({ generateGraphHtml: vi.fn() }));

import { useAiFeatures } from '../../hooks/useAiFeatures';
import type { Article } from '../../src/types';

const article = (overrides: Partial<Article>): Article => ({
    id: 1,
    title: '文章',
    category: '工法',
    content: '<p>正文</p>',
    order: 1000,
    ...overrides,
} as Article);

const cover = article({ id: 1, title: '封面', category: '封面', order: 0, content: '' });
const contentA = article({ id: 2, title: '文章A', order: 100999 });
const contentB = article({ id: 3, title: '文章B', order: 102999 });
const back = article({ id: 4, title: '封底', category: '封底', order: 99999, content: '' });
const oldForeword = article({
    id: 5,
    title: '本期导读 / 卷首语',
    category: '特别报道',
    order: 200000,
    content: '<p>旧稿</p>',
});

function setup(articles: Article[]) {
    const createArticle = vi.fn(async (data: Partial<Article>, options?: { order?: number }) => {
        return article({ id: 99, ...data, order: options?.order ?? 999999 });
    });
    const updateArticle = vi.fn();
    const setCurrentId = vi.fn();
    const setImportProgress = vi.fn();

    const { result } = renderHook(() => useAiFeatures({
        articles,
        createArticle,
        updateArticle,
        setCurrentId,
        setImportProgress,
        importProgress: null,
    }));

    return { result, createArticle, updateArticle, setCurrentId, setImportProgress };
}

describe('handleGenerateForeword 的落位与去重', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('没有旧导读时：新建导读并指定 order 紧跟封面', async () => {
        const { result, createArticle, updateArticle } = setup([cover, contentA, contentB, back]);

        await act(async () => {
            await result.current.handleGenerateForeword();
        });

        expect(updateArticle).not.toHaveBeenCalled();
        expect(createArticle).toHaveBeenCalledTimes(1);
        const [payload, options] = createArticle.mock.calls[0];
        expect(payload.title).toBe('本期导读 / 卷首语');
        expect(payload.content).toBe('<p>新成稿</p>');
        expect(options).toEqual({ order: 100998 });
    });

    it('已有旧导读时：覆盖旧稿并把 order 校正到封面之后，不新建第二篇', async () => {
        const { result, createArticle, updateArticle, setCurrentId } = setup([cover, contentA, contentB, back, oldForeword]);

        await act(async () => {
            await result.current.handleGenerateForeword();
        });

        expect(createArticle).not.toHaveBeenCalled();
        expect(updateArticle).toHaveBeenCalledTimes(1);
        const [id, updates, options] = updateArticle.mock.calls[0];
        expect(id).toBe(5);
        expect(updates).toMatchObject({
            title: '本期导读 / 卷首语',
            content: '<p>新成稿</p>',
            order: 100998,
        });
        expect(options).toEqual({ immediate: true });
        expect(setCurrentId).toHaveBeenCalledWith(5);
    });

    it('旧导读不会被当作材料送进导读上下文', async () => {
        const { result } = setup([cover, contentA, back, oldForeword]);
        const { generateForeword } = await import('../../services/aiService');

        await act(async () => {
            await result.current.handleGenerateForeword();
        });

        expect(generateForeword).toHaveBeenCalledTimes(1);
        const input = (generateForeword as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as Article[];
        expect(input.map(a => a.title)).toEqual(['文章A']);
    });
});
