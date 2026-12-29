/**
 * embedding/types.ts —— Embedding 提供方统一接口
 */

/** Embedding 提供方接口：把一批文本转成等长向量 */
export interface EmbeddingProvider {
  /** 提供方名称：local | openai */
  readonly name: string;
  /** 模型名称 */
  readonly model: string;
  /** 向量维度（local 固定；openai 在首次调用后确定） */
  readonly dim: number;
  /**
   * 将一批文本转为向量。
   * 返回的 Float32Array 数量必须与输入文本数量一致。
   */
  embed(texts: string[]): Promise<Float32Array[]>;
}
