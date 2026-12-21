import { assertCents, convertCents, formatCents } from "./money.js";
import type {
  BankTransaction,
  Cents,
  EntityId,
  GlTransaction,
  MatchGroup,
  MatchingResult,
  MaterialityPolicy,
  NormalizationAuditEntry,
} from "./types.js";

interface NormalizedBank {
  tx: BankTransaction;
  currency: string;
  reference: string;
  refKey: string;
  eligible: boolean;
}

interface NormalizedGl {
  tx: GlTransaction;
  currency: string;
  reference: string;
  refKey: string;
  eligible: boolean;
}

function parseIsoDateMs(iso: string): number {
  const [y, m, d] = iso.split("-").map((part) => Number.parseInt(part, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return 0;
  }
  return Date.UTC(y, m - 1, d);
}

function daysApart(isoA: string, isoB: string): number {
  const diffMs = Math.abs(parseIsoDateMs(isoA) - parseIsoDateMs(isoB));
  return Math.round(diffMs / 86_400_000);
}

function toUsdCents(
  amountCents: Cents,
  currency: string,
  fxRatesToUsdBps?: Record<string, number>
): Cents | null {
  if (currency === "USD") {
    return assertCents(amountCents);
  }
  const rate = fxRatesToUsdBps?.[currency];
  if (rate === undefined) {
    return null;
  }
  return convertCents(amountCents, rate).convertedCents;
}

function sumAmounts(values: readonly Cents[]): Cents {
  let total = 0;
  for (const v of values) {
    total += assertCents(v);
  }
  return assertCents(total);
}

/**
 * Finds a unique subset of candidate GL transactions summing to targetCents (within tolerance).
 * Returns null if 0 or >1 subsets match so deterministic matching never guesses on ambiguous ties.
 */
function findUniqueSubsetSum(
  candidates: readonly NormalizedGl[],
  targetCents: Cents,
  toleranceCents: Cents
): NormalizedGl[] | null {
  if (candidates.length < 2 || candidates.length > 12) {
    return null;
  }

  let found: NormalizedGl[] | null = null;
  let matchCount = 0;

  const totalMasks = 1 << candidates.length;
  for (let mask = 1; mask < totalMasks; mask += 1) {
    let bits = 0;
    let sum = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        bits += 1;
        sum += candidates[i].tx.amountCents;
      }
    }
    if (bits < 2) continue;
    if (Math.abs(sum - targetCents) <= toleranceCents) {
      matchCount += 1;
      if (matchCount > 1) {
        return null; // Ambiguous — do not guess
      }
      const subset: NormalizedGl[] = [];
      for (let i = 0; i < candidates.length; i += 1) {
        if ((mask & (1 << i)) !== 0) {
          subset.push(candidates[i]);
        }
      }
      found = subset;
    }
  }

  return found;
}

