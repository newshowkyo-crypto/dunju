'use strict';

/**
 * L20 剧集与视频服务端授权判断（唯一口径）。
 *
 * 统一处理：发布窗口（publishStart/publishEnd，缺省回退 releaseDate）、地区期限
 * （regions 清单，声明限制后调用方必须给出所属区域，否则保守拒绝）、试看集
 * （freeEpisodesForNonVip）、已购/已解锁记录、付费墙和 VIP 到期。
 *
 * 列表投影只输出 API 合同字段；锁定/未授权内容一律清空 videoUrl，避免媒体地址泄露。
 * 私有存储强制与凭证消费由 L21/L22 落地；本模块先定义不可伪造的短时媒体凭证签发接口。
 */

const crypto = require('crypto');
// 地区与撤下规则统一由 region-policy 提供（L36：地区状态与播放权限共用规则）
const { resolveRegionGate, isTakedown } = require('./region-policy');
// L38：字幕轨道与授权共用同一口径——未授权时连字幕地址也不下发
const { publicSubtitleTracks, legacySubtitleMap } = require('../lib/subtitles');

const PLAYBACK_STATUS = Object.freeze({
  ALLOWED: 'allowed',
  FREE_PREVIEW: 'free_preview',
  UNLOCKED: 'unlocked',
  LOCKED: 'locked',
  VIP_REQUIRED: 'vip_required',
  UNPUBLISHED: 'unpublished',
  REGION_BLOCKED: 'region_blocked',
  TAKEDOWN: 'takedown',
});

// 策略读取的剧集字段集中在此，防止部分加载时丢失撤片状态与定时发布窗口。
const SERIES_POLICY_FIELDS = 'isActive takedownStatus publishAt vipUnlock regions allowedRegions publishStart publishEnd releaseDate';

const MEDIA_CREDENTIAL_TTL_MS = 15 * 60 * 1000;
const DEFAULT_FREE_EPISODES = 2;

const EMPTY_SET = new Set();

function toIdSet(values) {
  if (!values) return EMPTY_SET;
  const list = values instanceof Set ? [...values] : Array.from(values);
  return new Set(list.filter((v) => v != null && v !== '').map(String));
}

// VIP 到期以 planExpiry 为准；缺 plan 或过期即非会员
function isVipActive(user, now = new Date()) {
  if (!user || !user.plan || !user.planExpiry) return false;
  const expiry = user.planExpiry instanceof Date ? user.planExpiry : new Date(user.planExpiry);
  return !Number.isNaN(expiry.getTime()) && expiry.getTime() > now.getTime();
}

function isPublishedAt({ video, series }, now) {
  // L36：显式 publishAt 优先；未设置时保持既有 publishStart 行为；再缺省回退 releaseDate。
  const explicitStarts = [video?.publishAt, series?.publishAt].filter(Boolean);
  const starts = explicitStarts.length
    ? explicitStarts
    : [video?.publishStart, series?.publishStart].filter(Boolean);
  const ends = [video?.publishEnd, series?.publishEnd].filter(Boolean);
  if (!starts.length && video?.releaseDate) starts.push(video.releaseDate);
  if (!starts.length && series?.releaseDate) starts.push(series.releaseDate);

  for (const start of starts) {
    const d = start instanceof Date ? start : new Date(start);
    if (!Number.isNaN(d.getTime()) && d.getTime() > now.getTime()) return false;
  }
  for (const end of ends) {
    const d = end instanceof Date ? end : new Date(end);
    if (!Number.isNaN(d.getTime()) && d.getTime() < now.getTime()) return false;
  }
  return true;
}

/**
 * 解析单次播放授权。返回统一状态：
 * { canWatch, status, reason, isLocked, videoUrl }
 * reason 取值：free / unlocked / vip / paywall / unavailable / region。
 */
