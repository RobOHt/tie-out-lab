import { createSelector, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import {
  approveAndPostJournalEntry,
  certifyReconciliation,
  checkPostCertificationDrift,
  evaluateReconciliation,
  getScenario,
  runDeterministicMatching,
  type Cents,
  type CertificationState,
  type CloseScenario,
  type ControlCode,
  type JournalEntry,
  type MatchingResult,
  type ReconcilingItem,
  type ReconciliationEvaluation,
} from "@core/accounting/index";

export type ActiveTab = "reconciliations" | "matching" | "stream" | "evals" | "audit";
export type ReasoningMode = "fast" | "balanced" | "thorough";

export interface ActionFeedback {
  kind: "success" | "error" | "info" | "warning";
  title: string;
  detail: string;
  controlCode?: ControlCode;
  timestamp: string;
}

export interface AuditTrailEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  outcome: "ok" | "blocked" | "warning";
  controlCode?: ControlCode;
}

export interface CloseState {
  activeTab: ActiveTab;
  drawerOpen: boolean;
  reasoningMode: ReasoningMode;
  activeReviewer: string;
  scenarioId: CloseScenario["id"];
  bankEndingCents: Cents;
  glPostedEndingCents: Cents;
  reconcilingItems: ReconcilingItem[];
  journalEntries: JournalEntry[];
  certification: CertificationState;
  closedPeriods: string[];
  closedPeriodTestEnabled: boolean;
  focusedJeId: string | null;
  lastFeedback: ActionFeedback | null;
  closedPeriodTestFeedback: ActionFeedback | null;
  actionLog: AuditTrailEntry[];
}

function cloneItems(items: ReconcilingItem[]): ReconcilingItem[] {
  return items.map((item) => ({ ...item }));
}

function cloneEntries(entries: JournalEntry[]): JournalEntry[] {
  return entries.map((entry) => ({
    ...entry,
    lines: entry.lines.map((line) => ({ ...line })),
  }));
}

function nowTimeLabel(): string {
  return new Date().toISOString().slice(11, 19) + " UTC";
}

function defaultCertification(): CertificationState {
  return {
    certified: false,
    revoked: false,
    periodLocked: false,
  };
}

function buildScenarioFields(scenarioId: CloseScenario["id"]) {
  const scenario = getScenario(scenarioId);
  return {
    scenarioId: scenario.id,
    bankEndingCents: scenario.bankEndingCents,
    glPostedEndingCents: scenario.glOpeningEndingCents,
    reconcilingItems: cloneItems(scenario.reconcilingItems),
    journalEntries: cloneEntries(scenario.proposedJournalEntries),
    certification: defaultCertification(),
    closedPeriods: ["2026-01", "2026-02"],
    closedPeriodTestEnabled: false,
    focusedJeId: null,
    lastFeedback: null,
    closedPeriodTestFeedback: null,
  };
}

function createInitialState(): CloseState {
  const scenarioFields = buildScenarioFields("apr-false-tie");
  return {
    activeTab: "reconciliations",
    drawerOpen: true,
    reasoningMode: "thorough",
    activeReviewer: "Claire Vance (Controller)",
    ...scenarioFields,
    actionLog: [
      {
        id: "init-1",
        timestamp: "08:00:00 UTC",
        actor: "Max (Agent)",
        action: "Prepared Apr 2026 cash tie-out workpaper & drafted remediation JEs",
        outcome: "ok",
      },
    ],
  };
}

