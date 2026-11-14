const express = require('express');
const WatchHistory = require('../../models/WatchHistory');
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
        .populate('shortVideo', 'episodeNumber videoImage videoUrl duration')
        .populate('movieSeries', 'name thumbnail')
        .sort({ watchedAt: -1 })
        .skip((start - 1) * limit)
        .limit(limit)
        .lean(),
      WatchHistory.countDocuments({ user: req.user.id }),
    ]);
    res.json({ status: true, message: 'Success', data, total });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
