const express = require('express');
const Category = require('../models/Category');
const { adminAuth } = require('../middlewares/auth');
// L36：分类名本地化
const {
  applyLocalizedInput,
  buildLocalizedPreview,
  normalizeLocale,
  resolveRequestLocale,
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
    const start = Math.max(1, Number(req.query.start) || 1);
    const limit = Math.max(1, Number(req.query.limit) || 20);
    const total = await Category.countDocuments();
    const data = await Category.find().sort({ createdAt: -1 }).skip((start - 1) * limit).limit(limit);
    res.json({ status: true, message: 'Success', total, data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：createCategory {name}
router.post('/createCategory', async (req, res) => {
  try {
    const body = applyLocalizedInput(req.body || {});
    const { name } = body;
    if (!name) return res.json({ status: false, message: 'Please enter name' });
    const uniqueId = '#CAT' + Math.floor(100000 + Math.random() * 900000);
    const data = await Category.create({ ...body, name, uniqueId });
    res.json({ status: true, message: 'Category created successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 原版合约：updateCategory?categoryId=&name=
router.put('/updateCategory', async (req, res) => {
  try {
    const { categoryId, name } = req.query;
    if (!categoryId || !name) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    // L36：query 形式保持原合约；同时允许 body 携带 nameLocalized（默认语言同步写 name）
    const patch = applyLocalizedInput({ ...(req.body || {}), name });
    const data = await Category.findByIdAndUpdate(categoryId, patch, { new: true });
    res.json({ status: true, message: 'Category updated successfully.', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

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
router.delete('/deleteCategory', async (req, res) => {
  try {
    const { categoryId } = req.query;
    if (!categoryId) return res.json({ status: false, message: 'Oops ! Invalid details!' });
    await Category.findByIdAndDelete(categoryId);
    res.json({ status: true, message: 'Category deleted successfully.' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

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
router.put('/update/:id', async (req, res) => {
  try {
    const { name } = req.body;
    const data = await Category.findByIdAndUpdate(req.params.id, { name }, { new: true });
    res.json({ status: true, message: 'Category updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 删除
router.delete('/delete/:id', async (req, res) => {
  try {
    await Category.findByIdAndDelete(req.params.id);
    res.json({ status: true, message: 'Category deleted' });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 启用开关
router.put('/modifyActiveState/:id', async (req, res) => {
  try {
    const { isActive } = req.body;
    const data = await Category.findByIdAndUpdate(req.params.id, { isActive }, { new: true });
    res.json({ status: true, message: 'Updated', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
