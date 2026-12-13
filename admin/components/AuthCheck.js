import { useEffect } from 'react';
import { useRouter } from 'next/router';

// 原版 AuthCheck：未登录（sessionStorage.isAuth !== 'true'）则跳回 /
const PUBLIC_PATHS = ['/', '/login', '/forgotPassword', '/reset-password', '/changePassword', '/Registration'];

export default function AuthCheck({ children }) {
  const router = useRouter();
  useEffect(() => {
    if (PUBLIC_PATHS.includes(router.pathname)) return;
    if (sessionStorage.getItem('isAuth') !== 'true') {
      router.push('/');
    }
  }, [router.pathname]);

  if (typeof window !== 'undefined' && !PUBLIC_PATHS.includes(router.pathname)) {
    if (sessionStorage.getItem('isAuth') !== 'true') return null;
  }
  return children;
}
