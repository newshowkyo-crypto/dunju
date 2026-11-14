import { useState } from 'react';
import { useRouter } from 'next/router';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import { toast } from '../components/Toast';

// 原版忘记密码页
export default function ForgotPassword() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!email) {
      setError(t.misc.emailRequired);
      return;
    }
    if (!/^[\w-.]+@([\w-]+\.)+[\w-]{2,4}$/.test(email)) {
      setError(t.misc.emailInvalid);
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await api.post(`/api/admin/admin/forgotPassword?email=${email}`);
      if (res.status) {
        toast.success(res.message || 'Email sent');
        window.location.href = '/';
      } else {
        setError(res.message || 'Failed to send email');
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
                  <h6>{t.misc.forgotPassword}</h6>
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
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setError('');
                      }}
                    />
                  </div>
                  <p className="errorMessage">{error}</p>
                  <div className="d-flex justify-content-center" style={{ width: '100%' }}>
                    <button
                      className="themeBtn text-center login-btn mt-2 p-2 rounded-1 text-center themeBtn w-100 "
                      onClick={handleSubmit}
                      disabled={loading}
                    >
                      {t.misc.sendEmail}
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
