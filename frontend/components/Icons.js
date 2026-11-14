import React from 'react';

export function PlayIcon({ className = '' }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="18"
      height="18"
      fill="none"
      viewBox="0 0 18 18"
      className={className}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M4.5 3.75v10.5c0 1.035 1.132 1.672 2.017 1.134l8.25-5.25c.826-.502.856-1.69.056-2.233L6.573 2.651C5.682 2.053 4.5 2.701 4.5 3.75"
        clipRule="evenodd"
      />
    </svg>
  );
}

export function StarIcon({ className = '' }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M9 1.5L11.3175 6.195L16.5 6.9525L12.75 10.605L13.635 15.765L9 13.3275L4.365 15.765L5.25 10.605L1.5 6.9525L6.6825 6.195L9 1.5Z"
        stroke="currentColor"
        strokeWidth="0.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function InviteIcon({ className = '' }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      aria-hidden="true"
      className={className}
    >
      <path
        fill="currentColor"
        fillOpacity="0.9"
        d="m18.511 8.85-2.704-2.427c-1.95-1.749-2.713-2.69-3.768-2.357-1.316.415-.883 3.031-.883 3.915C7.064 7.98 3 12.545 3 19.38c0 .618.83.879 1.161.284 1.742-3.133 4.064-3.661 6.995-3.661 0 .994-.433 3.5.883 3.914 1.195.377 1.819-.608 3.768-2.357l2.704-2.427C20.171 13.646 21 12.901 21 11.992c0-.909-.83-1.653-2.489-3.142"
      />
    </svg>
  );
}

export function ChevronLeftIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronRightIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ArrowLeftIcon({ className = 'w-5 h-5' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronRightSmall({ className = 'w-[18px] h-[18px]' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function GearIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path
        d="M12 15C13.6569 15 15 13.6569 15 12C15 10.3431 13.6569 9 12 9C10.3431 9 9 10.3431 9 12C9 13.6569 10.3431 15 12 15Z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M2 12.88V11.12C2 10.08 2.85 9.22 3.9 9.22C5.71 9.22 6.45 7.94 5.54 6.37C5.02 5.47 5.49 4.22 6.51 4.22H7.97C8.6 4.22 9.13 4.64 9.36 5.24L9.63 5.94C10.55 8.01 12.46 8.01 13.38 5.94L13.65 5.24C13.88 4.64 14.41 4.22 15.04 4.22H16.5C17.52 4.22 17.99 5.47 17.47 6.37C16.56 7.94 17.3 9.22 19.11 9.22C20.15 9.22 21.01 10.07 21.01 11.12V12.88C21.01 13.92 20.16 14.78 19.11 14.78C17.3 14.78 16.56 16.06 17.47 17.63C17.99 18.53 17.52 19.78 16.5 19.78H15.04C14.41 19.78 13.88 19.36 13.65 18.76L13.38 18.06C12.46 15.99 10.55 15.99 9.63 18.06L9.36 18.76C9.13 19.36 8.6 19.78 7.97 19.78H6.51C5.49 19.78 5.02 18.53 5.54 17.63C6.45 16.06 5.71 14.78 3.9 14.78C2.85 14.78 2 13.93 2 12.88Z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function WalletIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg className={className} viewBox="0 0 48 42" fill="currentColor" aria-hidden="true">
      <path
        d="M47,40h0a5,5,0,0,1-5,5H6a5,5,0,0,1-5-5V11A4,4,0,0,1,5,7H25.171l8.1-2.934a.99.99,0,0,1,1.268.589L35.391,7H39a4,4,0,0,1,4,4v2h0a4,4,0,0,1,4,4ZM5,9H5a2,2,0,0,0,0,4H8.634c.013-.005.021-.016.034-.021L19.65,9Zm29.078.181L33.016,6.257h0L30.964,7h0L25.453,9h-.01L14.4,13H35.466ZM41,11a2,2,0,0,0-2-2H36.117l1.454,4H41Zm2,4H5a3.955,3.955,0,0,1-2-.555V40a3,3,0,0,0,3,3H42a3,3,0,0,0,3-3V33H41a4,4,0,0,1,0-8h4V17A2,2,0,0,0,43,15Zm2,16V27H41a2,2,0,0,0,0,4Zm-4-3h2v2H41Z"
        transform="translate(-1 -4.006)"
        fillRule="evenodd"
      />
    </svg>
  );
}

export function RewardStarIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path
        d="M12 2L15.09 8.26L22 9L17 14L18.18 21L12 17.77L5.82 21L7 14L2 9L8.91 8.26L12 2Z"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M12 17.77V22" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ListIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg className={className} viewBox="0 0 19.999 20" fill="currentColor" aria-hidden="true">
      <path d="M16.003 20.002h-12a4 4 0 0 1-4-4v-12a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v1h-2a2.982 2.982 0 0 0-.88-2.121 2.978 2.978 0 0 0-2.12-.879h-10a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3h2v1a4 4 0 0 1-4 4" />
      <path d="M18.642 9.152a1 1 0 0 1 0 1.7l-5.113 3.2a1 1 0 0 1-1.53-.852V6.8a1 1 0 0 1 1.53-.844Z" />
    </svg>
  );
}

export function UserMinusIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <line x1="22" x2="16" y1="11" y2="11" />
    </svg>
  );
}

export function LogoutIcon({ className = 'w-5 h-5 shrink-0' }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" x2="9" y1="12" y2="12" />
    </svg>
  );
}

export function CheckIcon({ className = 'w-5 h-5 text-white shrink-0' }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M20 6L9 17l-5-5"
      />
    </svg>
  );
}
