'use strict';

const { fork } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { dropGuarded, isLegalTestTarget, runToken } = require('./test-db');

const HOST = '127.0.0.1';

// NODE_ENV=test 只控制测试收件箱。保留空字符串，避免 dotenv 重新填入投递凭据。
const TEST_MAIL_ENV = Object.freeze({
  RESEND_API_KEY: '', MAIL_FROM: '', SMTP_URL: '',
  SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: '', SMTP_PASSWORD: '',
});

// 仅由本次 fork 的子进程确认监听成功。旧服务也可能在同一端口返回健康状态。
function waitForListener(child, port) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`API ${port} 启动超时`)), 30000);
    const onExit = (code) => finish(new Error(`API ${port} 监听前退出，退出码 ${code}`));
    const onMessage = (address) => {
      if (address?.address !== HOST || address.port !== port) {
        return finish(new Error(`API 监听地址与预期 ${HOST}:${port} 不符`));
      }
      finish();
    };
    function finish(error) {
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('error', finish);
      child.off('message', onMessage);
      if (error) reject(error);
      else resolve();
    }
    child.once('exit', onExit);
    child.once('error', finish);
    child.once('message', onMessage);
  });
}

async function disconnectChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    if (child.connected) child.disconnect();
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

async function stopTestApiAndDropDb(child, conn) {
  await disconnectChild(child);
  if (conn) {
    try {
      await dropGuarded(conn);
    } finally {
      await conn.close();
    }
  }
  if (child && (child.exitCode !== 0 || child.signalCode)) {
    throw new Error(`自举 API 异常退出：${child.signalCode || child.exitCode}`);
  }
}

async function startTestApi({ PORT, MONGO_URI, PAYMENT_ADAPTER = 'sandbox', ...env }) {
  if (!isLegalTestTarget(MONGO_URI)) throw new Error('自举 API 必须使用本次运行的隔离库');
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('自举 API 端口无效');
  if (!['sandbox', 'stub', 'disabled'].includes(PAYMENT_ADAPTER)) throw new Error('自举 API 只接受隔离支付适配器或禁用支付');
  // 无支付配置的准入用例也必须在回环地址运行，并明确清空继承的支付配置。
  const payment = PAYMENT_ADAPTER === 'disabled'
    ? { PAYMENT_ADAPTER: '', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' }
    : { PAYMENT_ADAPTER };
  const child = fork(__filename, [], {
    cwd: path.resolve(__dirname, '../..'),
    execArgv: [],
    env: {
      ...process.env, ...env, PORT: String(PORT), MONGO_URI, TEST_RUN_ID: runToken(),
      NODE_ENV: 'test', ...payment, PAYMENT_GATEWAY_MODE: 'test', ...TEST_MAIL_ENV,
    },
  });
  try {
    await waitForListener(child, PORT);
    const health = await fetch(`http://${HOST}:${PORT}/api/health`, {
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!health.ok) throw new Error(`API ${PORT} 健康检查失败 HTTP ${health.status}`);
    return child;
  } catch (error) {
    await disconnectChild(child);
    throw error;
  }
}

async function serve() {
  if (!process.send || process.env.NODE_ENV !== 'test' || !isLegalTestTarget(process.env.MONGO_URI)) {
    throw new Error('仅供隔离测试的子进程使用');
  }
  const { start, gracefulShutdown } = require('../../start');
  let server;
  process.once('disconnect', async () => {
    if (!server) process.exit(1);
    const result = await gracefulShutdown(server, { signal: 'IPC' });
    process.exit(result.forced ? 1 : 0);
  });
  server = await start(Number(process.env.PORT), HOST);
  process.send(server.address());
}

if (require.main === module && process.send) {
  serve().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { startTestApi, stopTestApiAndDropDb, waitForListener, TEST_MAIL_ENV };
