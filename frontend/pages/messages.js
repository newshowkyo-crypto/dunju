import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { fetchInboxMessages } from '../lib/api';

// 复刻原版 /messages（模块 8571 站内通知收件箱）
// 依据：2026-11-14 线上 dump 的 main.innerHTML（DOM 结构 1:1）
//   <div class="h-[100dvh] ... flex flex-col overflow-hidden ...">
//     <header class="md:hidden ...">返回 + 消息</header>
//     <div class="flex-1 min-h-0 ... overflow-y-auto ...">
//       <div class="hidden md:block mb-6">大标题 + 副标题</div>
//       <ul class="space-y-3 md:space-y-4"><li><article>图标 + 标题 + 时间 + 描述</article></li></ul>
// 数据：GET /api/client/notification/getInboxMessages?start=1&limit=50&lastReadAt=<key>
// 未读键：localStorage.lume_inbox_last_read_at（线上实测 2026-11-15：原版 /messages 会带上该键，
// 并在加载后把它写成最新一条通知的 createdAt；再次进入时所有消息都算已读，站头角标同时归零）

// 时间显示：与原版一致，用 Intl.DateTimeFormat 按当前语言本地化
// 线上实测（2026-11-14）：zh/zht/ja => "2026/11/14 01:25"；en => "11/14/2026, 01:25 AM"；
// vi => "01:25 14/11/2026"；de/ru => "14.11.2026, 01:25"；id => "14/11/2026, 01.25"；
// ko => "2026. 11. 14. 오전 01:25"；ar => "14/11/2026، 01:25 ص"。
// hour12 不显式指定，交由 locale 默认（en/ko/ar 为 12 小时制）。
function formatTime(value, lang) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(lang, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch (e) {
    return '';
  }
}

function MessageItem({ item, lang, t }) {
  const unread = !!item.isUnread;
  const body = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const node = body.current;
    if (expanded) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [expanded, item.description]);
  return (
    <li>
      <article
        className={
          'relative rounded-2xl border p-4 md:p-5 transition duration-200 ease-out motion-safe:hover:-translate-y-0.5 ' +
          (unread
            ? 'border-[#ff3f60]/35 bg-[#ff3f60]/[0.06] hover:border-white/20 hover:bg-white/[0.06]'
            : 'border-white/10 bg-white/[0.03] md:bg-white/[0.04] hover:border-white/20 hover:bg-white/[0.06]')
        }
      >
        {unread && (
          <span
            className="absolute start-0 top-4 bottom-4 w-1 rounded-e-full bg-[#ff3f60]"
            aria-hidden="true"
          />
        )}
        <div className="flex gap-3 md:gap-4">
          <div className="w-12 h-12 md:w-16 md:h-16 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={item.image || '/assets/images/message.svg'}
              alt=""
              className={item.image ? 'w-6 h-6 object-cover' : 'w-6 h-6 opacity-60'}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-1">
              <div className="min-w-0 flex items-center gap-2">
                {unread && (
                  <span
                    className="shrink-0 w-2 h-2 rounded-full bg-[#ff3f60]"
                    aria-label={t('messages.unread')}
                  />
                )}
                <h2 className="font-semibold text-[15px] md:text-base leading-snug break-words min-w-0">
                  {item.title}
                </h2>
              </div>
              <time
                dateTime={item.createdAt}
                className="text-[11px] md:text-xs text-[#a3a3a3] whitespace-nowrap pt-0.5"
              >
                {formatTime(item.createdAt, lang)}
              </time>
            </div>
            <p ref={body} className={'mt-2 text-sm text-[#c4c4c4] leading-relaxed whitespace-pre-wrap break-words ' +
              (expanded ? '' : 'line-clamp-3 md:line-clamp-4')}>
              {item.description}
            </p>
            {long && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
              className="min-h-11 text-sm font-medium text-[#ff829a]">
              {t(expanded ? 'messages.collapse' : 'messages.expand')}
            </button>}
          </div>
        </div>
      </article>
    </li>
  );
}

