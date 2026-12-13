'use strict';

/**
 * L03 服务生命周期（V03）：存活/就绪探针分离、数据库就绪门控、SIGTERM 优雅关闭。
 * 运行：npm --prefix api test
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose } = require('./helpers/test-db');
const app = require('../app');

const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_lifecycle_l03', 'SMOKE_MONGO_URI');

let server;
let base;

async function waitFor(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${url} 未就绪：${last}`);
}

function waitForExit(child, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('子进程未按时退出')), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
});

test('数据库不可用时：存活探针通过、就绪探针 503', async () => {
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, true);

  const ready = await fetch(`${base}/api/ready`);
  assert.equal(ready.status, 503);
  assert.equal((await ready.json()).status, false);
});

test('数据库连接完成后：就绪探针成功', async () => {
  await connectTestMongoose(MONGO_URI);
  const ready = await fetch(`${base}/api/ready`);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).status, true);
});

test('数据库断开后就绪失败、恢复连接后成功', async () => {
  await mongoose.disconnect();
  let ready = await fetch(`${base}/api/ready`);
  assert.equal(ready.status, 503);

  await connectTestMongoose(MONGO_URI);
  ready = await fetch(`${base}/api/ready`);
  assert.equal(ready.status, 200);
});

test('关闭信号：停止接收新请求，等待在途请求完成后关闭数据库并退出', async () => {
  const port = 18104;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      MONGO_URI,
      CLIENT_KEY: 'lifecycle-client-key',
      ADMIN_KEY: 'lifecycle-admin-key-0123456789',
      JWT_SECRET: 'lifecycle-jwt-secret-0123456789',
    },
    // 第四项 ipc 用于触发与 SIGTERM 相同的 gracefulShutdown 路径：
    // Windows 不支持真实 POSIX 信号，child.kill('SIGTERM') 会直接终止进程。
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`));

  try {
    await waitFor(`http://127.0.0.1:${port}/api/health`);

    const slowRequest = fetch(`http://127.0.0.1:${port}/api/__test/slow?ms=800`).then((res) =>
      res.json()
    );
    await new Promise((resolve) => setTimeout(resolve, 150));

    const startedAt = Date.now();
    assert.equal(typeof child.send, 'function', '子进程应具备 IPC 通道');
    child.send('shutdown');
    const body = await slowRequest;
    const elapsed = Date.now() - startedAt;

    assert.equal(body.status, true, '在途慢请求应在关闭过程中完成');
    assert.ok(elapsed >= 600, `慢请求应被完整处理，实际 ${elapsed}ms`);

    const exitCode = await waitForExit(child);
    assert.equal(exitCode, 0, '优雅关闭应以 0 退出');

    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) }));
  } finally {
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
  }
});
