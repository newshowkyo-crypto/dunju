import { useEffect, useState } from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { useSiteBrand } from '../lib/brand';
import { fetchContentPages } from '../lib/api';
import { contentHref, findPage, isArticle, isHelp, slugify } from '../lib/cms';
import { sanitizeCmsHtmlClient } from '../lib/cmsSanitize';
import { ChevronRightSmall } from './Icons';

export default function CmsPage({ slug, articles = false }) {
  const { t, locale, settings } = useApp();
  const { name } = useSiteBrand(settings);
  const { isReady } = useRouter();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const requested = Array.isArray(slug) ? slug[0] : slug;
  const key = slugify(requested);
  const path = key && articles ? 'fandom-' + key : key;
  const lookup = locale + '/' + path + '/' + revision;
  const label = t(articles ? 'fandom.title' : 'content.help');
  const back = articles ? '/fandom' : '/cms';
  useEffect(() => {
    if (!isReady) return;
    let stale = false;
    fetchContentPages(locale, path).then((res) => {
      if (!res?.status || !Array.isArray(res.data)) throw Error();
      if (!stale) setResult({ lookup, rows: res.data });
    }).catch(() => { if (!stale) setResult({ lookup, failed: true }); });
    return () => { stale = true; };
  }, [isReady, locale, path, lookup]);

  const loading = !isReady || result?.lookup !== lookup;
  const list = (result?.rows || []).filter(articles ? isArticle : isHelp);
  const page = !loading && path ? findPage(list, path) : null;
  const title = page?.localized?.title || page?.title || label;
  const html = sanitizeCmsHtmlClient(page?.localized?.description || page?.description || '');
  const date = page?.effectiveAt || (articles && page?.updatedAt);
  const dateLabel = date && Number.isFinite(Date.parse(date))
    ? new Date(date).toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'UTC' }) : '';
  const missing = requested ? !page : !list.length;
  return <div className="reader-page">
    <Head><title>{title + ' · ' + (name || t('appName'))}</title></Head>
    <nav>
      <Link href="/">{t('nav.home')}</Link>
      {requested && <><span aria-hidden="true">/</span><Link href={back}>{label}</Link></>}
    </nav>
    {loading ? <p role="status">{t('content.loading')}</p>
      : result.failed ? <div className="reader-notice">
        <h1 role="alert">{t('content.loadFailed')}</h1>
        <button className="viewer-primary" onClick={() => setRevision(revision + 1)}>{t('common.retry')}</button>
      </div>
      : missing ? <div className="reader-notice">
        <h1>{requested ? t(articles ? 'fandom.notFound' : 'content.notFound') : label}</h1>
        <p>{requested ? t('content.notFoundDesc') : t(articles ? 'fandom.empty' : 'content.noContent')}</p>
        <Link className="viewer-primary" href={requested ? back : '/'}>{requested ? label : t('content.goHome')}</Link>
      </div>
      : page ? <article>
        <h1 dir="auto">{title}</h1>
        {(dateLabel || page.policyVersion) && <p className="reader-meta">
          {[page.policyVersion, dateLabel].filter(Boolean).join(' · ')}
        </p>}
        <div className="content-html" dir="auto" dangerouslySetInnerHTML={{ __html: html }} />
        <Link href={back} className="viewer-secondary">{articles ? t('fandom.backToList') : label}</Link>
      </article>
      : <>
        <h1>{label}</h1>
        <div className="reader-index">
          {list.map((item, index) => <Link key={item._id} href={contentHref(item)}>
            <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <strong dir="auto">{item.title}</strong><ChevronRightSmall />
          </Link>)}
        </div>
      </>}
  </div>;
}
