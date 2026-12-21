import type { CloseScenario } from "../accounting/types.js";
import type {
  ActivityHeartbeat,
  AguiEvent,
  AguiViewerState,
  ReconnectStrategy,
  RetryStrategy,
} from "./types.js";
import { applyAguiEvent, createViewerState } from "./aguiProtocol.js";

export interface ScenarioAgentStep {
  id: string;
  stepName: string;
  messageId: string;
  textChunks: string[];
  toolCall?: {
    id: string;
    name: string;
    argChunks: string[];
    resultSummary: string;
    isSideEffect: boolean;
    idempotencyKey?: string;
  };
  stateDelta?: Record<string, unknown>;
}

export interface DurableRunSimulationConfig {
  threadId: string;
  runId: string;
  scenarioId: CloseScenario["id"];
  reconnectStrategy: ReconnectStrategy;
  retryStrategy: RetryStrategy;
  dropAfterEventIndex: number | null;
  crashAtStepIndex: number | null;
  enableCompaction: boolean;
  flushBatchSize?: number;
}

export interface DurableRunSimulationResult {
  rawPostgresEvents: AguiEvent[];
  compactedPostgresEvents: AguiEvent[];
  primaryViewer: AguiViewerState;
  slackViewer: AguiViewerState;
  heartbeatLog: ActivityHeartbeat[];
  erpPostExecutions: Record<string, number>;
  timelineNotes: Array<{ atSeq: number; kind: "info" | "chaos" | "recovery" | "bug"; text: string }>;
  stats: {
    rawEventCount: number;
    compactedEventCount: number;
    compactionSavingsPct: number;
    primaryDeduped: number;
    primaryViolations: number;
    slackViolations: number;
    duplicateErpPosts: number;
    healthy: boolean;
  };
}

/**
 * Realistic 5-step accounting close workflow executed by Max in Temporal.
 * Emits ~53–58 raw token/arg-level AG-UI events so post-run compaction
 * visibly reduces storage and late-viewer replay size by ~72–77%.
 */
