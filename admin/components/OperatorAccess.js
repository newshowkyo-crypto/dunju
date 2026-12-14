import { uiText, operatorLocale, operatorLanguages } from '../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Head from 'next/head';
import { useRouter } from 'next/router';
import TablerIcon from './TablerIcon';
import { api, clearAdminSession } from '../lib/api';
import useLang from '../lib/useLang';

function SecretField({ id, name, label, lang, error, current }) {
  const [show, setShow] = useState(false);
  const toggle = show ? (uiText(lang, '隐藏密码', 'Hide password')) : (uiText(lang, '显示密码', 'Show password'));
  return <>
    <label htmlFor={id}>{label}</label>
    <div className="ops-password">
      <input id={id} name={name} autoComplete={current ? 'current-password' : 'new-password'}
        type={show ? 'text' : 'password'} required aria-invalid={!!error}
        aria-describedby={error ? id + '-error' : undefined} />
      <button type="button" className="ops-icon" onClick={() => setShow(!show)}
        aria-label={toggle + ' · ' + label} aria-pressed={show}>
        <TablerIcon name={show ? 'eye-off' : 'eye'} size={20} />
      </button>
    </div>
    {error && <p id={id + '-error'} role="alert">{error}</p>}
  </>;
}

export default function OperatorAccess({ mode }) {
  const router = useRouter();
  const [lang, setLang] = useLang();
  const tr = (cn, en) => uiText(lang, cn, en);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  const [token, setToken] = useState(null);
  const login = mode === 'login';
  const register = mode === 'register';
  const forgot = mode === 'forgot';
  const reset = mode === 'reset';
  const change = mode === 'change';
  const passwordId = reset ? 'resetPassword' : login ? 'loginPassword' : 'newPassword';
  const title = {
    login: tr('登录运营后台', 'Operator sign in'),
    register: tr('创建首个管理员', 'Create the first administrator'),
    forgot: tr('找回密码', 'Recover access'),
    reset: tr('重置密码', 'Reset password'),
    change: tr('修改密码', 'Change password'),
  }[mode];
  const submit = login ? tr('登录', 'Sign in') : forgot ? tr('发送邮件', 'Send email') : title;
  const invalid = tr('重置链接无效或已过期，请重新申请。', 'This reset link is invalid or expired. Request a new one.');
  const emailLabel = login ? tr('邮箱或账号', 'Email or username') : tr('管理员邮箱', 'Admin email');
  const success = forgot
    ? tr('如果该邮箱存在且可接收邮件，请查收重置指引。也请检查垃圾邮件。', 'If that email exists and can receive mail, check your inbox and spam folder for instructions.')
    : register ? tr('管理员已创建，请登录。', 'Administrator created. Sign in to continue.')
      : tr('密码已重置，请使用新密码登录。', 'Password has been reset. Sign in with the new password.');

  useEffect(() => {
    if (!reset || !router.isReady) return;
    const incoming = typeof router.query.token === 'string' ? router.query.token : '';
    setToken(incoming);
    if (incoming) {
      setDone(false);
      setError(null);
    }
  }, [reset, router.isReady, router.query.token]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (pending.current || done || (reset && !token)) return;
    const form = e.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const { password, oldPassword, confirmPassword } = values;
    const email = values.email?.trim();
    const fail = (field, message) => {
      setError({ field, message });
      if (field) form.elements[field]?.focus();
    };
    if ((login || register || forgot) && !email) {
      return fail('email', login ? tr('请填写邮箱或账号', 'Enter email or username.') : tr('请填写管理员邮箱', 'Enter the administrator email.'));
    }
    if ((register || forgot) && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)) {
      return fail('email', tr('请检查邮箱格式', 'Enter a valid email address.'));
    }
    if (change && !oldPassword) return fail('oldPassword', tr('请填写当前密码', 'Enter the current password.'));
    if (!forgot && !password) return fail('password', tr('请填写密码', 'Enter your password.'));
    if (!login && !forgot) {
      if (new TextEncoder().encode(password).length > 72) {
        return fail('password', tr('密码不能超过 72 字节', 'Passwords must not exceed 72 bytes.'));
      }
      if (register && (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password) || /\s/.test(password))) {
        return fail('password', tr('至少 12 位，包含字母和数字，不含空格', 'Use 12 or more characters with letters, numbers and no spaces.'));
      }
      if (!register && password.length < 8) return fail('password', tr('密码至少 8 位', 'Use at least 8 characters.'));
      if (password !== confirmPassword) return fail('confirmPassword', tr('两次输入的密码不一致', 'Passwords do not match.'));
    }

    pending.current = true;
    setError(null);
    setLoading(true);
    try {
      const root = '/api/admin/admin/';
      let result;
      if (login) result = await api.post(root + 'login', { email, password });
      if (forgot) result = await api.post(root + 'forgotPassword', { email });
      if (reset) result = await api.post(root + 'resetPassword', { token, newPassword: password });
      if (register) result = await api.post(root + 'create', { email, password });
      if (change) result = await api.put(root + 'updatePassword', { oldPass: oldPassword, newPass: password, confirmPass: confirmPassword });
      if (!result?.status || (login && !result.token)) {
        if (login) return fail('', tr('登录未成功，请检查账号和密码。', 'Sign-in failed. Check your account and password.'));
        if (change && result?.message?.includes("doesn't matched")) return fail('oldPassword', tr('当前密码不正确', 'The current password is incorrect.'));
        if (reset && /invalid|expired/i.test(result?.message || '')) return fail('', invalid);
        return fail('', tr('未能确认操作结果，请稍后重试。', 'Could not confirm this change. Try again later.'));
      }
      if (login) {
        localStorage.setItem('admin_token', result.token);
        sessionStorage.setItem('isAuth', 'true');
        const target = sessionStorage.getItem('adminReturn');
        sessionStorage.removeItem('adminReturn');
        const local = /^\/[a-zA-Z][a-zA-Z0-9-]*(?:\?[^#]*)?$/.test(target || '');
        await router.replace(local ? target : '/dashboard');
        return;
      }
      form.reset();
      if (change || reset) clearAdminSession();
      if (reset) {
        setToken('');
        router.replace('/reset-password', undefined, { shallow: true });
      }
      setDone(true);
    } catch {
      fail('', tr('连接中断，未收到确认。请检查网络后重试。', 'Connection interrupted. Check your connection and try again.'));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  const fieldError = (field) => error?.field === field ? error.message : '';
  return (
    <main className="ops-login" lang={operatorLocale(lang)}>
      <Head>
        <title>{title} · LumeDrama</title>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <form onSubmit={handleSubmit} noValidate onInput={() => setError(null)}>
        <div className="ops-brand">
          <img src="/media/brand-152.webp" width="38" height="38" alt="" />
          LumeDrama
          <select aria-label={tr('界面语言', 'Language')} value={lang} onChange={(e) => { setLang(e.target.value); setError(null); }}>
            {operatorLanguages.map(({ code, tag, name }) => <option key={code} value={code} lang={tag}>{name}</option>)}
          </select>
        </div>
        <h1>{title}</h1>
        {done ? (
          <div className="ops-login-done">
            <p role="status">{success}</p>
            {forgot && <button type="button" onClick={() => setDone(false)}>{tr('换个邮箱', 'Use another email')}</button>}
          </div>
        ) : reset && !token ? (
          token === null ? <p role="status">{tr('加载中…', 'Loading…')}</p> : <p role="alert">{invalid}</p>
        ) : <>
          {login && router.query.expired && <p role="status">{tr('登录已失效。重新登录后可继续上次的操作。', 'Your session ended. Sign in to continue.')}</p>}
          {forgot && <p>{tr('输入管理员邮箱，申请一次性密码重置链接。', 'Enter the admin email to request a one-time reset link.')}</p>}
          {register && <p>{tr('密码至少 12 位，需含字母和数字，不含空格。', 'Use at least 12 characters with letters, numbers and no spaces.')}</p>}
          {(login || register || forgot) && <>
            <label htmlFor="loginEmail">{emailLabel}</label>
            <input id="loginEmail" type={login ? 'text' : 'email'} name="email" required autoComplete="username"
              autoCapitalize="none" placeholder={emailLabel} aria-invalid={!!fieldError('email')}
              aria-describedby={fieldError('email') ? 'login-email-error' : undefined} />
            {fieldError('email') && <p id="login-email-error" role="alert">{fieldError('email')}</p>}
          </>}
          {change && <SecretField id="oldPassword" name="oldPassword" current lang={lang}
            label={tr('当前密码', 'Current password')} error={fieldError('oldPassword')} />}
          {!forgot && <SecretField id={passwordId} name="password" current={login} lang={lang}
            label={login || register ? tr('密码', 'Password') : tr('新密码', 'New password')} error={fieldError('password')} />}
          {!forgot && !login && <SecretField id={reset ? 'resetConfirmPassword' : 'confirmPassword'} name="confirmPassword"
            label={tr('确认密码', 'Confirm password')} lang={lang} error={fieldError('confirmPassword')} />}
          {fieldError('') && <p role="alert">{fieldError('')}</p>}
          {login && <Link href="/forgotPassword">{tr('忘记密码？', 'Forgot your password?')}</Link>}
          <button type="submit" disabled={loading}>
            {loading ? tr('正在提交…', 'Submitting…') : submit}
          </button>
        </>}
        {reset && !done && (token === '' || fieldError('')) &&
          <Link href="/forgotPassword">{tr('重新申请重置链接', 'Request another link')}</Link>}
        {!login && (change && !done ? <Link href="/profile">{tr('返回个人资料', 'Back to profile')}</Link>
          : <Link href="/login">{tr('返回登录', 'Back to sign in')}</Link>)}
      </form>
    </main>
  );
}
