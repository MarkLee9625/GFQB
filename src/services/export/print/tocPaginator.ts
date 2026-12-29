/**
 * 打印专用版的客户端分页估算脚本（目录页码）
 *
 * 为什么需要它：打印 PDF 的分页由浏览器在打印时决定，页面里拿不到「第 N 页」这个信息
 * （Chromium 不支持 CSS target-counter）。这里按与打印完全相同的几何（版心宽 166mm、
 * 版心高 250mm、同一套 pt 字号）对屏幕 DOM 做一次分页模拟，把每篇文章的起始页写回目录。
 *
 * 精度要点（与 Chrome 的碎片化行为对齐）：
 * 1. 段落按 **行网格** 切分：可用高度先折算成整行，跨页时按行数扣减，而不是按像素比例；
 * 2. orphans/widows = 2：只剩 1 行会被推到下一页时，宁可少放一行；不足 2 行则整段换页；
 * 3. 块间外边距按 CSS collapse 取 max（连续段落只用一份间距），不是逐块相加；
 * 4. break-inside:avoid 的块（图片/标题块/摘要/表格行）整块换页；
 * 5. 封面/目录/整页图/封底各自占整页。
 *
 * 约束：注入到导出的单文件 HTML 里执行，按项目惯例用 ES5 写法（var / function），
 * 模板字面量内不得出现反引号与 ${}。
 */
import { JOURNAL_PAGE } from './journalStyles';

