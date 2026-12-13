import { useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { resetPassword } from '../lib/api';
import { passwordIssue } from '../lib/authFlow';
import { AuthBrand, AuthField } from '../components/AuthFields';

function ResetForm({ token }) {
  const { t } = useApp();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState({});
  const [state, setState] = useState(token ? 'ready' : 'invalid');
  const busy = state === 'busy';
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const invalid = passwordIssue(password);
    const issues = {};
    if (invalid) issues.password = t(invalid);
    if (!confirm || password !== confirm) issues.confirm = t('auth.passwordMismatch');
    setErrors(issues);
    const first = Object.keys(issues)[0];
    if (first) {
      e.currentTarget.elements.namedItem(first).focus();
      return;
    }
    setState('busy');
    try {
      const res = await resetPassword(token, password);
      if (res?.status) {
        setPassword('');
        setConfirm('');
        setState('done');
      } else if (res?.code === 'INVALID_TOKEN') setState('invalid');
      else {
        setErrors({ form: res?.code === 'ACCOUNT_BLOCKED' ? t('common.errorAccountBlocked') : t('common.tryAgain') });
        setState('ready');
      }
    } catch {
      setErrors({ form: t('common.noInternet') });
      setState('ready');
    }
  };
  return <>
    {state === 'done' ? <p role="status">{t('auth.resetSuccess')}</p>
      : state === 'invalid' ? <p role="alert">{t('auth.resetInvalid')}</p>
      : <form noValidate onSubmit={submit}>
        <AuthField name="password" type="password" label={t('auth.newPassword')} value={password}
          autoComplete="new-password" hint={t('auth.passwordMin')} issue={errors.password} disabled={busy} required
          onChange={(e) => { setPassword(e.target.value); setErrors({}); }} />
        <AuthField name="confirm" type="password" label={t('auth.confirmPassword')} value={confirm}
          autoComplete="new-password" issue={errors.confirm} disabled={busy} required
          onChange={(e) => { setConfirm(e.target.value); setErrors((v) => ({ password: v.password })); }} />
        {errors.form && <p role="alert">{errors.form}</p>}
        <button type="submit" className="access-primary" disabled={busy}>{t(busy ? 'common.loading' : 'auth.resetSubmit')}</button>
      </form>}
    <div className="access-options">
      {state === 'invalid' && <Link href="/login?mode=forgot">{t('auth.forgotPassword')}</Link>}
      <Link className="access-link" href="/login">{t('auth.backToLogin')}</Link>
    </div>
  </>;
}

export default function ResetPassword() {
  const { t, mounted } = useApp();
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  return (
    <main className="access-page">
      <Head>
        <title>{t('auth.resetTitle')}</title>
        <meta name="robots" content="noindex,nofollow" />
        <meta httpEquiv="Cache-Control" content="no-store, no-cache, must-revalidate" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="access-card"><section>
        <AuthBrand />
        <h1>{t('auth.resetTitle')}</h1>
        {mounted && router.isReady ? <ResetForm key={token} token={token} /> : <p role="status">{t('common.loading')}</p>}
      </section></div>
    </main>
  );
}

ResetPassword.noLayout = true;
