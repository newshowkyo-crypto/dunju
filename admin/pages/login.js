import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import TablerIcon from '../components/TablerIcon';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';

export default function Login() {
  const router = useRouter();
  const [lang, setLang] = useLang();
  const t = i18n[lang].login;
  const zh = lang === 'zh';
  const [show, setShow] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (loading) return;
    const form = e.currentTarget;
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    if (!email || !password) {
      const field = !email ? 'email' : 'password';
      setError({ field });
      form.elements[field].focus();
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await api.post('/api/admin/admin/login', { email, password });
      if (res.status && res.token) {
        localStorage.setItem('admin_token', res.token);
        sessionStorage.setItem('isAuth', 'true');
        await router.replace('/dashboard');
      } else {
        setError({ message: res.message || (zh ? '请检查账号和密码' : 'Check your login details.') });
      }
    } catch {
      setError({ message: zh ? '暂时无法连接服务器，请稍后重试' : 'Connection failed. Try again later.' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="ops-login" lang={lang}>
      <form onSubmit={handleLogin} noValidate onInput={() => setError(null)}>
        <div className="ops-brand">
          <img src="/media/mainLogo.9b0103f3.png" width="38" height="38" alt="" />
          LumeDrama
          <select aria-label={zh ? '界面语言' : 'Language'} value={lang} onChange={e => setLang(e.target.value)}>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </div>
        <h1>{zh ? '登录运营后台' : 'Operator sign in'}</h1>
        <label htmlFor="loginEmail">{zh ? '邮箱或账号' : 'Email or username'}</label>
        <input id="loginEmail" name="email" type="text" autoComplete="username" autoCapitalize="none"
          placeholder={zh ? '请输入邮箱或账号' : 'Enter email or username'}
          aria-invalid={error?.field === 'email'}
          aria-describedby={error?.field === 'email' ? 'login-email-error' : undefined} />
        {error?.field === 'email' && (
          <p id="login-email-error" role="alert">{zh ? '请填写邮箱或账号' : 'Enter email or username.'}</p>
        )}
        <label htmlFor="loginPassword">{t.password}</label>
        <div className="ops-password">
          <input id="loginPassword" name="password" autoComplete="current-password"
            type={show ? 'text' : 'password'} placeholder={t.enterPassword}
            aria-invalid={error?.field === 'password'}
            aria-describedby={error?.field === 'password' ? 'login-password-error' : undefined} />
          <button type="button" className="ops-icon" onClick={() => setShow(!show)}
            aria-label={show ? (zh ? '隐藏密码' : 'Hide password') : (zh ? '显示密码' : 'Show password')}>
            <TablerIcon name={show ? 'eye-off' : 'eye'} size={20} />
          </button>
        </div>
        {error?.field === 'password' && <p id="login-password-error" role="alert">{t.passwordRequired}</p>}
        {error?.message && <p role="alert">{error.message}</p>}
        <Link href="/forgotPassword">{t.forgotPassword}</Link>
        <button type="submit" disabled={loading}>
          {loading ? (zh ? '正在登录…' : 'Signing in…') : t.loginBtn}
        </button>
      </form>
    </main>
  );
}
