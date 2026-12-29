import { describe, it, expect } from 'vitest';
import { getClientBootCode } from './boot';

describe('getClientBootCode（R1-a）', () => {
  it('ES5 约束：无反引号与 ${}', () => {
    const code = getClientBootCode();
    expect(code).not.toContain('`');
    expect(code).not.toContain('${');
  });

  it('none 路径走 TextDecoder 封装（无逐字符 escape 老式解码）', () => {
    const code = getClientBootCode();
    expect(code).toContain('function b64ToUtf8(b64)');
    expect(code).toContain('JSON.parse(b64ToUtf8(window.__SWS_DATA_ARTICLES_B64__))');
    // 仅允许 b64ToUtf8 内部的远古浏览器回退出现 escape
    const hits = code.match(/decodeURIComponent\(escape\(/g) ?? [];
    expect(hits.length).toBe(1);
  });

  it('语法合法（只解析不执行）', () => {
    expect(() => new Function(getClientBootCode())).not.toThrow();
  });
});

describe('getClientBootCode（v2 骨架）', () => {
  it('v2 存在性检查 + 三段齐全才走 v2', () => {
    const code = getClientBootCode();
    expect(code).toContain('v2ReadStore()');
    expect(code).toContain('__SWS_V2_SHELLS__');
    expect(code).toContain('__SWS_V2_LOADER__');
  });

  it('下标/id 错位抛响亮错 + 成功即清空 b64', () => {
    const code = getClientBootCode();
    expect(code).toContain('下标错位');
    expect(code).toContain("store.bodiesB64[idx] = ''");
  });

  it('在途去重 + 大包 Worker 阈值 + 干净完成释放媒体表', () => {
    const code = getClientBootCode();
    expect(code).toContain('inflight[idx]');
    expect(code).toContain('decompressSingleInWorker');
    expect(code).toContain('262144');
    expect(code).toContain('releaseMedia');
  });

  it('后台索引失败走 onBodyFail，v1 老路径保留', () => {
    const code = getClientBootCode();
    expect(code).toContain('onBodyFail');
    expect(code).toContain('onIndexDone');
    expect(code).toContain('decompressInWorker(method, updateProgress)');
  });
});
