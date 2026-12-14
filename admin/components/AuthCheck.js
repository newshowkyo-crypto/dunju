import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import useLang from '../lib/useLang';

const PUBLIC_PATHS = ['/', '/login', '/forgotPassword', '/reset-password', '/Registration'];

export default function AuthCheck({ children }) {
  const router = useRouter();
  const [, , restoringLanguage] = useLang();
  const isPublic = PUBLIC_PATHS.includes(router.pathname);
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!router.isReady || isPublic) {
      setActive(false);
      return;
    }
    const redirect = (reason) => {
      setActive(false);
      sessionStorage.removeItem('isAuth');
      if (router.pathname !== '/AuthCheck') sessionStorage.setItem('adminReturn', router.asPath);
      router.replace(reason ? '/login?expired=1' : '/login');
    };
    const expired = () => redirect(true);
    const changed = (e) => {
      if (e.key === 'admin_token' && e.newValue !== e.oldValue) expired();
    };
    if (sessionStorage.getItem('isAuth') !== 'true' || !localStorage.getItem('admin_token')) {
      redirect(false);
      return;
    }
    setActive(true);
    window.addEventListener('admin-session-expired', expired);
    window.addEventListener('storage', changed);
    return () => {
      window.removeEventListener('admin-session-expired', expired);
      window.removeEventListener('storage', changed);
    };
  }, [router.isReady, isPublic, router.pathname, router.asPath]);

  if (isPublic || (active && !restoringLanguage)) return children;
  return <main className="ops-login" role="status">LumeDrama…</main>;
}
