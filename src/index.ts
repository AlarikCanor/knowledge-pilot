/**
 * index.ts —— 服务入口
 *
 * 启动 HTTP 服务，并打印可访问地址与当前提供方信息。
 */

import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { createApp } from './app.js';
import { logger } from './logger.js';
import { APP_VERSION } from './routes/system.js';

const config = loadConfig();
const container = createContainer(config);
const app = createApp(container);

const server = app.listen(config.port, config.host, () => {
  logger.info(`KnowledgePilot v${APP_VERSION} 已启动`);
  logger.info(`本地访问：http://localhost:${config.port}`);
  logger.info(`健康检查：http://localhost:${config.port}/api/health`);
  logger.info(`数据文件：${config.dbPath}`);
});

/** 优雅退出：先停止接收新请求，再关闭数据库 */
function shutdown(signal: string): void {
  logger.info(`收到 ${signal}，正在关闭服务…`);
  server.close(() => {
    try {
      container.close();
    } catch (err) {
      logger.warn(`关闭数据库时出错：${err instanceof Error ? err.message : String(err)}`);
    }
    process.exit(0);
  });
  // 兜底：5 秒后强制退出
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
