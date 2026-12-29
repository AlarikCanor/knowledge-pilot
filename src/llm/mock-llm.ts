/**
 * mock-llm.ts —— 离线模拟 LLM（无 API Key 时的兜底实现）
 *
 * 它实现了与真实 LLM 相同的接口，让 Agent 循环可以完整跑通：
 *   1. 第一轮：返回一个 search_knowledge 工具调用（模拟模型"决定先查知识库"）；
 *   2. 拿到工具结果后：从检索结果中挑选与问题最相关的句子，拼成带 [n] 引用编号的回答；
 *   3. 收到"审核员"自检指令时：原样返回待审核的初稿。
 *
 * 作用：没有大模型 Key 也能体验完整流程、跑通全部测试；
 *      配置 LLM_API_KEY 后自动切换为真实模型，获得更自然的总结与推理。
 */

import type { ChatMessage, ChatOptions, LLMProvider, LLMResponse, ToolSchema } from './types.js';

/** 提取查询词：中文二元组 + 英文/数字单词（用于给句子打分） */
function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  const lower = query.toLowerCase();
  const cjkRe = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
  let m: RegExpExecArray | null;
  while ((m = cjkRe.exec(lower)) !== null) {
    const seg = m[0];
    if (seg.length === 1) terms.add(seg);
    for (let i = 0; i < seg.length - 1; i++) terms.add(seg.slice(i, i + 2));
  }
  const wordRe = /[a-z0-9]+/g;
  while ((m = wordRe.exec(lower)) !== null) {
    if (m[0].length >= 2) terms.add(m[0]);
  }
  return [...terms];
}

/**
 * 从文本中挑选与查询最相关的 n 个句子（用于抽取式回答）。
 * 先清洗 Markdown 标记，再按句切分，按命中查询词数量排序，最后按原文顺序拼接。
 */
function bestSentences(text: string, query: string, n: number, maxLen: number): string {
  // 去掉 Markdown 标记符号，让抽取出的句子更干净
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*`>|]+/g, ' ')
    .replace(/^\s*[-–—]+\s*/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const sentences = clean
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (sentences.length === 0) return '';

  const terms = queryTerms(query);
  const scored = sentences.map((s, index) => {
    let score = 0;
    for (const t of terms) {
      if (s.includes(t)) score += 1;
    }
    return { s, index, score };
  });

  const withHits = scored.filter((x) => x.score > 0);
  let picked: { s: string; index: number }[];
  if (withHits.length > 0) {
    picked = [...withHits].sort((a, b) => b.score - a.score || a.index - b.index).slice(0, n);
    picked.sort((a, b) => a.index - b.index);
  } else {
    picked = scored.slice(0, n);
  }

  const joined = picked.map((p) => p.s).join('').trim();
  return joined.length > maxLen ? `${joined.slice(0, maxLen)}…` : joined;
}

/** 从最后一条工具消息中解析检索结果 */
interface SearchToolResult {
  query?: string;
  results?: {
    ref: number;
    filename: string;
    content: string;
    score: number;
    vectorScore?: number;
    keywordScore?: number;
  }[];
}

function parseSearchResult(content: string): SearchToolResult | null {
  try {
    const obj = JSON.parse(content) as SearchToolResult;
    if (Array.isArray(obj.results)) return obj;
  } catch {
    // 忽略解析失败
  }
  return null;
}

/** 离线模拟 LLM 实现 */
export class MockLLM implements LLMProvider {
  readonly name = 'mock';
  readonly model = 'mock-extractive';

  async chat(messages: ChatMessage[], _tools: ToolSchema[], _options?: ChatOptions): Promise<LLMResponse> {
    const last = messages[messages.length - 1];

    // 情况 1：正在做审核（最后一条 user 消息是审核员指令）
    if (last?.role === 'user' && last.content.includes('审核员')) {
      // 找到上一条 assistant 的初稿并原样返回
      for (let i = messages.length - 2; i >= 0; i--) {
        if (messages[i].role === 'assistant' && messages[i].content.trim()) {
          return { content: messages[i].content, toolCalls: [], model: this.model };
        }
      }
      return { content: '', toolCalls: [], model: this.model };
    }

    // 情况 2：刚拿到工具结果 → 基于检索结果生成抽取式回答
    if (last?.role === 'tool') {
      const parsed = parseSearchResult(last.content);
      if (!parsed || !parsed.results || parsed.results.length === 0) {
        return {
          content:
            '知识库中暂未找到与该问题相关的内容。你可以：\n1. 上传相关文档后重试；\n2. 换一种更具体的问法。',
          toolCalls: [],
          model: this.model,
        };
      }

      // 取查询文本：优先工具结果里的 query，否则回退到最近一条用户消息
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const query = parsed.query ?? lastUser?.content ?? '';

      const lines: string[] = ['根据知识库中的相关资料，整理回答如下：', ''];
      // 只保留相关度较高的片段：向量分不低于最高分的 75%（且 ≥ 0.15），或关键词分不低于最高分的 30%
      const topVec = Math.max(...parsed.results.map((r) => r.vectorScore ?? 0));
      const topKw = Math.max(...parsed.results.map((r) => r.keywordScore ?? 0));
      const relevant = parsed.results.filter(
        (r) =>
          (r.vectorScore ?? 0) >= Math.max(0.15, topVec * 0.75) ||
          (r.keywordScore ?? 0) >= Math.max(0.3, topKw * 0.3),
      );
      const top = (relevant.length > 0 ? relevant : parsed.results).slice(0, 3);
      top.forEach((r, i) => {
        const snippet = bestSentences(r.content, query, 2, 160);
        lines.push(`${i + 1}. ${snippet} [${r.ref}]（来源：${r.filename}）`);
      });
      lines.push('');
      lines.push('说明：以上为离线抽取模式生成的内容（未配置大模型 API Key），已标注来源编号，请以原文为准。');
      return { content: lines.join('\n'), toolCalls: [], model: this.model };
    }

    // 情况 3：刚拿到用户问题 → 决定调用 search_knowledge 工具
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const query = (lastUser?.content ?? '').slice(0, 500);
    return {
      content: '',
      toolCalls: [
        {
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          name: 'search_knowledge',
          arguments: JSON.stringify({ query, topK: 5 }),
        },
      ],
      model: this.model,
    };
  }
}
