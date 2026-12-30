'use strict';

/**
 * L102 分档按版本发布与播放凭证查找修复（独立工程部分）。
 *
 * 隔离环境：库 lumedrama_test_l102_publication__<token>（守卫仅回环 + lumedrama*），
 * API 127.0.0.1:18162；真实 FFmpeg/FFprobe 生成合成媒体，本机缺二进制时真实转码
 * 用例跳过并记录原因。覆盖：版本化发布指针、待处理/失败期间旧档可播、501 条成功
 * 任务下的精确归属查询、迟到写回不覆盖发布、临时产物原子切换与旧版留存回收。
 */

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { startTestApi, stopTestApiAndDropDb } = require('./helpers/selfboot-api');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const { resolveTestMongoUri, connectTestMongoose, dropGuarded } = require('./helpers/test-db');
const localTranscode = require('../services/local-transcode');

const API_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.L102_API_PORT || 18162);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI = resolveTestMongoUri('mongodb://127.0.0.1:27017/lumedrama_test_l102_publication');
const ADMIN_KEY = 'l102-admin-key-0123456789';
const CLIENT_KEY = 'l102-client-key-0123456789';
const JWT_SECRET = 'l102-integration-secret-0123456789';
const MEDIA_CREDENTIAL_SECRET = 'l102-media-secret-0123456789';
const ADMIN_PASSWORD = 'Pub1ication!L102';
const FIXTURE_ID = 'l102-' + crypto.randomUUID();
const FIXTURE_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', FIXTURE_ID);
const FIXTURE_A = path.join(FIXTURE_DIR, 'fixture-a.mp4');
const FIXTURE_B = path.join(FIXTURE_DIR, 'fixture-b.mp4');
const FIXTURE_REL_A = `/uploads/LumeDrama/test/${FIXTURE_ID}/fixture-a.mp4`;
const FIXTURE_REL_B = `/uploads/LumeDrama/test/${FIXTURE_ID}/fixture-b.mp4`;
const fixtureSegments = new Set();

const FFMPEG_BIN = localTranscode.resolveFfmpegBin(process.env);
const FFPROBE_BIN = localTranscode.resolveFfprobeBin(process.env);
const ffmpegAvailable = Boolean(FFMPEG_BIN && FFPROBE_BIN);

let child = null;

async function makeFixture(file, input) {
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  await localTranscode.runCommand(
    FFMPEG_BIN,
    [
      '-hide_banner',
      '-y',
      '-f', 'lavfi', '-i', input,
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file,
    ],
    { timeoutMs: 60_000 }
  );
}

