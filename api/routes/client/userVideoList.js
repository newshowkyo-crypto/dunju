const express = require('express');
const UserVideoList = require('../../models/UserVideoList');
const MovieSeries = require('../../models/MovieSeries');
const { clientUserAuth } = require('../../middlewares/auth');

const router = express.Router();

// 对齐原版 userVideoList/getAllVideosAddedToMyListByUser?userId=
// L14：片单属于私有数据——必须登录且只读会话主体；旧链接的 userId 参数被忽略。
// 返回：{ status, message, data: [{ _id, name, thumbnail, description, isAddedToList:true }] }
router.get('/getAllVideosAddedToMyListByUser', clientUserAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const rows = await UserVideoList.find({ user: userId })
      .populate({
        path: 'movieSeries',
        select: 'name thumbnail description language category views totalShortVideos',
      })
      .sort({ createdAt: -1 })
      .lean();

    const data = rows
      .filter((r) => r.movieSeries)
      .map((r) => ({
        ...r.movieSeries,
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
    const query = { user: userId };
    if (movieSeriesId) query.movieSeries = movieSeriesId;
    if (shortVideoId) query.shortVideo = shortVideoId;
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
