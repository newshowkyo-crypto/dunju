import { useEffect, useRef, useState } from 'react';
import { useApp } from './store';
import { fetchPaymentStatus, fetchProfile, getToken } from './api';
import { errorText } from './errorCopy';

// 只持久化随机请求号，不保存支付方式、验证参数或账号资料。
function remember(key, attempt) {
  try {
    if (attempt) localStorage.setItem(key, attempt);
    else localStorage.removeItem(key);
  } catch { /* 隐私模式仍可在当前页面查单。 */ }
}

export default function useCheckout() {
  const { t, user, setUser, isAnonymous } = useApp();
  const [card, setCard] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState(null);
  const lock = useRef(false);
  const key = user?._id && !isAnonymous ? 'pendingCheckout.' + user._id : '';
  const owner = useRef(key);
  owner.current = key;
  useEffect(() => {
    let attempt = '';
    try { if (key) attempt = localStorage.getItem(key) || ''; } catch {}
    setPending(attempt);
    setNotice(attempt ? { tone: 'pending', text: t('wallet.pending') } : null);
  }, [key, t]);

  const notify = (text, tone = 'error') => {
    if (owner.current === key) setNotice({ tone, text });
  };
  const keep = (attempt) => {
    remember(key, attempt);
    if (owner.current === key) setPending(attempt);
  };
  async function resolve(state, kind, token) {
    if (!['succeeded', 'canceled', 'failed', 'refunded'].includes(state)) {
      notify(t('wallet.pending'), 'pending');
      return;
    }
    keep('');
    if (state !== 'succeeded') {
      notify(t(state === 'failed' ? 'wallet.paymentFailed' : 'wallet.' + state));
      return;
    }
    notify(t(kind === 'vip' ? 'vip.activated' : 'wallet.paymentSuccess'), 'success');
    try {
      const profile = await fetchProfile(user._id);
      if (!profile?.status || !profile.data) throw new Error();
      if (owner.current === key && getToken() === token && profile.data._id === user._id) setUser(profile.data);
    } catch {
      notify(t('wallet.profilePending'), 'pending');
    }
  }

  async function query(attempt, token) {
    try {
      const res = await fetchPaymentStatus(null, attempt);
      if (!res?.status || !res.data) throw new Error();
      await resolve(res.data.state, res.data.productType, token);
    } catch {
      notify(t('wallet.unknown'), 'pending');
    }
  }

  async function check() {
    if (lock.current || !pending || !key) return;
    lock.current = true;
    setBusy(true);
    try { await query(pending, getToken()); }
    finally { lock.current = false; setBusy(false); }
  }

  async function pay(kind, submit) {
    if (!key || !card || pending || lock.current) return;
    const token = getToken();
    if (!token) return;
    lock.current = true;
    setBusy(true);
    setNotice(null);
    let attempt;
    try {
      const { stripe, element } = card;
      const method = await stripe.createPaymentMethod({
        type: 'card', card: element, billing_details: { name: user.name || user.email, email: user.email },
      });
      if (!method?.paymentMethod?.id) {
        notify(method?.error?.message || t('wallet.paymentFailed'));
        return;
      }
      if (owner.current !== key || token !== getToken()) return;
      attempt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
      keep(attempt);
      const res = await submit({ token: method.paymentMethod.id, checkoutAttempt: attempt });
      if (token !== getToken() || owner.current !== key) return;
      if (res?.requires_action && res.payment_intent_client_secret) {
        // 浏览器验证结束并不代表权益已入账。
        const confirmation = await stripe.confirmCardPayment(res.payment_intent_client_secret);
        if (confirmation?.error) {
          notify(confirmation.error.message || t('wallet.unknown'), 'pending');
          return;
        }
        await query(attempt, token);
      } else if (res?.data?.payment_state) {
        await resolve(res.data.payment_state, kind, token);
      } else if (res?.code && res.code !== 'INTERNAL_ERROR') {
        keep('');
        notify(errorText(res, t));
      } else {
        notify(t('wallet.unknown'), 'pending');
      }
    } catch {
      if (attempt) notify(t('wallet.unknown'), 'pending');
      else notify(t('wallet.paymentFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function dismiss() {
    if (!busy && window.confirm(t('wallet.reviewWarning'))) {
      keep('');
      setNotice(null);
    }
  }

  const reset = () => { if (!busy && !pending) setNotice(null); };
  return { reset, card, setCard, busy, pending, notice, check, pay, dismiss };
}
