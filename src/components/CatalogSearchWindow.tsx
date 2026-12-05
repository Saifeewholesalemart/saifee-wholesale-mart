'use client';

/**
 * Item search for the retailer and salesperson order screens.
 *  - Phone: a large search bar. Tapping it opens a full-screen window (like the admin Counter Sale
 *    item window) with a big search box on top, the category filter under it, the results below
 *    and a Done bar at the bottom. The results are the normal product cards, so items can be
 *    added right there, one after another.
 *  - Computer: a wide search bar with the usual suggestions, and the results below it.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Search, X } from 'lucide-react';
import SmartSearchBar from '@/components/SmartSearchBar';

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Category chips / select, shown under the search box */
  toolbar?: React.ReactNode;
  /** The product cards */
  children: React.ReactNode;
  /** Items in the basket, shown in the bottom bar */
  cartCount?: number;
  /** Total matching products (shown as "N items") */
  resultCount?: number;
  /** What is being searched: items (default) or shops */
  kind?: 'item' | 'shop';
  /** Suggestions on a computer */
  entityFilter?: ('product' | 'retailer' | 'invoice' | 'order' | 'category' | 'supplier')[];
}

function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
  useEffect(() => {
    const on = () => setPhone(window.innerWidth < 768);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return phone;
}

/** The part of the screen that is really visible (above the on-screen keyboard). */
function useVisibleArea(active: boolean) {
  const [area, setArea] = useState<{ top: number; height: number; keyboard: boolean } | null>(null);
  useEffect(() => {
    if (!active) { setArea(null); return; }
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setArea({ top: vv.offsetTop, height: vv.height, keyboard: window.innerHeight - vv.height > 120 });
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => { vv.removeEventListener('resize', update); vv.removeEventListener('scroll', update); };
  }, [active]);
  return area;
}

export default function CatalogSearchWindow({ value, onChange, placeholder = 'Search products...', toolbar, children, cartCount = 0, resultCount, kind = 'item', entityFilter }: Props) {
  const noun = kind === 'shop' ? 'shop' : 'item';
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const pushed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const area = useVisibleArea(phone && open);

  const openWindow = useCallback(() => {
    setOpen(true);
    // Items: the phone Back button closes the window. Shops: choosing a shop moves to the next step, so no extra history entry.
    if (kind === 'item') { try { window.history.pushState({ catalogSearch: true }, '', window.location.href); pushed.current = true; } catch { /* ignore */ } }
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [kind]);
  const closeWindow = useCallback(() => {
    setOpen(false);
    if (pushed.current) { pushed.current = false; try { window.history.back(); } catch { /* ignore */ } }
  }, []);
  // The phone Back button closes the window instead of leaving the screen
  useEffect(() => {
    const onPop = () => { pushed.current = false; setOpen(false); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => { if (!phone && open) setOpen(false); }, [phone, open]);

  // ---------------------------------------------------------------- computer
  if (!phone) {
    return (
      <div className="space-y-4">
        <SmartSearchBar value={value} onChange={onChange} placeholder={placeholder} entityFilter={entityFilter || ['product', 'category']} size="lg" />
        {toolbar}
        {children}
      </div>
    );
  }

  // ---------------------------------------------------------------- phone, window closed
  if (!open) {
    return (
      <div className="space-y-4">
        <div className="relative">
          <button type="button" onClick={openWindow} aria-label={`Search ${noun}s`}
            className="w-full h-12 flex items-center gap-2.5 px-3.5 rounded-xl border border-slate-300 bg-white text-left shadow-xs active:bg-slate-50">
            <Search className="w-5 h-5 text-slate-500 shrink-0" />
            <span className={`flex-1 truncate text-base ${value ? 'text-slate-900 font-semibold' : 'text-slate-500'}`}>{value || placeholder}</span>
          </button>
          {value && (
            <button type="button" aria-label="Clear search" onClick={() => onChange('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-full text-slate-500 active:bg-slate-100">
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
        {toolbar}
        {children}
      </div>
    );
  }

  // ---------------------------------------------------------------- phone, full-screen window
  return (
    <div className="fixed left-0 w-full z-[70] bg-slate-50 flex flex-col overflow-hidden" role="dialog" aria-label={`Search ${noun}s`}
      style={area ? { top: area.top, height: area.height } : { top: 0, bottom: 0 }}>
      <div className="bg-white border-b border-slate-200 px-2.5 pt-2.5 pb-2 space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={closeWindow} aria-label="Back" className="w-11 h-11 shrink-0 flex items-center justify-center rounded-full text-slate-700 active:bg-slate-100">
            <ArrowLeft className="w-6 h-6" />
          </button>
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400 pointer-events-none" />
            <input ref={inputRef} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
              autoComplete="off" autoCorrect="off" enterKeyHint="search" type="search"
              onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
              className="w-full h-12 pl-10 pr-10 rounded-xl border border-slate-300 bg-slate-50 text-base font-semibold text-slate-900 outline-none focus:border-indigo-500 focus:bg-white" />
            {value && (
              <button type="button" aria-label="Clear search" onClick={() => { onChange(''); inputRef.current?.focus(); }}
                className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full text-slate-500 active:bg-slate-100">
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
        {toolbar && <div className="px-0.5">{toolbar}</div>}
        {typeof resultCount === 'number' && (
          <div className="px-1 text-xs font-semibold text-slate-500">{resultCount} {noun}{resultCount === 1 ? '' : 's'}{value ? ` for “${value}”` : ''}</div>
        )}
      </div>
      <div className="flex-1 overflow-y-auto overscroll-contain p-2.5 space-y-3">{children}</div>
      {!area?.keyboard && <div className="shrink-0 bg-white border-t border-slate-200 px-3 py-2.5 flex items-center gap-3 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
        <div className="flex-1 text-sm font-semibold text-slate-700">{kind === 'shop' ? 'Tap a shop to take its order' : cartCount > 0 ? `${cartCount} item${cartCount === 1 ? '' : 's'} in basket` : 'Basket is empty'}</div>
        <button type="button" onClick={closeWindow} className="h-12 px-8 rounded-xl bg-indigo-700 active:bg-indigo-800 text-white text-base font-bold">Done</button>
      </div>}
    </div>
  );
}
