# -*- coding: utf-8 -*-
"""目录页码准确性体检：把「打印进 PDF 的目录页码」与「文章在 PDF 里的真实起始页」逐条对比。

用法：
    python toc-accuracy.py <print.pdf> [<print.pdf.toc.json>] [--json out.json]

输入：
- PDF：print-pdf-cdp.mjs 打出来的产物；
- toc.json：print-pdf-cdp.mjs 自动落盘的目录页码快照（缺省取 <pdf>.toc.json）。
  若快照不存在，退回从 PDF 目录页文字里抽取页码（drawing 顺序为 标题→点线→页码）。

判定：
- 目录页（含 3 条以上标题的页）不参与「实际起始页」候选，否则会全部自命中；
- 归一化 = 去 HTML 标签 → 去零宽字符 → 删除全部空白（中文排版会折行）；
- 实际起始页 = 归一化文本里首次出现该标题的页（取最小页号）。
"""
import io
import json
import os
import re
import sys

import fitz


def norm(text: str) -> str:
    if not text:
        return ''
    text = re.sub(r'<[^>]+>', '', text)
    text = text.replace('\u200b', '').replace('\ufeff', '')
    return re.sub(r'\s+', '', text)


def load_items(pdf_path: str, toc_json: str):
    if toc_json and os.path.exists(toc_json):
        with io.open(toc_json, encoding='utf-8') as f:
            data = json.load(f)
        items = [{'id': i[0], 'title': i[1], 'toc': int(i[2]) if i[2] else None}
                 for i in data.get('items') or [] if i and i[1]]
        return items, data
    # 退回：从 PDF 目录页抽（标题与页码按绘制顺序成对出现）
    doc = fitz.open(pdf_path)
    best = None
    for pno in range(min(4, len(doc))):
        text = doc[pno].get_text()
        hits = sum(1 for line in text.splitlines() if len(norm(line)) > 8)
        if hits >= 3 and (best is None or hits > best[1]):
            best = (pno, hits)
    if best is None:
        return [], {}
    lines = [ln.strip() for ln in doc[best[0]].get_text().splitlines()]
    items = []
    pending = None
    for ln in lines:
        if re.fullmatch(r'\d{1,3}', ln) and pending:
            items.append({'id': None, 'title': pending, 'toc': int(ln)})
            pending = None
        elif len(norm(ln)) > 6 and not re.fullmatch(r'\d{1,3}', ln):
            pending = ln
    return items, {'totalPages': len(doc), 'source': 'pdf-toc-page'}


def main(argv):
    if len(argv) < 2:
        print('用法: python toc-accuracy.py <print.pdf> [<print.pdf.toc.json>] [--json out.json]')
        return 2
    pdf_path = argv[1]
    toc_json = argv[2] if len(argv) > 2 and not argv[2].startswith('-') else pdf_path + '.toc.json'
    out_json = None
    if '--json' in argv:
        out_json = argv[argv.index('--json') + 1]

    items, meta = load_items(pdf_path, toc_json)
    if not items:
        print('[toc-accuracy] 没有读到目录条目')
        return 2

    doc = fitz.open(pdf_path)
    pages = [norm(doc[i].get_text()) for i in range(len(doc))]

    # 目录页：命中 >= 3 条标题的页
    toc_pages = set()
    for pno, text in enumerate(pages):
        hit = sum(1 for it in items if norm(it['title']) and norm(it['title']) in text)
        if hit >= 3:
            toc_pages.add(pno + 1)

    rows = []
    for it in items:
        key = norm(it['title'])
        actual = None
        for pno, text in enumerate(pages):
            if (pno + 1) in toc_pages:
                continue
            if key and key in text:
                actual = pno + 1
                break
        delta = (actual - it['toc']) if (actual is not None and it['toc'] is not None) else None
        rows.append({'title': it['title'], 'toc_page': it['toc'], 'actual_page': actual, 'delta': delta})

    deltas = [abs(r['delta']) for r in rows if r['delta'] is not None]
    missing = [r['title'] for r in rows if r['actual_page'] is None]
    bad = [r for r in rows if r['delta'] is not None and abs(r['delta']) > 1]
    summary = {
        'pdf': pdf_path,
        'total_pages': len(doc),
        'toc_pages': sorted(toc_pages),
        'items': len(rows),
        'matched': len(deltas),
        'max_abs_delta': max(deltas) if deltas else None,
        'mean_abs_delta': round(sum(deltas) / len(deltas), 2) if deltas else None,
        'over_1_page': len(bad),
        'missing': missing,
        'snapshot_total_pages': meta.get('totalPages'),
    }

    print(f"=== {os.path.basename(pdf_path)}  共 {len(doc)} 页 | 目录页 {summary['toc_pages']} ===")
    print(f"目录条目 {summary['items']}，命中 {summary['matched']}")
    if deltas:
        print(f"偏差绝对值：最大 {summary['max_abs_delta']} 页，平均 {summary['mean_abs_delta']} 页，"
              f"偏差 >1 页的 {summary['over_1_page']} 条")
    if missing:
        print(f"未命中 {len(missing)} 条：{missing[:5]}")
    print(f"{'#':>3}  {'目录':>4}  {'实际':>4}  {'偏差':>4}  标题")
    for idx, r in enumerate(rows, 1):
        d = '' if r['delta'] is None else (f"{r['delta']:+d}" if r['delta'] else '0')
        print(f"{idx:3d}  {str(r['toc_page']):>4}  {str(r['actual_page']):>4}  {d:>4}  {r['title'][:46]}")

    if out_json:
        with io.open(out_json, 'w', encoding='utf-8') as f:
            json.dump({'summary': summary, 'items': rows}, f, ensure_ascii=False, indent=2)
        print(f'\n[toc-accuracy] JSON -> {out_json}')

    # 纯 PDF 文章没有标题文字层（正文是整页光栅），抽不到「实际起始页」属正常：
    # 只要能匹配上至少 3 条、且这些条目偏差都 ≤1 页，即判定通过。
    ok = (summary['matched'] >= 3
          and summary['max_abs_delta'] is not None
          and summary['max_abs_delta'] <= 1)
    if missing:
        print(f"（未命中多为纯光栅篇：正文无文字层，标题只出现在目录页）")
    print('[PASS] 目录页码与真实分页一致（≤1 页）' if ok else '[WARN] 目录页码存在偏差，需检查分页估算')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    sys.exit(main(sys.argv))
