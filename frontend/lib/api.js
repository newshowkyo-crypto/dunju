/**
 * 前端 API 客户端
 * 对齐原版 _app chunk 的接口表与请求拦截器：
 *   - 始终附加 `key` 头（构建期公开常量，与原版一致）
 *   - 已登录时附加 `Authorization: Bearer <token>`
 *   - 路径为 `api/client/<模块>/<动作>`
 */
import { LOCALE_COOKIE } from './locale';

const PUBLIC_API = (process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:81').replace(/\/+$/, '');
// VPS 只将客户端接口和媒体转发到 API，法务静态页保留原地址。
const API_BASE = process.env.NEXT_PUBLIC_H5_SAME_ORIGIN === '1' ? '' : PUBLIC_API;
const CLIENT_KEY = process.env.NEXT_PUBLIC_CLIENT_KEY || '';

// L37：所有请求携带用户当前语言，后端据此做地区门控与本地化输出。
function getStoredLocaleFromCookie() {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]+)`));
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch (e) {
    return '';
  }
}

// 对齐原版模块 5471：服务条款 / 隐私政策的回退地址（指向 API 服务）
export function apiBaseUrl() {
  return API_BASE;
}
export const LEGAL_LINKS = {
  privacy: `${PUBLIC_API}/privacy-policy`,
  terms: `${PUBLIC_API}/terms-of-service`,
};

export function getToken() {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('user_token') || '';
}

export function setToken(token) {
  if (typeof window === 'undefined') return;
  if (token) localStorage.setItem('user_token', token);
  else localStorage.removeItem('user_token');
}

// 登录态本地持久化 —— 对齐原版 _app 的存储键（userId / user / isAuth / anonymousUser / isAnonymous）
// 复刻版以 user_token 取代原版的 firebaseToken，其余键保持一致，便于刷新后同步恢复登录态
export function persistAuth(user, token) {
  if (typeof window === 'undefined') return;
  if (!user) return;
  const anonymous = !!(user.isAnonymouse || user.loginType === 3);
  localStorage.setItem('userId', user._id || user.id || '');
  localStorage.setItem('user', JSON.stringify(user));
  localStorage.setItem('isAuth', 'true');
  if (anonymous) {
    localStorage.setItem('anonymousUser', JSON.stringify(user));
    localStorage.setItem('isAnonymous', 'true');
  } else {
    localStorage.removeItem('anonymousUser');
    localStorage.removeItem('isAnonymous');
  }
  if (token) setToken(token);
}

export function clearAuth() {
  if (typeof window === 'undefined') return;
  setToken('');
  ['userId', 'user', 'isAuth', 'anonymousUser', 'isAnonymous'].forEach((k) =>
    localStorage.removeItem(k)
  );
}

// 同步读取本地缓存的登录用户（用于首帧渲染前恢复登录态）
export function getCachedUser() {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem('user');
  if (!raw || raw === 'null' || raw === 'undefined') return null;
  try {
    const user = JSON.parse(raw);
    // Only a live profile response may supply a management destination.
    if (user) delete user.operatorLogin;
    return user;
  } catch (e) {
    return null;
  }
}

// L69：地区只来自显式 URL 参数并记忆到 sessionStorage；绝不从 locale 推导。
// 服务端按 x-region / ?region= 解析唯一市场口径（L68）。
const REGION_PATTERN = /^[a-z]{2}$/;
const REGION_STORAGE_KEY = 'lume_region';

export function resolveRegionFromWindow() {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('region') || params.get('market') || '').trim().toLowerCase();
  let region = REGION_PATTERN.test(raw) ? raw : '';
  if (!region) {
    try {
      region = String(window.sessionStorage.getItem(REGION_STORAGE_KEY) || '')
        .trim()
        .toLowerCase();
    } catch (e) {
      region = '';
    }
  }
  if (!REGION_PATTERN.test(region)) return '';
  try {
    window.sessionStorage.setItem(REGION_STORAGE_KEY, region);
  } catch (e) {
    // 隐私模式等场景下写入失败不影响本次请求
  }
  return region;
}

export function getHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (CLIENT_KEY) headers.key = CLIENT_KEY;
  const locale = getStoredLocaleFromCookie();
  if (locale) headers['x-locale'] = locale;
  const region = resolveRegionFromWindow();
  if (region) headers['x-region'] = region;
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function request(method, path, body) {
  const opts = { method, headers: getHeaders() };
  if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
  const res = await fetch(`${API_BASE}${path}`, opts);
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = { status: false, message: 'Network error' };
  }
  // A delayed response from an old session must not sign out a new user.
  const revoked = (res.status === 401 && ['UNAUTHORIZED', 'SESSION_REVOKED'].includes(data?.code)) ||
    (res.status === 403 && data?.code === 'ACCOUNT_BLOCKED');
  if (revoked && typeof window !== 'undefined' && opts.headers.Authorization &&
    opts.headers.Authorization === 'Bearer ' + getToken() &&
    !['/api/client/user/loginOrSignUp', '/api/client/user/authenticateOrRegister', '/api/client/user/resetPassword',
      '/api/client/user/verifyEmail'].includes(path)) {
    clearAuth();
    window.dispatchEvent(new Event('client-session-expired'));
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path, body) => request('DELETE', path, body),
};

// 资源地址：图片/视频走 API 服务
export function assetUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  if (path.startsWith('/uploads/')) return `${API_BASE}${path}`;
  return path;
}

// L22：/uploads 下的视频为私有媒体，直链仅免费样片可用；其余需换短时凭证经 /stream 读取
export function isPrivateMediaPath(url) {
  if (!url || !/^\/uploads\//.test(url)) return false;
  return /\.(mp4|m4v|mov|mkv|webm|ts|m3u8)([?#]|$)/i.test(url);
}

// L86：读取该短剧当前已发布的真实转码档位（未授权/未完成返回空列表，不影响原有直链流程）
export async function fetchRenditions(videoId) {
  const id = String(videoId || '');
  if (!id) return [];
  const data = await api.get(`/api/client/media/renditions?videoId=${encodeURIComponent(id)}`);
  if (!data || !data.status || !Array.isArray(data.data?.renditions)) return [];
  return data.data.renditions.filter((item) => item && item.url);
}

// L86：默认选档口径——优先指定清晰度，否则取最高档；调用方负责失败回退原始地址
export function pickRendition(renditions, { preferredHeight = 0 } = {}) {
  if (!Array.isArray(renditions) || !renditions.length) return null;
  const list = renditions.filter((item) => item && item.url);
  if (!list.length) return null;
  if (Number(preferredHeight) > 0) {
    const hit = list.find((item) => Number(item.height) === Number(preferredHeight));
    if (hit) return hit;
  }
  return list.reduce(
    (best, cur) => (Number(cur.height) > Number(best.height) ? cur : best),
    list[0]
  );
}

// L103：带原因的凭证换取。denied=true 表示服务端明确拒绝授权（401/403），
// 调用方据此直接落到原地址兜底，不再逐个尝试其它档位凭证。
export async function fetchMediaStreamUrlDetailed(mediaPath) {
  let res = null;
  try {
    res = await fetch(`${API_BASE}/api/client/media/token?path=${encodeURIComponent(mediaPath)}`, {
      headers: getHeaders(),
    });
  } catch (e) {
    return { ok: false, url: '', denied: false, reason: 'network' };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!data || !data.status || !data.data || !data.data.url) {
    return {
      ok: false,
      url: '',
      denied: res.status === 401 || res.status === 403,
      reason: `status-${res.status}`,
    };
  }
  const url = String(data.data.url);
  const absolute = /^https?:\/\//.test(url)
    ? url
    : url.startsWith('/api/')
      ? `${apiBaseUrl()}${url}`
      : assetUrl(url);
  return { ok: true, url: absolute, denied: false, reason: '' };
}

// 换取短时媒体流地址；无权限或未登录返回 null（调用方回退直链，免费样片仍可播）
export async function fetchMediaStreamUrl(mediaPath) {
  const result = await fetchMediaStreamUrlDetailed(mediaPath);
  return result.ok ? result.url : null;
}

// ===== 模块：setting =====
export async function fetchSettings() {
  return api.get('/api/client/setting/retrieveSettingsForUser');
}

// ===== 模块：user =====
export async function fetchProfile(userId = '') {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  return api.get(`/api/client/user/fetchProfile${qs}`);
}

export async function loginOrSignUp(payload) {
  return api.post('/api/client/user/loginOrSignUp', payload);
}

export async function authenticateOrRegister(payload) {
  return api.post('/api/client/user/authenticateOrRegister', payload);
}

// L42：邮箱验证/找回。响应中的 delivered 为服务端如实结果——
// 未配置真实邮件通道时为 false，调用方不得据此提示「已发送成功」。
export async function resendVerificationEmail() {
  return api.post('/api/client/user/resendVerificationEmail', {});
}

export async function forgotPassword(email) {
  return api.post('/api/client/user/forgotPassword', { email });
}

export async function resetPassword(token, newPassword) {
  return api.post('/api/client/user/resetPassword', { token, newPassword });
}

// L81：邮箱验证改为显式 POST 确认（GET 不再消费令牌，避免预览/预取提前消耗）。
export async function verifyEmail(token) {
  return api.post('/api/client/user/verifyEmail', { token, confirm: true });
}

// L44：服务端要求显式 confirm=true；页面已用窗口确认取得本人意图，这里再带上服务端确认位
export async function deleteUserAccount() {
  return api.del('/api/client/user/deleteUserAccount', { confirm: true });
}

// L13：登出即通知服务端撤销会话（best-effort，失败也要本地清态）
export async function logoutUser() {
  return api.post('/api/client/user/logout', {});
}

// 对齐原版：PATCH user/validateAndApplyReferralCode?userId=&referralCode=
export async function applyReferral(userId, referralCode) {
  const qs = new URLSearchParams({
    userId: userId || '',
    referralCode: referralCode || '',
  });
  return api.patch(`/api/client/user/validateAndApplyReferralCode?${qs.toString()}`);
}

// 对齐原版：PATCH user/handleAdWatchReward?userId=&coinEarnedFromAd=
export async function adWatchReward(userId = '', coinEarnedFromAd = 0, adLabel = '') {
  const qs = new URLSearchParams({ userId: userId || '' });
  if (coinEarnedFromAd) qs.set('coinEarnedFromAd', String(coinEarnedFromAd));
  if (adLabel) qs.set('adLabel', adLabel);
  return api.patch(`/api/client/user/handleAdWatchReward?${qs.toString()}`);
}

export async function handleAdWatchReward(adId) {
  return api.post('/api/client/user/handleAdWatchReward', { adId });
}

// ===== 模块：movieSeries =====
export async function fetchMovieSeries(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return api.get(`/api/client/movieSeries/fetchMoviesSeries${qs ? '?' + qs : ''}`);
}

// 对齐原版 movieSeries/getTrendingMoviesSeries?start=&limit=
// 原版 helper（模块 531 内 o()）：先试 fetchTrendingMoviesSeries（线上 404），
// 失败再回退到 getTrendingMoviesSeries；hasMore = 本轮行数 >= limit。
export async function fetchTrendingPage(page = 1, limit = 10) {
  const start = (page - 1) * limit + 1;
  const res = await api.get(
    `/api/client/movieSeries/getTrendingMoviesSeries?start=${start}&limit=${limit}`
  );
  const rows = (res && (res.data || res.trending)) || [];
  return { ok: !!res?.status, rows, total: res && res.total, hasMore: rows.length >= limit };
}

export async function fetchNewReleases(userId = '', limit = 20) {
  const qs = new URLSearchParams({ start: '1', limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/movieSeries/fetchNewReleasesForUser?${qs.toString()}`);
}

