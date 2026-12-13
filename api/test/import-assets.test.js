'use strict';

/**
 * L05 可校验媒体导入包：清单契约、先校验后导入、坏包拒绝、幂等复跑、
 * 以及「数据库引用 ↔ 本地文件」可访问性校验。
 * 运行：npm --prefix api test
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const mongoose = require('mongoose');
const { resolveTestMongoUri, createTestConnection, dropGuarded } = require('./helpers/test-db');

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'import-assets.js');
const API_DIR = path.resolve(__dirname, '..');
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_import_l05', 'IMPORT_MONGO_URI');

let tmpRoot;
let dbConnection;

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(API_DIR, '.tmp-import-l05-'));
  dbConnection = await createTestConnection(MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  await dropGuarded(dbConnection);
});

after(async () => {
  try {
    await dropGuarded(dbConnection);
  } catch {}
  await dbConnection.close(true);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// ---- 测试夹具 ----

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 构造合成媒体包。
 * files: [{ source, target, content, kind?, sha256?, bytes? }]
 * 未显式给出 sha256/bytes 时按内容自动计算。
 */
function buildPackage(dir, files, { format = 'lumedrama-media-package@1', name = 'synthetic-l05' } = {}) {
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const entries = [];
  for (const file of files) {
    const buf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');
    const source = file.source;
    fs.mkdirSync(path.dirname(path.join(dir, source)), { recursive: true });
    fs.writeFileSync(path.join(dir, source), buf);
    entries.push({
      source,
      target: file.target,
      kind: file.kind || 'other',
      sha256: file.sha256 || sha256(buf),
      bytes: file.bytes === undefined ? buf.length : file.bytes,
    });
  }
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify({ format, name, generatedAt: '2026-12-10T00:00:00.000Z', entries }, null, 2)
  );
  return { dir, entries };
}

