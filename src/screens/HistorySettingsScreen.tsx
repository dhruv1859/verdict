import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  KeyRound,
  MessageSquareText,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  createSignedDeltaManifest,
  decodeSmsDigest,
  encodeSmsDigest,
  verifyDeltaManifest,
} from '../engines/cryptoSync';
import { downloadTextFile, sanitizeCsvCell } from '../engines/storage';
import { CaregiverTip, DeltaManifest, LedgerEntry, QuarantineRecord } from '../engines/types';
import { getSavedGeminiKey, saveGeminiKey } from '../engines/visionAi';

interface HistorySettingsScreenProps {
  logs: QuarantineRecord[];
  caregiverTips: CaregiverTip[];
  ledger: LedgerEntry[];
  manifest: DeltaManifest;
  onUpdateQuarantineStatus: (id: string, status: QuarantineRecord['status'], inspectorRef: string) => void;
  onUpdateManifest: (m: DeltaManifest) => void;
  onImportBundle: (entries: LedgerEntry[], manifest: DeltaManifest) => void;
  onResetAllData: () => void;
  onLoadDemoData?: () => void;
}

export const HistorySettingsScreen: React.FC<HistorySettingsScreenProps> = ({
  logs,
  caregiverTips,
  ledger,
  manifest,
  onUpdateQuarantineStatus,
  onUpdateManifest,
  onImportBundle,
  onResetAllData,
  onLoadDemoData,
}) => {
  const [tab, setTab] = useState<'quarantine' | 'tips' | 'sync'>('quarantine');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | QuarantineRecord['status']>('all');

  // Offline Sync & Verification
  const [verifyReport, setVerifyReport] = useState<{ valid: boolean; reason: string } | null>(null);
  const [smsInput, setSmsInput] = useState(() => encodeSmsDigest(ledger, manifest.month));
  const [bundleMsg, setBundleMsg] = useState('');
  const [geminiKeyInput, setGeminiKeyInput] = useState(() => getSavedGeminiKey());
  const [keySavedMsg, setKeySavedMsg] = useState('');
  const [adminTokenInput, setAdminTokenInput] = useState(() => {
    try {
      return localStorage.getItem('lmr_admin_token') ?? '';
    } catch {
      return '';
    }
  });
  const [dataMsg, setDataMsg] = useState('');

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (q && !`${r.batchRaw} ${r.product} ${r.inspectorRef} ${r.failedTest}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, search, statusFilter]);

  const smsDecoded = useMemo(() => decodeSmsDigest(smsInput), [smsInput]);

  const exportCsv = () => {
    const header = 'id,timestamp,batch,product,verdict,qty_held,source,status,inspector_ref,failed_test,notes\n';
    const body = filteredLogs
      .map((r) =>
        [
          r.id,
          r.timestamp,
          r.batchRaw,
          r.product,
          r.verdict,
          r.qtyHeld,
          r.source,
          r.status,
          r.inspectorRef,
          r.failedTest,
          r.notes,
        ]
          .map(sanitizeCsvCell)
          .join(',')
      )
      .join('\n');
    downloadTextFile('quarantine-history.csv', header + body, 'text/csv;charset=utf-8;');
  };

  const handleExportSignedBundle = async () => {
    const signed = await createSignedDeltaManifest(ledger, manifest.coverage, manifest.month, manifest.entriesHash);
    onUpdateManifest(signed);
    downloadTextFile(
      `recall-bundle-${signed.month}.recall-delta.json`,
      JSON.stringify({ manifest: signed, entries: ledger }, null, 2),
      'application/json;charset=utf-8;'
    );
    setVerifyReport({ valid: true, reason: 'Signed & exported verified offline bundle.' });
  };

  const handleImportSignedBundle = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as { manifest?: DeltaManifest; entries?: LedgerEntry[] };
        if (!parsed.manifest || !Array.isArray(parsed.entries)) {
          setBundleMsg('Invalid bundle JSON file.');
          return;
        }
        const check = await verifyDeltaManifest(parsed.manifest, parsed.entries);
        if (!check.valid) {
          setBundleMsg(`Rejected tampered file: ${check.reason}`);
          return;
        }
        onImportBundle(parsed.entries, { ...parsed.manifest, verified: true });
        setBundleMsg(`Imported & verified ${parsed.entries.length} recalled batches.`);
      } catch {
        setBundleMsg('Could not read bundle file.');
      }
    };
    reader.readAsText(file);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">History &amp; Offline Settings</h1>
          <p className="page-subtitle">
            Track medicines set aside in quarantine, review saved caregiver reports, or share verified recall updates
            with nearby offline devices.
          </p>
        </div>
        {tab === 'quarantine' && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }} className="no-print">
            <button type="button" className="btn btn-sm" onClick={exportCsv}>
              <FileSpreadsheet size={14} /> Export CSV
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
              <Printer size={14} /> Print Log
            </button>
          </div>
        )}
      </div>

      <div className="segmented no-print" style={{ marginBottom: '18px' }}>
        <button type="button" className={tab === 'quarantine' ? 'is-selected' : ''} onClick={() => setTab('quarantine')}>
          Quarantine Log ({logs.length})
        </button>
        <button type="button" className={tab === 'tips' ? 'is-selected' : ''} onClick={() => setTab('tips')}>
          Saved Reports ({caregiverTips.length})
        </button>
        <button type="button" className={tab === 'sync' ? 'is-selected' : ''} onClick={() => setTab('sync')}>
          Offline Sync &amp; Reset
        </button>
      </div>

      {tab === 'quarantine' && (
        <div>
          <div className="panel no-print" style={{ marginBottom: '16px', display: 'flex', flexWrap: 'wrap', gap: '10px', justifyContent: 'space-between' }}>
            <div className="segmented">
              {(['all', 'set_aside', 'reported', 'returned'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={statusFilter === st ? 'is-selected' : ''}
                  onClick={() => setStatusFilter(st)}
                >
                  {st === 'all' ? `All (${logs.length})` : st.replace('_', ' ').toUpperCase()}
                </button>
              ))}
            </div>

            <div style={{ position: 'relative', width: '240px' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', top: '12px', color: 'var(--ink-muted)' }} />
              <input
                className="input"
                style={{ paddingLeft: '32px' }}
                placeholder="Search batch or medicine…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Batch &amp; Medicine</th>
                  <th>Result</th>
                  <th>Qty</th>
                  <th>Status &amp; Reference</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.map((rec) => (
                  <tr key={rec.id}>
                    <td className="font-mono" style={{ fontSize: '12px' }}>
                      {rec.timestamp.slice(0, 16).replace('T', ' ')}
                    </td>
                    <td>
                      <strong className="font-mono">{rec.batchRaw}</strong> — {rec.product}
                      <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>{rec.failedTest}</div>
                    </td>
                    <td className="font-mono" style={{ fontSize: '12px' }}>
                      <strong>{rec.verdict}</strong>
                    </td>
                    <td className="font-mono">{rec.qtyHeld}</td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <select
                          aria-label={`Status for ${rec.batchRaw}`}
                          className="select"
                          style={{ width: '140px', minHeight: '34px', padding: '4px 8px', fontSize: '12.5px' }}
                          value={rec.status}
                          onChange={(e) =>
                            onUpdateQuarantineStatus(rec.id, e.target.value as QuarantineRecord['status'], rec.inspectorRef)
                          }
                        >
                          <option value="set_aside">Set Aside</option>
                          <option value="reported">Reported</option>
                          <option value="returned">Returned</option>
                        </select>
                        <input
                          aria-label={`Reference for ${rec.batchRaw}`}
                          className="input font-mono"
                          style={{ width: '125px', minHeight: '34px', padding: '4px 8px', fontSize: '12px' }}
                          value={rec.inspectorRef}
                          onChange={(e) => onUpdateQuarantineStatus(rec.id, rec.status, e.target.value)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'tips' && (
        <div className="panel">
          <h2 style={{ fontSize: '1.05rem', marginBottom: '10px' }}>Offline Caregiver Reports</h2>
          {caregiverTips.length === 0 ? (
            <div className="panel-muted" style={{ color: 'var(--ink-muted)', fontSize: '13.5px' }}>
              No reports saved yet. Switch to <strong>Caregiver (Simple)</strong> on the Scan page to submit a report about a suspicious medicine pack.
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '10px' }}>
              {caregiverTips.map((tip) => (
                <div key={tip.id} className="panel-muted">
                  <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--teal)' }}>
                    {tip.timestamp.slice(0, 16).replace('T', ' ')} · {tip.district} · {tip.severity.toUpperCase()} ·{' '}
                    <strong>{tip.syncStatus === 'synced' ? 'SYNCED TO SERVER' : 'QUEUED OFFLINE'}</strong>
                  </div>
                  <div style={{ fontWeight: 600 }}>
                    {tip.product} ({tip.batchRaw})
                  </div>
                  <div style={{ fontSize: '13.5px', marginTop: '4px' }}>{tip.observation}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'sync' && (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <div className="panel">
            <h2 style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>
              <KeyRound size={16} style={{ verticalAlign: 'text-bottom', marginRight: '6px' }} />
              Share Verified Recall List Offline
            </h2>
            <p style={{ margin: '0 0 12px', fontSize: '13px', color: 'var(--ink-muted)' }}>
              Export a digitally signed recall file to share via Bluetooth/Nearby Share with offline clinics, or import a file from another device.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleExportSignedBundle}>
                <Download size={14} /> Sign &amp; Export Bundle
              </button>
              <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                <Upload size={14} /> Import Signed Bundle
                <input type="file" accept=".json" onChange={handleImportSignedBundle} style={{ display: 'none' }} />
              </label>
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => setVerifyReport(await verifyDeltaManifest(manifest, ledger))}
              >
                <ShieldCheck size={14} /> Verify Current List
              </button>
            </div>
            {verifyReport && (
              <div style={{ fontSize: '13px', color: verifyReport.valid ? 'var(--teal)' : 'var(--match-fg)' }}>
                {verifyReport.reason}
              </div>
            )}
            {bundleMsg && <div style={{ fontSize: '13px', color: 'var(--teal)', marginTop: '6px' }}>{bundleMsg}</div>}

            <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--border)' }}>
              <h3 style={{ fontSize: '0.95rem', marginBottom: '6px' }}>AI Vision Key (Optional — for 3D Box Photos)</h3>
              <p style={{ margin: '0 0 8px', fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                Offline OCR works best on flat labels. To accurately read angled 3D boxes and curved bottles when online,
                paste a Google Gemini API key (saved only in your browser).
              </p>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <input
                  type="password"
                  className="input font-mono"
                  style={{ flex: '1 1 200px', minHeight: '36px' }}
                  placeholder="AIza..."
                  value={geminiKeyInput}
                  onChange={(e) => setGeminiKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    saveGeminiKey(geminiKeyInput);
                    setKeySavedMsg(geminiKeyInput.trim() ? 'Gemini Vision key saved locally.' : 'API key cleared.');
                  }}
                >
                  Save Key
                </button>
              </div>
              {keySavedMsg && <div style={{ marginTop: '6px', fontSize: '12px', color: 'var(--teal)' }}>{keySavedMsg}</div>}
            </div>

            <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--border)' }}>
              <h3 style={{ fontSize: '0.95rem', marginBottom: '6px' }}>Admin Sync Token (Optional)</h3>
              <p style={{ margin: '0 0 8px', fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                Required only if your deployed server protects <code>/api/ledger/sync</code> with <code>LMR_ADMIN_TOKEN</code>.
              </p>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <input
                  type="password"
                  className="input font-mono"
                  style={{ flex: '1 1 200px', minHeight: '36px' }}
                  placeholder="Optional server admin token"
                  value={adminTokenInput}
                  onChange={(e) => setAdminTokenInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    try {
                      if (adminTokenInput.trim()) localStorage.setItem('lmr_admin_token', adminTokenInput.trim());
                      else localStorage.removeItem('lmr_admin_token');
                      setDataMsg(adminTokenInput.trim() ? 'Admin sync token saved.' : 'Admin sync token cleared.');
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  Save Token
                </button>
              </div>
            </div>

            <div style={{ marginTop: '18px', paddingTop: '14px', borderTop: '1px solid var(--border)' }}>
              <h3 style={{ fontSize: '0.95rem', marginBottom: '6px' }}>Shop Data Controls</h3>
              <p style={{ margin: '0 0 10px', fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                Clear your local shop stock &amp; quarantine history, or load sample demo records for training.
              </p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    onResetAllData();
                    setDataMsg('Cleared shop stock & history; restored latest CDSCO recall snapshot.');
                  }}
                >
                  <RotateCcw size={14} /> Clear Shop Data
                </button>
                {onLoadDemoData && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      onLoadDemoData();
                      setDataMsg('Loaded sample shop stock & quarantine entries for training.');
                    }}
                  >
                    Load Sample Shop Data
                  </button>
                )}
              </div>
              {dataMsg && <div style={{ marginTop: '6px', fontSize: '12px', color: 'var(--teal)' }}>{dataMsg}</div>}
            </div>
          </div>

          <div className="panel">
            <h2 style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>
              <MessageSquareText size={16} style={{ verticalAlign: 'text-bottom', marginRight: '6px' }} />
              Compact SMS Alert Digest (160 chars)
            </h2>
            <p style={{ margin: '0 0 10px', fontSize: '13px', color: 'var(--ink-muted)' }}>
              Encodes high-priority recalled batches into a single short SMS for basic phones without internet.
            </p>
            <textarea
              rows={3}
              className="textarea font-mono"
              style={{ fontSize: '12px' }}
              value={smsInput}
              onChange={(e) => setSmsInput(e.target.value)}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', marginBottom: '10px' }}>
              <span className="font-mono" style={{ fontSize: '12px', color: 'var(--teal)' }}>
                {smsInput.length} / 160 characters
              </span>
              <button type="button" className="btn btn-sm" onClick={() => setSmsInput(encodeSmsDigest(ledger, manifest.month))}>
                Refresh SMS
              </button>
            </div>
            <div className="panel-muted font-mono" style={{ fontSize: '12px' }}>
              {smsDecoded.valid ? (
                <div style={{ color: 'var(--teal)' }}>
                  <CheckCircle2 size={13} style={{ verticalAlign: 'text-bottom', marginRight: '4px' }} />
                  Valid SMS · Batches: <strong>{smsDecoded.batches.join(', ')}</strong>
                </div>
              ) : (
                <div style={{ color: 'var(--match-fg)' }}>{smsDecoded.error}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
