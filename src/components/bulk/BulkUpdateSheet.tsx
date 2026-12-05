'use client';

/**
 * Bulk Update: Excel-style sheet for Items, Parties, Categories, Brands and Stock.
 * - Click a cell and type (or press Enter / double-click) to change it. Enter = next row, Tab = next column.
 * - Changed cells turn yellow, wrong values red. Nothing is saved until "Save changes".
 * - Tick rows and use "Set for selected" to put one value in a column for all of them.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import { useDb } from '@/context/DbContext';
import { matchWords } from '@/lib/searchWords';
import { isWalkInRetailerId } from '@/lib/db';

type Tab = 'items' | 'parties' | 'categories' | 'brands' | 'stock';
type ColType = 'text' | 'number' | 'int' | 'select' | 'bool' | 'readonly';

interface Col {
  key: string;
  label: string;
  type: ColType;
  width: number;
  options?: { value: string; label: string }[];
  /** cell-level read-only (e.g. an item in more than one category) */
  lockedFor?: (row: SheetRow) => boolean;
  validate?: (value: string, row: SheetRow) => string | null;
  align?: 'right';
}

interface SheetRow {
  id: string;
  values: Record<string, string>;
  search: string;
  meta?: any;
}

type Edits = Record<string, Record<string, string>>;

const ROW_H = 34;
const NUM_W = 48;
const CHECK_W = 36;

const TABS: { key: Tab; label: string }[] = [
  { key: 'items', label: 'Items' },
  { key: 'parties', label: 'Parties' },
  { key: 'categories', label: 'Categories' },
  { key: 'brands', label: 'Brands' },
  { key: 'stock', label: 'Stock' }
];

const GST_OPTIONS = ['0', '0.25', '3', '5', '12', '18', '28', '40'].map(v => ({ value: v, label: `${v}%` }));
const UNIT_OPTIONS = ['Box', 'Carton', 'Case', 'Bag', 'Bundle', 'Dozen', 'Tin', 'Piece', 'Packet', 'Other'].map(v => ({ value: v, label: v }));
const YES_NO = [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }];

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const yesNo = (b: unknown) => (b === false ? 'No' : 'Yes');

const vRequired = (v: string) => (v.trim() ? null : 'Required');
const vNumber = (v: string) => (v.trim() === '' ? null : isNaN(Number(v)) || Number(v) < 0 ? 'Enter a number (0 or more)' : null);
const vNumberReq = (v: string) => (v.trim() === '' ? 'Required' : vNumber(v));
const vInt = (v: string) => (v.trim() === '' ? null : !/^\d+$/.test(v.trim()) ? 'Enter a whole number' : null);
const vIntMin1 = (v: string) => (!/^\d+$/.test(v.trim()) || Number(v) < 1 ? 'Whole number, 1 or more' : null);
const vMobile = (v: string) => (v.trim() === '' || /^[0-9+ -]{10,15}$/.test(v.trim()) ? null : '10-digit mobile number');
const vGstin = (v: string) => (v.trim() === '' || /^[0-9]{2}[A-Z0-9]{13}$/i.test(v.trim()) ? null : '15-character GSTIN');
const vState = (v: string) => (v.trim() === '' || /^\d{2}$/.test(v.trim()) ? null : '2-digit state code (MP = 23)');

