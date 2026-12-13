'use strict';

/**
 * L89 staging compose 冒烟（V89）。
 *
 * 目标：在真实 Docker Compose runner 上验证
 *   1) 基础 + staging 合并编排可解析，项目名/卷/端口按 staging 覆盖；
 *   2) 三镜像构建、启动、Mongo 副本集初始化与 API /api/ready；
 *   3) 三服务 HTTP 冒烟（api/frontend 走回环端口，admin 经容器网络）；
 *   4) staging 独立卷与唯一项目名隔离；
 *   5) Mongo 多文档事务真实可用（账本 L17 的拓扑前提）；
 *   6) api 重启后可恢复；
 *   7) 收尾 down -v 清理，可选 transcode profile 检查共享卷、组件与优雅停机。
 *
 * 用法：
 *   node tests/deploy/compose-smoke.cjs --check-only      # 无 Docker 也能跑的结构预检
 *   node tests/deploy/compose-smoke.cjs                   # 完整冒烟（需要本地 Docker Engine）
 *   node tests/deploy/compose-smoke.cjs --with-transcode  # 追加转码 profile 场景
 *   node tests/deploy/compose-smoke.cjs --json out.json   # 落盘脱敏摘要
 *
 * 环境变量：
 *   L89_SKIP_BUILD=1      跳过镜像构建（CI 已构建时复用）
 *   DOCKER_HOST           指向非回环守护进程时需要显式 --allow-remote-docker
 *
 * 退出码：0 通过；1 配置未启动/事务失败/清理失败；78 环境不具备（无 Docker/版本不足/远端守护进程）。
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const COMPOSE_FILES = ['deploy/compose.yaml', 'deploy/compose.staging.yaml'];
const MIN_COMPOSE = { major: 2, minor: 24 };
const EXIT = { ok: 0, fail: 1, blocked: 78 };
const OPS_TOKEN = 'l89-ops-token-0123456789abcdef';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(message) {
  process.stderr.write(`[l89] ${message}\n`);
}

function parseArgs(argv) {
  const args = {
    checkOnly: false,
    withTranscode: false,
    allowRemoteDocker: false,
    json: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--check-only') args.checkOnly = true;
    else if (value === '--with-transcode') args.withTranscode = true;
    else if (value === '--allow-remote-docker') args.allowRemoteDocker = true;
    else if (value === '--json') args.json = argv[++i] || null;
    else if (value === '--help' || value === '-h') args.help = true;
    else throw new Error(`未知参数 ${value}`);
  }
  return args;
}

function run(command, args, { cwd = ROOT, env, timeoutMs = 120000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const res = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...(env || {}) },
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer,
  });
  return {
    code: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    signal: res.signal || '',
  };
}

function redact(text = '') {
  return String(text)
    .replace(/(token=)[^&\s"']+/gi, '$1<redacted>')
    .replace(/(x-ops-token\s*[=:]\s*)[^\s"',}]+/gi, '$1<redacted>');
}

/**
 * L105：清理结论必须同时验证 down 命令与两类残留查询。
 * 任一命令非零或输出残留都不得判通过（此前只把空输出当成功）。
 */
function cleanupVerdict({ downCode, containersCode, containersStdout, volumesCode, volumesStdout }) {
  if (downCode !== 0) return { ok: false, reason: `down -v 返回 ${downCode}` };
  if (containersCode !== 0 || volumesCode !== 0) {
    return { ok: false, reason: `残留资源查询失败（容器 ${containersCode} / 卷 ${volumesCode}）` };
  }
  const remaining = `${containersStdout || ''}${volumesStdout || ''}`.trim();
  if (remaining) return { ok: false, reason: `清理后仍有残留资源：${redact(remaining)}` };
  return { ok: true, reason: '' };
}

/**
 * L105：三态结论与退出码。显式请求的转码受阻（blocked）也是非零退出，
 * 不能混入 passed/0。
 */
