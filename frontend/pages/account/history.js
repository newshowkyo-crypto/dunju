import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../../lib/store';

// 复刻原版模块 2763：/account/history → /account/wallet?tab=rewards
export default function AccountHistory() {
  const router = useRouter();
  const { t } = useApp();
  useEffect(() => {
    router.replace('/account/wallet?tab=rewards');
  }, [router]);
  return <p className="viewer-loading" role="status">{t('common.loading')}</p>;
}
