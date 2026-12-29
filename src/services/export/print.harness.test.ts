/**
 * 打印验证台架（A1）：用真实 generatePrintableHTML 生成 fixture，
 * 供 headless Chrome 打 PDF + page-map.py 做空白/残片页判定。
 *
 * - convertPdfToImages 被 mock：按 pdfData 内埋的 RATIO 标记返回
 *   scripts/print-verify/assets/ 内对应长宽比的仿真光栅页（5 种实测比）。
 * - 仅当 WRITE_PRINT_FIXTURE=1 时落盘 fixture（npm run verify:print 设置），
 *   普通 `npm run test` 只跑结构断言，不写文件。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('../pdf', () => ({
  convertPdfToImages: vi.fn(async (file: File) => {
    // 动态 import：mock 工厂在模块求值前执行，不可闭包引用顶层变量
    const { assetDataUri } = await import('./print.harness.assets');
    const text = await file.text();
    const m = /RATIO:([0-9a-zx]+)/.exec(text);
    const key = m ? m[1] : '1190x1616';
    const uri = assetDataUri(key);
    return [uri, uri, uri]; // 每篇 3 页
  }),
}));

import { TMP_DIR } from './print.harness.assets';

import { generatePrintableHTML } from './print';
import type { Article } from '../../types/models';

function makeArticle(partial: Partial<Article> & { id: number; title: string }): Article {
  return {
    category: '工法',
    content: '',
    tags: [],
    order: 0,
    ...partial,
  } as Article;
}

/** 埋 RATIO 标记的合法 pdfData（%PDF 头通过 decodePdfBytes 校验） */
function pdfDataFor(ratioKey: string): string {
  const raw = `%PDF-1.4 fake RATIO:${ratioKey} ` + 'x'.repeat(64);
  return 'data:application/pdf;base64,' + Buffer.from(raw).toString('base64');
}

function longContent(paragraphs: number): string {
  const p = '<p>工法情报验证段落：本段用于填充正文高度，检验文章容器在分页时的行为，包含足够的中文字符以模拟真实排版效果。</p>';
  return p.repeat(paragraphs);
}

