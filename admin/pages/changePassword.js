import { useState } from 'react';
import { useRouter } from 'next/router';
import { api } from '../lib/api';
import { i18n } from '../lib/i18n';
import { toast } from '../components/Toast';
import Input from '../components/Input';

// 原版修改密码页（通过 id 查询参数指定 adminId）
export default function ChangePassword() {
  const router = useRouter();
  const [lang, setLang] = useState('zh');
  const t = i18n[lang];
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (!newPassword) return setError(t.profile.newPasswordRequired);
    if (!confirmPassword) return setError(t.profile.confirmPasswordRequired);
    if (newPassword !== confirmPassword) return setError(t.profile.passwordMismatch);
    setError('');
    setLoading(true);
    try {
      const res = await api.put('/api/admin/admin/updateProfile', {
        adminId: router.query.id,
        data: { newPassword, confirmPassword },
      });
      if (res.status) {
        toast.success(res.message || 'Password updated');
        setTimeout(() => router.push('/'), 1500);
      } else {
        setError(res.message || 'Failed');
      }
    } catch (err) {
      setError(err.message || 'Network Error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <div className="reset-password">
        <div className="dashboardHeader primeHeader mb-3 p-0">
          <div className="login-page">
            <div className="row">
              <div className="col-12 d-flex justify-content-center align-items-center">
                <div className="login-page-box ">
                  <div className="login-box-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/media/mainLogo.9b0103f3.png" alt="logo" width={40} />
                    <h5>LumeDrama</h5>
                  </div>
                  <div className="login-form">
                    <h6>{t.profile.changePassword}</h6>
                    <Input
                      type="password"
                      id="newPassword"
                      label={t.profile.newPassword}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                    <Input
                      type="password"
                      id="confirmPassword"
                      label={t.profile.confirmPassword}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                    <p className="errorMessage">{error}</p>
                    <div className="d-flex justify-content-center" style={{ width: 400 }}>
                      <button
                        className="themeBtn text-center login-btn "
                        onClick={handleSubmit}
                        disabled={loading}
                      >
                        {t.profile.changePasswordBtn}
                      </button>
                    </div>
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
