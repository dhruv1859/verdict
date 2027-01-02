import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  FileUp,
  MapPin,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { ALL_36_STATES_UTS, RAW_MESSY_PDF_SAMPLE } from '../data/ledgerSeed';
import { ingestTabularAlerts } from '../engines/dateNormalizer';
import { extractTextFromPdfBuffer } from '../engines/pdfIngest';
import { CoverageInfo, DriftRow, LedgerEntry } from '../engines/types';

interface RecallListScreenProps {
  ledger: LedgerEntry[];
  coverage: CoverageInfo;
  driftRows: DriftRow[];
  onMergeCleanEntries: (entries: LedgerEntry[], newDrift: DriftRow[]) => void;
  onResolveDriftRow: (id: string, action: 'approve' | 'reject') => void;
  onSyncLiveCdsco?: () => Promise<string>;
}

export const RecallListScreen: React.FC<RecallListScreenProps> = ({
  ledger,
  coverage,
  driftRows,
  onMergeCleanEntries,
  onResolveDriftRow,
  onSyncLiveCdsco,
}) => {
  const [tab, setTab] = useState<'list' | 'import' | 'map'>('list');
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState('All');
  const [alertTypeFilter, setAlertTypeFilter] = useState<'All' | 'NSQ' | 'SPURIOUS'>('All');

  // PDF / CSV Importer
  const [rawImport, setRawImport] = useState('');
  const [importMsg, setImportMsg] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);

  // State Map
  const [selectedState, setSelectedState] = useState('Himachal Pradesh');
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');

  const statesInLedger = useMemo(
    () => ['All', ...Array.from(new Set(ledger.map((e) => e.state))).sort()],
    [ledger]
  );

  const filteredLedger = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ledger.filter((e) => {
      if (stateFilter !== 'All' && e.state !== stateFilter) return false;
      if (alertTypeFilter !== 'All' && e.alertType !== alertTypeFilter) return false;
      if (q && !`${e.batchRaw} ${e.product} ${e.makerClean} ${e.state} ${e.reportingLab}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [ledger, stateFilter, alertTypeFilter, search]);

  const previewParsed = useMemo(
    () => (rawImport.trim() ? ingestTabularAlerts(rawImport, new Date().toISOString().slice(0, 7)) : null),
    [rawImport]
  );

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.pdf')) {
      setPdfBusy(true);
      setImportMsg(`Reading ${file.name}…`);

      // 1. Try local Python pdfplumber backend first (Slide 5 architecture)
      try {
        const fd = new FormData();
        fd.append('file', file);
        const resp = await fetch('/api/parse-pdf', { method: 'POST', body: fd });
        if (resp.ok) {
          const data = (await resp.json()) as {
            pagesScanned: number;
            tablesFound: number;
            rawExtractedText: string;
          };
          if (data.rawExtractedText?.trim()) {
            setRawImport(data.rawExtractedText);
            setImportMsg(
              `Extracted ${data.tablesFound} table(s) across ${data.pagesScanned} page(s) from ${file.name} via pdfplumber. Review rows below and click "Add to Recall List".`
            );
            setPdfBusy(false);
            return;
          }
        }
      } catch {
        /* Fallback to in-browser PDF.js if Python server is not running */
      }

      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await extractTextFromPdfBuffer(reader.result as ArrayBuffer);
          if (res.rawExtractedText.trim()) {
            setRawImport(res.rawExtractedText);
            setImportMsg(
              `Extracted ${res.tokensFound} text items across ${res.streamsScanned} page(s) from ${file.name} (browser PDF.js). Review rows below and click "Add to Recall List".`
            );
          } else {
            setImportMsg(`${file.name} looks like a scanned image PDF with no embedded text.`);
          }
        } catch {
          setImportMsg(`Could not parse ${file.name}. Make sure it is a valid text-based PDF or upload CSV.`);
        } finally {
          setPdfBusy(false);
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      const reader = new FileReader();
      reader.onload = () => {
        setRawImport(String(reader.result ?? ''));
        setImportMsg(`Loaded ${file.name}. Review rows below and click "Add to Recall List".`);
      };
      reader.readAsText(file);
    }
  };

  const handleCommitImport = () => {
    if (!previewParsed) return;
    onMergeCleanEntries(previewParsed.cleanEntries, previewParsed.driftRows);
    setImportMsg(
      `Added ${previewParsed.cleanEntries.length} NSQ-listed batch(es) to the database. ${
        previewParsed.driftRows.length > 0
          ? `${previewParsed.driftRows.length} unclear row(s) saved below for manual review.`
          : ''
      }`
    );
  };

  const stateCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of ledger) map.set(e.state, (map.get(e.state) ?? 0) + 1);
    return map;
  }, [ledger]);

  const makerClusters = useMemo(() => {
    const map = new Map<string, { maker: string; product: string; state: string; count: number; batches: string[] }>();
    for (const e of ledger) {
      const k = `${e.makerClean}|${e.product}`;
      const prev = map.get(k);
      if (prev) {
        prev.count++;
        prev.batches.push(e.batchRaw);
      } else {
        map.set(k, { maker: e.makerClean, product: e.product, state: e.state, count: 1, batches: [e.batchRaw] });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [ledger]);

  const pendingDrift = driftRows.filter((d) => d.status === 'pending');

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Recall List &amp; Coverage Map</h1>
          <p className="page-subtitle">
            Browse the {ledger.length} NSQ-listed batches stored offline on your device, import any downloaded CDSCO / State
            NSQ PDF or CSV, and check which states actually reported data.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {onSyncLiveCdsco && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={syncBusy}
              onClick={async () => {
                setSyncBusy(true);
                setSyncMsg('Syncing live CDSCO NSQ & Spurious lists…');
                try {
                  const msg = await onSyncLiveCdsco();
                  setSyncMsg(msg);
                } finally {
                  setSyncBusy(false);
                }
              }}
            >
              <RefreshCw size={14} /> {syncBusy ? 'Syncing…' : 'Sync Live CDSCO Feed'}
            </button>
          )}
          <a
            href="https://cdscoonline.gov.in/CDSCO/viewPublicNSQDrug"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={14} /> Official CDSCO NSQ Portal
          </a>
        </div>
      </div>

      {syncMsg && (
        <div className="panel-muted font-mono" style={{ marginBottom: '14px', padding: '10px 12px', fontSize: '12.5px', color: 'var(--teal)' }}>
          {syncMsg}
        </div>
      )}

      <div className="segmented" style={{ marginBottom: '18px' }}>
        <button type="button" className={tab === 'list' ? 'is-selected' : ''} onClick={() => setTab('list')}>
          Recall Database ({ledger.length})
        </button>
        <button type="button" className={tab === 'import' ? 'is-selected' : ''} onClick={() => setTab('import')}>
          Upload PDF / CSV {pendingDrift.length > 0 ? `(${pendingDrift.length} to review)` : ''}
        </button>
        <button type="button" className={tab === 'map' ? 'is-selected' : ''} onClick={() => setTab('map')}>
          <MapPin size={13} style={{ marginRight: '5px', verticalAlign: 'text-bottom' }} />
          State Coverage &amp; Hotspots
        </button>
      </div>

      {tab === 'list' && (
        <div>
          <div className="panel" style={{ marginBottom: '14px', display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ position: 'relative', flex: '1 1 240px' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', top: '12px', color: 'var(--ink-muted)' }} />
              <input
                className="input"
                style={{ paddingLeft: '32px' }}
                placeholder="Search batch, medicine, maker, or lab…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              aria-label="Filter by state"
              className="select"
              style={{ width: '200px' }}
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
            >
              {statesInLedger.map((s) => (
                <option key={s} value={s}>
                  {s === 'All' ? 'All Reporting States' : s}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by alert type"
              className="select"
              style={{ width: '170px' }}
              value={alertTypeFilter}
              onChange={(e) => setAlertTypeFilter(e.target.value as 'All' | 'NSQ' | 'SPURIOUS')}
            >
              <option value="All">All Alerts</option>
              <option value="NSQ">NSQ (Quality Fail)</option>
              <option value="SPURIOUS">Spurious / Fake</option>
            </select>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Batch &amp; Type</th>
                  <th>Medicine &amp; Maker</th>
                  <th>Mfg / Exp</th>
                  <th>State · Lab</th>
                  <th>Reason Failed</th>
                </tr>
              </thead>
              <tbody>
                {filteredLedger.map((e) => (
                  <tr key={e.id}>
                    <td className="font-mono">
                      <span style={{ fontSize: '10.5px', fontWeight: 600, color: e.alertType === 'SPURIOUS' ? 'var(--match-fg)' : 'var(--teal)' }}>
                        {e.alertType}
                      </span>
                      <div><strong>{e.batchRaw}</strong></div>
                    </td>
                    <td>
                      <strong>{e.product}</strong>
                      <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>{e.makerClean}</div>
                    </td>
                    <td className="font-mono" style={{ fontSize: '12px' }}>
                      Mfg: {e.mfgDateISO ?? e.mfgDateRaw}
                      <div>Exp: <strong>{e.expDateISO ?? e.expDateRaw}</strong></div>
                    </td>
                    <td style={{ fontSize: '12.5px' }}>
                      <strong>{e.state}</strong>
                      <div style={{ color: 'var(--ink-muted)' }}>{e.reportingLab}</div>
                    </td>
                    <td style={{ fontSize: '12.5px' }}>{e.failedTest}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'import' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div className="grid-2" style={{ alignItems: 'start' }}>
            <div className="panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Upload Government NSQ PDF or CSV</h2>
                <label className="btn btn-primary btn-sm" style={{ cursor: 'pointer' }}>
                  <FileUp size={14} /> {pdfBusy ? 'Reading PDF…' : 'Choose PDF / CSV File'}
                  <input type="file" accept=".pdf,.csv,.tsv,.txt" onChange={handleFileUpload} style={{ display: 'none' }} />
                </label>
              </div>
              <p style={{ margin: '0 0 10px', fontSize: '13px', color: 'var(--ink-muted)' }}>
                Upload any text-based CDSCO or State Drug Control PDF, or paste table lines below (`Product, Batch, Mfg, Exp, Maker, State, Lab, Reason`). Everything is processed offline on your device.
              </p>
              <textarea
                rows={8}
                className="textarea font-mono"
                style={{ fontSize: '12px' }}
                placeholder="Upload a PDF/CSV above or paste table rows here…"
                value={rawImport}
                onChange={(e) => setRawImport(e.target.value)}
              />
              <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!previewParsed}
                  onClick={handleCommitImport}
                >
                  Add to Recall List
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setRawImport(RAW_MESSY_PDF_SAMPLE)}>
                  Try Sample Messy Table
                </button>
              </div>
              {importMsg && <div style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--teal)' }}>{importMsg}</div>}
            </div>

            <div className="panel">
              <h2 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>Preview Before Saving</h2>
              {!previewParsed ? (
                <div className="panel-muted" style={{ color: 'var(--ink-muted)', fontSize: '13px' }}>
                  Upload a PDF/CSV or paste rows on the left to preview cleaned dates and catch broken rows before saving.
                </div>
              ) : (
                <div>
                  <div className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)', marginBottom: '10px' }}>
                    Clean rows: <strong>{previewParsed.stats.cleanCount}</strong> · Flagged for review:{' '}
                    <strong>{previewParsed.stats.quarantinedCount}</strong>
                  </div>
                  <div style={{ display: 'grid', gap: '8px', maxHeight: '300px', overflowY: 'auto' }}>
                    {previewParsed.cleanEntries.map((row) => (
                      <div key={row.id} className="panel-muted" style={{ padding: '8px 10px', fontSize: '12.5px' }}>
                        <strong className="font-mono">{row.batchRaw}</strong> — {row.product}
                        <div className="font-mono" style={{ fontSize: '11.5px', color: 'var(--teal)' }}>
                          Mfg {row.mfgDateISO ?? '?'} · Exp {row.expDateISO ?? '?'} · {row.makerClean}
                        </div>
                      </div>
                    ))}
                    {previewParsed.driftRows.map((d) => (
                      <div
                        key={d.id}
                        style={{
                          background: 'var(--match-bg)',
                          border: '1px solid var(--match-bd)',
                          borderRadius: '5px',
                          padding: '8px 10px',
                          fontSize: '12px',
                        }}
                      >
                        <strong style={{ color: 'var(--match-fg)' }}>Needs Review:</strong> {d.detectedIssues.join(' · ')}
                        <div className="font-mono" style={{ marginTop: '2px' }}>{d.rawLine}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {pendingDrift.length > 0 && (
            <div className="panel">
              <h2 style={{ margin: '0 0 8px', fontSize: '1.05rem' }}>
                <AlertTriangle size={16} style={{ verticalAlign: 'text-bottom', marginRight: '6px', color: 'var(--near-fg)' }} />
                Rows Flagged for Manual Review ({pendingDrift.length})
              </h2>
              <div style={{ display: 'grid', gap: '8px' }}>
                {pendingDrift.map((d) => (
                  <div key={d.id} className="panel-muted" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{d.product || '(No product)'} — {d.batchRaw || '(No batch)'}</div>
                      <div className="font-mono" style={{ fontSize: '12px', color: 'var(--match-fg)' }}>{d.detectedIssues.join(' · ')}</div>
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => onResolveDriftRow(d.id, 'approve')}>
                        <Check size={14} /> Add Anyway
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => onResolveDriftRow(d.id, 'reject')}>
                        <X size={14} /> Discard
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'map' && (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <div className="panel">
            <h2 style={{ fontSize: '1.05rem', marginBottom: '6px' }}>India 36 States &amp; UTs Reporting Coverage</h2>
            <p style={{ margin: '0 0 12px', fontSize: '13px', color: 'var(--ink-muted)' }}>
              In this snapshot, <strong>{coverage.silentStates.length} of {coverage.totalStatesUTs}</strong> states/UTs sent
              zero data. Click any tile to inspect.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '6px' }}>
              {ALL_36_STATES_UTS.map((st) => {
                const count = stateCounts.get(st) ?? 0;
                const silent = coverage.silentStates.includes(st);
                const selected = selectedState === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setSelectedState(st)}
                    style={{
                      textAlign: 'left',
                      padding: '8px',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      border: selected ? '2px solid var(--teal)' : '1px solid var(--border)',
                      background: count >= 5 ? 'var(--match-bg)' : silent ? 'var(--unlisted-bg)' : 'var(--teal-tint)',
                    }}
                  >
                    <div style={{ fontSize: '11.5px', fontWeight: 600, lineHeight: 1.25 }}>{st}</div>
                    <div className="font-mono" style={{ fontSize: '10.5px', color: count >= 5 ? 'var(--match-fg)' : 'var(--ink-muted)', marginTop: '3px' }}>
                      {silent ? 'SILENT (0)' : `${count} NSQ`}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="panel">
              <h2 style={{ fontSize: '1.05rem', marginBottom: '6px' }}>{selectedState}</h2>
              {coverage.silentStates.includes(selectedState) ? (
                <div className="panel-muted">
                  <strong>No data submitted (Silent Jurisdiction):</strong> Zero alerts here does not prove medicines are
                  safe—it means this state did not report test results in this cycle.
                </div>
              ) : (
                <div className="font-mono" style={{ fontSize: '13px', color: 'var(--teal)' }}>
                  {stateCounts.get(selectedState) ?? 0} NSQ-listed batch(es) reported from {selectedState}.
                </div>
              )}
            </div>

            <div className="panel">
              <h2 style={{ fontSize: '1.05rem', marginBottom: '10px' }}>Repeat-Offender Clusters</h2>
              <div style={{ display: 'grid', gap: '8px' }}>
                {makerClusters.map((c) => (
                  <div key={`${c.maker}-${c.product}`} className="panel-muted" style={{ padding: '10px 12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: '13.5px' }}>{c.maker}</strong>
                      <span className="font-mono" style={{ fontSize: '12px', fontWeight: 600, color: c.count >= 5 ? 'var(--match-fg)' : 'var(--teal)' }}>
                        {c.count} batch(es)
                      </span>
                    </div>
                    <div style={{ fontSize: '12.5px', color: 'var(--ink-muted)' }}>{c.product} · {c.state}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
