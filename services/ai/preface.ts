/**
 * AI 卷首语模块 - 导读上下文组装与卷首语 HTML 生成
 * 提示词 2026-12-29 更新：对齐《工法情报》刊名与期刊版 v3 版面（正文只用 p / h2 / strong），
 * 明确按主题归并、事实与数字口径、字数控制与禁用 Markdown 等约束。
 */

import { extractAbstractFromPdf } from '../../src/services/pdf/index';
import { resolveArticlesMediaData } from '../mediaStore';
import {
    callDeepSeekAPI,
    cleanHtmlResponse,
    warnIfLengthOff,
    REASONER_MODEL,
    type ArticleContextInput,
} from './client';

/** 上下文总量上限（deepseek-flash 上下文 1M，12 万字符安全） */
const MAX_CONTEXT_LENGTH = 120000;
const MAX_ARTICLE_TEXT = 15000;
const MAX_PDF_TEXT = 20000;

/**
 * 卷首语（本期导读）系统提示词。
 * 文章总标题由外层以 h1 渲染（「本期导读 / 卷首语」），正文只允许 p / h2 / strong，
 * 与期刊式打印版面 v3 的层级对齐（h2 = 12.5pt 节标题）。
 * 2026-12-29 用户要求：字数放宽，不写流水账，要统筹全部文章、梳理现状与发展脉络。
 * 字数目标 1000-1400（约 1200 字为宜）；warnIfLengthOff 用较宽的 900-1600 区间做告警，只提示不阻断。
 */
export const FOREWORD_SYSTEM_PROMPT = `你是一名船舶制造与海洋工程装备领域的技术主编，请为《工法情报》撰写本期卷首语（本期导读）。

### 【输入说明】
- 用户消息列出本期收录的文章材料，每篇以【文章 N】标注编号，包含标题、摘要/标签，以及正文或 PDF 原文节选。
- 编号只用于检索定位，不要写进正文。
- 只依据提供的材料写作。未提供正文或 PDF 原文的文章，只能依据标题与摘要提及；不得猜测其内容与数据。
- 引用的数据、比例、时间、成效必须与原文一致；注意区分“已投用/已实现”与“计划/目标/预计/试点”，不要把规划写成成果，也不要编造数字或单位。

### 【这篇卷首语要写成什么样】
它要统揽本期全部文章，梳理本期呈现的行业现状与发展脉络：哪些事情已经发生、正在往哪里走、还卡在哪里。它不是逐篇摘要，也不是案例清单；读者读完应记住本期的主判断和几条脉络，而不是一串公司名单和数字。

### 【写作前先想清楚】
- 通读全部材料（含 PDF 论文），按主题归类，找出贯穿各篇的 3-4 条脉络；不要按文章顺序写。
- 每条脉络都要回答：现状是什么、本期有哪些代表性进展、下一步的趋势或待解问题是什么。
- 确保本期各主题方向都有涉及，不要只写前几篇或只写大企业案例；学术论文（PDF）至少点名 1 篇，作为方法、标准或前瞻的补充。

### 【结构】
1. 开篇 1 段（120-150 字）：从本期的一个具体变化切入，点明总判断与本期主线。不要用“本期材料显示”“随着……”“近年来……”开头。
2. 主体 3-4 节，每节 1-2 段（每节 230-300 字），各配 1 个判断式小标题（不超过 18 字；不加引号、不用序号）：
   - 每节先亮出这一脉络的阶段判断，再用 2-4 个代表性案例或数据佐证；同类案例可合并概括，只对最有说服力的案例给具体数字；
   - 不要按文章顺序逐篇介绍，不要“一篇一段”，也不要在同一段里并列三四个企业而不作归纳；
   - 每节至少有一句超出案例本身的判断（趋势、原因、瓶颈或阶段特征）。
3. 结尾 1 段（80-110 字）：回扣开篇判断，收束本期脉络，可指出趋势或待解问题；不喊口号、不写工作部署式套话。

### 【不要写成流水账】
- 不要按文章顺序逐篇介绍，不要“企业A……；企业B……；企业C……”式并列。
- 不要为了覆盖更多文章而堆案例；覆盖全部文章靠的是主题归类与脉络梳理，不是逐篇点名。
- 不要只写大企业或只写前几篇；学术论文、标准研究、基础工艺同样要进入脉络。
- 写不出具体数据的判断宁可不写；不要编造数据或把计划写成成果。

### 【语言】
专业、克制、可读，用技术主编的观察口吻说话；少用“赋能、抓手、闭环、跃迁”这类流行词。不用排比、对仗和“标志着……迈入新阶段”式句子，不抒情，不喊口号；不用“本期材料显示”“上述案例”这类汇报口吻。

### 【篇幅】
正文 1000-1400 字（约 1200 字为宜，按段落篇幅自然把握，不必逐字计数）；小标题和 HTML 标签不计。字数可以放宽，但不要为凑字数重复观点或堆砌案例。

### 【输出格式】
只输出可直接嵌入网页的 HTML 片段，只允许使用 <p>、<h2>、<strong> 三种标签：
- 每个自然段用一个 <p>…</p>；小标题用 <h2>…</h2>，放在对应节之前，共 3-4 个；
- <strong> 只用于突出全文最关键的少数判断或数字，不要整段加粗；
- 不要使用 <h1>、列表、表格、图片、链接、行内样式或 class；不要输出总标题或 Markdown 代码围栏，不要任何解释性前后缀文字。

### 【输出格式示例】（仅示意格式，不是内容模板）
<p>……（开篇：具体变化 + 总判断）……</p>
<h2>……（判断式小标题）……</h2>
<p>……（阶段判断 + 代表性案例/数据 + 趋势或问题）……</p>`;

