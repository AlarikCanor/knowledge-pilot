/**
 * api.test.ts —— HTTP API 集成测试
 * 启动一个监听随机端口的服务，用 fetch 走完整的上传 → 问答 → 会话 → 删除流程。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { loadConfig } from '../src/config.js';
import { createContainer, type AppContainer } from '../src/container.js';
import { createApp } from '../src/app.js';

let container: AppContainer;
let server: Server;
let baseUrl = '';

before(async () => {
  const config = loadConfig(process.cwd(), {
    dbPath: ':memory:',
    llmProvider: 'mock',
    embeddingProvider: 'local',
    embeddingDim: 256,
    chunkSize: 200,
    chunkOverlap: 30,
  });
  container = createContainer(config);
  const app = createApp(container);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  container.close();
});

test('GET /api/health 与 /api/stats', async () => {
  const health = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.llm.provider, 'mock');
  assert.equal(health.embedding.provider, 'local');

  const stats = await (await fetch(`${baseUrl}/api/stats`)).json();
  assert.equal(stats.documents, 0);
});

test('上传文件（multipart）→ 列表 → 问答 → 删除', async () => {
  // 构造 multipart 请求
  const form = new FormData();
  const content = '报销流程：员工先在 OA 填写报销单，上传发票，部门经理审批后财务打款，一般 5 个工作日内到账。';
  form.append('files', new Blob([content], { type: 'text/markdown' }), '报销流程.md');

  const uploadResp = await fetch(`${baseUrl}/api/documents`, { method: 'POST', body: form });
  assert.equal(uploadResp.status, 201);
  const uploadData = await uploadResp.json();
  assert.equal(uploadData.succeeded, 1);
  const docId = uploadData.results[0].document.id;

  // 文档列表
  const list = await (await fetch(`${baseUrl}/api/documents`)).json();
  assert.equal(list.total, 1);
  assert.equal(list.documents[0].filename, '报销流程.md');

  // 问答
  const chatResp = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: '报销多久到账？' }),
  });
  assert.equal(chatResp.status, 200);
  const chat = await chatResp.json();
  assert.ok(chat.answer.includes('5 个工作日'), `回答：${chat.answer}`);
  assert.ok(chat.citations.length > 0);
  assert.ok(chat.sessionId);

  // 会话详情
  const session = await (await fetch(`${baseUrl}/api/sessions/${chat.sessionId}`)).json();
  assert.equal(session.messages.length, 2);

  // 检索调试
  const search = await (
    await fetch(`${baseUrl}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '发票', topK: 3 }),
    })
  ).json();
  assert.ok(search.count > 0);

  // 删除
  const del = await (await fetch(`${baseUrl}/api/documents/${docId}`, { method: 'DELETE' })).json();
  assert.equal(del.ok, true);
  const list2 = await (await fetch(`${baseUrl}/api/documents`)).json();
  assert.equal(list2.total, 0);
});

test('错误处理：空问题返回 400，未知文档删除返回 404', async () => {
  const r = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: '' }),
  });
  assert.equal(r.status, 400);

  const d = await fetch(`${baseUrl}/api/documents/doc_not_exist`, { method: 'DELETE' });
  assert.equal(d.status, 404);
});
