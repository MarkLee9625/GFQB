import { describe, it, expect } from 'vitest';
import { getClientRenderMethodsCode } from './render';

describe('getClientRenderMethodsCode（v2 骨架）', () => {
  it('约束：无反引号与 ${}', () => {
    const code = getClientRenderMethodsCode();
    expect(code).not.toContain('`');
    expect(code).not.toContain('${');
  });

  it('检索口径与 React 版一致：外壳字段恒可搜 + 正文搜已解码缓存', () => {
    const code = getClientRenderMethodsCode();
    // 外壳三字段小写 includes
    expect(code).toContain("(item.title || '').toLowerCase()");
    expect(code).toContain("(item.abstract || '').toLowerCase()");
    expect(code).toContain("item.tags.join(' ').toLowerCase()");
    // 正文正则兜底
    expect(code).toContain('searchRegex.test(item.content');
    // PDF 角标（hasPdf 外壳生效）
    expect(code).toContain('item.hasPdf');
  });

  it('占位 + 单篇刷新：未就绪不渲染空文，失败可单篇重试', () => {
    const code = getClientRenderMethodsCode();
    expect(code).toContain('renderPlaceholder: function');
    expect(code).toContain('正文加载中');
    expect(code).toContain('正文加载失败');
    expect(code).toContain('retryOne(index)');
    expect(code).toContain('refreshOne: function');
    expect(code).toContain('decorateMediaPlaceholders: function');
  });
});
