import { DateParseResult, DriftRow, LedgerEntry } from './types';

const MONTHS: Record<string, number> = {
  JAN: 1,
  JANUARY: 1,
  FEB: 2,
  FEBRUARY: 2,
  MAR: 3,
  MARCH: 3,
  APR: 4,
  APRIL: 4,
  MAY: 5,
  JUN: 6,
  JUNE: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  AUGUST: 8,
  SEP: 9,
  SEPT: 9,
  SEPTEMBER: 9,
  OCT: 10,
  OCTOBER: 10,
  NOV: 11,
  NOVEMBER: 11,
  DEC: 12,
  DECEMBER: 12,
};

const CONFUSABLE_SKELETON: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  J: '1',
  B: '8',
  S: '5',
  Z: '2',
  G: '6',
  U: 'V',
};

export function toBatchCanonical(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/^(B\.?\s*NO\.?|BATCH\s*NO\.?|LOT\s*NO\.?|BATCH|LOT)\s*[:.-]?\s*/i, '')
    .replace(/[^A-Z0-9]/g, '');
}

export function toBatchSkeleton(raw: string): string {
  return toBatchCanonical(raw)
    .split('')
    .map((ch) => CONFUSABLE_SKELETON[ch] ?? ch)
    .join('');
}

function pivotTwoDigitYear(yy: number): number {
  return yy <= 49 ? 2000 + yy : 1900 + yy;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function parseMessyPdfDate(rawInput: string): DateParseResult {
  const raw = rawInput.trim();
  if (!raw || /^(n\/?a|nil|none|not\s*mentioned|-+)$/i.test(raw)) {
    return {
      raw,
      normalizedISO: null,
      format: 'Missing / Placeholder',
      valid: false,
      warning: 'Empty or placeholder date string',
    };
  }

  // YYYY-MM-DD or YYYY/MM or YYYY.MM
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo >= 1 && mo <= 12) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: m[3] ? 'YYYY-MM-DD' : 'YYYY-MM', valid: true, warning: null };
    }
    return { raw, normalizedISO: null, format: 'Impossible Month', valid: false, warning: `Invalid month ${mo}` };
  }

  // DD/MM/YYYY or DD-MM-YYYY
  m = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    const y = Number(m[3]);
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: 'DD/MM/YYYY', valid: true, warning: null };
    }
    return { raw, normalizedISO: null, format: 'Impossible Date', valid: false, warning: `Invalid day/month ${d}/${mo}` };
  }

  // MM/YYYY or MM.YYYY or MM-YYYY
  m = raw.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const mo = Number(m[1]);
    const y = Number(m[2]);
    if (mo >= 1 && mo <= 12) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: 'MM/YYYY', valid: true, warning: null };
    }
    return { raw, normalizedISO: null, format: 'Impossible Month', valid: false, warning: `Invalid month ${mo}` };
  }

  // MM/YY or MM-YY
  m = raw.match(/^(\d{1,2})[-/.](\d{2})$/);
  if (m) {
    const mo = Number(m[1]);
    const y = pivotTwoDigitYear(Number(m[2]));
    if (mo >= 1 && mo <= 12) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: 'MM/YY', valid: true, warning: null };
    }
    return { raw, normalizedISO: null, format: 'Impossible Month', valid: false, warning: `Invalid month ${mo}` };
  }

  // MMM-YY or MMM YY or MMM/YY (Apr-24, Jul-27, JUL 27)
  m = raw.match(/^([A-Za-z]{3,9})[-/.\s](\d{2})$/);
  if (m) {
    const mo = MONTHS[m[1].toUpperCase()];
    const y = pivotTwoDigitYear(Number(m[2]));
    if (mo) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: 'MMM-YY', valid: true, warning: null };
    }
  }

  // MMM/YYYY or MMM-YYYY (Apr/2026, NOV/2024)
  m = raw.match(/^([A-Za-z]{3,9})[-/.\s](\d{4})$/);
  if (m) {
    const mo = MONTHS[m[1].toUpperCase()];
    const y = Number(m[2]);
    if (mo) {
      return { raw, normalizedISO: `${y}-${pad2(mo)}`, format: 'MMM/YYYY', valid: true, warning: null };
    }
  }

  return {
    raw,
    normalizedISO: null,
    format: 'Unparsed',
    valid: false,
    warning: 'Unrecognized date pattern',
  };
}

export function cleanMakerName(raw: string): { clean: string; isMissing: boolean } {
  const trimmed = raw.trim();
  if (!trimmed || /^(n\/?a|not\s*mentioned|not\s*available|unknown|nil|-+)$/i.test(trimmed)) {
    return { clean: 'Not Mentioned', isMissing: true };
  }
  return {
    clean: trimmed.replace(/^M\/s\.?\s+/i, '').replace(/\s+/g, ' '),
    isMissing: false,
  };
}

export interface ParsedLedgerBatch {
  cleanEntries: LedgerEntry[];
  driftRows: DriftRow[];
  stats: {
    totalRows: number;
    cleanCount: number;
    quarantinedCount: number;
    missingMakerCount: number;
    invertedDateCount: number;
    mixedFormatCount: number;
  };
}

function splitRowCells(line: string): string[] {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim());
  if (line.includes('|')) return line.split('|').map((c) => c.trim()).filter((_, i, a) => !(i === 0 && !a[0]));
  // CSV with basic quoted support
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Deterministic CSV / TSV / pasted PDF table importer with schema-drift quarantine.
 * Expected flexible column order: Product, Batch, Mfg, Exp, Maker, State, Lab, Reason
 */
