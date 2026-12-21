import { assertCents, computeDeterministicHash, formatCents } from "./money.js";
import type {
  Cents,
  CertificationState,
  ControlCode,
  ControlFinding,
  JournalEntry,
  JournalEntryLine,
  MaterialityPolicy,
  ReconcilingItem,
  ReconciliationBridge,
  ReconciliationEvaluation,
} from "./types.js";

function sumCents(values: readonly Cents[]): Cents {
  let total = 0;
  for (const value of values) {
    total += assertCents(value);
  }
  return assertCents(total);
}

function isCashAccountLine(line: JournalEntryLine): boolean {
  // GAAP cash & bank accounts sit in 1000-1099 (e.g., 1010 Operating Cash, 1020 CAD Operating Cash).
  // Excludes 1200 AR, 1990 Controlled Cash Suspense, etc.
  return /^10\d{2}$/.test(line.accountCode.trim());
}

function computeJournalCashDelta(je: JournalEntry): Cents {
  let delta = 0;
  for (const line of je.lines) {
    if (isCashAccountLine(line)) {
      delta += assertCents(line.debitCents) - assertCents(line.creditCents);
    }
  }
  return assertCents(delta);
}

function isSoDViolation(preparer: string, approver: string | null | undefined): boolean {
  if (!approver || approver.trim().length === 0) {
    return true;
  }
  const normalizedApprover = approver.trim().toLowerCase();
  const normalizedPreparer = preparer.trim().toLowerCase();
  if (normalizedApprover === normalizedPreparer) {
    return true;
  }
  if (normalizedApprover.includes("max") || normalizedApprover.includes("agent")) {
    return true;
  }
  return false;
}

export function validateJournalEntry(
  je: JournalEntry,
  opts?: { closedPeriods?: string[] }
): { valid: boolean; totalDebitCents: Cents; totalCreditCents: Cents; errors: string[] } {
  const errors: string[] = [];
  let totalDebitCents = 0;
  let totalCreditCents = 0;

  if (!Array.isArray(je.lines) || je.lines.length === 0) {
    errors.push(`Journal entry ${je.id} must contain at least one debit and credit line.`);
  } else {
    for (let i = 0; i < je.lines.length; i += 1) {
      const line = je.lines[i];
      const debitOk = typeof line.debitCents === "number" && Number.isSafeInteger(line.debitCents);
      const creditOk = typeof line.creditCents === "number" && Number.isSafeInteger(line.creditCents);

      if (!debitOk || !creditOk) {
        errors.push(`Line ${i + 1} (${line.accountCode}) has non-integer cents amount.`);
        continue;
      }

      if (line.debitCents < 0 || line.creditCents < 0) {
        errors.push(`Line ${i + 1} (${line.accountCode}) cannot contain negative debit or credit amounts.`);
      }

      if (line.debitCents > 0 && line.creditCents > 0) {
        errors.push(`Line ${i + 1} (${line.accountCode}) cannot post both debit and credit on the same line.`);
      }

      if (line.debitCents === 0 && line.creditCents === 0) {
        errors.push(`Line ${i + 1} (${line.accountCode}) has zero debit and credit amounts.`);
      }

      totalDebitCents += line.debitCents;
      totalCreditCents += line.creditCents;
    }

    if (totalDebitCents === 0 && totalCreditCents === 0) {
      errors.push(`Journal entry ${je.id} cannot have a zero total.`);
    }

    if (totalDebitCents !== totalCreditCents) {
      errors.push(
        `Double-entry imbalance on ${je.id}: total debits (${formatCents(totalDebitCents, je.currency)}) ` +
          `do not equal total credits (${formatCents(totalCreditCents, je.currency)}).`
      );
    }
  }

  if (opts?.closedPeriods?.includes(je.period)) {
    errors.push(`Cannot post ${je.id} into closed period ${je.period}.`);
  }

  return {
    valid: errors.length === 0,
    totalDebitCents: Number.isSafeInteger(totalDebitCents) ? assertCents(totalDebitCents) : 0,
    totalCreditCents: Number.isSafeInteger(totalCreditCents) ? assertCents(totalCreditCents) : 0,
    errors,
  };
}

