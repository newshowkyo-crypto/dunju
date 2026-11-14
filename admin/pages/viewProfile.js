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

// 原版数值映射：1=Mobile 2=Google 3=Quick 其它=Apple
// [推测] 复刻 API 额外返回 loginTypeText 字符串，这里兼容数字与字符串两种
const loginTypeText = (v, t) => {
  if (v === 1 || v === 'MOBILE_NUMBER') return t.user.loginTypeMobile;
  if (v === 2 || v === 'GOOGLE') return t.user.loginTypeGoogle;
  if (v === 3 || v === 'QUICK') return t.user.loginTypeQuick;
  return t.user.loginTypeApple;
};

export default function ViewProfile() {
  const router = useRouter();
  const userId = router.query.userId;
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!userId) return;
    api
      .get(`/api/admin/user/retriveUserProfile?userId=${userId}`)
      .then((res) => {
        if (res.status) setInfo(res.data?.userInfo || null);
        else toast.error(res.message);
      })
      .catch((err) => toast.error(err.message));
  }, [userId]);

  const src = info?.profilePic
    ? info.profilePic.startsWith('http')
      ? info.profilePic
      : API_BASE_URL + info.profilePic
    : DEFAULT_AVATAR;

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="userPage">
        <div className="card1">
          <div className="cardHeader p-3 ">
            <div className="align-items-center d-flex justify-content-between">
              <h5 className="mb-0">{t.user.profile}</h5>
              {/* 原版返回按钮用 Material ArrowBack（chevron 形），复刻用 tabler chevron-left */}
              <Button
                btnName={t.common.back}
                newClass="back-btn"
                btnIcon={<TablerIcon name="chevron-left" size={20} />}
                onClick={() => router.back()}
              />
            </div>
          </div>
          <div>
            <div className="row px-3 py-2" style={{ borderRadius: '5px' }}>
              <div className="avatar-setting col-sm-12 col-xl-3">
                <div className="mb-4 text-center">
                  <div className="image-avatar-box">
                    <div className="cover-img-user"></div>
                    <div className="avatar-img-user" style={{ cursor: 'pointer' }}>
                      <div className="profile-img">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={src}
                          alt="profile"
                          onError={(e) => {
                            e.currentTarget.src = DEFAULT_AVATAR;
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="general-setting fake-user col-sm-12 col-xl-9">
                <div className=" userSettingBox">
                  <form>
                    <div className="row mt-3">
                      <div className="col-12 col-sm-12 col-md-6 col-lg-6 mt-2">
                        <Input
                          type="text"
                          label={t.user.name}
                          name="name"
                          placeholder={t.user.enterDetails}
                          value={info?.name || '-'}
                          readOnly
                        />
                      </div>
                      <div className="col-12 col-sm-12 col-md-6 col-lg-6 mt-2">
                        <Input
                          label={t.user.email}
                          name="email"
                          value={info?.email || ''}
                          readOnly
                        />
                      </div>
                      <div className="col-12 col-sm-12 col-md-6 col-lg-6 mt-2">
                        <Input
                          label={t.user.loginType}
                          name="loginType"
                          value={info ? loginTypeText(info.loginTypeText || info.loginType, t) : ''}
                          readOnly
                        />
                      </div>
                      <div className="col-12 col-sm-12 col-md-6 col-lg-6 mt-2">
                        <Input
                          label={t.user.coin}
                          name="coin"
                          value={info?.coin ?? ''}
                          readOnly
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
    </Layout>
  );
}
