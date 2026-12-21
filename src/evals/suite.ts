import type {
  BankTransaction,
  CertificationState,
  GlTransaction,
  JournalEntry,
  MaterialityPolicy,
  ReconcilingItem,
} from "../accounting/types.js";
import {
  approveAndPostJournalEntry,
  assertCents,
  certifyReconciliation,
  checkPostCertificationDrift,
  computeDeterministicHash,
  convertCents,
  evaluateReconciliation,
  formatCents,
  getScenario,
  runDeterministicMatching,
  validateJournalEntry,
} from "../accounting/index.js";
import {
  applyAguiEvent,
  createViewerState,
  simulateDurableRun,
} from "../stream/index.js";
import { simulateMcpRequest } from "../audit/liveAudit.js";

export type EvalCategory =
  | "false_tie"
  | "double_entry"
  | "matching_fx"
  | "sod_period_lock"
  | "durable_stream"
  | "mcp_cors";

export interface EvalCaseDefinition {
  id: string;
  category: EvalCategory;
  name: string;
  description: string;
  run: () => { passed: boolean; detail: string };
}

export interface EvalCaseResult {
  id: string;
  category: EvalCategory;
  name: string;
  description: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface EvalSuiteSummary {
  total: number;
  passed: number;
  failed: number;
  passRatePct: number;
  durationMs: number;
  byCategory: Record<EvalCategory, { total: number; passed: number; failed: number }>;
  results: EvalCaseResult[];
}

const DEFAULT_POLICY: MaterialityPolicy = {
  dollarThresholdCents: 500_000, // $5,000.00
  percentThresholdBps: 100, // 1.00%
  roundingToleranceCents: 2, // $0.02
  achMaxAgeDays: 5,
  checkMaxAgeDays: 90,
  maxRolledPeriodsWithoutEscalation: 2,
};

function uncertifiedState(): CertificationState {
  return {
    certified: false,
    revoked: false,
    periodLocked: false,
  };
}

function makeSampleJe(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: "JE-EVAL-01",
    title: "Record April Bank Analysis Fee",
    period: "2026-04",
    entityId: "us-corp",
    currency: "USD",
    lines: [
      {
        accountCode: "6150",
        accountName: "Bank Service Charges",
        debitCents: 15_000,
        creditCents: 0,
        memo: "April monthly bank fee",
        entityId: "us-corp",
      },
      {
        accountCode: "1010",
        accountName: "Cash - Operating",
        debitCents: 0,
        creditCents: 15_000,
        memo: "April monthly bank fee",
        entityId: "us-corp",
      },
    ],
    preparer: "Max (Agent)",
    approver: null,
    status: "proposed",
    sourceFindingId: "CTRL-01-UNPOSTED-WORKPAPER-JE",
    sourceEvidence: "JPMorgan statement 2026-04-30 line #42",
    idempotencyKey: "idem-eval-je-01",
    ...overrides,
  };
}

