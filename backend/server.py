"""Production-hardened local & server FastAPI backend for Last-Mile Recall (FH-2).

Addresses all 5 chemist deployment requirements:
  1. Live automated CDSCO NSQ/Spurious sync + SQLite storage + Ed25519 signed bundles.
  2. Single-origin static PWA serving (serves built `dist/` alongside `/api/*` behind HTTPS).
  3. Fast non-blocking RapidOCR (`<= 960px` resize, asyncio threadpool) + 10/20 MB limits + IP rate limiting.
  4. OpenCV Barcode/QR detection + 3x tight-crop upscaling.
  5. Real SQLite persistence for Quarantine Reports and Caregiver Tips.
"""
from __future__ import annotations

import asyncio
import hmac
import io
import os
import re
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pdfplumber
from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from rapidocr_onnxruntime import RapidOCR

from backend.sync_cdsco import (
    ensure_db,
    fetch_and_sync_cdsco,
    load_latest_bundle_from_db,
)

BASE_DIR = Path(__file__).resolve().parent
DIST_DIR = BASE_DIR.parent / "dist"

MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_PDF_BYTES = 20 * 1024 * 1024
RATE_LIMIT_PER_MIN = int(os.getenv("LMR_RATE_LIMIT_PER_MIN", "60"))
ADMIN_TOKEN = os.getenv("LMR_ADMIN_TOKEN", "").strip()
AUTO_SYNC_ENABLED = os.getenv("LMR_AUTO_SYNC", "true").lower() == "true"
SYNC_INTERVAL_SECONDS = int(os.getenv("LMR_SYNC_INTERVAL_HOURS", "24")) * 3600

allowed_origins_env = os.getenv("LMR_ALLOWED_ORIGINS", "*").strip()
ALLOWED_ORIGINS = [o.strip() for o in allowed_origins_env.split(",") if o.strip()] or ["*"]


async def _periodic_cdsco_sync() -> None:
    while True:
        await asyncio.sleep(SYNC_INTERVAL_SECONDS)
        try:
            await asyncio.to_thread(fetch_and_sync_cdsco)
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_db().close()
    task = asyncio.create_task(_periodic_cdsco_sync()) if AUTO_SYNC_ENABLED else None
    try:
        yield
    finally:
        if task:
            task.cancel()


app = FastAPI(title="Last-Mile Recall Engine", version="2.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

_ocr_engine = RapidOCR()
_barcode_detector = cv2.barcode.BarcodeDetector()
_qr_detector = cv2.QRCodeDetector()
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)

KNOWN_DRUGS = [
    "PARACETAMOL",
    "ACETAMINOPHEN",
    "AMOXICILLIN",
    "AMOXYCILLIN",
    "AMOXITAJ",
    "EVOPARA",
    "AZITHROMYCIN",
    "CIPROFLOXACIN",
    "CIFDOZ",
    "CEFADROXIL",
    "CEFIXIME",
    "METFORMIN",
    "PANTOPRAZOLE",
    "DOMPERIDONE",
    "TELMISARTAN",
    "CALCIUM",
    "CHOLECALCIFEROL",
    "IBUPROFEN",
    "DICLOFENAC",
    "OMEPRAZOLE",
    "CETIRIZINE",
    "LEVOFLOXACIN",
    "OFLOXACIN",
    "ATORVASTATIN",
    "SODIUM CHLORIDE",
]

BOILERPLATE_RE = re.compile(
    r"^(dispense|each|cach|capsule\s*contains|tablet\s*contains|equivalent|usual|important|keep|store|see\s*accompanying|directed|controlled|made\s*in|rx\s*only|"
    r"composition|dosage|warning|caution|manufactured|mfd|excipients|sch\.?\s*h|schedule|mfg\.?\s*lic|"
    r"registered|treatment|continue)",
    re.IGNORECASE,
)


def _enforce_rate_limit(request: Request) -> None:
    ip = request.client.host if request.client else "unknown"
    now = time.monotonic()
    q = _rate_buckets[ip]
    while q and now - q[0] > 60.0:
        q.popleft()
    if len(q) >= RATE_LIMIT_PER_MIN:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please wait a few seconds.")
    q.append(now)


def _poly_to_norm_bbox(poly: list[list[float]], w: int, h: int) -> dict[str, float]:
    xs = [float(p[0]) for p in poly]
    ys = [float(p[1]) for p in poly]
    x0 = max(0.0, min(xs) / max(1, w))
    y0 = max(0.0, min(ys) / max(1, h))
    x1 = min(1.0, max(xs) / max(1, w))
    y1 = min(1.0, max(ys) / max(1, h))
    return {
        "x": round(x0, 4),
        "y": round(y0, 4),
        "w": round(max(0.015, x1 - x0), 4),
        "h": round(max(0.015, y1 - y0), 4),
    }


