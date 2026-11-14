import React, { useEffect } from 'react';
import { useRouter } from 'next/router';

// 线上原版实测（2026-11-14）：/fandom-article 在原站同样是占位页，
// 组件体内仅 useEffect(() => router.replace('/'), [replace])，随即跳回首页。
// 复刻版照搬该行为（不渲染任何内容）。
export default function FandomArticlePage() {
  const { replace } = useRouter();
  useEffect(() => {
    replace('/');
  }, [replace]);
  return null;
}
