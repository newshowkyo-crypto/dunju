import React, { useState } from 'react';
import { useApp } from '../lib/store';
import { loginOrSignUp, authenticateOrRegister, persistAuth } from '../lib/api';
import { errorText } from '../lib/errorCopy';

export default function AuthModal({ open, onClose }) {
  const { t, setUser, showToast } = useApp();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const reset = () => {
    setName('');
    setEmail('');
    setPassword('');
    setBusy(false);
  };

  const close = () => {
    reset();
    onClose && onClose();
  };

  const applyAuth = (res) => {
    if (res && res.status && res.data) {
      persistAuth(res.data.user, res.data.token);
      setUser(res.data.user);
      showToast(res.message || t('auth.welcome'), 'success');
      close();
      return true;
    }
    showToast(errorText(res, t), 'error');
    return false;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!email || !password) {
      showToast(t('common.errorInvalidDetails'), 'error');
      return;
    }
    setBusy(true);
    const payload = { name: name || email.split('@')[0], email, password };
    const res = await loginOrSignUp(payload);
    setBusy(false);
    applyAuth(res);
  };

  const guest = async () => {
    setBusy(true);
    const email = `guest_${Date.now()}@guest.local`;
    const password = Math.random().toString(36).slice(-10);
    const res = await authenticateOrRegister({ name: 'Guest', email, password });
    setBusy(false);
    applyAuth(res);
  };

  // L42：Google/Apple 为模拟入口（未接入真实 OAuth），已从登录/注册弹层移除；
  // 保留邮箱登录与游客两个实际可用能力。

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/70"
      onClick={close}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#141414] p-6 animate-scaleIn"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold text-white">{t('auth.welcome')}</h2>
          <button
            type="button"
            onClick={close}
            className="w-8 h-8 rounded-lg bg-white/5 text-gray-300 hover:bg-white/10"
            aria-label={t('common.cancel')}
          >
            ✕
          </button>
        </div>
        <p className="text-sm text-gray-400 mt-2">{t('auth.signInDesc')}</p>

        <form onSubmit={submit} className="mt-5 space-y-3">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('profile.name')}
            className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/50 placeholder:text-white/40"
          />
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('profile.email')}
            className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/50 placeholder:text-white/40"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('profile.changePassword')}
            className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff3f60]/50 placeholder:text-white/40"
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 rounded-xl font-semibold bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white disabled:opacity-60"
          >
            {busy ? t('auth.signingIn') : t('profile.signIn')}
          </button>
        </form>

        <button
          type="button"
          onClick={guest}
          disabled={busy}
          className="mt-3 w-full py-3 rounded-xl border border-white/15 text-white text-sm font-medium hover:bg-white/5 transition disabled:opacity-60"
        >
          {t('auth.continueGuest')}
        </button>

        <p className="mt-4 text-center text-xs text-gray-500">
          {t('auth.termsNote')}
        </p>
      </div>
    </div>
  );
}
