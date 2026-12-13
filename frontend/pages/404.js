import Link from 'next/link';
import { useApp } from '../lib/store';

export default function NotFound() {
  const { t } = useApp();
  return <div className="reader-page reader-notice reader-missing">
    <strong>404</strong>
    <h1>{t('common.notFoundTitle')}</h1>
    <p>{t('common.notFoundDesc')}</p>
    <Link href="/" className="viewer-primary">{t('auth.backHome')}</Link>
    <Link href="/search" className="viewer-secondary">{t('nav.search')}</Link>
  </div>;
}