async function adminLogin() {
  const res = await fetch(`${BASE}/api/admin/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', key: ADMIN_KEY },
    body: JSON.stringify({ email: 'l102boss@example.test', password: ADMIN_PASSWORD }),
  });
  const json = await res.json().catch(() => ({}));
  assert.equal(json.status, true, JSON.stringify(json));
  return json.token;
}

function adminHeaders(token) {
  return { 'Content-Type': 'application/json', key: ADMIN_KEY, Authorization: token };
}

async function clientHeaders(user) {
  const { signClientToken } = require(path.join(API_DIR, 'lib', 'session'));
  return { key: CLIENT_KEY, Authorization: `Bearer ${signClientToken(user, { ...process.env, JWT_SECRET }) }` };
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function streamRange(url, headers) {
  const res = await fetch(url, { headers: { ...headers, range: 'bytes=0-1023' } });
  return { status: res.status, body: await res.arrayBuffer() };
}

async function issueToken(pathname, headers) {
  const res = await fetch(`${BASE}/api/client/media/token?path=${encodeURIComponent(pathname)}`, { headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function resolveStreamUrl(tokenJson) {
  const url = tokenJson?.data?.url || '';
  assert.ok(url, '凭证响应必须给出流地址');
  return /^https?:\/\//.test(url) ? url : `${BASE}${url}`;
}

async function publishFixture(videoId, fixtureRel, sourceVersion) {
  assert.match(videoId, /^sv:[a-zA-Z0-9-]+$/);
  fixtureSegments.add(localTranscode.encodeVideoIdSegment(videoId));
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const enq = await worker.enqueueTranscode({ videoId, inputKey: fixtureRel, sourceVersion });
  const run = await worker.runOnce();
  return { enq, run };
}

before(async () => {
  await connectTestMongoose(MONGO_URI);
  await dropGuarded(mongoose.connection);

  const adminCol = mongoose.connection.db.collection('admins');
  await adminCol.deleteMany({ email: 'l102boss@example.test' });
  await adminCol.insertOne({
    name: 'L102 Boss',
    email: 'l102boss@example.test',
    password: bcrypt.hashSync(ADMIN_PASSWORD, 10),
    isActive: true,
    sessionVersion: 0,
  });

  if (ffmpegAvailable) {
    await makeFixture(FIXTURE_A, 'testsrc=size=640x360:rate=15:duration=4');
    await makeFixture(FIXTURE_B, 'color=c=blue:s=640x360:r=15:d=4');
  }

  child = await startTestApi({
    PORT, MONGO_URI, CLIENT_KEY, ADMIN_KEY, JWT_SECRET, MEDIA_CREDENTIAL_SECRET,
    UPLOAD_MAX_FILE_SIZE: String(20 * 1024 * 1024),
    ...(FFMPEG_BIN ? { FFMPEG_BIN } : {}),
    ...(FFPROBE_BIN ? { FFPROBE_BIN } : {}),
  });
});

after(async () => {
  try {
    await stopTestApiAndDropDb(child, mongoose.connection);
  } finally {
    fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
  }
});

afterEach(async () => {
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));
  await TranscodeJob.deleteMany({});
  await ShortVideo.deleteMany({});
  await MovieSeries.deleteMany({});
  await User.deleteMany({});
  // 测试库与上传目录的生命周期不同，只清理本次夹具独占的视频文件。
  for (const segment of fixtureSegments) {
    for (const sub of ['', localTranscode.STAGING_DIR_NAME, localTranscode.ARCHIVE_DIR_NAME]) {
      fs.rmSync(path.join(localTranscode.TRANSCODE_ROOT, sub, segment), { recursive: true, force: true });
    }
  }
  fixtureSegments.clear();
});

test('L102 版本 A 发布后台账记录发布版本且列表与 Range 流一致', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  const series = await MovieSeries.create({ name: 'L102 发布系列', description: '测试', isActive: true });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    name: 'L102 版本集',
    episodeNumber: 1,
    coin: 0,
    duration: 4,
    isLocked: false,
    videoUrl: FIXTURE_REL_A,
  });
  const user = await User.create({
    name: 'L102 观众',
    email: `l102viewer_${Date.now()}@example.test`,
    password: 'Passw0rd!102',
  });

  const { run } = await publishFixture(`sv:${video._id}`, FIXTURE_REL_A, 'v1');
  assert.equal(run.state, 'succeeded', JSON.stringify(run));

  const job = await TranscodeJob.findOne({ videoId: `sv:${video._id}` }).lean();
  assert.equal(job.status, 'succeeded');
  assert.equal(job.publishedSourceVersion, 'v1', '成功任务必须记录已发布来源版本');
  assert.ok(job.publishedOutputs?.length >= 2, '必须记录当前发布档位');
  assert.deepEqual(
    job.publishedOutputs.map((o) => o.url).sort(),
    job.outputs.map((o) => o.url).sort()
  );

  const headers = await clientHeaders(user);
  const rendRes = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
  const rendJson = await rendRes.json();
  assert.equal(rendRes.status, 200, JSON.stringify(rendJson));
  assert.equal(rendJson.data.sourceVersion, 'v1');
  assert.equal(rendJson.data.publishedSourceVersion, 'v1');
  assert.equal(rendJson.data.renditions.length, job.outputs.length);

  for (const rendition of rendJson.data.renditions) {
    const token = await issueToken(rendition.url, headers);
    assert.equal(token.status, 200, `${rendition.name}: ${JSON.stringify(token.json)}`);
    const stream = await streamRange(await resolveStreamUrl(token.json), headers);
    assert.equal(stream.status, 206, `${rendition.name} 必须支持 Range 读取`);
    assert.ok(stream.body.byteLength > 0);
  }
  assert.ok(worker.pickRendition(run.outputs, 500), '低带宽应选到最低档');
});

test('L102 换源待处理/失败期间旧发布档仍可播且产物文件不被删改', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  const series = await MovieSeries.create({ name: 'L102 换源系列', description: '测试', isActive: true });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    name: 'L102 换源集',
    episodeNumber: 2,
    coin: 0,
    duration: 4,
    isLocked: false,
    videoUrl: FIXTURE_REL_A,
  });
  const user = await User.create({
    name: 'L102 换源观众',
    email: `l102rotate_${Date.now()}@example.test`,
    password: 'Passw0rd!102',
  });

  const first = await publishFixture(`sv:${video._id}`, FIXTURE_REL_A, 'v1');
  assert.equal(first.run.state, 'succeeded', JSON.stringify(first.run));
  const publishedUrls = first.run.outputs.map((o) => o.url);
  const publishedHashes = new Map(
    publishedUrls.map((url) => {
      const file = localTranscode.resolveTranscodedFile(`sv:${video._id}`, path.basename(url));
      return [url, sha256(file)];
    })
  );

  // 换源为不存在的输入：重排为 pending，多轮失败后收敛为 failed
  const second = await worker.enqueueTranscode({
    videoId: `sv:${video._id}`,
    inputKey: `/uploads/LumeDrama/test/${FIXTURE_ID}/missing-source.mp4`,
    sourceVersion: 'v2-missing',
  });
  assert.equal(second.reason, 'source-changed');
  const headers = await clientHeaders(user);

  const rendDuringPending = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
  const rendPendingJson = await rendDuringPending.json();
  assert.equal(rendDuringPending.status, 200, JSON.stringify(rendPendingJson));
  assert.deepEqual(
    rendPendingJson.data.renditions.map((o) => o.url).sort(),
    [...publishedUrls].sort(),
    '换源待处理期间必须继续下发旧发布档'
  );
  assert.equal(rendPendingJson.data.publishedSourceVersion, 'v1');

  for (const url of publishedUrls) {
    const token = await issueToken(url, headers);
    assert.equal(token.status, 200, `待处理期间旧档必须可换凭证: ${url}`);
    const stream = await streamRange(await resolveStreamUrl(token.json), headers);
    assert.equal(stream.status, 206, `待处理期间旧档必须可 Range 读取: ${url}`);
    assert.equal(
      sha256(localTranscode.resolveTranscodedFile(`sv:${video._id}`, path.basename(url))),
      publishedHashes.get(url),
      '处理中不得改动已发布产物'
    );
  }

  let last = null;
  for (let i = 0; i < 3; i += 1) {
    last = await worker.runOnce();
    assert.ok(['retrying', 'failed'].includes(last.state), JSON.stringify(last));
  }
  const job = await TranscodeJob.findOne({ videoId: `sv:${video._id}` }).lean();
  assert.equal(job.status, 'failed');

  const rendFailed = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
  const rendFailedJson = await rendFailed.json();
  assert.equal(rendFailed.status, 200, JSON.stringify(rendFailedJson));
  assert.deepEqual(
    rendFailedJson.data.renditions.map((o) => o.url).sort(),
    [...publishedUrls].sort(),
    '失败后仍必须继续下发最后一个已发布版本'
  );
  const token = await issueToken(publishedUrls[0], headers);
  assert.equal(token.status, 200, '失败后旧档凭证不得失效');
});

test('L102 501 条成功任务下目标剧集仍精确签发并返回 206', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  // 先铺 501 条无关成功任务，目标最后写入，击穿按状态扫描的 limit 窗口
  const seeds = [];
  for (let i = 0; i < 501; i += 1) {
    seeds.push({
      videoId: `media:seed-${i}-${Date.now()}`,
      inputKey: `/uploads/seeds/${i}.mp4`,
      sourceVersion: `s${i}`,
      status: 'succeeded',
      outputs: [{ name: '240p', height: 240, url: `https://cdn.example/seeds/${i}/240p.m3u8`, bitrateKbps: 400 }],
      publishedOutputs: [{ name: '240p', height: 240, url: `https://cdn.example/seeds/${i}/240p.m3u8`, bitrateKbps: 400 }],
      publishedSourceVersion: `s${i}`,
    });
  }
  await TranscodeJob.insertMany(seeds);

  const series = await MovieSeries.create({ name: 'L102 大量任务系列', description: '测试', isActive: true });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    name: 'L102 目标集',
    episodeNumber: 3,
    coin: 0,
    duration: 4,
    isLocked: false,
    videoUrl: FIXTURE_REL_A,
  });
  const user = await User.create({
    name: 'L102 大量任务观众',
    email: `l102many_${Date.now()}@example.test`,
    password: 'Passw0rd!102',
  });

  const { run } = await publishFixture(`sv:${video._id}`, FIXTURE_REL_A, 'v1');
  assert.equal(run.state, 'succeeded', JSON.stringify(run));

  const headers = await clientHeaders(user);
  const rendRes = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
  const rendJson = await rendRes.json();
  assert.equal(rendRes.status, 200, JSON.stringify(rendJson));
  assert.equal(rendJson.data.renditions.length, run.outputs.length, '目标档位必须完整下发');

  for (const rendition of rendJson.data.renditions) {
    const token = await issueToken(rendition.url, headers);
    assert.equal(token.status, 200, `${rendition.name}: ${JSON.stringify(token.json)}`);
    const stream = await streamRange(await resolveStreamUrl(token.json), headers);
    assert.equal(stream.status, 206, `${rendition.name} 必须支持 Range 读取`);
  }
});

