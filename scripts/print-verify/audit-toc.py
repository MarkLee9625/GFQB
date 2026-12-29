#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打印版目录页码体检：HTML 目录条目 vs PDF 真实起始页。

用途：打印专用版 HTML 里的目录页码是导出时的「预估值」，headless Chrome 实际分页后
可能偏离。本脚本从 HTML 解析目录（标题 + 目录页码），再在 PDF 文字层里逐页查找标题，
取「目录页之外的最小命中页」作为真实起始页，输出偏差表与摘要。

用法:
    python audit-toc.py <print.html> <print.pdf> [--json out.json]

匹配方法（按任务口径）:
    1. 每页 get_text() 后删掉所有空白字符（含换行、全角空格、零宽字符）再比对；
       标题被排版拆成多行时，去空白后仍能连回一整串。
    2. 标题首次出现的页即真实起始页。
    3. 目录页本身包含全部标题，若直接取「最小命中页」会全部命中目录页，
       故先识别目录页（单页命中 ≥ 3 个标题，或含「页码以实际打印为准」页脚），
       从候选中排除；排除的页号会打印出来，绝不静默。

配套统计（复用 page-map.py 渲染口径）:
    总页数、空白页（墨迹覆盖率 < 1%）、半空页（有文字且墨迹覆盖率 < 35%）、
    纯图片页（无文字且墨迹覆盖率 ≥ 35%）。

