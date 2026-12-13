import React, { useState } from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import {
  authenticateOrRegister,
  loginOrSignUp,
  forgotPassword,
  persistAuth,
} from '../lib/api';
import { errorText } from '../lib/errorCopy';
import { useSiteBrand } from '../lib/brand';

// L42：Google/Apple 仅为设备身份模拟入口，未接入真实 OAuth，已移除。
// L81：在真实挂载的登录弹窗内接通邮箱注册/登录与找回入口，同时保留游客路径。
function deviceId() {
  if (typeof window === 'undefined') return 'web_unknown';
  let id = localStorage.getItem('LumeDrama_device_id');
  if (!id) {
    id = 'web_' + (window.crypto?.randomUUID ? crypto.randomUUID() : Date.now());
    localStorage.setItem('LumeDrama_device_id', id);
  }
  return id;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 复刻原版 _app 中的登录弹层 Z
export default function LoginModal({ open, redirectPath = '/', onClose }) {
  const { t, setUser, showToast, settings } = useApp();
  // 线上原版实测（2026-11-14）：弹层标题走 n("auth.welcome",{appName:品牌名})，
  // 品牌名取 settings.siteName（站头同一来源），而非 i18n 里的 appName 文案
  const { name: brandName } = useSiteBrand(settings);
  const router = useRouter();
  const [mode, setMode] = useState('auth'); // auth | forgot
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  if (!open) return null;

  const close = () => {
    setError('');
    setNotice('');
    setMode('auth');
    onClose && onClose();
  };

  const resetFields = () => {
    setName('');
    setPassword('');
    setError('');
    setNotice('');
  };

  const finish = (res) => {
    if (res && res.status && res.data) {
      persistAuth(res.data.user, res.data.token);
      setUser(res.data.user);
      setError('');
      setNotice('');
      close();
      router.push(redirectPath || '/');
      return true;
    }
    const msg = errorText(res, t);
    setError(msg);
    showToast(msg, 'error');
    return false;
  };

  const guest = async () => {
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const id = deviceId();
      const emailAddr = `${id}@guest.LumeDrama`;
      const res = await authenticateOrRegister({ name: 'Guest', email: emailAddr, password: id });
      finish(res);
    } catch (e) {
      setError(errorText(e?.response?.data, t) || t('common.tryAgain'));
    } finally {
      setLoading(false);
    }
  };

  const submitAuth = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError(t('auth.emailLabel') ? t('common.errorInvalidDetails') : t('common.tryAgain'));
      return;
    }
    if (!password) {
      setError(t('common.errorInvalidDetails'));
      return;
    }
    setLoading(true);
    try {
      const res = await loginOrSignUp({
        name: name || email.split('@')[0],
        email: email.trim(),
        password,
      });
      finish(res);
    } catch (err) {
      setError(errorText(err?.response?.data, t) || t('common.tryAgain'));
    } finally {
      setLoading(false);
    }
  };

  const submitForgot = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError(t('common.errorInvalidDetails'));
      return;
    }
    setLoading(true);
    try {
      const res = await forgotPassword(email.trim());
      // 中性反馈：无论是否存在/是否投递都不泄露差别
      setNotice((res && res.message) || t('auth.forgotPassword'));
    } catch (err) {
      setNotice(t('common.tryAgain'));
    } finally {
      setLoading(false);
    }
  };

  const switchMode = (next) => {
    resetFields();
    setMode(next);
  };

  return (
    <div
      id="login-modal-overlay"
      className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-end md:items-center justify-center"
      onClick={(e) => {
        if (e.target.id === 'login-modal-overlay') close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-fit md:w-[450px] h-fit my-auto md:h-[500px] bg-gradient-to-b from-[#271d2b] to-[#17243c] rounded-2xl shadow-2xl overflow-hidden animate-slideUp md:animate-scaleIn"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={close}
          className="absolute top-4 right-4 p-2 text-white hover:text-gray-300 transition-colors z-10"
          aria-label="Close"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>

        <div className="flex flex-col items-center justify-center h-full p-6 md:p-8 text-center overflow-y-auto">
          <h2 className="text-2xl font-bold text-white mb-2">
            {t('auth.welcome', { appName: brandName || t('appName') })}
          </h2>
          <p className="text-gray-300 text-sm mb-6 max-w-xs">{t('auth.signInDesc')}</p>

          {mode === 'auth' ? (
            <form onSubmit={submitAuth} className="w-full space-y-3">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('profile.name')}
                autoComplete="name"
                className="w-full bg-white/5 border border-white/15 rounded-lg px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/60 placeholder:text-white/40"
              />
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError('');
                }}
                placeholder={t('auth.emailLabel')}
                autoComplete="email"
                className="w-full bg-white/5 border border-white/15 rounded-lg px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/60 placeholder:text-white/40"
              />
              <input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError('');
                }}
                placeholder={t('auth.passwordLabel')}
                autoComplete="current-password"
                className="w-full bg-white/5 border border-white/15 rounded-lg px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/60 placeholder:text-white/40"
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-6 rounded-lg font-medium bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white disabled:opacity-60"
              >
                <span>{t(loading ? 'auth.signingIn' : 'auth.signInAction')}</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="w-full text-xs text-gray-300 underline"
              >
                {t('auth.forgotPassword')}
              </button>
            </form>
          ) : (
            <form onSubmit={submitForgot} className="w-full space-y-3">
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError('');
                  setNotice('');
                }}
                placeholder={t('auth.emailLabel')}
                autoComplete="email"
                className="w-full bg-white/5 border border-white/15 rounded-lg px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/60 placeholder:text-white/40"
              />
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 px-6 rounded-lg font-medium bg-white/10 text-white border border-white/20 disabled:opacity-60"
              >
                <span>{t(loading ? 'common.loading' : 'auth.sendResetLink')}</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('auth')}
                className="w-full text-xs text-gray-300 underline"
              >
                {t('auth.backToLogin')}
              </button>
              {notice && <p className="text-xs text-green-300 break-words">{notice}</p>}
            </form>
          )}

          <div className="w-full mt-3">
            <button
              type="button"
              onClick={guest}
              disabled={loading}
              className="w-full py-3 px-6 bg-white/10 text-white border border-white/20 rounded-lg flex items-center justify-center gap-3 hover:bg-white/15 transition-colors font-medium disabled:opacity-60"
            >
              <span>{t(loading ? 'auth.signingIn' : 'auth.continueGuest')}</span>
            </button>
          </div>

          {error && <p className="mt-4 text-sm text-red-400">{error}</p>}
          <p className="text-xs text-gray-400 mt-6 max-w-xs leading-relaxed">{t('auth.termsNote')}</p>
        </div>
      </div>
    </div>
  );
}
