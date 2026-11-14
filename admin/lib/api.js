// 后台 API 封装
const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'http://127.0.0.1:81';
const ADMIN_KEY = process.env.NEXT_PUBLIC_ADMIN_KEY || '';

export const getHeaders = () => {
  const token = typeof window !== 'undefined' ? localStorage.getItem('admin_token') : '';
  return {
    'Content-Type': 'application/json',
    Authorization: token,
    key: ADMIN_KEY,
  };
};

export const api = {
  get: async (path) => {
    const res = await fetch(`${API_BASE}${path}`, { headers: getHeaders() });
    return res.json();
  },
  post: async (path, body) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    return res.json();
  },
  put: async (path, body) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    return res.json();
  },
  patch: async (path, body) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'PATCH',
      headers: getHeaders(),
      body: JSON.stringify(body),
    });
    return res.json();
  },
  del: async (path) => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    return res.json();
  },
  upload: async (path, formData) => {
    const token = localStorage.getItem('admin_token');
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { Authorization: token, key: ADMIN_KEY },
      body: formData,
    });
    return res.json();
  },
};

export const API_BASE_URL = API_BASE;
