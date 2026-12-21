import {
  ChevronLeft,
  ChevronRight,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  ShieldAlert,
  Unlock,
} from "lucide-react";
import { formatCents, SCENARIO_LIST } from "@core/accounting/index";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  resetScenario,
  selectCloseState,
  selectScenario,
  selectScenarioAction,
  setActiveReviewer,
  toggleDrawer,
} from "../store/closeSlice";

const REVIEWERS = ["Claire Vance (Controller)", "Max (Agent)"];

export function TopBar() {
  const dispatch = useAppDispatch();
  const close = useAppSelector(selectCloseState);
  const scenario = useAppSelector(selectScenario);

  const currentIdx = SCENARIO_LIST.findIndex((s) => s.id === scenario.id);
  const prevScenario =
    SCENARIO_LIST[(currentIdx - 1 + SCENARIO_LIST.length) % SCENARIO_LIST.length];
  const nextScenario = SCENARIO_LIST[(currentIdx + 1) % SCENARIO_LIST.length];

  const materialityDollar = formatCents(scenario.policy.dollarThresholdCents).replace(".00", "");
  const materialityPct = (scenario.policy.percentThresholdBps / 100).toFixed(2);
  const isAgentReviewer = close.activeReviewer === "Max (Agent)";

  const { certification } = close;

  return (
    <header className="topbar">
      <div className="topbar-left">
        {/* Scenario Selector Pills */}
        <div className="scenario-pills" role="group" aria-label="Close scenario selector">
          {SCENARIO_LIST.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`scenario-pill ${item.id === scenario.id ? "active" : ""}`}
              onClick={() => dispatch(selectScenarioAction(item.id))}
            >
              {item.shortLabel}
            </button>
          ))}
        </div>

        {/* Period Chip */}
        <div className="topbar-chip" aria-label="Accounting period">
          <button
            type="button"
            className="btn-ghost"
            style={{ border: "none", padding: 0, display: "inline-flex" }}
            aria-label="Previous scenario period"
            onClick={() => dispatch(selectScenarioAction(prevScenario.id))}
          >
            <ChevronLeft size={13} />
          </button>
          <strong className="mono">{scenario.periodLabel}</strong>
          <button
            type="button"
            className="btn-ghost"
            style={{ border: "none", padding: 0, display: "inline-flex" }}
            aria-label="Next scenario period"
            onClick={() => dispatch(selectScenarioAction(nextScenario.id))}
          >
            <ChevronRight size={13} />
          </button>
        </div>

        {/* Materiality Policy Chip */}
        <div className="topbar-chip" title="Materiality threshold governing drift & escalation">
          <span>Materiality</span>
          <strong className="mono">
            {materialityDollar} OR {materialityPct}%
          </strong>
        </div>

        {/* Lock Status Pill */}
        {certification.revoked ? (
          <span className="pill pill-danger">
            <ShieldAlert size={12} /> Revoked: GL Drift
          </span>
        ) : certification.certified ? (
          <span className="pill pill-ok">
            <Lock size={12} /> Certified &amp; Locked
          </span>
        ) : (
          <span className="pill pill-neutral">
            <Unlock size={12} /> Unlocked
          </span>
        )}
      </div>

      <div className="topbar-right">
        {/* Active Reviewer Selector (Live SoD Test) */}
        <div
          className={`reviewer-select-wrap ${isAgentReviewer ? "is-agent" : ""}`}
          title="Switch to Max (Agent) to test CTRL-05 Maker-Checker Segregation of Duties live"
        >
          <span className="reviewer-label">Reviewer</span>
          <select
            aria-label="Active Reviewer"
            className="reviewer-select"
            value={close.activeReviewer}
            onChange={(e) => dispatch(setActiveReviewer(e.target.value))}
          >
            {REVIEWERS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>

        {/* Reset Scenario */}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => dispatch(resetScenario())}
        >
          <RotateCcw size={13} />
          Reset Scenario
        </button>

        {/* Toggle Max Agent Drawer */}
        <button
          type="button"
          className={`btn btn-sm ${close.drawerOpen ? "btn-primary" : ""}`}
          aria-label="Toggle Max Agent Drawer"
          aria-pressed={close.drawerOpen}
          onClick={() => dispatch(toggleDrawer())}
        >
          {close.drawerOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
          Max
        </button>
      </div>
    </header>
  );
}
