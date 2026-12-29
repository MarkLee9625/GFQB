import { describe, it, expect, vi } from 'vitest';

// 隔离 PDF.js 与媒体库副作用：本测试只覆盖提示词文本与上下文组装格式
vi.mock('../../services/mediaStore', () => ({
    resolveArticlesMediaData: vi.fn(async (articles: unknown[]) => articles),
}));
vi.mock('../../src/services/pdf/index', () => ({
    extractAbstractFromPdf: vi.fn(async () => ({ success: false })),
}));

import { FOREWORD_SYSTEM_PROMPT, buildForewordContext } from '../../services/ai/preface';
import type { ArticleContextInput } from '../../services/ai/client';

describe('卷首语提示词', () => {
    it('使用本刊刊名，不残留旧示例刊名', () => {
        expect(FOREWORD_SYSTEM_PROMPT).toContain('《工法情报》');
        expect(FOREWORD_SYSTEM_PROMPT).not.toContain('海洋工程智能建造');
    });

    it('正文标签限定 p / h2 / strong，要求统筹全部文章、梳理发展脉络', () => {
        expect(FOREWORD_SYSTEM_PROMPT).toContain('只允许使用 <p>、<h2>、<strong>');
        expect(FOREWORD_SYSTEM_PROMPT).not.toContain('<h3>');
        expect(FOREWORD_SYSTEM_PROMPT).toContain('1000-1400 字');
        expect(FOREWORD_SYSTEM_PROMPT).toContain('3-4 条脉络');
        expect(FOREWORD_SYSTEM_PROMPT).toContain('至少点名 1 篇');
        expect(FOREWORD_SYSTEM_PROMPT).toContain('不要按文章顺序');
    });
});

describe('buildForewordContext', () => {
    const make = (title: string, content = '此处为正文内容，用于测试上下文组装。'): ArticleContextInput => ({
        id: Math.floor(Math.random() * 1e6),
        title,
        content,
        abstract: '',
        tags: [],
        pdfData: null,
    });

    it('头部标明本期材料篇数，且每篇带编号', async () => {
        const text = await buildForewordContext([make('文章甲'), make('文章乙')]);
        expect(text).toContain('【本期材料】共 2 篇');
        expect(text).toContain('【文章 1】');
        expect(text).toContain('【文章 2】');
    });

    it('超长正文截断时给出明确提示', async () => {
        const text = await buildForewordContext([make('长文', '船'.repeat(16000))]);
        expect(text).toContain('（正文较长，以下从略）');
        expect(text).not.toContain('船'.repeat(15001));
    });
});
