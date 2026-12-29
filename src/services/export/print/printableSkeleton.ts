import { SHARED_STYLES, MAGAZINE_STYLES, MISC_STYLES, SEASONAL_STYLES } from '../assets';
import { getJournalStyles, type JournalMeta } from './journalStyles';
import { getPaginatorScript } from './tocPaginator';

export function getPrintableSkeleton(options: {
    contentHtml: string;
    /** 浏览器标签与另存 PDF 默认文件名来源 */
    title?: string;
    /** 页眉用的刊物信息（刊名/期号/日期），缺省用「工法情报」 */
    meta?: JournalMeta;
}) {
    const docTitle = (options.title || '打印专用版 - 工法情报').replace(/</g, '').slice(0, 120);
    return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <title>${docTitle}</title>
    <style>
        ${SHARED_STYLES}
        ${MAGAZINE_STYLES}
        ${MISC_STYLES}
        ${SEASONAL_STYLES}

        /* ============================================================
           期刊式打印版式（v3）：A4 版心、页眉页脚、连续排版。
           放在最后以便覆盖上面的网页/杂志样式。
           ============================================================ */
        ${getJournalStyles(options.meta)}

        /* 封面/封底内根在屏幕上撑满一张纸（原 min-height:100vh 会随窗口高度漂移） */
        .print-page-wrapper.cover-page .cover-root,
        .print-page-wrapper.cover-page .magazine-cover,
        .print-page-wrapper.back-page .normal-back-root,
        .print-page-wrapper.back-page .magazine-back-cover {
            min-height: 100% !important;
            height: 100% !important;
        }

        /* ------- 屏幕预览工具条（打印时由 .no-print 隐藏） ------- */
        .print-toolbar {
            box-sizing: border-box;
            width: 210mm;
            max-width: calc(100% - 24px);
            margin: 18px auto 16px;
            padding: 14px 20px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 18px;
            background: #ffffff;
            border-left: 4px solid #005596;
            border-radius: 2px;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
            font-family: "PingFang SC", "Microsoft YaHei", sans-serif;
        }
        .print-toolbar-main { flex: 1 1 auto; min-width: 0; }
        .print-toolbar-title {
            font-size: 15px;
            font-weight: 700;
            color: #111;
            letter-spacing: 0.02em;
            margin-bottom: 4px;
        }
        .print-toolbar-desc {
            font-size: 12px;
            line-height: 1.7;
            color: #5b6472;
        }
        .print-toolbar-desc b { color: #005596; }
        .print-btn {
            flex: 0 0 auto;
            padding: 10px 20px;
            border: 0;
            border-radius: 2px;
            background: #005596;
            color: #fff;
            font-size: 13px;
            font-weight: 700;
            letter-spacing: 0.04em;
            cursor: pointer;
            white-space: nowrap;
        }
        .print-btn:hover { background: #00457a; }
    </style>
</head>
<body class="print-all">
    <div class="print-toolbar no-print">
        <div class="print-toolbar-main">
            <div class="print-toolbar-title">打印专用版 · A4 预览</div>
            <div class="print-toolbar-desc">
                页眉为刊名与期号，页脚为页码；正文连续排版，文章之间以细线分隔。
                点右侧按钮后，在打印对话框把<b>纸张设为 A4</b>、<b>边距选「默认」</b>、
                <b>勾选「背景图形」</b>，目标选「另存为 PDF」。目录页码会在字体与图片就绪后自动校准。
            </div>
        </div>
        <button type="button" class="print-btn" onclick="window.print()">导出 PDF / 打印</button>
    </div>

    ${options.contentHtml}

    <script>
        ${getPaginatorScript()}
    </script>
</body>
</html>`;
}
