'use strict';

/**
 * L101 媒体可靠入队与缺失任务恢复（独立工程部分）。
 *
 * 隔离环境：库 lumedrama_test_l101_enqueue_recovery（守卫仅回环 + lumedrama*），
 * API 127.0.0.1:18161，仅合成媒体字节；真实对象存储/ffmpeg 属外部输入（L49/L86），
 * 本轮验证入队幂等、失败可见与恢复入口，不伪造真实转码产物。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L101_API_PORT || 18161);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l101_enqueue_recovery');
const OPS_TOKEN = 'l101-ops-token-0123456789';
const ADMIN_KEY = 'l101-admin-key-0123456789';
const JWT_SECRET = 'l101-integration-secret-0123456789';
const PASSWORD = 'L101-Passw0rd!';
const UPLOAD_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l101');

let child = null;

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);
  const adminCol = mongoose.connection.db.collection('admins');
  await adminCol.deleteMany({ email: 'l101boss@example.test' });
  await adminCol.insertOne({
    name: 'L101 Boss',
    email: 'l101boss@example.test',
    password: bcrypt.hashSync(PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  await TranscodeJob.syncIndexes();
  child = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY: 'l101-client-key-0123456789',
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET: 'l101-media-secret-0123456789',
      OPS_TOKEN,
      UPLOAD_MAX_FILE_SIZE: String(5 * 1024 * 1024),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error('API 未在 30s 内就绪');
    await new Promise((r) => setTimeout(r, 250));
  }
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise((r) => child.once('exit', r)),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  await mongoose.disconnect();
});

afterEach(async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  await TranscodeJob.deleteMany({});
  await ShortVideo.deleteMany({});
  await mongoose.connection.db.collection('movieseries').deleteMany({});
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
});

const ftyp = () =>
  Buffer.from([
    0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
  ]);

async function loginHeaders() {
  const login = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l101boss@example.test', password: PASSWORD }),
  });
  const json = await login.json().catch(() => ({}));
  assert.equal(json.status, true, JSON.stringify(json));
  return { key: ADMIN_KEY, Authorization: json.token, 'Content-Type': 'application/json' };
}

async function uploadVideo(headers, filename, purpose = '') {
  const form = new FormData();
  form.append('folderStructure', 'LumeDrama/test/l101');
  if (purpose) form.append('purpose', purpose);
  form.append('content', new Blob([ftyp()], { type: 'video/mp4' }), filename);
  const { 'Content-Type': _drop, ...uploadHeaders } = headers;
  const res = await fetch(`${BASE}/api/admin/file/upload-file`, { method: 'POST', headers: uploadHeaders, body: form });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** 用服务端 schema 校验故障注入模拟「队列暂不可写」：写入一律校验失败。 */
async function setQueueWritesBlocked(blocked) {
  const db = mongoose.connection.db;
  if (blocked) {
    await db.collection('transcodejobs').insertOne({ __probe: 1 });
    await db.collection('transcodejobs').deleteOne({ __probe: 1 });
    await db.command({
      collMod: 'transcodejobs',
      validator: { $expr: { $eq: [1, 0] } },
      validationLevel: 'strict',
    });
  } else {
    await db.command({ collMod: 'transcodejobs', validator: {}, validationLevel: 'off' });
  }
}

