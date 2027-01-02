import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Plus,
  Printer,
  ScanText,
  Trash2,
} from 'lucide-react';
import { SisterAdvisoryBadge, VerdictBadge } from '../components/VerdictBadge';
import { processBlisterCanvas } from '../engines/canvasOptical';
import { parseMessyPdfDate, toBatchCanonical } from '../engines/dateNormalizer';
import { matchAgainstLedger } from '../engines/fuzzyMatcher';
import { runCanvasOcr } from '../engines/ocrEngine';
import { CoverageInfo, LedgerEntry, QuarantineRecord, StockItem } from '../engines/types';

interface StockScreenProps {
  stock: StockItem[];
  ledger: LedgerEntry[];
  coverage: CoverageInfo;
  onAddStockItems: (items: StockItem[]) => void;
  onDeleteStockItem: (id: string) => void;
  onLogQuarantine: (rec: Omit<QuarantineRecord, 'id' | 'timestamp'>) => void;
}

export const StockScreen: React.FC<StockScreenProps> = ({
  stock,
  ledger,
  coverage,
  onAddStockItems,
  onDeleteStockItem,
  onLogQuarantine,
}) => {
  const [addMode, setAddMode] = useState<'quick' | 'invoice'>('quick');

  // Quick single-item add
  const [qProduct, setQProduct] = useState('');
  const [qBatch, setQBatch] = useState('');
  const [qQty, setQQty] = useState('10');
  const [qMrp, setQMrp] = useState('120');
  const [qSupplier, setQSupplier] = useState('');
  const [qInvoiceNo, setQInvoiceNo] = useState('');
  const [qExpiry, setQExpiry] = useState('12/2026');

  // Bulk invoice paste or OCR photo
  const [invoiceText, setInvoiceText] = useState('');
  const [importMsg, setImportMsg] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const invCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const invProcRef = useRef<HTMLCanvasElement | null>(null);

  // Printable return packet
  const [packetItem, setPacketItem] = useState<{
    stock: StockItem;
    reason: string;
    verdictLabel: string;
  } | null>(null);

  const sweptRows = useMemo(() => {
    return stock.map((item) => {
      const match = matchAgainstLedger(
        { batch: item.batchRaw, product: item.product, expiry: item.expDateISO },
        ledger,
        coverage
      );
      const hasSister = match.verdict === 'NOT LISTED' && match.sisterBatchAdvisories.length > 0;
      return { item, match, hasSister };
    });
  }, [stock, ledger, coverage]);

  const hitCount = sweptRows.filter((r) => r.match.verdict !== 'NOT LISTED' || r.hasSister).length;

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!qProduct.trim() || !qBatch.trim()) return;
    const item: StockItem = {
      id: `stk-${Date.now()}`,
      product: qProduct.trim(),
      batchRaw: qBatch.trim(),
      batchCanonical: toBatchCanonical(qBatch),
      qty: Number(qQty) || 1,
      mrp: Number(qMrp) || 0,
      supplierName: qSupplier.trim() || 'Local Distributor',
      supplierGstin: 'UNSPECIFIED',
      invoiceNo: qInvoiceNo.trim() || 'MANUAL-ENTRY',
      invoiceDate: new Date().toISOString().slice(0, 10),
      expDateISO: parseMessyPdfDate(qExpiry).normalizedISO ?? qExpiry,
      category: /syrup|susp|drop/i.test(qProduct) ? 'pediatric' : /saline|sodium chloride/i.test(qProduct) ? 'saline_iv' : 'general',
      addedAt: new Date().toISOString(),
    };
    onAddStockItems([item]);
    setQProduct('');
    setQBatch('');
    setImportMsg(`Added ${item.batchRaw} to stock and checked against recall list.`);
  };

  const handleImportInvoiceText = () => {
    const lines = invoiceText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const created: StockItem[] = [];
    lines.forEach((line, i) => {
      if (i === 0 && /batch|invoice|mrp|product/i.test(line)) return;
      const cols = line.split(/[,\t|]+/).map((c) => c.trim());
      if (cols.length < 2) return;
      const [
        product,
        batchRaw,
        qty = '10',
        mrp = '100',
        supplierName = 'Wholesale Supplier',
        supplierGstin = 'PENDING-GSTIN',
        invoiceNo = 'INV-IMPORT',
        invoiceDate = new Date().toISOString().slice(0, 10),
        expRaw = '2026-12',
      ] = cols;
      created.push({
        id: `stk-${Date.now()}-${i}`,
        product,
        batchRaw,
        batchCanonical: toBatchCanonical(batchRaw),
        qty: Number(qty) || 1,
        mrp: Number(mrp) || 0,
        supplierName,
        supplierGstin,
        invoiceNo,
        invoiceDate,
        expDateISO: parseMessyPdfDate(expRaw).normalizedISO ?? expRaw,
        category: /syrup|susp|drop/i.test(product) ? 'pediatric' : /saline|sodium chloride/i.test(product) ? 'saline_iv' : 'general',
        addedAt: new Date().toISOString(),
      });
    });
    if (created.length > 0) {
      onAddStockItems(created);
      setImportMsg(`Added ${created.length} stock item(s) and checked against recall list.`);
      setInvoiceText('');
    } else {
      setImportMsg('Paste lines formatted as: Product, Batch, Qty, MRP, Supplier');
    }
  };

  const handleInvoicePhotoOcr = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !invCanvasRef.current || !invProcRef.current) return;
    setOcrBusy(true);
    setImportMsg('Reading invoice photo with offline OCR…');
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      const c = invCanvasRef.current!;
      const scale = Math.min(1, 900 / img.width);
      c.width = Math.max(200, Math.round(img.width * scale));
      c.height = Math.max(120, Math.round(img.height * scale));
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      processBlisterCanvas(c, invProcRef.current!, { suppressGlare: true });
      URL.revokeObjectURL(url);
      try {
        const res = await runCanvasOcr(invProcRef.current!, (msg) => setImportMsg(msg));
        setInvoiceText(res.rawText);
        setImportMsg('Invoice text extracted below — review/format columns and click "Add Lines to Stock".');
      } catch {
        setImportMsg('Could not read invoice photo. Please paste CSV or type items directly.');
      } finally {
        setOcrBusy(false);
      }
    };
    img.src = url;
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">My Shop Stock &amp; Returns</h1>
          <p className="page-subtitle">
            Save medicines you carry in stock. Whenever the NSQ list updates, every batch here is checked automatically
            and return paperwork is generated for NSQ-listed items.
          </p>
        </div>
        <div className="font-mono" style={{ fontSize: '13px', color: hitCount > 0 ? 'var(--match-fg)' : 'var(--teal)' }}>
          {stock.length} stocked batches · <strong>{hitCount}</strong> flagged
        </div>
      </div>

      {/* Add Stock Panel */}
      <div className="panel no-print" style={{ marginBottom: '18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Add Stock to Watchlist</h2>
          <div className="segmented">
            <button type="button" className={addMode === 'quick' ? 'is-selected' : ''} onClick={() => setAddMode('quick')}>
              Add One Item
            </button>
            <button type="button" className={addMode === 'invoice' ? 'is-selected' : ''} onClick={() => setAddMode('invoice')}>
              Import CSV / Invoice Photo
            </button>
          </div>
        </div>

        {addMode === 'quick' ? (
          <form onSubmit={handleQuickAdd} style={{ display: 'grid', gap: '10px' }}>
            <div className="grid-3" style={{ gap: '8px' }}>
              <input
                className="input"
                placeholder="Medicine name *"
                value={qProduct}
                onChange={(e) => setQProduct(e.target.value)}
                required
              />
              <input
                className="input font-mono"
                placeholder="Batch no. * (e.g. MT-25D58)"
                value={qBatch}
                onChange={(e) => setQBatch(e.target.value)}
                required
              />
              <input
                className="input font-mono"
                placeholder="Expiry (e.g. 04/2026)"
                value={qExpiry}
                onChange={(e) => setQExpiry(e.target.value)}
              />
            </div>
            <div className="grid-4" style={{ gap: '8px' }}>
              <input className="input font-mono" type="number" min="1" placeholder="Qty" value={qQty} onChange={(e) => setQQty(e.target.value)} />
              <input className="input font-mono" type="number" min="0" placeholder="MRP (₹)" value={qMrp} onChange={(e) => setQMrp(e.target.value)} />
              <input className="input" placeholder="Distributor name" value={qSupplier} onChange={(e) => setQSupplier(e.target.value)} />
              <input className="input font-mono" placeholder="Invoice No." value={qInvoiceNo} onChange={(e) => setQInvoiceNo(e.target.value)} />
            </div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={14} /> Add &amp; Check Batch
              </button>
            </div>
          </form>
        ) : (
          <div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
              <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                {ocrBusy ? <Loader2 size={14} /> : <ScanText size={14} />} Read Invoice Photo (OCR)
                <input type="file" accept="image/*" onChange={handleInvoicePhotoOcr} style={{ display: 'none' }} />
              </label>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setInvoiceText(
                    `Product,Batch,Qty,MRP,Supplier,GSTIN,InvoiceNo,InvoiceDate,Expiry\nCalcium + Vitamin D3 Tablets IP,MT-25D58,15,145,MedLink Distributors,07AABCM9123H1Z2,INV-2025-9940,2025-06-05,Apr/2026\nSodium Chloride 0.9%,NS-24L07,40,38,AquaMed Wholesale,23AAACA4412Q1Z9,INV-2025-9941,2025-06-08,10/2026`
                  )
                }
              >
                Load Sample Invoice CSV
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleImportInvoiceText}>
                <Plus size={14} /> Add Lines to Stock
              </button>
            </div>
            <textarea
              rows={4}
              className="textarea font-mono"
              style={{ fontSize: '12.5px' }}
              placeholder="Paste CSV lines: Product, Batch, Qty, MRP, Supplier, GSTIN, InvoiceNo, Date, Expiry"
              value={invoiceText}
              onChange={(e) => setInvoiceText(e.target.value)}
            />
            <canvas ref={invCanvasRef} style={{ display: 'none' }} />
            <canvas ref={invProcRef} style={{ display: 'none' }} />
          </div>
        )}

        {importMsg && (
          <div style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--teal)', display: 'flex', alignItems: 'center', gap: '5px' }}>
            <CheckCircle2 size={14} /> {importMsg}
          </div>
        )}
      </div>

      {/* Stock Table */}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Medicine &amp; Batch</th>
              <th>Qty · Value</th>
              <th>Supplier &amp; Invoice</th>
              <th className="no-print">Actions</th>
            </tr>
          </thead>
          <tbody>
            {sweptRows.length === 0 && (
              <tr>
                <td colSpan={5} style={{ textAlign: 'center', padding: '24px 14px', color: 'var(--ink-muted)' }}>
                  No medicines in your shop stock yet. Add a batch above or import a wholesale invoice CSV/photo.
                </td>
              </tr>
            )}
            {sweptRows.map(({ item, match, hasSister }) => {
              const reason = hasSister
                ? match.sisterBatchAdvisories[0].message
                : match.topCandidate?.entry.failedTest ?? 'Not on loaded NSQ-listed database.';
              const flagged = match.verdict !== 'NOT LISTED' || hasSister;
              return (
                <tr key={item.id}>
                  <td>{hasSister ? <SisterAdvisoryBadge /> : <VerdictBadge verdict={match.verdict} />}</td>
                  <td>
                    <strong>{item.product}</strong>
                    <div className="font-mono" style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                      Batch: <strong>{item.batchRaw}</strong> · Exp: {item.expDateISO}
                    </div>
                  </td>
                  <td className="font-mono" style={{ fontSize: '12.5px' }}>
                    {item.qty} packs
                    <div>₹{(item.qty * item.mrp).toLocaleString('en-IN')} MRP</div>
                  </td>
                  <td style={{ fontSize: '12.5px' }}>
                    <div>{item.supplierName}</div>
                    <div className="font-mono" style={{ color: 'var(--ink-muted)' }}>{item.invoiceNo}</div>
                  </td>
                  <td className="no-print">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {flagged && (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() =>
                              setPacketItem({
                                stock: item,
                                reason,
                                verdictLabel: hasSister ? 'SISTER ADVISORY' : match.verdict,
                              })
                            }
                          >
                            Return Packet
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              onLogQuarantine({
                                batchRaw: item.batchRaw,
                                product: item.product,
                                verdict: hasSister ? 'SISTER ADVISORY' : match.verdict,
                                failedTest: reason,
                                qtyHeld: item.qty,
                                source: 'stock',
                                status: 'set_aside',
                                inspectorRef: item.invoiceNo,
                                notes: `Pulled from shop stock (${item.supplierName}).`,
                              })
                            }
                          >
                            <ClipboardCheck size={13} /> Pull Stock
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${item.batchRaw}`}
                        className="btn btn-sm"
                        onClick={() => onDeleteStockItem(item.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Printable Return Credit-Note & Quarantine Packet */}
      {packetItem && (
        <div className="panel" style={{ marginTop: '20px', borderColor: 'var(--teal)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
              Distributor Return Credit-Note &amp; Quarantine Notice
            </h2>
            <div style={{ display: 'flex', gap: '8px' }} className="no-print">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
                <Printer size={14} /> Print Packet
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setPacketItem(null)}>
                Close
              </button>
            </div>
          </div>

          <div className="grid-2">
            <div className="panel-muted">
              <div className="font-mono" style={{ fontSize: '11px', color: 'var(--teal)', marginBottom: '6px' }}>
                DISTRIBUTOR RETURN &amp; GST CREDIT-NOTE DRAFT
              </div>
              <p style={{ margin: '0 0 6px', fontSize: '13.5px' }}>
                <strong>To Distributor:</strong> {packetItem.stock.supplierName} (GSTIN:{' '}
                <span className="font-mono">{packetItem.stock.supplierGstin}</span>)
              </p>
              <p style={{ margin: '0 0 6px', fontSize: '13.5px' }}>
                <strong>Invoice:</strong> <span className="font-mono">{packetItem.stock.invoiceNo} ({packetItem.stock.invoiceDate})</span>
              </p>
              <p style={{ margin: '0 0 6px', fontSize: '13.5px' }}>
                <strong>Medicine:</strong> {packetItem.stock.product} · Batch{' '}
                <span className="font-mono">{packetItem.stock.batchRaw}</span> · Qty:{' '}
                <span className="font-mono">{packetItem.stock.qty}</span> · Claim:{' '}
                <strong className="font-mono">₹{(packetItem.stock.qty * packetItem.stock.mrp).toLocaleString('en-IN')}</strong>
              </p>
              <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                Reason: {packetItem.verdictLabel} — {packetItem.reason}
              </p>
            </div>

            <div className="panel-muted">
              <div className="font-mono" style={{ fontSize: '11px', color: 'var(--match-fg)', marginBottom: '6px' }}>
                DRUG CONTROL QUARANTINE NOTICE (FORM-19 REF)
              </div>
              <p style={{ margin: '0 0 6px', fontSize: '13.5px' }}>
                <strong>Date:</strong> <span className="font-mono">{new Date().toISOString().slice(0, 10)}</span>
              </p>
              <p style={{ margin: '0 0 6px', fontSize: '13.5px' }}>
                <strong>Held Quantity:</strong> {packetItem.stock.qty} units separated in Quarantine Bin (Not for Sale)
              </p>
              <p style={{ margin: 0, fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                Prepared for Drug Inspector / State Licensing Authority verification.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