export function getPaginatorScript(): string {
    const { contentWidthMm, contentHeightMm } = JOURNAL_PAGE;
    const ORPHANS = 2;
    return `
(function () {
  'use strict';

  var MM = 96 / 25.4;                       // 1mm = 3.7795px（Chromium 打印同口径）
  var PAGE_W = ${contentWidthMm} * MM;      // 版心宽
  var PAGE_H = ${contentHeightMm} * MM;     // 版心高
  var MIN_LINES = ${ORPHANS};               // orphans / widows
  var EPS = 1.5;

  function num(v) {
    var n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  }

  function hasClass(el, cls) {
    return !!(el && el.classList && el.classList.contains(cls));
  }

  /**
   * 量一个块：内容高、上下外边距、行高、是否 splittable。
   * 内容高 = 盒子高 - padding - border - 行内 margin；行数按行高折算。
   */
  function measure(el) {
    if (!el || el.nodeType !== 1) return null;
    var cs = window.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.position === 'absolute') return null;
    var r = el.getBoundingClientRect();
    if (r.height <= 0 && r.width <= 0) return null;

    var boxH = r.height;
    var padT = num(cs.paddingTop);
    var padB = num(cs.paddingBottom);
    var borT = num(cs.borderTopWidth);
    var borB = num(cs.borderBottomWidth);
    var contentH = Math.max(0, boxH - padT - padB - borT - borB);

    var lineH = num(cs.lineHeight);
    var lines = 0;
    if (lineH > 0 && contentH > 0) lines = Math.max(1, Math.round(contentH / lineH));

    var avoid = cs.breakInside === 'avoid' || cs.pageBreakInside === 'avoid';
    var avoidAfter = cs.breakAfter === 'avoid' || cs.pageBreakAfter === 'avoid';
    var force = cs.breakBefore === 'page' || cs.pageBreakBefore === 'always';

    // 只有「有文字的块」才按行拆页：
    // - 纯图片容器（<div><img></div>、媒体占位，textContent 为空）是原子块，
    //   按行拆会把一张图当成几行，整页使用量被低估；
    // - 图 + 文字的混排容器仍按行拆（Chrome 在行边界断页，图片只是行内原子）。
    var text = (el.textContent || '').trim();
    var splittable = lineH > 0 && lines >= 2 && text.length >= 20;

    return {
      el: el,
      // 排版占位用 border-box 高（含 padding/border）；行数折算用内容高
      h: boxH,
      boxH: boxH,
      contentH: contentH,
      marginTop: num(cs.marginTop),
      marginBottom: num(cs.marginBottom),
      lineH: lineH,
      lines: lines,
      avoid: avoid,
      avoidAfter: avoidAfter,
      splittable: splittable,
      force: force
    };
  }

  /** .sws-prose 的直接子元素（没有元素子元素时退回整块） */
  function proseAtoms(prose) {
    var atoms = [];
    var kids = prose.children;
    if (!kids || kids.length === 0) {
      var whole = measure(prose);
      if (whole) atoms.push(whole);
      return atoms;
    }
    var prev = null;
    for (var i = 0; i < kids.length; i++) {
      var info = measure(kids[i]);
      if (!info) continue;
      var cs = window.getComputedStyle(kids[i]);
      var breakBeforeAvoid = cs.breakBefore === 'avoid' || cs.pageBreakBefore === 'avoid';
      // break-before:avoid（如紧随图片的图注）把两块并成一块，避免模型在中间断页
      if (prev && breakBeforeAvoid) {
        prev.h += Math.max(prev.marginBottom, info.marginTop) + info.h;
        prev.marginBottom = info.marginBottom;
        prev.avoid = true;
        prev.splittable = false;
        prev.lines = 0;
        continue;
      }
      atoms.push(info);
      prev = info;
    }
    return atoms;
  }

  /** 文章容器内的流式块：标题块 → 摘要 → 正文子元素 */
  function articleAtoms(wrapper) {
    var atoms = [];
    var container = wrapper.querySelector('.normal-container') || wrapper;
    var header = container.querySelector('.article-header');
    if (header) {
      var hi = measure(header);
      if (hi) { hi.avoid = true; atoms.push(hi); }
    }
    var card = container.querySelector('.summary-card');
    if (card) {
      var ci = measure(card);
      if (ci) { ci.avoid = true; atoms.push(ci); }
    }
    var prose = container.querySelector('.sws-prose');
    if (prose) {
      var list = proseAtoms(prose);
      for (var i = 0; i < list.length; i++) atoms.push(list[i]);
    }
    return atoms;
  }

  function paginate() {
    var pageMap = {};
    var page = 1;
    var used = 0;            // 当前页已用内容高（不含块间空隙）
    var prevBottom = 0;      // 上一块的 margin-bottom，用于折叠

    function newPage() {
      page += 1;
      used = 0;
      prevBottom = 0;
    }

    function placePageType(id, pages) {
      if (used > EPS) newPage();
      if (id && !pageMap[id]) pageMap[id] = page;
      page += (pages || 1);
      used = 0;
      prevBottom = 0;
    }

    function placeAtoms(atoms, articleId) {
      var startRecorded = false;
      function commitStart() {
        if (!startRecorded && articleId && !pageMap[articleId]) {
          pageMap[articleId] = page;
        }
        if (!startRecorded) startRecorded = true;
      }

      /** 从 idx 起的块能否在 avail 空间里「起头」且不触发 break-after:avoid 链断裂 */
      function fitsChain(idx, avail) {
        var n = atoms[idx];
        if (!n) return true;
        var need = (n.avoid || !n.splittable) ? n.h : Math.min(n.h, MIN_LINES * n.lineH);
        if (need > avail + EPS) return false;
        if (n.avoidAfter) {
          var rest = avail - ((n.avoid || !n.splittable) ? n.h : need);
          return fitsChain(idx + 1, rest);
        }
        return true;
      }

      for (var i = 0; i < atoms.length; i++) {
        var a = atoms[i];
        if (a.force && used > EPS) newPage();

        // 块间空隙：CSS margin collapse 取 max
        var gap = Math.max(prevBottom, a.marginTop);
        if (used <= EPS) gap = 0;
        prevBottom = a.marginBottom;

        var avail = PAGE_H - used - gap;
        if (avail < 0) { newPage(); gap = 0; avail = PAGE_H; }

        // break-after:avoid（如题头）要求下一个块也必须在本页起头；
        // 下一个块放不下时，Chrome 会把本块一并推到下一页——这里显式模拟。
        var guard = 0;
        while (a.h <= avail + EPS
               && a.avoidAfter
               && !fitsChain(i + 1, avail - a.h)
               && guard < 4) {
          newPage();
          gap = 0;
          avail = PAGE_H;
          guard += 1;
        }

        if (a.h <= avail + EPS) {
          commitStart();
          used += gap + a.h;
          continue;
        }

        // 放不下：整块换页 or 按行拆
        var canSplit = a.splittable && !a.avoid;
        if (!canSplit) {
          newPage();
          commitStart();
          used = a.h;
          continue;
        }

        var capLines = Math.floor((avail + EPS) / a.lineH);
        var rest = a.lines - capLines;
        if (capLines < MIN_LINES) {
          // orphans：留给本页的行太少，整段换页
          newPage();
          commitStart();
          used = a.h;
          continue;
        }
        if (rest < MIN_LINES && rest > 0) {
          // widows：下一页只剩 1 行，本页少放一行
          capLines -= (MIN_LINES - rest);
          if (capLines < MIN_LINES) {
            newPage();
            commitStart();
            used = a.h;
            continue;
          }
          rest = a.lines - capLines;
        }

        commitStart();
        used += gap + capLines * a.lineH;
        var remaining = rest;
        while (remaining > 0) {
          newPage();
          var perPage = Math.floor((PAGE_H + EPS) / a.lineH);
          if (remaining <= perPage) {
            used = remaining * a.lineH;
            remaining = 0;
          } else {
            // 下一页继续拆：同样受 orphans 约束
            var take = perPage;
            var left = remaining - take;
            if (left > 0 && left < MIN_LINES) { take -= (MIN_LINES - left); }
            remaining -= take;
            used = take * a.lineH;
          }
        }
      }
    }

    var wrappers = document.querySelectorAll('.print-page-wrapper');
    var spans = [];   // 调试用：每篇的起止页（排查目录偏差时看 __swsPageDebug）
    for (var i = 0; i < wrappers.length; i++) {
      var w = wrappers[i];
      var walgo = w.getAttribute('data-article-id');
      if (hasClass(w, 'cover-page') || hasClass(w, 'back-page')) {
        placePageType(null, 1);
        continue;
      }
      if (hasClass(w, 'pdf-full-page')) {
        placePageType(walgo, 1);
        continue;
      }
      if (hasClass(w, 'toc-page')) {
        var tocContainer = w.querySelector('.toc-container') || w;
        var tocH = tocContainer.getBoundingClientRect().height;
        var tocPages = Math.max(1, Math.ceil((tocH - EPS) / PAGE_H));
        placePageType(null, tocPages);
        continue;
      }
      if (hasClass(w, 'article-wrapper')) {
        placeAtoms(articleAtoms(w), walgo);
        // 空文章（无标题块也无正文）兜底：至少记在当前页，避免目录缺页码
        if (walgo && !pageMap[walgo]) pageMap[walgo] = page;
        spans.push({ id: walgo, start: pageMap[walgo], end: page });
        continue;
      }
    }

    return { pageMap: pageMap, totalPages: page, spans: spans };
  }

  function apply() {
    var result;
    try {
      result = paginate();
    } catch (e) {
      if (window.console && console.warn) console.warn('[sws-print] 目录页码估算失败，保留预填值', e);
      return;
    }
    try {
      var items = document.querySelectorAll('.toc-item[data-target-id]');
      for (var i = 0; i < items.length; i++) {
        var id = items[i].getAttribute('data-target-id');
        var numEl = items[i].querySelector('.toc-page-number');
        var p = result.pageMap[id];
        if (numEl && p) numEl.textContent = String(p);
      }
      window.__swsPageMap = result.pageMap;
      window.__swsTotalPages = result.totalPages;
      window.__swsPageDebug = result.spans;
    } catch (e2) {
      if (window.console && console.warn) console.warn('[sws-print] 目录页码回填失败', e2);
    }
  }

  function ready() {
    var jobs = [];
    try {
      if (document.fonts && document.fonts.ready) jobs.push(document.fonts.ready.catch(function () {}));
    } catch (e) { /* 忽略 */ }
    var imgs = document.images || [];
    for (var i = 0; i < imgs.length; i++) {
      (function (img) {
        try {
          if (!img.complete) {
            jobs.push(new Promise(function (resolve) {
              img.addEventListener('load', resolve, { once: true });
              img.addEventListener('error', resolve, { once: true });
            }));
          }
        } catch (e) { /* 忽略 */ }
      })(imgs[i]);
    }
    Promise.all(jobs).then(function () {
      // 两帧后测量，确保字体替换与图片解码后的布局已稳定
      requestAnimationFrame(function () { requestAnimationFrame(apply); });
    })['catch'](function () { apply(); });
  }

  if (document.readyState === 'complete') ready();
  else window.addEventListener('load', ready);
})();
`;
}