def _detect_barcodes(img: np.ndarray) -> tuple[str | None, str | None, list[dict[str, Any]]]:
    h, w = img.shape[:2]
    regions: list[dict[str, Any]] = []
    decoded_text: str | None = None
    decoded_type: str | None = None

    try:
        q_ok, q_infos, q_pts, _ = _qr_detector.detectAndDecodeMulti(img)
        if q_ok and q_infos:
            for idx, txt in enumerate(q_infos):
                if txt:
                    decoded_text = txt
                    decoded_type = "QR_CODE"
                    if q_pts is not None and idx < len(q_pts):
                        regions.append(
                            {
                                "id": f"cv-qr-{idx}",
                                "kind": "barcode",
                                "label": "QR Code",
                                "text": txt,
                                "bbox": _poly_to_norm_bbox(q_pts[idx].tolist(), w, h),
                                "confidence": 0.99,
                                "source": "barcode-detector",
                            }
                        )
                    break
    except Exception:
        pass

    try:
        ok, infos, types, pts = _barcode_detector.detectAndDecodeWithType(img)
        if pts is not None:
            for idx in range(len(pts)):
                poly = pts[idx].tolist()
                bbox = _poly_to_norm_bbox(poly, w, h)
                info = infos[idx] if idx < len(infos) else ""
                btype = types[idx] if idx < len(types) else "BARCODE"

                if not info:
                    xs = [int(p[0]) for p in poly]
                    ys = [int(p[1]) for p in poly]
                    pad_x = max(12, int((max(xs) - min(xs)) * 0.15))
                    pad_y = max(12, int((max(ys) - min(ys)) * 0.2))
                    x0 = max(0, min(xs) - pad_x)
                    y0 = max(0, min(ys) - pad_y)
                    x1 = min(w, max(xs) + pad_x)
                    y1 = min(h, max(ys) + pad_y)
                    roi = img[y0:y1, x0:x1]
                    if roi.size > 0:
                        up = cv2.resize(roi, None, fx=3.0, fy=3.0, interpolation=cv2.INTER_CUBIC)
                        ok2, infos2, types2, _ = _barcode_detector.detectAndDecodeWithType(up)
                        if ok2 and infos2 and infos2[0]:
                            info = infos2[0]
                            btype = types2[0] if types2 else "BARCODE"

                if info and not decoded_text:
                    decoded_text = info
                    decoded_type = btype or "BARCODE"

                regions.append(
                    {
                        "id": f"cv-bar-{idx}",
                        "kind": "barcode",
                        "label": f"{btype} Barcode" if info else "Barcode Region",
                        "text": info or "Located barcode area",
                        "bbox": bbox,
                        "confidence": 0.99 if info else 0.78,
                        "source": "barcode-detector",
                    }
                )
    except Exception:
        pass

    return decoded_text, decoded_type, regions


