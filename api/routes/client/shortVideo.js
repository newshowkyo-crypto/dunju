const express = require('express');
const ShortVideo = require('../../models/ShortVideo');
const MovieSeries = require('../../models/MovieSeries');
const User = require('../../models/User');
const UserVideoList = require('../../models/UserVideoList');
const { recordCoin, recordUnlock, formatDate, genUniqueId } = require('../../utils/coin');
const UnlockHistory = require('../../models/UnlockHistory');
const CoinHistory = require('../../models/CoinHistory');
const Setting = require('../../models/Setting');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function toInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

// 对齐原版 shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=&userId=
// 返回：{ status, message, totalVideosCount, data: { _id, movieSeriesName,
//        movieSeriesDescription, movieSeriesThumbnail, movieSeriesMaxAdsForFreeView, videos } }
router.get('/loadMovieSeriesVideosForUser', clientOptionalAuth, async (req, res) => {
  try {
    const { movieSeriesId } = req.query;
    if (!movieSeriesId) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    // 对齐原版：非法 ObjectId 直接返回提示，不抛错
    if (!/^[a-f\d]{24}$/i.test(String(movieSeriesId))) {
      return res.json({
        status: false,
        message: 'Invalid movieSeriesId format. It must be a valid ObjectId.',
      });
    }
    const series = await MovieSeries.findById(movieSeriesId).lean();
    // 对齐原版：合法但不存在时返回 data:null、totalVideosCount:0
    if (!series) {
      return res.json({
        status: true,
        message: 'Retrieved videos from a specific movie series for the user.',
        totalVideosCount: 0,
        data: null,
      });
    }

    const videos = await ShortVideo.find({ 'movieSeries._id': movieSeriesId })
      .sort({ episodeNumber: 1 })
      .lean();
    const setting = await Setting.findOne();
    const freeEpisodes = setting?.freeEpisodesForNonVip ?? 2;
    const maxAds = series.maxAdsForFreeView ?? 0;

    const userId = req.query.userId || req.user?.id;
    let unlockedSet = new Set();
    let isVip = false;
    let coin = 0;
    let episodeUnlockAds = 0;
    if (userId) {
      const user = await User.findById(userId).lean();
      if (user) {
        isVip = !!(user.plan && user.planExpiry && new Date(user.planExpiry) > new Date());
        coin = user.coin ?? user.coins ?? 0;
        const rows = await UnlockHistory.find({
          user: userId,
          shortVideo: { $in: videos.map((v) => v._id) },
        }).select('shortVideo');
        unlockedSet = new Set(rows.map((r) => String(r.shortVideo)));
        // [推测] 原版按当日已用广告解锁次数限制每集解锁，此处按用户+当日统计
        episodeUnlockAds = await UnlockHistory.countDocuments({
          user: userId,
          unlockType: 'ad',
          createdAt: { $gte: startOfToday() },
        });
      }
    }

    // [补齐] 原版 /series/[id] 页面用 isAddedToList 决定「我的片单」按钮的选中态。
    // 注意：原版该剧集详情接口不回传分类（页面取 category?.name || categoryName 均为空，
    // 线上实测类型行不渲染），故复刻版也不回传，保持与原版一致。
    let isAddedToList = false;
    if (userId) {
      const added = await UserVideoList.findOne({ user: userId, movieSeries: movieSeriesId }).lean();
      isAddedToList = !!added;
    }

    // 线上原版实测（2026-11-14，春和景明 vipUnlock=true / 玫瑰荆棘 vipUnlock=false）：
    //   1) 整剧 vipUnlock 且当前用户非 VIP → 所有集数 isLocked=true，且 videoUrl 置空（不泄露地址）；
    //   2) 非 VIP 剧 → episodeNumber <= freeEpisodesForNonVip(线上为 2，即 0/1/2 集) 免费，
    //      其余集数 isLocked=true 但 videoUrl 照常回传；
    //   3) 用户已解锁过的集数一律 isLocked=false。
    const vipGated = !!series.vipUnlock && !isVip;
    const list = videos.map((v) => {
      const alreadyUnlocked = unlockedSet.has(String(v._id));
      const isLocked =
        !isVip &&
        !alreadyUnlocked &&
        (vipGated || v.episodeNumber > freeEpisodes);
      return {
        _id: v._id,
        episodeNumber: v.episodeNumber,
        videoImage: v.videoImage,
        videoUrl: vipGated ? '' : v.videoUrl,
        duration: v.duration,
        isLocked,
        coin: v.coin || 0,
        totalLikes: v.totalLikes || 0,
      };
    });

    res.json({
      status: true,
      message: 'Retrieved videos from a specific movie series for the user.',
      totalVideosCount: list.length,
      // [推测] 原版在顶层回传广告解锁上限与用户当日信息，供播放页直接使用
      movieSeriesMaxAdsForFreeView: maxAds,
      userInfo: { coin, episodeUnlockAds, isVip },
      data: {
        _id: series._id,
        movieSeriesName: series.name,
        movieSeriesDescription: series.description || '',
        movieSeriesThumbnail: series.thumbnail || '',
        movieSeriesMaxAdsForFreeView: maxAds,
        vipUnlock: !!series.vipUnlock,
        isAddedToList,
        videos: list,
      },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/getVideosGroupedByMovieSeries?start=&limit=5&userId=
// 返回：{ status, message, data: [{ _id, movieSeriesName, movieSeriesDescription,
//   movieSeriesThumbnail, isAddedList, totalAddedToList,
//   videos: {_id, episodeNumber, videoImage, videoUrl, isLocked, isLike, totalLikes},
//   totalLockedVideos, totalVideos }] }（原版不返回总数）
router.get('/getVideosGroupedByMovieSeries', clientOptionalAuth, async (req, res) => {
  try {
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 5);
    const userId = req.query.userId || req.user?.id;
    // 对齐原版：该接口必须带 userId，否则直接返回失败
    if (!userId) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    if (!/^[a-f\d]{24}$/i.test(String(userId))) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }

    const seriesList = await MovieSeries.find({ isActive: true })
      .sort({ createdAt: -1 })
      .skip(start - 1)
      .limit(limit)
      .lean();

    // [推测] 原版按用户维度统计：是否已加入列表 / 列表总人数 / 是否点赞
    const user = await User.findById(userId).lean();
    const likedVideoIds = new Set(
      (user?.likedVideos || []).map((v) => String(v.shortVideo)).filter(Boolean)
    );
    const listRows = await UserVideoList.find({ user: userId })
      .select('movieSeries')
      .lean();
    const mySeriesIds = new Set(
      listRows.map((r) => String(r.movieSeries)).filter((s) => s && s !== 'undefined')
    );
    const addedCounts = await UserVideoList.aggregate([
      { $match: { movieSeries: { $in: seriesList.map((s) => s._id) } } },
      { $group: { _id: '$movieSeries', total: { $sum: 1 } } },
    ]);
    const totalAddedMap = Object.fromEntries(
      addedCounts.map((a) => [String(a._id), a.total])
    );

    const data = [];
    for (const series of seriesList) {
      const videos = await ShortVideo.find({ 'movieSeries._id': series._id })
        .sort({ episodeNumber: 1 })
        .lean();
      const first = videos[0];
      data.push({
        _id: series._id,
        movieSeriesName: series.name,
        movieSeriesDescription: series.description || '',
        movieSeriesThumbnail: series.thumbnail || '',
        isAddedList: mySeriesIds.has(String(series._id)),
        totalAddedToList: totalAddedMap[String(series._id)] || 0,
        videos: first
          ? {
              _id: first._id,
              episodeNumber: first.episodeNumber,
              videoImage: first.videoImage || series.thumbnail,
              videoUrl: first.videoUrl,
              isLocked: !!first.isLocked,
              isLike: likedVideoIds.has(String(first._id)),
              totalLikes: first.totalLikes || 0,
            }
          : null,
        totalLockedVideos: videos.filter((v) => v.isLocked).length,
        totalVideos: videos.length,
      });
    }

    res.json({
      status: true,
      message: 'Retrieved grouped videos by movie series.',
      data,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/deductCoinForVideoView?userId=&shortVideoId=
router.post('/deductCoinForVideoView', clientUserAuth, async (req, res) => {
  try {
    const shortVideoId = req.body?.shortVideoId || req.query.shortVideoId;
    const video = await ShortVideo.findById(shortVideoId);
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });

    const user = await User.findById(req.user.id);
    const isVip = !!(user.plan && user.planExpiry && new Date(user.planExpiry) > new Date());

    if (isVip || !video.isLocked) {
      return res.json({ status: true, message: 'Free watch', userCoin: user.coin, data: { video } });
    }
    if (user.coin < video.coin) {
      return res.status(400).json({ status: false, message: 'Insufficient coins', userCoin: user.coin });
    }

    user.coins -= video.coin;
    await user.save();

    await recordCoin({
      userId: user._id,
      coin: -video.coin,
      type: CoinHistory.COIN_TYPE.UNLOCK_VIDEO,
      videoId: video._id,
      movieSeries: video.movieSeries?._id || null,
    });
    await recordUnlock({
      userId: user._id,
      shortVideo: video._id,
      coinSpent: video.coin,
      unlockType: 'coin',
    });

    res.json({ status: true, message: 'Unlocked', userCoin: user.coin, data: { video } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/viewAdToUnlockVideo?userId=&movieWebseriesId=&shortVideoId=
router.post('/viewAdToUnlockVideo', clientUserAuth, async (req, res) => {
  try {
    const shortVideoId = req.body?.shortVideoId || req.query.shortVideoId;
    const video = await ShortVideo.findById(shortVideoId);
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });

    const already = await UnlockHistory.findOne({ user: req.user.id, shortVideo: video._id });
    if (!already) {
      await recordUnlock({
        userId: req.user.id,
        shortVideo: video._id,
        coinSpent: 0,
        unlockType: 'ad',
      });
    }

    const user = await User.findById(req.user.id);
    res.json({ status: true, message: 'Unlocked by ad', userCoin: user.coin, data: { video } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/unlockEpisodesAutomatically?userId=&shortVideoIds=
router.post('/unlockEpisodesAutomatically', clientUserAuth, async (req, res) => {
  try {
    const { shortVideoIds } = req.body;
    const user = await User.findById(req.user.id);
    const isVip = !!(user.plan && user.planExpiry && new Date(user.planExpiry) > new Date());

    if (isVip) {
      return res.json({ status: true, message: 'VIP free', userCoin: user.coin, data: { unlocked: shortVideoIds } });
    }

    const videos = await ShortVideo.find({ _id: { $in: shortVideoIds } });
    const totalCost = videos.reduce((sum, v) => sum + (v.isLocked ? v.coin : 0), 0);
    if (user.coin < totalCost) {
      return res.status(400).json({ status: false, message: 'Insufficient coins', userCoin: user.coin, data: { required: totalCost } });
    }

    user.coins -= totalCost;
    await user.save();

    await recordCoin({
      userId: user._id,
      coin: -totalCost,
      type: CoinHistory.COIN_TYPE.AUTO_UNLOCK,
    });
    await UnlockHistory.insertMany(
      videos.map((v) => ({
        user: user._id,
        shortVideo: v._id,
        coinSpent: v.coin,
        unlockType: 'auto',
        uniqueId: genUniqueId(),
        date: formatDate(),
      }))
    );

    res.json({ status: true, message: 'Unlocked', userCoin: user.coin, data: { coins: user.coin, unlocked: shortVideoIds } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 自动解锁偏好（原版 PATCH unlockEpisodesAuto?userId=&movieWebseriesId=&shortVideoId=&type=）
// [推测] 原版将该偏好持久化到用户维度；此处记录审计日志，前端同时写入 localStorage
router.patch('/unlockEpisodesAuto', clientUserAuth, async (req, res) => {
  try {
    const { userId, movieWebseriesId, shortVideoId, type } = req.query;
    console.log(`[AutoUnlock] user=${userId} series=${movieWebseriesId} video=${shortVideoId} type=${type}`);
    res.json({ status: true, message: 'Success', data: { autoUnlock: String(type) === 'true' } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/likeOrDislikeOfVideo?userId=&videoId=
// 语义：切换点赞；若显式传入 isLike 则置为指定状态
router.post('/likeOrDislikeOfVideo', clientUserAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.body?.userId || req.user.id;
    const shortVideoId =
      req.body?.shortVideoId || req.query.videoId || req.query.shortVideoId;
    if (!shortVideoId || !/^[a-f\d]{24}$/i.test(String(shortVideoId))) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    const video = await ShortVideo.findById(shortVideoId).lean();
    if (!video) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    const user = await User.findById(userId);
    if (!user) {
      return res.json({ status: false, message: 'User not found.' });
    }
    if (!Array.isArray(user.likedVideos)) user.likedVideos = [];
    const idx = user.likedVideos.findIndex(
      (l) => String(l.shortVideo) === String(shortVideoId)
    );
    const liked = idx >= 0;
    // 显式指定状态时以传入值为准，否则切换
    const nextIsLike = typeof req.body?.isLike === 'boolean' ? req.body.isLike : !liked;
    if (nextIsLike === liked) {
      return res.json({
        status: true,
        message: 'Success',
        data: { isLike: liked, totalLikes: video.totalLikes || 0 },
      });
    }
    if (nextIsLike) user.likedVideos.push({ shortVideo: shortVideoId });
    else user.likedVideos.splice(idx, 1);
    await user.save();
    const totalLikes = await User.countDocuments({
      'likedVideos.shortVideo': shortVideoId,
    });
    await ShortVideo.updateOne({ _id: shortVideoId }, { totalLikes });
    res.json({
      status: true,
      message: 'Success',
      data: { isLike: nextIsLike, totalLikes },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
