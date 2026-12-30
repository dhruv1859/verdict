"""Fetch official public CDSCO NSQ & Spurious Drug Alert PDFs into public/datasets/cdsco/."""
import json
import os
import re
import ssl
import urllib.parse
import urllib.request

OUT_DIR = os.path.join("public", "datasets", "cdsco")
os.makedirs(OUT_DIR, exist_ok=True)

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE

PAGES = [
    "https://cdsco.gov.in/opencms/opencms/en/Notifications/nsq-drugs/",
    "https://cdsco.gov.in/opencms/opencms/en/Notifications/spurious-drugs/",
]


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
    with urllib.request.urlopen(req, context=CTX, timeout=20) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def main() -> None:
    discovered = []
    for page in PAGES:
        try:
            html = fetch_text(page)
            links = re.findall(r'href=["\']([^"\']+\.pdf[^"\']*)["\']', html, re.IGNORECASE)
            for link in links:
                full_url = urllib.parse.urljoin(page, link.strip())
                if full_url not in [d["url"] for d in discovered]:
                    discovered.append({"sourcePage": page, "url": full_url})
        except Exception as exc:
            print(f"WARN: could not read {page}: {exc}")

    print(f"Discovered {len(discovered)} PDF link(s) from CDSCO pages.")
    saved = []
    for item in discovered[:6]:
        url = item["url"]
        fname = os.path.basename(urllib.parse.urlparse(url).path) or "cdsco_alert.pdf"
        fname = re.sub(r"[^A-Za-z0-9._-]", "_", fname)
        out_path = os.path.join(OUT_DIR, fname)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, context=CTX, timeout=25) as resp:
                data = resp.read()
            if data[:4] == b"%PDF":
                with open(out_path, "wb") as f:
                    f.write(data)
                saved.append({"file": fname, "bytes": len(data), "url": url, "sourcePage": item["sourcePage"]})
                print(f"Saved {fname} ({len(data)} bytes)")
        except Exception as exc:
            print(f"Skip {url}: {exc}")

    with open(os.path.join(OUT_DIR, "index.json"), "w", encoding="utf-8") as f:
        json.dump({"discoveredCount": len(discovered), "saved": saved, "allUrls": discovered[:20]}, f, indent=2)


if __name__ == "__main__":
    main()