退出码: 0 正常；1 参数/文件/解析错误；2 用法错误。
"""
import argparse
import html
import importlib.util
import json
import math
import os
import re
import sys
import time
import unicodedata
from datetime import datetime

# 本脚本会 import 同目录的 page-map.py；禁止写 __pycache__，避免在仓库里留下副产物。
sys.dont_write_bytecode = True

try:
    import fitz  # PyMuPDF
except ModuleNotFoundError:  # pragma: no cover
    print('[audit-toc] 缺依赖 PyMuPDF：请对本解释器执行 pip install PyMuPDF', file=sys.stderr)
    raise SystemExit(1)

# ---- HTML 目录解析 ----
LI_RE = re.compile(r'<li\b[^>]*class\s*=\s*"[^"]*\btoc-item\b[^"]*"[^>]*>(.*?)</li>', re.S | re.I)
TITLE_RE = re.compile(r'<span\b[^>]*class\s*=\s*"[^"]*\btoc-title\b[^"]*"[^>]*>(.*?)</span>', re.S | re.I)
PAGE_RE = re.compile(r'<span\b[^>]*class\s*=\s*"[^"]*\btoc-page-number\b[^"]*"[^>]*>(.*?)</span>', re.S | re.I)
TAG_RE = re.compile(r'<[^>]+>')
ZERO_WIDTH_RE = re.compile(r'[\u200b-\u200f\u202a-\u202e\ufeff]')
WS_RE = re.compile(r'\s+')

# 判定阈值（与 render-sheet.py 保持一致）
BLANK_INK = 0.01          # 墨迹覆盖率 < 1% → 疑似空白页
HALF_INK = 0.35           # 有文字且墨迹覆盖率 < 35% → 疑似半空页
PURE_IMAGE_INK = 0.35     # 无文字且墨迹覆盖率 ≥ 35% → 纯图片页
RENDER_DPI = 60           # page-map.py render_stats 的默认口径


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog='audit-toc.py',
        description='核对打印 HTML 目录页码与 PDF 实际起始页的偏差。',
    )
    parser.add_argument('html', help='打印专用版 HTML 路径')
    parser.add_argument('pdf', help='由该 HTML 打出的 PDF 路径')
    parser.add_argument('--json', dest='json_out', default=None,
                        help='把完整结果（summary + items）写入该 JSON 文件')
    return parser


def clean_fragment(fragment: str) -> str:
    """去标签 → 反转义 → 去零宽字符 → 压缩空白。"""
    text = TAG_RE.sub('', fragment)
    text = html.unescape(text)          # 标题里的 &amp; / &quot; / &#39; 等
    text = ZERO_WIDTH_RE.sub('', text)
    text = WS_RE.sub(' ', text)
    return text.strip()


def parse_toc(html_text: str):
    """从打印 HTML 中提取目录条目，返回 [{'title','toc_page'}]。"""
    items = []
    for match in LI_RE.finditer(html_text):
        block = match.group(1)
        title_match = TITLE_RE.search(block)
        if not title_match:
            continue
        title = clean_fragment(title_match.group(1))
        if not title:
            continue
        toc_page = None
        page_match = PAGE_RE.search(block)
        if page_match:
            digits = re.sub(r'\D', '', clean_fragment(page_match.group(1)))
            if digits:
                toc_page = int(digits)
        items.append({'title': title, 'toc_page': toc_page})
    return items


def norm_text(text: str) -> str:
    """去空白归一化：删掉所有空白与零宽字符，用于跨行标题匹配。"""
    return WS_RE.sub('', ZERO_WIDTH_RE.sub('', text or ''))


def read_pdf_texts(pdf_path: str):
    """逐页 get_text()。抽字失败不中断，记空串并记录错误页。"""
    doc = fitz.open(pdf_path)
    texts, errors = [], {}
    try:
        for i in range(len(doc)):
            try:
                texts.append(doc[i].get_text() or '')
            except Exception as exc:  # 单页损坏不应让整次体检失败
                texts.append('')
                errors[i + 1] = str(exc)
    finally:
        doc.close()
    return texts, errors


def detect_toc_pages(titles_norm, page_norms):
    """识别目录页：单页同时出现多个标题，或含目录页脚标记。

    返回 (目录页集合, 每页命中的标题数列表)。
    """
    unique_titles = [t for t in dict.fromkeys(titles_norm) if t]
    counts = []
    for page_norm in page_norms:
        counts.append(sum(1 for title in unique_titles if title in page_norm))
    toc_pages = {i + 1 for i, count in enumerate(counts) if count >= 3}
    for i, page_norm in enumerate(page_norms):
        if '页码以实际打印为准' in page_norm:
            toc_pages.add(i + 1)
    if not toc_pages and counts:
        # 小目录兜底：命中标题最多的一页，且至少覆盖一半条目
        best = max(range(len(counts)), key=lambda i: counts[i])
        if counts[best] >= max(2, math.ceil(len(unique_titles) / 2)):
            toc_pages.add(best + 1)
    return toc_pages, counts


def diagnose_title(title_norm, page_norms, toc_pages, hit_pages):
    """未命中时的诊断：标题只出现在目录页？哪些页出现了最长前缀/后缀片段？"""
    info = {
        'hit_pages_all': hit_pages,
        'hit_pages_excluding_toc': [p for p in hit_pages if p not in toc_pages],
    }
    if hit_pages and not info['hit_pages_excluding_toc']:
        info['reason'] = '标题只出现在目录页；正文对应页抽不出文字（纯图片页或字体缺 ToUnicode）'
        return info

    all_text = ''.join(page_norms)
    missing_chars = [ch for ch in dict.fromkeys(title_norm) if ch not in all_text]
    if missing_chars:
        info['missing_chars'] = missing_chars[:20]
        info['reason'] = ('标题里有 %d 个字符在整个 PDF 文字层都找不到（字体缺少 ToUnicode 映射，'
                          '或该页是纯图片）：%s' % (len(missing_chars), ''.join(info['missing_chars'])))
        return info

    for length in (12, 10, 8, 6, 4):
        if length > len(title_norm):
            continue
        for where, fragment in (('开头', title_norm[:length]), ('结尾', title_norm[-length:])):
            pages = [i + 1 for i, page_norm in enumerate(page_norms) if fragment in page_norm]
            if pages:
                info['fragment'] = fragment
                info['fragment_where'] = where
                info['fragment_pages'] = pages[:10]
                info['reason'] = ('%s片段「%s」出现在 p%s，标题可能被排版拆行、含连字符，'
                                  '或被图片切成多段' % (where, fragment,
                                                      '、p'.join(str(p) for p in pages[:10])))
                return info

    info['reason'] = '标题文字在 PDF 中完全找不到（对应页可能整页是图片）'
    return info


def load_page_map():
    """按脚本自身位置加载 page-map.py（文件名含连字符，不能直接 import）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(here, 'page-map.py')
    if not os.path.isfile(path):
        return None, '未找到 %s' % path
    try:
        spec = importlib.util.spec_from_file_location('pv_page_map', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    except Exception as exc:  # pragma: no cover
        return None, '加载 page-map.py 失败: %s' % exc
    if not hasattr(module, 'render_stats'):
        return None, 'page-map.py 缺少 render_stats()'
    return module, None


def render_stats_local(pdf_path: str):
    """page-map.py render_stats 的内置副本（同 dpi/灰度/阈值/采样步长）。"""
    import io

    import PIL.Image
    doc = fitz.open(pdf_path)
    stats = []
    try:
        for i in range(len(doc)):
            pix = doc[i].get_pixmap(dpi=RENDER_DPI, colorspace=fitz.csGRAY)
            img = PIL.Image.open(io.BytesIO(pix.tobytes('png')))
            width, height = img.size
            pixels = img.load()
            step = 2
            top, bottom, nonwhite_rows = height, -1, 0
            for y in range(0, height, step):
                row_hit = False
                for x in range(0, width, step):
                    if pixels[x, y] < 250:
                        row_hit = True
                        break
                if row_hit:
                    nonwhite_rows += 1
                    if y < top:
                        top = y
                    if y > bottom:
                        bottom = y
            band_ratio = ((bottom - top + step) / height) if bottom >= 0 else 0.0
            white_ratio = 1.0 - (nonwhite_rows / (height / step))
            stats.append({'band_ratio': round(band_ratio, 4), 'white_ratio': round(white_ratio, 4)})
    finally:
        doc.close()
    return stats


def page_health(pdf_path: str, page_texts):
    """复用 page-map.py 的渲染口径统计空白页 / 半空页 / 纯图片页。"""
    module, error = load_page_map()
    caliber = ''
    stats = None
    if module is not None:
        try:
            stats = module.render_stats(pdf_path, RENDER_DPI)
            caliber = ('page-map.py render_stats（dpi=%d，灰度，隔行隔列 step=2，非白阈值 250）'
                       % RENDER_DPI)
        except Exception as exc:  # 运行期失败退回副本
            error = str(exc)
    if stats is None:
        print('[audit-toc] [WARN] 未能复用 page-map.py（%s），改用内置副本' % error, file=sys.stderr)
        stats = render_stats_local(pdf_path)
        caliber = '内置副本（与 page-map.py render_stats 同口径）'
    if len(stats) != len(page_texts):
        print('[audit-toc] [WARN] 渲染统计页数 %d 与 PDF 页数 %d 不一致'
              % (len(stats), len(page_texts)), file=sys.stderr)

    pages = []
    for i, stat in enumerate(stats):
        ink = min(1.0, max(0.0, 1.0 - float(stat.get('white_ratio', 0.0))))
        text_len = len(page_texts[i].strip()) if i < len(page_texts) else 0
        pages.append({
            'page': i + 1,
            'text_len': text_len,
            'ink_ratio': round(ink, 4),
            'band_ratio': float(stat.get('band_ratio', 0.0)),
        })
    return {
        'total_pages': len(pages),
        'blank_pages': [p['page'] for p in pages if p['ink_ratio'] < BLANK_INK],
        'half_blank_pages': [p['page'] for p in pages
                             if p['text_len'] >= 1 and p['ink_ratio'] < HALF_INK],
        'pure_image_pages': [p['page'] for p in pages
                             if p['text_len'] == 0 and p['ink_ratio'] >= PURE_IMAGE_INK],
        'pages': pages,
        'render_caliber': caliber,
        'render_dpi': RENDER_DPI,
        'thresholds': {'blank_ink': BLANK_INK, 'half_blank_ink': HALF_INK,
                       'pure_image_ink': PURE_IMAGE_INK},
    }


# ---- 终端输出的小工具 ----
def disp_width(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1 for ch in text)


def pad(text: str, width: int, align: str = 'left') -> str:
    gap = max(0, width - disp_width(text))
    if align == 'right':
        return ' ' * gap + text
    return text + ' ' * gap


def truncate_chars(text: str, limit: int = 30) -> str:
    return text if len(text) <= limit else text[:limit - 1] + '…'


def fmt_ranges(nums):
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


def signed(value) -> str:
    if value is None:
        return '?'
    return '+%d' % value if value > 0 else str(value)


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    t_start = time.time()
    html_path = os.path.abspath(args.html)
    pdf_path = os.path.abspath(args.pdf)
    for label, path in (('HTML', html_path), ('PDF', pdf_path)):
        if not os.path.isfile(path):
            print('[audit-toc] %s 不存在: %s' % (label, path), file=sys.stderr)
            return 1

    # ---- 1. HTML 目录 ----
    try:
        with open(html_path, 'rb') as fh:
            html_text = fh.read().decode('utf-8-sig', errors='replace')
    except OSError as exc:
        print('[audit-toc] 读取 HTML 失败: %s' % exc, file=sys.stderr)
        return 1
    toc_items = parse_toc(html_text)
    if not toc_items:
        print('[audit-toc] HTML 里没有解析到 <li class="toc-item"> 目录条目：%s' % html_path,
              file=sys.stderr)
        return 1

    # ---- 2. PDF 文字层 ----
    try:
        page_texts, extract_errors = read_pdf_texts(pdf_path)
    except Exception as exc:
        print('[audit-toc] 打开 PDF 失败: %s' % exc, file=sys.stderr)
        return 1
    total_pages = len(page_texts)
    if total_pages == 0:
        print('[audit-toc] PDF 没有任何页面: %s' % pdf_path, file=sys.stderr)
        return 1
    page_norms = [norm_text(text) for text in page_texts]
    titles_norm = [norm_text(item['title']) for item in toc_items]

    # ---- 3. 排除目录页 ----
    toc_pages, toc_hit_counts = detect_toc_pages(titles_norm, page_norms)
    excluded_text = '、'.join('p%d' % p for p in sorted(toc_pages)) or '无'

    # ---- 4. 逐条匹配 ----
    items = []
    for index, (item, title_norm) in enumerate(zip(toc_items, titles_norm), 1):
        hit_pages = ([i + 1 for i, page_norm in enumerate(page_norms) if title_norm in page_norm]
                     if title_norm else [])
        candidates = [p for p in hit_pages if p not in toc_pages]
        actual_page = min(candidates) if candidates else None
        toc_page = item['toc_page']
        deviation = (actual_page - toc_page) if (actual_page is not None and toc_page is not None) else None
        entry = {
            'index': index,
            'title': item['title'],
            'toc_page': toc_page,
            'actual_page': actual_page,
            'deviation': deviation,
            'matched': actual_page is not None,
            'hit_pages_all': hit_pages,
            'hit_pages_excluding_toc': candidates,
        }
        if actual_page is None:
            entry['diagnostics'] = diagnose_title(title_norm, page_norms, toc_pages, hit_pages)
        items.append(entry)

    matched = [it for it in items if it['matched']]
    missing = [it for it in items if not it['matched']]
    deviations = [abs(it['deviation']) for it in matched if it['deviation'] is not None]
    max_abs = max(deviations) if deviations else None
    mean_abs = round(sum(deviations) / len(deviations), 2) if deviations else None
    max_item = next((it for it in matched if it['deviation'] is not None
                     and abs(it['deviation']) == max_abs), None)
    over_one = [it for it in matched
                if it['deviation'] is not None and abs(it['deviation']) > 1]
    hit_rate = len(matched) / len(items) if items else 0.0

    # ---- 5. 打印逐条表格 ----
    print('=== 打印版目录页码体检 ===')
    print('HTML: %s（目录条目 %d 条）' % (html_path, len(items)))
    print('PDF : %s（共 %d 页）' % (pdf_path, total_pages))
    if toc_pages:
        print('目录页检测: %s —— 这 %d 页本身会命中全部标题，已从「真实起始页」候选中排除'
              % (excluded_text, len(toc_pages)))
    else:
        print('目录页检测: 无（未发现同时含多个标题的页面）')
    if extract_errors:
        print('抽字失败页: %s' % fmt_ranges(sorted(extract_errors)))
    print()

    headers = ['序号', '标题', '目录页', '实际页', '偏差']
    aligns = ['right', 'left', 'right', 'right', 'right']
    rows = []
    for it in items:
        rows.append([
            str(it['index']),
            truncate_chars(it['title'], 30),
            str(it['toc_page']) if it['toc_page'] is not None else '?',
            str(it['actual_page']) if it['actual_page'] is not None else '?',
            signed(it['deviation']) if it['matched'] else '?',
        ])
    widths = [max([disp_width(h)] + [disp_width(r[i]) for r in rows])
              for i, h in enumerate(headers)]
    sep = '  '
    print(sep.join(pad(h, widths[i], aligns[i]) for i, h in enumerate(headers)))
    print(sep.join('-' * widths[i] for i in range(len(headers))))
    for row in rows:
        print(sep.join(pad(row[i], widths[i], aligns[i]) for i in range(len(headers))))

    # ---- 6. 未命中诊断 ----
    if missing:
        print()
        print('未命中诊断（共 %d 条）:' % len(missing))
        for it in missing:
            diag = it.get('diagnostics', {})
            print('  第 %d 项「%s」：目录 p%s' % (it['index'], it['title'], it['toc_page']))
            print('      原因: %s' % diag.get('reason', '未知'))
            if diag.get('hit_pages_all'):
                print('      标题命中页（含目录页）: %s'
                      % '、'.join('p%d' % p for p in diag['hit_pages_all']))

    # ---- 7. 摘要 ----
    print()
    print('========== 摘要 ==========')
    print('目录条目数: %d' % len(items))
    print('命中数: %d / %d（命中率 %.1f%%）' % (len(matched), len(items), hit_rate * 100))
    if max_abs is not None:
        title_hint = ''
        if max_item is not None:
            title_hint = '（第 %d 项「%s」）' % (max_item['index'],
                                               truncate_chars(max_item['title'], 20))
        print('偏差（实际页 - 目录页）: 最大绝对值 %d 页%s，平均绝对值 %.2f 页'
              % (max_abs, title_hint, mean_abs))
    else:
        print('偏差: 无可统计样本')
    print('偏差 > 1 页: %d 项' % len(over_one))
    for it in over_one:
        print('  第 %d 项  %s（目录 %s -> 实际 %s，%s）'
              % (it['index'], truncate_chars(it['title'], 30), it['toc_page'],
                 it['actual_page'], signed(it['deviation'])))
    if missing:
        print('未命中标题:')
        for it in missing:
            print('  第 %d 项  %s（目录 p%s）'
                  % (it['index'], truncate_chars(it['title'], 30), it['toc_page']))
    else:
        print('未命中标题: 无')

    # ---- 8. 空白页 / 半空页（page-map 口径） ----
    health = page_health(pdf_path, page_texts)
    print('空白页（墨迹覆盖率 < %g%%）: %d 页 -> %s'
          % (BLANK_INK * 100, len(health['blank_pages']), fmt_ranges(health['blank_pages'])))
    print('半空页（文本 >= 1 且墨迹覆盖率 < %g%%）: %d 页 -> %s'
          % (HALF_INK * 100, len(health['half_blank_pages']), fmt_ranges(health['half_blank_pages'])))
    print('纯图片页（文本 = 0 且墨迹覆盖率 >= %g%%）: %d 页 -> %s'
          % (PURE_IMAGE_INK * 100, len(health['pure_image_pages']),
             fmt_ranges(health['pure_image_pages'])))
    print('渲染统计口径: %s' % health['render_caliber'])
    if hit_rate < 0.70:
        print()
        print('[audit-toc] [WARN] 命中率 %.1f%% 低于 70%%，请检查上面的「未命中诊断」；'
              '常见原因：标题被拆行、字体缺 ToUnicode、对应页是纯图片。' % (hit_rate * 100))
    else:
        print()
        print('[audit-toc] [OK] 命中率 %.1f%%，达到 70%% 门槛。' % (hit_rate * 100))

    # ---- 9. JSON ----
    summary = {
        'total_items': len(items),
        'matched': len(matched),
        'missing': len(missing),
        'hit_rate': round(hit_rate, 4),
        'total_pages': total_pages,
        'toc_pages': sorted(toc_pages),
        'toc_page_hit_counts': toc_hit_counts,
        'max_abs_deviation': max_abs,
        'mean_abs_deviation': mean_abs,
        'max_deviation_item': (max_item['index'] if max_item else None),
        'over_one_page_count': len(over_one),
        'over_one_page': [{'index': it['index'], 'title': it['title'],
                           'toc_page': it['toc_page'], 'actual_page': it['actual_page'],
                           'deviation': it['deviation']} for it in over_one],
        'missing_titles': [{'index': it['index'], 'title': it['title'],
                            'toc_page': it['toc_page'],
                            'diagnostics': it.get('diagnostics', {})} for it in missing],
        'blank_pages': health['blank_pages'],
        'half_blank_pages': health['half_blank_pages'],
        'pure_image_pages': health['pure_image_pages'],
        'render_caliber': health['render_caliber'],
        'render_dpi': health['render_dpi'],
        'thresholds': health['thresholds'],
        'elapsed_sec': round(time.time() - t_start, 2),
    }
    if args.json_out:
        json_path = os.path.abspath(args.json_out)
        payload = {
            'generated_at': datetime.now().astimezone().isoformat(timespec='seconds'),
            'html': html_path,
            'pdf': pdf_path,
            'summary': summary,
            'items': items,
            'pages': health['pages'],
        }
        try:
            os.makedirs(os.path.dirname(json_path), exist_ok=True)
            with open(json_path, 'w', encoding='utf-8') as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=2)
            print('JSON: %s（summary + %d 条 items + 逐页统计）' % (json_path, len(items)))
        except OSError as exc:
            print('[audit-toc] 写 JSON 失败: %s' % exc, file=sys.stderr)
            return 1

    print('耗时: %.2fs' % (time.time() - t_start))
    return 0


if __name__ == '__main__':
    sys.exit(main())
