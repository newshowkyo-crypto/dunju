import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { LEGAL_LINKS, loginOrSignUp, forgotPassword, persistAuth } from '../lib/api';
import { errorText } from '../lib/errorCopy';
import { loginDestination, passwordIssue } from '../lib/authFlow';
import useDialog from '../lib/useDialog';
import { AuthBrand, AuthField } from './AuthFields';

function LoginForm({ redirectPath, onClose, standalone }) {
  const { t, setUser, settings } = useApp();
  const router = useRouter();
  const dialog = useDialog(true);
  const [mode, setMode] = useState(standalone && router.query.mode === 'forgot' ? 'forgot' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [device, setDevice] = useState('');
  const alive = useRef(true);
  const register = mode === 'register';
  const forgot = mode === 'forgot';
  const title = t(forgot ? 'auth.forgotPassword' : register ? 'auth.registerAction' : 'auth.signInAction');
  const legal = (url, fallback) => /^https?:\/\//i.test(url || '') ? url : fallback;

  useEffect(() => {
    alive.current = true;
    dialog.current?.querySelector('h1')?.focus({ preventScroll: true });
    try { setDevice(localStorage.getItem('LumeDrama_device_id') || ''); } catch {}
    return () => { alive.current = false; };
  }, [dialog]);

  const switchMode = (next) => {
    setMode(next);
    setErrors({});
    setSent(false);
    setPassword('');
    requestAnimationFrame(() => dialog.current?.querySelector('input')?.focus());
  };

  const close = () => { if (!busy) onClose?.(); };
  const change = (field, setter) => (event) => {
    setter(event.target.value);
    setErrors((old) => ({ ...old, [field]: '', form: '' }));
    setSent(false);
  };

  const submit = async (e, restore = false) => {
    e.preventDefault();
    if (busy) return;
    setSent(false);
    const issues = {};
    if (!restore) {
      if (register && !name.trim()) issues.name = t('common.errorNameRequired');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) issues.email = t('auth.emailInvalid');
      if (!forgot && !password) issues.password = t('auth.requiredPassword');
      else if (register && passwordIssue(password)) issues.password = t(passwordIssue(password));
    }
    setErrors(issues);
    const first = Object.keys(issues)[0];
    if (first) {
      dialog.current.querySelector('[name="' + first + '"]')?.focus();
      return;
    }
    setBusy(true);
    try {
      if (forgot) {
        const res = await forgotPassword(email.trim());
        if (res?.status) setSent(true);
        else setErrors({ form: t('common.tryAgain') });
        return;
      }
      // Only recover an existing device account. Browsing never registers a new viewer.
      const body = restore ? { email: device + '@guest.LumeDrama', password: device, intent: 'login' }
        : { email: email.trim(), password, intent: mode, ...(register ? { name: name.trim() } : {}) };
      const res = await loginOrSignUp(body);
      if (!alive.current) return;
      if (!res?.status || !res.data?.user?._id || !res.data?.token) {
        setErrors({ form: restore ? t('auth.deviceFailed') : register && res?.code === 'INVALID_CREDENTIALS'
          ? t('auth.registrationFailed') : res?.code ? errorText(res, t) : t('common.tryAgain') });
        return;
      }
      persistAuth(res.data.user, res.data.token);
      setUser(res.data.user);
      const path = loginDestination(redirectPath, router.locales);
      if (standalone) router.replace(path);
      else {
        onClose?.();
        if (path !== router.asPath) router.push(path);
      }
    } catch {
      setErrors({ form: t('common.noInternet') });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <dialog id="login-modal-overlay" ref={dialog} aria-labelledby="access-heading" className="access-card"
      onCancel={(e) => { e.preventDefault(); close(); }} onClick={(e) => { if (e.target === dialog.current) close(); }}>
      <section>
        <div className="access-bar">
          <AuthBrand />
          <button type="button" className="access-close" aria-label={t('common.cancel')} disabled={busy} onClick={close}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <h1 id="access-heading" tabIndex="-1">{title}</h1>
        <p>{t(forgot ? 'auth.recoveryHint' : register ? 'auth.registerHint' : 'auth.signInDesc')}</p>
        <form noValidate onSubmit={submit}>
          {register && <AuthField name="name" label={t('profile.name')} value={name} autoComplete="name" dir="auto"
            required maxLength={60} issue={errors.name} disabled={busy} onChange={change('name', setName)} />}
          <AuthField name="email" type="email" label={t('auth.emailLabel')} dir="ltr" value={email} required
            autoComplete="email" autoCapitalize="none" placeholder="name@example.com" maxLength={200}
            issue={errors.email} disabled={busy} onChange={change('email', setEmail)} />
          {!forgot && <AuthField key={mode} name="password" type="password" label={t('auth.passwordLabel')} value={password}
            required autoComplete={register ? 'new-password' : 'current-password'} disabled={busy}
            issue={errors.password} hint={register ? t('auth.passwordMin') : ''} onChange={change('password', setPassword)} />}
          {mode === 'login' && <button className="access-link access-forgot" type="button" disabled={busy}
            onClick={() => switchMode('forgot')}>{t('auth.forgotPassword')}</button>}
          {errors.form && <p role="alert">{errors.form}</p>}
          {sent && <p role="status">{t('auth.neutral')}</p>}
          <button type="submit" className="access-primary" disabled={busy || sent}>
            {busy ? t('common.loading') : forgot ? t('auth.sendResetLink') : title}
          </button>
        </form>
        <div className="access-options">
          <button type="button" className="access-link" onClick={() => switchMode(mode === 'login' ? 'register' : 'login')} disabled={busy}>
            {mode === 'login' ? t('auth.registerAction') : t('auth.backToLogin')}
          </button>
          {mode === 'login' && <button type="button" onClick={device ? (e) => submit(e, true) : close} disabled={busy}>
            {t(device ? 'auth.recoverGuest' : 'auth.browse')}
          </button>}
        </div>
        {!forgot && <footer>
          <span>{t('auth.termsNote')}</span>
          <div>
            <a href={legal(settings?.termsOfUsePolicyLink, LEGAL_LINKS.terms)} target="_blank" rel="noopener noreferrer">
              {t('footer.termsOfService')}
            </a>
            <a href={legal(settings?.privacyPolicyLink, LEGAL_LINKS.privacy)} target="_blank" rel="noopener noreferrer">
              {t('footer.privacyPolicy')}
            </a>
          </div>
        </footer>}
      </section>
    </dialog>
  );
}

export default function LoginModal({ open, ...props }) {
  return open ? <LoginForm {...props} /> : null;
}
