const express = require('express');
const mongoose = require('mongoose');
const MovieSeries = require('../../models/MovieSeries');
const ShortVideo = require('../../models/ShortVideo');
const Category = require('../../models/Category');
const History = require('../../models/WatchHistory');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');
// L36：C 端按请求 locale 输出本地化字段，旧标量字段保持不变
const {
  pickLocalized,
  pickLocalizedList,
  resolveRequestLocale,
} = require('../../lib/localized');
// L37：可见性、语言筛选与本地化搜索口径
const {
  applyAvailability,
  resolveCatalogRegion,
  buildLanguageQuery,
  buildSearchClause,
} = require('../../lib/catalog-search');

const router = express.Router();

function toInt(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}

const isValidId = (v) => mongoose.Types.ObjectId.isValid(v);

// L67：观看历史等私有投影禁止共享缓存；Vary 明确区分登录态。
const SESSION_SCOPED_CACHE = 'private, no-store';
function markSessionScoped(res) {
  res.set('Cache-Control', SESSION_SCOPED_CACHE);
  res.set('Vary', 'Authorization');
}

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

// L37：所有 C 端目录接口共用同一条可见性规则（发布窗口 / 撤下 / 地区）。
// L68：地区未知时保守隐藏声明了许可地区的内容，与播放授权同一口径。
function availabilityFilter(req) {
  return applyAvailability({}, {
    now: new Date(),
    region: resolveCatalogRegion(req),
    strictUnknown: true,
  });
}

// L36：同一份数据的本地化视图（回退链见 api/lib/localized.js）
function localizedBlock(m, locale) {
  return {
    name: pickLocalized(m, 'name', locale).value,
    description: pickLocalized(m, 'description', locale).value,
    thumbnail: pickLocalized(m, 'thumbnail', locale).value,
    banner: pickLocalized(m, 'banner', locale).value,
    aliases: pickLocalizedList(m.aliasesLocalized, locale),
  };
}