function resolvePlayback({
  user = null,
  series = null,
  video = null,
  setting = null,
  unlockedVideoIds = [],
  region = null,
  now = new Date(),
}) {
  if (!video) {
    return {
      canWatch: false,
      status: PLAYBACK_STATUS.UNPUBLISHED,
      reason: 'unavailable',
      isLocked: true,
      videoUrl: '',
    };
  }

  // 撤下优先于发布窗口与地区判断（运营下架的内容任何人都不可播）
  if (series?.isActive === false || isTakedown(series) || isTakedown(video)) {
    return {
      canWatch: false,
      status: PLAYBACK_STATUS.TAKEDOWN,
      reason: 'unavailable',
      isLocked: true,
      videoUrl: '',
    };
  }

  if (!isPublishedAt({ video, series }, now)) {
    return {
      canWatch: false,
      status: PLAYBACK_STATUS.UNPUBLISHED,
      reason: 'unavailable',
      isLocked: true,
      videoUrl: '',
    };
  }

  // 地区准入与列表/后台预览共用 region-policy 的同一实现
  const regionGate = resolveRegionGate({ video, series, region });
  if (!regionGate.allowed) {
    return {
      canWatch: false,
      status: PLAYBACK_STATUS.REGION_BLOCKED,
      reason: regionGate.reason || 'region',
      isLocked: true,
      videoUrl: '',
    };
  }

  const vip = isVipActive(user, now);
  const seriesVipOnly = !!series?.vipUnlock;
  if (seriesVipOnly && !vip) {
    return {
      canWatch: false,
      status: PLAYBACK_STATUS.VIP_REQUIRED,
      reason: 'vip',
      isLocked: true,
      videoUrl: '',
    };
  }

  const unlockedSet = toIdSet(unlockedVideoIds);
  if (vip) {
    return { canWatch: true, status: PLAYBACK_STATUS.ALLOWED, reason: 'vip', isLocked: false, videoUrl: video.videoUrl || '' };
  }
  if (unlockedSet.has(String(video._id))) {
    return { canWatch: true, status: PLAYBACK_STATUS.UNLOCKED, reason: 'unlocked', isLocked: false, videoUrl: video.videoUrl || '' };
  }
  if (video.isLocked === false) {
    return { canWatch: true, status: PLAYBACK_STATUS.FREE_PREVIEW, reason: 'free', isLocked: false, videoUrl: video.videoUrl || '' };
  }
  const freeEpisodes = Number(setting?.freeEpisodesForNonVip ?? DEFAULT_FREE_EPISODES);
  if (freeEpisodes > 0 && Number(video.episodeNumber) <= freeEpisodes) {
    return { canWatch: true, status: PLAYBACK_STATUS.FREE_PREVIEW, reason: 'free', isLocked: false, videoUrl: video.videoUrl || '' };
  }
  return { canWatch: false, status: PLAYBACK_STATUS.LOCKED, reason: 'paywall', isLocked: true, videoUrl: '' };
}

/**
 * 列表/详情复用投影：键集与既有 API 合同一致，锁定态 media 地址为空。
 * L38：授权后同时输出字幕轨道（subtitles + 兼容 subtitleUrls）；
 * 未授权（锁定/未发布/地区/撤下/会员门槛）一律清空。
 */
function projectVideo(video, context = {}) {
  const resolved = resolvePlayback({ ...context, video });
  const authorized = !!resolved.canWatch && !resolved.isLocked;
  return {
    _id: video._id,
    episodeNumber: video.episodeNumber,
    videoImage: video.videoImage,
    videoUrl: resolved.videoUrl,
    duration: video.duration,
    isLocked: resolved.isLocked,
    ...(context.includePlaybackStatus ? { playbackStatus: resolved.status } : {}),
    coin: video.coin || 0,
    totalLikes: video.totalLikes || 0,
    subtitles: authorized ? publicSubtitleTracks(video) : [],
    subtitleUrls: authorized ? legacySubtitleMap(video) : {},
  };
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

function hmac(secret, body) {
  return crypto.createHmac('sha256', secret).update(body).digest('base64url');
}

/**
 * 签发短时媒体凭证（L20 定义接口；L21/L22 在私有媒体路由消费）。
 * payload 绑定用户、单集、剧集、地区与有效期，篡改/换密钥/过期均验证失败。
 */
function issueMediaCredential({
  user = null,
  video = null,
  series = null,
  region = null,
  now = Date.now(),
  ttlMs = MEDIA_CREDENTIAL_TTL_MS,
  secret,
}) {
  if (!secret) throw new Error('media credential secret is required');
  if (!video?._id && video == null) throw new Error('video is required');
  const expiresAt = now + ttlMs;
  const payload = {
    v: 1,
    uid: String(user?.id || user?._id || ''),
    vid: String(video?._id || ''),
    sid: series?._id ? String(series._id) : null,
    region: region || null,
    iat: now,
    exp: expiresAt,
  };
  const body = base64url(JSON.stringify(payload));
  return {
    token: `${body}.${hmac(secret, body)}`,
    expiresAt: new Date(expiresAt).toISOString(),
    scope: {
      userId: payload.uid,
      shortVideoId: payload.vid,
      movieSeriesId: payload.sid,
      region: payload.region,
    },
  };
}

function verifyMediaCredential(token, { secret, now = Date.now() } = {}) {
  if (!secret || typeof token !== 'string') return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmac(secret, body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || payload.exp == null || payload.exp <= now) return null;
  if (payload.iat != null && payload.iat > now) return null;
  return payload;
}

module.exports = {
  PLAYBACK_STATUS,
  SERIES_POLICY_FIELDS,
  MEDIA_CREDENTIAL_TTL_MS,
  DEFAULT_FREE_EPISODES,
  isVipActive,
  resolvePlayback,
  projectVideo,
  issueMediaCredential,
  verifyMediaCredential,
};
