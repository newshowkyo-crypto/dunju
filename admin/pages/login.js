import { useState } from 'react';
import { useRouter } from 'next/router';
import TablerIcon from '../components/TablerIcon';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';

export default function Login() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e) => {
    if (e) e.preventDefault();
    if (!email || !password) {
      setError(!email ? t.login.emailRequired : t.login.passwordRequired);
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await api.post('/api/admin/admin/login', { email, password });
      if (res.status) {
        localStorage.setItem('admin_token', res.token);
        sessionStorage.setItem('isAuth', 'true');
        router.push('/dashboard');
      } else {
        setError(res.message || 'Login failed');
      }
    } catch (err) {
      setError(err.message || 'Network Error');
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') handleLogin();
  };

  return (
    <div className=" d-flex " style={{ height: '100vh' }}>
      <div className=" d-md-block d-none  w-100">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt="Login"
          width={960}
          height={1080}
          className=" w-100 h-100"
          src="/media/login2.2fba3bb9.png"
        />
      </div>
      <div className=" w-100">
        <div className="align-items-center d-flex h-100 justify-content-center w-100">
          <div className="w-50 w-md-100">
            <div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                alt="Logo"
                width={75}
                height={75}
                className="mb-2"
                src="/media/mainLogo.9b0103f3.png"
              />
            </div>
            <h2 className="fw-semibold">{t.login.title}</h2>
            <p className="text-secondary">
              {t.login.subtitle.replace('{name}', 'LumeDrama')}
            </p>
            {/* noValidate：后台账号允许使用非邮箱形式的登录名（如 admin），否则 type="email" 的原生约束会拦截 submit */}
            <form onSubmit={handleLogin} noValidate>
              <div className="custom-input email undefined false">
                <label className="m-0" htmlFor="loginEmail">
                  {t.login.email}
                </label>
                <input
                  id="loginEmail"
                  type="email"
                  className="form-input  undefined"
                  placeholder={t.login.enterEmail}
                  autoComplete="off"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError('');
                  }}
                />
              </div>
              <div className="custom-input">
                <label>{t.login.password}</label>
                <div className="input-group">
                  <input
                    type={show ? 'text' : 'password'}
                    className="form-control border border-end-0 password-input"
                    placeholder={t.login.enterPassword}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setError('');
                    }}
                    onKeyDown={handleKeyDown}
                  />
                  <span
                    className="input-group-text border border-start-0 bg-white"
                    id="basic-addon2"
                    onClick={() => setShow((v) => !v)}
                  >
                    <TablerIcon name={show ? 'visibility' : 'eye-off'} className="text-secondary cursor-pointer" />
                  </span>
                </div>
                <p className="errorMessage">{error}</p>
              </div>
              <div className="w-100">
                <h4
                  className="cursor-pointer fs-6 text-end text-secondary"
                  style={{ fontWeight: 500, fontSize: 'small' }}
                  onClick={() => router.push('/forgotPassword')}
                >
                  {t.login.forgotPassword}
                </h4>
              </div>
              <div className="d-flex flex-column justify-content-center w-100 gap-3 mt-4">
                <button
                  type="submit"
                  className="themeBtn text-center login-btn  login w-100 py-2 fw-medium "
                  disabled={loading}
                >
                  {loading ? '...' : t.login.loginBtn}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