// 剧集列表项（对齐原版 fetchMoviesSeries / fetchLatestContentForUser 元素结构）
function listItem(m, locale) {
  return {
    // L36：新增字段，不改变既有键；locale 缺省为站点默认 zh-CN
    localized: localizedBlock(m, locale),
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
    // L37：新增字段，供前端展示可用语言角标；旧键不变
    languages: Array.isArray(m.languages) ? m.languages : [],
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
    const data = await MovieSeries.find({
      ...availabilityFilter(req),
      isAutoAnimateBanner: true,
    })
      .sort({ _id: 1 })
      .select('name banner thumbnail vipUnlock category description nameLocalized descriptionLocalized thumbnailLocalized bannerLocalized')
      .lean();
    // 预告片为第 0 集。与实际选集列表使用同一集合，避免引用旧的冗余总数。
    const counts = data.length ? await ShortVideo.aggregate([
      { $match: { 'movieSeries._id': { $in: data.map((m) => m._id) }, episodeNumber: { $gt: 0 } } },
      { $group: { _id: '$movieSeries._id', count: { $sum: 1 } } },
    ]) : [];
    const episodeCounts = new Map(counts.map((row) => [String(row._id), row.count]));
    const locale = resolveRequestLocale(req);
    const rows = data.map((m) => ({
      _id: m._id,
      name: m.name,
      localized: localizedBlock(m, locale),
      description: m.description || '',
      episodeCount: episodeCounts.get(String(m._id)) || 0,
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

// L40：站点地图 / 分享预览的公开数据源。
// 口径：isActive + 未撤下 + 已发布（publishAt 或 releaseDate 已到）+ 不限地区。
// 与列表接口的区别是「不推断请求地区」——凡是声明了 allowedRegions 的剧集，
// 未经地区授权不得进入面向公网抓取的目录。
router.get('/publicCatalog', clientOptionalAuth, async (req, res) => {
  try {
    const locale = resolveRequestLocale(req);
    // L73：offset 分页（站点地图按页取全量），limit 上限 1000 不变。
    const limit = Math.min(toInt(req.query.limit, 200), 1000);
    const rawOffset = parseInt(req.query.offset ?? req.query.skip ?? '0', 10);
    const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0;
    const filter = {
      ...applyAvailability({}, { now: new Date(), region: null }),
      $or: [{ allowedRegions: null }, { allowedRegions: { $size: 0 } }],
    };
    const total = await MovieSeries.countDocuments(filter);
    const data = await MovieSeries.find(filter)
      .sort({ _id: -1 })
      .skip(offset)
      .limit(limit)
      .select(
        'name description thumbnail nameLocalized descriptionLocalized thumbnailLocalized languages updatedAt createdAt'
      )
      .lean();
    res.json({
      status: true,
      message: 'Public catalog retrieved successfully.',
      total,
      offset,
      limit,
      data: data.map((m) => ({
        _id: m._id,
        path: `/series/${m._id}`,
        localized: localizedBlock(m, locale),
        // L73：内容实际可用语言，供 sitemap/页面输出精确 hreflang
        languages: Array.isArray(m.languages) ? m.languages : [],
        lastModified: m.updatedAt || m.createdAt || null,
      })),
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/fetchMoviesGroupedByGenre
// 返回：{ status, message, groupedMovies: [{ categoryName, movies }] }
router.get('/fetchMoviesGroupedByGenre', clientOptionalAuth, async (req, res) => {
  try {
    const locale = resolveRequestLocale(req);
// 线上该接口的分类顺序不稳定：实测 26 次请求中 22 次「成长逆袭」在前、4 次「都市情感」在前，
// 推测原版内部用并行查询按完成先后 push（竞态）。复刻版不能照搬竞态（会导致每次构建结果不可复现），
// 故取占绝对多数的「成长逆袭 → 都市情感」作为确定顺序：按 createdAt 降序即可得到该顺序
// （成长逆袭 2026-10-29T07:38:52Z > 都市情感 2026-10-29T02:28:37Z）。
// 组内影片仍为 _id 升序，与线上稳定一致。见 docs/10-像素对比报告.md。
const categories = await Category.find({ isActive: true }).sort({ createdAt: -1 });
    const groupedMovies = await Promise.all(
      categories.map(async (cat) => {
        const movies = await MovieSeries.find({
          ...availabilityFilter(req),
          categoryId: cat._id,
        })
          .sort({ _id: 1 })
          .lean();
        const categoryName = pickLocalized(cat, 'name', locale).value;
        return {
          categoryName: cat.name,
          localized: { categoryName },
          categoryId: cat._id,
          movies: movies.map((m) => ({ ...listItem(m, locale), category: categoryName })),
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
    const locale = resolveRequestLocale(req);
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
    const filter = { ...availabilityFilter(req), totalShortVideos: { $gt: 1 } };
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
      ...listItem(m, locale),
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
    const locale = resolveRequestLocale(req);
    // 原版先校验「非空」再 trim：searchString= 直接返回 Invalid details，
    // 而空白串（如 ' '）trim 后为 ''，作为正则匹配所有影片（实测返回全部 12 部）。
    const raw = String(req.query.searchString || req.query.search || '');
    if (!raw) {
      return res.json({ status: false, message: 'Oops ! Invalid details!' });
    }
    const search = raw.trim();
    if (search.length > 160) {
      return res.status(400).json({ status: false, message: 'Search query too long' });
    }
    // L37：先过可见性，再匹配归一化关键词索引（本地化标题 / 简介 / 别名）。
    // 原版特例：trim 后恰为 'All'（区分大小写）→ 不附加关键词条件。
    const keyword = search === 'All' ? {} : buildSearchClause(search);
    const filter = { ...availabilityFilter(req), ...keyword };
    // 线上实测按 views 降序、同 views 再按 _id 降序（'演' → 4/3/1/0；' ' → 4/3/1/0）
    // L37：limit 可选（默认 50、上限 200），用于长结果集；旧调用不传时行为不变。
    const limit = Math.min(toInt(req.query.limit, 50), 200);
    const paged = req.query.start !== undefined;
    const offset = (toInt(req.query.start, 1) - 1) * limit;
    if (!Number.isSafeInteger(offset)) return res.status(400).json({ status: false, message: 'Invalid page' });
    const [data, total] = await Promise.all([
      MovieSeries.find(filter).sort({ views: -1, _id: -1 }).skip(offset).limit(limit).lean(),
      paged ? MovieSeries.countDocuments(filter) : undefined,
    ]);
    const searchData = data.map((m) => listItem(m, locale));
    res.json({ status: true, message: 'Success', searchData, total });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 movieSeries/fetchMediaCollection?start=&limit=&userId=
// 带 userId 时返回观看历史（顶栏历史面板 / 我的列表入口使用）
// 不带 userId 时返回推荐影片分页
router.get('/fetchMediaCollection', clientOptionalAuth, async (req, res) => {
  markSessionScoped(res);
  try {
    // L67：带 userId 即表示请求观看历史——必须是有效会话且只取会话主体自己。
    // 请求传入的 userId 一律忽略，杜绝越权读取他人历史。
    const requestedUserId = req.query.userId;
    if (requestedUserId) {
      if (!req.user?.id) {
        return res.status(401).json({ status: false, message: 'Unauthorized !' });
      }
      const userId = String(req.user.id);
      // Limit distinct series, not episodes. A binge must not push every other title out.
      const [{ recent, removed }] = await History.aggregate([
        { $match: { user: new mongoose.Types.ObjectId(userId) } },
        { $sort: { watchedAt: -1, _id: -1 } },
        // 先排除已删除的视频，并按当前所属剧分组，避免旧记录遮住可续播的上一集。
        { $lookup: {
          from: ShortVideo.collection.name, localField: 'shortVideo', foreignField: '_id',
          pipeline: [{ $project: { 'movieSeries._id': 1, episodeNumber: 1, videoImage: 1 } }],
          as: 'video',
        } },
        { $facet: {
          recent: [
            { $unwind: '$video' },
            { $set: { movieSeries: { $ifNull: ['$video.movieSeries._id', '$movieSeries'] } } },
            { $match: { movieSeries: { $ne: null } } },
            { $group: { _id: '$movieSeries', latest: { $first: '$$ROOT' } } },
            { $replaceRoot: { newRoot: '$latest' } },
            { $sort: { watchedAt: -1, _id: -1 } },
            { $limit: 50 },
          ],
          // 仅返回本人历史中已不存在的视频，不能把分页未覆盖或尚未同步的记录视为已删除。
          removed: [
            { $match: { video: { $size: 0 }, shortVideo: { $ne: null } } },
            { $limit: 50 },
            { $project: { _id: 0, shortVideo: 1 } },
          ],
        } },
      ]);
      const rows = await History.populate(recent, [
        { path: 'movieSeries', select: 'name thumbnail totalShortVideos nameLocalized thumbnailLocalized', options: { lean: true } },
      ]);
      const locale = resolveRequestLocale(req);
      const videos = rows.filter((r) => r.movieSeries && r.video).map((r) => {
        const ms = r.movieSeries;
        const sv = r.video;
        return {
          _id: ms._id,
          name: pickLocalized(ms, 'name', locale).value || ms.name,
          thumbnail: pickLocalized(ms, 'thumbnail', locale).value || sv.videoImage || '',
          currentEpisode: sv.episodeNumber || 1,
          totalEpisodes: ms.totalShortVideos || 0,
          videoId: sv._id,
          currentWatchTime: r.currentWatchTime || 0,
          watchedAt: r.watchedAt,
        };
      });
      return res.json({ status: true, message: 'Success', videos, removedVideoIds: removed.map((r) => r.shortVideo) });
    }

    const locale = resolveRequestLocale(req);
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);
    // 线上实测（2026-11-13）：与 getContentBySearch 同序 —— views 降序，同 views 再按 _id 降序
    const data = await MovieSeries.find(availabilityFilter(req))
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
      ...listItem(m, locale),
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
    const locale = resolveRequestLocale(req);
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);
    const data = await MovieSeries.find({
      ...availabilityFilter(req),
      isTrending: true,
    })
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
        // L36：新增本地化视图，不改变旧键
        localized: localizedBlock(m, locale),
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
// 返回：{ status, message, videos: [...] }
// L67：用户维度接口必须持有效会话；请求传入的 userId 被安全忽略。
router.get('/fetchNewReleasesForUser', clientUserAuth, async (req, res) => {
  markSessionScoped(res);
  try {
    const userId = String(req.user.id);
    if (!isValidId(userId)) {
      return res.json({ status: false, message: 'Oops! Invalid details.' });
    }
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 20);
    const locale = resolveRequestLocale(req);
    const data = await MovieSeries.find(availabilityFilter(req))
      .sort({ releaseDate: -1 })
      .skip(start - 1)
      .limit(limit)
      .lean();
    const videos = data.map((m) => listItem(m, locale));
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
    const locale = resolveRequestLocale(req);
    const start = toInt(req.query.start, 1);
    const limit = toInt(req.query.limit, 10);

    // L37：基础查询即包含发布 / 撤下 / 地区门控。
    const filter = availabilityFilter(req);
    const and = [];
    if (req.query.memberOnly === '1') and.push({ vipUnlock: true });

    const catRaw = String(req.query.categories || '').trim();
    if (catRaw && catRaw.toUpperCase() !== 'ALL') {
      const parts = catRaw.split(',').map((s) => s.trim()).filter(Boolean);
      const ids = parts.filter(isValidId);
      const names = parts.filter((p) => !isValidId(p));
      const categories = await Category.find({
        $or: [{ _id: { $in: ids } }, { name: { $in: names } }],
      }).select('_id name isActive').lean();
      const visibleIds = categories.filter((c) => c.isActive !== false).map((c) => c._id);
      const or = [{ categoryId: { $in: visibleIds } }];
      if (names.length) {
        // 无分类 ID 的旧数据才按名称兜底，避免过时的缓存名称绕过停用状态。
        const inactive = new Set(categories.filter((c) => c.isActive === false).map((c) => c.name));
        const legacyNames = names.filter((name) => !inactive.has(name));
        if (legacyNames.length) or.push({ categoryId: null, category: { $in: legacyNames } });
      }
      and.push({ $or: or });
    }

    // L37：语言筛选改查派生 languages（code / tag / 旧别名统一归一化），
    // 不再查询模型不存在的 languageName / language 字段。
    const langRaw = String(req.query.languages || '').trim();
    if (langRaw && langRaw.toUpperCase() !== 'ALL') {
      const languageQuery = buildLanguageQuery(langRaw);
      if (languageQuery.languages) and.push(languageQuery);
    }

    if (and.length) filter.$and = [...(filter.$and || []), ...and];

    const sortBy = String(req.query.sortBy || '').trim().toLowerCase();
    let sort = { createdAt: 1, _id: 1 };
    if (sortBy === 'latest') sort = { releaseDate: -1, _id: -1 };
    else if (sortBy === 'popular') sort = { views: -1, createdAt: -1, _id: -1 };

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
        ...listItem(m, locale),
        categoryName: (cat && cat.name) || m.category || '',
        // L37：模型无 languageName 字段，保持旧展示键为空字符串兼容。
        languageName: '',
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
