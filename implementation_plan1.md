# Last-Mile Recall — Complete Project Implementation Plan

A full, build-ready engineering and product implementation plan for **Last-Mile Recall** (`FH-2 | Final Hour | Health`), an offline-first medicine batch recall and authenticity verification platform built for pharmacy counters, rural ASHA/ANM workers, wholesale distributors, hospital stores, regulators, testing labs, and caregivers. This plan covers **every requirement from all 11 slides**, **8 open-innovation breakthroughs**, and **3 deep technical pillars** across three deployment horizons: **Hackathon MVP** (live working build), **District Pilot**, and **National-Scale Public Health Infrastructure**.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> This plan specifies building the **working Last-Mile Recall product application itself** — not a static presentation dossier. Approving this plan begins building the full working offline-first web/PWA application with every core module operational right away, plus cleanly documented backend/edge extensions for Pilot and National rollout.

- **Confirmed Deliverable Shift**: Full implementation plan for the actual **Last-Mile Recall** application (Scanner, Shelf Sweep, Fuzzy Ledger Engine, PDF/CSV Ledger Builder, Stock-in-Hand & Invoice Guard, Quarantine Log, Repeat-Offender & Ripple Map, Caregiver Check, Regulator View, Benchmark Suite, and Signed Offline Sync).
- **Confirmed Ambition Scope**: Spans **Hackathon MVP** (works 100% live in-browser and offline immediately), **District Pilot** (field sync, multi-month archives, SMS/IVR relay), and **National Public-Health Vision** (CDSCO/SLA integration, Schedule H2 `G.S.R. 823(E)` & `G.S.R. 506(E)` rollout, federated smart sampling, open `NSQ-JSON-LD` standard).
- **Confirmed Stakeholder Scope**: Supports all **7 ecosystem roles** — Pharmacists, ASHA/ANM Workers, Regulators (CDSCO & State Licensing Authorities), Wholesale Distributors, Hospital Procurement Stores, Testing Labs, and Patients/Caregivers.
- **Confirmed Deep-Dive Engineering Pillars**:
  1. **Live PDF/Ledger Parser & Confusable-Aware Fuzzy Matcher**
  2. **AI Vision OCR, GS1 / Schedule H2 QR Decoder & Live Shelf Sweep**
  3. **Offline-First PWA, Cryptographic Delta Sync & Multilingual Voice Alerts**
- **Recommended Default — AI Role & Offline Honesty**: Core matching, GS1/QR decoding, date normalization, anomaly checks, voice alerts, and quarantine logging run **100% deterministically on-device in airplane mode**. When online, an optional server-side **Gemini (`gemini-helium`) multimodal vision/table repair route** assists only on heavily damaged blister photos or unexpected PDF layout shifts, always handing extracted candidates back through the deterministic matcher and never making a final safety call by itself.

---

## 1. Overview, Problem Thesis & Ecosystem Scope

### Core Problem & Mandate

Monthly **Not of Standard Quality (NSQ)** drug alerts published by CDSCO and State Licensing Authorities are built for bureaucratic filing, not counter-speed verification:

| Slide Fact | Ground Reality | Product Requirement |
|---|---|---|
| **330 NSQ samples** (Sept 2026: 42 central, 288 state labs) | Dispersed across multi-page tables | Instant searchable offline ledger across central + state feeds |
| **130 batches** in a single monthly state PDF (June 2025) | Zero scan, zero fuzzy search at counter | Sub-2-second scan-to-verdict flow |
| **25 states & UTs** sent zero data in that month | Silent jurisdictions look "clean" if unreported | Mandatory **State Coverage Stamp** on every `NOT LISTED` verdict |
| **Mixed date styles** (`Apr-24`, `Apr/2026`, `11/2024`, `NOV/2024`) | Exact string parsing drops rows silently | Deterministic grammar-based date normalizer (`YYYY-MM`) |
| **Impossible date typos** (`Cifdoz-500`: Mfg `Jul-27`, Exp `Jun-26`) | Source PDF & counterfeit prints contain inversions | Automatic anomaly flag + quarantine review queue |
| **Missing makers** (`N/A` or `Not Mentioned`) | Hard joins fail when maker is absent | Graceful fallback scoring ignoring missing fields safely |
| **Look-alike runs** (13 `Calcium+D3`: `MT-25D55` to `D82`) | One-digit OCR slip risks a fatal false all-clear | Confusable-aware fuzzy scorer returns `NEAR MATCH`, never false clearance |

**Non-Negotiable Safety Promise**: `NOT LISTED` **never means safe**. It only means the batch was not found in the loaded alert data, and must always display the active **State Coverage Gap**, alert freshness age, and licence/seal verification steps.

### All 7 Target Users & Role Views

| Role | Primary Context | Core Features Served |
|---|---|---|
| **Pharmacist / Chemist** | Busy retail counter, intermittent network | Fast Scan, Shelf Sweep, Invoice-to-Shelf Stock Guard, Quarantine Log, GST Credit-Note Export |
| **ASHA / ANM Field Worker** | Rural village visits, zero signal, low-end phone | High-contrast Offline Mode, Spoken Local-Language Alerts, SMS/USSD Digest spec, P2P Sync Relay |
| **Regulator (CDSCO / SLA)** | State surveillance & enforcement | Repeat-Offender Map, Sister-Batch Ripple Graph, Federated Sentinel Heatmap, Smart Lab Sampling Recommender, Drift Quarantine Queue |
| **Wholesale Distributor** | Warehouse receiving & reverse logistics | Bulk Invoice/CSV Pre-Check, Credit-Note Packet Intake, Upstream Recall Traceability |
| **Hospital Procurement Store** | High-volume IV saline, oncology & vaccine lots | Batch Watchlist Alerts, Schedule H2 Table 2 Verification, Audit-Ready Quarantine Exports |
| **Drug Testing Lab** | Monthly NSQ reporting & layout ingestion | Structured `NSQ-JSON-LD` Validator, PDF Ingestion Debugger, Synthetic Blister Stress-Test Suite |
| **Patient / Caregiver** | Home medicine cabinet check | Simplified **Caregiver Pocket Check**, Pediatric Syrup Priority Shield, Pictogram + Audio Verdict, Anonymous Tamper Tip |

---

## 2. Complete Feature Inventory (PPT Core + 8 Open Innovations)

### A. Complete Feature Parity with All 11 PPT Slides

