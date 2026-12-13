const express = require('express');
const MovieSeries = require('../../models/MovieSeries');
const Category = require('../../models/Category');
const { clientOptionalAuth } = require('../../middlewares/auth');
// L36：分类名按请求 locale 回退解析
const { pickLocalized, resolveRequestLocale } = require('../../lib/localized');
// L37：分类内容共用发布 / 撤下 / 地区门控
const {
  applyAvailability,
  resolveCatalogRegion,
} = require('../../lib/catalog-search');

const router = express.Router();

function toInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

// 对齐原版 category/listCategory
// 返回：{ status, message, data: [{ _id, name }] }
// 原版不过滤 isActive（停用分类同样返回，如「古装奇幻」），按 _id 升序，仅回 _id/name
router.get('/listCategory', clientOptionalAuth, async (req, res) => {
  try {
    const locale = resolveRequestLocale(req);
    const rows = await Category.find().sort({ _id: 1 }).select('_id name nameLocalized').lean();
    // 旧合约 _id/name 不变；新增 localized.name 供本地化视图使用
    const data = rows.map((c) => ({
      ...c,
      localized: { name: pickLocalized(c, 'name', locale).value },
    }));
    res.json({ status: true, message: 'Success', data });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 category/fetchGenreBasedMediaContent?categoryId=
// 返回：{ status, message, videos: [{ ..., totalViews }] }
router.get('/fetchGenreBasedMediaContent', clientOptionalAuth, async (req, res) => {
  try {
    const { categoryId } = req.query;
    if (!categoryId || !/^[a-f\d]{24}$/i.test(String(categoryId))) {
      return res.json({ status: false, message: 'Invalid categoryId format. It must be a valid ObjectId.' });
    }
    // 线上实测（2026-11-13）：只校验分类是否存在，不看 isActive ——
    // 停用的「古装奇幻」返回 { status:true, videos: [] } 而不是 Category not found.
    const category = await Category.findOne({ _id: categoryId }).lean();
    if (!category) {
      return res.json({ status: false, message: 'Category not found.' });
    }
    const locale = resolveRequestLocale(req);
    // L37：与列表 / 搜索同一可见性口径（发布窗口 / 撤下 / 地区）。
    // L68：未知地区保守隐藏声明许可地区的内容，且只认显式市场信号。
    const filter = applyAvailability(
      { categoryId },
      { now: new Date(), region: resolveCatalogRegion(req), strictUnknown: true }
    );
    // 线上实测按 _id 降序（成长逆袭：聂小倩 → 测试影片 → 缅北赌石头 → … → 澳圈财阀）
    const movies = await MovieSeries.find(filter).sort({ _id: -1 }).lean();
    const videos = movies.map((m) => ({
      _id: m._id,
      name: m.name,
      description: m.description,
      thumbnail: m.thumbnail,
      releaseDate: m.releaseDate,
      vipUnlock: !!m.vipUnlock,
      isAddedToList: false,
      totalViews: m.views || 0,
      // L36：新增本地化视图
      localized: {
        name: pickLocalized(m, 'name', locale).value,
        description: pickLocalized(m, 'description', locale).value,
        thumbnail: pickLocalized(m, 'thumbnail', locale).value,
      },
    }));
    res.json({ status: true, message: 'Retrieved genre-based media successfully.', videos });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