const closeSlice = createSlice({
  name: "close",
  initialState: createInitialState,
  reducers: {
    setActiveTab(state, action: PayloadAction<ActiveTab>) {
      state.activeTab = action.payload;
    },
    toggleDrawer(state) {
      state.drawerOpen = !state.drawerOpen;
    },
    setDrawerOpen(state, action: PayloadAction<boolean>) {
      state.drawerOpen = action.payload;
    },
    setReasoningMode(state, action: PayloadAction<ReasoningMode>) {
      state.reasoningMode = action.payload;
    },
    setActiveReviewer(state, action: PayloadAction<string>) {
      state.activeReviewer = action.payload;
      state.lastFeedback = null;
    },
    setFocusedJeId(state, action: PayloadAction<string | null>) {
      state.focusedJeId = action.payload;
    },
    toggleClosedPeriodTest(state) {
      state.closedPeriodTestEnabled = !state.closedPeriodTestEnabled;
      state.lastFeedback = null;
    },
    clearFeedback(state) {
      state.lastFeedback = null;
      state.closedPeriodTestFeedback = null;
    },
    selectScenarioAction(state, action: PayloadAction<CloseScenario["id"]>) {
      const nextFields = buildScenarioFields(action.payload);
      Object.assign(state, nextFields);
      const scenario = getScenario(action.payload);
      state.actionLog = [
        {
          id: `load-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: "System",
          action: `Loaded scenario: ${scenario.name} (${scenario.periodLabel})`,
          outcome: "ok",
        },
      ];
    },
    resetScenario(state) {
      const nextFields = buildScenarioFields(state.scenarioId);
      Object.assign(state, nextFields);
      const scenario = getScenario(state.scenarioId);
      state.lastFeedback = {
        kind: "info",
        title: "Scenario Reset",
        detail: `Restored ${scenario.name} to initial unposted GL and workpaper state.`,
        timestamp: nowTimeLabel(),
      };
      state.actionLog.unshift({
        id: `reset-${Date.now()}`,
        timestamp: nowTimeLabel(),
        actor: state.activeReviewer,
        action: `Reset ${scenario.shortLabel} to initial baseline`,
        outcome: "ok",
      });
    },
    approveJournalEntry(state, action: PayloadAction<string>) {
      const jeId = action.payload;
      const idx = state.journalEntries.findIndex((entry) => entry.id === jeId);
      if (idx === -1) return;

      const scenario = getScenario(state.scenarioId);
      const targetJe = state.journalEntries[idx];
      const effectiveClosedPeriods =
        state.closedPeriodTestEnabled || state.certification.periodLocked
          ? Array.from(new Set([...state.closedPeriods, scenario.period]))
          : state.closedPeriods;

      const result = approveAndPostJournalEntry(
        targetJe,
        state.activeReviewer,
        effectiveClosedPeriods
      );

      if (!result.ok) {
        state.lastFeedback = {
          kind: "error",
          title: `Posting Blocked (${result.controlCode})`,
          detail: result.error,
          controlCode: result.controlCode,
          timestamp: nowTimeLabel(),
        };
        state.actionLog.unshift({
          id: `je-blk-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: state.activeReviewer,
          action: `Blocked posting ${targetJe.id}: ${result.error}`,
          outcome: "blocked",
          controlCode: result.controlCode,
        });
        return;
      }

      state.journalEntries[idx] = result.entry;
      state.glPostedEndingCents += result.cashDeltaCents;
      state.focusedJeId = null;

      if (state.certification.certified) {
        state.certification = checkPostCertificationDrift(
          state.certification,
          state.glPostedEndingCents,
          scenario.policy
        );
      }

      state.lastFeedback = {
        kind: "success",
        title: `Posted ${result.entry.id} to General Ledger`,
        detail: `Approved by ${state.activeReviewer}. GL cash balance updated deterministically and workpaper linkage reconciled.`,
        timestamp: nowTimeLabel(),
      };
      state.actionLog.unshift({
        id: `je-ok-${Date.now()}`,
        timestamp: nowTimeLabel(),
        actor: state.activeReviewer,
        action: `Approved & posted ${result.entry.id} (${result.entry.title})`,
        outcome: "ok",
      });
    },
    certifyCurrentPeriod(state) {
      const scenario = getScenario(state.scenarioId);
      const evaluation = evaluateReconciliation({
        bankEndingCents: state.bankEndingCents,
        glPostedEndingCents: state.glPostedEndingCents,
        reconcilingItems: state.reconcilingItems,
        journalEntries: state.journalEntries,
        policy: scenario.policy,
        certification: state.certification,
        closedPeriods: state.closedPeriods,
      });

      const result = certifyReconciliation({
        evaluation,
        reviewer: state.activeReviewer,
        preparer: "Max (Agent)",
        glPostedEndingCents: state.glPostedEndingCents,
      });

      if (!result.ok) {
        state.lastFeedback = {
          kind: "error",
          title: `Certification Blocked (${result.controlCode})`,
          detail: result.error,
          controlCode: result.controlCode,
          timestamp: nowTimeLabel(),
        };
        state.actionLog.unshift({
          id: `cert-blk-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: state.activeReviewer,
          action: `Certification blocked: ${result.error}`,
          outcome: "blocked",
          controlCode: result.controlCode,
        });
        return;
      }

      state.certification = result.certification;

      state.lastFeedback = {
        kind: "success",
        title: "Period Certified & Snapshot Locked",
        detail: `Certified by ${result.certification.certifiedBy ?? state.activeReviewer} with deterministic snapshot ${result.certification.snapshotHash ?? "verified"}.`,
        timestamp: nowTimeLabel(),
      };
      state.actionLog.unshift({
        id: `cert-ok-${Date.now()}`,
        timestamp: nowTimeLabel(),
        actor: state.activeReviewer,
        action: `Certified ${scenario.periodLabel} (${result.certification.snapshotHash ?? "locked"})`,
        outcome: "ok",
      });
    },
    simulateBackdatedGlEdit(
      state,
      action: PayloadAction<{ deltaCents: Cents; label: string }>
    ) {
      const scenario = getScenario(state.scenarioId);
      const { deltaCents, label } = action.payload;
      state.glPostedEndingCents += deltaCents;

      const updatedCert = checkPostCertificationDrift(
        state.certification,
        state.glPostedEndingCents,
        scenario.policy
      );
      state.certification = updatedCert;

      if (updatedCert.revoked) {
        state.lastFeedback = {
          kind: "error",
          title: "CTRL-06-POST-CERT-GL-DRIFT — Certification Revoked",
          detail:
            updatedCert.revocationReason ??
            `Backdated ERP edit (${label}) breached materiality threshold and invalidated the locked certification snapshot.`,
          controlCode: "CTRL-06-POST-CERT-GL-DRIFT",
          timestamp: nowTimeLabel(),
        };
        state.actionLog.unshift({
          id: `drift-rev-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: "ERP Sync Monitor",
          action: `Simulated ${label} -> Material drift revoked certification`,
          outcome: "blocked",
          controlCode: "CTRL-06-POST-CERT-GL-DRIFT",
        });
      } else {
        state.lastFeedback = {
          kind: "warning",
          title: "Immaterial Post-Cert Edit Logged (Below Threshold)",
          detail: `Simulated ${label}. Cumulative GL drift remains below materiality threshold, so certification remains valid and logged for audit.`,
          timestamp: nowTimeLabel(),
        };
        state.actionLog.unshift({
          id: `drift-imm-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: "ERP Sync Monitor",
          action: `Simulated ${label} -> Below materiality threshold (still certified)`,
          outcome: "warning",
        });
      }
    },
    testClosedPeriodWrite(state) {
      const scenario = getScenario(state.scenarioId);
      const primaryEntity = scenario.entities[0]?.id ?? "us-corp";
      const syntheticJe: JournalEntry = {
        id: `JE-LOCK-TEST-${scenario.period}`,
        title: `Backdated Adjustment Attempt in Locked ${scenario.period}`,
        period: scenario.period,
        entityId: primaryEntity,
        currency: scenario.entities[0]?.functionalCurrency ?? "USD",
        lines: [
          {
            accountCode: "6210",
            accountName: "Bank Service Charges",
            debitCents: 50000,
            creditCents: 0,
            memo: "Closed-period write guard verification",
            entityId: primaryEntity,
          },
          {
            accountCode: "1010",
            accountName: "Operating Cash",
            debitCents: 0,
            creditCents: 50000,
            memo: "Closed-period write guard verification",
            entityId: primaryEntity,
          },
        ],
        preparer: "Max (Agent)",
        approver: null,
        status: "proposed",
        sourceFindingId: "CTRL-08-TEST",
        sourceEvidence: "Interactive closed-period write control probe",
        idempotencyKey: `idem-lock-test-${scenario.period}`,
      };

      const result = approveAndPostJournalEntry(
        syntheticJe,
        "Claire Vance (Controller)",
        [scenario.period]
      );

      if (!result.ok) {
        state.closedPeriodTestFeedback = {
          kind: "error",
          title: `Closed-Period Write Guard Enforced (${result.controlCode})`,
          detail: result.error,
          controlCode: result.controlCode,
          timestamp: nowTimeLabel(),
        };
        state.actionLog.unshift({
          id: `lock-test-${Date.now()}`,
          timestamp: nowTimeLabel(),
          actor: "Claire Vance (Controller)",
          action: `Closed-period write probe blocked (${result.controlCode})`,
          outcome: "blocked",
          controlCode: result.controlCode,
        });
      }
    },
    escalateUnmatchedTransaction(
      state,
      action: PayloadAction<{ recordId: string; description: string; amountLabel: string }>
    ) {
      const { recordId, description, amountLabel } = action.payload;
      state.activeTab = "reconciliations";
      state.lastFeedback = {
        kind: "warning",
        title: `Escalated Unmatched Item ${recordId}`,
        detail: `${description} (${amountLabel}) routed to Reconciliation Control Queue for treasury investigation.`,
        timestamp: nowTimeLabel(),
      };
      state.actionLog.unshift({
        id: `esc-${Date.now()}`,
        timestamp: nowTimeLabel(),
        actor: state.activeReviewer,
        action: `Escalated unmatched transaction ${recordId} (${amountLabel})`,
        outcome: "warning",
      });
    },
  },
});

export const {
  setActiveTab,
  toggleDrawer,
  setDrawerOpen,
  setReasoningMode,
  setActiveReviewer,
  setFocusedJeId,
  toggleClosedPeriodTest,
  clearFeedback,
  selectScenarioAction,
  resetScenario,
  approveJournalEntry,
  certifyCurrentPeriod,
  simulateBackdatedGlEdit,
  testClosedPeriodWrite,
  escalateUnmatchedTransaction,
} = closeSlice.actions;

export default closeSlice.reducer;

// Typed Selectors (structural slice root so this file avoids circular import with store.ts)
interface WithCloseState {
  close: CloseState;
}

export const selectCloseState = (state: WithCloseState): CloseState => state.close;

export const selectScenario = createSelector(
  [(state: WithCloseState) => state.close.scenarioId],
  (scenarioId): CloseScenario => getScenario(scenarioId)
);

export const selectEvaluation = createSelector(
  [
    selectScenario,
    (state: WithCloseState) => state.close.bankEndingCents,
    (state: WithCloseState) => state.close.glPostedEndingCents,
    (state: WithCloseState) => state.close.reconcilingItems,
    (state: WithCloseState) => state.close.journalEntries,
    (state: WithCloseState) => state.close.certification,
    (state: WithCloseState) => state.close.closedPeriods,
  ],
  (
    scenario,
    bankEndingCents,
    glPostedEndingCents,
    reconcilingItems,
    journalEntries,
    certification,
    closedPeriods
  ): ReconciliationEvaluation =>
    evaluateReconciliation({
      bankEndingCents,
      glPostedEndingCents,
      reconcilingItems,
      journalEntries,
      policy: scenario.policy,
      certification,
      closedPeriods,
    })
);

export const selectMatchingResult = createSelector(
  [selectScenario],
  (scenario): MatchingResult =>
    runDeterministicMatching({
      bankTransactions: scenario.bankTransactions,
      glTransactions: scenario.glTransactions,
      policy: scenario.policy,
      fxRatesToUsdBps: scenario.fxRatesToUsdBps,
    })
);
