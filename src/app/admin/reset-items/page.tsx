'use client';

/**
 * ONE-TIME TOOL (not in the menu). Open /admin/reset-items directly.
 * Removes every item, variant, stock and all bills, orders, purchases, payments and returns.
 * Parties, suppliers, godowns, categories and users are kept.
 * Delete this folder after use.
 */

import React, { useState } from 'react';
import { useDb } from '@/context/DbContext';
import { waitForCloudSave } from '@/lib/cloudWriteThrough';

export default function ResetItemsPage() {
  const { exportFullDatabaseBackup, wipeItemsAndHistoryKeepParties, activeCompany, products, retailers, invoices } = useDb() as any;
  const [backedUp, setBackedUp] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Record<string, number> | null>(null);
  const [cloudMsg, setCloudMsg] = useState('');
  const [err, setErr] = useState('');

  const downloadBackup = () => {
    try {
      const snap = exportFullDatabaseBackup();
      const blob = new Blob([JSON.stringify(snap)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `saifee-backup-before-wipe-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setBackedUp(true);
    } catch (e: any) {
      setErr(e?.message || 'Backup failed. Nothing was deleted.');
    }
  };

  const wipe = async () => {
    setErr('');
    setBusy(true);
    try {
      const counts = wipeItemsAndHistoryKeepParties();
      setResult(counts);
      const ok = await waitForCloudSave(60000);
      setCloudMsg(ok ? 'Cloud is updated. You can open the app on your other devices now.' : 'Cloud is still saving. Keep this page open for a minute and check the cloud status button.');
    } catch (e: any) {
      setErr(e?.message || 'The wipe failed.');
    } finally {
      setBusy(false);
    }
  };

  const canWipe = backedUp && typed.trim() === 'DELETE' && !busy && !result;

  return (
    <div className="max-w-xl mx-auto p-4 flex flex-col gap-4">
      <h1 className="text-xl font-bold">Clear all items and history</h1>
      <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
        This permanently removes every item and variant, all stock, and all bills, orders, purchases, payments and returns of
        <b> {activeCompany?.name || 'this company'}</b>. Parties, suppliers, godowns, categories and users are kept. This cannot be undone, except from the backup file below.
      </div>
      <div className="text-sm text-slate-700">Right now: {(products || []).length} items, {(invoices || []).length} bills, {(retailers || []).length} parties.</div>

      <div className="rounded-lg border border-slate-300 p-3 flex flex-col gap-2">
        <div className="font-semibold">Step 1. Download a backup</div>
        <button type="button" onClick={downloadBackup} className="min-h-11 rounded-lg bg-slate-800 text-white font-semibold">
          {backedUp ? 'Backup downloaded (download again)' : 'Download backup file'}
        </button>
      </div>

      <div className="rounded-lg border border-slate-300 p-3 flex flex-col gap-2">
        <div className="font-semibold">Step 2. Type DELETE to confirm</div>
        <input value={typed} onChange={e => setTyped(e.target.value)} placeholder="DELETE" className="min-h-11 rounded-lg border border-slate-300 px-3" />
        <button type="button" disabled={!canWipe} onClick={wipe}
          className="min-h-11 rounded-lg bg-red-700 text-white font-bold disabled:opacity-40">
          {busy ? 'Clearing...' : 'Clear all items and history'}
        </button>
      </div>

      {err && <div className="rounded-lg bg-red-100 text-red-900 p-3 text-sm">{err}</div>}
      {result && (
        <div className="rounded-lg border border-green-300 bg-green-50 p-3 text-sm">
          <div className="font-semibold mb-1">Done. Removed:</div>
          <ul className="list-disc pl-5">
            {Object.entries(result).map(([k, v]) => <li key={k}>{k}: {v}</li>)}
          </ul>
          {cloudMsg && <div className="mt-2">{cloudMsg}</div>}
        </div>
      )}
    </div>
  );
}
