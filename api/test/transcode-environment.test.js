'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const TranscodeJob = require('../models/TranscodeJob');
const fs = require('node:fs');
const path = require('node:path');
const local = require('../services/local-transcode');
const { environmentStatus, runOnce, defaultTranscode } = require('../workers/transcode');

// 只探测文件是否存在，不执行转码程序或访问存储。
const binaries = { FFMPEG_BIN: process.execPath, FFPROBE_BIN: process.execPath };
const cloud = {
  ...binaries,
  OBJECT_STORAGE_BUCKET: 'test-bucket',
  OBJECT_STORAGE_S3_APPROVED: 'true',
  OBJECT_STORAGE_ACCESS_KEY: 'test-access',
  OBJECT_STORAGE_SECRET_KEY: 'test-secret',
  OBJECT_STORAGE_R2_ACCOUNT_ID: 'test-account',
  OBJECT_STORAGE_SPACES_APPROVED: 'true',
  DO_SPACES_KEY: 'test-spaces',
  DO_SPACES_SECRET: 'test-spaces-secret',
};

test('云转码按对象 key 下载源文件，下载中断后清除临时文件', async () => {
  const inputKey = 'originals/series/episode-1.mp4';
  let partial;
  const adapter = {
    async downloadTo({ key, destination }) {
      assert.equal(key, inputKey);
      partial = destination;
      fs.writeFileSync(destination, 'partial');
      throw new Error('download interrupted');
    },
  };
  try {
    await assert.rejects(defaultTranscode({ job: { inputKey }, adapter }), /download interrupted/);
    assert.ok(partial);
    assert.equal(fs.existsSync(partial), false);
  } finally {
    if (partial) fs.rmSync(partial, { force: true });
  }
});

test('云转码中断和成功均不覆盖在播本地档，上传后清理暂存文件', async (t) => {
  const ffmpegBin = local.resolveFfmpegBin(process.env);
  const ffprobeBin = local.resolveFfprobeBin(process.env);
  if (!ffmpegBin || !ffprobeBin) return t.skip('本机无可用 ffmpeg/ffprobe');
  fs.mkdirSync(local.TRANSCODE_ROOT, { recursive: true });
  const published = fs.mkdtempSync(path.join(local.TRANSCODE_ROOT, 'cloud-test-'));
  const videoId = path.basename(published);
  const stageParent = path.dirname(local.stagingDirFor(videoId, 'check'));
  t.after(() => {
    fs.rmSync(published, { recursive: true, force: true });
    if (fs.existsSync(stageParent)) fs.rmdirSync(stageParent);
  });
  const old = path.join(published, '240p.mp4');
  fs.writeFileSync(old, 'previous-version');
  const job = { videoId, sourceVersion: 'v2', inputKey: 'originals/fixture.mp4' };
  for (const fail of [true, false]) {
    let source;
    const uploads = [];
    const adapter = {
      async downloadTo({ destination }) {
        source = destination;
        await local.runCommand(ffmpegBin, [
          '-hide_banner', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=8:d=0.5',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mp4', destination,
        ]);
      },
      async uploadFile({ key, filePath }) {
        assert.ok(fs.statSync(filePath).size > 0);
        uploads.push(filePath);
        if (fail) throw new Error('upload interrupted');
        return { key };
      },
      async putObject() { assert.equal(fail, false, '上传失败不应发布清单'); },
      publicUrl: (key) => 'https://storage.example.test/' + key,
    };
    const run = defaultTranscode({ job, adapter, ffmpegBin, ffprobeBin });
    if (fail) await assert.rejects(run, /upload interrupted/);
    else assert.deepEqual((await run).map((row) => row.height), [240, 480, 720]);
    assert.equal(fs.readFileSync(old, 'utf8'), 'previous-version');
    assert.deepEqual(fs.readdirSync(published), ['240p.mp4']);
    assert.equal(fs.existsSync(source), false);
    assert.equal(uploads.length, fail ? 1 : 3);
    for (const file of uploads) assert.equal(fs.existsSync(file), false);
  }
});

