# -*- coding: utf-8 -*-
"""从整刊打印 PDF 摘出「样张」：封面、目录、正文首页，以及一篇影印篇的导读页。

用法：
    python make-sample.py <issue3.print.pdf> <out.pdf> [--pages 1,2,3,4,50]

默认页（自动探测）：1 封面、2 目录、3 卷首语、4 首篇正文，外加「有摘要、下一页是无文字光栅页」
的第一个导读页（第 3 期落在第 50 页附近）。自动探测失败时退回 1,2,3,4。
"""
import sys

import fitz


def detect_intro_page(doc):
    """首个「摘要页 → 下一页是纯图页」的页，按 1 起算。"""
    for i in range(4, len(doc) - 1):
        text = doc[i].get_text() or ''
        next_text = doc[i + 1].get_text() or ''
        if '摘要' in text and not next_text.strip():
            return i + 1
    return None


def main(argv):
    if len(argv) < 3:
        print('用法: python make-sample.py <input.pdf> <output.pdf> [--pages 1,2,3,4,50]')
        return 2
    src, out = argv[1], argv[2]
    doc = fitz.open(src)

    if '--pages' in argv:
        pages = [int(x) for x in argv[argv.index('--pages') + 1].split(',') if x.strip()]
    else:
        pages = [1, 2, 3, 4]
        intro = detect_intro_page(doc)
        if intro:
            pages.append(intro)

    result = fitz.open()
    for p in pages:
        if 1 <= p <= len(doc):
            result.insert_pdf(doc, from_page=p - 1, to_page=p - 1)
    result.save(out)
    print(f'样张 {len(result)} 页（{pages}） -> {out}')
    return 0


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    sys.exit(main(sys.argv))
