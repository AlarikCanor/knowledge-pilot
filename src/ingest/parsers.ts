/**
 * parsers.ts —— 多格式文档解析器
 *
 * 支持格式：
 *   - PDF   （pdf-parse）
 *   - DOCX  （mammoth）
 *   - TXT / MD / MARKDOWN / CSV / JSON / LOG / YAML / HTML
 *
 * 统一输出纯文本，交给 chunker 切分。
 */

import path from 'node:path';
// 注意：不直接 import 'pdf-parse'——它的 index.js 在 ESM 下会误判为调试模式并读取不存在的测试文件；
// 直接引入其核心实现 lib/pdf-parse.js 可避免该问题。
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import mammoth from 'mammoth';

/** 支持的文件扩展名（小写，含点） */
export const SUPPORTED_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.log',
  '.yaml',
  '.yml',
  '.html',
  '.htm',
];

/** 解析失败时抛出的错误类型 */
export class UnsupportedFileError extends Error {
  constructor(filename: string) {
    super(`不支持的文件类型：${path.extname(filename) || '(无扩展名)'}。支持：${SUPPORTED_EXTENSIONS.join(' ')}`);
    this.name = 'UnsupportedFileError';
  }
}

/** 判断文件名是否受支持 */
export function isSupportedFile(filename: string): boolean {
  return SUPPORTED_EXTENSIONS.includes(path.extname(filename).toLowerCase());
}

/** 去除 HTML 标签、脚本与样式，并解码常见实体 */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 解析结果 */
export interface ParseResult {
  text: string;
  /** 实际使用的解析方式，便于日志排查 */
  kind: string;
}

/**
 * 解析上传的文件缓冲区为纯文本。
 * @param buffer 文件内容
 * @param filename 原始文件名（用于判断扩展名）
 */
export async function parseFile(buffer: Buffer, filename: string): Promise<ParseResult> {
  const ext = path.extname(filename).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    throw new UnsupportedFileError(filename);
  }

  switch (ext) {
    case '.pdf': {
      const result = await pdfParse(buffer);
      return { text: result.text ?? '', kind: 'pdf' };
    }
    case '.docx': {
      const result = await mammoth.extractRawText({ buffer });
      return { text: result.value ?? '', kind: 'docx' };
    }
    case '.html':
    case '.htm': {
      return { text: stripHtml(buffer.toString('utf8')), kind: 'html' };
    }
    case '.json': {
      // JSON 文件：尽量格式化后保留文本内容，方便检索字段名与取值
      const raw = buffer.toString('utf8');
      try {
        const obj = JSON.parse(raw);
        return { text: JSON.stringify(obj, null, 2), kind: 'json' };
      } catch {
        return { text: raw, kind: 'json-raw' };
      }
    }
    default: {
      return { text: buffer.toString('utf8'), kind: ext.replace('.', '') || 'text' };
    }
  }
}
