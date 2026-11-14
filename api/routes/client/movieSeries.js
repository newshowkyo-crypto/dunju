const express = require('express');
const mongoose = require('mongoose');
const MovieSeries = require('../../models/MovieSeries');
const Category = require('../../models/Category');
const History = require('../../models/WatchHistory');
const { clientOptionalAuth } = require('../../middlewares/auth');

const router = express.Router();

function toInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

const isValidId = (v) => mongoose.Types.ObjectId.isValid(v);

// 线上原版排序基准（2026-11-13 逐接口复核）：原版所有列表接口都按 MongoDB _id 排序，
// 而不是 createdAt —— ObjectId 本身含时间戳，原版应是直接用 _id 升/降序。
//   fetchMoviesSeries（hero）        _id 升序
//   getTrendingMoviesSeries（榜单）  _id 升序
//   fetchMoviesGroupedByGenre       组内 _id 升序
//   fetchLatestContentForUser       _id 降序
//   fetchGenreBasedMediaContent     _id 降序
//   fetchMediaCollection / 搜索     views 降序，同 views 再按 _id 降序
// 复刻版播种时保留了原版 _id（seed.js: new mongoose.Types.ObjectId(_id)），
// 因此这里直接按 _id 排序即可与线上逐一对应，无需再做 createdAt 逆序合成。

// 剧集列表项（对齐原版 fetchMoviesSeries / fetchLatestContentForUser 元素结构）
function listItem(m) {
  return {
    _id: m._id,
    name: m.name,
    description: m.description || '',
    thumbnail: m.thumbnail || '',
    banner: m.banner || '',
    releaseDate: m.releaseDate,
    views: m.views || 0,
    isTrending: !!m.isTrending,
    // 线上原版实测（2026-11-14）：fetchMediaCollection 返回 vipUnlock，C 端 /genres 角标依赖
    vipUnlock: !!m.vipUnlock,
    // MovieSeries 冗余字段 category 存的是分类名（原版 admin 列表同样返回该字段）
    category: m.category || '',
    isAddedToList: !!m.isAddedToList,
  };
}

