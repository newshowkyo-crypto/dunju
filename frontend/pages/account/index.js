import { useEffect } from 'react';
import { useRouter } from 'next/router';

// 复刻原版 pages/account：重定向到 /account/profile
export default function AccountIndex() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/account/profile');
  }, [router]);
  return null;
}
