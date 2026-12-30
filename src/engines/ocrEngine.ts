import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { BrowserMultiFormatReader as BrowserReader } from '@zxing/browser';
import { createWorker, Line, PSM, Worker } from 'tesseract.js';
import { parseMessyPdfDate } from './dateNormalizer';

export type ComponentKind =
  | 'product'
  | 'barcode'
  | 'batch'
  | 'expiry'
  | 'mfg'
  | 'maker'
  | 'ndc';

export interface DetectedRegion {
  id: string;
  kind: ComponentKind;
  label: string;
  text: string;
  bbox: {
    x: number; // 0..1 normalized
    y: number; // 0..1 normalized
    w: number; // 0..1 normalized
    h: number; // 0..1 normalized
  };
  confidence: number;
  source: 'gemini-vision' | 'tesseract-ocr' | 'barcode-detector';
}

export interface OcrExtractionResult {
  rawText: string;
  confidence: number; // 0..1
  parsedBatch: string | null;
  parsedExpiry: string | null;
  parsedMfg: string | null;
  parsedProduct: string | null;
  parsedNdc: string | null;
  parsedMaker: string | null;
  parsedSerial: string | null;
  parsedGtin: string | null;
  regions: DetectedRegion[];
  elapsedMs: number;
}

let tesseractWorkerPromise: Promise<Worker> | null = null;

