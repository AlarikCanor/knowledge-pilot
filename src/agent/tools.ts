/**
 * tools.ts —— Agent 工具定义与执行器
 *
 * 每个工具本质上是一个普通函数；这里负责：
 *   1. 向模型声明工具清单（JSON Schema）；
 *   2. 解析模型给出的参数并分发执行；
 *   3. 统一捕获异常并转为字符串结果（工具失败不中断 Agent 循环）；
 *   4. 维护引用登记表：把每次检索结果编号（ref）记录下来，供最终回答标注来源。
 */

import type { EmbeddingProvider } from '../embedding/types.js';
import type { ToolSchema } from '../llm/types.js';
import type { SearchResult, VectorStore } from '../db/vector-store.js';

/** 引用登记项：最终回答中的 [n] 对应它 */
export interface Citation {
  ref: number;
  chunkId: string;
  documentId: string;
  filename: string;
  idx: number;
  content: string;
  score: number;
}

/** 工具执行上下文（一次问答内共享） */
export interface ToolContext {
  vectorStore: VectorStore;
  embedding: EmbeddingProvider;
  defaultTopK: number;
  citations: Citation[];
}

/** 向模型声明的工具清单 */
export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        '在知识库中做混合检索（向量语义 + 关键词），返回最相关的文本片段。每个结果带 ref 编号，回答时用 [ref] 标注引用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索查询语句' },
          topK: { type: 'integer', description: '返回条数，默认 5，最大 10' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_documents',
      description: '列出知识库中的全部文档（id、文件名、块数、上传时间）。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_document',
      description: '读取某篇文档的正文（从开头截取），用于了解文档全貌。',
      parameters: {
        type: 'object',
        properties: {
          documentId: { type: 'string', description: '文档 id' },
          maxChars: { type: 'integer', description: '最多返回字符数，默认 4000' },
        },
        required: ['documentId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_chunk',
      description: '读取某个文本块的完整内容（当检索片段被截断时使用）。',
      parameters: {
        type: 'object',
        properties: {
          chunkId: { type: 'string', description: '文本块 id' },
        },
        required: ['chunkId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description:
        '查询指定城市的实时天气与未来几天预报（天气状况、气温、湿度、风速）。当用户询问天气、气温、下雨等实时气象信息时使用——知识库中没有天气数据，这类问题必须调用本工具，不要回答“知识库中未找到”。',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', description: '城市名，如：上海、北京、Tokyo' },
          days: { type: 'integer', description: '预报天数 1-7，默认 3' },
        },
        required: ['city'],
      },
    },
  },
];

/** WMO 天气代码 → 中文描述（open-meteo 使用的标准气象代码） */
const WMO_WEATHER_CODES: Record<number, string> = {
  0: '晴',
  1: '基本晴',
  2: '局部多云',
  3: '阴',
  45: '雾',
  48: '雾凇',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨（小）',
  57: '冻毛毛雨（大）',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨（小）',
  67: '冻雨（大）',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '小阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '大阵雪',
  95: '雷暴',
  96: '雷暴伴小冰雹',
  99: '雷暴伴大冰雹',
};

/** 把 WMO 天气代码翻译成中文描述（未知代码返回“天气码 N”） */
export function describeWeatherCode(code: number): string {
  return WMO_WEATHER_CODES[code] ?? `天气码 ${code}`;
}

/** open-meteo 地理编码结果 */
interface GeoResult {
  name: string;
  country?: string;
  admin1?: string;
  latitude: number;
  longitude: number;
}

/** open-meteo 天气接口返回（只取用到的字段） */
interface WeatherPayload {
  current?: {
    temperature_2m: number;
    relative_humidity_2m: number;
    weather_code: number;
    wind_speed_10m: number;
  };
  daily?: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
  };
}

/** 带超时的 fetch（工具失败不中断循环，异常由 executeTool 统一捕获） */
async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** 执行 get_weather 工具：城市名 → 地理编码 → 实时天气 + 预报 */
async function runGetWeather(args: Record<string, unknown>): Promise<string> {
  const city = String(args.city ?? '').trim();
  if (!city) return JSON.stringify({ error: 'city 不能为空，例如：上海' });
  const days = Math.min(Math.max(Number(args.days) || 3, 1), 7);

  // 1) 城市名 → 经纬度
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
  const geo = (await fetchJson(geoUrl)) as { results?: GeoResult[] };
  const loc = geo.results?.[0];
  if (!loc) return JSON.stringify({ error: `未找到城市：${city}（可尝试加国家后缀，如：巴黎 France）` });

  // 2) 经纬度 → 实时天气与逐日预报
  const wxUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
    '&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    `&timezone=auto&forecast_days=${days}`;
  const wx = (await fetchJson(wxUrl)) as WeatherPayload;
  if (!wx.current) return JSON.stringify({ error: '天气服务未返回当前数据' });

  const daily =
    wx.daily?.time?.map((date, i) => ({
      date,
      weather: describeWeatherCode(wx.daily!.weather_code[i] ?? 0),
      maxC: wx.daily!.temperature_2m_max[i],
      minC: wx.daily!.temperature_2m_min[i],
    })) ?? [];

  const location = [loc.country, loc.admin1, loc.name].filter(Boolean).join(' · ');
  return JSON.stringify({
    location,
    current: {
      weather: describeWeatherCode(wx.current.weather_code),
      tempC: wx.current.temperature_2m,
      humidityPct: wx.current.relative_humidity_2m,
      windKmh: wx.current.wind_speed_10m,
    },
    daily,
    source: 'open-meteo.com 实时天气工具（非知识库内容，回答时无需标注 [n] 引用）',
  });
}

