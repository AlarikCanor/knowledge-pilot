/**
 * openai-embedding.ts —— OpenAI 兼容接口的 Embedding 提供方
 *
 * 调用 POST {baseUrl}/embeddings，兼容 OpenAI、DeepSeek、通义、Ollama 等
 * 所有提供 OpenAI 兼容协议的厂商。
 */

import type { EmbeddingProvider } from './types.js';

/** 单次请求的最大文本条数（避免请求体过大） */
const BATCH_SIZE = 32;

export interface OpenAIEmbeddingOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

/** OpenAI 兼容 Embedding 实现 */
export class OpenAIEmbedding implements EmbeddingProvider {
  readonly name = 'openai';
  readonly model: string;
  /** 首次调用后根据返回值确定维度；未调用前为 0 */
  dim = 0;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAIEmbeddingOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 60000;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    const results: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const vectors = await this.embedBatch(batch);
      results.push(...vectors);
    }
    return results;
  }

  /** 请求一批文本的向量 */
  private async embedBatch(texts: string[]): Promise<Float32Array[]> {
    const resp = await fetch(`${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: this.model, input: texts }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Embedding 请求失败：HTTP ${resp.status} ${body.slice(0, 300)}`);
    }

    const data = (await resp.json()) as {
      data?: { embedding: number[]; index?: number }[];
    };
    if (!data.data || data.data.length !== texts.length) {
      throw new Error(`Embedding 返回数量异常：期望 ${texts.length}，实际 ${data.data?.length ?? 0}`);
    }

    // 按 index 排序（部分厂商不保证顺序）
    const sorted = [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = sorted.map((d) => Float32Array.from(d.embedding));
    if (vectors.length > 0) this.dim = vectors[0].length;
    return vectors;
  }
}
