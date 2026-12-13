// 环境配置边界：必填项缺失或生产混用模式在此直接失败（L02）
require('./config/env').loadEnv();

const { start, gracefulShutdown } = require('./start');
const { logger } = require('./lib/logger');

(async () => {
  let server;
  try {
    server = await start();
  } catch (error) {
    logger.error('server.start_failed', '服务启动失败', { message: error.message });
    process.exitCode = 1;
    return;
  }

  const shutdown = (signal) => {
    gracefulShutdown(server, { signal })
      .then((result) => process.exit(result.forced ? 1 : 0))
      .catch((error) => {
        logger.error('server.shutdown_failed', '优雅关闭失败', { message: error.message });
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Windows 无真实 POSIX 信号，容器/编排平台可能用消息触发关闭；
  // 与 SIGTERM 走同一 gracefulShutdown 路径，便于本地与 CI 验证。
  if (typeof process.send === 'function') {
    process.on('message', (message) => {
      if (message === 'shutdown') shutdown('IPC');
    });
  }
})();