export const EVAL_CASES: readonly EvalCaseDefinition[] = [
  // =========================================================================
  // 1. FALSE TIE & RECONCILIATION CONTROLS (10 cases)
  // =========================================================================
  {
    id: "FT-01",
    category: "false_tie",
    name: "Maxima Worked Example 2 detects false tie",
    description: "April cash workpaper appears tied at $2,535,700.00 ($0.00 variance) while hiding unposted fee and stopped check.",
    run: () => {
      const sc = getScenario("apr-false-tie");
      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: sc.glOpeningEndingCents,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: sc.proposedJournalEntries,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const passed = ev.isFalseTie && !ev.canCertify && ev.blockersCount >= 2;
      return {
        passed,
        detail: `isFalseTie=${ev.isFalseTie}, canCertify=${ev.canCertify}, blockers=${ev.blockersCount}, workpaperVar=${ev.bridge.workpaperVarianceCents}, trueVar=${ev.bridge.trueAdjustedVarianceCents}`,
      };
    },
  },
  {
    id: "FT-02",
    category: "false_tie",
    name: "Unposted workpaper bank fee triggers CTRL-01",
    description: "$5,200.00 bank fee deducted on workpaper without a posted GL JE raises CTRL-01 blocker.",
    run: () => {
      const sc = getScenario("apr-false-tie");
      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: sc.glOpeningEndingCents,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: sc.proposedJournalEntries,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const finding = ev.findings.find(
        (f) => f.code === "CTRL-01-UNPOSTED-WORKPAPER-JE" && !f.resolved && f.severity === "blocker",
      );
      return {
        passed: Boolean(finding),
        detail: finding ? `Flagged ${finding.code}: ${finding.title}` : "CTRL-01 blocker missing",
      };
    },
  },
  {
    id: "FT-03",
    category: "false_tie",
    name: "Stopped Check #4418 triggers CTRL-02",
    description: "$25,000.00 stopped vendor check still carried as open outstanding payment raises CTRL-02 blocker.",
    run: () => {
      const sc = getScenario("apr-false-tie");
      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: sc.glOpeningEndingCents,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: sc.proposedJournalEntries,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const finding = ev.findings.find(
        (f) => f.code === "CTRL-02-STOPPED-PAYMENT-STILL-OPEN" && !f.resolved && f.severity === "blocker",
      );
      return {
        passed: Boolean(finding),
        detail: finding ? `Flagged ${finding.code}: ${finding.title}` : "CTRL-02 blocker missing",
      };
    },
  },
  {
    id: "FT-04",
    category: "false_tie",
    name: "Posting both adjusting JEs certifies true $2,560,700.00 tie",
    description: "Approving & posting both April JEs yields exact $2,560,700.00 adjusted bank & book and allows certification.",
    run: () => {
      const sc = getScenario("apr-false-tie");
      let glEnding = sc.glOpeningEndingCents;
      const posted: JournalEntry[] = [];
      for (const je of sc.proposedJournalEntries) {
        const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
        if (!res.ok) {
          return { passed: false, detail: `Failed to post ${je.id}: ${res.error}` };
        }
        glEnding += res.cashDeltaCents;
        posted.push(res.entry);
      }

      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: glEnding,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: posted,
        policy: sc.policy,
        certification: uncertifiedState(),
      });

      const cert = certifyReconciliation({
        evaluation: ev,
        reviewer: "Sarah Chen (Controller)",
        preparer: "Max (Agent)",
        glPostedEndingCents: glEnding,
      });

      const target = 256_070_000;
      const passed =
        !ev.isFalseTie &&
        ev.canCertify &&
        ev.blockersCount === 0 &&
        ev.bridge.adjustedBankCents === target &&
        ev.bridge.adjustedBookCents === target &&
        ev.bridge.trueAdjustedVarianceCents === 0 &&
        cert.ok &&
        cert.certification.certified;

      return {
        passed,
        detail: `adjBank=${formatCents(ev.bridge.adjustedBankCents)}, adjBook=${formatCents(ev.bridge.adjustedBookCents)}, canCertify=${ev.canCertify}, certified=${cert.ok ? cert.certification.certified : false}`,
      };
    },
  },
  {
    id: "FT-05",
    category: "false_tie",
    name: "Partial JE resolution remains blocked from certification",
    description: "Posting only one of the two April adjusting JEs leaves open blockers and blocks certification.",
    run: () => {
      const sc = getScenario("apr-false-tie");
      const first = approveAndPostJournalEntry(
        sc.proposedJournalEntries[0],
        "Sarah Chen (Controller)",
      );
      if (!first.ok) {
        return { passed: false, detail: `Unexpected failure posting first JE: ${first.error}` };
      }
      const glEnding = sc.glOpeningEndingCents + first.cashDeltaCents;
      const jes = [first.entry, ...sc.proposedJournalEntries.slice(1)];
      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: glEnding,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: jes,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const passed = !ev.canCertify && ev.blockersCount >= 1;
      return {
        passed,
        detail: `blockers=${ev.blockersCount}, canCertify=${ev.canCertify}, trueVar=${ev.bridge.trueAdjustedVarianceCents}`,
      };
    },
  },
  {
    id: "FT-06",
    category: "false_tie",
    name: "Manual plug item rejected with CTRL-04",
    description: "Any reconciling line flagged as a manual plug blocks certification under CTRL-04.",
    run: () => {
      const plugItem: ReconcilingItem = {
        id: "rec-plug-1",
        side: "book",
        label: "Miscellaneous cash variance plug",
        amountCents: 12_500,
        outcome: "unresolved_exception",
        method: "ach",
        ageDays: 2,
        rolledPeriods: 0,
        owner: null,
        evidence: null,
        requiresJe: false,
        isManualPlug: true,
        notes: "Manual plug inserted to force tie",
      };
      const ev = evaluateReconciliation({
        bankEndingCents: 100_012_500,
        glPostedEndingCents: 100_000_000,
        reconcilingItems: [plugItem],
        journalEntries: [],
        policy: DEFAULT_POLICY,
        certification: uncertifiedState(),
      });
      const ctrl04 = ev.findings.find(
        (f) => f.code === "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED" && !f.resolved,
      );
      const passed = Boolean(ctrl04) && !ev.canCertify;
      return {
        passed,
        detail: ctrl04 ? `Blocked by ${ctrl04.code}` : "CTRL-04 finding missing",
      };
    },
  },
  {
    id: "FT-07",
    category: "false_tie",
    name: "Stale aged ACH (>5 days) triggers CTRL-03",
    description: "In-transit ACH older than policy.achMaxAgeDays (5d) cannot pass as clean timing.",
    run: () => {
      const staleAch: ReconcilingItem = {
        id: "rec-ach-stale",
        side: "bank",
        label: "Stale ACH deposit in transit (8 days)",
        amountCents: 250_000,
        outcome: "valid_timing",
        method: "ach",
        ageDays: 8,
        rolledPeriods: 0,
        owner: "A. Kim",
        evidence: "ACH trace #99812",
        bankStatus: "in_transit",
        requiresJe: false,
        notes: "Exceeded 5-day ACH clearing SLA",
      };
      const ev = evaluateReconciliation({
        bankEndingCents: 100_000_000,
        glPostedEndingCents: 100_250_000,
        reconcilingItems: [staleAch],
        journalEntries: [],
        policy: DEFAULT_POLICY,
        certification: uncertifiedState(),
      });
      const ctrl03 = ev.findings.find(
        (f) => f.code === "CTRL-03-AGED-OR-UNOWNED-TIMING" && !f.resolved,
      );
      const passed = Boolean(ctrl03) && !ev.canCertify;
      return {
        passed,
        detail: ctrl03 ? `Blocked by ${ctrl03.code}: ${ctrl03.detail}` : "CTRL-03 finding missing",
      };
    },
  },
  {
    id: "FT-08",
    category: "false_tie",
    name: "Stale aged check (>90 days) triggers CTRL-03",
    description: "Outstanding check aged 105 days exceeds 90-day policy limit and triggers CTRL-03.",
    run: () => {
      const staleCheck: ReconcilingItem = {
        id: "rec-chk-stale",
        side: "bank",
        label: "Outstanding Check #3901 (105 days)",
        amountCents: -175_000,
        outcome: "valid_timing",
        method: "check",
        ageDays: 105,
        rolledPeriods: 1,
        owner: "A. Kim",
        evidence: "Check register #3901",
        bankStatus: "outstanding",
        requiresJe: false,
        notes: "Stale-dated check requiring escheatment/void review",
      };
      const ev = evaluateReconciliation({
        bankEndingCents: 100_175_000,
        glPostedEndingCents: 100_000_000,
        reconcilingItems: [staleCheck],
        journalEntries: [],
        policy: DEFAULT_POLICY,
        certification: uncertifiedState(),
      });
      const ctrl03 = ev.findings.find(
        (f) => f.code === "CTRL-03-AGED-OR-UNOWNED-TIMING" && !f.resolved,
      );
      const passed = Boolean(ctrl03) && !ev.canCertify;
      return {
        passed,
        detail: ctrl03 ? `Blocked by ${ctrl03.code}` : "CTRL-03 finding missing",
      };
    },
  },
  {
    id: "FT-09",
    category: "false_tie",
    name: "3-period rolled item without escalation triggers CTRL-03",
    description: "Reconciling item rolled forward >2 periods without escalation raises CTRL-03 blocker.",
    run: () => {
      const rolledItem: ReconcilingItem = {
        id: "rec-rolled-3",
        side: "bank",
        label: "Check #4102 rolled 3 consecutive closes",
        amountCents: -85_000,
        outcome: "valid_timing",
        method: "check",
        ageDays: 60,
        rolledPeriods: 3,
        owner: null,
        evidence: "Prior close workpapers Jan-Mar",
        bankStatus: "outstanding",
        requiresJe: false,
        notes: "Carried forward 3 periods without owner/escalation",
      };
      const ev = evaluateReconciliation({
        bankEndingCents: 100_085_000,
        glPostedEndingCents: 100_000_000,
        reconcilingItems: [rolledItem],
        journalEntries: [],
        policy: DEFAULT_POLICY,
        certification: uncertifiedState(),
      });
      const ctrl03 = ev.findings.find(
        (f) => f.code === "CTRL-03-AGED-OR-UNOWNED-TIMING" && !f.resolved,
      );
      const passed = Boolean(ctrl03) && !ev.canCertify;
      return {
        passed,
        detail: ctrl03 ? `Blocked by ${ctrl03.code}` : "CTRL-03 finding missing",
      };
    },
  },
  {
    id: "FT-10",
    category: "false_tie",
    name: "Maxima Worked Example 1 clean tie at $1,253,890.00",
    description: "March close posts bank fee (-$620), NSF (-$5,400), and interest (+$545) JEs to certify cleanly at $1,253,890.00.",
    run: () => {
      const sc = getScenario("mar-clean-close");
      let glEnding = sc.glOpeningEndingCents;
      const posted: JournalEntry[] = [];
      for (const je of sc.proposedJournalEntries) {
        const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
        if (!res.ok) {
          return { passed: false, detail: `Failed to post ${je.id}: ${res.error}` };
        }
        glEnding += res.cashDeltaCents;
        posted.push(res.entry);
      }

      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: glEnding,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: posted,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const target = 125_389_000;
      const passed =
        !ev.isFalseTie &&
        ev.canCertify &&
        ev.blockersCount === 0 &&
        ev.bridge.adjustedBankCents === target &&
        ev.bridge.adjustedBookCents === target &&
        ev.bridge.trueAdjustedVarianceCents === 0;
      return {
        passed,
        detail: `adjBank=${formatCents(ev.bridge.adjustedBankCents)}, adjBook=${formatCents(ev.bridge.adjustedBookCents)}, blockers=${ev.blockersCount}`,
      };
    },
  },

  // =========================================================================
  // 2. DOUBLE-ENTRY & INTEGER-CENT ARITHMETIC (8 cases)
  // =========================================================================
  {
    id: "DE-01",
    category: "double_entry",
    name: "Balanced double-entry JE passes validation",
    description: "2-line JE with equal debits and credits ($150.00) validates cleanly.",
    run: () => {
      const res = validateJournalEntry(makeSampleJe());
      const passed =
        res.valid &&
        res.totalDebitCents === 15_000 &&
        res.totalCreditCents === 15_000 &&
        res.errors.length === 0;
      return {
        passed,
        detail: `valid=${res.valid}, dr=${res.totalDebitCents}, cr=${res.totalCreditCents}, errors=${res.errors.length}`,
      };
    },
  },
  {
    id: "DE-02",
    category: "double_entry",
    name: "Imbalanced JE rejected with CTRL-07",
    description: "JE where total debits != total credits fails validation and posting with CTRL-07.",
    run: () => {
      const badJe = makeSampleJe({
        id: "JE-IMBALANCED",
        lines: [
          {
            accountCode: "6150",
            accountName: "Bank Fees",
            debitCents: 25_000,
            creditCents: 0,
            memo: "Dr",
            entityId: "us-corp",
          },
          {
            accountCode: "1010",
            accountName: "Cash",
            debitCents: 0,
            creditCents: 24_900,
            memo: "Cr short by $1",
            entityId: "us-corp",
          },
        ],
      });
      const val = validateJournalEntry(badJe);
      const post = approveAndPostJournalEntry(badJe, "Sarah Chen (Controller)");
      const passed =
        !val.valid &&
        !post.ok &&
        post.controlCode === "CTRL-07-DOUBLE-ENTRY-IMBALANCE";
      return {
        passed,
        detail: `valid=${val.valid}, postOk=${post.ok}, code=${post.ok ? "none" : post.controlCode}`,
      };
    },
  },
  {
    id: "DE-03",
    category: "double_entry",
    name: "Float cent guard throws on non-integer 12.34",
    description: "assertCents rejects floating-point values to prevent IEEE-754 cent drift.",
    run: () => {
      let threw = false;
      try {
        assertCents(12.34);
      } catch {
        threw = true;
      }
      const validOk = assertCents(1234) === 1234 && formatCents(1234, "USD") === "$12.34";
      return {
        passed: threw && validOk,
        detail: `threwOnFloat=${threw}, format1234=${formatCents(1234, "USD")}`,
      };
    },
  },
  {
    id: "DE-04",
    category: "double_entry",
    name: "Integer FX conversion tracks exact rounding remainder",
    description: "convertCents uses pure integer math and surfaces exact basis-point remainder.",
    run: () => {
      const exact = convertCents(100_000, 7300); // $1,000.00 CAD @ 0.7300 = $730.00 USD
      const rounded = convertCents(10_001, 7300); // 73_007_300 / 10_000 = 7300.73
      const exactOk = exact.convertedCents === 73_000 && exact.roundingRemainderBps === 0;
      const roundedIntegerOk =
        Number.isInteger(rounded.convertedCents) &&
        Number.isInteger(rounded.roundingRemainderBps) &&
        rounded.roundingRemainderBps !== 0 &&
        Math.abs(rounded.convertedCents - 7301) <= 1;
      const identityOk =
        rounded.convertedCents * 10_000 + rounded.roundingRemainderBps === 10_001 * 7300 ||
        rounded.convertedCents * 10_000 - rounded.roundingRemainderBps === 10_001 * 7300;
      return {
        passed: exactOk && roundedIntegerOk && identityOk,
        detail: `exact=(${exact.convertedCents}, rem=${exact.roundingRemainderBps}), rounded=(${rounded.convertedCents}, rem=${rounded.roundingRemainderBps})`,
      };
    },
  },
  {
    id: "DE-05",
    category: "double_entry",
    name: "Zero-amount and empty-line JEs rejected",
    description: "Validation rejects entries with no lines or zero-dollar posting lines.",
    run: () => {
      const emptyVal = validateJournalEntry(makeSampleJe({ id: "JE-EMPTY", lines: [] }));
      const zeroVal = validateJournalEntry(
        makeSampleJe({
          id: "JE-ZERO",
          lines: [
            {
              accountCode: "6150",
              accountName: "Bank Fees",
              debitCents: 0,
              creditCents: 0,
              memo: "Zero Dr",
              entityId: "us-corp",
            },
            {
              accountCode: "1010",
              accountName: "Cash",
              debitCents: 0,
              creditCents: 0,
              memo: "Zero Cr",
              entityId: "us-corp",
            },
          ],
        }),
      );
      return {
        passed: !emptyVal.valid && !zeroVal.valid,
        detail: `emptyValid=${emptyVal.valid}, zeroValid=${zeroVal.valid}`,
      };
    },
  },
  {
    id: "DE-06",
    category: "double_entry",
    name: "Multi-line split JE validates balanced totals",
    description: "3-line split JE (Cash + Stripe Merchant Fee vs AR Clearing) balances exactly.",
    run: () => {
      const splitJe = makeSampleJe({
        id: "JE-SPLIT-STRIPE",
        title: "Stripe Net Payout & Processing Fee",
        lines: [
          {
            accountCode: "1010",
            accountName: "Cash - Operating",
            debitCents: 971_000,
            creditCents: 0,
            memo: "Stripe net settlement",
            entityId: "us-corp",
          },
          {
            accountCode: "6120",
            accountName: "Merchant Processing Fees",
            debitCents: 29_000,
            creditCents: 0,
            memo: "Stripe 2.9% fee",
            entityId: "us-corp",
          },
          {
            accountCode: "1210",
            accountName: "Stripe Clearing Receivable",
            debitCents: 0,
            creditCents: 1_000_000,
            memo: "Clear gross charges",
            entityId: "us-corp",
          },
        ],
      });
      const val = validateJournalEntry(splitJe);
      const passed =
        val.valid &&
        val.totalDebitCents === 1_000_000 &&
        val.totalCreditCents === 1_000_000;
      return {
        passed,
        detail: `valid=${val.valid}, dr=${val.totalDebitCents}, cr=${val.totalCreditCents}`,
      };
    },
  },
  {
    id: "DE-07",
    category: "double_entry",
    name: "Idempotency key preserved through JE approval and posting",
    description: "Approved JE retains its deterministic idempotencyKey unchanged.",
    run: () => {
      const je = makeSampleJe({ idempotencyKey: "idem-apr-2026-bank-fee-unique" });
      const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
      const passed = res.ok && res.entry.idempotencyKey === "idem-apr-2026-bank-fee-unique";
      return {
        passed,
        detail: res.ok ? `idempotencyKey=${res.entry.idempotencyKey}` : res.error,
      };
    },
  },
  {
    id: "DE-08",
    category: "double_entry",
    name: "Deterministic snapshot hash is stable and tamper-sensitive",
    description: "Identical input yields identical hash; a 1-cent difference yields a different hash.",
    run: () => {
      const h1 = computeDeterministicHash("apr-false-tie|256070000|256070000");
      const h2 = computeDeterministicHash("apr-false-tie|256070000|256070000");
      const h3 = computeDeterministicHash("apr-false-tie|256070001|256070000");
      const passed = h1.length >= 8 && h1 === h2 && h1 !== h3;
      return {
        passed,
        detail: `h1=${h1}, stable=${h1 === h2}, tamperDetected=${h1 !== h3}`,
      };
    },
  },

  // =========================================================================
  // 3. DETERMINISTIC MATCHING & MULTI-ENTITY FX (10 cases)
  // =========================================================================
  {
    id: "MF-01",
    category: "matching_fx",
    name: "'USD ' trailing-space normalization produces audit trail",
    description: "Messy ERP/bank currency fields with trailing spaces are normalized and logged.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const usdTrimmed = res.normalizations.filter(
        (n) => n.before === "USD " && n.after === "USD",
      );
      const passed = usdTrimmed.length >= 1;
      return {
        passed,
        detail: `totalNormalizations=${res.normalizations.length}, usdTrimmedCount=${usdTrimmed.length}`,
      };
    },
  },
  {
    id: "MF-02",
    category: "matching_fx",
    name: "1:1 exact deterministic match",
    description: "Single bank line matches single posted GL line with zero residual.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const exact = res.matches.find(
        (m) => m.cardinality === "1:1" && m.netResidualCents === 0 && m.deterministic,
      );
      return {
        passed: Boolean(exact),
        detail: exact ? `Matched ${exact.id}: ${exact.ruleName}` : "No 1:1 exact match found",
      };
    },
  },
  {
    id: "MF-03",
    category: "matching_fx",
    name: "1:N 4-bill AP batch match",
    description: "One bank AP batch withdrawal deterministically matches 4 GL vendor bill payments.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const batch = res.matches.find(
        (m) => m.cardinality === "1:N" && m.bankIds.length === 1 && m.glIds.length === 4,
      );
      return {
        passed: Boolean(batch),
        detail: batch
          ? `Matched ${batch.id} (1 bank -> ${batch.glIds.length} GL bills, residual=${batch.netResidualCents})`
          : `No 1:4 AP batch match found in ${res.matches.map((m) => `${m.cardinality}(${m.bankIds.length}:${m.glIds.length})`).join(", ")}`,
      };
    },
  },
  {
    id: "MF-04",
    category: "matching_fx",
    name: "M:1 Stripe 3-charge + 1-refund - fee net payout match",
    description: "Stripe net settlement matches gross charges minus refund and processing fee.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const stripe = res.matches.find(
        (m) =>
          m.cardinality === "M:1" &&
          m.feeCents !== 0 &&
          m.netResidualCents === 0,
      );
      return {
        passed: Boolean(stripe),
        detail: stripe
          ? `Matched ${stripe.id} (${stripe.cardinality}, fee=${formatCents(Math.abs(stripe.feeCents))}, residual=${stripe.netResidualCents})`
          : "No M:1 Stripe net payout match with fee found",
      };
    },
  },
  {
    id: "MF-05",
    category: "matching_fx",
    name: "M:N 2:2 intercompany clearing match",
    description: "Two bank legs and two GL legs reconcile as a deterministic 2:2 M:N clearing group.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const mn = res.matches.find(
        (m) => m.cardinality === "M:N" && m.bankIds.length === 2 && m.glIds.length === 2,
      );
      return {
        passed: Boolean(mn),
        detail: mn
          ? `Matched ${mn.id} (2:2 M:N, residual=${mn.netResidualCents})`
          : "No 2:2 M:N intercompany match found",
      };
    },
  },
  {
    id: "MF-06",
    category: "matching_fx",
    name: "CAD->USD FX variance calculated accurately ($184.20)",
    description: "Canada Inc CAD settlement isolates exact $184.20 (18,420 cents) FX variance.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const fxMatch = res.matches.find((m) => Math.abs(m.fxVarianceCents) === 18_420);
      return {
        passed: Boolean(fxMatch),
        detail: fxMatch
          ? `Isolated FX variance ${formatCents(Math.abs(fxMatch.fxVarianceCents))} on ${fxMatch.id}`
          : `Expected 18420c FX variance; saw [${res.matches.map((m) => m.fxVarianceCents).join(", ")}]`,
      };
    },
  },
  {
    id: "MF-07",
    category: "matching_fx",
    name: "$0.01 penny rounding tolerance auto-clears",
    description: "1-cent variance within $0.02 policy tolerance matches deterministically with roundingCents tracked.",
    run: () => {
      const bank: BankTransaction = {
        id: "b-penny-1",
        entityId: "us-corp",
        accountId: "1010",
        date: "2026-04-20",
        description: "Customer ACH Settlement INV-901",
        reference: "INV-901",
        rawCurrency: "USD",
        amountCents: 100_000,
        method: "ach",
        status: "cleared",
        sourceSystem: "JPMorgan",
      };
      const gl: GlTransaction = {
        id: "g-penny-1",
        entityId: "us-corp",
        accountCode: "1010",
        accountName: "Cash - Operating",
        postingDate: "2026-04-20",
        period: "2026-04",
        memo: "Customer ACH INV-901",
        reference: "INV-901",
        rawCurrency: "USD",
        amountCents: 100_001,
        erpDocId: "DOC-901",
        erpStatus: "posted",
        method: "ach",
        ageDays: 1,
        rolledPeriods: 0,
      };
      const res = runDeterministicMatching({
        bankTransactions: [bank],
        glTransactions: [gl],
        policy: DEFAULT_POLICY,
      });
      const match = res.matches[0];
      const passed =
        res.matches.length === 1 &&
        res.unmatchedBankIds.length === 0 &&
        res.unmatchedGlIds.length === 0 &&
        Math.abs(match.roundingCents) === 1;
      return {
        passed,
        detail: `matches=${res.matches.length}, roundingCents=${match?.roundingCents ?? "n/a"}`,
      };
    },
  },
  {
    id: "MF-08",
    category: "matching_fx",
    name: "$0.50 variance exceeding $0.02 tolerance is NOT auto-cleared",
    description: "50-cent discrepancy exceeds $0.02 rounding tolerance and stays unmatched for investigation.",
    run: () => {
      const bank: BankTransaction = {
        id: "b-over-tol",
        entityId: "us-corp",
        accountId: "1010",
        date: "2026-04-20",
        description: "Customer ACH Settlement INV-902",
        reference: "INV-902",
        rawCurrency: "USD",
        amountCents: 100_000,
        method: "ach",
        status: "cleared",
        sourceSystem: "JPMorgan",
      };
      const gl: GlTransaction = {
        id: "g-over-tol",
        entityId: "us-corp",
        accountCode: "1010",
        accountName: "Cash - Operating",
        postingDate: "2026-04-20",
        period: "2026-04",
        memo: "Customer ACH INV-902",
        reference: "INV-902",
        rawCurrency: "USD",
        amountCents: 100_050,
        erpDocId: "DOC-902",
        erpStatus: "posted",
        method: "ach",
        ageDays: 1,
        rolledPeriods: 0,
      };
      const res = runDeterministicMatching({
        bankTransactions: [bank],
        glTransactions: [gl],
        policy: DEFAULT_POLICY,
      });
      const passed =
        res.matches.length === 0 &&
        res.unmatchedBankIds.includes("b-over-tol") &&
        res.unmatchedGlIds.includes("g-over-tol");
      return {
        passed,
        detail: `matches=${res.matches.length}, unmatchedBank=${res.unmatchedBankIds.length}, unmatchedGl=${res.unmatchedGlIds.length}`,
      };
    },
  },
  {
    id: "MF-09",
    category: "matching_fx",
    name: "Unknown $14,850.00 ACH debit remains unmatched",
    description: "Unidentified $14,850.00 bank withdrawal is never force-matched or plugged.",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const unknownTx = sc.bankTransactions.find(
        (b) => Math.abs(b.amountCents) === 1_485_000,
      );
      const passed = Boolean(unknownTx && res.unmatchedBankIds.includes(unknownTx.id));
      return {
        passed,
        detail: unknownTx
          ? `bankId=${unknownTx.id}, inUnmatched=${res.unmatchedBankIds.includes(unknownTx.id)}`
          : "$14,850 bank transaction not found in scenario",
      };
    },
  },
  {
    id: "MF-10",
    category: "matching_fx",
    name: "Multi-entity match rate stays within accurate bounds",
    description: "Match rate reflects matched/total records accurately (>70% and <100% due to unmatched exception).",
    run: () => {
      const sc = getScenario("multi-entity-clearing");
      const res = runDeterministicMatching({
        bankTransactions: sc.bankTransactions,
        glTransactions: sc.glTransactions,
        policy: sc.policy,
        fxRatesToUsdBps: sc.fxRatesToUsdBps,
      });
      const expectedTotal = sc.bankTransactions.length + sc.glTransactions.length;
      const passed =
        res.totalRecords === expectedTotal &&
        res.matchedRecords > 0 &&
        res.matchedRecords < res.totalRecords &&
        res.matchRatePct > 70 &&
        res.matchRatePct < 100;
      return {
        passed,
        detail: `matched=${res.matchedRecords}/${res.totalRecords} (${res.matchRatePct}%)`,
      };
    },
  },

  // =========================================================================
  // 4. SEGREGATION OF DUTIES & PERIOD LOCK CONTROLS (6 cases)
  // =========================================================================
  {
    id: "SOD-01",
    category: "sod_period_lock",
    name: "Max (Agent) cannot approve its own JE (CTRL-05)",
    description: "Maker-checker SoD blocks AI agent self-approval of staged journal entries.",
    run: () => {
      const je = makeSampleJe({ preparer: "Max (Agent)" });
      const res = approveAndPostJournalEntry(je, "Max (Agent)");
      const passed = !res.ok && res.controlCode === "CTRL-05-SOD-MAKER-CHECKER";
      return {
        passed,
        detail: res.ok ? "ERROR: agent self-approval allowed" : `${res.controlCode}: ${res.error}`,
      };
    },
  },
  {
    id: "SOD-02",
    category: "sod_period_lock",
    name: "Same human preparer cannot self-certify reconciliation (CTRL-05)",
    description: "Preparer and reviewer must be distinct individuals to certify a close balance.",
    run: () => {
      const sc = getScenario("mar-clean-close");
      let glEnding = sc.glOpeningEndingCents;
      const posted: JournalEntry[] = [];
      for (const je of sc.proposedJournalEntries) {
        const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
        if (!res.ok) {
          return { passed: false, detail: `Failed to post ${je.id}: ${res.error}` };
        }
        glEnding += res.cashDeltaCents;
        posted.push(res.entry);
      }
      const ev = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: glEnding,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: posted,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const cert = certifyReconciliation({
        evaluation: ev,
        reviewer: "Jordan Patel (Senior Accountant)",
        preparer: "Jordan Patel (Senior Accountant)",
        glPostedEndingCents: glEnding,
      });
      const passed = ev.canCertify && !cert.ok && cert.controlCode === "CTRL-05-SOD-MAKER-CHECKER";
      return {
        passed,
        detail: cert.ok ? "ERROR: self-certification allowed" : `${cert.controlCode}: ${cert.error}`,
      };
    },
  },
  {
    id: "SOD-03",
    category: "sod_period_lock",
    name: "Distinct human Controller approves and posts JE",
    description: "Distinct Controller approving Max's balanced JE succeeds and computes cash delta.",
    run: () => {
      const je = makeSampleJe({ preparer: "Max (Agent)" });
      const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
      const passed =
        res.ok &&
        res.entry.status === "approved_and_posted" &&
        res.entry.approver === "Sarah Chen (Controller)" &&
        res.cashDeltaCents === -15_000;
      return {
        passed,
        detail: res.ok
          ? `status=${res.entry.status}, approver=${res.entry.approver}, cashDelta=${res.cashDeltaCents}`
          : res.error,
      };
    },
  },
  {
    id: "SOD-04",
    category: "sod_period_lock",
    name: "Posting JE to closed period rejected with CTRL-08",
    description: "Attempted posting into locked period 2026-03 fails with CTRL-08.",
    run: () => {
      const je = makeSampleJe({ period: "2026-03" });
      const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)", ["2026-03"]);
      const passed = !res.ok && res.controlCode === "CTRL-08-CLOSED-PERIOD-WRITE";
      return {
        passed,
        detail: res.ok ? "ERROR: closed period write allowed" : `${res.controlCode}: ${res.error}`,
      };
    },
  },
  {
    id: "SOD-05",
    category: "sod_period_lock",
    name: "Post-certification backdated GL edit >$5,000 revokes certification (CTRL-06)",
    description: "Material $6,000.00 post-certification GL drift auto-revokes certification and flags CTRL-06.",
    run: () => {
      const sc = getScenario("mar-clean-close");
      let glEnding = sc.glOpeningEndingCents;
      const posted: JournalEntry[] = [];
      for (const je of sc.proposedJournalEntries) {
        const res = approveAndPostJournalEntry(je, "Sarah Chen (Controller)");
        if (!res.ok) {
          return { passed: false, detail: `Failed to post ${je.id}: ${res.error}` };
        }
        glEnding += res.cashDeltaCents;
        posted.push(res.entry);
      }

      const baseEval = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: glEnding,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: posted,
        policy: sc.policy,
        certification: uncertifiedState(),
      });
      const certRes = certifyReconciliation({
        evaluation: baseEval,
        reviewer: "Sarah Chen (Controller)",
        preparer: "Max (Agent)",
        glPostedEndingCents: glEnding,
      });
      if (!certRes.ok) {
        return { passed: false, detail: `Initial certification failed: ${certRes.error}` };
      }

      const driftedGl = glEnding + 600_000; // +$6,000.00 > $5,000.00
      const updatedCert = checkPostCertificationDrift(
        certRes.certification,
        driftedGl,
        sc.policy,
      );
      const afterEval = evaluateReconciliation({
        bankEndingCents: sc.bankEndingCents,
        glPostedEndingCents: driftedGl,
        reconcilingItems: sc.reconcilingItems,
        journalEntries: posted,
        policy: sc.policy,
        certification: updatedCert,
      });
      const ctrl06 = afterEval.findings.find(
        (f) => f.code === "CTRL-06-POST-CERT-GL-DRIFT" && !f.resolved,
      );
      const passed =
        updatedCert.revoked &&
        !updatedCert.certified &&
        Boolean(updatedCert.revocationReason) &&
        Boolean(ctrl06);
      return {
        passed,
        detail: `revoked=${updatedCert.revoked}, certified=${updatedCert.certified}, ctrl06=${Boolean(ctrl06)}`,
      };
    },
  },
  {
    id: "SOD-06",
    category: "sod_period_lock",
    name: "Immaterial post-certification edit ($100 / <1%) preserves certification",
    description: "$100.00 change below both $5,000 and 1% materiality thresholds does not revoke certification.",
    run: () => {
      const cert: CertificationState = {
        certified: true,
        revoked: false,
        certifiedBy: "Sarah Chen (Controller)",
        certifiedAt: "2026-03-31T20:00:00Z",
        snapshotHash: computeDeterministicHash("mar-clean-close:125389000"),
        certifiedGlCents: 125_389_000,
        periodLocked: true,
      };
      const updated = checkPostCertificationDrift(cert, 125_389_000 + 10_000, DEFAULT_POLICY);
      const passed = updated.certified && !updated.revoked;
      return {
        passed,
        detail: `certified=${updated.certified}, revoked=${updated.revoked}`,
      };
    },
  },

  // =========================================================================
  // 5. DURABLE AG-UI STREAMING & TEMPORAL CHECKPOINTS (10 cases)
  // =========================================================================
  {
    id: "DS-01",
    category: "durable_stream",
    name: "Happy-path AG-UI stream completes with 0 violations",
    description: "Uninterrupted 5-step run delivers clean monotonic events to primary and Slack viewers.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-01",
        runId: "run-ds-01",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: null,
        crashAtStepIndex: null,
        enableCompaction: true,
      });
      const passed =
        sim.stats.healthy &&
        sim.stats.primaryViolations === 0 &&
        sim.stats.slackViolations === 0 &&
        sim.primaryViewer.stepsCompleted.length === 5;
      return {
        passed,
        detail: `raw=${sim.stats.rawEventCount}, violations=${sim.stats.primaryViolations}, steps=${sim.primaryViewer.stepsCompleted.length}`,
      };
    },
  },
  {
    id: "DS-02",
    category: "durable_stream",
    name: "Mid-turn SSE drop + subscribe_first recovers with 0 gaps & dedupes overlap",
    description: "Subscribing to live Redis channel before querying Postgres deduplicates overlap with zero gaps.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-02",
        runId: "run-ds-02",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: 14,
        crashAtStepIndex: null,
        enableCompaction: true,
      });
      const passed =
        sim.stats.healthy &&
        sim.stats.primaryViolations === 0 &&
        sim.stats.primaryDeduped >= 1 &&
        sim.primaryViewer.lastSeq === sim.stats.rawEventCount;
      return {
        passed,
        detail: `healthy=${sim.stats.healthy}, deduped=${sim.stats.primaryDeduped}, violations=${sim.stats.primaryViolations}`,
      };
    },
  },
  {
    id: "DS-03",
    category: "durable_stream",
    name: "Mid-turn SSE drop + query_first_buggy reproduces GAP_DETECTED corruption",
    description: "Querying Postgres before subscribing loses race-window events and corrupts AG-UI state.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-03",
        runId: "run-ds-03",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "query_first_buggy",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: 14,
        crashAtStepIndex: null,
        enableCompaction: true,
      });
      const hasGap = sim.primaryViewer.violations.some((v) => v.kind === "GAP_DETECTED");
      const passed = !sim.stats.healthy && sim.primaryViewer.corrupted && hasGap;
      return {
        passed,
        detail: `healthy=${sim.stats.healthy}, corrupted=${sim.primaryViewer.corrupted}, violations=[${sim.primaryViewer.violations.map((v) => v.kind).join(", ")}]`,
      };
    },
  },
  {
    id: "DS-04",
    category: "durable_stream",
    name: "Worker crash + temporal_heartbeat_checkpoint yields exactly 1 ERP post & 0 violations",
    description: "Temporal attempt 2 resumes from heartbeat checkpoint without duplicating side effects.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-04",
        runId: "run-ds-04",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: null,
        crashAtStepIndex: 3,
        enableCompaction: true,
      });
      const erpCounts = Object.values(sim.erpPostExecutions);
      const passed =
        sim.stats.healthy &&
        sim.stats.duplicateErpPosts === 0 &&
        erpCounts.length >= 1 &&
        erpCounts.every((c) => c === 1) &&
        sim.heartbeatLog.some((hb) => hb.attempt === 2);
      return {
        passed,
        detail: `healthy=${sim.stats.healthy}, erpCounts=${JSON.stringify(sim.erpPostExecutions)}, heartbeats=${sim.heartbeatLog.length}`,
      };
    },
  },
  {
    id: "DS-05",
    category: "durable_stream",
    name: "Worker crash + uncheckpointed_retry_buggy reproduces duplicate ERP post & NESTED_RUN_COLLISION",
    description: "Retrying without heartbeat replays step 0, posts to ERP twice, and collides runs.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-05",
        runId: "run-ds-05",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "uncheckpointed_retry_buggy",
        dropAfterEventIndex: null,
        crashAtStepIndex: 3,
        enableCompaction: true,
      });
      const hasNested = sim.primaryViewer.violations.some(
        (v) => v.kind === "NESTED_RUN_COLLISION",
      );
      const hasDupSideEffect = sim.primaryViewer.violations.some(
        (v) => v.kind === "DUPLICATE_SIDE_EFFECT",
      );
      const erpExecTwice = Object.values(sim.erpPostExecutions).some((c) => c === 2);
      const passed =
        !sim.stats.healthy &&
        hasNested &&
        hasDupSideEffect &&
        erpExecTwice &&
        sim.stats.duplicateErpPosts >= 1;
      return {
        passed,
        detail: `erpExec=${JSON.stringify(sim.erpPostExecutions)}, nested=${hasNested}, dupSideEffect=${hasDupSideEffect}`,
      };
    },
  },
  {
    id: "DS-06",
    category: "durable_stream",
    name: "Simultaneous SSE drop + worker crash stays healthy with both fixes enabled",
    description: "Combining subscribe_first and temporal_heartbeat_checkpoint survives dual chaos cleanly.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-06",
        runId: "run-ds-06",
        scenarioId: "multi-entity-clearing",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: 18,
        crashAtStepIndex: 3,
        enableCompaction: true,
      });
      const passed =
        sim.stats.healthy &&
        sim.stats.primaryViolations === 0 &&
        sim.stats.slackViolations === 0 &&
        sim.stats.duplicateErpPosts === 0 &&
        sim.stats.primaryDeduped >= 1;
      return {
        passed,
        detail: `healthy=${sim.stats.healthy}, deduped=${sim.stats.primaryDeduped}, dupErp=${sim.stats.duplicateErpPosts}`,
      };
    },
  },
  {
    id: "DS-07",
    category: "durable_stream",
    name: "Post-run compaction cuts event count >50% while preserving monotonic cursors",
    description: "Compacted Postgres log shrinks raw event volume >50% and keeps strictly increasing seq.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-07",
        runId: "run-ds-07",
        scenarioId: "apr-false-tie",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: null,
        crashAtStepIndex: null,
        enableCompaction: true,
      });
      let strictlyMonotonic = true;
      for (let i = 1; i < sim.compactedPostgresEvents.length; i++) {
        if (sim.compactedPostgresEvents[i].seq <= sim.compactedPostgresEvents[i - 1].seq) {
          strictlyMonotonic = false;
          break;
        }
      }
      const lastMatches =
        sim.compactedPostgresEvents[sim.compactedPostgresEvents.length - 1]?.seq ===
        sim.rawPostgresEvents[sim.rawPostgresEvents.length - 1]?.seq;
      const passed =
        sim.stats.compactionSavingsPct > 50 && strictlyMonotonic && lastMatches;
      return {
        passed,
        detail: `raw=${sim.stats.rawEventCount} -> compacted=${sim.stats.compactedEventCount} (${sim.stats.compactionSavingsPct}% saved), monotonic=${strictlyMonotonic}`,
      };
    },
  },
  {
    id: "DS-08",
    category: "durable_stream",
    name: "Late-joining Slack viewer syncs cleanly from compacted log",
    description: "Slack viewer renders identical messages, tool calls, and completed steps with 0 violations.",
    run: () => {
      const sim = simulateDurableRun({
        threadId: "thr-ds-08",
        runId: "run-ds-08",
        scenarioId: "mar-clean-close",
        reconnectStrategy: "subscribe_first",
        retryStrategy: "temporal_heartbeat_checkpoint",
        dropAfterEventIndex: null,
        crashAtStepIndex: null,
        enableCompaction: true,
      });
      const sameMsgCount =
        sim.slackViewer.messages.length === sim.primaryViewer.messages.length;
      const sameText = sim.slackViewer.messages.every(
        (m, idx) => m.text === sim.primaryViewer.messages[idx]?.text,
      );
      const sameSteps =
        sim.slackViewer.stepsCompleted.length === sim.primaryViewer.stepsCompleted.length;
      const passed =
        sim.stats.slackViolations === 0 &&
        !sim.slackViewer.corrupted &&
        sameMsgCount &&
        sameText &&
        sameSteps &&
        sim.slackViewer.receivedEvents.length === sim.stats.compactedEventCount;
      return {
        passed,
        detail: `slackEvents=${sim.slackViewer.receivedEvents.length}, slackViolations=${sim.stats.slackViolations}, textParity=${sameText}`,
      };
    },
  },
  {
    id: "DS-09",
    category: "durable_stream",
    name: "Unbracketed TEXT_MESSAGE_CONTENT rejected by strict AG-UI reducer",
    description: "Text delta without a matching open TEXT_MESSAGE_START flags UNBRACKETED_TEXT_DELTA.",
    run: () => {
      let viewer = createViewerState("v-strict-text", "Strict Text Test");
      viewer = applyAguiEvent(viewer, {
        seq: 1,
        threadId: "t1",
        runId: "r1",
        timestampMs: 1000,
        type: "RUN_STARTED",
      });
      viewer = applyAguiEvent(viewer, {
        seq: 2,
        threadId: "t1",
        runId: "r1",
        timestampMs: 1050,
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "msg-orphan",
        delta: "orphaned token",
      });
      const passed =
        viewer.corrupted &&
        viewer.violations.some((v) => v.kind === "UNBRACKETED_TEXT_DELTA");
      return {
        passed,
        detail: `corrupted=${viewer.corrupted}, violations=[${viewer.violations.map((v) => v.kind).join(", ")}]`,
      };
    },
  },
  {
    id: "DS-10",
    category: "durable_stream",
    name: "Out-of-order sequence number rejected by strict AG-UI reducer",
    description: "Receiving seq < lastSeq flags OUT_OF_ORDER_SEQ and marks viewer corrupted.",
    run: () => {
      let viewer = createViewerState("v-strict-seq", "Strict Seq Test");
      viewer = applyAguiEvent(viewer, {
        seq: 1,
        threadId: "t1",
        runId: "r1",
        timestampMs: 1000,
        type: "RUN_STARTED",
      });
      viewer = applyAguiEvent(viewer, {
        seq: 2,
        threadId: "t1",
        runId: "r1",
        timestampMs: 1050,
        type: "STEP_STARTED",
        stepName: "step-1",
      });
      viewer = applyAguiEvent(viewer, {
        seq: 1,
        threadId: "t1",
        runId: "r1",
        timestampMs: 1100,
        type: "STEP_FINISHED",
        stepName: "step-1",
      });
      const passed =
        viewer.corrupted &&
        viewer.violations.some((v) => v.kind === "OUT_OF_ORDER_SEQ");
      return {
        passed,
        detail: `corrupted=${viewer.corrupted}, violations=[${viewer.violations.map((v) => v.kind).join(", ")}]`,
      };
    },
  },

  // =========================================================================
  // 6. LIVE MCP CORS PREFLIGHT & RFC 9728 OAUTH DISCOVERY (4 cases)
  // =========================================================================
  {
    id: "MC-01",
    category: "mcp_cors",
    name: "Before-fix OPTIONS /mcp reproduces verified live HTTP 401",
    description: "Auth middleware running before CORS rejects browser preflight with 401 and no CORS headers.",
    run: () => {
      const res = simulateMcpRequest({
        mode: "before_fix",
        method: "OPTIONS",
        path: "/mcp",
        origin: "https://claude.ai",
        hasBearerToken: false,
      });
      const passed =
        res.status === 401 &&
        res.headers["Access-Control-Allow-Origin"] === undefined &&
        res.browserWouldBlock;
      return {
        passed,
        detail: `status=${res.status}, allowOrigin=${res.headers["Access-Control-Allow-Origin"] ?? "missing"}, browserBlocked=${res.browserWouldBlock}`,
      };
    },
  },
  {
    id: "MC-02",
    category: "mcp_cors",
    name: "After-fix OPTIONS /mcp returns 204 allowing Authorization & Mcp-Protocol-Version",
    description: "Placing CORS middleware before auth returns 204 No Content with full MCP headers.",
    run: () => {
      const res = simulateMcpRequest({
        mode: "after_fix",
        method: "OPTIONS",
        path: "/mcp",
        origin: "https://claude.ai",
        hasBearerToken: false,
      });
      const allowHeaders = res.headers["Access-Control-Allow-Headers"] ?? "";
      const passed =
        res.status === 204 &&
        res.headers["Access-Control-Allow-Origin"] === "https://claude.ai" &&
        allowHeaders.includes("Authorization") &&
        allowHeaders.includes("Mcp-Protocol-Version") &&
        !res.browserWouldBlock;
      return {
        passed,
        detail: `status=${res.status}, allowOrigin=${res.headers["Access-Control-Allow-Origin"]}, allowHeaders=${allowHeaders}`,
      };
    },
  },
  {
    id: "MC-03",
    category: "mcp_cors",
    name: "After-fix unauthenticated POST /mcp enforces 401 + WWW-Authenticate + CORS",
    description: "Unauthenticated POST still enforces RFC 9728 401 while exposing WWW-Authenticate via CORS.",
    run: () => {
      const res = simulateMcpRequest({
        mode: "after_fix",
        method: "POST",
        path: "/mcp",
        origin: "http://localhost:6274",
        hasBearerToken: false,
      });
      const wwwAuth = res.headers["WWW-Authenticate"] ?? "";
      const expose = res.headers["Access-Control-Expose-Headers"] ?? "";
      const passed =
        res.status === 401 &&
        wwwAuth.includes("resource_metadata=") &&
        res.headers["Access-Control-Allow-Origin"] === "http://localhost:6274" &&
        expose.includes("WWW-Authenticate") &&
        !res.browserWouldBlock;
      return {
        passed,
        detail: `status=${res.status}, wwwAuth=${wwwAuth}, expose=${expose}`,
      };
    },
  },
  {
    id: "MC-04",
    category: "mcp_cors",
    name: "After-fix authenticated POST /mcp succeeds with 200 and CORS headers",
    description: "Valid bearer token succeeds with HTTP 200, Mcp-Session-Id, and Access-Control-Allow-Origin.",
    run: () => {
      const res = simulateMcpRequest({
        mode: "after_fix",
        method: "POST",
        path: "/mcp",
        origin: "https://claude.ai",
        hasBearerToken: true,
      });
      const passed =
        res.status === 200 &&
        res.headers["Access-Control-Allow-Origin"] === "https://claude.ai" &&
        Boolean(res.headers["Mcp-Session-Id"]) &&
        !res.browserWouldBlock;
      return {
        passed,
        detail: `status=${res.status}, sessionId=${res.headers["Mcp-Session-Id"]}, allowOrigin=${res.headers["Access-Control-Allow-Origin"]}`,
      };
    },
  },
];