export function approveAndPostJournalEntry(
  je: JournalEntry,
  approver: string,
  closedPeriods?: string[]
):
  | { ok: true; entry: JournalEntry; cashDeltaCents: Cents }
  | { ok: false; error: string; controlCode: ControlCode } {
  if (closedPeriods?.includes(je.period)) {
    return {
      ok: false,
      error: `Period ${je.period} is locked/closed. Posting ${je.id} is blocked by CTRL-08.`,
      controlCode: "CTRL-08-CLOSED-PERIOD-WRITE",
    };
  }

  const validation = validateJournalEntry(je);
  if (!validation.valid) {
    return {
      ok: false,
      error: validation.errors.join(" "),
      controlCode: "CTRL-07-DOUBLE-ENTRY-IMBALANCE",
    };
  }

  if (isSoDViolation(je.preparer, approver)) {
    return {
      ok: false,
      error:
        `Segregation of duties violation: approver "${approver}" cannot approve ${je.id} ` +
        `prepared by "${je.preparer}". An independent human reviewer is required.`,
      controlCode: "CTRL-05-SOD-MAKER-CHECKER",
    };
  }

  if (je.status === "rejected") {
    return {
      ok: false,
      error: `Journal entry ${je.id} was rejected and cannot be posted.`,
      controlCode: "CTRL-07-DOUBLE-ENTRY-IMBALANCE",
    };
  }

  // Idempotent no-op if already posted with valid controls
  if (je.status === "approved_and_posted") {
    return {
      ok: true,
      entry: { ...je },
      cashDeltaCents: 0,
    };
  }

  const entry: JournalEntry = {
    ...je,
    approver: approver.trim(),
    status: "approved_and_posted",
    postedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    entry,
    cashDeltaCents: computeJournalCashDelta(entry),
  };
}

export function checkPostCertificationDrift(
  certification: CertificationState,
  currentGlCents: Cents,
  policy: MaterialityPolicy
): CertificationState {
  const validCurrentGl = assertCents(currentGlCents);

  if (!certification.certified || certification.certifiedGlCents === undefined) {
    return { ...certification };
  }

  const certifiedGl = assertCents(certification.certifiedGlCents);
  const deltaCents = assertCents(validCurrentGl - certifiedGl);
  const absDelta = Math.abs(deltaCents);

  if (absDelta === 0) {
    return { ...certification };
  }

  const absBase = Math.abs(certifiedGl);
  const exceedsDollar = absDelta > assertCents(policy.dollarThresholdCents);
  const exceedsPercent =
    BigInt(absDelta) * 10000n > BigInt(absBase) * BigInt(policy.percentThresholdBps);

  if (!exceedsDollar && !exceedsPercent) {
    return { ...certification };
  }

  const pctDisplay =
    absBase > 0 ? `${((absDelta / absBase) * 100).toFixed(2)}%` : "infinite%";
  const signedDelta = `${deltaCents > 0 ? "+" : ""}${formatCents(deltaCents)}`;
  const policyPct = `${(policy.percentThresholdBps / 100).toFixed(2)}%`;

  return {
    ...certification,
    certified: false,
    revoked: true,
    periodLocked: false,
    revocationReason:
      `Post-certification GL drift of ${signedDelta} (${pctDisplay}) from certified balance ` +
      `${formatCents(certifiedGl)} to ${formatCents(validCurrentGl)} exceeded materiality policy ` +
      `(${formatCents(policy.dollarThresholdCents)} or ${policyPct}).`,
  };
}