// 对齐原版 movieSeries/fetchLatestContentForUser?start=&limit=&userId=
export async function fetchLatestContentPage(page = 1, userId = '', limit = 50) {
  const start = (page - 1) * limit + 1;
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  const res = await api.get(
    `/api/client/movieSeries/fetchLatestContentForUser?${qs.toString()}`
  );
  const rows = (res && (res.videos || res.data)) || [];
  return { ok: !!res?.status, rows, total: res && res.total };
}

// 对齐原版 movieSeries/getContentBySearch?searchString=
export async function searchContentPage({ query, userId, page = 1, limit = 10 } = {}) {
  // 原版无关键字时传字面量 'All'（区分大小写），后端据此返回全部影片
  const qs = new URLSearchParams({ searchString: query || 'All', start: page, limit });
  if (userId) qs.set('userId', userId);
  const res = await api.get(`/api/client/movieSeries/getContentBySearch?${qs.toString()}`);
  if (!res?.status || !Array.isArray(res.searchData) || !Number.isSafeInteger(res.total)) {
    throw new Error('Search failed');
  }
  return { items: res.searchData, total: res.total };
}

// 对齐原版 movieSeries/getFilterContent?start=&limit=&categories=&sortBy=
export async function fetchFilterContent({ page = 1, categories = [], languages = [], sortBy = '', memberOnly = false }) {
  const start = (page - 1) * 10 + 1;
  const qs = new URLSearchParams({ start: String(start), limit: '10' });
  if (memberOnly) qs.set('memberOnly', '1');
  if (categories.length) qs.set('categories', categories.join(','));
  if (languages.length) qs.set('languages', languages.join(','));
  if (sortBy) qs.set('sortBy', sortBy);
  const res = await api.get(`/api/client/movieSeries/getFilterContent?${qs.toString()}`);
  const rows = (res && (res.filterData || res.data)) || [];
  const total = (res && (res.totalCount || res.totalResults)) || 0;
  const hasMore = total ? start + rows.length - 1 < total : rows.length >= 10;
  return { ok: !!res?.status, rows, hasMore, total };
}

