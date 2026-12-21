import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  CheckSquare,
  Play,
  Search,
  XCircle,
} from "lucide-react";
import {
  runAllEvals,
  type EvalCaseResult,
  type EvalCategory,
  type EvalSuiteSummary,
} from "@core/evals/suite";

interface EvalHarnessViewProps {
  onSummaryChange?: (passed: number, total: number) => void;
}

const CATEGORY_ORDER: EvalCategory[] = [
  "false_tie",
  "double_entry",
  "matching_fx",
  "sod_period_lock",
  "durable_stream",
  "mcp_cors",
];

const CATEGORY_LABELS: Record<EvalCategory, string> = {
  false_tie: "False-Tie",
  double_entry: "Double-Entry",
  matching_fx: "Matching & FX",
  sod_period_lock: "SoD & Period Lock",
  durable_stream: "Durable Stream",
  mcp_cors: "MCP CORS",
};

const CATEGORY_PILL_TONE: Record<EvalCategory, string> = {
  false_tie: "pill-danger",
  double_entry: "pill-info",
  matching_fx: "pill-review",
  sod_period_lock: "pill-warn",
  durable_stream: "pill-ok",
  mcp_cors: "pill-neutral",
};

export function EvalHarnessView({ onSummaryChange }: EvalHarnessViewProps) {
  const [summary, setSummary] = useState<EvalSuiteSummary>(() => runAllEvals());
  const [runCount, setRunCount] = useState<number>(1);
  const [selectedCategory, setSelectedCategory] = useState<"ALL" | EvalCategory>("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "PASS" | "FAIL">("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  useEffect(() => {
    onSummaryChange?.(summary.passed, summary.total);
  }, [summary, onSummaryChange]);

  const handleRunAll = () => {
    const next = runAllEvals();
    setSummary(next);
    setRunCount((c) => c + 1);
  };

  const filteredResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.results.filter((row: EvalCaseResult) => {
      if (selectedCategory !== "ALL" && row.category !== selectedCategory) return false;
      if (statusFilter === "PASS" && !row.passed) return false;
      if (statusFilter === "FAIL" && row.passed) return false;
      if (!q) return true;
      return (
        row.id.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.description.toLowerCase().includes(q) ||
        row.detail.toLowerCase().includes(q)
      );
    });
  }, [summary.results, selectedCategory, statusFilter, searchQuery]);

  const allPassed = summary.failed === 0 && summary.total > 0;

  return (
    <div className="stack-md">
      {/* Header */}
      <div className="view-header">
        <div>
          <div className="view-eyebrow">
            <CheckSquare size={13} />
            Deterministic Accounting &amp; Infrastructure Eval Suite • Run #{runCount}
          </div>
          <h1 className="view-title">48-Case Deterministic Eval Harness</h1>
          <p className="view-subtitle">
            Executable verification suite covering false-tie traps, integer-cent double-entry
            invariants, multi-way FX matching, SoD &amp; period locks, durable AG-UI streaming, and
            live MCP CORS preflight behavior.
          </p>
        </div>
        <div className="view-actions">
          <button type="button" className="btn btn-primary" onClick={handleRunAll}>
            <Play size={14} />
            Run All {summary.total} Evals
          </button>
        </div>
      </div>

      {/* 4-Card KPI Strip */}
      <div className="kpi-grid-4">
        <div className={`kpi-card ${allPassed ? "kpi-ok" : "kpi-danger"}`}>
          <div className="kpi-label">Suite Score</div>
          <div className="kpi-value">
            {summary.passed}/{summary.total}
          </div>
          <div className="kpi-meta mono">
            {summary.passRatePct.toFixed(1)}% deterministic pass rate
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Total Runtime</div>
          <div className="kpi-value">{summary.durationMs.toFixed(1)} ms</div>
          <div className="kpi-meta">Pure in-memory deterministic execution</div>
        </div>

        <div className={`kpi-card ${summary.failed > 0 ? "kpi-danger" : "kpi-ok"}`}>
          <div className="kpi-label">Failed Cases</div>
          <div className="kpi-value">{summary.failed}</div>
          <div className="kpi-meta">
            {summary.failed === 0 ? "Zero regressions detected" : "Inspect failing cases below"}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Control Suites</div>
          <div className="kpi-value">{CATEGORY_ORDER.length} / 6</div>
          <div className="kpi-meta">Accounting + Stream + MCP Edge</div>
        </div>
      </div>

      {/* Category Breakdown & Searchable Table */}
      <div className="card">
        <div className="card-header">
          <div className="pill-group" role="tablist" aria-label="Eval category filter">
            <button
              type="button"
              role="tab"
              aria-selected={selectedCategory === "ALL"}
              className={`filter-pill ${selectedCategory === "ALL" ? "active" : ""}`}
              onClick={() => setSelectedCategory("ALL")}
            >
              All ({summary.passed}/{summary.total})
            </button>
            {CATEGORY_ORDER.map((cat) => {
              const bucket = summary.byCategory[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={selectedCategory === cat}
                  className={`filter-pill ${selectedCategory === cat ? "active" : ""}`}
                  onClick={() => setSelectedCategory(cat)}
                >
                  {CATEGORY_LABELS[cat]} ({bucket.passed}/{bucket.total})
                </button>
              );
            })}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div className="pill-group" aria-label="Status filter">
              {(["ALL", "PASS", "FAIL"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`btn btn-xs ${statusFilter === st ? "btn-primary" : ""}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st}
                </button>
              ))}
            </div>
            <div style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
              <Search
                size={13}
                style={{
                  position: "absolute",
                  left: 9,
                  color: "var(--ink-subtle)",
                  pointerEvents: "none",
                }}
              />
              <input
                type="search"
                aria-label="Search eval cases"
                className="search-input"
                style={{ paddingLeft: 28 }}
                placeholder="Filter by ID, name, proof…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Category</th>
                <th>Case &amp; Invariant</th>
                <th>Result</th>
                <th>Observed Proof / Evidence</th>
                <th className="right">Duration</th>
              </tr>
            </thead>
            <tbody>
              {filteredResults.length === 0 ? (
                <tr>
                  <td colSpan={6} className="cell-sub" style={{ textAlign: "center", padding: 20 }}>
                    No eval cases match the active filter.
                  </td>
                </tr>
              ) : (
                filteredResults.map((row) => (
                  <tr key={row.id} className={!row.passed ? "row-highlight" : undefined}>
                    <td className="mono" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                      {row.id}
                    </td>
                    <td>
                      <span className={`pill ${CATEGORY_PILL_TONE[row.category]}`}>
                        {CATEGORY_LABELS[row.category]}
                      </span>
                    </td>
                    <td>
                      <div className="cell-primary">{row.name}</div>
                      <div className="cell-sub">{row.description}</div>
                    </td>
                    <td>
                      {row.passed ? (
                        <span className="pill pill-ok">
                          <CheckCircle2 size={11} /> PASS
                        </span>
                      ) : (
                        <span className="pill pill-danger">
                          <XCircle size={11} /> FAIL
                        </span>
                      )}
                    </td>
                    <td
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        color: "var(--ink-secondary)",
                        maxWidth: 360,
                        wordBreak: "break-word",
                      }}
                    >
                      {row.detail}
                    </td>
                    <td className="right num-right num-muted">
                      {row.durationMs.toFixed(2)} ms
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
