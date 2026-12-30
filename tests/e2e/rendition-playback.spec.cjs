'use strict';

/**
 * L103 实际 H5 档位故障回退回放（隔离矩阵 profile=playback：api 18211 / admin 18212 / web 18213）。
 *
 * 保持档位列表成功，分别让「选中档位的凭证请求」与「已签发媒体流」发生受控网络失败，
 * 在真实 Chromium 中确认剧集页与 For You：
 *   - 获授权观众回退到其他可用档或原始媒体并继续播放；
 *   - 不丢同集进度与字幕轨；
 *   - 自动重试/切换有界，无重复请求循环；
 *   - 授权拒绝不被回退绕过（仍被服务端拒绝）；
 *   - 正常默认档、切档、空列表回退沿用既有策略。
 *
 * 边界：仅 127.0.0.1 与隔离库；合成账号/素材；真实 ffmpeg/ffprobe 生成本地发布档；
 * 对象存储/CDN 与生产数据不在本任务范围。
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const harness = require('./harness.cjs');
const { boot, KEYS, ROOT, requireFromApi } = harness;

const API_DIR = path.join(ROOT, 'api');
const FIXTURE_ROOT = path.join(API_DIR, 'uploads', 'LumeDrama', 'test', 'l103play');
const SUBTITLE_NAME = 'subtitle_zh.srt';

const localTranscode = require(path.join(API_DIR, 'services', 'local-transcode'));
const ffmpegBin = localTranscode.resolveFfmpegBin(process.env);
const ffprobeBin = localTranscode.resolveFfprobeBin(process.env);

let stack = null;
let fixtureDir;
let transcodeSegment;
let mongoose = null;
let seeded = null; // { series, video, user, token, routeUrl }
let playwright = null;
let browser = null;

function log(message) {
  process.stdout.write(`[l103] ${message}\n`);
}

function loadPlaywright() {
  const candidates = [
    process.env.E2E_PLAYWRIGHT_PATH,
    path.join(__dirname, '_tmp_pw', 'node_modules', 'playwright'),
  ].filter(Boolean);
  for (const base of candidates) {
    try {
      return require(base);
    } catch {
      /* try next */
    }
  }
  try {
    return require('playwright');
  } catch {
    // L88：发布 CI 显式安装 Chromium；缺失浏览器视为未验收而非静默跳过。
    if (process.env.E2E_REQUIRE_BROWSER === '1') {
      throw new Error('CI 要求真实浏览器：未提供 Playwright（E2E_PLAYWRIGHT_PATH / tests/e2e/node_modules）');
    }
    return null;
  }
}

