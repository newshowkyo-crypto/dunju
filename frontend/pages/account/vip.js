import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
// L24：金额显示与结算/钱包同币种口径
import { formatMoney, displayCurrencyFromSetting } from '../../lib/money';
import {
  assetUrl,
  fetchVipPlans,
  fetchCoinPlans,
  fetchMovieSeries,
  fetchGroupedByGenre,
  fetchProfile,
  processStripeVipPayment,
  processStripePayment,
  fetchPaymentStatus,
} from '../../lib/api';
import StripeCard from '../../components/StripeCard';
// L30：支付渠道状态目录（可用/待联调/关闭）
import PaymentChannels from '../../components/PaymentChannels';
// L42：退款/退订入口连接正式客服邮箱（未配置时如实说明）
import SupportContact from '../../components/SupportContact';
// L35：结算错误提示按服务端稳定错误码取词库文案
import { errorText } from '../../lib/errorCopy';
// L46：下单归因（与结算页同口径，重试不重复计）
import { trackOrderEvent } from '../../lib/analytics';

// L25：下单返回后按订单号刷新支付状态（3DS 回跳/异步成功都以此为准）
async function refreshPaymentStatus(orderId) {
  if (!orderId) return null;
  try {
    const res = await fetchPaymentStatus(orderId);
    return res?.data || null;
  } catch (e) {
    return null;
  }
}

// 复刻原版模块 3244（/account/vip：会员页）
// 结构、字段、取值与文案全部按原版打包产物 pages/account/vip-a28dfe8c5eb6e117.js 逆向对齐：
//   b()  —— 金额格式化：整数不带小数、非整数两位小数，前缀 US$
//   y()  —— 方案折算天数：年=365*n、周=7*n、天=n、其余=30*n
//   N()  —— 时长单位文案（unitMonth / unitMonths / unitYear / unitYears / unitOnce…）
//   g()  —— 方案名：有 tags 时去掉前缀 VIP，否则按时长回落 i18n
//   w()  —— 实付价：offerPrice>0 优先，否则 price
//   k()  —— 折扣角标：price>offerPrice 时按差额百分比；否则按天数分档 51/40/25/30/14/11
//   C()  —— 推荐位：优先「月卡」，否则列表首张
//   W()  —— 默认导出：从 store 的 bannerMovies + groupedMovies 去重取前 4 张海报

function BackIcon({ className = 'w-5 h-5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m12 19-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19 12H5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CrownIcon({ className = 'w-3 h-3' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.562 3.266a.5.5 0 0 1 .876 0L15.39 8.87a1 1 0 0 0 1.516.294L21.183 5.5a.5.5 0 0 1 .798.519l-2.834 10.246a1 1 0 0 1-.956.734H5.81a1 1 0 0 1-.957-.734L2.02 6.02a.5.5 0 0 1 .798-.519l4.276 3.664a1 1 0 0 0 1.516-.294z" />
      <path d="M5 21h14" />
    </svg>
  );
}

function CheckIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function GiftIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13" />
      <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

function BoltIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" />
    </svg>
  );
}

function GridIcon({ className = 'w-4 h-4' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4" />
    </svg>
  );
}