function smokeOutcome({ failure, steps, transcodeBlocked }) {
  const failed = Boolean(failure) || (steps || []).some((step) => step.ok === false && !step.blocked);
  const blocked = !failed && Boolean(transcodeBlocked);
  const code = failed ? 'failed' : blocked ? 'blocked' : 'passed';
  return { ok: !failed && !blocked, code, exit: failed ? EXIT.fail : blocked ? EXIT.blocked : EXIT.ok };
}

/** 多文档事务健康载荷：一次提交至少两条，回滚不得留痕。 */
function isHealthyTxnPayload(payload) {
  return Boolean(
    payload &&
      payload.transaction === true &&
      Number.isInteger(payload.committed) &&
      payload.committed >= 2 &&
      payload.rolledBack === 0
  );
}

/**
 * L105：Compose 插值以 shell 环境优先于 --env-file；调用时显式注入合成值，
 * 确保 CI 同名变量无法把生产地址带进隔离编排。
 */
function composeEnvironment() {
  return { ...process.env, ...syntheticStagingConfig() };
}

// ===== 静态预检（不需要 Docker） =====

function checkOnly() {
  const problems = [];
  const checks = [];
  const need = (rel) => {
    const ok = fs.existsSync(path.join(ROOT, rel));
    checks.push({ name: `存在 ${rel}`, ok });
    if (!ok) problems.push(`缺少 ${rel}`);
  };
  const must = (rel, pattern, label) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const ok = typeof pattern === 'string' ? !text.includes(pattern) : pattern.test(text);
    checks.push({ name: label, ok });
    if (!ok) problems.push(label);
  };

  for (const rel of [
    'deploy/compose.yaml',
    'deploy/compose.staging.yaml',
    'deploy/.env.staging.example',
    'deploy/README.md',
    '.github/workflows/verify.yml',
    'api/Dockerfile',
    'admin/Dockerfile',
    'frontend/Dockerfile',
    'api/scripts/ops-probe.js',
    'tests/deploy/compose-smoke.cjs',
  ]) {
    need(rel);
  }

  must(
    'deploy/compose.yaml',
    /--replSet", "rs0", "--bind_ip_all"/,
    '基础编排必须以单节点副本集 rs0 启动 Mongo'
  );
  must('deploy/compose.yaml', /rs\.status\(\)\.ok/, 'Mongo 健康检查必须确认副本集就绪');
  must('deploy/compose.yaml', /\/api\/ready/, 'API 就绪探针必须打 /api/ready');
  must('deploy/compose.staging.yaml', /staging-mongo-data/, 'staging 必须有独立 Mongo 卷');
  must('deploy/compose.staging.yaml', /staging-api-uploads/, 'staging 必须有独立上传卷');
  must('deploy/compose.staging.yaml', /ports: !override/, 'staging 端口必须覆盖而非叠加');
  must(
    'deploy/.env.staging.example',
    /MONGO_URI=mongodb:\/\/mongo:27017\/[^\s]*replicaSet=rs0/,
    'staging MONGO_URI 必须声明 replicaSet=rs0'
  );
  for (const key of ['JWT_SECRET', 'CLIENT_KEY', 'ADMIN_KEY', 'OPS_TOKEN', 'CORS_ALLOW_ORIGINS', 'ADMIN_ACCESS_HOSTS']) {
    must('deploy/.env.staging.example', new RegExp(`^${key}=`, 'm'), `staging 模板包含 ${key}`);
  }

  for (const rel of ['deploy/compose.yaml', 'deploy/compose.staging.yaml', 'deploy/.env.staging.example']) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const ok = !/sk_live_|pk_live_/.test(text);
    checks.push({ name: `${rel} 不含真实收款密钥`, ok });
    if (!ok) problems.push(`${rel} 含真实收款密钥`);
  }

  return { ok: problems.length === 0, mode: 'check-only', problems, checks };
}

// ===== Docker 能力与安全边界 =====

