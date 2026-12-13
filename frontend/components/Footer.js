import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { fetchContentPages, LEGAL_LINKS } from '../lib/api';
import { contentHref, isHelp, isArticle } from '../lib/cms';
import ConsentSettings from './ConsentSettings';
import { downloadLinks } from '../lib/download';
import { useMediaQuery } from '../lib/ui';
import { useSiteBrand } from '../lib/brand';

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

export default function Footer() {
  const { pathname } = useRouter();
  const { t, settings, locale } = useApp();
  const { name } = useSiteBrand(settings);
  const desktop = useMediaQuery('(min-width: 1024px)');
  const show = desktop || ['/', '/account', '/account/profile'].includes(pathname);
  const [pages, setPages] = useState([]);
  const [consentOpen, setConsentOpen] = useState(false);
  useEffect(() => {
    if (!show) return;
    let stale = false;
    setPages([]);
    fetchContentPages(locale).then((res) => {
      if (!stale && res.status && Array.isArray(res.data)) setPages(res.data);
    }).catch(() => {});
    return () => { stale = true; };
  }, [show, locale, pathname]);
  if (!show) return null;

  const links = [
    ['tgChannel', 'Telegram · ' + t('footer.channel')],
    ['tgSupport', 'Telegram · ' + t('footer.support')],
    ['waSupport', 'WhatsApp'],
  ];
  const policy = (value, fallback) => /^https?:\/\//i.test(value || '') ? value : fallback;
  const help = pages.filter(isHelp);
  return <footer className="site-end">
    <div>
      <section>
        <strong>{name || t('appName')}</strong>
        {links.map(([id, label]) => {
          const href = settings?.[id + 'Url'];
          return /^https:\/\//i.test(href || '') && <ContactPill key={id} title={settings[id + 'Title'] || label}
            href={href} subtitle={settings[id + 'Subtitle']} wa={id === 'waSupport'} />;
        })}
        {settings?.footerDisclaimer && <p>{settings.footerDisclaimer}</p>}
        {settings?.footerCopyright && <p>{settings.footerCopyright}</p>}
      </section>
      <nav aria-label={t('footer.about')}>
        <strong>{t('footer.about')}</strong>
        <a target="_blank" rel="noopener noreferrer" href={policy(settings?.termsOfUsePolicyLink, LEGAL_LINKS.terms)}>{t('footer.termsOfService')}</a>
        <a target="_blank" rel="noopener noreferrer" href={policy(settings?.privacyPolicyLink, LEGAL_LINKS.privacy)}>{t('footer.privacyPolicy')}</a>
        <button type="button" onClick={() => setConsentOpen(true)}>{t('footer.privacyPreferences')}</button>
      </nav>
      <nav aria-label={t('footer.support')}>
        <strong>{t('footer.support')}</strong>
        {help.slice(0, 4).map((item) => <Link key={item._id} href={contentHref(item)} prefetch={false}>{item.title}</Link>)}
        {help.length > 4 && <Link href="/cms">{t('content.help')}</Link>}
        <Link href="/account/settings">{t('account.settings')}</Link>
        {pages.some(isArticle) && <Link href="/fandom">{t('fandom.title')}</Link>}
        {downloadLinks(settings).available && <Link href="/mobile">{t('footer.installApp')}</Link>}
      </nav>
    </div>
    <ConsentSettings open={consentOpen} onClose={() => setConsentOpen(false)} />
  </footer>;
}