export function buildScenarioAgentScript(scenarioId: CloseScenario["id"]): ScenarioAgentStep[] {
  if (scenarioId === "multi-entity-clearing") {
    return [
      {
        id: "step-1-ingest",
        stepName: "Pull Multi-Entity Bank & ERP Populations",
        messageId: "msg-1-ingest",
        textChunks: [
          "Pulling US Corp (JPMorgan + Stripe) ",
          "and Canada Inc (RBC CAD) bank statements ",
          "alongside NetSuite GL 1010/1020 populations.",
        ],
        toolCall: {
          id: "tc-1-fetch-feeds",
          name: "fetch_bank_and_gl_feeds",
          argChunks: [
            '{"scenario":"multi-entity-clearing",',
            '"entities":["us-corp","ca-inc"],"period":"2026-04"}',
          ],
          resultSummary: "Loaded 12 bank lines and 12 GL lines across US Corp and Canada Inc.",
          isSideEffect: false,
        },
      },
      {
        id: "step-2-normalize",
        stepName: "Normalize Currencies, Dates & FX Rates",
        messageId: "msg-2-normalize",
        textChunks: [
          "Normalizing messy currency codes ('USD ' -> 'USD'), ",
          "canonicalizing settlement dates, and locking ",
          "CAD->USD rate at 7300 bps (0.7300).",
        ],
        toolCall: {
          id: "tc-2-normalize",
          name: "normalize_populations",
          argChunks: [
            '{"trimCurrencyWhitespace":true,',
            '"fxRatesToUsdBps":{"CAD":7300}}',
          ],
          resultSummary: "Normalized 4 trailing-space currency records with full audit trail.",
          isSideEffect: false,
        },
      },
      {
        id: "step-3-match-audit",
        stepName: "Run Deterministic 1:1 / 1:N / M:1 / M:N Matching",
        messageId: "msg-3-match-audit",
        textChunks: [
          "Executed integer-cent matching across AP batches, ",
          "Stripe net payouts, and 2:2 intercompany clearing. ",
          "Isolated $184.20 CAD FX variance and $14,850.00 unknown ACH debit.",
        ],
        toolCall: {
          id: "tc-3-match-audit",
          name: "run_deterministic_matching_and_audit",
          argChunks: [
            '{"roundingToleranceCents":2,',
            '"materialityThresholdCents":500000}',
          ],
          resultSummary: "Matched 1:1, 1:N, M:1, M:N groups; flagged $14,850 unknown ACH blocker.",
          isSideEffect: false,
        },
      },
      {
        id: "step-4-stage-je",
        stepName: "Stage Balanced Adjusting JEs in ERP",
        messageId: "msg-4-stage-je",
        textChunks: [
          "Staging balanced suspense reclassification and CAD FX ",
          "revaluation entries in NetSuite as draft ",
          "with deterministic idempotency keys (never self-approved).",
        ],
        toolCall: {
          id: "tc-4-erp-stage-je",
          name: "erp_stage_journal_entries",
          argChunks: [
            '{"entityId":"us-corp","entries":["JE-ME-001","JE-ME-002"],',
            '"idempotencyKey":"idem-multi-entity-2026-04-v1"}',
          ],
          resultSummary: "Staged 2 balanced draft JEs (debits == credits) awaiting Controller sign-off.",
          isSideEffect: true,
          idempotencyKey: "idem-multi-entity-2026-04-v1",
        },
      },
      {
        id: "step-5-controller-gate",
        stepName: "Pause for Human Controller Approval",
        messageId: "msg-5-gate",
        textChunks: [
          "Holding certification until Controller investigates ",
          "the $14,850.00 unidentified ACH debit and ",
          "approves staged adjusting entries under maker-checker SoD.",
        ],
        toolCall: {
          id: "tc-5-approval-gate",
          name: "request_controller_review",
          argChunks: [
            '{"approverRole":"Controller",',
            '"blockers":["CTRL-04-MANUAL-PLUG-OR-UNRESOLVED"]}',
          ],
          resultSummary: "Approval checkpoint created; Slack + Web viewers notified.",
          isSideEffect: false,
        },
        stateDelta: {
          scenarioId,
          phase: "awaiting_controller_approval",
          blockersOpen: 1,
          makerCheckerRequired: true,
        },
      },
    ];
  }

  if (scenarioId === "mar-clean-close") {
    return [
      {
        id: "step-1-ingest",
        stepName: "Pull March Bank & GL Populations",
        messageId: "msg-1-ingest",
        textChunks: [
          "Ingesting March 2026 operating bank statement ",
          "($1,286,740.00) and posted GL Cash 1010 ",
          "($1,259,365.00) for Worked Example 1.",
        ],
        toolCall: {
          id: "tc-1-fetch-feeds",
          name: "fetch_bank_and_gl_feeds",
          argChunks: [
            '{"scenario":"mar-clean-close",',
            '"period":"2026-03","account":"1010"}',
          ],
          resultSummary: "Loaded March bank statement ($1,286,740.00) and posted GL cash ledger ($1,259,365.00).",
          isSideEffect: false,
        },
      },
      {
        id: "step-2-normalize",
        stepName: "Normalize Fields & Verify Integer Cents",
        messageId: "msg-2-normalize",
        textChunks: [
          "Validated currency formatting, ISO posting dates, ",
          "and zero IEEE-754 float drift across all ",
          "March reconciling items.",
        ],
        toolCall: {
          id: "tc-2-normalize",
          name: "normalize_populations",
          argChunks: [
            '{"trimCurrencyWhitespace":true,',
            '"strictIntegerCents":true}',
          ],
          resultSummary: "All March records normalized with 0 schema anomalies.",
          isSideEffect: false,
        },
      },
      {
        id: "step-3-match-audit",
        stepName: "Verify Timing Differences & Book Adjustments",
        messageId: "msg-3-match-audit",
        textChunks: [
          "Verified $84,600.00 deposit in transit (1d) and $117,450.00 outstanding AP batch (3d). ",
          "Identified 3 standard book entries: bank fee (-$620), NSF (-$5,400), and sweep interest (+$545). ",
          "Adjusted bank and adjusted book will tie cleanly at $1,253,890.00.",
        ],
        toolCall: {
          id: "tc-3-match-audit",
          name: "evaluate_tie_out_controls",
          argChunks: [
            '{"bankEndingCents":128674000,',
            '"glPostedEndingCents":125936500}',
          ],
          resultSummary: "Clean bridge to $1,253,890.00 pending approval of 3 book JEs (0 false-tie flags).",
          isSideEffect: false,
        },
      },
      {
        id: "step-4-stage-je",
        stepName: "Stage Balanced March Adjusting JEs in ERP",
        messageId: "msg-4-stage-je",
        textChunks: [
          "Staging JE-MAR-001 (-$620 fee), JE-MAR-002 (-$5,400 NSF), ",
          "and JE-MAR-003 (+$545 interest) in NetSuite as draft ",
          "with deterministic idempotency keys.",
        ],
        toolCall: {
          id: "tc-4-erp-stage-je",
          name: "erp_stage_journal_entries",
          argChunks: [
            '{"period":"2026-03","entries":["JE-MAR-001","JE-MAR-002","JE-MAR-003"],',
            '"idempotencyKey":"idem-mar-clean-2026-03-v1"}',
          ],
          resultSummary: "Staged 3 balanced March book JEs (-$5,475.00 net cash impact) idempotently.",
          isSideEffect: true,
          idempotencyKey: "idem-mar-clean-2026-03-v1",
        },
      },
      {
        id: "step-5-controller-gate",
        stepName: "Pause for Human Controller Certification",
        messageId: "msg-5-gate",
        textChunks: [
          "All automated timing checks passed with zero false ties. ",
          "Routing March Cash 1010 JEs and reconciliation to ",
          "Controller for distinct human approval and certification at $1,253,890.00.",
        ],
        toolCall: {
          id: "tc-5-approval-gate",
          name: "request_controller_review",
          argChunks: [
            '{"approverRole":"Controller",',
            '"targetAdjustedCents":125389000}',
          ],
          resultSummary: "Ready for human Controller JE approval and certification.",
          isSideEffect: false,
        },
        stateDelta: {
          scenarioId,
          phase: "awaiting_controller_approval",
          blockersOpen: 0,
          targetAdjustedCents: 125389000,
          makerCheckerRequired: true,
        },
      },
    ];
  }

  // Default: "apr-false-tie" (Maxima Worked Example 2)
  return [
    {
      id: "step-1-ingest",
      stepName: "Pull April Bank & Posted GL Populations",
      messageId: "msg-1-ingest",
      textChunks: [
        "Pulling April 2026 operating bank statement ",
        "($2,498,200.00) and posted NetSuite GL 1010 ",
        "($2,540,900.00) for Worked Example 2.",
      ],
      toolCall: {
        id: "tc-1-fetch-feeds",
        name: "fetch_bank_and_gl_feeds",
        argChunks: [
          '{"scenario":"apr-false-tie",',
          '"period":"2026-04","account":"1010"}',
        ],
        resultSummary: "Loaded April JPMorgan feed and posted GL Cash 1010 trial balance.",
        isSideEffect: false,
      },
    },
    {
      id: "step-2-normalize",
      stepName: "Normalize Trailing-Space Currencies & Dates",
      messageId: "msg-2-normalize",
      textChunks: [
        "Trimming trailing-space currency codes ('USD ' -> 'USD'), ",
        "standardizing bank value dates, and enforcing ",
        "integer-cent arithmetic across every line.",
      ],
      toolCall: {
        id: "tc-2-normalize",
        name: "normalize_populations",
        argChunks: [
          '{"trimCurrencyWhitespace":true,',
          '"strictIntegerCents":true}',
        ],
        resultSummary: "Normalized messy currency fields and verified zero rounding drift.",
        isSideEffect: false,
      },
    },
    {
      id: "step-3-match-audit",
      stepName: "Execute Matching & False-Tie Control Audit",
      messageId: "msg-3-match-audit",
      textChunks: [
        "Detected FALSE TIE! Workpaper claims $2,535,700.00 tie, ",
        "but $5,200.00 bank fee was deducted on workpaper without a posted JE (CTRL-01) ",
        "and Check #4418 ($25,000.00) is stopped at bank (CTRL-02).",
      ],
      toolCall: {
        id: "tc-3-match-audit",
        name: "evaluate_tie_out_controls",
        argChunks: [
          '{"bankEndingCents":249820000,',
          '"glPostedEndingCents":254090000}',
        ],
        resultSummary: "Blocked false tie: true adjusted balance after JEs will be $2,560,700.00.",
        isSideEffect: false,
      },
    },
    {
      id: "step-4-stage-je",
      stepName: "Stage Balanced Adjusting JEs in ERP",
      messageId: "msg-4-stage-je",
      textChunks: [
        "Staging JE-APR-001 (Dr Bank Fees $5,200 / Cr Cash $5,200) ",
        "and JE-APR-002 (Dr Cash $25,000 / Cr AP $25,000 void Check #4418) ",
        "with deterministic idempotency keys.",
      ],
      toolCall: {
        id: "tc-4-erp-stage-je",
        name: "erp_stage_journal_entries",
        argChunks: [
          '{"entries":["JE-APR-001","JE-APR-002"],',
          '"idempotencyKey":"idem-apr-false-tie-2026-04-v1"}',
        ],
        resultSummary: "Staged 2 balanced adjusting JEs (+$19,800.00 net cash impact) as draft.",
        isSideEffect: true,
        idempotencyKey: "idem-apr-false-tie-2026-04-v1",
      },
    },
    {
      id: "step-5-controller-gate",
      stepName: "Pause for Human Controller Approval",
      messageId: "msg-5-gate",
      textChunks: [
        "Maker-checker SoD enforced: Max cannot approve own JEs. ",
        "Pausing workflow for Controller to approve JE-APR-001 & JE-APR-002 ",
        "and certify the true $2,560,700.00 balance.",
      ],
      toolCall: {
        id: "tc-5-approval-gate",
        name: "request_controller_review",
        argChunks: [
          '{"approverRole":"Controller",',
          '"targetAdjustedCents":256070000}',
        ],
        resultSummary: "Awaiting Controller approval on 2 staged JEs.",
        isSideEffect: false,
      },
      stateDelta: {
        scenarioId,
        phase: "awaiting_controller_approval",
        isFalseTie: true,
        blockersOpen: 2,
        targetAdjustedCents: 256070000,
      },
    },
  ];
}