function newPackageDir(tag) {
  return path.join(tmpRoot, `pkg-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

const VALID_FILES = [
  { source: 'files/filmBanner/banner-a.jpg', target: '/uploads/LumeDrama/admin/filmBanner/banner-a.jpg', kind: 'banner', content: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
  { source: 'files/poster/poster-b.png', target: '/uploads/LumeDrama/admin/filmPoster/poster-b.png', kind: 'poster', content: 'fake-png-bytes' },
  { source: 'files/ep/c1.mp4', target: '/uploads/LumeDrama/admin/episodeImage/series-1/ep1.mp4', kind: 'episodeImage', content: 'fake-mp4-bytes' },
];

function loadModule() {
  delete require.cache[require.resolve(SCRIPT)];
  return require(SCRIPT);
}

// ---- 清单契约 ----

test('合法媒体包完整导入并可重复执行（幂等跳过，无重复文件）', async () => {
  const mod = loadModule();
  const pkg = buildPackage(newPackageDir('ok'), VALID_FILES);
  const destRoot = path.join(tmpRoot, 'root-ok');
  fs.mkdirSync(destRoot, { recursive: true });

  const first = await mod.importPackage({ packageDir: pkg.dir, root: destRoot });
  assert.equal(first.ok, true, first.errors?.join('; '));
  assert.equal(first.copied, VALID_FILES.length);
  for (const file of VALID_FILES) {
    const dest = path.join(destRoot, file.target.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(dest), `应写入 ${dest}`);
    const expected = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');
    assert.deepEqual(fs.readFileSync(dest), expected);
  }

  const second = await mod.importPackage({ packageDir: pkg.dir, root: destRoot });
  assert.equal(second.ok, true);
  assert.equal(second.copied, 0, '重复导入不应再次复制');
  assert.equal(second.skipped, VALID_FILES.length);
  // 无重复：目标目录中同名文件仍只有一份
  const dest = path.join(destRoot, VALID_FILES[0].target.replace(/^\/+/, ''));
  assert.equal(fs.readdirSync(path.dirname(dest)).filter((f) => f === path.basename(dest)).length, 1);
});

test('dry-run 只校验不写入任何文件', async () => {
  const mod = loadModule();
  const pkg = buildPackage(newPackageDir('dry'), VALID_FILES);
  const destRoot = path.join(tmpRoot, 'root-dry');
  fs.mkdirSync(destRoot, { recursive: true });
  const result = await mod.importPackage({ packageDir: pkg.dir, root: destRoot, dryRun: true });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.deepEqual(fs.readdirSync(destRoot), []);
});

test('缺文件、坏哈希、大小不符：写入前失败且不落盘', async () => {
  const mod = loadModule();
  const cases = [
    ['missing', [{ ...VALID_FILES[0], source: 'files/nope.jpg' }]],
    ['bad-hash', [{ ...VALID_FILES[0], sha256: '0'.repeat(64) }]],
    ['bad-bytes', [{ ...VALID_FILES[0], bytes: VALID_FILES[0].content.length + 1 }]],
  ];
  for (const [tag, files] of cases) {
    const pkg = buildPackage(newPackageDir(tag), files);
    // 缺文件场景：确保声明的 source 确实不存在
    if (tag === 'missing') {
      // buildPackage 会按 content 写入 source，因此这里删除以模拟缺文件
      fs.rmSync(path.join(pkg.dir, 'files', 'nope.jpg'), { force: true });
    }
    const destRoot = path.join(tmpRoot, `root-${tag}`);
    fs.mkdirSync(destRoot, { recursive: true });
    const result = await mod.importPackage({ packageDir: pkg.dir, root: destRoot });
    assert.equal(result.ok, false, `${tag} 应失败`);
    assert.ok(result.errors.length > 0, `${tag} 应给出错误原因`);
    assert.deepEqual(fs.readdirSync(destRoot), [], `${tag} 失败时不得写入文件`);
  }
});

test('越界 target、外部 URL target 与非法扩展名被拒绝', async () => {
  const mod = loadModule();
  const cases = [
    ['traversal', '/uploads/LumeDrama/admin/../../etc/passwd.png'],
    ['absolute-url', 'http://evil.example/x.png'],
    ['protocol-relative', '//evil.example/x.png'],
    ['backslash', '\\uploads\\evil.png'],
    ['bad-ext', '/uploads/LumeDrama/admin/evil.exe'],
    ['no-uploads-prefix', '/etc/hosts.png'],
  ];
  for (const [tag, target] of cases) {
    const pkg = buildPackage(newPackageDir(tag), [{ ...VALID_FILES[0], target }]);
    const destRoot = path.join(tmpRoot, `root-${tag}`);
    fs.mkdirSync(destRoot, { recursive: true });
    const result = await mod.importPackage({ packageDir: pkg.dir, root: destRoot });
    assert.equal(result.ok, false, `${tag} 应被拒绝`);
    assert.ok(result.errors.some((e) => e.includes(target) || e.includes('target')), `${tag} 错误应指向 target`);
  }
});

test('混入用户数据/密钥文件的包被拒绝（媒体包与用户数据分离）', async () => {
  const mod = loadModule();
  const cases = ['users.json', 'payments.json', 'orders-export.csv', '.env', 'server.key'];
  for (const name of cases) {
    const dir = newPackageDir('mixed');
    buildPackage(dir, VALID_FILES);
    fs.writeFileSync(path.join(dir, 'files', name), 'sensitive');
    const { ok, errors } = await mod.validatePackage(dir);
    assert.equal(ok, false, `${name} 应导致包被拒绝`);
    assert.ok(errors.some((e) => e.includes(name)), `${name} 应在错误中被点名`);
  }
});

test('清单格式错误、字段缺失与空条目被拒绝', async () => {
  const mod = loadModule();
  const badFormat = buildPackage(newPackageDir('fmt'), VALID_FILES, { format: 'something-else@1' });
  assert.equal((await mod.validatePackage(badFormat.dir)).ok, false);

  const missingField = buildPackage(newPackageDir('field'), VALID_FILES);
  const manifest = JSON.parse(fs.readFileSync(path.join(missingField.dir, 'manifest.json'), 'utf8'));
  delete manifest.entries[0].sha256;
  fs.writeFileSync(path.join(missingField.dir, 'manifest.json'), JSON.stringify(manifest));
  assert.equal((await mod.validatePackage(missingField.dir)).ok, false);

  const empty = buildPackage(newPackageDir('empty'), []);
  assert.equal((await mod.validatePackage(empty.dir)).ok, false);
});

// ---- 可访问性校验 ----

test('数据库引用的本地素材：导入后可访问，缺失时报告', async () => {
  const mod = loadModule();
  const db = dbConnection.db;
  const destRoot = path.join(tmpRoot, 'root-db');
  fs.mkdirSync(destRoot, { recursive: true });

  await db.collection('movieseries').insertMany([
    {
      _id: new mongoose.Types.ObjectId('665f00000000000000000101'),
      name: 'Asset Check Series',
      banner: '/uploads/LumeDrama/admin/filmBanner/need-banner.jpg',
      thumbnail: '/uploads/LumeDrama/admin/filmPoster/need-poster.png',
    },
    {
      _id: new mongoose.Types.ObjectId('665f00000000000000000103'),
      name: 'Missing Asset Series',
      banner: '/uploads/LumeDrama/admin/filmBanner/never-provided.png',
      thumbnail: '',
    },
  ]);
  await db.collection('shortvideos').insertOne({
    _id: new mongoose.Types.ObjectId('665f00000000000000000102'),
    movieSeries: { _id: new mongoose.Types.ObjectId('665f00000000000000000101'), name: 'Asset Check Series' },
    videoUrl: '/uploads/LumeDrama/admin/episodeImage/s1/ep1.mp4',
    videoImage: '/uploads/LumeDrama/admin/filmBanner/need-banner.jpg',
    subtitleUrls: { en: '/uploads/subtitle/en/ep1.vtt' },
  });

  const before = await mod.verifyAssetUrls(db, { root: destRoot });
  assert.equal(before.ok, false);
  assert.ok(before.missing.includes('/uploads/LumeDrama/admin/filmBanner/need-banner.jpg'));
  assert.ok(before.missing.includes('/uploads/LumeDrama/admin/filmBanner/never-provided.png'));

  const pkg = buildPackage(newPackageDir('db'), [
    { source: 'files/need-banner.jpg', target: '/uploads/LumeDrama/admin/filmBanner/need-banner.jpg', kind: 'banner', content: 'banner' },
    { source: 'files/need-poster.png', target: '/uploads/LumeDrama/admin/filmPoster/need-poster.png', kind: 'poster', content: 'poster' },
    { source: 'files/ep1.mp4', target: '/uploads/LumeDrama/admin/episodeImage/s1/ep1.mp4', kind: 'episodeImage', content: 'mp4' },
    { source: 'files/ep1.vtt', target: '/uploads/subtitle/en/ep1.vtt', kind: 'subtitle', content: 'WEBVTT' },
  ]);
  const imported = await mod.importPackage({ packageDir: pkg.dir, root: destRoot });
  assert.equal(imported.ok, true, imported.errors?.join('; '));

  const after = await mod.verifyAssetUrls(db, { root: destRoot });
  assert.equal(after.ok, false, '仍有未提供的引用时不应判定通过');
  assert.deepEqual(after.missing, ['/uploads/LumeDrama/admin/filmBanner/never-provided.png']);
});

// ---- package.json 入口 ----

test('package.json 提供 import-assets 命令', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(API_DIR, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['import-assets'], /import-assets\.js/);
});

// ---- CLI 退出码 ----

test('CLI：合法包退出 0，坏哈希包退出非零', () => {
  const destRoot = path.join(tmpRoot, 'root-cli');
  fs.mkdirSync(destRoot, { recursive: true });

  const good = buildPackage(newPackageDir('cli-good'), VALID_FILES);
  const runGood = spawnSync(process.execPath, [SCRIPT, good.dir, '--root', destRoot, '--no-db-check'], { encoding: 'utf8' });
  assert.equal(runGood.status, 0, runGood.stdout + runGood.stderr);
  assert.match(runGood.stdout, /copied/);

  const bad = buildPackage(newPackageDir('cli-bad'), [{ ...VALID_FILES[0], sha256: 'f'.repeat(64) }]);
  const runBad = spawnSync(process.execPath, [SCRIPT, bad.dir, '--root', destRoot, '--no-db-check'], { encoding: 'utf8' });
  assert.notEqual(runBad.status, 0, '坏哈希包必须退出非零');
  assert.match(runBad.stdout + runBad.stderr, /SHA-256|sha256|哈希/);
});
