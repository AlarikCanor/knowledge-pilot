/**
 * chunker.test.ts —— 文本切分器单元测试
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, cleanText, estimateTokens } from '../src/ingest/chunker.js';

test('cleanText 统一换行并压缩空行', () => {
  const out = cleanText('a\r\nb\r\n\r\n\r\n\r\nc  \n');
  assert.equal(out, 'a\nb\n\nc');
});

test('空文本返回空数组', () => {
  assert.deepEqual(chunkText('   \n\n  '), []);
});

test('短文本切成一个块', () => {
  const chunks = chunkText('这是一段很短的文字。');
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0], '这是一段很短的文字。');
});

test('长文本切分成多个块且每块不超限（允许少量重叠）', () => {
  const para = '这是一个用于测试的句子，包含足够多的字符来模拟真实文档内容。';
  const text = Array.from({ length: 40 }, (_, i) => `第${i + 1}段：${para}`).join('\n\n');
  const chunks = chunkText(text, { chunkSize: 200, overlap: 30 });
  assert.ok(chunks.length > 5, `应切成多个块，实际 ${chunks.length}`);
  for (const c of chunks) {
    assert.ok(c.length <= 200 * 1.5, `块长度异常：${c.length}`);
    assert.ok(c.trim().length > 0);
  }
  // 重叠：后一块开头应包含前一块尾部内容（至少部分块满足）
  const overlapped = chunks.some((c, i) => i > 0 && c.includes(chunks[i - 1].slice(-20)));
  assert.ok(overlapped, '应存在重叠片段');
});

test('超长无标点文本会被硬切', () => {
  const text = '啊'.repeat(1000);
  const chunks = chunkText(text, { chunkSize: 100, overlap: 0 });
  assert.ok(chunks.length >= 10);
  for (const c of chunks) assert.ok(c.length <= 100);
});

test('estimateTokens 粗略估算', () => {
  assert.equal(estimateTokens('123456'), 4);
});
