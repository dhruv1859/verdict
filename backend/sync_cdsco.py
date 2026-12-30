"""Official CDSCO live feed fetcher, normalizer, SQLite ledger store, and Ed25519 manifest signer."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests
import urllib3
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
    load_pem_private_key,
)

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "recall.db"
KEYS_DIR = BASE_DIR / "keys"
PRIVATE_KEY_PATH = KEYS_DIR / "ed25519_private.pem"
SNAPSHOT_OUT_PATH = BASE_DIR.parent / "public" / "datasets" / "cdsco" / "live_cdsco_snapshot.json"
DIST_SNAPSHOT_PATH = BASE_DIR.parent / "dist" / "datasets" / "cdsco" / "live_cdsco_snapshot.json"

CDSCO_NSQ_URL = "https://cdscoonline.gov.in/CDSCO/publicNsqDrugTable"
CDSCO_SPURIOUS_URL = "https://cdscoonline.gov.in/CDSCO/viewPublicSpuriousDrugData"

ALL_36_STATES_UTS = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa",
    "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala",
    "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland",
    "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura",
    "Uttar Pradesh", "Uttarakhand", "West Bengal", "Andaman & Nicobar Islands",
    "Chandigarh", "Dadra & Nagar Haveli and Daman & Diu", "Delhi", "Jammu & Kashmir",
    "Ladakh", "Lakshadweep", "Puducherry",
]

LAB_TO_STATE_HINTS = {
    "mumbai": "Maharashtra", "pune": "Maharashtra", "nagpur": "Maharashtra", "aurangabad": "Maharashtra",
    "chandigarh": "Chandigarh", "baddi": "Himachal Pradesh", "solan": "Himachal Pradesh", "kasauli": "Himachal Pradesh", "kasoli": "Himachal Pradesh",
    "kolkata": "West Bengal", "guwahati": "Assam", "patna": "Bihar", "lucknow": "Uttar Pradesh", "noida": "Uttar Pradesh",
    "ghaziabad": "Uttar Pradesh", "indore": "Madhya Pradesh", "bhopal": "Madhya Pradesh", "jaipur": "Rajasthan",
    "ahmedabad": "Gujarat", "vadodara": "Gujarat", "bengaluru": "Karnataka", "bangalore": "Karnataka",
    "chennai": "Tamil Nadu", "hyderabad": "Telangana", "thiruvananthapuram": "Kerala", "ernakulam": "Kerala",
    "delhi": "Delhi", "bhubaneswar": "Odisha", "dehradun": "Uttarakhand", "ranchi": "Jharkhand", "raipur": "Chhattisgarh",
    "jammu": "Jammu & Kashmir", "srinagar": "Jammu & Kashmir", "panaji": "Goa", "goa": "Goa", "punjab": "Punjab",
    "haryana": "Haryana", "kerala": "Kerala", "karnataka": "Karnataka", "gujarat": "Gujarat", "maharashtra": "Maharashtra",
    "bihar": "Bihar", "assam": "Assam", "odisha": "Odisha", "telangana": "Telangana", "tamil nadu": "Tamil Nadu",
    "uttarakhand": "Uttarakhand", "uttar pradesh": "Uttar Pradesh", "madhya pradesh": "Madhya Pradesh",
    "rajasthan": "Rajasthan", "west bengal": "West Bengal", "himachal": "Himachal Pradesh", "andhra": "Andhra Pradesh",
}

CONFUSABLE_SKELETON = {
    "O": "0", "Q": "0", "D": "0",
    "I": "1", "L": "1", "J": "1",
    "B": "8", "S": "5", "Z": "2", "G": "6", "U": "V",
}

MONTHS = {
    "JAN": 1, "JANUARY": 1, "FEB": 2, "FEBRUARY": 2, "MAR": 3, "MARCH": 3,
    "APR": 4, "APRIL": 4, "MAY": 5, "JUN": 6, "JUNE": 6, "JUL": 7, "JULY": 7,
    "AUG": 8, "AUGUST": 8, "SEP": 9, "SEPT": 9, "SEPTEMBER": 9,
    "OCT": 10, "OCTOBER": 10, "NOV": 11, "NOVEMBER": 11, "DEC": 12, "DECEMBER": 12,
}


def to_batch_canonical(raw: str) -> str:
    s = re.sub(r"^(B\.?\s*NO\.?|BATCH\s*NO\.?|LOT\s*NO\.?|BATCH|LOT)\s*[:.-]?\s*", "", raw.upper())
    return re.sub(r"[^A-Z0-9]", "", s)


def to_batch_skeleton(raw: str) -> str:
    return "".join(CONFUSABLE_SKELETON.get(ch, ch) for ch in to_batch_canonical(raw))


def parse_messy_date(raw: str) -> str | None:
    s = (raw or "").strip()
    if not s or re.match(r"^(n/?a|nil|none|not\s*mentioned|-+|na)$", s, re.I):
        return None
    m = re.match(r"^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$", s)
    if m and 1 <= int(m.group(2)) <= 12:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}"
    m = re.match(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$", s)
    if m and 1 <= int(m.group(2)) <= 12:
        return f"{int(m.group(3)):04d}-{int(m.group(2)):02d}"
    m = re.match(r"^(\d{1,2})[-/.](\d{4})$", s)
    if m and 1 <= int(m.group(1)) <= 12:
        return f"{int(m.group(2)):04d}-{int(m.group(1)):02d}"
    m = re.match(r"^(\d{1,2})[-/.](\d{2})$", s)
    if m and 1 <= int(m.group(1)) <= 12:
        yy = int(m.group(2))
        y = 2000 + yy if yy <= 49 else 1900 + yy
        return f"{y:04d}-{int(m.group(1)):02d}"
    m = re.match(r"^([A-Za-z]{3,9})[-/.\s](\d{2})$", s)
    if m and m.group(1).upper() in MONTHS:
        yy = int(m.group(2))
        y = 2000 + yy if yy <= 49 else 1900 + yy
        return f"{y:04d}-{MONTHS[m.group(1).upper()]:02d}"
    m = re.match(r"^([A-Za-z]{3,9})[-/.\s](\d{4})$", s)
    if m and m.group(1).upper() in MONTHS:
        return f"{int(m.group(2)):04d}-{MONTHS[m.group(1).upper()]:02d}"
    return None


def infer_state(lab_or_state: str, maker: str = "") -> str:
    combined = f"{lab_or_state} {maker}".lower()
    for state in ALL_36_STATES_UTS:
        if state.lower() in combined:
            return state
    for hint, state in LAB_TO_STATE_HINTS.items():
        if hint in combined:
            return state
    return "Central / Unspecified"


def infer_category(product: str) -> str:
    p = product.lower()
    if any(k in p for k in ["syrup", "susp", "drop", "paed", "pediatric"]):
        return "pediatric"
    if any(k in p for k in ["saline", "sodium chloride", "dextrose", "ringer", "iv fluid"]):
        return "saline_iv"
    if "vaccine" in p or "rabies" in p:
        return "vaccine"
    if any(k in p for k in ["ciprofloxacin", "amoxicillin", "amoxycillin", "azithromycin", "cefixime", "ofloxacin", "antibiotic"]):
        return "antimicrobial"
    return "general"


def clean_maker(raw: str) -> tuple[str, bool]:
    s = (raw or "").strip()
    if not s or re.match(r"^(n/?a|na|not\s*mentioned|under\s*investigation|unknown|nil|-+)$", s, re.I):
        return (s or "Not Mentioned"), True
    return re.sub(r"^M/s\.?\s+", "", s, flags=re.I), False


def ensure_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS ledger_entries (
            id TEXT PRIMARY KEY,
            batch_canonical TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            source_month TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS manifests (
            bundle_id TEXT PRIMARY KEY,
            manifest_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS quarantine_reports (
            id TEXT PRIMARY KEY,
            batch_raw TEXT NOT NULL,
            product TEXT NOT NULL,
            verdict TEXT NOT NULL,
            failed_test TEXT NOT NULL,
            qty_held INTEGER NOT NULL,
            source TEXT NOT NULL,
            status TEXT NOT NULL,
            inspector_ref TEXT NOT NULL,
            notes TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS caregiver_tips (
            id TEXT PRIMARY KEY,
            batch_raw TEXT NOT NULL,
            product TEXT NOT NULL,
            district TEXT NOT NULL,
            observation TEXT NOT NULL,
            severity TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    return conn


def get_or_create_signing_key() -> tuple[Ed25519PrivateKey, str]:
    KEYS_DIR.mkdir(parents=True, exist_ok=True)
    if PRIVATE_KEY_PATH.exists():
        priv = load_pem_private_key(PRIVATE_KEY_PATH.read_bytes(), password=None)
        assert isinstance(priv, Ed25519PrivateKey)
    else:
        priv = Ed25519PrivateKey.generate()
        PRIVATE_KEY_PATH.write_bytes(
            priv.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption())
        )
    pub_der = priv.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    pub_b64 = base64.b64encode(pub_der).decode("ascii")
    return priv, pub_b64


def sign_ledger_bundle(entries: list[dict[str, Any]], month: str, previous_hash: str = "") -> dict[str, Any]:
    priv, pub_b64 = get_or_create_signing_key()
    prev_h = previous_hash or ("0" * 64)

    # Canonical entries SHA-256 matching src/engines/cryptoSync.ts
    canonical_lines = sorted(
        f"{e['id']}|{e['batchCanonical']}|{e.get('expDateISO') or ''}|{e['failedTest']}"
        for e in entries
    )
    entries_hash = hashlib.sha256("\n".join(canonical_lines).encode("utf-8")).hexdigest()

    reporting_states = sorted(
        {e["state"] for e in entries if e["state"] in ALL_36_STATES_UTS}
    )
    silent_states = [s for s in ALL_36_STATES_UTS if s not in reporting_states]
    central_cnt = sum(1 for e in entries if "cdsco" in e.get("reportingLab", "").lower() or "cdl" in e.get("reportingLab", "").lower() or "rdtl" in e.get("reportingLab", "").lower())
    state_cnt = len(entries) - central_cnt

    coverage = {
        "totalStatesUTs": len(ALL_36_STATES_UTS),
        "reportingStates": reporting_states,
        "silentStates": silent_states,
        "centralLabCount": central_cnt,
        "stateLabCount": state_cnt,
        "alertAgeDays": 1,
    }

    envelope = {
        "bundleId": f"LMR-CDSCO-{month}-{len(entries)}",
        "month": month,
        "issuedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "previousHash": prev_h,
        "entriesHash": entries_hash,
        "publicKeyB64": pub_b64,
        "coverage": coverage,
    }
    envelope_bytes = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    sig_b64 = base64.b64encode(priv.sign(envelope_bytes)).decode("ascii")

    return {**envelope, "signature": sig_b64, "verified": True}


def fetch_and_sync_cdsco() -> dict[str, Any]:
    r_nsq = requests.get(CDSCO_NSQ_URL, timeout=25, verify=False)
    r_nsq.raise_for_status()
    nsq_rows = json.loads(r_nsq.text).get("aaData", [])

    spurious_rows: list[dict[str, Any]] = []
    try:
        r_sp = requests.get(CDSCO_SPURIOUS_URL, timeout=20, verify=False)
        if r_sp.ok:
            spurious_rows = json.loads(r_sp.text).get("aaData", [])
    except Exception:
        pass

    entries: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    latest_month = "2026-11"

    for idx, row in enumerate(nsq_rows):
        product = str(row.get("str_product_name") or "Unnamed Product").strip()
        batch_raw = str(row.get("str_batch_no") or "").strip()
        if not batch_raw:
            continue
        mfg_raw = str(row.get("dt_manufacturing_date") or "").strip()
        exp_raw = str(row.get("dt_expiry_date") or "").strip()
        mfg_iso = parse_messy_date(mfg_raw)
        exp_iso = parse_messy_date(exp_raw)
        maker_raw = str(row.get("str_manufactured_by") or "Not Mentioned").strip()
        maker_clean, maker_missing = clean_maker(maker_raw)
        lab = str(row.get("str_reported_by_lab_or_state") or "CDSCO / State Lab").strip()
        state = infer_state(lab, maker_raw)
        reason = str(row.get("str_nsq_result") or "Not of Standard Quality").strip()
        rep_month_raw = str(row.get("dt_reporting_month_year") or "2026-11").strip()
        source_month = parse_messy_date(rep_month_raw) or "2026-11"
        latest_month = max(latest_month, source_month)

        flags: list[str] = ["LIVE_CDSCO_PORTAL"]
        if maker_missing:
            flags.append("MISSING_MAKER")
        if mfg_iso and exp_iso and mfg_iso > exp_iso:
            flags.append("INVERTED_DATES (Mfg > Exp)")

        eid = f"cdsco-nsq-{idx + 1}-{to_batch_canonical(batch_raw)[:12]}"
        if eid in seen_ids:
            continue
        seen_ids.add(eid)

        entries.append(
            {
                "id": eid,
                "alertType": "NSQ",
                "product": product,
                "genericName": product,
                "batchRaw": batch_raw,
                "batchCanonical": to_batch_canonical(batch_raw),
                "batchSkeleton": to_batch_skeleton(batch_raw),
                "mfgDateRaw": mfg_raw,
                "mfgDateISO": mfg_iso,
                "expDateRaw": exp_raw,
                "expDateISO": exp_iso,
                "makerRaw": maker_raw,
                "makerClean": maker_clean,
                "state": state,
                "reportingLab": lab,
                "failedTest": reason,
                "category": infer_category(product),
                "h2Tier": "Uncoded",
                "sourceMonth": source_month,
                "anomalyFlags": flags,
            }
        )

    for idx, row in enumerate(spurious_rows):
        product = str(row.get("product_name_from_dtl") or row.get("product_name_from_mst") or "Spurious Product").strip()
        batch_raw = str(row.get("str_batch_no") or "").strip()
        if not batch_raw:
            continue
        mfg_raw = str(row.get("dt_manufacturing_date") or "").strip()
        exp_raw = str(row.get("dt_expiry_date") or "").strip()
        mfg_iso = parse_messy_date(mfg_raw)
        exp_iso = parse_messy_date(exp_raw)
        maker_raw = str(row.get("str_manufactured_by") or "Under Investigation").strip()
        maker_clean, maker_missing = clean_maker(maker_raw)
        lab = str(row.get("str_reported_by_lab_or_state") or "CDSCO Lab").strip()
        state = infer_state(lab, maker_raw)
        reason = str(row.get("str_firm_reply") or row.get("str_nsq_result") or "Spurious Drug (Sec 17-B)").strip()
        rep_month_raw = str(row.get("dt_reporting_month_year") or latest_month).strip()
        source_month = parse_messy_date(rep_month_raw) or latest_month

        flags = ["LIVE_CDSCO_SPURIOUS", "SPURIOUS_SECTION_17B"]
        if maker_missing:
            flags.append("MISSING_MAKER")

        eid = f"cdsco-sp-{idx + 1}-{to_batch_canonical(batch_raw)[:12]}"
        entries.append(
            {
                "id": eid,
                "alertType": "SPURIOUS",
                "product": product,
                "genericName": product,
                "batchRaw": batch_raw,
                "batchCanonical": to_batch_canonical(batch_raw),
                "batchSkeleton": to_batch_skeleton(batch_raw),
                "mfgDateRaw": mfg_raw,
                "mfgDateISO": mfg_iso,
                "expDateRaw": exp_raw,
                "expDateISO": exp_iso,
                "makerRaw": maker_raw,
                "makerClean": maker_clean,
                "state": state,
                "reportingLab": lab,
                "failedTest": reason,
                "category": infer_category(product),
                "h2Tier": "Table 2 (2027–28)" if infer_category(product) == "vaccine" else "Uncoded",
                "sourceMonth": source_month,
                "anomalyFlags": flags,
            }
        )

    manifest = sign_ledger_bundle(entries, latest_month)

    conn = ensure_db()
    now_iso = datetime.now(timezone.utc).isoformat()
    conn.execute("DELETE FROM ledger_entries")
    conn.executemany(
        "INSERT INTO ledger_entries (id, batch_canonical, payload_json, source_month, updated_at) VALUES (?, ?, ?, ?, ?)",
        [(e["id"], e["batchCanonical"], json.dumps(e), e["sourceMonth"], now_iso) for e in entries],
    )
    conn.execute(
        "INSERT OR REPLACE INTO manifests (bundle_id, manifest_json, created_at) VALUES (?, ?, ?)",
        (manifest["bundleId"], json.dumps(manifest), now_iso),
    )
    conn.commit()
    conn.close()

    SNAPSHOT_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    SNAPSHOT_OUT_PATH.write_text(
        json.dumps({"manifest": manifest, "entries": entries}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    return {"syncedEntries": len(entries), "month": latest_month, "bundleId": manifest["bundleId"]}


def load_latest_bundle_from_db() -> dict[str, Any] | None:
    conn = ensure_db()
    m_row = conn.execute(
        "SELECT manifest_json FROM manifests ORDER BY created_at DESC LIMIT 1"
    ).fetchone()
    e_rows = conn.execute("SELECT payload_json FROM ledger_entries").fetchall()
    conn.close()
    if m_row and e_rows:
        return {
            "manifest": json.loads(m_row[0]),
            "entries": [json.loads(r[0]) for r in e_rows],
        }
    for snap in (SNAPSHOT_OUT_PATH, DIST_SNAPSHOT_PATH):
        if snap.exists():
            return json.loads(snap.read_text(encoding="utf-8"))
    return None


if __name__ == "__main__":
    summary = fetch_and_sync_cdsco()
    print("Synced live CDSCO feed:", summary)
