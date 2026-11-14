// 复刻原版模块 4391 / 5261 / 3883：激励视频广告
// 优先级：TTMinis 激励视频 → Google GPT 激励广告位 → 本地模拟
// 说明：原版接入了 TikTok 小游戏 SDK（window.TTMinis）与 Google GPT。
// 复刻环境无对应 SDK 时按原版逻辑回落到“模拟广告”，保持交互一致。

const TT_AD_UNIT_ID = 'ad7673408558919600149';
const GPT_SCRIPT_URL = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';

let adInstance = null;
let adHandlers = null;
let adState = 'idle'; // idle | loading | ready | showing | error
let pending = null; // { resolve, reject }
let settled = false;

// ---- 模块 4391：TTMinis 探测 ----
export function getTTMinis() {
  return typeof window !== 'undefined' ? window.TTMinis || null : null;
}

export function hasTTMinis() {
  return !!getTTMinis();
}

export function ttCanIUse(name) {
  const tt = getTTMinis();
  if (!tt || typeof tt.canIUse !== 'function') return false;
  try {
    return !!tt.canIUse(name);
  } catch (e) {
    return false;
  }
}

// ---- 模块 5261：TTMinis 激励视频 ----
export function canShowAd() {
  const tt = getTTMinis();
  return !!(
    tt &&
    typeof tt.createRewardedVideoAd === 'function' &&
    (typeof tt.canIUse !== 'function' || ttCanIUse('createRewardedVideoAd'))
  );
}

function log(...args) {
  console.log('[LumeDrama][IAA]', ...args);
}
function warn(...args) {
  console.warn('[LumeDrama][IAA]', ...args);
}

function destroyInstance() {
  if (adInstance && adHandlers) {
    try {
      adInstance.offLoad?.(adHandlers.onLoad);
    } catch (e) {}
    try {
      adInstance.offError?.(adHandlers.onError);
    } catch (e) {}
    try {
      adInstance.offClose?.(adHandlers.onClose);
    } catch (e) {}
    try {
      adInstance.destroy?.();
    } catch (e) {}
  }
  adInstance = null;
  adHandlers = null;
  adState = 'idle';
}

function settle(ok, value) {
  if (settled) return;
  settled = true;
  const p = pending;
  pending = null;
  destroyInstance();
  if (p) {
    if (ok) p.resolve(value);
    else p.reject(value);
  }
}

function createTTAd() {
  const tt = getTTMinis();
  const instance = tt.createRewardedVideoAd({ adUnitId: TT_AD_UNIT_ID });

  const onLoad = () => {
    if (adState === 'loading') adState = 'ready';
    log('preload onLoad');
  };
  const onError = (e) => {
    warn('onError', e);
    if (pending && adState === 'showing') {
      settle(false, new Error('ad_show_failed'));
      return;
    }
    adState = 'error';
  };
  const onClose = (e) => {
    const ended = e === true || e?.isEnded === true;
    log('onClose', { isEnded: ended, res: e });
    if (ended) settle(true, 'minis');
    else settle(false, new Error('ad_closed'));
  };

  adHandlers = { onLoad, onError, onClose };
  if (typeof instance.onLoad === 'function') instance.onLoad(onLoad);
  instance.onError(onError);
  instance.onClose(onClose);
  adInstance = instance;
  return instance;
}

export function preloadAd() {
  if (!canShowAd()) return;
  if (!ttCanIUse('createRewardedVideoAd.return.load')) return;
  if (pending || adState === 'loading' || adState === 'ready' || adState === 'showing') return;
  try {
    if (!adInstance) createTTAd();
    if (typeof adInstance.load !== 'function') return;
    adState = 'loading';
    log('preload load()');
    const r = adInstance.load();
    if (r && typeof r.catch === 'function') {
      r.catch((e) => {
        warn('preload load() failed; show() can still fall back', e);
        adState = 'error';
      });
    }
  } catch (e) {
    warn('preload skipped', e);
    adState = 'error';
  }
}

export function showTTAd() {
  if (!canShowAd()) return Promise.reject(new Error('no_ad_unit'));
  return new Promise((resolve, reject) => {
    settled = false;
    pending = { resolve, reject };
    try {
      if (!adInstance) createTTAd();
      adState = 'showing';
      log('show()');
      const r = adInstance.show();
      if (r && typeof r.catch === 'function') {
        r.catch((e) => {
          warn('show() failed', e);
          settle(false, e instanceof Error ? e : new Error('ad_show_failed'));
        });
      }
    } catch (e) {
      settle(false, e instanceof Error ? e : new Error('ad_show_failed'));
    }
  });
}

export function cleanupAd() {
  if (!pending) destroyInstance();
}

// ---- 模块 3883：GPT / 模拟 ----
function getGptUnitId() {
  return (process.env.NEXT_PUBLIC_GPT_REWARDED_AD_UNIT || '').trim();
}

export function isGptMode() {
  return getGptUnitId().startsWith('/');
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

function simulateAd(seconds = 3) {
  return new Promise((resolve) => setTimeout(resolve, 1000 * seconds));
}

// 统一入口：对齐原版 gU({ simulateSeconds })
export async function showAd({ simulateSeconds = 3 } = {}) {
  if (canShowAd()) {
    await showTTAd();
    return 'minis';
  }
  if (hasTTMinis()) throw new Error('no_ad_unit');
  if (isGptMode()) {
    await showGptAd();
    return 'real';
  }
  await simulateAd(simulateSeconds);
  return 'simulated';
}

export default { canShowAd, preloadAd, showAd, cleanupAd };