// 对齐原版 movieSeries/fetchMoviesSeries
// 原版仅返回 isAutoAnimateBanner === true 的剧集（首页 hero 轮播数据源）
// 返回：{ status, message, data: [{ _id, name, banner, thumbnail, vipUnlock, categoryName }] }
// 线上原版实测（2026-11-14）：本接口除海报外还返回 vipUnlock 与 categoryName——
// 首页 hero 底部的分类标签（如「都市情感」）与推荐栏的会员角标都依赖这两个字段，
// 早先复刻版只 select 了 name/banner/thumbnail，导致角标与标签整块缺失。
router.get('/fetchMoviesSeries', clientOptionalAuth, async (req, res) => {
  try {
    const data = await MovieSeries.find({ isActive: true, isAutoAnimateBanner: true })
      .sort({ _id: 1 })
      .select('name banner thumbnail vipUnlock category')
      .lean();
    const rows = data.map((m) => ({
      _id: m._id,
      name: m.name,
      banner: m.banner || '',
      thumbnail: m.thumbnail || '',
      vipUnlock: !!m.vipUnlock,
      // MovieSeries 冗余字段 category 存的是分类名，原版以 categoryName 输出
      categoryName: m.category || '',
    }));
    res.json({ status: true, message: 'Movies or web series retrieved successfully.', data: rows });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/fetchMoviesGroupedByGenre
// 返回：{ status, message, groupedMovies: [{ categoryName, movies }] }
router.get('/fetchMoviesGroupedByGenre', clientOptionalAuth, async (req, res) => {
  try {
// 线上该接口的分类顺序不稳定：实测 26 次请求中 22 次「成长逆袭」在前、4 次「都市情感」在前，
// 推测原版内部用并行查询按完成先后 push（竞态）。复刻版不能照搬竞态（会导致每次构建结果不可复现），
// 故取占绝对多数的「成长逆袭 → 都市情感」作为确定顺序：按 createdAt 降序即可得到该顺序
// （成长逆袭 2026-10-29T07:38:52Z > 都市情感 2026-10-29T02:28:37Z）。
// 组内影片仍为 _id 升序，与线上稳定一致。见 docs/10-像素对比报告.md。
const categories = await Category.find({ isActive: true }).sort({ createdAt: -1 });
    const groupedMovies = await Promise.all(
      categories.map(async (cat) => {
        const movies = await MovieSeries.find({ isActive: true, categoryId: cat._id })
          .sort({ _id: 1 })
          .lean();
        return {
          categoryName: cat.name,
          categoryId: cat._id,
          movies: movies.map(listItem),
        };
      })
    );
    res.json({
      status: true,
      message: 'Movies grouped by category fetched successfully.',
      groupedMovies,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/fetchLatestContentForUser?start=&limit=&userId=
// 返回：{ status, message, videos: [...] }
router.get('/fetchLatestContentForUser', clientOptionalAuth, async (req, res) => {
  try {
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 50);
    // 线上原版实测（2026-11-14 复核）：本接口（首页「本周更新」/ /new / /for-you 数据源）
    // 只返回 totalShortVideos > 1 的剧集——仅有 1 集的 聂小倩 / 测试影片 / 心悦卿兮 被排除，
    // 其余 9 部（2~12 集）全部返回。这是 /for-you 与 /new 与复刻版早先 12 部全量输出的差异根因。
    // 返回顺序与 getTrendingMoviesSeries / fetchMoviesGroupedByGenre / fetchMoviesSeries 完全相反：
    //   fetchLatestContentForUser = 玫瑰荆棘, 前夫作死, 缅北赌石头, 战神归来, 她有点不乖,
    //                                说好当枭雄, 直播开局, 春和景明, 澳圈财阀
    //   getTrendingMoviesSeries  = 澳圈财阀, 春和景明, 心悦卿兮, 直播开局, 说好当枭雄, 她有点不乖,
    //                                战神归来, 缅北赌石头, 前夫作死, 玫瑰荆棘
    // 即原版按 _id 降序输出（本接口为“最新在前”）。复刻版保留原版 _id，直接按 _id 降序。
    const filter = { isActive: true, totalShortVideos: { $gt: 1 } };
    const data = await MovieSeries.find(filter)
      .sort({ _id: -1 })
      .skip(start - 1)
      .limit(limit)
      .lean();
    // [QC 修复] 先过滤 null/undefined 再 String()；否则 String(null)==="null" 会被当成
    // 合法 ObjectId 传给 Category.find({_id:{$in:["null"]}}) → CastError → 接口 500
    const categoryIds = [...new Set(data.map((m) => m.categoryId).filter((v) => v != null).map(String))];
    const cats = categoryIds.length
      ? await Category.find({ _id: { $in: categoryIds } }).select('name').lean()
      : [];
    const catMap = new Map(cats.map((c) => [String(c._id), c.name]));
    const videos = data.map((m) => ({
      ...listItem(m),
      category: catMap.get(String(m.categoryId)) || '',
    }));
    res.json({ status: true, message: 'Retrieved the latest new releases.', videos });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/getContentBySearch?searchString=
// 返回：{ status, message, searchData: [...] }
// 线上实测（2026-11-13 复核）：原版的「全部」兜底是区分大小写的字面量 'All'——
//   searchString=All → 12 部（全部）；' All' / 'All  ' → 同样 12 部（先 trim）
//   searchString=ALL / all / Al / ALLL → 0 部
// 因此 /search 无关键字时前端必须传 'All'（首字母大写），页面才会出现「为你推荐」列表。
router.get('/getContentBySearch', clientOptionalAuth, async (req, res) => {
  try {
    // 原版先校验「非空」再 trim：searchString= 直接返回 Invalid details，
    // 而空白串（如 ' '）trim 后为 ''，作为正则匹配所有影片（实测返回全部 12 部）。
    const raw = String(req.query.searchString || req.query.search || '');
    if (!raw) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const search = raw.trim();
    // 原版特例：trim 后恰为 'All'（区分大小写）→ 不过滤，返回全部
    const filter = search === 'All'
      ? { isActive: true }
      : {
          isActive: true,
          $or: [
            { name: { $regex: search, $options: 'i' } },
            { description: { $regex: search, $options: 'i' } },
          ],
        };
    // 线上实测按 views 降序、同 views 再按 _id 降序（'演' → 4/3/1/0；' ' → 4/3/1/0）
    const data = await MovieSeries.find(filter).sort({ views: -1, _id: -1 }).limit(50).lean();
    const searchData = data.map(listItem);
    res.json({ status: true, message: 'Success', searchData });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/fetchMediaCollection?start=&limit=&userId=
// 带 userId 时返回观看历史（顶栏历史面板 / 我的列表入口使用）
// 不带 userId 时返回推荐影片分页
router.get('/fetchMediaCollection', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId;
    if (userId && isValidId(userId)) {
      const rows = await History.find({ user: userId })
        .populate('shortVideo', 'episodeNumber videoImage')
        .populate('movieSeries', 'name thumbnail totalShortVideos')
        .sort({ watchedAt: -1 })
        .limit(30)
        .lean();
      const videos = rows.map((r) => {
        const ms = r.movieSeries || {};
        const sv = r.shortVideo || {};
        return {
          _id: ms._id || r._id,
          name: ms.name || '',
          thumbnail: sv.videoImage || ms.thumbnail || '',
          currentEpisode: sv.episodeNumber || 1,
          totalEpisodes: ms.totalShortVideos || 0,
        };
      });
      return res.json({ status: true, message: 'Success', videos });
    }

    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);
    // 线上实测（2026-11-13）：与 getContentBySearch 同序 —— views 降序，同 views 再按 _id 降序
    const data = await MovieSeries.find({ isActive: true })
      .sort({ views: -1, _id: -1 })
      .skip(start - 1)
      .limit(limit)
      .lean();
    // [QC 修复] 先过滤 null/undefined 再 String()；否则 String(null)==="null" 会被当成
    // 合法 ObjectId 传给 Category.find({_id:{$in:["null"]}}) → CastError → 接口 500
    const categoryIds = [...new Set(data.map((m) => m.categoryId).filter((v) => v != null).map(String))];
    const cats = categoryIds.length
      ? await Category.find({ _id: { $in: categoryIds } }).select('name').lean()
      : [];
    const catMap = new Map(cats.map((c) => [String(c._id), c.name]));
    const videos = data.map((m) => ({
      ...listItem(m),
      category: catMap.get(String(m.categoryId)) || '',
    }));
    res.json({ status: true, message: 'Here are some recommended videos for you!', videos });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/getTrendingMoviesSeries?start=&limit=
// 返回：{ status, message, data: [{ _id, category:{_id,name}, name, description, thumbnail, vipUnlock }] }
// 线上原版实测（2026-11-14）：本接口返回 vipUnlock——/ranking 榜单卡片的会员角标依赖它，
// 早先复刻版漏掉该字段，导致榜单里 3 部会员专属剧的角标整块缺失。
const handleGetTrending = async (req, res) => {
  try {
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);
    const data = await MovieSeries.find({ isActive: true, isTrending: true })
      .sort({ _id: 1 })
      .skip(start - 1)
      .limit(limit)
      .lean();
    // [QC 修复] 先过滤 null/undefined 再 String()；否则 String(null)==="null" 会被当成
    // 合法 ObjectId 传给 Category.find({_id:{$in:["null"]}}) → CastError → 接口 500
    const categoryIds = [...new Set(data.map((m) => m.categoryId).filter((v) => v != null).map(String))];
    const cats = categoryIds.length
      ? await Category.find({ _id: { $in: categoryIds } }).lean()
      : [];
    const catMap = new Map(cats.map((c) => [String(c._id), c]));
    const rows = data.map((m) => {
      const cat = catMap.get(String(m.categoryId));
      return {
        _id: m._id,
        category: cat ? { _id: cat._id, name: cat.name } : null,
        name: m.name,
        description: m.description,
        thumbnail: m.thumbnail,
        vipUnlock: !!m.vipUnlock,
      };
    });
    res.json({
      status: true,
      message: 'Trending movies or web series retrieved successfully.',
      data: rows,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
};

router.get('/getTrendingMoviesSeries', clientOptionalAuth, handleGetTrending);

// 兼容别名（早期复刻端点命名）
router.get('/fetchTrendingMoviesSeries', clientOptionalAuth, handleGetTrending);

// 对齐原版 movieSeries/fetchNewReleasesForUser?userId=
// 返回：{ status, message, videos: [...] }；未登录时与原版一致返回 Invalid details
router.get('/fetchNewReleasesForUser', clientOptionalAuth, async (req, res) => {
  try {
    const userId = req.query.userId || req.user?.id;
    if (!userId || !isValidId(userId)) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 20);
    const data = await MovieSeries.find({ isActive: true })
      .sort({ releaseDate: -1 })
      .skip(start - 1)
      .limit(limit)
      .lean();
    const videos = data.map(listItem);
    res.json({ status: true, message: 'Retrieved the latest new releases.', videos });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/getFilterContent?start=&limit=&categories=&languages=&sortBy=
// 返回：{ status, message, filterData: [...], totalCount }
// categories 支持「分类名 csv」或「ObjectId csv」（前端 /filter?categories=... 两种都可能出现）
// [推测] 原版排序：默认 createdAt 升序；sortBy=latest -> releaseDate 降序；sortBy=popular -> views 降序
router.get('/getFilterContent', clientOptionalAuth, async (req, res) => {
  try {
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);

    const filter = { isActive: true };
    const and = [];

    const catRaw = String(req.query.categories || '').trim();
    if (catRaw && catRaw.toUpperCase() !== 'ALL') {
      const parts = catRaw.split(',').map((s) => s.trim()).filter(Boolean);
      const ids = parts.filter((p) => isValidId(p)).map((p) => new mongoose.Types.ObjectId(p));
      const names = parts.filter((p) => !isValidId(p));
      const or = [];
      if (ids.length) or.push({ categoryId: { $in: ids } });
      if (names.length) {
        const cats = await Category.find({ name: { $in: names } }).select('_id').lean();
        const cids = cats.map((c) => c._id);
        if (cids.length) or.push({ categoryId: { $in: cids } });
        // 也允许按冗余字段 category（分类名）直接匹配
        or.push({ category: { $in: names } });
      }
      if (or.length) and.push({ $or: or });
    }

    const langRaw = String(req.query.languages || '').trim();
    if (langRaw && langRaw.toUpperCase() !== 'ALL') {
      const langs = langRaw.split(',').map((s) => s.trim()).filter(Boolean);
      if (langs.length) and.push({ $or: [{ languageName: { $in: langs } }, { language: { $in: langs } }] });
    }

    if (and.length) filter.$and = and;

    const sortBy = String(req.query.sortBy || '').trim().toLowerCase();
    let sort = { createdAt: 1 };
    if (sortBy === 'latest') sort = { releaseDate: -1 };
    else if (sortBy === 'popular') sort = { views: -1, createdAt: -1 };

    const total = await MovieSeries.countDocuments(filter);
    const rows = await MovieSeries.find(filter).sort(sort).skip(start - 1).limit(limit).lean();

    const categoryIds = [...new Set(rows.map((m) => m.categoryId).filter((v) => v != null).map(String))];
    const cats = categoryIds.length
      ? await Category.find({ _id: { $in: categoryIds } }).lean()
      : [];
    const catMap = new Map(cats.map((c) => [String(c._id), c]));

    const filterData = rows.map((m) => {
      const cat = catMap.get(String(m.categoryId));
      return {
        ...listItem(m),
        categoryName: (cat && cat.name) || m.category || '',
        languageName: m.languageName || '',
        isAddedToList: false,
        views: m.views || 0,
      };
    });

    res.json({
      status: true,
      message: 'Filter content retrieved successfully.',
      filterData,
      totalCount: total,
      totalResults: total,
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
