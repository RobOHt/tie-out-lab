import {
  CheckSquare,
  FileCheck2,
  GitMerge,
  Globe,
  Radio,
} from "lucide-react";
import { LIVE_AUDIT_FINDINGS } from "@core/audit/liveAudit";
import { useAppDispatch, useAppSelector } from "../store/store";
import {
  selectCloseState,
  selectEvaluation,
  selectMatchingResult,
  selectScenario,
  setActiveTab,
  type ActiveTab,
} from "../store/closeSlice";
import { selectStreamState } from "../store/streamSlice";

interface SidebarProps {
  evalBadge: string;
  evalAllPassed: boolean;
}

export function Sidebar({ evalBadge, evalAllPassed }: SidebarProps) {
  const dispatch = useAppDispatch();
  const close = useAppSelector(selectCloseState);
  const scenario = useAppSelector(selectScenario);
  const evaluation = useAppSelector(selectEvaluation);
  const matching = useAppSelector(selectMatchingResult);
  const stream = useAppSelector(selectStreamState);

  const reconBadge = close.certification.revoked
    ? { text: "Revoked", tone: "danger" as const }
    : close.certification.certified
    ? { text: "Certified", tone: "ok" as const }
    : evaluation.blockersCount > 0
    ? {
        text: `${evaluation.blockersCount} ${
          evaluation.blockersCount === 1 ? "Blocker" : "Blockers"
        }`,
        tone: "danger" as const,
      }
    : { text: "Ready", tone: "ok" as const };

  const streamHealthy = stream.simulation.stats.healthy;

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    icon: typeof FileCheck2;
    badgeText: string;
    badgeTone: "ok" | "danger" | "warn" | "info" | "neutral";
  }> = [
    {
      id: "reconciliations",
      label: "Reconciliations",
      icon: FileCheck2,
      badgeText: reconBadge.text,
      badgeTone: reconBadge.tone,
    },
    {
      id: "matching",
      label: "Transaction Matching",
      icon: GitMerge,
      badgeText: `${matching.matchRatePct.toFixed(1)}%`,
      badgeTone: matching.matchRatePct >= 90 ? "ok" : "info",
    },
    {
      id: "stream",
      label: "Durable Stream Lab",
      icon: Radio,
      badgeText: streamHealthy ? "Healthy" : "Corrupted",
      badgeTone: streamHealthy ? "ok" : "danger",
    },
    {
      id: "evals",
      label: "Eval Harness",
      icon: CheckSquare,
      badgeText: evalBadge,
      badgeTone: evalAllPassed ? "ok" : "danger",
    },
    {
      id: "audit",
      label: "Live Surface Audit",
      icon: Globe,
      badgeText: `${LIVE_AUDIT_FINDINGS.length} Findings`,
      badgeTone: "warn",
    },
  ];

  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <div className="brand-lockup">
        <div className="brand-mark" aria-hidden="true">
          {/* Custom geometric twin-peak logo mark */}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path
              d="M3 18.5L8.2 7.2L12 14.3L15.8 7.2L21 18.5"
              stroke="#FFFFFF"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="18.2" r="1.5" fill="#93C5FD" />
          </svg>
        </div>
        <div className="brand-text">
          <span className="brand-title">Tie-Out Lab</span>
          <span className="brand-subtitle">Close Controls</span>
        </div>
      </div>

      <div className="sidebar-section-label">Workbench</div>

      <nav className="nav-list">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = close.activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${isActive ? "active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => dispatch(setActiveTab(item.id))}
            >
              <span className="nav-item-left">
                <Icon size={15} style={{ flexShrink: 0 }} />
                <span className="nav-item-label">{item.label}</span>
              </span>
              <span className={`nav-badge ${item.badgeTone}`}>{item.badgeText}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-meta-card">
          <div className="sidebar-meta-title">
            <span>Active Scope</span>
            <span className="pill pill-info mono" style={{ padding: "1px 6px", fontSize: 10 }}>
              {scenario.period}
            </span>
          </div>
          {scenario.entities.map((ent) => (
            <div key={ent.id} className="sidebar-meta-row">
              <span>{ent.name}</span>
              <span className="mono">{ent.functionalCurrency}</span>
            </div>
          ))}
          <div
            className="sidebar-meta-row"
            style={{
              marginTop: 6,
              paddingTop: 6,
              borderTop: "1px solid var(--border-subtle)",
            }}
          >
            <span>Arithmetic</span>
            <span className="mono" style={{ color: "var(--ok-text)", fontWeight: 600 }}>
              Integer Cents
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
