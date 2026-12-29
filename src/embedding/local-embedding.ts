/**
 * local-embedding.ts —— 本地哈希嵌入（离线可用、零依赖）
 *
 * 原理（Feature Hashing / 哈希技巧）：
 *   1. 把文本切成特征：中文取单字 + 二元组，英文取小写单词；
 *   2. 每个特征用 FNV-1a 哈希映射到 [0, dim) 的某一维，并用另一个哈希决定符号（+1/-1）；
 *   3. 累加得到向量并做 L2 归一化。
 *
 * 特点：语义相近的文本共享更多词元，余弦相似度更高；无需网络、无需 API Key，
 * 适合离线演示、单元测试与轻量场景。生产环境建议配置 EMBEDDING_PROVIDER=openai。
 */

import type { EmbeddingProvider } from './types.js';

/** FNV-1a 32 位哈希 */
function fnv1a(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 提取文本特征词：
 *   - CJK：单字 + 相邻二元组；
 *   - 英文/数字：小写单词（长度 ≥ 2）。
 */
export function extractFeatures(text: string): string[] {
  const features: string[] = [];
  const lower = text.toLowerCase();

  const cjkRe = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
  let m: RegExpExecArray | null;
  while ((m = cjkRe.exec(lower)) !== null) {
    const seg = m[0];
    for (let i = 0; i < seg.length; i++) {
      features.push(seg[i]);
      if (i < seg.length - 1) features.push(seg.slice(i, i + 2));
    }
  }

  const wordRe = /[a-z0-9]+/g;
  while ((m = wordRe.exec(lower)) !== null) {
    if (m[0].length >= 2) features.push(m[0]);
  }
  return features;
}

/** 本地哈希嵌入实现 */
export class LocalHashEmbedding implements EmbeddingProvider {
  readonly name = 'local';
  readonly model: string;
  readonly dim: number;

  constructor(dim = 384) {
    this.dim = dim;
    this.model = `local-hash-${dim}`;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.embedOne(t));
  }

  /** 单条文本嵌入 */
  private embedOne(text: string): Float32Array {
    const vec = new Float32Array(this.dim);
    const features = extractFeatures(text);
    for (const f of features) {
      const h1 = fnv1a(f);
      const h2 = fnv1a(`${f}#sign`);
      const idx = h1 % this.dim;
      const sign = h2 & 1 ? 1 : -1;
      // 二元组特征通常更有区分度，给稍高权重
      const weight = f.length >= 2 ? 1.5 : 1;
      vec[idx] += sign * weight;
    }
    // L2 归一化
    let norm = 0;
    for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < vec.length; i++) vec[i] /= norm;
    }
    return vec;
  }
}
