/**
 * pdf-parse 没有自带类型声明，这里补充最小可用声明。
 * 我们直接引入其核心实现 lib/pdf-parse.js，避免 index.js 在 ESM 下的调试模式问题。
 */
declare module 'pdf-parse/lib/pdf-parse.js' {
  interface PdfParseResult {
    text: string;
    numpages: number;
    info?: unknown;
    metadata?: unknown;
  }
  function pdfParse(data: Buffer, options?: Record<string, unknown>): Promise<PdfParseResult>;
  export default pdfParse;
}
