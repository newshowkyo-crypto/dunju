import React from 'react';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useApp } from '../lib/store';
import { findFandomPost } from '../lib/fandomData';

// 复刻原版模块 9267（粉丝社区文章页）
export default function FandomArticle({ slug }) {
  const { push } = useRouter();
  const { t } = useApp();
  const post = slug ? findFandomPost(slug) : null;

  if (!slug) return null;

  if (!post) {
    return (
      <div className="bg-[#f0f0f0] pt-24 px-4 min-h-screen">
        <div className="max-w-[800px] mx-auto text-center py-16">
          <h1 className="text-2xl font-semibold text-[#203656] mb-4">{t('fandom.notFound')}</h1>
          <Link href="/fandom" className="text-[#da463a] hover:underline">
            {t('fandom.backToList')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <Head>
        <title>{post.title} | {t('appName')}</title>
        <meta name="description" content={(post.description || '').slice(0, 160)} />
      </Head>
      <div className="bg-[#f0f0f0] pt-24 px-4 min-h-screen pb-16">
        <article className="max-w-[900px] mx-auto bg-white rounded-md overflow-hidden shadow-sm">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={post.frontImage} alt={post.title} className="w-full max-h-[420px] object-cover" />
          <div className="p-8 md:p-12">
            <span className="cat-links inline-block mb-4">{t('fandom.categoryLabel')}</span>
            <p className="text-[#9b9b9b] text-sm">{post.date}</p>
            <h1 className="text-3xl md:text-4xl font-semibold text-[#203656] mt-2">{post.title}</h1>
            {post.author && (
              <p className="text-[#9b9b9b] mt-2 text-sm">
                {t('fandom.byAuthor', { author: post.author })}
              </p>
            )}
            <p className="mt-6 text-[#203656]/90 leading-relaxed whitespace-pre-line">
              {post.description}
            </p>
            <button
              type="button"
              onClick={() => push('/fandom')}
              className="mt-8 text-[#da463a] hover:underline text-sm"
            >
              ← {t('fandom.backToList')}
            </button>
          </div>
        </article>
      </div>
    </>
  );
}
