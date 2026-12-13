/**
 * L40：服务端（getServerSideProps）数据预取。
 *
 * 与浏览器端 lib/api.js 使用同一组公开常量（NEXT_PUBLIC_API_BASE /
 * NEXT_PUBLIC_CLIENT_KEY），但请求头改由服务端注入，避免首屏空白。
 */

// L104：容器内 SSR 走 SERVER_API_BASE（默认服务名 api），浏览器仍用构建期内联的
// NEXT_PUBLIC_API_BASE；两者分离可避免把本机/容器地址内联给浏览器。
const API_BASE = process.env.SERVER_API_BASE || process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:81';
const CLIENT_KEY = process.env.NEXT_PUBLIC_CLIENT_KEY || '';

export function serverApiBase() {
  return API_BASE.replace(/\/+$/, '');
}

/**
 * OG / twitter 需要绝对地址：外部 URL 原样；/uploads 走 API 服务；
 * 站点内静态资源按 siteUrl 拼绝对路径。
 */
export function absoluteAssetUrl(pathname, siteUrl = '') {
  const raw = String(pathname || '');
  if (!raw) return '';
  if (/^https?:\/\//.test(raw)) return raw;
  if (raw.startsWith('/uploads/')) return `${serverApiBase()}${raw}`;
  if (siteUrl && raw.startsWith('/')) return `${String(siteUrl).replace(/\/+$/, '')}${raw}`;
  return raw;
}

// L73：请求头构造抽公共，结果版与兼容版共用。
function buildServerHeaders({ locale, region, req } = {}) {
  const headers = {};
  if (CLIENT_KEY) headers.key = CLIENT_KEY;
  if (locale) headers['x-locale'] = locale;
  if (region) headers['x-region'] = region;
  const auth = req && req.headers ? req.headers.authorization : null;
  if (auth) headers.Authorization = auth;
  return headers;
}

/**
 * L73：带失败原因的服务端 JSON 请求。
 * 返回 { ok: true, payload } 或 { ok: false, reason: 'network' | 'http' | 'parse', status }。
 * 页面据此区分「上游暂时故障」（应 503）与「内容不存在」（应 404）。
 */
export async function fetchServerJsonResult(pathname, { locale, region, req } = {}) {
  try {
    const res = await fetch(`${serverApiBase()}${pathname}`, {
      headers: buildServerHeaders({ locale, region, req }),
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, reason: 'http', status: res.status };
    try {
      return { ok: true, payload: await res.json() };
    } catch (e) {
      return { ok: false, reason: 'parse', status: res.status };
    }
  } catch (e) {
    return { ok: false, reason: 'network', status: 0 };
  }
}

/**
 * 兼容入口：失败一律返回 null，由页面决定是否 404 / 回退客户端拉取。
 */
export async function fetchServerJson(pathname, options = {}) {
  const result = await fetchServerJsonResult(pathname, options);
  return result.ok ? result.payload : null;
}