| Source | Feature | Implementation Scope |
|---|---|---|
| Slide 1, 4 | **3-Verdict Counter Scanner** (`MATCH`, `NEAR MATCH`, `NOT LISTED`) | Primary Scan screen with instant verdict card, failed-test details, visual side-by-side comparison, and licence/seal steps |
| Slide 2, 3, 5 | **Ledger Builder & Cleaner** | In-app PDF/CSV/JSON importer + deterministic cleaner handling mixed dates, inverted dates, missing makers, look-alike runs, and schema drift rows |
| Slide 4, 5 | **On-Device Pack Reader & Matcher** | Camera/photo/manual entry + QR/DataMatrix-first decoding + confusable-character matcher (`O/0`, `I/1/L`, `B/8`, `S/5`, `Z/2`, `G/6`, `D/0`) |
| Slide 4, 8 | **Multilingual Voice & Action Alerts** | Spoken verdict ending with concrete next steps (pull aside, contact drug control) in English, Hindi, and regional Indic language options |
| Slide 6 | **Stock-in-Hand Alerts** | Load stock list once (CSV, manual, or invoice capture); automatically cross-checked whenever a new monthly ledger delta is applied |
| Slide 6 | **Repeat-Offender Map** | Geographic & manufacturer clustering highlighting serial failures (e.g., 13 `Calcium+D3` batches, 6 saline batches) across states and reporting labs |
| Slide 6 | **Shelf Sweep** | Continuous camera mode scanning a shelf line, de-duplicating frames, voting across stability windows, and highlighting listed batches live |
| Slide 7 | **Proof, Live Demo & 4 Benchmarks** | Built-in **Benchmark & Demo Runner**: airplane-mode 5-pack script (2 listed, 3 not listed), 10-batch manual-vs-scan timer, Ledger field accuracy, Recall at 1% false alerts, Median time to verdict |
| Slide 8 | **GS1 & Schedule H2 QR-First** | Native parser for GS1 DataMatrix (`AI 01`, `17`, `10`, `21`, `FNC1`) and Schedule H2 QR payloads (`G.S.R. 823(E)` + 2026 `G.S.R. 506(E)` expansion) |
| Slide 8 | **Quarantine Log & Export** | Automatic timestamped log of every flagged pack (`MATCH`/`NEAR MATCH`) with reason, action taken, inspector reference, and CSV/JSON/printable export |
| Slide 9 | **Risk & Honesty Guards** | Re-scan guidance on blur/glare/dot-matrix faults, `NEAR MATCH` safety buffer on look-alikes, *"not found ≠ safe"* copy enforcement, PDF layout-drift review queue |
| Slide 11 | **4-Phase Rollout Console** | Tracks live status across Demo → Pilot → Scale → Partner |

### B. All 8 Open-Innovation Breakthroughs Integrated into the Product

1. **Recall Ripple Graph (Sister-Batch Upstream Trace)**
   - *Gap*: Monthly alerts only list the exact tested batch (`MT-25D55`), ignoring untested sibling batches made on the same line/week (`MT-25D56`–`D82`).
   - *Product Implementation*: Builds an interactive relationship graph linking manufacturer, formulation, batch prefix pattern, sequential lot range, and reporting state. Flags **Unlisted Sister Batches** as elevated advisory alerts (*"Same lot series as 13 listed failures — hold & inspect"*), without confusing them with confirmed `MATCH` entries.
   - *Horizon*: Hackathon MVP (in-app prefix/series detector + visual cluster graph) → Pilot/National (invoice + e-Way supply trace).

2. **Silent-Signal Recall Mesh (SMS/USSD, IVR & P2P Sneakernet Relay)**
   - *Gap*: Rural chemists and ASHA workers may lack 4G connectivity or modern smartphones.
   - *Product Implementation*:
     - **Compact SMS/USSD Delta Encoder/Decoder**: Serializes a high-priority recall batch list or single lookup into a compact 160-character Base32/checksummed digest.
     - **P2P Ledger Relay Export/Import**: Generates a shareable offline delta bundle (file/QR chunked transfer spec) so one connected PHC tablet can update nearby offline phones via Bluetooth/Nearby Share/Wi-Fi Direct.
     - **IVR Audio Script Spec**: Exact toll-free Hindi/regional DTMF flow for feature-phone verification.
   - *Horizon*: Hackathon MVP (real SMS/QR-chunk digest generator + offline bundle import/export) → Pilot (telecom gateway + IVR integration).

3. **Ed25519 Signed Delta Ledgers & "Negative-Evidence Honesty" Engine**
   - *Gap*: Tampered alert lists could silently suppress recalls, and silent states (25/36 missing) create false confidence.
   - *Product Implementation*:
     - **Web Crypto Signature Verifier**: Verifies signed delta manifests before activating a new alert update (`SHA-256` + Ed25519 public key pin; flags unsigned/tampered imports).
     - **Mandatory Coverage Stamp**: Every verdict banner explicitly displays: `Reporting states: 11/36 · Silent states: 25 · Ledger age: X days · Signed update`.
     - **State Silence Checker**: Highlights if the user's selected state did *not* submit data for the latest month.
   - *Horizon*: Hackathon MVP (full client-side Web Crypto manifest signing/verification demo + coverage stamp on every verdict) → National (CDSCO/SLA root PKI).

4. **Anti-Glare Optical Pipeline & Label Anomaly Forensics**
   - *Gap*: Shiny blister foils defeat standard OCR, and counterfeiters print altered batch numbers while keeping original QR codes intact.
   - *Product Implementation*:
     - **Canvas Pre-Processing Pipeline**: Live grayscale, local adaptive contrast enhancement (CLAHE-style luminance normalization), specular glare clipping mask, and morphological dot-matrix stroke thickening before OCR.
     - **Multi-Frame Burst Quality Meter**: Rejects blurry/glared frames using Laplacian-variance sharpness and glare-pixel ratio, guiding the user (*"Tilt 15° left to clear foil glare"*).
     - **Counterfeit Label Forensics**: Checks (a) `Mfg Date > Exp Date` (real `Cifdoz-500` pattern), (b) **QR-vs-Printed Mismatch** (critical counterfeit alert when QR batch differs from printed/OCR batch), (c) invalid Schedule H2 field completeness.
   - *Horizon*: Hackathon MVP (live canvas pre-processing + quality gate + anomaly & QR-mismatch forensics) → Pilot (fine-tuned edge dot-matrix OCR model).

5. **Invoice-to-Shelf Stock Guard & GST Return-Credit Assistant**
   - *Gap*: Pharmacists hesitate to scan packs manually or pull stock that creates direct financial loss.
   - *Product Implementation*:
     - **One-Shot Stock Ingestion**: Upload/paste a wholesale purchase invoice (CSV, text, or optional online AI-parsed image/PDF via `/api/parse-invoice`) to auto-register every batch, quantity, supplier GSTIN, MRP, and expiry.
     - **Zero-Scan Retroactive Alerts**: Every monthly ledger update automatically sweeps all saved stock-in-hand items and surfaces immediate quarantine banners.
     - **One-Tap Credit-Note & Regulatory Packet**: Generates a ready-to-print/download **Distributor Return & GST Credit-Note Claim Draft** plus a **Form-19 / Drug Control Quarantine Notice** bundling batch number, failed test, invoice ref, quantity held, and timestamp.
   - *Horizon*: Hackathon MVP (full Stock Guard + Invoice import + printable Credit-Note/Quarantine Packet) → Scale (accounting/billing ERP webhooks).