for (const interrupt of ['上传档位', '写版本清单']) {
  test(`L102 云端${interrupt}期间换源，旧任务不得推进 current 指针`, async (t) => {
    if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
    const worker = require('../workers/transcode');
    const TranscodeJob = require('../models/TranscodeJob');
    const { releaseManifestKey } = require('../services/object-storage');
    const videoId = 'sv:' + crypto.randomUUID();
    fixtureSegments.add(localTranscode.encodeVideoIdSegment(videoId));
    await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_A, sourceVersion: 'v1' });
    const next = () => worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_B, sourceVersion: 'v2' });
    const writes = [];
    const result = await worker.runOnce({
      adapter: {
        async uploadFile({ key }) {
          if (interrupt === '上传档位' && key.endsWith('/240p.mp4')) await next();
          return { key };
        },
        publicUrl: (key) => 'https://storage.example.test/' + key,
        async putObject({ key }) {
          writes.push(key);
          if (interrupt === '写版本清单' && writes.length === 1) await next();
        },
      },
    });
    assert.equal(result.state, 'lost-lease', JSON.stringify(result));
    assert.deepEqual(writes, interrupt === '上传档位' ? [] : [releaseManifestKey(videoId, 'v1')]);
    const job = await TranscodeJob.findOne({ videoId }).lean();
    assert.equal(job.status, 'pending');
    assert.equal(job.sourceVersion, 'v2');
    assert.equal(job.publishedOutputs.length, 0);
  });
}

