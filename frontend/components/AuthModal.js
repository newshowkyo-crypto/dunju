import React, { useState } from 'react';
import { useApp } from '../lib/store';
import { loginOrSignUp, authenticateOrRegister, persistAuth } from '../lib/api';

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
    showToast((res && res.message) || t('common.tryAgain'), 'error');
    return false;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!email || !password) {
      showToast(t('common.tryAgain'), 'error');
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

  const oauth = (provider) => {
    showToast(`${provider} ${t('common.loading')}`, 'error');
  };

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

        <div className="mt-5 space-y-3">
          <button
            type="button"
            onClick={() => oauth('Google')}
            className="w-full flex items-center justify-center gap-3 py-2.5 rounded-xl bg-white/10 border border-white/10 text-white text-sm font-medium hover:bg-white/15 transition"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45c-.28 1.48-1.12 2.73-2.4 3.57v2.96h3.9c2.28-2.1 3.55-5.19 3.55-8.72z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.9-2.96c-1.08.72-2.45 1.15-4.04 1.15-3.1 0-5.73-2.09-6.67-4.9H1.29v3.04C3.26 21.3 7.31 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.33 14.31c-.24-.72-.38-1.49-.38-2.31s.14-1.59.38-2.31V6.65H1.29C.47 8.28 0 10.07 0 12s.47 3.72 1.29 5.35l4.04-3.04z"
              />
              <path
                fill="#EA4335"
                d="M12 4.71c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.96 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.65l4.04 3.04C6.27 6.8 8.9 4.71 12 4.71z"
              />
            </svg>
            {t('auth.continueGoogle')}
          </button>
          <button
            type="button"
            onClick={() => oauth('Apple')}
            className="w-full flex items-center justify-center gap-3 py-2.5 rounded-xl bg-white text-black text-sm font-medium hover:bg-gray-100 transition"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M17.05 12.54c-.03-2.9 2.37-4.29 2.48-4.36-1.35-1.98-3.46-2.25-4.21-2.28-1.79-.18-3.5 1.06-4.4 1.06-.91 0-2.31-1.03-3.8-1-1.95.03-3.75 1.14-4.76 2.88-2.03 3.52-.52 8.74 1.46 11.6.97 1.4 2.12 2.97 3.63 2.91 1.46-.06 2.01-.94 3.77-.94s2.26.94 3.8.91c1.57-.03 2.57-1.42 3.53-2.83 1.11-1.62 1.57-3.19 1.6-3.27-.04-.02-3.07-1.18-3.1-4.68zM14.15 4.06c.8-.97 1.34-2.32 1.19-3.66-1.15.05-2.55.77-3.38 1.74-.74.85-1.39 2.23-1.22 3.55 1.29.1 2.6-.65 3.41-1.63z" />
            </svg>
            {t('auth.continueApple')}
          </button>
        </div>

        <div className="flex items-center gap-3 my-4">
          <span className="flex-1 h-px bg-white/10"></span>
          <span className="text-xs text-gray-500">or</span>
          <span className="flex-1 h-px bg-white/10"></span>
        </div>

        <form onSubmit={submit} className="space-y-3">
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