function guardDockerHost(args) {
  const host = String(process.env.DOCKER_HOST || '');
  if (!host) return { ok: true };
  if (/^(unix:\/\/|npipe:\/\/)/.test(host)) return { ok: true };
  if (/^tcp:\/\/(127\.0\.0\.1|localhost|\[::1\]):/i.test(host)) return { ok: true };
  if (args.allowRemoteDocker) return { ok: true, remote: true };
  return {
    ok: false,
    reason: `DOCKER_HOST=${host} 指向非回环守护进程；为避免操作共享环境，需要显式 --allow-remote-docker`,
  };
}

function detectDocker() {
  const engine = run('docker', ['version', '--format', '{{.Server.Version}}'], { timeoutMs: 15000 });
  if (engine.code !== 0 || !engine.stdout.trim()) {
    return { ok: false, reason: '未检测到可用的 Docker Engine（docker version 失败）' };
  }
  const compose = run('docker', ['compose', 'version', '--short'], { timeoutMs: 15000 });
  if (compose.code !== 0) return { ok: false, reason: '未检测到 docker compose v2 插件' };
  const match = /(\d+)\.(\d+)/.exec(compose.stdout);
  if (!match) return { ok: false, reason: `无法解析 compose 版本：${redact(compose.stdout)}` };
  const version = { major: Number(match[1]), minor: Number(match[2]) };
  if (version.major < MIN_COMPOSE.major || (version.major === MIN_COMPOSE.major && version.minor < MIN_COMPOSE.minor)) {
    return { ok: false, reason: `需要 Docker Compose v${MIN_COMPOSE.major}.${MIN_COMPOSE.minor}+，当前 ${match[0]}` };
  }
  return { ok: true, engine: engine.stdout.trim(), compose: match[0] };
}

// ===== 合成环境（禁止读取正式凭据） =====

/**
 * L104：合成 staging 配置改为「公开 HTTPS 站点源 + 容器内网 SSR 源」，
 * 使 compose 服务在 NODE_ENV=production / APP_DEPLOYMENT=public-staging 下
 * 能通过 api/config/env.js 的真实生产校验；浏览器不可达的示例域名由 runner
 * 仅做 HTTP 冒烟，真实可达性由 L89 在部署环境验证。
 */
function syntheticStagingConfig() {
  return {
    NODE_ENV: 'production',
    APP_DEPLOYMENT: 'public-staging',
    MONGO_URI: 'mongodb://mongo:27017/lumedrama_ci_l89_smoke?replicaSet=rs0',
    JWT_SECRET: 'l89-jwt-secret-0123456789abcdef',
    CLIENT_KEY: 'l89-client-key-0123456789',
    ADMIN_KEY: 'l89-admin-key-0123456789abcdef',
    CREDENTIAL_MASTER_KEY: 'l89-credential-master-0123456789abcdef',
    OPS_TOKEN: OPS_TOKEN,
    LOG_FORMAT: 'json',
    UPLOAD_BASE: 'https://staging.example.test',
    FRONTEND_URL: 'https://staging.example.test',
    ADMIN_URL: 'https://admin-staging.example.test',
    NEXT_PUBLIC_API_BASE: 'https://staging.example.test',
    SERVER_API_BASE: 'http://api:81',
    NEXT_PUBLIC_CLIENT_KEY: 'l89-client-key-0123456789',
    NEXT_PUBLIC_ADMIN_KEY: 'l89-admin-key-0123456789abcdef',
    NEXT_PUBLIC_SITE_URL: 'https://staging.example.test',
    CORS_ALLOW_ORIGINS: 'https://staging.example.test,https://admin-staging.example.test',
    TRUST_PROXY: 'loopback',
    ADMIN_ACCESS_HOSTS: 'staging.example.test,admin-staging.example.test',
    PAYMENT_GATEWAY_MODE: 'test',
  };
}

function syntheticEnv() {
  return Object.entries(syntheticStagingConfig())
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n';
}

