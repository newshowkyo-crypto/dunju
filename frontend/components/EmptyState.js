import { useState } from 'react';

export default function EmptyState({ text, image, maxW = '240px', children }) {
  const [failed, setFailed] = useState('');
  return (
    <div className="catalog-empty">
      {image && image !== failed && <img src={image} alt="" style={{ maxWidth: maxW, width: '100%' }}
        onError={() => setFailed(image)} />}
      <h2>{text}</h2>
      {children}
    </div>
  );
}
