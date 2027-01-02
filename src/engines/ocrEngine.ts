import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { BrowserMultiFormatReader as BrowserReader } from '@zxing/browser';
import { parseMessyPdfDate } from './dateNormalizer';
import type {
  ChannelAggregateStats,
  WorkerErrorMessage,
  WorkerRecognizeRequest,
  WorkerRecognizeResponse,
  WorkerRecognizedLine,
  WorkerStatusMessage,
} from './paddleOcrWorker';
import type { FoilChannelKind } from './foilPreprocess';

export type ComponentKind =
  | 'product'
  | 'barcode'
  | 'batch'
  | 'expiry'
  | 'mfg'
  | 'maker';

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
  source: 'paddle-ocr' | 'barcode-detector';
}

export interface AmbiguousBatchChar {
  index: number;
  char: string;
  alternatives: string[];
}

export interface OcrExtractionResult {
  rawText: string;
  confidence: number; // 0..1
  parsedBatch: string | null;
  parsedBatchConfidence: number | null;
  ambiguousBatchChars: AmbiguousBatchChar[];
  parsedExpiry: string | null;
  parsedMfg: string | null;
  parsedBrand: string | null;
  parsedGeneric: string | null;
  parsedProduct: string | null;
  parsedMaker: string | null;
  parsedSerial: string | null;
  parsedGtin: string | null;
  regions: DetectedRegion[];
  elapsedMs: number;
  modelLoadMs?: number;
  detMs?: number;
  recMs?: number;
  rawLines?: WorkerRecognizedLine[];
  channelSummary?: Record<FoilChannelKind, ChannelAggregateStats>;
}

const AMBIGUOUS_CHAR_ALTS: Record<string, string[]> = {
  '0': ['O', 'D'],
  O: ['0', 'D'],
  D: ['0', 'O'],
  '1': ['I', 'L'],
  I: ['1', 'L'],
  L: ['1', 'I'],
  '8': ['B'],
  B: ['8'],
  '5': ['S'],
  S: ['5'],
  '2': ['Z'],
  Z: ['2'],
  '6': ['G'],
  G: ['6'],
};

export function findAmbiguousBatchPositions(batch: string): AmbiguousBatchChar[] {
  const out: AmbiguousBatchChar[] = [];
  const upper = batch.trim().toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    const alts = AMBIGUOUS_CHAR_ALTS[ch];
    if (alts) {
      out.push({ index: i, char: ch, alternatives: alts });
    }
  }
  return out;
}

let ocrWorker: Worker | null = null;
let ocrModelsLoaded = false;
let nextRequestId = 1;

function getOrCreatePaddleWorker(): Worker {
  if (!ocrWorker) {
    ocrWorker = new Worker(new URL('./paddleOcrWorker.ts', import.meta.url), { type: 'module' });
    ocrModelsLoaded = false;
  }
  return ocrWorker;
}

function resetPaddleWorker(): void {
  if (ocrWorker) {
    ocrWorker.terminate();
    ocrWorker = null;
  }
  ocrModelsLoaded = false;
}

const BOILERPLATE_LINE_RE =
  /^(dispense\s+in|each\s+(uncoated\s+|film[- ]?coated\s+)?(capsule|tablet)|usual\s+(adult\s+)?dos|important:|keep\s+(this|all\s+medicines)|store\s+(at|protected|in)|see\s+accompanying|directed\s+by|controlled\s+room|made\s+in\s+|rx\s+only|composition|dosage:|warning|caution|manufactured(?:\s+in\s+\w+)?\s*by|mfd\.?(?:\s+in\s+\w+)?\s*by|marketed\s*by|excipients|sch\.?\s*h|schedule\s*h|mfg\.?\s*lic|regd\.?\s*off|trade\s*mark|m\.?l\.?\s*no)/i;

