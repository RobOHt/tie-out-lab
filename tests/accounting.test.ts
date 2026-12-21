import { describe, expect, it } from "vitest";
import {
  SCENARIOS,
  SCENARIO_LIST,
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
  type BankTransaction,
  type CertificationState,
  type GlTransaction,
  type JournalEntry,
  type ReconcilingItem,
} from "../src/accounting/index.js";

const INITIAL_CERT: CertificationState = {
  certified: false,
  revoked: false,
  periodLocked: false,
};

describe("money utilities (integer cents & deterministic hashing)", () => {
  it("enforces safe integer cents and normalizes -0", () => {
    expect(assertCents(0)).toBe(0);
    expect(Object.is(assertCents(-0), 0)).toBe(true);
    expect(assertCents(256_070_000)).toBe(256_070_000);
    expect(assertCents(-2_500_000)).toBe(-2_500_000);

    expect(() => assertCents(12.34)).toThrow(RangeError);
    expect(() => assertCents(Number.NaN)).toThrow(RangeError);
    expect(() => assertCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });

  it("formats USD and CAD cents deterministically", () => {
    expect(formatCents(256_070_000)).toBe("$2,560,700.00");
    expect(formatCents(-2_500_000)).toBe("-$25,000.00");
    expect(formatCents(0)).toBe("$0.00");
    expect(formatCents(-5)).toBe("-$0.05");
    expect(formatCents(10_000_000, "CAD")).toBe("CA$100,000.00");
    expect(formatCents(-12_345, "CAD")).toBe("-CA$123.45");
  });

  it("converts cents via basis points with exact integer remainder", () => {
    const exact = convertCents(10_000_000, 7300);
    expect(exact).toEqual({ convertedCents: 7_300_000, roundingRemainderBps: 0 });

    const withRem = convertCents(100, 7333);
    expect(withRem).toEqual({ convertedCents: 73, roundingRemainderBps: 3300 });
    expect(withRem.convertedCents * 10000 + withRem.roundingRemainderBps).toBe(100 * 7333);

    const roundedUp = convertCents(100, 7367);
    expect(roundedUp).toEqual({ convertedCents: 74, roundingRemainderBps: -3300 });
    expect(roundedUp.convertedCents * 10000 + roundedUp.roundingRemainderBps).toBe(100 * 7367);

    const negative = convertCents(-10_000_000, 7300);
    expect(negative).toEqual({ convertedCents: -7_300_000, roundingRemainderBps: 0 });
  });

  it("computes deterministic pure-JS SHA-256 fingerprints matching NIST prefix", () => {
    const h1 = computeDeterministicHash("abc");
    const h2 = computeDeterministicHash("abc");
    const h3 = computeDeterministicHash("abd");

    // Standard SHA-256("abc") starts with ba7816bf8f01cfea...
    expect(h1).toBe("sha256-sim:ba7816bf8f01cfea");
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

describe("Scenario 1: apr-false-tie (Maxima Worked Example 2 — The $0.00 False Tie)", () => {
  it("detects the $0.00 workpaper false tie with CTRL-01 and CTRL-02 blockers", () => {
    const scenario = getScenario("apr-false-tie");
    expect(scenario.bankEndingCents).toBe(249_820_000);
    expect(scenario.glOpeningEndingCents).toBe(254_090_000);

    const evaluation = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: scenario.glOpeningEndingCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: scenario.proposedJournalEntries,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    // Workpaper falsely reports $2,535,700.00 = $2,535,700.00 ($0.00 variance)
    expect(evaluation.bridge.workpaperReportedBookCents).toBe(253_570_000);
    expect(evaluation.bridge.workpaperVarianceCents).toBe(0);

    // True economic adjusted bank excludes the $25k stopped check -> $2,560,700.00
    expect(evaluation.bridge.adjustedBankCents).toBe(256_070_000);
    expect(evaluation.bridge.adjustedBookCents).toBe(254_090_000);
    expect(evaluation.bridge.bookAdjustmentsCents).toBe(-520_000);
    // True misstatement = +$25,000 - $5,200 = +$19,800.00
    expect(evaluation.bridge.trueAdjustedVarianceCents).toBe(1_980_000);

    expect(evaluation.isFalseTie).toBe(true);
    expect(evaluation.canCertify).toBe(false);
    expect(evaluation.blockersCount).toBe(2);

    const activeCodes = evaluation.findings.filter((f) => !f.resolved).map((f) => f.code);
    expect(activeCodes).toContain("CTRL-01-UNPOSTED-WORKPAPER-JE");
    expect(activeCodes).toContain("CTRL-02-STOPPED-PAYMENT-STILL-OPEN");

    // Certification must be rejected before JEs are posted
    const certAttempt = certifyReconciliation({
      evaluation,
      reviewer: "Claire Vance, Controller",
      preparer: "Max (Agent)",
      glPostedEndingCents: scenario.glOpeningEndingCents,
    });
    expect(certAttempt.ok).toBe(false);
  });

  it("maintains exact math during partial approval and ties cleanly to $2,560,700.00 after both JEs post", () => {
    const scenario = getScenario("apr-false-tie");
    const reviewer = "Claire Vance, Controller";
    let glCents = scenario.glOpeningEndingCents;
    const jes = [...scenario.proposedJournalEntries];

    // Step 1: Post only JE-APR-001 (-$5,200 bank fee)
    const post1 = approveAndPostJournalEntry(jes[0], reviewer);
    expect(post1.ok).toBe(true);
    if (!post1.ok) throw new Error("Expected JE-APR-001 to post");
    expect(post1.cashDeltaCents).toBe(-520_000);
    jes[0] = post1.entry;
    glCents += post1.cashDeltaCents;
    expect(glCents).toBe(253_570_000);

    const midEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: glCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: jes,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });
    // Still a false tie because Check #4418 ($25,000) is still stopped & unreversed
    expect(midEval.bridge.workpaperVarianceCents).toBe(0);
    expect(midEval.bridge.trueAdjustedVarianceCents).toBe(2_500_000);
    expect(midEval.bridge.bookAdjustmentsCents).toBe(0);
    expect(midEval.isFalseTie).toBe(true);
    expect(midEval.blockersCount).toBe(1);
    expect(midEval.canCertify).toBe(false);

    // Step 2: Post JE-APR-002 (+$25,000 stopped check reversal)
    const post2 = approveAndPostJournalEntry(jes[1], reviewer);
    expect(post2.ok).toBe(true);
    if (!post2.ok) throw new Error("Expected JE-APR-002 to post");
    expect(post2.cashDeltaCents).toBe(2_500_000);
    jes[1] = post2.entry;
    glCents += post2.cashDeltaCents;
    expect(glCents).toBe(256_070_000);

    // Idempotent re-post yields 0 additional cash delta
    const repost2 = approveAndPostJournalEntry(jes[1], reviewer);
    expect(repost2.ok).toBe(true);
    if (repost2.ok) {
      expect(repost2.cashDeltaCents).toBe(0);
    }

    const finalEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: glCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: jes,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(finalEval.bridge.adjustedBankCents).toBe(256_070_000);
    expect(finalEval.bridge.adjustedBookCents).toBe(256_070_000);
    expect(finalEval.bridge.bookAdjustmentsCents).toBe(0);
    expect(finalEval.bridge.workpaperVarianceCents).toBe(0);
    expect(finalEval.bridge.trueAdjustedVarianceCents).toBe(0);
    expect(finalEval.blockersCount).toBe(0);
    expect(finalEval.isFalseTie).toBe(false);
    expect(finalEval.canCertify).toBe(true);

    // Certify with independent human controller
    const certified = certifyReconciliation({
      evaluation: finalEval,
      reviewer,
      preparer: "Max (Agent)",
      glPostedEndingCents: glCents,
    });
    expect(certified.ok).toBe(true);
    if (certified.ok) {
      expect(certified.certification.certified).toBe(true);
      expect(certified.certification.revoked).toBe(false);
      expect(certified.certification.periodLocked).toBe(true);
      expect(certified.certification.certifiedGlCents).toBe(256_070_000);
      expect(certified.certification.snapshotHash).toBe(finalEval.snapshotHash);
    }
  });

  it("never auto-matches stopped payment Check #4418 in deterministic matching", () => {
    const scenario = getScenario("apr-false-tie");
    const matchRes = runDeterministicMatching({
      bankTransactions: scenario.bankTransactions,
      glTransactions: scenario.glTransactions,
      policy: scenario.policy,
    });

    expect(matchRes.unmatchedBankIds).toContain("bnk-apr-chk4418");
    expect(matchRes.unmatchedBankIds).toContain("bnk-apr-fee");
    expect(matchRes.unmatchedGlIds).toContain("gl-apr-chk4418");
    expect(matchRes.unmatchedGlIds).toContain("gl-apr-dit");
    expect(matchRes.unmatchedGlIds).toContain("gl-apr-osp");
    expect(matchRes.matches.some((m) => m.cardinality === "1:1")).toBe(true);
    expect(matchRes.matches.some((m) => m.cardinality === "1:N")).toBe(true);
  });
});

describe("Scenario 2: multi-entity-clearing (Matching & Consolidation Controls)", () => {
  it("exercises currency normalization, 1:1, 1:N, M:1 Stripe fee-netted, M:N IC, FX drift, rounding, and unknown debit", () => {
    const scenario = getScenario("multi-entity-clearing");
    const result = runDeterministicMatching({
      bankTransactions: scenario.bankTransactions,
      glTransactions: scenario.glTransactions,
      policy: scenario.policy,
      fxRatesToUsdBps: scenario.fxRatesToUsdBps,
    });

    // 4 trailing-space "USD " rows normalized and audited
    const currencyNorms = result.normalizations.filter(
      (n) => n.field === "rawCurrency" && n.before === "USD " && n.after === "USD"
    );
    expect(currencyNorms).toHaveLength(4);

    // 1:1 exact matches (payroll + rent after normalization)
    const exactMatches = result.matches.filter(
      (m) => m.ruleName === "1:1 Exact Reference & Amount"
    );
    expect(exactMatches).toHaveLength(2);

    // 1:N AP batch match (-$84,250 bank -> 4 NetSuite AP bills)
    const apBatch = result.matches.find((m) => m.cardinality === "1:N");
    expect(apBatch).toBeDefined();
    expect(apBatch?.bankIds).toEqual(["bnk-me-ap-batch"]);
    expect(apBatch?.glIds).toHaveLength(4);
    expect(apBatch?.bankTotalCents).toBe(-8_425_000);
    expect(apBatch?.glTotalCents).toBe(-8_425_000);
    expect(apBatch?.netResidualCents).toBe(0);

    // M:1 Stripe split payout (3 charges + 1 refund = $43,000 gross, -$1,247 fee -> $41,753 net)
    const stripePayout = result.matches.find((m) => m.cardinality === "M:1");
    expect(stripePayout).toBeDefined();
    expect(stripePayout?.bankIds).toHaveLength(4);
    expect(stripePayout?.glIds).toEqual(["gl-me-strp-payout"]);
    expect(stripePayout?.bankTotalCents).toBe(4_300_000);
    expect(stripePayout?.glTotalCents).toBe(4_175_300);
    expect(stripePayout?.feeCents).toBe(-124_700);
    expect(stripePayout?.netResidualCents).toBe(0);

    // M:N intercompany batch clearing (2 bank lines -$30,000 <-> 2 GL lines -$30,000)
    const icClearing = result.matches.find((m) => m.cardinality === "M:N");
    expect(icClearing).toBeDefined();
    expect(icClearing?.bankIds).toHaveLength(2);
    expect(icClearing?.glIds).toHaveLength(2);
    expect(icClearing?.bankTotalCents).toBe(-3_000_000);
    expect(icClearing?.glTotalCents).toBe(-3_000_000);
    expect(icClearing?.netResidualCents).toBe(0);

    // Cross-currency CAD->USD FX spot drift ($184.20 = 18420 cents)
    const fxMatch = result.matches.find((m) => m.fxVarianceCents !== 0);
    expect(fxMatch).toBeDefined();
    expect(fxMatch?.entityId).toBe("ca-inc");
    expect(fxMatch?.bankTotalCents).toBe(7_300_000);
    expect(fxMatch?.glTotalCents).toBe(7_281_580);
    expect(fxMatch?.fxVarianceCents).toBe(18_420);
    expect(fxMatch?.netResidualCents).toBe(0);

    // Tax-split penny rounding ($0.01 within $0.02 tolerance)
    const roundingMatch = result.matches.find((m) => m.roundingCents !== 0);
    expect(roundingMatch).toBeDefined();
    expect(Math.abs(roundingMatch?.roundingCents ?? 0)).toBe(1);
    expect(roundingMatch?.netResidualCents).toBe(0);

    // Unknown ACH debit remains unmatched
    expect(result.unmatchedBankIds).toEqual(["bnk-me-unknown"]);
    expect(result.unmatchedGlIds).toEqual(["gl-me-dit"]);
    expect(result.matches.every((m) => m.deterministic && m.confidence === 1.0)).toBe(true);
  });

  it("clears all blockers and ties to $0.00 after posting suspense JE-ME-001 and FX JE-ME-002", () => {
    const scenario = getScenario("multi-entity-clearing");

    const beforeEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: scenario.glOpeningEndingCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: scenario.proposedJournalEntries,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });
    expect(beforeEval.canCertify).toBe(false);
    expect(beforeEval.blockersCount).toBe(2);
    expect(beforeEval.findings.map((f) => f.code)).toContain("CTRL-04-MANUAL-PLUG-OR-UNRESOLVED");
    expect(beforeEval.findings.map((f) => f.code)).toContain("CTRL-01-UNPOSTED-WORKPAPER-JE");

    let glCents = scenario.glOpeningEndingCents;
    const postedJes = scenario.proposedJournalEntries.map((je) => {
      const res = approveAndPostJournalEntry(je, "David Park, VP Finance");
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.error);
      glCents += res.cashDeltaCents;
      return res.entry;
    });

    const afterEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: glCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: postedJes,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(afterEval.bridge.adjustedBankCents).toBe(387_870_000);
    expect(afterEval.bridge.adjustedBookCents).toBe(387_870_000);
    expect(afterEval.bridge.trueAdjustedVarianceCents).toBe(0);
    expect(afterEval.blockersCount).toBe(0);
    expect(afterEval.isFalseTie).toBe(false);
    expect(afterEval.canCertify).toBe(true);
  });
});

