import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ClipboardList,
  Database,
  PackageCheck,
  ScanLine,
  Sun,
} from 'lucide-react';
import { OfflineBanner, PWAInstallButton, useOnlineStatus } from './components/PwaManager';
import {
  SEED_DRIFT_ROWS,
  SEED_LEDGER_ENTRIES,
  SEED_MANIFEST,
  SEED_QUARANTINE_LOG,
  SEED_STOCK_ITEMS,
} from './data/ledgerSeed';
import { verifyDeltaManifest } from './engines/cryptoSync';
import { cleanMakerName, parseMessyPdfDate, toBatchCanonical, toBatchSkeleton } from './engines/dateNormalizer';
import { loadStoreValue, saveStoreValue } from './engines/storage';
import {
  AppScreen,
  CaregiverTip,
  DeltaManifest,
  DriftRow,
  LedgerEntry,
  QuarantineRecord,
  RoleMode,
  StockItem,
} from './engines/types';
import { VoiceLanguageCode } from './engines/voiceAlert';
import { HistorySettingsScreen } from './screens/HistorySettingsScreen';
import { ProofScreen } from './screens/ProofScreen';
import { RecallListScreen } from './screens/RecallListScreen';
import { ScanScreen } from './screens/ScanScreen';
import { StockScreen } from './screens/StockScreen';

const NAV_ITEMS: Array<{ id: AppScreen; label: string; shortLabel: string; icon: typeof ScanLine }> = [
  { id: 'scan', label: 'Scan Medicine', shortLabel: 'Scan', icon: ScanLine },
  { id: 'stock', label: 'My Shop Stock', shortLabel: 'Stock', icon: PackageCheck },
  { id: 'recalls', label: 'Recall List & Map', shortLabel: 'Recalls', icon: Database },
  { id: 'proof', label: 'Proof & Demo', shortLabel: 'Proof', icon: Activity },
  { id: 'history', label: 'History & Settings', shortLabel: 'History', icon: ClipboardList },
];

