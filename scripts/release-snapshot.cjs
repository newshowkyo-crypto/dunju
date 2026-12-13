'use strict';

/**
 * L77 可追溯交接快照与发布证据索引。
 *
 * 用途：把当前工作区（含未提交修改与新增文件）固化为可核查的快照：
 *   1) 清单：逐文件 sha256/字节数/状态，标注所属任务（plannedFiles/evidence 反查）；
 *   2) 树哈希：对清单规范化后计算 sha256，作为「受控快照 ID」；
 *   3) 可选打包：使用系统 tar 生成非敏感交接包（排除密钥、依赖、构建产物、会话产物）；
 *   4) 证据索引：汇总全部 V*.md 及 tasks.json 的 evidenceId 映射。
 *
 * 用法：
 *   node scripts/release-snapshot.cjs --out docs/plans/.../evidence/V77-manifest.json \
 *       --index-out docs/plans/.../evidence/V77-evidence-index.json \
 *       --package docs/plans/.../evidence/handoff-lumedrama-<版本>.tar.gz \
 *       --version lumedrama-handoff-2026-12-10-L77
 *
 * 复核：同一工作区重复运行应得到相同 treeHash（createdAt/package 字段除外）。
 */

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PLAN_DIR = path.join(ROOT, 'docs', 'plans', '2026-12-09-short-drama-loop');

const SENSITIVE_PATTERNS = [
  /(^|[\\/])\.env(\.|$)/, // 密钥文件（.env.example 除外，见下）
  /(^|[\\/])\.git[\\/]/,
  /(^|[\\/])node_modules[\\/]/,
  /(^|[\\/])\.next[\\/]/,
  /(^|[\\/])(dist|build|\.cache)[\\/]/,
  /(^|[\\/])\.mongodb[\\/]/,
  /(^|[\\/])\.tools[\\/]/,
  /(^|[\\/])\.meituan-catpaw[\\/]/,
  /(^|[\\/])\.l\d+-[a-z-]+[\\/]/, // 隐藏 API 会话目录
  /(^|[\\/]).*\.token$/,
  /(^|[\\/])evidence[\\/].*\.token$/,
  /(^|[\\/])\.session/,
  /(^|[\\/])_.*tmp/i,
  /\.tmp[\\/]/,
];

