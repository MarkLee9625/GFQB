import { useCallback } from 'react';
import type { Article, UniversalArticleMeta } from '../src/types';
import { generateForeword, extractGlobalKnowledgeGraph, buildSuperContextForGraph, validateGraphQuality, KnowledgeGraphData } from '../services/aiService';
import { generateGraphHtml } from '../src/utils/graphRenderer';
import { parseMarkdownToHtml } from '../src/utils/fileHelpers';
import { toast } from '../src/utils/toast';
import { isSpecialCategory } from '../src/constants';
import { getGraphCache, saveGraphCache, contentHash } from '../services/graphCache';
import { FOREWORD_TITLE, getForewordOrder } from '../src/utils/articleSort';

// 本应用自产的两类「特别报道」：再生成导读/图谱时不能把它们当成本期文章喂给模型，
// 否则旧导读（或含脚本的旧图谱 HTML）会进入上下文，造成自我引用和篇幅膨胀。
const KNOWLEDGE_GRAPH_TITLE = '本期技术知识图谱';
const SELF_GENERATED_TITLES = new Set([FOREWORD_TITLE, KNOWLEDGE_GRAPH_TITLE]);

/** 可进入 AI 导读/图谱上下文的文章：有正文或 PDF，且不是封面封底与 AI 自产文章 */
function isAiInputArticle(article: Article): boolean {
  return (
    !isSpecialCategory(article.category) &&
    !SELF_GENERATED_TITLES.has(article.title) &&
    !!(article.content || article.pdfData)
  );
}

interface UseAiFeaturesOptions {
  articles: Article[];
  createArticle: (article: Partial<Article>, options?: { order?: number }) => Promise<Article | undefined>;
  updateArticle: (id: number, updates: Partial<Article>, options?: { immediate?: boolean }) => void;
  setCurrentId: (id: number | null) => void;
  setImportProgress: (progress: { stage: string; details: string } | null) => void;
  importProgress: { stage: string; details: string } | null;
}