function EmptyState({ t }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-16 gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/assets/images/message.svg" alt="" className="w-16 h-16 rounded-2xl p-4 bg-white/10" />
      <p className="text-base font-semibold text-white">{t('messages.empty')}</p>
      <p className="text-sm text-[#a3a3a3]">{t('messages.emptyDesc')}</p>
      <Link className="guest-action" href="/">{t('common.backHome')}</Link>
    </div>
  );
}

export default function Messages() {
  const { t, lang } = useApp();
  const router = useRouter();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setLoading(true);
    // 与原版一致：先读 lume_inbox_last_read_at 作为 lastReadAt 传给接口
    let lastReadAt = '';
    try {
      lastReadAt = localStorage.getItem('lume_inbox_last_read_at') || '';
    } catch (e) {
      lastReadAt = '';
    }
    fetchInboxMessages(lastReadAt)
      .then((res) => {
        if (!alive) return;
        if (res?.status && Array.isArray(res.data)) {
          setItems(res.data);
          // 与原版一致：加载后把键写成最新一条通知的 createdAt，并通知站头重取未读数
          let newest = 0;
          res.data.forEach((it) => {
            const ts = it?.createdAt ? new Date(it.createdAt).getTime() : 0;
            if (ts > newest) newest = ts;
          });
          if (newest) {
            try {
              localStorage.setItem('lume_inbox_last_read_at', new Date(newest).toISOString());
            } catch (e) {}
            try {
              window.dispatchEvent(new Event('lume-inbox-read'));
            } catch (e) {}
          }
        } else {
          setFailed(true);
        }
      })
      .catch(() => alive && setFailed(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [revision]);

  return (
    <div className="h-[100dvh] md:h-auto md:min-h-screen bg-[#0b0b0f] text-[#f5f5f5] flex flex-col overflow-hidden md:overflow-visible overscroll-none">
      <header className="md:hidden shrink-0 z-30 border-b border-white/10 bg-[#0b0b0f] pt-[max(20px,calc(env(safe-area-inset-top)+12px))]">
        <div className="h-14 px-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.history.state?.idx > 0 ? router.back() : router.replace('/')}
            aria-label={t('common.back')}
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-xl text-[#f5f5f5] hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ff3f60] transition duration-150 ease-out"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M15 18l-6-6 6-6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <h1 className="text-lg font-bold leading-none">{t('messages.title')}</h1>
        </div>
      </header>

      <div className="flex-1 min-h-0 w-full max-w-[860px] mx-auto px-4 pt-4 pb-[calc(88px+env(safe-area-inset-bottom))] overflow-y-auto overscroll-y-contain md:overflow-visible md:pt-24 md:pb-16 md:px-6">
        <div className="hidden md:block mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-white">{t('messages.title')}</h1>
          <p className="mt-2 text-sm text-[#a3a3a3]">{t('messages.subtitle')}</p>
        </div>

        <div className="md:rounded-3xl md:border md:border-white/10 md:bg-[#141418]/80 md:p-6 md:shadow-[0_20px_60px_rgba(0,0,0,0.35)]">
          {loading ? (
            <div role="status" className="py-16 text-center text-sm text-[#a3a3a3]">{t('common.loading')}</div>
          ) : failed ? (
            <div role="alert" className="py-16 text-center text-sm text-[#d0d0d0]">
              <p>{t('messages.loadFailed')}</p>
              <button type="button" className="guest-action" onClick={() => setRevision((n) => n + 1)}>{t('common.retry')}</button>
            </div>
          ) : items.length === 0 ? (
            <EmptyState t={t} />
          ) : (
            <ul className="space-y-3 md:space-y-4" aria-live="polite">
              {items.map((item) => (
                <MessageItem key={item._id} item={item} lang={lang} t={t} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
