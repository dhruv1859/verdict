import { describe, expect, it } from 'vitest';
import liveSnapshot from '../../public/datasets/cdsco/live_cdsco_snapshot.json';
import { RAW_MESSY_PDF_SAMPLE, SEED_COVERAGE, SEED_LEDGER_ENTRIES } from '../data/ledgerSeed';
import { createSignedDeltaManifest, decodeSmsDigest, encodeSmsDigest, verifyDeltaManifest } from './cryptoSync';
import type { DeltaManifest, LedgerEntry } from './types';
import { ingestTabularAlerts, parseMessyPdfDate, toBatchCanonical, toBatchSkeleton } from './dateNormalizer';
import { matchAgainstLedger } from './fuzzyMatcher';
import { parseGs1AndCompare, validateGtinCheckDigit } from './gs1Parser';
import { extractDbBoxesFromProbMap } from './dbPostProcess';
import {
  mapBoxFrom90CwToOrig,
  mergeDetectedBoxes,
  rotateRgbaDeskew,
  rotateRgbaExact,
  scoreOcrCandidate,
  toGreyscaleRgba,
  toPurpleInkBoostRgba,
} from './foilPreprocess';
import { findAmbiguousBatchPositions, parseMedicineStripText } from './ocrEngine';
import { extractTextFromPdfBuffer } from './pdfIngest';

describe('Date normalizer & PDF tabular importer', () => {
  it('normalizes mixed CDSCO date styles and detects invalid months', () => {
    expect(parseMessyPdfDate('Apr-24').normalizedISO).toBe('2024-04');
    expect(parseMessyPdfDate('Apr/2026').normalizedISO).toBe('2026-04');
    expect(parseMessyPdfDate('11/2024').normalizedISO).toBe('2024-11');
    expect(parseMessyPdfDate('NOV/2024').normalizedISO).toBe('2024-11');
    expect(parseMessyPdfDate('13/2025').valid).toBe(false);
  });

  it('routes inverted Cifdoz-500 dates and malformed rows to Drift Quarantine and detects SPURIOUS alerts', () => {
    const res = ingestTabularAlerts(RAW_MESSY_PDF_SAMPLE, '2025-06');
    expect(res.stats.cleanCount).toBe(5);
    expect(res.stats.quarantinedCount).toBe(2);
    expect(res.stats.invertedDateCount).toBe(1);
    expect(res.stats.missingMakerCount).toBe(3);
    expect(res.cleanEntries.some((e) => e.alertType === 'SPURIOUS')).toBe(true);
  });
});

describe('Confusable-aware fuzzy matcher & sister-batch ripple', () => {
  it('maps optical confusables cleanly to skeleton keys', () => {
    expect(toBatchCanonical('B.No: MT-25D5S')).toBe('MT25D5S');
    expect(toBatchSkeleton('MT-25D5S')).toBe(toBatchSkeleton('MT-25D55'));
    expect(toBatchSkeleton('MT-25O55')).toBe(toBatchSkeleton('MT-25D55'));
  });

  it('returns MATCH on exact MT-25D55 and NEAR MATCH on MT-25D5S', () => {
    const exact = matchAgainstLedger(
      { batch: 'MT-25D55', product: 'Calcium + Vitamin D3 Tablets IP', expiry: '04/2026', ocrConfidence: 0.96 },
      SEED_LEDGER_ENTRIES,
      SEED_COVERAGE
    );
    expect(exact.verdict).toBe('MATCH');

    const slip = matchAgainstLedger(
      { batch: 'MT-25D5S', product: 'Calcium + Vitamin D3', expiry: '04/2026', ocrConfidence: 0.85 },
      SEED_LEDGER_ENTRIES,
      SEED_COVERAGE
    );
    expect(slip.verdict).toBe('NEAR MATCH');
  });

  it('raises Sister-Batch Advisory for unlisted MT-25D91 inside MT-25D55..D82 series', () => {
    const res = matchAgainstLedger(
      { batch: 'MT-25D91', product: 'Calcium + Vitamin D3 Tablets IP', expiry: '04/2026' },
      SEED_LEDGER_ENTRIES,
      SEED_COVERAGE
    );
    expect(res.verdict).toBe('NOT LISTED');
    expect(res.sisterBatchAdvisories.length).toBeGreaterThan(0);
    expect(res.coverageSnapshot.silentStates.length).toBe(25);
  });
});

describe('GS1 DataMatrix, Schedule H2 QR & Spoof Forensics', () => {
  it('parses GS1 Digital Link and flags QR-vs-Printed batch mismatch', () => {
    expect(validateGtinCheckDigit('08901234560013')).toBe(true);
    const parsed = parseGs1AndCompare(
      'https://id.gs1.org/01/08901234560013/10/MT-25D55?17=260430&21=SN99',
      { printedBatch: 'MT-25D59', printedExpiry: '04/2026' }
    );
    expect(parsed.format).toBe('GS1-Digital-Link');
    expect(parsed.batch).toBe('MT-25D55');
    expect(parsed.forensicFlags.some((f) => f.code === 'QR_VS_PRINTED_MISMATCH')).toBe(true);
  });
});

