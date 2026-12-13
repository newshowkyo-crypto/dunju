'use strict';

/**
 * 字幕轨道归一化与受控分发（L38）。
 *
 * 模型同时保留存量 subtitleUrls（Map<语言,URL>）与新结构 subtitles
 * （语言/文件/状态/排序），本模块负责：
 * - 录入归一化：语言标签收敛为内部代码，剔除未知语言与危险 URL；
 * - 读取合并：显式轨道优先，旧 Map 补齐缺失语言，仅 done 对外；
 * - 兼容输出：subtitleUrls Map 按同一顺序生成，播放器/推荐页无需分支。
 */

const { normalizeSubtitleLanguage } = require('./subtitle-languages');

const TRACK_STATUSES = Object.freeze(['none', 'processing', 'done', 'failed']);

const SUBTITLE_STATUS = Object.freeze({
  NONE: 'none',
  PROCESSING: 'processing',
  DONE: 'done',
  FAILED: 'failed',
});

function isSafeSubtitleUrl(url) {
  if (typeof url !== 'string') return false;
  const value = url.trim();
  if (!value || value.length > 2048) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const path = value.split(/[?#]/)[0].toLowerCase();
  if (!path.endsWith('.vtt') && !path.endsWith('.srt')) return false;
  return /^https?:\/\//i.test(value) || value.startsWith('/');
}

function normalizeTrack(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const language = normalizeSubtitleLanguage(raw.language ?? raw.lang ?? raw.code);
  if (!language) return null;
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!isSafeSubtitleUrl(url)) return null;
  const status = TRACK_STATUSES.includes(raw.status) ? raw.status : SUBTITLE_STATUS.DONE;
  const sortOrder = Number.isFinite(Number(raw.sortOrder))
    ? Number(raw.sortOrder)
    : index;
  const label = typeof raw.label === 'string' ? raw.label.trim().slice(0, 80) : '';
  return { language, url, label, status, sortOrder, _idx: index };
}

function entriesOf(map) {
  if (!map) return [];
  if (typeof map.entries === 'function') {
    try {
      return [...map.entries()];
    } catch {
      /* 落到对象分支 */
    }
  }
  return Object.entries(map);
}

function byLanguageThenOrder(tracks) {
  const seen = new Set();
  const unique = [];
  for (const track of tracks) {
    if (seen.has(track.language)) continue;
    seen.add(track.language);
    unique.push(track);
  }
  return unique
    .sort((a, b) => a.sortOrder - b.sortOrder || a._idx - b._idx)
    .map(({ _idx, ...rest }) => rest);
}

/**
 * 归一化录入输入：
 * - 数组：每项 {language|url,label,status,sortOrder}；
 * - 对象：语言 → URL 或 语言 → 轨道对象（兼容后台表单/旧字段）；
 * - 无有效显式输入时回退 legacyMap（存量数据迁移读取）。
 */
function normalizeSubtitleTracks(input, legacyMap = null) {
  const list = [];
  if (Array.isArray(input)) {
    input.forEach((item, index) => list.push(normalizeTrack(item, index)));
  } else if (input && typeof input === 'object') {
    entriesOf(input).forEach(([key, value], index) => {
      if (typeof value === 'string') {
        list.push(normalizeTrack({ language: key, url: value }, index));
      } else if (value && typeof value === 'object') {
        list.push(
          normalizeTrack(
            {
              ...value,
              language: value.language ?? value.lang ?? key,
              url: value.url ?? value.path ?? '',
            },
            index
          )
        );
      }
    });
  }

  let tracks = byLanguageThenOrder(list.filter(Boolean));
  if (tracks.length === 0 && legacyMap && typeof legacyMap === 'object') {
    tracks = byLanguageThenOrder(
      entriesOf(legacyMap).map(([key, value], index) =>
        normalizeTrack(
          typeof value === 'string'
            ? { language: key, url: value }
            : { ...(value || {}), language: key, url: value?.url ?? '' },
          index
        )
      ).filter(Boolean)
    );
  }
  return tracks;
}

/** 读取合并：显式 subtitles 优先，旧 subtitleUrls 补齐；只输出 done。 */
function collectSubtitleTracks(video) {
  if (!video) return [];
  const explicit = normalizeSubtitleTracks(Array.isArray(video.subtitles) ? video.subtitles : []);
  const legacy = normalizeSubtitleTracks(null, video.subtitleUrls);
  const merged = [...explicit];
  const seen = new Set(explicit.map((t) => t.language));
  for (const track of legacy) {
    if (seen.has(track.language)) continue;
    seen.add(track.language);
    merged.push({ ...track, _idx: 1000 + merged.length });
  }
  return byLanguageThenOrder(merged.filter((t) => t.status === SUBTITLE_STATUS.DONE));
}

function publicSubtitleTracks(video) {
  return collectSubtitleTracks(video).map(({ language, url, label }) => ({
    language,
    url,
    label,
  }));
}

/** 兼容旧播放器/推荐页的 Map 输出（仅 done，按轨道顺序）。 */
function legacySubtitleMap(video) {
  return Object.fromEntries(
    collectSubtitleTracks(video).map((track) => [track.language, track.url])
  );
}

function subtitleStatusSummary(tracks) {
  const list = (tracks || []).filter(Boolean);
  if (list.length === 0) return SUBTITLE_STATUS.NONE;
  if (list.some((t) => t.status === SUBTITLE_STATUS.PROCESSING)) {
    return SUBTITLE_STATUS.PROCESSING;
  }
  if (list.every((t) => t.status === SUBTITLE_STATUS.FAILED)) {
    return SUBTITLE_STATUS.FAILED;
  }
  return SUBTITLE_STATUS.DONE;
}

module.exports = {
  TRACK_STATUSES,
  SUBTITLE_STATUS,
  isSafeSubtitleUrl,
  normalizeTrack,
  normalizeSubtitleTracks,
  collectSubtitleTracks,
  publicSubtitleTracks,
  legacySubtitleMap,
  subtitleStatusSummary,
};
