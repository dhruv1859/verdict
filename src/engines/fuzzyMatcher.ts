import { parseMessyPdfDate, toBatchCanonical, toBatchSkeleton } from './dateNormalizer';
import {
  ConfusableEdit,
  CoverageInfo,
  ForensicFlag,
  LedgerEntry,
  MatchCandidate,
  MatchResult,
  SisterBatchAdvisory,
  VerdictType,
} from './types';

const CONFUSABLE_GROUPS: Record<string, string> = {
  O: '0',
  Q: '0',
  D: '0',
  '0': '0',
  I: '1',
  L: '1',
  J: '1',
  '1': '1',
  B: '8',
  '8': '8',
  S: '5',
  '5': '5',
  Z: '2',
  '2': '2',
  G: '6',
  '6': '6',
  U: 'V',
  V: 'V',
};

function weightedDamerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const ca = a[i - 1];
      const cb = b[j - 1];
      let subCost = 1.0;
      if (ca === cb) {
        subCost = 0;
      } else if (CONFUSABLE_GROUPS[ca] && CONFUSABLE_GROUPS[ca] === CONFUSABLE_GROUPS[cb]) {
        subCost = 0.25; // Confusable optical slip penalty
      }

      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + subCost);

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 0.45); // Adjacent transposition
      }
    }
  }
  return dp[m][n];
}

