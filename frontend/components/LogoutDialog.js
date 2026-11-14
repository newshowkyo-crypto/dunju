import React from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';

// 复刻原版 _app 中的注销确认弹层 W
export default function LogoutDialog({ open, onClose }) {
  const { t, logout } = useApp();
  const router = useRouter();

  if (!open) return null;

  const close = () => onClose && onClose();

  const confirm = () => {
    logout();
    close();
    router.push('/');
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        aria-label="Close"
        onClick={close}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-md rounded-2xl border border-white/10 bg-[#1a1a1a] p-6 shadow-2xl animate-fadeIn"
      >
        <h2 className="text-xl font-bold text-white mb-2">{t('auth.logoutTitle')}</h2>
        <p className="text-white/60 text-sm mb-6">{t('auth.logoutDesc')}</p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={close}
            className="flex-1 py-2.5 rounded-lg border border-white/15 text-white/80 hover:bg-white/5 transition"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={confirm}
            className="flex-1 py-2.5 rounded-lg btn-demo font-semibold"
          >
            {t('nav.signOut')}
          </button>
        </div>
      </div>
    </div>
  );
}