describe('打印验证台架 fixture', () => {
  let html = '';

  beforeAll(async () => {
    const articles: Article[] = [
      makeArticle({ id: 1, title: '封面', category: '封面', issueText: 'NO.03', dateText: 'Oct 2026', order: 0 }),
      makeArticle({ id: 2, title: '文字文章一', order: 1, tags: ['验证'], content: longContent(14) }),
      makeArticle({
        id: 3, title: '焊接顺序（1224x1684）', order: 2, abstract: '摘要头+3页光栅',
        pdfData: pdfDataFor('1224x1684'),
      }),
      makeArticle({ id: 4, title: '三维模型（1208x1650a）', order: 3, pdfData: pdfDataFor('1208x1650a') }),
      makeArticle({ id: 5, title: '激光清理（1190x1616）', order: 4, pdfData: pdfDataFor('1190x1616') }),
      makeArticle({
        id: 6, title: '知识图谱（1208x1650b）', order: 5, abstract: '摘要头+3页光栅',
        pdfData: pdfDataFor('1208x1650b'),
      }),
      makeArticle({ id: 7, title: '知识驱动（1190x1684）', order: 6, pdfData: pdfDataFor('1190x1684') }),
      makeArticle({ id: 8, title: '文字文章二', order: 7, content: longContent(6) }),
      makeArticle({ id: 9, title: '封底', category: '封底', order: 99999 }),
    ];
    html = await generatePrintableHTML(articles, { useAlternateDesign: false }, { logo: '' });
    if (process.env.WRITE_PRINT_FIXTURE === '1') {
      fs.mkdirSync(TMP_DIR, { recursive: true });
      fs.writeFileSync(path.join(TMP_DIR, 'fixture.print.html'), html, 'utf-8');
    }
  });

  it('fixture 结构：封面/目录/正文/5篇PDF各3页/封底', () => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('.cover-page').length).toBe(1);
    expect(doc.querySelectorAll('.toc-page').length).toBe(1);
    expect(doc.querySelectorAll('.back-page').length).toBe(1);
    expect(doc.querySelectorAll('.pdf-full-page').length).toBe(15);
    for (const id of ['3', '4', '5', '6', '7']) {
      expect(doc.querySelectorAll(`.pdf-full-page[data-article-id="${id}"]`).length).toBe(3);
    }
    // 摘要头篇保留标题头，纯图篇无头 wrapper
    expect(doc.querySelector('.article-wrapper[data-article-id="3"]')).not.toBeNull();
    expect(doc.querySelector('.article-wrapper[data-article-id="4"]')).toBeNull();
  });

  it('A2 回归：整页图阳性双约束（出血页 296mm，防撕裂残片页）', () => {
    // 命名页 full：margin 0 出血；由 wrapper 定高 296mm，图与页面同口径对齐
    expect(html).toMatch(/@page\s+full\s*\{\s*margin:\s*0/);
    const imgRules = html.match(/\.print-page-wrapper\.pdf-full-page img\s*\{[^}]*\}/g) ?? [];
    expect(imgRules.length).toBeGreaterThan(0);
    const printRule = imgRules.find((r) => r.includes('max-height'))!;
    expect(printRule).toContain('max-height: 296mm');
    expect(printRule).toContain('max-width: 210mm');
    expect(printRule).toContain('margin: 0 auto');
    // 每张整页图独立成页，且页内不许再分页
    expect(html).toMatch(/\.print-page-wrapper\.pdf-full-page\s*\{[^}]*break-inside:\s*avoid/);
    expect(html).toMatch(/\.print-page-wrapper\.pdf-full-page\s*\{[^}]*break-before:\s*page/);
  });

  it('A3 回归：@page 几何唯一 + 页眉页脚边距框 + 出血页不出页眉页码', () => {
    // 默认页只允许一处定义（旧版两处 @page 打架靠源码顺序兜底）
    const pageRules = html.match(/@page\s*\{[^}]*\}/g) ?? [];
    expect(pageRules.length).toBe(1);
    expect(pageRules[0]).toMatch(/margin:\s*25mm\s+22mm\s+22mm\s+22mm/);
    // 页眉：刊名 / 期号；页脚：CSS 页计数器
    expect(html).toMatch(/@top-left\s*\{[^}]*content:\s*"[^"]*工法情报/);
    expect(html).toMatch(/@top-right\s*\{[^}]*content:/);
    expect(html).toMatch(/@bottom-center\s*\{[^}]*counter\(page\)/);
    // 封面/封底/整页图：命名页 + 无页眉页码
    expect(html).toMatch(/@page\s+cover\s*\{[^}]*@top-left\s*\{\s*content:\s*none/);
    expect(html).toMatch(/@page\s+full\s*\{\s*margin:\s*0/);
    // 默认页 1 处计数器 + cover/full 各 1 处 content:none
    expect(html.match(/@bottom-center\s*\{\s*content:\s*none/g)?.length).toBe(2);
    expect(html).toMatch(/\.print-page-wrapper\.cover-page[^{]*\{[^}]*height:\s*296mm/);
  });

  it('A3 回归：打印态 wrapper 零内边距（边距交给 @page，防孤儿 padding 空白页）', () => {
    expect(html).toMatch(/\.print-page-wrapper\s*\{[^}]*padding:\s*0\s*!important/);
    // 封面/封底/整页图定高与可打印高度对齐，避免舍入挤出一张空白页
    expect(html).toMatch(/\.print-page-wrapper\.cover-page,\s*\n?\s*\.print-page-wrapper\.back-page\s*\{[^}]*max-height:\s*296mm/);
  });

  it('A4 回归：文章连续排版 + 段落允许分页 + 旧版逐篇页脚关闭（空页根治）', () => {
    // 文章之间不再强制分页：原先每篇末尾会留下大片空白
    expect(html).toMatch(/\.print-page-wrapper\.article-wrapper\s*\{[^}]*break-before:\s*auto/);
    // 段内 avoid 会把整段推到下一页、留下空白；只保留孤行寡行控制
    expect(html).toMatch(/\.sws-prose p\s*\{[^}]*orphans:\s*2/);
    expect(html).toMatch(/\.sws-prose p\s*\{[^}]*break-inside:\s*auto/);
    // 「End of Article + Logo」页脚曾经独占整页
    expect(html).toMatch(/\.article-footer-knowledge-base,\s*\.article-end-mark\s*\{\s*display:\s*none/);
  });

  it('A5 回归：期刊正文（宋体/首行缩进）+ 目录页码分页估算脚本', () => {
    expect(html).toMatch(/\.sws-prose\s*\{[^}]*font-family:\s*"Times New Roman",\s*"SimSun"/);
    expect(html).toMatch(/\.sws-prose p\s*\{[^}]*text-indent:\s*2em/);
    expect(html).toContain('__swsPageMap');
  });
});
