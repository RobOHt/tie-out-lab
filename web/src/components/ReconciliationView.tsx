import { useEffect } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileCheck2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
} from "lucide-react";
import {
  formatCents,
  type ControlFinding,
  type DifferenceOutcome,
  type JournalEntry,
  type ReconcilingItem,
} from "@core/accounting/index";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  approveJournalEntry,
  certifyCurrentPeriod,
  clearFeedback,
  selectCloseState,
  selectEvaluation,
  selectScenario,
  setFocusedJeId,
  simulateBackdatedGlEdit,
  testClosedPeriodWrite,
  toggleClosedPeriodTest,
} from "../store/closeSlice";

function outcomeMeta(outcome: DifferenceOutcome): { label: string; className: string } {
  switch (outcome) {
    case "valid_timing":
      return { label: "Valid Timing", className: "pill-ok" };
    case "book_entry_required":
      return { label: "Book Entry Required", className: "pill-info" };
    case "error_correction":
      return { label: "Error Correction", className: "pill-warn" };
    case "unresolved_exception":
      return { label: "Unresolved Exception", className: "pill-danger" };
  }
}

function bankStatusLabel(status?: ReconcilingItem["bankStatus"]): string | null {
  if (!status) return null;
  switch (status) {
    case "stopped_at_bank":
      return "Stopped at Bank";
    case "in_transit":
      return "In Transit";
    case "outstanding":
      return "Outstanding";
    case "returned":
      return "Returned / NSF";
    case "unidentified":
      return "Unidentified";
    case "cleared":
      return "Cleared";
  }
}

function jeTotals(je: JournalEntry) {
  const debitCents = je.lines.reduce((acc, l) => acc + l.debitCents, 0);
  const creditCents = je.lines.reduce((acc, l) => acc + l.creditCents, 0);
  return { debitCents, creditCents, balanced: debitCents === creditCents && debitCents > 0 };
}

