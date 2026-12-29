/**
 * document-service.ts —— 文档入库服务
 *
 * 负责完整的上传处理流水线：
 *   文件缓冲区 → 解析纯文本 → 切分文本块 → 向量化 → 写入向量数据库
 * 同时处理：格式校验、SHA-256 去重、空内容拦截。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { EmbeddingProvider } from '../embedding/types.js';
import type { DocumentRecord, VectorStore, VectorStoreStats } from '../db/vector-store.js';
import { chunkText } from '../ingest/chunker.js';
import { isSupportedFile, parseFile, UnsupportedFileError } from '../ingest/parsers.js';
import { logger } from '../logger.js';

/** 入库结果 */
export interface IngestResult {
  document: DocumentRecord;
  /** 是否命中了内容去重（相同 SHA-256 已存在） */
  duplicate: boolean;
}

/** 文档服务 */
export class DocumentService {
  constructor(
    private readonly vectorStore: VectorStore,
    private readonly embedding: EmbeddingProvider,
    private readonly config: AppConfig,
  ) {}

  /**
   * 处理一个上传的文件缓冲区：解析 → 切分 → 向量化 → 入库。
   * @throws UnsupportedFileError 格式不支持
   * @throws Error 文件过大 / 内容为空
   */
  async ingestBuffer(input: { buffer: Buffer; filename: string; mime?: string }): Promise<IngestResult> {
    const { buffer, filename, mime } = input;

    if (!isSupportedFile(filename)) throw new UnsupportedFileError(filename);

    const maxBytes = this.config.maxUploadMb * 1024 * 1024;
    if (buffer.length > maxBytes) {
      throw new Error(`文件过大：${(buffer.length / 1024 / 1024).toFixed(1)}MB，上限 ${this.config.maxUploadMb}MB`);
    }

    // 1. 内容哈希去重
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = this.vectorStore.findDocumentBySha256(sha256);
    if (existing) {
      logger.info(`命中内容去重：${filename} == ${existing.filename}`);
      return { document: existing, duplicate: true };
    }

    // 2. 解析纯文本
    const parsed = await parseFile(buffer, filename);
    const text = parsed.text;
    if (!text.trim()) {
      throw new Error('未能从文档中解析出文本内容（可能是扫描件或空文件）');
    }

    // 3. 切分
    const chunks = chunkText(text, {
      chunkSize: this.config.chunkSize,
      overlap: this.config.chunkOverlap,
    });
    if (chunks.length === 0) throw new Error('文档切分后为空');

    // 4. 向量化
    const vectors = await this.embedding.embed(chunks);
    if (vectors.length !== chunks.length) {
      throw new Error(`向量化数量异常：期望 ${chunks.length}，实际 ${vectors.length}`);
    }

    // 5. 入库（事务）
    const docId = `doc_${crypto.randomUUID()}`;
    const document = this.vectorStore.insertDocument(
      {
        id: docId,
        filename,
        mime: mime ?? null,
        size: buffer.length,
        sha256,
      },
      chunks.map((content) => ({ content })),
      vectors,
      this.embedding.model,
    );

    logger.info(`入库成功：${filename} → ${document.chunkCount} 块（${parsed.kind} 解析，${this.embedding.name} 向量化）`);
    return { document, duplicate: false };
  }

  /** 从本地路径读取文件并入库（CLI 批量导入使用） */
  async ingestFilePath(filePath: string): Promise<IngestResult> {
    const buffer = fs.readFileSync(filePath);
    const filename = path.basename(filePath);
    return this.ingestBuffer({ buffer, filename });
  }

  /** 列出全部文档 */
  list(): DocumentRecord[] {
    return this.vectorStore.listDocuments();
  }

  /** 删除文档 */
  delete(id: string): boolean {
    return this.vectorStore.deleteDocument(id);
  }

  /** 统计信息 */
  stats(): VectorStoreStats {
    return this.vectorStore.stats();
  }
}
