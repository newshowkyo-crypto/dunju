'use strict';

/**
 * L86 前端档位读取/切换契约（源码契约层）。
 *
 * 后端真实行为由 api/test/local-transcode-flow.test.js 覆盖（授权、Range、换源重排）。
 * 这里锁定前端接线：默认选最高档、拉档失败回退原地址、剧集页提供切换入口。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const apiSource = read('lib/api.js');
const episodeSource = read('pages/episodes/[slug].js');
const forYouSource = read('pages/for-you.js');

test('L86 API 客户端：fetchRenditions 走已授权档位端点并过滤空 url', () => {
  assert.match(apiSource, /export async function fetchRenditions\(videoId\)/);
  assert.match(
    apiSource,
    /\/api\/client\/media\/renditions\?videoId=\$\{encodeURIComponent\(id\)\}/
  );
  assert.match(apiSource, /data\.data\?\.renditions/);
  assert.match(apiSource, /\.filter\(\(item\) => item && item\.url\)/);
});

test('L86 API 客户端：pickRendition 优先指定清晰度并默认取最高档', () => {
  assert.match(apiSource, /export function pickRendition\(renditions, \{ preferredHeight = 0 \} = \{\}\)/);
  // 指定高度命中即返回，否则按 height 降序取最大
  assert.match(apiSource, /Number\(preferredHeight\) > 0/);
  assert.match(apiSource, /Number\(cur\.height\) > Number\(best\.height\)/);
});

test('L86 剧集页：档位状态由页面持有并传入播放视图，切换触发重新换流', () => {
  assert.match(episodeSource, /fetchRenditions\(current\._id\)/);
  assert.match(episodeSource, /setRenditionName\(preferred\.name\)/);
  // 实际播放地址：选中档优先（缺失时为空），最终 src 由共享回退链解析
  assert.match(
    episodeSource,
    /const preferredRenditionUrl = renditionName\s*\?\s*renditions\.find\(\(item\) => item\.name === renditionName\)\?\.url \|\| ''\s*:\s*''/
  );
  // L103：页面把档位/选中档/锁定态交给共享回退解析 hook
  assert.match(episodeSource, /usePlaybackSource\(\{/);
  assert.match(episodeSource, /videoId: mounted \? String\(current\?\._id \|\| ''\) : '',[\s\S]{0,200}?videoUrl: String\(current\?\.videoUrl \|\| ''\),[\s\S]{0,200}?locked: !!current\?\.isLocked,[\s\S]{0,200}?renditions,[\s\S]{0,200}?preferredUrl: preferredRenditionUrl,/);
  // 页面把列表/已选档/切换回调下发给播放视图（回归原 500：不再引用未定义标识符）
  assert.match(episodeSource, /renditions=\{renditions\}/);
  // 显示实际档位，保留首选项供故障恢复后主动重选。
  assert.match(episodeSource, /renditionName=\{playableSrc && playback\.activeName \? playback\.activeName : renditionName\}/);
  assert.match(episodeSource, /<option value="original" disabled>\{t\('episode\.originalQuality'\)\}/);
  assert.match(episodeSource, /if \(name === renditionName && name !== playback\.activeName\) playback\.retry\(\);/);
  assert.match(episodeSource, /onSelectRendition=\{\(name\) => \{/);
  assert.match(episodeSource, /if \(v && Number\.isFinite\(v\.currentTime\)\) resumeRef\.current = v\.currentTime;/);
  assert.match(episodeSource, /setRenditionName\(name\);/);
  // 切换控件只在授权且多档时出现，变更后触发重新换流
  assert.match(episodeSource, /renditions\.length > 1/);
  assert.match(episodeSource, /onChange=\{\(e\) => onSelectRendition\?\.\(e\.target\.value\)\}/);
});

test('L86 剧集页：切档换源保留进度，切集时只恢复本账户目标集的进度', () => {
  // 换源前捕获同一集进度；切集（resumeVideoRef 变化）时重置为 0
  assert.match(episodeSource, /if \(resumeVideoRef\.current !== current\?\._id\) \{/);
  assert.match(episodeSource, /resumeVideoRef\.current = current\?\._id;\s*lastPlayed\.current = null;\s*resumeRef\.current = getResumeTime\(current\?\._id, user\?\._id\);\s*return;/);
  assert.match(episodeSource, /if \(v && v\.src && Number\.isFinite\(v\.currentTime\) && v\.currentTime > 0\) \{\s*resumeRef\.current = v\.currentTime;/);
  assert.match(episodeSource, /const resumeAt = resumeRef\.current \|\| 0;/);
  assert.match(episodeSource, /v\.addEventListener\('loadedmetadata', restore, \{ once: true \}\);/);
  assert.match(episodeSource, /v\.currentTime = resumeAt;/);
});

test('L86 For You：读取真实档位并按默认档播放，失败回退', () => {
  assert.match(forYouSource, /fetchRenditions\(video\._id\)/);
  assert.match(forYouSource, /setRenditions\(list\)/);
  // 默认最高档作为首选候选，最终 src 由共享回退链解析（含原地址兜底）
  assert.match(forYouSource, /preferredUrl: pickRendition\(renditions\)\?\.url \|\| ''/);
  assert.match(forYouSource, /usePlaybackSource\(\{[\s\S]{0,200}?videoId: String\(video\?\._id \|\| ''\),[\s\S]{0,200}?videoUrl: String\(video\?\.videoUrl \|\| ''\),[\s\S]{0,200}?locked: !isActive \|\| !userId \|\| !!video\?\.isLocked,/);
});

test('L103 共享回退源：候选有序、媒体错误有界推进、游客仅试看，拒绝时终止', () => {
  const playbackSource = read('lib/playback-source.js');
  assert.match(playbackSource, /export const PLAYBACK_STATUS = \{[\s\S]*?exhausted: 'exhausted'/);
  assert.match(playbackSource, /export function buildPlaybackCandidates\(\{[\s\S]*?renditions = \[\],[\s\S]*?preferredUrl = '',[\s\S]*?videoUrl = ''/);
  // 首选档命中标记为 preferred，其余按高度降序，原始媒体在分档之后
  assert.match(playbackSource, /kind: 'preferred'|name: 'preferred'|'preferred'/);
  assert.match(playbackSource, /Number\(b\.height\) \|\| 0\) - \(Number\(a\.height\) \|\| 0\)/);
  assert.match(playbackSource, /push\('original', 'original', original\)/);
  // 访客仅走样片，已登录但被拒绝时不允许直连绕过授权。
  assert.match(playbackSource, /guest\s*\? \(videoUrl \? \[\{ kind: 'direct'/);
  assert.match(playbackSource, /if \(result.denied\) \{\s*\/\/[^\n]+\s*setSrc\(''\);\s*setActiveName\(''\);\s*setStatus\(PLAYBACK_STATUS.exhausted\);\s*return;/);
  // 媒体错误只推进一次并受候选数量约束，耗尽后进入 exhausted 最终反馈
  assert.match(playbackSource, /handleMediaError/);
  assert.match(playbackSource, /nextIndex[\s\S]{0,200}?exhausted/);
});

test('L103 两页接线：媒体错误驱动回退并有可感知的最终反馈', () => {
  // 剧集页：视频 onError 接入回退；候选用尽显示 data-playback-status
  assert.match(episodeSource, /onMediaError=\{handleMediaError\}/);
  assert.match(episodeSource, /playbackExhausted=\{playbackStatus === PLAYBACK_STATUS\.exhausted\}/);
  assert.match(episodeSource, /data-playback-status=\{playbackExhausted \? 'exhausted' : 'failed'\}/);
  assert.match(episodeSource, /t\(fetchFailed \? 'content\.loadFailed' : 'playback\.unavailable'\)/);
  // For You：竖屏视频同样接入错误回调与最终反馈
  assert.match(forYouSource, /onError=\{userId \? handleMediaError : \(\) => setGuestFailed\(true\)\}/);
  assert.match(forYouSource, /playbackStatus === PLAYBACK_STATUS\.exhausted/);
  assert.match(forYouSource, /data-playback-status="exhausted"/);
  assert.match(forYouSource, /t\('playback\.unavailable'\)/);
  // i18n：en/zh 均有该文案键
  const i18n = JSON.parse(read('lib/i18nData.json'));
  assert.equal(typeof i18n.en?.playback?.unavailable, 'string');
  assert.equal(typeof i18n.zh?.playback?.unavailable, 'string');
});
