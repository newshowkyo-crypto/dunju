import { useState } from 'react';
import { useApp } from '../lib/store';
import { assetUrl } from '../lib/api';

export default function UserBar({ right }) {
  const { user, t } = useApp();
  const name = user?.name?.trim() || user?.email || t('profile.guest');
  const image = assetUrl(user?.image || user?.profileImage || user?.profilePic);
  const [failed, setFailed] = useState('');
  return (
    <div className="viewer-head">
      <span className="viewer-avatar" aria-hidden="true">
        {image && failed !== image ? <img src={image} alt="" onError={() => setFailed(image)} /> : Array.from(name.trim())[0]}
      </span>
      <div>
        <h1 dir="auto">{name}</h1>
        <p dir="auto">{user ? user.email : t('account.signInPrompt')}</p>
        {user && <small dir="ltr">ID · {user.uniqueId || user._id}</small>}
      </div>
      {right}
    </div>
  );
}