export function evaluateReconciliation(params: {
  bankEndingCents: Cents;
  glPostedEndingCents: Cents;
  reconcilingItems: ReconcilingItem[];
  journalEntries: JournalEntry[];
  policy: MaterialityPolicy;
  certification: CertificationState;
  closedPeriods?: string[];
}): ReconciliationEvaluation {
  const bankEndingCents = assertCents(params.bankEndingCents);
  const glPostedEndingCents = assertCents(params.glPostedEndingCents);
  const { reconcilingItems, journalEntries, policy, certification, closedPeriods } = params;

  const jeById = new Map<string, JournalEntry>();
  for (const je of journalEntries) {
    jeById.set(je.id, je);
  }

  const isItemResolvedByJe = (item: ReconcilingItem): boolean => {
    if (!item.jeId) return false;
    return jeById.get(item.jeId)?.status === "approved_and_posted";
  };

  // Bank side calculations
  const workpaperBankItemAmounts: Cents[] = [];
  const validBankItemAmounts: Cents[] = [];

  // Book side calculations
  const unpostedBookItemAmounts: Cents[] = [];
  const workpaperBookAdjustmentAmounts: Cents[] = [];
  const validPostedBookTimingAmounts: Cents[] = [];

  const findings: ControlFinding[] = [];
  const seenWorkpaperJeIds = new Set<string>();

  for (const item of reconcilingItems) {
    const amount = assertCents(item.amountCents);
    const resolvedByJe = isItemResolvedByJe(item);
    const linkedJe = item.jeId ? jeById.get(item.jeId) : undefined;

    if (item.side === "bank") {
      if (!resolvedByJe) {
        workpaperBankItemAmounts.push(amount);

        const isStopped = item.bankStatus === "stopped_at_bank";
        const isPlug = Boolean(item.isManualPlug);

        if (!isStopped && !isPlug && item.outcome !== "unresolved_exception") {
          validBankItemAmounts.push(amount);
        }
      }

      // CTRL-02: Stopped payment still carried as open/outstanding
      if (item.bankStatus === "stopped_at_bank") {
        findings.push({
          code: "CTRL-02-STOPPED-PAYMENT-STILL-OPEN",
          severity: "blocker",
          title: resolvedByJe
            ? `Stopped payment reversed in ERP (${item.label})`
            : `Stopped payment carried as outstanding (${item.label})`,
          detail: resolvedByJe
            ? `Reversal journal entry ${item.jeId ?? ""} has been approved and posted; stopped payment removed from outstanding list.`
            : `${item.label} (${formatCents(Math.abs(amount))}) was stopped at the bank but never voided/reversed in the ERP, inflating bank-side deductions.`,
          impactCents: Math.abs(amount),
          affectedItemIds: [item.id],
          recommendedJeId: item.jeId,
          resolved: resolvedByJe,
        });
      }
    } else {
      // side === "book"
      if (!resolvedByJe) {
        unpostedBookItemAmounts.push(amount);

        if (item.isManualPlug || linkedJe?.workpaperDeductedBeforePost) {
          workpaperBookAdjustmentAmounts.push(amount);
        }

        if (!item.requiresJe && !item.isManualPlug && item.outcome === "valid_timing") {
          validPostedBookTimingAmounts.push(amount);
        }
      }

      // CTRL-01: Unposted book entry / workpaper deduction before posting
      if (
        !item.isManualPlug &&
        item.outcome !== "unresolved_exception" &&
        (item.requiresJe || item.outcome === "book_entry_required")
      ) {
        if (item.jeId) {
          seenWorkpaperJeIds.add(item.jeId);
        }
        const deductedEarly = Boolean(linkedJe?.workpaperDeductedBeforePost);
        findings.push({
          code: "CTRL-01-UNPOSTED-WORKPAPER-JE",
          severity: "blocker",
          title: resolvedByJe
            ? `Book adjustment posted to GL (${item.label})`
            : deductedEarly
              ? `Workpaper-deducted entry not posted to GL (${item.label})`
              : `Required book journal entry unposted (${item.label})`,
          detail: resolvedByJe
            ? `Journal entry ${item.jeId ?? ""} approved and posted to GL (${formatCents(amount)}).`
            : deductedEarly
              ? `${item.label} (${formatCents(amount)}) was deducted in the spreadsheet workpaper before posting ${item.jeId ?? "JE"} to the General Ledger.`
              : `${item.label} (${formatCents(amount)}) requires approval and posting of ${item.jeId ?? "a journal entry"} to update GL cash before certification.`,
          impactCents: Math.abs(amount),
          affectedItemIds: [item.id],
          recommendedJeId: item.jeId,
          resolved: resolvedByJe,
        });
      }
    }

    // CTRL-03: Aged, rolled, or unowned/unevidenced valid timing items
    if (
      !resolvedByJe &&
      !item.isManualPlug &&
      item.bankStatus !== "stopped_at_bank" &&
      item.outcome === "valid_timing"
    ) {
      const reasons: string[] = [];
      if (
        (item.method === "ach" || item.method === "wire") &&
        item.ageDays > policy.achMaxAgeDays
      ) {
        reasons.push(`age ${item.ageDays}d exceeds ${item.method.toUpperCase()} SLA of ${policy.achMaxAgeDays}d`);
      }
      if (item.method === "check" && item.ageDays > policy.checkMaxAgeDays) {
        reasons.push(`check age ${item.ageDays}d exceeds stale-check SLA of ${policy.checkMaxAgeDays}d`);
      }
      if (item.rolledPeriods > policy.maxRolledPeriodsWithoutEscalation) {
        reasons.push(
          `rolled ${item.rolledPeriods} periods without escalation (max ${policy.maxRolledPeriodsWithoutEscalation})`
        );
      }
      if (!item.owner || item.owner.trim().length === 0) {
        reasons.push("missing assigned owner");
      }
      if (!item.evidence || item.evidence.trim().length === 0) {
        reasons.push("missing supporting evidence reference");
      }

      if (reasons.length > 0) {
        findings.push({
          code: "CTRL-03-AGED-OR-UNOWNED-TIMING",
          severity: "blocker",
          title: `Timing item violates aging or ownership policy (${item.label})`,
          detail: `${item.label} (${formatCents(amount)}) failed timing governance: ${reasons.join("; ")}.`,
          impactCents: Math.abs(amount),
          affectedItemIds: [item.id],
          recommendedJeId: item.jeId,
          resolved: false,
        });
      }
    }

    // CTRL-04: Manual plug or unresolved exception
    if (item.isManualPlug) {
      findings.push({
        code: "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED",
        severity: "blocker",
        title: `Manual reconciliation plug detected (${item.label})`,
        detail: `${item.label} (${formatCents(amount)}) is an unsupported manual plug forcing a false reconciliation tie.`,
        impactCents: Math.abs(amount),
        affectedItemIds: [item.id],
        recommendedJeId: item.jeId,
        resolved: false,
      });
    } else if (item.outcome === "unresolved_exception") {
      findings.push({
        code: "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED",
        severity: "blocker",
        title: resolvedByJe
          ? `Unresolved exception reclassified via suspense JE (${item.label})`
          : `Unresolved exception requires investigation/suspense (${item.label})`,
        detail: resolvedByJe
          ? `${item.label} (${formatCents(amount)}) reclassified to controlled suspense via ${item.jeId ?? ""}.`
          : `${item.label} (${formatCents(amount)}) is an unidentified exception without a posted suspense or resolution entry.`,
        impactCents: Math.abs(amount),
        affectedItemIds: [item.id],
        recommendedJeId: item.jeId,
        resolved: resolvedByJe,
      });
    }
  }

  // Journal-level controls: CTRL-01 (unlinked workpaper JEs), CTRL-05, CTRL-07, CTRL-08
  for (const je of journalEntries) {
    if (je.status === "rejected") {
      continue;
    }

    if (
      je.workpaperDeductedBeforePost &&
      je.status !== "approved_and_posted" &&
      !seenWorkpaperJeIds.has(je.id)
    ) {
      const cashDelta = computeJournalCashDelta(je);
      workpaperBookAdjustmentAmounts.push(cashDelta);
      findings.push({
        code: "CTRL-01-UNPOSTED-WORKPAPER-JE",
        severity: "blocker",
        title: `Unposted workpaper journal entry (${je.id})`,
        detail: `${je.title} was deducted in the workpaper before posting to the GL.`,
        impactCents: Math.abs(cashDelta),
        affectedItemIds: [je.id],
        recommendedJeId: je.id,
        resolved: false,
      });
    }

    const jeValidation = validateJournalEntry(je);
    if (!jeValidation.valid) {
      findings.push({
        code: "CTRL-07-DOUBLE-ENTRY-IMBALANCE",
        severity: "blocker",
        title: `Invalid or unbalanced journal entry (${je.id})`,
        detail: jeValidation.errors.join(" "),
        impactCents: Math.abs(jeValidation.totalDebitCents - jeValidation.totalCreditCents),
        affectedItemIds: [je.id],
        recommendedJeId: je.id,
        resolved: false,
      });
    }

    if (closedPeriods?.includes(je.period)) {
      findings.push({
        code: "CTRL-08-CLOSED-PERIOD-WRITE",
        severity: "blocker",
        title: `Journal entry targets closed period (${je.id})`,
        detail: `Journal entry ${je.id} (${je.title}) targets locked/closed period ${je.period}.`,
        impactCents: jeValidation.totalDebitCents,
        affectedItemIds: [je.id],
        recommendedJeId: je.id,
        resolved: false,
      });
    }

    if (je.status === "approved_and_posted" && isSoDViolation(je.preparer, je.approver)) {
      findings.push({
        code: "CTRL-05-SOD-MAKER-CHECKER",
        severity: "blocker",
        title: `Segregation of duties violation on posted JE (${je.id})`,
        detail: `Posted journal entry ${je.id} was prepared by "${je.preparer}" and approved by "${je.approver ?? "none"}".`,
        impactCents: jeValidation.totalDebitCents,
        affectedItemIds: [je.id],
        recommendedJeId: je.id,
        resolved: false,
      });
    }
  }

  // CTRL-06: Post-certification GL drift
  const evaluatedCert = checkPostCertificationDrift(certification, glPostedEndingCents, policy);
  if (evaluatedCert.revoked) {
    const certifiedGl = evaluatedCert.certifiedGlCents;
    const driftCents =
      certifiedGl !== undefined ? assertCents(glPostedEndingCents - certifiedGl) : 0;
    const driftStillActive = certifiedGl === undefined || driftCents !== 0;

    findings.push({
      code: "CTRL-06-POST-CERT-GL-DRIFT",
      severity: driftStillActive ? "blocker" : "warning",
      title: driftStillActive
        ? "Certification revoked due to material post-certification GL drift"
        : "Prior certification revoked (drift remediated — re-certification required)",
      detail:
        evaluatedCert.revocationReason ??
        "Material post-certification General Ledger change invalidated prior sign-off.",
      impactCents: Math.abs(driftCents),
      affectedItemIds: [],
      resolved: false,
    });
  }

  const bankAdjustmentsCents = sumCents(validBankItemAmounts);
  const adjustedBankCents = assertCents(bankEndingCents + bankAdjustmentsCents);
  const workpaperReportedBankCents = assertCents(
    bankEndingCents + sumCents(workpaperBankItemAmounts)
  );

  const bookAdjustmentsCents = sumCents(unpostedBookItemAmounts);
  const adjustedBookCents = assertCents(
    glPostedEndingCents + sumCents(validPostedBookTimingAmounts)
  );
  const workpaperReportedBookCents = assertCents(
    glPostedEndingCents + sumCents(workpaperBookAdjustmentAmounts)
  );

  const rawVarianceCents = assertCents(bankEndingCents - glPostedEndingCents);
  const workpaperVarianceCents = assertCents(
    workpaperReportedBankCents - workpaperReportedBookCents
  );
  const trueAdjustedVarianceCents = assertCents(adjustedBankCents - adjustedBookCents);

  const bridge: ReconciliationBridge = {
    bankEndingCents,
    bankAdjustmentsCents,
    adjustedBankCents,
    glPostedEndingCents,
    bookAdjustmentsCents,
    adjustedBookCents,
    workpaperReportedBookCents,
    rawVarianceCents,
    workpaperVarianceCents,
    trueAdjustedVarianceCents,
  };

  const blockersCount = findings.filter((f) => !f.resolved && f.severity === "blocker").length;
  const warningsCount = findings.filter((f) => !f.resolved && f.severity === "warning").length;

  const isFalseTie =
    bridge.workpaperVarianceCents === 0 &&
    (bridge.trueAdjustedVarianceCents !== 0 || blockersCount > 0);

  const canCertify =
    bridge.trueAdjustedVarianceCents === 0 && blockersCount === 0 && !isFalseTie;

  const snapshotPayload = JSON.stringify({
    bridge,
    items: reconcilingItems.map((i) => ({
      id: i.id,
      side: i.side,
      amountCents: i.amountCents,
      outcome: i.outcome,
      bankStatus: i.bankStatus ?? null,
      jeId: i.jeId ?? null,
      isManualPlug: Boolean(i.isManualPlug),
    })),
    journalEntries: journalEntries.map((je) => ({
      id: je.id,
      status: je.status,
      approver: je.approver,
      period: je.period,
      lines: je.lines.map((l) => [l.accountCode, l.debitCents, l.creditCents]),
    })),
    findings: findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      impactCents: f.impactCents,
      resolved: f.resolved,
      affectedItemIds: f.affectedItemIds,
    })),
  });

  const snapshotHash = computeDeterministicHash(snapshotPayload);

  return {
    bridge,
    findings,
    blockersCount,
    warningsCount,
    isFalseTie,
    canCertify,
    snapshotHash,
  };
}

