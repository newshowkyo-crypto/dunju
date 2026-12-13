function listing(value, host) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.host === host && !url.username && !url.password && url.pathname !== '/') return url.href;
  } catch {}
  return '';
}

export function downloadLinks(settings) {
  const enabled = settings?.featureFlags?.nativeApps === true;
  const ios = enabled && listing(settings.appStoreUrl || process.env.NEXT_PUBLIC_APP_STORE_URL, 'apps.apple.com');
  const android = enabled && listing(settings.googlePlayUrl || process.env.NEXT_PUBLIC_GOOGLE_PLAY_URL, 'play.google.com');
  return { ios, android, available: !!(ios || android) };
}
