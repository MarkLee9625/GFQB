import { describe, it, expect, vi } from 'vitest';

vi.mock('../../services/mediaStore', () => ({
    resolveArticlesMediaData: vi.fn(async (articles: unknown[]) => articles),
}));
vi.mock('../../src/services/pdf/index', () => ({
    extractAbstractFromPdf: vi.fn(async () => ({ success: false })),
}));
vi.mock('../../services/ai/client', () => ({
    callDeepSeekAPI: vi.fn(async () => '<p>' + '测'.repeat(120) + '</p>'),
    cleanHtmlResponse: (text: string) => text,
    warnIfLengthOff: vi.fn(),
    REASONER_MODEL: 'deepseek-flash',
}));

import { generateForeword } from '../../services/ai/preface';
import { callDeepSeekAPI } from '../../services/ai/client';

describe('generateForeword 思考强度', () => {
    it('卷首语单独使用 reasoningEffort=max', async () => {
        await generateForeword([{
            id: 1,
            title: '文章',
            content: '<p>正文内容</p>',
            abstract: '',
            tags: [],
            pdfData: null,
        }]);

        expect(callDeepSeekAPI).toHaveBeenCalledWith(expect.objectContaining({
            reasoningEffort: 'max',
            model: 'deepseek-flash',
        }));
    });
});
