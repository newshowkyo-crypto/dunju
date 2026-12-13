import Link from 'next/link';
import { useApp } from '../lib/store';
import AccountSidebar from './AccountSidebar';
import { ChevronLeftIcon } from './Icons';

export default function AccountShell({ active, children, mobileTitle, mobileSub }) {
  const { t } = useApp();
  return (
    <div className="viewer-shell" data-section={active}>
      <AccountSidebar active={active} />
      <div className="viewer-body">
        {mobileTitle && <header className="viewer-heading">
          <Link href={active === 'delete' ? '/account/settings' : '/account/profile'} aria-label={t('common.back')}>
            <ChevronLeftIcon />
          </Link>
          <h1>{mobileTitle}</h1>
          {mobileSub && <p>{mobileSub}</p>}
        </header>}
        {children}
      </div>
    </div>
  );
}
