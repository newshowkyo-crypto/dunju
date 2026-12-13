const express = require('express');
const WatchHistory = require('../../models/WatchHistory');
const MovieSeries = require('../../models/MovieSeries');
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
    const currentWatchTime = Number(
      req.query.currentWatchTime || req.body?.currentWatchTime || 0
    );
    if (!videoId) {
      return res.status(400).json({ status: false, message: 'videoId required' });
    }

    const video = await require('../../models/ShortVideo').findById(videoId).lean();
    await WatchHistory.findOneAndUpdate(
      { user: req.user.id, shortVideo: videoId },
      {
        watchedAt: new Date(),
        currentWatchTime,
        movieSeries: video?.movieSeries?._id || null,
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
    const [data, total] = await Promise.all([
      WatchHistory.find({ user: req.user.id })
        .populate('shortVideo', 'episodeNumber videoImage videoUrl duration isLocked coin totalLikes releaseDate')
        .populate('movieSeries', 'name thumbnail')
        .sort({ watchedAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      WatchHistory.countDocuments({ user: req.user.id }),
    ]);

    // L20：历史列表复用统一授权投影——VIP 到期或内容下线路径后不再返回媒体地址
    const videoIds = data
      .map((r) => r.shortVideo)
      .filter((v) => v != null)
      .map((v) => String(v._id));
    const seriesIds = [
      ...new Set(
        data
          .map((r) => (r.movieSeries?._id ? r.movieSeries._id : r.movieSeries))
          .filter((v) => v != null)
          .map(String)
      ),
    ];
    const [setting, unlockRows, seriesDocs] = await Promise.all([
      Setting.findOne().lean(),
      videoIds.length
        ? UnlockHistory.find({ user: req.user.id, shortVideo: { $in: videoIds } }).select('shortVideo').lean()
        : [],
      seriesIds.length
        ? MovieSeries.find({ _id: { $in: seriesIds } })
            .select(SERIES_POLICY_FIELDS)
            .lean()
        : [],
    ]);
    const unlockedSet = new Set(unlockRows.map((r) => String(r.shortVideo)));
    const seriesMap = new Map(seriesDocs.map((s) => [String(s._id), s]));
    const region = resolveRequestMarketRegion(req).region;
    for (const row of data) {
      if (!row.shortVideo) continue;
      const seriesId = row.movieSeries?._id ? row.movieSeries._id : row.movieSeries;
      const projected = projectVideo(row.shortVideo, {
        user: req.user,
        series: seriesMap.get(String(seriesId)) || null,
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