function jaroWinkler(s1: string, s2: string): number {
  const a = s1.toLowerCase().trim();
  const b = s2.toLowerCase().trim();
  if (!a || !b) return 0;
  if (a === b) return 1;

  const matchDist = Math.floor(Math.max(a.length, b.length) / 2) - 1;
  const aMatches = new Array<boolean>(a.length).fill(false);
  const bMatches = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  let transpositions = 0;

  for (let i = 0; i < a.length; i++) {
    const start = Math.max(0, i - matchDist);
    const end = Math.min(i + matchDist + 1, b.length);
    for (let j = start; j < end; j++) {
      if (bMatches[j] || a[i] !== b[j]) continue;
      aMatches[i] = true;
      bMatches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatches[i]) continue;
    while (!bMatches[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  for (let i = 0; i < Math.min(4, a.length, b.length); i++) {
    if (a[i] === b[i]) prefix++;
    else break;
  }
  return jaro + prefix * 0.1 * (1 - jaro);
}

function tokenJaccard(a: string, b: string): number {
  const stop = new Set(['ip', 'bp', 'usp', 'tab', 'tabs', 'tablets', 'tablet', 'inj', 'ms', 'pvt', 'ltd', 'limited']);
  const ta = a
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !stop.has(t));
  const tb = b
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !stop.has(t));
  if (!ta.length || !tb.length) return jaroWinkler(a, b);
  let matchedWeight = 0;
  const matchedB = new Set<number>();
  for (const wa of ta) {
    let bestW = 0;
    let bestIdx = -1;
    for (let j = 0; j < tb.length; j++) {
      if (matchedB.has(j)) continue;
      const wb = tb[j];
      const sim = wa === wb ? 1 : jaroWinkler(wa, wb) >= 0.84 ? jaroWinkler(wa, wb) : 0;
      if (sim > bestW) {
        bestW = sim;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestW > 0) {
      matchedB.add(bestIdx);
      matchedWeight += bestW;
    }
  }
  const denom = Math.max(ta.length, tb.length);
  return denom > 0 ? matchedWeight / denom : 0;
}

function collectConfusableEdits(qCanon: string, lCanon: string): ConfusableEdit[] {
  if (qCanon.length !== lCanon.length) return [];
  const edits: ConfusableEdit[] = [];
  for (let i = 0; i < qCanon.length; i++) {
    if (qCanon[i] !== lCanon[i]) {
      const gq = CONFUSABLE_GROUPS[qCanon[i]];
      const gl = CONFUSABLE_GROUPS[lCanon[i]];
      if (gq && gl && gq === gl) {
        edits.push({
          position: i,
          scanned: qCanon[i],
          ledger: lCanon[i],
          group: `${qCanon[i]}↔${lCanon[i]}`,
        });
      }
    }
  }
  return edits;
}

function extractSeriesParts(canon: string): { prefix: string; num: number } | null {
  const m = canon.match(/^([A-Z0-9]{4,}?)(\d{2,3})$/);
  if (!m) return null;
  return { prefix: m[1], num: Number(m[2]) };
}

export function detectSisterBatchAdvisories(
  queryCanonical: string,
  ledger: LedgerEntry[]
): SisterBatchAdvisory[] {
  const qParts = extractSeriesParts(queryCanonical);
  if (!qParts) return [];

  const clusters = new Map<string, LedgerEntry[]>();
  for (const entry of ledger) {
    if (entry.batchCanonical === queryCanonical) continue;
    const eParts = extractSeriesParts(entry.batchCanonical);
    if (!eParts || eParts.prefix !== qParts.prefix) continue;
    if (Math.abs(eParts.num - qParts.num) <= 30) {
      const key = entry.clusterKey || `${eParts.prefix}-SERIES`;
      const arr = clusters.get(key) ?? [];
      arr.push(entry);
      clusters.set(key, arr);
    }
  }

  const advisories: SisterBatchAdvisory[] = [];
  clusters.forEach((items, key) => {
    const nums = items.map((i) => extractSeriesParts(i.batchCanonical)?.num ?? 0).sort((a, b) => a - b);
    const minN = nums[0];
    const maxN = nums[nums.length - 1];
    const sample = items[0];
    advisories.push({
      clusterKey: key,
      product: sample.product,
      maker: sample.makerClean,
      seriesRange: `${qParts.prefix}${minN}–${maxN}`,
      listedCount: items.length,
      nearestBatch: sample.batchRaw,
      message: `Unlisted sister-batch advisory: ${queryCanonical} falls inside active failure series ${qParts.prefix}${minN}–${maxN} (${items.length} listed failures). Hold & inspect visually.`,
    });
  });

  return advisories;
}

export interface MatchQuery {
  batch: string;
  product?: string;
  expiry?: string;
  maker?: string;
  ocrConfidence?: number;
  qrMismatch?: boolean;
}

function scoreEntry(query: MatchQuery, entry: LedgerEntry): MatchCandidate {
  const qCanon = toBatchCanonical(query.batch);
  const qSkel = toBatchSkeleton(query.batch);
  const batchExact = Boolean(qCanon) && qCanon === entry.batchCanonical;
  const skeletonExact = !batchExact && Boolean(qSkel) && qSkel === entry.batchSkeleton;
  const confusableEdits = collectConfusableEdits(qCanon, entry.batchCanonical);

  const editDist = qCanon && entry.batchCanonical ? weightedDamerauLevenshtein(qCanon, entry.batchCanonical) : 99;
  const maxLen = Math.max(qCanon.length, entry.batchCanonical.length, 1);

  let batchScore = 0;
  if (batchExact) batchScore = 1.0;
  else if (skeletonExact) batchScore = 0.94;
  else if (qCanon) batchScore = Math.max(0, 1 - editDist / maxLen);

  // Match batch, product, and manufacturer together; redistribute missing optional weights dynamically
  let wBatch = 0.45;
  let wProd = 0.25;
  let wExp = 0.10;
  let wMaker = 0.20;

  const hasProduct = Boolean(query.product?.trim());
  const prodScore = hasProduct ? tokenJaccard(query.product!, entry.product) : 0;
  if (!hasProduct) {
    wBatch += wProd;
    wProd = 0;
  }

  const parsedQExp = query.expiry?.trim() ? parseMessyPdfDate(query.expiry) : null;
  const hasComparableExpiry = Boolean(parsedQExp?.normalizedISO && entry.expDateISO);
  let expScore = 0;
  const disagreements: string[] = [];

  if (hasComparableExpiry && parsedQExp?.normalizedISO && entry.expDateISO) {
    if (parsedQExp.normalizedISO === entry.expDateISO) {
      expScore = 1.0;
    } else {
      const [qy, qm] = parsedQExp.normalizedISO.split('-').map(Number);
      const [ly, lm] = entry.expDateISO.split('-').map(Number);
      const diffMonths = Math.abs((qy - ly) * 12 + (qm - lm));
      if (diffMonths <= 1) {
        expScore = 0.72;
        disagreements.push(`Expiry off by 1 month (${parsedQExp.normalizedISO} vs ${entry.expDateISO})`);
      } else {
        expScore = 0;
        disagreements.push(`Expiry mismatch (${parsedQExp.normalizedISO} vs ${entry.expDateISO})`);
      }
    }
  } else {
    wBatch += wExp;
    wExp = 0;
  }

  const makerMissingInLedger = entry.makerClean === 'Not Mentioned';
  const hasComparableMaker = Boolean(query.maker?.trim()) && !makerMissingInLedger;
  let makerScore = 0;
  if (hasComparableMaker) {
    makerScore = tokenJaccard(query.maker!, entry.makerClean);
    if (makerScore < 0.45) disagreements.push(`Manufacturer differs from "${entry.makerClean}"`);
  } else {
    wBatch += wMaker;
    wMaker = 0;
  }

  if (hasProduct && prodScore < 0.45) {
    disagreements.push(`Product text differs from "${entry.product}"`);
  }
  if (skeletonExact && confusableEdits.length > 0) {
    disagreements.push(`Confusable OCR read (${confusableEdits.map((e) => e.group).join(', ')})`);
  }

  const totalScore = Number(
    (batchScore * wBatch + prodScore * wProd + expScore * wExp + makerScore * wMaker).toFixed(3)
  );

  const ocrConf = query.ocrConfidence ?? 1.0;
  const expiryMatchesOrIgnored = !hasComparableExpiry || expScore === 1.0 || entry.anomalyFlags.some((f) => f.includes('INVERTED'));
  const productStrong = !hasProduct || prodScore >= 0.75;
  const makerStrong = !hasComparableMaker || makerScore >= 0.50;
  const bothProdAndMakerConflict =
    hasProduct && prodScore < 0.35 && (!hasComparableMaker || makerScore < 0.35);

  let verdict: VerdictType = 'NOT LISTED';
  let explanation = 'Batch, product, and manufacturer fall below NSQ-listed match thresholds.';

  if (
    batchExact &&
    productStrong &&
    makerStrong &&
    expiryMatchesOrIgnored &&
    ocrConf >= 0.78 &&
    !query.qrMismatch &&
    disagreements.length === 0
  ) {
    verdict = 'MATCH';
    explanation = `Confirmed batch (${entry.batchRaw}), product, and manufacturer agreement with NSQ-listed entry ${entry.product}. Failed lab test: ${entry.failedTest}.`;
  } else if (
    !bothProdAndMakerConflict &&
    (batchExact ||
      skeletonExact ||
      (editDist <= 1.5 && Math.min(qCanon.length, entry.batchCanonical.length) >= 5 && (!hasProduct || prodScore >= 0.50)) ||
      (totalScore >= 0.72 && batchScore >= 0.75))
  ) {
    verdict = 'NEAR MATCH';
    if (skeletonExact) {
      explanation = `Confusable character match against NSQ-listed batch ${entry.batchRaw} (${confusableEdits.map((e) => e.group).join(', ') || 'skeleton match'}). Never give an all-clear — verify visually.`;
    } else if (ocrConf < 0.78) {
      explanation = `Low OCR confidence (${Math.round(ocrConf * 100)}%) near NSQ-listed batch ${entry.batchRaw}. Hold and inspect strip directly.`;
    } else if (query.qrMismatch) {
      explanation = `QR-vs-Printed mismatch flagged near NSQ-listed batch ${entry.batchRaw}. Potential tampering or counterfeit label.`;
    } else {
      explanation = `Close batch resemblance to NSQ-listed ${entry.batchRaw} (${disagreements.join('; ') || 'partial field match'}). Inspect before dispensing.`;
    }
  }

  return {
    entry,
    verdict,
    totalScore,
    fieldScores: {
      batch: Number(batchScore.toFixed(2)),
      product: Number(prodScore.toFixed(2)),
      expiry: Number(expScore.toFixed(2)),
      maker: Number(makerScore.toFixed(2)),
    },
    confusableEdits,
    disagreements,
    explanation,
  };
}

export function matchAgainstLedger(
  query: MatchQuery,
  ledger: LedgerEntry[],
  coverage: CoverageInfo,
  externalForensicFlags: ForensicFlag[] = []
): MatchResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const qCanon = toBatchCanonical(query.batch);
  const qSkel = toBatchSkeleton(query.batch);
  const parsedExp = query.expiry?.trim() ? parseMessyPdfDate(query.expiry) : null;

  const scored = ledger
    .map((entry) => scoreEntry(query, entry))
    .sort((a, b) => {
      const rank: Record<VerdictType, number> = { MATCH: 3, 'NEAR MATCH': 2, 'NOT LISTED': 1 };
      if (rank[b.verdict] !== rank[a.verdict]) return rank[b.verdict] - rank[a.verdict];
      return b.totalScore - a.totalScore;
    });

  const top = scored[0] ?? null;
  const verdict: VerdictType = top ? top.verdict : 'NOT LISTED';
  const sisterBatchAdvisories = verdict === 'MATCH' ? [] : detectSisterBatchAdvisories(qCanon, ledger);

  const forensicFlags = [...externalForensicFlags];
  if (query.qrMismatch && !forensicFlags.some((f) => f.code === 'QR_VS_PRINTED_MISMATCH')) {
    forensicFlags.push({
      code: 'QR_VS_PRINTED_MISMATCH',
      severity: 'critical',
      message: 'QR batch disagrees with printed strip text — suspect repackaging or counterfeit label.',
    });
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    verdict,
    topCandidate: verdict === 'NOT LISTED' ? null : top,
    alternatives: scored.filter((c) => c !== top && c.totalScore >= 0.50).slice(0, 3),
    sisterBatchAdvisories,
    forensicFlags,
    queryCanonical: qCanon,
    querySkeleton: qSkel,
    queryExpiryISO: parsedExp?.normalizedISO ?? null,
    latencyMs: Math.max(1, Math.round((t1 - t0) * 10) / 10),
    coverageSnapshot: coverage,
    safetyPromise:
      verdict === 'NOT LISTED'
        ? `NOT NSQ-LISTED never means safe. ${coverage.silentStates.length} of ${coverage.totalStatesUTs} states & UTs reported no data in this ledger cycle (age: ${coverage.alertAgeDays} days). Inspect manufacturer licence and intact foil seal.`
        : verdict === 'NEAR MATCH'
          ? 'One field differs or OCR confidence is uncertain near an NSQ-listed entry. Hold dispensing and confirm visually against the printed strip.'
          : 'Confirmed NSQ-listed alert match. Pull pack from shelf immediately, log to Quarantine, and notify Drug Control.',
  };
}
