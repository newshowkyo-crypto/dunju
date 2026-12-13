'use strict';

/**
 * L21 收紧媒体上传与存储边界（回归）。
 *
 * 验收：支持有效图片、视频和字幕上传；隔离测试下上传参数无法选择越权目录、
 * 超限文件或错误内容。
 *
 * 覆盖：扩展名白名单 + 实际内容嗅探（magic bytes）、目录/文件名路径边界、
 * 同名不覆盖、单文件大小上限（测试环境用小配额）、单次文件数上限、
 * 公共海报与私人视频的可见性标记、匿名拒绝。
 * 隔离环境：库 lumedrama_l21_upload，端口 18122；上传落在 api/uploads 一次性目录并在用例内清理。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const { resolveTestMongoUri, connectTestMongoose, createTestConnection, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L21_API_PORT || 18122);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l21_upload', 'L21_MONGO_URI');
const ADMIN_KEY = 'l21-admin-key';
const JWT_SECRET = 'l21-jwt-secret';
const UPLOADS_ROOT = path.join(API_DIR, 'uploads');
const ACCOUNT = {
  name: 'L21 Probe',
  email: 'l21-probe@example.test',
  password: 'L21-Passw0rd!',
};

let child = null;
let token = null;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const GIF = Buffer.from('GIF89a', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1')]);
const BMP = Buffer.from([0x42, 0x4d, 0x00, 0x00]);
const MP4 = Buffer.concat([
  Buffer.alloc(4),
  Buffer.from('ftyp', 'latin1'),
  Buffer.from('isom', 'latin1'),
  Buffer.alloc(8),
]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00]);
const TS = Buffer.from([0x47, 0x40, 0x00, 0x00]);
const M3U8 = Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n', 'utf8');
const VTT = Buffer.from('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n', 'utf8');
const SRT = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nhi\n', 'utf8');

async function dropDatabase() {
  const conn = await createTestConnection(MONGO_URI);
  try {
    await dropGuarded(conn);
  } finally {
    await conn.close();
  }
}

async function waitForReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no attempt';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`API 未在 ${timeoutMs}ms 内就绪：${last}`);
}

function multipart(fields) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value instanceof Blob) form.append(name, value, value.__filename || 'probe.bin');
    else form.append(name, value);
  }
  return form;
}

function blobOf(buf, filename, type) {
  const b = new Blob([buf], { type });
  b.__filename = filename;
  return b;
}

function upload(form) {
  return fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers: { key: ADMIN_KEY, Authorization: token },
    body: form,
  });
}

function writePathOf(url) {
  const rel = String(url).replace(/^\/uploads\//, '').replace(/\//g, path.sep);
  return path.resolve(UPLOADS_ROOT, rel);
}

before(async () => {
  await dropDatabase();
  await connectTestMongoose(MONGO_URI);
  const Admin = require(path.join(API_DIR, 'models', 'Admin'));
  await Admin.create({ name: ACCOUNT.name, email: ACCOUNT.email, password: ACCOUNT.password });

  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      CLIENT_KEY: 'l21-client-key',
      ADMIN_KEY,
      JWT_SECRET,
      NODE_ENV: 'test',
      // 测试用小配额验证超限分支（生产默认 1GB / 10 个）
      UPLOAD_MAX_FILE_SIZE: '65536',
      UPLOAD_MAX_FILES: '2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[api:err] ${chunk}`));
  await waitForReady();

  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: ACCOUNT.email, password: ACCOUNT.password }),
  });
  const json = await res.json();
  assert.equal(res.status, 200, `后台登录失败：${JSON.stringify(json)}`);
  assert.equal(json.status, true);
  token = json.token;
});

after(async () => {
  if (child && child.exitCode === null && !child.killed) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await mongoose.disconnect();
  await dropDatabase();
});

test('有效图片/视频/字幕均可上传，并区分公共海报与私人视频', async () => {
  const samples = [
    { buf: PNG, name: 'poster.png', type: 'image/png', visibility: 'public' },
    { buf: JPEG, name: 'photo.jpg', type: 'image/jpeg', visibility: 'public' },
    { buf: GIF, name: 'anim.gif', type: 'image/gif', visibility: 'public' },
    { buf: WEBP, name: 'cover.webp', type: 'image/webp', visibility: 'public' },
    { buf: BMP, name: 'legacy.bmp', type: 'image/bmp', visibility: 'public' },
    { buf: MP4, name: 'episode.mp4', type: 'video/mp4', visibility: 'private' },
    { buf: WEBM, name: 'episode.webm', type: 'video/webm', visibility: 'private' },
    { buf: TS, name: 'seg.ts', type: 'video/mp2t', visibility: 'private' },
    { buf: M3U8, name: 'playlist.m3u8', type: 'application/vnd.apple.mpegurl', visibility: 'private' },
    { buf: VTT, name: 'subs.vtt', type: 'text/vtt', visibility: 'public' },
    { buf: SRT, name: 'subs.srt', type: 'application/x-subrip', visibility: 'public' },
  ];
  for (const s of samples) {
    const folder = `LumeDrama/admin/l21-ok-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await upload(multipart({ folderStructure: folder, content: blobOf(s.buf, s.name, s.type) }));
    const json = await res.json();
    assert.equal(res.status, 200, `${s.name} 上传失败：${JSON.stringify(json)}`);
    assert.equal(json.status, true);
    assert.equal(json.data.visibility, s.visibility, `${s.name} 可见性标记`);
    assert.ok(fs.existsSync(writePathOf(json.url)), `${s.name} 应落盘`);
    const rel = json.url.replace(/^\/uploads\//, '');
    fs.rmSync(path.join(UPLOADS_ROOT, rel), { force: true });
    fs.rmSync(path.join(UPLOADS_ROOT, folder), { recursive: true, force: true });
  }
});

test('扩展名白名单仍然生效（.html 直接拒绝）', async () => {
  const folder = `LumeDrama/admin/l21-ext-${Date.now()}`;
  const res = await upload(
    multipart({
      folderStructure: folder,
      content: blobOf(Buffer.from('<html><script>alert(1)</script></html>'), 'evil.html', 'text/html'),
    })
  );
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.match(json.message, /Unsupported file type/);
  const targetDir = path.join(UPLOADS_ROOT, folder);
  assert.deepEqual(fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [], []);
  fs.rmSync(targetDir, { recursive: true, force: true });
});

test('内容与扩展名不符一律拒绝且不落盘（伪图片/伪视频/空文件）', async () => {
  const bad = [
    { buf: Buffer.from('<html><script>alert(1)</script></html>'), name: 'fake.png', type: 'image/png' },
    { buf: Buffer.from('this is not a video'), name: 'fake.mp4', type: 'video/mp4' },
    { buf: Buffer.alloc(0), name: 'empty.png', type: 'image/png' },
  ];
  for (const b of bad) {
    const folder = `LumeDrama/admin/l21-bad-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await upload(multipart({ folderStructure: folder, content: blobOf(b.buf, b.name, b.type) }));
    const json = await res.json();
    assert.equal(res.status, 400, `${b.name} 应被拒绝`);
    assert.equal(json.status, false);
    assert.equal(json.code, 'invalid_content', `${b.name} 错误码`);
    const targetDir = path.join(UPLOADS_ROOT, folder);
    assert.deepEqual(
      fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [],
      [],
      `${b.name} 被拒后不得留下文件`
    );
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

test('路径边界：目录穿越/绝对路径与文件名 .. 均被约束在 uploads 内', async () => {
  const marker = `l21-path-${Date.now()}`;
  const attempts = [
    { folderStructure: `../../${marker}`, keyName: 'a.png' },
    { folderStructure: `LumeDrama/admin/${marker}`, keyName: '../../escape.png' },
    { folderStructure: `C:\\Windows\\${marker}`, keyName: 'win.png' },
  ];
  for (const attempt of attempts) {
    const res = await upload(
      multipart({ folderStructure: attempt.folderStructure, keyName: attempt.keyName, content: blobOf(PNG, attempt.keyName, 'image/png') })
    );
    const json = await res.json();
    assert.equal(res.status, 200, `合法目录应上传成功：${JSON.stringify(json)}`);
    const written = writePathOf(json.url);
    assert.ok(
      written.startsWith(path.resolve(UPLOADS_ROOT) + path.sep),
      `写入必须位于 uploads 内：${written}`
    );
    assert.ok(fs.existsSync(written), `上传文件应存在：${written}`);
    fs.rmSync(written, { force: true });
    // 上传目录整体清理（含归一化后的目录）
    const relFolder = String(json.url).replace(/^\/uploads\//, '').split('/').slice(0, -1).join('/');
    fs.rmSync(path.join(UPLOADS_ROOT, relFolder), { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(path.join(API_DIR, '..', marker)), false, '不得写到仓库根');
  assert.equal(fs.existsSync(path.join('C:\\Windows', marker)), false, '不得写到系统目录');
});

test('同名 keyName 重复上传不覆盖旧文件（生成唯一名）', async () => {
  const folder = `LumeDrama/admin/l21-unique-${Date.now()}`;
  const firstBuf = Buffer.concat([PNG, Buffer.from('first')]);
  const secondBuf = Buffer.concat([PNG, Buffer.from('second')]);

  const r1 = await upload(multipart({ folderStructure: folder, keyName: 'same.png', content: blobOf(firstBuf, 'same.png', 'image/png') }));
  const j1 = await r1.json();
  assert.equal(r1.status, 200);
  const r2 = await upload(multipart({ folderStructure: folder, keyName: 'same.png', content: blobOf(secondBuf, 'same.png', 'image/png') }));
  const j2 = await r2.json();
  assert.equal(r2.status, 200);

  assert.notEqual(j1.url, j2.url, '同名再次上传应生成不同 URL');
  assert.equal(fs.readFileSync(writePathOf(j1.url), 'utf8').includes('first'), true, '首个文件内容应保持');
  assert.equal(fs.readFileSync(writePathOf(j2.url), 'utf8').includes('second'), true);
  fs.rmSync(path.join(UPLOADS_ROOT, folder), { recursive: true, force: true });
});

test('超出单文件上限返回 400 且不落盘（测试配额 64KB）', async () => {
  const folder = `LumeDrama/admin/l21-size-${Date.now()}`;
  const big = Buffer.concat([MP4, Buffer.alloc(70 * 1024, 1)]);
  const res = await upload(multipart({ folderStructure: folder, content: blobOf(big, 'big.mp4', 'video/mp4') }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.code, 'file_too_large');
  const targetDir = path.join(UPLOADS_ROOT, folder);
  assert.deepEqual(fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [], []);
  fs.rmSync(targetDir, { recursive: true, force: true });
});

test('超出单次文件数上限返回 400（测试配额 2 个）', async () => {
  const folder = `LumeDrama/admin/l21-count-${Date.now()}`;
  const form = new FormData();
  form.append('folderStructure', folder);
  form.append('content', blobOf(PNG, 'one.png', 'image/png'), 'one.png');
  form.append('content', blobOf(JPEG, 'two.jpg', 'image/jpeg'), 'two.jpg');
  form.append('content', blobOf(GIF, 'three.gif', 'image/gif'), 'three.gif');
  const res = await upload(form);
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.code, 'too_many_files');
  const targetDir = path.join(UPLOADS_ROOT, folder);
  assert.deepEqual(fs.existsSync(targetDir) ? fs.readdirSync(targetDir) : [], []);
  fs.rmSync(targetDir, { recursive: true, force: true });
});

test('匿名上传被 adminAuth 拒绝（401）', async () => {
  const folder = `LumeDrama/admin/l21-anon-${Date.now()}`;
  const res = await fetch(`${BASE}/api/admin/file/upload-file`, {
    method: 'POST',
    headers: { key: ADMIN_KEY },
    body: multipart({ folderStructure: folder, content: blobOf(PNG, 'anon.png', 'image/png') }),
  });
  assert.equal(res.status, 401);
  const targetDir = path.join(UPLOADS_ROOT, folder);
  assert.equal(fs.existsSync(targetDir), false);
});
