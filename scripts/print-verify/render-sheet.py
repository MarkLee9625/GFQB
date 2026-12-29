#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打印 PDF 版面体检：渲染「联系表」PNG + 逐页墨迹统计。

把每页渲染成小缩略图拼成一张联系表（每页左上角标页码、页与页之间留白边），
用于人工快速翻看 100+ 页的打印版 PDF；同时向 stdout 输出逐页文字量与墨迹指标，
并汇总疑似空白页 / 半空页 / 纯图片页。

用法:
    python render-sheet.py <pdf> <out.png> [--dpi 30] [--cols 8] [--from 1] [--to N]

参数:
    <pdf>      输入 PDF（相对路径按当前工作目录解析）
    <out.png>  联系表输出路径（父目录不存在时自动创建）
    --dpi      每页缩略图渲染 DPI，默认 30；越大越清晰也越慢
    --cols     每行放几页，默认 8
    --from     起始页（1 起，含），默认 1
    --to       结束页（含），默认最后一页

逐页统计口径:
    文本字符数     PyMuPDF get_text() 去首尾空白后的长度（纯图片页为 0）
    墨迹覆盖率     采样行中「存在非白像素」的行占比（非白 = 灰度 < 250）
    墨迹纵向带比   非白像素最上/最下行的纵向跨度 / 页高