6. **Federated Sentinel Heatmap & Smart Lab Sampling Recommender**
   - *Gap*: Drug inspectors sample mostly randomly while 25 states send no monthly data.
   - *Product Implementation*:
     - **Privacy-Preserving Aggregate Rollup**: Models anonymized district/state sighting & quarantine counts (zero patient PII, no store identity leaked).
     - **Risk-Weighted Sampling Ranker**: Scores states, makers, and therapeutic classes (pediatric liquids, IV saline, Schedule H2 Table 2 vaccines/NDPS/oncology/antimicrobials) to recommend the **Top Sampling Priorities** for next month's lab inspections, explicitly boosting **Silent States**.
   - *Horizon*: Hackathon MVP (interactive Sentinel view + transparent deterministic ranking formula) → National (federated SLA telemetry).

7. **Caregiver Pocket Check & Pediatric Priority Shield**
   - *Gap*: Parents giving syrups/antibiotics at home cannot read technical NSQ lab language or Schedule H2 codes.
   - *Product Implementation*:
     - Dedicated high-contrast **Caregiver Mode** toggle replacing regulatory jargon with plain-language pictograms and warm urgent voice guidance (*"Stop giving this medicine to a child. Keep the strip and ask your doctor or chemist for a different batch."*).
     - **Pediatric & Critical-Care Escalation**: Automatically elevates urgency tone and visual prominence for syrups, drops, suspensions, IV fluids, vaccines, oncology, and antimicrobials.
     - **Anonymous Tamper/Adverse Tip Draft**: Saves an offline-queued report draft (batch, photo hash, district, observation) ready to submit once connectivity returns.
   - *Horizon*: Hackathon MVP (full Caregiver mode + pediatric escalation + offline tip queue) → National (ABDM/State SLA reporting API).

8. **Open `NSQ-JSON-LD` Recall Standard & Synthetic Foil Benchmark Factory**
   - *Gap*: Every state publishes incompatible PDF layouts, breaking parsers and blocking ecosystem adoption.
   - *Product Implementation*:
     - **Canonical `NSQ-JSON-LD` Exporter/Validator**: Exports the cleaned ledger into an open, schema-versioned machine-readable JSON-LD feed that billing apps, hospital ERPs, and e-Aushadhi stores can consume directly.
     - **Built-In Synthetic Fault Benchmark Generator**: Generates synthetic damaged blister labels on HTML5 Canvas (motion blur, foil glare stripe, dot-matrix pixelation, perspective skew, O/0 & B/8 confusion) and runs the matcher/OCR test suite live to transparently compute **Recall at 1% False Alarm Rate**, **Miss Rate**, and **Latency** — reporting misses honestly per Slide 7.
   - *Horizon*: Hackathon MVP (live exporter + Canvas fault benchmark runner + honest metrics) → National (standards adoption via CDSCO/MoHFW).

---

## 3. User Experience, Navigation & Visual Design

### Design Direction: Clinical Field Precision

A fusion of **mobile-first counter ergonomics** (for busy chemists & ASHA workers under harsh lighting) and **high-density regulatory console clarity** (for ledger ingestion, repeat-offender analysis, and stock management).

- **Color Palette & 60-30-10 Discipline**:
  - *60% Neutral Field Canvas*: Crisp clinical white `#FFFFFF` and calm mineral off-white `#F5F7F7`.
  - *30% Structural Surfaces*: Cool slate surface `#ECF0F0`, crisp `1px` hairline borders `#D4DCDB`, deep ink `#102125`, muted slate `#4C6064`.
  - *10% Brand Accent*: Deep Regulatory Teal `#08404B` (directly honoring the source PPT, hover `#063038`).
  - *Semantic Verdicts (never color alone — always paired with explicit uppercase label + crisp geometric icon)*:
    - `MATCH`: Vermilion Coral `#C84628` (soft tint `#FDF2EF`, border `#F1C7BC`)
    - `NEAR MATCH`: Signal Amber `#9E5F06` (soft tint `#FEF7EC`, border `#F0D5A8`)
    - `NOT LISTED`: Slate Indigo `#425F78` (soft tint `#F1F5F8`, border `#C8D6E2`)
    - `SISTER-BATCH ADVISORY`: Deep Teal-Slate `#0F5C6A` (visually distinct from confirmed `MATCH`)
- **Typography (2+1 Font Rule — NO Inter/Roboto/Geist)**:
  - *Display / Verdicts / Page Titles*: **`Fraunces`** (authoritative optical serif echoing the PPT cover/section slides, `text-wrap: balance`, no orphans).
  - *UI Controls / Body / Caregiver Prose*: **`Public Sans`** (designed for high-legibility public-health & government accessibility).
  - *Batch Codes / GS1 Strings / Dates / Metrics*: **`IBM Plex Mono`** with `tabular-nums`.
- **Anti-Slop & Accessibility Discipline**:
  - Zero static pills around metadata (use clean inline text with `·` separators); interactive filter/mode toggles use crisp segmented buttons.
  - Zero `//` code-comment headings, zero thick `border-l-4` accent stripes, zero decorative pulsing dots, zero arbitrary AI scores.
  - Minimum `44x44px` touch targets on all mobile scan/action controls; aggregate mobile sticky chrome strictly `<= 15%` of viewport height.
  - Full WCAG AA contrast (`>= 4.5:1`), visible `focus-visible` outlines, and `prefers-reduced-motion` respect.
  - Optional **High-Contrast Outdoor Mode** for ASHA workers scanning in direct sunlight (and full `dark:` variant safety with `@custom-variant dark` declared properly if dark mode toggle is exposed).
- **Visual Assets Strategy**:
  - Generate 3 clean domain-authentic editorial/product images in a single parallel batch (`generate_image`): (1) realistic shiny aluminum medicine blister strip macro showing dot-matrix batch print for the optical fault lab, (2) warm documentary pharmacy counter context for empty/onboarding hero framing, (3) rural health-worker kit verification scene. All interactive charts, ripple graphs, and maps rendered as crisp data-driven inline SVGs.

### Complete Application Navigation & Screen Map

- **Desktop**: Persistent compact left rail (`232px`) + crisp single-row top bar (`<= 56px`: Brand wordmark · active view title · offline/coverage status + language/role selector + `Install App` / `Quick Scan`).
- **Mobile (`375px–430px`)**: Compact top bar + **4-tab bottom thumb bar** (`Scan`, `Sweep`, `Stock`, `More` drawer opening Ledger, Alerts/Map, Quarantine, Proof/Benchmarks) keeping total sticky height within 15%.

