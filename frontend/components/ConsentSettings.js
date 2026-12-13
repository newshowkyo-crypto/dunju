import React, { useCallback, useEffect, useState } from 'react';
import { useApp } from '../lib/store';
import { resolveRegionFromWindow } from '../lib/api';
import {
  CONSENT_VERSION,
  PURPOSES,
  resolvePurposes,
  setConsentPurposes,
  withdrawConsent,
} from '../lib/consent';

// L45：推广隐私同意设置（必要 / 分析 / 广告）。
// 匿名访客与登录用户都可修改；保存即写入版本化本地记录与最小事件。
const PURPOSE_LABEL_KEYS = {
  necessary: 'privacy.necessary',
  analytics: 'privacy.analytics',
  ads: 'privacy.ads',
};
const PURPOSE_DESC_KEYS = {
  necessary: 'privacy.necessaryDesc',
  analytics: 'privacy.analyticsDesc',
  ads: 'privacy.adsDesc',
};

export default function ConsentSettings({ open, onClose }) {
  const { t, settings, showToast } = useApp();
  const [purposes, setPurposes] = useState(() => ({ necessary: true, analytics: false, ads: false }));

  useEffect(() => {
    // L97：面板初值按“分析用途适用地区”取值，不用界面语言推导版权地区
    if (open) setPurposes(resolvePurposes(resolveRegionFromWindow()));
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const persist = useCallback(
    (next, message) => {
      // L97：偏好不可保存时失败关闭——不更新界面、不提示已保存、不关闭面板
      const record = setConsentPurposes(next, {
        source: 'settings',
        region: resolveRegionFromWindow(),
        policyVersion: settings?.policyVersion,
      });
      if (!record) {
        showToast(t('privacy.saveFailed'));
        return;
      }
      setPurposes({ ...record.purposes });
      if (message) showToast(message);
      if (onClose) onClose();
    },
    [settings?.policyVersion, showToast, onClose, t]
  );

  const withdraw = useCallback(() => {
    const record = withdrawConsent({
      source: 'settings',
      region: resolveRegionFromWindow(),
      policyVersion: settings?.policyVersion,
    });
    if (!record) {
      // L97：撤回同样必须落盘，否则不得假装已撤回
      showToast(t('privacy.saveFailed'));
      return;
    }
    setPurposes({ ...record.purposes });
    showToast(t('privacy.withdrawn'));
    if (onClose) onClose();
  }, [settings?.policyVersion, showToast, onClose, t]);

  if (!open) return null;

  const toggle = (key) => {
    if (key === 'necessary') return;
    setPurposes((cur) => ({ ...cur, [key]: !cur[key] }));
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-settings-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#141414] p-6 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="consent-settings-title" className="text-xl font-bold mb-3">
          {t('privacy.title')}
        </h2>
        <p className="text-white/60 text-sm leading-relaxed mb-4">{t('privacy.desc')}</p>

        <div className="divide-y divide-white/10">
          {PURPOSES.map((key) => {
            const locked = key === 'necessary';
            const checked = !!purposes[key];
            return (
              <div key={key} className="flex items-start justify-between gap-4 py-3">
                <div>
                  <div className="font-semibold">{t(PURPOSE_LABEL_KEYS[key])}</div>
                  <p className="text-white/50 text-xs mt-1">{t(PURPOSE_DESC_KEYS[key])}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  aria-label={t(PURPOSE_LABEL_KEYS[key])}
                  disabled={locked}
                  onClick={() => toggle(key)}
                  className={`mt-1 shrink-0 w-11 h-6 rounded-full transition relative ${
                    checked ? 'bg-[#ff3d5d]' : 'bg-white/20'
                  } ${locked ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
                      checked ? 'left-[22px]' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>

        <p className="text-white/40 text-xs mt-4">
          {t('privacy.versionLine', { version: CONSENT_VERSION })}
          {settings?.policyVersion ? ` · ${t('privacy.policyLine', { policyVersion: settings.policyVersion })}` : ''}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-5">
          <button
            type="button"
            onClick={withdraw}
            className="py-2.5 rounded-lg border border-white/20 text-sm hover:bg-white/5"
          >
            {t('privacy.rejectAll')}
          </button>
          <button
            type="button"
            onClick={() =>
              persist({ necessary: true, analytics: true, ads: true }, t('privacy.saved'))
            }
            className="py-2.5 rounded-lg border border-white/20 text-sm hover:bg-white/5"
          >
            {t('privacy.acceptAll')}
          </button>
          <button
            type="button"
            onClick={() => persist(purposes, t('privacy.saved'))}
            className="py-2.5 rounded-lg btn-demo text-sm font-semibold"
          >
            {t('privacy.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
