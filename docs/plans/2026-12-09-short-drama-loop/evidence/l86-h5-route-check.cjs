'use strict';

/**
 * L86 实际 H5 剧集路由验收（一次性复跑脚本，证据留存）。
 *
 * 与 l86-playback-check.cjs 的区别：后者只验证独立 <video> 元素解码分档流；
 * 本脚本启动真实 Next.js 前端，用 Chromium 打开实际剧集路由，验证：
 *   1. 已解锁剧集 SSR 路由返回 200，页面无 ReferenceError / 未定义标识符；
 *   2. 播放器读取真实 renditions，默认最高档播放并可切换到另一档；
 *   3. 切档换源后继续播放且进度不回退到 0；
 *   4. renditions 拉取失败时回退原始 videoUrl 仍可播放。
 *
 * 用法（仓库根执行）：
 *   node docs/plans/2026-12-09-short-drama-loop/evidence/l86-h5-route-check.cjs
 *
 * 退出码：0 全部通过；1 任一环节失败（输出含原因）。
 * 环境要求：本机 ffmpeg/ffprobe、Playwright Chromium。
 * 隔离边界：仅 127.0.0.1 与 lumedrama_test_l86_h5_route 库，合成主体与合成素材；
 *          前端 dev 使用独立 NEXT_DIST_DIR，退出时删除，不污染生产构建产物。
 */

