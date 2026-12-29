/**
 * database.ts —— SQLite 数据库初始化与表结构
 *
 * 使用 Node.js 内置的 node:sqlite（Node ≥ 22.5），无需任何原生扩展。
 * 同一个 SQLite 文件里存放：
 *   - documents  文档元数据
 *   - chunks     切分后的文本块
 *   - embeddings 每个文本块的向量（BLOB，Float32）
 *   - sessions / messages 多轮会话记录
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 数据库句柄类型别名 */
export type AppDatabase = DatabaseSync;

/** 建表 SQL：使用 IF NOT EXISTS，可重复执行 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  filename    TEXT NOT NULL,
  mime        TEXT,
  size        INTEGER NOT NULL DEFAULT 0,
  sha256      TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL DEFAULT 'ready',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  idx         INTEGER NOT NULL,
  content     TEXT NOT NULL,
  char_count  INTEGER NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);

CREATE TABLE IF NOT EXISTS embeddings (
  chunk_id TEXT PRIMARY KEY,
  dim      INTEGER NOT NULL,
  vector   BLOB NOT NULL,
  model    TEXT NOT NULL,
  FOREIGN KEY (chunk_id) REFERENCES chunks(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  citations  TEXT,
  steps      TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
`;

/**
 * 打开（或创建）数据库并初始化表结构。
 * @param dbPath 数据库文件路径，或 ':memory:'
 */
export function openDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);

  // WAL 模式提升并发读性能（内存库无需设置）
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  // 开启外键约束，删除文档时级联删除其 chunks 与 embeddings
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

/** 当前时间的 ISO 字符串（统一时间格式） */
export function nowIso(): string {
  return new Date().toISOString();
}