// 对齐原版 movieSeries/fetchMediaCollection?start=&limit=&userId=
export async function fetchMediaCollectionPage(userId = '', limit = 50) {
  const qs = new URLSearchParams({ start: '1', limit: String(limit) });
  if (userId) qs.set('userId', userId);
  const res = await api.get(`/api/client/movieSeries/fetchMediaCollection?${qs.toString()}`);
  return (res && (res.videos || res.data)) || [];
}

export async function fetchMediaCollection(userId = '') {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  return api.get(`/api/client/movieSeries/fetchMediaCollection${qs}`);
}

export async function fetchGroupedByGenre() {
  return api.get('/api/client/movieSeries/fetchMoviesGroupedByGenre');
}

// ===== 模块：category =====
export async function listCategory(start = 1, limit = 20) {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  return api.get(`/api/client/category/listCategory?${qs.toString()}`);
}

export async function fetchGenreContent(categoryId, userId = '') {
  const qs = new URLSearchParams({ categoryId: categoryId || '' });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/category/fetchGenreBasedMediaContent?${qs.toString()}`);
}

export async function fetchGenreMediaPage(categoryId, userId = '') {
  const res = await fetchGenreContent(categoryId, userId);
  return (res && (res.videos || res.data)) || [];
}

// ===== 模块：shortVideo =====
// 对齐原版：GET shortVideo/loadMovieSeriesVideosForUser?movieSeriesId=&userId=
export async function fetchVideosForSeries(movieSeriesId, userId = '') {
  const qs = new URLSearchParams({ movieSeriesId: movieSeriesId || '' });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/shortVideo/loadMovieSeriesVideosForUser?${qs.toString()}`);
}

