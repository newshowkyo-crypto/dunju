import React, { useEffect, useRef, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { fetchContentPages } from '../lib/api';
import { findPage } from '../lib/cms';
// L41：渲染前兜底净化（服务端已按允许列表净化，这里防历史/导入数据绕过写入端）
import { sanitizeCmsHtmlClient } from '../lib/cmsSanitize';

// 复刻原版模块 5271（内容页）；slug 归一化与查找复用 lib/cms.js（原版模块 7646 的 jR / AM）
export default function CmsPage({ slug }) {
  const { push } = useRouter();
  const { t, locale } = useApp();
  const [page, setPage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!slug) return undefined;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const res = await fetchContentPages(locale);
        const list = res?.data || [];
        if (!list.length) {
          if (aliveRef.current) {
            setError(t('content.loadFailed'));
            setPage(null);
          }
          return;
        }
        const found = findPage(list, slug);
        if (aliveRef.current) {
          if (found) setPage(found);
          else {
            setError(t('content.notFound'));
            setPage(null);
          }
        }
      } catch (e) {
        console.error('Error fetching content:', e);
        if (aliveRef.current) {
          setError(t('content.loadFailed'));
          setPage(null);
        }
      } finally {
        if (aliveRef.current) setLoading(false);
      }
    })();
  }, [slug, t, locale]);

  if (!slug) return null;

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] text-white flex items-center justify-center">
        <div className="text-center">
          <div
            className="animate-spin rounded-full h-16 w-16 border-b-2 border-[#ff3d5d] mx-auto mb-4"
            aria-hidden="true"
          />
          <p className="text-gray-400">{t('content.loading')}</p>
        </div>
      </div>
    );
  }

  if (error || !page) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] text-white flex items-center justify-center">
        <div className="text-center max-w-md mx-auto px-4">
          <div className="mb-8">
            <h1 className="text-6xl font-bold mb-4 text-[#ff3d5d]">404</h1>
            <p className="text-xl mb-4 text-gray-300">{error || t('content.notFound')}</p>
            <p className="text-gray-500">{t('content.notFoundDesc')}</p>
          </div>
          <button
            type="button"
            onClick={() => push('/')}
            className="bg-[#ff3d5d] hover:bg-[#e6364f] text-white px-8 py-3 rounded-lg font-semibold transition-all duration-200 transform hover:scale-105"
          >
            {t('content.goHome')}
          </button>
        </div>
      </div>
    );
  }

  // L41：地区政策——标题/正文优先用接口 localized 视图（按当前 locale 解析）；
  // 版本号与生效日期来自 ContentPage.policyVersion / effectiveAt，可追溯。
  const displayTitle = page.localized?.title || page.title;
  const rawHtml = page.localized?.description || page.description || '';
  const safeHtml = sanitizeCmsHtmlClient(rawHtml);
  const effectiveDate = page.effectiveAt ? String(page.effectiveAt).slice(0, 10) : '';

  return (
    <>
      <Head>
        <title>{displayTitle} | {t('appName')}</title>
        <meta name="description" content={displayTitle} />
      </Head>
      <div className="min-h-screen bg-[#0d0d0d] text-white">
        <div className="bg-[#111] pt-24 pb-12">
          <div className="container mx-auto px-4 max-w-6xl">
            <div className="flex items-center gap-2 text-sm text-gray-400 mb-8">
              <button
                type="button"
                onClick={() => push('/')}
                className="hover:text-white transition-colors hover:underline"
              >
                {t('nav.home')}
              </button>
              <span>/</span>
              <span className="text-white">{displayTitle}</span>
            </div>
            <div className="flex flex-col md:flex-row items-start gap-8">
              {page.icon && (
                <div className="shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={page.icon} alt={displayTitle} className="w-24 h-24 rounded-xl object-cover" />
                </div>
              )}
              <div className="flex-1">
                <h1 className="text-4xl md:text-5xl font-bold mb-4 text-white leading-tight">
                  {displayTitle}
                </h1>
                {(page.policyVersion || effectiveDate) && (
                  <p className="text-sm text-gray-400">
                    {page.policyVersion ? `v${page.policyVersion}` : ''}
                    {page.policyVersion && effectiveDate ? ' · ' : ''}
                    {effectiveDate}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="pb-12">
          <div className="container mx-auto px-4 max-w-4xl">
            <div className="rounded-2xl p-8 md:p-12">
              {/* 内容由后台 CMS 维护；L41 渲染前经 sanitizeCmsHtmlClient 兜底净化 */}
              <div
                className="content-html text-gray-300 leading-relaxed text-lg"
                dangerouslySetInnerHTML={{ __html: safeHtml }}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
