import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AccountLayout from '../../components/AccountLayout';
import useCheckout from '../../lib/useCheckout';
import { PaymentNotice } from '../../components/StripeCard';
import StatCard from '../../components/StatCard';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import {
  fetchCoinplanHistory,
  fetchCoinHistoryOfUser,
  fetchHistoryEpisodeUnlockHistory,
} from '../../lib/api';
// L24：历史成交币种展示（未知旧记录显式标注，不静默折算）
import { formatMoney } from '../../lib/money';
// L35：日期时间统一按当前语言/时区格式化
import { formatDateTime } from '../../lib/datetime';

// 对应 api/models/CoinHistory.js 的 COIN_TYPE，正负金额直接使用账本值。
const TYPE_LABEL = {
  1: 'dailyCheckIn',
  2: 'adReward',
  3: 'loginReward',
  4: 'referral',
  5: 'coinPurchase',
  6: 'unlockVideo',
  7: 'autoUnlock',
  8: 'videoView',
};

const fmtDateTime = (value, lang) => formatDateTime(value, { lang });

const TABS = [
  { key: 'transactions', load: fetchCoinplanHistory, labelKey: 'dashboard.transactionHistory' },
  { key: 'episodes', load: fetchHistoryEpisodeUnlockHistory, labelKey: 'dashboard.episodesUnlocked' },
  { key: 'rewards', load: fetchCoinHistoryOfUser, labelKey: 'dashboard.rewardCoinsHistory' },
];

function TransactionTables({ tab, userId }) {
  const { t, lang } = useApp();
  const [rows, setRows] = useState([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    tab.load(userId, page, 20).then((res) => {
      if (!active) return;
      if (!res?.status || !Array.isArray(res.data)) throw new Error();
      setRows((previous) => page === 1 ? res.data : [...previous, ...res.data]);
      setMore(res.hasMore === true);
    }).catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId, page, tab, retry]);

  const date = (row) => row.createdAt ? fmtDateTime(row.createdAt, lang) : row.date || '—';
  const coins = (row) => {
    if (tab.key === 'episodes') return -Math.abs(row.coin);
    // 交易记录分开保存基础金币和赠币，金币流水已经是实际入账总额。
    const amount = tab.key === 'transactions' && row.planType === 'coin'
      ? Number(row.coin) + Number(row.bonusCoin ?? 0)
      : row.coin;
    return amount > 0 ? '+' + amount : amount;
  };
  const money = (row, refund = false) => {
    if (!row.displayCurrency?.proven) {
      return [refund ? '' : row.price, t('wallet.unknownCurrency')].join(' ').trim();
    }
    return formatMoney({
      amount: refund ? row.refundedAmountMinor : row.amountMinor ?? row.price,
      currencyCode: row.displayCurrency.code,
      symbol: row.displayCurrency.symbol,
      amountIsMinor: refund || row.amountMinor != null,
    });
  };

  return <div aria-busy={loading} className="wallet-history">
    {rows.map((row) => <article key={row._id}>
      <header>
        <h3>{tab.key === 'transactions'
          ? (row.planType === 'vip' ? t('vip.pageTitle') : t('shopping.coinPackages'))
          : tab.key === 'episodes' ? (row.name || t('dashboard.episodesUnlocked'))
          : TYPE_LABEL[row.type] ? t('history.' + TYPE_LABEL[row.type]) : t('dashboard.rewardCoinsHistory')}</h3>
        <time>{date(row)}</time>
      </header>
      <dl>
        {tab.key === 'transactions' && <>
          <div><dt>{t('wallet.paid')}</dt><dd>{money(row)}</dd></div>
          {row.refundedAmountMinor > 0 && <div className="wallet-refund">
            <dt>{t(row.refundStatus === 'full' ? 'wallet.full' : 'wallet.partial')}</dt><dd>{money(row, true)}</dd>
          </div>}
          <div><dt>{t('dashboard.paymentGateway')}</dt><dd>{row.paymentGateway || '—'}</dd></div>
        </>}
        {tab.key === 'episodes' && <div><dt>{t('dashboard.episodeNumber')}</dt><dd>{row.episodeNumber ?? '—'}</dd></div>}
        {row.coin != null && <div><dt>{t('dashboard.coins')}</dt>
          <dd>{coins(row)}</dd>
        </div>}
      </dl>
      {row.uniqueId && <p>{t(tab.key === 'transactions' ? 'dashboard.transactionId' : 'dashboard.uniqueId')} <bdi>{row.uniqueId}</bdi></p>}
    </article>)}
    <div className="wallet-result">
      {loading ? <p role="status">{t('common.loading')}</p>
        : failed ? <div role="alert">{t('wallet.loadError')}
          <button className="guest-action" onClick={() => setRetry(retry + 1)}>{t('common.retry')}</button></div>
        : !rows.length ? <p role="status">{t('wallet.noHistory')}</p>
        : more && <button className="guest-action" onClick={() => setPage(page + 1)}>{t('wallet.loadMore')}</button>}
    </div>
  </div>;
}

export default function WalletPage() {
  const { t, user, isAuth, isAnonymous, mounted } = useApp();
  const { openLogin } = useUI();
  const router = useRouter();
  const checkout = useCheckout();
  const tab = TABS.find((item) => item.key === router.query.tab) || TABS[0];
  const guest = !isAuth || isAnonymous;

  useEffect(() => {
    if (mounted && router.isReady && guest) openLogin(router.asPath);
  }, [mounted, guest, openLogin, router.asPath, router.isReady]);

  if (!mounted || !router.isReady) return null;
  if (guest) return <div className="wallet-guest">
    <h1>{t('profile.myWallet')}</h1>
    <p>{t('wallet.signIn')}</p>
    <button className="guest-action" onClick={() => openLogin(router.asPath)}>{t('wallet.login')}</button>
    <Link href="/" className="guest-action">{t('common.backHome')}</Link>
  </div>;

  return (
    <AccountLayout active="wallet">
      <div className="wallet-page">
        <header>
          <h1>{t('profile.myWallet')}</h1>
          <Link className="guest-action" href="/shopping">{t('dashboard.topUp')}</Link>
        </header>
        <PaymentNotice checkout={checkout} showWalletLink={false} />
        <div className="wallet-stats">
          <StatCard title={t('profile.totalCoins')} value={user?.coins ?? user?.coin ?? 0} />
          <StatCard title={t('profile.rewardCoins')} value={user?.rewardCoin ?? 0} />
          <StatCard title={t('profile.purchasedCoins')} value={user?.purchasedCoin ?? 0} />
        </div>
        <nav aria-label={t('profile.walletDetails')}>
          {TABS.map(({ key, labelKey }) => <Link key={key} href={{ pathname: '/account/wallet', query: { tab: key } }}
            shallow scroll={false} aria-current={tab.key === key ? 'page' : undefined}>{t(labelKey)}</Link>)}
        </nav>
        <TransactionTables tab={tab} key={user._id + tab.key + (checkout.notice?.settledState || '')} userId={user._id} />
      </div>
    </AccountLayout>
  );
}
