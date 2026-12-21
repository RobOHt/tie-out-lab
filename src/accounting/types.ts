/**
 * All monetary figures are strictly integer cents (safe integers) to eliminate
 * IEEE-754 floating-point drift across high-volume matching and double-entry JEs.
 */
export type Cents = number;

export type CurrencyCode = "USD" | "CAD";

export type EntityId = "us-corp" | "ca-inc";

export type DifferenceOutcome =
  | "valid_timing"
  | "book_entry_required"
  | "error_correction"
  | "unresolved_exception";

export type PaymentMethod = "wire" | "ach" | "check" | "card_payout" | "fee" | "interest" | "nsf";

export type BankPaymentStatus = "cleared" | "in_transit" | "outstanding" | "stopped_at_bank" | "returned" | "unidentified";

export interface EntityInfo {
  id: EntityId;
  name: string;
  functionalCurrency: CurrencyCode;
  erpSubsidiary: string;
}

export interface BankTransaction {
  id: string;
  entityId: EntityId;
  accountId: string;
  date: string; // ISO YYYY-MM-DD
  description: string;
  reference: string;
  rawCurrency: string; // May include messy trailing whitespace like "USD "
  amountCents: Cents; // Positive = deposit/credit to bank; Negative = withdrawal/debit
  method: PaymentMethod;
  status: BankPaymentStatus;
  sourceSystem: "JPMorgan" | "SVB" | "Stripe" | "RBC";
  counterparty?: string;
}

export interface GlTransaction {
  id: string;
  entityId: EntityId;
  accountCode: string;
  accountName: string;
  postingDate: string;
  period: string; // YYYY-MM
  memo: string;
  reference: string;
  rawCurrency: string;
  amountCents: Cents; // Signed cash-side effect (positive = cash debit, negative = cash credit)
  erpDocId: string;
  erpStatus: "posted" | "draft_unposted" | "voided";
  method: PaymentMethod;
  ageDays: number;
  rolledPeriods: number;
  owner?: string;
  evidenceRef?: string;
}

export interface JournalEntryLine {
  accountCode: string;
  accountName: string;
  debitCents: Cents;
  creditCents: Cents;
  memo: string;
  entityId: EntityId;
}

export interface JournalEntry {
  id: string;
  title: string;
  period: string;
  entityId: EntityId;
  currency: CurrencyCode;
  lines: JournalEntryLine[];
  preparer: string; // e.g., "Max (Agent)"
  approver: string | null; // Must be distinct human for SoD
  status: "proposed" | "approved_and_posted" | "rejected";
  sourceFindingId: string;
  sourceEvidence: string;
  workpaperDeductedBeforePost?: boolean;
  postedAt?: string;
  idempotencyKey: string;
}

export interface ReconcilingItem {
  id: string;
  side: "bank" | "book";
  label: string;
  amountCents: Cents; // Signed contribution to bridge
  outcome: DifferenceOutcome;
  method: PaymentMethod;
  ageDays: number;
  rolledPeriods: number;
  owner: string | null;
  evidence: string | null;
  bankStatus?: BankPaymentStatus;
  linkedGlId?: string;
  linkedBankId?: string;
  requiresJe: boolean;
  jeId?: string;
  isManualPlug?: boolean;
  notes: string;
}

export type ControlCode =
  | "CTRL-01-UNPOSTED-WORKPAPER-JE"
  | "CTRL-02-STOPPED-PAYMENT-STILL-OPEN"
  | "CTRL-03-AGED-OR-UNOWNED-TIMING"
  | "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED"
  | "CTRL-05-SOD-MAKER-CHECKER"
  | "CTRL-06-POST-CERT-GL-DRIFT"
  | "CTRL-07-DOUBLE-ENTRY-IMBALANCE"
  | "CTRL-08-CLOSED-PERIOD-WRITE";

export interface ControlFinding {
  code: ControlCode;
  severity: "blocker" | "warning";
  title: string;
  detail: string;
  impactCents: Cents;
  affectedItemIds: string[];
  recommendedJeId?: string;
  resolved: boolean;
}

export interface ReconciliationBridge {
  bankEndingCents: Cents;
  bankAdjustmentsCents: Cents;
  adjustedBankCents: Cents;
  glPostedEndingCents: Cents;
  bookAdjustmentsCents: Cents;
  adjustedBookCents: Cents;
  workpaperReportedBookCents: Cents;
  rawVarianceCents: Cents;
  workpaperVarianceCents: Cents;
  trueAdjustedVarianceCents: Cents;
}

export interface CertificationState {
  certified: boolean;
  revoked: boolean;
  revocationReason?: string;
  certifiedBy?: string;
  certifiedAt?: string;
  snapshotHash?: string;
  certifiedGlCents?: Cents;
  periodLocked: boolean;
}

export interface MaterialityPolicy {
  dollarThresholdCents: Cents; // e.g., $5,000.00 = 500000
  percentThresholdBps: number; // e.g., 1.00% = 100 bps
  roundingToleranceCents: Cents; // e.g., $0.02 = 2
  achMaxAgeDays: number; // e.g., 5
  checkMaxAgeDays: number; // e.g., 90
  maxRolledPeriodsWithoutEscalation: number; // e.g., 2
}

export interface ReconciliationEvaluation {
  bridge: ReconciliationBridge;
  findings: ControlFinding[];
  blockersCount: number;
  warningsCount: number;
  isFalseTie: boolean;
  canCertify: boolean;
  snapshotHash: string;
}

export interface NormalizationAuditEntry {
  recordId: string;
  source: "bank" | "gl";
  field: string;
  before: string;
  after: string;
  reason: string;
}

export type MatchCardinality = "1:1" | "1:N" | "M:1" | "M:N";

export interface MatchGroup {
  id: string;
  cardinality: MatchCardinality;
  ruleName: string;
  entityId: EntityId;
  bankIds: string[];
  glIds: string[];
  bankTotalCents: Cents;
  glTotalCents: Cents;
  feeCents: Cents;
  fxVarianceCents: Cents;
  roundingCents: Cents;
  netResidualCents: Cents;
  confidence: number; // 1.0 for deterministic
  deterministic: boolean;
  explanation: string;
}

export interface MatchingResult {
  normalizations: NormalizationAuditEntry[];
  matches: MatchGroup[];
  unmatchedBankIds: string[];
  unmatchedGlIds: string[];
  totalRecords: number;
  matchedRecords: number;
  matchRatePct: number;
}

export interface CloseScenario {
  id: "apr-false-tie" | "multi-entity-clearing" | "mar-clean-close";
  name: string;
  shortLabel: string;
  period: string;
  periodLabel: string;
  asOfDate: string;
  accountName: string;
  subtitle: string;
  sourceReference: string;
  entities: EntityInfo[];
  policy: MaterialityPolicy;
  bankEndingCents: Cents;
  glOpeningEndingCents: Cents;
  bankTransactions: BankTransaction[];
  glTransactions: GlTransaction[];
  reconcilingItems: ReconcilingItem[];
  proposedJournalEntries: JournalEntry[];
  fxRatesToUsdBps?: Record<string, number>; // e.g. CAD -> USD scaled by 10000 (7300 = 0.7300)
}