test('归档回收只处理指定视频到期的版本，保留其他视频及无法判断期限的文件', async (t) => {
  const root = path.join(local.TRANSCODE_ROOT, local.ARCHIVE_DIR_NAME);
  fs.mkdirSync(root, { recursive: true });
  function fixture() {
    const dir = fs.mkdtempSync(path.join(root, 'archive-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }
  function stamp(dir, name, marker) {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, '.retain-until'), JSON.stringify(marker));
    return folder;
  }
  const target = fixture();
  const now = Date.now();
  const expired = stamp(target, 'expired', new Date(now).toISOString());
  const future = stamp(target, 'future', { archivedAt: new Date(now), retainUntil: new Date(now + 60000) });
  const unknown = stamp(target, 'unknown', {});
  const unrelated = stamp(fixture(), 'other', new Date(now).toISOString());
  assert.equal(await local.purgeArchivedRenditions({ videoId: path.basename(target), now }), 1);
  assert.equal(fs.existsSync(expired), false);
  for (const folder of [future, unknown, unrelated]) assert.equal(fs.existsSync(folder), true);
});

test('云转码保留受管上传路径，缺少本地源或输入无效时不得尝试云下载', async () => {
  const adapter = { downloadTo: () => assert.fail('不应下载') };
  const run = (inputKey) => defaultTranscode({ job: { inputKey }, adapter });
  await assert.rejects(run('/uploads/test/l49-missing-source.mp4'), /转码输入不存在/);
  for (const input of ['https://example.test/video.mp4', '/uploads/../outside.mp4', '../outside.mp4']) {
    await assert.rejects(run(input), /云转码输入必须/);
  }
});

for (const [driver, overrides, reason] of [
  ['s33', {}, /不支持的对象存储驱动/],
  ['s3', { OBJECT_STORAGE_S3_APPROVED: 'false' }, /OBJECT_STORAGE_S3_APPROVED/],
  ['r2', { OBJECT_STORAGE_SECRET_KEY: '' }, /缺少凭据/],
  ['spaces', { OBJECT_STORAGE_SPACES_APPROVED: '' }, /OBJECT_STORAGE_SPACES_APPROVED/],
  ['spaces', { OBJECT_STORAGE_BUCKET: '' }, /Bucket\/Space/],
]) {
  test(`转码指定 ${driver} 但配置受阻时跳过任务，不降级到本地（${reason.source}）`, async () => {
    const env = { ...cloud, OBJECT_STORAGE_DRIVER: driver, ...overrides };
    const status = environmentStatus(env);
    assert.equal(status.configured, false);
    assert.equal(status.local, false);
    assert.equal(status.driver, driver);
    assert.match(status.blockedReason, reason);
    assert.deepEqual(await runOnce({ env }), { skipped: true, reason: status.blockedReason });
  });
}

test('批准且完整配置的云驱动仍用于转码', () => {
  for (const driver of ['s3', 'r2', 'spaces']) {
    const status = environmentStatus({ ...cloud, OBJECT_STORAGE_DRIVER: driver });
    assert.equal(status.configured, true);
    assert.equal(status.driver, driver);
    assert.equal(status.local, false);
    assert.equal(status.blockedReason, '');
  }
});

test('未指定云驱动或选择本地模式时仍支持本地转码', () => {
  for (const driver of [undefined, '', 'default', 'local']) {
    const status = environmentStatus({ ...binaries, OBJECT_STORAGE_DRIVER: driver });
    assert.equal(status.configured, true);
    assert.equal(status.driver, 'local');
    assert.equal(status.local, true);
  }
});

for (const driver of ['local', 's3', 'r2', 'spaces']) {
  test(`${driver} 缺少 FFprobe 时按探针原因跳过，不回收或认领任务`, async (t) => {
    const env = { ...cloud, OBJECT_STORAGE_DRIVER: driver, FFPROBE_BIN: `${process.execPath}.missing` };
    const status = environmentStatus(env);
    assert.equal(status.configured, false);
    assert.match(status.blockedReason, /FFPROBE_BIN/);
    t.mock.method(TranscodeJob, 'find', () => assert.fail('不应回收过期任务'));
    t.mock.method(TranscodeJob, 'findOne', () => assert.fail('不应认领任务'));
    assert.deepEqual(await runOnce({ env }), { skipped: true, reason: status.blockedReason });
  });
}
