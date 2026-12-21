import { useState } from "react";
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Database,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from "lucide-react";
import type { AguiEvent, AguiViewerState } from "@core/stream/index";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  applyDoubleBugPreset,
  applySafePreset,
  runChaosSimulation,
  selectStreamState,
  setCrashAtStepIndex,
  setCrashEnabled,
  setDropAfterEventIndex,
  setDropEnabled,
  setEnableCompaction,
  setReconnectStrategy,
  setRetryStrategy,
} from "../store/streamSlice";

const STEP_LABELS = [
  "Step 1: Pull Bank & GL Feeds",
  "Step 2: Normalize Populations",
  "Step 3: Matching & Control Audit",
  "Step 4: Stage ERP JEs (Side-Effect!)",
  "Step 5: Human Controller Gate",
];

function formatSseFrame(ev: AguiEvent): string {
  const payloadSummary: Record<string, unknown> = {
    type: ev.type,
    ...(ev.stepName ? { stepName: ev.stepName } : {}),
    ...(ev.messageId ? { messageId: ev.messageId } : {}),
    ...(ev.toolCallId ? { toolCallId: ev.toolCallId } : {}),
    ...(ev.toolName ? { toolName: ev.toolName } : {}),
    ...(ev.delta ? { delta: ev.delta.length > 64 ? ev.delta.slice(0, 64) + "…" : ev.delta } : {}),
    ...(ev.compactedFromCount ? { compactedFromCount: ev.compactedFromCount } : {}),
  };
  return `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(payloadSummary)}`;
}

