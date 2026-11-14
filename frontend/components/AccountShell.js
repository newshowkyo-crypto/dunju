import React from 'react';
import { useRouter } from 'next/router';
import AccountSidebar from './AccountSidebar';
import { ArrowLeftIcon } from './Icons';

export default function AccountShell({ active, children, mobileTitle, mobileSub }) {
  const router = useRouter();
  return (
    <main className="flex-1">
      <div className="min-h-screen bg-[#070707] text-white">
        <div className="pointer-events-none fixed inset-0 opacity-60 z-10">
          <div className="absolute -top-40 -left-40 w-96 h-96 rounded-full bg-[#ff3f60]/15 blur-3xl"></div>
          <div className="absolute top-20 right-[-120px] w-96 h-96 rounded-full bg-[#e8c57a]/10 blur-3xl"></div>
        </div>
        <div className="relative z-10 w-full max-w-[1400px] mx-auto pt-2 lg:pt-32">
          <div className="lg:flex lg:gap-8 mx-4">
            <AccountSidebar active={active} />
            <main className="w-full lg:flex-1 min-w-0">
              {mobileTitle && (
                <div className="lg:hidden px-4 pt-12 pb-2 flex items-center gap-3 z-50 w-full">
                  <button
                    type="button"
                    onClick={() => router.back()}
                    className="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center shrink-0"
                    aria-label="返回"
                  >
                    <ArrowLeftIcon />
                  </button>
                  <div>
                    <div className="text-white font-semibold">{mobileTitle}</div>
                    {mobileSub && <div className="text-xs text-gray-400">{mobileSub}</div>}
                  </div>
                </div>
              )}
              {children}
            </main>
          </div>
        </div>
      </div>
    </main>
  );
}
