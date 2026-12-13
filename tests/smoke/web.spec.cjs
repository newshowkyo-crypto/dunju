'use strict';

/**
 * L01 两站生产页面冒烟（V01）。
 *
 * 用途：对 frontend / admin 的 production build 做可重跑的 HTTP 页面合约检查，
 *      并可选地一并拉起隔离 API，验证页面服务可启动。
 *
 * 运行（仓库根目录）：
 *   node tests/smoke/web.spec.cjs --boot --json docs/plans/2026-12-09-short-drama-loop/evidence/V01-web.json
 *   node tests/smoke/web.spec.cjs            # 探测已运行的默认端口
 *
 * 环境变量：FRONTEND_BASE（默认 http://127.0.0.1:83）、ADMIN_BASE（:82）、API_BASE（:81）。
 * --boot 会使用独立端口 18081/18083/18082 与隔离库 lumedrama_web_smoke_l01，不触碰默认实例。
 *
 * 只检查页面服务的 HTTP 合约（状态码 + HTML 外壳）；前后台业务数据贯通属于 L53 端到端矩阵。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..', '..');
const args = new Set(process.argv.slice(2));
const boot = args.has('--boot');
const jsonIndex = process.argv.indexOf('--json');
const jsonPath = jsonIndex !== -1 ? process.argv[jsonIndex + 1] : null;

const FRONTEND_BASE = process.env.FRONTEND_BASE || 'http://127.0.0.1:83';
const ADMIN_BASE = process.env.ADMIN_BASE || 'http://127.0.0.1:82';
const API_BASE = process.env.API_BASE || 'http://127.0.0.1:81';

const SMOKE_KEYS = {
  CLIENT_KEY: 'smoke-client-key',
  ADMIN_KEY: 'smoke-admin-key',
  JWT_SECRET: 'smoke-jwt-secret',
};

// L75：隔离库统一带本次运行后缀，清理走共享守卫；显式 SMOKE_MONGO_URI 覆盖同样会被规范化。
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('../../api/test/helpers/test-db');
const SMOKE_MONGO_URI = resolveTestMongoUri(
  'mongodb://127.0.0.1:27017/lumedrama_web_smoke_l01',
  'SMOKE_MONGO_URI'
);

// 由 --boot 拉起的服务子进程，供收尾统一关闭。
const children = [];

// [路径, 期望状态码, 内容正则（可为 null）]
const FRONTEND_PAGES = [
  ['/', 200, /<html/i],
  ['/new', 200, /<html/i],
  ['/ranking', 200, /<html/i],
  ['/for-you', 200, /<html/i],
  ['/genres', 200, /<html/i],
  ['/filter', 200, /<html/i],
  ['/fandom', 200, /<html/i],
  ['/search', 200, /<html/i],
  ['/shopping', 200, /<html/i],
  ['/mobile', 200, /<html/i],
  ['/my-list', 200, /<html/i],
  ['/account', 200, /<html/i],
  ['/account/history', 200, /<html/i],
  ['/account/profile', 200, /<html/i],
  ['/account/settings', 200, /<html/i],
  ['/account/vip', 200, /<html/i],
  ['/account/wallet', 200, /<html/i],
  ['/rewards', 200, /<html/i],
  ['/messages', 200, /<html/i],
  ['/terms-of-service', 200, /<html/i],
  ['/cms', 200, /<html/i],
  ['/login', 200, /<html/i],
  ['/dashboard', 200, /<html/i],
  ['/share', 200, /<html/i],
  ['/watch', 200, /<html/i],
  ['/__smoke_missing_route__', 404, null],
];

const ADMIN_PAGES = [
  ['/login', 200, /<html/i],
  ['/dashboard', 200, /<html/i],
  ['/user', 200, /<html/i],
  ['/viewProfile', 200, /<html/i],
  ['/filmList', 200, /<html/i],
  ['/filmCategory', 200, /<html/i],
  ['/episodeList', 200, /<html/i],
  ['/ViewShortVideo', 200, /<html/i],
  ['/coinPlan', 200, /<html/i],
  ['/coinPlanHistory', 200, /<html/i],
  ['/vipPlan', 200, /<html/i],
  ['/orderHistory', 200, /<html/i],
  ['/reward', 200, /<html/i],
  ['/banner', 200, /<html/i],
  ['/setting', 200, /<html/i],
  ['/settingPage', 200, /<html/i],
  ['/profile', 200, /<html/i],
  ['/changePassword', 200, /<html/i],
  ['/__smoke_missing_route__', 404, null],
];

function nextBin(appDir) {
  return path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
}

async function waitHttp(base, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base + '/', { signal: AbortSignal.timeout(3000) });
      // 任何 HTTP 响应都说明服务在监听；具体状态由合约断言负责。
      void res.status;
      return;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${base} 未在 ${timeoutMs}ms 内响应：${last}`);
}

function startProcess(name, command, commandArgs, cwd, env) {
  const child = spawn(command, commandArgs, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tag = `[${name}]`;
  child.stdout.on('data', (chunk) => process.stdout.write(`${tag} ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`${tag} ${chunk}`));
  return child;
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function dropWebDatabase() {
  const conn = await createTestConnection(SMOKE_MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

async function probe(base, pagePath, expectedStatus, match) {
  const started = Date.now();
  let status = 0;
  let body = '';
  let error = null;
  try {
    const res = await fetch(base + pagePath, { signal: AbortSignal.timeout(15000) });
    status = res.status;
    body = await res.text();
  } catch (err) {
    error = err.message;
  }
  const elapsedMs = Date.now() - started;
  const markerOk = match ? match.test(body) : true;
  const ok = !error && status === expectedStatus && markerOk;
  return {
    base,
    path: pagePath,
    expectedStatus,
    status,
    bytes: body.length,
    elapsedMs,
    marker: match ? match.source : null,
    ok,
    error,
  };
}

async function main() {
  let bases = { frontend: FRONTEND_BASE, admin: ADMIN_BASE, api: API_BASE };

  if (boot) {
    const frontendBuild = path.join(ROOT, 'frontend', '.next', 'BUILD_ID');
    const adminBuild = path.join(ROOT, 'admin', '.next', 'BUILD_ID');
    if (!fs.existsSync(frontendBuild) || !fs.existsSync(adminBuild)) {
      throw new Error('缺少 production build，请先执行 npm --prefix frontend run build 与 npm --prefix admin run build');
    }
    await dropWebDatabase();

    const apiDir = path.join(ROOT, 'api');
    children.push(
      startProcess('api', process.execPath, ['server.js'], apiDir, {
        PORT: '18081',
        MONGO_URI: SMOKE_MONGO_URI,
        NODE_ENV: 'test',
        ...SMOKE_KEYS,
      })
    );
    children.push(
      startProcess('frontend', process.execPath, [nextBin(path.join(ROOT, 'frontend')), 'start', '-p', '18083'], path.join(ROOT, 'frontend'), {
        NEXT_PUBLIC_API_BASE: 'http://127.0.0.1:18081',
        NEXT_PUBLIC_CLIENT_KEY: SMOKE_KEYS.CLIENT_KEY,
      })
    );
    children.push(
      startProcess('admin', process.execPath, [nextBin(path.join(ROOT, 'admin')), 'start', '-p', '18082'], path.join(ROOT, 'admin'), {
        NEXT_PUBLIC_API_BASE: 'http://127.0.0.1:18081',
        NEXT_PUBLIC_ADMIN_KEY: SMOKE_KEYS.ADMIN_KEY,
      })
    );
    bases = {
      frontend: 'http://127.0.0.1:18083',
      admin: 'http://127.0.0.1:18082',
      api: 'http://127.0.0.1:18081',
    };
    await waitHttp(bases.api);
    await waitHttp(bases.frontend);
    await waitHttp(bases.admin);
  }

  const results = [];
  results.push(await probe(bases.api, '/api/health', 200, /running/i));
  for (const [pagePath, status, match] of FRONTEND_PAGES) {
    results.push(await probe(bases.frontend, pagePath, status, match));
  }
  for (const [pagePath, status, match] of ADMIN_PAGES) {
    results.push(await probe(bases.admin, pagePath, status, match));
  }

  const failed = results.filter((item) => !item.ok);
  const report = {
    schema: 'lumedrama-l01-web-smoke/v1',
    generatedAt: new Date().toISOString(),
    node: process.version,
    bases,
    boot,
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    contracts: { frontend: FRONTEND_PAGES.length, admin: ADMIN_PAGES.length },
    results,
  };

  if (jsonPath) {
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  for (const item of results) {
    const flag = item.ok ? 'PASS' : 'FAIL';
    console.log(
      `${flag} ${item.base}${item.path} -> ${item.status}/${item.expectedStatus} (${item.bytes}B, ${item.elapsedMs}ms)`
    );
    if (!item.ok && item.error) console.log(`    错误: ${item.error}`);
  }
  console.log(`页面冒烟：${report.passed}/${report.total} 通过，失败 ${report.failed}`);
  if (failed.length) {
    console.error('页面冒烟存在失败项。');
    process.exitCode = 1;
  }
}

main()
  .catch(async (err) => {
    console.error('页面冒烟执行失败：', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    for (const child of children) await stopChild(child);
    if (boot) await dropWebDatabase().catch(() => {});
  });
