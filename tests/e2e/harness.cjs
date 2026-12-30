'use strict';

/**
 * L53 隔离端到端矩阵共享脚手架。
 *
 * - 仅连接 127.0.0.1 与名称含 demo/smoke/test 的隔离库；
 * - 启动 api / frontend / admin 三个 production 服务（复用已构建产物）；
 * - 输出脱敏请求日志，失败时落盘现场快照（可选 agent-browser 截图）；
 * - 不触碰默认 81/82/83 端口与真实数据。
 */

const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..', '..');
const API_DIR = path.join(ROOT, 'api');
const FRONTEND_DIR = path.join(ROOT, 'frontend');
const ADMIN_DIR = path.join(ROOT, 'admin');
const ARTIFACT_DIR = path.join(__dirname, '.artifacts');

const requireFromApi = createRequire(path.join(API_DIR, 'package.json'));
// L75：隔离库统一走测试守卫——每次运行独有库名 + 连接/清理前身份校验。
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('../../api/test/helpers/test-db');
const { TEST_MAIL_ENV } = require('../../api/test/helpers/selfboot-api');

const PROFILES = {
  operations: {
    apiPort: 18161,
    adminPort: 18162,
    webPort: 18163,
    cors: 'http://127.0.0.1:18162,http://127.0.0.1:18163,http://localhost:18162,http://localhost:18163',
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l53_ops',
  },
  market: {
    apiPort: 18171,
    adminPort: 18172,
    webPort: 18173,
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l53_market',
  },
  // L81：邮件落地与恢复流程专用隔离矩阵
  email: {
    apiPort: 18191,
    adminPort: 18192,
    webPort: 18193,
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l81_email',
    cors: 'http://127.0.0.1:18192,http://127.0.0.1:18193,http://localhost:18192,http://localhost:18193',
  },
  // L83：浏览器归因载荷与同意口径专用隔离矩阵
  attribution: {
    apiPort: 18194,
    adminPort: 18195,
    webPort: 18196,
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l83_attribution',
    cors: 'http://127.0.0.1:18195,http://127.0.0.1:18196,http://localhost:18195,http://localhost:18196',
  },
  // L103：档位凭证/媒体流受控故障下的 H5 回退回放专用隔离矩阵
  playback: {
    apiPort: 18211,
    adminPort: 18212,
    webPort: 18213,
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l103_playback',
    cors: 'http://127.0.0.1:18212,http://127.0.0.1:18213,http://localhost:18212,http://localhost:18213',
  },
  // L88：账号举报分派结案、真实身份归因与付费订单关联的真机浏览器验收专用隔离矩阵
  support: {
    apiPort: 18221,
    adminPort: 18222,
    webPort: 18223,
    mongoUri: 'mongodb://127.0.0.1:27017/lumedrama_e2e_demo_l88_support',
    cors: 'http://127.0.0.1:18222,http://127.0.0.1:18223,http://localhost:18222,http://localhost:18223',
  },
};

const KEYS = {
  CLIENT_KEY: 'l53-client-key-0123456789',
  ADMIN_KEY: 'l53-admin-key-0123456789',
  JWT_SECRET: 'l53-jwt-secret-0123456789abcdef',
  MEDIA_CREDENTIAL_SECRET: 'l53-media-secret-0123456789',
  STRIPE_SECRET_KEY: 'sk_test_l53',
  STRIPE_WEBHOOK_SECRET: 'whsec_l53',
};

function nextBin(appDir) {
  return path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
}

// L94：NEXT_PUBLIC_* 在 next build 时内联；按 profile 记录构建环境指纹，
// 端口或密钥变化时自动重建，避免真机浏览器仍请求默认 127.0.0.1:81。
const E2E_BUILD_MARKER = '.lumedrama_e2e_build.json';

function readBuildMarker(appDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, E2E_BUILD_MARKER), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * L88：启动前核对构建标记中的 NEXT_PUBLIC_API_BASE 与当前隔离实例一致，
 * 防止复用其他端口构建导致浏览器仍请求默认/陈旧 API。
 */
function assertBuildMarkerEnv(label, dir, expectedApiBase) {
  const marker = readBuildMarker(dir);
  assert.ok(marker && marker.env, `${label} 缺少 ${E2E_BUILD_MARKER}`);
  assert.equal(
    marker.env.NEXT_PUBLIC_API_BASE,
    expectedApiBase,
    `${label} 构建内联 API 地址与当前隔离实例不一致：${JSON.stringify(marker.env)}`
  );
}

