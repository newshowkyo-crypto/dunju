/**
 * 服务启停编排（L03）：连接数据库成功后才监听；关闭时先停收请求，
 * 等待在途请求完成，再关闭数据库连接。
 */
require('./config/env').loadEnv();

const { logger } = require('./lib/logger');
const { connectDB, disconnectDB } = require('./config/db');
const { loadRuntimeCredentials } = require('./lib/runtime-credentials');

const SHUTDOWN_TIMEOUT_MS = Math.min(
  Number(process.env.SHUTDOWN_TIMEOUT_MS) || 15000,
  60000
);

async function start(port = Number(process.env.PORT || 81), host = process.env.NODE_ENV === 'test' ? '127.0.0.1' : '0.0.0.0') {
  // G1：先连库并投影 active 凭证，再装配应用与校验支付网关。
  // 顺序关键：后台启用的 Stripe/站点/CORS/OPS 等值必须在这之前就位，
  // 否则 app 顶部缓存的 net 配置会读到旧环境值。
  await connectDB();
  const projection = await loadRuntimeCredentials();
  logger.info('runtime_credentials.loaded', 'active 凭证已投影到运行时', {
    activeCount: projection.activeCount,
    projectedKeys: projection.projectedKeys.length,
    errors: projection.errors.length,
  });
  // L69：启动即核对网关模式/密钥前缀；live 模式不匹配直接失败关闭。
  require('./config/payment-gateway').verifyPaymentGatewayAtBoot({ logger });
  const app = require('./app');
  const server = app.listen(port, host);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  // 请求边界（L09）：超时来自 api/config/net.js，默认 30s，可经 REQUEST_TIMEOUT_MS 覆盖。
  const netConfig = require('./config/net').loadNetConfig();
  const { requestTimeoutMs } = netConfig.timeouts;
  server.requestTimeout = requestTimeoutMs;
  if ('headersTimeout' in server) {
    server.headersTimeout = Math.min(requestTimeoutMs + 5000, 60000);
  }
  if ('bodyTimeout' in server) {
    server.bodyTimeout = requestTimeoutMs;
  }

  logger.info('server.listening', 'LumeDrama API 已启动', {
    port,
    nodeEnv: process.env.NODE_ENV,
    logFormat: process.env.LOG_FORMAT || (process.env.NODE_ENV === 'production' ? 'json' : 'text'),
  });
  return server;
}

async function gracefulShutdown(
  server,
  { signal = 'SIGTERM', timeoutMs = SHUTDOWN_TIMEOUT_MS } = {}
) {
  logger.warn('server.shutdown', `收到 ${signal}，停止接收新请求`, { signal });

  let forced = false;
  const forceTimer = setTimeout(() => {
    forced = true;
    logger.error('server.shutdown_timeout', '优雅关闭超时，仍有未结束请求', { signal });
  }, timeoutMs);
  forceTimer.unref();

  await new Promise((resolve) => {
    server.close(() => {
      clearTimeout(forceTimer);
      resolve();
    });
    // 关闭空闲 keep-alive 连接；在途请求仍会被 server.close 等待。
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  });

  await disconnectDB();
  logger.info('server.closed', '数据库连接已关闭', { forced });
  return { forced };
}

module.exports = { start, gracefulShutdown, SHUTDOWN_TIMEOUT_MS };
