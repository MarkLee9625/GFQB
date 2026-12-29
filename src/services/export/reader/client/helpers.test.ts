import { describe, it, expect } from 'vitest';
import { getClientHelpersCode } from './helpers';

describe('getClientHelpersCode（v2 骨架）', () => {
  it('约束：无反引号与 ${}', () => {
    const code = getClientHelpersCode();
    expect(code).not.toContain('`');
    expect(code).not.toContain('${');
  });

  it('v2 纯函数：存在性检查 + token 回填（越界/损坏抛错）', () => {
    const code = getClientHelpersCode();
    expect(code).toContain('function v2ReadStore()');
    expect(code).toContain("__SWS_FORMAT__ !== 'v2'");
    // R-perf：回填增加 mediaIds 第三参（尾段非执行数据块按需取）
    expect(code).toContain('function v2RestoreArticle(bodyJson, media, mediaIds)');
    expect(code).toContain('function v2MediaItem(store, i)');
    expect(code).toContain('function v2WaitMedia(maxMs)');
    expect(code).toContain('__SWS_M2_');
    expect(code).toContain('媒体下标越界');
    expect(code).toContain('媒体条目损坏');
  });

  it('语法合法（只解析不执行）', () => {
    expect(() => new Function(getClientHelpersCode())).not.toThrow();
  });
});
