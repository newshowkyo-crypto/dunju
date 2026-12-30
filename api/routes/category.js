const express = require('express');
const Category = require('../models/Category');
const MovieSeries = require('../models/MovieSeries');
const { validId, parsePage } = require('../lib/read-policy');
const { adminAuth } = require('../middlewares/auth');
// L36：分类名本地化
const {
  applyLocalizedInput,
  buildLocalizedPreview,
  normalizeLocale,
  resolveRequestLocale,
  DEFAULT_LOCALE,
} = require('../lib/localized');

const router = express.Router();
router.use(adminAuth);

// 列表
router.get('/get', async (req, res) => {
  try {
    const { limit = 10, page = 1, search = '' } = req.query;
    const skip = (Number(page) - 1) * Number(limit);
    const filter = search ? { name: { $regex: search, $options: 'i' } } : {};
    const total = await Category.countDocuments(filter);
    const data = await Category.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit));
    res.json({ status: true, message: 'Success', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：fetchCategory?start=&limit= → {status,message,data,total}
router.get('/fetchCategory', async (req, res) => {
  try {
    const { start, limit } = parsePage(req.query, { defaultLimit: 20 });
    const total = await Category.countDocuments();
    const data = await Category.find().sort({ createdAt: -1, _id: -1 }).skip((start - 1) * limit).limit(limit).lean();
    const counts = await MovieSeries.aggregate([
      { $match: { categoryId: { $in: data.map((c) => c._id) } } },
      { $group: { _id: '$categoryId', count: { $sum: 1 } } },
    ]);
    const linked = new Map(counts.map((row) => [String(row._id), row.count]));
    for (const row of data) row.totalMovies = linked.get(String(row._id)) || 0;
    res.json({ status: true, message: 'Success', total, data, defaultLocale: DEFAULT_LOCALE });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：createCategory {name}
router.post('/createCategory', async (req, res) => {
  try {
    const body = applyLocalizedInput({ name: req.body?.name, nameLocalized: req.body?.nameLocalized });
    const name = typeof body.name === 'string' && body.name.trim();
    if (!name) return res.json({ status: false, message: 'Please enter name' });
    const uniqueId = '#CAT' + Math.floor(100000 + Math.random() * 900000);
    const data = await Category.create({ ...body, name, uniqueId, isActive: req.body.isActive !== false });
    res.json({ status: true, message: 'Category created successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：updateCategory?categoryId=&name=
async function updateCategory(req, res) {
  try {
    const categoryId = req.params.id || req.query.categoryId;
    const name = req.query.name ?? req.body?.name;
    const patch = req.body?.nameLocalizedPatch;
    if (patch !== undefined && (
      !patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length ||
      req.body.nameLocalized !== undefined || Object.entries(patch).some(([key, value]) =>
        key === DEFAULT_LOCALE || normalizeLocale(key) !== key || typeof value !== 'string')
    )) {
      return res.status(400).json({ status: false, message: 'Invalid category translations' });
    }
    const needsName = name !== undefined || patch === undefined;
    if (!validId(categoryId) || (needsName && (typeof name !== 'string' || !name.trim()))) {
      return res.status(400).json({ status: false, message: 'Invalid category' });
    }
    const data = await Category.findById(categoryId);
    if (!data) return res.status(404).json({ status: false, message: 'Category not found' });
    if (req.body?.nameLocalized != null) {
      // 兼容旧客户端整体替换译名。新版编辑器只提交改过的语种。
      data.set(applyLocalizedInput({ nameLocalized: { ...req.body.nameLocalized, [DEFAULT_LOCALE]: name.trim() } }));
    } else {
      data.nameLocalized ??= {};
      if (name !== undefined) {
        data.name = name.trim();
        data.nameLocalized.set(DEFAULT_LOCALE, data.name);
      }
      for (const [key, value] of Object.entries(patch || {})) {
        if (value.trim()) data.nameLocalized.set(key, value.trim());
        else data.nameLocalized.delete(key);
      }
    }
    if (typeof req.body?.isActive === 'boolean') data.isActive = req.body.isActive;
    await data.save();
    // Lists and legacy clients also read the cached category name.
    if (name !== undefined) {
      await MovieSeries.updateMany({ categoryId, category: { $ne: data.name } }, { $set: { category: data.name } });
    }
    res.json({ status: true, message: 'Category updated successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
}
router.put('/updateCategory', updateCategory);

// L36 后台分类名本地化预览
router.get('/previewLocalized', async (req, res) => {
  try {
    const id = req.query.categoryId || req.query._id;
    if (!id) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    const category = await Category.findById(id);
    if (!category) return res.status(404).json({ status: false, message: 'Category not found' });
    const locale = normalizeLocale(req.query.locale) || resolveRequestLocale(req);
    const preview = buildLocalizedPreview(category, locale, ['name']);
    res.json({ status: true, message: 'Localized preview', data: preview });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：deleteCategory?categoryId=
async function removeCategory(req, res) {
  try {
    const categoryId = req.params.id || req.query.categoryId;
    if (!validId(categoryId)) return res.status(400).json({ status: false, message: 'Invalid category' });
    if (await MovieSeries.exists({ categoryId })) {
      return res.status(409).json({ status: false, code: 'CATEGORY_IN_USE', message: 'Move linked titles first' });
    }
    if (!await Category.findByIdAndDelete(categoryId)) {
      return res.status(404).json({ status: false, message: 'Category not found' });
    }
    res.json({ status: true, message: 'Category deleted successfully.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
}
router.delete('/deleteCategory', removeCategory);

// 原版合约：modifyActiveState?categoryId=（切换 isActive）
router.put('/modifyActiveState', async (req, res) => {
  try {
    const { categoryId } = req.query;
    const data = await Category.findById(categoryId);
    if (!data) return res.json({ status: false, message: 'Category not found' });
    data.isActive = !data.isActive;
    await data.save();
    res.json({ status: true, message: 'Category updated successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 全部（下拉用）
router.get('/getAll', async (req, res) => {
  try {
    const data = await Category.find({ isActive: true }).sort({ name: 1 });
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 影片分类下拉（原版返回 filmsActiveCategory，同时兼容 label/value）
router.get('/getFilmCategoryOptions', async (req, res) => {
  try {
    const data = await Category.find({ isActive: true }).select('name');
    const options = data.map((c) => ({ _id: c._id, name: c.name, label: c.name, value: c._id }));
    res.json({ status: true, message: 'Success', data: options });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 详情
router.get('/getById/:id', async (req, res) => {
  try {
    const data = await Category.findById(req.params.id);
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 新增
router.post('/store', async (req, res) => {
  try {
    const { name } = req.body;
    const uniqueId = '#CAT' + Math.floor(100000 + Math.random() * 900000);
    const data = await Category.create({ name, uniqueId });
    res.json({ status: true, message: 'Category created', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 更新
router.put('/update/:id', updateCategory);

// 删除
router.delete('/delete/:id', removeCategory);

// 启用开关
router.put('/modifyActiveState/:id', async (req, res) => {
  try {
    const isActive = req.body?.isActive;
    if (!validId(req.params.id) || typeof isActive !== 'boolean') {
      return res.status(400).json({ status: false, message: 'Invalid category or state' });
    }
    const data = await Category.findByIdAndUpdate(req.params.id, { isActive }, { new: true });
    if (!data) return res.status(404).json({ status: false, message: 'Category not found' });
    res.json({ status: true, message: 'Updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
