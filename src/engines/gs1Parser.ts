import { parseMessyPdfDate, toBatchCanonical } from './dateNormalizer';
import { ForensicFlag, GS1ParseResult, GS1Segment } from './types';

export function validateGtinCheckDigit(gtin: string): boolean {
  if (!/^\d{8,14}$/.test(gtin)) return false;
  const digits = gtin.split('').map(Number);
  const check = digits[digits.length - 1];
  let sum = 0;
  let weight = 3;
  for (let i = digits.length - 2; i >= 0; i--) {
    sum += digits[i] * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return (10 - (sum % 10)) % 10 === check;
}

function parseGs1YYMMDD(yymmdd: string): { iso: string | null; valid: boolean; note?: string } {
  if (!/^\d{6}$/.test(yymmdd)) return { iso: null, valid: false, note: 'Expected 6-digit YYMMDD' };
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  const dd = Number(yymmdd.slice(4, 6));
  const year = yy <= 49 ? 2000 + yy : 1900 + yy;
  if (mm < 1 || mm > 12 || dd > 31) return { iso: null, valid: false, note: 'Invalid YYMMDD date' };
  const mmStr = mm < 10 ? `0${mm}` : `${mm}`;
  if (dd === 0) return { iso: `${year}-${mmStr}`, valid: true, note: 'DD=00 indicates end of expiry month' };
  const ddStr = dd < 10 ? `0${dd}` : `${dd}`;
  return { iso: `${year}-${mmStr}-${ddStr}`, valid: true };
}

export function parseGs1AndCompare(
  rawInput: string,
  printed?: { printedBatch?: string; printedExpiry?: string; printedMfg?: string }
): GS1ParseResult {
  const trimmed = rawInput.trim();
  const segments: GS1Segment[] = [];
  const errors: string[] = [];
  const forensicFlags: ForensicFlag[] = [];

  let format: GS1ParseResult['format'] = 'Unrecognized';
  let gtin: string | null = null;
  let gtinValid: boolean | null = null;
  let batch: string | null = null;
  let expiryISO: string | null = null;
  let serial: string | null = null;

  if (!trimmed) {
    return {
      rawInput,
      format,
      segments,
      gtin,
      gtinValid,
      batch,
      expiryISO,
      serial,
      forensicFlags,
      errors: ['Paste or scan a GS1 DataMatrix or Schedule H2 QR payload.'],
    };
  }

  // 1. GS1 Digital Link URL e.g. https://id.gs1.org/01/08901234560013/10/MT-25D55?17=260430&21=SN99
  if (/^https?:\/\//i.test(trimmed) && /\/01\/\d{14}/.test(trimmed)) {
    format = 'GS1-Digital-Link';
    const gMatch = trimmed.match(/\/01\/(\d{14})/);
    if (gMatch) {
      gtin = gMatch[1];
      gtinValid = validateGtinCheckDigit(gtin);
      segments.push({ ai: '01', label: 'GTIN-14 (Digital Link)', rawValue: gtin, formattedValue: gtin, valid: gtinValid });
    }
    const bMatch = trimmed.match(/\/10\/([^/?&]+)/);
    if (bMatch) {
      batch = decodeURIComponent(bMatch[1]);
      segments.push({ ai: '10', label: 'Batch / Lot', rawValue: batch, formattedValue: batch, valid: true });
    }
    const urlObj = new URL(trimmed);
    const expParam = urlObj.searchParams.get('17');
    if (expParam) {
      const p = parseGs1YYMMDD(expParam);
      expiryISO = p.iso;
      segments.push({ ai: '17', label: 'Expiry (YYMMDD)', rawValue: expParam, formattedValue: p.iso ?? expParam, valid: p.valid });
    }
    const serParam = urlObj.searchParams.get('21');
    if (serParam) {
      serial = serParam;
      segments.push({ ai: '21', label: 'Serial', rawValue: serial, formattedValue: serial, valid: true });
    }
  } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    // 2. Schedule H2 JSON QR payload
    try {
      const obj = JSON.parse(trimmed) as Record<string, string>;
      format = 'Schedule-H2-JSON';
      if (obj.gtin || obj.productCode) {
        gtin = String(obj.gtin ?? obj.productCode);
        gtinValid = /^\d{8,14}$/.test(gtin) ? validateGtinCheckDigit(gtin) : null;
        segments.push({ ai: 'H2-ID', label: 'Product / Unique Code', rawValue: gtin, formattedValue: gtin, valid: gtinValid ?? true });
      }
      if (obj.batch || obj.batchNo) {
        batch = String(obj.batch ?? obj.batchNo);
        segments.push({ ai: 'H2-LOT', label: 'Batch Number', rawValue: batch, formattedValue: batch, valid: true });
      }
      if (obj.exp || obj.expiry) {
        const rawE = String(obj.exp ?? obj.expiry);
        const p = parseMessyPdfDate(rawE);
        expiryISO = p.normalizedISO ?? rawE;
        segments.push({ ai: 'H2-EXP', label: 'Expiry Date', rawValue: rawE, formattedValue: expiryISO, valid: p.valid });
      }
      if (obj.serial || obj.uid) {
        serial = String(obj.serial ?? obj.uid);
        segments.push({ ai: 'H2-UID', label: 'Unique Serial', rawValue: serial, formattedValue: serial, valid: true });
      }
      if (!batch || !expiryISO) {
        forensicFlags.push({
          code: 'H2_INCOMPLETE_FIELDS',
          severity: 'warning',
          message: 'Schedule H2 QR missing mandatory batch or expiry field.',
        });
      }
    } catch {
      errors.push('Invalid JSON QR payload.');
    }
  } else if (/\(\d{2}\)/.test(trimmed)) {
    // 3. Bracketed GS1 human-readable
    format = 'GS1-Bracketed';
    const re = /\((\d{2})\)([^(]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmed)) !== null) {
      const ai = m[1];
      const val = m[2].replace(/\x1d/g, '').trim();
      if (ai === '01') {
        gtin = val;
        gtinValid = validateGtinCheckDigit(val);
        segments.push({
          ai,
          label: 'GTIN-14',
          rawValue: val,
          formattedValue: val,
          valid: val.length === 14 && gtinValid,
          note: gtinValid ? 'Check digit valid' : 'Invalid GS1 check digit',
        });
      } else if (ai === '17') {
        const p = parseGs1YYMMDD(val);
        expiryISO = p.iso;
        segments.push({ ai, label: 'Expiry (YYMMDD)', rawValue: val, formattedValue: p.iso ?? val, valid: p.valid, note: p.note });
      } else if (ai === '10') {
        batch = val;
        segments.push({ ai, label: 'Batch / Lot', rawValue: val, formattedValue: val, valid: val.length > 0 && val.length <= 20 });
      } else if (ai === '21') {
        serial = val;
        segments.push({ ai, label: 'Serial Number', rawValue: val, formattedValue: val, valid: val.length > 0 && val.length <= 20 });
      } else {
        segments.push({ ai, label: `GS1 AI(${ai})`, rawValue: val, formattedValue: val, valid: true });
      }
    }
  } else {
    const fnc1Normalized = trimmed.replace(/<GS>|\u001d|\|FNC1\||\{GS\}|\]d2/gi, '\x1d').replace(/\|/g, '\x1d');
    if (/^01\d{14}/.test(fnc1Normalized.replace(/^\x1d/, ''))) {
      format = 'GS1-FNC1';
      let cursor = fnc1Normalized.replace(/^\x1d/, '');
      let guard = 0;
      while (cursor.length > 0 && guard < 12) {
        guard++;
        if (cursor.startsWith('\x1d')) {
          cursor = cursor.slice(1);
          continue;
        }
        if (cursor.startsWith('01') && cursor.length >= 16) {
          gtin = cursor.slice(2, 16);
          cursor = cursor.slice(16);
          gtinValid = validateGtinCheckDigit(gtin);
          segments.push({ ai: '01', label: 'GTIN-14', rawValue: gtin, formattedValue: gtin, valid: gtinValid });
        } else if (cursor.startsWith('17') && cursor.length >= 8) {
          const val = cursor.slice(2, 8);
          cursor = cursor.slice(8);
          const p = parseGs1YYMMDD(val);
          expiryISO = p.iso;
          segments.push({ ai: '17', label: 'Expiry (YYMMDD)', rawValue: val, formattedValue: p.iso ?? val, valid: p.valid, note: p.note });
        } else if (cursor.startsWith('10') || cursor.startsWith('21')) {
          const ai = cursor.slice(0, 2);
          const rest = cursor.slice(2);
          const gsIdx = rest.indexOf('\x1d');
          const val = gsIdx === -1 ? rest : rest.slice(0, gsIdx);
          cursor = gsIdx === -1 ? '' : rest.slice(gsIdx + 1);
          if (ai === '10') {
            batch = val;
            segments.push({ ai, label: 'Batch / Lot (FNC1)', rawValue: val, formattedValue: val, valid: val.length > 0 });
          } else {
            serial = val;
            segments.push({ ai, label: 'Serial (FNC1)', rawValue: val, formattedValue: val, valid: val.length > 0 });
          }
        } else {
          errors.push(`Stopped at unrecognized GS1 segment "${cursor.slice(0, 12)}"`);
          break;
        }
      }
    } else if (/batch=|gtin=|lot=/i.test(trimmed)) {
      format = 'Schedule-H2-KV';
      for (const pair of trimmed.split(/[;\n&]+/)) {
        const [kRaw, ...vParts] = pair.split('=');
        if (!kRaw || !vParts.length) continue;
        const k = kRaw.trim().toUpperCase();
        const v = vParts.join('=').trim();
        if (k === 'GTIN' || k === 'CODE') {
          gtin = v;
          gtinValid = /^\d{8,14}$/.test(v) ? validateGtinCheckDigit(v) : null;
          segments.push({ ai: 'H2-ID', label: 'Product Code', rawValue: v, formattedValue: v, valid: gtinValid ?? true });
        } else if (k === 'BATCH' || k === 'LOT') {
          batch = v;
          segments.push({ ai: 'H2-LOT', label: 'Batch Number', rawValue: v, formattedValue: v, valid: true });
        } else if (k === 'EXP' || k === 'EXPIRY') {
          const p = parseMessyPdfDate(v);
          expiryISO = p.normalizedISO ?? v;
          segments.push({ ai: 'H2-EXP', label: 'Expiry Date', rawValue: v, formattedValue: expiryISO, valid: p.valid });
        } else if (k === 'SERIAL' || k === 'UID') {
          serial = v;
          segments.push({ ai: 'H2-UID', label: 'Unique Serial', rawValue: v, formattedValue: v, valid: true });
        }
      }
    } else {
      errors.push('Unrecognized QR/DataMatrix format. Expected GS1 AI(01/17/10/21), Digital Link, or Schedule H2 payload.');
    }
  }

  // Forensic Cross-Checks
  if (printed?.printedBatch?.trim() && batch) {
    if (toBatchCanonical(printed.printedBatch) !== toBatchCanonical(batch)) {
      forensicFlags.push({
        code: 'QR_VS_PRINTED_MISMATCH',
        severity: 'critical',
        message: `Counterfeit / Tamper Tell: QR encodes batch "${batch}" while printed strip shows "${printed.printedBatch.trim()}".`,
      });
    }
  }
  if (printed?.printedExpiry?.trim() && expiryISO) {
    const pExp = parseMessyPdfDate(printed.printedExpiry);
    if (pExp.normalizedISO && pExp.normalizedISO !== expiryISO.slice(0, 7)) {
      forensicFlags.push({
        code: 'QR_EXPIRY_MISMATCH',
        severity: 'critical',
        message: `Expiry discrepancy: QR encodes ${expiryISO.slice(0, 7)} while printed strip reads ${pExp.normalizedISO}.`,
      });
    }
  }
  if (printed?.printedMfg?.trim() && (printed?.printedExpiry?.trim() || expiryISO)) {
    const pMfg = parseMessyPdfDate(printed.printedMfg);
    const expYm = printed?.printedExpiry?.trim() ? parseMessyPdfDate(printed.printedExpiry).normalizedISO : expiryISO?.slice(0, 7);
    if (pMfg.normalizedISO && expYm && pMfg.normalizedISO > expYm) {
      forensicFlags.push({
        code: 'INVERTED_LABEL_DATES',
        severity: 'critical',
        message: `Impossible date sequence on pack: Mfg (${pMfg.normalizedISO}) is after Exp (${expYm}).`,
      });
    }
  }

  return {
    rawInput,
    format,
    segments,
    gtin,
    gtinValid,
    batch,
    expiryISO,
    serial,
    forensicFlags,
    errors,
  };
}
