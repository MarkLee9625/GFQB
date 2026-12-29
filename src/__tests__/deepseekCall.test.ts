import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { callDeepSeekAPI } from '../../services/ai/client';

interface MockChoice {
    content?: string | null;
    reasoning_content?: string;
    finish_reason?: string;
}

/** 构造 DeepSeek chat/completions 响应；按顺序返回不同 choice */
function mockFetchByChoices(choices: MockChoice[]) {
    let index = 0;
    return vi.fn(async (_url: string, _init?: RequestInit) => ({
        ok: true,
        status: 200,
        json: async () => ({
            choices: [{
                message: {
                    role: 'assistant',
                    content: choices[Math.min(index, choices.length - 1)].content ?? null,
                    reasoning_content: choices[Math.min(index, choices.length - 1)].reasoning_content,
                },
                finish_reason: choices[Math.min(index++, choices.length - 1)].finish_reason ?? 'stop',
            }],
            usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        }),
    }));
}

describe('callDeepSeekAPI：思考内容与正文的边界', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('content 为空时绝不把 reasoning_content 当正文返回', async () => {
        const fetchMock = mockFetchByChoices([
            { content: '', reasoning_content: '我们需要写本期卷首语，600-800字正文……（思考草稿）', finish_reason: 'length' },
        ]);
        vi.stubGlobal('fetch', fetchMock);

        await expect(callDeepSeekAPI({
            messages: [{ role: 'user', content: '写卷首语' }],
            retries: 1,
        })).rejects.toThrow(/内容为空/);

        // 首次请求不传 max_tokens（思考与正文共享输出预算，交给 API 默认上限）
        const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
        expect(firstBody.max_tokens).toBeUndefined();
    });

    it('content 与 reasoning_content 同时存在时只返回 content', async () => {
        vi.stubGlobal('fetch', mockFetchByChoices([
            { content: '<p>成稿正文</p>', reasoning_content: '草稿推理', finish_reason: 'stop' },
        ]));

        const result = await callDeepSeekAPI({
            messages: [{ role: 'user', content: '写卷首语' }],
            retries: 1,
        });
        expect(result).toBe('<p>成稿正文</p>');
    });

    it('输出被长度截断（finish_reason=length）时不返回半截内容，重试提高预算后取完整正文', async () => {
        const fetchMock = mockFetchByChoices([
            { content: '<p>半截', reasoning_content: '思考', finish_reason: 'length' },
            { content: '<p>完整成稿</p>', finish_reason: 'stop' },
        ]);
        vi.stubGlobal('fetch', fetchMock);

        const result = await callDeepSeekAPI({
            messages: [{ role: 'user', content: '写卷首语' }],
            max_tokens: 8192,
            retries: 2,
        });
        expect(result).toBe('<p>完整成稿</p>');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
        const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
        expect(firstBody.max_tokens).toBe(8192);
        expect(secondBody.max_tokens).toBeGreaterThan(8192);
    });

    it('content 为空且重试后成功时，返回第二次请求的正文', async () => {
        const fetchMock = mockFetchByChoices([
            { content: '', reasoning_content: '第一轮思考耗尽', finish_reason: 'length' },
            { content: '<p>第二轮成稿</p>', finish_reason: 'stop' },
        ]);
        vi.stubGlobal('fetch', fetchMock);

        const result = await callDeepSeekAPI({
            messages: [{ role: 'user', content: '写卷首语' }],
            retries: 2,
        });
        expect(result).toBe('<p>第二轮成稿</p>');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
