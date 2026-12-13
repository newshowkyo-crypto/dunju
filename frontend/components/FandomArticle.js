import { useRouter } from 'next/router';
import CmsPage from './CmsPage';

export default function FandomArticle() {
  const { query } = useRouter();
  return <CmsPage articles slug={query.slug || query.s || query.id || ''} />;
}
