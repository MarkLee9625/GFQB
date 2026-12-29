import { describe, it, expect } from 'vitest';
import { getReaderSkeleton } from './readerSkeleton';
import { buildV2InjectionScript } from '../v2format';

describe('getReaderSkeleton（v2 骨架）', () => {
  const base = { sidebarMeta: 'meta', logo: '', tocListHtml: '' };

  it('v2 分支：原样注入六变量脚本 + 预留 v2 状态位', () => {
    const injection = buildV2InjectionScript({
      metaB64: 'META',
      bodiesB64: ['B0'],
      media: ['image/png,AAA'],
      configB64: 'CFG',
      compressionMethod: 'gzip',
    });
    const html = getReaderSkeleton({ ...base, v2InjectionScript: injection });
    expect(html).toContain('window.__SWS_FORMAT__="v2"');
    expect(html).toContain('window.__SWS_V2_META_B64__="META"');
    expect(html).toContain('window.__SWS_V2_BODIES_B64__=["B0"]');
    expect(html).toContain('window.__SWS_V2_MEDIA__=["image/png,AAA"]');
    expect(html).toContain('id="v2-status"');
    // 不得再出现 v1 整包变量
    expect(html).not.toContain('__SWS_DATA_ARTICLES_B64__ = "');
  });

  it('v1 分支保留：旧 Worker 残留仍可出包', () => {
    const html = getReaderSkeleton({
      ...base,
      articlesJson: 'AAA',
      configJson: 'BBB',
      compressionMethod: 'gzip',
    });
    expect(html).toContain('window.__SWS_DATA_ARTICLES_B64__ = "AAA"');
    expect(html).toContain('window.__SWS_DATA_CONFIG_B64__ = "BBB"');
    expect(html).not.toContain('window.__SWS_FORMAT__="v2"');
  });

  it('R-perf 拆分注入：head 在骨架之前、tail 在 </body> 前', () => {
    const html = getReaderSkeleton({
      ...base,
      v2InjectionHead: '<script>window.__SWS_FORMAT__="v2";</script>',
      v2InjectionTail: '<script type="text/plain" id="sws-m0">image/png,AAA</script>',
    });
    const headIdx = html.indexOf('window.__SWS_FORMAT__="v2"');
    const listIdx = html.indexOf('id="article-list"');
    const tailIdx = html.indexOf('id="sws-m0"');
    const bodyClose = html.lastIndexOf('</body>');
    expect(headIdx).toBeGreaterThan(-1);
    expect(headIdx).toBeLessThan(listIdx); // 头段必须排在骨架 DOM 之前
    expect(tailIdx).toBeGreaterThan(listIdx); // 尾段必须排在骨架 DOM 之后
    expect(tailIdx).toBeLessThan(bodyClose); // 且位于 </body> 之前
  });
});
