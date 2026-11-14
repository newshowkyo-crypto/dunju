import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import {
  assetUrl,
  episodeHref,
  fetchLatestContentPage,
  fetchTrendingPage,
  toggleMyList,
} from '../lib/api';
import MovieCard from '../components/MovieCard';

/* ===== 图标：逐字对齐原版 /new 采集到的 SVG ===== */

function SearchIcon() {
  return (
    <svg
      className="newhot__ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="8"></circle>
      <path d="m21 21-4.3-4.3" strokeLinecap="round"></path>
    </svg>
  );
}

function BellIcon({ className = 'newhot__ico newhot__ico--sm' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path>
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path>
    </svg>
  );
}

function FlameIcon() {
  return (
    <svg
      className="newhot__ico newhot__ico--sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"></path>
    </svg>
  );
}

function BoltIcon() {
  return (
    <svg
      className="newhot__ico newhot__ico--sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"></path>
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      className="newhot__ico newhot__ico--lg newhot__ico--fill"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <polygon points="6 3 20 12 6 21 6 3"></polygon>
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      className="newhot__ico newhot__ico--lg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d="M5 12h14" strokeLinecap="round"></path>
      <path d="M12 5v14" strokeLinecap="round"></path>
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg
      className="newhot__ico newhot__ico--lg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <circle cx="18" cy="5" r="3"></circle>
      <circle cx="6" cy="12" r="3"></circle>
      <circle cx="18" cy="19" r="3"></circle>
      <line x1="8.59" x2="15.42" y1="13.51" y2="17.49"></line>
      <line x1="15.41" x2="8.59" y1="6.51" y2="10.49"></line>
    </svg>
  );
}

const TABS = [
  { key: 'upcoming', labelKey: 'newHot.comingSoon', Icon: BellIcon },
  { key: 'week', labelKey: 'newHot.weekUpdates', Icon: FlameIcon },
  { key: 'rank', labelKey: 'newHot.weekRanking', Icon: BoltIcon },
];

export default function NewPage() {
  const { t, user, showToast } = useApp();
  const router = useRouter();
  const [tab, setTab] = useState('week');
  const [week, setWeek] = useState([]);
  const [rank, setRank] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listed, setListed] = useState({});

  useEffect(() => {
    let alive = true;
    const uid = user?._id || '';
    Promise.all([fetchLatestContentPage(1, uid, 50), fetchTrendingPage(1, 10)])
      .then(([latest, trending]) => {
        if (!alive) return;
        setWeek((latest && latest.rows) || []);
        setRank((trending && trending.rows) || []);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [user?._id]);

  // [推测] 原版「即将上线」为空态；复刻版按 releaseDate 是否晚于当前时间筛选，
  // 与种子数据（均为已上线影片）一致时同样呈现空态。
  const upcoming = useMemo(() => {
    const now = Date.now();
    return week.filter(
      (m) => m && m.releaseDate && new Date(m.releaseDate).getTime() > now
    );
  }, [week]);

  const items = tab === 'rank' ? rank : tab === 'upcoming' ? upcoming : week;

  const goPlay = (m) => {
    if (!m || !m._id) return;
    router.push(episodeHref(m, 1));
  };

  const onToggleList = async (m) => {
    if (!user) {
      showToast(t('movieDetails.pleaseLoginToAddToList'), 'error');
      return;
    }
    const was = !!listed[m._id];
    const res = await toggleMyList(m._id, user?._id);
    if (res && res.status) {
      setListed((prev) => ({ ...prev, [m._id]: !was }));
      showToast(was ? t('movieDetails.remove') : t('movieDetails.add'), 'success');
    } else {
      showToast((res && res.message) || t('common.tryAgain'), 'error');
    }
  };

  const onShare = () => router.push('/share');

  const renderItem = (m, i) => {
    // 线上原版 /new 的still 用的是 filmPoster（thumbnail），不是 filmBanner
    const poster = assetUrl(m.thumbnail || m.banner || '');
    const categoryName = m?.category?.name || m?.categoryName || '';
    return (
      <article className="newitem" key={m._id || i}>
        <div className="newitem__date">
          {tab === 'rank' ? <span className="rank">{i + 1}</span> : <FlameIcon />}
        </div>
        <div className="newitem__main">
          <button
            type="button"
            className="newitem__still"
            aria-label={m.name}
            onClick={() => goPlay(m)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={poster} alt="" loading="lazy" decoding="async" />
            <span className="newitem__shade" aria-hidden="true" />
            {tab === 'week' && (
              <span className="newitem__top">
                <span className="newitem__badge">{t('home.updatedBadge')}</span>
              </span>
            )}
          </button>
          <div className="newitem__row">
            <h3 className="newitem__tt">{m.name}</h3>
            <div className="newitem__acts">
              <button
                type="button"
                aria-label={t('movieDetails.play')}
                onClick={() => goPlay(m)}
              >
                <PlayIcon />
                <span className="newitem__act-label">{t('movieDetails.play')}</span>
              </button>
              <button
                type="button"
                aria-label={t('newPage.actList')}
                className={listed[m._id] ? 'is-on' : ''}
                onClick={() => onToggleList(m)}
              >
                <PlusIcon />
              </button>
              <button type="button" aria-label={t('newPage.actShare')} onClick={onShare}>
                <ShareIcon />
              </button>
            </div>
          </div>
          {m.description ? <p>{m.description}</p> : null}
          {tab === 'rank' && categoryName ? (
            <div className="newitem__tags">
              <span>{categoryName}</span>
            </div>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div className="min-h-screen">
      {/* 移动端：逐字对齐原版 newhot 结构（原版无站头/页脚，底部导航保留） */}
      <div className="newhot lg:hidden">
        <header className="mbar">
          <span className="mbar__t">{t('nav.newHot')}</span>
          <Link href="/search" className="newhot__search" aria-label={t('nav.search')}>
            <SearchIcon />
          </Link>
        </header>

        <div className="mpage newhot__page">
          <div className="newtabs" role="tablist" aria-label={t('nav.newHot')}>
            {TABS.map(({ key, labelKey, Icon }) => (
              <button
                type="button"
                key={key}
                role="tab"
                aria-selected={tab === key}
                className={`v-chip${tab === key ? ' v-chip--on' : ''}`}
                onClick={() => setTab(key)}
              >
                <Icon />
                {t(labelKey)}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="newhot__loading">…</div>
          ) : items.length === 0 ? (
            <div className="emptybox">
              <BellIcon className="newhot__ico newhot__ico--xl" />
              <p>{t('newHot.soonEmpty')}</p>
              <Link href="/genres?s=All-movies" className="newhot__cta">
                {t('newHot.browseAll')}
              </Link>
            </div>
          ) : (
            <div className="newlist">{items.map(renderItem)}</div>
          )}
        </div>
      </div>

      {/* 桌面端：[推测] 原版桌面区块未采集，按 newhot 数据 + 站点通用卡片网格外推 */}
      <main className="site-main hidden lg:block py-[72px] pb-10">
        <div className="sliders-container space-y-8 pt-[36px]">
          <div className="movies-grid-section">
            <h2 className="text-xl md:text-2xl font-bold text-white mb-6 px-[4vw] hidden md:block">
              {t('nav.newHot')}
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-5 px-[4vw]">
              {week.map((m) => (
                <MovieCard key={m._id} movie={m} variant="grid" />
              ))}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