// 对齐原版：GET shortVideo/getVideosGroupedByMovieSeries?start=&limit=5&userId=
export async function fetchForYouFeed(start = 1, limit = 5, userId = '') {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/shortVideo/getVideosGroupedByMovieSeries?${qs.toString()}`);
}

export async function getVideosGroupedByMovieSeries(movieSeriesId) {
  return api.get(
    `/api/client/shortVideo/getVideosGroupedByMovieSeries?movieSeriesId=${encodeURIComponent(
      movieSeriesId
    )}`
  );
}

// 对齐原版：POST shortVideo/likeOrDislikeOfVideo?userId=&videoId=
export async function likeVideo(userId, videoId) {
  const qs = new URLSearchParams({ userId: userId || '', videoId: videoId || '' });
  return api.post(`/api/client/shortVideo/likeOrDislikeOfVideo?${qs.toString()}`);
}

export async function likeOrDislike(videoId, isLike) {
  return api.post('/api/client/shortVideo/likeOrDislikeOfVideo', { videoId, isLike });
}

export async function deductCoinForVideoView(payload) {
  return api.post('/api/client/shortVideo/deductCoinForVideoView', payload);
}

export async function unlockEpisodesAutomatically(payload) {
  return api.post('/api/client/shortVideo/unlockEpisodesAutomatically', payload);
}

export async function viewAdToUnlockVideo(payload) {
  return api.post('/api/client/shortVideo/viewAdToUnlockVideo', payload);
}

// 对齐原版：PATCH shortVideo/unlockEpisodesAuto?userId=&movieWebseriesId=&shortVideoId=&type=
export async function setAutoUnlock(userId, movieWebseriesId, shortVideoId, type) {
  const qs = new URLSearchParams({
    userId: userId || '',
    movieWebseriesId: movieWebseriesId || '',
    shortVideoId: shortVideoId || '',
    type: type ? 'true' : 'false',
  });
  return api.patch(`/api/client/shortVideo/unlockEpisodesAuto?${qs.toString()}`);
}

// ===== 模块：coinplan =====
export async function fetchCoinPlans() {
  return api.get('/api/client/coinplan/fetchCoinplanByUser');
}

export async function processStripePayment(payload) {
  return api.post('/api/client/coinplan/processStripePayment', payload);
}

// L25：按订单独立查询支付状态（下单返回后仍可刷新，供支付成功页/3DS 回跳使用）
export async function fetchPaymentStatus(orderId, checkoutAttempt) {
  if (checkoutAttempt) return api.get(
    `/api/client/coinplan/fetchPaymentStatus?checkoutAttempt=${encodeURIComponent(checkoutAttempt)}`
  );
  if (!orderId) return null;
  return api.get(
    `/api/client/coinplan/fetchPaymentStatus?orderId=${encodeURIComponent(orderId)}`
  );
}

export async function fetchCoinplanHistoryOfUser(userId = '', start = 1, limit = 50) {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/coinplan/historyOfUser?${qs.toString()}`);
}

