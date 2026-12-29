import { describe, it, expect } from 'vitest';
import { getClientScript } from './clientScript';

describe('getClientScript（v2 骨架组装）', () => {
  it('约束：无反引号与 ${}', () => {
    const code = getClientScript();
    expect(code).not.toContain('`');
    expect(code).not.toContain('${');
  });

  it('六片段按序齐全：helpers → shellHead → media → render → shellTail → boot', () => {
    const code = getClientScript();
    const order = [
      'function v2ReadStore()',
      'var app = {',
      'base64ToBlobUrl: function',
      'renderList: function',
      'updateV2Status: function',
      'function createV2Loader(',
    ];
    let last = -1;
    for (const marker of order) {
      const idx = code.indexOf(marker);
      expect(idx, `缺失片段标记: ${marker}`).toBeGreaterThan(-1);
      expect(idx, `顺序错乱: ${marker}`).toBeGreaterThan(last);
      last = idx;
    }
  });

  it('整包语法合法（只解析不执行）', () => {
    expect(() => new Function(getClientScript())).not.toThrow();
  });
});