describe("Scenario 3: mar-clean-close (Maxima Worked Example 1)", () => {
  it("ties cleanly to $1,253,890.00 after approving and posting all 3 book JEs", () => {
    const scenario = getScenario("mar-clean-close");
    expect(scenario.bankEndingCents).toBe(128_674_000);
    expect(scenario.glOpeningEndingCents).toBe(125_936_500);

    const beforeEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: scenario.glOpeningEndingCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: scenario.proposedJournalEntries,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(beforeEval.bridge.adjustedBankCents).toBe(125_389_000);
    expect(beforeEval.bridge.bookAdjustmentsCents).toBe(-547_500);
    expect(beforeEval.bridge.trueAdjustedVarianceCents).toBe(-547_500);
    expect(beforeEval.isFalseTie).toBe(false);
    expect(beforeEval.canCertify).toBe(false);
    expect(beforeEval.blockersCount).toBe(3);

    let glCents = scenario.glOpeningEndingCents;
    const postedJes = scenario.proposedJournalEntries.map((je) => {
      const res = approveAndPostJournalEntry(je, "Claire Vance, Controller");
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.error);
      glCents += res.cashDeltaCents;
      return res.entry;
    });

    expect(glCents).toBe(125_389_000);

    const afterEval = evaluateReconciliation({
      bankEndingCents: scenario.bankEndingCents,
      glPostedEndingCents: glCents,
      reconcilingItems: scenario.reconcilingItems,
      journalEntries: postedJes,
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(afterEval.bridge.adjustedBankCents).toBe(125_389_000);
    expect(afterEval.bridge.adjustedBookCents).toBe(125_389_000);
    expect(afterEval.bridge.trueAdjustedVarianceCents).toBe(0);
    expect(afterEval.blockersCount).toBe(0);
    expect(afterEval.isFalseTie).toBe(false);
    expect(afterEval.canCertify).toBe(true);
  });
});

describe("Control Engine Guardrails (CTRL-03 through CTRL-08)", () => {
  it("enforces CTRL-03 for aged ACH, stale check, rolled periods, and missing owner/evidence", () => {
    const scenario = getScenario("mar-clean-close");
    const badItems: ReconcilingItem[] = [
      {
        id: "stale-ach",
        side: "bank",
        label: "Stale ACH in transit",
        amountCents: 100_000,
        outcome: "valid_timing",
        method: "ach",
        ageDays: 8, // > 5d SLA
        rolledPeriods: 0,
        owner: "Ops",
        evidence: "EV-1",
        requiresJe: false,
        notes: "",
      },
      {
        id: "stale-check",
        side: "bank",
        label: "Stale vendor check",
        amountCents: -100_000,
        outcome: "valid_timing",
        method: "check",
        ageDays: 120, // > 90d SLA
        rolledPeriods: 3, // > 2 periods
        owner: null,
        evidence: null,
        requiresJe: false,
        notes: "",
      },
    ];

    const ev = evaluateReconciliation({
      bankEndingCents: 10_000_000,
      glPostedEndingCents: 10_000_000,
      reconcilingItems: badItems,
      journalEntries: [],
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(ev.bridge.workpaperVarianceCents).toBe(0);
    expect(ev.blockersCount).toBe(2);
    expect(ev.findings.every((f) => f.code === "CTRL-03-AGED-OR-UNOWNED-TIMING")).toBe(true);
    expect(ev.isFalseTie).toBe(true);
    expect(ev.canCertify).toBe(false);
  });

  it("enforces CTRL-04 for manual plug forcing a $0.00 workpaper tie", () => {
    const scenario = getScenario("mar-clean-close");
    const plugItem: ReconcilingItem = {
      id: "manual-plug",
      side: "book",
      label: "Misc plug to tie",
      amountCents: -500_000,
      outcome: "unresolved_exception",
      method: "ach",
      ageDays: 1,
      rolledPeriods: 0,
      owner: "Analyst",
      evidence: null,
      requiresJe: false,
      isManualPlug: true,
      notes: "Forced plug",
    };

    const ev = evaluateReconciliation({
      bankEndingCents: 9_500_000,
      glPostedEndingCents: 10_000_000,
      reconcilingItems: [plugItem],
      journalEntries: [],
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });

    expect(ev.bridge.workpaperVarianceCents).toBe(0);
    expect(ev.bridge.trueAdjustedVarianceCents).toBe(-500_000);
    expect(ev.isFalseTie).toBe(true);
    expect(ev.canCertify).toBe(false);
    expect(ev.findings.some((f) => f.code === "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED")).toBe(true);
  });

  it("enforces CTRL-05 maker-checker Segregation of Duties for JE approval and certification", () => {
    const scenario = getScenario("apr-false-tie");
    const je = scenario.proposedJournalEntries[0];

    const selfApproval = approveAndPostJournalEntry(je, "Max (Agent)");
    expect(selfApproval.ok).toBe(false);
    if (!selfApproval.ok) {
      expect(selfApproval.controlCode).toBe("CTRL-05-SOD-MAKER-CHECKER");
    }

    const agentAlias = approveAndPostJournalEntry(je, "Autonomous Agent Reviewer");
    expect(agentAlias.ok).toBe(false);
    if (!agentAlias.ok) {
      expect(agentAlias.controlCode).toBe("CTRL-05-SOD-MAKER-CHECKER");
    }

    const cleanEval = evaluateReconciliation({
      bankEndingCents: 10_000_000,
      glPostedEndingCents: 10_000_000,
      reconcilingItems: [],
      journalEntries: [],
      policy: scenario.policy,
      certification: INITIAL_CERT,
    });
    expect(cleanEval.canCertify).toBe(true);

    const sameHumanCert = certifyReconciliation({
      evaluation: cleanEval,
      reviewer: "Sarah Chen",
      preparer: "sarah chen",
      glPostedEndingCents: 10_000_000,
    });
    expect(sameHumanCert.ok).toBe(false);
    if (!sameHumanCert.ok) {
      expect(sameHumanCert.controlCode).toBe("CTRL-05-SOD-MAKER-CHECKER");
    }
  });

  it("enforces CTRL-06 post-certification drift revocation on dollar and percentage thresholds", () => {
    const scenario = getScenario("apr-false-tie");
    const baseCert: CertificationState = {
      certified: true,
      revoked: false,
      certifiedBy: "Claire Vance, Controller",
      certifiedAt: "2026-05-01T10:00:00.000Z",
      snapshotHash: "sha256-sim:0123456789abcdef",
      certifiedGlCents: 256_070_000,
      periodLocked: true,
    };

    // Immaterial $100 drift stays certified (<= $5,000 and <= 1.00%)
    const immaterial = checkPostCertificationDrift(baseCert, 256_080_000, scenario.policy);
    expect(immaterial.certified).toBe(true);
    expect(immaterial.revoked).toBe(false);

    // Dollar threshold breach: +$12,500 (> $5,000 even though 0.49% < 1.00%)
    const dollarBreach = checkPostCertificationDrift(baseCert, 257_320_000, scenario.policy);
    expect(dollarBreach.certified).toBe(false);
    expect(dollarBreach.revoked).toBe(true);
    expect(dollarBreach.periodLocked).toBe(false);
    expect(dollarBreach.revocationReason).toContain("$12,500.00");
    expect(dollarBreach.revocationReason).toContain("0.49%");

    // Percentage threshold breach on smaller account: $100,000 base + $2,000 drift (2.00% > 1.00% even though <= $5,000)
    const smallCert: CertificationState = { ...baseCert, certifiedGlCents: 10_000_000 };
    const pctBreach = checkPostCertificationDrift(smallCert, 10_200_000, scenario.policy);
    expect(pctBreach.certified).toBe(false);
    expect(pctBreach.revoked).toBe(true);
    expect(pctBreach.revocationReason).toContain("2.00%");

    // evaluateReconciliation flags CTRL-06 as blocker when drift is active
    const driftedEval = evaluateReconciliation({
      bankEndingCents: 256_070_000,
      glPostedEndingCents: 257_320_000,
      reconcilingItems: [],
      journalEntries: [],
      policy: scenario.policy,
      certification: dollarBreach,
    });
    expect(driftedEval.findings.some((f) => f.code === "CTRL-06-POST-CERT-GL-DRIFT")).toBe(true);
    expect(driftedEval.canCertify).toBe(false);
  });

  it("enforces CTRL-07 double-entry balance and CTRL-08 closed-period locks", () => {
    const unbalancedJe: JournalEntry = {
      id: "JE-BAD-001",
      title: "Unbalanced Entry",
      period: "2026-04",
      entityId: "us-corp",
      currency: "USD",
      lines: [
        {
          accountCode: "6150",
          accountName: "Bank Fees",
          debitCents: 50_000,
          creditCents: 0,
          memo: "Fee",
          entityId: "us-corp",
        },
        {
          accountCode: "1010",
          accountName: "Operating Cash",
          debitCents: 0,
          creditCents: 49_999,
          memo: "Cash",
          entityId: "us-corp",
        },
      ],
      preparer: "Max (Agent)",
      approver: null,
      status: "proposed",
      sourceFindingId: "f-1",
      sourceEvidence: "ev-1",
      idempotencyKey: "bad-1",
    };

    const val = validateJournalEntry(unbalancedJe);
    expect(val.valid).toBe(false);
    expect(val.totalDebitCents).toBe(50_000);
    expect(val.totalCreditCents).toBe(49_999);

    const postUnbalanced = approveAndPostJournalEntry(unbalancedJe, "Claire Vance, Controller");
    expect(postUnbalanced.ok).toBe(false);
    if (!postUnbalanced.ok) {
      expect(postUnbalanced.controlCode).toBe("CTRL-07-DOUBLE-ENTRY-IMBALANCE");
    }

    const emptyLinesVal = validateJournalEntry({ ...unbalancedJe, lines: [] });
    expect(emptyLinesVal.valid).toBe(false);

    const negativeLineVal = validateJournalEntry({
      ...unbalancedJe,
      lines: [
        { ...unbalancedJe.lines[0], debitCents: -100, creditCents: 0 },
        { ...unbalancedJe.lines[1], debitCents: 0, creditCents: -100 },
      ],
    });
    expect(negativeLineVal.valid).toBe(false);

    // CTRL-08 closed period write check
    const scenario = getScenario("mar-clean-close");
    const closedVal = validateJournalEntry(scenario.proposedJournalEntries[0], {
      closedPeriods: ["2026-03"],
    });
    expect(closedVal.valid).toBe(false);

    const closedPost = approveAndPostJournalEntry(
      scenario.proposedJournalEntries[0],
      "Claire Vance, Controller",
      ["2026-03"]
    );
    expect(closedPost.ok).toBe(false);
    if (!closedPost.ok) {
      expect(closedPost.controlCode).toBe("CTRL-08-CLOSED-PERIOD-WRITE");
    }
  });
});

describe("Scenario registry & matching edge cases", () => {
  it("exports SCENARIOS, SCENARIO_LIST, and isolated clones from getScenario", () => {
    expect(SCENARIO_LIST).toHaveLength(3);
    expect(Object.keys(SCENARIOS).sort()).toEqual([
      "apr-false-tie",
      "mar-clean-close",
      "multi-entity-clearing",
    ]);

    const clone = getScenario("apr-false-tie");
    clone.bankEndingCents = 0;
    expect(SCENARIOS["apr-false-tie"].bankEndingCents).toBe(249_820_000);
  });

  it("refuses to guess on ambiguous identical-amount fallback candidates", () => {
    const scenario = getScenario("apr-false-tie");
    const banks: BankTransaction[] = [
      {
        id: "b1",
        entityId: "us-corp",
        accountId: "JPM",
        date: "2026-04-10",
        description: "ACH A",
        reference: "",
        rawCurrency: "USD",
        amountCents: -100_000,
        method: "ach",
        status: "cleared",
        sourceSystem: "JPMorgan",
      },
      {
        id: "b2",
        entityId: "us-corp",
        accountId: "JPM",
        date: "2026-04-10",
        description: "ACH B",
        reference: "",
        rawCurrency: "USD",
        amountCents: -100_000,
        method: "ach",
        status: "cleared",
        sourceSystem: "JPMorgan",
      },
    ];
    const gls: GlTransaction[] = [
      {
        id: "g1",
        entityId: "us-corp",
        accountCode: "1010",
        accountName: "Operating Cash",
        postingDate: "2026-04-10",
        period: "2026-04",
        memo: "Bill 1",
        reference: "",
        rawCurrency: "USD",
        amountCents: -100_000,
        erpDocId: "DOC-1",
        erpStatus: "posted",
        method: "ach",
        ageDays: 1,
        rolledPeriods: 0,
      },
      {
        id: "g2",
        entityId: "us-corp",
        accountCode: "1010",
        accountName: "Operating Cash",
        postingDate: "2026-04-10",
        period: "2026-04",
        memo: "Bill 2",
        reference: "",
        rawCurrency: "USD",
        amountCents: -100_000,
        erpDocId: "DOC-2",
        erpStatus: "posted",
        method: "ach",
        ageDays: 1,
        rolledPeriods: 0,
      },
    ];

    const res = runDeterministicMatching({
      bankTransactions: banks,
      glTransactions: gls,
      policy: scenario.policy,
    });
    expect(res.matches).toHaveLength(0);
    expect(res.unmatchedBankIds).toEqual(["b1", "b2"]);
    expect(res.unmatchedGlIds).toEqual(["g1", "g2"]);
  });
});
