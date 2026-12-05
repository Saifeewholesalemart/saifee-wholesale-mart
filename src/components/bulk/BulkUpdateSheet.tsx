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
  // Frozen columns stay on the left while scrolling sideways (like Excel's Freeze Panes)
  const DEFAULT_FREEZE: Record<Tab, number> = { items: 1, parties: 2, categories: 1, brands: 1, stock: 1 };
  const [freeze, setFreeze] = useState<number>(1);
  // Full screen: the sheet covers the whole window (menu hidden)
  const [full, setFull] = useState(false);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [edits, setEdits] = useState<Edits>({});
  // Rows added with "+ Add ..." (saved as new records when Save changes is pressed)
  const [newRows, setNewRows] = useState<SheetRow[]>([]);
  const newCounter = useRef(0);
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
        { key: 'party_group', label: 'Party group', type: 'text', width: 150 },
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
          party_group: str(r.party_group), city: str(r.city), address: str(r.address), gstin: str(r.gstin), state_code: str(r.state_code),
          credit_limit: str(r.credit_limit ?? 0), outstanding: str(Math.round((Number(r.outstanding) || 0) * 100) / 100), active: yesNo(r.active)
        },
        search: `${r.shop_name} ${r.owner_name} ${r.retailer_code} ${r.city} ${r.party_group || ''} ${r.mobile} ${r.gstin || ''}`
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
  const allRows = useMemo(() => [...newRows, ...sheet.rows], [newRows, sheet.rows]);
  // Search looks at every column (name, city, mobile, address, GSTIN, rates...), including unsaved edits
  const rows = useMemo(() => {
    const q = deferredQuery.trim();
    const g = tab === 'parties' ? groupFilter : '';
    if (!q && !g) return allRows;
    return allRows.filter(r => {
      if (r.id.startsWith('new:')) return true; // rows being added stay visible
      if (g) {
        const pg = (edits[r.id]?.party_group ?? r.values.party_group ?? '').trim();
        if (g === '__none__' ? pg !== '' : pg.toLowerCase() !== g.toLowerCase()) return false;
      }
      if (!q) return true;
      const vals = cols.map(c => {
        const v = edits[r.id]?.[c.key] ?? r.values[c.key] ?? '';
        if (c.key === 'category' && v === '__many__') return r.meta?.catLabel || '';
        return c.options ? (c.options.find(o => o.value === v)?.label ?? v) : v;
      });
      return matchWords(q, r.search, ...vals);
    });
  }, [allRows, deferredQuery, cols, edits, tab, groupFilter]);
  const groupNames = useMemo(() => {
    const m = new Map<string, string>();
    (retailers || []).forEach((r: any) => { const g = String(r.party_group || '').trim(); if (g && !m.has(g.toLowerCase())) m.set(g.toLowerCase(), g); });
    Object.values(edits).forEach((e: any) => { const g = String(e?.party_group || '').trim(); if (g && !m.has(g.toLowerCase())) m.set(g.toLowerCase(), g); });
    return Array.from(m.values()).sort((a, b) => a.localeCompare(b));
  }, [retailers, edits]);
  const rowById = useMemo(() => new Map(allRows.map(r => [r.id, r])), [allRows]);
  const isNewRow = (row: SheetRow) => row.id.startsWith('new:');

  // ------------------------------------------------------------------ edit state helpers
  const valueOf = useCallback((row: SheetRow, key: string) => edits[row.id]?.[key] ?? row.values[key] ?? '', [edits]);
  const isLocked = (row: SheetRow, col: Col) => col.type === 'readonly' || !!col.lockedFor?.(row);
  const errorOf = (row: SheetRow, col: Col) => {
    const v = valueOf(row, col.key);
    if (col.options && !(col.key === 'category' && v === '__many__') && !col.options.some(o => o.value === v)) {
      const names = col.options.map(o => o.value === '' ? 'blank (none)' : o.label);
      return `Type one of: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ' …' : ''}`;
    }
    return col.validate ? col.validate(v, row) : null;
  };
  /** Text typed in a list column (GST, category, unit, Yes/No) → the stored value */
  const resolveTyped = (col: Col, text: string) => {
    if (!col.options) return text;
    const t = text.trim().toLowerCase().replace(/\s*%$/, '');
    if (col.type === 'bool') {
      if (['y', 'yes', '1', 'true', 'active', 'on'].includes(t)) return 'Yes';
      if (['n', 'no', '0', 'false', 'inactive', 'off'].includes(t)) return 'No';
      return text.trim();
    }
    if (t === '' && col.options.some(o => o.value === '')) return '';
    const norm = (x: string) => x.trim().toLowerCase().replace(/\s*%$/, '');
    const hit = col.options.find(o => norm(o.value) === t || norm(o.label) === t)
      || (Number.isFinite(Number(t)) ? col.options.find(o => Number(o.value) === Number(t)) : undefined);
    return hit ? hit.value : text.trim();
  };
  /** What the cell editor starts with: names for lists, plain numbers for GST */
  const editTextOf = (row: SheetRow, col: Col) => {
    const v = valueOf(row, col.key);
    if (!col.options || col.type === 'bool' || col.key === 'gst_percent') return v;
    return col.options.find(o => o.value === v && o.value !== '')?.label ?? (v === '' ? '' : v);
  };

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

  const changedCount = useMemo(() => Object.entries(edits).reduce((s, [id, r]) => s + (id.startsWith('new:') ? 0 : Object.keys(r).length), 0) + newRows.length, [edits, newRows]);
  const invalidCount = useMemo(() => {
    let n = 0;
    Object.keys(edits).forEach(id => {
      const row = rowById.get(id);
      if (!row || isNewRow(row)) return;
      cols.forEach(c => { if (edits[id][c.key] !== undefined && errorOf(row, c)) n++; });
    });
    newRows.forEach(row => cols.forEach(c => { if (c.type !== 'readonly' && errorOf(row, c)) n++; }));
    return n;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edits, rowById, cols, newRows]);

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
    setTab(t); setFreeze(DEFAULT_FREEZE[t]); setEdits({}); setNewRows([]); setSelected(new Set()); setActive({ r: 0, c: 0 }); setEditing(null); setQuery(''); setGroupFilter(''); setNotice(null); setFillCol(''); setFillValue('');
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
  const frozenN = Math.min(freeze, cols.length - 1);
  const frozenRight = NUM_W + CHECK_W + cols.slice(0, frozenN).reduce((s, c) => s + c.width, 0);

  const scrollToCell = (r: number, c: number) => {
    const el = gridRef.current;
    if (!el) return;
    const top = r * ROW_H, bottom = top + ROW_H, headH = ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight - headH) el.scrollTop = bottom - el.clientHeight + headH;
    if (c < frozenN) return; // frozen columns are always in view
    const left = colLeft[c], right = left + cols[c].width;
    if (left < el.scrollLeft + frozenRight) el.scrollLeft = Math.max(0, left - frozenRight);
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
    setEditing(initial !== undefined ? initial : editTextOf(row, col));
  };
  const commit = (dr = 0, dc = 0) => {
    const row = rows[active.r];
    const col = cols[active.c];
    if (editing !== null && row && col) setCell(row.id, col.key, col.options ? resolveTyped(col, editing) : editing.trim() === '' && col.type !== 'text' ? '' : editing);
    setEditing(null);
    if (dr || dc) move(dr, dc);
    gridRef.current?.focus(); // at once, so fast typing after Tab / Enter is not lost
  };
  const cancel = () => { setEditing(null); gridRef.current?.focus(); };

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
      e.preventDefault(); startEdit(e.key);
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

  // ------------------------------------------------------------------ add new rows
  const ADD_LABEL: Partial<Record<Tab, string>> = { items: '+ Add item', parties: '+ Add party', categories: '+ Add category' };
  const addRow = () => {
    const blank: Record<Tab, Record<string, string>> = {
      items: { name: '', brand: '', category: '', mrp: '', selling_price: '', purchase_price: '', gst_percent: '18', hsn: '',
        units_per_box_carton: '1', trading_unit: 'Box', barcode: '', min_stock_level: '', active: 'Yes' },
      parties: { retailer_code: 'New', shop_name: '', owner_name: '', mobile: '', party_group: '', city: '', address: '', gstin: '', state_code: '23',
        credit_limit: '0', outstanding: '0', active: 'Yes' },
      categories: { name: '', description: '', items: '0', active: 'Yes' },
      brands: {}, stock: {}
    };
    if (!ADD_LABEL[tab]) return;
    const row: SheetRow = { id: `new:${++newCounter.current}`, values: blank[tab], search: '', meta: { catCount: 0 } };
    setNewRows(prev => [row, ...prev]);
    const firstEditable = Math.max(0, cols.findIndex(c => c.type !== 'readonly'));
    setActive({ r: 0, c: firstEditable });
    setEditing('');
    gridRef.current?.scrollTo({ top: 0, left: 0 });
  };
  const removeNewRow = (id: string) => {
    setNewRows(prev => prev.filter(r => r.id !== id));
    setEdits(prev => { const n = { ...prev }; delete n[id]; return n; });
    setEditing(null);
  };

  // ------------------------------------------------------------------ save
  const save = () => {
    if (changedCount === 0 || invalidCount > 0) return;
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
    const payload: any = {};
    const ids = Object.keys(edits).filter(id => !id.startsWith('new:'));
    const merged = (row: SheetRow) => ({ ...row.values, ...(edits[row.id] || {}) });
    if (newRows.length) {
      if (tab === 'items') payload.newProducts = newRows.map(r => {
        const v = merged(r);
        return {
          name: v.name.trim(), brand: v.brand.trim(), categoryId: v.category || null, mrp: num(v.mrp), selling_price: num(v.selling_price),
          purchase_price: num(v.purchase_price), gst_percent: Number(v.gst_percent) || 0, hsn: v.hsn.trim(),
          units_per_box_carton: Math.max(1, Number(v.units_per_box_carton) || 1), trading_unit: v.trading_unit, barcode: v.barcode.trim(),
          min_stock_level: num(v.min_stock_level), active: v.active === 'Yes'
        };
      });
      if (tab === 'parties') payload.newRetailers = newRows.map(r => {
        const v = merged(r);
        return {
          shop_name: v.shop_name.trim(), owner_name: v.owner_name.trim(), mobile: v.mobile.trim(), party_group: (v.party_group || '').trim(), city: v.city.trim(), address: v.address.trim(),
          gstin: v.gstin.trim().toUpperCase(), state_code: v.state_code.trim(), credit_limit: num(v.credit_limit) ?? 0, active: v.active === 'Yes'
        };
      });
      if (tab === 'categories') payload.newCategories = newRows.map(r => {
        const v = merged(r);
        return { name: v.name.trim(), description: v.description.trim(), active: v.active === 'Yes' };
      });
    }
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
    setNewRows([]);
    setEditing(null);
    setNotice(res.errors.length
      ? { tone: 'error', text: `${res.saved} saved, ${res.errors.length} could not be saved:`, errors: res.errors }
      : { tone: 'ok', text: `${res.saved} row(s) saved.` });
  };

  const undoAll = () => {
    if (changedCount > 0 && !window.confirm(`Undo all ${changedCount} change(s)?`)) return;
    setEdits({}); setNewRows([]); setEditing(null); setNotice(null);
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
    return (
      <input ref={el => { inputRef.current = el; }} value={editing ?? ''} onChange={e => setEditing(e.target.value)}
        inputMode={col.type === 'number' || col.key === 'gst_percent' ? 'decimal' : col.type === 'int' ? 'numeric' : undefined}
        list={col.key === 'party_group' ? 'bulk-list-party_group' : col.options && col.type === 'select' && col.key !== 'gst_percent' ? `bulk-list-${col.key}` : undefined}
        autoComplete="off"
        autoFocus
        onFocus={e => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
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
    <div className={full ? "fixed inset-0 z-[60] bg-slate-50 p-3 flex flex-col gap-2" : "flex flex-col gap-3 h-[calc(100dvh-7rem)] min-h-[480px]"}>
      {/* Typing hints for list columns (category names, units) */}
      {cols.filter(c => c.options && c.type === 'select' && c.key !== 'gst_percent').map(c => (
        <datalist key={c.key} id={`bulk-list-${c.key}`}>
          {c.options!.filter(o => o.value !== '').map(o => <option key={o.value} value={o.label} />)}
        </datalist>
      ))}

      {tab === 'parties' && (
        <datalist id="bulk-list-party_group">{groupNames.map(g => <option key={g} value={g} />)}</datalist>
      )}

      {/* Title + tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className={full ? 'text-lg font-bold text-slate-900' : 'text-2xl font-bold text-slate-900'}>Bulk Update</h1>
          <p className={full ? 'hidden' : 'text-sm text-slate-600'}>Edit many records like an Excel sheet. Changes are saved only when you press Save changes.</p>
        </div>
        <div className="flex items-center gap-2">
          {ADD_LABEL[tab] && (
            <button type="button" onClick={addRow}
              className="h-10 px-4 rounded-lg border border-emerald-600 bg-emerald-50 text-sm font-bold text-emerald-800 hover:bg-emerald-100">
              {ADD_LABEL[tab]}
            </button>
          )}
          <button type="button" onClick={() => setFull(f => !f)}
            className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700"
            title={full ? 'Show the menu again' : 'Hide the menu and use the whole screen'}>
            {full ? 'Exit full screen' : 'Full screen'}
          </button>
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
        {tab === 'parties' && (
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <span className="font-semibold">Group</span>
            <select value={groupFilter} onChange={e => { setGroupFilter(e.target.value); setActive({ r: 0, c: active.c }); gridRef.current?.scrollTo({ top: 0 }); }}
              className="h-10 px-2 rounded-lg border border-slate-300 bg-white text-sm max-w-[180px]">
              <option value="">All groups</option>
              <option value="__none__">No group</option>
              {groupNames.map(g => <option key={g} value={g}>{g}</option>)}
            </select>
          </label>
        )}
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <span className="font-semibold">Freeze</span>
          <select value={freeze} onChange={e => setFreeze(Number(e.target.value))} className="h-10 px-2 rounded-lg border border-slate-300 bg-white text-sm">
            <option value={0}>No columns</option>
            {cols.slice(0, Math.min(5, cols.length - 1)).map((c, i) => <option key={c.key} value={i + 1}>Up to “{c.label}”</option>)}
          </select>
        </label>
        <span className="text-sm text-slate-600">{rows.length.toLocaleString('en-IN')} of {allRows.length.toLocaleString('en-IN')} rows</span>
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
              <div key={c.key} className={`flex items-center px-2 border-r border-slate-300 ${c.align === 'right' ? 'justify-end' : ''} ${ci === active.c ? 'bg-indigo-100 text-indigo-900' : ci < frozenN ? 'bg-slate-200' : ''} ${ci < frozenN ? 'sticky z-30' : ''} ${ci === frozenN - 1 ? 'border-r-2 border-r-slate-400' : ''}`}
                style={{ width: c.width, ...(ci < frozenN ? { left: colLeft[ci] } : {}) }} title={c.label}>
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
                {isNewRow(row) ? (
                  <div className="sticky left-0 z-10 border-r border-slate-300 flex items-center justify-center gap-0.5 text-[11px] font-bold bg-emerald-100 text-emerald-800" style={{ width: NUM_W }}>
                    New
                    <button type="button" aria-label="Remove this new row" title="Remove this new row" onMouseDown={e => e.preventDefault()} onClick={() => removeNewRow(row.id)}
                      className="w-4 h-4 leading-none rounded text-emerald-900 hover:bg-emerald-200">×</button>
                  </div>
                ) : (
                  <div className={`sticky left-0 z-10 border-r border-slate-300 flex items-center justify-center text-xs ${r === active.r ? 'bg-indigo-100 text-indigo-900 font-bold' : 'bg-slate-100 text-slate-500'}`} style={{ width: NUM_W }}>{r + 1}</div>
                )}
                <div className="sticky z-10 bg-white border-r border-slate-300 flex items-center justify-center" style={{ width: CHECK_W, left: NUM_W }}>
                  <input type="checkbox" aria-label={`Tick row ${r + 1}`} checked={isSel} onChange={() => toggleRow(row.id)} className="w-4 h-4" />
                </div>
                {cols.map((col, c) => {
                  const isActive = r === active.r && c === active.c;
                  const changed = edits[row.id]?.[col.key] !== undefined;
                  const fresh = isNewRow(row);
                  const err = (changed || (fresh && col.type !== 'readonly')) ? errorOf(row, col) : null;
                  const locked = isLocked(row, col);
                  return (
                    <div key={col.key} role="gridcell"
                      onMouseDown={() => { if (editing !== null && !isActive) commit(); setActive({ r, c }); }}
                      onDoubleClick={() => { setActive({ r, c }); if (!locked) setEditing(editTextOf(row, col)); }}
                      className={`relative flex items-center px-2 border-r border-slate-200 overflow-hidden
                        ${col.align === 'right' ? 'justify-end text-right' : ''}
                        ${err ? 'bg-red-100 text-red-900' : fresh ? 'bg-emerald-50' : changed ? 'bg-amber-100' : locked ? 'bg-slate-50 text-slate-500' : c < frozenN ? (isSel ? 'bg-indigo-50' : 'bg-white') : ''}
                        ${c < frozenN ? 'sticky z-[6] font-medium' : ''} ${c === frozenN - 1 ? 'border-r-2 border-r-slate-400 shadow-[4px_0_6px_-4px_rgba(15,23,42,0.25)]' : ''}
                        ${isActive ? `outline outline-2 -outline-offset-2 outline-indigo-600 ${c < frozenN ? 'z-[7]' : 'z-[5]'}` : ''}`}
                      style={{ width: col.width, ...(c < frozenN ? { left: colLeft[c] } : {}) }} title={err || displayOf(row, col)}>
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
