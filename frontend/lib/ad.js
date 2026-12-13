// 复刻原版模块 5261 / 3883：激励视频广告（L19：关闭模拟广告与默认预加载）
//
// 安全口径：
// - 生产不再存在「本地倒计时假装看完广告」的模拟发奖路径；
// - 只有配置了真实广告位（NEXT_PUBLIC_GPT_REWARDED_AD_UNIT）时才发起第三方请求；
// - 缺少用户同意时，连第三方脚本/SDK 都不加载；同意口径统一由 lib/consent.js 管理
//   （必要/分析/广告用途、版本化记录、最小事件与撤回）；
// - 移除演示用 TTMinis 广告单元与页面默认预加载（调用点已同步删除）。

import { hasAdConsent as adsPurposeGranted, setAdConsent as persistAdConsent } from './consent';

const GPT_SCRIPT_URL = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';

function log(...args) {
  console.log('[LumeDrama][IAA]', ...args);
}
function warn(...args) {
  console.warn('[LumeDrama][IAA]', ...args);
}

// ---- 同意门：统一走 L45 consent 记录（默认拒绝，显式授权后才允许第三方请求）----
export function hasAdConsent(region) {
  return adsPurposeGranted(region);
}

export function setAdConsent(granted, options) {
  const record = persistAdConsent(granted, options);
  if (!record) warn('persist consent failed');
  return record;
}

// ---- 模块 3883：Google GPT 激励广告（唯一保留的真实平台路径）----
function getGptUnitId() {
  return (process.env.NEXT_PUBLIC_GPT_REWARDED_AD_UNIT || '').trim();
}

export function isGptMode() {
  return getGptUnitId().startsWith('/');
}

/** 是否配置了真实广告位（无配置即无广告可展示，更不会有任何第三方请求）。 */
export function canShowAd() {
  return isGptMode();
}

function loadGptScript() {
  if (window.googletag?.apiReady) return Promise.resolve();
  if (!loadGptScript._p) {
    loadGptScript._p = new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${GPT_SCRIPT_URL}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', reject);
        return;
      }
      const s = document.createElement('script');
      s.src = GPT_SCRIPT_URL;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('gpt_load_failed'));
      document.head.appendChild(s);
    });
  }
  return loadGptScript._p;
}

function showGptAd() {
  const unit = getGptUnitId();
  if (!unit) return Promise.reject(new Error('no_ad_unit'));
  return loadGptScript().then(() => {
    window.googletag = window.googletag || { cmd: [] };
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (ok, val) => {
        if (done) return;
        done = true;
        if (ok) resolve(val);
        else reject(val);
      };
      window.googletag.cmd.push(() => {
        try {
          const slot = window.googletag.defineOutOfPageSlot(unit, window.googletag.enums.OutOfPageFormat.REWARDED);
          if (!slot) {
            finish(false, new Error('slot_define_failed'));
            return;
          }
          slot.addService(window.googletag.pubads());
          window.googletag.pubads().addEventListener('rewardedSlotReady', (e) => e.makeRewardedVisible());
          window.googletag.pubads().addEventListener('rewardedSlotGranted', () => finish(true, 'granted'));
          window.googletag.pubads().addEventListener('rewardedSlotClosed', () => finish(false, new Error('ad_closed')));
          window.googletag.pubads().addEventListener('slotRenderEnded', (e) => {
            // 无填充（isEmpty）不算观看完成，绝不允许据此发奖
            if (e.slot === slot && e.isEmpty) finish(false, new Error('ad_empty'));
          });
          window.googletag.enableServices();
          window.googletag.display(slot);
        } catch (e) {
          finish(false, e);
        }
      });
    });
  });
}

/**
 * 统一入口：对齐原版 gU。
 * L19：缺同意或无真实广告位时直接拒绝——不模拟、不发奖、不加载第三方资源。
 */
export async function showAd() {
  if (!hasAdConsent()) throw new Error('ad_consent_missing');
  if (!isGptMode()) throw new Error('no_ad_unit');
  await showGptAd();
  return 'real';
}

export default { canShowAd, isGptMode, showAd, hasAdConsent, setAdConsent };
