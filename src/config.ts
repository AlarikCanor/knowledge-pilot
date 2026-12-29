/**
 * config.ts —— 应用配置
 *
 * 所有可调参数集中在这里：先读取 .env（若存在），再用环境变量覆盖，
 * 最后给每个配置项一个安全的默认值。这样：
 *   1. 本地开发只需复制 .env.example 为 .env；
 *   2. 容器部署直接注入环境变量即可；
 *   3. 测试时可以传入 override 构造隔离配置。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 应用配置的完整类型定义 */
export interface AppConfig {
  /** HTTP 监听端口 */
  port: number;
  /** HTTP 监听地址 */
  host: string;
  /** 数据目录（绝对路径） */
  dataDir: string;
  /** SQLite 数据库文件路径（绝对路径，或 ':memory:' 用于测试） */
  dbPath: string;

  /** LLM 提供方：auto | openai | mock */
  llmProvider: 'auto' | 'openai' | 'mock';
  /** OpenAI 兼容接口的 base url */
  llmBaseUrl: string;
  /** API Key（为空时自动降级为 mock） */
  llmApiKey: string;
  /** 对话模型名称 */
  llmModel: string;
  /** 采样温度 */
  llmTemperature: number;
  /** 单次 LLM 请求超时（毫秒） */
  llmTimeoutMs: number;

  /** Embedding 提供方：auto | openai | local */
  embeddingProvider: 'auto' | 'openai' | 'local';
  /** Embedding 接口 base url（默认复用 LLM 的） */
  embeddingBaseUrl: string;
  /** Embedding API Key（默认复用 LLM 的） */
  embeddingApiKey: string;
  /** Embedding 模型名称 */
  embeddingModel: string;
  /** 本地哈希嵌入维度 */
  embeddingDim: number;

  /** 文本切分：每块最大字符数 */
  chunkSize: number;
  /** 文本切分：相邻块重叠字符数 */
  chunkOverlap: number;

  /** 单个上传文件大小上限（MB） */
  maxUploadMb: number;
  /** Agent 单次问答的最大循环步数 */
  agentMaxSteps: number;
  /** 检索默认返回条数 */
  retrievalTopK: number;
}

/** 将字符串解析为整数，非法时返回默认值 */
function toInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 将字符串解析为浮点数，非法时返回默认值 */
function toFloat(value: string | undefined, fallback: number): number {
  const n = Number.parseFloat(value ?? '');
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 轻量 .env 解析器：不引入 dotenv 依赖。
 * 规则：忽略空行与 # 注释；KEY=VALUE；支持去掉首尾引号；不覆盖已存在的环境变量。
 */
export function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    // 去掉包裹的引号
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/**
 * 加载配置。
 * @param cwd 工作目录，默认 process.cwd()
 * @param overrides 测试用覆盖项（优先级最高）
 */
export function loadConfig(cwd: string = process.cwd(), overrides: Partial<AppConfig> = {}): AppConfig {
  loadDotEnv(path.join(cwd, '.env'));
  const env = process.env;

  const dataDir = path.resolve(cwd, env.DATA_DIR || './data');
  const rawDbPath = env.DB_PATH || './data/knowledge.db';
  // ':memory:' 是 SQLite 的内存库标识，不能做路径解析
  const dbPath = rawDbPath === ':memory:' ? rawDbPath : path.resolve(cwd, rawDbPath);

  const llmBaseUrl = (env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const llmApiKey = env.LLM_API_KEY || '';
  const embeddingBaseUrl = (env.EMBEDDING_BASE_URL || llmBaseUrl).replace(/\/+$/, '');
  const embeddingApiKey = env.EMBEDDING_API_KEY || llmApiKey;

  const config: AppConfig = {
    port: toInt(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    dataDir,
    dbPath,

    llmProvider: (env.LLM_PROVIDER as AppConfig['llmProvider']) || 'auto',
    llmBaseUrl,
    llmApiKey,
    llmModel: env.LLM_MODEL || 'deepseek-chat',
    llmTemperature: toFloat(env.LLM_TEMPERATURE, 0.2),
    llmTimeoutMs: toInt(env.LLM_TIMEOUT_MS, 60000),

    embeddingProvider: (env.EMBEDDING_PROVIDER as AppConfig['embeddingProvider']) || 'auto',
    embeddingBaseUrl,
    embeddingApiKey,
    embeddingModel: env.EMBEDDING_MODEL || 'text-embedding-3-small',
    embeddingDim: toInt(env.EMBEDDING_DIM, 384),

    chunkSize: toInt(env.CHUNK_SIZE, 600),
    chunkOverlap: toInt(env.CHUNK_OVERLAP, 80),

    maxUploadMb: toInt(env.MAX_UPLOAD_MB, 20),
    agentMaxSteps: toInt(env.AGENT_MAX_STEPS, 6),
    retrievalTopK: toInt(env.RETRIEVAL_TOP_K, 5),
  };

  // 覆盖项（测试使用）
  return { ...config, ...overrides };
}

/** 解析最终的 LLM 提供方：auto 模式下有 Key 用 openai，无 Key 用 mock */
export function resolveLlmProvider(config: AppConfig): 'openai' | 'mock' {
  if (config.llmProvider === 'openai') return 'openai';
  if (config.llmProvider === 'mock') return 'mock';
  return config.llmApiKey ? 'openai' : 'mock';
}

/** 解析最终的 Embedding 提供方：auto 模式下有 Key 用 openai，无 Key 用 local */
export function resolveEmbeddingProvider(config: AppConfig): 'openai' | 'local' {
  if (config.embeddingProvider === 'openai') return 'openai';
  if (config.embeddingProvider === 'local') return 'local';
  return config.embeddingApiKey ? 'openai' : 'local';
}
