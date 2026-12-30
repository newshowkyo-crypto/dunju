#!/usr/bin/env node
'use strict';

/**
 * VPS 生产搬迁与验收 CLI（P3）。
 *
 * 子命令：
 *   preflight --env-file deploy/.env.product [--json]
 *   verify    --env-file deploy/.env.product [--with-transcode]
 *   backup    --env-file deploy/.env.product --out backups/
 *   snapshot  --env-file deploy/.env.product --out snapshots/
 *   restore   --env-file deploy/.env.product --from <备份文件|快照目录> [--yes]
 *   rollback  --env-file deploy/.env.product --snapshot <快照目录> [--yes]
 *   alert-smoke --base https://api.example.com --ops-token *** [--webhook URL]
 *
 * 边界：只做部署、迁移、备份/恢复与探针；不发送真实外部凭证，不隐式访问公网。
 * 所有 docker compose 调用固定使用 compose.yaml + compose.vps.yaml，并显式 --env-file。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEPLOY_DIR = path.resolve(__dirname, '..');
const BASE_COMPOSE_FILES = [path.join(DEPLOY_DIR, 'compose.yaml'), path.join(DEPLOY_DIR, 'compose.vps.yaml')];
if (process.env.VPS_EXTRA_COMPOSE) {
  BASE_COMPOSE_FILES.push(path.resolve(DEPLOY_DIR, process.env.VPS_EXTRA_COMPOSE));
}
const COMPOSE_FILES = BASE_COMPOSE_FILES;
const DEFAULT_ENV_FILE = path.join(DEPLOY_DIR, '.env.product');
// 容器内备份目录：api 以 node 用户运行，必须位于其可写的 /app/api 下。
const BACKUP_DIR = '/app/api/backups';
const PLACEHOLDER = /^(replace-with-|change-me|todo|your-|xxx+)/i;
const REQUIRED_KEYS = [
  'MONGO_URI',
  'JWT_SECRET',
  'CLIENT_KEY',
  'ADMIN_KEY',
  'CREDENTIAL_MASTER_KEY',
  'FRONTEND_URL',
  'ADMIN_URL',
  'NEXT_PUBLIC_API_BASE',
  'CORS_ALLOW_ORIGINS',
  'ADMIN_ACCESS_HOSTS',
];
const HTTPS_PUBLIC = (value) => /^https:\/\//.test(value) && !/\.(local|localtest|localhost|internal)$/.test(value) && !/^https:\/\/(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value);

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function parseEnvFile(file) {
  const result = {};
  if (!file || !fs.existsSync(file)) return result;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function loadEnv(file) {
  return { ...process.env, ...parseEnvFile(file || DEFAULT_ENV_FILE) };
}

const DOCKER_CANDIDATES = [
  process.env.DOCKER_BIN,
  'docker',
  'C:/Program Files/Docker/resources/bin/docker.exe',
  'C:/Users/Administrator/.codex/tools/docker-29.1.3/docker/docker.exe',
].filter(Boolean);

// Docker CLI 可能在远端 Engine（DOCKER_HOST）或仅存在于本机工具目录，按序探测首个可用客户端。
function dockerBin() {
  for (const candidate of DOCKER_CANDIDATES) {
    const probe = spawnSync(candidate, ['version', '--format', '{{.Client.Version}}'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) continue;
    return candidate;
  }
  return process.env.DOCKER_BIN || 'docker';
}

function run(command, args, { cwd = DEPLOY_DIR, env = process.env, allowFail = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
  result.stdout = result.stdout || '';
  result.stderr = result.stderr || '';
  if (result.error) result.stderr = String(result.error.message || result.error);
  if (result.status !== 0 && !allowFail) {
    throw new Error(`${command} ${args.join(' ')} 失败（exit ${result.status}）：${(result.stderr || result.stdout || '').slice(-2000)}`);
  }
  return result;
}

function compose(envFile, args, options = {}) {
  const resolvedEnvFile = envFile && !path.isAbsolute(envFile) ? path.resolve(process.cwd(), envFile) : envFile;
  const full = [
    'compose',
    ...COMPOSE_FILES.flatMap((file) => ['-f', file]),
    ...(resolvedEnvFile ? ['--env-file', resolvedEnvFile] : []),
    ...args,
  ];
  return run(dockerBin(), full, options);
}

function composeEnv(envFile) {
  return { ...process.env, ...parseEnvFile(envFile || DEFAULT_ENV_FILE) };
}

function serviceProject() {
  return process.env.COMPOSE_PROJECT_NAME || 'lumedrama';
}

// CLI 路径参数按调用者 cwd 绝对化（compose 子进程 cwd 是 deploy/，相对路径会错位）。
function resolveCliPath(value) {
  if (!value) return value;
  return path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
}

// ===== preflight =====

function preflight(args) {
  const envFile = args['env-file'] || DEFAULT_ENV_FILE;
  const env = loadEnv(envFile);
  const findings = [];
  const push = (level, code, message) => findings.push({ level, code, message });

  const docker = spawnSync(dockerBin(), ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' });
  if (docker.error || docker.status !== 0) {
    push('blocked', 'DOCKER_UNAVAILABLE', `Docker Engine 不可用：${(docker.stderr || docker.error?.message || '').trim().slice(0, 300)}`);
    return finish(findings, args, 78);
  }
  push('ok', 'DOCKER_ENGINE', `Docker Server ${(docker.stdout || '').trim()}`);
  const composeVersion = spawnSync(dockerBin(), ['compose', 'version', '--short'], { encoding: 'utf8' });
  const versionText = (composeVersion.stdout || '').trim();
  if (composeVersion.status !== 0) {
    push('blocked', 'COMPOSE_UNAVAILABLE', 'docker compose v2 不可用');
    return finish(findings, args, 78);
  }
  const major = Number(versionText.split('.')[0]);
  if (!Number.isFinite(major) || major < 2) push('error', 'COMPOSE_VERSION', `需要 Compose v2.24+，当前 ${versionText}`);
  else push('ok', 'COMPOSE_VERSION', versionText);

  if (!fs.existsSync(envFile)) push('error', 'ENV_FILE_MISSING', `缺少环境文件 ${envFile}`);
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (!value) push('error', 'ENV_REQUIRED', `${key} 缺失`);
    else if (PLACEHOLDER.test(value) || /replace-with/i.test(value)) push('error', 'ENV_PLACEHOLDER', `${key} 仍是占位值`);
  }
  const master = env.CREDENTIAL_MASTER_KEY || '';
  if (master && (master.length < 32 || PLACEHOLDER.test(master))) {
    push('error', 'MASTER_KEY_POLICY', 'CREDENTIAL_MASTER_KEY 必须是非占位且长度不少于 32 位');
  }
  for (const key of ['FRONTEND_URL', 'ADMIN_URL', 'NEXT_PUBLIC_API_BASE']) {
    const value = env[key] || '';
    if (value && !HTTPS_PUBLIC(value)) push('error', 'PUBLIC_HTTPS', `${key} 必须是非私网的 HTTPS 公开地址：${value}`);
  }
  const domainOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
  for (const [key, urlKey] of [['H5_DOMAIN', 'FRONTEND_URL'], ['API_DOMAIN', 'NEXT_PUBLIC_API_BASE'], ['ADMIN_DOMAIN', 'ADMIN_URL']]) {
    if (env[key] && env[urlKey] && env[key] !== domainOf(env[urlKey])) {
      push('error', 'DOMAIN_MISMATCH', `${key}=${env[key]} 与 ${urlKey}=${domainOf(env[urlKey])} 不一致`);
    }
  }

  const tlsMode = env.VPS_TLS_MODE || 'acme';
  if (!['acme', 'internal'].includes(tlsMode)) push('error', 'TLS_MODE', `VPS_TLS_MODE 仅支持 acme/internal，当前 ${tlsMode}`);
  if (tlsMode === 'acme' && (!env.ACME_EMAIL || PLACEHOLDER.test(env.ACME_EMAIL))) {
    push('error', 'ACME_EMAIL', 'VPS_TLS_MODE=acme 时必须提供真实 ACME_EMAIL');
  }
  const caddyfile = path.resolve(DEPLOY_DIR, env.VPS_CADDYFILE || './vps/Caddyfile.template');
  if (!fs.existsSync(caddyfile)) push('error', 'CADDYFILE_MISSING', `反向代理配置不存在：${caddyfile}`);

  const mongoUri = env.MONGO_URI || '';
  if (/^mongodb(\+srv)?:\/\/mongo:27017/.test(mongoUri) && !/replicaSet=/.test(mongoUri)) {
    push('error', 'MONGO_REPLICASET', '内置副本集连接串缺少 replicaSet 参数（账本事务依赖该拓扑）');
  }

  const config = compose(envFile, ['config', '--quiet'], { allowFail: true });
  if (config.status !== 0) push('error', 'COMPOSE_CONFIG', `compose config 失败：${(config.stderr || config.error?.message || '').trim().slice(0, 500)}`);
  else push('ok', 'COMPOSE_CONFIG', 'compose.yaml + compose.vps.yaml 校验通过');

  const df = spawnSync('df', ['-P', '-k', DEPLOY_DIR], { encoding: 'utf8' });
  if (df.status === 0) {
    const line = df.stdout.trim().split(/\r?\n/).pop();
    const freeKb = Number(line.split(/\s+/)[3]);
    if (Number.isFinite(freeKb)) {
      const freeGb = Math.floor(freeKb / 1024 / 1024);
      if (freeGb < 5) push('warn', 'DISK_FREE', `可用磁盘约 ${freeGb} GB，建议至少 5 GB`);
      else push('ok', 'DISK_FREE', `可用磁盘约 ${freeGb} GB`);
    }
  } else {
    push('warn', 'DISK_SKIP', '当前系统无法执行 df，跳过磁盘检查（在 Linux VPS 上会真实执行）');
  }

  const errors = findings.filter((item) => item.level === 'error').length;
  return finish(findings, args, errors ? 1 : 0);
}

function finish(findings, args, exitCode) {
  const report = { ok: exitCode === 0, exitCode, findings };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = exitCode;
  return exitCode;
}

// ===== verify =====

const TLS_PROBE_PATHS = { h5: '/', admin: '/login', api: '/api/health' };

// 生成一段 Node 一次性脚本：显式指定 SNI 连接 caddy:443，请求目标域名下的已知路径。
function tlsProbeScript(target, requestPath) {
  return [
    'const tls = require("tls");',
    `const target = ${JSON.stringify(target)};`,
    `const requestPath = ${JSON.stringify(requestPath)};`,
    'const socket = tls.connect({ host: "caddy", port: 443, servername: target, rejectUnauthorized: false }, () => {',
    '  socket.write(`GET ${requestPath} HTTP/1.1\\r\\nHost: ${target}\\r\\nConnection: close\\r\\n\\r\\n`);',
    '  let raw = "";',
    '  socket.on("data", (chunk) => { raw += chunk.toString("utf8"); });',
    '  socket.on("end", () => { console.log(raw.split("\\r\\n")[0]); process.exit(/^HTTP\\/1\\.1 200/.test(raw) ? 0 : 1); });',
    '});',
    'socket.on("error", (error) => { console.error(error.message); process.exit(1); });',
    'setTimeout(() => { console.error("timeout"); process.exit(1); }, 8000);',
  ].join('\n');
}

function hasTranscodeHeartbeat({ status, stdout }) {
  if (status !== 0) return false;
  // 从最新的 worker 事件倒查。空队列也会发出 run，任务的 state 不影响轮询心跳。
  for (const line of (stdout || '').split(/\r?\n/).reverse()) {
    let entry;
    try {
      entry = JSON.parse(line.replace(/^\s*[\w.-]+\s*\|\s*/, ''));
    } catch {
      continue;
    }
    if (entry?.event === 'run') return entry.skipped === false;
    if (['run-error', 'start', 'startup-failed', 'shutdown', 'exit', 'fatal'].includes(entry?.event)) return false;
  }
  return false;
}