async function getOcrWorker(onStatus?: (msg: string) => void): Promise<Worker> {
  if (!tesseractWorkerPromise) {
    onStatus?.('Loading offline OCR engine (first run caches language data)…');
    tesseractWorkerPromise = createWorker('eng', 1, {
      logger: (m) => {
        if (m.status === 'recognizing text') {
          onStatus?.(`Reading label text… ${Math.round((m.progress ?? 0) * 100)}%`);
        } else if (m.status) {
          onStatus?.(`${m.status}…`);
        }
      },
    }).catch((err) => {
      tesseractWorkerPromise = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

const BOILERPLATE_LINE_RE =
  /^(dispense\s+in|each\s+(uncoated\s+)?(capsule|tablet)|usual\s+(adult\s+)?dos|important:|keep\s+(this|all\s+medicines)|store\s+(at|protected|in)|see\s+accompanying|directed\s+by|controlled\s+room|made\s+in\s+|rx\s+only|composition|dosage:|warning|caution|manufactured\s+by|mfd\.?\s*by|excipients|sch\.?\s*h|schedule\s*h|mfg\.?\s*lic)/i;

const KNOWN_DRUGS = [
  'PARACETAMOL',
  'ACETAMINOPHEN',
  'AMOXICILLIN',
  'AMOXYCILLIN',
  'AZITHROMYCIN',
  'CIPROFLOXACIN',
  'CEFADROXIL',
  'CEFIXIME',
  'METFORMIN',
  'PANTOPRAZOLE',
  'DOMPERIDONE',
  'TELMISARTAN',
  'CALCIUM',
  'CHOLECALCIFEROL',
  'IBUPROFEN',
  'DICLOFENAC',
  'OMEPRAZOLE',
  'CETIRIZINE',
  'LEVOFLOXACIN',
  'OFLOXACIN',
  'ATORVASTATIN',
  'SODIUM CHLORIDE',
];

/**
 * Parses raw OCR text from a medicine bottle label, box, or blister strip into structured fields.
 */
export function parseMedicineStripText(rawText: string): {
  parsedBatch: string | null;
  parsedExpiry: string | null;
  parsedMfg: string | null;
  parsedProduct: string | null;
  parsedNdc: string | null;
  parsedMaker: string | null;
  parsedSerial: string | null;
  parsedGtin: string | null;
} {
  const normalized = rawText
    .replace(/[|•·]/g, ' ')
    .replace(/\r/g, '\n');
  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 1);

  let parsedBatch: string | null = null;
  let parsedExpiry: string | null = null;
  let parsedMfg: string | null = null;
  let parsedProduct: string | null = null;
  let parsedNdc: string | null = null;
  let parsedMaker: string | null = null;
  let parsedSerial: string | null = null;
  let parsedGtin: string | null = null;

  const ndcMatch = normalized.match(/\bNDC\s*[:#]?\s*(\d{4,5}[-–]\d{3,4}[-–]\d{1,2})\b/i);
  if (ndcMatch?.[1]) {
    parsedNdc = ndcMatch[1].replace(/–/g, '-');
  }

  const gtinMatch = normalized.match(/\bGTIN\s*[:#]?\s*([A-Z0-9_\-]{6,20})/i);
  if (gtinMatch?.[1]) {
    parsedGtin = gtinMatch[1].trim();
  } else {
    const eanTextMatch = normalized.match(/\b(890\d{10}|3\d{11})\b/);
    if (eanTextMatch?.[1]) parsedGtin = eanTextMatch[1];
  }

  const serMatch = normalized.match(/\b(?:SER|SERIAL)\s*[:#]?\s*([A-Z0-9_\-]{4,24})/i);
  if (serMatch?.[1]) parsedSerial = serMatch[1].trim();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sameLine = line.match(/(?:Mfd\.?\s*by|Manufactured\s*by|Marketed\s*by)\s*[:\-]?\s*(.+)/i);
    if (sameLine) {
      const rest = sameLine[1].trim();
      if (rest.length >= 4 && !/^(lic|no\.?|date)/i.test(rest)) {
        parsedMaker = rest.slice(0, 64);
        break;
      } else if (i + 1 < lines.length && lines[i + 1].length >= 4) {
        parsedMaker = lines[i + 1].slice(0, 64);
        break;
      }
    }
  }
  if (!parsedMaker) {
    const companyLine = lines.find(
      (l) =>
        /\b(labs?\s+limited|laboratories|pharmaceuticals?|pharma\s+pvt|llc|inc\.|biologics)\b/i.test(l) &&
        l.length <= 64
    );
    if (companyLine) parsedMaker = companyLine;
  }

  const batchLabelRe =
    /(?:B\.?\s*NO\.?|BATCH\s*(?:NO\.?|#)?|LOT\s*(?:NO\.?|#)?)\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9_\-\/]{2,20})/i;
  const bMatch = normalized.match(batchLabelRe);
  if (bMatch?.[1] && !/^(EXP|MFG|DATE|NO|LIC)$/i.test(bMatch[1])) {
    parsedBatch = bMatch[1].toUpperCase().replace(/[^A-Z0-9_\-\/]/g, '');
  }

  const expRe =
    /(?:EXP(?:IRY)?(?:\s*DATE)?|USE\s*BEFORE|BEST\s*BEFORE)\s*[:.\-]?\s*([A-Za-z0-9_\-\/.]{4,16})/i;
  const eMatch = normalized.match(expRe);
  if (eMatch?.[1]) {
    const candidate = eMatch[1].trim();
    const p = parseMessyPdfDate(candidate);
    if (p.valid) {
      parsedExpiry = candidate;
    } else if (/^[A-Z0-9_]{5,}$/i.test(candidate)) {
      parsedExpiry = candidate;
    }
  }

  const mfgRe =
    /(?:MFG(?!\.\s*LIC)|MFD|MANUF(?:\.|ACTURED)?)(?:\s*DATE)?\s*[:.\-]?\s*([A-Za-z]{3,9}[\s\-\/.]\d{2,4}|\d{1,2}[\-\/.]\d{2,4}|\d{4}[\-\/.]\d{1,2})/i;
  const mMatch = normalized.match(mfgRe);
  if (mMatch?.[1]) {
    const p = parseMessyPdfDate(mMatch[1]);
    parsedMfg = p.valid ? mMatch[1].trim() : null;
  }

  const upperAll = normalized.toUpperCase();
  const knownHit = KNOWN_DRUGS.find((d) => upperAll.includes(d));

  let bestScore = -1;
  for (const line of lines) {
    if (BOILERPLATE_LINE_RE.test(line)) continue;
    if (/(?:B\.?\s*NO|BATCH|LOT|EXP|MFG|MFD|NDC|GTIN|SER|SERIAL|LIC\.?\s*NO)\s*[:#]?/i.test(line)) continue;

    const hasRealWord = /\b[A-Za-z]{4,}\b/.test(
      line.replace(/\b(tablets?|capsules?|syrup|drops|suspension|injection)\b/gi, '')
    );
    let score = 0;
    if (knownHit && line.toUpperCase().includes(knownHit)) score += 7;
    if (hasRealWord) score += 3;
    if (/\b\d+\s*(mg|mcg|g|ml|%)\b/i.test(line)) score += 4;
    if (/\b(capsules?|tablets?|syrup|suspension|injection|cream|drops|usp|ip|bp)\b/i.test(line)) {
      score += 3;
    }
    if (/^[A-Z0-9\s\-\.\*\+]{5,}$/.test(line)) score += 1;
    const alphaCount = (line.match(/[A-Za-z]/g) ?? []).length;
    if (alphaCount < 4) continue;
    if (line.length > 52) score -= 2;

    if (score > bestScore) {
      bestScore = score;
      parsedProduct = line.replace(/\s+/g, ' ').slice(0, 64);
    }
  }

  if (knownHit && parsedProduct && !parsedProduct.toUpperCase().includes(knownHit)) {
    const strengthMatch = normalized.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml))\b/i);
    parsedProduct = strengthMatch ? `${knownHit} ${strengthMatch[1]}` : knownHit;
  } else if (!parsedProduct && knownHit) {
    const strengthMatch = normalized.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml))\b/i);
    parsedProduct = strengthMatch ? `${knownHit} ${strengthMatch[1]}` : knownHit;
  }

  if (parsedProduct && !/\b\d+\s*(mg|mcg|g|ml|%)\b/i.test(parsedProduct)) {
    const strengthMatch = normalized.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml))\b/i);
    if (strengthMatch?.[1]) {
      parsedProduct = `${parsedProduct} ${strengthMatch[1]}`.trim();
    }
  }

  return {
    parsedBatch,
    parsedExpiry,
    parsedMfg,
    parsedProduct,
    parsedNdc,
    parsedMaker,
    parsedSerial,
    parsedGtin,
  };
}

function buildRegionsFromOcrLines(
  ocrLines: Line[],
  imgW: number,
  imgH: number,
  parsed: ReturnType<typeof parseMedicineStripText>
): DetectedRegion[] {
  if (imgW <= 0 || imgH <= 0 || ocrLines.length === 0) return [];
  const regions: DetectedRegion[] = [];
  const seenKinds = new Set<string>();

  const toNorm = (b: Line['bbox']) => ({
    x: Math.max(0, b.x0 / imgW),
    y: Math.max(0, b.y0 / imgH),
    w: Math.min(1, Math.max(0.02, (b.x1 - b.x0) / imgW)),
    h: Math.min(1, Math.max(0.02, (b.y1 - b.y0) / imgH)),
  });

  const matchTokens = (target: string | null) =>
    (target ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);

  const productTokens = matchTokens(parsed.parsedProduct);
  const makerTokens = matchTokens(parsed.parsedMaker);

  for (let i = 0; i < ocrLines.length; i++) {
    const ln = ocrLines[i];
    const txt = ln.text.trim();
    if (!txt) continue;
    const lower = txt.toLowerCase();

    if (parsed.parsedProduct && !seenKinds.has('product')) {
      const hit = productTokens.some((t) => lower.includes(t)) && !BOILERPLATE_LINE_RE.test(txt);
      if (hit) {
        seenKinds.add('product');
        regions.push({
          id: `ocr-prod-${i}`,
          kind: 'product',
          label: 'Medicine Name',
          text: parsed.parsedProduct,
          bbox: toNorm(ln.bbox),
          confidence: Math.round(ln.confidence) / 100,
          source: 'tesseract-ocr',
        });
        continue;
      }
    }

    if (parsed.parsedBatch && !seenKinds.has('batch') && lower.includes(parsed.parsedBatch.toLowerCase())) {
      seenKinds.add('batch');
      regions.push({
        id: `ocr-batch-${i}`,
        kind: 'batch',
        label: 'Batch / Lot',
        text: parsed.parsedBatch,
        bbox: toNorm(ln.bbox),
        confidence: Math.round(ln.confidence) / 100,
        source: 'tesseract-ocr',
      });
      continue;
    }

    if (parsed.parsedNdc && !seenKinds.has('ndc') && lower.includes(parsed.parsedNdc.toLowerCase())) {
      seenKinds.add('ndc');
      regions.push({
        id: `ocr-ndc-${i}`,
        kind: 'ndc',
        label: 'NDC Code',
        text: parsed.parsedNdc,
        bbox: toNorm(ln.bbox),
        confidence: Math.round(ln.confidence) / 100,
        source: 'tesseract-ocr',
      });
      continue;
    }

    if (parsed.parsedExpiry && !seenKinds.has('expiry') && lower.includes(parsed.parsedExpiry.toLowerCase())) {
      seenKinds.add('expiry');
      regions.push({
        id: `ocr-exp-${i}`,
        kind: 'expiry',
        label: 'Expiry Date',
        text: parsed.parsedExpiry,
        bbox: toNorm(ln.bbox),
        confidence: Math.round(ln.confidence) / 100,
        source: 'tesseract-ocr',
      });
      continue;
    }

    if (parsed.parsedMaker && !seenKinds.has('maker') && makerTokens.some((t) => lower.includes(t))) {
      seenKinds.add('maker');
      regions.push({
        id: `ocr-maker-${i}`,
        kind: 'maker',
        label: 'Manufacturer',
        text: parsed.parsedMaker,
        bbox: toNorm(ln.bbox),
        confidence: Math.round(ln.confidence) / 100,
        source: 'tesseract-ocr',
      });
      continue;
    }

    if (parsed.parsedGtin && !seenKinds.has('barcode') && txt.replace(/\s+/g, '').includes(parsed.parsedGtin)) {
      seenKinds.add('barcode');
      regions.push({
        id: `ocr-ean-${i}`,
        kind: 'barcode',
        label: 'Barcode Digits',
        text: parsed.parsedGtin,
        bbox: toNorm(ln.bbox),
        confidence: Math.round(ln.confidence) / 100,
        source: 'tesseract-ocr',
      });
    }
  }

  return regions;
}

function buildOcrCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const minWidth = 1100;
  const scale = source.width < minWidth ? Math.min(3, minWidth / Math.max(1, source.width)) : 1;
  const w = Math.round(source.width * scale);
  const h = Math.round(source.height * scale);

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return source;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let minL = 255;
  let maxL = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }
  const spread = Math.max(1, maxL - minL);
  for (let i = 0; i < d.length; i += 4) {
    const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    const stretched = Math.min(255, Math.max(0, Math.round(((l - minL) / spread) * 255)));
    d[i] = stretched;
    d[i + 1] = stretched;
    d[i + 2] = stretched;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/**
 * Runs multi-pass on-device Tesseract OCR returning both parsed fields and line bounding boxes.
 */
export async function runCanvasOcr(
  canvas: HTMLCanvasElement,
  onStatus?: (msg: string) => void
): Promise<OcrExtractionResult> {
  const t0 = performance.now();
  const worker = await getOcrWorker(onStatus);
  const ocrCanvas = buildOcrCanvas(canvas);

  onStatus?.('Reading label text (pass 1)…');
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  const pass1 = await worker.recognize(ocrCanvas, {}, { text: true, blocks: true });
  const text1 = (pass1.data.text ?? '').trim();
  const words1 = (text1.match(/[A-Za-z]{3,}/g) ?? []).length;
  let bestText = text1;
  let bestConf = words1 > 0 ? pass1.data.confidence ?? 0 : 0;
  let bestBlocks = pass1.data.blocks ?? [];

  if (words1 < 5 || bestConf < 58) {
    onStatus?.('Trying sparse-text pass for angled/foil label…');
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const pass2 = await worker.recognize(ocrCanvas, {}, { text: true, blocks: true });
    const text2 = (pass2.data.text ?? '').trim();
    const words2 = (text2.match(/[A-Za-z]{3,}/g) ?? []).length;
    if (words2 > words1 || (words2 > 0 && (pass2.data.confidence ?? 0) > bestConf)) {
      bestText = text1 && text2 ? `${text2}\n${text1}` : text2 || text1;
      bestConf = Math.max(bestConf, pass2.data.confidence ?? 0);
      bestBlocks = [...(pass2.data.blocks ?? []), ...bestBlocks];
    }
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
  }

  const allLines: Line[] = [];
  for (const blk of bestBlocks) {
    for (const para of blk.paragraphs ?? []) {
      for (const ln of para.lines ?? []) {
        allLines.push(ln);
      }
    }
  }

  const confidence = bestText ? Math.max(0.1, Math.min(1, bestConf / 100)) : 0;
  const parsed = parseMedicineStripText(bestText);
  const regions = buildRegionsFromOcrLines(allLines, ocrCanvas.width, ocrCanvas.height, parsed);

  return {
    rawText: bestText,
    confidence: Number(confidence.toFixed(2)),
    ...parsed,
    regions,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

let zxingReader: BrowserReader | null = null;

export function getZxingReader(): BrowserReader {
  if (!zxingReader) {
    const hints = new Map<DecodeHintType, unknown>();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.QR_CODE,
      BarcodeFormat.DATA_MATRIX,
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.CODE_128,
      BarcodeFormat.CODE_39,
      BarcodeFormat.ITF,
      BarcodeFormat.AZTEC,
    ]);
    hints.set(DecodeHintType.TRY_HARDER, true);
    zxingReader = new BrowserReader(hints);
  }
  return zxingReader;
}

function cropScaledCanvas(
  src: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  scale = 1
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(40, Math.round(sw * scale));
  c.height = Math.max(40, Math.round(sh * scale));
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  }
  return c;
}

/**
 * Spatial 1D barcode region locator using horizontal vs vertical edge density (|dx| >> |dy|).
 * Returns top normalized bounding boxes where vertical bars are concentrated.
 */
export function locateBarcodeCandidateBoxes(
  canvas: HTMLCanvasElement
): Array<{ x: number; y: number; w: number; h: number }> {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx || w < 60 || h < 60) return [];

  const img = ctx.getImageData(0, 0, w, h).data;
  const cols = 20;
  const rows = 20;
  const cellW = Math.floor(w / cols);
  const cellH = Math.floor(h / rows);
  const scores: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let dxSum = 0;
      let dySum = 0;
      let cnt = 0;
      const y0 = r * cellH + 1;
      const x0 = c * cellW + 1;
      for (let y = y0; y < Math.min(h - 1, y0 + cellH - 1); y += 2) {
        for (let x = x0; x < Math.min(w - 1, x0 + cellW - 1); x += 2) {
          const i = (y * w + x) * 4;
          const ir = (y * w + (x + 1)) * 4;
          const ib = ((y + 1) * w + x) * 4;
          const lum = 0.3 * img[i] + 0.59 * img[i + 1] + 0.11 * img[i + 2];
          const lumR = 0.3 * img[ir] + 0.59 * img[ir + 1] + 0.11 * img[ir + 2];
          const lumB = 0.3 * img[ib] + 0.59 * img[ib + 1] + 0.11 * img[ib + 2];
          dxSum += Math.abs(lum - lumR);
          dySum += Math.abs(lum - lumB);
          cnt++;
        }
      }
      const meanDx = cnt ? dxSum / cnt : 0;
      const meanDy = cnt ? dySum / cnt : 0;
      // High horizontal edge energy with lower vertical edge energy = 1D vertical bars
      scores[r][c] = meanDx > 18 && meanDx > meanDy * 1.45 ? meanDx - meanDy : 0;
    }
  }

  // Find connected horizontal spans of active barcode cells
  const activeBoxes: Array<{ x: number; y: number; w: number; h: number; score: number }> = [];
  for (let r = 0; r < rows - 1; r++) {
    let runStart = -1;
    let runScore = 0;
    for (let c = 0; c <= cols; c++) {
      const s = c < cols ? Math.max(scores[r][c], scores[r + 1][c]) : 0;
      if (s > 0) {
        if (runStart === -1) runStart = c;
        runScore += s;
      } else if (runStart !== -1) {
        const span = c - runStart;
        if (span >= 3 && span <= 12) {
          activeBoxes.push({
            x: Math.max(0, runStart / cols - 0.03),
            y: Math.max(0, r / rows - 0.03),
            w: Math.min(1, span / cols + 0.06),
            h: Math.min(1, 2 / rows + 0.07),
            score: runScore,
          });
        }
        runStart = -1;
        runScore = 0;
      }
    }
  }

  return activeBoxes.sort((a, b) => b.score - a.score).slice(0, 3);
}