export function useAiFeatures({
  articles,
  createArticle,
  updateArticle,
  setCurrentId,
  setImportProgress,
  importProgress,
}: UseAiFeaturesOptions) {
  const handleGenerateForeword = useCallback(async () => {
    if (importProgress) return;
    // 用内容判定有效性（默认标题是'无标题'，比对占位标题字符串不可靠）
    const validArticles = articles.filter(isAiInputArticle);

    if (validArticles.length === 0) {
      toast.warning("当前没有任何有效文章，无法生成导读！请先添加文章内容。");
      return;
    }

    setImportProgress({ stage: 'generating', details: 'DeepSeek 正在纵览全文，撰写本期卷首语，请稍候 (约 1-3 分钟)...' });

    try {
      const htmlContent = await generateForeword(validArticles);

      const forewordPayload: Partial<Article> = {
        title: FOREWORD_TITLE,
        category: '特别报道',
        content: htmlContent,
        abstract: '本文由 AI 根据本期收录的工法情报(含正文)自动统稿生成，旨在为您提供宏观的技术导览。',
        isPublished: true,
      };
      // 放在封面之后、所有正文/论文之前（通用 createArticle 默认追加到末尾，会排到封底之后）
      const forewordOrder = getForewordOrder(articles);
      const existingForeword = articles.find(
        a => a.title === FOREWORD_TITLE && !isSpecialCategory(a.category)
      );

      if (existingForeword) {
        // 同一期只保留一篇导读：重新生成时覆盖旧稿，并把位置校正到封面之后
        updateArticle(existingForeword.id, { ...forewordPayload, order: forewordOrder }, { immediate: true });
        setCurrentId(existingForeword.id);
        toast.success('✨ 卷首语生成成功！已自动排版在封面之后。');
      } else {
        const newArt = await createArticle(forewordPayload, { order: forewordOrder });
        if (newArt) {
          setCurrentId(newArt.id);
          toast.success('✨ 卷首语生成成功！已自动排版在封面之后。');
        }
      }
    } catch (err) {
      toast.error('生成卷首语失败: ' + (err instanceof Error ? err.message : '未知错误'));
    } finally {
      setImportProgress(null);
    }
  }, [articles, createArticle, updateArticle, setCurrentId, setImportProgress, importProgress]);

  const handleGenerateGraph = useCallback(async (skipCache = false) => {
    if (importProgress) return;
    const validArticles = articles.filter(isAiInputArticle);

    if (validArticles.length === 0) {
      { toast.warning("当前无有效内容或 PDF 附件，无法提取图谱！"); return; }
    }

    setImportProgress({ stage: 'generating', details: '正在深度解析 PDF 与全刊内容，构建超级上下文...' });

    try {
      const allText = await buildSuperContextForGraph(validArticles);
      const finalContext = allText.slice(0, 120000);

      // 计算内容 hash，用于缓存键
      const articleIds = validArticles.map(a => a.id).join(',');
      const contentHashValue = await contentHash(articleIds + ':' + finalContext);

      // 【缓存检查】按内容 hash 查找，避免重复调用 AI（skipCache=true 时强制跳过，重新调用 AI）
      const cached = skipCache ? null : await getGraphCache(contentHashValue);

      let graphData: KnowledgeGraphData;
      let fromCache = false;

      if (cached && typeof cached === 'object' && 'nodes' in cached && 'links' in cached) {
        graphData = cached as KnowledgeGraphData;
        fromCache = true;
        console.log('[App] 使用缓存的知识图谱，跳过 AI 调用');
        setImportProgress({ stage: 'generating', details: '✅ 检测到缓存，正在加载历史图谱...' });
      } else {
        graphData = await extractGlobalKnowledgeGraph(finalContext, (stage, detail) => {
          setImportProgress({ stage: 'generating', details: `[${stage}] ${detail}` });
        });
        // 保存新结果到缓存
        await saveGraphCache(contentHashValue, graphData, validArticles.length);
      }

      const qualityReport = validateGraphQuality(graphData);
      console.log('[App] 图谱质量报告:', qualityReport);

      const htmlContent = generateGraphHtml(graphData);

      const newArt = await createArticle({
        title: KNOWLEDGE_GRAPH_TITLE,
        category: '特别报道',
        content: htmlContent,
        abstract: '本图谱由 AI 引擎根据全刊内容(含深度解析的PDF文献)自动提炼，展示了本期收录的核心工艺、材料与设备之间的技术拓扑关系。',
        isPublished: true
      });

      if (newArt) {
        setCurrentId(newArt.id);
        const qualityMsg = qualityReport.isValid
          ? `✅ 质量校验通过！节点 ${qualityReport.nodeCount} 个，关系 ${qualityReport.linkCount} 条，连通率 ${(qualityReport.connectivityRatio * 100).toFixed(0)}%`
          : `⚠️ 质量提示：\n${qualityReport.warnings.join('\n')}`;
        const cacheNote = fromCache ? '\n\n💾 使用历史缓存数据（0 秒加载）' : '';
        toast.success(`🕸️ 知识图谱生成成功！\n\n${qualityMsg}${cacheNote}`);
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '未知错误';
      let friendlyMessage = '生成图谱失败，请稍后重试。如问题持续存在请联系管理员。';
      if (errorMessage.includes('内容为空') || errorMessage.includes('finish_reason')) {
        friendlyMessage = 'AI 未能从文章内容中提取出足够的知识节点，请确保文章包含丰富的技术内容后重试。';
      } else if (errorMessage.includes('超时') || errorMessage.includes('AbortError')) {
        friendlyMessage = 'AI 处理时间较长，可能是文章内容过多，请稍后重试或减少文章数量。';
      } else if (errorMessage.includes('429')) {
        friendlyMessage = 'AI 服务请求过于频繁，请稍等片刻后重试。';
      } else if (errorMessage.includes('JSON')) {
        friendlyMessage = 'AI 返回的数据格式异常，请重试或检查文章内容是否包含足够技术信息。';
      }
      toast.error(friendlyMessage);
    } finally {
      setImportProgress(null);
    }
  }, [articles, createArticle, setCurrentId, setImportProgress, importProgress]);

  const handleForceGenerateGraph = useCallback(async () => {
    if (importProgress) return;

    const confirmed = window.confirm(
      '⚠️ 重新生成将调用 AI 重新提取知识图谱（约消耗 2-3 次 API 调用，可能需要 3-5 分钟）。\n\n' +
      '如果文章内容未变化，建议使用"提取全局知识图谱"直接加载缓存。\n\n确定继续？'
    );
    if (!confirmed) return;

    const validArticles = articles.filter(isAiInputArticle);

    if (validArticles.length === 0) {
      { toast.warning("当前无有效内容或 PDF 附件，无法提取图谱！"); return; }
    }

    // skipCache=true 强制跳过缓存读取，直接调用 AI；生成成功后自动覆盖缓存
    await handleGenerateGraph(true);
  }, [articles, handleGenerateGraph, importProgress]);

  const handleAdoptArticle = useCallback(async (article: UniversalArticleMeta) => {
    try {
      const htmlContent = parseMarkdownToHtml(article.content);

      const newArt = await createArticle({
        title: article.title || '未命名文章',
        category: 'AI选题',
        content: htmlContent,
        abstract: article.aiSummary || '',
        isPublished: true,
        tags: article.tags || []
      });

      if (newArt) {
        setCurrentId(newArt.id);
        toast.success(`✅ 文章 "${article.title}" 已成功采纳！`);
      }
    } catch (err) {
      toast.error('采纳文章失败: ' + (err instanceof Error ? err.message : '未知错误'));
    }
  }, [createArticle, setCurrentId]);

  return {
    handleGenerateForeword,
    handleGenerateGraph,
    handleForceGenerateGraph,
    handleAdoptArticle,
  };
}