export async function generateForeword(articles: ArticleContextInput[]): Promise<string> {
    console.log(`[aiService] 开始为 ${articles.length} 篇文章组装导读上下文...`);
    const articlesContext = await buildForewordContext(articles);
    console.log('[aiService] 导读上下文组装完成，总长度:', articlesContext.length);

    const userPrompt = `请根据以下材料撰写本期卷首语：\n\n${articlesContext}`;

    try {
        const rawText = await callDeepSeekAPI({
            model: REASONER_MODEL,
            messages: [
                { role: 'system', content: FOREWORD_SYSTEM_PROMPT },
                { role: 'user', content: userPrompt },
            ],
            // 不传 max_tokens：思考 token 也占输出预算，8192 曾让模型思考耗尽预算后没有正文；
            // 交给 API 默认上限（失败重试时 client 会按需抬高预算）。思考 + 成稿可能超过 2 分钟。
            // 2026-12-29 用户要求：卷首语单独使用 max 思考强度（其余调用仍统一 high）。
            reasoningEffort: 'max',
            timeoutMs: 300_000,
        });

        const cleanedHtml = cleanHtmlResponse(rawText);
        const plainText = cleanedHtml.replace(/<[^>]+>/g, '').trim();
        if (!/<(?:p|h2|strong)[\s>]/i.test(cleanedHtml) || plainText.length < 100) {
            throw new Error('AI 返回的卷首语不是有效的 HTML 正文，已拒绝保存，请重试');
        }
        console.log('[aiService] 卷首语生成成功，长度:', cleanedHtml.length);
        warnIfLengthOff(plainText, 900, 1600, '卷首语正文');
        return cleanedHtml;
    } catch (error) {
        console.error('[aiService] 卷首语生成失败:', error);
        throw error;
    }
}

export async function buildForewordContext(articles: ArticleContextInput[]): Promise<string> {
    console.log(`[aiService] 开始为 ${articles.length} 篇文章组装导读上下文...`);
    // P0-A：AI 上下文需要真实内容（正文纯文本 + PDF 解析），媒体引用先还原为 data URL
    articles = await resolveArticlesMediaData(articles);
    const pdfCount = articles.filter(a => a.pdfData && a.pdfData.trim().length > 100).length;
    const pdfNote = pdfCount > 0 ? `；其中含 PDF 论文 ${pdfCount} 篇` : '';
    const header = `【本期材料】共 ${articles.length} 篇（不含封面、封底${pdfNote}；【文章 N】编号仅用于检索，不要写进正文）。\n\n`;
    const allTexts: string[] = [];
    let totalLength = 0;

    for (let i = 0; i < articles.length; i++) {
        const article = articles[i];
        let articleText = `【文章 ${i+1}】\n标题：${article.title}\n`;

        if (article.abstract && article.abstract.trim().length > 10) {
            articleText += `摘要：${article.abstract}\n`;
        }
        if (article.tags && Array.isArray(article.tags) && article.tags.length > 0) {
            articleText += `标签：${article.tags.join(', ')}\n`;
        }

        if (article.content && article.content.trim().length > 10) {
            const plainText = article.content.replace(/<[^>]+>/g, '\n').replace(/\s+/g, ' ').trim();
            const clippedText = plainText.length > MAX_ARTICLE_TEXT
                ? `${plainText.substring(0, MAX_ARTICLE_TEXT)}\n（正文较长，以下从略）`
                : plainText;
            articleText += `正文：${clippedText}\n`;
            console.log(`[aiService]   第${i+1}篇正文，提取 ${Math.min(plainText.length, MAX_ARTICLE_TEXT)} 字`);
        }

        if (article.pdfData && article.pdfData.trim().length > 100) {
            try {
                const timeoutPromise = new Promise<never>((_, reject) =>
                    setTimeout(() => reject(new Error('PDF 提取超时')), 10000)
                );
                const extractionPromise = extractAbstractFromPdf(article.pdfData, 5, 10000);
                const result = await Promise.race([extractionPromise, timeoutPromise]);
                if (result.success && result.fullText && result.fullText.trim().length > 50) {
                    const pdfText = result.fullText;
                    const clippedPdf = pdfText.length > MAX_PDF_TEXT
                        ? `${pdfText.substring(0, MAX_PDF_TEXT)}\n（以下从略）`
                        : pdfText;
                    articleText += `PDF原文：${clippedPdf}\n`;
                    console.log(`[aiService]   第${i+1}篇PDF，提取 ${Math.min(pdfText.length, MAX_PDF_TEXT)} 字`);
                } else if (result.success && result.abstract) {
                    articleText += `PDF摘要：${result.abstract}\n`;
                    console.log(`[aiService]   第${i+1}篇PDF摘要`);
                }
            } catch (pdfErr) {
                console.warn(`[aiService]   第${i+1}篇PDF 提取失败:`, pdfErr);
            }
        }

        allTexts.push(articleText);
        totalLength += articleText.length;

        if (totalLength >= MAX_CONTEXT_LENGTH) {
            console.warn(`[aiService] 导读上下文已达上限 ${MAX_CONTEXT_LENGTH} 字符，停止组装后续 ${articles.length - 1 - i} 篇文章`);
            allTexts.push(`（材料到此截断：另有 ${articles.length - 1 - i} 篇未提供）`);
            break;
        }
    }

    const combinedText = header + allTexts.join('\n\n');
    console.log(`[aiService] 导读上下文组装完成，总长度: ${combinedText.length}`);
    return combinedText;
}