/**
 * Decodes a barcode directly from a normalized bounding box crop on a canvas.
 */
export function decodeBarcodeFromNormalizedBox(
  canvas: HTMLCanvasElement,
  box: { x: number; y: number; w: number; h: number }
): { text: string; format: string } | null {
  const reader = getZxingReader();
  const sx = Math.max(0, Math.floor((box.x - 0.02) * canvas.width));
  const sy = Math.max(0, Math.floor((box.y - 0.02) * canvas.height));
  const sw = Math.min(canvas.width - sx, Math.ceil((box.w + 0.04) * canvas.width));
  const sh = Math.min(canvas.height - sy, Math.ceil((box.h + 0.04) * canvas.height));
  if (sw < 24 || sh < 24) return null;

  for (const scale of [2.5, 1.5]) {
    try {
      const crop = cropScaledCanvas(canvas, sx, sy, sw, sh, scale);
      const res = reader.decodeFromCanvas(crop);
      if (res?.getText()) {
        return {
          text: res.getText(),
          format: BarcodeFormat[res.getBarcodeFormat()] ?? 'BARCODE',
        };
      }
    } catch {
      /* continue */
    }
  }
  return null;
}

/**
 * Decodes 1D/2D barcodes (UPC-A, EAN-13, Code128, QR, DataMatrix) and returns both value & bounding box.
 */