// ===== compose 调用封装 =====

let PROJECT = '';
let ENV_FILE = '';

// 每个编排文件都要有独立的 -f；旧实现只写一个 -f，第二个文件会被 Compose 当成子命令。
function composeFileArgs() {
  return COMPOSE_FILES.flatMap((file) => ['-f', file]);
}

function compose(extra, opts = {}) {
  return run(
    'docker',
    ['compose', '--project-name', PROJECT, '--env-file', ENV_FILE, ...composeFileArgs(), ...extra],
    { ...opts, env: { ...composeEnvironment(), ...(opts.env || {}) } }
  );
}

/** 统一输出脱敏摘要：stdout + 可选 --json，任何退出路径都落盘可复核证据。 */
function emitSummary(summary) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  if (summary.jsonFile) {
    fs.writeFileSync(path.resolve(process.cwd(), summary.jsonFile), `${JSON.stringify(summary, null, 2)}\n`);
  }
}

function composeJson(extra, opts = {}) {
  const res = compose([...extra, '--format', 'json'], opts);
  if (res.code !== 0) throw new Error(`compose ${extra.join(' ')} 失败：${redact(res.stderr || res.stdout)}`);
  try {
    return JSON.parse(res.stdout);
  } catch (error) {
    throw new Error(`compose ${extra.join(' ')} 输出不是合法 JSON：${redact(error.message)}`);
  }
}

function containerId(service) {
  const res = compose(['ps', '-q', service], { timeoutMs: 30000 });
  if (res.code !== 0) return null;
  return res.stdout.trim().split(/\s+/)[0] || null;
}

function inspectState(id) {
  const res = run(
    'docker',
    ['inspect', '--format', '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', id],
    { timeoutMs: 15000 }
  );
  if (res.code !== 0) return null;
  const [status, health] = res.stdout.trim().split('|');
  return { status, health };
}

async function waitFor(label, fn, { timeoutMs = 180000, intervalMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = { error: String(error.message || error) };
    }
    await sleep(intervalMs);
  }
  throw new Error(`${label} 在 ${timeoutMs}ms 内未就绪：${redact(JSON.stringify(last))}`);
}

function waitForService(service, { healthy = false, timeoutMs = 240000 } = {}) {
  return waitFor(`服务 ${service} ${healthy ? '健康' : '运行'}`, async () => {
    const id = containerId(service);
    if (!id) return null;
    const state = inspectState(id);
    if (!state || state.status !== 'running') return null;
    if (healthy && state.health && state.health !== 'healthy') return null;
    return state;
  }, { timeoutMs });
}

/**
 * ops-probe 退出码 2 表示健康但存在告警（例如新建隔离库尚未应用迁移）。
 * 冒烟只把「健康/就绪/业务探针均 ok」当通过依据，同时保留告警明细，不吞掉真正的未就绪。
 */
function opsProbeVerdict(res) {
  let payload = null;
  try {
    payload = JSON.parse(String(res.stdout || '').trim());
  } catch {
    payload = null;
  }
  if (res.code === 0) return { ok: true, detail: redact(res.stdout).slice(-300) };
  const degraded = payload && payload.health?.ok && payload.ready?.ok && payload.opsStatus?.ok;
  const alerts = Array.isArray(payload?.alerts)
    ? payload.alerts.map((a) => `${a.level}:${a.code}`).join(',')
    : '';
  return {
    ok: Boolean(degraded),
    detail: `exit=${res.code} ${alerts} ${redact(res.stdout || res.stderr).slice(-200)}`,
  };
}

