const express = require('express');
const mongoose = require('mongoose');
const WatchHistory = require('../../models/WatchHistory');
const ShortVideo = require('../../models/ShortVideo');
const MovieSeries = require('../../models/MovieSeries');
const User = require('../../models/User');
const Setting = require('../../models/Setting');
const UnlockHistory = require('../../models/UnlockHistory');
const { resolveRequestMarketRegion } = require('../../services/market-region');
const { projectVideo, SERIES_POLICY_FIELDS } = require('../../services/playback-policy');
const { clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 watchHistory/handleWatchHistoryCreation?userId=&videoId=&currentWatchTime=
router.post('/handleWatchHistoryCreation', clientUserAuth, async (req, res) => {
  try {
    const videoId = req.query.videoId || req.body?.videoId || req.body?.shortVideoId;
    if (!videoId) {
      return res.status(400).json({ status: false, message: 'videoId required' });
    }
    if (!mongoose.isObjectIdOrHexString(videoId)) {
      return res.status(400).json({ status: false, message: 'Invalid videoId' });
    }
    const raw = req.query.currentWatchTime ?? req.body?.currentWatchTime ?? 0;
    const currentWatchTime = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    if (!Number.isFinite(currentWatchTime) || currentWatchTime < 0) {
      return res.status(400).json({ status: false, message: 'Invalid currentWatchTime' });
    }

    const video = await ShortVideo.findById(videoId).select('movieSeries._id').lean();
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });
    await WatchHistory.findOneAndUpdate(
      { user: req.user.id, shortVideo: videoId },
      {
        watchedAt: new Date(),
        currentWatchTime,
        movieSeries: video.movieSeries?._id || null,
      },
      { upsert: true, new: true }
    );
    res.json({ status: true, message: 'Watch history saved' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 复刻扩展：观看历史列表
router.get('/getWatchHistory', clientUserAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const start = Math.max(1, parseInt(req.query.start, 10) || 1);
    const [data, total, viewer] = await Promise.all([
      WatchHistory.find({ user: req.user.id })
        .populate('shortVideo', 'movieSeries._id episodeNumber videoImage videoUrl duration isLocked coin totalLikes releaseDate')
        .sort({ watchedAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      WatchHistory.countDocuments({ user: req.user.id }),
      User.findById(req.user.id).select('plan planExpiry').lean(),
    ]);

    // L20：历史列表复用统一授权投影——VIP 到期或内容下线路径后不再返回媒体地址
    const videoIds = data
      .map((r) => r.shortVideo)
      .filter((v) => v != null)
      .map((v) => String(v._id));
    // 视频可能已经换剧，展示和授权必须使用同一份当前剧集资料。
    const seriesIdOf = (row) => row.shortVideo?.movieSeries?._id || row.movieSeries;
    const seriesIds = [...new Set(data.map(seriesIdOf).filter(Boolean).map(String))];
    const [setting, unlockRows, seriesDocs] = await Promise.all([
      Setting.findOne().lean(),
      videoIds.length
        ? UnlockHistory.find({ user: req.user.id, shortVideo: { $in: videoIds } }).select('shortVideo').lean()
        : [],
      seriesIds.length
        ? MovieSeries.find({ _id: { $in: seriesIds } })
            .select(`name thumbnail ${SERIES_POLICY_FIELDS}`)
            .lean()
        : [],
    ]);
    const unlockedSet = new Set(unlockRows.map((r) => String(r.shortVideo)));
    const seriesMap = new Map(seriesDocs.map((s) => [String(s._id), s]));
    const region = resolveRequestMarketRegion(req).region;
    for (const row of data) {
      const seriesId = seriesIdOf(row);
      const series = seriesMap.get(String(seriesId));
      row.movieSeries = series ? { _id: series._id, name: series.name, thumbnail: series.thumbnail } : null;
      if (!row.shortVideo) continue;
      delete row.shortVideo.movieSeries;
      if (seriesId && !series) {
        row.shortVideo.videoUrl = '';
        row.shortVideo.isLocked = true;
        continue;
      }
      const projected = projectVideo(row.shortVideo, {
        user: viewer,
        series,
        setting,
        unlockedVideoIds: [...unlockedSet],
        region,
      });
      row.shortVideo.videoUrl = projected.videoUrl;
      row.shortVideo.isLocked = projected.isLocked;
    }
    res.json({ status: true, message: 'Success', data, total });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