export async function decodeBarcodeFromCanvas(
  canvas: HTMLCanvasElement
): Promise<{ text: string; format: string; region?: DetectedRegion } | null> {
  const reader = getZxingReader();
  const w = canvas.width;
  const h = canvas.height;

  // 1. Try edge-density located barcode regions first!
  const candidateBoxes = locateBarcodeCandidateBoxes(canvas);
  for (let i = 0; i < candidateBoxes.length; i++) {
    const box = candidateBoxes[i];
    const hit = decodeBarcodeFromNormalizedBox(canvas, box);
    if (hit) {
      return {
        ...hit,
        region: {
          id: `zx-bar-${i}`,
          kind: 'barcode',
          label: `${hit.format} Barcode`,
          text: hit.text,
          bbox: box,
          confidence: 0.99,
          source: 'barcode-detector',
        },
      };
    }
  }

  // 2. Fallback fixed crops
  const cropDefs: Array<{ sx: number; sy: number; sw: number; sh: number; scale: number }> = [
    { sx: 0, sy: 0, sw: w, sh: h, scale: 1 },
    { sx: 0, sy: 0, sw: w, sh: h, scale: w < 900 ? 2 : 1 },
    { sx: Math.floor(w * 0.4), sy: Math.floor(h * 0.2), sw: Math.ceil(w * 0.55), sh: Math.ceil(h * 0.55), scale: 2 },
    { sx: Math.floor(w * 0.45), sy: 0, sw: Math.ceil(w * 0.55), sh: h, scale: 2 },
    { sx: Math.floor(w * 0.5), sy: 0, sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.55), scale: 2 },
    { sx: 0, sy: Math.floor(h * 0.5), sw: w, sh: Math.ceil(h * 0.5), scale: 2 },
    { sx: 0, sy: Math.floor(h * 0.7), sw: Math.ceil(w * 0.55), sh: Math.ceil(h * 0.3), scale: 2.5 },
  ];

  for (let idx = 0; idx < cropDefs.length; idx++) {
    const cd = cropDefs[idx];
    const c = cropScaledCanvas(canvas, cd.sx, cd.sy, cd.sw, cd.sh, cd.scale);
    try {
      const res = reader.decodeFromCanvas(c);
      if (res?.getText()) {
        const pts = res.getResultPoints?.() ?? [];
        let bbox = {
          x: cd.sx / w,
          y: cd.sy / h,
          w: cd.sw / w,
          h: cd.sh / h,
        };
        if (pts.length >= 2) {
          const xs = pts.map((p) => (cd.sx + p.getX() / cd.scale) / w);
          const ys = pts.map((p) => (cd.sy + p.getY() / cd.scale) / h);
          const minX = Math.max(0, Math.min(...xs) - 0.03);
          const maxX = Math.min(1, Math.max(...xs) + 0.03);
          const minY = Math.max(0, Math.min(...ys) - 0.05);
          const maxY = Math.min(1, Math.max(...ys) + 0.05);
          bbox = { x: minX, y: minY, w: Math.max(0.08, maxX - minX), h: Math.max(0.06, maxY - minY) };
        }
        const fmt = BarcodeFormat[res.getBarcodeFormat()] ?? 'BARCODE';
        return {
          text: res.getText(),
          format: fmt,
          region: {
            id: `zx-crop-${idx}`,
            kind: 'barcode',
            label: `${fmt} Barcode`,
            text: res.getText(),
            bbox,
            confidence: 0.99,
            source: 'barcode-detector',
          },
        };
      }
    } catch {
      /* try next crop */
    }
  }

  return null;
}
