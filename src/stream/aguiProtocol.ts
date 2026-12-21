import type {
  AguiEvent,
  AguiViewerState,
  ProtocolViolation,
  RenderedMessage,
  RenderedToolCall,
} from "./types.js";

export function createViewerState(viewerId: string, label: string): AguiViewerState {
  return {
    viewerId,
    label,
    connected: true,
    lastSeq: 0,
    activeRunId: null,
    openMessageId: null,
    openToolCallId: null,
    stepsCompleted: [],
    currentStep: null,
    messages: [],
    toolCalls: [],
    receivedEvents: [],
    dedupedCount: 0,
    violations: [],
    corrupted: false,
  };
}

/**
 * Pure immutable AG-UI state machine reducer with strict protocol verification.
 * Detects sequence gaps, duplicates, out-of-order delivery, unbracketed text/tool
 * deltas, nested run collisions, and duplicate side-effecting tool calls.
 */
export function applyAguiEvent(state: AguiViewerState, event: AguiEvent): AguiViewerState {
  const violations: ProtocolViolation[] = [...state.violations];
  let corrupted = state.corrupted;
  let lastSeq = state.lastSeq;
  let activeRunId = state.activeRunId;
  let openMessageId = state.openMessageId;
  let openToolCallId = state.openToolCallId;
  let currentStep = state.currentStep;
  const stepsCompleted = [...state.stepsCompleted];
  const messages: RenderedMessage[] = state.messages.map((m) => ({ ...m }));
  const toolCalls: RenderedToolCall[] = state.toolCalls.map((t) => ({ ...t }));
  const receivedEvents: AguiEvent[] = [...state.receivedEvents, event];

  const payload = event.payload;
  const compactedStartSeq =
    typeof payload?.compactedStartSeq === "number" ? payload.compactedStartSeq : undefined;

  // 1. Strict monotonic sequence verification (with gap-free compacted range awareness)
  if (state.lastSeq > 0) {
    if (event.seq === state.lastSeq) {
      violations.push({
        kind: "DUPLICATE_SEQ",
        seq: event.seq,
        expectedSeq: state.lastSeq + 1,
        detail: `Duplicate sequence ${event.seq} delivered after ${state.lastSeq} (${event.type}).`,
      });
      corrupted = true;
    } else if (event.seq < state.lastSeq) {
      violations.push({
        kind: "OUT_OF_ORDER_SEQ",
        seq: event.seq,
        expectedSeq: state.lastSeq + 1,
        detail: `Out-of-order sequence ${event.seq} delivered after high-water mark ${state.lastSeq} (${event.type}).`,
      });
      corrupted = true;
    } else if (event.seq > state.lastSeq + 1) {
      const validCompactedContinuation = compactedStartSeq === state.lastSeq + 1;
      if (!validCompactedContinuation) {
        violations.push({
          kind: "GAP_DETECTED",
          seq: event.seq,
          expectedSeq: state.lastSeq + 1,
          detail: `Sequence gap: expected ${state.lastSeq + 1}, received ${event.seq} (${event.seq - state.lastSeq - 1} event(s) dropped).`,
        });
        corrupted = true;
      }
    }
  }

  if (event.seq > lastSeq) {
    lastSeq = event.seq;
  }

  // Optional step start absorbed during post-run compaction
  if (typeof payload?.compactedStepStarted === "string") {
    currentStep = payload.compactedStepStarted;
  }

  // 2. Strict AG-UI lifecycle & bracketing transitions
  switch (event.type) {
    case "RUN_STARTED": {
      if (activeRunId !== null) {
        violations.push({
          kind: "NESTED_RUN_COLLISION",
          seq: event.seq,
          detail: `RUN_STARTED for "${event.runId}" arrived while run "${activeRunId}" is still active (uncheckpointed retry collision).`,
        });
        corrupted = true;
      }
      activeRunId = event.runId;
      break;
    }

    case "RUN_FINISHED": {
      activeRunId = null;
      currentStep = null;
      break;
    }

    case "STEP_STARTED": {
      currentStep = event.stepName ?? null;
      break;
    }

    case "STEP_FINISHED": {
      const stepLabel = event.stepName ?? currentStep;
      if (stepLabel && !stepsCompleted.includes(stepLabel)) {
        stepsCompleted.push(stepLabel);
      }
      currentStep = null;
      break;
    }

    case "TEXT_MESSAGE_START": {
      const msgId = event.messageId ?? `msg-${event.seq}`;
      const isCompactedComplete = payload?.compactedComplete === true;
      const existing = messages.find((m) => m.id === msgId);
      if (existing) {
        existing.text += event.delta ?? "";
        existing.closed = isCompactedComplete;
      } else {
        messages.push({
          id: msgId,
          text: event.delta ?? "",
          closed: isCompactedComplete,
        });
      }
      openMessageId = isCompactedComplete ? null : msgId;
      break;
    }

    case "TEXT_MESSAGE_CONTENT": {
      if (!event.messageId || openMessageId !== event.messageId) {
        violations.push({
          kind: "UNBRACKETED_TEXT_DELTA",
          seq: event.seq,
          detail: `TEXT_MESSAGE_CONTENT for "${event.messageId ?? "missing"}" arrived with openMessageId="${openMessageId ?? "null"}".`,
        });
        corrupted = true;
      } else {
        const msg = messages.find((m) => m.id === event.messageId);
        if (msg) {
          msg.text += event.delta ?? "";
        }
      }
      break;
    }

    case "TEXT_MESSAGE_END": {
      if (!event.messageId || openMessageId !== event.messageId) {
        violations.push({
          kind: "UNBRACKETED_TEXT_DELTA",
          seq: event.seq,
          detail: `TEXT_MESSAGE_END for "${event.messageId ?? "missing"}" arrived without an open matching message.`,
        });
        corrupted = true;
      } else {
        const msg = messages.find((m) => m.id === event.messageId);
        if (msg) {
          msg.closed = true;
        }
        openMessageId = null;
      }
      break;
    }

    case "TOOL_CALL_START": {
      const tcId = event.toolCallId ?? `tool-${event.seq}`;
      const tcName = event.toolName ?? "unknown_tool";
      const isCompactedComplete = payload?.compactedComplete === true;
      const compactedArgs = typeof payload?.argsBuffer === "string" ? payload.argsBuffer : "";
      const compactedResult = typeof payload?.result === "string" ? payload.result : undefined;
      const existing = toolCalls.find((t) => t.id === tcId);

      if (existing) {
        existing.executions += 1;
        if (payload?.isSideEffect === true) {
          violations.push({
            kind: "DUPLICATE_SIDE_EFFECT",
            seq: event.seq,
            detail: `Side-effecting tool call "${tcName}" (${tcId}) executed ${existing.executions} times without idempotency checkpoint.`,
          });
          corrupted = true;
        }
        if (isCompactedComplete) {
          existing.argsBuffer = compactedArgs;
          existing.result = compactedResult;
          existing.closed = true;
        }
      } else {
        toolCalls.push({
          id: tcId,
          name: tcName,
          argsBuffer: compactedArgs,
          result: compactedResult,
          closed: isCompactedComplete,
          executions: 1,
        });
      }
      openToolCallId = isCompactedComplete ? null : tcId;
      break;
    }

    case "TOOL_CALL_ARGS": {
      if (!event.toolCallId || openToolCallId !== event.toolCallId) {
        violations.push({
          kind: "UNBRACKETED_TOOL_ARGS",
          seq: event.seq,
          detail: `TOOL_CALL_ARGS for "${event.toolCallId ?? "missing"}" arrived with openToolCallId="${openToolCallId ?? "null"}".`,
        });
        corrupted = true;
      } else {
        const tc = toolCalls.find((t) => t.id === event.toolCallId);
        if (tc) {
          tc.argsBuffer += event.delta ?? "";
        }
      }
      break;
    }

    case "TOOL_CALL_END": {
      if (!event.toolCallId || openToolCallId !== event.toolCallId) {
        violations.push({
          kind: "UNBRACKETED_TOOL_ARGS",
          seq: event.seq,
          detail: `TOOL_CALL_END for "${event.toolCallId ?? "missing"}" arrived with openToolCallId="${openToolCallId ?? "null"}".`,
        });
        corrupted = true;
      } else {
        const tc = toolCalls.find((t) => t.id === event.toolCallId);
        if (tc) {
          tc.closed = true;
        }
        openToolCallId = null;
      }
      break;
    }

    case "TOOL_CALL_RESULT": {
      const tc = event.toolCallId ? toolCalls.find((t) => t.id === event.toolCallId) : undefined;
      if (!tc) {
        violations.push({
          kind: "UNBRACKETED_TOOL_ARGS",
          seq: event.seq,
          detail: `TOOL_CALL_RESULT for "${event.toolCallId ?? "missing"}" arrived without a prior TOOL_CALL_START.`,
        });
        corrupted = true;
      } else {
        tc.result =
          event.delta ??
          (typeof payload?.result === "string"
            ? payload.result
            : JSON.stringify(payload ?? {}));
      }
      break;
    }

    case "STATE_DELTA": {
      break;
    }
  }

  // Optional step finish absorbed during post-run compaction
  if (typeof payload?.compactedStepFinished === "string") {
    const doneStep = payload.compactedStepFinished;
    if (!stepsCompleted.includes(doneStep)) {
      stepsCompleted.push(doneStep);
    }
    currentStep = null;
  }

  return {
    ...state,
    lastSeq,
    activeRunId,
    openMessageId,
    openToolCallId,
    stepsCompleted,
    currentStep,
    messages,
    toolCalls,
    receivedEvents,
    violations,
    corrupted,
  };
}
