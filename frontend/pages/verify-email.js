import { useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { verifyEmail, fetchProfile, getToken, persistAuth } from '../lib/api';
import { AuthBrand } from '../components/AuthFields';

function Verify({ token }) {
  const { t, setUser, isAuth } = useApp();
  const [state, setState] = useState(token ? 'ready' : 'invalid');
  const confirm = async () => {
    if (!token || state === 'busy' || state === 'done') return;
    setState('busy');
    try {
      const res = await verifyEmail(token);
      if (!res?.status) {
        setState(res?.code === 'INVALID_TOKEN' ? 'invalid' : 'error');
        return;
      }
      setState('done');
    } catch {
      setState('error');
      return;
    }
    // The link may belong to a different account. Only use the session's own profile.
    const owner = getToken();
    if (owner) fetchProfile().then((res) => {
      if (getToken() === owner && res?.status && res.data) {
        persistAuth(res.data);
        setUser(res.data);
      }
    }).catch(() => {});
  };
  return <>
    {state === 'done' ? <p role="status">{t('auth.verifySuccess')}</p>
      : state === 'invalid' ? <p role="alert">{t('auth.verifyInvalid')}</p>
      : <>
        <p>{t('auth.verifyDesc')}</p>
        {state === 'error' && <p role="alert">{t('common.tryAgain')}</p>}
        <button className="access-primary" type="button" onClick={confirm} disabled={state === 'busy'}>
          {t(state === 'busy' ? 'common.loading' : 'auth.verifyConfirm')}
        </button>
      </>}
    <div className="access-options">
      <Link className="access-link" href={isAuth ? '/account/profile' : '/login'}>
        {t(isAuth ? 'auth.profile' : 'auth.backToLogin')}
      </Link>
      <Link href="/">{t('common.backHome')}</Link>
    </div>
  </>;
}

export default function VerifyEmail() {
  const { t, mounted } = useApp();
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  return (
    <main className="access-page">
      <Head>
        <title>{t('auth.verifyTitle')}</title>
        <meta name="robots" content="noindex,nofollow" />
        <meta httpEquiv="Cache-Control" content="no-store, no-cache, must-revalidate" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="access-card"><section>
        <AuthBrand />
        <h1>{t('auth.verifyTitle')}</h1>
        {mounted && router.isReady ? <Verify key={token} token={token} /> : <p role="status">{t('common.loading')}</p>}
      </section></div>
    </main>
  );
}

VerifyEmail.noLayout = true;
