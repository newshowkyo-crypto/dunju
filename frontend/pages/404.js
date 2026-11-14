import React from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';

// 复刻原版模块 1574（自定义 404）
export default function NotFound() {
  const { t } = useApp();
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center px-4 text-center">
      <div className="text-6xl font-bold text-demo-pink mb-4">404</div>
      <div className="text-2xl font-bold mb-2">{t('common.notFoundTitle')}</div>
      <div className="text-white/50 mb-8">{t('common.notFoundDesc')}</div>
      <Link href="/" className="btn-demo px-8 py-3 rounded-lg">
        {t('auth.backHome')}
      </Link>
    </div>
  );
}