function parseArgs(argv) {
  const args = { out: null, indexOut: null, package: null, version: null, excludes: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--out') args.out = argv[++i];
    else if (key === '--index-out') args.indexOut = argv[++i];
    else if (key === '--package') args.package = argv[++i];
    else if (key === '--version') args.version = argv[++i];
    else if (key === '--exclude') args.excludes.push(argv[++i]);
  }
  return args;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function isSensitive(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  if (/\.env\.example$/i.test(normalized)) return false;
  return SENSITIVE_PATTERNS.some((re) => re.test(normalized));
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function listRepoFiles(excluded = new Set()) {
  const tracked = git(['ls-files']).split('\n').filter(Boolean);
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  const entries = new Map(); // rel -> status
  for (const file of tracked) entries.set(file, 'tracked');
  for (const file of untracked) entries.set(file, entries.has(file) ? 'modified-untracked' : 'untracked');
  const statusOutput = git(['status', '--porcelain']);
  const statuses = new Map();
  for (const line of statusOutput.split('\n')) {
    if (!line) continue;
    const code = line.slice(0, 2).trim();
    const file = line.slice(3).trim().replace(/^"|"$/g, '');
    statuses.set(file, code || 'M');
  }
  const files = [];
  for (const [rel, kind] of [...entries.entries()].sort()) {
    if (isSensitive(rel)) continue;
    if (excluded.has(rel)) continue;
    const abs = path.join(ROOT, rel);
    let stat = null;
    try { stat = fs.statSync(abs); } catch { continue; }
    if (!stat.isFile()) continue;
    files.push({
      path: rel,
      status: statuses.get(rel) || (kind === 'untracked' ? '??' : 'M'),
      bytes: stat.size,
      sha256: sha256File(abs),
    });
  }
  return files;
}

function buildTaskMapping() {
  const tasksFile = path.join(PLAN_DIR, 'tasks.json');
  const tasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  const arr = Array.isArray(tasks) ? tasks : tasks.tasks;
  const map = new Map(); // rel path -> Set(taskId)
  const add = (taskId, rel) => {
    const normalized = String(rel || '').replace(/^\.\//, '');
    if (!normalized || !map.has(normalized)) map.set(normalized, new Set());
    if (normalized) map.get(normalized).add(taskId);
  };
  for (const task of arr) {
    for (const file of task.plannedFiles || []) add(task.id, file);
    const evidenceId = task.evidenceId;
    if (evidenceId) {
      for (const rel of [`evidence/${evidenceId}.md`, `evidence/${evidenceId}.log`]) add(task.id, rel);
    }
  }
  return { arr, map };
}

function canonicalTreeHash(files) {
  const lines = files.map((f) => `${f.path}\t${f.sha256}`).sort();
  return crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
}

function buildEvidenceIndex(excludedNames = new Set()) {
  const progress = JSON.parse(fs.readFileSync(path.join(PLAN_DIR, 'progress.json'), 'utf8'));
  const tasksFile = path.join(PLAN_DIR, 'tasks.json');
  const tasksRaw = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  const arr = Array.isArray(tasksRaw) ? tasksRaw : tasksRaw.tasks;
  const evidenceDir = path.join(PLAN_DIR, 'evidence');
  const files = fs.readdirSync(evidenceDir).sort();
  const evidence = files
    .filter((name) => !excludedNames.has(name))
    .filter((name) => /^V\d+(\.|$|-)/.test(name))
    .map((name) => {
      const id = (name.match(/^(V\d+)/) || [])[1] || null;
      // 不记录 bytes：报告文件会持续补充，避免索引随正常编写波动。
      return { file: `evidence/${name}`, evidenceId: id };
    });
  const taskIndex = arr.map((task) => ({
    id: task.id,
    title: task.title,
    status: progress.tasks[task.id]?.status || 'todo',
    evidenceId: task.evidenceId || null,
  }));
  return { evidenceCount: evidence.length, evidence, tasks: taskIndex };
}

function createPackage(outPath, files, extraFiles = []) {
  if (!outPath) return null;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const listFile = `${outPath}.files`;
  const extras = extraFiles
    .map((p) => path.relative(ROOT, path.resolve(p)).replace(/\\/g, '/'))
    .filter((rel) => !isSensitive(rel) && fs.existsSync(path.join(ROOT, rel)));
  const payload = [...new Set([...files.map((f) => f.path), ...extras])];
  fs.writeFileSync(listFile, payload.join('\n') + '\n', 'utf8');
  try {
    // 固定 mtime/属主/排序，保证同一清单重复打包字节一致（可复核包体哈希）。
    execFileSync(
      'tar',
      ['-czf', outPath, '-C', ROOT, '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '--sort=name', '-T', listFile],
      { stdio: 'pipe' }
    );
  } finally {
    fs.rmSync(listFile, { force: true });
  }
  const stat = fs.statSync(outPath);
  return {
    path: path.relative(ROOT, outPath).replace(/\\/g, '/'),
    bytes: stat.size,
    sha256: sha256File(outPath),
    files: payload.length,
    // 清单独立于包内（自包含哈希会产生递归），作为同目录 sidecar 与证据索引随包分发。
    manifestCopy: null,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { map: taskMap } = buildTaskMapping();
  const excluded = new Set(
    [
      args.out,
      args.indexOut,
      args.package,
      `${args.package}.sha256`,
      ...args.excludes,
    ]
      .filter(Boolean)
      .map((p) => path.relative(ROOT, path.resolve(p)).replace(/\\/g, '/'))
  );
  const excludedNames = new Set(
    [args.out, args.indexOut].filter(Boolean).map((p) => path.basename(p))
  );
  const files = listRepoFiles(excluded);
  const tasks = files.map((f) => [...(taskMap.get(f.path) || [])]);
  const annotated = files.map((f, i) => ({ ...f, tasks: tasks[i].sort() }));
  const treeHash = canonicalTreeHash(annotated);
  const version = args.version || `snapshot-${treeHash.slice(0, 12)}`;
  const manifest = {
    schema: 'lumedrama-handoff-manifest/v1',
    version,
    createdAt: new Date().toISOString(),
    baselineCommit: git(['rev-parse', 'HEAD']),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    root: 'E:/童话短剧系统',
    counts: {
      files: annotated.length,
      trackedOrModified: annotated.filter((f) => f.status !== '??').length,
      untracked: annotated.filter((f) => f.status === '??').length,
      mappedToTasks: annotated.filter((f) => f.tasks.length > 0).length,
    },
    treeHash,
    files: annotated,
  };
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`manifest: ${args.out} (${annotated.length} files, tree=${treeHash.slice(0, 16)}…)`);
  }
  if (args.indexOut) {
    const index = buildEvidenceIndex(excludedNames);
    fs.mkdirSync(path.dirname(args.indexOut), { recursive: true });
    fs.writeFileSync(args.indexOut, JSON.stringify(index, null, 2) + '\n', 'utf8');
    console.log(`evidence index: ${args.indexOut} (${index.evidenceCount} 条)`);
  }
  if (args.package) {
    const pkg = createPackage(args.package, annotated, [args.indexOut]);
    console.log(`package: ${pkg.path} (${pkg.bytes} bytes, sha256=${pkg.sha256.slice(0, 16)}…)`);
    if (args.out) {
      manifest.package = pkg;
      fs.writeFileSync(args.out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      // sidecar：包体哈希 + 对应清单路径，供接收方离线核对。
      const sidecar = `${args.package}.sha256`;
      fs.writeFileSync(
        sidecar,
        `${pkg.sha256}  ${path.basename(args.package)}\n# manifest: ${path.relative(ROOT, path.resolve(args.out)).replace(/\\/g, '/')}\n`,
        'utf8'
      );
      console.log(`sidecar: ${sidecar}`);
    }
  }
}

main();