// ===== 模块：vipPlan =====
export async function fetchVipPlans() {
  return api.get('/api/client/vipPlan/fetchVipPlanByUser');
}

export async function processStripeVipPayment(payload) {
  return api.post('/api/client/vipPlan/processStripeVipPayment', payload);
}

// ===== 模块：dailyCoinReward =====
export async function fetchDailyReward(userId = '') {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  return api.get(`/api/client/dailyCoinReward/getDailyRewardCoinByUser${qs}`);
}

// 对齐原版：PATCH dailyCoinReward/handleDailyCheckInReward?userId=&dailyRewardCoin=
export async function dailyCheckIn(userId = '', dailyRewardCoin = 0) {
  const qs = new URLSearchParams({ userId: userId || '' });
  if (dailyRewardCoin) qs.set('dailyRewardCoin', String(dailyRewardCoin));
  return api.patch(`/api/client/dailyCoinReward/handleDailyCheckInReward?${qs.toString()}`);
}

export async function handleDailyCheckIn() {
  return api.post('/api/client/dailyCoinReward/handleDailyCheckInReward', {});
}

// ===== 模块：adRewardCoin =====
export async function fetchAdReward(userId = '') {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  return api.get(`/api/client/adRewardCoin/getAdRewardByUser${qs}`);
}

// ===== 模块：userVideoList =====
export async function fetchMyList(userId = '') {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : '';
  return api.get(`/api/client/userVideoList/getAllVideosAddedToMyListByUser${qs}`);
}

// 对齐原版：POST userVideoList/videoAddedToMyListByUser?userId=&movieSeriesId=
export async function toggleMyList(movieSeriesId, userId = '', inList) {
  const qs = new URLSearchParams({ movieSeriesId });
  if (userId) qs.set('userId', userId);
  return api.post(`/api/client/userVideoList/videoAddedToMyListByUser?${qs.toString()}`, { inList });
}

export async function addToList(userId, movieSeriesId) {
  const qs = new URLSearchParams({
    userId: userId || '',
    movieSeriesId: movieSeriesId || '',
  });
  return api.post(`/api/client/userVideoList/videoAddedToMyListByUser?${qs.toString()}`);
}

// ===== 模块：searchHistory =====
export async function fetchMostSearchedPage(page = 1, limit = 10) {
  const res = await api.get(
    `/api/client/searchHistory/getMostSearched?start=${page}&limit=${limit}`
  );
  const items = (res && (res.data || res.mostSearched)) || [];
  const total = (res && (res.totalResults || res.total)) || items.length;
  return { items, total };
}

export async function fetchMostSearched() {
  return api.get('/api/client/searchHistory/getMostSearched');
}

// ===== 模块：history =====
export async function fetchCoinHistoryOfUser(userId = '', start = 1, limit = 50) {
  return fetchCoinHistory(userId, start, limit);
}

export async function fetchHistoryEpisodeUnlockHistory(userId = '', start = 1, limit = 100) {
  return fetchEpisodeUnlockHistory(userId, start, limit);
}

export async function fetchCoinHistory(userId = '', start = 1, limit = 50) {
  // 原版合约要求 startDate / endDate 必须存在（值可为 "All"），否则返回 INVALID_DETAILS
  const qs = new URLSearchParams({ start: String(start), limit: String(limit), startDate: 'All', endDate: 'All' });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/history/fetchCoinHistoryByUser?${qs.toString()}`);
}

export async function fetchCoinplanHistory(userId = '', start = 1, limit = 50) {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/history/fetchCoinplanHistoryOfUser?${qs.toString()}`);
}

