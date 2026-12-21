import { useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  GitMerge,
  Sparkles,
} from "lucide-react";
import { formatCents } from "@core/accounting/index";
import type { BankTransaction, GlTransaction, MatchCardinality } from "@core/accounting/types";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  escalateUnmatchedTransaction,
  selectMatchingResult,
  selectScenario,
  selectScenarioAction,
} from "../store/closeSlice";

type CardinalityFilter = "ALL" | MatchCardinality;

export function MatchingView() {
  const dispatch = useAppDispatch();
  const scenario = useAppSelector(selectScenario);
  const matching = useAppSelector(selectMatchingResult);

  const [cardinalityFilter, setCardinalityFilter] = useState<CardinalityFilter>("ALL");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const bankById = useMemo(() => {
    const map = new Map<string, BankTransaction>();
    for (const tx of scenario.bankTransactions) map.set(tx.id, tx);
    return map;
  }, [scenario.bankTransactions]);

  const glById = useMemo(() => {
    const map = new Map<string, GlTransaction>();
    for (const tx of scenario.glTransactions) map.set(tx.id, tx);
    return map;
  }, [scenario.glTransactions]);

  const cardinalityCounts = useMemo(() => {
    const counts: Record<MatchCardinality, number> = {
      "1:1": 0,
      "1:N": 0,
      "M:1": 0,
      "M:N": 0,
    };
    for (const group of matching.matches) {
      counts[group.cardinality] += 1;
    }
    return counts;
  }, [matching.matches]);

  const filteredMatches = useMemo(() => {
    if (cardinalityFilter === "ALL") return matching.matches;
    return matching.matches.filter((m) => m.cardinality === cardinalityFilter);
  }, [matching.matches, cardinalityFilter]);

  const unmatchedBank = useMemo(
    () =>
      matching.unmatchedBankIds
        .map((id) => bankById.get(id))
        .filter((tx): tx is BankTransaction => Boolean(tx)),
    [matching.unmatchedBankIds, bankById]
  );

  const unmatchedGl = useMemo(
    () =>
      matching.unmatchedGlIds
        .map((id) => glById.get(id))
        .filter((tx): tx is GlTransaction => Boolean(tx)),
    [matching.unmatchedGlIds, glById]
  );

  const isGroupExpanded = (id: string, index: number) => {
    if (id in expandedIds) return expandedIds[id];
    return index < 2;
  };

  const toggleExpand = (id: string, current: boolean) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !current }));
  };

  const unmatchedCount = unmatchedBank.length + unmatchedGl.length;

  return (
    <div className="stack-md">
      {/* Header */}
      <div className="view-header">
        <div>
          <div className="view-eyebrow">
            <GitMerge size={13} />
            Deterministic Multi-Way Matching • {scenario.shortLabel}
          </div>
          <h1 className="view-title">Transaction Matching &amp; Normalization</h1>
          <p className="view-subtitle">
            Integer-cent multi-way matching across 1:1, 1:N, M:1, and M:N groups with pre-match
            currency sanitization, processor fee netting, FX variance decomposition, and penny
            rounding tolerance.
          </p>
        </div>
        <div className="view-actions">
          {scenario.id !== "multi-entity-clearing" && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => dispatch(selectScenarioAction("multi-entity-clearing"))}
            >
              Switch to Multi-Entity Clearing
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>

      {/* Helpful banner when not on Multi-Entity Clearing */}
      {scenario.id !== "multi-entity-clearing" && (
        <div className="alert-banner info">
          <div className="alert-left">
            <Sparkles size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div className="alert-body">
              Viewing matching output for <strong>{scenario.name}</strong>. Switch to{" "}
              <strong>Multi-Entity Clearing</strong> to inspect all four match cardinalities (1:1,
              1:N Stripe payout + fee, M:1 split wires, M:N batch clearing), trailing-space{" "}
              <span className="code-inline">&quot;USD &quot;</span> normalization, and CAD-&gt;USD
              FX gain/loss matching.
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => dispatch(selectScenarioAction("multi-entity-clearing"))}
          >
            Load Multi-Entity Clearing
          </button>
        </div>
      )}

      {/* 5-Card KPI Strip */}
      <div className="kpi-grid-5">
        <div className="kpi-card">
          <div className="kpi-label">Total Records</div>
          <div className="kpi-value">{matching.totalRecords}</div>
          <div className="kpi-meta">
            {scenario.bankTransactions.length} bank • {scenario.glTransactions.length} GL
          </div>
        </div>

        <div className={`kpi-card ${matching.matchRatePct >= 90 ? "kpi-ok" : "kpi-warn"}`}>
          <div className="kpi-label">Match Rate</div>
          <div className="kpi-value">{matching.matchRatePct.toFixed(1)}%</div>
          <div className="kpi-meta">
            {matching.matchedRecords}/{matching.totalRecords} records tied
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Normalizations</div>
          <div className="kpi-value">{matching.normalizations.length}</div>
          <div className="kpi-meta">Pre-match hygiene transforms</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Matched Groups</div>
          <div className="kpi-value">{matching.matches.length}</div>
          <div className="kpi-meta mono">
            1:1({cardinalityCounts["1:1"]}) 1:N({cardinalityCounts["1:N"]}) M:1(
            {cardinalityCounts["M:1"]}) M:N({cardinalityCounts["M:N"]})
          </div>
        </div>

        <div className={`kpi-card ${unmatchedCount > 0 ? "kpi-danger" : "kpi-ok"}`}>
          <div className="kpi-label">Unmatched Exceptions</div>
          <div className="kpi-value">{unmatchedCount}</div>
          <div className="kpi-meta">
            {unmatchedBank.length} bank • {unmatchedGl.length} GL
          </div>
        </div>
      </div>

      {/* Pre-Match Normalization Audit Log */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">Pre-Match Normalization Audit Log</h2>
            <p className="section-desc">
              Every currency whitespace strip or key canonicalization is logged before matching runs
            </p>
          </div>
          <span className="pill pill-info mono">{matching.normalizations.length} transforms</span>
        </div>
        <div className="table-wrap">
          {matching.normalizations.length === 0 ? (
            <div className="card-body cell-sub">
              No malformed fields detected in {scenario.shortLabel}. Switch to Multi-Entity Clearing
              to inspect trailing-space currency normalization (&quot;USD &quot; -&gt; &quot;USD&quot;).
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Record ID</th>
                  <th>Source</th>
                  <th>Field</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {matching.normalizations.map((entry, idx) => (
                  <tr key={`${entry.recordId}-${entry.field}-${idx}`}>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {entry.recordId}
                    </td>
                    <td>
                      <span className="pill pill-neutral">{entry.source.toUpperCase()}</span>
                    </td>
                    <td className="mono">{entry.field}</td>
                    <td>
                      <span
                        className="code-inline"
                        style={{
                          background: "var(--danger-bg)",
                          borderColor: "var(--danger-border)",
                          color: "var(--danger-text)",
                        }}
                      >
                        &quot;{entry.before}&quot;
                      </span>
                    </td>
                    <td>
                      <span
                        className="code-inline"
                        style={{
                          background: "var(--ok-bg)",
                          borderColor: "var(--ok-border)",
                          color: "var(--ok-text)",
                        }}
                      >
                        &quot;{entry.after}&quot;
                      </span>
                    </td>
                    <td className="cell-sub" style={{ marginTop: 0 }}>
                      {entry.reason}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Matched Groups Explorer */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">Matched Groups Explorer</h2>
            <p className="section-desc">
              Expand any match group to audit exact integer-cent bank-to-GL tying, fees, FX
              variance, and rounding proof
            </p>
          </div>
          <div className="pill-group" role="tablist" aria-label="Match cardinality filter">
            {(["ALL", "1:1", "1:N", "M:1", "M:N"] as CardinalityFilter[]).map((card) => {
              const count = card === "ALL" ? matching.matches.length : cardinalityCounts[card];
              return (
                <button
                  key={card}
                  type="button"
                  role="tab"
                  aria-selected={cardinalityFilter === card}
                  className={`filter-pill mono ${cardinalityFilter === card ? "active" : ""}`}
                  onClick={() => setCardinalityFilter(card)}
                >
                  {card} ({count})
                </button>
              );
            })}
          </div>
        </div>

        <div className="card-body stack-sm">
          {filteredMatches.length === 0 ? (
            <div className="cell-sub" style={{ textAlign: "center", padding: 16 }}>
              No matched groups for cardinality {cardinalityFilter}.
            </div>
          ) : (
            filteredMatches.map((group, idx) => {
              const expanded = isGroupExpanded(group.id, idx);
              return (
                <div key={group.id} className="match-card">
                  <button
                    type="button"
                    className="match-card-summary"
                    aria-expanded={expanded}
                    onClick={() => toggleExpand(group.id, expanded)}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
                      {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      <span className="pill pill-info mono">{group.cardinality}</span>
                      <span className="finding-code">{group.id}</span>
                      <strong style={{ fontSize: 13 }}>{group.ruleName}</strong>
                      <span className="pill pill-neutral mono">{group.entityId}</span>
                      {group.feeCents !== 0 && (
                        <span className="pill pill-review mono">
                          Fee {formatCents(group.feeCents)}
                        </span>
                      )}
                      {group.fxVarianceCents !== 0 && (
                        <span className="pill pill-warn mono">
                          FX Var {formatCents(group.fxVarianceCents)}
                        </span>
                      )}
                      {group.roundingCents !== 0 && (
                        <span className="pill pill-neutral mono">
                          Rounding {formatCents(group.roundingCents)}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <span className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {formatCents(group.bankTotalCents)}
                      </span>
                      <span className="pill pill-ok mono">
                        Net Residual {formatCents(group.netResidualCents)}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div className="match-card-detail">
                      <div className="match-math-strip">
                        <span>
                          Bank Total:{" "}
                          <strong className="mono">{formatCents(group.bankTotalCents)}</strong>
                        </span>
                        <span>
                          GL Total:{" "}
                          <strong className="mono">{formatCents(group.glTotalCents)}</strong>
                        </span>
                        {group.feeCents !== 0 && (
                          <span>
                            Processor Fee:{" "}
                            <strong className="mono">{formatCents(group.feeCents)}</strong>
                          </span>
                        )}
                        {group.fxVarianceCents !== 0 && (
                          <span>
                            Realized FX Gain/Loss:{" "}
                            <strong className="mono">{formatCents(group.fxVarianceCents)}</strong>
                          </span>
                        )}
                        {group.roundingCents !== 0 && (
                          <span>
                            Penny Rounding:{" "}
                            <strong className="mono">{formatCents(group.roundingCents)}</strong>
                          </span>
                        )}
                        <span>
                          Net Residual:{" "}
                          <strong className="mono num-pos">
                            {formatCents(group.netResidualCents)}
                          </strong>
                        </span>
                      </div>

                      <div
                        style={{
                          fontSize: 12.5,
                          color: "var(--ink-secondary)",
                          marginBottom: 12,
                        }}
                      >
                        {group.explanation}
                      </div>

                      <div className="two-col-grid">
                        {/* Bank Side */}
                        <div className="card" style={{ boxShadow: "none" }}>
                          <div className="card-header" style={{ padding: "8px 12px" }}>
                            <strong style={{ fontSize: 12 }}>
                              Bank Lines ({group.bankIds.length})
                            </strong>
                          </div>
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>ID / Date</th>
                                <th>Description</th>
                                <th className="right">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.bankIds.map((bId) => {
                                const tx = bankById.get(bId);
                                if (!tx) {
                                  return (
                                    <tr key={bId}>
                                      <td colSpan={3} className="mono">
                                        {bId}
                                      </td>
                                    </tr>
                                  );
                                }
                                return (
                                  <tr key={bId}>
                                    <td className="mono" style={{ fontSize: 11.5 }}>
                                      <div>{tx.id}</div>
                                      <div className="cell-sub">{tx.date}</div>
                                    </td>
                                    <td>
                                      <div className="cell-primary">{tx.description}</div>
                                      <div className="cell-sub mono">
                                        {tx.sourceSystem} • {tx.reference} • &quot;{tx.rawCurrency}
                                        &quot;
                                      </div>
                                    </td>
                                    <td className="right num-right" style={{ fontWeight: 600 }}>
                                      {formatCents(
                                        tx.amountCents,
                                        tx.rawCurrency.trim() === "CAD" ? "CAD" : "USD"
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* GL Side */}
                        <div className="card" style={{ boxShadow: "none" }}>
                          <div className="card-header" style={{ padding: "8px 12px" }}>
                            <strong style={{ fontSize: 12 }}>
                              GL Lines ({group.glIds.length})
                            </strong>
                          </div>
                          <table className="data-table">
                            <thead>
                              <tr>
                                <th>ID / Doc</th>
                                <th>Memo / Account</th>
                                <th className="right">Amount</th>
                              </tr>
                            </thead>
                            <tbody>
                              {group.glIds.map((gId) => {
                                const tx = glById.get(gId);
                                if (!tx) {
                                  return (
                                    <tr key={gId}>
                                      <td colSpan={3} className="mono">
                                        {gId}
                                      </td>
                                    </tr>
                                  );
                                }
                                return (
                                  <tr key={gId}>
                                    <td className="mono" style={{ fontSize: 11.5 }}>
                                      <div>{tx.id}</div>
                                      <div className="cell-sub">{tx.erpDocId}</div>
                                    </td>
                                    <td>
                                      <div className="cell-primary">{tx.memo}</div>
                                      <div className="cell-sub mono">
                                        {tx.accountCode} {tx.accountName} • {tx.reference}
                                      </div>
                                    </td>
                                    <td className="right num-right" style={{ fontWeight: 600 }}>
                                      {formatCents(
                                        tx.amountCents,
                                        tx.rawCurrency.trim() === "CAD" ? "CAD" : "USD"
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Unmatched Exception Queue */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              <AlertCircle size={15} color={unmatchedCount > 0 ? "#dc2626" : "#059669"} />
              Unmatched Exception Queue ({unmatchedCount})
            </h2>
            <p className="section-desc">
              Transactions failing deterministic rules are routed for human controller escalation —
              never silently plugged
            </p>
          </div>
        </div>
        <div className="table-wrap">
          {unmatchedCount === 0 ? (
            <div className="card-body cell-sub">
              Zero unmatched exceptions in {scenario.shortLabel}. All transactions deterministically
              matched.
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Record ID / Date</th>
                  <th>Description &amp; Reference</th>
                  <th>Status</th>
                  <th className="right">Amount</th>
                  <th className="right">Escalation</th>
                </tr>
              </thead>
              <tbody>
                {unmatchedBank.map((tx) => {
                  const currency = tx.rawCurrency.trim() === "CAD" ? "CAD" : "USD";
                  const amtLabel = formatCents(tx.amountCents, currency);
                  return (
                    <tr key={tx.id} className="row-highlight">
                      <td>
                        <span className="pill pill-danger">BANK</span>
                      </td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        <div>{tx.id}</div>
                        <div className="cell-sub">{tx.date}</div>
                      </td>
                      <td>
                        <div className="cell-primary">{tx.description}</div>
                        <div className="cell-sub mono">
                          {tx.sourceSystem} • Ref {tx.reference} • {tx.entityId}
                        </div>
                      </td>
                      <td>
                        <span className="pill pill-warn">{tx.status}</span>
                      </td>
                      <td className="right num-right num-neg" style={{ fontWeight: 700 }}>
                        {amtLabel}
                      </td>
                      <td className="right">
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-xs"
                          onClick={() =>
                            dispatch(
                              escalateUnmatchedTransaction({
                                recordId: tx.id,
                                description: tx.description,
                                amountLabel: amtLabel,
                              })
                            )
                          }
                        >
                          Escalate to Reconciliations
                          <ArrowRight size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {unmatchedGl.map((tx) => {
                  const currency = tx.rawCurrency.trim() === "CAD" ? "CAD" : "USD";
                  const amtLabel = formatCents(tx.amountCents, currency);
                  return (
                    <tr key={tx.id}>
                      <td>
                        <span className="pill pill-review">GL</span>
                      </td>
                      <td className="mono" style={{ fontSize: 12 }}>
                        <div>{tx.id}</div>
                        <div className="cell-sub">{tx.postingDate}</div>
                      </td>
                      <td>
                        <div className="cell-primary">{tx.memo}</div>
                        <div className="cell-sub mono">
                          {tx.accountCode} • {tx.erpDocId} • Ref {tx.reference}
                        </div>
                      </td>
                      <td>
                        <span className="pill pill-neutral">{tx.erpStatus}</span>
                      </td>
                      <td className="right num-right" style={{ fontWeight: 700 }}>
                        {amtLabel}
                      </td>
                      <td className="right">
                        <button
                          type="button"
                          className="btn btn-xs"
                          onClick={() =>
                            dispatch(
                              escalateUnmatchedTransaction({
                                recordId: tx.id,
                                description: tx.memo,
                                amountLabel: amtLabel,
                              })
                            )
                          }
                        >
                          Escalate to Reconciliations
                          <ArrowRight size={12} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