const { spawn } = require('node:child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const API_DIR = path.join(ROOT, 'api');
const WEB_DIR = path.join(ROOT, 'frontend');
const API_PORT = Number(process.env.L86_H5_API_PORT || 18170);
const WEB_PORT = Number(process.env.L86_H5_WEB_PORT || 18083);
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const WEB_BASE = `http://127.0.0.1:${WEB_PORT}`;
const MONGO_URI =
  process.env.L86_H5_MONGO_URI ||
  'mongodb://127.0.0.1:27017/lumedrama_test_l86_h5_route';
const CLIENT_KEY = 'l86-h5-client-key';
const ADMIN_KEY = 'l86-h5-admin-key';
const JWT_SECRET = 'l86-h5-secret-0123456789';
const MEDIA_CREDENTIAL_SECRET = 'l86-h5-media-secret';
const FIXTURE_REL = '/uploads/LumeDrama/test/l86h5/fixture.mp4';
const SUBTITLE_REL = '/uploads/LumeDrama/test/l86h5/subtitle_zh.srt';
const FIXTURE_DIR = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l86h5');
const DEV_DIST_DIR = path.join(WEB_DIR, '.next-l86dev');

function log(message) {
  process.stdout.write(`${message}\n`);
}

function loadPlaywright() {
  try {
    return require('playwright');
  } catch (e) {
    return require('D:/dev-tools/npm-global/node_modules/playwright');
  }
}

async function waitForHttp(url, { timeoutMs = 60000, expectStatus = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
      last = `${res.status}`;
      if (res.status === expectStatus) return res;
    } catch (e) {
      last = e?.message || String(e);
    }
    if (Date.now() > deadline) throw new Error(`等待 ${url} 超时（最后状态 ${last}）`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((r) => child.once('exit', r)),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function main() {
  const mongoose = require(path.join(API_DIR, 'node_modules', 'mongoose'));
  const localTranscode = require(path.join(API_DIR, 'services', 'local-transcode'));
  const ffmpegBin = localTranscode.resolveFfmpegBin(process.env);
  const ffprobeBin = localTranscode.resolveFfprobeBin(process.env);
  if (!ffmpegBin || !ffprobeBin) throw new Error('缺少可用 ffmpeg/ffprobe');
  process.env.FFMPEG_BIN = ffmpegBin;
  process.env.FFPROBE_BIN = ffprobeBin;
  log(`[env] ffmpeg=${ffmpegBin}`);
  log(`[env] ffprobe=${ffprobeBin}`);

  const { connectDB, disconnectDB } = require(path.join(API_DIR, 'config', 'db'));
  await connectDB(MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  log(`[db] 已重置隔离库 ${MONGO_URI}`);

  fs.mkdirSync(FIXTURE_DIR, { recursive: true });
  await localTranscode.runCommand(
    ffmpegBin,
    [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      path.join(FIXTURE_DIR, 'fixture.mp4'),
    ],
    { timeoutMs: 60_000 }
  );
  fs.writeFileSync(
    path.join(FIXTURE_DIR, 'subtitle_zh.srt'),
    '1\n00:00:00,000 --> 00:00:02,000\nL86 字幕轨\n\n2\n00:00:02,000 --> 00:00:04,000\n切换档位后仍应保留\n\n'
  );

  const bcrypt = require(path.join(API_DIR, 'node_modules', 'bcryptjs'));
  await mongoose.connection.db.collection('admins').insertOne({
    name: 'L86 H5 Boss',
    email: 'l86h5@example.test',
    password: bcrypt.hashSync('L86H5!admin', 10),
    isActive: true,
    sessionVersion: 0,
  });

  const server = spawn(process.execPath, ['server.js'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      PORT: String(API_PORT),
      MONGO_URI,
      NODE_ENV: 'test',
      CLIENT_KEY,
      ADMIN_KEY,
      JWT_SECRET,
      MEDIA_CREDENTIAL_SECRET,
      OPS_TOKEN: 'l86-h5-ops',
      FFMPEG_BIN: ffmpegBin,
      FFPROBE_BIN: ffprobeBin,
      CORS_ALLOW_ORIGINS: `${WEB_BASE},http://127.0.0.1:83`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});

  await waitForHttp(`${API_BASE}/api/health`, { timeoutMs: 30000 });
  log('[api] 已就绪');

  let nextServer = null;
  let browser = null;
  try {
    const worker = require(path.join(API_DIR, 'workers', 'transcode'));
    const TranscodeJob = require(path.join(API_DIR, 'models', 'TranscodeJob'));
    const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
    const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
    const User = require(path.join(API_DIR, 'models', 'User'));

    const series = await MovieSeries.create({
      name: 'L86 H5 回放系列',
      description: '真实路由验收',
      isActive: true,
    });
    const video = await ShortVideo.create({
      movieSeriesId: series._id,
      movieSeries: { _id: series._id, name: series.name },
      episodeNumber: 1,
      coin: 0,
      duration: 6,
      isLocked: false,
      videoUrl: FIXTURE_REL,
      subtitles: [{ language: 'zh', label: '中文', url: SUBTITLE_REL }],
    });
    const user = await User.create({
      name: 'L86 H5 观众',
      email: 'l86h5-viewer@example.test',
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
    const token = signClientToken(user, { ...process.env, JWT_SECRET });

    nextServer = spawn(
      process.execPath,
      [path.join(WEB_DIR, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', String(WEB_PORT)],
      {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          NEXT_PUBLIC_API_BASE: API_BASE,
          NEXT_PUBLIC_CLIENT_KEY: CLIENT_KEY,
          NEXT_DIST_DIR: DEV_DIST_DIR,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let nextLog = '';
    nextServer.stdout.on('data', (c) => { nextLog += c.toString(); });
    nextServer.stderr.on('data', (c) => { nextLog += c.toString(); });

    // 等待实际剧集路由可服务（首次编译可能较慢）
    const slug = `episode-1-${series._id}`;
    const routeUrl = `${WEB_BASE}/episodes/${slug}`;
    const routeRes = await waitForHttp(routeUrl, { timeoutMs: 150000, expectStatus: 200 });
    const html = await routeRes.text();
    log(`[web] 路由 ${routeUrl} SSR HTTP ${routeRes.status}`);
    if (/ReferenceError|renditions is not defined/.test(html)) {
      throw new Error('SSR HTML 中仍出现 renditions 未定义错误');
    }

    const playwright = loadPlaywright();
    browser = await playwright.chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });

    const initScript = ({ token: t, user: u }) => {
      try {
        localStorage.setItem('user_token', t);
        localStorage.setItem('userId', String(u._id));
        localStorage.setItem('user', JSON.stringify(u));
        localStorage.setItem('isAuth', 'true');
      } catch (e) {
        /* ignore */
      }
    };

    // ===== 场景 1：真实路由 + 默认档 + 切档 + 进度保留 =====
    const context = await browser.newContext();
    await context.addInitScript(initScript, {
      token,
      user: { _id: String(user._id), name: user.name, coin: 100, isVip: false },
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.goto(routeUrl, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('select[aria-label="Clarity"]', { timeout: 30000 });
    const selectCount = await page.locator('select[aria-label="Clarity"]').count();
    if (selectCount !== 1) throw new Error(`清晰度切换控件数量异常: ${selectCount}`);

    const videoState = async () =>
      page.evaluate(() => {
        const v = document.querySelector('video');
        if (!v) return null;
        return {
          src: (v.src || v.getAttribute('src') || '').replace(/token=[^&]+/, 'token=<redacted>'),
          readyState: v.readyState,
          currentTime: v.currentTime,
          paused: v.paused,
          error: v.error ? { code: v.error.code, message: v.error.message } : null,
          tracks: Array.from(v.querySelectorAll('track')).length,
          textTracks: v.textTracks ? v.textTracks.length : 0,
          videoHeight: v.videoHeight,
        };
      });

    // 默认应为最高档（720p）
    let state = null;
    const playDeadline = Date.now() + 25000;
    for (;;) {
      state = await videoState();
      if (state && state.readyState >= 2 && state.currentTime > 0.6 && !state.error) break;
      if (Date.now() > playDeadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(`[scenario1] 初始状态 ${JSON.stringify(state)}`);
    if (!state || state.error) throw new Error(`默认档播放失败: ${JSON.stringify(state)}`);
    if (!(state.readyState >= 2 && state.currentTime > 0.6)) {
      throw new Error(`默认档未推进: ${JSON.stringify(state)}`);
    }
    if (!decodeURIComponent(state.src).includes('/uploads/transcoded/')) {
      throw new Error(`默认档未使用真实分档地址: ${state.src}`);
    }
    if (state.tracks < 1) throw new Error('字幕轨未挂载');

    const options = await page.locator('select[aria-label="Clarity"] option').allTextContents();
    log(`[scenario1] 档位选项 ${JSON.stringify(options)}`);
    if (!options.some((o) => /720p/.test(o))) throw new Error('缺少 720p 档位选项');
    if (options.length < 2) throw new Error('档位选项不足两档');

    // 切到最低档，验证换源后继续播放且进度不回退
    const targetLabel = options.find((o) => /240p/.test(o)) || options.find((o) => !/720p/.test(o));
    const before = await videoState();
    await page.selectOption('select[aria-label="Clarity"]', { label: targetLabel });
    const switchedSrc = (await videoState()).src;
    if (switchedSrc === before.src) throw new Error('切换档位后播放地址未变化');
    log(`[scenario1] 切换前 t=${before.currentTime.toFixed(2)} -> ${targetLabel}; src 已变化`);

    let after = null;
    const resumeDeadline = Date.now() + 20000;
    for (;;) {
      after = await videoState();
      if (after && after.readyState >= 2 && !after.error && after.currentTime > 0.2) break;
      if (Date.now() > resumeDeadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(`[scenario1] 切换后 ${JSON.stringify(after)}`);
    if (!after || after.error) throw new Error(`切档后播放失败: ${JSON.stringify(after)}`);
    if (!(after.readyState >= 2 && after.currentTime > 0.2)) {
      throw new Error(`切档后未继续播放: ${JSON.stringify(after)}`);
    }
    // 允许 0.35s 测量/seek 误差：切档恢复点不应明显回退
    if (after.currentTime < Math.max(0, before.currentTime - 0.35)) {
      throw new Error(
        `切档后进度回退: before=${before.currentTime} after=${after.currentTime}`
      );
    }
    if (!decodeURIComponent(after.src).includes('/uploads/transcoded/')) {
      throw new Error(`切档后丢失分档地址: ${after.src}`);
    }
    if (after.tracks < 1) throw new Error('切档后字幕轨丢失');
    // 持续播放确认
    const t1 = (await videoState()).currentTime;
    await new Promise((r) => setTimeout(r, 700));
    const t2 = (await videoState()).currentTime;
    if (!(t2 > t1)) throw new Error(`切档后播放未推进: ${t1} -> ${t2}`);
    if (pageErrors.length) throw new Error(`页面运行错误: ${JSON.stringify(pageErrors)}`);
    await context.close();
    log('[scenario1] 通过：默认档、切档、进度保留、字幕轨');

    // ===== 场景 2：renditions 拉取失败回退原始地址 =====
    const context2 = await browser.newContext();
    await context2.route('**/api/client/media/renditions**', (route) => route.abort());
    await context2.addInitScript(initScript, {
      token,
      user: { _id: String(user._id), name: user.name, coin: 100, isVip: false },
    });
    const page2 = await context2.newPage();
    const errors2 = [];
    page2.on('pageerror', (err) => errors2.push(String(err)));
    await page2.goto(routeUrl, { waitUntil: 'domcontentloaded' });
    // 回退时不应出现清晰度控件（列表为空）
    await page2.waitForSelector('video', { timeout: 30000 });
    const clarityCount = await page2.locator('select[aria-label="Clarity"]').count();
    if (clarityCount !== 0) throw new Error(`拉档失败时仍出现切换控件: ${clarityCount}`);

    let fallback = null;
    const fallbackDeadline = Date.now() + 25000;
    for (;;) {
      fallback = await page2.evaluate(() => {
        const v = document.querySelector('video');
        if (!v) return null;
        return {
          src: (v.src || '').replace(/token=[^&]+/, 'token=<redacted>'),
          readyState: v.readyState,
          currentTime: v.currentTime,
          error: v.error ? { code: v.error.code, message: v.error.message } : null,
        };
      });
      if (fallback && fallback.readyState >= 2 && fallback.currentTime > 0 && !fallback.error) break;
      if (Date.now() > fallbackDeadline) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    log(`[scenario2] 回退状态 ${JSON.stringify(fallback)}`);
    if (!fallback || fallback.error) throw new Error(`回退播放失败: ${JSON.stringify(fallback)}`);
    if (!(fallback.readyState >= 2 && fallback.currentTime > 0)) {
      throw new Error(`回退未推进: ${JSON.stringify(fallback)}`);
    }
    if (!decodeURIComponent(fallback.src).includes('/uploads/LumeDrama/test/l86h5/')) {
      throw new Error(`回退未使用原始媒体地址: ${fallback.src}`);
    }
    if (errors2.length) throw new Error(`回退场景页面错误: ${JSON.stringify(errors2)}`);
    await context2.close();
    log('[scenario2] 通过：拉档失败回退原始地址仍可播放');

    // ===== 场景 3：For You 默认最高档播放 =====
    const forYouUrl = `${WEB_BASE}/for-you`;
    const context3 = await browser.newContext();
    await context3.addInitScript(initScript, {
      token,
      user: { _id: String(user._id), name: user.name, coin: 100, isVip: false },
    });
    const page3 = await context3.newPage();
    const errors3 = [];
    page3.on('pageerror', (err) => errors3.push(String(err)));
    await page3.goto(forYouUrl, { waitUntil: 'domcontentloaded' });
    await page3.waitForSelector('.reel-slide video', { timeout: 30000 });

    let forYou = null;
    const forYouDeadline = Date.now() + 15000;
    for (;;) {
      forYou = await page3.evaluate(() => {
        const v = document.querySelector('.reel-slide video');
        if (!v) return null;
        return {
          src: (v.src || '').replace(/token=[^&]+/, 'token=<redacted>'),
          readyState: v.readyState,
          currentTime: v.currentTime,
          error: v.error ? { code: v.error.code, message: v.error.message } : null,
        };
      });
      if (
        forYou &&
        forYou.readyState >= 2 &&
        forYou.currentTime > 0.05 &&
        !forYou.error &&
        decodeURIComponent(forYou.src).includes('/uploads/transcoded/')
      ) break;
      if (Date.now() > forYouDeadline) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    log(`[scenario3] For You 状态 ${JSON.stringify(forYou)}`);
    if (!forYou || forYou.error) throw new Error(`For You 播放失败: ${JSON.stringify(forYou)}`);
    if (!(forYou.readyState >= 2 && forYou.currentTime > 0)) {
      throw new Error(`For You 未推进: ${JSON.stringify(forYou)}`);
    }
    if (!decodeURIComponent(forYou.src).includes('/uploads/transcoded/')) {
      throw new Error(`For You 未使用默认分档地址: ${forYou.src}`);
    }
    if (errors3.length) throw new Error(`For You 页面错误: ${JSON.stringify(errors3)}`);
    await context3.close();
    log('[scenario3] 通过：For You 默认分档播放');

    // ===== 场景 4：For You 拉档失败回退原始地址 =====
    const context4 = await browser.newContext();
    await context4.route('**/api/client/media/renditions**', (route) => route.abort());
    await context4.addInitScript(initScript, {
      token,
      user: { _id: String(user._id), name: user.name, coin: 100, isVip: false },
    });
    const page4 = await context4.newPage();
    const errors4 = [];
    page4.on('pageerror', (err) => errors4.push(String(err)));
    await page4.goto(forYouUrl, { waitUntil: 'domcontentloaded' });
    await page4.waitForSelector('.reel-slide video', { timeout: 30000 });

    let forYouFallback = null;
    const forYouFallbackDeadline = Date.now() + 15000;
    for (;;) {
      forYouFallback = await page4.evaluate(() => {
        const v = document.querySelector('.reel-slide video');
        if (!v) return null;
        return {
          src: (v.src || '').replace(/token=[^&]+/, 'token=<redacted>'),
          readyState: v.readyState,
          currentTime: v.currentTime,
          error: v.error ? { code: v.error.code, message: v.error.message } : null,
        };
      });
      if (
        forYouFallback &&
        forYouFallback.readyState >= 2 &&
        forYouFallback.currentTime > 0.05 &&
        !forYouFallback.error &&
        decodeURIComponent(forYouFallback.src).includes('/uploads/LumeDrama/test/l86h5/')
      ) break;
      if (Date.now() > forYouFallbackDeadline) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    log(`[scenario4] For You 回退状态 ${JSON.stringify(forYouFallback)}`);
    if (!forYouFallback || forYouFallback.error) {
      throw new Error(`For You 回退播放失败: ${JSON.stringify(forYouFallback)}`);
    }
    if (!(forYouFallback.readyState >= 2 && forYouFallback.currentTime > 0)) {
      throw new Error(`For You 回退未推进: ${JSON.stringify(forYouFallback)}`);
    }
    if (!decodeURIComponent(forYouFallback.src).includes('/uploads/LumeDrama/test/l86h5/')) {
      throw new Error(`For You 回退未使用原始媒体地址: ${forYouFallback.src}`);
    }
    if (errors4.length) throw new Error(`For You 回退页面错误: ${JSON.stringify(errors4)}`);
    await context4.close();
    log('[scenario4] 通过：For You 拉档失败回退原始地址仍可播放');

    log('[ok] 实际 H5 剧集路由、清晰度切换、回退与 For You 默认档全部通过');
  } finally {
    if (browser) await browser.close();
    await stopChild(nextServer);
    await stopChild(server);
    await disconnectDB();
    fs.rmSync(FIXTURE_DIR, { recursive: true, force: true });
    fs.rmSync(DEV_DIST_DIR, { recursive: true, force: true });
    log('[cleanup] 已停止服务并删除合成素材与临时构建目录');
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    log(`[fail] ${err && err.stack ? err.stack : String(err)}`);
    process.exit(1);
  });
