# Last-Mile Recall (FH-2) — Offline Medicine Batch Verification & Recall Guard

An offline-first medicine batch recall and authenticity verification platform built for pharmacy counters, ASHA/ANM health workers, caregivers, and regulators (**FH-2 | Final Hour | Health**).

> **Core Safety Promise:** `NOT LISTED` never means safe. It only means the batch was not found in the currently loaded alert data—and every result surfaces state reporting gaps (`25/36` states silent in the seed snapshot) alongside seal and licence checks.

---

## Key Capabilities

1. **Scan Medicine (`Scan` + `Shelf Sweep`)**
   - **Local Offline OCR & Barcode Detection:** FastAPI backend powered by **RapidOCR (PaddleOCR PP-OCRv4 ONNX)**, **OpenCV `BarcodeDetector` / `QRCodeDetector`**, and **ZXing**, returning extracted fields with live bounding-box overlays around detected components (`Medicine Name`, `Barcode`, `Manufacturer`, `Batch / Lot`, `Expiry`, `NDC`).
   - **Browser Fallback:** Automatically falls back to in-browser `tesseract.js` + `@zxing/browser` (plus optional user-supplied Gemini Vision key or live OpenFDA/RxNorm lookup when online).
   - **Confusable-Aware Fuzzy Matcher:** Catches dot-matrix/glare slips (`O↔0`, `I↔1↔L`, `B↔8`, `S↔5`, `Z↔2`, `G↔6`, `U↔V`), evaluates multi-field similarity (`batch`, `product`, `expiry`, `maker`), raises `MATCH` / `NEAR MATCH` / `NOT LISTED`, and flags sequential **Sister-Batch Advisories**.
   - **GS1 & Schedule H2 QR Parser:** Decodes GS1 DataMatrix (`AI 01/17/10/21`), GS1 Digital Link, and Schedule H2 QR payloads, flagging QR-vs-printed mismatches and inverted dates (`Mfg > Exp`).
   - **Multilingual Spoken Alerts:** Speaks actionable instructions in English and 8 Indian languages (`hi-IN`, `mr-IN`, `ta-IN`, `te-IN`, `bn-IN`, `kn-IN`, `gu-IN`, `or-IN`).

2. **My Shop Stock (`StockScreen`)**
   - Register wholesale invoices once (manual entry, CSV paste, or invoice photo OCR).
   - Automatically sweeps all stocked batches whenever the recall list updates and drafts printable **Distributor GST Credit-Note Claims** and **Drug Control Quarantine Notices**.

3. **Recall List & Coverage Map (`RecallListScreen`)**
   - Search and filter recalled NSQ/Spurious batches.
   - **PDF / CSV Ingestion:** Upload monthly CDSCO / State NSQ PDFs—parsed via **`pdfplumber`** (Python backend) or in-browser `pdfjs-dist`—normalizing mixed date formats (`Apr-24`, `Apr/2026`, `NOV/2024`) and routing malformed or inverted-date rows to manual review.
   - **36-State Coverage & Hotspot Map:** Highlights silent jurisdictions and repeat-offender manufacturing clusters.

4. **Proof & Demo (`ProofScreen`)**
   - Live airplane-mode **5-pack demo** (`2` listed, `3` unlisted), **10-batch manual PDF vs. scan speed race**, **4 benchmark metrics**, and synthetic glare/blur/dot-matrix fault testing with miss-rate reporting.

5. **History & Offline Settings (`HistorySettingsScreen`)**
   - Quarantine log with CSV/JSON/Print export, offline caregiver suspect-pack reports, Ed25519 signed `.recall-delta.json` P2P bundle sharing, and 160-character CRC-8 SMS digests (`LMR1|...`).

---

## Project Structure

```text
backend/
  server.py            # FastAPI server: /api/ocr (RapidOCR + OpenCV), /api/parse-pdf (pdfplumber)
  requirements.txt     # Python backend dependencies
src/
  engines/             # Pure TypeScript matcher, GS1 parser, date normalizer, crypto sync, voice, OCR
  screens/             # ScanScreen, StockScreen, RecallListScreen, ProofScreen, HistorySettingsScreen
  data/ledgerSeed.ts   # Illustrative CDSCO June 2025 NSQ & Spurious seed patterns
  components/          # PWA install/offline banner and Verdict badges
public/datasets/       # Synthetic blister strip test PNGs & manifest
scripts/               # Helper scripts for synthetic test pack generation & CDSCO PDF discovery
```

---

## Setup & Running Locally

### 1. Frontend (React + TypeScript + Vite PWA)
```bash
npm install
npm run dev
```
Runs at `http://localhost:5173/`.

### 2. Local Offline OCR & PDF Backend (Python 3.10+)
```bash
pip install -r backend/requirements.txt
npm run backend
```
Starts FastAPI on `http://127.0.0.1:8000` (automatically proxied via `/api/*` from Vite).

### 3. Production Deployment with HTTPS (Docker + Caddy)
Mobile browsers require **HTTPS** for camera access (`getUserMedia`) and PWA installation:
```bash
DOMAIN=your-domain.com docker compose up -d --build
```
Optional backend environment variables:
- `LMR_ADMIN_TOKEN`: Require `X-Admin-Token` header for `POST /api/ledger/sync`.
- `LMR_AUTO_SYNC`: `true` (default) to refresh live CDSCO feeds automatically every `LMR_SYNC_INTERVAL_HOURS` (default `24`).
- `LMR_ALLOWED_ORIGINS`: Comma-separated CORS origins.
- `LMR_RATE_LIMIT_PER_MIN`: Per-IP request limit (default `60`).

### 4. Tests & Production Build
```bash
npm test
npm run build
```