describe('Cryptographic delta manifest & SMS digest', () => {
  it('signs, verifies, and rejects tampered ledger entries', async () => {
    const manifest = await createSignedDeltaManifest(SEED_LEDGER_ENTRIES, SEED_COVERAGE, '2025-06');
    const ok = await verifyDeltaManifest(manifest, SEED_LEDGER_ENTRIES);
    expect(ok.valid).toBe(true);

    const tampered = SEED_LEDGER_ENTRIES.map((e, i) => (i === 0 ? { ...e, failedTest: 'TAMPERED' } : e));
    const fail = await verifyDeltaManifest(manifest, tampered);
    expect(fail.valid).toBe(false);
  });

  it('encodes and decodes <= 160-char SMS digest with CRC-8 verification', () => {
    const sms = encodeSmsDigest(SEED_LEDGER_ENTRIES, '2025-06');
    expect(sms.length).toBeLessThanOrEqual(160);
    const decoded = decodeSmsDigest(sms);
    expect(decoded.valid).toBe(true);
    expect(decoded.batches.length).toBeGreaterThan(0);
  });

  it('extracts CDSCO alert rows from PDF text stream operators offline', async () => {
    const mockPdf =
      '%PDF-1.4\n1 0 obj\n<< /Length 90 >>\nstream\nBT (1) Tj (Cifdoz-500) Tj (APGT24513) Tj (Jun-26) Tj (Jul-27) Tj ET\nendstream\nendobj\n%%EOF';
    const bytes = new TextEncoder().encode(mockPdf).buffer;
    const extracted = await extractTextFromPdfBuffer(bytes);
    expect(extracted.tokensFound).toBe(5);
    expect(extracted.rawExtractedText).toContain('APGT24513');
  });

  it('extracts batch, expiry, mfg, and product name from noisy medicine strip OCR text', () => {
    const sample = `CALCIUM + VITAMIN D3 TAB IP\nB.NO: MT-25D55\nEXP: 04/2026   MFG: Apr-24`;
    const parsed = parseMedicineStripText(sample);
    expect(parsed.parsedBatch).toBe('MT-25D55');
    expect(parsed.parsedExpiry).toBe('04/2026');
    expect(parsed.parsedMfg).toBe('Apr-24');
    expect(parsed.parsedProduct).toContain('CALCIUM');
  });

  it('extracts maker, lot, and product from bottle labels without NDC fields', () => {
    const label = `AMOXICILLIN\nCAPSULES, USP\n500 mg\nDispense in a tight container.\nMfd. by: USAntibiotics, LLC, Bristol, TN 37620\nLOT: JEK_LOT\nEXP: 10/2026`;
    const parsed = parseMedicineStripText(label);
    expect(parsed.parsedMaker).toContain('USAntibiotics');
    expect(parsed.parsedBatch).toBe('JEK_LOT');
    expect(parsed.parsedExpiry).toBe('10/2026');
    expect(parsed.parsedProduct).toContain('500 mg');
  });

  it('extracts brand separately from generic name, fixes 40 G -> 40 mg, and prefers Manufactured in India by maker', () => {
    const strip = `TELMIKIND-40\nEach uncoated tablet contains :\nTelmisartan IP 40 G\nManufactured in India by :\nSynokem Pharmaceuticals Ltd\nMarketed by :\nMankind Pharma Ltd\nB.N01 TAZ9981\nMFG: 06/2026\nEXP: 05/2028`;
    const parsed = parseMedicineStripText(strip);
    expect(parsed.parsedBrand).toBe('TELMIKIND-40');
    expect(parsed.parsedGeneric).toContain('Telmisartan IP');
    expect(parsed.parsedGeneric).toContain('40 mg');
    expect(parsed.parsedGeneric).not.toContain('40 G');
    expect(parsed.parsedMaker).toBe('Synokem Pharmaceuticals Ltd');
    expect(parsed.parsedBatch).toBe('TAZ9981');
    expect(parsed.parsedMfg).toBe('06/2026');
    expect(parsed.parsedExpiry).toBe('05/2028');
  });

  it('never extracts licence numbers (M/743/2016) or unlabelled tracking IDs as batch or brand', () => {
    const label = `TELMIKIND-40\nTelmisartan Tablets IP\nManufactured in India by:\nMankind Pharma Ltd\nMfg. Lic. No.: M/743/2016\nMKB5TFOIANE660501\n8904103316285`;
    const parsed = parseMedicineStripText(label);
    expect(parsed.parsedBrand).toBe('TELMIKIND-40');
    expect(parsed.parsedGeneric).toContain('Telmisartan');
    expect(parsed.parsedMaker).toBe('Mankind Pharma Ltd');
    expect(parsed.parsedBatch).toBeNull();
    expect(parsed.parsedMfg).toBeNull();
    expect(parsed.parsedExpiry).toBeNull();
    expect(parsed.parsedGtin).toBe('8904103316285');
  });

  it('flags ambiguous batch characters (0/O/D, 1/I, 8/B, 5/S) and strips dot-matrix colon artifacts', () => {
    expect(parseMedicineStripText('B.N0 0MT-25055').parsedBatch).toBe('MT-25055');
    const amb = findAmbiguousBatchPositions('MT-25055');
    expect(amb.some((a) => a.char === '0' && a.alternatives.includes('D'))).toBe(true);
    expect(amb.some((a) => a.char === '5' && a.alternatives.includes('S'))).toBe(true);
  });

  it('matches batch, product, and manufacturer together against NSQ-listed entries', () => {
    // Reject coincidental batch collision when both product and manufacturer disagree
    const mismatch = matchAgainstLedger(
      { batch: 'MT-25D55', product: 'Telmikind-40 (40 mg)', maker: 'Mankind Pharma Ltd' },
      SEED_LEDGER_ENTRIES,
      SEED_COVERAGE
    );
    expect(mismatch.verdict).toBe('NOT LISTED');

    // Confirm MATCH when batch, product, and manufacturer agree
    const exactEntry = SEED_LEDGER_ENTRIES[0];
    const agree = matchAgainstLedger(
      {
        batch: exactEntry.batchRaw,
        product: exactEntry.product,
        maker: exactEntry.makerClean,
        ocrConfidence: 0.95,
      },
      SEED_LEDGER_ENTRIES,
      SEED_COVERAGE
    );
    expect(agree.verdict).toBe('MATCH');
    expect(agree.topCandidate?.explanation).toContain('NSQ-listed');
  });

  it('recovers full PARACETAMOL drug name and multi-line manufacturer from noisy foil strip OCR', () => {
    const strip = `ol Tablets IP 500 mg\nPARACETAMOL\nManufactured by:\nAUSTRO LABS LIMITED\n8906049912329`;
    const parsed = parseMedicineStripText(strip);
    expect(parsed.parsedProduct).toContain('PARACETAMOL');
    expect(parsed.parsedProduct).toContain('500 mg');
    expect(parsed.parsedMaker).toBe('AUSTRO LABS LIMITED');
    expect(parsed.parsedGtin).toBe('8906049912329');
  });

  it('extracts DBNet text bounding boxes and expands via unclip ratio', () => {
    const w = 128;
    const h = 64;
    const map = new Float32Array(w * h);
    for (let y = 20; y < 32; y++) {
      for (let x = 16; x < 76; x++) {
        map[y * w + x] = 0.92;
      }
    }
    const boxes = extractDbBoxesFromProbMap(map, w, h, 1280, 640);
    expect(boxes.length).toBe(1);
    expect(boxes[0].x0).toBeLessThan(160);
    expect(boxes[0].x1).toBeGreaterThan(760);
    expect(boxes[0].y0).toBeLessThan(200);
    expect(boxes[0].y1).toBeGreaterThan(320);
  });

  it('rotates, deskews, boosts purple ink on foil, and compares OCR candidates cleanly', () => {
    // 4x2 test image with purple pixel (R=130, G=40, B=210) at top-left, neutral grey silver foil elsewhere
    const data = new Uint8ClampedArray(4 * 2 * 4);
    for (let i = 0; i < 8; i++) {
      const p = i * 4;
      if (i === 0) {
        data[p] = 130;
        data[p + 1] = 40;
        data[p + 2] = 210;
      } else {
        data[p] = 200;
        data[p + 1] = 200;
        data[p + 2] = 200;
      }
      data[p + 3] = 255;
    }
    const img = { data, width: 4, height: 2 };
    const rot90 = rotateRgbaExact(img, 90);
    expect(rot90.width).toBe(2);
    expect(rot90.height).toBe(4);
    const deskewed = rotateRgbaDeskew(img, 4);
    expect(deskewed.width).toBe(4);

    const gray = toGreyscaleRgba(img);
    expect(gray.data[0]).toBeLessThan(gray.data[4]);

    // Purple ink should appear darker (lower RGB) than silver foil after inversion boost
    const purple = toPurpleInkBoostRgba(img);
    expect(purple.data[0]).toBeLessThan(purple.data[4]);

    const mapped = mapBoxFrom90CwToOrig(
      {
        x0: 10,
        y0: 20,
        x1: 50,
        y1: 35,
        points: [
          [10, 20],
          [50, 20],
          [50, 35],
          [10, 35],
        ],
        angleDeg: 0,
        boxWidth: 40,
        boxHeight: 15,
        score: 0.9,
      },
      200,
      100
    );
    expect(mapped.x0).toBe(20);
    expect(mapped.y0).toBe(50);

    const merged = mergeDetectedBoxes([mapped], [mapped]);
    expect(merged.length).toBe(1);
    expect(scoreOcrCandidate('A0TAZ014', 0.91)).toBeGreaterThan(scoreOcrCandidate('9', 0.99));
  });

  it('verifies Python-signed live CDSCO Ed25519 snapshot bundle via Web Crypto', async () => {
    expect(liveSnapshot.entries.length).toBeGreaterThan(200);
    const check = await verifyDeltaManifest(
      liveSnapshot.manifest as DeltaManifest,
      liveSnapshot.entries as LedgerEntry[]
    );
    expect(check.valid).toBe(true);
  });
});
