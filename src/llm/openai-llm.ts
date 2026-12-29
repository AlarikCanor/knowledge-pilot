/**
 * openai-llm.ts —— OpenAI 兼容接口的对话模型提供方
 *
 * 支持标准 Chat Completions + function calling。
 * 兼容 OpenAI、DeepSeek、通义千问、智谱、Ollama 等所有 OpenAI 兼容端点。
 */

import type { ChatMessage, ChatOptions, LLMProvider, LLMResponse, ToolCall, ToolSchema } from './types.js';

export interface OpenAIChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

/** 把内部消息格式转换为 OpenAI 协议格式 */
function toOpenAIMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments },
        })),
      };
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
    }
    return { role: m.role, content: m.content };
  });
}

/** OpenAI 兼容对话模型实现 */
export class OpenAIChatLLM implements LLMProvider {
  readonly name = 'openai';
  readonly model: string;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAIChatOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 60000;
  }

  async chat(messages: ChatMessage[], tools: ToolSchema[], options: ChatOptions = {}): Promise<LLMResponse> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: toOpenAIMessages(messages),
      temperature: options.temperature ?? 0.2,
    };
    if (tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    let resp: Response;
    try {
      resp = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`调用 LLM 失败（网络或超时）：${msg}`);
    }

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`LLM 接口返回错误：HTTP ${resp.status} ${text.slice(0, 300)}`);
    }

    const data = (await resp.json()) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: { id: string; function?: { name?: string; arguments?: string } }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      model?: string;
    };

    const choice = data.choices?.[0]?.message;
    if (!choice) throw new Error('LLM 返回为空（choices 缺失）');

    const toolCalls: ToolCall[] = (choice.tool_calls ?? []).map((c) => ({
      id: c.id,
      name: c.function?.name ?? '',
      arguments: c.function?.arguments ?? '{}',
    }));

    return {
      content: choice.content ?? '',
      toolCalls,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
      model: data.model ?? this.model,
    };
  }
}
