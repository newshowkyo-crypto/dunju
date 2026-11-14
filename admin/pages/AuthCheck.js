import { useEffect } from 'react';
import { useRouter } from 'next/router';

// 原版 AuthCheck 路由：已登录进 dashboard，否则去登录页
export default function AuthCheckPage() {
  const router = useRouter();
  useEffect(() => {
    const isAuth = sessionStorage.getItem('isAuth') === 'true';
    router.replace(isAuth ? '/dashboard' : '/login');
  }, []);
  return (
    <div className="mainLoaderBox loader-new bg-white">
      <div className="loading">
        <div className="d1" />
        <div className="d2" />
      </div>
    </div>
  );
}
