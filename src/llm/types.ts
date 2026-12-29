/**
 * llm/types.ts —— LLM 提供方统一接口
 */

/** 一次工具调用请求（模型"点菜"） */
export interface ToolCall {
  /** 调用 id，用于把工具结果关联回模型 */
  id: string;
  /** 工具名 */
  name: string;
  /** 参数 JSON 字符串 */
  arguments: string;
}

/** 对话消息（内部统一格式） */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** 仅 assistant：模型请求的工具调用 */
  toolCalls?: ToolCall[];
  /** 仅 tool：对应的 toolCall id */
  toolCallId?: string;
  /** 仅 tool：工具名 */
  name?: string;
}

/** 工具 Schema（function calling 定义） */
export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** 模型一次回复 */
export interface LLMResponse {
  content: string;
  toolCalls: ToolCall[];
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  model?: string;
}

/** 调用选项 */
export interface ChatOptions {
  temperature?: number;
}

/** LLM 提供方接口 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  chat(messages: ChatMessage[], tools: ToolSchema[], options?: ChatOptions): Promise<LLMResponse>;
}
