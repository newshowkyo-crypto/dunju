import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';

// L81：后台凭邮件中的一次性令牌重置密码。令牌只从 URL 读取，不写存储；
// 提交走专用受控接口 /resetPassword（不复用已登录改密页的账号参数）。
export default function ResetPassword() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!router.isReady) return;
    const q = String(router.query.token || '');
    setToken(q);
    if (!q) setError(t.misc.resetInvalid);
  }, [router.isReady, router.query.token, t]);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    setNotice('');
    if (!token) {
      setError(t.misc.resetInvalid);
      return;
    }
    if (password.length < 8) {
      setError(t.profile.newPasswordRequired || 'Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError(t.misc.passwordMismatch);
      return;
    }
    setLoading(true);
    try {
      const res = await api.post('/api/admin/admin/resetPassword', {
        token,
        newPassword: password,
      });
      if (res && res.status) {
        // 重置成功后旧会话已被撤销，回到登录页；成功提示使用本地化文案
        setNotice(t.misc.resetSuccess);
        setTimeout(() => {
          window.location.href = '/';
        }, 1200);
      } else {
        setError((res && res.message) || t.misc.resetInvalid);
      }
    } catch (err) {
      setError(err.message || 'Network Error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="reset-password"
      style={{
        backgroundImage: 'url(/media/forgetpassword.262bc567.png)',
        width: '100%',
        height: '100vh',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      }}
    >
      <div className="dashboardHeader primeHeader mb-3 p-0">
        <div className="login-page" style={{ backgroundImage: 'url("/forgetpassword.png")' }}>
          <div className="bg-login"></div>
          <div className="row">
            <div className="col-12 d-flex justify-content-center align-items-center">
              <div className="login-page-box ">
                <div className="login-box-img">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/media/mainLogo.9b0103f3.png" alt="logo" width={40} />
                  <h3 style={{ color: '#fd4889', fontWeight: 900, fontSize: 30, paddingLeft: 15 }}>
                    LumeDrama
                  </h3>
                </div>
                <div className="login-form">
                  <h6>{t.misc.resetPasswordTitle}</h6>
                  <div className="custom-input email undefined false">
                    <label className="m-0" htmlFor="resetPassword">
                      {t.profile.newPassword}
                    </label>
                    <input
                      id="resetPassword"
                      type="password"
                      className="form-input  undefined"
                      placeholder={t.profile.enterNewPassword}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setError('');
                      }}
                    />
                  </div>
                  <div className="custom-input email undefined false">
                    <label className="m-0" htmlFor="resetConfirmPassword">
                      {t.misc.confirmPassword}
                    </label>
                    <input
                      id="resetConfirmPassword"
                      type="password"
                      className="form-input  undefined"
                      placeholder={t.misc.enterConfirmPassword}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        setError('');
                      }}
                    />
                  </div>
                  <p className="errorMessage">{error}</p>
                  {notice && <p className="text-success" style={{ fontSize: 13 }}>{notice}</p>}
                  <div className="d-flex justify-content-center" style={{ width: '100%' }}>
                    <button
                      className="themeBtn text-center login-btn mt-2 p-2 rounded-1 text-center themeBtn w-100 "
                      onClick={handleSubmit}
                      disabled={loading}
                    >
                      {loading ? t.common?.submit || '提交' : t.misc.resetPasswordBtn}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