async function opsFetch(route, body) {
  const res = await fetch(`${BASE}/api/ops${route}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-ops-token': OPS_TOKEN,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('L101 M4V 上传必须入队并可经 ops 查询', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const headers = await loginHeaders();

  const up = await uploadVideo(headers, `sample-${Date.now()}.m4v`);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.status, true);
  assert.ok(up.body.data?.transcode?.videoId, 'M4V 响应必须带转码任务信息');
  const stored = await TranscodeJob.findOne({ videoId: up.body.data.transcode.videoId }).lean();
  assert.ok(stored, 'M4V 必须实际入队');
  assert.equal(stored.status, 'pending');
  assert.ok(stored.sourceVersion, '入队必须携带来源版本');

  const jobs = await opsFetch('/transcode/jobs?limit=10');
  assert.equal(jobs.status, 200);
  assert.ok(
    jobs.body.data.jobs.some((job) => job.videoId === stored.videoId),
    'ops 必须能查到该任务'
  );
});

test('L101 同版本并发首次入队只生成一条且两路都有明确结果', async () => {
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const inputKey = `/uploads/concurrent-${Date.now()}.mp4`;
  const [a, b] = await Promise.all([
    worker.enqueueTranscode({ videoId: `media:${inputKey}`, inputKey, sourceVersion: 'v1' }),
    worker.enqueueTranscode({ videoId: `media:${inputKey}`, inputKey, sourceVersion: 'v1' }),
  ]);
  assert.equal(a.job.videoId, b.job.videoId);
  assert.equal(await TranscodeJob.countDocuments({ videoId: `media:${inputKey}` }), 1);
  assert.equal(a.duplicate === true || b.duplicate === true, true, '并发一路必须报 duplicate');
});

test('L101 上传后队列不可写：不 500、结果可见、恢复只生成一个任务且不新增孤立文件', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const headers = await loginHeaders();
  await setQueueWritesBlocked(true);
  let up;
  try {
    up = await uploadVideo(headers, `fault-${Date.now()}.mp4`);
  } finally {
    await setQueueWritesBlocked(false);
  }
  assert.equal(up.status, 200, '入队失败不得把已落盘上传变成 500');
  assert.equal(up.body.status, true);
  assert.equal(up.body.data?.transcode?.status, 'failed', JSON.stringify(up.body.data));
  assert.ok(up.body.data?.transcode?.error, '必须给出可诊断的失败原因');
  assert.equal(await TranscodeJob.countDocuments({}), 0);

  const url = up.body.data.url;
  const abs = path.join(API_DIR, 'uploads', url.replace(/^\/uploads\//, ''));
  assert.ok(fs.existsSync(abs), '上传文件必须仍在磁盘上');

  const first = await opsFetch('/transcode/enqueue', { uploadUrl: url });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.videoId, `media:${url}`);
  assert.equal(first.body.data.duplicate, false);

  const second = await opsFetch('/transcode/enqueue', { uploadUrl: url });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.data.duplicate, true, '重复恢复必须幂等');
  assert.equal(await TranscodeJob.countDocuments({ videoId: `media:${url}` }), 1);

  const siblings = fs.readdirSync(path.dirname(abs)).filter((name) => name.includes(path.basename(abs, '.mp4')));
  assert.equal(siblings.length, 1, `恢复不得累积孤立文件：${JSON.stringify(siblings)}`);
});

test('L101 短剧保存后队列不可写：失败可见、恢复入口幂等', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const headers = await loginHeaders();
  const seriesId = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('movieseries').insertOne({
    _id: seriesId,
    name: 'L101 入队恢复系列',
    description: 'L101 测试数据',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  await setQueueWritesBlocked(true);
  let created;
  try {
    const res = await fetch(`${BASE}/api/admin/shortVideo/store`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        movieSeriesId: String(seriesId),
        name: `L101 ep ${Date.now()}`,
        videoUrl: 'https://cdn.example/l101-fault.mp4',
      }),
    });
    created = { status: res.status, body: await res.json().catch(() => ({})) };
  } finally {
    await setQueueWritesBlocked(false);
  }
  assert.equal(created.status, 200, '入队失败不得吞掉短剧保存成功');
  assert.equal(created.body.status, true);
  assert.equal(created.body.data?.transcode?.status, 'failed', JSON.stringify(created.body.data));
  assert.ok(created.body.data?.transcode?.error);
  assert.equal(await TranscodeJob.countDocuments({}), 0);

  const docId = created.body.data._id;
  const url = 'https://cdn.example/l101-fault.mp4';
  const first = await opsFetch('/transcode/enqueue', {
    videoId: `sv:${docId}`,
    inputKey: url,
    sourceVersion: url,
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.duplicate, false);
  const second = await opsFetch('/transcode/enqueue', {
    videoId: `sv:${docId}`,
    inputKey: url,
    sourceVersion: url,
  });
  assert.equal(second.body.data.duplicate, true);
  assert.equal(await TranscodeJob.countDocuments({ videoId: `sv:${docId}` }), 1);
});

test('L101 短剧保存响应带转码结果且换源按最新已保存版本重排', async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const headers = await loginHeaders();
  const seriesId = new mongoose.Types.ObjectId();
  await mongoose.connection.db.collection('movieseries').insertOne({
    _id: seriesId,
    name: 'L101 换源系列',
    description: 'L101 测试数据',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const createRes = await fetch(`${BASE}/api/admin/shortVideo/store`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      movieSeriesId: String(seriesId),
      name: `L101 src ${Date.now()}`,
      videoUrl: 'https://cdn.example/l101-a.mp4',
    }),
  });
  const createJson = await createRes.json();
  assert.equal(createJson.status, true, JSON.stringify(createJson));
  assert.equal(createJson.data?.transcode?.status, 'pending');
  const docId = createJson.data._id;

  const updateRes = await fetch(`${BASE}/api/admin/shortVideo/update/${docId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ videoUrl: 'https://cdn.example/l101-b.mp4' }),
  });
  const updateJson = await updateRes.json();
  assert.equal(updateJson.status, true, JSON.stringify(updateJson));
  assert.equal(updateJson.data?.transcode?.status, 'pending');
  const job = await TranscodeJob.findOne({ videoId: `sv:${docId}` }).lean();
  assert.equal(job.sourceVersion, 'https://cdn.example/l101-b.mp4', '换源必须按最新版本重排');
  assert.equal(job.attempts, 0);

  const sameRes = await fetch(`${BASE}/api/admin/shortVideo/update/${docId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ videoUrl: 'https://cdn.example/l101-b.mp4' }),
  });
  const sameJson = await sameRes.json();
  assert.equal(sameJson.data?.transcode?.duplicate, true, '同版本重复提交必须幂等');
});

test('L101 恢复入口拒绝非法参数与路径穿越', async () => {
  const missing = await opsFetch('/transcode/enqueue', {});
  assert.equal(missing.status, 400);
  const traversal = await opsFetch('/transcode/enqueue', { uploadUrl: '/uploads/../../evil.mp4' });
  assert.equal(traversal.status, 400);
  const external = await opsFetch('/transcode/enqueue', { uploadUrl: 'https://cdn.example/x.mp4' });
  assert.equal(external.status, 400);
});

test('运营列表保留预告片顺序、区分转码失败并允许单次重试，锁集可供管理员预览', async () => {
  const headers = await loginHeaders();
  const MovieSeries = require('../models/MovieSeries');
  const ShortVideo = require('../models/ShortVideo');
  const Job = require('../models/TranscodeJob');
  const series = await MovieSeries.create({ name: '排期与预览 [A]' });
  const upload = await uploadVideo(headers, 'preview-locked.mp4');
  const url = upload.body.data.url;
  const docs = await ShortVideo.insertMany([0, 1, 2, 3].map((episodeNumber) => ({
    movieSeries: { _id: series._id, name: series.name }, episodeNumber,
    isLocked: episodeNumber === 3, videoUrl: episodeNumber === 3 ? url : '',
  })));
  const target = docs[3]._id;
  const job = await Job.create({ videoId: 'sv:' + target, inputKey: url, status: 'failed', attempts: 3, lastError: 'private detail' });
  const call = async (route, method = 'GET') => {
    const response = await fetch(BASE + '/api/admin/shortVideo/' + route, { headers, method });
    return response.json();
  };
  const list = () => call('retrieveMovieSeriesVideoData?movieSeriesId=' + series._id);
  const overview = async () => (await (await fetch(BASE + '/api/admin/dashboard/operations', { headers })).json()).data;
  const unauthed = await fetch(BASE + '/api/admin/dashboard/operations');
  assert.ok([401, 403].includes(unauthed.status));
  const snapshot = await overview();
  assert.deepEqual(Object.keys(snapshot).sort(), ['checkout', 'failed', 'mail', 'reports', 'support', 'titles']);
  assert.ok(snapshot.failed >= 1);
  const Report = require('../models/Report');
  await Report.create({ userId: series._id, type: 'series', reason: 'private detail' });
  await MovieSeries.create({ name: '区域剧', allowedRegions: ['CA'], isActive: true });
  await MovieSeries.create({ name: '定时剧', publishAt: new Date(Date.now() + 86400000) });
  await MovieSeries.create({ name: '公开剧', isActive: true });
  await Job.create({ videoId: 'sv:' + docs[2]._id, inputKey: 'obsolete', status: 'failed' });
  await Job.create({ videoId: 'sv:' + series._id, inputKey: 'deleted', status: 'failed' });
  const updated = await overview();
  assert.equal(updated.reports, snapshot.reports + 1);
  assert.equal(updated.titles, snapshot.titles + 1);
  assert.equal(updated.failed, snapshot.failed);
  const queue = () => call('fetchShortVideos?transcode=failed&search=' + encodeURIComponent(series.name));
  assert.deepEqual((await queue()).data.map((v) => v._id), [String(target)]);
  const before = await list();
  assert.equal(before.data[3].transcode.status, 'failed');
  assert.equal(before.data[3].transcode.lastError, undefined);
  const moved = await call('editShortVideo?movieSeriesId=' + series._id + '&shortVideoId=' + target + '&newEpisodePosition=1', 'PATCH');
  assert.equal(moved.status, true);
  const sorted = await list();
  assert.deepEqual(sorted.data.map((row) => row.episodeNumber), [0, 1, 2, 3]);
  assert.equal(sorted.data[1]._id, String(target));
  const retry = () => call(target + '/retryTranscode', 'POST');
  const retried = await Promise.all([retry(), retry()]);
  assert.equal(retried.filter((r) => r.status && !r.data.duplicate).length, 1);
  const latest = await Job.findById(job._id);
  assert.equal(latest.status, 'pending');
  assert.equal(latest.attempts, 0);
  assert.equal((await overview()).failed, snapshot.failed - 1);
  assert.equal((await queue()).total, 0);
  assert.equal((await list()).data[1].transcode.status, 'pending');
  const preview = await call(target + '/preview', 'POST');
  assert.equal(preview.status, true);
  const media = await fetch(BASE + preview.data.url, { headers: { Range: 'bytes=0-15' } });
  assert.equal(media.status, 206);
  assert.equal((await media.arrayBuffer()).byteLength, 16);
  const guest = await fetch(BASE + '/api/admin/shortVideo/' + target + '/preview', { method: 'POST' });
  assert.equal((await guest.json()).status, false);
});


test('剧集专用上传由保存剧集时入队，避免同一源视频二次转码', async () => {
  const headers = await loginHeaders();
  const Job = require('../models/TranscodeJob');
  const Series = require('../models/MovieSeries');
  const series = await Series.create({ name: '专用上传' });
  const uploaded = await uploadVideo(headers, 'single.mp4', 'episode-source');
  assert.equal(uploaded.body.status, true);
  const url = uploaded.body.data.url;
  assert.equal(await Job.countDocuments({ inputKey: url }), 0);
  const res = await fetch(BASE + '/api/admin/shortVideo/createShortVideo', {
    method: 'POST', headers,
    body: JSON.stringify({ movieSeriesId: series._id, videoUrl: url, episodeNumber: 1 }),
  });
  const created = await res.json();
  assert.equal(created.status, true);
  assert.equal(created.data.transcode.status, 'pending');
  assert.equal(await Job.countDocuments({ inputKey: url }), 1);
  assert.equal((await Job.findOne({ inputKey: url })).videoId, 'sv:' + created.data._id);
});
