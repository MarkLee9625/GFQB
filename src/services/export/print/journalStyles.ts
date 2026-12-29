/**
 * 打印专用版的期刊式排版样式（v3）
 *
 * 设计目标（对齐 2026-12 用户反馈）：
 * 1. 看起来像期刊，而不是网页截图：A4 版心、宋体正文、首行缩进、页眉刊名/期号、页脚页码；
 * 2. 减少空白页：文章连续排版（不再一篇一页），禁止段内分页（只留孤行寡行控制），
 *    取消逐篇文章页脚（此前会把「End of Article」顶到单独一页）；
 * 3. 屏幕预览与打印同一套字号：本文件的排版规则同时作用于屏幕与打印（WYSIWYG），
 *    目录页码的客户端估算因此可以在同一几何下测量。
 *
 * 注意：
 * - 页眉/页码用 CSS Paged Media 的 @page 边距框实现（Chromium 支持 @top-left/@top-right/
 *   @bottom-center 与 counter(page)）；@page 规则只在打印时生效，屏幕无副作用。
 * - 封面/封底/PDF 整页图走命名页（page: cover / page: full），各自 margin:0 出血且不出页眉页码。
 * - 旧 PRINT_STYLES（assets.ts）仍服务于「阅读版骨架」的打印，此处不改它，以避免回归。
 */

/** 版心几何（mm）。客户端分页估算脚本会读取同一组常量。 */
export const JOURNAL_PAGE = {
    /** A4 宽 */
    widthMm: 210,
    /** A4 高 */
    heightMm: 297,
    /** 天头（页眉文字距上边缘 11mm，正文从 25mm 起） */
    marginTopMm: 25,
    /** 地脚 */
    marginBottomMm: 22,
    /** 左右订口 */
    marginSideMm: 22,
    /** 版心宽 = 210 - 22*2 */
    contentWidthMm: 166,
    /** 版心高 = 297 - 25 - 22 = 250 */
    contentHeightMm: 250,
    /** 封面/整页图出血页的元素高度，留 1mm 余量避免舍入挤出一张空白页 */
    bleedHeightMm: 296,
} as const;

export interface JournalMeta {
    /** 页眉左：刊物中文名 */
    journalName?: string;
    /** 页眉左副题（英文名，可空） */
    journalEn?: string;
    /** 页眉右：期号 + 日期 */
    issueText?: string;
    dateText?: string;
}

