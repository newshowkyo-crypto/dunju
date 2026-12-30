const express = require('express');
const ShortVideo = require('../../models/ShortVideo');
const MovieSeries = require('../../models/MovieSeries');
const User = require('../../models/User');
const UserVideoList = require('../../models/UserVideoList');
// L20：历史解锁记录与统一播放授权口径
const UnlockHistory = require('../../models/UnlockHistory');
const { PLAYBACK_STATUS, SERIES_POLICY_FIELDS, resolvePlayback, projectVideo } = require('../../services/playback-policy');
const {
  unlockPaidVideo,
  unlockEpisodesAuto,
  recordUnlockEntry,
} = require('../../services/ledger');
const Setting = require('../../models/Setting');
const { assertAdUnlockAllowed } = require('../../lib/ad-policy');
const { sendClientError } = require('../../lib/client-errors');
// L40：详情 / 分享预览取本地化标题，供 SSR 与 OG 使用
const { pickLocalized, resolveRequestLocale } = require('../../lib/localized');
const { clientOptionalAuth, clientUserAuth } = require('../../middlewares/auth');
const { validId } = require('../../lib/read-policy');
// L68：地区授权唯一口径（显式市场信号 / 部署默认，不从语言推导）
const { resolveRequestMarketRegion } = require('../../services/market-region');
// L73：单文档公开可见性（与目录查询同一口径），供 SSR 区分隐藏与故障
const { applyAvailability, resolvePublicAccess } = require('../../lib/catalog-search');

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

// L67：随会话变化的投影禁止进入共享缓存；Vary 明确区分登录态。
const SESSION_SCOPED_CACHE = 'private, no-store';
function markSessionScoped(res) {
  res.set('Cache-Control', SESSION_SCOPED_CACHE);
  res.set('Vary', 'Authorization');
}

// L67：私有状态只认有效会话；请求里的 userId 一律不参与授权或查询。
function sessionUserId(req) {
  return req.user?.id ? String(req.user.id) : null;
}

