import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useUI } from '../lib/ui';

// 复刻原版模块 1632：/login?redirect=xxx → 打开登录框后回首页
export default function LoginPage() {
  const router = useRouter();
  const { openLogin } = useUI();

  useEffect(() => {
    if (!router.isReady) return;
    const redirect = router.query.redirect || '/';
    openLogin(redirect);
    router.replace('/');
  }, [router.isReady, router.query.redirect, openLogin, router]);

  return null;
}