export function StreamLabView() {
  const dispatch = useAppDispatch();
  const stream = useAppSelector(selectStreamState);
  const { simulation } = stream;
  const {
    stats,
    primaryViewer,
    slackViewer,
    heartbeatLog,
    erpPostExecutions,
    timelineNotes,
    rawPostgresEvents,
    compactedPostgresEvents,
  } = simulation;

  const [wireMode, setWireMode] = useState<"compacted" | "raw">("compacted");

  const erpEntries = Object.entries(erpPostExecutions);
  const maxErpExecutions = erpEntries.reduce((max, [, count]) => Math.max(max, count), 0);
  const doublePosted = stats.duplicateErpPosts > 0 || maxErpExecutions > 1;
  const totalViolations = stats.primaryViolations + stats.slackViolations;
  const inspectedEvents =
    wireMode === "compacted" ? compactedPostgresEvents : rawPostgresEvents;

  const renderViewerCard = (viewer: AguiViewerState, subtitle: string) => (
    <div className="card" style={{ borderColor: viewer.corrupted ? "var(--danger-border)" : undefined }}>
      <div className="card-header">
        <div>
          <h3 className="section-title">
            {viewer.corrupted ? (
              <ShieldAlert size={15} color="#dc2626" />
            ) : (
              <ShieldCheck size={15} color="#059669" />
            )}
            {viewer.label}
          </h3>
          <p className="section-desc">{subtitle}</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="pill pill-neutral mono">Last-Event-ID: {viewer.lastSeq}</span>
          <span className={`pill ${viewer.corrupted ? "pill-danger" : "pill-ok"}`}>
            {viewer.corrupted
              ? `${viewer.violations.length} Violations`
              : "Protocol Intact"}
          </span>
        </div>
      </div>

      <div className="card-body stack-sm">
        {/* Viewer Stats Row */}
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11.5, color: "var(--ink-muted)" }}>
          <span>
            Events Delivered: <strong className="mono">{viewer.receivedEvents.length}</strong>
          </span>
          <span>
            Deduped Overlap: <strong className="mono">{viewer.dedupedCount}</strong>
          </span>
          <span>
            Steps Completed: <strong className="mono">{viewer.stepsCompleted.length}/5</strong>
          </span>
          <span>
            Tool Calls: <strong className="mono">{viewer.toolCalls.length}</strong>
          </span>
        </div>

        {/* Protocol Violations Callout */}
        {viewer.violations.length > 0 && (
          <div className="alert-banner danger" role="alert">
            <div className="alert-left">
              <AlertOctagon size={17} style={{ flexShrink: 0, marginTop: 2 }} />
              <div style={{ width: "100%" }}>
                <div className="alert-title">
                  AG-UI Protocol Corruption Detected ({viewer.violations.length})
                </div>
                <div className="stack-sm" style={{ marginTop: 6 }}>
                  {viewer.violations.map((v, idx) => (
                    <div key={`${v.kind}-${v.seq}-${idx}`} style={{ fontSize: 12 }}>
                      <span className="finding-code" style={{ marginRight: 6 }}>
                        {v.kind} @ seq {v.seq}
                      </span>
                      {v.detail}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Rendered Messages */}
        <div>
          <div className="strategy-label" style={{ marginBottom: 5 }}>
            Rendered Agent Messages ({viewer.messages.length})
          </div>
          <div className="viewer-transcript">
            {viewer.messages.length === 0
              ? "(No messages rendered)"
              : viewer.messages.map((m, i) => (
                  <div
                    key={`${viewer.viewerId}-${m.id}-${i}`}
                    style={{
                      paddingBottom: 7,
                      marginBottom: 7,
                      borderBottom:
                        i < viewer.messages.length - 1
                          ? "1px solid var(--border-subtle)"
                          : "none",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 2,
                      }}
                    >
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                        {m.id}
                      </span>
                      <span className={`pill ${m.closed ? "pill-ok" : "pill-danger"}`}>
                        {m.closed ? "Closed" : "Unclosed / Torn"}
                      </span>
                    </div>
                    <div>{m.text || <em style={{ color: "var(--danger-text)" }}>(empty/lost tokens)</em>}</div>
                  </div>
                ))}
          </div>
        </div>

        {/* Rendered Tool Calls */}
        <div>
          <div className="strategy-label" style={{ marginBottom: 5 }}>
            Rendered Tool Calls ({viewer.toolCalls.length})
          </div>
          <div className="stack-sm">
            {viewer.toolCalls.map((tc) => (
              <div
                key={`${viewer.viewerId}-${tc.id}`}
                className="tool-trace-item"
                style={{
                  borderColor: tc.executions > 1 ? "var(--danger-border)" : undefined,
                  background: tc.executions > 1 ? "var(--danger-bg)" : undefined,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    marginBottom: 3,
                  }}
                >
                  <strong className="mono" style={{ fontSize: 11.5 }}>
                    {tc.name}
                  </strong>
                  <div style={{ display: "flex", gap: 4 }}>
                    <span
                      className={`pill mono ${
                        tc.executions > 1 ? "pill-danger" : "pill-ok"
                      }`}
                    >
                      {tc.executions}x exec
                    </span>
                    <span className={`pill ${tc.closed ? "pill-neutral" : "pill-danger"}`}>
                      {tc.closed ? "closed" : "torn"}
                    </span>
                  </div>
                </div>
                {tc.result && (
                  <div style={{ color: "var(--ink-secondary)", fontSize: 11.5 }}>{tc.result}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="stack-md">
      {/* Editorial View Header */}
      <div className="view-header">
        <div>
          <div className="view-eyebrow">
            <Radio size={13} />
            Durable AG-UI Stream &amp; Temporal Chaos Lab • Rundong Lyu Architecture
          </div>
          <h1 className="view-title">Durable Agent Streaming &amp; Chaos Verification</h1>
          <p className="view-subtitle">
            Interactive simulator of Maxima&apos;s Go SSE + Postgres + Redis + Temporal architecture:
            subscribe-first gap-free reconnect, heartbeat-checkpointed retries, multi-viewer replay,
            and post-run event compaction.
          </p>
        </div>
        <div className="view-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch(applySafePreset())}
          >
            <ShieldCheck size={14} />
            Maxima Production Mode
          </button>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            onClick={() => dispatch(applyDoubleBugPreset())}
          >
            <Zap size={14} />
            Trigger Both Bugs
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => dispatch(runChaosSimulation())}
          >
            <Play size={14} />
            Run Chaos Simulation
          </button>
        </div>
      </div>

      {/* Interactive Control Deck */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              <Activity size={15} color="#2563eb" />
              Chaos Injection &amp; Recovery Strategy Deck
            </h2>
            <p className="section-desc">
              Toggle reconnect ordering, Temporal retry checkpointing, mid-turn SSE drops, worker
              OOM crashes, and post-run compaction — simulation re-executes live.
            </p>
          </div>
          <span className="pill pill-neutral mono">
            Run #{stream.runCounter} • {stream.scenarioId}
          </span>
        </div>

        <div className="card-body stack-md">
          <div className="control-deck">
            {/* Reconnect Strategy */}
            <div className="strategy-group">
              <div className="strategy-label">SSE Reconnect Ordering (Last-Event-ID)</div>
              <div className="strategy-toggle">
                <button
                  type="button"
                  className={`strategy-option ${
                    stream.reconnectStrategy === "subscribe_first" ? "selected-safe" : ""
                  }`}
                  onClick={() => dispatch(setReconnectStrategy("subscribe_first"))}
                >
                  <div className="strategy-option-title">
                    Subscribe-First
                    <span className="pill pill-ok">Maxima Go Fix</span>
                  </div>
                  <div className="strategy-option-desc">
                    Subscribe to Redis pub/sub first, query Postgres backlog, dedupe by seq
                  </div>
                </button>
                <button
                  type="button"
                  className={`strategy-option ${
                    stream.reconnectStrategy === "query_first_buggy" ? "selected-buggy" : ""
                  }`}
                  onClick={() => dispatch(setReconnectStrategy("query_first_buggy"))}
                >
                  <div className="strategy-option-title">
                    Naive Query-First
                    <span className="pill pill-danger">Gap Bug</span>
                  </div>
                  <div className="strategy-option-desc">
                    Queries Postgres before subscribing — drops live events in the race window
                  </div>
                </button>
              </div>
            </div>

            {/* Temporal Retry Strategy */}
            <div className="strategy-group">
              <div className="strategy-label">Temporal Worker Retry Checkpointing</div>
              <div className="strategy-toggle">
                <button
                  type="button"
                  className={`strategy-option ${
                    stream.retryStrategy === "temporal_heartbeat_checkpoint"
                      ? "selected-safe"
                      : ""
                  }`}
                  onClick={() => dispatch(setRetryStrategy("temporal_heartbeat_checkpoint"))}
                >
                  <div className="strategy-option-title">
                    Heartbeat Checkpointed
                    <span className="pill pill-ok">Exactly-Once</span>
                  </div>
                  <div className="strategy-option-desc">
                    Resumes from completedToolCallIds &amp; emittedSeqHwm — 0 duplicate JEs
                  </div>
                </button>
                <button
                  type="button"
                  className={`strategy-option ${
                    stream.retryStrategy === "uncheckpointed_retry_buggy"
                      ? "selected-buggy"
                      : ""
                  }`}
                  onClick={() => dispatch(setRetryStrategy("uncheckpointed_retry_buggy"))}
                >
                  <div className="strategy-option-title">
                    Uncheckpointed Retry
                    <span className="pill pill-danger">Double-JE Bug</span>
                  </div>
                  <div className="strategy-option-desc">
                    Restarts activity from step 0 — emits nested RUN_STARTED &amp; double-stages JEs
                  </div>
                </button>
              </div>
            </div>
          </div>

          {/* Chaos Switches */}
          <div className="chaos-switches">
            <div className="chaos-box">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={stream.dropEnabled}
                  onChange={(e) => dispatch(setDropEnabled(e.target.checked))}
                />
                <span>Drop SSE Mid-Turn</span>
              </label>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, color: "var(--ink-muted)" }}>
                <span>Disconnect after seq:</span>
                <strong className="mono">{stream.dropAfterEventIndex}</strong>
              </div>
              <input
                type="range"
                aria-label="Drop SSE after event sequence"
                min={5}
                max={42}
                value={stream.dropAfterEventIndex}
                disabled={!stream.dropEnabled}
                onChange={(e) => dispatch(setDropAfterEventIndex(Number(e.target.value)))}
              />
            </div>

            <div className="chaos-box">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={stream.crashEnabled}
                  onChange={(e) => dispatch(setCrashEnabled(e.target.checked))}
                />
                <span>Crash Worker Mid-Activity</span>
              </label>
              <select
                aria-label="Crash worker at step"
                className="search-input"
                style={{ minWidth: 0, width: "100%", fontSize: 12 }}
                value={stream.crashAtStepIndex}
                disabled={!stream.crashEnabled}
                onChange={(e) => dispatch(setCrashAtStepIndex(Number(e.target.value)))}
              >
                {STEP_LABELS.map((label, idx) => (
                  <option key={label} value={idx}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div className="chaos-box">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={stream.enableCompaction}
                  onChange={(e) => dispatch(setEnableCompaction(e.target.checked))}
                />
                <span>Post-Run Compaction</span>
              </label>
              <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                Collapses token &amp; tool-arg deltas in Postgres while preserving monotonic{" "}
                <span className="mono">seq</span> cursors for Slack / late viewers.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 5-Card KPI Strip */}
      <div className="kpi-grid-5">
        <div className={`kpi-card ${stats.healthy ? "kpi-ok" : "kpi-danger"}`}>
          <div className="kpi-label">Stream Health</div>
          <div className="kpi-value" style={{ fontSize: 17 }}>
            {stats.healthy ? "Healthy" : "Protocol Corrupted"}
          </div>
          <div className="kpi-meta">
            {stats.healthy ? "Zero gaps & exact-once ERP" : "Invariant breach detected"}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Raw vs Compacted</div>
          <div className="kpi-value" style={{ fontSize: 18 }}>
            {stats.rawEventCount} -&gt; {stats.compactedEventCount}
          </div>
          <div className="kpi-meta">
            {stream.enableCompaction ? (
              <strong className="num-pos mono">-{stats.compactionSavingsPct.toFixed(0)}% rows</strong>
            ) : (
              <span>Compaction disabled</span>
            )}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Deduped Overlap</div>
          <div className="kpi-value">{stats.primaryDeduped}</div>
          <div className="kpi-meta">Subscribe-first overlap skipped</div>
        </div>

        <div className={`kpi-card ${doublePosted ? "kpi-danger" : "kpi-ok"}`}>
          <div className="kpi-label">ERP JE Post Execs</div>
          <div className="kpi-value" style={{ fontSize: 17 }}>
            {doublePosted
              ? `${maxErpExecutions}x DOUBLE POSTED!`
              : `${maxErpExecutions || 1}x Exactly Once`}
          </div>
          <div className="kpi-meta mono">
            {erpEntries.map(([id, c]) => `${id}: ${c}x`).join(", ") || "No side effects"}
          </div>
        </div>

        <div className={`kpi-card ${totalViolations > 0 ? "kpi-danger" : "kpi-ok"}`}>
          <div className="kpi-label">Protocol Violations</div>
          <div className="kpi-value">{totalViolations}</div>
          <div className="kpi-meta">
            Primary: {stats.primaryViolations} • Slack: {stats.slackViolations}
          </div>
        </div>
      </div>

      {/* Side-by-Side Multi-Viewer Comparison */}
      <div className="two-col-grid">
        {renderViewerCard(
          primaryViewer,
          "Live SSE browser tab reconnecting via Last-Event-ID after network drop"
        )}
        {renderViewerCard(
          slackViewer,
          "Secondary viewer catching up asynchronously from compacted Postgres event log"
        )}
      </div>

      {/* Timeline Notes & Temporal Heartbeat Log */}
      <div className="two-col-grid">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="section-title">Simulation Timeline &amp; Chaos Events</h2>
              <p className="section-desc">Ordered execution log across broker, worker, and viewers</p>
            </div>
            <span className="pill pill-neutral mono">{timelineNotes.length} notes</span>
          </div>
          <div className="card-body stack-sm">
            {timelineNotes.map((note, idx) => (
              <div
                key={`${note.atSeq}-${idx}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--border)",
                  background:
                    note.kind === "bug"
                      ? "var(--danger-bg)"
                      : note.kind === "chaos"
                      ? "var(--warn-bg)"
                      : note.kind === "recovery"
                      ? "var(--ok-bg)"
                      : "var(--bg-canvas)",
                  fontSize: 12,
                }}
              >
                <span className="finding-code">seq {note.atSeq}</span>
                <span
                  className={`pill ${
                    note.kind === "bug"
                      ? "pill-danger"
                      : note.kind === "chaos"
                      ? "pill-warn"
                      : note.kind === "recovery"
                      ? "pill-ok"
                      : "pill-info"
                  }`}
                >
                  {note.kind.toUpperCase()}
                </span>
                <span style={{ flex: 1 }}>{note.text}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="section-title">
                <Database size={15} color="#2563eb" />
                Temporal Activity Heartbeat Checkpoints
              </h2>
              <p className="section-desc">
                Durable checkpoint snapshots enabling exact-once resume across worker crashes
              </p>
            </div>
            <span className="pill pill-info mono">{heartbeatLog.length} heartbeats</span>
          </div>
          <div className="table-wrap">
            {heartbeatLog.length === 0 ? (
              <div className="card-body cell-sub">
                No Temporal heartbeats recorded —{" "}
                <strong style={{ color: "var(--danger-text)" }}>
                  uncheckpointed retry mode leaves worker state ephemeral!
                </strong>
              </div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Attempt</th>
                    <th>Seq HWM</th>
                    <th>Steps Done</th>
                    <th>Tool Calls</th>
                    <th>ERP Side Effects</th>
                  </tr>
                </thead>
                <tbody>
                  {heartbeatLog.map((hb, idx) => (
                    <tr key={`hb-${hb.attempt}-${hb.emittedSeqHwm}-${idx}`}>
                      <td className="mono">#{hb.attempt}</td>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        seq {hb.emittedSeqHwm}
                      </td>
                      <td className="mono">{hb.completedStepIds.length}/5</td>
                      <td className="mono">{hb.completedToolCallIds.length}</td>
                      <td>
                        {hb.erpSideEffectsRecorded.length > 0 ? (
                          <span className="pill pill-ok mono">
                            <CheckCircle2 size={11} /> {hb.erpSideEffectsRecorded.join(", ")}
                          </span>
                        ) : (
                          <span className="cell-sub">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Expandable AG-UI Wire Inspector */}
      <details className="card">
        <summary
          style={{
            padding: "13px 18px",
            cursor: "pointer",
            fontWeight: 600,
            fontSize: 13.5,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span>
            Inspect AG-UI Wire Frames (SSE <span className="mono">id: &lt;seq&gt;</span> &amp;
            Compacted Postgres Log)
          </span>
          <span className="pill pill-info mono">
            {compactedPostgresEvents.length} compacted / {rawPostgresEvents.length} raw
          </span>
        </summary>
        <div className="card-body stack-sm" style={{ borderTop: "1px solid var(--border)" }}>
          <div className="filter-bar">
            <div className="pill-group">
              <button
                type="button"
                className={`filter-pill ${wireMode === "compacted" ? "active" : ""}`}
                onClick={() => setWireMode("compacted")}
              >
                Compacted Postgres Log ({compactedPostgresEvents.length})
              </button>
              <button
                type="button"
                className={`filter-pill ${wireMode === "raw" ? "active" : ""}`}
                onClick={() => setWireMode("raw")}
              >
                Raw Emitted SSE Stream ({rawPostgresEvents.length})
              </button>
            </div>
            <span className="cell-sub">
              Showing first {Math.min(inspectedEvents.length, 30)} of {inspectedEvents.length} frames
            </span>
          </div>
          <pre className="code-block" style={{ maxHeight: 340 }}>
            {inspectedEvents
              .slice(0, 30)
              .map(formatSseFrame)
              .join("\n\n")}
          </pre>
        </div>
      </details>
    </div>
  );
}
