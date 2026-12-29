/**
 * logger.ts —— 极简日志工具
 *
 * 输出带时间戳与级别前缀的单行日志，方便容器与终端查看。
 * 不引入第三方日志库，保持零额外依赖。
 */

type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** 当前日志级别（通过 LOG_LEVEL 环境变量控制，默认 info） */
const currentLevel: Level = (process.env.LOG_LEVEL as Level) || 'info';

function write(level: Level, message: string, extra?: unknown): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel]) return;
  const time = new Date().toISOString();
  const prefix = `[${time}] [${level.toUpperCase()}]`;
  if (extra !== undefined) {
    console[level === 'debug' ? 'log' : level](`${prefix} ${message}`, extra);
  } else {
    console[level === 'debug' ? 'log' : level](`${prefix} ${message}`);
  }
}

/** 全局日志对象 */
export const logger = {
  debug: (msg: string, extra?: unknown) => write('debug', msg, extra),
  info: (msg: string, extra?: unknown) => write('info', msg, extra),
  warn: (msg: string, extra?: unknown) => write('warn', msg, extra),
  error: (msg: string, extra?: unknown) => write('error', msg, extra),
};
