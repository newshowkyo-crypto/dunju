import { useEffect, useState } from 'react';

// 复刻原版模块 3746：站头/页脚品牌（站名 / Logo）由设置驱动。
// 原版把整份品牌写入 localStorage 的 siteBrand 键，站头在 settings 尚未加载完成时
// 用该键兜底；优先取全局 settings（retrieveSettingsForUser 返回）。
const SITE_BRAND_KEY = 'siteBrand';

export const emptyBrand = { siteName: '', siteLogo: '' };

export function readSiteBrand() {
  try {
    const raw = localStorage.getItem(SITE_BRAND_KEY);
    if (!raw) return emptyBrand;
    const t = JSON.parse(raw);
    return {
      siteName: String(t?.siteName || '').trim(),
      siteLogo: String(t?.siteLogo || '').trim(),
    };
  } catch (e) {
    return emptyBrand;
  }
}

export function writeSiteBrand(brand) {
  if (!brand) return;
  try {
    localStorage.setItem(
      SITE_BRAND_KEY,
      JSON.stringify({
        siteName: String(brand.siteName || '').trim(),
        siteLogo: String(brand.siteLogo || '').trim(),
      })
    );
  } catch (e) {}
}

// 与原版 C() 等价：settings 优先，localStorage 兜底
export function useSiteBrand(settings) {
  const [cached, setCached] = useState(emptyBrand);
  useEffect(() => {
    setCached(readSiteBrand());
  }, []);
  // 只有等待站点响应时才借用缓存。运营清空品牌后应立刻恢复默认标识。
  const source = settings ?? cached;
  const name = String(source.siteName || '').trim();
  const logo = String(source.siteLogo || '').trim();
  return { name, logo };
}