/** 转义 CSS content 字符串里的引号与换行，防止刊名/期号把样式闭合 */
function cssText(value: string | undefined, fallback: string): string {
    const raw = (value ?? '').replace(/[\r\n]+/g, ' ').trim();
    const text = raw || fallback;
    return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * 生成打印专用版样式表。
 *
 * 说明：排版规则刻意不放进 @media print —— 屏幕预览要用同一套字号/行距/版心宽，
 * 目录页码的客户端估算才测得准；只有「去掉纸张阴影、隐藏工具栏」这类才放 print 分支。
 */
export function getJournalStyles(meta: JournalMeta = {}): string {
    const page = JOURNAL_PAGE;
    const headLeft = cssText(
        [meta.journalName || '工法情报', meta.journalEn || 'SHIPBUILDING INTELLIGENCE'].filter(Boolean).join(' · '),
        '工法情报'
    );
    const headRight = cssText(
        [meta.issueText, meta.dateText].filter(Boolean).join('　·　'),
        ''
    );
    // 页眉右侧留空时不要让边距框画出一条断掉的线：没有期号就只画左侧文字＋整条细线
    const headRightRule = headRight
        ? `content: "${headRight}";`
        : 'content: "";';

    return `
/* ==================================================================
   一、页面几何：A4 版心 + 页眉（刊名 / 期号）+ 页脚（页码，CSS 自动计数）
   ================================================================== */
@page {
    size: A4;
    margin: ${page.marginTopMm}mm ${page.marginSideMm}mm ${page.marginBottomMm}mm ${page.marginSideMm}mm;

    @top-left {
        content: "${headLeft}";
        width: 50%;
        font: 400 7.5pt/1.2 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif;
        letter-spacing: 0.18em;
        color: #005596;
        vertical-align: top;
        padding-top: 11mm;
        padding-bottom: 1.6mm;
        border-bottom: 0.5pt solid #ccd6e2;
    }
    @top-right {
        ${headRightRule}
        width: 50%;
        font: 400 7.5pt/1.2 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif;
        letter-spacing: 0.08em;
        color: #7c8698;
        text-align: right;
        vertical-align: top;
        padding-top: 11mm;
        padding-bottom: 1.6mm;
        border-bottom: 0.5pt solid #ccd6e2;
    }
    @bottom-center {
        content: counter(page);
        font: 400 8.5pt/1 "Times New Roman", Georgia, serif;
        color: #5b6472;
        padding-top: 4mm;
    }
}

/* 封面 / 封底：整页出血，不出页眉页码 */
@page cover {
    margin: 0;
    @top-left { content: none; }
    @top-right { content: none; }
    @bottom-center { content: none; }
}

/* PDF 光栅整页图：整页出血，不出页眉页码 */
@page full {
    margin: 0;
    @top-left { content: none; }
    @top-right { content: none; }
    @bottom-center { content: none; }
}

/* ==================================================================
   二、屏幕预览外壳（打印时由 @media print 去装饰）
   ================================================================== */
/* 打印版不需要任何入场动画：SHARED_STYLES 的 .normal-container 带 fadeIn，
   打印快照可能定格在 opacity:0，导致整篇文章「有高度但看不见」（旧版踩过这个坑）。 */
*, *:before, *:after {
    animation: none !important;
    transition: none !important;
}
.normal-container, .summary-card, .article-wrapper, .sws-prose {
    opacity: 1 !important;
    visibility: visible !important;
}

html, body {
    margin: 0 !important;
    padding: 0 !important;
    background: #4b5159 !important;
}
body.print-all {
    display: block !important;
    overflow-y: auto !important;
    height: auto !important;
    font-family: "Times New Roman", "SimSun", "Songti SC", serif;
}

.print-page-wrapper {
    position: relative;
    display: block;
    box-sizing: border-box;
    width: ${page.widthMm}mm;
    background: #fff;
    margin: 0 auto 10mm;
    box-shadow: 0 2px 18px rgba(0, 0, 0, 0.35);
}

/* 封面/封底/整页图：屏幕上就是一张 A4 白纸 */
.print-page-wrapper.cover-page,
.print-page-wrapper.back-page,
.print-page-wrapper.pdf-full-page {
    page: cover;
    height: ${page.bleedHeightMm}mm;
    overflow: hidden;
    margin-bottom: 10mm;
}
.print-page-wrapper.pdf-full-page { page: full; margin-bottom: 0; }

/* 目录：独立一张纸 */
.print-page-wrapper.toc-page {
    min-height: ${page.bleedHeightMm}mm;
    padding: ${page.marginTopMm}mm ${page.marginSideMm}mm ${page.marginBottomMm}mm;
}

/* 正文：屏幕上连续长纸，不再一篇一页（与打印的连续排版一致） */
.print-page-wrapper.article-wrapper {
    display: block !important;
    min-height: 0;
    padding: 0 ${page.marginSideMm}mm;
    margin-bottom: 0;
    box-shadow: none;
}
.print-page-wrapper.article-wrapper.first-page {
    padding-top: ${page.marginTopMm}mm;
}
.print-page-wrapper.article-wrapper:last-of-type {
    padding-bottom: ${page.marginBottomMm}mm;
}

/* ==================================================================
   三、正文排版（期刊口径：宋体正文、黑体标题、首行缩进 2 字符、两端对齐）
   ================================================================== */
.normal-container {
    width: 100% !important;
    max-width: none !important;
    min-height: 0 !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    box-shadow: none !important;
    border: 0 !important;
    background: transparent !important;
}

/* --- 文章标题块 --- */
.article-header {
    margin: 0 0 4.5mm !important;
    padding: 6.5mm 0 0 !important;
    border: 0 !important;
    border-top: 0.5pt solid #d8dee7 !important;
    break-after: avoid;
    break-inside: avoid;
}
.print-page-wrapper.article-wrapper.first-page .article-header {
    padding-top: 0 !important;
    border-top: 0 !important;
}
/* 正文首篇：题头不画分隔线（上面就是目次页/封面，画线会像残留页眉） */
.print-page-wrapper.article-wrapper.first-article .article-header {
    padding-top: 0 !important;
    border-top: 0 !important;
}
.article-header h1 {
    font: 700 17pt/1.38 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif !important;
    color: #111 !important;
    text-align: center !important;
    letter-spacing: 0.02em;
    margin: 0 0 3.2mm !important;
    padding: 0 !important;
    border: 0 !important;
    text-indent: 0 !important;
    break-after: avoid;
}
/* 标题下方双线（期刊题下饰线） */
.article-rule {
    width: 100%;
    height: 0;
    border-top: 1.1pt solid #005596;
    border-bottom: 0.4pt solid #005596;
    margin: 0 0 3mm;
    padding-top: 1.1pt;
}
.article-keywords {
    font: 400 9.5pt/1.6 "Times New Roman", "KaiTi", "STKaiti", serif;
    color: #333;
    text-align: left;
    text-indent: 0 !important;
    margin: 0 0 4mm;
}
.article-keywords b {
    font-family: "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif;
    font-weight: 700;
    color: #111;
    letter-spacing: 0.08em;
    margin-right: 0.5em;
}
.article-meta {
    font: 400 8.5pt/1.5 "PingFang SC", "Microsoft YaHei", sans-serif;
    color: #8a94a6;
    text-align: center !important;
    margin: 0 0 3mm !important;
    letter-spacing: 0.05em;
}
.article-meta:empty { display: none !important; }
.tag-cloud { display: none !important; }

/* --- 摘要：期刊式引文块（楷体、上下细线，无灰底卡片） --- */
.summary-card {
    display: block !important;
    opacity: 1 !important;
    visibility: visible !important;
    margin: 0 0 5mm !important;
    padding: 2.6mm 0 !important;
    background: transparent !important;
    border: 0 !important;
    border-top: 0.5pt solid #ccd6e2 !important;
    border-bottom: 0.5pt solid #ccd6e2 !important;
    box-shadow: none !important;
    border-radius: 0 !important;
    break-inside: avoid;
}
.summary-label {
    display: block !important;
    font: 700 9pt/1.4 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif !important;
    color: #005596 !important;
    letter-spacing: 0.3em !important;
    margin: 0 0 1.2mm !important;
    text-transform: none !important;
}
.summary-card p {
    font: 400 9.5pt/1.75 "Times New Roman", "KaiTi", "STKaiti", "Kaiti SC", serif !important;
    color: #222 !important;
    font-style: normal !important;
    text-indent: 0 !important;
    margin: 0 !important;
}

/* --- 正文 --- */
.sws-prose {
    width: 100% !important;
    max-width: none !important;
    font-family: "Times New Roman", "SimSun", "Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", serif !important;
    font-size: 10.5pt !important;
    line-height: 1.68 !important;
    color: #111 !important;
    text-align: justify !important;
    text-justify: inter-ideograph;
    break-inside: auto !important;
}
.sws-prose p,
.sws-prose div,
.sws-prose span,
.sws-prose strong,
.sws-prose em,
.sws-prose a,
.sws-prose li {
    font-family: inherit !important;
    font-size: inherit !important;
    line-height: inherit !important;
    color: #111 !important;
    background-color: transparent !important;
    border: 0 !important;
    box-shadow: none !important;
    border-radius: 0 !important;
}
.sws-prose p {
    display: block !important;
    margin: 0 0 0.32em !important;
    text-indent: 2em !important;
    text-align: justify !important;
    orphans: 2;
    widows: 2;
    break-inside: auto !important;
}
.sws-prose p:empty,
.sws-prose p:has(> br:only-child) { display: none !important; }

.sws-prose h2 {
    font: 700 12.5pt/1.5 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif !important;
    color: #111 !important;
    margin: 5.5mm 0 2.2mm !important;
    padding: 0 !important;
    border: 0 !important;
    border-left: 0 !important;
    text-indent: 0 !important;
    line-height: 1.5 !important;
    break-after: avoid;
    break-inside: avoid;
}
.sws-prose h3 {
    font: 700 11pt/1.5 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif !important;
    color: #111 !important;
    margin: 4mm 0 1.6mm !important;
    padding: 0 !important;
    text-indent: 0 !important;
    break-after: avoid;
    break-inside: avoid;
}
.sws-prose h4, .sws-prose h5, .sws-prose h6 {
    font: 700 10.5pt/1.5 "PingFang SC", "Microsoft YaHei", sans-serif !important;
    margin: 3mm 0 1.2mm !important;
    text-indent: 0 !important;
    break-after: avoid;
}

/* 图片与图注：图注跟着图走，单图不超过半页（避免一张大图推空一整页） */
.sws-prose img,
.sws-prose .media-container img {
    display: block !important;
    margin: 3mm auto 1.5mm !important;
    max-width: 100% !important;
    max-height: 118mm !important;
    width: auto !important;
    height: auto !important;
    object-fit: contain !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    padding: 0 !important;
    break-inside: avoid !important;
}
.sws-prose .image-caption {
    display: block !important;
    text-align: center !important;
    font: 400 8.5pt/1.6 "Times New Roman", "KaiTi", "STKaiti", serif !important;
    color: #555 !important;
    text-indent: 0 !important;
    margin: 0 0 3.5mm !important;
    font-style: normal !important;
    break-before: avoid;
    break-inside: avoid;
}
.sws-prose .media-container {
    margin: 3mm 0 !important;
    break-inside: avoid;
}

/* 表格：三线表口径，允许跨页并重复表头（旧规则整表 avoid 会把整页推空） */
.sws-prose table {
    width: 100% !important;
    max-width: 100% !important;
    border-collapse: collapse !important;
    margin: 3mm 0 4mm !important;
    font-size: 9pt !important;
    line-height: 1.5 !important;
    break-inside: auto !important;
}
.sws-prose thead { display: table-header-group !important; }
.sws-prose table th {
    border-top: 1pt solid #111 !important;
    border-bottom: 0.5pt solid #111 !important;
    border-left: 0 !important;
    border-right: 0 !important;
    background: transparent !important;
    padding: 1.2mm 1.6mm !important;
    font-weight: 700 !important;
    text-indent: 0 !important;
    text-align: center !important;
}
.sws-prose table td {
    border: 0 !important;
    border-bottom: 0.4pt solid #d8dee7 !important;
    padding: 1.1mm 1.6mm !important;
    text-indent: 0 !important;
}
.sws-prose table tbody tr:last-child td { border-bottom: 1pt solid #111 !important; }
.sws-prose table tr { break-inside: avoid; }

.sws-prose blockquote {
    margin: 3mm 0 !important;
    padding: 0 0 0 4mm !important;
    border: 0 !important;
    border-left: 1.5pt solid #ccd6e2 !important;
    background: transparent !important;
    color: #333 !important;
    font: 400 9.5pt/1.7 "Times New Roman", "KaiTi", "STKaiti", serif !important;
    text-indent: 0 !important;
    break-inside: avoid;
}
.sws-prose blockquote p { text-indent: 0 !important; }

.sws-prose ul, .sws-prose ol {
    margin: 2mm 0 3mm !important;
    padding-left: 2.2em !important;
    font-size: 10.5pt !important;
}
.sws-prose li { margin: 0 0 0.6mm !important; text-indent: 0 !important; }

.sws-prose pre, .sws-prose code {
    font-family: "Consolas", "Courier New", monospace !important;
    font-size: 8.5pt !important;
    background: #f6f7f9 !important;
    border-radius: 0 !important;
}
.sws-prose pre {
    padding: 2.5mm 3mm !important;
    margin: 3mm 0 !important;
    white-space: pre-wrap !important;
    break-inside: avoid;
}

/* 正文内嵌的 PDF 页图（阅读版链路遗留结构）：整页展示 */
.sws-prose .pdf-page-container {
    margin: 0 !important;
    padding: 0 !important;
    page: full;
    break-before: page !important;
    break-inside: avoid !important;
}
.sws-prose .pdf-page-image {
    width: 100% !important;
    max-width: 100% !important;
    max-height: ${page.bleedHeightMm}mm !important;
    height: auto !important;
    margin: 0 !important;
    object-fit: contain !important;
}

/* 旧版逐篇页脚（Logo 条 + End of Article）：打印版一律不输出，曾经独占整页 */
.article-footer-knowledge-base,
.article-end-mark { display: none !important; }

/* PDF 整页图在屏幕上同样铺满一张纸 */
.print-page-wrapper.pdf-full-page img {
    display: block !important;
    width: 100% !important;
    height: 100% !important;
    object-fit: contain !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
}

/* 视频/iframe 无纸面意义：打印版收起（PDF 转换失败等提示块保留可见） */
.sws-prose video,
.sws-prose iframe { display: none !important; }
.media-print-placeholder {
    display: block !important;
    margin: 3mm 0 !important;
    padding: 4mm !important;
    border: 0.5pt dashed #c3cad6 !important;
    border-radius: 0 !important;
    background: transparent !important;
    text-align: center !important;
    break-inside: avoid;
}
.media-print-placeholder p {
    color: #5b6472 !important;
    font-size: 9pt !important;
    text-indent: 0 !important;
    margin: 0 !important;
}

/* ==================================================================
   四、目录（期刊目次页：黑体标题 + 点线 + 宋体条目 + Times 页码）
   ================================================================== */
.toc-page { display: block !important; }
.toc-container {
    width: 100% !important;
    max-width: none !important;
    margin: 0 !important;
    padding: 0 !important;
    background: transparent !important;
    display: block !important;
}
.toc-header {
    text-align: center !important;
    margin: 0 0 12mm !important;
    padding: 0 0 5mm !important;
    border: 0 !important;
    border-bottom: 0.5pt solid #ccd6e2 !important;
}
.toc-header h1 {
    font: 700 21pt/1.3 "PingFang SC", "Microsoft YaHei", "Source Han Sans SC", sans-serif !important;
    color: #111 !important;
    margin: 0 0 2.5mm !important;
    letter-spacing: 0.62em !important;
    text-indent: 0.62em !important;
}
/* MISC_STYLES 给 .toc-header h1 加了渐变短横（网页装饰），期刊目次页去掉 */
.toc-header h1::before { display: none !important; content: none !important; }
.toc-subtitle {
    font: 400 8pt/1.4 "Times New Roman", Georgia, serif;
    color: #8a94a6;
    letter-spacing: 0.4em;
    text-transform: uppercase;
}
.toc-list { list-style: none !important; margin: 0 !important; padding: 0 !important; }
.toc-item {
    display: flex !important;
    align-items: baseline !important;
    margin: 0 0 2.8mm !important;
    padding: 0 !important;
    border: 0 !important;
    font: 400 10.5pt/1.55 "Times New Roman", "SimSun", "Songti SC", serif !important;
    break-inside: avoid;
}
.toc-item:hover { background: transparent !important; padding: 0 !important; }
.toc-title {
    font: inherit !important;
    color: #111 !important;
    flex: 0 1 auto !important;
    white-space: normal !important;
    max-width: 88%;
}
.toc-dots {
    flex: 1 1 auto !important;
    min-width: 8mm;
    margin: 0 2mm 1mm !important;
    border-bottom: 0.4pt dotted #b8c0cc !important;
}
.toc-page-number {
    flex: 0 0 auto !important;
    font: 400 10.5pt/1.55 "Times New Roman", Georgia, serif !important;
    color: #111 !important;
    font-weight: 400 !important;
    min-width: 8mm;
    text-align: right;
}

/* ==================================================================
   五、分页规则：只保留必要断点，避免 Chrome 撕出空白页
   ================================================================== */
.cover-page { break-after: page !important; page-break-after: always !important; }
.toc-page { break-after: page !important; page-break-after: always !important; }
.back-page { break-before: page !important; page-break-before: always !important; }
.print-page-wrapper.pdf-full-page {
    break-before: page !important;
    page-break-before: always !important;
    break-inside: avoid !important;
    break-after: auto !important;
}
/* 文章之间不再强制分页：连续排版，节省原来每篇末尾的大片空白 */
.print-page-wrapper.article-wrapper {
    break-before: auto !important;
    page-break-before: auto !important;
    break-inside: auto !important;
}
/* 首篇取消任何潜在的前置断点 */
.print-page-wrapper.first-page {
    break-before: auto !important;
    page-break-before: auto !important;
}

/* ==================================================================
   六、打印态收尾
   ================================================================== */
@media print {
    html, body {
        background: #fff !important;
        display: block !important;
        height: auto !important;
        overflow: visible !important;
        width: 100% !important;
    }
    .print-page-wrapper {
        width: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        box-shadow: none !important;
        background: transparent !important;
        min-height: 0 !important;
        height: auto !important;
        overflow: visible !important;
        display: block !important;
    }
    .print-page-wrapper.cover-page,
    .print-page-wrapper.back-page {
        page: cover;
        height: ${page.bleedHeightMm}mm !important;
        min-height: ${page.bleedHeightMm}mm !important;
        max-height: ${page.bleedHeightMm}mm !important;
        overflow: hidden !important;
    }
    .print-page-wrapper.pdf-full-page {
        page: full;
        width: ${page.widthMm}mm !important;
        height: ${page.bleedHeightMm}mm !important;
        min-height: ${page.bleedHeightMm}mm !important;
        max-height: ${page.bleedHeightMm}mm !important;
        overflow: hidden !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
    }
    .print-page-wrapper.pdf-full-page img {
        display: block !important;
        width: auto !important;
        max-width: ${page.widthMm}mm !important;
        height: auto !important;
        max-height: ${page.bleedHeightMm}mm !important;
        object-fit: contain !important;
        margin: 0 auto !important;
        padding: 0 !important;
        border: 0 !important;
    }
    .print-page-wrapper.toc-page {
        min-height: 0 !important;
        height: auto !important;
        padding: 0 !important;
    }
    .print-page-wrapper.article-wrapper,
    .print-page-wrapper.article-wrapper.first-page {
        padding: 0 !important;
        height: auto !important;
        min-height: 0 !important;
    }
    .print-toolbar, .no-print { display: none !important; }
}
`;
}