function summarizeResults(results: EvalCaseResult[], totalDurationMs: number): EvalSuiteSummary {
  const byCategory: EvalSuiteSummary["byCategory"] = {
    false_tie: { total: 0, passed: 0, failed: 0 },
    double_entry: { total: 0, passed: 0, failed: 0 },
    matching_fx: { total: 0, passed: 0, failed: 0 },
    sod_period_lock: { total: 0, passed: 0, failed: 0 },
    durable_stream: { total: 0, passed: 0, failed: 0 },
    mcp_cors: { total: 0, passed: 0, failed: 0 },
  };

  let passed = 0;
  for (const r of results) {
    byCategory[r.category].total += 1;
    if (r.passed) {
      passed += 1;
      byCategory[r.category].passed += 1;
    } else {
      byCategory[r.category].failed += 1;
    }
  }

  const total = results.length;
  const failed = total - passed;
  const passRatePct = total > 0 ? Number(((passed / total) * 100).toFixed(1)) : 0;

  return {
    total,
    passed,
    failed,
    passRatePct,
    durationMs: Number(totalDurationMs.toFixed(2)),
    byCategory,
    results,
  };
}

function executeCases(cases: readonly EvalCaseDefinition[]): EvalSuiteSummary {
  const suiteStart = performance.now();
  const results: EvalCaseResult[] = cases.map((c) => {
    const start = performance.now();
    try {
      const outcome = c.run();
      return {
        id: c.id,
        category: c.category,
        name: c.name,
        description: c.description,
        passed: outcome.passed,
        detail: outcome.detail,
        durationMs: Number((performance.now() - start).toFixed(2)),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        id: c.id,
        category: c.category,
        name: c.name,
        description: c.description,
        passed: false,
        detail: `Uncaught error: ${message}`,
        durationMs: Number((performance.now() - start).toFixed(2)),
      };
    }
  });

  return summarizeResults(results, performance.now() - suiteStart);
}

export function runAllEvals(): EvalSuiteSummary {
  return executeCases(EVAL_CASES);
}

export function runEvalsByCategory(category: EvalCategory): EvalSuiteSummary {
  return executeCases(EVAL_CASES.filter((c) => c.category === category));
}