function ChevronDownIcon({ className = 'w-4 h-4' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CoinIcon({ large = false }) {
  return <i className={`mb-coin${large ? ' mb-coin--lg' : ''}`} aria-hidden="true" />;
}

const fmtPrice = (value, cur = {}) =>
  formatMoney({ amount: value, currencyCode: cur.code || '', symbol: cur.symbol || '' });

// L69：展示优先消费服务端地区报价（整数最小单位 + 该行币种），未装饰时回退站点口径。
const planCur = (plan, siteCur) => ({
  code: plan?.currencyCode || siteCur?.code || '',
  symbol: plan?.currencySymbol ?? siteCur?.symbol ?? '',
});
const effMinor = (plan) => {
  const offer = Number(plan?.offerAmountMinor);
  const list = Number(plan?.amountMinor);
  if (Number.isFinite(offer) && offer > 0) return offer;
  if (Number.isFinite(list)) return list;
  return null;
};
const fmtPlanValue = (plan, value, siteCur) => {
  const cur = planCur(plan, siteCur);
  return formatMoney({
    amount: value,
    currencyCode: cur.code,
    symbol: cur.symbol,
    amountIsMinor: true,
  });
};
const fmtPlan = (plan, siteCur) => {
  const minor = effMinor(plan);
  return minor != null ? fmtPlanValue(plan, minor, siteCur) : fmtPrice(effPrice(plan), planCur(plan, siteCur));
};
const planCurrencyCode = (plan, siteCur) => planCur(plan, siteCur).code.toLowerCase();

// 与原版 y() 一致
const planDays = (plan) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return 365 * validity;
  if (type.startsWith('week')) return 7 * validity;
  if (type.startsWith('day')) return validity;
  return 30 * validity;
};

// 与原版 N() 一致
const planSub = (plan, t) => {
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return validity > 1 ? t('vip.unitYears', { n: validity }) : t('vip.unitYear');
  if (type.startsWith('week')) return validity > 1 ? t('vip.unitWeeks', { n: validity }) : t('vip.unitWeek');
  if (type.startsWith('day')) return t('vip.unitOnce');
  return validity === 1 ? t('vip.unitMonth') : t('vip.unitMonths', { n: validity });
};

// 与原版 g() 一致
const planName = (plan, t) => {
  if (plan.tags) return String(plan.tags).replace(/^VIP/i, '').trim() || plan.tags;
  const validity = Number(plan.validity) || 1;
  const type = String(plan.validityType || 'month').toLowerCase();
  if (type.startsWith('year')) return t('vip.yearly');
  if (type.startsWith('week')) return t('vip.weekly');
  if (type.startsWith('day')) return t('vip.daysPlan', { n: validity });
  if (validity === 1) return t('vip.monthlyCard');
  if (validity === 3) return t('vip.quarterlyCard');
  if (validity === 6) return t('vip.halfYearCard');
  return t('vip.monthsPlan', { n: validity });
};

// 与原版 w() 一致
const effPrice = (plan) => Number(plan?.offerPrice > 0 ? plan.offerPrice : plan?.price) || 0;

// 与原版 k() 一致
const savePct = (plan) => {
  const price = effPrice(plan);
  const orig = Number(plan.price) || 0;
  if (orig > price && orig > 0) return Math.round(((orig - price) / orig) * 100);
  const days = planDays(plan);
  return String(plan.validityType || '').toLowerCase().startsWith('year') || days >= 360
    ? 51
    : days >= 150
      ? 40
      : days >= 80
        ? 25
        : days >= 28
          ? 30
          : days >= 7
            ? 14
            : 11;
};

// 与原版 C() 一致：推荐位 = 月卡（validityType=month 且 validity=1），否则首张
const isRecommended = (plan, plans) => {
  const months = plans.filter(
    (p) => String(p.validityType).toLowerCase().startsWith('month') && Number(p.validity) === 1
  );
  return months.length ? plan._id === months[0]._id : plan._id === plans[0]?._id;
};

// 与原版 P() 一致
const posterOf = (m) => m?.thumbnail || m?.poster || m?.image || m?.landscape || m?.banner || '';

export default function VipPage() {
  const { t, user, isAuth, settings, setUser, showToast } = useApp();
  // L24：站点报价币种，展示与结算/钱包一致
  const siteCur = displayCurrencyFromSetting(settings);
  const { openLogin } = useUI();
  const router = useRouter();

  const [vipPlans, setVipPlans] = useState([]);
  const [coinPlans, setCoinPlans] = useState([]);
  const [selectedVipId, setSelectedVipId] = useState(null);
  const [selectedCoinId, setSelectedCoinId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showVipStripe, setShowVipStripe] = useState(false);
  const [showCoinStripe, setShowCoinStripe] = useState(false);
  const [posters, setPosters] = useState([]);
  const [cardElement, setCardElement] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetchVipPlans().catch(() => ({})),
      fetchCoinPlans().catch(() => ({})),
      fetchMovieSeries().catch(() => ({})),
      fetchGroupedByGenre().catch(() => ({})),
    ]).then(([vipRes, coinRes, bannerRes, groupedRes]) => {
      if (!alive) return;
      // L69：缺报价/已撤销市场由服务端标 available=false，前端不渲染这些方案，
      // 避免回退站点主单位价格伪造本区金额。
      const vips = ((vipRes?.status && vipRes.vipPlan) || []).filter((p) => p.available !== false);
      const coins = ((coinRes?.status && coinRes.data) || []).filter((p) => p.available !== false);
      setVipPlans(vips);
      setCoinPlans(coins);
      if (vips.length) {
        setSelectedVipId((vips.find((p) => isRecommended(p, vips)) || vips[0])._id);
      }
      if (coins.length) {
        const sorted = coins
          .slice()
          .sort(
            (a, b) =>
              (b.coin || 0) + (b.bonusCoin || 0) - ((a.coin || 0) + (a.bonusCoin || 0))
          );
        // 线上原版实测（2026-11-14）：默认选中币最多的一张（pk--best is-on，支付按钮 US$49.99 · 650 币），
        // 与 /shopping 默认选第二张不同，两页各自独立。
        const pick = sorted[0];
        setSelectedCoinId(pick._id);
      }
      // 与原版默认导出 W() 一致：bannerMovies + groupedMovies 去重取前 4 张海报
      const bannerRows = (bannerRes && bannerRes.data) || [];
      const groups = (groupedRes && groupedRes.groupedMovies) || [];
      const flat = [
        ...bannerRows,
        ...groups.flatMap((g) => g?.movieSeries || g?.data || g?.movies || []),
      ];
      const seen = new Set();
      const list = [];
      for (const m of flat) {
        if (!m?._id || seen.has(m._id)) continue;
        seen.add(m._id);
        list.push(m);
        if (list.length >= 4) break;
      }
      setPosters(list);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  const heroPlan = useMemo(
    () => vipPlans.find((p) => isRecommended(p, vipPlans)) || vipPlans[0] || null,
    [vipPlans]
  );
  const rowPlans = useMemo(
    () => vipPlans.filter((p) => p._id !== heroPlan?._id),
    [vipPlans, heroPlan]
  );
  const selectedVip = vipPlans.find((p) => p._id === selectedVipId) || heroPlan;
  const selectedCoin = coinPlans.find((p) => p._id === selectedCoinId) || coinPlans[0];

  const stripeKey = settings?.stripePublishableKey || '';
  const hasStripeKey = typeof stripeKey === 'string' && stripeKey.startsWith('pk_');
  // L16：可售状态以服务端 payments.stripe.enabled 为准（开关 + 服务端支付配置）
  const paymentsEnabled = settings?.payments?.stripe?.enabled === true;
  const canCheckout = paymentsEnabled && hasStripeKey;
  // L30：未接通渠道只展示状态，不产生购买入口
  const paymentProviders = Array.isArray(settings?.payments?.providers)
    ? settings.payments.providers
    : [];

  const balance = user?.coin ?? 0;

  const posterList = posters.map(posterOf).filter(Boolean).slice(0, 4).map(assetUrl);

  const benefits = [
    t('vip.benefitUpdate'),
    t('vip.benefitExclusive'),
    t('vip.benefitEpisodeCoin'),
    t('vip.benefitPriority'),
  ];

  // 与原版 en() 一致：未登录/匿名 -> 打开登录并中断
  const requireUser = () => {
    if (isAuth && !user?.isAnonymouse) return true;
    openLogin('/account/vip');
    return false;
  };

  const pickVip = (id) => {
    setSelectedVipId(id);
    setShowVipStripe(false);
  };

  const pickCoin = (id) => {
    setSelectedCoinId(id);
    setShowCoinStripe(false);
  };

  const vipPrice = selectedVip ? effMinor(selectedVip) ?? effPrice(selectedVip) : 0;
  const coinPrice = selectedCoin ? effMinor(selectedCoin) ?? effPrice(selectedCoin) : 0;
  const coinTotal = selectedCoin ? (selectedCoin.coin || 0) + (selectedCoin.bonusCoin || 0) : 0;

  const bestCoin = useMemo(
    () =>
      coinPlans.length
        ? coinPlans
            .slice()
            .sort(
              (a, b) =>
                (b.coin || 0) + (b.bonusCoin || 0) - ((a.coin || 0) + (a.bonusCoin || 0))
            )[0]
        : null,
    [coinPlans]
  );

  const whatItems = [
    {
      icon: <GridIcon />,
      title: t('vip.whatUnlock'),
      sub: t('vip.whatUnlockSub'),
      amt: t('vip.whatUnlockAmt'),
    },
    {
      icon: <GridIcon />,
      title: t('vip.whatSeries'),
      sub: t('vip.whatSeriesSub'),
      amt: t('vip.whatSeriesAmt'),
    },
    {
      icon: <BoltIcon />,
      title: t('vip.whatPriority'),
      sub: t('vip.whatPrioritySub'),
      amt: t('vip.whatPriorityAmt'),
    },
    {
      icon: <GiftIcon />,
      title: t('vip.whatBonus'),
      sub: t('vip.whatBonusSub'),
      amt: t('vip.whatBonusAmt'),
    },
  ];

  const submitVip = async (e) => {
    e.preventDefault();
    if (!selectedVip || submitting || !canCheckout) return;
    setSubmitting(true);
    try {
      let paymentMethodId = '';
      if (cardElement) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        if (stripe) {
          const res = await stripe.createPaymentMethod({
            type: 'card',
            card: cardElement,
            billing_details: {
              name: user?.name || user?.email || 'Customer',
              email: user?.email,
              address: { line1: 'Web VIP', country: 'US' },
            },
          });
          if (res?.error) {
            showToast(res.error.message, 'error');
            setSubmitting(false);
            return;
          }
          paymentMethodId = res?.paymentMethod?.id || '';
        }
      }
      const res = await processStripeVipPayment({
        vipPlanId: selectedVip._id,
        currency: planCurrencyCode(selectedVip, siteCur),
        paymentGateway: 'stripe',
        payment_method_id: paymentMethodId,
        billing_details: {
          name: user?.name || user?.email,
          email: user?.email,
          address: { line1: 'Web VIP', country: 'US' },
        },
      });
      const orderId = res?.data?.orderId || '';
      if (orderId) void trackOrderEvent(orderId);
      if (res?.requires_action && res?.payment_intent_client_secret) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        const confirmResult = stripe
          ? await stripe.confirmCardPayment(res.payment_intent_client_secret)
          : { error: { message: t('common.stripeNotConfigured') } };
        if (confirmResult?.error) {
          showToast(confirmResult.error.message, 'error');
        } else {
          const status = await refreshPaymentStatus(orderId);
          const state = status?.state || confirmResult?.paymentIntent?.status || '';
          if (state === 'succeeded') {
            showToast(t('vip.activated'), 'success');
            const profile = user?._id ? await fetchProfile(user._id) : null;
            if (profile?.status && profile?.data) setUser(profile.data);
          } else if (['processing', 'pending', 'requires_action'].includes(state)) {
            showToast(t('wallet.processing'), 'success');
          } else {
            showToast(t('wallet.paymentFailed'), 'error');
          }
        }
      } else if (res?.status && res?.data?.payment_state === 'succeeded') {
        showToast(t('vip.activated'), 'success');
        const profile = user?._id ? await fetchProfile(user._id) : null;
        if (profile?.status && profile?.data) setUser(profile.data);
      } else if (
        res?.status &&
        ['processing', 'pending', 'requires_action'].includes(res?.data?.payment_state)
      ) {
        showToast(t('wallet.processing'), 'success');
      } else {
        showToast(errorText(res, t) || t('wallet.paymentFailed'), 'error');
      }
    } catch (err) {
      showToast(errorText(err?.response?.data, t) || t('wallet.paymentFailed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitCoin = async (e) => {
    e.preventDefault();
    if (!selectedCoin || submitting || !canCheckout) return;
    setSubmitting(true);
    try {
      let paymentMethodId = '';
      if (cardElement) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        if (stripe) {
          const res = await stripe.createPaymentMethod({
            type: 'card',
            card: cardElement,
            billing_details: {
              name: user?.name || user?.email || 'Customer',
              email: user?.email,
              address: { line1: 'Web purchase', country: 'US' },
            },
          });
          if (res?.error) {
            showToast(res.error.message, 'error');
            setSubmitting(false);
            return;
          }
          paymentMethodId = res?.paymentMethod?.id || '';
        }
      }
      const res = await processStripePayment({
        coinPlanId: selectedCoin._id,
        currency: planCurrencyCode(selectedCoin, siteCur),
        paymentGateway: 'stripe',
        payment_method_id: paymentMethodId,
        billing_details: {
          name: user?.name || user?.email,
          email: user?.email,
          address: { line1: 'Web purchase', country: 'US' },
        },
      });
      const orderId = res?.data?.orderId || '';
      if (orderId) void trackOrderEvent(orderId);
      if (res?.requires_action && res?.payment_intent_client_secret) {
        const stripe = window.Stripe && window.Stripe(stripeKey);
        const confirmResult = stripe
          ? await stripe.confirmCardPayment(res.payment_intent_client_secret)
          : { error: { message: t('common.stripeNotConfigured') } };
        if (confirmResult?.error) {
          showToast(confirmResult.error.message, 'error');
        } else {
          const status = await refreshPaymentStatus(orderId);
          const state = status?.state || confirmResult?.paymentIntent?.status || '';
          if (state === 'succeeded') {
            showToast(t('wallet.paymentSuccess'), 'success');
            const profile = user?._id ? await fetchProfile(user._id) : null;
            if (profile?.status && profile?.data) setUser(profile.data);
          } else if (['processing', 'pending', 'requires_action'].includes(state)) {
            showToast(t('wallet.processing'), 'success');
          } else {
            showToast(status?.message || t('wallet.paymentFailed'), 'error');
          }
        }
      } else if (res?.status && res?.data?.payment_state === 'succeeded') {
        showToast(t('wallet.paymentSuccess'), 'success');
        const profile = user?._id ? await fetchProfile(user._id) : null;
        if (profile?.status && profile?.data) setUser(profile.data);
      } else if (
        res?.status &&
        ['processing', 'pending', 'requires_action'].includes(res?.data?.payment_state)
      ) {
        showToast(t('wallet.processing'), 'success');
      } else {
        showToast(errorText(res, t) || t('wallet.paymentFailed'), 'error');
      }
    } catch (err) {
      showToast(errorText(err?.response?.data, t) || t('wallet.paymentFailed'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mpage">
      <header className="mbar">
        <button
          type="button"
          className="mbar__back"
          onClick={() => (typeof router.back === 'function' ? router.back() : router.push('/'))}
          aria-label={t('common.back')}
        >
          <BackIcon />
        </button>
        <span className="mbar__t">{t('vip.pageTitle')}</span>
        <button
          type="button"
          className="mbar__bal"
          onClick={() => router.push('/shopping')}
          aria-label={t('navigation.coins')}
        >
          <CoinIcon />
          <span>{balance}</span>
        </button>
      </header>

      <div className="mbhero mbhero--m">
        <h1>{t('vip.heroTitle')}</h1>
        <p>{t('vip.heroSub')}</p>
      </div>

      <div className="mfcard">
        <div className="mfcard__num" aria-hidden="true">
          <b>30</b>
          <i>+</i>
        </div>
        <div className="mfcard__txt">
          <p className="mfcard__t">{t('vip.promoTitle')}</p>
          <p className="mfcard__s">{t('vip.promoSub')}</p>
        </div>
        {posterList.length > 0 && (
          <div className="mfcard__posters" aria-hidden="true">
            {posterList.map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={`${src}-${i}`} src={src} alt="" loading="lazy" decoding="async" />
            ))}
          </div>
        )}
      </div>

      {loading && <p className="mpage__loading">{t('common.loading')}</p>}

      {!loading && vipPlans.length > 0 && (
        <div className="mplans">
          {heroPlan && (
            <button
              type="button"
              className={`mplan mplan--hero${selectedVipId === heroPlan._id ? ' is-on' : ''}`}
              onClick={() => pickVip(heroPlan._id)}
              aria-pressed={selectedVipId === heroPlan._id}
            >
              <span className="mplan__flag">
                <CrownIcon />
                {t('vip.mostPicked')}
              </span>
              <span className="mplan__radio" />
              <span className="mplan__name">{planName(heroPlan, t)}</span>
              <span className="mplan__price">
                {fmtPlan(heroPlan, siteCur)}
                <small>{planSub(heroPlan, t)}</small>
                {savePct(heroPlan) > 0 && (
                  <span className="mplan__save">{t('vip.savePct', { n: savePct(heroPlan) })}</span>
                )}
              </span>
              {(Number(heroPlan.bonusCoin) || 0) > 0 && (
                <span className="mplan__coins">
                  <CoinIcon />
                  {t('vip.coinsGift', { n: Number(heroPlan.bonusCoin) || 0 })}
                </span>
              )}
              <span className="mplan__day">
                {t('vip.perDay', {
                  price: fmtPlanValue(
                    heroPlan,
                    (effMinor(heroPlan) ?? effPrice(heroPlan)) /
                      Math.max(1, planDays(heroPlan)),
                    siteCur
                  ),
                })}
              </span>
              <ul>
                {benefits.map((b) => (
                  <li key={b}>
                    <CheckIcon className="mplan__check" />
                    {b}
                  </li>
                ))}
              </ul>
            </button>
          )}
          {rowPlans.length > 0 && (
            <div className="mplans__row">
              {rowPlans.map((plan, i) => {
                const save = savePct(plan);
                const on = selectedVipId === plan._id;
                const span = i === 0 && rowPlans.length === 3;
                return (
                  <button
                    key={plan._id}
                    type="button"
                    className={`mplan${on ? ' is-on' : ''}${span ? ' mplan--span' : ''}`}
                    onClick={() => pickVip(plan._id)}
                    aria-pressed={on}
                  >
                    <span className="mplan__radio" />
                    <span className="mplan__name">{planName(plan, t)}</span>
                    <span className="mplan__price">
                      {fmtPlan(plan, siteCur)}
                      <small>{planSub(plan, t)}</small>
                      {save > 0 && (
                        <span className="mplan__save">{t('vip.savePct', { n: save })}</span>
                      )}
                    </span>
                    {(Number(plan.bonusCoin) || 0) > 0 ? (
                      <span className="mplan__coins">
                        <CoinIcon />
                        {t('vip.coinsGift', { n: Number(plan.bonusCoin) || 0 })}
                      </span>
                    ) : (
                      <span className="mplan__coins">
                        <CoinIcon />
                        {t('vip.coinsIncluded')}
                      </span>
                    )}
                    <span className="mplan__day">
                      {t('vip.perDay', {
                        price: fmtPlanValue(
                          plan,
                          (effMinor(plan) ?? effPrice(plan)) /
                            Math.max(1, planDays(plan)),
                          siteCur
                        ),
                      })}
                    </span>
                    {String(plan.validityType).toLowerCase().startsWith('year') && (
                      <span className="mplan__gift">
                        <GiftIcon />
                        {t('vip.giftMonths')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {selectedVip && (
        <section className="mbpay card">
          <p className="card__t">{t('vip.yourOrder')}</p>
          <div className="orderline">
            <span>
              {planName(selectedVip, t)} · {t('vip.memberAccess')}
            </span>
            <b>{fmtPlanValue(selectedVip, vipPrice, siteCur)}</b>
          </div>
          {(Number(selectedVip.bonusCoin) || 0) > 0 && (
            <div className="orderline">
              <span>{t('vip.orderBonus')}</span>
              <b>+{Number(selectedVip.bonusCoin) || 0}</b>
            </div>
          )}
          <hr className="v-hr" />
          <div className="orderline">
            <span>{t('vip.payToday')}</span>
            <b className="orderline__total">{fmtPlanValue(selectedVip, vipPrice, siteCur)}</b>
          </div>
          <p className="v-note paynote">
            {t('vip.renewNote', { price: fmtPlanValue(selectedVip, vipPrice, siteCur) })}
          </p>
          {!showVipStripe && (
            <button
              type="button"
              className="paybtn"
              onClick={() => {
                if (!selectedVip) return;
                if (!requireUser()) return;
                if (canCheckout) {
                  setShowVipStripe(true);
                  setShowCoinStripe(false);
                }
              }}
              disabled={!canCheckout && isAuth}
            >
              {t('vip.agreePay', { price: fmtPlanValue(selectedVip, vipPrice, siteCur) })}
            </button>
          )}
          {showVipStripe && canCheckout && (
            <div className="mbpay__stripe">
              <form
                onSubmit={submitVip}
                className="bg-surface-elevated rounded-2xl border border-white/10 p-6"
              >
                <h3 className="font-semibold mb-1">
                  {selectedVip.validity} {selectedVip.validityType} VIP —{' '}
                  {fmtPlanValue(selectedVip, vipPrice, siteCur)}
                </h3>
                {selectedVip.tags && (
                  <p className="text-sm text-white/50 mb-4">{selectedVip.tags}</p>
                )}
                <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                  <StripeCard stripeKey={stripeKey} onReady={setCardElement} />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-demo w-full py-3 disabled:opacity-60"
                >
                  {submitting ? t('common.loading') : t('vip.subscribe')}
                </button>
              </form>
            </div>
          )}
          {!canCheckout && (
            <p className="mpage__warn">
              {paymentsEnabled ? t('common.stripeNotConfigured') : t('common.paymentDisabled')}
            </p>
          )}
          <PaymentChannels providers={paymentProviders} t={t} />
          <p className="v-note paynote paynote--stmt">{t('vip.billingNote')}</p>
          <p className="v-note paynote paynote--after">
            {t('vip.agreeTerms')}{' '}
            <Link href="/cms">{t('settings.termsOfService')}</Link>
          </p>
          <details className="payrefund">
            <summary>{t('vip.faqRefundQ')}</summary>
            <p>{t('vip.faqRefundA')}</p>
          </details>
          <SupportContact />
        </section>
      )}

      {coinPlans.length > 0 && (
        <>
          <h2 className="mbsect">
            {t('vip.orBuyCoins')}
            <span className="mbsect__sub">{t('vip.orBuyCoinsSub')}</span>
          </h2>
          <div className="mpacks">
            <div className="pkgrid">
              {bestCoin && (
                <button
                  type="button"
                  className={`pk pk--best${selectedCoinId === bestCoin._id ? ' is-on' : ''}`}
                  onClick={() => pickCoin(bestCoin._id)}
                  aria-pressed={selectedCoinId === bestCoin._id}
                >
                  {bestCoin.bonusCoin > 0 && (
                    <span className="pk__flag">
                      <BoltIcon className="w-3 h-3" />
                      {t('vip.extraCoins', { n: bestCoin.bonusCoin })}
                    </span>
                  )}
                  <span className="mplan__radio" />
                  <span className="pk__main">
                    <span className="pk__coins">
                      <CoinIcon large />
                      {(bestCoin.coin || 0) + (bestCoin.bonusCoin || 0)}
                      {bestCoin.bonusCoin > 0 && (
                        <span className="pk__bonus">
                          {t('vip.bonusTag', { n: bestCoin.bonusCoin })}
                        </span>
                      )}
                    </span>
                    <span className="pk__per">
                      {t('vip.approxEps', {
                        n: Math.max(
                          1,
                          Math.floor(((bestCoin.coin || 0) + (bestCoin.bonusCoin || 0)) / 5)
                        ),
                      })}
                    </span>
                  </span>
                  <span className="pk__price">{fmtPlan(bestCoin, siteCur)}</span>
                </button>
              )}
              {coinPlans.length > 1 && (
                <div className="pkrow">
                  {coinPlans
                    .filter((p) => p._id !== bestCoin?._id)
                    .map((plan, i) => {
                      const total = (plan.coin || 0) + (plan.bonusCoin || 0);
                      const on = selectedCoinId === plan._id;
                      const hot = i === 0;
                      return (
                        <button
                          key={plan._id}
                          type="button"
                          className={`pk${on ? ' is-on' : ''}${hot ? ' pk--hot' : ''}`}
                          onClick={() => pickCoin(plan._id)}
                          aria-pressed={on}
                        >
                          {hot && <span className="pk__flag pk__flag--hot">{t('vip.hot')}</span>}
                          <span className="pk__coins">
                            <CoinIcon />
                            {total}
                          </span>
                          {plan.bonusCoin > 0 ? (
                            <span className="pk__bonus">
                              {t('vip.bonusTag', { n: plan.bonusCoin })}
                            </span>
                          ) : (
                            <span className="pk__bonus pk__bonus--none" />
                          )}
                          <span className="pk__per">
                            {t('vip.approxEps', { n: Math.max(1, Math.floor(total / 5)) })}
                          </span>
                          <span className="pk__price">{fmtPlan(plan, siteCur)}</span>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>
            {!showCoinStripe && (
              <button
                type="button"
                className="paybtn"
                onClick={() => {
                  if (!selectedCoin) return;
                if (!requireUser()) return;
                if (canCheckout) {
                  setShowCoinStripe(true);
                  setShowVipStripe(false);
                }
              }}
              disabled={!canCheckout && isAuth}
              >
                {t('vip.agreePayCoins', {
                  price: fmtPlanValue(selectedCoin, coinPrice, siteCur),
                  n: coinTotal,
                })}
              </button>
            )}
            {showCoinStripe && canCheckout && selectedCoin && (
              <div className="mbpay__stripe">
                <form
                  onSubmit={submitCoin}
                  className="bg-surface-elevated rounded-2xl border border-white/10 p-6"
                >
                  <h3 className="font-semibold mb-4">
                    Pay {fmtPlanValue(selectedCoin, coinPrice, siteCur)} for{' '}
                    {selectedCoin.coin} coins
                  </h3>
                  <div className="bg-black/40 rounded-lg p-3 mb-4 border border-white/10">
                    <StripeCard stripeKey={stripeKey} onReady={setCardElement} />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="btn-primary w-full disabled:opacity-60"
                  >
                    {submitting
                      ? t('wallet.processing')
                      : `${t('wallet.pay')} ${fmtPlanValue(selectedCoin, coinPrice, siteCur)}`}
                  </button>
                </form>
              </div>
            )}
            <p className="v-note paynote paynote--stmt">{t('vip.billingNote')}</p>
            <p className="v-note paynote paynote--after">
              {t('vip.agreeTerms')}{' '}
              <Link href="/cms">{t('settings.termsOfService')}</Link>
            </p>
          </div>
        </>
      )}

      <h2 className="mbsect">{t('vip.whatTitle')}</h2>
      <div className="whatgrid">
        {whatItems.map((item) => (
          <div className="what" key={item.title}>
            <span className="what__i">{item.icon}</span>
            <div>
              <p className="what__t">{item.title}</p>
              <p className="what__s">{item.sub}</p>
            </div>
            <span className="what__amt">
              <CoinIcon />
              {item.amt}
            </span>
          </div>
        ))}
      </div>

      <h2 className="mbsect">{t('vip.faqTitle')}</h2>
      <div className="faq">
        <details open>
          <summary>
            {t('vip.faqRefundQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqRefundA')}</p>
        </details>
        <details>
          <summary>
            {t('vip.faqBillQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqBillA')}</p>
        </details>
        <details>
          <summary>
            {t('vip.faqCancelQ')}
            <ChevronDownIcon />
          </summary>
          <p>{t('vip.faqCancelA')}</p>
        </details>
        <SupportContact />
      </div>
    </div>
  );
}
