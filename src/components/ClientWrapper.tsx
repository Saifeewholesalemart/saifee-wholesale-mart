'use client';

import React, { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { rememberRoute } from '@/lib/useUrlStep';
import { DbProvider } from '@/context/DbContext';
import RoleSwitcher from './RoleSwitcher';
import ErrorBoundary from './ErrorBoundary';
import CloudGate from './CloudGate';
import { installDropdownKeys } from '@/lib/dropdownKeys';
import { installMobileDropdownFit } from '@/lib/mobileDropdownFit';

export default function ClientWrapper({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // Remember the current screen (also when the app goes to the background), to reopen it later
  useEffect(() => { rememberRoute(); }, [pathname]);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') rememberRoute(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', rememberRoute);
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', rememberRoute); };
  }, []);

  // Arrow keys move through any search dropdown, app-wide
  useEffect(() => installDropdownKeys(), []);
  // Phones: search dropdowns show 6 results, then scroll, and stay above the keyboard
  useEffect(() => installMobileDropdownFit(), []);

  useEffect(() => {
    // Unregister any stale service workers and clear old caches
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) {
          registration.unregister();
        }
      });
    }
    if ('caches' in window) {
      caches.keys().then((names) => {
        for (const name of names) {
          caches.delete(name);
        }
      });
    }
  }, []);

  return (
    <ErrorBoundary>
      <DbProvider>
        <div className="flex-1 flex flex-col min-h-screen">
          {children}
          <RoleSwitcher />
        </div>
        <CloudGate />
      </DbProvider>
    </ErrorBoundary>
  );
}
