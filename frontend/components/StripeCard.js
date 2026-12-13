import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '../lib/store';

let loading;
function loadStripe() {
  if (window.Stripe) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/v3/';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    }).catch((error) => { loading = null; throw error; });
  }
  return loading;
}

export default function StripeCard({ stripeKey, onReady }) {
  const { t } = useApp();
  const holderRef = useRef(null);
  const [state, setState] = useState('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    let element;
    setState('loading');
    onReady(null);
    function fail() {
      if (!active) return;
      setState('failed');
      onReady(null);
    }
    const timer = setTimeout(fail, 15000);
    loadStripe().then(() => {
      if (!active) return;
      const stripe = window.Stripe(stripeKey);
      element = stripe.elements().create('card', {
        style: { base: { color: '#fff', fontSize: '16px', '::placeholder': { color: '#aaa' } } },
      });
      element.on('ready', () => {
        clearTimeout(timer);
        if (!active) return;
        setState('ready');
        onReady({ stripe, element });
      });
      element.on('loaderror', fail);
      element.mount(holderRef.current);
    }).catch(fail);
    return () => {
      clearTimeout(timer);
      active = false;
      onReady(null);
      element?.destroy();
    };
  }, [stripeKey, revision, onReady]);

  return <>
    <div ref={holderRef} className="min-h-[20px]" hidden={state === 'failed'} />
    {state === 'loading' && <p role="status">{t('common.cardLoading')}</p>}
    {state === 'failed' && <div role="alert">
      {t('common.cardUnavailable')}
      <button type="button" onClick={() => setRevision((n) => n + 1)} className="guest-action">{t('common.retry')}</button>
    </div>}
  </>;
}

export function OfferNotice({ failed, onRetry, vipOnly = false }) {
  const { t } = useApp();
  return <section className="offer-notice" role={failed ? 'alert' : 'status'}>
    <svg width="52" height="52" viewBox="0 0 52 52" fill="none" aria-hidden="true">
      <rect x="3" y="9" width="46" height="34" rx="9" stroke="currentColor" strokeWidth="2" />
      <path d="M4 20h44M12 33h9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="37" cy="32" r="5" fill="currentColor" />
    </svg>
    <h2>{t(failed ? 'common.offersFailed' : vipOnly ? 'common.plansUnavailable' : 'common.noPackages')}</h2>
    {(!vipOnly || failed) && <p>{t(failed ? 'common.offersHint' : 'common.offersEmpty')}</p>}
    <div>
      <button type="button" className="guest-action" onClick={onRetry}>{t('common.retry')}</button>
      <Link className="guest-action" href="/">{t('common.backHome')}</Link>
    </div>
  </section>;
}

export function PaymentNotice({ checkout, showWalletLink = true }) {
  const { t } = useApp();
  const { notice, pending, busy, check, dismiss } = checkout;
  const ref = useRef(null);
  useEffect(() => {
    if (notice) ref.current?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [notice]);
  if (!notice) return null;
  return <section ref={ref} className={'payment-notice ' + notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
    <strong>{notice.text}</strong>
    {pending && <>
      <p>{t('wallet.pendingNote')}</p>
      <button className="guest-action" type="button" onClick={check} disabled={busy}>{t(busy ? 'wallet.processing' : 'wallet.checkStatus')}</button>
      <button className="guest-action" type="button" onClick={dismiss} disabled={busy}>{t('wallet.tryLater')}</button>
    </>}
    {showWalletLink && <Link className="guest-action" href="/account/wallet">{t('wallet.title')}</Link>}
  </section>;
}