性能: 118 页 / 59MB 样本在 dpi 25 下约 3 秒（低 dpi 渲染 + 隔行隔列采样）。
"""
import argparse
import os
import sys
import time
import unicodedata

try:
    import fitz  # PyMuPDF
except ModuleNotFoundError:  # pragma: no cover
    print('[render-sheet] 缺依赖 PyMuPDF：请对本解释器执行 pip install PyMuPDF', file=sys.stderr)
    raise SystemExit(3)

try:
    from PIL import Image, ImageDraw, ImageFont
except ModuleNotFoundError:  # pragma: no cover
    print('[render-sheet] 缺依赖 Pillow：请对本解释器执行 pip install Pillow', file=sys.stderr)
    raise SystemExit(3)

# 单个采样单元格（像素）的总量上限，防止 dpi/页数过大把内存打爆。
MAX_SHEET_PIXELS = 80_000_000


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog='render-sheet.py',
        description='把 PDF 每页渲染成缩略图拼成联系表，并输出逐页墨迹统计。',
        add_help=True,
    )
    parser.add_argument('pdf', help='输入 PDF 路径')
    parser.add_argument('out', help='联系表 PNG 输出路径')
    parser.add_argument('--dpi', type=int, default=30, help='缩略图渲染 DPI（默认 30）')
    parser.add_argument('--cols', type=int, default=8, help='每行页数（默认 8）')
    parser.add_argument('--from', dest='page_from', type=int, default=1, help='起始页，1 起（默认 1）')
    parser.add_argument('--to', dest='page_to', type=int, default=None, help='结束页，含（默认最后一页）')
    return parser


def load_font(size: int):
    """取一个可缩放的拉丁字体（页码只需要数字）；失败则退回 Pillow 内置字体。"""
    for name in ('arial.ttf', 'segoeui.ttf', 'DejaVuSans.ttf'):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)  # Pillow >= 10.1 支持指定字号
    except TypeError:  # pragma: no cover
        return ImageFont.load_default()


def page_ink(gray: 'Image.Image', step: int = 2):
    """按 page-map.py 的渲染口径统计：灰度、隔行隔列、非白阈值 250。

    返回 (墨迹覆盖率, 墨迹纵向带比)：
      墨迹覆盖率 = 命中非白像素的采样行数 / 采样行总数
      墨迹纵向带比 = (最下命中行 - 最上命中行 + step) / 页高，封顶 1.0
    """
    width, height = gray.size
    pixels = gray.load()
    ys = range(0, height, step)
    xs = range(0, width, step)
    hit_rows = 0
    top, bottom = height, -1
    for y in ys:
        hit = False
        for x in xs:
            if pixels[x, y] < 250:
                hit = True
                break
        if hit:
            hit_rows += 1
            if y < top:
                top = y
            if y > bottom:
                bottom = y
    total_rows = len(range(0, height, step)) or 1
    ink_ratio = hit_rows / total_rows
    band = ((bottom - top + step) / height) if bottom >= 0 else 0.0
    return ink_ratio, min(band, 1.0)


def disp_width(text: str) -> int:
    """按终端显示宽度算（CJK 全角算 2 列），只用于表格对齐。"""
    return sum(2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1 for ch in text)


def pad(text: str, width: int, align: str = 'left') -> str:
    gap = max(0, width - disp_width(text))
    if align == 'right':
        return ' ' * gap + text
    if align == 'center':
        left = gap // 2
        return ' ' * left + text + ' ' * (gap - left)
    return text + ' ' * gap


def fmt_ranges(nums):
    """把页号列表压成「3-5、9、12-14」形式，长样本更好读。"""
    if not nums:
        return '无'
    nums = sorted(nums)
    parts = []
    start = prev = nums[0]
    for n in nums[1:]:
        if n == prev + 1:
            prev = n
        else:
            parts.append(str(start) if start == prev else '%d-%d' % (start, prev))
            start = prev = n
    parts.append(str(start) if start == prev else '%d-%d' % (start, prev))
    return '、'.join(parts)


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    t_start = time.time()

    pdf_path = os.path.abspath(args.pdf)
    out_path = os.path.abspath(args.out)
    if not os.path.isfile(pdf_path):
        print('[render-sheet] 输入 PDF 不存在: %s' % pdf_path, file=sys.stderr)
        return 2
    if args.dpi < 8 or args.dpi > 200:
        print('[render-sheet] --dpi 允许范围 8~200', file=sys.stderr)
        return 2
    if args.cols < 1 or args.cols > 50:
        print('[render-sheet] --cols 允许范围 1~50', file=sys.stderr)
        return 2

    doc = fitz.open(pdf_path)
    total = len(doc)
    if total == 0:
        print('[render-sheet] PDF 没有任何页面: %s' % pdf_path, file=sys.stderr)
        return 2
    page_from = max(1, args.page_from)
    page_to = total if args.page_to is None else min(args.page_to, total)
    if page_from > page_to:
        print('[render-sheet] 页范围为空：--from %d > --to %d（PDF 共 %d 页）'
              % (page_from, page_to, total), file=sys.stderr)
        return 2

    # 预判联系表尺寸，避免高 dpi + 大页数把内存打爆。
    probe = doc[page_from - 1].get_pixmap(dpi=args.dpi, colorspace=fitz.csGRAY)
    thumb_w, thumb_h = probe.width, probe.height
    n_pages = page_to - page_from + 1
    font_size = max(10, min(18, int(round(args.dpi * 0.5))))
    label_h = font_size + 4
    gap = max(4, int(round(args.dpi * 0.25)))
    margin = gap
    rows = (n_pages + args.cols - 1) // args.cols
    sheet_w = margin * 2 + args.cols * thumb_w + (args.cols - 1) * gap
    sheet_h = margin * 2 + rows * (thumb_h + label_h) + (rows - 1) * gap
    if sheet_w * sheet_h > MAX_SHEET_PIXELS:
        print('[render-sheet] 联系表预计 %dx%d 像素，超过内存保护上限（%d 万像素）；'
              '请降低 --dpi / --cols 或缩小 --from~--to 范围'
              % (sheet_w, sheet_h, MAX_SHEET_PIXELS // 10_000), file=sys.stderr)
        return 2

    # ---- 逐页渲染 + 统计 ----
    thumbs = []
    rows_data = []
    for pno in range(page_from, page_to + 1):
        page = doc[pno - 1]
        try:
            text_len = len((page.get_text() or '').strip())
        except Exception as exc:  # 抽字失败不致命，记为 -1 便于人工识别
            text_len = -1
            print('[render-sheet] 第 %d 页抽字失败: %s' % (pno, exc), file=sys.stderr)
        pix = page.get_pixmap(dpi=args.dpi, colorspace=fitz.csRGB)
        img = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
        ink, band = page_ink(img.convert('L'))
        marker = ''
        if text_len == 0 and ink >= 0.35:
            marker = '纯图'
        elif ink < 0.01:
            marker = '空白?'
        elif text_len >= 1 and ink < 0.35:
            marker = '半空?'
        rows_data.append({'page': pno, 'text_len': text_len, 'ink': ink,
                          'band': band, 'marker': marker})
        thumbs.append((pno, img))
        if pno % 25 == 0 or pno == page_to:
            print('[render-sheet] 已渲染 %d/%d 页  %.1fs'
                  % (pno - page_from + 1, n_pages, time.time() - t_start), file=sys.stderr)
    doc.close()

    # ---- 拼联系表 ----
    t_sheet = time.time()
    cell_w = max(img.width for _, img in thumbs)
    cell_h = max(img.height for _, img in thumbs)
    gap = max(4, int(round(args.dpi * 0.25)))
    margin = gap
    rows = (len(thumbs) + args.cols - 1) // args.cols
    sheet_w = margin * 2 + args.cols * cell_w + (args.cols - 1) * gap
    sheet_h = margin * 2 + rows * (cell_h + label_h) + (rows - 1) * gap
    sheet = Image.new('RGB', (sheet_w, sheet_h), (255, 255, 255))  # 白底 = 页间白边
    draw = ImageDraw.Draw(sheet)
    font = load_font(font_size)
    for k, (pno, img) in enumerate(thumbs):
        r, c = divmod(k, args.cols)
        x = margin + c * (cell_w + gap)
        y = margin + r * (cell_h + label_h + gap)
        draw.text((x + 2, y + 1), str(pno), font=font, fill=(170, 0, 0))
        sheet.paste(img, (x, y + label_h))
        draw.rectangle([x, y + label_h, x + img.width - 1, y + label_h + img.height - 1],
                       outline=(185, 185, 185))
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    sheet.save(out_path)
    print('[render-sheet] 联系表已写入 %s（%dx%d px，%d 页/行，耗时 %.2fs）'
          % (out_path, sheet.width, sheet.height, args.cols, time.time() - t_sheet),
          file=sys.stderr)

    # ---- 逐页统计表 ----
    headers = ['页码', '文本字符', '墨迹覆盖率', '墨迹纵向带比', '标记']
    aligns = ['right', 'right', 'right', 'right', 'left']
    table = []
    for row in rows_data:
        table.append([
            str(row['page']),
            str(row['text_len']),
            '%.2f%%' % (row['ink'] * 100),
            '%.2f%%' % (row['band'] * 100),
            row['marker'],
        ])
    widths = []
    for i, h in enumerate(headers):
        widths.append(max([disp_width(h)] + [disp_width(line[i]) for line in table]))
    sep = '  '
    print()
    print(sep.join(pad(h, widths[i], aligns[i]) for i, h in enumerate(headers)))
    print(sep.join('-' * widths[i] for i in range(len(headers))))
    for line in table:
        print(sep.join(pad(line[i], widths[i], aligns[i]) for i in range(len(headers))))

    # ---- 摘要 ----
    blank = [r['page'] for r in rows_data if r['ink'] < 0.01]
    half = [r['page'] for r in rows_data if r['text_len'] >= 1 and r['ink'] < 0.35]
    pure_image = [r['page'] for r in rows_data if r['text_len'] == 0 and r['ink'] >= 0.35]
    elapsed = time.time() - t_start
    print()
    print('========== 摘要 ==========')
    print('PDF 总页数: %d（本次统计 %d-%d 页，共 %d 页）' % (total, page_from, page_to, n_pages))
    print('联系表: %s（%dx%d px）' % (out_path, sheet_w, sheet_h))
    print('疑似空白页（墨迹覆盖率 < 1%%）: %d 页 -> %s'
          % (len(blank), fmt_ranges(blank)))
    print('疑似半空页（文本 >= 1 且墨迹覆盖率 < 35%%）: %d 页 -> %s'
          % (len(half), fmt_ranges(half)))
    print('纯图片页（文本 = 0 且墨迹覆盖率 >= 35%%）: %d 页 -> %s'
          % (len(pure_image), fmt_ranges(pure_image)))
    print('耗时: %.2fs' % elapsed)
    return 0


if __name__ == '__main__':
    sys.exit(main())
