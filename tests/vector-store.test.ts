/**
 * vector-store.test.ts —— 向量数据库单元测试
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/database.js';
import { VectorStore, tokenizeForKeyword } from '../src/db/vector-store.js';
import { LocalHashEmbedding } from '../src/embedding/local-embedding.js';

const embedding = new LocalHashEmbedding(128);

function makeStore(): VectorStore {
  return new VectorStore(openDatabase(':memory:'));
}

test('tokenizeForKeyword 中文二元组 + 英文单词', () => {
  const tokens = tokenizeForKeyword('知识库 RAG system');
  assert.ok(tokens.includes('知识'));
  assert.ok(tokens.includes('识库'));
  assert.ok(tokens.includes('rag'));
  assert.ok(tokens.includes('system'));
});

test('插入文档并检索命中', async () => {
  const store = makeStore();
  const texts = ['报销标准：差旅住宿费每晚不超过 500 元。', '新员工入职需要携带身份证和学历证明。'];
  const vectors = await embedding.embed(texts);
  const doc = store.insertDocument(
    { id: 'doc_1', filename: '制度.md', mime: 'text/markdown', size: 100, sha256: 'abc' },
    texts.map((content) => ({ content })),
    vectors,
    embedding.model,
  );
  assert.equal(doc.chunkCount, 2);

  const [qv] = await embedding.embed(['住宿费报销多少']);
  const results = store.search(qv, '住宿费报销多少', { topK: 2 });
  assert.ok(results.length > 0);
  assert.ok(results[0].content.includes('住宿'));
  assert.ok(results[0].score > 0);
});

test('按文档过滤与删除级联', async () => {
  const store = makeStore();
  const v1 = await embedding.embed(['苹果是一种水果。']);
  const v2 = await embedding.embed(['香蕉也是一种水果。']);
  store.insertDocument({ id: 'd1', filename: 'a.md', mime: null, size: 1, sha256: 's1' }, [{ content: '苹果是一种水果。' }], v1, 'm');
  store.insertDocument({ id: 'd2', filename: 'b.md', mime: null, size: 1, sha256: 's2' }, [{ content: '香蕉也是一种水果。' }], v2, 'm');

  const [qv] = await embedding.embed(['水果']);
  const onlyD2 = store.search(qv, '水果', { topK: 5, documentIds: ['d2'] });
  assert.equal(onlyD2.length, 1);
  assert.equal(onlyD2[0].documentId, 'd2');

  assert.equal(store.deleteDocument('d1'), true);
  assert.equal(store.getDocument('d1'), undefined);
  assert.equal(store.stats().documents, 1);
  assert.equal(store.stats().chunks, 1);
  assert.equal(store.stats().embeddings, 1);
});

test('findDocumentBySha256 去重查询', async () => {
  const store = makeStore();
  const vecs = await embedding.embed(['测试内容']);
  store.insertDocument({ id: 'd1', filename: 'a.md', mime: null, size: 1, sha256: 'same-hash' }, [{ content: '测试内容' }], vecs, 'm');
  assert.equal(store.findDocumentBySha256('same-hash')?.id, 'd1');
  assert.equal(store.findDocumentBySha256('other'), undefined);
});
