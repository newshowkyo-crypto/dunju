import React, { useEffect, useRef } from 'react';

// [推测] 原版通过 @stripe/react-stripe-js 的 Elements/CardElement 渲染 Stripe 托管的卡号输入框。
// 复刻版在检测到 pk_ 公钥时动态加载 Stripe.js 并挂载等价 card element；未配置时保留占位容器。
export default function StripeCard({ stripeKey, onReady }) {
  const holderRef = useRef(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    if (!stripeKey || !holderRef.current) return undefined;
    let stripe = null;
    let element = null;
    let mounted = true;

    const load = async () => {
      if (!window.Stripe) {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://js.stripe.com/v3/';
          s.onload = resolve;
          s.onerror = reject;
          document.head.appendChild(s);
        });
      }
      if (!mounted || !window.Stripe) return;
      stripe = window.Stripe(stripeKey);
      const elements = stripe.elements();
      element = elements.create('card', {
        style: {
          base: { color: '#fff', fontSize: '16px', '::placeholder': { color: '#888' } },
        },
      });
      if (holderRef.current) {
        element.mount(holderRef.current);
        if (onReadyRef.current) onReadyRef.current(element);
      }
    };

    load().catch(() => {
      /* Stripe 加载失败时保留占位容器 */
    });

    return () => {
      mounted = false;
      if (element) {
        try {
          element.destroy();
        } catch (e) {
          /* ignore */
        }
      }
    };
  }, [stripeKey]);

  return <div ref={holderRef} className="min-h-[20px]" />;
}