for (const failure of ['换源清空租约', '归档时换源', '归档失败', '缺失暂存档', '第二档改名失败']) {
  test(`L102 ${failure}后仍可读取全部旧版字节`, async (t) => {
    if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
    const worker = require('../workers/transcode');
    const TranscodeJob = require('../models/TranscodeJob');
    const videoId = 'sv:' + crypto.randomUUID();
    const first = await publishFixture(videoId, FIXTURE_REL_A, 'v1');
    assert.equal(first.run.state, 'succeeded');
    const files = first.run.outputs.map((o) => localTranscode.resolveTranscodedFile(videoId, path.basename(o.url)));
    const before = files.map(sha256);
    await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_B, sourceVersion: 'v2' });
    const result = await worker.runOnce({
      transcodeFn: async (args) => {
        const outputs = await worker.defaultTranscode(args);
        const stage = localTranscode.stagingDirFor(videoId, args.stageKey);
        if (failure === '换源清空租约') {
          await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_A, sourceVersion: 'v3' });
        } else if (failure === '归档时换源' || failure === '归档失败') {
          const copy = fs.promises.copyFile;
          t.mock.method(fs.promises, 'copyFile', async (from, ...args) => {
            if (from === files[1]) {
              if (failure === '归档失败') throw new Error('injected archive failure');
              await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_A, sourceVersion: 'v3' });
            }
            return copy(from, ...args);
          });
        } else if (failure === '缺失暂存档') {
          fs.unlinkSync(path.join(stage, '480p.mp4'));
        } else {
          const rename = fs.promises.rename;
          t.mock.method(fs.promises, 'rename', async (from, to) => {
            if (from === path.join(stage, '480p.mp4')) throw new Error('injected rename failure');
            return rename(from, to);
          });
        }
        return outputs;
      },
    });
    const requeued = failure.includes('换源');
    assert.equal(result.state, requeued ? 'lost-lease' : 'retrying', JSON.stringify(result));
    const job = await TranscodeJob.findOne({ videoId }).lean();
    assert.equal(job.publishedSourceVersion, 'v1');
    assert.equal(job.sourceVersion, requeued ? 'v3' : 'v2');
    assert.deepEqual(files.map(sha256), before);
    const archive = localTranscode.archiveDirFor(videoId);
    assert.deepEqual(fs.existsSync(archive) ? fs.readdirSync(archive) : [], [], '失败发布不应残留半份归档');
  });
}

