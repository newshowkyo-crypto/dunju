import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import Layout from '../components/Layout';
import TablerIcon from '../components/TablerIcon';
import { api, API_BASE_URL } from '../lib/api';
import { i18n, uiText, operatorLocale } from '../lib/i18n';
import useLang from '../lib/useLang';

const DEFAULT_AVATAR = '/media/defaultImage.23e7bd5e.png';

export default function ViewProfile() {
  const router = useRouter();
  const userId = router.query.userId;
  const [lang, setLang] = useLang('zh');
  const t = i18n[lang];
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const valid = typeof userId === 'string' && /^[a-f0-9]{24}$/i.test(userId);
  const account = result?.id === userId ? result : null;
  const info = account?.info;

  useEffect(() => {
    if (!valid) return;
    let active = true;
    setResult(null);
    api.get('/api/admin/user/retriveUserProfile?userId=' + userId)
      .then((res) => {
        if (active) setResult({ id: userId, info: res.status && res.data?.userInfo, missing: res.message === 'User not found' });
      })
      .catch(() => { if (active) setResult({ id: userId }); });
    return () => { active = false; };
  }, [userId, valid, attempt]);

  const pic = info?.profilePic;
  const src = !pic ? DEFAULT_AVATAR : pic.startsWith('http') ? pic : API_BASE_URL + pic;
  const date = (v) => v ? new Date(v).toLocaleString(operatorLocale(lang), { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const method = {
    EMAIL: uiText(lang, '邮箱', 'Email'), GOOGLE: 'Google', APPLE: 'Apple', QUICK: t.user.loginTypeQuick,
  }[info?.loginTypeText];
  const entry = (label, value) => <div><dt>{label}</dt><dd>{value || '—'}</dd></div>;

  return (
    <Layout t={t} lang={lang} setLang={setLang}>
      <div className="ops-heading">
        <h1>{uiText(lang, '用户详情', 'User details')}</h1>
        <button className="back-btn" type="button" onClick={() => window.history.length > 1 ? router.back() : router.replace('/user')}>
          <TablerIcon name="chevron-left" size={18} />{t.common.back}
        </button>
      </div>
      {router.isReady && (!valid || account?.missing) ? (
        <div className="ops-table-state">{uiText(lang, '找不到该账号', 'Account not found')}
          <Link href="/user" className="reward-action">{t.user.userTable}</Link>
        </div>
      ) : !account ? <div className="ops-table-state" role="status">{uiText(lang, '正在加载…', 'Loading…')}</div>
        : !info ? <div className="ops-table-state" role="alert">
          {uiText(lang, '用户详情读取失败', 'Could not load account details')}
          <button className="ops-primary" onClick={() => setAttempt((n) => n + 1)}>{uiText(lang, '重试', 'Retry')}</button>
        </div> : <>
          <section className="cfg-group ops-profile-head">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} width="64" height="64" alt=""
              onError={(e) => { if (!e.currentTarget.src.endsWith(DEFAULT_AVATAR)) e.currentTarget.src = DEFAULT_AVATAR; }} />
            <div>
              <h2>{info.name}</h2>
              <p className="ops-user-id">ID · {info._id}</p>
            </div>
            <strong data-blocked={!!info.isBlocked}>{info.isBlocked
              ? (uiText(lang, '已封禁', 'Blocked')) : (uiText(lang, '正常', 'Active'))}</strong>
            <Link className="reward-action" href={{ pathname: '/viewProfileHistory', query: { userId } }}>
              {uiText(lang, '交易记录', 'Transaction history')}
            </Link>
          </section>
          <section className="cfg-group">
            <h2>{uiText(lang, '账户与会员', 'Balance and membership')}</h2>
            <dl className="ops-facts">
              {entry(t.user.coins, Number(info.coin).toLocaleString(operatorLocale(lang)))}
              {entry(t.user.plan, info.isVip ? t.user.vip : t.user.free)}
              {entry(uiText(lang, '会员到期', 'VIP expiry'), date(info.planExpiry))}
            </dl>
          </section>
          <section className="cfg-group">
            <h2>{uiText(lang, '账号资料', 'Account details')}</h2>
            <dl className="ops-facts">
              {entry(t.user.email, info.email)}
              {entry(uiText(lang, '邮箱验证', 'Email verification'), info.emailVerified ? (uiText(lang, '已验证', 'Verified')) : (uiText(lang, '未验证', 'Unverified')))}
              {entry(uiText(lang, '登录方式', 'Sign-in method'), method)}
              {entry(uiText(lang, '注册时间', 'Joined'), date(info.createdAt))}
              {entry(uiText(lang, '上次登录', 'Last sign-in'), date(info.lastLogin))}
              {entry(uiText(lang, '用户编号', 'User number'), info.uniqueId)}
            </dl>
          </section>
        </>}
    </Layout>
  );
}
