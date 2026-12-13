'use strict';

/**
 * L38 播放器字幕解析回归（V38）。
 *
 * 运行：node --test tests/config/
 * 覆盖：SRT 转 WebVTT 的既有行为不被后台录入改造破坏（保留原转换函数），
 * 包括时间轴逗号归一化、BOM/CRLF 清理与 cue 文本保真。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Windows 绝对路径必须先转成 file:// URL，ESM loader 不接受盘符协议。
const SUBTITLE_JS = pathToFileURL(
  path.resolve(__dirname, '..', '..', 'frontend', 'lib', 'subtitle.js')
).href;

test('srtToVtt：时间轴逗号归一化并输出合法 WEBVTT 头', async () => {
  const { srtToVtt } = await import(SUBTITLE_JS);
  const srt = '1\r\n00:00:01,500 --> 00:00:02,000\n你好，世界\n\n2\n00:00:03,000 --> 00:00:04,500\n第二句\n';
  const vtt = srtToVtt(srt);
  assert.match(vtt, /^WEBVTT\n\n/);
  assert.ok(vtt.includes('00:00:01.500 --> 00:00:02.000'), '毫秒逗号必须转为点');
  assert.ok(vtt.includes('00:00:03.000 --> 00:00:04.500'));
  assert.ok(vtt.includes('你好，世界'));
  assert.ok(vtt.includes('第二句'));
  assert.ok(!vtt.includes('\r'), '输出不应残留 CRLF');
});

test('srtToVtt：BOM 与空白被清理；已是 VTT 的内容保持 cue 不变', async () => {
  const { srtToVtt } = await import(SUBTITLE_JS);
  const withBom = '﻿1\n00:00:01,000 --> 00:00:02,000\nhi\n';
  const vtt = srtToVtt(withBom);
  assert.ok(!vtt.includes('﻿'), 'BOM 必须清除');

  const already = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nkeep me\n';
  const out = srtToVtt(already);
  assert.ok(out.includes('keep me'));
  assert.ok(out.includes('WEBVTT'));
});
