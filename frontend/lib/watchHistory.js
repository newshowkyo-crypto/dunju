// 复刻原版模块 3340：本地观看历史（localStorage，最多 50 条）
const KEY = 'LumeDrama_watch_history';

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

export function getWatchHistory() {
  return read();
}

export function addWatchHistory({ movieSeriesId, name, thumbnail, currentEpisode = 1, totalEpisodes }) {
  if (!movieSeriesId) return;
  const rest = read().filter((item) => {
    const id = item?.movieSeries?._id || item._id;
    return id !== movieSeriesId;
  });
  const next = [
    {
      _id: movieSeriesId,
      name,
      thumbnail,
      currentEpisode,
      totalEpisodes,
      movieSeries: { _id: movieSeriesId, name, thumbnail },
    },
    ...rest,
  ];
  localStorage.setItem(KEY, JSON.stringify(next.slice(0, 50)));
}

export default { getWatchHistory, addWatchHistory };
