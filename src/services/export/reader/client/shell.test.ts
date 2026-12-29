import { describe, it, expect } from 'vitest';
import { getClientShellHeadCode, getClientShellTailCode } from './shell';

describe('getClientShellCode（v2 骨架）', () => {
  it('约束：无反引号与 ${}', () => {
    expect(getClientShellHeadCode()).not.toContain('`');
    expect(getClientShellHeadCode()).not.toContain('${');
    expect(getClientShellTailCode()).not.toContain('`');
    expect(getClientShellTailCode()).not.toContain('${');
  });

  it('HEAD：v2 字段 + 外壳检测（长度对齐才进 v2）', () => {
    const head = getClientShellHeadCode();
    expect(head).toContain('isV2: false');
    expect(head).toContain('readyMap');
    expect(head).toContain('failedMap');
    expect(head).toContain('__SWS_V2_SHELLS__');
    expect(head).toContain('updateV2Status');
  });

  it('TAIL：就绪/失败/重试/状态四件套 + 翻页按需解码', () => {
    const tail = getClientShellTailCode();
    expect(tail).toContain('ensureBody: function');
    expect(tail).toContain('onBodyReady: function');
    expect(tail).toContain('onBodyFail: function');
    expect(tail).toContain('onIndexDone: function');
    expect(tail).toContain('retryFailed: function');
    expect(tail).toContain('retryOne: function');
    expect(tail).toContain('updateV2Status: function');
    expect(tail).toContain('v2-status');
    expect(tail).toContain('全文索引加载中');
    expect(tail).toContain('索引失败');
    // 翻页未就绪时触发 ensureBody（与后台索引在途去重）
    expect(tail).toContain('this.ensureBody(index)');
  });
});
