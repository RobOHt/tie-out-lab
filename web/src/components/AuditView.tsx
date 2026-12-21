import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  LIVE_AUDIT_DATE,
  LIVE_AUDIT_FINDINGS,
  simulateMcpRequest,
  type McpEndpointPath,
  type McpFixMode,
  type McpRequestMethod,
} from "@core/audit/liveAudit";

const ORIGINS = [
  "https://claude.ai",
  "http://localhost:6274",
  "https://chatgpt.com",
  "https://app.maximahq.com",
];

const GO_MIDDLEWARE_FIX = `// BUGGY ORDER (Observed live on mcp.maximahq.com on 2026-12-21):
// BearerAuth runs BEFORE CORS, so unauthenticated OPTIONS preflight returns 401
// ('no bearer token') with zero Access-Control-Allow-* headers.
handler := bearerAuthMiddleware(corsMiddleware(mcpRouter))

// DETERMINISTIC FIX (CORS wraps BearerAuth + handles OPTIONS preflight with 204):
func CorsPreflightMiddleware(next http.Handler) http.Handler {
    return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        if origin := r.Header.Get("Origin"); isAllowedOrigin(origin) {
            w.Header().Set("Access-Control-Allow-Origin", origin)
            w.Header().Set("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
            w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID")
            w.Header().Set("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate")
        }
        if r.Method == http.MethodOptions {
            w.WriteHeader(http.StatusNoContent) // 204 before BearerAuth
            return
        }
        next.ServeHTTP(w, r)
    })
}

handler := CorsPreflightMiddleware(bearerAuthMiddleware(mcpRouter))`;