/** Mongo 多文档事务内联脚本：提交两条 + 回滚一条，验证副本集拓扑真实可用。 */
function mongoTxnScript() {
  return [
    "const m=require('mongoose');(async()=>{await m.connect(process.env.MONGO_URI);",
    "const col=m.connection.collection('l89_smoke_txn');await col.deleteMany({});",
    "const s=await m.startSession();await s.withTransaction(async()=>{",
    "await col.insertOne({run:'commit',i:1},{session:s});await col.insertOne({run:'commit',i:2},{session:s});});",
    "const committed=await col.countDocuments({run:'commit'});",
    "const s2=await m.startSession();try{await s2.withTransaction(async()=>{await col.insertOne({run:'rollback'},{session:s2});throw new Error('abort');});}catch(e){}",
    "const rolledBack=await col.countDocuments({run:'rollback'});",
    "console.log(JSON.stringify({transaction:true,committed,rolledBack}));await col.deleteMany({});",
    "await s.endSession();await s2.endSession();await m.disconnect();})().catch(e=>{console.error(String(e&&e.message||e));process.exit(1);});",
  ].join('');
}

async function httpOk(url, { expectHtml = false, timeoutMs = 10000 } = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const body = await res.text();
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
  if (expectHtml && !/<html/i.test(body)) throw new Error(`${url} 响应不是 HTML`);
  return { url, status: res.status };
}

function tcpReachable(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(timeoutMs, () => done(false));
  });
}

/**
 * 本地守护进程按发布端口直连；VirtualBox/docker VM 这类远端 daemon 的
 * `127.0.0.1:181` 只绑定在 daemon 宿主机回环，Windows 客户端不可达，
 * 此时三服务冒烟必须经容器网络完成（发布绑定仍在合并配置断言中校验）。
 */
