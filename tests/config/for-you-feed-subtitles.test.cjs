'use strict';

/**
 * L38 推荐流字幕契约（V38）。
 *
 * 运行：node --test tests/config/
 * 覆盖：for-you 归一化必须把后端 subtitles / 旧 subtitleUrls 透传到 reel.videos，
 * 否则 ReelSlide 的字幕选择器永远为空（推荐页无法展示存量及新字幕）。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { normalizeReel, normalizeList } = require(path.join(ROOT, 'frontend', 'lib', 'forYouFeed.js'));

const SUBTITLES = [
  { language: 'en', url: '/uploads/LumeDrama/admin/subtitles/l38-en.vtt', label: 'English' },
  { language: 'es', url: '/uploads/LumeDrama/admin/subtitles/l38-es.srt', label: 'Español' },
];

test('grouped 数据（videos 为对象）透传 subtitles 到新结构', () => {
  const reel = normalizeReel({
    _id: 's1',
    movieSeriesName: '剧A',
    videos: { _id: 'v1', videoUrl: '/x.mp4', episodeNumber: 1, subtitles: SUBTITLES },
  });
  assert.deepEqual(reel.videos.subtitles, SUBTITLES);
});

test('legacy subtitleUrls 同时透传到 videos 与 reel 顶层（兼容回退路径）', () => {
  const legacy = { en: '/uploads/a.vtt', es: '/uploads/b.srt' };
  const reel = normalizeReel({
    _id: 's1',
    movieSeriesName: '剧A',
    videos: { _id: 'v1', videoUrl: '/x.mp4', episodeNumber: 1, subtitleUrls: legacy },
  });
  assert.deepEqual(reel.videos.subtitleUrls, legacy);
  assert.deepEqual(reel.subtitleUrls, legacy);
});

test('videos 为数组形态同样透传字幕', () => {
  const reel = normalizeReel({
    _id: 's1',
    movieSeriesName: '剧A',
    videos: [{ _id: 'v1', videoUrl: '/x.mp4', episodeNumber: 1, subtitles: SUBTITLES }],
  });
  assert.deepEqual(reel.videos.subtitles, SUBTITLES);
});

test('无字幕的剧集不产生伪造字幕字段', () => {
  const reel = normalizeReel({ _id: 's1', movieSeriesName: '剧A', videos: { _id: 'v1', videoUrl: '/x.mp4', episodeNumber: 1 } });
  assert.equal(reel.videos.subtitles, undefined);
  assert.equal(reel.videos.subtitleUrls, undefined);
  assert.equal(reel.subtitleUrls, undefined);
});

test('推荐流保留锁定标识，缺少剧集时不会把剧 ID 当成视频 ID', () => {
  const list = normalizeList([
    { _id: 'empty', videos: null }, { _id: 'empty2', videos: [] },
    { _id: 's1', movieSeriesName: 'A/B?#', videos: { _id: 'v1', isLocked: true, videoUrl: '/private.mp4' } },
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].videos.isLocked, true);
  assert.equal(list[0].videos.videoUrl, '');
  assert.equal(list[0].videoUrl, '');
  assert.equal(list[0].episodePath, '/episodes/episode-1-A%2FB%3F%23-s1');
});

test('normalizeList 过滤无 id 项且保留字幕透传', () => {
  const list = normalizeList([
    { _id: 's1', videos: { _id: 'v1', videoUrl: '/x.mp4', subtitles: SUBTITLES } },
    { videoUrl: '/y.mp4' },
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].videos.subtitles, SUBTITLES);
});