def _parse_ocr_lines(
    ocr_items: list[tuple[list[list[float]], str, float]], w: int, h: int
) -> dict[str, Any]:
    lines_clean: list[dict[str, Any]] = []
    for box, txt, conf in ocr_items:
        t = str(txt).strip()
        if t:
            lines_clean.append({"box": box, "text": t, "conf": float(conf)})

    full_text = "\n".join(item["text"] for item in lines_clean)

    ndc: str | None = None
    batch: str | None = None
    expiry: str | None = None
    mfg: str | None = None
    maker: str | None = None
    gtin: str | None = None
    serial: str | None = None
    product: str | None = None

    regions: list[dict[str, Any]] = []
    seen_kinds: set[str] = set()

    def add_region(kind: str, label: str, text: str, item: dict[str, Any]) -> None:
        if kind in seen_kinds:
            return
        seen_kinds.add(kind)
        regions.append(
            {
                "id": f"rapid-{kind}",
                "kind": kind,
                "label": label,
                "text": text,
                "bbox": _poly_to_norm_bbox(item["box"], w, h),
                "confidence": round(item["conf"], 2),
                "source": "paddle-ocr",
            }
        )

    for idx, item in enumerate(lines_clean):
        txt = item["text"]
        compact = txt.replace(" ", "")

        if not ndc:
            m = re.search(r"\bNDC\s*[:#]?\s*(\d{4,5}[-–]\d{3,4}[-–]\d{1,2})\b", txt, re.I)
            if m:
                ndc = m.group(1).replace("–", "-")
                add_region("ndc", "NDC Code", ndc, item)

        if not gtin:
            m = re.search(r"\bGTIN\s*[:#]?\s*([A-Z0-9_\-]{6,22})", txt, re.I)
            if m:
                gtin = m.group(1).strip()
            else:
                m2 = re.search(r"\b(890\d{10}|3\d{11})\b", compact)
                if m2:
                    gtin = m2.group(1)

        if not serial:
            m = re.search(r"\b(?:SER|SERIAL)\s*[:#]?\s*([A-Z0-9_\-]{4,24})", txt, re.I)
            if m:
                serial = m.group(1).strip()

        if not batch:
            m = re.search(
                r"(?:B\.?\s*NO\.?|BATCH\s*(?:NO\.?|#)?|LOT\s*(?:NO\.?|#)?)\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9_\-\/]{2,20})",
                txt,
                re.I,
            )
            if m and not re.match(r"^(EXP|MFG|DATE|NO|LIC)$", m.group(1), re.I):
                batch = m.group(1).upper()
                add_region("batch", "Batch / Lot", batch, item)

        if not expiry:
            m = re.search(
                r"(?:EXP(?:IRY)?(?:\s*DATE)?|USE\s*BEFORE|BEST\s*BEFORE)\s*[:.\-]?\s*([A-Za-z0-9_\-\/.]{4,16})",
                txt,
                re.I,
            )
            if m and not re.match(r"^(DATE)$", m.group(1), re.I):
                expiry = m.group(1).strip()
                add_region("expiry", "Expiry Date", expiry, item)

        if not mfg:
            m = re.search(
                r"(?:MFG(?!\.\s*LIC)|MFD|MANUF(?:\.|ACTURED)?)(?:\s*DATE)?\s*[:.\-]?\s*([A-Za-z]{3,9}[\s\-\/.]\d{2,4}|\d{1,2}[\-\/.]\d{2,4})",
                txt,
                re.I,
            )
            if m:
                mfg = m.group(1).strip()
                add_region("mfg", "Mfg Date", mfg, item)

        if not maker:
            m = re.search(r"(?:Mfd\.?\s*by|Manufactured\s*by|Marketed\s*by)\s*[:.\-]?\s*(.+)", txt, re.I)
            if m:
                rest = m.group(1).strip()
                if len(rest) >= 4 and not re.match(r"^(lic|no\.?|date)", rest, re.I):
                    maker = rest[:64]
                    add_region("maker", "Manufacturer", maker, item)
                elif idx + 1 < len(lines_clean):
                    nxt = lines_clean[idx + 1]["text"]
                    if len(nxt) >= 8 and re.search(r"(inc|llc|ltd|pharma|labs|antibiotics|corp|pvt)", nxt, re.I):
                        maker = nxt[:64]
                        add_region("maker", "Manufacturer", maker, lines_clean[idx + 1])

    if not maker:
        for item in lines_clean:
            if re.search(
                r"\b(labs?\s*limited|laboratories|pharmaceuticals?|antibiotics|llc|inc\.|biologics)\b",
                item["text"],
                re.I,
            ):
                if len(item["text"]) <= 64 and not BOILERPLATE_RE.search(item["text"]):
                    maker = item["text"]
                    add_region("maker", "Manufacturer", maker, item)
                    break

    best_score = -1
    best_item: dict[str, Any] | None = None
    for item in lines_clean:
        txt = item["text"]
        if BOILERPLATE_RE.search(txt):
            continue
        if re.search(r"(?:B\.?\s*NO|BATCH|LOT|EXP|MFG|MFD|NDC|GTIN|SER|SERIAL|LIC\.?\s*NO)\s*[:#.]", txt, re.I):
            continue
        alpha_cnt = len(re.findall(r"[A-Za-z]", txt))
        if alpha_cnt < 4:
            continue

        score = 0
        upper = txt.upper()
        if any(d in upper for d in KNOWN_DRUGS):
            score += 8
        if re.search(r"\b\d+\s*(mg|mcg|g|ml|%)\b", txt, re.I):
            score += 4
        if re.search(r"\b(capsules?|tablets?|syrup|suspension|injection|cream|drops|usp|ip|bp)\b", txt, re.I):
            score += 3
        if len(txt) > 50:
            score -= 3

        if score > best_score:
            best_score = score
            best_item = item

    if best_item:
        product = best_item["text"][:64]
        if not re.search(r"\d+\s*(mg|mcg|g|ml|%)", product, re.I):
            for item in lines_clean:
                if re.match(r"^\d+(?:\.\d+)?\s*(mg|mcg|g|ml)$", item["text"].replace(" ", ""), re.I):
                    product = f"{product} {item['text']}"
                    break
        add_region("product", "Medicine Name", product, best_item)

    avg_conf = sum(i["conf"] for i in lines_clean) / len(lines_clean) if lines_clean else 0.0

    return {
        "rawText": full_text,
        "confidence": round(avg_conf, 2),
        "parsedProduct": product,
        "parsedBatch": batch,
        "parsedExpiry": expiry,
        "parsedMfg": mfg,
        "parsedNdc": ndc,
        "parsedMaker": maker,
        "parsedSerial": serial,
        "parsedGtin": gtin,
        "regions": regions,
    }


