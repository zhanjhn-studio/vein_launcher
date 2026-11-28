import { ReactNode } from 'react';

export type NoticeKind = 'success' | 'info' | 'warning' | 'error';

const ICON: Record<NoticeKind, ReactNode> = {
  success: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M13 16h-1v-4h1m0-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  ),
  info: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M13 16h-1v-4h1m0-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  ),
  warning: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  ),
  error: (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 9v4m0 4h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  ),
};

export function Notice({
  kind = 'info',
  children,
}: {
  kind?: NoticeKind;
  children: ReactNode;
}) {
  return (
    <div className={`notice notice-${kind}`} role="alert">
      <span className="notice-ico">{ICON[kind]}</span>
      <p className="notice-text">{children}</p>
    </div>
  );
}

export default Notice;
