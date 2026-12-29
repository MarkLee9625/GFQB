/**
 * skeleton-v2 数据构造（esbuild 打包后跑在 node，仅测试用）。
 * 复用生产代码：sortArticlesByPriority + stripRedundantBlocks + buildV2Manifest +
 * compressData + getReaderSkeleton，把工程备份文章注入降级骨架，产出待测阅读包（v2/v1）。
 * 用法: node mkdata.mjs <v1|v2> <project.html> <out.html> [subsetN]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { buildV2InjectionParts, buildV2Manifest, stripRedundantBlocks } from '../../../src/services/export/v2format';
import { compressData, uint8ArrayToBase64 } from '../../../src/services/export/compression';
import { sortArticlesByPriority } from '../../../src/utils/articleSort';
import { getReaderSkeleton } from '../../../src/services/export/reader/readerSkeleton';
import type { Article } from '../../../src/types';

async function gzB64(text: string): Promise<{ b64: string; method: string }> {
  const c = await compressData(text, 'gzip');
  return { b64: uint8ArrayToBase64(c.data), method: c.method };
}

async function main() {
  const [, , format, projectPath, outPath, subsetN] = process.argv;
  if (format !== 'v1' && format !== 'v2') throw new Error('format 须为 v1|v2');
  const raw = readFileSync(projectPath, 'utf-8');
  const a = raw.indexOf('DATA START');
  const b = raw.indexOf('DATA END');
  if (a < 0 || b <= a) throw new Error('工程备份标记缺失');
  let articles = JSON.parse(raw.slice(a + 'DATA START'.length, b)) as Article[];
  articles = sortArticlesByPriority(articles);
  if (subsetN) {
    const n = Number(subsetN);
    const cover = articles.filter((x) => x.category === '封面');
    const back = articles.filter((x) => x.category === '封底');
    const mid = articles.filter((x) => x.category !== '封面' && x.category !== '封底').slice(0, n);
    articles = [...cover, ...mid, ...back];
  }
  const { slim } = stripRedundantBlocks(articles);
  const config = JSON.stringify({
    company: { NAME: 'e2e-skeleton' },
    version: '1.0.0',
    alternateDesign: false,
    logo: '',
    sidebarMeta: 'skeleton-v2e2e',
  });
  const configC = await gzB64(config);

  let html: string;
  if (format === 'v2') {
    const m = buildV2Manifest(slim);
    const meta = await gzB64(JSON.stringify(m.shells));
    const bodies: string[] = [];
    for (const bodyJson of m.bodyJsons) bodies.push((await gzB64(bodyJson)).b64);
    // R-perf：走生产同款拆分注入（head 骨架前 / tail 文档末尾非执行媒体块），门禁才覆盖真实路径
    const injection = buildV2InjectionParts({
      metaB64: meta.b64,
      bodiesB64: bodies,
      media: m.media,
      configB64: configC.b64,
      compressionMethod: meta.method,
    });
    html = getReaderSkeleton({
      sidebarMeta: 'skeleton-v2e2e',
      logo: '',
      tocListHtml: '',
      v2InjectionHead: injection.head,
      v2InjectionTail: injection.tail,
    });
    console.log(JSON.stringify({ format, articles: slim.length, bodies: bodies.length, media: m.media.length }));
  } else {
    const c = await gzB64(JSON.stringify(slim));
    html = getReaderSkeleton({
      sidebarMeta: 'skeleton-v2e2e',
      logo: '',
      tocListHtml: '',
      articlesJson: c.b64,
      configJson: configC.b64,
      compressionMethod: c.method,
    });
    console.log(JSON.stringify({ format, articles: slim.length }));
  }

  const timer = `<script>window.__T0=Date.now();</script>`;
  html = html.includes('<head>') ? html.replace('<head>', `<head>${timer}`) : timer + html;
  writeFileSync(outPath, html);
  console.log(JSON.stringify({ out: outPath, mb: (html.length / 1024 / 1024).toFixed(1) }));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