function listBuildFiles(dir) {
  const out = [];
  const serverDir = path.join(dir, '.next', 'server');
  if (!fs.existsSync(serverDir)) return out;
  const walk = (current) => {
    for (const name of fs.readdirSync(current)) {
      const abs = path.join(current, name);
      if (fs.statSync(abs).isDirectory()) walk(abs);
      else if (/\.js$/.test(name)) out.push(abs);
    }
  };
  walk(serverDir);
  return out;
}

/**
 * L94 加固：除 env 与 BUILD_ID 外，再验证编译产物确实内联了本次构建的
 * NEXT_PUBLIC_CLIENT_KEY。曾出现“marker 正确但 .next 是旧构建”导致 SSR
 * 请求打到 127.0.0.1:81 而整页 503 的假故障，这里直接失败关闭。
 */
function assertInlinedEnv(label, dir, env) {
  const needle = String(env.NEXT_PUBLIC_CLIENT_KEY || '');
  if (!needle) return;
  const hit = listBuildFiles(dir).some((file) => fs.readFileSync(file, 'utf8').includes(needle));
  if (!hit) {
    throw new Error(`${label} 构建产物未内联 NEXT_PUBLIC_CLIENT_KEY，判定为陈旧构建，需清理 .next 后重建`);
  }
}

// 相同环境下修改源码也需要重新构建，避免浏览器跑到旧版本。
function sourceFingerprint(dir) {
  const hash = createHash('sha256');
  function visit(folder) {
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, item.name);
      if (item.isDirectory()) {
        if (!['node_modules', '.next', 'test'].includes(item.name)) visit(file);
      } else if (item.isFile() && item.name !== E2E_BUILD_MARKER) {
        hash.update(path.relative(dir, file)).update('\0');
        hash.update(createHash('sha256').update(fs.readFileSync(file)).digest());
      }
    }
  }
  visit(dir);
  return hash.digest('hex');
}