// 对齐原版 shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=&userId=
// 返回：{ status, message, totalVideosCount, data: { _id, movieSeriesName,
//        movieSeriesDescription, movieSeriesThumbnail, movieSeriesMaxAdsForFreeView, videos } }
router.get('/loadMovieSeriesVideosForUser', clientOptionalAuth, async (req, res) => {
  markSessionScoped(res);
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
    const maxAds = series.maxAdsForFreeView ?? 0;

    // L67：仅有效会话可携带私有状态；显式传入的 userId 被安全忽略。
    let userId = sessionUserId(req);
    // L68：与目录 / 凭证 / 分发共用同一地区解析；未知时按权利策略拒绝。
    const region = resolveRequestMarketRegion(req).region;
    // L40：详情页 SSR / OG 使用的语言（与目录接口同一口径）
    const locale = resolveRequestLocale(req);
    let userDoc = null;
    let unlockedSet = new Set();
    let isVip = false;
    let coin = 0;
    let episodeUnlockAds = 0;
    if (userId) {
      userDoc = await User.findById(userId).lean();
      if (userDoc) {
        isVip = !!(
          userDoc.plan &&
          userDoc.planExpiry &&
          new Date(userDoc.planExpiry) > new Date()
        );
        coin = userDoc.coin ?? userDoc.coins ?? 0;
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
      } else {
        // 会话指向的用户已不存在：按匿名公开投影处理，绝不回退到请求参数
        userId = null;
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

    // L20：列表统一复用服务端授权投影（发布窗口、地区、试看、已解锁、VIP 到期）。
    // 锁定态一律清空 videoUrl，避免付费集地址随列表泄露。
    const playbackCtx = {
      includePlaybackStatus: true,
      user: userDoc,
      series,
      setting,
      unlockedVideoIds: [...unlockedSet],
      region,
    };
    const likedIds = new Set((userDoc?.likedVideos || []).map((like) => String(like.shortVideo)));
    const list = videos.map((v) => ({
      ...projectVideo(v, playbackCtx),
      isLike: likedIds.has(String(v._id)),
    }));

    res.json({
      status: true,
      message: 'Retrieved videos from a specific movie series for the user.',
      totalVideosCount: list.length,
      // [推测] 原版在顶层回传广告解锁上限与用户当日信息，供播放页直接使用。
      // L67：匿名一律为 null——余额 / VIP / 广告额度不得进入公开 JSON 或 SSR HTML。
      movieSeriesMaxAdsForFreeView: maxAds,
      userInfo: userDoc ? { coin, episodeUnlockAds, isVip } : null,
      data: {
        _id: series._id,
        movieSeriesName: series.name,
        categoryName: series.category || '',
        movieSeriesDescription: series.description || '',
        movieSeriesThumbnail: series.thumbnail || '',
        // L40：新增字段，旧标量键保持不变；SSR / OG 用 localized 输出当前语言
        localized: {
          name: pickLocalized(series, 'name', locale).value,
          description: pickLocalized(series, 'description', locale).value,
          thumbnail: pickLocalized(series, 'thumbnail', locale).value,
        },
        movieSeriesMaxAdsForFreeView: maxAds,
        vipUnlock: !!series.vipUnlock,
        isAddedToList,
        // L73：内容实际可用语言版本（供 SSR hreflang 精确互链）
        languages: Array.isArray(series.languages) ? series.languages : [],
        // L73：公开可见性——撤下/未发布不得索引，声明许可地区的内容不进公开目录
        publicAccess: resolvePublicAccess(series, { now: new Date() }),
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
  markSessionScoped(res);
  try {
    const start = toInt(req.query.start, 1);
    const limit = Math.min(50, toInt(req.query.limit, 5));
    // L67：请求 userId 不参与授权；无有效会话时退回公开投影（点赞/片单/解锁态为空）。
    const userId = sessionUserId(req);

    const region = resolveRequestMarketRegion(req).region;
    const locale = resolveRequestLocale(req);
    // start is a 1-based offset. Filter before paging so empty series cannot
    // displace playable titles or be mistaken for video IDs.
    const page = await MovieSeries.aggregate([
      { $match: applyAvailability({}, { region, strictUnknown: true }) },
      { $sort: { createdAt: -1, _id: -1 } },
      { $lookup: {
        from: ShortVideo.collection.name, localField: '_id', foreignField: 'movieSeries._id',
        pipeline: [{ $match: { episodeNumber: { $gt: 0 } } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: 'episodes',
      } },
      { $match: { 'episodes.0': { $exists: true } } },
      { $skip: start - 1 },
      { $limit: limit + 1 },
    ]);
    const seriesList = page.slice(0, limit);

    // L20：推荐分组与详情共用同一授权口径（含付费墙地址隐藏）
    const setting = await Setting.findOne().lean();
    const allVideos = await ShortVideo.find({
      'movieSeries._id': { $in: seriesList.map((s) => s._id) },
      episodeNumber: { $gt: 0 },
    })
      .sort({ episodeNumber: 1, _id: 1 })
      .lean();
    const videosBySeries = new Map();
    for (const v of allVideos) {
      const key = String(v.movieSeries?._id);
      if (!videosBySeries.has(key)) videosBySeries.set(key, []);
      videosBySeries.get(key).push(v);
    }
    const unlockRows = userId
      ? await UnlockHistory.find({
          user: userId,
          shortVideo: { $in: allVideos.map((v) => v._id) },
        }).select('shortVideo')
      : [];
    const groupUnlockedSet = new Set(unlockRows.map((r) => String(r.shortVideo)));

    // [推测] 原版按用户维度统计：是否已加入列表 / 列表总人数 / 是否点赞
    const user = userId ? await User.findById(userId).lean() : null;
    const likedVideoIds = new Set(
      (user?.likedVideos || []).map((v) => String(v.shortVideo)).filter(Boolean)
    );
    const listRows = userId
      ? await UserVideoList.find({ user: userId }).select('movieSeries').lean()
      : [];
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
      const seriesVideos = videosBySeries.get(String(series._id)) || [];
      const first = seriesVideos[0];
      if (!first) continue;
      const thumbnail = pickLocalized(series, 'thumbnail', locale).value;
      const ctx = { user, series, setting, unlockedVideoIds: [...groupUnlockedSet], region };
      const rep = first ? projectVideo(first, ctx) : null;
      data.push({
        _id: series._id,
        movieSeriesName: pickLocalized(series, 'name', locale).value,
        movieSeriesDescription: pickLocalized(series, 'description', locale).value,
        movieSeriesThumbnail: thumbnail,
        isAddedList: mySeriesIds.has(String(series._id)),
        totalAddedToList: totalAddedMap[String(series._id)] || 0,
        videos: rep
          ? {
              _id: rep._id,
              episodeNumber: rep.episodeNumber,
              videoImage: first.videoImage || thumbnail,
              videoUrl: rep.videoUrl,
              isLocked: rep.isLocked,
              isLike: likedVideoIds.has(String(first._id)),
              totalLikes: rep.totalLikes,
              // L38：推荐页字幕与详情共用同一受控投影（未授权时为空）
              subtitles: rep.subtitles,
              subtitleUrls: rep.subtitleUrls,
            }
          : null,
        totalLockedVideos: seriesVideos.filter((v) =>
          resolvePlayback({ ...ctx, video: v }).isLocked
        ).length,
        totalVideos: seriesVideos.length,
      });
    }

    res.json({
      status: true,
      message: 'Retrieved grouped videos by movie series.',
      nextStart: page.length > limit ? start + limit : null,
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
    if (!validId(shortVideoId)) {
      return res.status(400).json({ status: false, message: 'Oops! Invalid details.' });
    }
    const video = await ShortVideo.findById(shortVideoId);
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });

    const user = await User.findById(req.user.id);
    // L20：付费入口同样走统一授权判断；会员专享/未发布/地区不符不得用金币绕过
    let seriesDoc = null;
    if (video.movieSeries?._id) {
      seriesDoc = await MovieSeries.findById(video.movieSeries._id)
        .select(SERIES_POLICY_FIELDS)
        .lean();
    }
    const [setting, unlockRows] = await Promise.all([
      Setting.findOne().lean(),
      UnlockHistory.find({ user: req.user.id, shortVideo: video._id }).select('shortVideo').lean(),
    ]);
    const policy = resolvePlayback({
      user,
      series: seriesDoc,
      video,
      setting,
      unlockedVideoIds: unlockRows.map((r) => r.shortVideo),
      // L68：解锁入口与目录 / 详情 / 媒体共用同一地区口径。
      region: resolveRequestMarketRegion(req).region,
    });
    if (!policy.canWatch && policy.status !== PLAYBACK_STATUS.LOCKED) {
      return res.status(403).json({
        status: false,
        code: 'playback_forbidden',
        playbackStatus: policy.status,
        message: 'Playback not authorized',
      });
    }
    if (policy.canWatch) {
      const message = policy.status === PLAYBACK_STATUS.UNLOCKED ? 'Unlocked' : 'Free watch';
      return res.json({ status: true, message, userCoin: user.coin, data: { video, newlyUnlocked: false } });
    }

    // L17：扣款 + 流水 + 解锁记录走统一账本（条件余额、幂等键、事务一致）
    const result = await unlockPaidVideo({
      userId: req.user.id,
      shortVideoId: video._id,
      cost: video.coin,
    });
    if (!result.ok && result.code === 'INSUFFICIENT') {
      return res.status(400).json({
        status: false,
        message: 'Insufficient coins',
        userCoin: user.coin,
      });
    }
    const fresh = await User.findById(req.user.id).lean();
    res.json({ status: true, message: 'Unlocked', userCoin: fresh?.coin ?? 0,
      data: { video, newlyUnlocked: result.ok && result.duplicate === false } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/viewAdToUnlockVideo?userId=&movieWebseriesId=&shortVideoId=
router.post('/viewAdToUnlockVideo', clientUserAuth, async (req, res) => {
  try {
    const shortVideoId = req.body?.shortVideoId || req.query.shortVideoId;
    if (!validId(shortVideoId)) {
      return res.status(400).json({ status: false, message: 'Oops! Invalid details.' });
    }
    const video = await ShortVideo.findById(shortVideoId);
    if (!video) return res.status(404).json({ status: false, message: 'Video not found' });

    // L20：先过统一授权（会员专享/未发布/地区不符不允许广告解锁）
    let seriesDoc = null;
    if (video.movieSeries?._id) {
      seriesDoc = await MovieSeries.findById(video.movieSeries._id)
        .select(SERIES_POLICY_FIELDS)
        .lean();
    }
    const authSetting = await Setting.findOne().lean();
    const adPolicy = resolvePlayback({
      user: await User.findById(req.user.id).lean(),
      series: seriesDoc,
      video,
      setting: authSetting,
      unlockedVideoIds: [],
      // L68：广告解锁同样只认统一地区信号。
      region: resolveRequestMarketRegion(req).region,
    });
    if (!adPolicy.canWatch && adPolicy.status !== PLAYBACK_STATUS.LOCKED) {
      return res.status(403).json({
        status: false,
        code: 'playback_forbidden',
        playbackStatus: adPolicy.status,
        message: 'Playback not authorized',
      });
    }

    // L19：无可信广告证明时默认关闭看广告解锁
    const setting = authSetting;
    const adGate = assertAdUnlockAllowed(setting);
    if (!adGate.ok) return sendClientError(res, adGate.status, adGate.code, adGate.message);

    // L17：广告解锁记录经统一账本，重复上报不产生第二条
    const entry = await recordUnlockEntry({
      userId: req.user.id,
      shortVideo: video._id,
      coinSpent: 0,
      unlockType: 'ad',
      bizKey: `ad-unlock:${req.user.id}:${video._id}`,
    });

    const user = await User.findById(req.user.id);
    res.json({ status: true, message: 'Unlocked by ad', userCoin: user.coin,
      data: { video, newlyUnlocked: !adPolicy.canWatch && entry.duplicate === false } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/unlockEpisodesAutomatically?userId=&shortVideoIds=
router.post('/unlockEpisodesAutomatically', clientUserAuth, async (req, res) => {
  try {
    const { shortVideoIds } = req.body || {};
    if (
      !Array.isArray(shortVideoIds) ||
      shortVideoIds.length === 0 ||
      shortVideoIds.length > 100 ||
      !shortVideoIds.every((id) => typeof id === 'string' && validId(id))
    ) {
      return res.status(400).json({
        status: false,
        message: 'shortVideoIds 必须为不超过 100 个合法 ID 的数组',
      });
    }
    const user = await User.findById(req.user.id);
    const isVip = !!(user.plan && user.planExpiry && new Date(user.planExpiry) > new Date());
    // $in 会忽略已删除的集并合并重复 ID。先确认整批存在，再核价和扣币。
    const requestedIds = [...new Set(shortVideoIds.map((id) => id.toLowerCase()))];
    const videos = await ShortVideo.find({ _id: { $in: requestedIds } });
    if (videos.length !== requestedIds.length) {
      return res.status(404).json({ status: false, message: 'Video not found' });
    }
    const region = resolveRequestMarketRegion(req).region;

    // L20：批量入口先做统一授权——硬拒绝整单拒绝；试看/已授权集不计费
    const seriesIds = [
      ...new Set(
        videos
          .map((v) => String(v.movieSeries?._id))
          .filter((s) => s && s !== 'undefined')
      ),
    ];
    const [setting, unlockRows, seriesDocs] = await Promise.all([
      Setting.findOne().lean(),
      UnlockHistory.find({
        user: req.user.id,
        shortVideo: { $in: videos.map((v) => v._id) },
      }).select('shortVideo'),
      seriesIds.length
        ? MovieSeries.find({ _id: { $in: seriesIds } })
            .select(SERIES_POLICY_FIELDS)
            .lean()
        : [],
    ]);
    const unlockedSet = new Set(unlockRows.map((r) => String(r.shortVideo)));
    const seriesMap = new Map(seriesDocs.map((s) => [String(s._id), s]));
    const hardDeniedIds = [];
    const payable = [];
    for (const v of videos) {
      const p = resolvePlayback({
        user,
        series: seriesMap.get(String(v.movieSeries?._id)) || null,
        video: v,
        setting,
        unlockedVideoIds: [...unlockedSet],
        region,
      });
      if (!p.canWatch && p.status !== PLAYBACK_STATUS.LOCKED) {
        hardDeniedIds.push(String(v._id));
      } else if (!p.canWatch) {
        payable.push(v);
      }
    }
    if (hardDeniedIds.length) {
      return res.status(403).json({
        status: false,
        code: 'playback_forbidden',
        message: 'Playback not authorized',
        data: { denied: hardDeniedIds },
      });
    }
    if (payable.length === 0) {
      return res.json({
        status: true,
        message: isVip ? 'VIP free' : 'Unlocked',
        userCoin: user.coin,
        data: { coins: user.coin, unlocked: shortVideoIds },
      });
    }

    const totalCost = payable.reduce((sum, v) => sum + (Number(v.coin) || 0), 0);
    if (user.coin < totalCost) {
      return res.status(400).json({ status: false, message: 'Insufficient coins', userCoin: user.coin, data: { required: totalCost } });
    }

    // L17：批量解锁走统一账本——汇总扣款 + 逐条幂等解锁记录，同事务
    const result = await unlockEpisodesAuto({ userId: req.user.id, videos: payable });
    if (!result.ok && result.code === 'INSUFFICIENT') {
      return res.status(400).json({
        status: false,
        message: 'Insufficient coins',
        userCoin: user.coin,
        data: { required: totalCost },
      });
    }

    res.json({
      status: true,
      message: 'Unlocked',
      userCoin: result.userCoin ?? user.coin,
      data: { coins: result.userCoin ?? user.coin, unlocked: shortVideoIds },
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 自动解锁偏好（原版 PATCH unlockEpisodesAuto?userId=&movieWebseriesId=&shortVideoId=&type=）
// [推测] 原版将该偏好持久化到用户维度；此处记录审计日志，前端同时写入 localStorage
router.patch('/unlockEpisodesAuto', clientUserAuth, async (req, res) => {
  try {
    const { userId, movieWebseriesId, shortVideoId, type } = req.query;
    if (type !== 'true' && type !== 'false') {
      return res.status(400).json({ status: false, message: 'type 必须为 true/false' });
    }
    if (movieWebseriesId && !validId(movieWebseriesId)) {
      return res.status(400).json({ status: false, message: 'Invalid movieWebseriesId !' });
    }
    if (shortVideoId && !validId(shortVideoId)) {
      return res.status(400).json({ status: false, message: 'Invalid shortVideoId !' });
    }
    console.log(`[AutoUnlock] user=${req.user.id} series=${movieWebseriesId || ''} video=${shortVideoId || ''} type=${type}`);
    res.json({ status: true, message: 'Success', data: { autoUnlock: type === 'true' } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// 对齐原版 shortVideo/likeOrDislikeOfVideo?userId=&videoId=
// 语义：切换点赞；若显式传入 isLike 则置为指定状态
router.post('/likeOrDislikeOfVideo', clientUserAuth, async (req, res) => {
  try {
    // L15：主体固定为会话用户，忽略请求传入 userId
    const userId = req.user.id;
    const shortVideoId =
      req.body?.shortVideoId || req.body?.videoId || req.query.videoId || req.query.shortVideoId;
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
