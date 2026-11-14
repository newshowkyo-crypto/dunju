import { toast as rtoast } from 'react-toastify';

// 统一 toast 出口（原版使用 react-toastify，容器 div.Toastify）
export const toast = {
  success: (msg) => rtoast.success(msg),
  error: (msg) => rtoast.error(msg),
  info: (msg) => rtoast.info(msg),
  warning: (msg) => rtoast.warning(msg),
};

export default toast;
