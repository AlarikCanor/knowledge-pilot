/**
 * tools.ts —— Agent 工具定义与执行器
 *
 * 每个工具本质上是一个普通函数；这里负责：
 *   1. 向模型声明工具清单（JSON Schema）；
 *   2. 解析模型给出的参数并分发执行；
 *   3. 统一捕获异常并转为字符串结果（工具失败不中断 Agent 循环）；
 *   4. 维护引用登记表：把每次检索结果编号（ref）记录下来，供最终回答标注来源。
 */

import type { EmbeddingProvider } from '../embedding/types.js';
import type { ToolSchema } from '../llm/types.js';
import type { SearchResult, VectorStore } from '../db/vector-store.js';

/** 引用登记项：最终回答中的 [n] 对应它 */
export interface Citation {
  ref: number;
  chunkId: string;
  documentId: string;
  filename: string;
  idx: number;
  content: string;
  score: number;
}

/** 工具执行上下文（一次问答内共享） */
export interface ToolContext {
  vectorStore: VectorStore;
  embedding: EmbeddingProvider;
  defaultTopK: number;
  citations: Citation[];
}

/** 向模型声明的工具清单 */
export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        '在知识库中做混合检索（向量语义 + 关键词），返回最相关的文本片段。每个结果带 ref 编号，回答时用 [ref] 标注引用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索查询语句' },
          topK: { type: 'integer', description: '返回条数，默认 5，最大 10' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_documents',
      description: '列出知识库中的全部文档（id、文件名、块数、上传时间）。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_document',
      description: '读取某篇文档的正文（从开头截取），用于了解文档全貌。',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: '文档 id' },
          maxChars: { type: 'integer', description: '最多返回字符数，默认 4000' },
        },
        required: ['documentId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_chunk',
      description: '读取某个文本块的完整内容（当检索片段被截断时使用）。',
      parameters: {
        type: 'object',
        properties: {
          chunkId: { type: 'string', description: '文本块 id' },
        },
        required: ['chunkId'],
      },
    },
  },
];

/** 截断字符串 */
function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 安全解析 JSON 参数 */
function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  return {};
}

/** 执行 search_knowledge 工具 */
async function runSearch(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const query = String(args.query ?? '').trim();
  if (!query) return JSON.stringify({ error: 'query 不能为空' });

  const topK = Math.min(Math.max(Number(args.topK) || ctx.defaultTopK, 1), 10);
  const [queryVector] = await ctx.embedding.embed([query]);
  const results: SearchResult[] = ctx.vectorStore.search(queryVector, query, { topK });

  const registered = results.map((r) => {
    const ref = ctx.citations.length + 1;
    ctx.citations.push({
      ref,
      chunkId: r.chunkId,
      documentId: r.documentId,
      filename: r.filename,
      idx: r.idx,
      content: r.content,
      score: r.score,
    });
    return {
      ref,
      chunkId: r.chunkId,
      documentId: r.documentId,
      filename: r.filename,
      idx: r.idx,
      score: Number(r.score.toFixed(4)),
      vectorScore: Number(r.vectorScore.toFixed(4)),
      keywordScore: Number(r.keywordScore.toFixed(4)),
      content: truncate(r.content, 700),
    };
  });

  return JSON.stringify({ query, count: registered.length, results: registered });
}

/** 执行 list_documents 工具 */
function runListDocuments(ctx: ToolContext): string {
  const docs = ctx.vectorStore.listDocuments().map((d) => ({
    id: d.id,
    filename: d.filename,
    chunkCount: d.chunkCount,
    size: d.size,
    createdAt: d.createdAt,
  }));
  return JSON.stringify({ count: docs.length, documents: docs });
}

/** 执行 read_document 工具 */
function runReadDocument(args: Record<string, unknown>, ctx: ToolContext): string {
  const documentId = String(args.documentId ?? '');
  const doc = ctx.vectorStore.getDocument(documentId);
  if (!doc) return JSON.stringify({ error: `文档不存在：${documentId}` });

  const maxChars = Math.min(Math.max(Number(args.maxChars) || 4000, 100), 20000);
  const chunks = ctx.vectorStore.getChunksByDocument(documentId);
  const full = chunks.map((c) => c.content).join('\n\n');
  return JSON.stringify({
    documentId: doc.id,
    filename: doc.filename,
    chunkCount: doc.chunkCount,
    truncated: full.length > maxChars,
    content: truncate(full, maxChars),
  });
}

/** 执行 get_chunk 工具 */
function runGetChunk(args: Record<string, unknown>, ctx: ToolContext): string {
  const chunkId = String(args.chunkId ?? '');
  const chunk = ctx.vectorStore.getChunk(chunkId);
  if (!chunk) return JSON.stringify({ error: `文本块不存在：${chunkId}` });
  return JSON.stringify({
    chunkId: chunk.id,
    documentId: chunk.documentId,
    filename: chunk.filename,
    idx: chunk.idx,
    content: chunk.content,
  });
}

/**
 * 执行工具：按名称分发；任何异常都转成 JSON 字符串返回给模型，绝不抛出中断循环。
 * @param name 工具名
 * @param rawArgs 模型给出的参数（对象或 JSON 字符串）
 * @param ctx 工具上下文
 */
export async function executeTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<string> {
  try {
    const args = typeof rawArgs === 'string' ? parseArgs(JSON.parse(rawArgs || '{}')) : parseArgs(rawArgs);
    switch (name) {
      case 'search_knowledge':
        return await runSearch(args, ctx);
      case 'list_documents':
        return runListDocuments(ctx);
      case 'read_document':
        return runReadDocument(args, ctx);
      case 'get_chunk':
        return runGetChunk(args, ctx);
      default:
        return JSON.stringify({ error: `未知工具：${name}` });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return JSON.stringify({ error: `工具执行失败：${message}` });
  }
}