async function launchChromium() {
  if (process.env.E2E_CHROMIUM_EXECUTABLE) {
    return playwright.chromium.launch({
      headless: true,
      executablePath: process.env.E2E_CHROMIUM_EXECUTABLE,
    });
  }
  try {
    return await playwright.chromium.launch({
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
  } catch {
    return playwright.chromium.launch({
      headless: true,
      channel: 'chromium',
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
  }
}

async function prepareStack() {
  stack = await boot('playback');
  mongoose = requireFromApi('mongoose');
  await mongoose.connect(stack.mongoUri);

  const localT = localTranscode;
  fs.mkdirSync(FIXTURE_ROOT, { recursive: true });
  fixtureDir = fs.mkdtempSync(path.join(FIXTURE_ROOT, 'run-'));
  const mediaRoot = '/uploads/LumeDrama/test/l103play/' + path.basename(fixtureDir);
  const fixtureRel = mediaRoot + '/fixture.mp4';
  await localT.runCommand(
    ffmpegBin,
    [
      '-hide_banner', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-profile:v', 'baseline', '-level', '3.0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
      path.join(fixtureDir, 'fixture.mp4'),
    ],
    { timeoutMs: 60_000 }
  );
  fs.writeFileSync(
    path.join(fixtureDir, SUBTITLE_NAME),
    '1\n00:00:00,000 --> 00:00:02,000\nL103 字幕轨\n\n2\n00:00:02,000 --> 00:00:04,000\n回退后仍应保留\n\n',
    'utf8'
  );

  const MovieSeries = require(path.join(API_DIR, 'models', 'MovieSeries'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const User = require(path.join(API_DIR, 'models', 'User'));

  const series = await MovieSeries.create({
    name: 'L103 回放系列',
    description: '档位故障回退验收',
    isActive: true,
  });
  const video = await ShortVideo.create({
    movieSeriesId: series._id,
    movieSeries: { _id: series._id, name: series.name },
    episodeNumber: 1,
    coin: 0,
    duration: 6,
    isLocked: false,
    videoUrl: fixtureRel,
    subtitles: [{ language: 'zh', label: '中文', url: mediaRoot + '/' + SUBTITLE_NAME }],
  });
  const user = await User.create({
    name: 'L103 观众',
    email: 'l103@example.test',
    password: 'Passw0rd!103',
  });

  // 真实本地转码通道生成发布档位（暂存→ffprobe 验证→原子发布）
  const worker = require(path.join(API_DIR, 'workers', 'transcode'));
  const videoId = `sv:${video._id}`;
  transcodeSegment = localT.encodeVideoIdSegment(videoId);
  const enq = await worker.enqueueTranscode({
    videoId,
    inputKey: fixtureRel,
    sourceVersion: fixtureRel,
  });
  const run = await worker.runOnce();
  assert.equal(run.state, 'succeeded', `L103 夹具转码未完成: ${JSON.stringify(run)}`);
  const job = await require(path.join(API_DIR, 'models', 'TranscodeJob'))
    .findById(enq.job._id)
    .lean();
  assert.ok(job.publishedOutputs.length >= 2, '夹具应发布至少两档');

  const { signClientToken } = require(path.join(API_DIR, 'lib', 'session'));
  const token = signClientToken(user, { ...process.env, JWT_SECRET: KEYS.JWT_SECRET });
  seeded = {
    fixtureRel,
    series,
    video,
    user,
    token,
    routeUrl: `${stack.bases.frontend}/episodes/episode-1-${series._id}`,
  };
  log(`夹具就绪 route=${seeded.routeUrl} outputs=${job.publishedOutputs.length}`);
}

before(async () => {
  if (!ffmpegBin || !ffprobeBin) {
    if (process.env.E2E_REQUIRE_BROWSER === '1') throw new Error('L103 真机验收需要 ffmpeg 和 ffprobe');
    log('本机无可用 ffmpeg/ffprobe，L103 浏览器场景将跳过');
    return;
  }
  await prepareStack();
  playwright = loadPlaywright();
  if (playwright) browser = await launchChromium();
});

after(async () => {
  try {
    if (browser) await browser.close().catch(() => {});
    if (mongoose && mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
    if (stack) await stack.stop();
  } finally {
    // 未开始或跳过时不触碰媒体。仅清理本次临时目录和新建视频的转码档位。
    if (fixtureDir) fs.rmSync(fixtureDir, { recursive: true, force: true });
    if (transcodeSegment) {
      for (const sub of ['', localTranscode.STAGING_DIR_NAME, localTranscode.ARCHIVE_DIR_NAME]) {
        const dir = path.join(localTranscode.TRANSCODE_ROOT, sub, transcodeSegment);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

function initScript({ token, userId }) {
  try {
    localStorage.setItem('user_token', token);
    localStorage.setItem('userId', String(userId));
    localStorage.setItem('isAuth', 'true');
    localStorage.setItem('user', JSON.stringify({ _id: String(userId), name: 'L103 观众' }));
  } catch (e) {
    /* ignore */
  }
}

function trackMediaRequests(page) {
  const counts = { token: 0, stream: 0, renditions: 0 };
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/api/client/media/token')) counts.token += 1;
    else if (url.includes('/api/client/media/stream')) counts.stream += 1;
    else if (url.includes('/api/client/media/renditions')) counts.renditions += 1;
  });
  return counts;
}

/** 只对匹配文件名的凭证请求做受控中断，其余放行。 */
async function failTokenFor(context, fileName) {
  const hits = { count: 0 };
  await context.route('**/api/client/media/token**', (route) => {
    let url = '';
    try {
      url = decodeURIComponent(route.request().url());
    } catch {
      url = route.request().url();
    }
    if (url.includes(fileName)) {
      hits.count += 1;
      route.abort();
      return;
    }
    route.continue();
  });
  return hits;
}

/** 只对匹配文件名的已签发媒体流做受控中断，其余放行。 */
async function failStreamFor(context, fileName) {
  const hits = { count: 0 };
  await context.route('**/api/client/media/stream**', (route) => {
    let url = '';
    try {
      url = decodeURIComponent(route.request().url());
    } catch {
      url = route.request().url();
    }
    if (url.includes(fileName)) {
      hits.count += 1;
      route.abort();
      return;
    }
    route.continue();
  });
  return hits;
}

async function newAuthedPage(context) {
  await context.addInitScript(initScript, { token: seeded.token, userId: seeded.user._id });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  return { page, pageErrors };
}

async function videoState(page, selector) {
  return page.evaluate((sel) => {
    const v = document.querySelector(sel);
    if (!v) return null;
    return {
      src: (v.src || v.getAttribute('src') || '').replace(/token=[^&]+/, 'token=<redacted>'),
      readyState: v.readyState,
      currentTime: v.currentTime,
      paused: v.paused,
      error: v.error ? { code: v.error.code, message: v.error.message } : null,
      tracks: Array.from(v.querySelectorAll('track')).length,
      textTracks: v.textTracks ? v.textTracks.length : 0,
    };
  }, selector);
}

async function waitForVideoState(page, selector, { timeoutMs = 25_000, accept, fromSrc = '' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    last = await videoState(page, selector);
    if (last && accept(last)) {
      if (!fromSrc || !last.src.includes(fromSrc)) return last;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `等待视频状态超时（${selector}）last=${JSON.stringify(last)} fromSrc=${fromSrc || '(any)'}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function assertNoRequestLoop(page, counts, { settleMs = 900 } = {}) {
  const snapshot = { ...counts };
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  assert.deepEqual(counts, snapshot, `沉降期内请求仍在增长：${JSON.stringify(counts)}`);
}

function assertBounded(counts, { token = 8, stream = 8 } = {}) {
  assert.ok(counts.token <= token, `凭证请求次数越界：${counts.token}`);
  assert.ok(counts.stream <= stream, `媒体流请求次数越界：${counts.stream}`);
}

async function assertStillAdvancing(page, selector) {
  const t1 = (await videoState(page, selector)).currentTime;
  await new Promise((resolve) => setTimeout(resolve, 700));
  const t2 = (await videoState(page, selector)).currentTime;
  assert.ok(Number.isFinite(t2) && t2 > t1, `回退后播放未推进：${t1} -> ${t2}`);
}

test('未登录直达剧集和兼容入口均可播放免费样片，无授权接口请求', async (t) => {
  if (!seeded || !browser) return t.skip('需要真实转码和浏览器');
  const context = await browser.newContext({ baseURL: stack.bases.frontend, locale: 'en-US' });
  try {
    const page = await context.newPage();
    const counts = trackMediaRequests(page);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    for (const href of [seeded.routeUrl, '/watch?s=episode-1-' + seeded.series._id]) {
      await page.goto(href);
      await page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v && v.readyState >= 2 && v.currentTime > 0;
      }, null, { timeout: 12000 });
      assert.equal(await page.locator('video').first().evaluate((v) => new URL(v.currentSrc).pathname), seeded.fixtureRel);
    }
    const captions = page.locator('.ep-captions select:visible');
    await captions.selectOption('off');
    await page.locator('video track').waitFor({ state: 'detached' });
    await captions.selectOption('zh');
    await page.waitForFunction(() => document.querySelector('video track')?.readyState === 2);
    assert.equal(await page.locator('video track').getAttribute('label'), '中文');
    assert.deepEqual(counts, { token: 0, stream: 0, renditions: 0 });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('兼容播放入口等待、断网提示和键盘重试后恢复播放', async (t) => {
  if (!seeded || !browser) return t.skip('需要真实转码和浏览器');
  const context = await browser.newContext({ baseURL: stack.bases.frontend, locale: 'en-US', viewport: { width: 320, height: 640 } });
  let release;
  const paused = new Promise((resolve) => { release = resolve; });
  try {
    const page = await context.newPage();
    const url = '**/shortVideo/loadMovieSeriesVideosForUser?*';
    await page.route(url, async (route) => {
      await paused;
      await route.abort('failed');
    });
    await page.goto('/en-US/watch?s=episode-1-' + seeded.series._id, { waitUntil: 'domcontentloaded' });
    const frame = page.locator('.ep-frame');
    assert.ok((await frame.getByRole('status').innerText({ timeout: 8000 })).trim());
    release();
    assert.ok((await frame.getByRole('alert').innerText({ timeout: 8000 })).trim());
    const home = await frame.getByRole('link').getAttribute('href');
    assert.equal(home, '/en-US');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    await page.unroute(url);
    await frame.getByRole('button').press('Enter');
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0, null, { timeout: 12000 });
    assert.equal(await frame.getByRole('alert').count(), 0);
  } finally {
    release();
    await context.close();
  }
});

test('L103 剧集页：选中档凭证失败时回退其他可用档并继续播放', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const hits = await failTokenFor(context, '720p.mp4');
  const { page, pageErrors } = await newAuthedPage(context);
  const counts = trackMediaRequests(page);
  await page.goto(seeded.routeUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('select[data-quality-picker][aria-label]', { timeout: 30_000 });

  const state = await waitForVideoState(page, 'video', {
    accept: (s) => s.src.includes('480p.mp4') && s.readyState >= 2 && s.currentTime > 0.3 && !s.error,
    fromSrc: '720p.mp4',
  });
  const picker = page.locator('select[data-quality-picker]');
  assert.equal(await picker.inputValue(), '480p', '选项应显示当前实际播放档位');
  assert.ok(state.tracks >= 1, '回退后字幕轨丢失');
  await assertStillAdvancing(page, 'video');
  assert.ok(hits.count >= 1, '受控凭证中断未命中');
  assertBounded(counts);
  await assertNoRequestLoop(page, counts);
  await context.unroute('**/api/client/media/token**');
  const beforeRetry = (await videoState(page, 'video')).currentTime;
  await picker.selectOption('720p');
  const recovered = await waitForVideoState(page, 'video', {
    accept: (s) => s.src.includes('720p.mp4') && s.readyState >= 2 && s.currentTime > 0.2 && !s.error,
  });
  assert.equal(await picker.inputValue(), '720p');
  assert.ok(recovered.currentTime >= beforeRetry - 0.6, '恢复首选档应保留进度');
  assert.ok(recovered.tracks >= 1, '恢复首选档应保留字幕');
  assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
  await context.close();
});

test('L103 剧集页：已签发流中断后回退并保留进度与字幕', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const { page, pageErrors } = await newAuthedPage(context);
  const counts = trackMediaRequests(page);
  await page.goto(seeded.routeUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('select[data-quality-picker][aria-label]', { timeout: 30_000 });

  const before = await waitForVideoState(page, 'video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 1.0 && !s.error,
  });
  assert.ok(before.src.includes('720p.mp4'), `默认档应为 720p：${before.src}`);

  const hits = await failStreamFor(context, '720p.mp4');
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.load();
  });

  const after = await waitForVideoState(page, 'video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.2 && !s.error,
    fromSrc: '720p.mp4',
  });
  assert.ok(
    after.currentTime >= Math.max(0, before.currentTime - 0.6),
    `回退后进度回退过多：before=${before.currentTime} after=${after.currentTime}`
  );
  assert.ok(after.tracks >= 1, '回退后字幕轨丢失');
  await assertStillAdvancing(page, 'video');
  assert.ok(hits.count >= 1, '受控媒体流中断未命中');
  assertBounded(counts);
  await assertNoRequestLoop(page, counts);
  assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
  await context.close();
});

test('L103 For You：选中档凭证失败时回退并继续播放', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const hits = await failTokenFor(context, '720p.mp4');
  const { page, pageErrors } = await newAuthedPage(context);
  const counts = trackMediaRequests(page);
  await page.goto(`${stack.bases.frontend}/for-you`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.reel-slide video', { timeout: 30_000 });

  const state = await waitForVideoState(page, '.reel-slide video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.1 && !s.error,
    fromSrc: '720p.mp4',
  });
  assert.ok(!state.src.includes('720p.mp4'), `回退后仍指向失效的 720p：${state.src}`);
  assert.ok(
    state.src.includes('480p.mp4') || state.src.includes('/uploads/'),
    `回退地址异常：${state.src}`
  );
  await assertStillAdvancing(page, '.reel-slide video');
  assert.ok(hits.count >= 1, '受控凭证中断未命中');
  assertBounded(counts);
  await assertNoRequestLoop(page, counts);
  assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
  await context.close();
});

test('L103 For You：已签发流中断后回退并继续播放', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const { page, pageErrors } = await newAuthedPage(context);
  const counts = trackMediaRequests(page);
  await page.goto(`${stack.bases.frontend}/for-you`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.reel-slide video', { timeout: 30_000 });

  const before = await waitForVideoState(page, '.reel-slide video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.2 && !s.error,
  });
  assert.ok(before.src.includes('720p.mp4'), `For You 默认档应为 720p：${before.src}`);

  const hits = await failStreamFor(context, '720p.mp4');
  await page.evaluate(() => {
    const v = document.querySelector('.reel-slide video');
    if (v) v.load();
  });

  const after = await waitForVideoState(page, '.reel-slide video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.1 && !s.error,
    fromSrc: '720p.mp4',
  });
  assert.ok(Number.isFinite(after.currentTime), '回退后 currentTime 无效');
  await assertStillAdvancing(page, '.reel-slide video');
  assert.ok(hits.count >= 1, '受控媒体流中断未命中');
  assertBounded(counts);
  await assertNoRequestLoop(page, counts);
  assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
  await context.close();
});

test('L103 正常默认档、切档与空列表回退沿用既有策略', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');

  // 默认最高档
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const { page } = await newAuthedPage(context);
  await page.goto(seeded.routeUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('select[data-quality-picker][aria-label]', { timeout: 30_000 });
  const initial = await waitForVideoState(page, 'video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.3 && !s.error,
  });
  assert.ok(initial.src.includes('720p.mp4'), `默认档应为 720p：${initial.src}`);

  // 切到最低档，换源后继续播放且进度保留
  const options = await page.locator('select[data-quality-picker][aria-label] option').allTextContents();
  const low = options.find((o) => /240p/.test(o));
  assert.ok(low, `缺少 240p 档位选项：${JSON.stringify(options)}`);
  const preSwitch = (await videoState(page, 'video')).currentTime;
  await page.selectOption('select[data-quality-picker][aria-label]', { label: low });
  const switched = await waitForVideoState(page, 'video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.2 && !s.error,
    fromSrc: '720p.mp4',
  });
  assert.ok(switched.src.includes('240p.mp4'), `切档后应为 240p：${switched.src}`);
  assert.ok(
    switched.currentTime >= Math.max(0, preSwitch - 0.6),
    `切档后进度回退：before=${preSwitch} after=${switched.currentTime}`
  );
  assert.ok(switched.tracks >= 1, '切档后字幕轨丢失');
  await assertStillAdvancing(page, 'video');
  await context.close();

  // 空档位列表：无清晰度控件，回退原始媒体地址仍可播放
  const fallbackCtx = await browser.newContext({ baseURL: stack.bases.frontend });
  await fallbackCtx.route('**/api/client/media/renditions**', (route) => route.abort());
  const { page: fallbackPage } = await newAuthedPage(fallbackCtx);
  await fallbackPage.goto(seeded.routeUrl, { waitUntil: 'domcontentloaded' });
  await fallbackPage.waitForSelector('video', { timeout: 30_000 });
  assert.equal(
    await fallbackPage.locator('select[data-quality-picker][aria-label]').count(),
    0,
    '拉档失败时不应出现清晰度控件'
  );
  const fallback = await waitForVideoState(fallbackPage, 'video', {
    accept: (s) => s.readyState >= 2 && s.currentTime > 0.2 && !s.error,
  });
  assert.ok(
    decodeURIComponent(fallback.src).includes(seeded.fixtureRel),
    `空列表应回退原始媒体：${fallback.src}`
  );
  await assertStillAdvancing(fallbackPage, 'video');
  await fallbackCtx.close();
});

test('L103 授权拒绝不被回退绕过且无重复请求循环', async (t) => {
  if (!seeded || !browser) return t.skip('缺少 ffmpeg/ffprobe 或 Playwright，跳过真机场景');
  const context = await browser.newContext({ baseURL: stack.bases.frontend });
  const denied = { token: 0 };
  await context.route('**/api/client/media/token**', (route) => {
    denied.token += 1;
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ status: false, code: 'media_forbidden', message: 'Playback not authorized' }),
    });
  });
  const streamHits = { count: 0 };
  await context.route('**/api/client/media/stream**', (route) => {
    streamHits.count += 1;
    route.abort();
  });
  const { page, pageErrors } = await newAuthedPage(context);
  const counts = trackMediaRequests(page);
  await page.goto(seeded.routeUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('video', { timeout: 30_000 });

  // 服务端明确拒绝后不得播出；最终反馈可见；凭证尝试有界且不循环
  await page.waitForSelector('[data-playback-status="exhausted"]', { timeout: 20_000 });
  const state = await videoState(page, 'video');
  assert.ok(state.error, `无权场景仍试图播放：${JSON.stringify(state)}`);
  assert.equal(state.currentTime, 0, '无权场景不得产生播放进度');
  assert.ok(denied.token >= 1, '应实际发起过凭证请求以判定授权');
  assert.ok(denied.token <= 3, `授权拒绝后凭证请求越界：${denied.token}`);
  assert.equal(streamHits.count, 0, '未获授权不得取得媒体流');
  await assertNoRequestLoop(page, counts);
  assert.deepEqual(pageErrors, [], `页面运行错误：${JSON.stringify(pageErrors)}`);
  await context.close();
});

test('自动解锁按账号隔离，锁集不计播放，双击仅扣一次，续播和重试不重复扣款', async (t) => {
  if (!seeded || !browser) return t.skip('需要真实转码和浏览器');
  const User = require(path.join(API_DIR, 'models', 'User'));
  const ShortVideo = require(path.join(API_DIR, 'models', 'ShortVideo'));
  const UnlockHistory = require(path.join(API_DIR, 'models', 'UnlockHistory'));
  const { signClientToken } = require(path.join(API_DIR, 'lib', 'session'));
  const viewer = await User.create({
    name: '第二位观众', email: 'second@example.test', password: require('crypto').randomUUID(),
    coins: 100, purchasedCoin: 100,
  });
  fs.copyFileSync(path.join(fixtureDir, 'fixture.mp4'), path.join(fixtureDir, 'paid.mp4'));
  const episode = await ShortVideo.create({
    movieSeries: { _id: seeded.series._id, name: seeded.series.name },
    episodeNumber: 3, coin: 12, isLocked: true, duration: 6, videoUrl: seeded.fixtureRel.replace('fixture.mp4', 'paid.mp4'),
  });
  const context = await browser.newContext({
    baseURL: stack.bases.frontend, locale: 'zh-CN', viewport: { width: 360, height: 740 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    let plays = 0;
    let charges = 0;
    page.on('request', (req) => {
      if (req.url().includes('deductCoinForVideoView') && req.method() === 'POST') charges++;
      if (req.url().includes('/attribution/event') && req.method() === 'POST' && req.postDataJSON().type === 'play') plays++;
    });
    await page.goto('/404');
    await page.evaluate((seriesId) => {
      localStorage.setItem('LumeDrama_auto_unlock_' + seriesId, 'true');
      localStorage.setItem('LumeDrama_consent_v1', JSON.stringify({
        version: '2026-12-10.1', policyVersion: '', purposes: { necessary: true, analytics: true, ads: false },
        updatedAt: new Date().toISOString(), events: [],
      }));
    }, String(seeded.series._id));
    const guestRequests = trackMediaRequests(page);
    let paidReads = 0;
    page.on('request', (request) => { if (new URL(request.url()).pathname.endsWith('/paid.mp4')) paidReads++; });
    await page.goto('/episodes/episode-3-' + seeded.series._id, { waitUntil: 'networkidle' });
    await page.locator('.episode-stage button.btn-demo').waitFor();
    assert.equal(await page.locator('video').count(), 0);
    assert.deepEqual(guestRequests, { token: 0, stream: 0, renditions: 0 });
    assert.equal(paidReads, 0);
    const toggle = page.locator('dialog button[aria-pressed]');
    const open = async (user) => {
      await page.evaluate(initScript, {
        token: signClientToken(user, { ...process.env, JWT_SECRET: KEYS.JWT_SECRET }), userId: String(user._id),
      });
      await page.goto('/episodes/episode-3-' + seeded.series._id, { waitUntil: 'networkidle' });
      assert.equal(await page.locator('video').count(), 0);
      await page.locator('.episode-stage button.btn-demo').click();
      await toggle.waitFor();
    };
    await page.setViewportSize({ width: 667, height: 375 });
    await open(seeded.user);
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    await page.locator('.ep-balance').click({ trial: true });
    await page.locator('.ep-tools button').nth(2).click();
    await page.locator('.episode-sheet[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator('.episode-stage button.btn-demo').click();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await open(viewer);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(plays, 0);
    await page.keyboard.press('Escape');
    await toggle.waitFor({ state: 'hidden' });
    await page.locator('.episode-stage button.btn-demo').click();
    await page.locator('dialog button.btn-demo').evaluate((button) => { button.click(); button.click(); });
    await waitForVideoState(page, 'video', { accept: (s) => s.currentTime > 0.3 && !s.error });
    await page.locator('video').evaluate(async (v) => { v.pause(); v.currentTime = 2.5; await v.play(); });
    await page.waitForTimeout(350);
    assert.equal(plays, 1);
    assert.equal(charges, 1);
    await page.reload({ waitUntil: 'networkidle' });
    assert.ok((await videoState(page, 'video')).currentTime >= 2, '刷新应恢复同账号进度');
    assert.equal(charges, 1);
    assert.equal((await User.findById(viewer._id)).coins, 88);
    assert.equal(await UnlockHistory.countDocuments({ user: viewer._id, shortVideo: episode._id }), 1);
    await open(seeded.user);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  } finally {
    await context.close();
  }
});