export function ReconciliationView() {
  const dispatch = useAppDispatch();
  const close = useAppSelector(selectCloseState);
  const scenario = useAppSelector(selectScenario);
  const evaluation = useAppSelector(selectEvaluation);

  const { bridge, findings, blockersCount, warningsCount, isFalseTie, canCertify, snapshotHash } =
    evaluation;
  const { certification, journalEntries, reconcilingItems, activeReviewer, focusedJeId } = close;

  const bankItems = reconcilingItems.filter((item) => item.side === "bank");
  const bookItems = reconcilingItems.filter((item) => item.side === "book");
  const postedJeIds = new Set(
    journalEntries.filter((je) => je.status === "approved_and_posted").map((je) => je.id)
  );
  const openBlockers = findings.filter((f) => f.severity === "blocker" && !f.resolved);
  const totalOpenRiskCents = openBlockers.reduce((sum, f) => sum + Math.abs(f.impactCents), 0);

  useEffect(() => {
    if (!focusedJeId) return;
    const el = document.getElementById(`je-card-${focusedJeId}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusedJeId]);

  const handleInspectJe = (finding: ControlFinding) => {
    if (!finding.recommendedJeId) return;
    dispatch(setFocusedJeId(finding.recommendedJeId));
  };

  const renderBridgeRow = (item: ReconcilingItem) => {
    const badge = outcomeMeta(item.outcome);
    const statusText = bankStatusLabel(item.bankStatus);
    const isResolvedByJe = Boolean(item.jeId && postedJeIds.has(item.jeId));
    const isStoppedOrPlug = item.bankStatus === "stopped_at_bank" || item.isManualPlug;

    return (
      <tr
        key={item.id}
        className={
          isResolvedByJe
            ? "row-resolved"
            : isStoppedOrPlug
            ? "row-highlight"
            : undefined
        }
      >
        <td>
          <div className="cell-primary" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span>{item.label}</span>
            {isResolvedByJe && <span className="pill pill-ok">JE Posted</span>}
            {item.isManualPlug && <span className="pill pill-danger">Manual Plug</span>}
          </div>
          <div className="cell-sub">{item.notes}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 5 }}>
            <span className={`pill ${badge.className}`}>{badge.label}</span>
            {statusText && (
              <span
                className={`pill ${
                  item.bankStatus === "stopped_at_bank" || item.bankStatus === "unidentified"
                    ? "pill-danger"
                    : "pill-neutral"
                }`}
              >
                {statusText}
              </span>
            )}
            <span className="pill pill-neutral mono">
              {item.ageDays}d{item.rolledPeriods > 0 ? ` • ${item.rolledPeriods}p rolled` : ""}
            </span>
          </div>
        </td>
        <td>
          <div className="cell-primary" style={{ fontSize: 12 }}>
            {item.owner ?? <span style={{ color: "var(--danger-text)", fontWeight: 600 }}>Unassigned</span>}
          </div>
          <div className="cell-sub mono" style={{ fontSize: 11 }}>
            {item.evidence ?? "No evidence attached"}
          </div>
        </td>
        <td
          className={`right num-right ${
            item.amountCents > 0 ? "num-pos" : item.amountCents < 0 ? "num-neg" : ""
          }`}
          style={{ fontWeight: 600 }}
        >
          {item.amountCents > 0 ? "+" : ""}
          {formatCents(item.amountCents)}
        </td>
      </tr>
    );
  };

  return (
    <div className="stack-md">
      {/* Editorial View Header */}
      <div className="view-header">
        <div>
          <div className="view-eyebrow">
            <FileCheck2 size={13} />
            Deterministic Cash Reconciliation • {scenario.periodLabel} • As of {scenario.asOfDate}
          </div>
          <h1 className="view-title">{scenario.accountName}</h1>
          <p className="view-subtitle">{scenario.subtitle}</p>
        </div>
        <div className="view-actions">
          <span className="pill pill-neutral">{scenario.sourceReference}</span>
          {certification.certified && !certification.revoked ? (
            <span className="pill pill-ok">
              <Lock size={12} /> Certified &amp; Locked
            </span>
          ) : certification.revoked ? (
            <span className="pill pill-danger">
              <ShieldAlert size={12} /> Certification Revoked
            </span>
          ) : isFalseTie ? (
            <span className="pill pill-danger">
              <AlertOctagon size={12} /> False Tie Detected
            </span>
          ) : (
            <span className="pill pill-review">
              <Clock size={12} /> Open for Review
            </span>
          )}
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {close.lastFeedback && (
        <div
          className={`alert-banner ${
            close.lastFeedback.kind === "success"
              ? "ok"
              : close.lastFeedback.kind === "error"
              ? "danger"
              : close.lastFeedback.kind === "warning"
              ? "warn"
              : "info"
          }`}
          role="status"
        >
          <div className="alert-left">
            {close.lastFeedback.kind === "success" ? (
              <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            ) : close.lastFeedback.kind === "error" ? (
              <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            ) : (
              <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            )}
            <div>
              <div className="alert-title">
                <span>{close.lastFeedback.title}</span>
                {close.lastFeedback.controlCode && (
                  <span className="finding-code">{close.lastFeedback.controlCode}</span>
                )}
              </div>
              <div className="alert-body">{close.lastFeedback.detail}</div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-label="Dismiss notification"
            onClick={() => dispatch(clearFeedback())}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Hero False-Tie Alert Banner */}
      {isFalseTie && (
        <div className="alert-banner danger" role="alert" data-testid="false-tie-banner">
          <div className="alert-left">
            <AlertOctagon size={22} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="alert-title">
                FALSE TIE BLOCKED — Workpaper Reports $0.00 Variance While Material Misstatements Remain Unposted
              </div>
              <div className="alert-body">
                A naive spreadsheet reconciliation shows a clean{" "}
                <strong className="mono">{formatCents(bridge.workpaperVarianceCents)}</strong> tie-out by
                prematurely deducting unposted adjustments and carrying stopped/stale payments as valid timing items.
                Deterministic control gates ({openBlockers.map((b) => b.code).join(", ")}) block certification until
                underlying journal entries are approved and posted to the General Ledger.
              </div>
            </div>
          </div>
          <div className="false-tie-metrics">
            <div className="false-tie-box">
              <div className="false-tie-box-label">Workpaper Variance</div>
              <div className="false-tie-box-value" style={{ color: "var(--ok-text)" }}>
                {formatCents(bridge.workpaperVarianceCents)}
              </div>
            </div>
            <div className="false-tie-box">
              <div className="false-tie-box-label">True Unreconciled Risk</div>
              <div className="false-tie-box-value" style={{ color: "var(--danger-text)" }}>
                {formatCents(totalOpenRiskCents || Math.abs(bridge.trueAdjustedVarianceCents))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Post-Certification Drift Revocation Banner */}
      {certification.revoked && (
        <div className="alert-banner danger" role="alert">
          <div className="alert-left">
            <ShieldAlert size={20} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="alert-title">
                CERTIFICATION REVOKED — CTRL-06-POST-CERT-GL-DRIFT
              </div>
              <div className="alert-body">
                {certification.revocationReason ??
                  "Posted General Ledger balance drifted beyond materiality threshold after period certification."}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Certified Banner */}
      {certification.certified && !certification.revoked && (
        <div className="alert-banner ok" role="status">
          <div className="alert-left">
            <ShieldCheck size={20} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="alert-title">
                Reconciliation Certified &amp; Locked by {certification.certifiedBy}
              </div>
              <div className="alert-body">
                Immutable snapshot <span className="code-inline">{certification.snapshotHash}</span>{" "}
                recorded at posted GL{" "}
                <strong className="mono">
                  {formatCents(certification.certifiedGlCents ?? bridge.glPostedEndingCents)}
                </strong>
                . Period <span className="mono">{scenario.period}</span> is now guarded by{" "}
                <span className="mono">CTRL-06</span> drift detection and{" "}
                <span className="mono">CTRL-08</span> closed-period lock.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4-Card KPI Strip */}
      <div className="kpi-grid-4">
        <div className="kpi-card">
          <div className="kpi-label">Bank Statement Ending</div>
          <div className="kpi-value">{formatCents(bridge.bankEndingCents)}</div>
          <div className="kpi-meta">
            Adjusted Bank:{" "}
            <strong className="mono">{formatCents(bridge.adjustedBankCents)}</strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Posted GL Ending</div>
          <div className="kpi-value">{formatCents(bridge.glPostedEndingCents)}</div>
          <div className="kpi-meta">
            Raw Bank - GL:{" "}
            <strong className="mono">{formatCents(bridge.rawVarianceCents)}</strong>
          </div>
        </div>

        <div
          className={`kpi-card ${
            isFalseTie || bridge.trueAdjustedVarianceCents !== 0
              ? "kpi-danger"
              : blockersCount === 0
              ? "kpi-ok"
              : "kpi-warn"
          }`}
        >
          <div className="kpi-label">
            Adjusted Bank vs Book
            {isFalseTie && <span className="pill pill-danger">False Tie</span>}
          </div>
          <div className="kpi-value">{formatCents(bridge.trueAdjustedVarianceCents)}</div>
          <div className="kpi-meta">
            Workpaper Claimed:{" "}
            <strong className="mono">{formatCents(bridge.workpaperVarianceCents)}</strong>
          </div>
        </div>

        <div
          className={`kpi-card ${
            certification.revoked
              ? "kpi-danger"
              : certification.certified
              ? "kpi-ok"
              : blockersCount > 0
              ? "kpi-danger"
              : "kpi-ok"
          }`}
        >
          <div className="kpi-label">Control Gate Status</div>
          <div className="kpi-value" style={{ fontSize: 18 }}>
            {certification.revoked
              ? "Revoked (Drift)"
              : certification.certified
              ? "Certified"
              : blockersCount > 0
              ? `${blockersCount} Blocker${blockersCount === 1 ? "" : "s"}`
              : "Ready to Certify"}
          </div>
          <div className="kpi-meta">
            <span>{warningsCount} warning{warningsCount === 1 ? "" : "s"}</span>
            <span>•</span>
            <span className="mono" title={snapshotHash}>
              #{snapshotHash.slice(0, 10)}
            </span>
          </div>
        </div>
      </div>

      {/* Side-by-Side Bank Bridge & Book Bridge */}
      <div className="two-col-grid">
        {/* Bank Bridge */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="section-title">Bank Balance Bridge</h2>
              <p className="section-desc">
                Statement ending balance adjusted for bank-side timing &amp; clearing items
              </p>
            </div>
            <span className="pill pill-neutral mono">{bankItems.length} items</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Reconciling Item &amp; Outcome</th>
                  <th>Owner / Evidence</th>
                  <th className="right">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={2} className="cell-primary">
                    Unadjusted Bank Statement Ending Balance
                  </td>
                  <td className="right num-right" style={{ fontWeight: 600 }}>
                    {formatCents(bridge.bankEndingCents)}
                  </td>
                </tr>
                {bankItems.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="cell-sub" style={{ textAlign: "center", padding: 16 }}>
                      No bank-side reconciling items.
                    </td>
                  </tr>
                ) : (
                  bankItems.map(renderBridgeRow)
                )}
                <tr className="row-total">
                  <td colSpan={2}>Adjusted Bank Balance</td>
                  <td className="right num-right">{formatCents(bridge.adjustedBankCents)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Book Bridge */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="section-title">Book (Posted GL) Bridge</h2>
              <p className="section-desc">
                Posted ledger balance vs required book entries &amp; workpaper adjustments
              </p>
            </div>
            <span className="pill pill-neutral mono">{bookItems.length} items</span>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Reconciling Item &amp; Outcome</th>
                  <th>Owner / Evidence</th>
                  <th className="right">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={2} className="cell-primary">
                    Posted General Ledger Ending Balance
                  </td>
                  <td className="right num-right" style={{ fontWeight: 600 }}>
                    {formatCents(bridge.glPostedEndingCents)}
                  </td>
                </tr>
                {bookItems.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="cell-sub" style={{ textAlign: "center", padding: 16 }}>
                      No book-side reconciling items.
                    </td>
                  </tr>
                ) : (
                  bookItems.map(renderBridgeRow)
                )}
                <tr className="row-total">
                  <td colSpan={2}>Adjusted Book Balance (Posted GL Basis)</td>
                  <td className="right num-right">{formatCents(bridge.adjustedBookCents)}</td>
                </tr>
                {bridge.workpaperReportedBookCents !== bridge.adjustedBookCents && (
                  <tr>
                    <td colSpan={2} className="cell-sub">
                      Naive Workpaper Claimed Book (Prematurely Includes Unposted JEs)
                    </td>
                    <td className="right num-right num-muted">
                      {formatCents(bridge.workpaperReportedBookCents)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Active Deterministic Control Findings (CTRL-01..CTRL-08) */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              <ShieldAlert size={15} color={blockersCount > 0 ? "#dc2626" : "#059669"} />
              Active Deterministic Control Findings (CTRL-01 – CTRL-08)
            </h2>
            <p className="section-desc">
              Pure integer-cent control gates executed deterministically on every ledger state transition
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span className={`pill ${blockersCount > 0 ? "pill-danger" : "pill-ok"}`}>
              {blockersCount} Active Blocker{blockersCount === 1 ? "" : "s"}
            </span>
            {warningsCount > 0 && (
              <span className="pill pill-warn">{warningsCount} Warnings</span>
            )}
          </div>
        </div>
        <div className="card-body">
          {findings.length === 0 ? (
            <div className="alert-banner ok">
              <div className="alert-left">
                <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div className="alert-title">All Deterministic Close Controls Passed</div>
                  <div className="alert-body">
                    Zero unposted workpaper JEs, zero stopped payments open, balanced double-entry
                    postings, and exact $0.00 bank-to-book tie-out. Ready for controller certification.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="finding-list">
              {findings.map((finding, idx) => {
                const jePosted = Boolean(
                  finding.recommendedJeId && postedJeIds.has(finding.recommendedJeId)
                );
                const stateClass = finding.resolved
                  ? "resolved"
                  : finding.severity === "blocker"
                  ? "blocker"
                  : "warning";

                return (
                  <div key={`${finding.code}-${idx}`} className={`finding-item ${stateClass}`}>
                    <div className="finding-main">
                      <div className="finding-top">
                        <span
                          className={`pill ${
                            finding.resolved
                              ? "pill-ok"
                              : finding.severity === "blocker"
                              ? "pill-danger"
                              : "pill-warn"
                          }`}
                        >
                          {finding.resolved
                            ? "RESOLVED"
                            : finding.severity === "blocker"
                            ? "BLOCKER"
                            : "WARNING"}
                        </span>
                        <span className="finding-code">{finding.code}</span>
                        <span className="finding-title">{finding.title}</span>
                      </div>
                      <div className="finding-detail">{finding.detail}</div>
                    </div>

                    <div className="finding-side">
                      <div
                        className={`finding-impact ${
                          finding.resolved
                            ? "num-pos"
                            : finding.severity === "blocker"
                            ? "num-neg"
                            : ""
                        }`}
                      >
                        {formatCents(Math.abs(finding.impactCents))}
                      </div>
                      {finding.recommendedJeId && !jePosted && !finding.resolved && (
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={() => handleInspectJe(finding)}
                        >
                          Inspect / Post Proposed JE
                          <ArrowRight size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Proposed & Posted Journal Entries */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">Proposed &amp; Posted Journal Entries</h2>
            <p className="section-desc">
              Drafted by Max (Agent); requires distinct human controller approval (CTRL-05 SoD) before posting to ERP
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <label
              className="checkbox-row"
              style={{
                fontSize: 12,
                padding: "4px 9px",
                border: "1px solid var(--border)",
                borderRadius: 6,
                background: close.closedPeriodTestEnabled ? "var(--warn-bg)" : "var(--bg-canvas)",
              }}
            >
              <input
                type="checkbox"
                checked={close.closedPeriodTestEnabled}
                onChange={() => dispatch(toggleClosedPeriodTest())}
              />
              <span>Closed Period Lock Test (CTRL-08)</span>
            </label>
            <span
              className={`pill ${
                activeReviewer === "Max (Agent)" ? "pill-warn" : "pill-info"
              }`}
            >
              Approver: {activeReviewer}
            </span>
          </div>
        </div>

        <div className="card-body stack-md">
          {activeReviewer === "Max (Agent)" && (
            <div className="alert-banner warn">
              <div className="alert-left">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div className="alert-body">
                  <strong>Segregation of Duties Live Test Active:</strong> You are currently acting as{" "}
                  <span className="code-inline">Max (Agent)</span> (the JE preparer). Clicking{" "}
                  <strong>Approve &amp; Post to GL</strong> will trigger{" "}
                  <span className="code-inline">CTRL-05-SOD-MAKER-CHECKER</span>. Switch to{" "}
                  <strong>Claire Vance (Controller)</strong> in the top bar to approve.
                </div>
              </div>
            </div>
          )}

          {journalEntries.length === 0 ? (
            <div className="cell-sub" style={{ textAlign: "center", padding: 12 }}>
              No adjusting journal entries required for this period.
            </div>
          ) : (
            journalEntries.map((je) => {
              const totals = jeTotals(je);
              const isPosted = je.status === "approved_and_posted";
              const isFocused = focusedJeId === je.id;

              return (
                <div
                  key={je.id}
                  id={`je-card-${je.id}`}
                  className={`je-card ${isFocused ? "je-focused" : ""}`}
                >
                  <div className="je-card-header">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="finding-code">{je.id}</span>
                      <strong style={{ fontSize: 13.5 }}>{je.title}</strong>
                      <span className="pill pill-neutral mono">Period {je.period}</span>
                      {isPosted ? (
                        <span className="pill pill-ok">Approved &amp; Posted</span>
                      ) : (
                        <span className="pill pill-info">Proposed by {je.preparer}</span>
                      )}
                      <span className={`pill ${totals.balanced ? "pill-ok" : "pill-danger"}`}>
                        {totals.balanced ? "SUM(Dr) === SUM(Cr)" : "IMBALANCED"}
                      </span>
                    </div>
                    <div>
                      {isPosted ? (
                        <span className="pill pill-ok mono">
                          <CheckCircle2 size={12} /> Posted by {je.approver}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => dispatch(approveJournalEntry(je.id))}
                        >
                          Approve &amp; Post to GL
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Account</th>
                          <th>Entity</th>
                          <th>Memo</th>
                          <th className="right">Debit</th>
                          <th className="right">Credit</th>
                        </tr>
                      </thead>
                      <tbody>
                        {je.lines.map((line, lineIdx) => (
                          <tr key={`${je.id}-line-${lineIdx}`}>
                            <td>
                              <span className="mono" style={{ fontWeight: 600 }}>
                                {line.accountCode}
                              </span>{" "}
                              <span>{line.accountName}</span>
                            </td>
                            <td className="mono" style={{ fontSize: 11.5 }}>
                              {line.entityId}
                            </td>
                            <td className="cell-sub" style={{ marginTop: 0 }}>
                              {line.memo}
                            </td>
                            <td className="right num-right">
                              {line.debitCents > 0 ? formatCents(line.debitCents, je.currency) : "—"}
                            </td>
                            <td className="right num-right">
                              {line.creditCents > 0 ? formatCents(line.creditCents, je.currency) : "—"}
                            </td>
                          </tr>
                        ))}
                        <tr className="row-total">
                          <td colSpan={3}>Double-Entry Control Total ({je.currency})</td>
                          <td className="right num-right">
                            {formatCents(totals.debitCents, je.currency)}
                          </td>
                          <td className="right num-right">
                            {formatCents(totals.creditCents, je.currency)}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="je-meta-strip">
                    <span>
                      Preparer: <strong>{je.preparer}</strong>
                    </span>
                    <span>
                      Approver: <strong>{je.approver ?? "Pending distinct human reviewer"}</strong>
                    </span>
                    <span>
                      Idempotency Key: <span className="code-inline">{je.idempotencyKey}</span>
                    </span>
                    <span>
                      Source Evidence: <strong>{je.sourceEvidence}</strong>
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Certification & Post-Sign-Off Tamper Test Panel */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              {certification.certified && !certification.revoked ? (
                <Lock size={15} color="#059669" />
              ) : (
                <Unlock size={15} color="#2563eb" />
              )}
              Certification, Period Lock &amp; Post-Sign-Off Tamper Lab
            </h2>
            <p className="section-desc">
              Certify once all blockers resolve, then test post-certification GL drift detection (CTRL-06) and closed-period write enforcement (CTRL-08)
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-success"
              disabled={!canCertify || (certification.certified && !certification.revoked)}
              onClick={() => dispatch(certifyCurrentPeriod())}
            >
              <ShieldCheck size={15} />
              Certify &amp; Lock Period
            </button>
            <button
              type="button"
              className="btn btn-warn-outline"
              onClick={() => dispatch(testClosedPeriodWrite())}
            >
              <Lock size={14} />
              Test Closed-Period Write
            </button>
          </div>
        </div>

        <div className="card-body stack-md">
          {!canCertify && !certification.certified && (
            <div className="cell-sub">
              <strong>Certification Gate Locked:</strong> Resolve{" "}
              <span className="mono">{blockersCount}</span> active control blocker
              {blockersCount === 1 ? "" : "s"} and achieve <span className="mono">$0.00</span> true
              adjusted variance to enable controller sign-off.
            </div>
          )}

          {(certification.certified || certification.revoked) && (
            <div className="split-60-40">
              <div
                style={{
                  background: "var(--bg-canvas)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 14,
                }}
              >
                <div className="strategy-label" style={{ marginBottom: 8 }}>
                  Deterministic Sign-Off Snapshot
                </div>
                <div className="stack-sm" style={{ fontSize: 12.5 }}>
                  <div>
                    Status:{" "}
                    {certification.revoked ? (
                      <span className="pill pill-danger">REVOKED — GL DRIFT</span>
                    ) : (
                      <span className="pill pill-ok">CERTIFIED &amp; LOCKED</span>
                    )}
                  </div>
                  <div>
                    Certified By: <strong>{certification.certifiedBy ?? "—"}</strong>
                  </div>
                  <div>
                    Certified GL Snapshot:{" "}
                    <strong className="mono">
                      {formatCents(certification.certifiedGlCents ?? bridge.glPostedEndingCents)}
                    </strong>{" "}
                    (Current GL:{" "}
                    <strong className="mono">{formatCents(bridge.glPostedEndingCents)}</strong>)
                  </div>
                  <div>
                    Snapshot Hash:{" "}
                    <span className="code-inline">
                      {certification.snapshotHash ?? snapshotHash}
                    </span>
                  </div>
                </div>
              </div>

              <div
                style={{
                  background: "var(--bg-canvas)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 14,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div>
                  <div className="strategy-label" style={{ marginBottom: 4 }}>
                    Post-Sign-Off ERP Tamper Simulation (CTRL-06)
                  </div>
                  <div className="cell-sub" style={{ marginTop: 0 }}>
                    Materiality threshold:{" "}
                    <span className="mono">
                      {formatCents(scenario.policy.dollarThresholdCents)}
                    </span>{" "}
                    or{" "}
                    <span className="mono">
                      {(scenario.policy.percentThresholdBps / 100).toFixed(2)}%
                    </span>
                    . Material edits automatically revoke certification; immaterial edits remain logged.
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={() =>
                      dispatch(
                        simulateBackdatedGlEdit({
                          deltaCents: 1240000,
                          label: "Backdated ERP Edit (+$12,400.00)",
                        })
                      )
                    }
                  >
                    Simulate Backdated ERP Edit (+$12,400)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      dispatch(
                        simulateBackdatedGlEdit({
                          deltaCents: 10000,
                          label: "Immaterial Edit (+$100.00)",
                        })
                      )
                    }
                  >
                    Simulate Immaterial Edit (+$100)
                  </button>
                </div>
              </div>
            </div>
          )}

          {close.closedPeriodTestFeedback && (
            <div className="alert-banner danger" role="status">
              <div className="alert-left">
                <Lock size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div className="alert-title">
                    {close.closedPeriodTestFeedback.title}
                  </div>
                  <div className="alert-body">{close.closedPeriodTestFeedback.detail}</div>
                </div>
              </div>
            </div>
          )}

          {/* Recent Control Audit Log */}
          <div>
            <div className="strategy-label" style={{ marginBottom: 6 }}>
              Immutable Control Event Log ({close.actionLog.length})
            </div>
            <div className="table-wrap" style={{ border: "1px solid var(--border)", borderRadius: 6 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Event</th>
                    <th>Gate</th>
                  </tr>
                </thead>
                <tbody>
                  {close.actionLog.slice(0, 6).map((entry) => (
                    <tr key={entry.id}>
                      <td className="mono" style={{ whiteSpace: "nowrap", fontSize: 11.5 }}>
                        {entry.timestamp}
                      </td>
                      <td style={{ whiteSpace: "nowrap", fontWeight: 500 }}>{entry.actor}</td>
                      <td>{entry.action}</td>
                      <td>
                        <span
                          className={`pill ${
                            entry.outcome === "ok"
                              ? "pill-ok"
                              : entry.outcome === "blocked"
                              ? "pill-danger"
                              : "pill-warn"
                          }`}
                        >
                          {entry.controlCode ?? entry.outcome.toUpperCase()}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
