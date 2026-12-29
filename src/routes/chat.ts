/**
 * routes/chat.ts —— 问答与会话接口
 *
 *   POST   /api/chat               提问（JSON）
 *   POST   /api/chat/stream        提问（SSE 事件流：tool / review / answer）
 *   GET    /api/sessions           会话列表
 *   GET    /api/sessions/:id       会话详情（含消息、引用、步骤）
 *   DELETE /api/sessions/:id       删除会话
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import type { AppContainer } from '../container.js';
import { logger } from '../logger.js';

/** 问答路由工厂 */
export function chatRouter(container: AppContainer): Router {
  const router = Router();

  // 普通提问
  router.post('/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const question = String(req.body?.question ?? '').trim();
      const sessionId = req.body?.sessionId ? String(req.body.sessionId) : undefined;
      if (!question) {
        res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'question 不能为空' } });
        return;
      }
      const result = await container.chatService.ask(question, sessionId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // SSE 流式提问：把 Agent 的每一步实时推给前端
  router.post('/chat/stream', async (req: Request, res: Response) => {
    const question = String(req.body?.question ?? '').trim();
    const sessionId = req.body?.sessionId ? String(req.body.sessionId) : undefined;
    if (!question) {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'question 不能为空' } });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (event: string, data: unknown): void => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const result = await container.chatService.ask(question, sessionId, (e) => {
        if (e.type === 'tool') {
          send('step', { step: e.step, type: 'tool', name: e.name, arguments: e.arguments });
        } else if (e.type === 'review') {
          send('step', { step: e.step, type: 'review' });
        }
      });
      send('answer', result);
      send('done', { sessionId: result.sessionId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`SSE 问答失败：${message}`);
      send('error', { message });
    } finally {
      res.end();
    }
  });

  // 会话列表
  router.get('/sessions', (_req: Request, res: Response) => {
    const sessions = container.chatService.listSessions();
    res.json({ total: sessions.length, sessions });
  });

  // 会话详情
  router.get('/sessions/:id', (req: Request, res: Response) => {
    const data = container.chatService.getSession(String(req.params.id));
    if (!data) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '会话不存在' } });
      return;
    }
    res.json(data);
  });

  // 删除会话
  router.delete('/sessions/:id', (req: Request, res: Response) => {
    const ok = container.chatService.deleteSession(String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: '会话不存在' } });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