def _run_ocr_sync(raw_bytes: bytes) -> dict[str, Any]:
    t0 = time.perf_counter()
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=400, detail="Invalid image file.")

    # Barcode detection on original crisp frame
    barcode_text, barcode_format, bar_regions = _detect_barcodes(img)

    # Cap max dimension to 1400px so small foil batch text stays crisp while bounding CPU time
    h, w = img.shape[:2]
    max_side = max(h, w)
    ocr_img = img
    if max_side > 1400:
        scale = 1400.0 / max_side
        ocr_img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    elif w < 420:
        ocr_img = cv2.resize(img, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC)
    oh, ow = ocr_img.shape[:2]

    ocr_res, _ = _ocr_engine(ocr_img)
    parsed = _parse_ocr_lines(ocr_res or [], ow, oh)

    merged_regions = list(bar_regions)
    for reg in parsed["regions"]:
        if reg["kind"] == "barcode" and bar_regions:
            continue
        merged_regions.append(reg)

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    numeric_gtin = (
        parsed["parsedGtin"]
        if parsed["parsedGtin"] and re.match(r"^\d{8,14}$", parsed["parsedGtin"])
        else None
    )

    return {
        "engine": "PaddleOCR (RapidOCR ONNX)",
        "barcodeText": barcode_text or numeric_gtin,
        "barcodeFormat": barcode_format or ("OCR-EAN" if numeric_gtin else None),
        "rawText": parsed["rawText"],
        "confidence": parsed["confidence"],
        "parsedProduct": parsed["parsedProduct"],
        "parsedBatch": parsed["parsedBatch"],
        "parsedExpiry": parsed["parsedExpiry"],
        "parsedMfg": parsed["parsedMfg"],
        "parsedNdc": parsed["parsedNdc"],
        "parsedMaker": parsed["parsedMaker"],
        "parsedSerial": parsed["parsedSerial"],
        "parsedGtin": parsed["parsedGtin"],
        "regions": merged_regions,
        "elapsedMs": elapsed_ms,
    }


def _parse_pdf_sync(raw_bytes: bytes) -> dict[str, Any]:
    rows_text: list[str] = []
    tables_found = 0
    with pdfplumber.open(io.BytesIO(raw_bytes)) as pdf:
        pages_scanned = len(pdf.pages)
        for page in pdf.pages:
            tables = page.extract_tables() or []
            if tables:
                tables_found += len(tables)
                for tbl in tables:
                    for row in tbl:
                        cleaned = [str(cell or "").replace("\n", " ").strip() for cell in row]
                        if any(cleaned):
                            rows_text.append(" | ".join(cleaned))
            else:
                txt = page.extract_text() or ""
                for line in txt.splitlines():
                    if line.strip():
                        rows_text.append(line.strip())
    return {
        "engine": "pdfplumber",
        "pagesScanned": pages_scanned,
        "tablesFound": tables_found,
        "rawExtractedText": "\n".join(rows_text),
    }


@app.get("/api/health")
def health() -> dict[str, Any]:
    bundle = load_latest_bundle_from_db()
    return {
        "ok": True,
        "ocrEngine": "RapidOCR (PaddleOCR PP-OCRv4 ONNX)",
        "pdfEngine": "pdfplumber",
        "barcodeEngine": "OpenCV BarcodeDetector + QRCodeDetector",
        "ledgerCount": len(bundle["entries"]) if bundle else 0,
        "latestBundleId": bundle["manifest"]["bundleId"] if bundle else None,
    }


