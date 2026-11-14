import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useUI } from '../lib/ui';
import { applyReferral, fetchProfile } from '../lib/api';

function BackIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// 复刻原版模块 1294（邀请好友）
export default function Share() {
  const router = useRouter();
  const { t, user, isAuth, setUser, mounted } = useApp();
  const { openLogin } = useUI();
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState('');
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!isAuth) openLogin('/share');
  }, [isAuth, openLogin]);

  if (!mounted || !isAuth) return null;

  const inviteLink = `${window.location.origin}?ref=${user.referralCode}`;

  const flash = (kind) => {
    setCopied(kind);
    setTimeout(() => setCopied(''), 2000);
  };

  const copy = async (text, kind) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(kind);
    } catch (e) {
      setMessage(t('common.copyFailed'));
    }
  };

  const shareNow = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: t('share.title'), text: t('share.subtitle'), url: inviteLink });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    await copy(inviteLink, 'link');
  };

  const apply = async () => {
    if (!code.trim()) return;
    setApplying(true);
    setMessage('');
    try {
      const res = await applyReferral(user._id, code.trim());
      setMessage(res?.message || (res?.status ? t('share.applied') : t('share.failed')));
      if (res?.status) {
        const profile = await fetchProfile(user._id);
        if (profile?.status && profile?.data) setUser(profile.data);
        setCode('');
      }
    } catch (e) {
      setMessage(e?.response?.data?.message || t('share.failed'));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="relative min-h-screen bg-[#120308] overflow-hidden">
      <div className="absolute inset-0 pointer-events-none opacity-50">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/assets/images/rewardBg.png"
          alt=""
          className="absolute top-0 left-1/2 -translate-x-1/2 w-[140%] sm:w-full h-[45vh] object-cover [mask-image:linear-gradient(to_bottom,black_0%,black_70%,transparent_100%)]"
        />
      </div>

      <div className="relative max-w-lg mx-auto px-4 pt-20 pb-24">
        <button
          type="button"
          onClick={() => router.push('/account/profile')}
          className="mb-6 w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center"
          aria-label={t('common.back')}
        >
          <BackIcon />
        </button>

        <div className="text-center mb-8">
          <h1 className="text-3xl font-bold text-white">{t('share.title')}</h1>
          <p className="text-white/60 text-sm mt-2 max-w-sm mx-auto">{t('share.programDesc')}</p>
        </div>

        <div className="rounded-2xl border border-[#ff3f60]/30 bg-gradient-to-br from-[#ff3f60]/20 to-[#e8c57a]/10 p-6 mb-6 text-center">
          <p className="text-sm text-white/60 mb-2">{t('share.yourCode')}</p>
          <p className="text-4xl font-bold tracking-[0.2em] text-[#ff5a78]">
            {user.referralCode || '—'}
          </p>
          <div className="mt-5 flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => copy(user.referralCode || '', 'code')}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white text-sm font-semibold"
            >
              {copied === 'code' ? t('common.copied') : t('share.copyCode')}
            </button>
            <button
              type="button"
              onClick={shareNow}
              className="px-6 py-2.5 rounded-xl border border-white/20 text-white text-sm font-semibold hover:bg-white/5"
            >
              {copied === 'link' ? t('common.copied') : t('share.referNow')}
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/40 p-4 mb-6">
          <p className="text-sm text-white/60 mb-2">{t('share.shareLink')}</p>
          <p className="text-xs text-white/40 break-all mb-3 font-mono">{inviteLink}</p>
          <button
            type="button"
            onClick={() => copy(inviteLink, 'link')}
            className="w-full py-2.5 rounded-lg border border-white/20 text-sm hover:bg-white/5 transition"
          >
            {copied === 'link' ? t('common.copied') : t('share.copyInviteLink')}
          </button>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/40 p-4">
          <p className="font-medium mb-3 text-white">{t('share.enterCode')}</p>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t('share.referralPlaceholder')}
            className="w-full bg-black/40 border border-white/10 rounded-lg px-4 py-3 mb-3 focus:outline-none focus:border-[#ff3f60]/50 text-white"
          />
          <button
            type="button"
            onClick={apply}
            disabled={applying}
            className="w-full py-3 rounded-lg font-semibold bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] disabled:opacity-50"
          >
            {applying ? t('common.applying') : t('share.applyCode')}
          </button>
        </div>

        {message && (
          <p className="mt-4 text-sm text-center text-white/80 bg-white/5 border border-white/10 rounded-lg p-3">
            {message}
          </p>
        )}
      </div>
    </div>
  );
}