async function detectProbeMode() {
  const host = String(process.env.DOCKER_HOST || '');
  if (!host || /^(unix|npipe):\/\//.test(host)) return 'host';
  return (await tcpReachable('127.0.0.1', 181)) ? 'host' : 'container-network';
}

/** 容器内 Node fetch 探针，供远端 daemon 场景复用。 */
function nodeFetchScript(url, { expectHtml = false } = {}) {
  const htmlAssert = expectHtml ? "if(!/<html/i.test(t)) throw new Error('响应不是 HTML');" : '';
  return [
    `fetch(${JSON.stringify(url)})`,
    `.then(async r=>{const t=await r.text();${htmlAssert}`,
    `console.log(JSON.stringify({status:r.status}));process.exit(r.ok?0:1);})`,
    `.catch(e=>{console.error(String(e.message||e));process.exit(1);});`,
  ].join('');
}

async function probeService(service, url, { expectHtml = false, timeoutMs = 30000 } = {}) {
  const res = execIn(service, ['node', '-e', nodeFetchScript(url, { expectHtml })], { timeoutMs });
  let status = null;
  try {
    status = JSON.parse(res.stdout.trim()).status;
  } catch {
    status = null;
  }
  return { ok: res.code === 0, status, detail: redact(res.stdout || res.stderr).trim().slice(-300) };
}

function execIn(service, cmd, { timeoutMs = 60000 } = {}) {
  return compose(['exec', '-T', service, ...cmd], { timeoutMs });
}

// ===== 主流程 =====

function record(steps, name, ok, detail) {
  steps.push({ name, ok: Boolean(ok), detail });
  log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `：${detail}` : ''}`);
  if (!ok) throw new Error(`${name} 失败：${detail}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      [
        '用法: node tests/deploy/compose-smoke.cjs [--check-only] [--with-transcode] [--json out.json]',
        '退出码: 0 通过 / 1 冒烟失败 / 78 环境不具备（无 Docker 或版本不足）',
        '',
      ].join('\n')
    );
    return EXIT.ok;
  }

  if (args.checkOnly) {
    const result = checkOnly();
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok ? EXIT.ok : EXIT.fail;
  }

  const guard = guardDockerHost(args);
  if (!guard.ok) {
    emitSummary({ ok: false, code: 'blocked', reason: guard.reason, jsonFile: args.json });
    return EXIT.blocked;
  }
  const docker = detectDocker();
  if (!docker.ok) {
    emitSummary({ ok: false, code: 'blocked', reason: docker.reason, jsonFile: args.json });
    return EXIT.blocked;
  }

  PROJECT = `lumedrama-ci-l89-${Date.now().toString(36)}`;
  ENV_FILE = path.join(os.tmpdir(), `${PROJECT}.env`);
  fs.writeFileSync(ENV_FILE, syntheticEnv(), { mode: 0o600 });

  const steps = [];
  let failure = null;
  let transcodeBlocked = null;
  let probeMode = 'host';

  const cleanup = () => {
    // profile 服务（transcode-worker）只在带 --profile 的 down 中才会被回收，否则会留下已停容器。
    const down = compose(
      [...(args.withTranscode ? ['--profile', 'transcode'] : []), 'down', '-v', '--remove-orphans'],
      { timeoutMs: 180000 }
    );
    const leftContainers = run(
      'docker',
      ['ps', '-a', '--filter', `label=com.docker.compose.project=${PROJECT}`, '-q'],
      { timeoutMs: 30000, env: composeEnvironment() }
    );
    const leftVolumes = run(
      'docker',
      ['volume', 'ls', '--filter', `label=com.docker.compose.project=${PROJECT}`, '-q'],
      { timeoutMs: 30000, env: composeEnvironment() }
    );
    fs.rmSync(ENV_FILE, { force: true });
    // L105：down 或任一查询失败同样算清理失败，不再把「无输出」当作成功。
    const verdict = cleanupVerdict({
      downCode: down.code,
      containersCode: leftContainers.code,
      containersStdout: leftContainers.stdout,
      volumesCode: leftVolumes.code,
      volumesStdout: leftVolumes.stdout,
    });
    if (!verdict.ok) failure = failure || verdict.reason;
    steps.push({ name: '收尾清理', ok: verdict.ok, detail: verdict.ok ? `项目 ${PROJECT} 已 down -v` : verdict.reason });
    log(`清理结论：${verdict.ok ? '无残留' : verdict.reason}`);
  };

  try {
    // 1) 合并编排配置 + 隔离口径（有效项目/库/卷/API 源）
    // transcode-worker 属于 profile，只有在 --with-transcode 时才会出现在 config 中。
    const config = composeJson(args.withTranscode ? ['--profile', 'transcode', 'config'] : ['config'], { timeoutMs: 60000 });
    const services = config.services || {};
    const volumeNames = Object.keys(config.volumes || {});
    const cfg = syntheticStagingConfig();
    const apiEnv = services.api?.environment || {};
    // SERVER_API_BASE 是 frontend 的容器内 SSR 源；api 服务本身不注入该变量。
    const frontendEnv = services.frontend?.environment || {};
    const workerVolumes = JSON.stringify(services['transcode-worker']?.volumes || []);
    const portsBound = [services.api?.ports, services.frontend?.ports]
      .flat()
      .filter(Boolean)
      .every((port) => !port.host_ip || /^127\.0\.0\.1$/.test(String(port.host_ip)));
    record(
      steps,
      'compose 合并配置与隔离',
      config.name === PROJECT &&
        ['staging-mongo-data', 'staging-api-uploads'].every((name) => volumeNames.includes(name)) &&
        ['api', 'admin', 'frontend', 'mongo'].every((name) => services[name]) &&
        apiEnv.MONGO_URI === cfg.MONGO_URI &&
        frontendEnv.SERVER_API_BASE === 'http://api:81' &&
        (!args.withTranscode || workerVolumes.includes('staging-api-uploads')) &&
        portsBound,
      `项目名 ${config.name}，卷 ${volumeNames.join(',')}，MONGO_URI=${redact(String(apiEnv.MONGO_URI))}，SSR=${frontendEnv.SERVER_API_BASE || '(未设置)'}，端口回环=${portsBound}`
    );

    // 2) 镜像构建
    if (process.env.L89_SKIP_BUILD === '1') {
      record(steps, '镜像构建', true, 'L89_SKIP_BUILD=1，复用已构建镜像');
    } else {
      const build = compose(['build'], { timeoutMs: 15 * 60 * 1000 });
      record(steps, '镜像构建', build.code === 0, redact(build.stderr || build.stdout).slice(-500));
    }

    // 3) 启动与就绪
    const up = compose(['up', '-d'], { timeoutMs: 300000 });
    record(steps, '编排启动', up.code === 0, redact(up.stderr || up.stdout).slice(-500));
    await waitForService('mongo', { healthy: true });
    await waitForService('api', { healthy: true });
    await waitForService('admin', {});
    await waitForService('frontend', {});

    // 4) 三服务 HTTP 冒烟：本地 daemon 走发布回环端口；远端/docker VM daemon 经容器网络。
    probeMode = await detectProbeMode();
    let smokeOk = false;
    let smokeDetail = '';
    if (probeMode === 'host') {
      const apiHealth = await httpOk('http://127.0.0.1:181/api/health');
      const apiReady = await httpOk('http://127.0.0.1:181/api/ready');
      const frontend = await httpOk('http://127.0.0.1:183/', { expectHtml: true });
      const adminExec = execIn('admin', [
        'node',
        '-e',
        "fetch('http://127.0.0.1:82/login').then(r=>{console.log(JSON.stringify({status:r.status}));process.exit(r.ok?0:1)}).catch(e=>{console.error(String(e.message));process.exit(1)})",
      ]);
      smokeOk = adminExec.code === 0;
      smokeDetail = `mode=host api ${apiHealth.status}/${apiReady.status}，frontend ${frontend.status}，admin ${redact(adminExec.stdout || adminExec.stderr).trim()}`;
    } else {
      const [apiHealth, apiReady, frontend, admin] = await Promise.all([
        probeService('api', 'http://127.0.0.1:81/api/health'),
        probeService('api', 'http://127.0.0.1:81/api/ready'),
        probeService('frontend', 'http://127.0.0.1:83/', { expectHtml: true }),
        probeService('admin', 'http://127.0.0.1:82/login'),
      ]);
      smokeOk = apiHealth.ok && apiReady.ok && frontend.ok && admin.ok;
      smokeDetail = `mode=container-network api ${apiHealth.status}/${apiReady.status}，frontend ${frontend.status}，admin ${admin.status}`;
    }
    record(steps, '三服务冒烟', smokeOk, smokeDetail);

    // 5) 运维探针（结构化日志 + 业务信号，fail-closed 由探针自身保证）
    const probe =
      probeMode === 'host'
        ? run(
            process.execPath,
            [path.join(ROOT, 'api/scripts/ops-probe.js'), '--base', 'http://127.0.0.1:181', '--ops-token', OPS_TOKEN],
            { timeoutMs: 30000 }
          )
        : execIn('api', ['node', 'scripts/ops-probe.js', '--base', 'http://127.0.0.1:81', '--ops-token', OPS_TOKEN], {
            timeoutMs: 60000,
          });
    const opsVerdict = opsProbeVerdict(probe);
    record(steps, '运维探针', opsVerdict.ok, opsVerdict.detail);

    // 6) Mongo 多文档事务（提交两条 + 回滚一条，副本集拓扑真实可用）
    const txn = execIn('api', ['node', '-e', mongoTxnScript()], { timeoutMs: 60000 });
    const txnPayload = (() => {
      try {
        return JSON.parse(txn.stdout.trim());
      } catch {
        return null;
      }
    })();
    record(
      steps,
      'Mongo 事务',
      txn.code === 0 && isHealthyTxnPayload(txnPayload),
      redact(txn.stdout || txn.stderr).trim().slice(-300)
    );

    // 7) api 重启恢复（重启后 health 状态可能短暂滞后，必须轮询真实就绪探针）
    const restart = compose(['restart', 'api'], { timeoutMs: 120000 });
    await waitForService('api', { healthy: true, timeoutMs: 180000 });
    const readyAfterRestart = await waitFor(
      '重启后 API 就绪',
      async () => {
        if (probeMode === 'host') {
          try {
            return await httpOk('http://127.0.0.1:181/api/ready');
          } catch {
            return null;
          }
        }
        const probed = await probeService('api', 'http://127.0.0.1:81/api/ready');
        return probed.ok ? probed : null;
      },
      { timeoutMs: 120000, intervalMs: 1500 }
    );
    record(
      steps,
      'api 重启恢复',
      restart.code === 0 && readyAfterRestart.status === 200,
      `就绪探针 ${readyAfterRestart.status}`
    );

    // 8) 可选：含 FFmpeg 的转码 profile 场景
    if (args.withTranscode) {
      const workerUp = compose(['--profile', 'transcode', 'up', '-d', 'transcode-worker'], { timeoutMs: 180000 });
      record(steps, '转码 worker 启动', workerUp.code === 0, redact(workerUp.stderr || workerUp.stdout).slice(-300));
      await waitForService('transcode-worker', {});
      const ls = execIn('transcode-worker', ['sh', '-c', 'ls -la /app/api/uploads'], { timeoutMs: 30000 });
      record(steps, '转码共享卷', ls.code === 0, redact(ls.stdout || ls.stderr).trim().slice(-200));
      const binaries = execIn('transcode-worker', ['sh', '-c', 'command -v ffmpeg && command -v ffprobe'], {
        timeoutMs: 30000,
      });
      if (binaries.code !== 0) {
        // 显式请求的转码检查被阻塞：记录 blocked，最终由 smokeOutcome 归为非零退出。
        transcodeBlocked = '运行镜像不含 ffmpeg/ffprobe；需改用含二进制镜像或注入可用路径';
        steps.push({ name: '转码二进制', ok: false, blocked: true, detail: transcodeBlocked });
        log(`BLOCKED 转码二进制：${transcodeBlocked}`);
      } else {
        record(steps, '转码二进制', true, redact(binaries.stdout).trim());
      }
      const workerId = containerId('transcode-worker');
      if (!workerId) {
        record(steps, '转码 worker 优雅停机', false, '找不到 worker 容器');
      } else {
        const stopped = run('docker', ['stop', '-t', '25', workerId], { timeoutMs: 40000, env: composeEnvironment() });
        const state = inspectState(workerId);
        record(
          steps,
          '转码 worker 优雅停机',
          stopped.code === 0 && state?.status === 'exited',
          `状态 ${state ? state.status : 'unknown'}`
        );
      }
    }
  } catch (error) {
    failure = String(error.message || error);
    log(`冒烟中止：${failure}`);
  } finally {
    cleanup();
  }

  const outcome = smokeOutcome({ failure, steps, transcodeBlocked });
  const summary = {
    ok: outcome.ok,
    code: outcome.code,
    exit: outcome.exit,
    docker: { engine: docker.engine, compose: docker.compose, host: process.env.DOCKER_HOST || 'default' },
    project: PROJECT,
    envFileRemoved: !fs.existsSync(ENV_FILE),
    isolated: true,
    probeMode,
    steps,
    failure: failure || undefined,
    transcodeBlocked: transcodeBlocked || undefined,
    jsonFile: args.json || undefined,
  };
  emitSummary(summary);
  return outcome.exit;
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stdout.write(`${JSON.stringify({ ok: false, code: 'blocked', reason: String(error.message || error) }, null, 2)}\n`);
      process.exitCode = EXIT.blocked;
    });
}

module.exports = {
  composeFileArgs,
  checkOnly,
  detectDocker,
  guardDockerHost,
  tcpReachable,
  detectProbeMode,
  nodeFetchScript,
  mongoTxnScript,
  syntheticEnv,
  syntheticStagingConfig,
  composeEnvironment,
  cleanupVerdict,
  smokeOutcome,
  isHealthyTxnPayload,
  opsProbeVerdict,
  parseArgs,
};