export async function fetchEpisodeUnlockHistory(userId = '', start = 1, limit = 100) {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/history/getEpisodeUnlockHistory?${qs.toString()}`);
}

// ===== 模块：watchHistory =====
// 云端按写入时间选出最近观看的一集。同剧串行上报，每集只保留最后一个断点。
const pendingProgress = new Map();

export function reportWatchProgress(userId, videoId, currentWatchTime = 0, seriesId) {
  const key = userId + (seriesId ? ':series:' + seriesId : ':video:' + videoId);
  const next = { currentWatchTime, token: getToken() };
  const pending = pendingProgress.get(key);
  if (pending) {
    // 切回上一集时，将它移到队尾，保留真实观看顺序。
    pending.updates.delete(videoId);
    pending.updates.set(videoId, next);
    return pending.done;
  }
  const queue = { updates: new Map([[videoId, next]]) };
  pendingProgress.set(key, queue);
  queue.done = flushWatchProgress(key, queue, userId);
  return queue.done;
}

async function flushWatchProgress(key, queue, userId) {
  let result;
  try {
    for (const [videoId, { currentWatchTime, token }] of queue.updates) {
      queue.updates.delete(videoId);
      if (getToken() !== token) continue;
      const qs = new URLSearchParams({
        userId: userId || '',
        videoId: videoId || '',
        currentWatchTime: String(currentWatchTime || 0),
      });
      try {
        result = await api.post(`/api/client/watchHistory/handleWatchHistoryCreation?${qs.toString()}`);
      } catch (err) {
        if (!queue.updates.size) throw err;
      }
    }
    return result;
  } finally {
    pendingProgress.delete(key);
  }
}

export async function handleWatchHistoryCreation(payload) {
  return api.post('/api/client/watchHistory/handleWatchHistoryCreation', payload);
}

export async function fetchWatchHistory(userId = '', start = 1, limit = 20) {
  const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
  if (userId) qs.set('userId', userId);
  return api.get(`/api/client/watchHistory/getWatchHistory?${qs.toString()}`);
}

// ===== 模块：contentpage =====
// L41：携带当前地区标签，服务端按 x-locale 解析本地化标题/正文（政策按地区可达）
export async function fetchContentPages(locale, slug) {
  const query = new URLSearchParams(slug ? { slug } : { view: 'summary' });
  if (locale) query.set('locale', locale);
  return api.get('/api/client/contentpage/retrieveContentPages?' + query);
}

// ===== 模块：report =====
export async function fetchReportReasons() {
  return api.get('/api/client/report/getReportReason');
}

// ===== 模块：notification =====
// 线上实测（2026-11-14）：原版站头「消息」未读红点来自该接口，
// 且必须带 lastReadAt（localStorage 的 lume_inbox_last_read_at）；
// 不带时原版返回历史未读总数（当前 2），带则返回 0，故原站头不显示红点。
export async function fetchInboxUnreadCount(lastReadAt = '') {
  const qs = lastReadAt ? `?lastReadAt=${encodeURIComponent(lastReadAt)}` : '';
  return api.get(`/api/client/notification/getInboxUnreadCount${qs}`);
}

// 对齐原版 notification/getInboxMessages（/messages 页数据源）
// 返回 { status, message, total, unreadCount, data:[{_id,title,description,image,createdAt,isUnread}] }
export async function fetchInboxMessages(lastReadAt = '') {
  const qs = lastReadAt ? `?lastReadAt=${encodeURIComponent(lastReadAt)}` : '';
  return api.get(`/api/client/notification/getInboxMessages${qs}`);
}

// 对齐原版：POST report/reportByUser。L87：正文只放 JSON body，URL 不带查询参数。
export async function createReport({ userId, type = 'video', reportReason, videoId }) {
const payload = {
type,
reportReason: reportReason || '',
videoId: videoId || '',
};
// 旧版兼容字段：仍放 body，服务端忽略，主体取会话用户。
if (userId) payload.userId = userId;
return api.post('/api/client/report/reportByUser', payload);
}

export async function reportContent(payload) {
  return createReport(payload);
}

// ===== 其他 =====
export async function searchContent(query) {
  return api.get(
    `/api/client/movieSeries/getContentBySearch?searchString=${encodeURIComponent(query)}`
  );
}

// 播放地址：/episodes/episode-<ep>-<name>-<id>
export function episodeHref(movie, episode = 1) {
  const name = encodeURIComponent((movie?.name || movie?.movieSeriesName || 'movie').replace(/\s+/g, '-'));
  const id = movie?._id || movie?.movieSeriesId;
  return `/episodes/episode-${episode}-${name}-${id}`;
}

export default api;