export function runDeterministicMatching(params: {
  bankTransactions: BankTransaction[];
  glTransactions: GlTransaction[];
  policy: MaterialityPolicy;
  fxRatesToUsdBps?: Record<string, number>;
}): MatchingResult {
  const { bankTransactions, glTransactions, policy, fxRatesToUsdBps } = params;
  const roundingTolerance = assertCents(policy.roundingToleranceCents);

  const normalizations: NormalizationAuditEntry[] = [];
  const matches: MatchGroup[] = [];
  const usedBankIds = new Set<string>();
  const usedGlIds = new Set<string>();

  let matchSeq = 1;
  const nextMatchId = (): string => {
    const id = `MATCH-${String(matchSeq).padStart(3, "0")}`;
    matchSeq += 1;
    return id;
  };

  // Stage 0: Deterministic Normalization & Audit Logging
  const normBanks: NormalizedBank[] = bankTransactions.map((tx) => {
    assertCents(tx.amountCents);
    const trimmedCurrency = tx.rawCurrency.trim().toUpperCase();
    if (trimmedCurrency !== tx.rawCurrency) {
      normalizations.push({
        recordId: tx.id,
        source: "bank",
        field: "rawCurrency",
        before: tx.rawCurrency,
        after: trimmedCurrency,
        reason:
          tx.rawCurrency !== tx.rawCurrency.trim()
            ? "Trimmed whitespace from currency code before deterministic matching"
            : "Normalized currency code to uppercase ISO-4217",
      });
    }

    const trimmedRef = tx.reference.trim();
    if (trimmedRef !== tx.reference) {
      normalizations.push({
        recordId: tx.id,
        source: "bank",
        field: "reference",
        before: tx.reference,
        after: trimmedRef,
        reason: "Trimmed whitespace from bank reference",
      });
    }

    return {
      tx,
      currency: trimmedCurrency,
      reference: trimmedRef,
      refKey: trimmedRef.toUpperCase(),
      // Stopped payments never cleared the bank and must never auto-match ERP payments
      eligible: tx.status !== "stopped_at_bank",
    };
  });

  const normGls: NormalizedGl[] = glTransactions.map((tx) => {
    assertCents(tx.amountCents);
    const trimmedCurrency = tx.rawCurrency.trim().toUpperCase();
    if (trimmedCurrency !== tx.rawCurrency) {
      normalizations.push({
        recordId: tx.id,
        source: "gl",
        field: "rawCurrency",
        before: tx.rawCurrency,
        after: trimmedCurrency,
        reason:
          tx.rawCurrency !== tx.rawCurrency.trim()
            ? "Trimmed whitespace from currency code before deterministic matching"
            : "Normalized currency code to uppercase ISO-4217",
      });
    }

    const trimmedRef = tx.reference.trim();
    if (trimmedRef !== tx.reference) {
      normalizations.push({
        recordId: tx.id,
        source: "gl",
        field: "reference",
        before: tx.reference,
        after: trimmedRef,
        reason: "Trimmed whitespace from GL reference",
      });
    }

    return {
      tx,
      currency: trimmedCurrency,
      reference: trimmedRef,
      refKey: trimmedRef.toUpperCase(),
      eligible: tx.erpStatus === "posted",
    };
  });

  // Sort copies deterministically by date then id so results are order-independent
  const sortedBanks = [...normBanks].sort(
    (a, b) => a.tx.date.localeCompare(b.tx.date) || a.tx.id.localeCompare(b.tx.id)
  );
  const sortedGls = [...normGls].sort(
    (a, b) => a.tx.postingDate.localeCompare(b.tx.postingDate) || a.tx.id.localeCompare(b.tx.id)
  );

  // Pass 1: 1:1 Exact Same-Currency Reference & Amount Match
  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id) || bank.refKey.length === 0) {
      continue;
    }

    const exactGl = sortedGls.find(
      (gl) =>
        gl.eligible &&
        !usedGlIds.has(gl.tx.id) &&
        gl.tx.entityId === bank.tx.entityId &&
        gl.currency === bank.currency &&
        gl.refKey === bank.refKey &&
        gl.tx.amountCents === bank.tx.amountCents &&
        daysApart(bank.tx.date, gl.tx.postingDate) <= 15
    );

    if (exactGl) {
      usedBankIds.add(bank.tx.id);
      usedGlIds.add(exactGl.tx.id);
      matches.push({
        id: nextMatchId(),
        cardinality: "1:1",
        ruleName: "1:1 Exact Reference & Amount",
        entityId: bank.tx.entityId,
        bankIds: [bank.tx.id],
        glIds: [exactGl.tx.id],
        bankTotalCents: bank.tx.amountCents,
        glTotalCents: exactGl.tx.amountCents,
        feeCents: 0,
        fxVarianceCents: 0,
        roundingCents: 0,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          `Exact 1:1 match on reference ${bank.reference} (${bank.currency}) for ` +
          `${formatCents(bank.tx.amountCents, bank.currency === "CAD" ? "CAD" : "USD")}.`,
      });
    }
  }

  // Pass 2: 1:N Batch / Split Settlement (1 Bank Line -> N GL Lines)
  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id) || bank.refKey.length === 0) {
      continue;
    }

    // If multiple unmatched banks share this exact reference, defer to Pass 4 (M:N)
    const siblingBanks = sortedBanks.filter(
      (b) =>
        b.eligible &&
        !usedBankIds.has(b.tx.id) &&
        b.tx.entityId === bank.tx.entityId &&
        b.currency === bank.currency &&
        b.refKey === bank.refKey
    );
    if (siblingBanks.length > 1) {
      continue;
    }

    const refCandidates = sortedGls.filter(
      (gl) =>
        gl.eligible &&
        !usedGlIds.has(gl.tx.id) &&
        gl.tx.entityId === bank.tx.entityId &&
        gl.currency === bank.currency &&
        (gl.refKey === bank.refKey || gl.refKey.startsWith(`${bank.refKey}-`))
    );

    if (refCandidates.length < 2) {
      continue;
    }

    const allSum = sumAmounts(refCandidates.map((g) => g.tx.amountCents));
    let matchedGls: NormalizedGl[] | null = null;
    let feeCents = 0;

    if (Math.abs(allSum - bank.tx.amountCents) <= roundingTolerance) {
      matchedGls = refCandidates;
    } else if (
      (bank.tx.method === "card_payout" || bank.tx.sourceSystem === "Stripe") &&
      allSum > bank.tx.amountCents &&
      allSum > 0
    ) {
      // Support 1 Bank Payout matching N GL gross charges/refunds minus processor fee (<= 5%)
      const impliedFee = allSum - bank.tx.amountCents;
      if (BigInt(impliedFee) * 10000n <= BigInt(allSum) * 500n) {
        matchedGls = refCandidates;
        feeCents = -assertCents(impliedFee);
      }
    } else {
      matchedGls = findUniqueSubsetSum(refCandidates, bank.tx.amountCents, roundingTolerance);
    }

    if (matchedGls && matchedGls.length >= 2) {
      usedBankIds.add(bank.tx.id);
      for (const gl of matchedGls) {
        usedGlIds.add(gl.tx.id);
      }

      const glTotalCents = sumAmounts(matchedGls.map((g) => g.tx.amountCents));
      const roundingCents =
        feeCents === 0 ? assertCents(bank.tx.amountCents - glTotalCents) : 0;

      matches.push({
        id: nextMatchId(),
        cardinality: "1:N",
        ruleName: feeCents !== 0 ? "1:N Fee-Netted Payout Settlement" : "1:N Batch Reference Settlement",
        entityId: bank.tx.entityId,
        bankIds: [bank.tx.id],
        glIds: matchedGls.map((g) => g.tx.id),
        bankTotalCents: bank.tx.amountCents,
        glTotalCents,
        feeCents,
        fxVarianceCents: 0,
        roundingCents,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          feeCents !== 0
            ? `1 bank payout (${formatCents(bank.tx.amountCents)}) matched to ${matchedGls.length} GL entries ` +
              `(${formatCents(glTotalCents)}) with processor fee ${formatCents(feeCents)} on ref ${bank.reference}.`
            : `1 bank batch (${formatCents(bank.tx.amountCents)}) matched deterministically to ` +
              `${matchedGls.length} GL lines summing to ${formatCents(glTotalCents)} on ref ${bank.reference}.`,
      });
    }
  }

  // Pass 3: M:1 Processor Split Payout / Multi-Bank to Single GL Settlement
  for (const gl of sortedGls) {
    if (!gl.eligible || usedGlIds.has(gl.tx.id) || gl.refKey.length === 0) {
      continue;
    }

    // If multiple unmatched GLs share this exact reference, defer to Pass 4 (M:N)
    const siblingGls = sortedGls.filter(
      (g) =>
        g.eligible &&
        !usedGlIds.has(g.tx.id) &&
        g.tx.entityId === gl.tx.entityId &&
        g.currency === gl.currency &&
        g.refKey === gl.refKey
    );
    if (siblingGls.length > 1) {
      continue;
    }

    const bankCandidates = sortedBanks.filter(
      (b) =>
        b.eligible &&
        !usedBankIds.has(b.tx.id) &&
        b.tx.entityId === gl.tx.entityId &&
        b.currency === gl.currency &&
        (b.refKey === gl.refKey || b.refKey.startsWith(`${gl.refKey}-`))
    );

    if (bankCandidates.length < 2) {
      continue;
    }

    const bankTotalCents = sumAmounts(bankCandidates.map((b) => b.tx.amountCents));
    const hasExplicitFeeLine = bankCandidates.some((b) => b.tx.method === "fee");
    const isCardOrStripe =
      gl.tx.method === "card_payout" ||
      bankCandidates.some((b) => b.tx.sourceSystem === "Stripe" || b.tx.method === "card_payout");

    let matched = false;
    let feeCents = 0;
    let roundingCents = 0;

    if (Math.abs(bankTotalCents - gl.tx.amountCents) <= roundingTolerance) {
      matched = true;
      roundingCents = assertCents(bankTotalCents - gl.tx.amountCents);
      if (hasExplicitFeeLine) {
        feeCents = sumAmounts(
          bankCandidates.filter((b) => b.tx.method === "fee").map((b) => b.tx.amountCents)
        );
      }
    } else if (isCardOrStripe && bankTotalCents > 0 && bankTotalCents > gl.tx.amountCents) {
      const impliedFee = assertCents(bankTotalCents - gl.tx.amountCents);
      // Deterministic processor fee window (up to 5.00% of gross settlement)
      if (BigInt(impliedFee) * 10000n <= BigInt(bankTotalCents) * 500n) {
        matched = true;
        feeCents = -impliedFee;
      }
    }

    if (matched) {
      usedGlIds.add(gl.tx.id);
      for (const b of bankCandidates) {
        usedBankIds.add(b.tx.id);
      }

      matches.push({
        id: nextMatchId(),
        cardinality: "M:1",
        ruleName:
          feeCents !== 0
            ? "M:1 Processor Payout & Fee-Netted Settlement"
            : "M:1 Multi-Deposit Settlement",
        entityId: gl.tx.entityId,
        bankIds: bankCandidates.map((b) => b.tx.id),
        glIds: [gl.tx.id],
        bankTotalCents,
        glTotalCents: gl.tx.amountCents,
        feeCents,
        fxVarianceCents: 0,
        roundingCents,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          feeCents !== 0
            ? `${bankCandidates.length} processor lines (${formatCents(bankTotalCents)} gross) ` +
              `net of ${formatCents(feeCents)} processing fee matched to 1 payout deposit ` +
              `(${formatCents(gl.tx.amountCents)}) on ref ${gl.reference}.`
            : `${bankCandidates.length} bank lines (${formatCents(bankTotalCents)}) matched to 1 GL ` +
              `settlement (${formatCents(gl.tx.amountCents)}) on ref ${gl.reference}.`,
      });
    }
  }

  // Pass 4: M:N Multi-Settlement / Intercompany Batch Clearing
  const mnGroups = new Map<
    string,
    { entityId: EntityId; currency: string; reference: string; banks: NormalizedBank[]; gls: NormalizedGl[] }
  >();

  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id) || bank.refKey.length === 0) continue;
    const key = `${bank.tx.entityId}|${bank.currency}|${bank.refKey}`;
    const existing = mnGroups.get(key) ?? {
      entityId: bank.tx.entityId,
      currency: bank.currency,
      reference: bank.reference,
      banks: [],
      gls: [],
    };
    existing.banks.push(bank);
    mnGroups.set(key, existing);
  }

  for (const gl of sortedGls) {
    if (!gl.eligible || usedGlIds.has(gl.tx.id) || gl.refKey.length === 0) continue;
    const key = `${gl.tx.entityId}|${gl.currency}|${gl.refKey}`;
    const existing = mnGroups.get(key);
    if (existing) {
      existing.gls.push(gl);
    }
  }

  for (const group of mnGroups.values()) {
    if (group.banks.length < 2 || group.gls.length < 2) {
      continue;
    }
    const bankTotalCents = sumAmounts(group.banks.map((b) => b.tx.amountCents));
    const glTotalCents = sumAmounts(group.gls.map((g) => g.tx.amountCents));
    const diff = assertCents(bankTotalCents - glTotalCents);

    if (Math.abs(diff) <= roundingTolerance) {
      for (const b of group.banks) usedBankIds.add(b.tx.id);
      for (const g of group.gls) usedGlIds.add(g.tx.id);

      matches.push({
        id: nextMatchId(),
        cardinality: "M:N",
        ruleName: "M:N Multi-Settlement Batch Clearing",
        entityId: group.entityId,
        bankIds: group.banks.map((b) => b.tx.id),
        glIds: group.gls.map((g) => g.tx.id),
        bankTotalCents,
        glTotalCents,
        feeCents: 0,
        fxVarianceCents: 0,
        roundingCents: diff,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          `${group.banks.length} bank lines (${formatCents(bankTotalCents)}) cleared deterministically ` +
          `against ${group.gls.length} GL lines (${formatCents(glTotalCents)}) on batch ref ${group.reference}.`,
      });
    }
  }

  // Pass 5: 1:1 Penny Rounding Tolerance Match (same currency & reference)
  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id) || bank.refKey.length === 0) {
      continue;
    }

    const roundingGl = sortedGls.find((gl) => {
      if (!gl.eligible || usedGlIds.has(gl.tx.id)) return false;
      if (gl.tx.entityId !== bank.tx.entityId || gl.currency !== bank.currency) return false;
      if (gl.refKey !== bank.refKey) return false;
      const diff = Math.abs(bank.tx.amountCents - gl.tx.amountCents);
      return diff > 0 && diff <= roundingTolerance;
    });

    if (roundingGl) {
      usedBankIds.add(bank.tx.id);
      usedGlIds.add(roundingGl.tx.id);
      const roundingCents = assertCents(bank.tx.amountCents - roundingGl.tx.amountCents);

      matches.push({
        id: nextMatchId(),
        cardinality: "1:1",
        ruleName: "1:1 Rounding Tolerance Match",
        entityId: bank.tx.entityId,
        bankIds: [bank.tx.id],
        glIds: [roundingGl.tx.id],
        bankTotalCents: bank.tx.amountCents,
        glTotalCents: roundingGl.tx.amountCents,
        feeCents: 0,
        fxVarianceCents: 0,
        roundingCents,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          `Matched ref ${bank.reference} within ${formatCents(roundingTolerance)} rounding tolerance ` +
          `(bank ${formatCents(bank.tx.amountCents)} vs GL ${formatCents(roundingGl.tx.amountCents)}, ` +
          `rounding variance ${formatCents(roundingCents)}).`,
      });
    }
  }

  // Pass 6: 1:1 Cross-Currency FX Spot-Rate Match
  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id) || bank.refKey.length === 0) {
      continue;
    }

    const bankUsd = toUsdCents(bank.tx.amountCents, bank.currency, fxRatesToUsdBps);
    if (bankUsd === null) continue;

    const fxGl = sortedGls.find((gl) => {
      if (!gl.eligible || usedGlIds.has(gl.tx.id)) return false;
      if (gl.tx.entityId !== bank.tx.entityId) return false;
      if (gl.currency === bank.currency) return false;
      if (gl.refKey !== bank.refKey) return false;

      const glUsd = toUsdCents(gl.tx.amountCents, gl.currency, fxRatesToUsdBps);
      if (glUsd === null) return false;
      if ((bankUsd >= 0) !== (glUsd >= 0)) return false;

      const absFxDiff = Math.abs(bankUsd - glUsd);
      // Guardrail: deterministic FX spot drift must stay within 10% band
      return BigInt(absFxDiff) * 10000n <= BigInt(Math.abs(glUsd)) * 1000n;
    });

    if (fxGl) {
      const glUsd = toUsdCents(fxGl.tx.amountCents, fxGl.currency, fxRatesToUsdBps);
      if (glUsd !== null) {
        usedBankIds.add(bank.tx.id);
        usedGlIds.add(fxGl.tx.id);
        const fxVarianceCents = assertCents(bankUsd - glUsd);

        matches.push({
          id: nextMatchId(),
          cardinality: "1:1",
          ruleName: "1:1 Cross-Currency FX Spot Match",
          entityId: bank.tx.entityId,
          bankIds: [bank.tx.id],
          glIds: [fxGl.tx.id],
          bankTotalCents: bankUsd,
          glTotalCents: glUsd,
          feeCents: 0,
          fxVarianceCents,
          roundingCents: 0,
          netResidualCents: 0,
          confidence: 1.0,
          deterministic: true,
          explanation:
            `Cross-currency match on ref ${bank.reference}: ${bank.currency} ` +
            `${formatCents(bank.tx.amountCents, bank.currency === "CAD" ? "CAD" : "USD")} -> ` +
            `${formatCents(bankUsd)} USD vs GL ${formatCents(glUsd)} USD ` +
            `(realized FX variance ${formatCents(fxVarianceCents)}).`,
        });
      }
    }
  }

  // Pass 7: 1:1 Unique Exact Amount + Method + Date Window Fallback (no guessing on ties)
  for (const bank of sortedBanks) {
    if (!bank.eligible || usedBankIds.has(bank.tx.id)) {
      continue;
    }

    const matchingGls = sortedGls.filter(
      (gl) =>
        gl.eligible &&
        !usedGlIds.has(gl.tx.id) &&
        gl.tx.entityId === bank.tx.entityId &&
        gl.currency === bank.currency &&
        gl.tx.method === bank.tx.method &&
        gl.tx.amountCents === bank.tx.amountCents &&
        daysApart(bank.tx.date, gl.tx.postingDate) <= 3
    );

    if (matchingGls.length !== 1) {
      continue;
    }

    const candidateGl = matchingGls[0];
    const competingBanks = sortedBanks.filter(
      (b) =>
        b.eligible &&
        !usedBankIds.has(b.tx.id) &&
        b.tx.entityId === candidateGl.tx.entityId &&
        b.currency === candidateGl.currency &&
        b.tx.method === candidateGl.tx.method &&
        b.tx.amountCents === candidateGl.tx.amountCents &&
        daysApart(b.tx.date, candidateGl.tx.postingDate) <= 3
    );

    if (competingBanks.length === 1) {
      usedBankIds.add(bank.tx.id);
      usedGlIds.add(candidateGl.tx.id);
      matches.push({
        id: nextMatchId(),
        cardinality: "1:1",
        ruleName: "1:1 Unique Amount & Date Window",
        entityId: bank.tx.entityId,
        bankIds: [bank.tx.id],
        glIds: [candidateGl.tx.id],
        bankTotalCents: bank.tx.amountCents,
        glTotalCents: candidateGl.tx.amountCents,
        feeCents: 0,
        fxVarianceCents: 0,
        roundingCents: 0,
        netResidualCents: 0,
        confidence: 1.0,
        deterministic: true,
        explanation:
          `Unique 1:1 match by exact amount (${formatCents(bank.tx.amountCents)}), ` +
          `payment method (${bank.tx.method}), and 3-day settlement window.`,
      });
    }
  }

  const unmatchedBankIds = bankTransactions
    .filter((tx) => !usedBankIds.has(tx.id))
    .map((tx) => tx.id);

  const unmatchedGlIds = glTransactions
    .filter((tx) => !usedGlIds.has(tx.id))
    .map((tx) => tx.id);

  const totalRecords = bankTransactions.length + glTransactions.length;
  const matchedRecords = usedBankIds.size + usedGlIds.size;
  const matchRatePct =
    totalRecords === 0 ? 100 : Math.round((matchedRecords / totalRecords) * 10000) / 100;

  return {
    normalizations,
    matches,
    unmatchedBankIds,
    unmatchedGlIds,
    totalRecords,
    matchedRecords,
    matchRatePct,
  };
}
