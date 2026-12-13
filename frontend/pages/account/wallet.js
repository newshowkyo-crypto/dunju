import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import AccountLayout from '../../components/AccountLayout';
import StatCard from '../../components/StatCard';
import { useApp } from '../../lib/store';
import { useUI } from '../../lib/ui';
import {
  fetchProfile,
  fetchCoinplanHistoryOfUser,
  fetchCoinHistoryOfUser,
  fetchHistoryEpisodeUnlockHistory,
} from '../../lib/api';
// L24：历史成交币种展示（未知旧记录显式标注，不静默折算）
import { formatMoney } from '../../lib/money';
// L35：日期时间统一按当前语言/时区格式化
import { formatDateTime } from '../../lib/datetime';

// 复刻原版模块 9170（钱包页）
// 金币流水类型 → i18n key（与原版 chunk 中的映射一致）
const TYPE_LABEL = {
  1: 'dailyCheckIn',
  2: 'adReward',
  3: 'engagement',
  4: 'referral',
  5: 'loginReward',
  6: 'coinPurchase',
  7: 'unlockVideo',
  8: 'autoUnlock',
};

const fmtDateTime = (value, lang) => formatDateTime(value, { lang });

const TABS = [
  { key: 'transactions', labelKey: 'dashboard.transactionHistory' },
  { key: 'episodes', labelKey: 'dashboard.episodesUnlocked' },
  { key: 'rewards', labelKey: 'dashboard.rewardCoinsHistory' },
];