export function App() {
  const isOnline = useOnlineStatus();
  const [screen, setScreen] = useState<AppScreen>('scan');
  const [roleMode, setRoleMode] = useState<RoleMode>('Counter');
  const [voiceLang, setVoiceLang] = useState<VoiceLanguageCode>('en-IN');
  const [highContrast, setHighContrast] = useState(false);

  const [ledger, setLedger] = useState<LedgerEntry[]>(SEED_LEDGER_ENTRIES);
  const [manifest, setManifest] = useState<DeltaManifest>(SEED_MANIFEST);
  const [stock, setStock] = useState<StockItem[]>([]);
  const [quarantineLogs, setQuarantineLogs] = useState<QuarantineRecord[]>([]);
  const [driftRows, setDriftRows] = useState<DriftRow[]>([]);
  const [caregiverTips, setCaregiverTips] = useState<CaregiverTip[]>([]);
  const [recentLatencies, setRecentLatencies] = useState<number[]>([1.4]);
  const [backendReady, setBackendReady] = useState(false);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok) setBackendReady(true);
      })
      .catch(() => setBackendReady(false));
  }, []);

  // Hydrate persisted IndexedDB / localStorage stores on mount, then pull verified live/snapshot CDSCO bundle
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [savedLedger, savedManifest, savedStock, savedLogs, savedDrift, savedTips, savedContrast] =
        await Promise.all([
          loadStoreValue<LedgerEntry[]>('lmr_ledger_v2', SEED_LEDGER_ENTRIES),
          loadStoreValue<DeltaManifest>('lmr_manifest_v2', SEED_MANIFEST),
          loadStoreValue<StockItem[]>('lmr_stock_v3', []),
          loadStoreValue<QuarantineRecord[]>('lmr_quarantine_v3', []),
          loadStoreValue<DriftRow[]>('lmr_drift_v3', []),
          loadStoreValue<CaregiverTip[]>('lmr_tips_v2', []),
          loadStoreValue<boolean>('lmr_high_contrast_v2', false),
        ]);
      if (!mounted) return;
      setLedger(savedLedger);
      setManifest(savedManifest);
      setStock(savedStock);
      setQuarantineLogs(savedLogs);
      setDriftRows(savedDrift);
      setCaregiverTips(savedTips);
      setHighContrast(savedContrast);

      // Auto-hydrate latest signed CDSCO bundle from server (or precached local snapshot) if newer
      try {
        const res = await fetch('/api/ledger/latest').catch(() => null);
        const fallback = res && res.ok ? res : await fetch('/datasets/cdsco/live_cdsco_snapshot.json');
        if (fallback.ok) {
          const bundle = (await fallback.json()) as { manifest?: DeltaManifest; entries?: LedgerEntry[] };
          if (bundle.manifest && Array.isArray(bundle.entries) && bundle.entries.length > 0) {
            const check = await verifyDeltaManifest(bundle.manifest, bundle.entries);
            if (check.valid && mounted && bundle.manifest.bundleId !== savedManifest.bundleId) {
              setLedger(bundle.entries);
              setManifest({ ...bundle.manifest, verified: true });
            }
          }
        }
      } catch {
        /* stay on persisted local store */
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    document.body.classList.toggle('high-contrast', highContrast);
    saveStoreValue('lmr_high_contrast_v2', highContrast);
  }, [highContrast]);

  useEffect(() => {
    saveStoreValue('lmr_ledger_v2', ledger);
  }, [ledger]);

  useEffect(() => {
    saveStoreValue('lmr_manifest_v2', manifest);
  }, [manifest]);

  useEffect(() => {
    saveStoreValue('lmr_stock_v3', stock);
  }, [stock]);

  useEffect(() => {
    saveStoreValue('lmr_quarantine_v3', quarantineLogs);
  }, [quarantineLogs]);

  useEffect(() => {
    saveStoreValue('lmr_drift_v3', driftRows);
  }, [driftRows]);

  useEffect(() => {
    saveStoreValue('lmr_tips_v2', caregiverTips);
  }, [caregiverTips]);

  const handleAddQuarantine = useCallback((rec: Omit<QuarantineRecord, 'id' | 'timestamp'>) => {
    const item: QuarantineRecord = {
      ...rec,
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
    };
    setQuarantineLogs((prev) => [item, ...prev]);
    if (navigator.onLine) {
      fetch('/api/reports/quarantine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      }).catch(() => undefined);
    }
  }, []);

  const handleCommitBatchQuarantine = useCallback(
    (items: Array<Omit<QuarantineRecord, 'id' | 'timestamp'>>) => {
      const now = new Date().toISOString();
      const created: QuarantineRecord[] = items.map((item, idx) => ({
        ...item,
        id: `q-${Date.now()}-${idx}`,
        timestamp: now,
      }));
      setQuarantineLogs((prev) => [...created, ...prev]);
      if (navigator.onLine) {
        created.forEach((item) => {
          fetch('/api/reports/quarantine', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          }).catch(() => undefined);
        });
      }
    },
    []
  );

  const handleUpdateQuarantineStatus = useCallback(
    (id: string, status: QuarantineRecord['status'], inspectorRef: string) => {
      setQuarantineLogs((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status, inspectorRef } : r))
      );
    },
    []
  );

  const handleAddCaregiverTip = useCallback(
    (tip: Omit<CaregiverTip, 'id' | 'timestamp' | 'syncStatus'>) => {
      const created: CaregiverTip = {
        ...tip,
        id: `tip-${Date.now()}`,
        timestamp: new Date().toISOString(),
        syncStatus: 'queued_offline',
      };
      setCaregiverTips((prev) => [created, ...prev]);
      if (navigator.onLine) {
        fetch('/api/reports/caregiver-tip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(created),
        })
          .then((r) => {
            if (r.ok) {
              setCaregiverTips((prev) =>
                prev.map((t) => (t.id === created.id ? { ...t, syncStatus: 'synced' } : t))
              );
            }
          })
          .catch(() => undefined);
      }
    },
    []
  );

  // Flush offline queued Caregiver Tips whenever connectivity returns
  useEffect(() => {
    if (!isOnline) return;
    const queued = caregiverTips.filter((t) => t.syncStatus === 'queued_offline');
    if (queued.length === 0) return;
    queued.forEach((tip) => {
      fetch('/api/reports/caregiver-tip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tip),
      })
        .then((r) => {
          if (r.ok) {
            setCaregiverTips((prev) =>
              prev.map((t) => (t.id === tip.id ? { ...t, syncStatus: 'synced' } : t))
            );
          }
        })
        .catch(() => undefined);
    });
  }, [isOnline, caregiverTips]);

  const handleSyncLiveCdsco = useCallback(async (): Promise<string> => {
    try {
      const adminToken = localStorage.getItem('lmr_admin_token') ?? '';
      const headers: Record<string, string> = {};
      if (adminToken) headers['X-Admin-Token'] = adminToken;
      const res = await fetch('/api/ledger/sync', { method: 'POST', headers });
      if (res.status === 401) {
        return 'Admin sync token required. Set it under History & Settings → Offline Sync & Reset.';
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        syncedEntries: number;
        month: string;
        bundle?: { manifest: DeltaManifest; entries: LedgerEntry[] };
      };
      if (data.bundle?.manifest && data.bundle?.entries) {
        const check = await verifyDeltaManifest(data.bundle.manifest, data.bundle.entries);
        if (!check.valid) return `Sync rejected: ${check.reason}`;
        setLedger(data.bundle.entries);
        setManifest({ ...data.bundle.manifest, verified: true });
        return `Synced & Ed25519-verified ${data.syncedEntries} live CDSCO batches (${data.month}).`;
      }
      return `Synced ${data.syncedEntries} live CDSCO batches.`;
    } catch {
      return 'Live CDSCO sync requires the Python backend server online.';
    }
  }, []);

  const handleRecordLatency = useCallback((ms: number) => {
    setRecentLatencies((prev) => [...prev.slice(-19), ms]);
  }, []);

  const handleMergeCleanEntries = useCallback((entries: LedgerEntry[], newDrift: DriftRow[]) => {
    setLedger((prev) => {
      const existingCanons = new Set(prev.map((p) => p.batchCanonical));
      const uniqueNew = entries.filter((e) => !existingCanons.has(e.batchCanonical));
      return [...uniqueNew, ...prev];
    });
    if (newDrift.length > 0) {
      setDriftRows((prev) => [...newDrift, ...prev]);
    }
  }, []);

  const handleResolveDriftRow = useCallback((id: string, action: 'approve' | 'reject') => {
    setDriftRows((prev) =>
      prev.map((d) => {
        if (d.id !== id) return d;
        if (action === 'approve' && d.batchRaw.trim()) {
          const mfg = parseMessyPdfDate(d.mfgRaw);
          const exp = parseMessyPdfDate(d.expRaw);
          const maker = cleanMakerName(d.makerRaw);
          const promoted: LedgerEntry = {
            id: `promoted-${Date.now()}`,
            alertType: d.alertType,
            product: d.product || 'Reviewed Entry',
            genericName: d.product || 'Reviewed Entry',
            batchRaw: d.batchRaw,
            batchCanonical: toBatchCanonical(d.batchRaw),
            batchSkeleton: toBatchSkeleton(d.batchRaw),
            mfgDateRaw: d.mfgRaw,
            mfgDateISO: mfg.normalizedISO,
            expDateRaw: d.expRaw,
            expDateISO: exp.normalizedISO,
            makerRaw: d.makerRaw,
            makerClean: maker.clean,
            state: d.state || 'Unspecified',
            reportingLab: 'Manual Review Approved',
            failedTest: d.failedTest || 'Flagged row approved after review',
            category: 'general',
            h2Tier: 'Uncoded',
            sourceMonth: '2025-06',
            anomalyFlags: d.detectedIssues,
          };
          setLedger((l) => [promoted, ...l]);
        }
        return { ...d, status: action === 'approve' ? 'approved' : 'rejected' };
      })
    );
  }, []);

  const handleImportBundle = useCallback((entries: LedgerEntry[], nextManifest: DeltaManifest) => {
    setLedger(entries);
    setManifest(nextManifest);
  }, []);

  const handleResetAllData = useCallback(() => {
    setStock([]);
    setQuarantineLogs([]);
    setDriftRows([]);
    setCaregiverTips([]);
    fetch('/datasets/cdsco/live_cdsco_snapshot.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (b?.manifest && Array.isArray(b?.entries)) {
          setLedger(b.entries);
          setManifest({ ...b.manifest, verified: true });
        } else {
          setLedger(SEED_LEDGER_ENTRIES);
          setManifest(SEED_MANIFEST);
        }
      })
      .catch(() => {
        setLedger(SEED_LEDGER_ENTRIES);
        setManifest(SEED_MANIFEST);
      });
  }, []);

  const handleLoadDemoShopData = useCallback(() => {
    setStock(SEED_STOCK_ITEMS);
    setQuarantineLogs(SEED_QUARANTINE_LOG);
    setDriftRows(SEED_DRIFT_ROWS);
  }, []);

  const activeNavTitle = NAV_ITEMS.find((n) => n.id === screen)?.label ?? 'Scan Medicine';

  return (
    <div>
      {/* Clean Single-Row Top Bar */}
      <header className="app-topbar no-print">
        <div className="brand-cluster">
          <span className="brand-badge" aria-hidden="true">
            RX
          </span>
          <span className="brand-name">Last-Mile Recall</span>
        </div>

        <div className="topbar-center-meta font-mono">
          {activeNavTitle} · {ledger.length} recalled batches · {backendReady ? 'PaddleOCR + pdfplumber Ready' : isOnline ? 'Browser Mode' : 'Offline Mode'}
        </div>

        <div className="topbar-controls">
          <button
            type="button"
            className={`btn btn-sm ${highContrast ? 'btn-primary' : ''}`}
            onClick={() => setHighContrast((v) => !v)}
            title="Toggle High-Contrast Outdoor Mode"
          >
            <Sun size={14} /> {highContrast ? 'Outdoor On' : 'Outdoor'}
          </button>
          <PWAInstallButton />
        </div>
      </header>

      <OfflineBanner isOnline={isOnline} />

      <div className="app-shell">
        {/* Desktop Left Rail: 4 Simple Screens */}
        <aside className="left-rail no-print" aria-label="Main Navigation">
          <ul className="rail-nav-list">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`rail-nav-btn ${screen === item.id ? 'is-active' : ''}`}
                    onClick={() => setScreen(item.id)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="rail-footer-card">
            <div className="font-mono" style={{ fontSize: '11px', color: 'var(--teal)', fontWeight: 600, marginBottom: '4px' }}>
              NOT LISTED ≠ SAFE
            </div>
            {manifest.coverage.reportingStates.length} of {manifest.coverage.totalStatesUTs} states reported data in this
            snapshot ({manifest.coverage.silentStates.length} silent).
            <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--ink-muted)' }}>
              Decision-support aid referencing public CDSCO alerts; not an official CDSCO clearance.
            </div>
          </div>
        </aside>

        {/* Main Screen */}
        <main className="workspace-main">
          {screen === 'scan' && (
            <ScanScreen
              ledger={ledger}
              coverage={manifest.coverage}
              roleMode={roleMode}
              onChangeRoleMode={setRoleMode}
              voiceLang={voiceLang}
              onChangeVoiceLang={setVoiceLang}
              onAddQuarantine={handleAddQuarantine}
              onCommitBatchQuarantine={handleCommitBatchQuarantine}
              onAddCaregiverTip={handleAddCaregiverTip}
              onRecordLatency={handleRecordLatency}
            />
          )}

          {screen === 'stock' && (
            <StockScreen
              stock={stock}
              ledger={ledger}
              coverage={manifest.coverage}
              onAddStockItems={(items) => setStock((prev) => [...items, ...prev])}
              onDeleteStockItem={(id) => setStock((prev) => prev.filter((s) => s.id !== id))}
              onLogQuarantine={handleAddQuarantine}
            />
          )}

          {screen === 'recalls' && (
            <RecallListScreen
              ledger={ledger}
              coverage={manifest.coverage}
              driftRows={driftRows}
              onMergeCleanEntries={handleMergeCleanEntries}
              onResolveDriftRow={handleResolveDriftRow}
              onSyncLiveCdsco={handleSyncLiveCdsco}
            />
          )}

          {screen === 'proof' && (
            <ProofScreen
              ledger={ledger}
              coverage={manifest.coverage}
              recentLatencies={recentLatencies}
            />
          )}

          {screen === 'history' && (
            <HistorySettingsScreen
              logs={quarantineLogs}
              caregiverTips={caregiverTips}
              ledger={ledger}
              manifest={manifest}
              onUpdateQuarantineStatus={handleUpdateQuarantineStatus}
              onUpdateManifest={setManifest}
              onImportBundle={handleImportBundle}
              onResetAllData={handleResetAllData}
              onLoadDemoData={handleLoadDemoShopData}
            />
          )}
        </main>
      </div>

      {/* Mobile 4-Tab Bottom Bar */}
      <nav className="mobile-thumb-bar no-print" aria-label="Mobile Navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={`thumb-btn ${screen === item.id ? 'is-active' : ''}`}
              onClick={() => setScreen(item.id)}
            >
              <Icon size={18} />
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default App;
