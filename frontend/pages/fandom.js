import React, { useEffect } from 'react';
import { useRouter } from 'next/router';

// 线上原版实测（2026-11-14）：/fandom 在原站是一个占位页，
// 组件体内仅 useEffect(() => router.replace('/'), [replace])，随即跳回首页。
// 复刻版照搬该行为（不渲染任何内容）。
export default function FandomPage() {
  const { replace } = useRouter();
  useEffect(() => {
    replace('/');
  }, [replace]);
  return null;
}
