'use strict';

/**
 * L86 真实播放器回放验证（一次性复跑脚本，证据留存）。
 *
 * 流程：隔离库启动 API -> 合成 H.264 fixture -> 本地 worker 真实转两档 ->
 * 客户端 renditions/token/stream 换取真实播放地址 -> Playwright Chromium
 * 加载 <video> 并确认进入可播放状态（readyState>=2 且 currentTime 前进）。
 *
 * 用法（仓库根执行）：
 *   node docs/plans/2026-12-09-short-drama-loop/evidence/l86-playback-check.cjs
 *
 * 退出码：0 播放验证通过；1 任一环节失败（输出含原因）。
 * 环境要求：本机 ffmpeg/ffprobe（FFMPEG_BIN/FFPROBE_BIN 或 PATH）、
 * Playwright Chromium（PLAYWRIGHT_BROWSERS_PATH 指向已安装浏览器）。
 * 隔离边界：仅 127.0.0.1 与 lumedrama_test_l86_playback 库，合成主体。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const API_DIR = path.join(ROOT, 'api');
const PORT = Number(process.env.L86_PLAYBACK_PORT || 18162);
const BASE = `http://127.0.0.1:${PORT}`;
const MONGO_URI =
  process.env.L86_PLAYBACK_MONGO_URI ||
  'mongodb://127.0.0.1:27017/lumedrama_test_l86_playback';
const ADMIN_KEY = 'l86-playback-admin-key';
const CLIENT_KEY = 'l86-playback-client-key';
const JWT_SECRET = 'l86-playback-secret-0123456789';
const MEDIA_CREDENTIAL_SECRET = 'l86-playback-media-secret';
const FIXTURE_REL = '/uploads/LumeDrama/test/l86playback/fixture.mp4';
const FIXTURE_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l86playback');

function log(message) {
  process.stdout.write(`${message}\n`);
}

async function main() {
  const mongoose = require(path.join(API_DIR, 'node_modules', 'mongoose'));
  const localTranscode = require(path.join(API_DIR, 'services', 'local-transcode'));
  const ffmpegBin = localTranscode.resolveFfmpegBin(process.env);
  const ffprobeBin = localTranscode.resolveFfprobeBin(process.env);
  if (!ffmpegBin || !ffprobeBin) throw new Error('缺少可用 ffmpeg/ffprobe');
  // worker.runOnce 读取 process.env 判定本地通道，这里显式注入已解析的二进制
  process.env.FFMPEG_BIN = ffmpegBin;
  process.env.FFPROBE_BIN = ffprobeBin;
  log(`[env] ffmpeg=${ffmpegBin}`);
  log(`[env] ffprobe=${ffprobeBin}`);

  const { connectDB, disconnectDB } = require(path.join(API_DIR, 'config', 'db'));
  await connectDB(MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  log(`[db] 已重置隔离库 ${MONGO_URI}`);

  // fixture：真实 H.264 4s 素材
  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  await localTranscode.runCommand(
    ffmpegBin,
    [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      path.join(FIXTURE_DIR, 'fixture.mp4'),
    ],
    { timeoutMs: 60_000 }
  );

  const bcrypt = require(path.join(API_DIR, 'node_modules', 'bcryptjs'));
  await mongoose.connection.db.collection('admins').insertOne({
    name: 'L86 Playback Boss',
    email: 'l86playback@example.test',
    password: bcrypt.hashSync('PlayBack!86', 10),
    isActive: true,
    sessionVersion: 0,
  });

  const server = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET,
      OPS_TOKEN: 'l86-playback-ops',
      FFMPEG_BIN: ffmpegBin,
      FFPROBE_BIN: ffprobeBin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error('API 未在 30s 内就绪');
    await new Promise((r) => setTimeout(r, 250));
  }

  try {
    const worker = require(path.join(API_DIR, 'workers', 'transcode'));
    const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
    const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
    const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
    const User = require(path.join(API_DIR, 'models', 'User'));

    const series = await MovieSeries.create({ name: 'L86 回放系列', description: '回放验证', isActive: true });
    const video = await ShortVideo.create({
      movieSeriesId: series._id,
      movieSeries: { _id: series._id, name: series.name },
      episodeNumber: 1,
      coin: 0,
      duration: 4,
      isLocked: false,
      videoUrl: FIXTURE_REL,
    });
    const user = await User.create({
      name: 'L86 回放观众',
      email: 'l86playback-viewer@example.test',
      password: 'Passw0rd!86',
    });

    const enq = await worker.enqueueTranscode({
      videoId: `sv:${video._id}`,
      inputKey: FIXTURE_REL,
      sourceVersion: FIXTURE_REL,
    });
    const run = await worker.runOnce();
    if (run.state !== 'succeeded') throw new Error(`转码未完成: ${JSON.stringify(run)}`);
    const job = await TranscodeJob.findById(enq.job._id).lean();
    log(`[worker] succeeded outputs=${job.outputs.length}`);

    const { signClientToken } = require(path.join(API_DIR, 'lib', 'session'));
    const headers = {
      key: CLIENT_KEY,
      Authorization: `Bearer ${signClientToken(user, { ...process.env, JWT_SECRET })}`,
    };
    const rendRes = await fetch(`${BASE}/api/client/media/renditions?videoId=${video._id}`, { headers });
    const rendJson = await rendRes.json();
    if (!rendRes.ok || !Array.isArray(rendJson?.data?.renditions)) {
      throw new Error(`renditions 获取失败: ${JSON.stringify(rendJson)}`);
    }
    const target = rendJson.data.renditions.find((item) => item.height <= 240) ||
      rendJson.data.renditions[0];
    log(`[media] 选定档位 ${target.name} ${target.url}`);

    const tokenRes = await fetch(
      `${BASE}/api/client/media/token?path=${encodeURIComponent(target.url)}`,
      { headers }
    );
    const tokenJson = await tokenRes.json();
    if (!tokenRes.ok || !tokenJson?.data?.url) throw new Error(`token 获取失败: ${JSON.stringify(tokenJson)}`);
    const streamUrl = `${BASE}${tokenJson.data.url}`;
    log(`[media] stream=${streamUrl.slice(0, 120)}...`);

    const playwright = require('D:/dev-tools/npm-global/node_modules/playwright');
    const browser = await playwright.chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    // 不设 crossorigin：本地验证只关心真实解码播放；跨域媒体 CORS 由站点部署层治理
    await page.setContent(
      `<video id="v" controls autoplay muted playsinline
        style="width:640px;height:360px"></video>`
    );
    await page.evaluate((src) => {
      document.getElementById('v').src = src;
    }, streamUrl);

    let playback = null;
    const playDeadline = Date.now() + 20_000;
    for (;;) {
      playback = await page.evaluate(() => {
        const v = document.getElementById('v');
        return {
          readyState: v.readyState,
          currentTime: v.currentTime,
          paused: v.paused,
          error: v.error ? { code: v.error.code, message: v.error.message } : null,
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
        };
      });
      if (playback.readyState >= 2 && playback.currentTime > 0 && !playback.error) break;
      if (Date.now() > playDeadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await browser.close();

    log(`[browser] playback=${JSON.stringify(playback)}`);
    if (pageErrors.length) log(`[browser] pageErrors=${JSON.stringify(pageErrors)}`);
    if (!playback || playback.error) throw new Error(`浏览器解码错误: ${JSON.stringify(playback)}`);
    if (!(playback.readyState >= 2)) throw new Error(`视频未就绪: ${JSON.stringify(playback)}`);
    if (!(playback.currentTime > 0)) throw new Error(`播放未推进: ${JSON.stringify(playback)}`);
    if (!(playback.videoWidth > 0 && playback.videoHeight > 0)) {
      throw new Error(`无视频轨道尺寸: ${JSON.stringify(playback)}`);
    }
    log('[ok] 真实 Chromium 已加载并推进 L86 本地分档流');
  } finally {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await Promise.race([
        new Promise((r) => server.once('exit', r)),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
    await disconnectDB();
    fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
    log('[cleanup] 已停止 API 并删除合成素材');
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    log(`[fail] ${err && err.stack ? err.stack : String(err)}`);
    process.exit(1);
  });
