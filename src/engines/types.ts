export type VerdictType = 'MATCH' | 'NEAR MATCH' | 'NOT LISTED';

export type AppScreen = 'scan' | 'stock' | 'recalls' | 'proof' | 'history';

export type RoleMode = 'Counter' | 'Caregiver';

export type AlertType = 'NSQ' | 'SPURIOUS';

export type H2Tier = 'Table 1 (Top 300)' | 'Table 2 (2027–28)' | 'Uncoded';

export type DrugCategory =
  | 'pediatric'
  | 'saline_iv'
  | 'vaccine'
  | 'oncology'
  | 'antimicrobial'
  | 'general';

export interface LedgerEntry {
  id: string;
  alertType: AlertType;
  product: string;
  genericName: string;
  batchRaw: string;
  batchCanonical: string;
  batchSkeleton: string;
  mfgDateRaw: string;
  mfgDateISO: string | null;
  expDateRaw: string;
  expDateISO: string | null;
  makerRaw: string;
  makerClean: string;
  state: string;
  reportingLab: string;
  failedTest: string;
  category: DrugCategory;
  h2Tier: H2Tier;
  gtin?: string;
  sourceMonth: string;
  anomalyFlags: string[];
  clusterKey?: string;
}

export interface CoverageInfo {
  totalStatesUTs: number;
  reportingStates: string[];
  silentStates: string[];
  centralLabCount: number;
  stateLabCount: number;
  alertAgeDays: number;
}

export interface DeltaManifest {
  bundleId: string;
  month: string;
  issuedAt: string;
  previousHash: string;
  entriesHash: string;
  signature: string;
  publicKeyB64: string;
  verified: boolean;
  coverage: CoverageInfo;
}

export interface ConfusableEdit {
  position: number;
  scanned: string;
  ledger: string;
  group: string;
}

export interface SisterBatchAdvisory {
  clusterKey: string;
  product: string;
  maker: string;
  seriesRange: string;
  listedCount: number;
  nearestBatch: string;
  message: string;
}

export interface ForensicFlag {
  code: string;
  severity: 'critical' | 'warning';
  message: string;
}

export interface MatchCandidate {
  entry: LedgerEntry;
  verdict: VerdictType;
  totalScore: number;
  fieldScores: {
    batch: number;
    product: number;
    expiry: number;
    maker: number;
  };
  confusableEdits: ConfusableEdit[];
  disagreements: string[];
  explanation: string;
}

export interface MatchResult {
  verdict: VerdictType;
  topCandidate: MatchCandidate | null;
  alternatives: MatchCandidate[];
  sisterBatchAdvisories: SisterBatchAdvisory[];
  forensicFlags: ForensicFlag[];
  queryCanonical: string;
  querySkeleton: string;
  queryExpiryISO: string | null;
  latencyMs: number;
  coverageSnapshot: CoverageInfo;
  safetyPromise: string;
}

export interface StockItem {
  id: string;
  product: string;
  batchRaw: string;
  batchCanonical: string;
  qty: number;
  mrp: number;
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  invoiceDate: string;
  expDateISO: string;
  category: DrugCategory;
  addedAt: string;
}

export interface QuarantineRecord {
  id: string;
  timestamp: string;
  batchRaw: string;
  product: string;
  verdict: VerdictType | 'SISTER ADVISORY' | 'FORENSIC HOLD';
  failedTest: string;
  qtyHeld: number;
  source: 'scan' | 'sweep' | 'stock';
  status: 'set_aside' | 'reported' | 'returned';
  inspectorRef: string;
  notes: string;
}

export interface CaregiverTip {
  id: string;
  timestamp: string;
  batchRaw: string;
  product: string;
  district: string;
  observation: string;
  severity: 'pediatric_urgent' | 'standard';
  syncStatus: 'queued_offline' | 'synced';
}

export interface DriftRow {
  id: string;
  rawLine: string;
  alertType: AlertType;
  product: string;
  batchRaw: string;
  mfgRaw: string;
  expRaw: string;
  makerRaw: string;
  state: string;
  failedTest: string;
  detectedIssues: string[];
  status: 'pending' | 'approved' | 'rejected';
}

export interface GS1Segment {
  ai: string;
  label: string;
  rawValue: string;
  formattedValue: string;
  valid: boolean;
  note?: string;
}

export interface GS1ParseResult {
  rawInput: string;
  format: 'GS1-Bracketed' | 'GS1-FNC1' | 'Schedule-H2-KV' | 'GS1-Digital-Link' | 'Schedule-H2-JSON' | 'Unrecognized';
  segments: GS1Segment[];
  gtin: string | null;
  gtinValid: boolean | null;
  batch: string | null;
  expiryISO: string | null;
  serial: string | null;
  forensicFlags: ForensicFlag[];
  errors: string[];
}

export interface DateParseResult {
  raw: string;
  normalizedISO: string | null;
  format: string;
  valid: boolean;
  warning: string | null;
}

export interface SyntheticPackItem {
  id: string;
  filename: string;
  imageUrl: string;
  title: string;
  product: string;
  batchLabel: string;
  ocrSimulated: string;
  mfg: string;
  exp: string;
  faults: string[];
  expectedVerdict: VerdictType;
  ocrConfidence: number;
  notes: string;
}
