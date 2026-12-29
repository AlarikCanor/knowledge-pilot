/**
 * vector-store.ts —— 嵌入式向量数据库（SQLite + 精确余弦检索 + 关键词混合检索）
 *
 * 设计说明：
 *   - 向量以 Float32Array 的二进制形式存在 embeddings.vector（BLOB），节省空间；
 *   - 检索时把向量读入内存做精确余弦相似度计算（中小规模知识库足够快，零额外服务）；
 *   - 同时做一路 BM25 风格的关键词打分，再用 RRF（倒数排名融合）合并两路排名，
 *     既能命中"语义相近"，也能命中"专有名词精确匹配"；
 *   - 生产规模（数十万块以上）可平滑替换为 HNSW / Milvus / Qdrant，接口保持不变。
 */

import crypto from 'node:crypto';
import type { AppDatabase } from './database.js';

/** 文档元数据 */
export interface DocumentRecord {
  id: string;
  filename: string;
  mime: string | null;
  size: number;
  sha256: string;
  status: string;
  chunkCount: number;
  error: string | null;
  createdAt: string;
}

/** 文本块记录（含所属文档信息） */
export interface ChunkRecord {
  id: string;
  documentId: string;
  idx: number;
  content: string;
  charCount: number;
  filename?: string;
}

/** 检索结果 */
export interface SearchResult {
  chunkId: string;
  documentId: string;
  filename: string;
  idx: number;
  content: string;
  /** 融合得分（RRF） */
  score: number;
  /** 向量相似度（余弦，-1~1） */
  vectorScore: number;
  /** 关键词得分（BM25 风格） */
  keywordScore: number;
}

/** 检索选项 */
export interface SearchOptions {
  /** 返回条数 */
  topK?: number;
  /** 只在这些文档里检索（可选） */
  documentIds?: string[];
}

/** 向量数据库统计信息 */
export interface VectorStoreStats {
  documents: number;
  chunks: number;
  embeddings: number;
  dim: number;
}

/** 将 Float32Array 编码为 Buffer（拷贝，避免共享内存被回收） */
function encodeVector(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer.slice(vec.byteOffset, vec.byteOffset + vec.byteLength));
}

/** 将 Buffer 解码为 Float32Array */
function decodeVector(buf: Uint8Array): Float32Array {
  const copy = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(copy);
}

/** 归一化向量（原地修改），返回自身 */
function normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  }
  return vec;
}

/** 两个等长向量的点积（余弦相似度，输入已归一化） */
function dot(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * 分词（用于关键词检索）：
 *   - 中文/日文/韩文：按连续片段切成二元组（bigram），单字片段保留单字；
 *   - 英文/数字：按单词切分并转小写，去掉长度 < 2 的词。
 * 不依赖第三方分词库，对中英文混合文本效果稳定。
 */
export function tokenizeForKeyword(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();

  // 提取 CJK 连续片段
  const cjkRe = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
  let m: RegExpExecArray | null;
  while ((m = cjkRe.exec(lower)) !== null) {
    const seg = m[0];
    if (seg.length === 1) {
      tokens.push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) tokens.push(seg.slice(i, i + 2));
    }
  }

  // 提取英文/数字词
  const wordRe = /[a-z0-9]+/g;
  while ((m = wordRe.exec(lower)) !== null) {
    if (m[0].length >= 2) tokens.push(m[0]);
  }
  return tokens;
}

/**
 * 计算查询与文本的关键词得分（BM25 风格，简化为 idf 加权的词频饱和）。
 * @param queryTokens 查询分词（已去重）
 * @param textTokens 文本分词
 * @param docFreq 每个词在语料中的文档频率
 * @param totalDocs 语料文档（文本块）总数
 * @param avgLen 平均文本块长度（token 数）
 */
function keywordScore(
  queryTokens: string[],
  textTokens: string[],
  docFreq: Map<string, number>,
  totalDocs: number,
  avgLen: number,
): number {
  if (queryTokens.length === 0 || textTokens.length === 0) return 0;
  const tf = new Map<string, number>();
  for (const t of textTokens) tf.set(t, (tf.get(t) ?? 0) + 1);

  const k1 = 1.5;
  const b = 0.75;
  const lenNorm = 1 - b + b * (textTokens.length / Math.max(avgLen, 1));
  let score = 0;

  for (const q of queryTokens) {
    const f = tf.get(q);
    if (!f) continue;
    const df = docFreq.get(q) ?? 0;
    // idf = ln(1 + (N - df + 0.5) / (df + 0.5))
    const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
    score += idf * ((f * (k1 + 1)) / (f + k1 * lenNorm));
  }
  return score;
}