| # | Screen / Module | Purpose & Key Interactive Controls |
|---|---|---|
| 1 | **Counter Scan (Home)** | Primary workflow: Live camera capture / image upload / paste GS1 QR / manual batch entry, **Role Mode toggle** (`Counter` / `Caregiver`), instant `MATCH` / `NEAR MATCH` / `NOT LISTED` verdict panel, side-by-side closest-match diff, failed test details, State Coverage Stamp, one-tap **Log to Quarantine**, spoken verdict button (`EN`/`HI`/regional), and **Counterfeit Forensics** check. |
| 2 | **Shelf Sweep (Multi-Pack)** | Continuous camera viewfinder (plus multi-pack demo simulation strip for devices without cameras) with ROI guide box, glare/blur sharpness indicator, 3-frame stability voting tracker, live flagged batch overlay list, and batch quarantine commit. |
| 3 | **Stock & Invoice Guard** | Manage inventory watchlist; import CSV/paste wholesale invoice or capture invoice image (optional online Gemini extraction via `/api/parse-invoice`); auto-run sweep against loaded ledger; flag hits & sister-batch advisories; generate printable **Distributor GST Credit-Note Claim** + **Form-19 Quarantine Packet**. |
| 4 | **Quarantine Log & Packets** | Timestamped immutable log (persisted in IndexedDB/`localStorage`) of every flagged pack, status (`Set Aside` / `Reported` / `Returned for Credit`), inspector reference, photo note, search/filter bar, and one-click CSV / JSON / Print export. |
| 5 | **Ledger & Ingestion Builder** | Inspect the active signed ledger (search, filter by state/lab/anomaly/H2 Table 2), **Import PDF/CSV/JSON** cleaner with live step-by-step normalization preview (`Raw → Cleaned → Flagged`), **Schema Drift Quarantine Queue** for odd rows, **Ed25519 Signature & Coverage Stamp Inspector**, **`NSQ-JSON-LD` Export**, and **Offline P2P / SMS Digest** tools. |
| 6 | **Intelligence: Map, Ripple & Sentinel** | Three interactive tabs: (a) **Repeat-Offender Map** (India state choropleth/tile map + maker failure clusters: e.g., 13 `Calcium+D3`, 6 saline, 25 silent states highlighted), (b) **Recall Ripple Graph** (interactive SVG network of sister-batch clusters `MT-25D55`–`D82`), (c) **Sentinel Smart Sampling** (risk-weighted lab sampling priority ranker boosting silent states & Table 2 drugs). |
| 7 | **Proof, Benchmarks & Sync Hub** | Live **Airplane-Mode 5-Pack Demo Runner** (2 listed, 3 unlisted with verdict + ms timer), **10-Batch Manual-vs-Scan Speed Race**, **Synthetic Foil Stress-Test Benchmark** (live Canvas blur/glare/dot-matrix faults computing Recall@1% FAR, Miss Rate, Field Accuracy), Caregiver Offline Tip Queue, and **4-Phase Rollout Status**. |

---

## 4. Deep Technical Pillar Specifications

### Pillar 1: Live PDF/Ledger Parser & Confusable-Aware Fuzzy Matcher

#### A. Multi-Stage Ledger Ingestion Pipeline

1. **Table & Layout Extraction**:
   - *Production Backend Pipeline (Python/Node)*: `pdfplumber` / `Camelot` (lattice + stream fallback) extracts tabular grids from monthly CDSCO & SLA PDFs, fingerprinting header rows (`Sr. No`, `Name of Drug`, `Batch No.`, `Date of Mfg`, `Date of Exp`, `Manufactured by`, `Reason for Failure`, `Reporting Lab / State`).
   - *In-App Client Importer*: Supports CSV, TSV, JSON/`NSQ-JSON-LD`, pasted table text, and raw PDF text upload directly in-browser.
   - *Online AI Layout-Drift Fallback (Optional)*: When a header fingerprint diverges from known CDSCO/SLA templates or a PDF is scanned/unstructured, an Express route (`POST /api/repair-pdf-table`) invokes `gemini-helium` via `@google/genai` `ai.interactions.create()` with strict JSON schema `response_format` (`store: false`) to extract candidate rows — which are **always quarantined** for deterministic validation and human review before entering the signed ledger.
2. **Deterministic Date Normalizer Grammar**:
   - Normalizes all heterogeneous formats observed in the real June 2025 PDF: `Apr-24`, `Apr/2026`, `11/2024`, `NOV/2024`, `04.2026`, `2026-04`, `JUL 27` → canonical ISO `YYYY-MM` (2-digit year pivot: `00–49 → 2000–2049`, `50–99 → 1950–1999`).
   - Preserves `mfgDateRaw` and `expDateRaw` verbatim for legal auditability.
3. **Anomaly & Schema-Drift Detector**:
   - Flags `INVERTED_DATES` when `mfgDate > expDate` (e.g., real `Cifdoz-500`: Mfg `Jul-27`, Exp `Jun-26`).
   - Flags `MISSING_MAKER` when maker matches `N/A`, `Not Mentioned`, `-`, blank, or `Unknown`.
   - Flags `IMPOSSIBLE_MONTH` (`> 12` or `00`), `AMBIGUOUS_BATCH` (spaces/non-ASCII), or `MISSING_REASON`.
   - Quarantines malformed rows so a single corrupted row never aborts the monthly delta update.
4. **Indexing for Sub-50ms Offline Search**:
   - *Web/PWA*: Normalized inverted index + character trigram map held in memory and persisted inside IndexedDB (upgrades smoothly to SQLite-WASM + FTS5 for multi-year archives >50k rows).
   - *Android/Native*: SQLite + FTS5 trigram tokenizer with precomputed `batch_skeleton` column.

#### B. Confusable-Aware Fuzzy Matcher Mathematics

Every batch read and ledger entry passes through **dual normalization**:
- `canonical`: Uppercase, strip whitespace, punctuation (`-`, `/`, `.`, `,`), and leading prefixes (`B.NO`, `BATCH`, `LOT`).
- `skeleton`: Applies the optical dot-matrix confusable equivalence map:

| Confusable Group | Mapped Skeleton | Common Blister Foil Cause |
|---|---|---|
| `O`, `Q`, `D`, `0` | `0` | Circular dot-matrix ink bleed |
| `I`, `L`, `J`, `\|`, `1` | `1` | Vertical foil scratch / glare |
| `B`, `8` | `8` | Closed curve smudging |
| `S`, `5` | `5` | Angled dot spacing |
| `Z`, `2` | `2` | Diagonal smear |
| `G`, `6` | `6` | Lower-loop wear |
| `U`, `V` | `V` | Rounded base blur |
| `M`, `RN`, `N` | Soft penalty | Horizontal compression |

