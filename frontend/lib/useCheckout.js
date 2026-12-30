import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from './store';
import { fetchPaymentStatus, fetchProfile, getToken, persistAuth } from './api';
import { errorText } from './errorCopy';

function savedAttempt(key) {
  if (!key) return '';
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}

export default function useCheckout() {
  const { t, user, setUser, isAnonymous } = useApp();
  const [card, setCard] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState(null);
  const lock = useRef(null);
  const key = user?._id && !isAnonymous ? 'pendingCheckout.' + user._id : '';
  const session = key ? getToken() : '';
  // 切换账号或重新登录时，旧请求即使稍后返回也不能结束新会话的操作。
  useEffect(() => {
    setBusy(false);
    return () => { lock.current = null; };
  }, [key, session]);
  const restoreAttempt = useCallback((attempt) => {
    setPending(attempt);
    setNotice(attempt ? { tone: 'pending', text: t('wallet.pending') } : null);
  }, [t]);
  useEffect(() => {
    restoreAttempt(savedAttempt(key));
    if (!key) return;
    const sync = (event) => {
      if (event.key === key && !lock.current) restoreAttempt(savedAttempt(key));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [key, session, restoreAttempt]);

  function begin(attempt) {
    if (lock.current || !session || getToken() !== session) return null;
    const saved = savedAttempt(key);
    if (saved && saved !== attempt) {
      restoreAttempt(saved);
      return null;
    }
    lock.current = { attempt };
    setBusy(true);
    return lock.current;
  }
  const current = (op) => lock.current === op && getToken() === session;
  function finish(op) {
    if (lock.current !== op) return;
    lock.current = null;
    setBusy(false);
    const saved = savedAttempt(key);
    if (saved && saved !== op.attempt && getToken() === session) restoreAttempt(saved);
  }
  const notify = (text, tone = 'error', settledState) => setNotice({ tone, text, settledState });
  function forget(attempt) {
    let next = '';
    try {
      // 另一标签页可能已创建新订单，仅移除本次处理的请求号。
      const saved = localStorage.getItem(key);
      if (saved === attempt) localStorage.removeItem(key);
      else next = saved || '';
    } catch {}
    setPending(next);
    return next;
  }
  async function resolve(state, kind, op) {
    if (!['succeeded', 'canceled', 'failed', 'refunded'].includes(state)) {
      notify(t('wallet.pending'), 'pending');
      return;
    }
    forget(op.attempt);
    if (state === 'failed' || state === 'canceled') {
      notify(t(state === 'failed' ? 'wallet.paymentFailed' : 'wallet.' + state));
      return;
    }
    const refunded = state === 'refunded';
    const message = refunded ? t('wallet.refunded') : t(kind === 'vip' ? 'vip.activated' : 'wallet.paymentSuccess');
    const tone = refunded ? 'error' : 'success';
    notify(message, tone, state);
    try {
      const profile = await fetchProfile(user._id);
      if (!current(op)) return;
      if (!profile?.status || profile.data?._id !== user._id) throw new Error();
      setUser(profile.data);
      try { persistAuth(profile.data); } catch {}
    } catch {
      if (!current(op)) return;
      // 资料刷新失败不改变已确认的成交或退款状态。
      notify(refunded ? message + ' · ' + t('content.loadFailed') : t('wallet.profilePending'), tone, state);
    }
  }

  async function query(op) {
    try {
      const res = await fetchPaymentStatus(null, op.attempt);
      if (!current(op)) return;
      if (!res?.status || !res.data) throw new Error();
      await resolve(res.data.state, res.data.productType, op);
    } catch {
      if (current(op)) notify(t('wallet.unknown'), 'pending');
    }
  }

  async function check() {
    if (!pending) return;
    const op = begin(pending);
    if (!op) return;
    try { await query(op); }
    finally { finish(op); }
  }

  async function pay(kind, submit) {
    if (!card || pending) return;
    const op = begin('');
    if (!op) return;
    setNotice(null);
    try {
      const { stripe, element } = card;
      const method = await stripe.createPaymentMethod({
        type: 'card', card: element, billing_details: { name: user.name || user.email, email: user.email },
      });
      if (!current(op)) return;
      // 准备支付方式期间，另一标签页可能已提交。保留它的请求号，交给 finish 恢复查单入口。
      if (savedAttempt(key)) return;
      if (!method?.paymentMethod?.id) {
        notify(method?.error?.message || t('wallet.paymentFailed'));
        return;
      }
      op.attempt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
      // 只保存随机请求号，隐私模式仍可在当前页面查单。
      try { localStorage.setItem(key, op.attempt); } catch {}
      setPending(op.attempt);
      const res = await submit({ token: method.paymentMethod.id, checkoutAttempt: op.attempt });
      if (!current(op)) return;
      if (res?.requires_action && res.payment_intent_client_secret) {
        // 浏览器验证结束并不代表权益已入账。
        const confirmation = await stripe.confirmCardPayment(res.payment_intent_client_secret);
        if (!current(op)) return;
        if (confirmation?.error) {
          notify(confirmation.error.message || t('wallet.unknown'), 'pending');
          return;
        }
        await query(op);
      } else if (res?.data?.payment_state) {
        await resolve(res.data.payment_state, kind, op);
      } else if (res?.code && res.code !== 'INTERNAL_ERROR') {
        forget(op.attempt);
        notify(errorText(res, t));
      } else {
        notify(t('wallet.unknown'), 'pending');
      }
    } catch {
      if (!current(op)) return;
      if (op.attempt) notify(t('wallet.unknown'), 'pending');
      else notify(t('wallet.paymentFailed'));
    } finally {
      finish(op);
    }
  }

  function dismiss() {
    if (!busy && window.confirm(t('wallet.reviewWarning'))) {
      if (forget(pending)) notify(t('wallet.pending'), 'pending');
      else setNotice(null);
    }
  }

  const reset = () => { if (!busy && !pending) setNotice(null); };
  return { reset, card, setCard, busy, pending, notice, check, pay, dismiss };
}