/**
 * 向量数据库：封装文档、文本块、向量的持久化与检索。
 */
export class VectorStore {
  constructor(private readonly db: AppDatabase) {}

  /** 插入一篇文档及其文本块与向量（事务保证原子性） */
  insertDocument(
    doc: Omit<DocumentRecord, 'chunkCount' | 'status' | 'error' | 'createdAt'> & { createdAt?: string },
    chunks: { content: string }[],
    vectors: Float32Array[],
    embeddingModel: string,
  ): DocumentRecord {
    if (chunks.length !== vectors.length) {
      throw new Error(`chunks 与 vectors 数量不一致：${chunks.length} vs ${vectors.length}`);
    }
    const createdAt = doc.createdAt ?? new Date().toISOString();
    const docId = doc.id;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO documents (id, filename, mime, size, sha256, status, chunk_count, error, created_at)
           VALUES (?, ?, ?, ?, ?, 'ready', ?, NULL, ?)`,
        )
        .run(docId, doc.filename, doc.mime ?? null, doc.size, doc.sha256, chunks.length, createdAt);

      const insertChunk = this.db.prepare(
        'INSERT INTO chunks (id, document_id, idx, content, char_count) VALUES (?, ?, ?, ?, ?)',
      );
      const insertEmbedding = this.db.prepare(
        'INSERT INTO embeddings (chunk_id, dim, vector, model) VALUES (?, ?, ?, ?)',
      );

      for (let i = 0; i < chunks.length; i++) {
        const chunkId = `chk_${crypto.randomUUID()}`;
        const content = chunks[i].content;
        insertChunk.run(chunkId, docId, i, content, content.length);
        const vec = normalize(Float32Array.from(vectors[i]));
        insertEmbedding.run(chunkId, vec.length, encodeVector(vec), embeddingModel);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      id: docId,
      filename: doc.filename,
      mime: doc.mime ?? null,
      size: doc.size,
      sha256: doc.sha256,
      status: 'ready',
      chunkCount: chunks.length,
      error: null,
      createdAt,
    };
  }

  /** 按 sha256 查找文档（用于上传去重） */
  findDocumentBySha256(sha256: string): DocumentRecord | undefined {
    const row = this.db.prepare('SELECT * FROM documents WHERE sha256 = ?').get(sha256) as Record<string, unknown> | undefined;
    return row ? this.mapDocument(row) : undefined;
  }

  /** 按 id 获取文档 */
  getDocument(id: string): DocumentRecord | undefined {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapDocument(row) : undefined;
  }

  /** 列出全部文档（按创建时间倒序） */
  listDocuments(): DocumentRecord[] {
    const rows = this.db.prepare('SELECT * FROM documents ORDER BY created_at DESC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapDocument(r));
  }

  /** 删除文档（级联删除 chunks 与 embeddings） */
  deleteDocument(id: string): boolean {
    const result = this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  /** 获取某文档的全部文本块 */
  getChunksByDocument(documentId: string): ChunkRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM chunks WHERE document_id = ? ORDER BY idx ASC')
      .all(documentId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      idx: Number(r.idx),
      content: String(r.content),
      charCount: Number(r.char_count),
    }));
  }

  /** 按 id 获取单个文本块（附带文件名） */
  getChunk(chunkId: string): (ChunkRecord & { filename: string }) | undefined {
    const row = this.db
      .prepare(
        `SELECT c.*, d.filename FROM chunks c
         JOIN documents d ON d.id = c.document_id
         WHERE c.id = ?`,
      )
      .get(chunkId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      documentId: String(row.document_id),
      idx: Number(row.idx),
      content: String(row.content),
      charCount: Number(row.char_count),
      filename: String(row.filename),
    };
  }

  /** 统计信息 */
  stats(): VectorStoreStats {
    const docs = this.db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number };
    const chunks = this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number };
    const embs = this.db.prepare('SELECT COUNT(*) AS n FROM embeddings').get() as { n: number };
    const dimRow = this.db.prepare('SELECT dim FROM embeddings LIMIT 1').get() as { dim: number } | undefined;
    return {
      documents: Number(docs.n),
      chunks: Number(chunks.n),
      embeddings: Number(embs.n),
      dim: dimRow ? Number(dimRow.dim) : 0,
    };
  }

  /**
   * 混合检索：向量相似度 + 关键词 BM25，RRF 融合。
   * @param queryVector 查询向量（会被归一化）
   * @param queryText 查询原文（用于关键词路）
   */
  search(queryVector: Float32Array, queryText: string, options: SearchOptions = {}): SearchResult[] {
    const topK = options.topK ?? 5;
    const filterDocs = options.documentIds && options.documentIds.length > 0 ? new Set(options.documentIds) : null;

    // 读取全部块与向量（过滤文档）
    const rows = this.db
      .prepare(
        `SELECT c.id AS chunk_id, c.document_id, c.idx, c.content, d.filename, e.vector
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
         JOIN embeddings e ON e.chunk_id = c.id`,
      )
      .all() as Record<string, unknown>[];

    const candidates: {
      chunkId: string;
      documentId: string;
      filename: string;
      idx: number;
      content: string;
      vector: Float32Array;
    }[] = [];

    for (const r of rows) {
      if (filterDocs && !filterDocs.has(String(r.document_id))) continue;
      candidates.push({
        chunkId: String(r.chunk_id),
        documentId: String(r.document_id),
        filename: String(r.filename),
        idx: Number(r.idx),
        content: String(r.content),
        vector: decodeVector(r.vector as Uint8Array),
      });
    }
    if (candidates.length === 0) return [];

    const qv = normalize(Float32Array.from(queryVector));

    // ---- 路 1：向量相似度 ----
    const vecScored = candidates.map((c) => ({ c, score: dot(qv, c.vector) }));
    const vecRank = new Map<string, number>();
    [...vecScored]
      .sort((a, b) => b.score - a.score)
      .forEach((item, i) => vecRank.set(item.c.chunkId, i + 1));

    // ---- 路 2：关键词 BM25 ----
    const queryTokens = Array.from(new Set(tokenizeForKeyword(queryText)));
    const textTokensList = candidates.map((c) => tokenizeForKeyword(c.content));
    const avgLen = textTokensList.reduce((s, t) => s + t.length, 0) / Math.max(candidates.length, 1);
    const docFreq = new Map<string, number>();
    for (const tokens of textTokensList) {
      for (const t of new Set(tokens)) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
    }
    const kwScored = candidates.map((c, i) => ({
      c,
      score: keywordScore(queryTokens, textTokensList[i], docFreq, candidates.length, avgLen),
    }));
    const kwRank = new Map<string, number>();
    [...kwScored]
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .forEach((item, i) => kwRank.set(item.c.chunkId, i + 1));

    // ---- RRF 融合 ----
    const K = 60;
    const vectorScoreMap = new Map(vecScored.map((x) => [x.c.chunkId, x.score]));
    const keywordScoreMap = new Map(kwScored.map((x) => [x.c.chunkId, x.score]));

    const fused = candidates.map((c) => {
      const vr = vecRank.get(c.chunkId) ?? Number.MAX_SAFE_INTEGER;
      const kr = kwRank.get(c.chunkId);
      const rrf = 1 / (K + vr) + (kr !== undefined ? 1 / (K + kr) : 0);
      return {
        chunkId: c.chunkId,
        documentId: c.documentId,
        filename: c.filename,
        idx: c.idx,
        content: c.content,
        score: rrf,
        vectorScore: vectorScoreMap.get(c.chunkId) ?? 0,
        keywordScore: keywordScoreMap.get(c.chunkId) ?? 0,
      } satisfies SearchResult;
    });

    fused.sort((a, b) => b.score - a.score);
    return fused.slice(0, topK);
  }

  /** 将数据库行映射为文档记录 */
  private mapDocument(row: Record<string, unknown>): DocumentRecord {
    return {
      id: String(row.id),
      filename: String(row.filename),
      mime: row.mime === null || row.mime === undefined ? null : String(row.mime),
      size: Number(row.size),
      sha256: String(row.sha256),
      status: String(row.status),
      chunkCount: Number(row.chunk_count),
      error: row.error === null || row.error === undefined ? null : String(row.error),
      createdAt: String(row.created_at),
    };
  }
}