export default function BulkUpdateSheet() {
  const {
    products, retailers, categories, productCategories, inventory, godowns, bulkUpdateMasters
  } = useDb() as any;

  const [tab, setTab] = useState<Tab>('items');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [edits, setEdits] = useState<Edits>({});
  const [active, setActive] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const [editing, setEditing] = useState<string | null>(null); // text being typed in the active cell
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [fillCol, setFillCol] = useState('');
  const [fillValue, setFillValue] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string; errors?: string[] } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(500);
  const gridRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);

  // ------------------------------------------------------------------ sheet definitions
  const categoryOptions = useMemo(() => [{ value: '', label: '— None —' }, ...(categories || [])
    .slice().sort((a: any, b: any) => a.name.localeCompare(b.name)).map((c: any) => ({ value: c.id, label: c.name }))], [categories]);

  const catIdsByProduct = useMemo(() => {
    const m = new Map<string, string[]>();
    (productCategories || []).forEach((pc: any) => { const a = m.get(pc.product_id) || []; a.push(pc.category_id); m.set(pc.product_id, a); });
    return m;
  }, [productCategories]);
  const catName = useMemo(() => new Map((categories || []).map((c: any) => [c.id, c.name])), [categories]);

  const sheet = useMemo((): { cols: Col[]; rows: SheetRow[]; hint: string } => {
    if (tab === 'items') {
      const cols: Col[] = [
        { key: 'name', label: 'Item name', type: 'text', width: 300, validate: vRequired },
        { key: 'brand', label: 'Brand', type: 'text', width: 140 },
        {
          key: 'category', label: 'Category', type: 'select', width: 170, options: categoryOptions,
          lockedFor: row => (row.meta?.catCount || 0) > 1
        },
        { key: 'mrp', label: 'MRP (₹)', type: 'number', width: 90, validate: vNumber, align: 'right' },
        { key: 'selling_price', label: 'Selling rate / pack (₹)', type: 'number', width: 150, validate: vNumberReq, align: 'right' },
        { key: 'purchase_price', label: 'Purchase rate / pack (₹)', type: 'number', width: 160, validate: vNumber, align: 'right' },
        { key: 'gst_percent', label: 'GST', type: 'select', width: 80, options: GST_OPTIONS },
        { key: 'hsn', label: 'HSN', type: 'text', width: 100 },
        { key: 'units_per_box_carton', label: 'Pcs / pack', type: 'int', width: 90, validate: vIntMin1, align: 'right' },
        { key: 'trading_unit', label: 'Pack unit', type: 'select', width: 100, options: UNIT_OPTIONS },
        { key: 'barcode', label: 'Barcode', type: 'text', width: 140 },
        { key: 'min_stock_level', label: 'Min stock (pcs)', type: 'int', width: 120, validate: vInt, align: 'right' },
        { key: 'active', label: 'Active', type: 'bool', width: 70, options: YES_NO }
      ];
      const rows = (products || []).map((p: any) => {
        const ids = catIdsByProduct.get(p.id) || [];
        const values: Record<string, string> = {
          name: str(p.name), brand: str(p.brand),
          category: ids.length === 1 ? ids[0] : ids.length === 0 ? '' : `__many__`,
          mrp: str(p.mrp), selling_price: str(p.selling_price), purchase_price: str(p.purchase_price),
          gst_percent: str(p.gst_percent ?? 0), hsn: str(p.hsn), units_per_box_carton: str(p.units_per_box_carton || 1),
          trading_unit: str(p.trading_unit || 'Box'), barcode: str(p.barcode), min_stock_level: str(p.min_stock_level ?? ''),
          active: yesNo(p.active)
        };
        return {
          id: p.id, values,
          meta: { catCount: ids.length, catLabel: ids.map(id => catName.get(id) || '').filter(Boolean).join(', ') },
          search: `${p.name} ${p.brand} ${p.hsn} ${p.barcode} ${p.mrp} ${p.product_code || ''}`
        };
      });
      return { cols, rows, hint: 'Rates are per pack (box / carton). Items in more than one category keep their categories; change those in Item Master.' };
    }
    if (tab === 'parties') {
      const cols: Col[] = [
        { key: 'retailer_code', label: 'Code', type: 'readonly', width: 100 },
        { key: 'shop_name', label: 'Party name', type: 'text', width: 260, validate: vRequired },
        { key: 'owner_name', label: 'Owner', type: 'text', width: 150 },
        { key: 'mobile', label: 'Mobile', type: 'text', width: 130, validate: vMobile },
        { key: 'city', label: 'City', type: 'text', width: 120 },
        { key: 'address', label: 'Address', type: 'text', width: 220 },
        { key: 'gstin', label: 'GSTIN', type: 'text', width: 160, validate: vGstin },
        { key: 'state_code', label: 'State code', type: 'text', width: 90, validate: vState },
        { key: 'credit_limit', label: 'Credit limit (₹)', type: 'number', width: 120, validate: vNumber, align: 'right' },
        { key: 'outstanding', label: 'Balance (₹)', type: 'readonly', width: 110, align: 'right' },
        { key: 'active', label: 'Active', type: 'bool', width: 70, options: YES_NO }
      ];
      const rows = (retailers || []).filter((r: any) => !isWalkInRetailerId(r.id)).map((r: any) => ({
        id: r.id,
        values: {
          retailer_code: str(r.retailer_code), shop_name: str(r.shop_name), owner_name: str(r.owner_name), mobile: str(r.mobile),
          city: str(r.city), address: str(r.address), gstin: str(r.gstin), state_code: str(r.state_code),
          credit_limit: str(r.credit_limit ?? 0), outstanding: str(Math.round((Number(r.outstanding) || 0) * 100) / 100), active: yesNo(r.active)
        },
        search: `${r.shop_name} ${r.owner_name} ${r.retailer_code} ${r.city} ${r.mobile} ${r.gstin || ''}`
      }));
      return { cols, rows, hint: 'Balance is changed only through bills and payments, so it cannot be edited here.' };
    }
    if (tab === 'categories') {
      const count = new Map<string, number>();
      (productCategories || []).forEach((pc: any) => count.set(pc.category_id, (count.get(pc.category_id) || 0) + 1));
      const cols: Col[] = [
        { key: 'name', label: 'Category name', type: 'text', width: 260, validate: vRequired },
        { key: 'description', label: 'Description', type: 'text', width: 380 },
        { key: 'items', label: 'Items', type: 'readonly', width: 80, align: 'right' },
        { key: 'active', label: 'Active', type: 'bool', width: 70, options: YES_NO }
      ];
      const rows = (categories || []).map((c: any) => ({
        id: c.id,
        values: { name: str(c.name), description: str(c.description), items: String(count.get(c.id) || 0), active: yesNo(c.active) },
        search: `${c.name} ${c.description || ''}`
      }));
      return { cols, rows, hint: 'Two categories cannot have the same name.' };
    }
    if (tab === 'brands') {
      const count = new Map<string, number>();
      (products || []).forEach((p: any) => { const b = str(p.brand).trim(); if (b) count.set(b, (count.get(b) || 0) + 1); });
      const cols: Col[] = [
        { key: 'brand', label: 'Brand name', type: 'text', width: 300, validate: vRequired },
        { key: 'items', label: 'Items', type: 'readonly', width: 80, align: 'right' }
      ];
      const rows = Array.from(count.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([b, n]) => ({
        id: `brand:${b}`, values: { brand: b, items: String(n) }, search: b, meta: { from: b }
      }));
      return { cols, rows, hint: 'Renaming a brand changes it on all its items. Give two brands the same name to merge them.' };
    }
    // stock
    const gList = (godowns || []).filter((g: any) => g.status !== 'Inactive');
    const defG = gList.find((g: any) => g.is_default) || gList[0];
    const gName = new Map(gList.map((g: any) => [g.id, g.name]));
    const cols: Col[] = [
      { key: 'name', label: 'Item', type: 'readonly', width: 300 },
      { key: 'mrp', label: 'MRP (₹)', type: 'readonly', width: 80, align: 'right' },
      { key: 'godown', label: 'Godown', type: 'readonly', width: 150 },
      {
        key: 'qty', label: 'Stock (pcs)', type: 'int', width: 110, align: 'right',
        validate: (v, row) => vInt(v) || (v.trim() === '' ? 'Required' : Number(v) < (row.meta?.reserved || 0) ? `Not below ${row.meta.reserved} (kept for orders)` : null)
      },
      { key: 'reserved', label: 'Kept for orders', type: 'readonly', width: 120, align: 'right' },
      { key: 'pack', label: 'Pcs / pack', type: 'readonly', width: 90, align: 'right' }
    ];
    const rows: SheetRow[] = [];
    const seen = new Set<string>();
    (products || []).filter((p: any) => p.active !== false).forEach((p: any) => {
      const invs = (inventory || []).filter((i: any) => i.product_id === p.id);
      const list = invs.length ? invs : [{ product_id: p.id, godown_id: defG?.id, physical_qty: 0, reserved_qty: 0 }];
      list.forEach((i: any) => {
        const gid = i.godown_id || defG?.id || '';
        const id = `${p.id}::${gid}`;
        if (seen.has(id)) return;
        seen.add(id);
        rows.push({
          id,
          values: {
            name: str(p.name), mrp: str(p.mrp), godown: str(gName.get(gid) || 'Main Godown'),
            qty: String(Math.round(Number(i.physical_qty) || 0)), reserved: String(Math.round(Number(i.reserved_qty) || 0)),
            pack: str(p.units_per_box_carton || 1)
          },
          meta: { productId: p.id, godownId: gid, reserved: Math.round(Number(i.reserved_qty) || 0) },
          search: `${p.name} ${p.brand} ${p.barcode} ${p.mrp} ${gName.get(gid) || ''}`
        });
      });
    });
    return { cols, rows, hint: 'Stock is in pieces. Each change is saved as a stock adjustment ("Bulk stock update") so it shows in the item history.' };
  }, [tab, products, retailers, categories, productCategories, inventory, godowns, categoryOptions, catIdsByProduct, catName]);

  const { cols } = sheet;
  const rows = useMemo(() => {
    const q = deferredQuery.trim();
    return q ? sheet.rows.filter(r => matchWords(q, r.search)) : sheet.rows;
  }, [sheet.rows, deferredQuery]);
  const rowById = useMemo(() => new Map(sheet.rows.map(r => [r.id, r])), [sheet.rows]);

  // ------------------------------------------------------------------ edit state helpers
  const valueOf = useCallback((row: SheetRow, key: string) => edits[row.id]?.[key] ?? row.values[key] ?? '', [edits]);
  const isLocked = (row: SheetRow, col: Col) => col.type === 'readonly' || !!col.lockedFor?.(row);
  const errorOf = (row: SheetRow, col: Col) => (col.validate ? col.validate(valueOf(row, col.key), row) : null);

  const setCell = useCallback((rowId: string, key: string, value: string) => {
    setEdits(prev => {
      const row = rowById.get(rowId);
      const original = row?.values[key] ?? '';
      const next = { ...prev };
      const r = { ...(next[rowId] || {}) };
      if (value === original) delete r[key]; else r[key] = value;
      if (Object.keys(r).length) next[rowId] = r; else delete next[rowId];
      return next;
    });
  }, [rowById]);

  const changedCount = useMemo(() => Object.values(edits).reduce((s, r) => s + Object.keys(r).length, 0), [edits]);
  const invalidCount = useMemo(() => {
    let n = 0;
    Object.keys(edits).forEach(id => {
      const row = rowById.get(id);
      if (!row) return;
      cols.forEach(c => { if (edits[id][c.key] !== undefined && errorOf(row, c)) n++; });
    });
    return n;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edits, rowById, cols]);

  // Unsaved changes: warn before leaving the page
  useEffect(() => {
    if (changedCount === 0) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [changedCount]);

  const switchTab = (t: Tab) => {
    if (t === tab) return;
    if (changedCount > 0 && !window.confirm(`${changedCount} change(s) are not saved. Switch and lose them?`)) return;
    setTab(t); setEdits({}); setSelected(new Set()); setActive({ r: 0, c: 0 }); setEditing(null); setQuery(''); setNotice(null); setFillCol(''); setFillValue('');
    gridRef.current?.scrollTo({ top: 0 });
  };

  // ------------------------------------------------------------------ grid size / virtual rows
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 5);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + 5);
  const totalW = NUM_W + CHECK_W + cols.reduce((s, c) => s + c.width, 0);
  const colLeft = useMemo(() => { const out: number[] = []; let x = NUM_W + CHECK_W; cols.forEach(c => { out.push(x); x += c.width; }); return out; }, [cols]);

  const scrollToCell = (r: number, c: number) => {
    const el = gridRef.current;
    if (!el) return;
    const top = r * ROW_H, bottom = top + ROW_H, headH = ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight - headH) el.scrollTop = bottom - el.clientHeight + headH;
    const left = colLeft[c], right = left + cols[c].width;
    if (left < el.scrollLeft + NUM_W + CHECK_W) el.scrollLeft = Math.max(0, left - NUM_W - CHECK_W);
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  };

  const move = (dr: number, dc: number) => {
    setActive(a => {
      const r = Math.max(0, Math.min(rows.length - 1, a.r + dr));
      const c = Math.max(0, Math.min(cols.length - 1, a.c + dc));
      requestAnimationFrame(() => scrollToCell(r, c));
      return { r, c };
    });
  };

  // ------------------------------------------------------------------ editing
  const startEdit = (initial?: string) => {
    const row = rows[active.r];
    const col = cols[active.c];
    if (!row || !col || isLocked(row, col)) return;
    setEditing(initial !== undefined ? initial : valueOf(row, col.key));
  };
  const commit = (dr = 0, dc = 0) => {
    const row = rows[active.r];
    const col = cols[active.c];
    if (editing !== null && row && col) setCell(row.id, col.key, editing.trim() === '' && col.type !== 'text' ? '' : editing);
    setEditing(null);
    if (dr || dc) move(dr, dc);
    requestAnimationFrame(() => gridRef.current?.focus());
  };
  const cancel = () => { setEditing(null); requestAnimationFrame(() => gridRef.current?.focus()); };

  useEffect(() => {
    if (editing !== null) requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (el instanceof HTMLInputElement) { const n = el.value.length; el.setSelectionRange(n, n); }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing !== null, active.r, active.c]);

  const onGridKey = (e: React.KeyboardEvent) => {
    if (editing !== null) return; // the cell editor handles its own keys
    const row = rows[active.r];
    const col = cols[active.c];
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1, 0); }
    else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); move(0, 1); }
    else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) { e.preventDefault(); move(0, -1); }
    else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && row && col && !isLocked(row, col) && col.type !== 'select' && col.type !== 'bool') {
      e.preventDefault(); setCell(row.id, col.key, '');
    }
    else if (e.key === ' ' && row) { e.preventDefault(); toggleRow(row.id); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && row && col && !isLocked(row, col)) {
      if (col.type === 'select' || col.type === 'bool') { e.preventDefault(); startEdit(); }
      else { e.preventDefault(); startEdit(e.key); }
    }
  };

  // ------------------------------------------------------------------ selection + fill
  const toggleRow = (id: string) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShownSelected = rows.length > 0 && rows.every(r => selected.has(r.id));
  const toggleAllShown = () => setSelected(prev => {
    const n = new Set(prev);
    if (allShownSelected) rows.forEach(r => n.delete(r.id)); else rows.forEach(r => n.add(r.id));
    return n;
  });
  const editableCols = cols.filter(c => c.type !== 'readonly');
  const fillDef = cols.find(c => c.key === fillCol);
  const applyFill = () => {
    if (!fillDef) return;
    let skipped = 0;
    selected.forEach(id => {
      const row = rowById.get(id);
      if (!row) return;
      if (isLocked(row, fillDef)) { skipped++; return; }
      setCell(id, fillDef.key, fillValue);
    });
    setNotice({ tone: 'ok', text: `Value put in ${selected.size - skipped} row(s)${skipped ? `, ${skipped} skipped (locked)` : ''}. Press Save changes to keep it.` });
  };

  // ------------------------------------------------------------------ save
  const save = () => {
    if (changedCount === 0 || invalidCount > 0) return;
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const payload: any = {};
    const ids = Object.keys(edits);
    if (tab === 'items') {
      payload.products = ids.map(id => {
        const e = edits[id];
        const updates: any = {};
        Object.entries(e).forEach(([k, v]) => {
          if (k === 'category') return;
          if (k === 'active') updates.active = v === 'Yes';
          else if (['mrp', 'selling_price', 'purchase_price', 'gst_percent'].includes(k)) updates[k] = num(v) ?? 0;
          else if (k === 'units_per_box_carton') updates.units_per_box_carton = Math.max(1, Number(v) || 1);
          else if (k === 'min_stock_level') updates.min_stock_level = num(v);
          else updates[k] = v.trim();
        });
        return { id, updates, ...(e.category !== undefined ? { categoryId: e.category || null } : {}) };
      });
    } else if (tab === 'parties') {
      payload.retailers = ids.map(id => {
        const updates: any = {};
        Object.entries(edits[id]).forEach(([k, v]) => {
          if (k === 'active') updates.active = v === 'Yes';
          else if (k === 'credit_limit') updates.credit_limit = num(v) ?? 0;
          else if (k === 'gstin') updates.gstin = v.trim().toUpperCase();
          else updates[k] = v.trim();
        });
        return { id, updates };
      });
    } else if (tab === 'categories') {
      payload.categories = ids.map(id => {
        const updates: any = {};
        Object.entries(edits[id]).forEach(([k, v]) => { if (k === 'active') updates.active = v === 'Yes'; else updates[k] = v.trim(); });
        return { id, updates };
      });
    } else if (tab === 'brands') {
      payload.brandRenames = ids.map(id => ({ from: rowById.get(id)!.meta.from, to: edits[id].brand }));
    } else {
      payload.stock = ids.map(id => { const m = rowById.get(id)!.meta; return { productId: m.productId, godownId: m.godownId, newQty: Number(edits[id].qty) }; });
    }
    const res = bulkUpdateMasters(payload);
    setEdits({});
    setEditing(null);
    setNotice(res.errors.length
      ? { tone: 'error', text: `${res.saved} saved, ${res.errors.length} could not be saved:`, errors: res.errors }
      : { tone: 'ok', text: `${res.saved} row(s) saved.` });
  };

  const undoAll = () => {
    if (changedCount > 0 && !window.confirm(`Undo all ${changedCount} change(s)?`)) return;
    setEdits({}); setEditing(null); setNotice(null);
  };

  // ------------------------------------------------------------------ render
  const activeRow = rows[active.r];
  const activeCol = cols[active.c];
  const activeError = activeRow && activeCol ? errorOf(activeRow, activeCol) : null;

  const displayOf = (row: SheetRow, col: Col) => {
    const v = valueOf(row, col.key);
    if (col.key === 'category' && v === '__many__') return row.meta?.catLabel || 'Several';
    if (col.type === 'select' && col.options) return col.options.find(o => o.value === v)?.label ?? v;
    return v;
  };

  const editor = (row: SheetRow, col: Col) => {
    const common = 'absolute inset-0 w-full h-full px-2 text-sm outline-none border-2 border-indigo-600 bg-white';
    if ((col.type === 'select' || col.type === 'bool') && col.options) {
      return (
        <select ref={el => { inputRef.current = el; }} value={editing ?? ''} className={common}
          onChange={e => { setCell(row.id, col.key, e.target.value); setEditing(null); requestAnimationFrame(() => gridRef.current?.focus()); }}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } else if (e.key === 'Tab') { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); } }}
          onBlur={() => setEditing(null)}>
          {col.key === 'category' && editing === '__many__' && <option value="__many__">{row.meta?.catLabel}</option>}
          {col.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    return (
      <input ref={el => { inputRef.current = el; }} value={editing ?? ''} onChange={e => setEditing(e.target.value)}
        inputMode={col.type === 'number' ? 'decimal' : col.type === 'int' ? 'numeric' : undefined}
        className={`${common} ${col.align === 'right' ? 'text-right' : ''}`}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); commit(e.shiftKey ? -1 : 1, 0); }
          else if (e.key === 'Tab') { e.preventDefault(); commit(0, e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
          else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') ) { e.preventDefault(); commit(e.key === 'ArrowDown' ? 1 : -1, 0); }
        }}
        onBlur={() => { if (editing !== null) commit(); }} />
    );
  };

  return (
    <div className="flex flex-col gap-3 h-[calc(100dvh-7rem)] min-h-[480px]">
      {/* Title + tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Bulk Update</h1>
          <p className="text-sm text-slate-600">Edit many records like an Excel sheet. Changes are saved only when you press Save changes.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={undoAll} disabled={changedCount === 0}
            className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 disabled:opacity-40">
            Undo all
          </button>
          <button type="button" onClick={save} disabled={changedCount === 0 || invalidCount > 0}
            title={invalidCount > 0 ? 'Fix the red cells first' : ''}
            className="h-10 px-5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-sm font-bold disabled:opacity-40">
            Save changes{changedCount ? ` (${changedCount})` : ''}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" className="flex rounded-lg border border-slate-300 bg-white overflow-hidden">
          {TABS.map(t => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => switchTab(t.key)}
              className={`h-10 px-4 text-sm font-semibold border-r border-slate-200 last:border-0 ${tab === t.key ? 'bg-indigo-700 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <input type="search" value={query} onChange={e => { setQuery(e.target.value); setActive({ r: 0, c: active.c }); gridRef.current?.scrollTo({ top: 0 }); }}
          placeholder={`Search ${TABS.find(t => t.key === tab)!.label.toLowerCase()}...`}
          className="h-10 flex-1 min-w-[220px] px-3 rounded-lg border border-slate-300 bg-white text-sm outline-none focus:border-indigo-600" />
        <span className="text-sm text-slate-600">{rows.length.toLocaleString('en-IN')} of {sheet.rows.length.toLocaleString('en-IN')} rows</span>
      </div>

      {/* Fill selected rows */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2 text-sm">
          <strong className="text-indigo-900">{selected.size} row(s) selected</strong>
          <span className="text-slate-600">Set</span>
          <select value={fillCol} onChange={e => { setFillCol(e.target.value); setFillValue(''); }} className="h-9 px-2 rounded-lg border border-slate-300 bg-white">
            <option value="">Choose column</option>
            {editableCols.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
          <span className="text-slate-600">to</span>
          {fillDef?.options ? (
            <select value={fillValue} onChange={e => setFillValue(e.target.value)} className="h-9 px-2 rounded-lg border border-slate-300 bg-white">
              <option value="" disabled>Choose value</option>
              {fillDef.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <input value={fillValue} onChange={e => setFillValue(e.target.value)} disabled={!fillDef} placeholder="Value"
              className="h-9 w-40 px-2 rounded-lg border border-slate-300 bg-white disabled:bg-slate-100" />
          )}
          <button type="button" onClick={applyFill} disabled={!fillDef || (!!fillDef.options && fillValue === '' && fillDef.key !== 'category')}
            className="h-9 px-4 rounded-lg bg-indigo-700 text-white font-semibold disabled:opacity-40">
            Set for selected
          </button>
          <button type="button" onClick={() => setSelected(new Set())} className="h-9 px-3 rounded-lg text-indigo-800 underline font-semibold">Clear selection</button>
        </div>
      )}

      {notice && (
        <div role="status" className={`rounded-lg px-3 py-2 text-sm border ${notice.tone === 'ok' ? 'bg-green-50 border-green-200 text-green-900' : 'bg-red-50 border-red-200 text-red-900'}`}>
          <div className="flex justify-between gap-3"><span className="font-semibold">{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs underline">Close</button></div>
          {notice.errors && <ul className="mt-1 list-disc pl-5 max-h-32 overflow-y-auto">{notice.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
        </div>
      )}

      {/* Formula-bar style line: which cell, and why it is red */}
      <div className="flex items-center gap-3 text-xs text-slate-600 min-h-5">
        {activeRow && activeCol && (
          <>
            <span className="font-mono bg-white border border-slate-300 rounded px-2 py-0.5 text-slate-800 whitespace-nowrap">
              Row {active.r + 1} · {activeCol.label}
            </span>
            {activeError ? <span className="text-red-700 font-semibold">{activeError}</span>
              : activeCol.type === 'readonly' || (activeCol.lockedFor?.(activeRow)) ? <span>This cell cannot be changed here.</span>
              : <span>Type to change · Enter = next row · Tab = next column · Esc = cancel · Space = tick row</span>}
          </>
        )}
        <span className="ml-auto">{sheet.hint}</span>
      </div>

      {/* The sheet */}
      <div ref={gridRef} tabIndex={0} onKeyDown={onGridKey} onScroll={e => setScrollTop((e.target as HTMLDivElement).scrollTop)}
        className="relative flex-1 min-h-0 overflow-auto bg-white border border-slate-300 rounded-lg outline-none focus:ring-2 focus:ring-indigo-200 select-none"
        aria-label="Bulk update sheet" role="grid" aria-rowcount={rows.length}>
        <div style={{ width: totalW, height: (rows.length + 1) * ROW_H }} className="relative">
          {/* header */}
          <div className="sticky top-0 z-20 flex bg-slate-100 border-b border-slate-300 text-xs font-bold text-slate-700" style={{ width: totalW, height: ROW_H }}>
            <div className="sticky left-0 z-30 bg-slate-200 border-r border-slate-300 flex items-center justify-center" style={{ width: NUM_W }}>#</div>
            <div className="sticky z-30 bg-slate-200 border-r border-slate-300 flex items-center justify-center" style={{ width: CHECK_W, left: NUM_W }}>
              <input type="checkbox" aria-label="Tick all rows shown" checked={allShownSelected} onChange={toggleAllShown} className="w-4 h-4" />
            </div>
            {cols.map((c, ci) => (
              <div key={c.key} className={`flex items-center px-2 border-r border-slate-300 ${c.align === 'right' ? 'justify-end' : ''} ${ci === active.c ? 'bg-indigo-100 text-indigo-900' : ''}`}
                style={{ width: c.width }} title={c.label}>
                <span className="truncate">{c.label}</span>
              </div>
            ))}
          </div>

          {rows.length === 0 && <div className="absolute left-0 right-0 text-center text-sm text-slate-500" style={{ top: ROW_H * 2 }}>No rows match.</div>}

          {rows.slice(first, last).map((row, k) => {
            const r = first + k;
            const isSel = selected.has(row.id);
            return (
              <div key={row.id} className={`absolute left-0 flex border-b border-slate-200 text-sm ${isSel ? 'bg-indigo-50/60' : ''}`}
                style={{ top: (r + 1) * ROW_H, height: ROW_H, width: totalW }} role="row">
                <div className={`sticky left-0 z-10 border-r border-slate-300 flex items-center justify-center text-xs ${r === active.r ? 'bg-indigo-100 text-indigo-900 font-bold' : 'bg-slate-100 text-slate-500'}`} style={{ width: NUM_W }}>{r + 1}</div>
                <div className="sticky z-10 bg-white border-r border-slate-300 flex items-center justify-center" style={{ width: CHECK_W, left: NUM_W }}>
                  <input type="checkbox" aria-label={`Tick row ${r + 1}`} checked={isSel} onChange={() => toggleRow(row.id)} className="w-4 h-4" />
                </div>
                {cols.map((col, c) => {
                  const isActive = r === active.r && c === active.c;
                  const changed = edits[row.id]?.[col.key] !== undefined;
                  const err = changed ? errorOf(row, col) : null;
                  const locked = isLocked(row, col);
                  return (
                    <div key={col.key} role="gridcell"
                      onMouseDown={() => { if (editing !== null && !isActive) commit(); setActive({ r, c }); }}
                      onDoubleClick={() => { setActive({ r, c }); if (!locked) setEditing(valueOf(row, col.key)); }}
                      className={`relative flex items-center px-2 border-r border-slate-200 overflow-hidden
                        ${col.align === 'right' ? 'justify-end text-right' : ''}
                        ${err ? 'bg-red-100 text-red-900' : changed ? 'bg-amber-100' : locked ? 'bg-slate-50 text-slate-500' : ''}
                        ${isActive ? 'outline outline-2 -outline-offset-2 outline-indigo-600 z-[5]' : ''}`}
                      style={{ width: col.width }} title={err || displayOf(row, col)}>
                      {isActive && editing !== null ? editor(row, col) : <span className="truncate">{displayOf(row, col)}</span>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