- **Weighted Multi-Field Scoring**:
  - `S_batch` (weight `0.50` when all fields present; dynamically re-normalized when maker or expiry is missing): max of exact `canonical` match (`1.0`), `skeleton` exact match (`0.94`), or weighted Damerau-Levenshtein similarity (cost `0.25` for confusable substitutions, `0.45` for adjacent transpositions, `1.0` for hard edits).
  - `S_product` (weight `0.25`): token-set Jaccard + Jaro-Winkler blend (handles `Calcium + D3` vs `CALCIUM D3 TAB` and brand/generic differences).
  - `S_expiry` (weight `0.15`): exact `YYYY-MM` (`1.0`), off by ±1 month typo/blur (`0.72`), missing (`redistributed`), mismatch >12 months (`0.0`).
  - `S_maker` (weight `0.10`): token similarity; **auto-redistributed** if ledger maker is `N/A` or `Not Mentioned` so missing regulator data never suppresses a real alert.
- **Safety-First Verdict Decision Rules** (calibrated against Recall at 1% False Alarm Rate):
  - **`MATCH`**: `batchExact` AND (`S_product >= 0.80`) AND (`expiryMatch` OR ledger expiry missing/inverted).
  - **`NEAR MATCH`** *(deliberately wide safety net — never turns a 1-digit slip into a false all-clear!)*:
    - Any `skeleton` exact match with raw mismatch (`MT-25O55` vs `MT-25D55`), OR
    - `batchEditDist <= 2` on look-alike series (length ≥ 5) with `S_product >= 0.55`, OR
    - Combined score `0.62 <= S_total < 0.88`, OR
    - OCR confidence `< 0.78` on the batch region, OR
    - `QR_VS_PRINTED_MISMATCH` detected (elevated counterfeit warning).
  - **`NOT LISTED`**: Below all thresholds. Always accompanied by `State Coverage Stamp` (`silent states`, `ledger age`) + visual seal/licence checklist.
- **Sister-Batch Advisory Check (Independent Layer)**:
  - Even on `NOT LISTED`, scans batch prefix (`MT-25D`) + numeric window distance (`±25` sequential lots) against multi-failure clusters. Raises a distinct **Sister-Batch Advisory** without mislabeling it as a confirmed `MATCH`.

---

### Pillar 2: AI Vision OCR, GS1 / Schedule H2 QR Decoder & Shelf Sweep

#### A. Regulatory Alignment & GS1 DataMatrix Decoder

Grounded directly in Indian **Drugs Rules, 1945**:
- **`G.S.R. 823(E)` (Nov 17, 2022) — Schedule H2 Table 1**: Top 300 high-selling domestic formulation brands (enforced Aug 1, 2023). Encodes unique product ID, generic & brand name, maker & address, batch number, Mfg/Exp dates, licence number, and excipients.
- **`G.S.R. 506(E)` (2026 Expansion) — Schedule H2 Table 2**: Mandatory QR expansion to **Vaccines, NDPS, and Oncology** (July 1, 2027) and **Antimicrobials** (July 1, 2028) — elevated automatically in our Caregiver & Sentinel risk weighting.

**GS1 DataMatrix AI Parser Grammar** (handles `FNC1` / ASCII 29 `GS`, parenthesized HRI, and raw concatenated strings):
- `(01)` **GTIN-14**: fixed 14 digits (India prefix `890...`)
- `(17)` **Expiry Date**: fixed 6 digits `YYMMDD` → normalized to ISO `YYYY-MM-DD` / `YYYY-MM`
- `(10)` **Batch / Lot Number**: variable length (1–20 alphanumeric, terminated by `FNC1`/`GS` or end-of-string)
- `(21)` **Serial Number**: variable length (1–20 alphanumeric, optional unit serialization)
- Also supports structured **Schedule H2 key-value / JSON QR** payloads and URL **GS1 Digital Link** formats.
- **Counterfeit Cross-Check**: When a pack yields *both* a QR/DataMatrix batch and an OCR/entered printed batch, mismatch triggers an instant **`QR-vs-Printed Mismatch`** forensic alert (classic repackaging/refill counterfeit tell).

#### B. 2-Tier Recognition & Anti-Glare Pre-Processing Cascade

1. **Tier 0 — Fast 2D Barcode / QR Pass** (runs every frame first; `< 20ms`): Native `BarcodeDetector` API where available + lightweight pure-JS fallback decoder. Zero OCR error when QR/DataMatrix exists.
2. **Tier 1 — Canvas Optical Pre-Processing** (on camera snap / uploaded blister image):
   - Auto-crop ROI band to blister crimp/printed area.
   - Grayscale luminance conversion + adaptive contrast stretch + glare saturation detector (flags overexposed regions `> 245` luminance; guides user tilt if glare ratio `> 18%`).
   - Sharpness score (discrete Laplacian variance; rejects motion blur and prompts steady hold).
   - Morphological dilation toggle to connect faint dot-matrix pin dots.
3. **Tier 2 — On-Device Text Recognition & Regex Field Extractor**:
   - Extracts candidate lines using on-device OCR (ML Kit / PaddleOCR-lite on native Android; Tesseract-WASM / browser fallback when offline on web), parsing `B.NO / BATCH / LOT`, `MFG`, `EXP`, and product title tokens.
4. **Tier 3 — Optional Online-Assisted Gemini Vision Fallback** *(strictly opt-in when online & Tier 2 confidence `< 0.65`)*:
   - Calls Express server route `POST /api/ocr-fallback` using `@google/genai` `ai.interactions.create()` with **`gemini-helium`**, image block, `store: false`, and strict JSON `response_format` schema returning `{ product, batchRaw, mfgRaw, expRaw, makerRaw, fieldConfidence, visualAnomalies[] }`.
   - Extracted text still passes strictly through the **deterministic Fuzzy Matcher** — AI never overrides the verdict or declares a medicine "safe".

#### C. Live Camera Shelf Sweep State Machine

- **Frame Budgeting**: Samples viewfinder at `~4–6 fps` (not 60 fps) to keep low-end Android phones cool and battery-safe.
- **ROI Sweep Guide**: Horizontal shelf reticle instructs smooth left-to-right panning.
- **Per-Batch Stability Voting & Cooldown**:
  - Normalizes every detected candidate token into a temporary rolling buffer (`3-frame` window).
  - Emits a **`MATCH` / `NEAR MATCH` alert only after ≥2 consistent hits** (prevents single-frame flicker spam).
  - Applies a `4-second` per-batch cooldown so already-flagged boxes stay pinned in a quiet tray rather than repeating voice alerts.
- **Interactive Demo Fallback**: Provides a realistic **Multi-Pack Shelf Strip Simulator** right inside the Sweep view so judges on laptops without camera access or real printed strips can sweep across 6–8 blister packs live and watch stability voting, cooldowns, and quarantine batch-commit in real time.

---

### Pillar 3: Offline-First PWA, Cryptographic Sync & Multilingual Voice Alerts

#### A. Service Worker & Storage Architecture