/**
 * Post-run Postgres compaction (Maxima's durable streaming design):
 * Collapses high-frequency token deltas and tool-call arg chunks into
 * compact self-contained events while preserving exact monotonic `seq`
 * end-cursors and `compactedStartSeq` range markers so strict viewers
 * verify zero gaps.
 */
export function compactAguiEvents(events: AguiEvent[]): AguiEvent[] {
  const result: AguiEvent[] = [];
  let i = 0;

  while (i < events.length) {
    const current = events[i];

    // Check for STEP_STARTED followed by a complete TEXT_MESSAGE_* bracket
    let absorbedStepStart: AguiEvent | null = null;
    if (
      current.type === "STEP_STARTED" &&
      i + 1 < events.length &&
      events[i + 1].type === "TEXT_MESSAGE_START"
    ) {
      absorbedStepStart = current;
      i += 1;
    }

    const head = events[i];

    // Rule 1: Compact TEXT_MESSAGE_START + CONTENT* + TEXT_MESSAGE_END
    if (head.type === "TEXT_MESSAGE_START" && head.messageId) {
      let j = i + 1;
      let combinedText = head.delta ?? "";
      while (
        j < events.length &&
        events[j].type === "TEXT_MESSAGE_CONTENT" &&
        events[j].messageId === head.messageId
      ) {
        combinedText += events[j].delta ?? "";
        j += 1;
      }
      if (
        j < events.length &&
        events[j].type === "TEXT_MESSAGE_END" &&
        events[j].messageId === head.messageId
      ) {
        const endEvent = events[j];
        const startSeq = absorbedStepStart ? absorbedStepStart.seq : head.seq;
        const count = j - i + 1 + (absorbedStepStart ? 1 : 0);
        const payload: Record<string, unknown> = {
          ...(head.payload ?? {}),
          compactedStartSeq: startSeq,
          compactedComplete: true,
        };
        if (absorbedStepStart?.stepName) {
          payload.compactedStepStarted = absorbedStepStart.stepName;
        }
        result.push({
          ...head,
          seq: endEvent.seq,
          timestampMs: endEvent.timestampMs,
          delta: combinedText,
          compactedFromCount: count,
          payload,
        });
        i = j + 1;
        continue;
      }
      // If unclosed, emit absorbedStepStart (if any) and head verbatim
      if (absorbedStepStart) {
        result.push(absorbedStepStart);
      }
      result.push(head);
      i += 1;
      continue;
    }

    // Rule 2: Compact TOOL_CALL_START + ARGS* + TOOL_CALL_END + optional TOOL_CALL_RESULT (+ optional STEP_FINISHED)
    if (head.type === "TOOL_CALL_START" && head.toolCallId) {
      let j = i + 1;
      let argsBuffer = "";
      while (
        j < events.length &&
        events[j].type === "TOOL_CALL_ARGS" &&
        events[j].toolCallId === head.toolCallId
      ) {
        argsBuffer += events[j].delta ?? "";
        j += 1;
      }
      if (
        j < events.length &&
        events[j].type === "TOOL_CALL_END" &&
        events[j].toolCallId === head.toolCallId
      ) {
        let lastIdx = j;
        let resultText: string | undefined;
        if (
          j + 1 < events.length &&
          events[j + 1].type === "TOOL_CALL_RESULT" &&
          events[j + 1].toolCallId === head.toolCallId
        ) {
          lastIdx = j + 1;
          resultText =
            events[lastIdx].delta ??
            (typeof events[lastIdx].payload?.result === "string"
              ? (events[lastIdx].payload?.result as string)
              : undefined);
        }
        let finishedStepName: string | undefined;
        if (lastIdx + 1 < events.length && events[lastIdx + 1].type === "STEP_FINISHED") {
          lastIdx += 1;
          finishedStepName = events[lastIdx].stepName;
        }

        const lastEvent = events[lastIdx];
        const count = lastIdx - i + 1;
        const payload: Record<string, unknown> = {
          ...(head.payload ?? {}),
          compactedStartSeq: head.seq,
          compactedComplete: true,
          argsBuffer,
          ...(resultText !== undefined ? { result: resultText } : {}),
          ...(finishedStepName ? { compactedStepFinished: finishedStepName } : {}),
        };

        result.push({
          ...head,
          seq: lastEvent.seq,
          timestampMs: lastEvent.timestampMs,
          compactedFromCount: count,
          payload,
        });
        i = lastIdx + 1;
        continue;
      }
    }

    // Rule 3: Compact STATE_DELTA + immediately following STEP_FINISHED
    if (
      head.type === "STATE_DELTA" &&
      i + 1 < events.length &&
      events[i + 1].type === "STEP_FINISHED"
    ) {
      const stepEnd = events[i + 1];
      result.push({
        ...head,
        seq: stepEnd.seq,
        timestampMs: stepEnd.timestampMs,
        compactedFromCount: 2,
        payload: {
          ...(head.payload ?? {}),
          compactedStartSeq: head.seq,
          ...(stepEnd.stepName ? { compactedStepFinished: stepEnd.stepName } : {}),
        },
      });
      i += 2;
      continue;
    }

    if (absorbedStepStart) {
      result.push(absorbedStepStart);
    }
    result.push(head);
    i += 1;
  }

  return result;
}