export function AuditView() {
  const [mode, setMode] = useState<McpFixMode>("before_fix");
  const [method, setMethod] = useState<McpRequestMethod>("OPTIONS");
  const [path, setPath] = useState<McpEndpointPath>("/mcp");
  const [origin, setOrigin] = useState<string>("https://claude.ai");
  const [hasBearerToken, setHasBearerToken] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const simResult = useMemo(
    () =>
      simulateMcpRequest({
        mode,
        method,
        path,
        origin,
        hasBearerToken,
      }),
    [mode, method, path, origin, hasBearerToken]
  );

  const highCount = useMemo(
    () => LIVE_AUDIT_FINDINGS.filter((f) => f.severity === "high").length,
    []
  );

  const preflightAllowed = !simResult.browserWouldBlock;

  const handleCopyCurl = (id: string, curl: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(curl);
    }
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1800);
  };

  return (
    <div className="stack-md">
      <div className="view-header">
        <div>
          <div className="view-eyebrow">
            <Globe size={13} />
            Read-Only Production Surface Verification • {LIVE_AUDIT_DATE}
          </div>
          <h1 className="view-title">Live Surface Audit &amp; MCP CORS Lab</h1>
          <p className="view-subtitle">
            Four real findings verified on {LIVE_AUDIT_DATE} via passive HTTP inspection of
            Maxima&apos;s public endpoints (<span className="code-inline">mcp.maximahq.com</span>,{" "}
            <span className="code-inline">status.maximahq.com</span>,{" "}
            <span className="code-inline">app.maximahq.com</span>,{" "}
            <span className="code-inline">www.maxima.ai</span>), paired with an interactive Go
            middleware simulator.
          </p>
        </div>
        <div className="view-actions">
          <span className="pill pill-info mono">Verified {LIVE_AUDIT_DATE}</span>
          <span className="pill pill-danger">{highCount} High-Severity</span>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="kpi-grid-4">
        <div className="kpi-card">
          <div className="kpi-label">Verified Findings</div>
          <div className="kpi-value">{LIVE_AUDIT_FINDINGS.length}</div>
          <div className="kpi-meta">Reproducible passive HTTP checks</div>
        </div>
        <div className="kpi-card kpi-danger">
          <div className="kpi-label">Primary Blocker</div>
          <div className="kpi-value">401 OPTIONS</div>
          <div className="kpi-meta">BearerAuth runs before CORS on /mcp</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Simulated Status</div>
          <div
            className={`kpi-value ${
              simResult.status >= 200 && simResult.status < 300 ? "num-pos" : "num-neg"
            }`}
          >
            {simResult.status} {simResult.statusText}
          </div>
          <div className="kpi-meta">
            {method} <span className="mono">{path}</span>
          </div>
        </div>
        <div className={`kpi-card ${preflightAllowed ? "kpi-ok" : "kpi-danger"}`}>
          <div className="kpi-label">Browser MCP Client</div>
          <div className="kpi-value" style={{ fontSize: 17 }}>
            {preflightAllowed ? "Preflight Allowed" : "CORS Blocked"}
          </div>
          <div className="kpi-meta">
            {mode === "before_fix" ? "Current: Auth -> CORS" : "Patched: CORS -> Auth"}
          </div>
        </div>
      </div>

      {/* Interactive MCP CORS Middleware Simulator */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              <Terminal size={15} color="#2563eb" />
              Interactive <span className="mono">mcp.maximahq.com</span> CORS Middleware Simulator
            </h2>
            <p className="section-desc">
              Toggle middleware order to reproduce the live 401 preflight bug and verify the
              CORS-first 204 fix for Claude Web, MCP Inspector, and ChatGPT.
            </p>
          </div>
          <div className="pill-group">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setMethod("OPTIONS");
                setPath("/mcp");
                setOrigin("https://claude.ai");
                setHasBearerToken(false);
              }}
            >
              Preset: Browser Preflight
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => {
                setMethod("GET");
                setPath("/.well-known/oauth-protected-resource/mcp");
                setOrigin("http://localhost:6274");
                setHasBearerToken(false);
              }}
            >
              Preset: OAuth Metadata
            </button>
          </div>
        </div>

        <div className="card-body stack-md">
          <div className="split-60-40">
            {/* Simulator Controls */}
            <div className="stack-sm">
              <div className="strategy-group">
                <div className="strategy-label">Middleware Ordering</div>
                <div className="strategy-toggle">
                  <button
                    type="button"
                    className={`strategy-option ${mode === "before_fix" ? "selected-buggy" : ""}`}
                    onClick={() => setMode("before_fix")}
                  >
                    <div className="strategy-option-title">
                      Before Fix (Auth -&gt; CORS)
                      <span className="pill pill-danger">Live Bug</span>
                    </div>
                    <div className="strategy-option-desc">
                      BearerAuth rejects unauthenticated OPTIONS with HTTP 401
                    </div>
                  </button>
                  <button
                    type="button"
                    className={`strategy-option ${mode === "after_fix" ? "selected-safe" : ""}`}
                    onClick={() => setMode("after_fix")}
                  >
                    <div className="strategy-option-title">
                      After Fix (CORS -&gt; Auth)
                      <span className="pill pill-ok">204 Fix</span>
                    </div>
                    <div className="strategy-option-desc">
                      CORS headers attached first; OPTIONS exits 204 cleanly
                    </div>
                  </button>
                </div>
              </div>

              <div className="two-col-grid">
                <div className="strategy-group">
                  <div className="strategy-label">HTTP Method</div>
                  <div className="pill-group">
                    {(["OPTIONS", "GET", "POST"] as McpRequestMethod[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={`filter-pill mono ${method === m ? "active" : ""}`}
                        onClick={() => setMethod(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="strategy-group">
                  <div className="strategy-label">Request Origin</div>
                  <select
                    aria-label="Request Origin"
                    className="search-input mono"
                    style={{ minWidth: 0, width: "100%" }}
                    value={origin}
                    onChange={(e) => setOrigin(e.target.value)}
                  >
                    {ORIGINS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="two-col-grid">
                <div className="strategy-group">
                  <div className="strategy-label">Endpoint Path</div>
                  <select
                    aria-label="Endpoint Path"
                    className="search-input mono"
                    style={{ minWidth: 0, width: "100%" }}
                    value={path}
                    onChange={(e) => setPath(e.target.value as McpEndpointPath)}
                  >
                    <option value="/mcp">/mcp</option>
                    <option value="/.well-known/oauth-protected-resource/mcp">
                      /.well-known/oauth-protected-resource/mcp
                    </option>
                    <option value="/health">/health</option>
                  </select>
                </div>

                <div className="strategy-group" style={{ justifyContent: "flex-end" }}>
                  <div className="chaos-box">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={hasBearerToken}
                        onChange={(e) => setHasBearerToken(e.target.checked)}
                      />
                      <span>Include Authorization: Bearer token</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Active Middleware Chain Pills */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span className="strategy-label" style={{ marginRight: 4 }}>
                  Execution Chain:
                </span>
                {simResult.middlewareOrder.map((mw, i) => (
                  <span key={mw} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className="code-inline">{mw}</span>
                    {i < simResult.middlewareOrder.length - 1 && (
                      <span style={{ color: "var(--ink-subtle)" }}>-&gt;</span>
                    )}
                  </span>
                ))}
              </div>

              {/* Verdict Banner */}
              <div className={`alert-banner ${preflightAllowed ? "ok" : "danger"}`}>
                <div className="alert-left">
                  {preflightAllowed ? (
                    <ShieldCheck size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                  ) : (
                    <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                  )}
                  <div>
                    <div className="alert-title">
                      {preflightAllowed
                        ? "Browser Cross-Origin Request Allowed"
                        : "Browser Preflight / Discovery Blocked by CORS"}
                    </div>
                    <div className="alert-body">{simResult.summary}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Simulated HTTP Wire Output */}
            <div className="stack-sm">
              <div className="http-response-box" aria-label="Simulated HTTP response">
                <div className="http-status-line">
                  <span
                    className={
                      simResult.status >= 200 && simResult.status < 300
                        ? "http-status-ok"
                        : "http-status-err"
                    }
                  >
                    HTTP/2 {simResult.status} {simResult.statusText}
                  </span>{" "}
                  <span style={{ color: "#94a3b8" }}>
                    ({method} {path} from {origin})
                  </span>
                </div>
                {Object.entries(simResult.headers).map(([key, value]) => (
                  <div key={key}>
                    <span className="http-header-key">{key}:</span> {value}
                  </div>
                ))}
                {simResult.body ? (
                  <div
                    style={{
                      marginTop: 10,
                      paddingTop: 10,
                      borderTop: "1px dashed rgba(148, 163, 184, 0.25)",
                      color: "#cbd5e1",
                      whiteSpace: "pre-wrap",
                    }}
                  >
                    {simResult.body}
                  </div>
                ) : (
                  <div style={{ marginTop: 8, color: "#64748b", fontStyle: "italic" }}>
                    (empty body — 204 No Content)
                  </div>
                )}
              </div>

              <details className="card" open>
                <summary
                  style={{
                    padding: "10px 14px",
                    cursor: "pointer",
                    fontWeight: 600,
                    fontSize: 12.5,
                    background: "var(--bg-canvas)",
                  }}
                >
                  Go net/http Middleware Fix (<span className="mono">go/mcpcors/middleware.go</span>)
                </summary>
                <div style={{ padding: 12 }}>
                  <pre className="code-block">{GO_MIDDLEWARE_FIX}</pre>
                </div>
              </details>
            </div>
          </div>
        </div>
      </div>

      {/* Verified Live Audit Findings */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="section-title">
              <AlertTriangle size={15} color="#d97706" />
              Verified Live Surface Findings ({LIVE_AUDIT_FINDINGS.length})
            </h2>
            <p className="section-desc">
              Each finding includes reproducible <span className="code-inline">curl</span> commands,
              root cause, and drop-in remediation.
            </p>
          </div>
        </div>

        <div className="card-body stack-md">
          {LIVE_AUDIT_FINDINGS.map((finding) => {
            const sevClass =
              finding.severity === "high"
                ? "pill-danger"
                : finding.severity === "medium"
                ? "pill-warn"
                : "pill-info";

            return (
              <div
                key={finding.id}
                className="card"
                style={{ borderColor: "var(--border)", boxShadow: "none" }}
              >
                <div className="card-header" style={{ background: "var(--bg-canvas)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className={`pill ${sevClass}`}>{finding.severity.toUpperCase()}</span>
                    <span className="finding-code">{finding.id}</span>
                    <strong style={{ fontSize: 13.5 }}>{finding.title}</strong>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="pill pill-neutral mono">{finding.surface}</span>
                    <span className="code-inline">{finding.endpoint}</span>
                  </div>
                </div>

                <div className="card-body stack-sm">
                  <div className="two-col-grid">
                    <div
                      style={{
                        background: "var(--danger-bg)",
                        border: "1px solid var(--danger-border)",
                        borderRadius: 6,
                        padding: "9px 11px",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          textTransform: "uppercase",
                          color: "var(--danger-text)",
                          marginBottom: 3,
                        }}
                      >
                        Observed Live ({finding.observedAt})
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--ink-primary)" }}>
                        {finding.observedBehavior}
                      </div>
                    </div>

                    <div
                      style={{
                        background: "var(--ok-bg)",
                        border: "1px solid var(--ok-border)",
                        borderRadius: 6,
                        padding: "9px 11px",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          textTransform: "uppercase",
                          color: "var(--ok-text)",
                          marginBottom: 3,
                        }}
                      >
                        Expected Standard
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--ink-primary)" }}>
                        {finding.expectedBehavior}
                      </div>
                    </div>
                  </div>

                  <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    <strong>Root Cause:</strong> {finding.rootCause}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    <strong>Impact:</strong> {finding.impact}
                  </div>
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "var(--ok-text)",
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 6,
                    }}
                  >
                    <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 3 }} />
                    <span>
                      <strong>Remediation:</strong> {finding.remediation}
                      {finding.referenceFixPath && (
                        <>
                          {" "}
                          <span className="code-inline">{finding.referenceFixPath}</span>
                        </>
                      )}
                    </span>
                  </div>

                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        marginBottom: 5,
                      }}
                    >
                      <span className="strategy-label">Reproducible Verification Command</span>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => handleCopyCurl(finding.id, finding.reproCommand)}
                      >
                        {copiedId === finding.id ? (
                          <>
                            <Check size={12} /> Copied
                          </>
                        ) : (
                          <>
                            <Copy size={12} /> Copy curl
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="code-block">{finding.reproCommand}</pre>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
