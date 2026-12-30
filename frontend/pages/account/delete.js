import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import AccountLayout from '../../components/AccountLayout';
import { AuthField } from '../../components/AuthFields';
import { useApp } from '../../lib/store';
import useDialog from '../../lib/useDialog';
import { api, clearAuth, getCachedUser, getToken, deleteUserAccount } from '../../lib/api';

export default function DeletePage() {
  const { t, user, setUser, mounted, sessionRevision } = useApp();
  const [confirmation, setConfirmation] = useState(null);
  const [email, setEmail] = useState('');
  const [requestId, setRequestId] = useState('');
  const [stage, setStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const session = mounted ? getToken() : '';
  const owner = useRef(session);
  // 登录再退出后，两次访客会话的令牌都为空，仍须区分各自发起的请求。
  const revision = useRef(sessionRevision);
  const isCurrent = () => revision.current === sessionRevision && session === getToken();
  useEffect(() => {
    revision.current = sessionRevision;
    if (owner.current === session) return;
    owner.current = session;
    setConfirmation(null);
    setRequestId('');
    setEmail('');
    setStage('');
    setError('');
    setBusy(false);
  }, [session, sessionRevision]);
  const open = !!user && !!confirmation && user._id === confirmation.id && confirmation.token === session;
  const dialog = useDialog(open);
  const reset = () => { setError(''); setStage(''); };
  const receipt = (status, token) => {
    setStage(['completed', 'failed'].includes(status) ? status : 'processing');
    if (status === 'completed' && token && token === getToken()) {
      // 仅本次注销成功时，把回执保留给退出登录后的当前页面。
      owner.current = '';
      setConfirmation(null);
      setBusy(false);
      clearAuth();
      setUser(null);
    }
  };

  const remove = async () => {
    if (busy || !open) return;
    const token = confirmation.token;
    reset();
    setBusy(true);
    try {
      if (!token || token !== getToken() || getCachedUser()?._id !== confirmation.id) throw Error();
      const res = await deleteUserAccount();
      if (!isCurrent()) return;
      const id = res.data?.requestId || res.requestId;
      if (!id) throw Error();
      setRequestId(id);
      setEmail(user.email || '');
      receipt(res.status ? res.data.status : 'failed', token);
    } catch {
      if (isCurrent()) setError(t('settings.deleteFailed'));
    } finally {
      if (isCurrent()) {
        setConfirmation(null);
        setBusy(false);
      }
    }
  };
  const check = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/api/client/user/deletionStatus', { requestId: requestId.trim(), email: email.trim() });
      if (!isCurrent()) return;
      if (!res.status || res.data?.requestId !== requestId.trim()) throw Error();
      // An old receipt may belong to a different account with the same email.
      receipt(res.data.status);
    } catch {
      if (isCurrent()) setError(t('settings.lookupFailed'));
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };
  return <AccountLayout active="delete" title={t('settings.deleteAccount')}>
    <div className="viewer-delete">
      {!stage && <section>
        <p>{t('settings.deleteDesc')}</p>
        {!mounted ? <span className="viewer-wait" role="status">{t('common.loading')}</span> : user ? <>
          <strong dir="auto">{user.email || user.name}</strong>
          <button disabled={busy} className="viewer-secondary viewer-danger"
            onClick={() => setConfirmation({ id: user._id, token: getToken() })}>{t('settings.deleteAccount')}</button>
        </> : <Link className="viewer-secondary" href="/login?redirect=%2Faccount%2Fdelete">{t('nav.signIn')}</Link>}
      </section>}
      <form onSubmit={check} autoComplete="off">
        <h2>{t('settings.findReceipt')}</h2>
        {stage && <p role="status">{t('settings.' + stage)}</p>}
        <AuthField required disabled={busy} label={t('settings.receipt')} dir="ltr" value={requestId}
          maxLength={80} onChange={(e) => { reset(); setRequestId(e.target.value); }} />
        <AuthField required disabled={busy} label={t('profile.email')} value={email} type="email" dir="ltr"
          maxLength={200} onChange={(e) => { reset(); setEmail(e.target.value); }} />
        {error && <p role="alert">{error}</p>}
        <button className="viewer-primary" type="submit" disabled={busy}>{t(busy ? 'common.loading' : 'settings.lookup')}</button>
      </form>
      {open && <dialog ref={dialog} className="episode-dialog viewer-confirm" aria-labelledby="confirm-delete"
        onCancel={(e) => { e.preventDefault(); if (!busy) setConfirmation(null); }}>
        <h2 id="confirm-delete">{t('settings.deleteConfirm')}</h2>
        <strong dir="auto">{user.email || user.name}</strong>
        <p>{t('settings.deleteDesc')}</p>
        <div className="viewer-actions">
          <button className="viewer-secondary" disabled={busy} onClick={() => setConfirmation(null)}>{t('common.cancel')}</button>
          <button className="viewer-primary" disabled={busy} onClick={remove}>{t(busy ? 'common.loading' : 'settings.permanent')}</button>
        </div>
      </dialog>}
    </div>
  </AccountLayout>;
}
