import { useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { verifyEmail } from '../lib/api';

// L81：邮箱验证落地页。凭证只存在于 URL（不写 localStorage/日志），
// 必须由本人在站内显式确认后才 POST 消费；页面 no-store + no-referrer，且不参与追踪。
export default function VerifyEmail() {
  const { t } = useApp();
  const router = useRouter();
  const token = String(router.query.token || '');
  const [state, setState] = useState('checking'); // checking|ready|busy|done|error|missing
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!router.isReady) return;
    setState(token ? 'ready' : 'missing');
  }, [router.isReady, token]);

  const confirm = async () => {
    if (state === 'busy' || state === 'done') return;
    // 显式确认：避免邮件预览/预取等隐式行为消耗一次性令牌
    if (typeof window !== 'undefined' && !window.confirm(t('auth.verifyConfirmText'))) return;
    setState('busy');
    try {
      const res = await verifyEmail(token);
      if (res && res.status) {
        setState('done');
        setMessage('');
      } else {
        setState('error');
        setMessage((res && res.message) || t('common.errorInvalidToken'));
      }
    } catch (e) {
      setState('error');
      setMessage(t('common.tryAgain'));
    }
  };

  return (
    <>
      <Head>
        <title>{t('auth.verifyTitle')}</title>
        <meta name="robots" content="noindex,nofollow" />
        <meta httpEquiv="Cache-Control" content="no-store, no-cache, must-revalidate" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="min-h-screen bg-[#0f0a14] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#17111f] p-8 text-center">
          <h1 className="text-xl font-bold mb-3">{t('auth.verifyTitle')}</h1>

          {state === 'checking' && <p className="text-sm text-gray-400">{t('common.loading')}</p>}

          {state === 'missing' && (
            <div>
              <p className="text-sm text-red-400 mb-5">{t('auth.verifyInvalid')}</p>
              <Link href="/login" className="text-sm text-[#ff5a78] underline">
                {t('auth.backToLogin')}
              </Link>
            </div>
          )}

          {state === 'ready' && (
            <div>
              <p className="text-sm text-gray-300 mb-6">{t('auth.verifyDesc')}</p>
              <button
                type="button"
                onClick={confirm}
                className="w-full py-3 rounded-xl font-semibold bg-gradient-to-r from-[#ff5a78] to-[#ff3f60] text-white"
              >
                {t('auth.verifyConfirm')}
              </button>
            </div>
          )}

          {state === 'busy' && <p className="text-sm text-gray-300">{t('common.loading')}</p>}

          {state === 'done' && (
            <div>
              <p className="text-sm text-green-400 mb-5">{t('auth.verifySuccess')}</p>
              <Link href="/login" className="text-sm text-[#ff5a78] underline">
                {t('auth.backToLogin')}
              </Link>
            </div>
          )}

          {state === 'error' && (
            <div>
              <p className="text-sm text-red-400 mb-5">{message || t('auth.verifyInvalid')}</p>
              <Link href="/login" className="text-sm text-[#ff5a78] underline">
                {t('auth.backToLogin')}
              </Link>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

VerifyEmail.noLayout = true;
