import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import OperatorAccess from '../components/OperatorAccess';

export default function Index() {
  const [mode, setMode] = useState(null);
  useEffect(() => {
    api.get('/api/admin/login/fetchLoginOrNot')
      .then((res) => setMode(res?.status && res.data?.login === false ? 'register' : 'login'))
      .catch(() => setMode('login'));
  }, []);
  if (!mode) return <main className="ops-login" role="status">LumeDrama…</main>;
  return <OperatorAccess mode={mode} />;
}
