import { useState } from 'react';
import { useRouter } from 'next/router';
import TablerIcon from '../components/TablerIcon';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import { toast } from '../components/Toast';

// 原版注册页（仅在没有管理员时显示）
export default function Registration() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleRegister = async (e) => {
    if (e) e.preventDefault();
    if (!email || !password || !confirmPassword) {
      setError(!email ? t.misc.emailRequired : !password ? t.misc.passwordRequired : t.misc.confirmPasswordRequired);
      return;
    }
    if (password !== confirmPassword) {
      setError(t.misc.passwordMismatch);
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await api.post('/api/admin/admin/create', { email, password });
      if (res.status) {
        toast.success('Admin sign up Successfully');
        setTimeout(() => router.push('/'), 2000);
      } else {
        setError(res.message || 'Sign up failed');
      }
    } catch (err) {
      setError(err.message || 'Network Error');
    } finally {
      setLoading(false);
    }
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
          <div className="w-50">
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
            <h2 className="fw-semibold">{t.misc.signUpTitle}</h2>
            <p className="text-secondary">{t.misc.signUpSubtitle.replace('{name}', 'LumeDrama')}</p>
            <div className="custom-input email undefined false">
              <label className="m-0" htmlFor="loginEmail">
                {t.misc.email}
              </label>
              <input
                id="loginEmail"
                type="email"
                className="form-input  undefined"
                placeholder={t.misc.enterEmail}
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="custom-input">
              <label>{t.misc.password}</label>
              <div className="input-group">
                <input
                  type={show ? 'text' : 'text'}
                  className="form-control border border-end-0 password-input"
                  placeholder={t.misc.enterPassword}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <span
                  className="input-group-text border border-start-0"
                  id="basic-addon2"
                  onClick={() => setShow((v) => !v)}
                >
                  <TablerIcon
                    name={show ? 'visibility' : 'eye-off'}
                    className="text-secondary cursor-pointer"
                  />
                </span>
              </div>
              <p className="errorMessage">{error}</p>
            </div>
            <div className="custom-input">
              <label>{t.misc.confirmPassword}</label>
              <div className="input-group">
                <input
                  type={showConfirm ? 'text' : 'text'}
                  className="form-control border border-end-0 password-input"
                  placeholder={t.misc.enterConfirmPassword}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                <span
                  className="input-group-text border border-start-0"
                  id="basic-addon2"
                  onClick={() => setShowConfirm((v) => !v)}
                >
                  <TablerIcon
                    name={showConfirm ? 'visibility' : 'eye-off'}
                    className="text-secondary cursor-pointer"
                  />
                </span>
              </div>
            </div>
            <button
              className="themeBtn text-center login-btn login-button login w-100 py-2 fw-medium"
              style={{ backgroundColor: '#FE0952', cursor: 'not-allowed !important' }}
              onClick={handleRegister}
              disabled={loading}
            >
              {t.misc.signUpBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
