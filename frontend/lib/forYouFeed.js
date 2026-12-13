'use strict';
// L38：for-you 推荐流归一化（从 pages/for-you.js 抽出，便于跨端契约测试）。
// 保持与原实现逐字段一致；字幕字段透传见 forYouFeed.subtitles 契约测试。

export function normalizeReel(e) {
  const seriesDetails = e.movieSeriesDetails || {};
  const seriesId = e._id || seriesDetails._id;
  const movie = {
    _id: seriesId,
    name: e.movieSeriesName || seriesDetails.name || e.name,
    thumbnail: e.movieSeriesThumbnail || e.thumbnail,
    description: e.movieSeriesDescription || e.description,
  };
  const first = Array.isArray(e.videos) ? e.videos[0] : e.videos ?? (e.videoUrl ? e : null);
  const episodeNumber = first?.episodeNumber || e.currentEpisode || 1;
  return {
    _id: seriesId || first?._id || e._id,
    movieSeriesId: seriesId,
    movieSeriesName: movie.name,
    movieSeriesDescription: movie.description,
    totalVideos: e.totalVideos || e.totalEpisode || first?.totalVideos || 0,
    isAddedList: e.isAddedList ?? first?.isAddedList,
    // L38：字幕必须透传，否则 ReelSlide 的字幕选择器永远为空（推荐页不展示字幕）。
    subtitleUrls: first?.subtitleUrls || e.subtitleUrls || undefined,
    videos: first
      ? {
          _id: first._id,
          videoUrl: first.isLocked ? '' : first.videoUrl,
          isLocked: !!first.isLocked,
          videoImage: first.videoImage || movie.thumbnail || e.thumbnail,
          isLike: !!first.isLike,
          episodeNumber,
          subtitles: Array.isArray(first.subtitles) && first.subtitles.length ? first.subtitles : undefined,
          subtitleUrls: first.subtitleUrls || undefined,
        }
      : null,
    movie,
    name: movie.name,
    thumbnail: first?.videoImage || movie.thumbnail || e.thumbnail,
    videoUrl: first?.isLocked ? '' : first?.videoUrl,
    episodeNumber,
    description: movie.description || first?.description,
    episodePath: seriesId ? episodeHref({ ...movie, currentEpisode: episodeNumber }, episodeNumber) : '/',
  };
}

function episodeHref(movie, episode = 1) {
  const name = encodeURIComponent((movie?.name || movie?.movieSeriesName || 'movie').replace(/\s+/g, '-'));
  const id = movie?._id || movie?.movieSeriesId;
  return `/episodes/episode-${episode}-${name}-${id}`;
}

export function normalizeList(list = []) {
  return list.map(normalizeReel).filter((r) => r._id && r.videos?._id);
}
