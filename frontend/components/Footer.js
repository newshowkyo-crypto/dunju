import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { fetchContentPages, LEGAL_LINKS } from '../lib/api';
import { contentHref, slugify } from '../lib/cms';
import ConsentSettings from './ConsentSettings';

// 复刻原版模块 H（Footer）：
// - 桌面端两栏（关于 / 支持），移动端手风琴折叠
// - 关于：服务条款 / 隐私政策（可被后台设置覆盖为外链）、粉丝社区、下载
// - 支持：来自 CMS 内容页列表（过滤掉条款/隐私），无数据时回退 反馈 / 媒体合作

// 原版 z(e, t)：优先用传入链接，否则回退默认；返回 { href, external }
function resolveLink(explicit, fallback) {
  const href = explicit?.startsWith('http') ? explicit : fallback;
  return { href, external: String(href).startsWith('http') };
}

// 原版 B：折叠箭头
function Chevron({ open }) {
  return (
    <svg
      className={`w-4 h-4 transition-transform duration-200 md:hidden ${open ? 'rotate-180' : ''}`}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7"></path>
    </svg>
  );
}

// 过滤条款 / 隐私页面（原版按 name 归一化后排除）
const LEGAL_PAGE_NAMES = ['terms_of_service', 'privacy_policy', 'terms-of-service', 'privacy-policy'];

// 原版 Q：Telegram 圆形标记（brandico 用 --m 变量做 mask）
function TelegramMark() {
  return (
    <i
      className="brandico"
      style={{ '--m': "url('/assets/brand/telegram.svg')" }}
      aria-hidden="true"
    />
  );
}

// 原版 X：WhatsApp 圆形标记
function WhatsAppMark() {
  return (
    <svg className="tgpill__ico" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
    </svg>
  );
}

// 原版 ee：联系胶囊（Telegram / WhatsApp）
function ContactPill({ href, title, subtitle, wa }) {
  return (
    <a
      className={'tgpill' + (wa ? ' tgpill--wa' : '')}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className="tgpill__mark">{wa ? <WhatsAppMark /> : <TelegramMark />}</span>
      <span>
        <b>{title}</b>
        <small>{subtitle}</small>
      </span>
    </a>
  );
}

// 原版 J：移动端页脚（仅首页与 /account/profile 渲染）
// 线上原版实测（2026-11-14 复核）：链接组 = CMS 内容页（label 取 title、href 走
// /cms?s=<name>）+ /mobile + 条款/隐私；联系胶囊与 18+ 文案、版权行全部读设置，
// 不读 env 常量、也不走 i18n（i18n 的 footer.disclaimer/copyright 在新版里已弃用）。
function MobileFooter() {
  const { t, settings } = useApp();
  const { pathname } = useRouter();
  const [pages, setPages] = useState([]);
  const [consentOpen, setConsentOpen] = useState(false);
  const show = pathname === '/' || pathname === '/account/profile';

  useEffect(() => {
    if (!show) return undefined;
    let alive = true;
    fetchContentPages()
      .then((res) => {
        if (alive) setPages(res?.data || []);
      })
      .catch(() => {
        if (alive) setPages([]);
      });
    return () => {
      alive = false;
    };
  }, [show]);

  if (!show) return null;

  const terms = resolveLink(settings?.termsOfUsePolicyLink, LEGAL_LINKS.terms);
  const privacy = resolveLink(settings?.privacyPolicyLink, LEGAL_LINKS.privacy);
  const disclaimer = String(settings?.footerDisclaimer || '').trim();
  const copyright = String(settings?.footerCopyright || '').trim();

  // 原版 v：三组联系胶囊，href 为空即过滤掉
  const pills = [
    {
      key: 'tg-channel',
      href: String(settings?.tgChannelUrl || '').trim(),
      title: String(settings?.tgChannelTitle || '').trim(),
      subtitle: String(settings?.tgChannelSubtitle || '').trim(),
      wa: false,
    },
    {
      key: 'tg-support',
      href: String(settings?.tgSupportUrl || '').trim(),
      title: String(settings?.tgSupportTitle || '').trim(),
      subtitle: String(settings?.tgSupportSubtitle || '').trim(),
      wa: false,
    },
    {
      key: 'wa-support',
      href: String(settings?.waSupportUrl || '').trim(),
      title: String(settings?.waSupportTitle || '').trim(),
      subtitle: String(settings?.waSupportSubtitle || '').trim(),
      wa: true,
    },
  ].filter((p) => p.href);

  // 原版 b：CMS 页在前，/mobile 与条款/隐私在后
  const links = [
    ...pages.map((p) => ({
      key: p._id,
      href: `/cms?s=${slugify(p.name)}`,
      label: p.title || p.name,
      external: false,
    })),
    { key: 'install', href: '/mobile', label: t('footer.installApp'), external: false },
    { key: 'terms', href: terms.href, label: t('footer.termsOfService'), external: terms.external },
    { key: 'privacy', href: privacy.href, label: t('footer.privacyPolicy'), external: privacy.external },
  ];

  return (
    <footer className="app-footer lg:hidden">
      {pills.length > 0 ? (
        <div className="app-footer__tg">
          {pills.map((p) => (
            <ContactPill key={p.key} href={p.href} title={p.title} subtitle={p.subtitle} wa={p.wa} />
          ))}
        </div>
      ) : null}
      <nav className="app-footer__links" aria-label={t('footer.support')}>
        {links.map((l) =>
          l.external ? (
            <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer">
              {l.label}
            </a>
          ) : (
            <Link key={l.key} href={l.href}>
              {l.label}
            </Link>
          )
        )}
      </nav>
      <button
        type="button"
        onClick={() => setConsentOpen(true)}
        className="mt-4 text-[#c4c4c0] hover:text-[#ff3d5d] text-sm underline underline-offset-2"
      >
        {t('footer.privacyPreferences')}
      </button>
      {disclaimer ? <p>{disclaimer}</p> : null}
      {copyright ? <p>{copyright}</p> : null}
      <ConsentSettings open={consentOpen} onClose={() => setConsentOpen(false)} />
    </footer>
  );
}

