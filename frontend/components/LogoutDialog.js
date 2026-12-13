import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import useDialog from '../lib/useDialog';

export default function LogoutDialog({ open, onClose }) {
  const { t, logout } = useApp();
  const router = useRouter();
  const dialog = useDialog(open);
  if (!open) return null;

  return (
    <dialog className="access-card access-logout" ref={dialog} onCancel={onClose} aria-labelledby="signout-title"
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <section>
        <h2 id="signout-title">{t('auth.logoutTitle')}</h2>
        <p>{t('auth.logoutDesc')}</p>
        <div className="access-actions">
          <button onClick={onClose}>{t('common.cancel')}</button>
          <button className="access-primary" onClick={() => { logout(); onClose(); router.replace('/'); }}>
            {t('nav.signOut')}
          </button>
        </div>
      </section>
    </dialog>
  );
}
