import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import Login from './login';
import Registration from './Registration';

// 原版首页：SSR 仅渲染加载动画；客户端拉取 fetchLoginOrNot 决定显示登录还是注册
export default function Index() {
  const [ready, setReady] = useState(false);
  const [login, setLogin] = useState(true);

  useEffect(() => {
    api
      .get('/api/admin/login/fetchLoginOrNot')
      .then((res) => {
        if (res && res.data) setLogin(!!res.data.login);
      })
      .catch(() => setLogin(true))
      .finally(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <div className="mainLoaderBox loader-new bg-white">
        <div className="loading">
          <div className="d1"></div>
          <div className="d2"></div>
        </div>
      </div>
    );
  }

  return login ? <Login /> : <Registration />;
}