function verify(args) {
  const envFile = args['env-file'] || DEFAULT_ENV_FILE;
  const env = composeEnv(envFile);
  const checks = [];
  const record = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: String(detail ?? '').slice(0, 300) });
  const exec = (service, cmd) => compose(envFile, ['exec', '-T', service, ...cmd], { allowFail: true });

  const ps = compose(envFile, ['ps', '--format', 'json'], { allowFail: true });
  record('compose-ps', ps.status === 0, (ps.stdout || '').trim() ? '已获取服务状态' : (ps.stderr || ps.error?.message || '').trim());

  const replica = exec('mongo', ['mongosh', '--quiet', '--eval', 'rs.status().ok']);
  record('mongo-replicaset', (replica.stdout || '').trim() === '1', replica.stdout.trim() || replica.stderr.trim());

  const health = exec('api', ['node', '-e', "fetch('http://127.0.0.1:81/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]);
  record('api-health', health.status === 0, `exit ${health.status}`);
  const ready = exec('api', ['node', '-e', "fetch('http://127.0.0.1:81/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]);
  record('api-ready', ready.status === 0, `exit ${ready.status}`);

  const migration = exec('api', ['node', 'scripts/migrate.js', '--status']);
  record('migrate-status', migration.status === 0, `exit ${migration.status}`);

  const writable = exec('api', ['sh', '-c', 'test -d /app/api/uploads && test -w /app/api/uploads']);
  record('media-volume-writable', writable.status === 0, `exit ${writable.status}`);

  const ffprobe = exec('api', ['sh', '-c', 'command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null']);
  record('ffmpeg-present', ffprobe.status === 0, `exit ${ffprobe.status}`);

  const proxyH5 = exec('caddy', ['wget', '-q', '-O', '-', 'http://frontend:83/']);
  record('proxy-h5-internal', (proxyH5.stdout || '').includes('<html') || proxyH5.status === 0, `exit ${proxyH5.status}`);
  const proxyAdmin = exec('caddy', ['wget', '-q', '-O', '-', 'http://admin:82/login']);
  record('proxy-admin-internal', proxyAdmin.status === 0, `exit ${proxyAdmin.status}`);
  const proxyApi = exec('caddy', ['wget', '-q', '-O', '-', 'http://api:81/api/health']);
  record('proxy-api-internal', proxyApi.status === 0, `exit ${proxyApi.status}`);

  // TLS：本机自签或正式证书都允许用 --no-check-certificate 验证路由与证书链存在；
  // 正式域名额外要求在 VPS 外用真实客户端复核证书透明度与 HSTS。
  const tlsMode = env.VPS_TLS_MODE || 'acme';
  const domainMap = tlsMode === 'internal'
    ? { h5: 'h5.local.test', api: 'api.local.test', admin: 'admin.local.test' }
    : { h5: env.H5_DOMAIN, api: env.API_DOMAIN, admin: env.ADMIN_DOMAIN };
  for (const [label, target] of Object.entries(domainMap)) {
    if (!target) continue;
    // 走真实客户端路径：TLS 以域名为 SNI 连到 caddy，再发 HTTP/1.1；
    // busybox wget 的 TLS 栈与内部 CA 不兼容，故用 api 镜像内置 Node TLS 客户端探测。
    const requestPath = TLS_PROBE_PATHS[label] || '/';
    const probe = exec('api', ['node', '-e', tlsProbeScript(target, requestPath)]);
    const statusLine = (probe.stdout || '').trim().split(/\r?\n/).pop() || '';
    record(`tls-${label}`, probe.status === 0 && /^HTTP\/1\.1 200/.test(statusLine), `${target}${requestPath} → ${statusLine || `exit ${probe.status}`}`);
  }

  if (args['with-transcode']) {
    const workerLogs = compose(envFile, ['logs', '--no-color', '--tail', '80', 'transcode-worker'], { allowFail: true });
    const heartbeat = hasTranscodeHeartbeat(workerLogs);
    record('transcode-worker-heartbeat', heartbeat, heartbeat ? '最近轮询已执行' : '日志读取失败或未发现有效轮询');
    const ffmpegWorker = exec('transcode-worker', ['sh', '-c', 'command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null'], { allowFail: true });
    record('transcode-worker-ffmpeg', ffmpegWorker.status === 0, `exit ${ffmpegWorker.status}`);
  }

  const failed = checks.filter((check) => !check.ok);
  process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, checks }, null, 2)}\n`);
  process.exitCode = failed.length ? 1 : 0;
}

// ===== backup / snapshot / restore / rollback =====

function imageManifest(envFile) {
  // Compose v5 的 go-template 格式在部分客户端版本解析失败，统一用 JSON 输出。
  const result = compose(envFile, ['images', '--format', 'json'], { allowFail: true });
  const images = {};
  const text = (result.stdout || '').trim();
  if (!text) return images;
  try {
    for (const row of JSON.parse(text)) {
      if (row && row.Repository && row.ID) images[row.Repository] = `${row.Repository}:${row.Tag || 'latest'}@${row.ID}`;
    }
  } catch {
    for (const line of text.split(/\r?\n/)) {
      const [service, id] = line.trim().split(/\s+/);
      if (service && id) images[service] = id;
    }
  }
  return images;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return path.resolve(dir);
}

function backupTo(envFile, outDir) {
  const resolved = ensureDir(outDir);
  compose(envFile, ['exec', '-T', 'api', 'node', 'scripts/migrate.js', 'backup', BACKUP_DIR]);
  const listing = compose(envFile, ['exec', '-T', 'api', 'ls', '-t', BACKUP_DIR]);
  const newest = (listing.stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (!newest) throw new Error('未找到数据库备份文件');
  const local = path.join(resolved, newest);
  compose(envFile, ['cp', `api:${BACKUP_DIR}/${newest}`, local]);
  return { file: local, name: newest };
}

function snapshot(args) {
  const envFile = args['env-file'] || DEFAULT_ENV_FILE;
  const resolved = ensureDir(resolveCliPath(args.out || 'snapshots'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(resolved, `lumedrama-snapshot-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const db = backupTo(envFile, dir);
  // 媒体卷归档：直接由 api 容器读写同一 api-uploads 卷，再经 compose cp 落到快照目录；
  // 避免在远端 Engine 场景下用宿主机 bind 路径启动一次性容器。
  const tempTar = `uploads-${stamp}.tar.gz`;
  compose(envFile, ['exec', '-T', 'api', 'sh', '-c', `tar -czf ${BACKUP_DIR}/${tempTar} -C /app/api/uploads .`]);
  const tar = path.join(dir, 'uploads.tar.gz');
  compose(envFile, ['cp', `api:${BACKUP_DIR}/${tempTar}`, tar]);
  compose(envFile, ['exec', '-T', 'api', 'rm', '-f', `${BACKUP_DIR}/${tempTar}`], { allowFail: true });
  const manifest = {
    format: 'lumedrama-vps-snapshot@1',
    createdAt: new Date().toISOString(),
    project: serviceProject(),
    uploadsVolume: `${serviceProject()}_api-uploads`,
    databaseBackup: path.basename(db.file),
    images: imageManifest(envFile),
    envKeys: Object.keys(parseEnvFile(envFile)).sort(),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ ok: true, snapshot: dir, manifest }, null, 2)}\n`);
  return dir;
}

function restoreDatabase(envFile, sourceFile) {
  const fileName = path.basename(sourceFile);
  compose(envFile, ['cp', sourceFile, `api:${BACKUP_DIR}/${fileName}`]);
  return compose(envFile, ['exec', '-T', 'api', 'node', 'scripts/migrate.js', 'restore', `${BACKUP_DIR}/${fileName}`]);
}

function restoreUploads(envFile, snapshotDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'manifest.json'), 'utf8'));
  const tar = path.join(snapshotDir, 'uploads.tar.gz');
  if (!fs.existsSync(tar)) throw new Error(`快照缺少 uploads.tar.gz：${snapshotDir}`);
  const tempTar = 'uploads-restore.tar.gz';
  compose(envFile, ['cp', tar, `api:${BACKUP_DIR}/${tempTar}`]);
  compose(envFile, ['exec', '-T', 'api', 'sh', '-c', `tar -xzf ${BACKUP_DIR}/${tempTar} -C /app/api/uploads`]);
  compose(envFile, ['exec', '-T', 'api', 'rm', '-f', `${BACKUP_DIR}/${tempTar}`], { allowFail: true });
  void manifest;
}

function ensureRestoreRuntime(envFile) {
  compose(envFile, ['up', '-d', 'mongo'], { allowFail: true });
  compose(envFile, ['up', '-d', 'api'], { allowFail: true });
}

function restore(args) {
  const envFile = args['env-file'] || DEFAULT_ENV_FILE;
  const source = resolveCliPath(args.from);
  if (!source) throw new Error('用法：restore --from <备份文件|快照目录> [--yes]');
  if (args.yes !== true) throw new Error('恢复会覆盖当前数据，需显式 --yes');
  let dbFile = source;
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) {
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
    dbFile = path.join(source, manifest.databaseBackup);
  }
  ensureRestoreRuntime(envFile);
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) restoreUploads(envFile, source);
  const result = restoreDatabase(envFile, dbFile);
  if (result.status !== 0) throw new Error(`数据库恢复失败：${(result.stderr || '').slice(-1000)}`);
  process.stdout.write(`${JSON.stringify({ ok: true, restoredFrom: dbFile }, null, 2)}\n`);
}

function rollback(args) {
  const envFile = args['env-file'] || DEFAULT_ENV_FILE;
  const dir = resolveCliPath(args.snapshot);
  if (!dir || !fs.existsSync(path.join(dir, 'manifest.json'))) throw new Error('rollback 需要 --snapshot <快照目录>');
  if (args.yes !== true) throw new Error('回滚会覆盖当前数据并重启栈，需显式 --yes');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  compose(envFile, ['down', '--remove-orphans'], { allowFail: true });
  ensureRestoreRuntime(envFile);
  const dbResult = restoreDatabase(envFile, path.join(dir, manifest.databaseBackup));
  if (dbResult.status !== 0) throw new Error(`回滚数据库恢复失败：${(dbResult.stderr || '').slice(-1000)}`);
  // 媒体卷经 api 容器内的共享卷恢复，需在停服前完成；随后停服再整体拉起。
  restoreUploads(envFile, dir);
  compose(envFile, ['stop', 'api', 'transcode-worker'], { allowFail: true });
  compose(envFile, ['up', '-d', '--remove-orphans']);
  const ready = compose(envFile, ['exec', '-T', 'api', 'node', '-e', "fetch('http://127.0.0.1:81/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"], { allowFail: true });
  process.stdout.write(`${JSON.stringify({ ok: ready.status === 0, rolledBackTo: dir, manifest }, null, 2)}\n`);
  process.exitCode = ready.status === 0 ? 0 : 1;
}

// ===== alert smoke =====

function alertSmoke(args) {
  // 凭证中心 active「监控运维」投影可作为默认值；显式参数优先。
  const base = args.base || process.env.HEALTH_CHECK_URL || '';
  const webhook = args.webhook || process.env.ALERT_WEBHOOK_URL || '';
  const opsToken = args['ops-token'] || process.env.OPS_TOKEN || '';
  if (!base) throw new Error('用法：alert-smoke --base https://api.example.com（或设置 HEALTH_CHECK_URL）--ops-token ***');
  const checks = [];
  const probe = (name, url, okFn) => fetch(url).then(async (res) => {
    const text = await res.text();
    const ok = res.ok && okFn(text);
    checks.push({ name, url, status: res.status, ok });
    return ok;
  }).catch((error) => {
    checks.push({ name, url, status: 0, ok: false, error: error.message });
    return false;
  });
  return Promise.all([
    probe('health', `${base}/api/health`, (text) => /running/i.test(text)),
    probe('ready', `${base}/api/ready`, (text) => /ready/i.test(text)),
  ]).then(() => {
    const failed = checks.filter((check) => !check.ok);
    const payload = {
      text: failed.length ? `LumeDrama 告警：${failed.map((check) => check.name).join(', ')} 异常` : 'LumeDrama 探针正常',
      checks,
      at: new Date().toISOString(),
    };
    const allowSend = process.env.ALERT_ALLOW_SEND === '1' && webhook;
    if (allowSend) {
      fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).catch(() => {});
    }
    process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, sent: Boolean(allowSend), payload }, null, 2)}\n`);
    process.exitCode = failed.length ? 1 : 0;
  });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  switch (command) {
    case 'preflight':
      return preflight(args);
    case 'verify':
      return verify(args);
    case 'backup': {
      const envFile = args['env-file'] || DEFAULT_ENV_FILE;
      const result = backupTo(envFile, ensureDir(resolveCliPath(args.out || 'backups')));
      process.stdout.write(`${JSON.stringify({ ok: true, backup: result.file, images: imageManifest(envFile) }, null, 2)}\n`);
      return 0;
    }
    case 'snapshot':
      return snapshot(args);
    case 'restore':
      return restore(args);
    case 'rollback':
      return rollback(args);
    case 'alert-smoke':
      return alertSmoke(args);
    default:
      process.stderr.write(`未知命令：${command || '(空)'}\n可用：preflight | verify | backup | snapshot | restore | rollback | alert-smoke\n`);
      process.exitCode = 2;
      return 2;
  }
}

if (require.main === module) main();
module.exports = { hasTranscodeHeartbeat };
