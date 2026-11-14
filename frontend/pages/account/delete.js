import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AccountLayout from '../../components/AccountLayout';
import { useApp } from '../../lib/store';
import { deleteUserAccount } from '../../lib/api';

// 复刻原版模块 9276（删除账户页）
export default function DeletePage() {
  const { t, user, isAuth, logout, showToast } = useApp();
  const router = useRouter();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleDelete = async () => {
    if (loading) return;
    if (typeof window !== 'undefined' && !window.confirm(t('settings.deleteConfirm'))) return;
    setLoading(true);
    setError('');
    try {
      const res = await deleteUserAccount();
      if (res && res.status) {
        logout();
        router.push('/');
      } else {
        setError((res && res.message) || t('settings.deleteFailed'));
      }
    } catch (err) {
      setError(err?.message || t('settings.deleteFailed'));
    } finally {
      setLoading(false);
    }
  };

  // 线上实测（2026-11-14）：原版未登录时只渲染一个居中「访客登录」链接，
  // 无 managePref 副标题、无卡片、无 auth.signInPrompt；登录后才有描述卡片。
  if (!isAuth) {
    return (
      <AccountLayout active="delete" title={t('settings.deleteAccount')}>
        <div className="w-full max-w-[520px] mx-auto px-4 py-16 text-center">
          <Link
            href={`/login?redirect=${encodeURIComponent('/account/delete')}`}
            className="btn-demo inline-block px-8 py-3 rounded-lg"
          >
            {t('nav.signIn')}
          </Link>
        </div>
      </AccountLayout>
    );
  }

  return (
    <AccountLayout active="delete" title={t('settings.deleteAccount')}>
      <div className="w-full max-w-[520px] mx-auto px-4 pb-24">
        <div className="pt-4 hidden lg:block">
          <div className="text-white text-xl font-bold">{t('settings.deleteAccount')}</div>
          <div className="text-gray-400 text-sm">{t('profile.managePref')}</div>
        </div>
        <div className="mt-6 rounded-2xl border border-white/10 bg-black/30 p-6">
          <p className="text-white/60 text-sm leading-relaxed mb-6">{t('settings.deleteDesc')}</p>
          {error && <p className="text-red-400 text-sm mb-4">{error}</p>}
          <button
            type="button"
            onClick={handleDelete}
            disabled={loading}
            className="w-full py-3 rounded-xl bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] disabled:opacity-60 text-white font-semibold transition"
          >
            {loading ? t('common.loading') : t('settings.deleteAccount')}
          </button>
        </div>
      </div>
    </AccountLayout>
  );
}
