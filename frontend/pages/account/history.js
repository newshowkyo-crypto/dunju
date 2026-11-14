import { useEffect } from 'react';
import { useRouter } from 'next/router';

// 复刻原版模块 2763：/account/history → /account/wallet?tab=rewards
export default function AccountHistory() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/account/wallet?tab=rewards');
  }, [router]);
  return null;
}
