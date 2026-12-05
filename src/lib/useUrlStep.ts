'use client';

/**
 * Keeps a screen step (cart, checkout, packing...) in the page URL (?step=...),
 * so the phone / browser Back button goes to the previous step instead of leaving the app.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export function useUrlStep<T extends string>(
  param: string,
  initial: T,
  allowed: readonly T[] | null // null = any value
): [T, (value: T, options?: { replace?: boolean }) => void] {
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;

  const read = useCallback((): T => {
    if (typeof window === 'undefined') return initial;
    const v = new URLSearchParams(window.location.search).get(param) as T | null;
    return v && (!allowedRef.current || allowedRef.current.includes(v)) ? v : initial;
  }, [param, initial]);

  const [value, setValue] = useState<T>(initial);

  useEffect(() => {
    setValue(read());
    const onPop = () => setValue(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [read]);

  const set = useCallback((next: T, options?: { replace?: boolean }) => {
    setValue(next);
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (next === initial) url.searchParams.delete(param);
    else url.searchParams.set(param, next);
    if (url.href === window.location.href) return;
    // null state: Next.js adds its own router state and keeps its URL in sync
    if (options?.replace) window.history.replaceState(null, '', url.toString());
    else window.history.pushState(null, '', url.toString());
  }, [param, initial]);

  return [value, set];
}

const LAST_ROUTE_KEY = 'fmcg_last_route_v1';
const ROUTE_AREAS: Record<string, string[]> = {
  admin: ['/admin'],
  sales: ['/salesperson', '/sales'],
  staff: ['/staff'],
  retailer: ['/retailer']
};

function roleArea(user: { role?: string; profile_type?: string } | null | undefined): string | null {
  if (!user) return null;
  const pt = String(user.profile_type || '').toUpperCase();
  const role = String(user.role || '').toLowerCase();
  if (pt === 'ADMIN' || pt === 'SUPERUSER' || role === 'admin') return 'admin';
  if (pt === 'SALESPERSON' || role === 'sales_dist' || role === 'sales_co') return 'sales';
  if (pt === 'STAFF' || role === 'staff') return 'staff';
  if (pt === 'RETAILER' || role === 'retailer') return 'retailer';
  return null;
}

/** Remember the screen the user is on, so the app can reopen there after the phone closed it in the background. */
export function rememberRoute(): void {
  try {
    const p = window.location.pathname + window.location.search;
    if (p === '/' || p === '/retailer' || p.startsWith('/api')) return;
    localStorage.setItem(LAST_ROUTE_KEY, JSON.stringify({ path: p, at: Date.now() }));
  } catch { /* storage not available */ }
}

export function forgetRoute(): void {
  try { localStorage.removeItem(LAST_ROUTE_KEY); } catch { /* ignore */ }
}

/** The screen this user was last on (same role area, within the last 12 hours), or null. */
export function lastRouteFor(user: { role?: string; profile_type?: string } | null | undefined): string | null {
  try {
    const area = roleArea(user);
    if (!area) return null;
    const raw = localStorage.getItem(LAST_ROUTE_KEY);
    if (!raw) return null;
    const { path, at } = JSON.parse(raw) as { path: string; at: number };
    if (!path || typeof path !== 'string' || !path.startsWith('/') || Date.now() - Number(at) > 12 * 3600 * 1000) return null;
    const pathname = path.split('?')[0];
    return ROUTE_AREAS[area].some(a => pathname === a || pathname.startsWith(a + '/')) ? path : null;
  } catch { return null; }
}

/** Home page for each role (used when someone who is already signed in opens the login page). */
export function homePathFor(user: { role?: string; profile_type?: string } | null | undefined): string | null {
  if (!user) return null;
  const pt = String(user.profile_type || '').toUpperCase();
  const role = String(user.role || '').toLowerCase();
  if (pt === 'ADMIN' || pt === 'SUPERUSER' || role === 'admin') return '/admin/orders';
  if (pt === 'SALESPERSON' || role === 'sales_dist' || role === 'sales_co') return '/salesperson/dashboard';
  if (pt === 'STAFF' || role === 'staff') return '/staff/dashboard';
  if (pt === 'RETAILER' || role === 'retailer') return '/retailer/home';
  return null;
}
