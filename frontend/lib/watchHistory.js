// 本地记录按账户隔离，旧版没有归属信息的历史不自动并入其他用户。
function read(key) {
  try {
    const items = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function write(key, items) {
  try { localStorage.setItem(key, JSON.stringify(items.slice(0, 50))); }
  catch { /* 存储不可用不影响播放。 */ }
}

const historyKey = (userId) => 'LumeDrama_watch_history:' + (userId || 'guest');
const resumeKey = (userId) => 'LumeDrama_resume:' + (userId || 'guest');

export function getResumeTime(videoId, userId) {
  if (!videoId) return 0;
  const seconds = read(resumeKey(userId)).find((item) => item?.videoId === videoId)?.seconds;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export function saveResumeTime(videoId, userId, seconds, watchedAt) {
  const key = resumeKey(userId);
  const items = read(key).filter((item) => item?.videoId !== videoId);
  if (seconds > 0) items.unshift({ videoId, seconds });
  write(key, items);
  // 仅实际播放更新观看时间。点击历史卡片时导入云端断点，不计作新观看。
  if (watchedAt) {
    const rows = getWatchHistory(userId);
    const entry = rows.find((row) => row?.videoId === videoId);
    if (entry) {
      entry.watchedAt = watchedAt;
      write(historyKey(userId), rows);
    }
  }
}

export function getWatchHistory(userId) {
  return read(historyKey(userId));
}

export function addWatchHistory({ movieSeriesId, videoId, name, thumbnail, currentEpisode = 1, totalEpisodes }, userId) {
  if (!movieSeriesId) return;
  const rest = getWatchHistory(userId).filter((item) =>
    item?._id !== movieSeriesId && (!videoId || item?.videoId !== videoId));
  write(historyKey(userId), [
    {
      _id: movieSeriesId, videoId, name, thumbnail, currentEpisode, totalEpisodes,
      watchedAt: new Date().toISOString(),
      movieSeries: { _id: movieSeriesId, name, thumbnail },
    },
    ...rest,
  ]);
}

export default { getWatchHistory, addWatchHistory };
