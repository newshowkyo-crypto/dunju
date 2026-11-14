import React from 'react';
import GenreBrowser from '../../components/GenreBrowser';

export default function MovieGenresPage({ slug }) {
  return <GenreBrowser initialSlug={slug} />;
}

export async function getServerSideProps(context) {
  const { slug } = context.params || {};
  return { props: { slug: Array.isArray(slug) ? slug[0] : slug || 'All-movies' } };
}
