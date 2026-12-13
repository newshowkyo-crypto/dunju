import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import Input from '../components/Input';
import Button from '../components/Button';
import { api, API_BASE_URL } from '../lib/api';
import { i18n } from '../lib/i18n';
import useLang from '../lib/useLang';
import { toast } from '../components/Toast';

const DEFAULT_AVATAR = '/media/defaultImage.23e7bd5e.png';
const FOLDER = 'LumeDrama/admin/adminImage';

export default function Profile() {
  const router = useRouter();
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [originalEmail, setOriginalEmail] = useState('');
  const [image, setImage] = useState('');
  const [imgError, setImgError] = useState(false);
  const [errors, setErrors] = useState({});
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const load = () => {
    api
      .get('/api/admin/admin/getProfile')
      .then((res) => {
        if (res.status) {
          const d = res.data || {};
          setName(d.name || '');
          setEmail(d.email || '');
          setOriginalEmail(d.email || '');
          setImage(d.image || '');
          setImgError(false);
        } else {
          toast.error(res.message);
        }
      })
      .catch((err) => toast.error(err.message));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const avatarSrc = image
    ? image.startsWith('http')
      ? image
      : API_BASE_URL + image
    : DEFAULT_AVATAR;

  // 原版 label[for=image] 上的 onChange（隐藏 input 事件冒泡触发）
  const onUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('folderStructure', FOLDER);
    fd.append('keyName', file.name);
    fd.append('content', file);
    try {
      const res = await api.upload('/api/admin/file/upload-file', fd);
      if (res.status && res.data?.url) {
        setImage(res.data.url);
        setImgError(false);
        const upd = await api.put('/api/admin/admin/updateProfile', {
          image: res.data.url,
        });
        if (upd.status) {
          toast.success(upd.message);
          load();
        } else {
          toast.error(upd.message);
        }
      } else {
        toast.error(res.message || 'Upload failed');
      }
    } catch (err) {
      toast.error(err.message);
    }
  };

  const saveProfile = () => {
    if (email && name) {
      api
        .put('/api/admin/admin/updateProfile', { name, email })
        .then((res) => {
          if (res.status) {
            toast.success(res.message);
            // 原版：邮箱变更后跳回登录页
            if (email !== originalEmail) router.push('/login');
            load();
          } else {
            toast.error(res.message);
          }
        })
        .catch((err) => toast.error(err.message));
    } else {
      const e = {};
      if (!email) e.email = t.profile.emailRequired;
      if (!name) e.name = t.profile.nameRequired;
      setErrors(e);
    }
  };

  const savePassword = () => {
    if (newPassword && oldPassword && confirmPassword) {
      // [推测] 原版此处仅设置错误提示，仍会继续调用接口
      if (newPassword !== confirmPassword) {
        setErrors((p) => ({ ...p, confirmPassword: t.profile.passwordMismatch }));
      }
      api
        .put('/api/admin/admin/updatePassword', {
          oldPass: oldPassword,
          newPass: newPassword,
          confirmPass: confirmPassword,
        })
        .then((res) => {
          if (res.status) {
            toast.success(res.message);
            router.push('/login');
            load();
          } else {
            toast.error(res.message);
          }
        })
        .catch((err) => toast.error(err.message));
    } else {
      const e = {};
      if (!newPassword) e.newPassword = t.profile.newPasswordRequired;
      if (!oldPassword) e.oldPassword = t.profile.oldPasswordRequired;
      if (!confirmPassword) e.confirmPassword = t.profile.confirmPasswordRequired;
      setErrors(e);
    }
  };

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div className="profile-page payment-setting card1 p-0">
          <div className="cardHeader">
            <div className=" align-items-center d-flex flex-wrap justify-content-between p-3">
              <div>
                <p className="m-0 fs-5 fw-medium">{t.profile.details}</p>
              </div>
            </div>
          </div>
          <div className="payment-setting-box p-3">
            <div className="row">
              {/* 头像 */}
              <div className="col-lg-6 col-sm-12 ">
                <div className="mb-4 ">
                  <div className="withdrawal-box  profile-img d-flex flex-column align-items-center">
                    <h6 className="text-start">{t.profile.avatar}</h6>
                    <div style={{ paddingTop: '14px' }}>
                      <label htmlFor="image" onChange={onUpload}>
                        <div className="avatar-img-icon">
                          <TablerIcon name="camera" size={20} />
                        </div>
                        <input
                          type="file"
                          name="image"
                          id="image"
                          style={{ display: 'none' }}
                        />
                        {imgError || !image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={DEFAULT_AVATAR}
                            width={100}
                            height={150}
                            alt="Fallback Image"
                          />
                        ) : (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={avatarSrc}
                            width={100}
                            height={150}
                            alt="Thumbnail"
                            onError={() => setImgError(true)}
                          />
                        )}
                      </label>
                    </div>
                    <h5 className="fw-semibold boxCenter mt-2 text-black">{name}</h5>
                  </div>
                </div>
              </div>

              {/* 编辑资料 */}
              <div className="col-lg-6 col-sm-12">
                <div className="mb-4">
                  <div className="withdrawal-box payment-box">
                    <h6 className="mb-0">{t.profile.editProfile}</h6>
                    <div className="row">
                      <form>
                        <div className="row">
                          <div className="col-12 withdrawal-input">
                            <Input
                              label={t.profile.name}
                              name="name"
                              type="text"
                              value={name}
                              errorMessage={errors.name}
                              placeholder={t.profile.enterDetail}
                              onChange={(e) => {
                                setName(e.target.value);
                                setErrors((p) => ({ ...p, name: '' }));
                              }}
                            />
                          </div>
                          <div className="col-12 withdrawal-input border-0 mt-2">
                            <Input
                              label={t.profile.email}
                              name="email"
                              value={email}
                              errorMessage={errors.email}
                              placeholder={t.profile.enterDetail}
                              onChange={(e) => {
                                setEmail(e.target.value);
                                setErrors((p) => ({ ...p, email: '' }));
                              }}
                            />
                          </div>
                          <div className="col-12 d-flex mt-3 justify-content-end">
                            <Button
                              btnName={t.common.submit}
                              type="button"
                              onClick={saveProfile}
                              newClass="submit-btn"
                              style={{
                                borderRadius: '0.5rem',
                                width: '88px',
                                marginLeft: 10,
                              }}
                            />
                          </div>
                        </div>
                      </form>
                    </div>
                  </div>
                </div>
              </div>

              {/* 修改密码 */}
              <div className="col-lg-6 col-sm-12">
                <div className="mb-4">
                  <div className="withdrawal-box payment-box">
                    <h6 className="mb-0">{t.profile.changePassword}</h6>
                    <div className="row">
                      <form>
                        <div className="row">
                          <div className="col-12 withdrawal-input">
                            <Input
                              label={t.profile.oldPassword}
                              name="oldPassword"
                              value={oldPassword}
                              errorMessage={errors.oldPassword}
                              lang={lang}
                              autoComplete="current-password"
                              type="password"
                              placeholder={t.profile.enterOldPassword}
                              onChange={(e) => {
                                setOldPassword(e.target.value);
                                setErrors((p) => ({ ...p, oldPassword: '' }));
                              }}
                            />
                          </div>
                          <div className="col-12 col-sm-12 col-md-6 col-lg-6 withdrawal-input border-0 mt-2">
                            <Input
                              label={t.profile.newPassword}
                              name="newPassword"
                              value={newPassword}
                              errorMessage={errors.newPassword}
                              lang={lang}
                              autoComplete="new-password"
                              type="password"
                              placeholder={t.profile.enterNewPassword}
                              onChange={(e) => {
                                setNewPassword(e.target.value);
                                setErrors((p) => ({ ...p, newPassword: '' }));
                              }}
                            />
                          </div>
                          <div className="col-12 col-sm-12 col-md-6 col-lg-6 withdrawal-input border-0 mt-2">
                            <Input
                              label={t.profile.confirmPassword}
                              name="confirmPassword"
                              value={confirmPassword}
                              errorMessage={errors.confirmPassword}
                              lang={lang}
                              autoComplete="new-password"
                              type="password"
                              placeholder={t.profile.enterConfirmPassword}
                              onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                setErrors((p) => ({ ...p, confirmPassword: '' }));
                              }}
                            />
                          </div>
                          <div className="col-12 d-flex mt-3 justify-content-end">
                            <Button
                              btnName={t.common.submit}
                              type="button"
                              onClick={savePassword}
                              newClass="submit-btn"
                              style={{
                                borderRadius: '0.5rem',
                                width: '88px',
                                marginLeft: 10,
                              }}
                            />
                          </div>
                        </div>
                      </form>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
}