- **Installable Vite PWA (`vite-plugin-pwa`)**:
  - Complete Web App Manifest: `id: '/'`, `name: 'Last-Mile Recall'`, `short_name: 'RecallCheck'` (11 chars, `<= 12` rule), `display: 'standalone'`, `start_url: '/'`, `scope: '/'`, `theme_color: '#08404B'`, `background_color: '#F5F7F7'`.
  - Compliant icons: `192x192` (`any`), `512x512` (`any`), padded `512x512` (`maskable` with 12% safe zone), plus `180x180` PNG `apple-touch-icon` for iOS Safari.
  - Workbox precache covering HTML, JS, CSS, bundled sample ledger, SVG icons, and fonts (`CacheFirst` runtime caching for Google Fonts).
  - `devOptions.enabled: true` + `vite-plugin-pwa/client` TypeScript declarations.
  - Mandatory **In-App `PWAInstallButton`** (handles `beforeinstallprompt`, suppresses in standalone mode, includes guided iOS Safari modal) and non-intrusive **`OfflineBanner`** driven by `useOnlineStatus`.
- **Storage Persistence Layer**:
  - Structured **IndexedDB store** (with clean `localStorage` fallback for lightweight settings) across object stores: `ledger_entries`, `delta_manifests`, `stock_items`, `quarantine_logs`, `scan_history`, `caregiver_tips`, and `app_prefs`.
  - Monthly delta size target: **18–45 KB gzipped** per 130-batch state/central delta — tiny enough for 2G networks, SMS chunking, or Bluetooth relay.

#### B. Ed25519 Signed Delta Bundle & Relay Spec

Every monthly ledger bundle follows this canonical manifest envelope:

- `bundleId`, `month` (`YYYY-MM`), `issuedAt`, `previousHash` (SHA-256 chain preventing downgrade/rollback attacks)
- `coverage`: `{ totalStatesUTs: 36, reportingStates: string[], silentStates: string[], centralLabCount: number, stateLabCount: number }`
- `entriesHash` (SHA-256 of canonical sorted `NSQ-JSON-LD` payload)
- `signature` (Ed25519 over canonical manifest; verified offline using browser **Web Crypto API** against the pinned authority public key)
- **SMS/USSD Digest Encoder**: Packs high-priority batch tokens + short CRC-8 checksum into `<= 160` characters for 2G feature-phone relay.
- **P2P Sneakernet Sync**: Export/import a self-contained signed `.recall-delta.json` file (or chunked QR sequence) that verifies cryptographically offline before merging.

#### C. Multilingual Voice Alert Engine

- Deterministic **Action-Ending Alert Templates** across **English (`en-IN`)**, **Hindi (`hi-IN`)**, plus structured regional phrase packs (**Marathi, Tamil, Telugu, Bengali, Kannada, Gujarati, Odia**):
  - `MATCH`: States product + batch + failure reason + clear action (*"Alert. Listed substandard batch. Set this pack aside immediately and notify the drug control office."* / Hindi equivalent).
  - `NEAR MATCH`: States closest entry + asks for visual check (*"Warning. Close match found. Check batch number and expiry printed on the strip before dispensing."*).
  - `NOT LISTED`: Never says "safe" (*"Not found in current alert list. This does not confirm safety. Check the seal and licence number."*).
  - `CAREGIVER + PEDIATRIC`: Escalated plain-language stop alert emphasizing keeping the pack and speaking with a doctor/chemist.
- Runtime uses Web Speech API (`speechSynthesis`) with explicit rate/voice fallback + clear visual transcript on devices lacking a local Hindi TTS voice (plus pre-cached compact Opus audio clip architecture documented for Pilot Android builds).

---

## 5. System Architecture & Data Model

### Target Product Architecture Diagram

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    SOURCE DATA & OPTIONAL CLOUD LAYER                   │
│  CDSCO / State NSQ PDFs · Wholesale Invoices · Schedule H2 Reg. Feeds   │
│                               │                                         │
│                               ▼                                         │
│  ┌───────────────────────────────────┐   ┌───────────────────────────┐  │
│  │ Express Server (Optional Online)  │   │ Offline Signed Delta Hub  │  │
│  │ · POST /api/ocr-fallback (Gemini) │   │ · Ed25519 Manifest Signer │  │
│  │ · POST /api/repair-pdf-table      │   │ · NSQ-JSON-LD Publisher   │  │
│  │ · POST /api/parse-invoice         │   │ · SMS/USSD Digest Builder │  │
│  └─────────────────┬─────────────────┘   └─────────────┬─────────────┘  │
└────────────────────┼───────────────────────────────────┼────────────────┘
                     │ (optional online assist)          │ (monthly delta /
                     │                                   │  P2P / SMS relay)
