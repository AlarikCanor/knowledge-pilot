/**
 * app.ts —— Express 应用组装
 *
 * 负责中间件、路由挂载、静态前端、404 与统一错误处理。
 * 与 HTTP 监听分离（index.ts 负责 listen），便于测试直接使用 app。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { AppContainer } from './container.js';
import { logger } from './logger.js';
import { systemRouter } from './routes/system.js';
import { documentsRouter } from './routes/documents.js';
import { chatRouter } from './routes/chat.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 创建 Express 应用 */
export function createApp(container: AppContainer): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // 简单 CORS（方便本地前后端分离调试）
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // ---- API 路由 ----
  app.use('/api', systemRouter(container));
  app.use('/api', documentsRouter(container));
  app.use('/api', chatRouter(container));

  // ---- 静态前端 ----
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  // ---- API 404 ----
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
  });

  // ---- 统一错误处理 ----
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `文件超过大小上限（${container.config.maxUploadMb}MB）`
          : `上传失败：${err.message}`;
      res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: { code: err.code, message } });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    logger.error(`未处理异常：${message}`);
    if (res.headersSent) return;
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message } });
  });

  return app;
}
