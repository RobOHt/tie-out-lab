export type AguiEventType =
  | "RUN_STARTED"
  | "STEP_STARTED"
  | "STEP_FINISHED"
  | "TEXT_MESSAGE_START"
  | "TEXT_MESSAGE_CONTENT"
  | "TEXT_MESSAGE_END"
  | "TOOL_CALL_START"
  | "TOOL_CALL_ARGS"
  | "TOOL_CALL_END"
  | "TOOL_CALL_RESULT"
  | "STATE_DELTA"
  | "RUN_FINISHED";

export interface AguiEvent {
  seq: number; // Monotonic per-thread sequence number (SSE id: <seq>)
  threadId: string;
  runId: string;
  timestampMs: number;
  type: AguiEventType;
  messageId?: string;
  toolCallId?: string;
  toolName?: string;
  stepName?: string;
  delta?: string;
  payload?: Record<string, unknown>;
  compactedFromCount?: number;
}

export type ReconnectStrategy = "subscribe_first" | "query_first_buggy";
export type RetryStrategy = "temporal_heartbeat_checkpoint" | "uncheckpointed_retry_buggy";

export interface ActivityHeartbeat {
  runId: string;
  attempt: number;
  inputSaved: boolean;
  completedStepIds: string[];
  completedToolCallIds: string[];
  emittedSeqHwm: number;
  erpSideEffectsRecorded: string[];
}

export type ProtocolViolationKind =
  | "GAP_DETECTED"
  | "DUPLICATE_SEQ"
  | "OUT_OF_ORDER_SEQ"
  | "UNBRACKETED_TEXT_DELTA"
  | "UNBRACKETED_TOOL_ARGS"
  | "NESTED_RUN_COLLISION"
  | "DUPLICATE_SIDE_EFFECT";

export interface ProtocolViolation {
  kind: ProtocolViolationKind;
  seq: number;
  expectedSeq?: number;
  detail: string;
}

export interface RenderedMessage {
  id: string;
  text: string;
  closed: boolean;
}

export interface RenderedToolCall {
  id: string;
  name: string;
  argsBuffer: string;
  result?: string;
  closed: boolean;
  executions: number;
}

export interface AguiViewerState {
  viewerId: string;
  label: string;
  connected: boolean;
  lastSeq: number;
  activeRunId: string | null;
  openMessageId: string | null;
  openToolCallId: string | null;
  stepsCompleted: string[];
  currentStep: string | null;
  messages: RenderedMessage[];
  toolCalls: RenderedToolCall[];
  receivedEvents: AguiEvent[];
  dedupedCount: number;
  violations: ProtocolViolation[];
  corrupted: boolean;
}
