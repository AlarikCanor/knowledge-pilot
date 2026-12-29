/**
 * routes/documents.ts —— 文档管理接口
 *
 *   GET    /api/documents        文档列表
 *   POST   /api/documents        上传文件（multipart/form-data，字段名 files，可多文件）
 *   DELETE /api/documents/:id    删除文档（级联删除块与向量）
 *   POST   /api/search           检索调试接口（不走 LLM）
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import type { AppContainer } from '../container.js';
import { logger } from '../logger.js';

/**
 * 修复 multipart 文件名编码：部分客户端以 latin1 传输 UTF-8 文件名，
 * 这里尝试按 latin1 → utf8 还原；若还原结果包含替换符则保留原值。
 */
function fixFilename(name: string): string {
  try {
    const converted = Buffer.from(name, 'latin1').toString('utf8');
    if (converted && !converted.includes('\ufffd') && converted !== name) return converted;
  } catch {
    // 忽略
  }
  return name;
}

/** 文档路由工厂 */
export function documentsRouter(container: AppContainer): Router {
  const router = Router();

  // 内存存储：文件不落盘，直接解析入库
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: container.config.maxUploadMb * 1024 * 1024, files: 20 },
  });

  // 文档列表
  router.get('/documents', (_req: Request, res: Response) => {
    const documents = container.documentService.list();
    res.json({ total: documents.length, documents });
  });

  // 上传文件（支持单文件字段 file 或多文件字段 files / 任意字段名）
  router.post(
    '/documents',
    upload.any(),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const files = (req.files as Express.Multer.File[] | undefined) ?? [];
        if (files.length === 0) {
          res.status(400).json({
            error: { code: 'NO_FILE', message: '请使用 multipart/form-data 上传文件，字段名 files（或 file）。' },
          });
          return;
        }

        const results: { filename: string; duplicate: boolean; document: unknown }[] = [];
        const errors: { filename: string; message: string }[] = [];

        for (const f of files) {
          const filename = fixFilename(f.originalname);
          try {
            const r = await container.documentService.ingestBuffer({
              buffer: f.buffer,
              filename,
              mime: f.mimetype,
            });
            results.push({ filename, duplicate: r.duplicate, document: r.document });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.warn(`文件入库失败：${filename} —— ${message}`);
            errors.push({ filename, message });
          }
        }

        res.status(results.length > 0 ? 201 : 400).json({
          ok: errors.length === 0,
          total: files.length,
          succeeded: results.length,
          failed: errors.length,
          results,
          errors,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // 删除文档
  router.delete('/documents/:id', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const ok = container.documentService.delete(id);
    if (!ok) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: `文档不存在：${id}` } });
      return;
    }
    res.json({ ok: true, id });
  });

  // 检索调试：直接返回混合检索结果（不经过 LLM）
  router.post('/search', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const query = String(req.body?.query ?? '').trim();
      if (!query) {
        res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'query 不能为空' } });
        return;
      }
      const topK = Math.min(Math.max(Number(req.body?.topK) || container.config.retrievalTopK, 1), 20);
      const [qv] = await container.embedding.embed([query]);
      const results = container.vectorStore.search(qv, query, { topK });
      res.json({ query, count: results.length, results });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
