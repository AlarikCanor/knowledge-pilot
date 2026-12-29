/**
 * routes/system.ts —— 系统状态接口
 *
 *   GET /api/health   健康检查（LLM / Embedding 提供方、版本）
 *   GET /api/stats    统计信息（文档数、块数、会话数等）
 *   GET /api/config   前端可见的配置（不含任何密钥）
 */

import { Router, type Request, type Response } from 'express';
import type { AppContainer } from '../container.js';
import { PROMPT_VERSION } from '../agent/prompts.js';

/** 应用版本号 */
export const APP_VERSION = '1.0.0';

/** 系统路由工厂 */
export function systemRouter(container: AppContainer): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      version: APP_VERSION,
      promptVersion: PROMPT_VERSION,
      time: new Date().toISOString(),
      llm: { provider: container.llm.name, model: container.llm.model },
      embedding: { provider: container.embedding.name, model: container.embedding.model, dim: container.embedding.dim },
    });
  });

  router.get('/stats', (_req: Request, res: Response) => {
    const vs = container.vectorStore.stats();
    const sessions = container.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number };
    const messages = container.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number };
    res.json({
      documents: vs.documents,
      chunks: vs.chunks,
      embeddings: vs.embeddings,
      dim: vs.dim,
      sessions: Number(sessions.n),
      messages: Number(messages.n),
    });
  });

  router.get('/config', (_req: Request, res: Response) => {
    const c = container.config;
    res.json({
      version: APP_VERSION,
      llmProvider: container.llm.name,
      llmModel: container.llm.model,
      embeddingProvider: container.embedding.name,
      embeddingModel: container.embedding.model,
      embeddingDim: container.embedding.dim,
      chunkSize: c.chunkSize,
      chunkOverlap: c.chunkOverlap,
      retrievalTopK: c.retrievalTopK,
      agentMaxSteps: c.agentMaxSteps,
      maxUploadMb: c.maxUploadMb,
    });
  });

  return router;
}