test('L102 租约失效的迟到产物不得覆盖当前发布档', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `sv:l102-stale-${Date.now()}`;
  const first = await publishFixture(videoId, FIXTURE_REL_A, 'v1');
  assert.equal(first.run.state, 'succeeded', JSON.stringify(first.run));
  const publishedHashes = new Map(
    first.run.outputs.map((o) => {
      const file = localTranscode.resolveTranscodedFile(videoId, path.basename(o.url));
      return [o.url, sha256(file)];
    })
  );

  await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_B, sourceVersion: 'v2' });

  const result = await worker.runOnce({
    adapter: { local: true, downloadTo: async () => {}, uploadFrom: async () => {} },
    ffmpegBin: FFMPEG_BIN,
    ffprobeBin: FFPROBE_BIN,
    autoRenew: false,
    transcodeFn: async ({ job, renditions }) => {
      // 处理期间任务被他人接管：模拟旧 worker 失去租约
      await TranscodeJob.updateOne(
        { _id: job._id },
        { $set: { leaseOwner: 'intruder-worker', leaseExpiresAt: new Date(Date.now() - 1000) } }
      );
      return renditions.map((r) => ({
        name: r.name,
        height: r.height,
        url: `/uploads/transcoded/${encodeURIComponent(job.videoId)}/${r.name}.mp4`,
        bitrateKbps: r.videoBitrateKbps,
      }));
    },
  });
  assert.equal(result.state, 'lost-lease', JSON.stringify(result));

  const job = await TranscodeJob.findOne({ videoId }).lean();
  assert.equal(job.leaseOwner, 'intruder-worker', '迟到 worker 不得篡改接管方租约');
  assert.deepEqual(job.outputs ?? [], [], '迟到产物不得写回任务');
  assert.ok(job.publishedOutputs?.length >= 2, '当前发布档不得被清除');
  for (const [url, hash] of publishedHashes) {
    const file = localTranscode.resolveTranscodedFile(videoId, path.basename(url));
    assert.ok(fs.existsSync(file), '已发布文件不得被删除');
    assert.equal(sha256(file), hash, '已发布文件内容不得被覆盖');
  }
});

test('L102 不同源路径即使版本相同也重新转码，同一路径重复提交保持幂等', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `sv:l102-same-version-${Date.now()}`;
  const first = await publishFixture(videoId, FIXTURE_REL_A, 'same');
  assert.equal(first.run.state, 'succeeded');
  const output = localTranscode.resolveTranscodedFile(videoId, path.basename(first.run.outputs[0].url));
  const original = sha256(output);

  const next = { videoId, inputKey: FIXTURE_REL_B, sourceVersion: 'same' };
  const changed = await worker.enqueueTranscode(next);
  assert.equal(changed.duplicate, false, '不同文件可能具有相同的大小和修改时间');
  assert.equal(changed.job.inputKey, FIXTURE_REL_B);
  assert.equal(changed.job.status, 'pending');
  assert.equal(changed.job.publishedOutputs[0].url, first.run.outputs[0].url);
  assert.equal((await worker.enqueueTranscode(next)).duplicate, true);
  assert.equal((await worker.runOnce()).state, 'succeeded');
  assert.notEqual(sha256(output), original, '新源发布后应当能看到新版画面');
});

