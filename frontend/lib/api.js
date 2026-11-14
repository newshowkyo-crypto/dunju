/**
 * 前端 API 客户端
 * 对齐原版 _app chunk 的接口表与请求拦截器：
 *   - 始终附加 `key` 头（构建期公开常量，与原版一致）
 *   - 已登录时附加 `Authorization: Bearer <token>`
 *   - 路径为 `api/client/<模块>/<动作>`
 */
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:81';
const CLIENT_KEY = process.env.NEXT_PUBLIC_CLIENT_KEY || '';

// 对齐原版模块 5471：服务条款 / 隐私政策的回退地址（指向 API 服务）
export function apiBaseUrl() {
  return API_BASE.replace(/\/+$/, '');
}
export const LEGAL_LINKS = {
  privacy: `${apiBaseUrl()}/privacy-policy`,
  terms: `${apiBaseUrl()}/terms-of-service`,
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
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

export function getHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (CLIENT_KEY) headers.key = CLIENT_KEY;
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
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
};

// 资源地址：图片/视频走 API 服务
export function assetUrl(path) {
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  if (path.startsWith('/uploads/')) return `${API_BASE}${path}`;
  return path;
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

export async function deleteUserAccount() {
  return api.del('/api/client/user/deleteUserAccount');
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
  return { rows, total: res && res.total, hasMore: rows.length >= limit };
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
  return { rows, total: res && res.total };
}

// 对齐原版 movieSeries/getContentBySearch?searchString=
export async function searchContentPage({ query, userId } = {}) {
  // 原版无关键字时传字面量 'All'（区分大小写），后端据此返回全部影片
  const qs = new URLSearchParams({ searchString: query || 'All' });
  if (userId) qs.set('userId', userId);
  const res = await api.get(`/api/client/movieSeries/getContentBySearch?${qs.toString()}`);
  return (res && (res.searchData || res.data)) || [];
}

// 对齐原版 movieSeries/getFilterContent?start=&limit=&categories=&sortBy=
export async function fetchFilterContent({ page = 1, categories = [], languages = [], sortBy = '' }) {
  const start = (page - 1) * 10 + 1;
  const qs = new URLSearchParams({ start: String(start), limit: '10' });
  if (categories.length) qs.set('categories', categories.join(','));
  if (languages.length) qs.set('languages', languages.join(','));
  if (sortBy) qs.set('sortBy', sortBy);
  const res = await api.get(`/api/client/movieSeries/getFilterContent?${qs.toString()}`);
  const rows = (res && (res.filterData || res.data)) || [];
  const total = (res && (res.totalCount || res.totalResults)) || 0;
  const hasMore = total ? start + rows.length - 1 < total : rows.length >= 10;
  return { rows, hasMore, total };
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
export async function toggleMyList(movieSeriesId, userId = '') {
  const qs = new URLSearchParams({ movieSeriesId });
  if (userId) qs.set('userId', userId);
  return api.post(`/api/client/userVideoList/videoAddedToMyListByUser?${qs.toString()}`);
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
// 对齐原版：POST watchHistory/handleWatchHistoryCreation?userId=&videoId=&currentWatchTime=
export async function reportWatchProgress(userId, videoId, currentWatchTime = 0) {
  const qs = new URLSearchParams({
    userId: userId || '',
    videoId: videoId || '',
    currentWatchTime: String(currentWatchTime || 0),
  });
  return api.post(`/api/client/watchHistory/handleWatchHistoryCreation?${qs.toString()}`);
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
export async function fetchContentPages() {
  return api.get('/api/client/contentpage/retrieveContentPages');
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

// 对齐原版：POST report/reportByUser?userId=&type=video&reportReason=&videoId=
export async function createReport({ userId, type = 'video', reportReason, videoId }) {
  const qs = new URLSearchParams({
    userId: userId || '',
    type,
    reportReason: reportReason || '',
    videoId: videoId || '',
  });
  return api.post(`/api/client/report/reportByUser?${qs.toString()}`);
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
  const name = (movie?.name || movie?.movieSeriesName || 'movie').replace(/\s+/g, '-');
  const id = movie?._id || movie?.movieSeriesId;
  return `/episodes/episode-${episode}-${name}-${id}`;
}

export default api;
