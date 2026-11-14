const express = require('express');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const { adminAuth } = require('../middlewares/auth');

const router = express.Router();
router.use(adminAuth);

// 列表
router.get('/get', async (req, res) => {
  try {
    const { limit = 10, page = 1, search = '' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);
    const filter = search ? { name: { $regex: search, $options: 'i' } } : {};
    const total = await MovieSeries.countDocuments(filter);
    const data = await MovieSeries.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit));
    res.json({ status: true, message: 'Success', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 全部
router.get('/getAll', async (req, res) => {
  try {
    const data = await MovieSeries.find({ isActive: true }).sort({ createdAt: -1 });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 详情
router.get('/getById/:id', async (req, res) => {
  try {
    const data = await MovieSeries.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/store', async (req, res) => {
  try {
    const body = req.body;
    if (body.categoryId) {
      const Category = require('../models/Category');
      const cat = await Category.findById(body.categoryId);
      body.category = cat ? cat.name : '';
    }
    const data = await MovieSeries.create(body);
    res.json({ status: true, message: 'Movie series created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.put('/update/:id', async (req, res) => {
  try {
    const body = req.body;
    if (body.categoryId) {
      const Category = require('../models/Category');
      const cat = await Category.findById(body.categoryId);
      body.category = cat ? cat.name : '';
    }
    const data = await MovieSeries.findByIdAndUpdate(req.params.id, body, { new: true });
    res.json({ status: true, message: 'Movie series updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/delete/:id', async (req, res) => {
  try {
    await MovieSeries.findByIdAndDelete(req.params.id);
    await ShortVideo.deleteMany({ 'movieSeries._id': req.params.id });
    res.json({ status: true, message: 'Movie series deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 获取剧集内容（含视频数）—— 原版合约 fetchAllMediaContent?start=&limit= → {status,message,data,total}
router.get('/fetchAllMediaContent', async (req, res) => {
  try {
    const start = Math.max(1, Number(req.query.start) || 1);
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const total = await MovieSeries.countDocuments();
    const data = await MovieSeries.find().sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit);
    const result = await Promise.all(
      data.map(async (m) => {
        const count = await ShortVideo.countDocuments({ 'movieSeries._id': m._id });
        return { ...m.toObject(), videoCount: count, totalShortVideos: count };
      })
    );
    res.json({ status: true, message: 'Success', total, data: result });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：createContent
router.post('/createContent', async (req, res) => {
  try {
    const body = req.body || {};
    const { categoryId, category } = body;
    if (categoryId && !category) {
      const Category = require('../models/Category');
      const cat = await Category.findById(categoryId);
      body.category = cat ? cat.name : '';
    }
    const data = await MovieSeries.create(body);
    res.json({ status: true, message: 'Content created successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：updateContent
router.put('/updateContent', async (req, res) => {
  try {
    const body = req.body || {};
    const id = body.movieWebseriesId || body._id;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const { categoryId, category, ...rest } = body;
    if (categoryId && !category) {
      const Category = require('../models/Category');
      const cat = await Category.findById(categoryId);
      rest.category = cat ? cat.name : '';
    } else if (category) {
      rest.category = category;
    }
    const data = await MovieSeries.findByIdAndUpdate(id, rest, { new: true });
    res.json({ status: true, message: 'Content updated successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：toggleActiveStatus?movieWebseriesId=
router.put('/toggleActiveStatus', async (req, res) => {
  try {
    const id = req.query.movieWebseriesId;
    const movie = await MovieSeries.findById(id);
    if (!movie) return res.json({ status: false, message: 'Content not found' });
    movie.isActive = !movie.isActive;
    await movie.save();
    res.json({ status: true, message: 'Status updated successfully.', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：toggleAutoAnimateBanner?movieWebseriesId=
router.put('/toggleAutoAnimateBanner', async (req, res) => {
  try {
    const id = req.query.movieWebseriesId;
    const movie = await MovieSeries.findById(id);
    if (!movie) return res.json({ status: false, message: 'Content not found' });
    movie.isAutoAnimateBanner = !movie.isAutoAnimateBanner;
    await movie.save();
    res.json({ status: true, message: 'Status updated successfully.', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：toggleTrendingStatus?movieWebseriesId=
router.put('/toggleTrendingStatus', async (req, res) => {
  try {
    const id = req.query.movieWebseriesId;
    const movie = await MovieSeries.findById(id);
    if (!movie) return res.json({ status: false, message: 'Content not found' });
    movie.isTrending = !movie.isTrending;
    await movie.save();
    res.json({ status: true, message: 'Status updated successfully.', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：removeMovieSeries?movieWebseriesId=
router.delete('/removeMovieSeries', async (req, res) => {
  try {
    const id = req.query.movieWebseriesId;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    await MovieSeries.findByIdAndDelete(id);
    await ShortVideo.deleteMany({ 'movieSeries._id': id });
    res.json({ status: true, message: 'Content removed successfully.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 切换启用（兼容路径参数与 movieWebseriesId 查询参数）
router.put('/toggleActiveStatus/:id', async (req, res) => {
  try {
    const movie = await MovieSeries.findById(req.params.id);
    if (!movie) return res.status(404).json({ status: false, message: 'Not found' });
    movie.isActive = !movie.isActive;
    await movie.save();
    res.json({ status: true, message: 'Updated', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 切换热门
router.put('/toggleTrendingStatus/:id', async (req, res) => {
  try {
    const movie = await MovieSeries.findById(req.params.id);
    if (!movie) return res.status(404).json({ status: false, message: 'Not found' });
    movie.isTrending = !movie.isTrending;
    await movie.save();
    res.json({ status: true, message: 'Updated', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 切换自动轮播
router.put('/toggleAutoAnimateBanner/:id', async (req, res) => {
  try {
    const movie = await MovieSeries.findById(req.params.id);
    if (!movie) return res.status(404).json({ status: false, message: 'Not found' });
    movie.isAutoAnimateBanner = !movie.isAutoAnimateBanner;
    await movie.save();
    res.json({ status: true, message: 'Updated', data: movie });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
