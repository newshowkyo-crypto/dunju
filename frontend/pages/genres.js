import React from 'react';
import SeriesPage from '../components/SeriesPage';

// 线上原版 /genres 是 series-page 布局（H1 + 分类工具条 + 三列海报网格），
// 与 /movie-genres/[slug] 的旧版 mainDiv 布局不同，故单独走一个组件。
export default function GenresPage() {
  return <SeriesPage />;
}