export function ingestTabularAlerts(rawText: string, sourceMonth = '2025-06'): ParsedLedgerBatch {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const cleanEntries: LedgerEntry[] = [];
  const driftRows: DriftRow[] = [];
  let missingMakerCount = 0;
  let invertedDateCount = 0;
  let mixedFormatCount = 0;

  lines.forEach((line, idx) => {
    // Skip obvious header lines
    if (idx === 0 && /batch|name of drug|product|mfg/i.test(line)) {
      return;
    }

    const cells = splitRowCells(line);
    if (cells.length < 4) {
      driftRows.push({
        id: `drift-${Date.now()}-${idx}`,
        rawLine: line,
        alertType: /spurious|not manufactured by/i.test(line) ? 'SPURIOUS' : 'NSQ',
        product: cells[0] ?? '',
        batchRaw: cells[1] ?? '',
        mfgRaw: cells[2] ?? '',
        expRaw: cells[3] ?? '',
        makerRaw: cells[4] ?? '',
        state: cells[5] ?? 'Unknown',
        failedTest: cells[7] ?? '',
        detectedIssues: ['SCHEMA_DRIFT: Fewer than 4 columns detected'],
        status: 'pending',
      });
      return;
    }

    const [product, batchRaw, mfgRaw, expRaw, makerRaw = 'Not Mentioned', state = 'Unspecified', lab = 'State Lab', reason = 'Not specified'] = cells;
    const mfg = parseMessyPdfDate(mfgRaw);
    const exp = parseMessyPdfDate(expRaw);
    const maker = cleanMakerName(makerRaw);
    const anomalies: string[] = [];
    const driftIssues: string[] = [];

    if (!batchRaw.trim()) driftIssues.push('MISSING_BATCH');
    if (/[^\x20-\x7E]/.test(batchRaw)) {
      anomalies.push('AMBIGUOUS_BATCH');
    }
    if (maker.isMissing) {
      missingMakerCount++;
      anomalies.push('MISSING_MAKER');
    }
    if (!reason.trim() || /^(-+|n\/?a)$/i.test(reason.trim())) {
      anomalies.push('MISSING_REASON');
    }
    if (!mfg.valid && mfgRaw.trim()) {
      driftIssues.push(`UNPARSED_MFG (${mfg.warning ?? mfgRaw})`);
    }
    if (!exp.valid) {
      driftIssues.push(`UNPARSED_EXP (${exp.warning ?? expRaw})`);
    }
    if (mfg.normalizedISO && exp.normalizedISO && mfg.normalizedISO > exp.normalizedISO) {
      invertedDateCount++;
      anomalies.push('INVERTED_DATES (Mfg > Exp)');
      driftIssues.push(`INVERTED_DATES: Mfg ${mfg.normalizedISO} > Exp ${exp.normalizedISO}`);
    }
    if (mfg.valid && exp.valid && mfg.format !== exp.format) {
      mixedFormatCount++;
      anomalies.push(`MIXED_DATE_FORMATS (${mfg.format} vs ${exp.format})`);
    }

    const isSpurious = /spurious|not manufactured by|section\s*17\s*-?\s*b/i.test(reason);
    const entry: LedgerEntry = {
      id: `imp-${sourceMonth}-${idx + 1}`,
      alertType: isSpurious ? 'SPURIOUS' : 'NSQ',
      product: product.trim() || 'Unnamed Product',
      genericName: product.trim() || 'Unnamed Product',
      batchRaw: batchRaw.trim(),
      batchCanonical: toBatchCanonical(batchRaw),
      batchSkeleton: toBatchSkeleton(batchRaw),
      mfgDateRaw: mfgRaw.trim(),
      mfgDateISO: mfg.normalizedISO,
      expDateRaw: expRaw.trim(),
      expDateISO: exp.normalizedISO,
      makerRaw: makerRaw.trim(),
      makerClean: maker.clean,
      state: state.trim(),
      reportingLab: lab.trim(),
      failedTest: reason.trim(),
      category: /syrup|susp|drop|paed|ped/i.test(product)
        ? 'pediatric'
        : /saline|sodium chloride|dextrose|iv/i.test(product)
          ? 'saline_iv'
          : 'general',
      h2Tier: 'Uncoded',
      sourceMonth,
      anomalyFlags: anomalies,
    };

    if (driftIssues.length > 0) {
      driftRows.push({
        id: `drift-${Date.now()}-${idx}`,
        rawLine: line,
        alertType: entry.alertType,
        product: entry.product,
        batchRaw: entry.batchRaw,
        mfgRaw: entry.mfgDateRaw,
        expRaw: entry.expDateRaw,
        makerRaw: entry.makerRaw,
        state: entry.state,
        failedTest: entry.failedTest,
        detectedIssues: driftIssues,
        status: 'pending',
      });
    } else {
      cleanEntries.push(entry);
    }
  });

  return {
    cleanEntries,
    driftRows,
    stats: {
      totalRows: cleanEntries.length + driftRows.length,
      cleanCount: cleanEntries.length,
      quarantinedCount: driftRows.length,
      missingMakerCount,
      invertedDateCount,
      mixedFormatCount,
    },
  };
}
