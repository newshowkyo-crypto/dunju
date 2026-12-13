import { useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { resetPassword } from '../lib/api';

// L81：重置密码落地页。令牌只从 URL 读取，不写入存储；提交前显式确认。
// 页面 no-store + no-referrer，且不参与追踪（analytics 在凭证路径跳过）。
export default function ResetPassword() {
  const { t } = useApp();
  const router = useRouter();
  const token = String(router.query.token || '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!router.isReady) return;
    setReady(true);
    if (!token) setError(t('auth.resetInvalid'));
  }, [router.isReady, token, t]);

  const submit = async (e) => {
    e.preventDefault();
    if (!token) {
      setError(t('auth.resetInvalid'));
      return;
    }
    if (password.length < 8) {
      setError(t('auth.passwordMin'));
      return;
    }
    if (password !== confirm) {
      setError(t('auth.passwordMismatch'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const res = await resetPassword(token, password);
      if (res && res.status) {
        setDone(true);
      } else {
        setError((res && res.message) || t('auth.resetInvalid'));
      }
    } catch (err) {
      setError(t('common.tryAgain'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head>
        <title>{t('auth.resetTitle')}</title>
        <meta name="robots" content="noindex,nofollow" />
        <meta httpEquiv="Cache-Control" content="no-store, no-cache, must-revalidate" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="min-h-screen bg-[#0f0a14] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#17111f] p-8">
          <h1 className="text-xl font-bold mb-5 text-center">{t('auth.resetTitle')}</h1>

          {done ? (
            <div className="text-center">
              <p className="text-sm text-green-400 mb-5">{t('auth.resetSuccess')}</p>
              <Link href="/login" className="text-sm text-[#ff5a78] underline">
                {t('auth.backToLogin')}
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('auth.newPassword')}
                autoComplete="new-password"
                className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff5a78]/50 placeholder:text-white/40"
              />
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder={t('auth.confirmPassword')}
                autoComplete="new-password"
                className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:outline-none focus:border-[#ff5a78]/50 placeholder:text-white/40"
              />
              {error && <p className="text-sm text-red-400">{error}</p>}
              <button
                type="submit"
                disabled={busy || !ready}
                className="w-full py-3 rounded-xl font-semibold bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white disabled:opacity-60"
              >
                {busy ? t('common.loading') : t('auth.resetSubmit')}
              </button>
              <p className="text-center">
                <Link href="/login" className="text-xs text-gray-400 underline">
                  {t('auth.backToLogin')}
                </Link>
              </p>
            </form>
          )}
        </div>
      </div>
    </>
  );
}

ResetPassword.noLayout = true;
