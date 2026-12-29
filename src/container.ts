/**
 * container.ts —— 依赖容器
 *
 * 把配置、数据库、向量存储、Embedding、LLM、Agent、服务组装到一起。
 * 测试时可以传入 override 配置构造独立实例（例如 ':memory:' 数据库 + mock LLM）。
 */

import { loadConfig, resolveEmbeddingProvider, resolveLlmProvider, type AppConfig } from './config.js';
import { openDatabase, type AppDatabase } from './db/database.js';
import { VectorStore } from './db/vector-store.js';
import { LocalHashEmbedding } from './embedding/local-embedding.js';
import { OpenAIEmbedding } from './embedding/openai-embedding.js';
import type { EmbeddingProvider } from './embedding/types.js';
import { MockLLM } from './llm/mock-llm.js';
import { OpenAIChatLLM } from './llm/openai-llm.js';
import type { LLMProvider } from './llm/types.js';
import { KnowledgeAgent } from './agent/agent.js';
import { DocumentService } from './services/document-service.js';
import { ChatService } from './services/chat-service.js';
import { logger } from './logger.js';

/** 应用容器：所有服务单例 */
export interface AppContainer {
  config: AppConfig;
  db: AppDatabase;
  vectorStore: VectorStore;
  embedding: EmbeddingProvider;
  llm: LLMProvider;
  agent: KnowledgeAgent;
  documentService: DocumentService;
  chatService: ChatService;
  /** 关闭数据库连接 */
  close(): void;
}

/**
 * 创建应用容器。
 * @param config 配置（默认从环境变量加载）
 */
export function createContainer(config: AppConfig = loadConfig()): AppContainer {
  const db = openDatabase(config.dbPath);
  const vectorStore = new VectorStore(db);

  // ---- Embedding ----
  const embKind = resolveEmbeddingProvider(config);
  const embedding: EmbeddingProvider =
    embKind === 'openai'
      ? new OpenAIEmbedding({
          baseUrl: config.embeddingBaseUrl,
          apiKey: config.embeddingApiKey,
          model: config.embeddingModel,
          timeoutMs: config.llmTimeoutMs,
        })
      : new LocalHashEmbedding(config.embeddingDim);

  // ---- LLM ----
  const llmKind = resolveLlmProvider(config);
  const llm: LLMProvider =
    llmKind === 'openai'
      ? new OpenAIChatLLM({
          baseUrl: config.llmBaseUrl,
          apiKey: config.llmApiKey,
          model: config.llmModel,
          timeoutMs: config.llmTimeoutMs,
        })
      : new MockLLM();

  logger.info(`LLM 提供方：${llm.name}（${llm.model}）；Embedding 提供方：${embedding.name}（${embedding.model}）`);

  const agent = new KnowledgeAgent({ llm, embedding, vectorStore, config });
  const documentService = new DocumentService(vectorStore, embedding, config);
  const chatService = new ChatService(db, agent);

  return {
    config,
    db,
    vectorStore,
    embedding,
    llm,
    agent,
    documentService,
    chatService,
    close: () => db.close(),
  };
}
