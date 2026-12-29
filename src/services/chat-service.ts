/**
 * chat-service.ts —— 会话管理服务
 *
 * 负责：
 *   - 会话的创建、列出、读取、删除；
 *   - 调用 KnowledgeAgent 回答用户问题；
 *   - 把用户消息、助手回答（含引用与步骤）持久化到 SQLite。
 */

import crypto from 'node:crypto';
import type { AppDatabase } from '../db/database.js';
import { nowIso } from '../db/database.js';
import type { KnowledgeAgent, AgentEvent, AgentResult, AgentStep } from '../agent/agent.js';
import type { Citation } from '../agent/tools.js';
import type { ChatMessage } from '../llm/types.js';

/** 会话记录 */
export interface SessionRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
}

/** 消息记录 */
export interface MessageRecord {
  id: number;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  steps: AgentStep[];
  createdAt: string;
}

/** 一次问答的返回 */
export interface ChatAnswer extends AgentResult {
  sessionId: string;
}

/** 会话服务 */
export class ChatService {
  constructor(
    private readonly db: AppDatabase,
    private readonly agent: KnowledgeAgent,
  ) {}

  /**
   * 提问并返回回答。
   * @param question 用户问题
   * @param sessionId 会话 id（为空则新建会话）
   * @param onEvent SSE 步骤事件回调
   */
  async ask(question: string, sessionId?: string, onEvent?: (e: AgentEvent) => void): Promise<ChatAnswer> {
    const q = question.trim();
    if (!q) throw new Error('question 不能为空');

    const now = nowIso();
    let sid = sessionId?.trim() || '';

    if (!sid) {
      sid = `ses_${crypto.randomUUID()}`;
      this.db
        .prepare('INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(sid, q.slice(0, 40), now, now);
    } else {
      const exists = this.db.prepare('SELECT id FROM sessions WHERE id = ?').get(sid);
      if (!exists) {
        this.db
          .prepare('INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
          .run(sid, q.slice(0, 40), now, now);
      }
    }

    // 读取最近 12 条历史（仅 user / assistant），转换为 Agent 的对话历史
    const historyRows = this.db
      .prepare(
        `SELECT role, content FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT 12`,
      )
      .all(sid) as { role: string; content: string }[];
    const history: ChatMessage[] = historyRows
      .reverse()
      .filter((r) => r.role === 'user' || r.role === 'assistant')
      .map((r) => ({ role: r.role as 'user' | 'assistant', content: r.content }));

    // 调用 Agent
    const result = await this.agent.ask(q, { history, onEvent });

    // 持久化两条消息
    const insertMsg = this.db.prepare(
      `INSERT INTO messages (session_id, role, content, citations, steps, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insertMsg.run(sid, 'user', q, null, null, now);
    insertMsg.run(
      sid,
      'assistant',
      result.answer,
      JSON.stringify(result.citations),
      JSON.stringify(result.steps),
      nowIso(),
    );
    this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(nowIso(), sid);

    return { sessionId: sid, ...result };
  }

  /** 列出全部会话（按更新时间倒序，带消息数） */
  listSessions(): SessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.title, s.created_at, s.updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
         FROM sessions s ORDER BY s.updated_at DESC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      messageCount: Number(r.message_count),
    }));
  }

  /** 获取会话及其全部消息 */
  getSession(id: string): { session: SessionRecord; messages: MessageRecord[] } | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;

    const msgRows = this.db
      .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC')
      .all(id) as Record<string, unknown>[];

    return {
      session: {
        id: String(row.id),
        title: String(row.title),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      },
      messages: msgRows.map((m) => ({
        id: Number(m.id),
        sessionId: String(m.session_id),
        role: String(m.role) as 'user' | 'assistant',
        content: String(m.content),
        citations: safeJsonParse<Citation[]>(m.citations, []),
        steps: safeJsonParse<AgentStep[]>(m.steps, []),
        createdAt: String(m.created_at),
      })),
    };
  }

  /** 删除会话（级联删除消息） */
  deleteSession(id: string): boolean {
    const result = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }
}

/** 安全解析 JSON 字段 */
function safeJsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