// 原版桌面表格（模块 9170 内的局部 Table 组件）
function WalletTable({ columns, data, t }) {
  const empty = !data || !data.length;
  return (
    <div className="w-full overflow-x-auto">
      <table className="w-full min-w-[640px]">
        <thead className="border-b border-white/10">
          <tr>
            {columns.map((c) => (
              <th key={c.key || c.header} className="text-center py-4 px-4 font-medium text-white text-sm">
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!empty &&
            data.map((row, i) => (
              <tr key={row._id || i} className="border-b border-white/5">
                {columns.map((c, j) => (
                  <td key={`${i}-${j}`} className="text-center py-4 px-4 text-white text-sm">
                    {c.render ? c.render(row) : row[c.key] ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
      {empty && (
        <div className="flex flex-col items-center justify-center h-[300px] text-gray-400">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/assets/images/nothing.webp" alt="" className="max-w-[200px]" />
          <h2 className="mt-2 font-normal">{t('myList.nothingYet')}</h2>
        </div>
      )}
    </div>
  );
}

// 原版移动端空状态
function MobileEmpty({ t }) {
  return (
    <div className="py-16 flex flex-col items-center text-gray-400">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/assets/images/nothing.webp" alt="" className="max-w-[180px]" />
      <p className="mt-2">{t('myList.nothingYet')}</p>
    </div>
  );
}

// 原版钱包流水表（桌面表格 + 移动卡片）
function TransactionTables({ initialTab = 'transactions' }) {
  const { t, user, lang } = useApp();
  const router = useRouter();
  const [tab, setTab] = useState(initialTab);
  const [transactions, setTransactions] = useState([]);
  const [episodes, setEpisodes] = useState([]);
  const [rewards, setRewards] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const q = router.query?.tab;
    if (q && TABS.some((x) => x.key === q)) setTab(q);
  }, [router.query?.tab]);

  useEffect(() => {
    const userId = user?._id;
    if (!userId) {
      setLoading(false);
      return;
    }
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [planRes, epRes, coinRes] = await Promise.all([
          fetchCoinplanHistoryOfUser(userId, 1, 100),
          fetchHistoryEpisodeUnlockHistory(userId, 1, 100),
          fetchCoinHistoryOfUser(userId, 1, 100),
        ]);
        if (!alive) return;
        setTransactions(planRes && planRes.status ? planRes.data || [] : []);
        setEpisodes(epRes && epRes.status ? epRes.data || epRes.history || [] : []);
        setRewards(coinRes && coinRes.status ? coinRes.data || [] : []);
      } catch (e) {
        if (!alive) return;
        setTransactions([]);
        setEpisodes([]);
        setRewards([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [user?._id]);

  const labelOf = (type) => {
    const key = TYPE_LABEL[type];
    return key ? t('history.' + key) : t('history.engagement');
  };

  // 原版列定义（模块 9170）
  const txColumns = [
    {
      header: t('dashboard.price'),
      key: 'price',
      render: (r) =>
        formatMoney({
          amount: r.price ?? 0,
          currencyCode: r.displayCurrency?.code || '',
          symbol: r.displayCurrency?.symbol || '',
        }) + (r.displayCurrency?.proven === false ? ` (${r.displayCurrency.code || 'UNKNOWN'})` : ''),
    },
    { header: t('dashboard.coins'), key: 'coin' },
    { header: t('dashboard.transactionId'), key: 'uniqueId' },
    { header: t('dashboard.paymentGateway'), key: 'paymentGateway', render: (r) => r.paymentGateway || '—' },
    { header: t('dashboard.date'), key: 'date', render: (r) => r.date || '—' },
  ];
  const epColumns = [
    { header: t('dashboard.movieName'), key: 'name', render: (r) => r.name || '—' },
    {
      header: t('dashboard.episodeNumber'),
      key: 'episodeNumber',
      render: (r) => r.episodeNumber ?? '—',
    },
    { header: t('dashboard.unlockTime'), key: 'date', render: (r) => r.date || '—' },
    { header: t('dashboard.uniqueId'), key: 'uniqueId', render: (r) => r.uniqueId || '—' },
    { header: t('dashboard.coins'), key: 'coin', render: (r) => Math.abs(r.coin ?? 0) || '—' },
  ];
  const rwColumns = [
    { header: t('dashboard.date'), key: 'date', render: (r) => fmtDateTime(r.date || r.createdAt, lang) },
    { header: t('account.transactionHistory'), key: 'type', render: (r) => labelOf(r.type) },
    {
      header: t('dashboard.coins'),
      key: 'coin',
      render: (r) => (
        <span className={r.coin >= 0 ? 'text-green-400' : 'text-red-400'}>
          {r.coin > 0 ? '+' : ''}
          {r.coin}
        </span>
      ),
    },
  ];

  const renderMobileCard = (row, i) => {
    if (tab === 'transactions') {
      return (
        <div key={row._id || i} className="rounded-xl bg-white/5 border border-white/10 p-4">
          <div className="flex justify-between">
            <span className="text-xs text-gray-400">{t('dashboard.coins')}</span>
            <span className="text-white font-semibold">{row.coin}</span>
          </div>
          <div className="flex justify-between mt-2">
            <span className="text-xs text-gray-400">{t('dashboard.price')}</span>
            <span className="text-sm text-white">
              {formatMoney({
                amount: row.price ?? 0,
                currencyCode: row.displayCurrency?.code || '',
                symbol: row.displayCurrency?.symbol || '',
              })}
            </span>
          </div>
          <div className="mt-2 text-xs text-gray-400 truncate">
            {t('profile.id')}: {row.uniqueId}
          </div>
        </div>
      );
    }
    if (tab === 'episodes') {
      return (
        <div key={row._id || i} className="rounded-xl bg-white/5 border border-white/10 p-4">
          <div className="text-white font-medium">{row.name || '—'}</div>
          <div className="text-xs text-gray-400 mt-1">
            {t('episode.label')} {row.episodeNumber}
          </div>
          <div className="flex justify-between text-xs mt-2 text-gray-400">
            <span>{t('dashboard.coins')}</span>
            <span>{Math.abs(row.coin ?? 0)}</span>
          </div>
        </div>
      );
    }
    return (
      <div key={row._id || i} className="rounded-xl bg-white/5 border border-white/10 p-4">
        <div className="flex justify-between items-start gap-3">
          <div>
            <p className="text-white font-medium text-sm">{labelOf(row.type)}</p>
            <p className="text-xs text-gray-400 mt-1">{fmtDateTime(row.date || row.createdAt, lang)}</p>
          </div>
          <span className={`font-bold shrink-0 ${row.coin >= 0 ? 'text-green-400' : 'text-red-400'}`}>
            {row.coin > 0 ? '+' : ''}
            {row.coin}
          </span>
        </div>
      </div>
    );
  };

  const tabButton = (key, label) => (
    <button
      type="button"
      key={key}
      onClick={() => setTab(key)}
      className={`relative px-3 pb-3 text-sm font-medium transition whitespace-nowrap ${
        tab === key ? 'text-[#e83a57]' : 'text-gray-300'
      }`}
    >
      {label}
      {tab === key && (
        <span className="absolute bottom-0 left-1/4 right-1/4 h-[4px] bg-[#e83a57] rounded-full" />
      )}
    </button>
  );

  return loading ? (
    <p className="text-white/50 py-8 text-center">{t('common.loading')}</p>
  ) : (
    <div className="relative z-0">
      <div className="flex items-center justify-center md:justify-start gap-2 md:gap-4 mb-4 pt-2 overflow-x-auto main-scrollbar">
        {tabButton('transactions', t('dashboard.transactionHistory'))}
        <span className="h-3 w-px bg-gray-600 shrink-0" />
        {tabButton('episodes', t('dashboard.episodesUnlocked'))}
        <span className="h-3 w-px bg-gray-600 shrink-0" />
        {tabButton('rewards', t('dashboard.rewardCoinsHistory'))}
      </div>

      <div className="hidden md:block">
        {tab === 'transactions' && <WalletTable columns={txColumns} data={transactions} t={t} />}
        {tab === 'episodes' && <WalletTable columns={epColumns} data={episodes} t={t} />}
        {tab === 'rewards' && <WalletTable columns={rwColumns} data={rewards} t={t} />}
      </div>

      <div className="block md:hidden space-y-3">
        {tab === 'transactions' &&
          (transactions.length ? transactions.map(renderMobileCard) : <MobileEmpty t={t} />)}
        {tab === 'episodes' &&
          (episodes.length ? episodes.map(renderMobileCard) : <MobileEmpty t={t} />)}
        {tab === 'rewards' && (rewards.length ? rewards.map(renderMobileCard) : <MobileEmpty t={t} />)}
      </div>
    </div>
  );
}

export default function WalletPage() {
  const { t, user, isAuth, setUser, mounted } = useApp();
  const { openLogin } = useUI();

  useEffect(() => {
    // 对齐原版：未登录时仅弹登录框、不重定向;页面主体保持空白（main.flex-1 无内容）
    if (!isAuth) {
      openLogin('/account/wallet');
      return;
    }
    if (user?._id) {
      fetchProfile(user._id).then((res) => {
        if (res && res.status && res.data) setUser(res.data);
      });
    }
  }, [isAuth, user?._id, openLogin, setUser]);

  if (!mounted || !isAuth) return null;

  return (
    <AccountLayout active="wallet">
      {/* 桌面 */}
      <div className="hidden lg:block w-full max-w-[1100px] mx-auto px-2 lg:px-6 pb-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-semibold text-white">{t('profile.myWallet')}</h1>
            <p className="text-sm text-gray-400 mt-1">{t('profile.manageCoins')}</p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-6 mb-8">
          <StatCard title={t('profile.totalCoins')} value={user?.coin ?? 0} />
          <StatCard title={t('profile.rewardCoins')} value={user?.rewardCoin ?? 0} />
          <StatCard title={t('profile.purchasedCoins')} value={user?.purchasedCoin ?? 0} />
        </div>

        <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
          <h2 className="text-lg font-semibold text-white mb-4">{t('profile.walletDetails')}</h2>
          <TransactionTables />
        </div>
      </div>

      {/* 移动 */}
      <div className="lg:hidden w-full px-4 pb-24 mt-24">
        <div className="mb-6">
          <h1 className="text-xl font-semibold text-white">{t('profile.myWallet')}</h1>
          <p className="text-sm text-gray-400 mt-1">{t('profile.manageCoins')}</p>
        </div>
        <div className="grid grid-cols-3 gap-3 mb-6">
          <StatCard title={t('profile.totalCoins')} value={user?.coin ?? 0} />
          <StatCard title={t('profile.rewardCoins')} value={user?.rewardCoin ?? 0} />
          <StatCard title={t('profile.purchasedCoins')} value={user?.purchasedCoin ?? 0} />
        </div>
        <TransactionTables />
      </div>
    </AccountLayout>
  );
}
