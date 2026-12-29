/**
 * parser.test.ts —— 文档解析器单元测试
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedFile, parseFile, stripHtml, UnsupportedFileError } from '../src/ingest/parsers.js';

test('isSupportedFile 识别常见扩展名', () => {
  assert.equal(isSupportedFile('a.pdf'), true);
  assert.equal(isSupportedFile('a.DOCX'), true);
  assert.equal(isSupportedFile('a.md'), true);
  assert.equal(isSupportedFile('a.exe'), false);
  assert.equal(isSupportedFile('noext'), false);
});

test('解析 Markdown / 纯文本', async () => {
  const buf = Buffer.from('# 标题\n\n正文内容', 'utf8');
  const r = await parseFile(buf, 'doc.md');
  assert.equal(r.kind, 'md');
  assert.ok(r.text.includes('正文内容'));
});

test('解析 HTML 时去除标签与脚本', async () => {
  const html = '<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>标题</h1><p>内容 &amp; 说明</p></body></html>';
  const r = await parseFile(Buffer.from(html, 'utf8'), 'page.html');
  assert.ok(r.text.includes('标题'));
  assert.ok(r.text.includes('内容 & 说明'));
  assert.ok(!r.text.includes('alert'));
  assert.ok(!r.text.includes('<h1>'));
});

test('stripHtml 处理实体', () => {
  assert.equal(stripHtml('<p>a&nbsp;b</p>'), 'a b');
});

test('解析 JSON 保留字段', async () => {
  const r = await parseFile(Buffer.from('{"name":"张三","age":18}', 'utf8'), 'data.json');
  assert.ok(r.text.includes('张三'));
  assert.ok(r.text.includes('age'));
});

test('不支持的类型抛 UnsupportedFileError', async () => {
  await assert.rejects(() => parseFile(Buffer.from('x'), 'a.exe'), UnsupportedFileError);
});