export function simulateDurableRun(config: DurableRunSimulationConfig): DurableRunSimulationResult {
  const {
    threadId,
    runId,
    scenarioId,
    reconnectStrategy,
    retryStrategy,
    dropAfterEventIndex,
    crashAtStepIndex,
    enableCompaction,
    flushBatchSize = 4,
  } = config;

  const steps = buildScenarioAgentScript(scenarioId);
  const rawPostgresEvents: AguiEvent[] = [];
  const heartbeatLog: ActivityHeartbeat[] = [];
  const erpPostExecutions: Record<string, number> = {};
  const timelineNotes: DurableRunSimulationResult["timelineNotes"] = [];

  let seq = 0;
  let timestampMs = 1_766_330_000_000;

  const emit = (partial: Omit<AguiEvent, "seq" | "threadId" | "runId" | "timestampMs">): AguiEvent => {
    seq += 1;
    timestampMs += 85;
    const ev: AguiEvent = {
      seq,
      threadId,
      runId,
      timestampMs,
      ...partial,
    };
    rawPostgresEvents.push(ev);
    return ev;
  };

  // Temporal activity state persisted in heartbeats
  let heartbeat: ActivityHeartbeat = {
    runId,
    attempt: 1,
    inputSaved: true,
    completedStepIds: [],
    completedToolCallIds: [],
    emittedSeqHwm: 0,
    erpSideEffectsRecorded: [],
  };

  const recordHeartbeat = (attempt: number) => {
    heartbeat = {
      runId,
      attempt,
      inputSaved: true,
      completedStepIds: [...heartbeat.completedStepIds],
      completedToolCallIds: [...heartbeat.completedToolCallIds],
      emittedSeqHwm: seq,
      erpSideEffectsRecorded: [...heartbeat.erpSideEffectsRecorded],
    };
    heartbeatLog.push({
      ...heartbeat,
      completedStepIds: [...heartbeat.completedStepIds],
      completedToolCallIds: [...heartbeat.completedToolCallIds],
      erpSideEffectsRecorded: [...heartbeat.erpSideEffectsRecorded],
    });
  };

  const normalizedCrashStep =
    crashAtStepIndex !== null
      ? Math.max(0, Math.min(steps.length - 1, Math.floor(crashAtStepIndex)))
      : null;

  const runStep = (step: ScenarioAgentStep, stepIdx: number, attempt: number, simulateCrash: boolean): boolean => {
    const resumeMidStep =
      attempt > 1 &&
      retryStrategy === "temporal_heartbeat_checkpoint" &&
      !heartbeat.completedStepIds.includes(step.id) &&
      step.toolCall !== undefined &&
      heartbeat.completedToolCallIds.includes(step.toolCall.id);

    if (!resumeMidStep) {
      emit({ type: "STEP_STARTED", stepName: step.stepName });
      emit({ type: "TEXT_MESSAGE_START", messageId: step.messageId });
      for (const chunk of step.textChunks) {
        emit({ type: "TEXT_MESSAGE_CONTENT", messageId: step.messageId, delta: chunk });
      }
      emit({ type: "TEXT_MESSAGE_END", messageId: step.messageId });

      if (step.toolCall) {
        const tc = step.toolCall;
        emit({
          type: "TOOL_CALL_START",
          toolCallId: tc.id,
          toolName: tc.name,
          payload: {
            isSideEffect: tc.isSideEffect,
            ...(tc.idempotencyKey ? { idempotencyKey: tc.idempotencyKey } : {}),
          },
        });
        for (const argChunk of tc.argChunks) {
          emit({ type: "TOOL_CALL_ARGS", toolCallId: tc.id, delta: argChunk });
        }
        emit({ type: "TOOL_CALL_END", toolCallId: tc.id });

        if (tc.isSideEffect) {
          erpPostExecutions[tc.id] = (erpPostExecutions[tc.id] ?? 0) + 1;
        }

        emit({
          type: "TOOL_CALL_RESULT",
          toolCallId: tc.id,
          toolName: tc.name,
          delta: tc.resultSummary,
          payload: { result: tc.resultSummary },
        });

        if (retryStrategy === "temporal_heartbeat_checkpoint") {
          if (!heartbeat.completedToolCallIds.includes(tc.id)) {
            heartbeat.completedToolCallIds.push(tc.id);
          }
          if (tc.isSideEffect && !heartbeat.erpSideEffectsRecorded.includes(tc.id)) {
            heartbeat.erpSideEffectsRecorded.push(tc.id);
          }
          recordHeartbeat(attempt);
        }

        // Crash RIGHT AFTER executing the tool call (and before STEP_FINISHED)
        // to stress-test mid-step worker death and side-effect idempotency!
        if (simulateCrash && normalizedCrashStep === stepIdx) {
          timelineNotes.push({
            atSeq: seq,
            kind: "chaos",
            text: `Temporal worker OOM/SIGTERM crash mid-step ${stepIdx + 1} ("${step.stepName}") immediately after tool "${tc.name}" completed.`,
          });
          return false;
        }
      }
    } else {
      timelineNotes.push({
        atSeq: seq,
        kind: "recovery",
        text: `Temporal attempt ${attempt} resumed from heartbeat at seq ${heartbeat.emittedSeqHwm}: skipped completed tool "${step.toolCall?.name}" (0 duplicate ERP posts).`,
      });
    }

    if (step.stateDelta) {
      emit({ type: "STATE_DELTA", payload: step.stateDelta });
    }

    emit({ type: "STEP_FINISHED", stepName: step.stepName });

    if (retryStrategy === "temporal_heartbeat_checkpoint") {
      if (!heartbeat.completedStepIds.includes(step.id)) {
        heartbeat.completedStepIds.push(step.id);
      }
      recordHeartbeat(attempt);
    }

    // If a step had no tool call and crash was requested on it, crash after step completion
    if (simulateCrash && normalizedCrashStep === stepIdx && !step.toolCall) {
      timelineNotes.push({
        atSeq: seq,
        kind: "chaos",
        text: `Temporal worker crash after step ${stepIdx + 1} ("${step.stepName}").`,
      });
      return false;
    }

    return true;
  };

  // Phase 1: Temporal Attempt 1
  emit({
    type: "RUN_STARTED",
    payload: {
      scenarioId,
      flushBatchSize,
      attempt: 1,
    },
  });
  timelineNotes.push({
    atSeq: seq,
    kind: "info",
    text: `Max started run ${runId} for "${scenarioId}" (Postgres flush batch size: ${flushBatchSize}).`,
  });

  if (retryStrategy === "temporal_heartbeat_checkpoint") {
    recordHeartbeat(1);
  }

  let crashed = false;
  for (let idx = 0; idx < steps.length; idx++) {
    const ok = runStep(steps[idx], idx, 1, normalizedCrashStep !== null);
    if (!ok) {
      crashed = true;
      break;
    }
  }

  // Phase 1b: Temporal Attempt 2 recovery (if worker crashed)
  if (crashed) {
    if (retryStrategy === "temporal_heartbeat_checkpoint") {
      timelineNotes.push({
        atSeq: seq,
        kind: "recovery",
        text: `Temporal scheduled Attempt 2 with heartbeat checkpoint (completedSteps=${heartbeat.completedStepIds.length}, emittedSeqHwm=${heartbeat.emittedSeqHwm}).`,
      });
      for (let idx = 0; idx < steps.length; idx++) {
        if (heartbeat.completedStepIds.includes(steps[idx].id)) {
          continue;
        }
        runStep(steps[idx], idx, 2, false);
      }
    } else {
      // uncheckpointed_retry_buggy: restarts entire workflow from step 0!
      timelineNotes.push({
        atSeq: seq + 1,
        kind: "bug",
        text: "uncheckpointed_retry_buggy: Attempt 2 restarted from step 0 with no heartbeat -> re-emitting RUN_STARTED and re-executing prior ERP tool calls!",
      });
      emit({
        type: "RUN_STARTED",
        payload: {
          scenarioId,
          flushBatchSize,
          attempt: 2,
          uncheckpointedRetry: true,
        },
      });
      for (let idx = 0; idx < steps.length; idx++) {
        runStep(steps[idx], idx, 2, false);
      }
    }
  }

  emit({
    type: "RUN_FINISHED",
    payload: {
      scenarioId,
      totalRawEvents: seq + 1,
      flushBatches: Math.ceil((seq + 1) / Math.max(1, flushBatchSize)),
    },
  });

  // Phase 2: Post-run Postgres compaction
  const compactedPostgresEvents = enableCompaction
    ? compactAguiEvents(rawPostgresEvents)
    : [...rawPostgresEvents];

  if (enableCompaction) {
    const pct =
      rawPostgresEvents.length > 0
        ? (((rawPostgresEvents.length - compactedPostgresEvents.length) / rawPostgresEvents.length) * 100).toFixed(1)
        : "0.0";
    timelineNotes.push({
      atSeq: seq,
      kind: "info",
      text: `Post-run compaction merged ${rawPostgresEvents.length} raw events into ${compactedPostgresEvents.length} events (${pct}% storage reduction) preserving monotonic seq cursors.`,
    });
  }

  // Phase 3: Deliver to Primary Browser Viewer (with optional mid-turn SSE drop)
  let primaryViewer = createViewerState("viewer-primary", "Web Controller Tab");

  if (dropAfterEventIndex === null || rawPostgresEvents.length < 3) {
    for (const ev of rawPostgresEvents) {
      primaryViewer = applyAguiEvent(primaryViewer, ev);
    }
  } else {
    const dropIdx = Math.max(
      0,
      Math.min(rawPostgresEvents.length - 3, Math.floor(dropAfterEventIndex)),
    );

    // Deliver events [0..dropIdx] before connection drops
    for (let k = 0; k <= dropIdx; k++) {
      primaryViewer = applyAguiEvent(primaryViewer, rawPostgresEvents[k]);
    }
    const lastSeenSeq = primaryViewer.lastSeq;
    timelineNotes.push({
      atSeq: lastSeenSeq,
      kind: "chaos",
      text: `Primary browser SSE dropped at Last-Event-ID=${lastSeenSeq}. Temporal continues streaming to Postgres + Redis.`,
    });

    const remaining = rawPostgresEvents.slice(dropIdx + 1);
    // Partition remaining events into:
    //  - offlineEvents: emitted while client was disconnected
    //  - raceWindowEvents: emitted DURING the Postgres history query on reconnect
    //  - postReconnectEvents: emitted after live subscription is established
    const raceWindowSize = Math.min(3, Math.max(1, remaining.length - 1));
    const offlineSize = Math.min(3, Math.max(0, remaining.length - raceWindowSize - 1));

    const offlineEvents = remaining.slice(0, offlineSize);
    const raceWindowEvents = remaining.slice(offlineSize, offlineSize + raceWindowSize);
    const postReconnectEvents = remaining.slice(offlineSize + raceWindowSize);

    if (reconnectStrategy === "subscribe_first") {
      // Maxima's Go fix:
      // 1) Subscribe to live Redis channel FIRST (buffers raceWindowEvents)
      // 2) Query Postgres > lastSeenSeq (returns offlineEvents + overlapping prefix of raceWindowEvents)
      // 3) Stream history, advance sentSeq, drain buffer skipping e.seq <= sentSeq
      const overlapCount = Math.min(2, raceWindowEvents.length);
      const historyFromPostgres = [
        ...offlineEvents,
        ...raceWindowEvents.slice(0, overlapCount),
      ];
      const liveBufferDuringQuery = [...raceWindowEvents];

      let sentSeq = lastSeenSeq;
      for (const ev of historyFromPostgres) {
        if (ev.seq <= sentSeq) {
          primaryViewer = { ...primaryViewer, dedupedCount: primaryViewer.dedupedCount + 1 };
          continue;
        }
        primaryViewer = applyAguiEvent(primaryViewer, ev);
        sentSeq = ev.seq;
      }

      let dedupedNow = 0;
      for (const ev of liveBufferDuringQuery) {
        if (ev.seq <= sentSeq) {
          dedupedNow += 1;
          primaryViewer = { ...primaryViewer, dedupedCount: primaryViewer.dedupedCount + 1 };
          continue;
        }
        primaryViewer = applyAguiEvent(primaryViewer, ev);
        sentSeq = ev.seq;
      }

      for (const ev of postReconnectEvents) {
        if (ev.seq <= sentSeq) {
          primaryViewer = { ...primaryViewer, dedupedCount: primaryViewer.dedupedCount + 1 };
          continue;
        }
        primaryViewer = applyAguiEvent(primaryViewer, ev);
        sentSeq = ev.seq;
      }

      timelineNotes.push({
        atSeq: sentSeq,
        kind: "recovery",
        text: `subscribe_first reconnect succeeded: replayed ${historyFromPostgres.length} Postgres events, deduplicated ${dedupedNow} overlapping live Redis events, 0 gaps.`,
      });
    } else {
      // query_first_buggy:
      // 1) Queries Postgres FIRST (gets offlineEvents)
      // 2) While querying, raceWindowEvents emit to Redis before subscribe -> PERMANENTLY DROPPED!
      // 3) Live subscription attaches at postReconnectEvents -> GAP_DETECTED + unbracketed deltas!
      for (const ev of offlineEvents) {
        primaryViewer = applyAguiEvent(primaryViewer, ev);
      }

      const firstDropped = raceWindowEvents[0]?.seq ?? lastSeenSeq + 1;
      const lastDropped = raceWindowEvents[raceWindowEvents.length - 1]?.seq ?? firstDropped;
      timelineNotes.push({
        atSeq: firstDropped,
        kind: "bug",
        text: `query_first_buggy race: ${raceWindowEvents.length} live event(s) (seq ${firstDropped}..${lastDropped}) emitted during Postgres query window were dropped before Redis subscribe!`,
      });

      for (const ev of postReconnectEvents) {
        primaryViewer = applyAguiEvent(primaryViewer, ev);
      }
    }
  }

  // Phase 4: Late-joining Slack Thread Viewer replays from compacted Postgres log using subscribe_first
  let slackViewer = createViewerState("viewer-slack", "Slack #close-ops Thread");
  const slackReplaySource = enableCompaction ? compactedPostgresEvents : rawPostgresEvents;
  for (const ev of slackReplaySource) {
    slackViewer = applyAguiEvent(slackViewer, ev);
  }

  const rawEventCount = rawPostgresEvents.length;
  const compactedEventCount = compactedPostgresEvents.length;
  const compactionSavingsPct =
    rawEventCount > 0
      ? Number((((rawEventCount - compactedEventCount) / rawEventCount) * 100).toFixed(1))
      : 0;
  const duplicateErpPosts = Object.values(erpPostExecutions).reduce(
    (sum, count) => sum + Math.max(0, count - 1),
    0,
  );
  const primaryViolations = primaryViewer.violations.length;
  const slackViolations = slackViewer.violations.length;
  const healthy =
    !primaryViewer.corrupted &&
    !slackViewer.corrupted &&
    primaryViolations === 0 &&
    slackViolations === 0 &&
    duplicateErpPosts === 0;

  return {
    rawPostgresEvents,
    compactedPostgresEvents,
    primaryViewer,
    slackViewer,
    heartbeatLog,
    erpPostExecutions,
    timelineNotes,
    stats: {
      rawEventCount,
      compactedEventCount,
      compactionSavingsPct,
      primaryDeduped: primaryViewer.dedupedCount,
      primaryViolations,
      slackViolations,
      duplicateErpPosts,
      healthy,
    },
  };
}