function isLegalPage(name) {
  const n = String(name || '').toLowerCase().replace(/-/g, '_');
  return LEGAL_PAGE_NAMES.includes(n);
}

// 原版 en：桌面端页脚（移动端隐藏）
function DesktopFooter() {
  const { t, settings } = useApp();
  const { push } = useRouter();
  const [pages, setPages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(null); // 原版单个 open 状态：'about' | 'support' | null
  const [consentOpen, setConsentOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchContentPages()
      .then((res) => {
        if (alive) setPages(res?.data || []);
      })
      .catch(() => {
        if (alive) setPages([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const supportPages = pages.filter((p) => !isLegalPage(p.name));

  const terms = resolveLink(settings?.termsOfUsePolicyLink, LEGAL_LINKS.terms);
  const privacy = resolveLink(settings?.privacyPolicyLink, LEGAL_LINKS.privacy);

  const toggle = (key) => setOpen((cur) => (cur === key ? null : key));

  return (
    <footer className="bg-[#0f0f0f] relative z-[2] bottom-0 pb-[4.27vw] pt-[4.27vw] hidden lg:block">
      <div className="flex flex-col md:flex-row md:justify-start justify-center gap-5 md:gap-10 md:pl-16">
        {/* 关于 */}
        <div>
          <button
            type="button"
            onClick={() => toggle('about')}
            aria-controls="footer-about"
            aria-expanded={open === 'about'}
            className="w-full md:cursor-default flex items-center justify-between md:justify-start pb-2 gap-2 md:gap-0 md:border-none border-b border-[#2f3542] px-5 md:px-0"
          >
            <h2 className="text-xl md:mb-4 text-white">{t('footer.about')}</h2>
            <Chevron open={open === 'about'} />
          </button>
          <ul
            id="footer-about"
            className={`space-y-2 md:block md:space-y-2 mt-2 md:mt-0 pl-10 md:pl-0 ${
              open === 'about' ? 'block' : 'hidden md:block'
            }`}
          >
            {loading ? (
              <li className="text-[#c4c4c0]">{t('common.loading')}</li>
            ) : (
              <>
                <li>
                  <Link
                    href={terms.href}
                    target={terms.external ? '_blank' : undefined}
                    rel={terms.external ? 'noopener noreferrer' : undefined}
                    className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors"
                  >
                    {t('footer.termsOfService')}
                  </Link>
                </li>
                <li>
                  <Link
                    href={privacy.href}
                    target={privacy.external ? '_blank' : undefined}
                    rel={privacy.external ? 'noopener noreferrer' : undefined}
                    className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors"
                  >
                    {t('footer.privacyPolicy')}
                  </Link>
                </li>
                <li>
                  <Link href="/fandom" className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors">
                    {t('account.fandom')}
                  </Link>
                </li>
                <li>
                  <Link href="/mobile" className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors">
                    {t('navigation.download')}
                  </Link>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setConsentOpen(true)}
                    className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors text-left"
                  >
                    {t('footer.privacyPreferences')}
                  </button>
                </li>
              </>
            )}
          </ul>
        </div>

        {/* 支持 */}
        <div>
          <button
            type="button"
            onClick={() => toggle('support')}
            aria-controls="footer-support"
            aria-expanded={open === 'support'}
            className="w-full md:cursor-default flex items-center justify-between md:justify-start gap-2 md:gap-0 md:border-none border-b border-[#2f3542] px-5 md:px-0"
          >
            <h2 className="text-xl md:mb-4 text-white">{t('footer.support')}</h2>
            <Chevron open={open === 'support'} />
          </button>
          <ul
            id="footer-support"
            className={`space-y-2 md:block md:space-y-2 mt-2 md:mt-0 pl-10 md:pl-0 ${
              open === 'support' ? 'block' : 'hidden md:block'
            }`}
          >
            {loading ? (
              <li className="text-[#c4c4c0]">{t('common.loading')}</li>
            ) : supportPages.length > 0 ? (
              supportPages.map((p) => (
                <li key={p._id}>
                  <button
                    type="button"
                    onClick={() => push(contentHref(p))}
                    className="hover:text-[#ff3d5d] text-[#c4c4c0] transition-colors text-left"
                  >
                    {p.title}
                  </button>
                </li>
              ))
            ) : (
              <>
                <li>
                  <Link href="/content/feedback" className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors">
                    {t('footer.feedback')}
                  </Link>
                </li>
                <li>
                  <Link href="/content/contact-us" className="text-[#c4c4c0] hover:text-[#ff3d5d] transition-colors">
                    {t('footer.mediaRelations')}
                  </Link>
                </li>
              </>
            )}
          </ul>
        </div>
      </div>
      <ConsentSettings open={consentOpen} onClose={() => setConsentOpen(false)} />
    </footer>
  );
}

// 原版 en 的默认导出：Fragment[移动端页脚(条件渲染), 桌面端页脚]
export default function Footer() {
  const router = useRouter();

  // 原版 g="/"===pathname||"/account/profile"===pathname（MobileFooter 内部再判一次）
  const showMobileFooter = router.pathname === '/' || router.pathname === '/account/profile';

  return (
    <>
      {showMobileFooter && <MobileFooter />}
      <DesktopFooter />
    </>
  );
}