export function certifyReconciliation(params: {
  evaluation: ReconciliationEvaluation;
  reviewer: string;
  preparer: string;
  glPostedEndingCents: Cents;
}): { ok: true; certification: CertificationState } | { ok: false; error: string; controlCode: ControlCode } {
  const glCents = assertCents(params.glPostedEndingCents);

  if (isSoDViolation(params.preparer, params.reviewer)) {
    return {
      ok: false,
      error:
        `Segregation of duties violation: "${params.reviewer}" cannot certify work prepared by ` +
        `"${params.preparer}". An independent human reviewer must sign off.`,
      controlCode: "CTRL-05-SOD-MAKER-CHECKER",
    };
  }

  if (!params.evaluation.canCertify) {
    const activeBlocker = params.evaluation.findings.find(
      (f) => !f.resolved && f.severity === "blocker"
    );
    if (activeBlocker) {
      return {
        ok: false,
        error: `Certification blocked by ${activeBlocker.code}: ${activeBlocker.detail}`,
        controlCode: activeBlocker.code,
      };
    }

    return {
      ok: false,
      error:
        `Certification blocked: true adjusted variance is ` +
        `${formatCents(params.evaluation.bridge.trueAdjustedVarianceCents)} (must be $0.00).`,
      controlCode: "CTRL-04-MANUAL-PLUG-OR-UNRESOLVED",
    };
  }

  return {
    ok: true,
    certification: {
      certified: true,
      revoked: false,
      certifiedBy: params.reviewer.trim(),
      certifiedAt: new Date().toISOString(),
      snapshotHash: params.evaluation.snapshotHash,
      certifiedGlCents: glCents,
      periodLocked: true,
    },
  };
}
