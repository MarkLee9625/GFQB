import { describe, it, expect } from 'vitest';
import { getClientMediaMethodsCode } from './media';

describe('getClientMediaMethodsCode（v2 骨架）', () => {
  it('约束：无反引号与 ${}', () => {
    const code = getClientMediaMethodsCode();
    expect(code).not.toContain('`');
    expect(code).not.toContain('${');
  });

  it('增量观察：单篇刷新后新占位需重新 observe（无观察器时直接加载）', () => {
    const code = getClientMediaMethodsCode();
    expect(code).toContain('observeNewPlaceholders: function');
    expect(code).toContain('.media-lazy-placeholder');
    expect(code).toContain('this.mediaObserver.observe');
  });
});