@app.post("/api/ocr")
async def scan_image(request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    _enforce_rate_limit(request)
    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 10 MB limit.")
    return await asyncio.to_thread(_run_ocr_sync, raw_bytes)


@app.post("/api/parse-pdf")
async def parse_pdf(request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    _enforce_rate_limit(request)
    raw_bytes = await file.read()
    if len(raw_bytes) > MAX_PDF_BYTES:
        raise HTTPException(status_code=413, detail="PDF exceeds 20 MB limit.")
    if not raw_bytes.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid PDF.")
    return await asyncio.to_thread(_parse_pdf_sync, raw_bytes)


@app.get("/api/ledger/latest")
def get_latest_ledger() -> dict[str, Any]:
    bundle = load_latest_bundle_from_db()
    if not bundle:
        raise HTTPException(status_code=404, detail="No synced CDSCO ledger available yet.")
    return bundle


@app.post("/api/ledger/sync")
async def sync_cdsco_now(
    request: Request,
    x_admin_token: str | None = Header(default=None),
) -> dict[str, Any]:
    _enforce_rate_limit(request)
    if ADMIN_TOKEN and not hmac.compare_digest(x_admin_token or "", ADMIN_TOKEN):
        raise HTTPException(status_code=401, detail="Valid X-Admin-Token required for manual sync.")
    try:
        summary = await asyncio.to_thread(fetch_and_sync_cdsco)
        bundle = load_latest_bundle_from_db()
        return {"status": "synced", **summary, "bundle": bundle}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"CDSCO upstream sync failed: {exc}") from exc


class QuarantinePayload(BaseModel):
    id: str = Field(..., min_length=2, max_length=80)
    batchRaw: str = Field(..., min_length=1, max_length=80)
    product: str = Field(..., min_length=1, max_length=180)
    verdict: str = Field(..., min_length=1, max_length=40)
    failedTest: str = Field(..., min_length=1, max_length=400)
    qtyHeld: int = Field(default=1, ge=1, le=100000)
    source: str = Field(default="scan", max_length=32)
    status: str = Field(default="set_aside", max_length=32)
    inspectorRef: str = Field(default="", max_length=80)
    notes: str = Field(default="", max_length=500)
    timestamp: str | None = None


class CaregiverTipPayload(BaseModel):
    id: str = Field(..., min_length=2, max_length=80)
    batchRaw: str = Field(..., min_length=1, max_length=80)
    product: str = Field(..., min_length=1, max_length=180)
    district: str = Field(..., min_length=1, max_length=100)
    observation: str = Field(..., min_length=2, max_length=1000)
    severity: str = Field(default="standard", max_length=32)
    timestamp: str | None = None


@app.post("/api/reports/quarantine")
def save_quarantine_report(request: Request, payload: QuarantinePayload) -> dict[str, Any]:
    _enforce_rate_limit(request)
    conn = ensure_db()
    ts = payload.timestamp or datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        INSERT OR REPLACE INTO quarantine_reports
        (id, batch_raw, product, verdict, failed_test, qty_held, source, status, inspector_ref, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            payload.id,
            payload.batchRaw,
            payload.product,
            payload.verdict,
            payload.failedTest,
            payload.qtyHeld,
            payload.source,
            payload.status,
            payload.inspectorRef,
            payload.notes,
            ts,
        ),
    )
    conn.commit()
    conn.close()
    return {"ok": True, "id": payload.id, "syncedAt": ts}


@app.post("/api/reports/caregiver-tip")
def save_caregiver_tip(request: Request, payload: CaregiverTipPayload) -> dict[str, Any]:
    _enforce_rate_limit(request)
    conn = ensure_db()
    ts = payload.timestamp or datetime.now(timezone.utc).isoformat()
    conn.execute(
        """
        INSERT OR REPLACE INTO caregiver_tips
        (id, batch_raw, product, district, observation, severity, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            payload.id,
            payload.batchRaw,
            payload.product,
            payload.district,
            payload.observation,
            payload.severity,
            ts,
        ),
    )
    conn.commit()
    conn.close()
    return {"ok": True, "id": payload.id, "syncedAt": ts}


@app.get("/api/reports/summary")
def get_reports_summary() -> dict[str, Any]:
    conn = ensure_db()
    q_cnt = conn.execute("SELECT COUNT(*) FROM quarantine_reports").fetchone()[0]
    t_cnt = conn.execute("SELECT COUNT(*) FROM caregiver_tips").fetchone()[0]
    conn.close()
    return {"quarantineCount": q_cnt, "caregiverTipCount": t_cnt}


# Serve built PWA static assets & SPA fallback in single-origin production deployments
if DIST_DIR.exists():
    assets_dir = DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API route not found.")
        candidate = (DIST_DIR / full_path).resolve()
        if full_path and candidate.is_file() and str(candidate).startswith(str(DIST_DIR.resolve())):
            return FileResponse(str(candidate))
        return FileResponse(str(DIST_DIR / "index.html"))
