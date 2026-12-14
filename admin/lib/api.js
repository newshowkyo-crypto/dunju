const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:81';
// VPS routes management requests through the admin host. Media stays on the API host.
const ADMIN_BASE = process.env.NEXT_PUBLIC_ADMIN_SAME_ORIGIN === '1' ? '' : API_BASE;
const ADMIN_KEY = process.env.NEXT_PUBLIC_ADMIN_KEY || '';

export const getHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: typeof window !== 'undefined' ? localStorage.getItem('admin_token') || '' : '',
  key: ADMIN_KEY,
});

export function clearAdminSession() {
  sessionStorage.removeItem('isAuth');
  localStorage.removeItem('admin_token');
}

async function request(method, path, body, upload = false) {
  const headers = getHeaders();
  if (upload) delete headers['Content-Type'];
  const res = await fetch(ADMIN_BASE + path, {
    method, headers, body: upload ? body : JSON.stringify(body), cache: 'no-store',
  });
  const data = await res.json();
  if (res.status === 401 && ['UNAUTHORIZED', 'SESSION_REVOKED'].includes(data?.code)
    && headers.Authorization && headers.Authorization === localStorage.getItem('admin_token')) {
    clearAdminSession();
    window.dispatchEvent(new Event('admin-session-expired'));
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
  upload: (path, formData) => request('POST', path, formData, true),
};

export const API_BASE_URL = API_BASE;