┌────────────────────▼───────────────────────────────────▼────────────────┐
│              LAST-MILE RECALL PWA (100% OFFLINE-CAPABLE)                │
│  Service Worker (Workbox Precache) + Web Crypto Ed25519 Verifier        │
├─────────────────────────────────────────────────────────────────────────┤
│  UI Shell: Desktop Rail + 3-Zone Top Bar | Mobile 4-Tab Thumb Bar       │
│  ┌───────────┐ ┌───────────┐ ┌───────────┐ ┌───────────┐ ┌───────────┐  │
│  │ Counter / │ │ Shelf     │ │ Stock &   │ │ Ledger &  │ │ Intel &   │  │
│  │ Caregiver │ │ Sweep     │ │ Invoice   │ │ Drift     │ │ Proof Lab │  │
│  │ Scanner   │ │ Mode      │ │ Guard     │ │ Builder   │ │ + Log     │  │
│  └─────┬─────┘ └─────┬─────┘ └─────┬─────┘ └─────┬─────┘ └─────┬─────┘  │
├────────┴─────────────┴─────────────┴─────────────┴─────────────┴────────┤
│  Deterministic Client Engines (Pure TypeScript, Zero Network Required)  │
│  ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────────────┐ │
│  │ Canvas Anti-Glare│ │ GS1 / H2 QR &    │ │ Confusable Fuzzy Matcher │ │
│  │ & Quality Gate   │ │ Spoof Forensics  │ │ & Sister-Batch Detector  │ │
│  └──────────────────┘ └──────────────────┘ └──────────────────────────┘ │
│  ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────────────┐ │
│  │ Date & Anomaly   │ │ Voice Alert TTS  │ │ Synthetic Fault Factory  │ │
│  │ Normalizer       │ │ (EN / HI / Reg.) │ │ & Benchmark Runner       │ │
│  └──────────────────┘ └──────────────────┘ └──────────────────────────┘ │
├─────────────────────────────────────────────────────────────────────────┤
│  Local Persistence (IndexedDB + localStorage)                           │
│  ledger_entries · delta_manifests · stock_items · quarantine_logs       │
│  caregiver_tips · scan_history · app_prefs                              │
└─────────────────────────────────────────────────────────────────────────┘
```

### Core Data Entities

| Entity | Key Fields | Purpose |
|---|---|---|
| `LedgerEntry` | `id`, `product`, `genericName`, `batchRaw`, `batchCanonical`, `batchSkeleton`, `mfgDateRaw`, `mfgDateISO`, `expDateRaw`, `expDateISO`, `makerRaw`, `makerClean`, `state`, `reportingLab`, `failedTest`, `category` (pediatric/saline/table2/general), `h2Tier`, `gtin?`, `sourceMonth`, `anomalyFlags[]`, `clusterKey?` | Single normalized NSQ record; preserves raw strings for legal traceability |
| `DeltaManifest` | `bundleId`, `month`, `issuedAt`, `previousHash`, `entriesHash`, `signature`, `verified`, `coverage` (`reportingStates[]`, `silentStates[]`, `centralCount`, `stateCount`) | Cryptographic freshness & State Silence Stamp |
| `MatchResult` | `verdict` (`MATCH`/`NEAR_MATCH`/`NOT_LISTED`), `totalScore`, `fieldScores` (`batch`, `product`, `expiry`, `maker`), `confusableEdits[]`, `closestEntry?`, `sisterBatchAdvisories[]`, `forensicFlags[]`, `latencyMs`, `coverageSnapshot` | Complete explainable audit output for every scan |
| `StockItem` | `id`, `product`, `batchRaw`, `batchCanonical`, `qty`, `mrp`, `supplierName`, `supplierGstin`, `invoiceNo`, `invoiceDate`, `expDateISO`, `watchStatus`, `linkedMatchId?` | Inventory watchlist for zero-scan retroactive alerts & credit-note claims |
| `QuarantineRecord` | `id`, `timestamp`, `batchRaw`, `product`, `verdict`, `failedTest`, `qtyHeld`, `source` (`scan`/`sweep`/`stock`), `status` (`set_aside`/`reported`/`returned`), `inspectorRef`, `notes` | Exportable regulatory & distributor-return evidence log |
| `CaregiverTip` | `id`, `timestamp`, `batchRaw`, `product`, `district`, `observation`, `severity`, `syncStatus` (`queued_offline`) | Offline-queued anonymous citizen report draft |
| `DriftRow` | `id`, `rawLine`, `detectedIssues[]`, `suggestedFix`, `status` (`pending`/`approved`/`rejected`) | Quarantined malformed PDF/CSV row awaiting review |
| `BenchmarkSample` | `id`, `label`, `expectedVerdict`, `faultType` (`blur`/`glare`/`dot_matrix`/`lookalike`/`clean`), `ocrInput`, `predictedVerdict`, `latencyMs` | Transparent evaluation record (reports misses honestly!) |

### Seeded Demonstration Dataset (Clearly Labeled)

The app ships preloaded with a compact, **honestly labeled demonstration ledger** grounded strictly in the examples cited by the attached PPT (June 2025 CDSCO State NSQ Alert patterns: the 13 `Calcium+D3` look-alike batches `MT-25D55`–`D82`, the `Cifdoz-500` inverted date typo `Mfg Jul-27 / Exp Jun-26`, the 6 saline cluster entries, plus representative `N/A` maker entries, mixed date formats, and the 25 silent states/UTs list) so every single workflow — Scan, Sweep, Stock Guard, Ripple Graph, Repeat-Offender Map, and 5-Pack Airplane-Mode Demo — works immediately out of the box with zero mock-data deception.

---

## 6. Key Product Decisions & Trade-Offs

- **Decision 1: Deterministic Local Engine First, Server Gemini Vision Strictly Optional Fallback**
  - *Chosen Approach*: All matching, GS1/QR parsing, date normalization, anomaly checks, shelf-sweep voting, and voice alerts execute locally in TypeScript with zero network dependency. Server-side Express routes calling `gemini-helium` (`@google/genai`) are isolated strictly as optional online helpers for damaged blister photos, messy layout-drift PDFs, and invoice parsing.
  - *Why*: Guarantees airplane-mode reliability, sub-50ms verdicts, zero API key exposure, and deterministic explainability for medical safety.
  - *Alternatives Considered*: Routing every scan through cloud AI fails rural/offline requirements, adds latency, and risks non-deterministic hallucinations.

- **Decision 2: Conservative `NEAR MATCH` Threshold Over Aggressive Auto-Clear**
  - *Chosen Approach*: Any confusable-character match (`O/0`, `I/1/L`, `B/8`, `S/5`, `Z/2`, `G/6`, `D/0`), edit distance `<= 2` on look-alike runs, or low OCR confidence routes to `NEAR MATCH`, never `NOT LISTED`.
  - *Why*: Asymmetric harm — one extra visual check takes 3 seconds; one missed failed batch can harm a child.

- **Decision 3: Honest State Coverage Stamp & Real Signature Verification**
  - *Chosen Approach*: Stamp every `NOT LISTED` result with reporting vs silent states (25 silent states/UTs highlighted from the deck) and bundle age, verified with Web Crypto Ed25519 signatures.
  - *Why*: Directly prevents false comfort and protects against tampered recall files.

- **Decision 4: Dual Mobile/Desktop Ergonomics Without Desert-Island Framing**
  - *Chosen Approach*: Full-width desktop console (`232px` rail + spacious multi-column grids) collapsing gracefully to a `<= 15%` sticky thumb-zone bottom bar on `375px–430px` phones.
  - *Why*: Pharmacists/regulators use desktops and tablets; ASHA workers and caregivers use phones one-handed.

- **Decision 5: Local-First Storage Now, Federated Cloud Sync for Pilot/National**
  - *Chosen Approach*: IndexedDB + `localStorage` power the full app offline with zero login barrier. Cloud multi-device sync, federated Sentinel telemetry, and CDSCO/SLA root signing are cleanly decoupled behind the `DeltaManifest` and `NSQ-JSON-LD` contracts for Pilot/National rollout.
  - *Why*: Keeps the hackathon demo instant and zero-friction in airplane mode while preserving a clean path to national deployment.

---

## 7. Security, Privacy & Regulatory Compliance Plan

- **Server-Side API Isolation**: `GEMINI_API_KEY` stays strictly on the Express backend (`server.ts`); no client-side SDK imports, no key-entry UI, `store: false` on all stateless `ai.interactions.create()` calls.
- **No Unverified Injection**: CSV/PDF imports parse text defensively with strict field length caps, HTML-safe React rendering, and formula-injection escaping (`=`, `+`, `-`, `@` prefixed on CSV export).
- **Cryptographic Integrity**: Every delta update validates SHA-256 chain hash and Ed25519 signature before committing to IndexedDB; unsigned bundles are rejected or explicitly tagged *unverified test import*.
- **Zero Patient PII**: Caregiver tips and federated Sentinel rollups contain no names, phone numbers, prescriptions, or store identities — only anonymized district/batch/category aggregates.
- **Medical Disclaimer & Non-Clearance Copy**: Global guard ensures no UI string ever outputs `"Safe"`, `"Verified Genuine"`, or `"Cleared"` on a `NOT LISTED` verdict.

---

## 8. Proof, Live Demo Protocol & 4 Core Benchmarks

Built directly into the **Proof & Benchmarks** module so judges can run Slide 7's exact evaluation live in airplane mode:

1. **Live 5-Pack Airplane-Mode Demo**: Pre-configured rapid sequence (2 listed packs including a noisy OCR read + 3 not-listed packs including a sister-batch advisory), logging exact verdict and milliseconds per scan.
2. **10-Batch Manual vs. Scan Timing Race**: Split-screen interactive comparison letting a judge time searching a raw 130-row unsearchable PDF table manually versus scanning through Last-Mile Recall.
3. **4 Quantitative Benchmark Cards (Computed Live, Never Hardcoded Vanity Scores)**:
   - *Ledger Field Accuracy* — % of fields accurately normalized across raw messy test rows (including mixed dates & missing makers).
   - *Recall at 1% False Alerts* — live synthetic benchmark sweeping `MT-25D55`–`D82` confusables and non-listed look-alikes, explicitly reporting **Miss Rate** per Slide 7.
   - *Median Time to Verdict* — measured in real milliseconds from scan trigger to spoken alert playback.
   - *Manual vs. Scan Time (10 Batches)* — measured elapsed delta in seconds.

---

## 9. Phased Execution & Rollout Roadmap

### In-App Immediate Build Phases (Upon Approval)

1. **Phase A — Foundation, Design System & PWA Shell**: Configure fonts (`Fraunces`, `Public Sans`, `IBM Plex Mono`), deep-teal clinical CSS theme tokens, `vite-plugin-pwa` manifest/icons/service worker, responsive desktop rail + mobile thumb bar, `useOnlineStatus`, and `PWAInstallButton`.
2. **Phase B — Deterministic Core Engines & Signed Demo Ledger**: Build the date/anomaly normalizer, confusable-aware fuzzy matcher, sister-batch ripple detector, GS1 DataMatrix/H2 QR decoder + spoof checker, Web Crypto Ed25519 manifest signer/verifier, SMS digest encoder, multilingual voice engine, IndexedDB/`localStorage` persistence store, and PPT-grounded demonstration ledger.
3. **Phase C — Primary Counter Experience (Scan, Caregiver Mode & Shelf Sweep)**: Build the main Scan screen (camera + image upload + canvas anti-glare/sharpness gate + GS1 QR input + manual entry + verdict card + forensic warnings + voice player), Caregiver Pocket Check mode, and live/simulated Shelf Sweep view with stability voting & cooldowns.
4. **Phase D — Operational Workflows (Stock/Invoice Guard, Quarantine Log, Ledger Builder)**: Build invoice/CSV stock ingestion, auto-retroactive alert matching, printable GST Credit-Note & Form-19 Quarantine Packet, Quarantine Log with CSV/JSON/Print export, PDF/CSV/JSON Ledger Importer with schema-drift quarantine queue, and `NSQ-JSON-LD` exporter.
5. **Phase E — Intelligence & Proof Modules**: Build Repeat-Offender India Map + Maker Clusters, interactive SVG Recall Ripple Graph, Sentinel Smart Sampling Ranker, Live 5-Pack Airplane-Mode Demo Runner, 10-Batch Manual-vs-Scan Timer, and Canvas Synthetic Foil Fault Benchmark Factory.
6. **Phase F — Optional Server-Side Gemini Assist (`server.ts`)**: Add Express backend mounting Vite in dev with graceful offline fallback for `POST /api/ocr-fallback`, `POST /api/repair-pdf-table`, and `POST /api/parse-invoice` using `@google/genai` `gemini-helium`.
7. **Phase G — Visual Polish, Verification & Build Check**: Generate 3 curated visual assets (blister macro, pharmacy counter, rural field kit), audit `44px` touch targets, `<= 15%` mobile sticky cap, zero-pill discipline, and run `compile_applet` + `lint_applet` together.

### Real-World Deployment Roadmap (Post-Hackathon, Slide 11 Expanded)

| Phase | Scope | Milestones |
|---|---|---|
| **Hackathon (Demo)** | Live offline-first PWA | 1+ month messy PDF/CSV cleaned, 5-pack airplane-mode scan demo, Shelf Sweep, Stock Guard, Quarantine export, Ripple Graph, Ed25519 demo |
| **Next (District Pilot)** | 20–50 pharmacies + ASHA PHC blocks | Multi-month ledger history, Android native ML Kit/PaddleOCR build, pre-cached Opus Indic audio packs, P2P sneakernet relay testing, field accuracy audit |
| **Then (State Scale)** | Full SLA ecosystem & distributors | Invoice ERP webhooks, automated GST credit-note workflow, SMS/USSD & IVR relay gateway, smart sampling pilot across silent districts |
| **Later (National Partner)** | CDSCO / MoHFW / ABDM alignment | Replace monthly PDFs with signed **`NSQ-JSON-LD`** API feed, enforce Schedule H2 Table 2 rollout (`G.S.R. 506(E)` 2027–2028), federated Sentinel heatmap |

---

## 10. Interactive Component & State Verification Matrix

| Component | User Action | State Mutation & Visible Result |
|---|---|---|
| **Scan Screen** | Upload blister / snap camera / enter `MT-25O55` / paste GS1 QR | Pre-processes image, parses QR or text, runs fuzzy matcher, shows verdict + field score breakdown + Coverage Stamp + speaks EN/HI alert |
| **Forensic Check** | Paste QR with batch `MT-25D55` + printed batch `MT-25D88` | Triggers `QR_VS_PRINTED_MISMATCH` warning alongside `MATCH` on QR lot |
| **Caregiver Toggle** | Switch `Counter` → `Caregiver` | Simplifies copy to pictograms + plain language, elevates urgency for pediatric syrup/Table 2 drugs, enables offline tip queue |
| **Shelf Sweep** | Start camera or run 6-pack simulated shelf sweep | Updates sharpness/glare HUD, votes across 3 frames, pins flagged packs after stability threshold, commits batch to Quarantine Log |
| **Stock & Invoice Guard** | Import CSV / paste invoice line | Auto-matches against ledger, flags failed & sister batches, generates printable Credit-Note + Form-19 packet |
| **Ledger Builder** | Paste messy June 2025 PDF rows (`Apr-24`, `Jul-27/Jun-26`, `N/A`) | Shows side-by-side raw → normalized output, routes malformed rows to Drift Quarantine, validates Ed25519 signature, exports `NSQ-JSON-LD` & SMS digest |
| **Map / Ripple / Sentinel** | Filter state, click maker cluster, inspect `MT-25D55..D82` node | Updates interactive SVG highlights, shows silent-state coverage gaps, ranks lab sampling priorities |
| **Proof & Benchmarks** | Run 5-pack demo, 10-batch race, synthetic fault test | Measures live elapsed ms, computes field accuracy / Recall@1% FAR / miss rate |
| **PWA Shell** | Click `Install App` / toggle network offline | Fires install prompt or iOS modal; shows non-intrusive offline indicator while every local feature stays 100% functional |
