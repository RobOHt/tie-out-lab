import { describe, expect, it } from "vitest";
import {
  applyAguiEvent,
  buildScenarioAgentScript,
  compactAguiEvents,
  createViewerState,
  simulateDurableRun,
} from "../src/stream/index.js";
import {
  LIVE_AUDIT_DATE,
  LIVE_AUDIT_FINDINGS,
  simulateMcpRequest,
} from "../src/audit/liveAudit.js";
import { EVAL_CASES, runAllEvals, runEvalsByCategory } from "../src/evals/suite.js";

describe("48-case deterministic eval suite", () => {
  it("contains exactly 48 cases across the 6 required categories", () => {
    expect(EVAL_CASES.length).toBe(48);
    const summary = runAllEvals();
    expect(summary.byCategory.false_tie.total).toBe(10);
    expect(summary.byCategory.double_entry.total).toBe(8);
    expect(summary.byCategory.matching_fx.total).toBe(10);
    expect(summary.byCategory.sod_period_lock.total).toBe(6);
    expect(summary.byCategory.durable_stream.total).toBe(10);
    expect(summary.byCategory.mcp_cors.total).toBe(4);
  });

  it("passes 48/48 deterministic evals", () => {
    const summary = runAllEvals();
    const failures = summary.results
      .filter((r) => !r.passed)
      .map((r) => `${r.id} (${r.name}): ${r.detail}`);
    expect(failures).toEqual([]);
    expect(summary.passed).toBe(48);
    expect(summary.failed).toBe(0);
    expect(summary.passRatePct).toBe(100);
  });

  it("supports category filtering via runEvalsByCategory", () => {
    const ds = runEvalsByCategory("durable_stream");
    expect(ds.total).toBe(10);
    expect(ds.passed).toBe(10);
  });
});

describe("Durable AG-UI protocol & chaos broker", () => {
  it("keeps applyAguiEvent strictly pure and immutable", () => {
    const initial = createViewerState("v1", "Immutability Check");
    const next = applyAguiEvent(initial, {
      seq: 1,
      threadId: "t1",
      runId: "r1",
      timestampMs: 1000,
      type: "RUN_STARTED",
    });
    expect(initial.lastSeq).toBe(0);
    expect(initial.activeRunId).toBeNull();
    expect(initial.receivedEvents).toHaveLength(0);
    expect(next.lastSeq).toBe(1);
    expect(next.activeRunId).toBe("r1");
    expect(next.receivedEvents).toHaveLength(1);
  });

  it("flags DUPLICATE_SEQ and UNBRACKETED_TOOL_ARGS cleanly", () => {
    let viewer = createViewerState("v2", "Violation Check");
    viewer = applyAguiEvent(viewer, {
      seq: 1,
      threadId: "t1",
      runId: "r1",
      timestampMs: 1000,
      type: "RUN_STARTED",
    });
    viewer = applyAguiEvent(viewer, {
      seq: 1,
      threadId: "t1",
      runId: "r1",
      timestampMs: 1010,
      type: "TOOL_CALL_ARGS",
      toolCallId: "tc-missing",
      delta: "{}",
    });
    expect(viewer.corrupted).toBe(true);
    const kinds = viewer.violations.map((v) => v.kind);
    expect(kinds).toContain("DUPLICATE_SEQ");
    expect(kinds).toContain("UNBRACKETED_TOOL_ARGS");
  });

  it("generates 5-step accounting scripts for all 3 scenarios with side-effect step", () => {
    for (const id of ["apr-false-tie", "multi-entity-clearing", "mar-clean-close"] as const) {
      const steps = buildScenarioAgentScript(id);
      expect(steps).toHaveLength(5);
      expect(steps.some((s) => s.toolCall?.isSideEffect === true)).toBe(true);
    }
  });

  it("disables compaction cleanly when enableCompaction is false", () => {
    const sim = simulateDurableRun({
      threadId: "thr-no-compact",
      runId: "run-no-compact",
      scenarioId: "apr-false-tie",
      reconnectStrategy: "subscribe_first",
      retryStrategy: "temporal_heartbeat_checkpoint",
      dropAfterEventIndex: null,
      crashAtStepIndex: null,
      enableCompaction: false,
    });
    expect(sim.stats.compactionSavingsPct).toBe(0);
    expect(sim.stats.compactedEventCount).toBe(sim.stats.rawEventCount);
    expect(sim.stats.healthy).toBe(true);
  });

  it("preserves exact message & tool parity between raw and compacted streams", () => {
    const sim = simulateDurableRun({
      threadId: "thr-parity",
      runId: "run-parity",
      scenarioId: "apr-false-tie",
      reconnectStrategy: "subscribe_first",
      retryStrategy: "temporal_heartbeat_checkpoint",
      dropAfterEventIndex: null,
      crashAtStepIndex: null,
      enableCompaction: true,
    });
    expect(sim.stats.rawEventCount).toBeGreaterThanOrEqual(45);
    expect(sim.stats.rawEventCount).toBeLessThanOrEqual(68);
    expect(sim.stats.compactedEventCount).toBeGreaterThanOrEqual(12);
    expect(sim.stats.compactedEventCount).toBeLessThanOrEqual(16);
    expect(sim.stats.compactionSavingsPct).toBeGreaterThanOrEqual(65);
    expect(sim.slackViewer.messages).toEqual(sim.primaryViewer.messages);
    expect(sim.slackViewer.toolCalls).toEqual(sim.primaryViewer.toolCalls);
    expect(sim.slackViewer.stepsCompleted).toEqual(sim.primaryViewer.stepsCompleted);

    // Also verify standalone compactAguiEvents produces identical output
    expect(compactAguiEvents(sim.rawPostgresEvents)).toEqual(sim.compactedPostgresEvents);
  });
});

describe("Live public surface & MCP CORS audit", () => {
  it("records the verified 2026-12-21 MCP CORS finding", () => {
    expect(LIVE_AUDIT_DATE).toBe("2026-12-21");
    expect(LIVE_AUDIT_FINDINGS).toHaveLength(1);
    expect(LIVE_AUDIT_FINDINGS.map((f) => f.severity)).toEqual(["high"]);
    expect(LIVE_AUDIT_FINDINGS[0]?.id).toBe("MCP-CORS-01");
  });

  it("models /.well-known metadata endpoint, /health, and untrusted origins accurately", () => {
    const metaOpt = simulateMcpRequest({
      mode: "before_fix",
      method: "OPTIONS",
      path: "/.well-known/oauth-protected-resource/mcp",
      origin: "https://claude.ai",
      hasBearerToken: false,
    });
    expect(metaOpt.status).toBe(204);
    expect(metaOpt.headers["Access-Control-Allow-Origin"]).toBe("*");

    const healthGet = simulateMcpRequest({
      mode: "after_fix",
      method: "GET",
      path: "/health",
      origin: "https://claude.ai",
      hasBearerToken: false,
    });
    expect(healthGet.status).toBe(200);

    const untrustedOpt = simulateMcpRequest({
      mode: "after_fix",
      method: "OPTIONS",
      path: "/mcp",
      origin: "https://evil.example",
      hasBearerToken: false,
    });
    expect(untrustedOpt.status).toBe(403);
    expect(untrustedOpt.browserWouldBlock).toBe(true);
  });
});
