import { useRouter } from 'next/router';
import CmsPage from '../../components/CmsPage';

// 复刻原版模块 5271（/content/[slug]）
export default function ContentSlug() {
  const { query } = useRouter();
  return <CmsPage slug={query.slug || query.s || ''} />;
}
