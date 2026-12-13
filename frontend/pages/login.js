import Head from 'next/head';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import LoginModal from '../components/LoginModal';

export default function LoginPage() {
  const router = useRouter();
  const { t, mounted } = useApp();
  return <main className="access-page">
    <Head>
      <title>{t('auth.signInAction')}</title>
      <meta name="robots" content="noindex,nofollow" />
    </Head>
    {mounted && router.isReady && <LoginModal open standalone redirectPath={router.query.redirect}
      onClose={() => router.replace('/')} />}
  </main>;
}

LoginPage.noLayout = true;