const KNOWN_DRUGS = [
  'TELMISARTAN',
  'PARACETAMOL',
  'ACETAMINOPHEN',
  'AMOXICILLIN',
  'AMOXYCILLIN',
  'AZITHROMYCIN',
  'CIPROFLOXACIN',
  'CEFADROXIL',
  'CEFIXIME',
  'METFORMIN',
  'GLIMEPIRIDE',
  'AMLODIPINE',
  'METOPROLOL',
  'ROSUVASTATIN',
  'LOSARTAN',
  'RABEPRAZOLE',
  'ESOMEPRAZOLE',
  'CLOPIDOGREL',
  'MONTELUKAST',
  'FEXOFENADINE',
  'PANTOPRAZOLE',
  'DOMPERIDONE',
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

function extractNormalizedStrength(text: string): string | null {
  // Prefer explicit mg/mcg/iu/ml/% units first (handling merged pharmacopeia tokens like IP40 mg)
  const exact = text.match(/(?:^|[^A-Za-z0-9]|(?<=IP|BP|USP))(\d+(?:\.\d+)?)\s*(mg|mcg|ug|iu|ml|%)\b/i);
  if (exact?.[1] && exact?.[2]) {
    const unit = exact[2].toLowerCase() === 'iu' ? 'IU' : exact[2].toLowerCase();
    return `${exact[1]} ${unit}`;
  }
  // Fix common foil OCR misreads of "mg": "40 G", "IP40 G", "40 mq", "40 ng", "40 mG" on oral solid dosage strips
  const hasSolidDosageContext = /\b(?:tablets?|capsules?|tab\.?|cap\.?|ip|bp|usp)\b/i.test(text);
  const ocrMg = text.match(/(?:^|[^A-Za-z0-9]|(?<=IP|BP|USP))(\d+(?:\.\d+)?)\s*(m[gq]|ng|rnq|[Gg])\b/);
  if (ocrMg?.[1] && ocrMg?.[2]) {
    const val = Number(ocrMg[1]);
    const unitRaw = ocrMg[2];
    if (
      /^(?:mq|ng|rnq)$/i.test(unitRaw) ||
      (/^[Gg]$/.test(unitRaw) && (hasSolidDosageContext || val >= 5))
    ) {
      return `${ocrMg[1]} mg`;
    }
    return `${ocrMg[1]} g`;
  }
  return null;
}

function isLikelyCompanyName(s: string): boolean {
  const t = s.trim();
  if (t.length < 4 || t.length > 68) return false;
  if (/^(lic|m\.?\s*l\.?\s*no|mfg\.?\s*lic|no\.?|date|plot|khasra|survey|road|industrial|phase|sector|dist|regd|trade\s*mark)/i.test(t)) {
    return false;
  }
  return /[A-Za-z]{3,}/.test(t);
}

function normalizeInlineStrength(line: string): string {
  const norm = extractNormalizedStrength(line);
  if (!norm) return line;
  return line.replace(/(?:^|(?<=[^A-Za-z0-9]|IP|BP|USP))(\d+(?:\.\d+)?)\s*(?:m[gq]|ng|rnq|[Gg])\b/, (m, num) => {
    const prefix = m.startsWith(' ') ? ' ' : '';
    return `${prefix}${num} mg`.includes(norm) ? `${prefix}${norm}` : m;
  });
}

/**
 * Parses raw OCR text (plus optional Worker line bounding boxes for heading-size scoring) into structured fields.
 */
export function parseMedicineStripText(
  rawText: string,
  rawLines?: WorkerRecognizedLine[]
): {
  parsedBatch: string | null;
  parsedExpiry: string | null;
  parsedMfg: string | null;
  parsedBrand: string | null;
  parsedGeneric: string | null;
  parsedProduct: string | null;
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
  let parsedGeneric: string | null = null;
  let parsedProduct: string | null = null;
  let parsedMaker: string | null = null;
  let parsedSerial: string | null = null;
  let parsedGtin: string | null = null;

  const gtinMatch = normalized.match(/\bGTIN\s*[:#]?\s*([A-Z0-9_\-]{6,20})/i);
  if (gtinMatch?.[1]) {
    parsedGtin = gtinMatch[1].trim();
  } else {
    const eanTextMatch = normalized.match(/\b(890\d{10}|3\d{11})\b/);
    if (eanTextMatch?.[1]) parsedGtin = eanTextMatch[1];
  }

  const serMatch = normalized.match(/\b(?:SER|SERIAL)\s*[:#]?\s*([A-Z0-9_\-]{4,24})/i);
  if (serMatch?.[1]) parsedSerial = serMatch[1].trim();

  // Extract manufacturer: strictly prioritize "Manufactured in India by" / "Mfd. by" over "Marketed by"
  const mfdCandidates: string[] = [];
  const marketedCandidates: string[] = [];
  const mfdHeaderRe =
    /(?:Manufactured(?:\s+in\s+[A-Za-z]+)?\s*by|Mfd\.?(?:\s+in\s+[A-Za-z]+)?\s*by|Mfg\.?\s*by)\b\s*[:.\-]?\s*(.*)/i;
  const marketedHeaderRe = /Marketed\s*by\b\s*[:.\-]?\s*(.*)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mfdHit = line.match(mfdHeaderRe);
    if (mfdHit) {
      const rest = (mfdHit[1] ?? '').trim();
      if (isLikelyCompanyName(rest)) {
        mfdCandidates.push(rest.slice(0, 64));
      } else {
        for (const off of [1, 2]) {
          if (i + off < lines.length && isLikelyCompanyName(lines[i + off])) {
            mfdCandidates.push(lines[i + off].slice(0, 64));
            break;
          }
        }
      }
      continue;
    }

    // Handle split line: "Manufactured in India" followed by "by : <Company>" or "by"
    if (/^Manufactured(?:\s+in\s+[A-Za-z]+)?$/i.test(line) && i + 1 < lines.length && /^by\b/i.test(lines[i + 1])) {
      const afterBy = lines[i + 1].replace(/^by\s*[:.\-]?\s*/i, '').trim();
      if (isLikelyCompanyName(afterBy)) {
        mfdCandidates.push(afterBy.slice(0, 64));
      } else if (i + 2 < lines.length && isLikelyCompanyName(lines[i + 2])) {
        mfdCandidates.push(lines[i + 2].slice(0, 64));
      }
      continue;
    }

    const mktHit = line.match(marketedHeaderRe);
    if (mktHit) {
      const rest = (mktHit[1] ?? '').trim();
      if (isLikelyCompanyName(rest)) {
        marketedCandidates.push(rest.slice(0, 64));
      } else {
        for (const off of [1, 2]) {
          if (i + off < lines.length && isLikelyCompanyName(lines[i + off])) {
            marketedCandidates.push(lines[i + off].slice(0, 64));
            break;
          }
        }
      }
    }
  }

  const suffixCompanyRe =
    /\b(pharma(?:\s+pvt\.?)?\s+ltd\.?|pvt\.?\s*ltd\.?|labs?\s+limited|laboratories|pharmaceuticals?|overseas|remedies|healthcare|lifesciences|llc|inc\.|biologics)\b/i;
  if (mfdCandidates.length > 0) {
    parsedMaker = mfdCandidates.find((c) => suffixCompanyRe.test(c)) ?? mfdCandidates[0];
  } else if (marketedCandidates.length > 0) {
    parsedMaker = marketedCandidates.find((c) => suffixCompanyRe.test(c)) ?? marketedCandidates[0];
  } else {
    const companyLine = lines.find((l) => suffixCompanyRe.test(l) && l.length <= 64);
    if (companyLine) parsedMaker = companyLine;
  }

  const batchLabelRe =
    /(?:B\.?\s*N[O0]1?\.?|BATCH\s*(?:NO\.?|#)?|LOT\s*(?:NO\.?|#)?)\s*[:.\-#]?\s*([A-Z0-9][A-Z0-9_\-\/]{2,20})/i;
  const licencePatternRe = /^[A-Z]{1,4}\/\d{2,6}\/\d{2,4}$/i;
  const bMatch = normalized.match(batchLabelRe);
  if (
    bMatch?.[1] &&
    !/^(EXP|MFG|DATE|NO|LIC)$/i.test(bMatch[1]) &&
    !licencePatternRe.test(bMatch[1].trim())
  ) {
    let rawBatch = bMatch[1].toUpperCase().replace(/[^A-Z0-9_\-\/]/g, '');
    // Dot-matrix colons after "B.No." are often misread as a leading '0' or '1' before a letter-hyphen prefix (e.g. "B.N0 0MT-25055")
    const colonArtifactMatch = rawBatch.match(/^[01]([A-Z]{2,}-[A-Z0-9]{2,})$/);
    if (colonArtifactMatch) {
      rawBatch = colonArtifactMatch[1];
    }
    parsedBatch = rawBatch;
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

  // Compute visual text-height map when bounding boxes from PP-OCRv4 are available
  const lineHeightByText = new Map<string, number>();
  let medianVisualHeight = 0;
  if (rawLines && rawLines.length > 0) {
    const heights = rawLines.map((ln) => {
      const uprightH = ln.bestAngle === 90 || ln.bestAngle === 270 ? ln.boxWidth : ln.boxHeight;
      return Math.max(1, uprightH);
    });
    const sortedH = [...heights].sort((a, b) => a - b);
    medianVisualHeight = sortedH[Math.floor(sortedH.length / 2)] || 1;
    rawLines.forEach((ln, idx) => {
      const k = ln.text.replace(/\s+/g, ' ').trim().toUpperCase();
      const prev = lineHeightByText.get(k) ?? 0;
      if (heights[idx] > prev) lineHeightByText.set(k, heights[idx]);
    });
  }

  const upperAll = normalized.toUpperCase();
  const knownHit = KNOWN_DRUGS.find((d) => upperAll.includes(d));

  let bestGenericScore = -1;
  let bestBrandLine: string | null = null;
  let bestBrandScore = -1;

  for (const line of lines) {
    if (BOILERPLATE_LINE_RE.test(line)) continue;
    if (/(?:B\.?\s*N[O0]|BATCH|LOT|EXP|MFG|MFD|GTIN|SER|SERIAL|LIC\.?\s*NO|M\.?\s*L\.?\s*NO|M\.R\.P|MRP)\s*[:#.]?/i.test(line)) {
      continue;
    }
    if (licencePatternRe.test(line.replace(/\s+/g, ''))) continue;
    if (suffixCompanyRe.test(line)) continue;

    const clean = line.replace(/\s+/g, ' ').trim();
    const alphaCount = (clean.match(/[A-Za-z]/g) ?? []).length;
    const digitCount = (clean.match(/\d/g) ?? []).length;
    if (alphaCount < 4) continue;
    if (!clean.includes(' ') && !clean.includes('-') && clean.length >= 12 && digitCount >= 3) continue;

    const isCompositionSubLine = /\b(contains|eq\.?\s*to|equivalent|colour|lake\s+of|titanium\s+dioxide|excipients\s+q\.?s)\b/i.test(
      clean
    );
    const hasGenericDrugWord = KNOWN_DRUGS.some((d) => clean.toUpperCase().includes(d));
    const visualH = lineHeightByText.get(clean.toUpperCase()) ?? 0;
    const headingRatio = medianVisualHeight > 0 && visualH > 0 ? visualH / medianVisualHeight : 1;

    // 1. Score Brand from large heading text (height >= 1.3x median OR crisp uppercase/hyphenated brand headline)
    const isConciseHeading =
      !isCompositionSubLine &&
      clean.length <= 30 &&
      !/\b(tablets?|capsules?|syrup|suspension|injection|cream|drops|coated|uncoated)\b/i.test(clean) &&
      /^[A-Za-z][A-Za-z0-9\-\s+®™*]{2,28}$/.test(clean) &&
      ((headingRatio >= 1.3 && alphaCount >= 4) ||
        (!hasGenericDrugWord && (/\b[A-Z]{4,}(?:-\d{1,4})?\b/.test(clean) || /[A-Za-z]+-\d{1,4}\b/.test(clean))));

    if (isConciseHeading) {
      let bScore = 6;
      if (headingRatio >= 1.35) bScore += Math.min(12, Math.round((headingRatio - 1) * 10));
      if (!hasGenericDrugWord) bScore += 4;
      if (/^[A-Z0-9\-\s+®™]+$/.test(clean)) bScore += 3;
      if (/-\d{1,4}\b/.test(clean)) bScore += 4;
      if (bScore > bestBrandScore) {
        bestBrandScore = bScore;
        bestBrandLine = clean.replace(/[®™*]+/g, '').trim().slice(0, 64);
      }
    }

    // 2. Score Generic / Pharmacopeia composition line separately
    const hasRealWord = /\b[A-Za-z]{4,}\b/.test(
      clean.replace(/\b(tablets?|capsules?|syrup|drops|suspension|injection)\b/gi, '')
    );
    let gScore = 0;
    if (hasGenericDrugWord) gScore += 8;
    if (extractNormalizedStrength(clean)) gScore += 4;
    if (/\b(capsules?|tablets?|syrup|suspension|injection|cream|drops|usp|ip|bp)\b/i.test(clean)) {
      gScore += 4;
    }
    if (hasRealWord) gScore += 2;
    if (isCompositionSubLine) gScore -= 4;
    if (bestBrandLine && clean.replace(/[®™*]+/g, '').trim() === bestBrandLine && !hasGenericDrugWord) {
      gScore -= 6;
    }
    if (clean.length > 52) gScore -= 2;

    if (gScore > bestGenericScore && (hasGenericDrugWord || /\b(capsules?|tablets?|usp|ip|bp)\b/i.test(clean) || !isConciseHeading)) {
      bestGenericScore = gScore;
      parsedGeneric = normalizeInlineStrength(clean).slice(0, 64);
    }
  }

  if (!parsedGeneric && knownHit) {
    const str = extractNormalizedStrength(normalized);
    parsedGeneric = str ? `${knownHit} ${str}` : knownHit;
  }
  if (parsedGeneric && !/\b\d+\s*(mg|mcg|ug|iu|g|ml|%)\b/i.test(parsedGeneric)) {
    const str = extractNormalizedStrength(normalized);
    if (str) parsedGeneric = `${parsedGeneric} ${str}`.trim();
  }

  const strengthNormalized = extractNormalizedStrength(normalized);
  parsedProduct = bestBrandLine ?? parsedGeneric;
  if (parsedProduct && strengthNormalized && !/\b\d+\s*(mg|mcg|ug|iu|g|ml|%)\b/i.test(parsedProduct)) {
    parsedProduct = `${parsedProduct} (${strengthNormalized})`.slice(0, 64);
  }

  return {
    parsedBatch,
    parsedExpiry,
    parsedMfg,
    parsedBrand: bestBrandLine,
    parsedGeneric,
    parsedProduct,
    parsedMaker,
    parsedSerial,
    parsedGtin,
  };
}

function buildRegionsFromWorkerLines(
  ocrLines: WorkerRecognizedLine[],
  imgW: number,
  imgH: number,
  parsed: ReturnType<typeof parseMedicineStripText>
): DetectedRegion[] {
  if (imgW <= 0 || imgH <= 0 || ocrLines.length === 0) return [];
  const regions: DetectedRegion[] = [];
  const seenKinds = new Set<string>();

  const toNorm = (ln: WorkerRecognizedLine) => ({
    x: Math.max(0, ln.x0 / imgW),
    y: Math.max(0, ln.y0 / imgH),
    w: Math.min(1, Math.max(0.02, (ln.x1 - ln.x0) / imgW)),
    h: Math.min(1, Math.max(0.02, (ln.y1 - ln.y0) / imgH)),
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
          bbox: toNorm(ln),
          confidence: ln.confidence,
          source: 'paddle-ocr',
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
        bbox: toNorm(ln),
        confidence: ln.confidence,
        source: 'paddle-ocr',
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
        bbox: toNorm(ln),
        confidence: ln.confidence,
        source: 'paddle-ocr',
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
        bbox: toNorm(ln),
        confidence: ln.confidence,
        source: 'paddle-ocr',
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
        bbox: toNorm(ln),
        confidence: ln.confidence,
        source: 'paddle-ocr',
      });
    }
  }

  return regions;
}

/**
 * Runs local bundled PaddleOCR PP-OCRv4 ONNX models via onnxruntime-web inside a Web Worker.
 * Receives full-resolution canvas pixels directly (never the CSS on-screen preview).
 */
export async function runCanvasOcr(
  canvas: HTMLCanvasElement,
  onStatus?: (msg: string) => void,
  timeoutMs?: number
): Promise<OcrExtractionResult> {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    throw new Error('No image loaded for OCR.');
  }

  const width = canvas.width;
  const height = canvas.height;
  const imageData = ctx.getImageData(0, 0, width, height);
  const rgbaBuffer = imageData.data.buffer.slice(0);
  const worker = getOrCreatePaddleWorker();
  const reqId = nextRequestId++;
  const limitMs = timeoutMs ?? (ocrModelsLoaded ? 45_000 : 75_000);

  const workerResult = await new Promise<WorkerRecognizeResponse>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resetPaddleWorker();
      reject(new Error(`PaddleOCR timed out after ${Math.round(limitMs / 1000)}s.`));
    }, limitMs);

    const onMessage = (ev: MessageEvent<WorkerRecognizeResponse | WorkerStatusMessage | WorkerErrorMessage>) => {
      const m = ev.data;
      if (!m || m.id !== reqId) return;
      if (m.type === 'status') {
        onStatus?.(m.message);
        return;
      }
      if (m.type === 'error') {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(m.message));
        return;
      }
      if (m.type === 'result') {
        if (settled) return;
        settled = true;
        ocrModelsLoaded = true;
        cleanup();
        resolve(m);
      }
    };

    const onError = (err: ErrorEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      resetPaddleWorker();
      reject(new Error(err.message || 'PaddleOCR worker crashed.'));
    };

    const cleanup = () => {
      window.clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    const req: WorkerRecognizeRequest = {
      id: reqId,
      type: 'recognize',
      width,
      height,
      rgbaBuffer,
    };
    worker.postMessage(req, [rgbaBuffer]);
  });

  const parsed = parseMedicineStripText(workerResult.rawText, workerResult.lines);
  const regions = buildRegionsFromWorkerLines(workerResult.lines, width, height, parsed);
  const batchRegion = regions.find((r) => r.kind === 'batch');
  const parsedBatchConfidence =
    parsed.parsedBatch && batchRegion ? batchRegion.confidence : parsed.parsedBatch ? workerResult.confidence : null;
  const ambiguousBatchChars = parsed.parsedBatch ? findAmbiguousBatchPositions(parsed.parsedBatch) : [];

  return {
    rawText: workerResult.rawText,
    confidence: workerResult.confidence,
    ...parsed,
    parsedBatchConfidence,
    ambiguousBatchChars,
    regions,
    elapsedMs: workerResult.totalMs,
    modelLoadMs: workerResult.modelLoadMs,
    detMs: workerResult.detMs,
    recMs: workerResult.recMs,
    rawLines: workerResult.lines,
    channelSummary: workerResult.channelSummary,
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
  scale = 1,
  mode: 'raw' | 'contrast' | 'inverted' = 'raw'
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(48, Math.round(sw * scale));
  c.height = Math.max(48, Math.round(sh * scale));
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (mode !== 'raw') {
      const img = ctx.getImageData(0, 0, c.width, c.height);
      const d = img.data;
      let minL = 255;
      let maxL = 0;
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (l < minL) minL = l;
        if (l > maxL) maxL = l;
      }
      const span = Math.max(12, maxL - minL);
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        let v = Math.max(0, Math.min(255, Math.round(((l - minL) / span) * 255)));
        if (mode === 'inverted') v = 255 - v;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
      ctx.putImageData(img, 0, 0);
    }
  }
  return c;
}