test('L102 新版本验证后原子切换：旧版归档留存、临时目录清理、发布版本更新', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));

  const videoId = `sv:l102-switch-${Date.now()}`;
  const first = await publishFixture(videoId, FIXTURE_REL_A, 'v1');
  assert.equal(first.run.state, 'succeeded', JSON.stringify(first.run));
  const fileA = localTranscode.resolveTranscodedFile(videoId, path.basename(first.run.outputs[0].url));
  const hashA = sha256(fileA);

  const second = await worker.enqueueTranscode({ videoId, inputKey: FIXTURE_REL_B, sourceVersion: 'v2' });
  assert.equal(second.reason, 'source-changed');
  const run2 = await worker.runOnce();
  assert.equal(run2.state, 'succeeded', JSON.stringify(run2));

  const fileB = localTranscode.resolveTranscodedFile(videoId, path.basename(run2.outputs[0].url));
  assert.notEqual(sha256(fileB), hashA, '切换后发布文件必须是新版产物');

  const job = await TranscodeJob.findOne({ videoId }).lean();
  assert.equal(job.publishedSourceVersion, 'v2');
  assert.ok(job.previousOutputs.length >= 2, '旧版输出必须留存台账');
  assert.deepEqual(
    job.publishedOutputs.map((o) => o.url).sort(),
    run2.outputs.map((o) => o.url).sort()
  );

  // 暂存目录不得残留；旧版文件归档留存（可追溯、可按保留期回收）
  const stagingRoot = path.dirname(localTranscode.stagingDirFor(videoId, 'check'));
  assert.ok(!fs.existsSync(stagingRoot), '提交后不得残留临时产物目录');
  const archiveRoot = localTranscode.archiveDirFor(videoId);
  assert.ok(fs.existsSync(archiveRoot), '旧版产物必须归档留存');
  const archived = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name.endsWith('.mp4')) archived.push(abs);
    }
  };
  walk(archiveRoot);
  assert.ok(archived.some((file) => sha256(file) === hashA), '归档中必须能找到旧版字节');

  // 保留期到期后只回收当前视频的归档。
  const marker = path.join(path.dirname(archived[0]), '.retain-until');
  const deadline = Date.parse(JSON.parse(fs.readFileSync(marker, 'utf8')).retainUntil);
  assert.equal(await localTranscode.purgeArchivedRenditions({ videoId, now: deadline - 1 }), 0);
  assert.ok(fs.existsSync(archived[0]));
  const purged = await localTranscode.purgeArchivedRenditions({ videoId, now: deadline });
  assert.ok(purged >= 1, '到期归档必须被回收');
  assert.ok(!fs.existsSync(archiveRoot), '回收后归档目录必须清空');
});

test('L102 凭证与播放政策边界：无效凭证拒绝、撤下即时生效', async (t) => {
  if (!ffmpegAvailable) return t.skip('本机无可用 ffmpeg/ffprobe');
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  const series = await MovieSeries.create({ name: 'L102 边界系列', description: '测试', isActive: true });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    name: 'L102 边界集',
    episodeNumber: 4,
    coin: 0,
    duration: 4,
    isLocked: false,
    videoUrl: FIXTURE_REL_A,
  });
  const user = await User.create({
    name: 'L102 边界观众',
    email: `l102edge_${Date.now()}@example.test`,
    password: 'Passw0rd!102',
  });
  const headers = await clientHeaders(user);

  const { run } = await publishFixture(`sv:${video._id}`, FIXTURE_REL_A, 'v1');
  assert.equal(run.state, 'succeeded', JSON.stringify(run));

  // 伪造/过期凭证一律 401
  const forged = await fetch(
    `${BASE}/api/client/media/stream?token=not-a-real-token&path=${encodeURIComponent(run.outputs[0].url)}`
  );
  assert.equal(forged.status, 401);

  // 撤下即时生效：列表与既有凭证流均拒绝
  await MovieSeries.findByIdAndUpdate(series._id, { takedownStatus: 'takedown' });
  const rend = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
  assert.equal(rend.status, 403, '撤下后不得继续下发档位');
  const token = await issueToken(run.outputs[0].url, headers);
  assert.equal(token.status, 403, '撤下后不得签发新凭证');
});
