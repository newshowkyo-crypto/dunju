import { toast as rtoast } from 'react-toastify';

// Repeated responses from a single interaction share one notification.
function notify(type, message) {
  if (!message) return;
  return rtoast(message, {
    type, toastId: type + ':' + message,
    role: type === 'error' ? 'alert' : 'status',
    autoClose: type === 'error' ? 6000 : 2600,
  });
}

export const toast = {
  success: (msg) => notify('success', msg),
  error: (msg) => notify('error', msg),
  info: (msg) => notify('info', msg),
  warning: (msg) => notify('warning', msg),
};

export default toast;