/**
 * Spatial 2D DataMatrix / QR candidate locator using balanced high-frequency x/y edges.
 */
export function locate2DCodeCandidateBoxes(
  canvas: HTMLCanvasElement
): Array<{ x: number; y: number; w: number; h: number }> {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  if (!ctx || w < 80 || h < 80) return [];

  const img = ctx.getImageData(0, 0, w, h).data;
  const cols = 16;
  const rows = 16;
  const cellW = Math.floor(w / cols);
  const cellH = Math.floor(h / rows);
  const scores: Array<{ x: number; y: number; w: number; h: number; score: number }> = [];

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
      const minE = Math.min(meanDx, meanDy);
      const maxE = Math.max(meanDx, meanDy, 1);
      // 2D codes have strong high-frequency checkerboards in BOTH axes
      if (minE > 15 && maxE / minE < 1.8) {
        const lowerRightBonus = c >= 8 && r >= 7 ? 1.25 : 1.0;
        scores.push({
          x: Math.max(0, c / cols - 0.05),
          y: Math.max(0, r / rows - 0.05),
          w: Math.min(1, 2 / cols + 0.1),
          h: Math.min(1, 2 / rows + 0.1),
          score: minE * lowerRightBonus,
        });
      }
    }
  }

  return scores.sort((a, b) => b.score - a.score).slice(0, 4);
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

  for (const scale of [3.5, 2.5, 1.5]) {
    for (const mode of ['raw', 'contrast', 'inverted'] as const) {
      try {
        const crop = cropScaledCanvas(canvas, sx, sy, sw, sh, scale, mode);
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
  }
  return null;
}

/**
 * Decodes 1D/2D barcodes (UPC-A, EAN-13, Code128, QR, DataMatrix) and returns both value & bounding box.
 * Only returns a region when a barcode or 2D code is actually decoded.
 */
export async function decodeBarcodeFromCanvas(
  canvas: HTMLCanvasElement
): Promise<{ text: string; format: string; region?: DetectedRegion } | null> {
  const reader = getZxingReader();
  const w = canvas.width;
  const h = canvas.height;

  // 1. Try 2D DataMatrix/QR checkerboard candidate boxes (especially lower-right foil codes) and 1D bar regions
  const candidateBoxes = [
    ...locate2DCodeCandidateBoxes(canvas),
    ...locateBarcodeCandidateBoxes(canvas),
  ];
  for (let i = 0; i < candidateBoxes.length; i++) {
    const box = candidateBoxes[i];
    const hit = decodeBarcodeFromNormalizedBox(canvas, box);
    if (hit) {
      return {
        ...hit,
        region: {
          id: `zx-cand-${i}`,
          kind: 'barcode',
          label: `${hit.format} Code`,
          text: hit.text,
          bbox: box,
          confidence: 0.99,
          source: 'barcode-detector',
        },
      };
    }
  }

  // 2. Targeted lower-right 2D code crops (upscaled 3x/4x in raw + contrast + inverted) and quadrant crops
  const cropDefs: Array<{ sx: number; sy: number; sw: number; sh: number; scale: number; mode?: 'raw' | 'contrast' | 'inverted' }> = [
    { sx: Math.floor(w * 0.55), sy: Math.floor(h * 0.5), sw: Math.ceil(w * 0.45), sh: Math.ceil(h * 0.5), scale: 3, mode: 'raw' },
    { sx: Math.floor(w * 0.55), sy: Math.floor(h * 0.5), sw: Math.ceil(w * 0.45), sh: Math.ceil(h * 0.5), scale: 3.5, mode: 'contrast' },
    { sx: Math.floor(w * 0.55), sy: Math.floor(h * 0.5), sw: Math.ceil(w * 0.45), sh: Math.ceil(h * 0.5), scale: 3.5, mode: 'inverted' },
    { sx: Math.floor(w * 0.62), sy: Math.floor(h * 0.55), sw: Math.ceil(w * 0.36), sh: Math.ceil(h * 0.42), scale: 4, mode: 'contrast' },
    { sx: Math.floor(w * 0.45), sy: Math.floor(h * 0.45), sw: Math.ceil(w * 0.5), sh: Math.ceil(h * 0.5), scale: 2.5, mode: 'contrast' },
    { sx: 0, sy: 0, sw: w, sh: h, scale: 1, mode: 'raw' },
    { sx: 0, sy: 0, sw: w, sh: h, scale: w < 900 ? 2 : 1, mode: 'contrast' },
    { sx: 0, sy: Math.floor(h * 0.5), sw: w, sh: Math.ceil(h * 0.5), scale: 2, mode: 'raw' },
    { sx: Math.floor(w * 0.45), sy: 0, sw: Math.ceil(w * 0.55), sh: h, scale: 2, mode: 'raw' },
  ];

  for (let idx = 0; idx < cropDefs.length; idx++) {
    const cd = cropDefs[idx];
    const c = cropScaledCanvas(canvas, cd.sx, cd.sy, cd.sw, cd.sh, cd.scale, cd.mode ?? 'raw');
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
          bbox = { x: minX, y: minY, w: Math.max(0.06, maxX - minX), h: Math.max(0.05, maxY - minY) };
        }
        const fmt = BarcodeFormat[res.getBarcodeFormat()] ?? 'BARCODE';
        return {
          text: res.getText(),
          format: fmt,
          region: {
            id: `zx-crop-${idx}`,
            kind: 'barcode',
            label: `${fmt} Code`,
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
