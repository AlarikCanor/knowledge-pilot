/**
 * chunker.ts —— 文本切分器
 *
 * 把一篇长文档切成大小适中、语义相对完整的文本块（chunk）：
 *   1. 先按空行分成段落；
 *   2. 段落超长时按句子（。！？；换行）继续拆；
 *   3. 仍然超长（例如没有任何标点的长串）则硬切；
 *   4. 相邻块之间保留 overlap 个字符的重叠，避免关键句被切断后两边都检索不到。
 */

export interface ChunkOptions {
  /** 每块最大字符数 */
  chunkSize: number;
  /** 相邻块重叠字符数 */
  overlap: number;
}

/** 默认切分参数 */
export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { chunkSize: 600, overlap: 80 };

/**
 * 清洗文本：统一换行符、去掉不可见控制字符、压缩过多空行。
 */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 把一段超长文本拆成不超过 maxLen 的小片：
 * 先按句子边界拆；单个句子仍超长则按字符硬切。
 */
function splitLongPiece(piece: string, maxLen: number): string[] {
  const out: string[] = [];
  // 按中文/英文句末标点或换行切分，保留标点
  const sentences = piece.split(/(?<=[。！？!?；;\n])/);
  let buf = '';
  for (const s of sentences) {
    if (s.length > maxLen) {
      // 先冲刷缓冲区
      if (buf.trim()) {
        out.push(buf.trim());
        buf = '';
      }
      // 硬切
      for (let i = 0; i < s.length; i += maxLen) {
        out.push(s.slice(i, i + maxLen));
      }
      continue;
    }
    if ((buf + s).length > maxLen && buf.trim()) {
      out.push(buf.trim());
      buf = '';
    }
    buf += s;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/**
 * 文本切分主函数。
 * @param text 原始文本
 * @param options 切分参数
 * @returns 文本块数组（已 trim、去空）
 */
export function chunkText(text: string, options: Partial<ChunkOptions> = {}): string[] {
  const { chunkSize, overlap } = { ...DEFAULT_CHUNK_OPTIONS, ...options };
  const safeSize = Math.max(50, chunkSize);
  const safeOverlap = Math.max(0, Math.min(overlap, Math.floor(safeSize / 2)));

  const cleaned = cleanText(text);
  if (!cleaned) return [];

  // 1. 按段落拆分，并对超长段落继续拆
  const paragraphs = cleaned.split(/\n\s*\n/);
  const pieces: string[] = [];
  for (const p of paragraphs) {
    const para = p.trim();
    if (!para) continue;
    if (para.length <= safeSize) {
      pieces.push(para);
    } else {
      pieces.push(...splitLongPiece(para, safeSize));
    }
  }

  // 2. 合并小片为块，带重叠
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const candidate = current ? `${current}\n\n${piece}` : piece;
    if (candidate.length <= safeSize) {
      current = candidate;
      continue;
    }
    // 当前块已满，先保存
    if (current.trim()) chunks.push(current.trim());
    // 新块开头：带上一块尾部 overlap 个字符（若 overlap>0 且不会让新块超长）
    if (safeOverlap > 0 && current.trim()) {
      const tail = current.slice(-safeOverlap);
      const withTail = `${tail}\n\n${piece}`;
      current = withTail.length <= safeSize ? withTail : piece;
    } else {
      current = piece;
    }
  }
  if (current.trim()) chunks.push(current.trim());

  // 3. 兜底：极端情况下（例如 piece 本身刚好等于 chunkSize 且带 tail 后超长）仍可能超长，做一次硬切
  const finalChunks: string[] = [];
  for (const c of chunks) {
    if (c.length <= safeSize * 1.5) {
      finalChunks.push(c);
    } else {
      finalChunks.push(...splitLongPiece(c, safeSize));
    }
  }
  return finalChunks.map((c) => c.trim()).filter(Boolean);
}

/** 粗略估算 token 数（中文约 1.5 字/token，英文约 4 字符/token，这里统一按 1.5 字符/token 估算） */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 1.5);
}
