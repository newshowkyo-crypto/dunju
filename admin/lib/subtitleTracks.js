import { SUBTITLE_LOCALES } from './subtitleLocales';

// L38：后台列表/详情行 → 字幕轨道录入结构。
// 与 api/lib/subtitles.js 的读取口径一致：显式 subtitles 优先，
// 旧 subtitleUrls（Map 或普通对象）补齐缺失语言，避免编辑时丢存量字幕。

const localeName = (code) => {
  const hit = SUBTITLE_LOCALES.find((l) => l.code === code);
  return hit ? hit.name : String(code || '');
};

export function rowToSubtitleTracks(row) {
  if (!row) return [];
  const tracks = [];
  const seen = new Set();

  for (const raw of Array.isArray(row.subtitles) ? row.subtitles : []) {
    const language = String(raw?.language || '').trim();
    const url = String(raw?.url || '').trim();
    if (!language || !url || seen.has(language)) continue;
    seen.add(language);
    tracks.push({
      language,
      url,
      label: String(raw?.label || '').trim() || localeName(language),
      status: ['done', 'processing', 'failed'].includes(raw?.status) ? raw.status : 'done',
      sortOrder: tracks.length,
    });
  }

  const legacy = row.subtitleUrls || {};
  const entries = legacy instanceof Map ? [...legacy.entries()] : Object.entries(legacy);
  for (const [language, url] of entries) {
    const code = String(language || '').trim();
    const value = String(url || '').trim();
    if (!code || !value || seen.has(code)) continue;
    seen.add(code);
    tracks.push({
      language: code,
      url: value,
      label: localeName(code),
      status: 'done',
      sortOrder: tracks.length,
    });
  }

  return tracks;
}

export function subtitleSummary(row) {
  return rowToSubtitleTracks(row)
    .map((track) => track.label || track.language)
    .join(' / ');
}
