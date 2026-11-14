// 复刻原版模块 2328：SRT 字幕转 WebVTT（用于 <track> 播放）
export function srtToVtt(text) {
  const s = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/^﻿/, '')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${s.trim()}\n`;
}

export default { srtToVtt };
