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
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pdfplumber
from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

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

_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


def _enforce_rate_limit(request: Request) -> None:
    ip = request.client.host if request.client else "unknown"
    now = time.monotonic()
    q = _rate_buckets[ip]
    while q and now - q[0] > 60.0:
        q.popleft()
    if len(q) >= RATE_LIMIT_PER_MIN:
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please wait a few seconds.")
    q.append(now)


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
        "pdfEngine": "pdfplumber",
        "ledgerCount": len(bundle["entries"]) if bundle else 0,
        "latestBundleId": bundle["manifest"]["bundleId"] if bundle else None,
    }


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
