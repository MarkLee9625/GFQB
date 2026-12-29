# -*- coding: utf-8 -*-
"""打印版面体检：逐页「正文墨迹底部留白」统计（版面前后对比用）。

口径：
- 只看有文字的页面（纯图片页另计：它们是 PDF 光栅整页，不分页不留白）；
- 逐行扫描 dpi=40 灰度图，找非白像素行；
- 页眉区（顶部 12%）与页脚区（底部 8%，页码）不计入正文；
- bottom_gap = 正文最后一行墨迹到页脚区上沿的空白占整页高度的比例；
  半空页判定：bottom_gap >= 0.20（即正文结束后还有两成页高以上的空白）。
"""
import io
import sys

import fitz
import PIL.Image

DPI = 40
HEADER = 0.12
FOOTER = 0.08


def page_rows(page):
    pix = page.get_pixmap(dpi=DPI, colorspace=fitz.csGRAY)
    img = PIL.Image.open(io.BytesIO(pix.tobytes('png')))
    w, h = img.size
    px = img.load()
    ink_rows = []
    for y in range(0, h, 2):
        for x in range(0, w, 3):
            if px[x, y] < 245:
                ink_rows.append(y)
                break
    return h, ink_rows


def scan(path, label):
    doc = fitz.open(path)
    text_pages = []
    image_pages = 0
    for i in range(len(doc)):
        page = doc[i]
        text = (page.get_text() or '').strip()
        if not text:
            image_pages += 1
            continue
        h, rows = page_rows(page)
        body_top = int(h * HEADER)
        body_bottom = int(h * (1 - FOOTER))
        body = [y for y in rows if body_top <= y <= body_bottom]
        if not body:
            gap = 1.0
            used = 0.0
        else:
            used = (max(body) - body_top) / (body_bottom - body_top)
            gap = 1.0 - used
        text_pages.append({'page': i + 1, 'gap': gap, 'used': used, 'text': len(text)})
    half = [p for p in text_pages if p['gap'] >= 0.20]
    worst = sorted(text_pages, key=lambda p: -p['gap'])[:6]
    avg_gap = sum(p['gap'] for p in text_pages) / max(1, len(text_pages))
    print(f'== {label}: {len(doc)} 页 | 文字页 {len(text_pages)} | 纯图页 {image_pages}')
    print(f'   文字页平均底部留白 {avg_gap * 100:.1f}% | 半空页(≥20%) {len(half)} 页 '
          f'({len(half) * 100 // max(1, len(text_pages))}%)')
    print('   最空几页: ' + ', '.join(f"p{p['page']}={p['gap'] * 100:.0f}%" for p in worst))
    return text_pages


if __name__ == '__main__':
    args = sys.argv[1:]
    for idx in range(0, len(args), 2):
        scan(args[idx], args[idx + 1] if idx + 1 < len(args) else '')
