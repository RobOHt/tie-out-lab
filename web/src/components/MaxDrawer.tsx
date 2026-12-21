import {
  ArrowUpRight,
  CheckCircle2,
  Circle,
  FileCheck2,
  GitMerge,
  Radio,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import { formatCents } from "@core/accounting/index";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  approveJournalEntry,
  certifyCurrentPeriod,
  selectCloseState,
  selectEvaluation,
  selectMatchingResult,
  selectScenario,
  setActiveTab,
  setDrawerOpen,
  setReasoningMode,
  type ReasoningMode,
} from "../store/closeSlice";
import { selectStreamState } from "../store/streamSlice";

const REASONING_MODES: Array<{ id: ReasoningMode; label: string; hint: string }> = [
  { id: "fast", label: "Fast", hint: "Deterministic rules only" },
  { id: "balanced", label: "Balanced", hint: "Rules + workpaper citations" },
  { id: "thorough", label: "Thorough", hint: "Full 8-gate audit + Temporal trace" },
];

export function MaxDrawer() {
  const dispatch = useAppDispatch();
  const close = useAppSelector(selectCloseState);
  const scenario = useAppSelector(selectScenario);
  const evaluation = useAppSelector(selectEvaluation);
  const matching = useAppSelector(selectMatchingResult);
  const stream = useAppSelector(selectStreamState);

  if (!close.drawerOpen) return null;

  const { primaryViewer, stats } = stream.simulation;
  const proposedJes = close.journalEntries.filter((je) => je.status === "proposed");
  const nextProposedJe = proposedJes[0] ?? null;

  const stepsChecklist = [
    {
      label: "Ingest Bank & Posted GL feeds",
      done: primaryViewer.stepsCompleted.length >= 1,
    },
    {
      label: "Normalize currencies & integer cents",
      done: primaryViewer.stepsCompleted.length >= 2,
    },
    {
      label: "Run matching & 8-gate false-tie audit",
      done: primaryViewer.stepsCompleted.length >= 3,
    },
    {
      label: "Stage balanced draft JEs (idempotent)",
      done: primaryViewer.stepsCompleted.length >= 4,
    },
    {
      label: "Controller SoD approval & certification",
      done: close.certification.certified && !close.certification.revoked,
    },
  ];
  const doneCount = stepsChecklist.filter((t) => t.done).length;
  const activeModeHint =
    REASONING_MODES.find((m) => m.id === close.reasoningMode)?.hint ?? "";

  return (
    <aside className="max-drawer" aria-label="Max Agent Drawer">
      <div className="max-drawer-header">
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <div className="max-avatar">
            <Sparkles size={15} />
          </div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13.5, lineHeight: 1.2 }}>
              Max Agent
            </div>
            <div style={{ fontSize: 11, color: "var(--ink-muted)" }}>
              {scenario.shortLabel} • {scenario.periodLabel}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            className={`pill ${
              close.certification.certified && !close.certification.revoked
                ? "pill-ok"
                : evaluation.blockersCount > 0
                ? "pill-warn"
                : "pill-info"
            }`}
          >
            {close.certification.certified && !close.certification.revoked
              ? "Certified"
              : evaluation.blockersCount > 0
              ? "Needs Sign-Off"
              : "Ready"}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-label="Close Max Drawer"
            onClick={() => dispatch(setDrawerOpen(false))}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="max-drawer-body">
        {/* Reasoning Mode Selector */}
        <div>
          <div className="drawer-section-label">
            <span>Reasoning Mode</span>
            <span style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>
              {activeModeHint}
            </span>
          </div>
          <div className="reasoning-pills" role="group" aria-label="Max reasoning mode">
            {REASONING_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`reasoning-pill ${close.reasoningMode === m.id ? "active" : ""}`}
                onClick={() => dispatch(setReasoningMode(m.id))}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Step Checklist */}
        <div>
          <div className="drawer-section-label">
            <span>Close Run Checklist</span>
            <span className="mono">Tasks {doneCount}/5</span>
          </div>
          <div className="task-checklist">
            {stepsChecklist.map((step) => (
              <div key={step.label} className={`task-check-row ${step.done ? "done" : ""}`}>
                {step.done ? (
                  <CheckCircle2
                    size={14}
                    color="#059669"
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                ) : (
                  <Circle
                    size={14}
                    color="#94a3b8"
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                )}
                <span>{step.label}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Canvases Quick Links */}
        <div>
          <div className="drawer-section-label">
            <span>Canvases</span>
            <span className="mono">3 live views</span>
          </div>
          <div className="stack-sm">
            <button
              type="button"
              className="canvas-link-btn"
              onClick={() => dispatch(setActiveTab("reconciliations"))}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <FileCheck2 size={14} color="#2563eb" />
                Reconciliation Tie-Out
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span
                  className={`pill mono ${
                    evaluation.blockersCount > 0 ? "pill-danger" : "pill-ok"
                  }`}
                >
                  {evaluation.blockersCount > 0
                    ? `${evaluation.blockersCount} blk`
                    : formatCents(evaluation.bridge.trueAdjustedVarianceCents)}
                </span>
                <ArrowUpRight size={13} />
              </span>
            </button>

            <button
              type="button"
              className="canvas-link-btn"
              onClick={() => dispatch(setActiveTab("matching"))}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <GitMerge size={14} color="#2563eb" />
                Transaction Matching
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span className="pill pill-info mono">
                  {matching.matchRatePct.toFixed(1)}%
                </span>
                <ArrowUpRight size={13} />
              </span>
            </button>

            <button
              type="button"
              className="canvas-link-btn"
              onClick={() => dispatch(setActiveTab("stream"))}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                <Radio size={14} color="#2563eb" />
                Durable AG-UI Stream
              </span>
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <span className={`pill ${stats.healthy ? "pill-ok" : "pill-danger"}`}>
                  {stats.healthy ? "Healthy" : "Corrupted"}
                </span>
                <ArrowUpRight size={13} />
              </span>
            </button>
          </div>
        </div>

        {/* Rendered AG-UI Tool Calls & Citations */}
        <div>
          <div className="drawer-section-label">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <Wrench size={11} />
              AG-UI Tool Calls &amp; Citations
            </span>
            <span className="mono">{primaryViewer.toolCalls.length} calls</span>
          </div>
          <div className="stack-sm">
            {primaryViewer.toolCalls.map((tc) => (
              <div key={tc.id} className="tool-trace-item">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    marginBottom: 3,
                  }}
                >
                  <span className="mono" style={{ fontWeight: 600, fontSize: 11 }}>
                    {tc.name}
                  </span>
                  <span
                    className={`pill mono ${
                      tc.executions > 1 ? "pill-danger" : "pill-ok"
                    }`}
                  >
                    {tc.executions}x
                  </span>
                </div>
                {tc.result && (
                  <div style={{ color: "var(--ink-secondary)", fontSize: 11.5 }}>
                    {tc.result}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Footer Quick Action */}
      <div className="max-drawer-footer">
        {nextProposedJe ? (
          <>
            <div style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}>
              Next staged entry:{" "}
              <strong className="mono">{nextProposedJe.id}</strong> — {nextProposedJe.title}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%" }}
              onClick={() => {
                dispatch(setActiveTab("reconciliations"));
                dispatch(approveJournalEntry(nextProposedJe.id));
              }}
            >
              Quick Approve {nextProposedJe.id} ({close.activeReviewer.split(" ")[0]})
            </button>
          </>
        ) : evaluation.canCertify && !close.certification.certified ? (
          <button
            type="button"
            className="btn btn-success"
            style={{ width: "100%" }}
            onClick={() => {
              dispatch(setActiveTab("reconciliations"));
              dispatch(certifyCurrentPeriod());
            }}
          >
            <ShieldCheck size={15} />
            Certify {scenario.periodLabel} Period
          </button>
        ) : (
          <div
            style={{
              fontSize: 11.5,
              color: close.certification.revoked
                ? "var(--danger-text)"
                : "var(--ok-text)",
              fontWeight: 600,
              textAlign: "center",
            }}
          >
            {close.certification.revoked
              ? "Certification revoked due to post-close GL drift."
              : close.certification.certified
              ? `Period ${scenario.periodLabel} certified & locked.`
              : "Review open control findings in Reconciliations."}
          </div>
        )}
      </div>
    </aside>
  );
}
