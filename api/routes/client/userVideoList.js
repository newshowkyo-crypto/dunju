const express = require('express');
const UserVideoList = require('../../models/UserVideoList');
const mongoose = require('mongoose');
const { resolveRequestLocale, pickLocalized } = require('../../lib/localized');
const { clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 userVideoList/getAllVideosAddedToMyListByUser?userId=
// L14：片单属于私有数据——必须登录且只读会话主体；旧链接的 userId 参数被忽略。
// 返回：{ status, message, data: [{ _id, name, thumbnail, description, isAddedToList:true }] }
router.get('/getAllVideosAddedToMyListByUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    res.set('Cache-Control', 'private, no-store');
    const locale = resolveRequestLocale(req);
    const rows = await UserVideoList.find({ user: userId })
      .populate({
        path: 'movieSeries',
        select: 'name thumbnail description language category views totalShortVideos vipUnlock nameLocalized thumbnailLocalized descriptionLocalized',
      })
      .sort({ createdAt: -1 })
      .lean();

    const seen = new Set();
    const data = rows
      .filter((r) => {
        const id = String(r.movieSeries?._id || '');
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((r) => ({
        ...r.movieSeries,
        localized: {
          name: pickLocalized(r.movieSeries, 'name', locale).value,
          description: pickLocalized(r.movieSeries, 'description', locale).value,
          thumbnail: pickLocalized(r.movieSeries, 'thumbnail', locale).value,
        },
        _id: r.movieSeries._id,
        isAddedToList: true,
      }));
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 userVideoList/videoAddedToMyListByUser?userId=&movieSeriesId=
// L14：写操作目标同样固定为会话主体，忽略请求传入 userId（防止向他人片单写入）。
router.post('/videoAddedToMyListByUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const movieSeriesId = req.query.movieSeriesId || req.body?.movieSeriesId;
    const shortVideoId = req.query.shortVideoId || req.body?.shortVideoId;
    if (!movieSeriesId && !shortVideoId) {
      return res.status(400).json({ status: false, message: 'movieSeriesId or shortVideoId is required' });
    }
    if ([movieSeriesId, shortVideoId].some((id) => id && !mongoose.isObjectIdOrHexString(id))) {
      return res.status(400).json({ status: false, message: 'Invalid content id' });
    }
    const query = { user: userId };
    if (movieSeriesId) query.movieSeries = movieSeriesId;
    if (shortVideoId) query.shortVideo = shortVideoId;
    // New clients send the desired state. A retried removal cannot add the title back.
    if (movieSeriesId && !shortVideoId && typeof req.body?.inList === 'boolean') {
      const inList = req.body.inList;
      if (inList) await UserVideoList.updateOne(query, { $setOnInsert: query }, { upsert: true });
      else await UserVideoList.deleteMany(query);
      return res.json({ status: true, data: { inList } });
    }
    const existing = await UserVideoList.findOne(query);
    if (existing) {
      await UserVideoList.findByIdAndDelete(existing._id);
      return res.json({ status: true, message: 'Removed from list', data: { inList: false } });
    }
    const item = await UserVideoList.create({
      user: userId,
      shortVideo: shortVideoId || null,
      movieSeries: movieSeriesId || null,
    });
    res.json({ status: true, message: 'Added to list', data: { inList: true, item } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