/** 截断字符串 */
function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 安全解析 JSON 参数 */
function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  return {};
}

/** 执行 search_knowledge 工具 */
async function runSearch(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const query = String(args.query ?? '').trim();
  if (!query) return JSON.stringify({ error: 'query 不能为空' });

  const topK = Math.min(Math.max(Number(args.topK) || ctx.defaultTopK, 1), 10);
  const [queryVector] = await ctx.embedding.embed([query]);
  const results: SearchResult[] = ctx.vectorStore.search(queryVector, query, { topK });

  const registered = results.map((r) => {
    const ref = ctx.citations.length + 1;
    ctx.citations.push({
      ref,
      chunkId: r.chunkId,
      documentId: r.documentId,
      filename: r.filename,
      idx: r.idx,
      content: r.content,
      score: r.score,
    });
    return {
      ref,
      chunkId: r.chunkId,
      documentId: r.documentId,
      filename: r.filename,
      idx: r.idx,
      score: Number(r.score.toFixed(4)),
      vectorScore: Number(r.vectorScore.toFixed(4)),
      keywordScore: Number(r.keywordScore.toFixed(4)),
      content: truncate(r.content, 700),
    };
  });

  return JSON.stringify({ query, count: registered.length, results: registered });
}

/** 执行 list_documents 工具 */
function runListDocuments(ctx: ToolContext): string {
  const docs = ctx.vectorStore.listDocuments().map((d) => ({
    id: d.id,
    filename: d.filename,
    chunkCount: d.chunkCount,
    size: d.size,
    createdAt: d.createdAt,
  }));
  return JSON.stringify({ count: docs.length, documents: docs });
}

/** 执行 read_document 工具 */
function runReadDocument(args: Record<string, unknown>, ctx: ToolContext): string {
  const documentId = String(args.documentId ?? '');
  const doc = ctx.vectorStore.getDocument(documentId);
  if (!doc) return JSON.stringify({ error: `文档不存在：${documentId}` });

  const maxChars = Math.min(Math.max(Number(args.maxChars) || 4000, 100), 20000);
  const chunks = ctx.vectorStore.getChunksByDocument(documentId);
  const full = chunks.map((c) => c.content).join('\n\n');
  return JSON.stringify({
    documentId: doc.id,
    filename: doc.filename,
    chunkCount: doc.chunkCount,
    truncated: full.length > maxChars,
    content: truncate(full, maxChars),
  });
}

/** 执行 get_chunk 工具 */
function runGetChunk(args: Record<string, unknown>, ctx: ToolContext): string {
  const chunkId = String(args.chunkId ?? '');
  const chunk = ctx.vectorStore.getChunk(chunkId);
  if (!chunk) return JSON.stringify({ error: `文本块不存在：${chunkId}` });
  return JSON.stringify({
    chunkId: chunk.id,
    documentId: chunk.documentId,
    filename: chunk.filename,
    idx: chunk.idx,
    content: chunk.content,
  });
}

/**
 * 执行工具：按名称分发；任何异常都转成 JSON 字符串返回给模型，绝不抛出中断循环。
 * @param name 工具名
 * @param rawArgs 模型给出的参数（对象或 JSON 字符串）
 * @param ctx 工具上下文
 */
export async function executeTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<string> {
  try {
    const args = typeof rawArgs === 'string' ? parseArgs(JSON.parse(rawArgs || '{}')) : parseArgs(rawArgs);
    switch (name) {
      case 'search_knowledge':
        return await runSearch(args, ctx);
      case 'list_documents':
        return runListDocuments(ctx);
      case 'read_document':
        return runReadDocument(args, ctx);
      case 'get_chunk':
        return runGetChunk(args, ctx);
      case 'get_weather':
        return await runGetWeather(args);
      default:
        return JSON.stringify({ error: `未知工具：${name}` });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return JSON.stringify({ error: `工具执行失败：${message}` });
  }
}
