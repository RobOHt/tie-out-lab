import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { CloseScenario } from "@core/accounting/types";
import {
  simulateDurableRun,
  type DurableRunSimulationResult,
  type ReconnectStrategy,
  type RetryStrategy,
} from "@core/stream/index";
import { selectScenarioAction } from "./closeSlice";

export interface StreamState {
  scenarioId: CloseScenario["id"];
  reconnectStrategy: ReconnectStrategy;
  retryStrategy: RetryStrategy;
  dropEnabled: boolean;
  dropAfterEventIndex: number;
  crashEnabled: boolean;
  crashAtStepIndex: number;
  enableCompaction: boolean;
  flushBatchSize: number;
  runCounter: number;
  simulation: DurableRunSimulationResult;
}

function runSimulationFromFields(fields: Omit<StreamState, "simulation">): DurableRunSimulationResult {
  return simulateDurableRun({
    threadId: `thread-close-${fields.scenarioId}`,
    runId: `run-${fields.scenarioId}-${String(fields.runCounter).padStart(3, "0")}`,
    scenarioId: fields.scenarioId,
    reconnectStrategy: fields.reconnectStrategy,
    retryStrategy: fields.retryStrategy,
    dropAfterEventIndex: fields.dropEnabled ? fields.dropAfterEventIndex : null,
    crashAtStepIndex: fields.crashEnabled ? fields.crashAtStepIndex : null,
    enableCompaction: fields.enableCompaction,
    flushBatchSize: fields.flushBatchSize,
  });
}

function createInitialStreamState(): StreamState {
  const base: Omit<StreamState, "simulation"> = {
    scenarioId: "apr-false-tie",
    reconnectStrategy: "subscribe_first",
    retryStrategy: "temporal_heartbeat_checkpoint",
    dropEnabled: true,
    dropAfterEventIndex: 18,
    crashEnabled: true,
    crashAtStepIndex: 3, // Step 4: ERP JE staging side-effect step
    enableCompaction: true,
    flushBatchSize: 4,
    runCounter: 1,
  };
  return {
    ...base,
    simulation: runSimulationFromFields(base),
  };
}

function recompute(state: StreamState) {
  state.simulation = runSimulationFromFields({
    scenarioId: state.scenarioId,
    reconnectStrategy: state.reconnectStrategy,
    retryStrategy: state.retryStrategy,
    dropEnabled: state.dropEnabled,
    dropAfterEventIndex: state.dropAfterEventIndex,
    crashEnabled: state.crashEnabled,
    crashAtStepIndex: state.crashAtStepIndex,
    enableCompaction: state.enableCompaction,
    flushBatchSize: state.flushBatchSize,
    runCounter: state.runCounter,
  });
}

const streamSlice = createSlice({
  name: "stream",
  initialState: createInitialStreamState,
  reducers: {
    setReconnectStrategy(state, action: PayloadAction<ReconnectStrategy>) {
      state.reconnectStrategy = action.payload;
      recompute(state);
    },
    setRetryStrategy(state, action: PayloadAction<RetryStrategy>) {
      state.retryStrategy = action.payload;
      recompute(state);
    },
    setDropEnabled(state, action: PayloadAction<boolean>) {
      state.dropEnabled = action.payload;
      recompute(state);
    },
    setDropAfterEventIndex(state, action: PayloadAction<number>) {
      state.dropAfterEventIndex = action.payload;
      recompute(state);
    },
    setCrashEnabled(state, action: PayloadAction<boolean>) {
      state.crashEnabled = action.payload;
      recompute(state);
    },
    setCrashAtStepIndex(state, action: PayloadAction<number>) {
      state.crashAtStepIndex = action.payload;
      recompute(state);
    },
    setEnableCompaction(state, action: PayloadAction<boolean>) {
      state.enableCompaction = action.payload;
      recompute(state);
    },
    runChaosSimulation(state) {
      state.runCounter += 1;
      recompute(state);
    },
    applySafePreset(state) {
      state.reconnectStrategy = "subscribe_first";
      state.retryStrategy = "temporal_heartbeat_checkpoint";
      state.dropEnabled = true;
      state.dropAfterEventIndex = 18;
      state.crashEnabled = true;
      state.crashAtStepIndex = 3;
      state.enableCompaction = true;
      state.runCounter += 1;
      recompute(state);
    },
    applyDoubleBugPreset(state) {
      state.reconnectStrategy = "query_first_buggy";
      state.retryStrategy = "uncheckpointed_retry_buggy";
      state.dropEnabled = true;
      state.dropAfterEventIndex = 18;
      state.crashEnabled = true;
      state.crashAtStepIndex = 3;
      state.enableCompaction = true;
      state.runCounter += 1;
      recompute(state);
    },
  },
  extraReducers: (builder) => {
    builder.addCase(selectScenarioAction, (state, action) => {
      state.scenarioId = action.payload;
      state.runCounter += 1;
      recompute(state);
    });
  },
});

export const {
  setReconnectStrategy,
  setRetryStrategy,
  setDropEnabled,
  setDropAfterEventIndex,
  setCrashEnabled,
  setCrashAtStepIndex,
  setEnableCompaction,
  runChaosSimulation,
  applySafePreset,
  applyDoubleBugPreset,
} = streamSlice.actions;

export default streamSlice.reducer;

interface WithStreamState {
  stream: StreamState;
}

export const selectStreamState = (state: WithStreamState): StreamState => state.stream;
