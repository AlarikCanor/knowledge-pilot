/**
 * agent.ts —— 知识问答 Agent 核心循环
 *
 * 一次问答的完整流程（与文档 docs/02-Agent设计.md 对应）：
 *
 *   用户问题
 *     → LLM 思考：要不要调用工具？
 *     → 程序执行工具（检索知识库）并把结果回填给 LLM
 *     → （可能多轮）直到 LLM 输出回答草稿
 *     → 程序强制注入"审核员"提示词，让 LLM 自检一轮
 *     → 输出终稿 + 引用来源 + 步骤记录
 *
 * 终止条件：产出终稿 / 达到 maxSteps / LLM 调用异常。
 */

import type { AppConfig } from '../config.js';
import type { EmbeddingProvider } from '../embedding/types.js';
import type { ChatMessage, LLMProvider, ToolSchema } from '../llm/types.js';
import type { VectorStore } from '../db/vector-store.js';
import { logger } from '../logger.js';
import { FALLBACK_ANSWER, REVIEW_PROMPT, SYSTEM_PROMPT } from './prompts.js';
import { executeTool, TOOL_SCHEMAS, type Citation, type ToolContext } from './tools.js';

/** 单步执行记录（用于前端展示与调试） */
export interface AgentStep {
  step: number;
  type: 'tool' | 'review';
  /** 工具名（type=tool 时） */
  name?: string;
  /** 工具参数（type=tool 时） */
  arguments?: Record<string, unknown>;
  /** 结果预览 */
  preview?: string;
}

/** 流式事件（供 SSE 推送） */
export type AgentEvent =
  | { type: 'tool'; step: number; name: string; arguments: Record<string, unknown> }
  | { type: 'review'; step: number }
  | { type: 'answer'; answer: string; citations: Citation[] };

/** 一次问答的结果 */
export interface AgentResult {
  answer: string;
  citations: Citation[];
  steps: AgentStep[];
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  provider: string;
  model: string;
  /** 是否在限定步数内正常完成 */
  completed: boolean;
}

/** 构造 Agent 所需的依赖 */
export interface KnowledgeAgentOptions {
  llm: LLMProvider;
  embedding: EmbeddingProvider;
  vectorStore: VectorStore;
  config: AppConfig;
}

/** 问答选项 */
export interface AskOptions {
  /** 历史对话（仅 user / assistant 角色） */
  history?: ChatMessage[];
  /** 步骤回调（用于 SSE 实时推送） */
  onEvent?: (event: AgentEvent) => void;
}

/** 知识问答 Agent */
export class KnowledgeAgent {
  private readonly llm: LLMProvider;
  private readonly embedding: EmbeddingProvider;
  private readonly vectorStore: VectorStore;
  private readonly config: AppConfig;

  constructor(options: KnowledgeAgentOptions) {
    this.llm = options.llm;
    this.embedding = options.embedding;
    this.vectorStore = options.vectorStore;
    this.config = options.config;
  }

  /**
   * 回答一个问题。
   * @param question 用户问题
   * @param options 历史对话与事件回调
   */
  async ask(question: string, options: AskOptions = {}): Promise<AgentResult> {
    const { history = [], onEvent } = options;

    // 工具上下文：本次问答内共享，维护引用编号
    const ctx: ToolContext = {
      vectorStore: this.vectorStore,
      embedding: this.embedding,
      defaultTopK: this.config.retrievalTopK,
      citations: [],
    };

    // 组装初始消息：系统提示词 + 最近 8 条历史 + 当前问题
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history.slice(-8),
      { role: 'user', content: question },
    ];

    const steps: AgentStep[] = [];
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const tools: ToolSchema[] = TOOL_SCHEMAS;

    let finalAnswer = '';
    let completed = false;

    for (let step = 1; step <= this.config.agentMaxSteps; step++) {
      let response;
      try {
        response = await this.llm.chat(messages, tools, { temperature: this.config.llmTemperature });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`LLM 调用失败：${message}`);
        finalAnswer = `抱歉，调用大模型时出错：${message}`;
        break;
      }

      // 累计用量
      if (response.usage) {
        usage.promptTokens += response.usage.promptTokens ?? 0;
        usage.completionTokens += response.usage.completionTokens ?? 0;
        usage.totalTokens += response.usage.totalTokens ?? 0;
      }

      // ---- 分支 A：模型请求调用工具 ----
      if (response.toolCalls.length > 0) {
        messages.push({ role: 'assistant', content: response.content, toolCalls: response.toolCalls });

        for (const call of response.toolCalls) {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
          } catch {
            args = {};
          }

          const result = await executeTool(call.name, args, ctx);
          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: result });

          const stepRecord: AgentStep = {
            step,
            type: 'tool',
            name: call.name,
            arguments: args,
            preview: result.slice(0, 200),
          };
          steps.push(stepRecord);
          onEvent?.({ type: 'tool', step, name: call.name, arguments: args });
        }
        continue;
      }

      // ---- 分支 B：模型给出了文字回答 ----
      const text = response.content.trim();
      if (!text) {
        // 模型既没调工具也没输出内容：催一下
        messages.push({ role: 'assistant', content: '' });
        messages.push({ role: 'user', content: '请基于已检索到的资料直接回答问题，并标注引用编号 [n]。' });
        continue;
      }

      // ---- 强制自检一轮 ----
      messages.push({ role: 'assistant', content: text });
      messages.push({ role: 'user', content: REVIEW_PROMPT });
      steps.push({ step, type: 'review', preview: text.slice(0, 200) });
      onEvent?.({ type: 'review', step });

      let reviewedText = text;
      try {
        const review = await this.llm.chat(messages, [], { temperature: 0 });
        if (review.usage) {
          usage.promptTokens += review.usage.promptTokens ?? 0;
          usage.completionTokens += review.usage.completionTokens ?? 0;
          usage.totalTokens += review.usage.totalTokens ?? 0;
        }
        if (review.content.trim()) reviewedText = review.content.trim();
      } catch (err) {
        // 自检失败不致命：沿用初稿
        logger.warn(`自检轮调用失败，沿用初稿：${err instanceof Error ? err.message : String(err)}`);
      }

      finalAnswer = reviewedText;
      completed = true;
      break;
    }

    if (!finalAnswer) finalAnswer = FALLBACK_ANSWER;

    // 只返回终稿中实际引用到的来源；若模型没标引用，则返回全部已登记来源
    const usedRefs = new Set<number>();
    for (const m of finalAnswer.matchAll(/\[(\d+)\]/g)) {
      usedRefs.add(Number(m[1]));
    }
    const citations = usedRefs.size > 0 ? ctx.citations.filter((c) => usedRefs.has(c.ref)) : ctx.citations;

    onEvent?.({ type: 'answer', answer: finalAnswer, citations });

    return {
      answer: finalAnswer,
      citations,
      steps,
      usage,
      provider: this.llm.name,
      model: this.llm.model,
      completed,
    };
  }
}
