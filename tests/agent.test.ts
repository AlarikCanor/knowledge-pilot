/**
 * agent.test.ts —— 文档入库 + Agent 问答端到端测试（离线：local embedding + mock LLM）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createContainer } from '../src/container.js';

function makeContainer() {
  const config = loadConfig(process.cwd(), {
    dbPath: ':memory:',
    llmProvider: 'mock',
    embeddingProvider: 'local',
    embeddingDim: 256,
    chunkSize: 200,
    chunkOverlap: 30,
    agentMaxSteps: 6,
    retrievalTopK: 3,
  });
  return createContainer(config);
}

test('上传文本 → 检索 → 问答带引用 → 会话持久化', async () => {
  const c = createContainer(
    loadConfig(process.cwd(), {
      dbPath: ':memory:',
      llmProvider: 'mock',
      embeddingProvider: 'local',
      embeddingDim: 256,
      chunkSize: 200,
      chunkOverlap: 30,
      agentMaxSteps: 6,
      retrievalTopK: 3,
    }),
  );

  const content = '公司差旅报销制度：一线城市住宿标准为每人每晚 600 元，其他城市为 400 元。餐补每天 100 元。出差需提前在 OA 提交申请。';
  const r = await c.documentService.ingestBuffer({
    buffer: Buffer.from(content, 'utf8'),
    filename: '差旅制度.md',
    mime: 'text/markdown',
  });
  assert.equal(r.duplicate, false);
  assert.ok(r.document.chunkCount >= 1);

  // 重复上传应命中内容去重
  const r2 = await c.documentService.ingestBuffer({
    buffer: Buffer.from(content, 'utf8'),
    filename: '差旅制度副本.md',
  });
  assert.equal(r2.duplicate, true);
  assert.equal(r2.document.id, r.document.id);

  const answer = await c.chatService.ask('一线城市住宿标准是多少？');
  assert.ok(answer.answer.includes('600'), `回答应包含 600：${answer.answer}`);
  assert.ok(answer.citations.length > 0, '应返回引用来源');
  assert.equal(answer.citations[0].filename, '差旅制度.md');
  assert.ok(answer.steps.some((s) => s.type === 'tool' && s.name === 'search_knowledge'));
  assert.ok(answer.steps.some((s) => s.type === 'review'), '应有自检步骤');
  assert.ok(answer.sessionId.startsWith('ses_'));

  // 会话记录
  const sessions = c.chatService.listSessions();
  assert.equal(sessions.length, 1);
  const detail = c.chatService.getSession(answer.sessionId);
  assert.ok(detail);
  assert.equal(detail!.messages.length, 2);
  assert.equal(detail!.messages[0].role, 'user');
  assert.equal(detail!.messages[1].role, 'assistant');
  assert.ok(detail!.messages[1].citations.length > 0);

  c.close();
});

test('知识库为空时诚实回答未找到', async () => {
  const c = makeContainer();
  const answer = await c.chatService.ask('火星基地的开放时间？');
  assert.ok(answer.answer.includes('暂未找到') || answer.answer.includes('没有找到'));
  assert.equal(answer.citations.length, 0);
  c.close();
});

test('删除文档后检索不到', async () => {
  const c = makeContainer();
  const r = await c.documentService.ingestBuffer({
    buffer: Buffer.from('产品的保修期是三年。', 'utf8'),
    filename: '保修.md',
  });
  assert.equal(c.documentService.delete(r.document.id), true);
  const answer = await c.chatService.ask('保修期多久？');
  assert.equal(answer.citations.length, 0);
  c.close();
});