async function ensureBuilds(envByApp) {
  for (const [label, dir] of [
    ['frontend', FRONTEND_DIR],
    ['admin', ADMIN_DIR],
  ]) {
    const env = envByApp[label];
    const marker = readBuildMarker(dir);
    const fingerprint = sourceFingerprint(dir);
    const buildId = (() => {
      try {
        return fs.readFileSync(path.join(dir, '.next', 'BUILD_ID'), 'utf8').trim();
      } catch {
        return '';
      }
    })();
    const fresh =
      Boolean(buildId) &&
      marker &&
      marker.buildId === buildId &&
      marker.fingerprint === fingerprint &&
      JSON.stringify(marker.env) === JSON.stringify(env);
    if (fresh) {
      assertInlinedEnv(label, dir, env);
      continue;
    }
    process.stdout.write(`[e2e] rebuilding ${label}\n`);
    const result = spawnSync(process.execPath, [nextBin(dir), 'build'], {
      cwd: dir,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      throw new Error(`${label} production build 失败（exit ${result.status}）`);
    }
    const newBuildId = fs.readFileSync(path.join(dir, '.next', 'BUILD_ID'), 'utf8').trim();
    fs.writeFileSync(
      path.join(dir, E2E_BUILD_MARKER),
      `${JSON.stringify({ env, buildId: newBuildId, fingerprint }, null, 2)}\n`,
      'utf8'
    );
    assertInlinedEnv(label, dir, env);
  }
}

async function dropDatabase(mongoUri) {
  const conn = await createTestConnection(mongoUri);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

async function waitHttp(url, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) {
      throw new Error(`${child.__tag} 就绪前退出：${child.signalCode || child.exitCode}`);
    }
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
      await res.body?.cancel();
      if (res.status === 200 && child.exitCode === null && !child.signalCode) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${url} 未在 ${timeoutMs}ms 内就绪：${last}`);
}

function startProcess(tag, command, args, cwd, env) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.__tag = tag;
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    log += chunk.toString();
  });
  child.__log = () => log;
  return child;
}

function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode || child.killed) return Promise.resolve();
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

function sanitize(value, depth = 0) {
  if (value == null || depth > 6) return value;
  if (typeof value === 'string') {
    return value
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1<redacted>')
      .replace(/((?:token|key|secret|password|signature)["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, '$1<redacted>');
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/token|secret|password|authorization|signature/i.test(k)) out[k] = '<redacted>';
      else out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return value;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

class E2EStack {
  constructor(profile) {
    this.profile = profile;
    // 同一 profile 的多次并行运行各自使用独立库，避免互删。
    this.mongoUri = resolveTestMongoUri(profile.mongoUri);
    this.bases = {
      api: `http://127.0.0.1:${profile.apiPort}`,
      admin: `http://127.0.0.1:${profile.adminPort}`,
      frontend: `http://127.0.0.1:${profile.webPort}`,
    };
    this.children = [];
    this.logLines = [];
    this.artifacts = [];
  }

  async start() {
    // 构建与清库前拒绝端口冲突，避免把另一个服务的响应误认为本次启动成功。
    for (const port of [this.profile.apiPort, this.profile.webPort, this.profile.adminPort]) {
      const probe = createServer();
      probe.listen(port, '127.0.0.1');
      await once(probe, 'listening');
      await new Promise((resolve) => probe.close(resolve));
    }
    // 构建和启动都锁定本次回环 API，避免继承部署环境里的 SSR 地址或同源代理模式。
    const frontend = {
      NEXT_PUBLIC_API_BASE: this.bases.api,
      NEXT_PUBLIC_CLIENT_KEY: KEYS.CLIENT_KEY,
      SERVER_API_BASE: this.bases.api,
      NEXT_PUBLIC_H5_SAME_ORIGIN: '0',
    };
    const admin = { NEXT_PUBLIC_API_BASE: this.bases.api, NEXT_PUBLIC_ADMIN_KEY: KEYS.ADMIN_KEY };
    await ensureBuilds({ frontend, admin });
    assertBuildMarkerEnv('frontend', FRONTEND_DIR, this.bases.api);
    assertBuildMarkerEnv('admin', ADMIN_DIR, this.bases.api);
    await dropDatabase(this.mongoUri);

    this.children.push(
      startProcess('api', process.execPath, ['server.js'], API_DIR, {
        PORT: String(this.profile.apiPort),
        MONGO_URI: this.mongoUri,
        NODE_ENV: 'test',
        CREDENTIAL_MASTER_KEY: require('node:crypto').randomBytes(32).toString('hex'),
        // L94：邮件链接使用与 harness 端口一致的显式站点源，缺失即失败关闭。
        FRONTEND_URL: this.bases.frontend,
        ADMIN_URL: this.bases.admin,
        ...TEST_MAIL_ENV,
        PAYMENT_ADAPTER: 'sandbox',
        RATE_LIMIT_MAX: '100000',
        AUTH_RATE_LIMIT_MAX: '10000',
        ...(this.profile.cors ? { CORS_ALLOW_ORIGINS: this.profile.cors } : {}),
        ...KEYS,
      })
    );
    this.children.push(
      startProcess(
        'frontend',
        process.execPath,
        [nextBin(FRONTEND_DIR), 'start', '-H', '127.0.0.1', '-p', String(this.profile.webPort)],
        FRONTEND_DIR,
        frontend
      )
    );
    this.children.push(
      startProcess(
        'admin',
        process.execPath,
        [nextBin(ADMIN_DIR), 'start', '-H', '127.0.0.1', '-p', String(this.profile.adminPort)],
        ADMIN_DIR,
        admin
      )
    );

    const paths = { api: '/api/ready', frontend: '/shopping', admin: '/login' };
    for (const child of this.children) {
      await waitHttp(this.bases[child.__tag] + paths[child.__tag], child);
    }
    this.log(`stack ready: ${JSON.stringify(this.bases)} mongo=${this.mongoUri}`);
  }

  log(message) {
    const line = `[e2e] ${message}`;
    this.logLines.push(line);
    process.stdout.write(`${line}\n`);
  }

  async request(app, method, requestPath, options = {}) {
    const base = this.bases[app];
    const headers = { ...(options.headers || {}) };
    let body = options.body;
    if (
      body !== undefined &&
      !(body instanceof FormData) &&
      typeof body !== 'string' &&
      !Buffer.isBuffer(body)
    ) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    if (options.key) headers.key = options.key;
    if (options.token) {
      headers.Authorization = options.token.startsWith('Bearer ')
        ? options.token
        : `Bearer ${options.token}`;
    }
    const started = Date.now();
    let status = 0;
    let text = '';
    let error = null;
    try {
      const res = await fetch(base + requestPath, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(options.timeoutMs || 20000),
      });
      status = res.status;
      text = await res.text();
    } catch (err) {
      error = err.message;
    }
    const elapsedMs = Date.now() - started;
    const json = text ? parseJson(text) : null;
    this.log(
      `${method} ${app}${requestPath} -> ${status} (${elapsedMs}ms)${error ? ` error=${error}` : ''}`
    );
    return { status, json, text, elapsedMs, error };
  }

  client(method, requestPath, options = {}) {
    return this.request('api', method, `/api/client${requestPath}`, {
      key: KEYS.CLIENT_KEY,
      ...options,
    });
  }

  admin(method, requestPath, options = {}) {
    return this.request('api', method, `/api/admin${requestPath}`, {
      key: KEYS.ADMIN_KEY,
      ...options,
    });
  }

  signWebhook(payload) {
    const stripe = requireFromApi('stripe')(KEYS.STRIPE_SECRET_KEY);
    return stripe.webhooks.generateTestHeaderString({
      payload: JSON.stringify(payload),
      secret: KEYS.STRIPE_WEBHOOK_SECRET,
    });
  }

  async webhook(event) {
    const payload = JSON.stringify(event);
    const signature = this.signWebhook(event);
    return this.request('api', 'POST', '/api/webhook/stripe', {
      headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
      body: payload,
    });
  }

  async artifact(name, detail) {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    const file = path.join(ARTIFACT_DIR, `${name}.json`);
    const record = {
      schema: 'lumedrama-l53-e2e-failure/v1',
      generatedAt: new Date().toISOString(),
      stack: this.bases,
      mongoUri: this.mongoUri,
      detail: sanitize(detail),
    };
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', 'utf8');
    this.artifacts.push(file);
    this.log(`artifact: ${file}`);
    return file;
  }

  async captureScreenshot(name) {
    if (String(process.env.E2E_SCREENSHOT || '') !== '1') return null;
    const cli = process.env.E2E_BROWSER_CLI;
    if (!cli || !fs.existsSync(cli)) return null;
    try {
      fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
      const file = path.join(ARTIFACT_DIR, `${name}.png`);
      const child = spawn(cli, ['screenshot', file, '--session', `l53-${name}`, '--json'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const code = await new Promise((resolve) => {
        child.once('exit', resolve);
        setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve(1);
        }, 20000);
      });
      return code === 0 && fs.existsSync(file) ? file : null;
    } catch {
      return null;
    }
  }

  async stop() {
    for (const child of this.children) await stopChild(child);
    await dropDatabase(this.mongoUri);
  }

  childLog(tag) {
    const child = this.children.find((c) => c.__tag === tag);
    return child ? child.__log() : '';
  }
}

// 先监听再触发导航或授权，避免错过快速响应或把同时发送的留存事件当成落地事件。
async function expectAttribution(page, trigger, eventId) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => {
      const req = res.request();
      if (req.method() !== 'POST' || !req.url().endsWith('/api/client/attribution/event')) return false;
      const payload = req.postDataJSON();
      return eventId ? payload.eventId === eventId : payload.type === 'landing';
    }, { timeout: 15000 }),
    trigger(),
  ]);
  assert.equal(response.status(), 200, '归因上报 HTTP 失败');
  const result = await response.json();
  assert.equal(result.status, true, '归因上报未被接受');
  assert.equal(result.data.eventId, response.request().postDataJSON().eventId);
}

async function boot(profileKey) {
  const stack = new E2EStack(PROFILES[profileKey]);
  try {
    await stack.start();
    return stack;
  } catch (error) {
    if (stack.children.length) {
      try {
        await stack.stop();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'E2E 启动与清理均失败');
      }
    }
    throw error;
  }
}

module.exports = {
  boot,
  expectAttribution,
  dropDatabase,
  ensureBuilds,
  sanitize,
  KEYS,
  PROFILES,
  requireFromApi,
  createTestConnection,
  ROOT,
};
