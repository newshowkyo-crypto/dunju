// All sign-in returns are app-relative. Next adds the active locale on navigation.
export function loginDestination(value, locales = []) {
  if (typeof value !== 'string' || !/^\/(?!\/)/.test(value) || /[\\\u0000-\u001f]/.test(value)) return '/';
  const url = new URL(value, 'https://local.invalid');
  const first = url.pathname.split('/')[1];
  const path = locales.includes(first) ? url.pathname.slice(first.length + 1) || '/' : url.pathname;
  if (/^\/(?:\/|login(?:\/|$)|reset-password(?:\/|$)|verify-email(?:\/|$))/i.test(path)) return '/';
  return path + url.search + url.hash;
}

export function passwordIssue(value) {
  if (value.length < 8) return 'auth.passwordMin';
  if (new TextEncoder().encode(value).length > 72) return 'auth.passwordMax';
  return '';
}
