import { useRouter } from 'next/router';
import CmsPage from '../components/CmsPage';

// 复刻原版模块 3735（/cms 直接复用内容页模块 5271）
// 原版通过 Ks(query) 取 query.s
export default function Cms() {
  const { query } = useRouter();
  return <CmsPage slug={query.s || query.slug || ''} />;
}
