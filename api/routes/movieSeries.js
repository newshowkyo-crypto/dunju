const express = require('express');
const MovieSeries = require('../models/MovieSeries');
const ShortVideo = require('../models/ShortVideo');
const Category = require('../models/Category');
const { validId, parsePage } = require('../lib/read-policy');
const { adminAuth } = require('../middlewares/auth');
// L36：本地化与发布字段口径
const {
  applyLocalizedInput,
  buildLocalizedPreview,
  pickLocalizedList,
  normalizeLocale,
  resolveRequestLocale,
} = require('../lib/localized');
const { normalizeRegions } = require('../services/region-policy');

const router = express.Router();
router.use(adminAuth);
router.use((req, res, next) => {
  if (req.body?.publishAt && Number.isNaN(Date.parse(req.body.publishAt))) {
    return res.status(400).json({ status: false, message: 'Invalid publication time' });
  }
  next();
});

// 发布/地区/撤下字段白名单（防止后台误传任意字段）
function applyPublishingInput(body = {}) {
  if (!body || typeof body !== 'object') return body;
  if (body.publishAt !== undefined) {
    const d = body.publishAt ? new Date(body.publishAt) : null;
    body.publishAt = d && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (body.allowedRegions !== undefined) {
    const list = Array.isArray(body.allowedRegions)
      ? body.allowedRegions
      : String(body.allowedRegions || '').split(',');
    body.allowedRegions = normalizeRegions(list);
  }
  if (body.takedownStatus !== undefined) {
    body.takedownStatus = body.takedownStatus === 'takedown' ? 'takedown' : 'published';
    if (body.takedownStatus === 'takedown' && !body.takedownAt) body.takedownAt = new Date();
    if (body.takedownStatus === 'published') body.takedownAt = null;
  }
  return body;
}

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
    // L36/L37：与 createContent 同口径，保存时派生 languages / searchIndex。
    const body = applyPublishingInput(applyLocalizedInput(req.body || {}));
    if (body.categoryId) {
      const cat = validId(body.categoryId) && await Category.findOne({ _id: body.categoryId, isActive: true });
      if (!cat) return res.status(400).json({ status: false, message: 'Category unavailable' });
      body.category = cat.name;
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
    const body = applyPublishingInput(applyLocalizedInput(req.body || {}));
    // L37：走 save() 触发 pre-save 派生钩子；findOneAndUpdate 不会执行该钩子。
    const doc = await MovieSeries.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ status: false, message: 'Movie series not found' });
    }
    const { _id, movieWebseriesId, ...rest } = body;
    if (body.categoryId) {
      const cat = validId(body.categoryId) && await Category.findById(body.categoryId);
      if (!cat || (!cat.isActive && !cat._id.equals(doc.categoryId))) {
        return res.status(400).json({ status: false, message: 'Category unavailable' });
      }
      rest.category = cat.name;
    }
    doc.set(rest);
    const data = await doc.save();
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
    const { start, limit } = parsePage(req.query, { defaultLimit: 20 });
    const filter = {};
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
    if (search) {
      const literal = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: literal }, { category: literal }];
      if (validId(search)) filter.$or.push({ _id: search });
    }
    const now = new Date();
    if (req.query.state === 'takedown') filter.takedownStatus = 'takedown';
    if (['inactive', 'scheduled', 'active'].includes(req.query.state)) {
      filter.takedownStatus = { $ne: 'takedown' };
      filter.isActive = req.query.state !== 'inactive';
      if (filter.isActive) {
        const publication = { $ifNull: ['$publishAt', '$releaseDate'] };
        filter.$expr = req.query.state === 'scheduled' ? { $gt: [publication, now] } : { $lte: [publication, now] };
      }
    }
    const [total, data] = await Promise.all([
      MovieSeries.countDocuments(filter),
      MovieSeries.find(filter).sort({ createdAt: -1, _id: -1 }).skip((start - 1) * limit).limit(limit),
    ]);
    const counts = await ShortVideo.aggregate([
      { $match: { 'movieSeries._id': { $in: data.map((m) => m._id) } } },
      { $group: { _id: '$movieSeries._id', count: { $sum: 1 } } },
    ]);
    const bySeries = new Map(counts.map((entry) => [String(entry._id), entry.count]));
    const result = data.map((m) => {
      const count = bySeries.get(String(m._id)) || 0;
      // 保留分语言 Map 字段供编辑页回读。
      return { ...m.toJSON(), videoCount: count, totalShortVideos: count };
    });
    res.json({ status: true, message: 'Success', total, data: result });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：createContent
router.post('/createContent', async (req, res) => {
  try {
    const body = applyPublishingInput(applyLocalizedInput(req.body || {}));
    const { categoryId } = body;
    if (categoryId) {
      const cat = validId(categoryId) && await Category.findOne({ _id: categoryId, isActive: true });
      if (!cat) return res.status(400).json({ status: false, message: 'Category unavailable' });
      body.category = cat.name;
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
    const body = applyPublishingInput(applyLocalizedInput(req.body || {}));
    const id = body.movieWebseriesId || body._id;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const { categoryId, category, _id, movieWebseriesId, ...rest } = body;
    // L37：走 save() 触发 pre-save 派生钩子。
    const doc = await MovieSeries.findById(id);
    if (!doc) return res.json({ status: false, message: 'Oops ! Content not found!' });
    if (categoryId) {
      const cat = validId(categoryId) && await Category.findById(categoryId);
      if (!cat || (!cat.isActive && !cat._id.equals(doc.categoryId))) {
        return res.status(400).json({ status: false, message: 'Category unavailable' });
      }
      rest.categoryId = cat._id;
      rest.category = cat.name;
    } else if (category) {
      rest.category = category;
    }
    doc.set(rest);
    const data = await doc.save();
    res.json({ status: true, message: 'Content updated successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// L36 后台本地化预览：复用客户端同一回退链，标注命中来源（exact / same-primary / fallback:* / legacy）
router.get('/previewLocalized', async (req, res) => {
  try {
    const id = req.query.movieWebseriesId || req.query._id;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const movie = await MovieSeries.findById(id);
    if (!movie) return res.status(404).json({ status: false, message: 'Content not found' });
    const locale = normalizeLocale(req.query.locale) || resolveRequestLocale(req);
    const preview = buildLocalizedPreview(movie, locale, [
      'name',
      'description',
      'thumbnail',
      'banner',
    ]);
    const aliases = pickLocalizedList(movie.aliasesLocalized, preview.locale);
    preview.fields.aliases = {
      value: aliases,
      source: aliases.length ? 'resolved' : 'default-empty',
    };
    preview.publishing = {
      publishAt: movie.publishAt || null,
      allowedRegions: normalizeRegions(movie.allowedRegions),
      takedownStatus: movie.takedownStatus || 'published',
    };
    res.json({ status: true, message: 'Localized preview', data: preview });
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
