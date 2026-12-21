export type AuditSeverity = "high" | "medium" | "low";

export interface LiveAuditFinding {
  id: string;
  severity: AuditSeverity;
  surface: string;
  title: string;
  endpoint: string;
  observedAt: string;
  observedBehavior: string;
  expectedBehavior: string;
  rootCause: string;
  impact: string;
  remediation: string;
  reproCommand: string;
  referenceFixPath?: string;
}

export type McpRequestMethod = "OPTIONS" | "GET" | "POST";
export type McpEndpointPath =
  | "/mcp"
  | "/.well-known/oauth-protected-resource/mcp"
  | "/health";
export type McpFixMode = "before_fix" | "after_fix";

export interface McpSimRequest {
  mode: McpFixMode;
  method: McpRequestMethod;
  path: McpEndpointPath;
  origin: string;
  hasBearerToken: boolean;
}

export interface McpSimResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  browserWouldBlock: boolean;
  middlewareOrder: string[];
  summary: string;
}

export const LIVE_AUDIT_DATE = "2026-12-21";

export const ALLOWED_MCP_ORIGINS: readonly string[] = [
  "https://claude.ai",
  "https://chatgpt.com",
  "https://app.maximahq.com",
  "http://localhost:6274",
  "http://127.0.0.1:6274",
];

export const LIVE_AUDIT_FINDINGS: readonly LiveAuditFinding[] = [
  {
    id: "MCP-CORS-01",
    severity: "high",
    surface: "mcp.maximahq.com",
    title: "OPTIONS /mcp returns HTTP 401 without CORS headers (breaks browser MCP clients)",
    endpoint: "https://mcp.maximahq.com/mcp",
    observedAt: LIVE_AUDIT_DATE,
    observedBehavior:
      "CORS preflight OPTIONS https://mcp.maximahq.com/mcp returns HTTP 401 Unauthorized (body: 'no bearer token') with zero Access-Control-Allow-* headers for Origin: https://claude.ai, Origin: http://localhost:6274 (MCP Inspector), and Origin: https://chatgpt.com. By contrast, OPTIONS https://mcp.maximahq.com/.well-known/oauth-protected-resource/mcp returns HTTP 204 with Access-Control-Allow-Origin: *, Access-Control-Allow-Methods: GET, OPTIONS, Access-Control-Allow-Headers: Content-Type.",
    expectedBehavior:
      "OPTIONS /mcp must return HTTP 204 No Content with Access-Control-Allow-Origin, Access-Control-Allow-Methods (GET, POST, DELETE, OPTIONS), Access-Control-Allow-Headers (Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID), and Access-Control-Expose-Headers (Mcp-Session-Id, WWW-Authenticate) BEFORE bearer auth runs. Unauthenticated GET/POST should continue returning HTTP 401 + RFC 9728 WWW-Authenticate along with CORS headers so browser clients can inspect WWW-Authenticate and begin OAuth discovery.",
    rootCause:
      "Bearer token authentication middleware is mounted ahead of CORS preflight handling on /mcp. Because browsers omit the Authorization header on CORS preflight OPTIONS requests by specification, auth rejects preflight before CORS headers are written.",
    impact:
      "Browser-based MCP clients (Claude web, ChatGPT web, local MCP Inspector on localhost:6274) fail during preflight before they can even read the RFC 9728 WWW-Authenticate header to discover OAuth metadata.",
    remediation:
      "Reorder HTTP middleware on /mcp to CORS -> BearerAuth -> MCPHandler. See drop-in Go net/http implementation and unit tests in go/mcpcors/middleware.go.",
    reproCommand:
      "curl -i -X OPTIONS https://mcp.maximahq.com/mcp -H 'Origin: https://claude.ai' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization,content-type,mcp-protocol-version'",
    referenceFixPath: "go/mcpcors/middleware.go",
  },
  {
    id: "STATUS-DNS-02",
    severity: "medium",
    surface: "status.maximahq.com",
    title: "Legacy status.maximahq.com redirects to an inactive Atlassian Statuspage",
    endpoint: "https://status.maximahq.com/",
    observedAt: LIVE_AUDIT_DATE,
    observedBehavior:
      "GET https://status.maximahq.com/ redirects to https://maximahq.statuspage.io/inactive ('Maxima Status - Page Inactive'), while the live operational status page is actively hosted on Incident.io at https://status.maxima.ai/.",
    expectedBehavior:
      "https://status.maximahq.com/ should 301-redirect directly to https://status.maxima.ai/ so customers on the maximahq.com domain do not land on an inactive status page.",
    rootCause:
      "DNS/CNAME and redirect configuration for the legacy maximahq.com status subdomain remained pointed at Atlassian Statuspage after migrating incident reporting to status.maxima.ai.",
    impact:
      "Enterprise customers or security/compliance reviewers checking status.maximahq.com encounter an inactive status page instead of current uptime telemetry.",
    remediation:
      "Replace the Atlassian Statuspage CNAME on status.maximahq.com with a 301 redirect to https://status.maxima.ai/.",
    reproCommand: "curl -iL https://status.maximahq.com/",
  },
  {
    id: "APP-ROUTE-03",
    severity: "low",
    surface: "app.maximahq.com",
    title: "/signup falls through to Next.js dynamic route /[period] & /login chunk waterfall",
    endpoint: "https://app.maximahq.com/signup",
    observedAt: LIVE_AUDIT_DATE,
    observedBehavior:
      "GET https://app.maximahq.com/signup matches Next.js dynamic route header X-Matched-Path: /[period] instead of returning a clean redirect to /login or 404. Additionally, /login executes a multi-hop client-side JS chunk waterfall before painting the Descope login form.",
    expectedBehavior:
      "Non-period paths such as /signup should redirect explicitly to /login (or return 404) via route validation, and /login should minimize pre-paint client chunk hops.",
    rootCause:
      "Top-level dynamic segment /[period] accepts arbitrary path strings without YYYY-MM validation in middleware or route layout.",
    impact:
      "Minor navigation rough edge for direct /signup links and slower first-contentful-paint on cold /login loads.",
    remediation:
      "Add an explicit /signup -> /login redirect and validate the [period] segment pattern in Next.js middleware; preload critical auth chunks on /login.",
    reproCommand: "curl -I https://app.maximahq.com/signup",
  },
  {
    id: "WEB-WIDGET-04",
    severity: "low",
    surface: "www.maxima.ai",
    title: "Breakout AI command-bar widget returns HTTP 403 & /transaction-matching hero metric mismatch",
    endpoint: "https://www.maxima.ai/transaction-matching",
    observedAt: LIVE_AUDIT_DATE,
    observedBehavior:
      "On www.maxima.ai, the embedded Breakout AI command-bar widget returns HTTP 403 ('Load failed, error in settings', 'No visitor ID available'), leaving an empty shadow root. Separately, the /transaction-matching hero visual shows 98.4% in the summary table alongside 98.7% in the adjacent Max drawer for the same 428,391-row run.",
    expectedBehavior:
      "Third-party command-bar embeds should initialize cleanly without 403 console errors (or be removed if retired), and product screenshot metrics for the same run should reconcile identically.",
    rootCause:
      "Breakout AI widget settings/visitor-ID auth call is rejected with 403 in browser context; marketing hero composition combined two slightly different match-rate states.",
    impact:
      "Console error noise for visitors and a minor numerical discrepancy on a page showcasing accounting precision.",
    remediation:
      "Refresh or retire the Breakout AI embed configuration and align the 428,391-row hero summary table and Max drawer figures.",
    reproCommand: "Open https://www.maxima.ai/transaction-matching and inspect network 403 + hero metrics.",
  },
];

function isAllowedOrigin(origin: string): boolean {
  if (!origin) return false;
  if (ALLOWED_MCP_ORIGINS.includes(origin)) return true;
  if (
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:")
  ) {
    return true;
  }
  return false;
}

const WWW_AUTHENTICATE_VALUE =
  'Bearer resource_metadata="https://mcp.maximahq.com/.well-known/oauth-protected-resource/mcp"';

/**
 * Interactive simulator of mcp.maximahq.com request handling comparing:
 * - before_fix: BearerAuth runs BEFORE CORS on /mcp (reproduces verified 2026-12-21 HTTP 401 on OPTIONS)
 * - after_fix: CORS runs BEFORE BearerAuth on /mcp (matches go/mcpcors/middleware.go)
 */
export function simulateMcpRequest(req: McpSimRequest): McpSimResponse {
  const { mode, method, path, origin, hasBearerToken } = req;
  const originAllowed = isAllowedOrigin(origin);

  // 1. RFC 9728 OAuth Protected Resource Metadata endpoint (already permissive in live prod)
  if (path === "/.well-known/oauth-protected-resource/mcp") {
    const baseHeaders: Record<string, string> = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };

    if (method === "OPTIONS") {
      return {
        status: 204,
        statusText: "No Content",
        headers: baseHeaders,
        body: "",
        browserWouldBlock: false,
        middlewareOrder: ["PublicMetadataCORS", "ProtectedResourceMetadataHandler"],
        summary:
          "Live behavior verified 2026-12-21: /.well-known metadata preflight returns 204 with Access-Control-Allow-Origin: *.",
      };
    }

    if (method === "GET") {
      return {
        status: 200,
        statusText: "OK",
        headers: {
          ...baseHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          {
            resource: "https://mcp.maximahq.com/mcp",
            authorization_servers: ["https://auth.maximahq.com"],
            bearer_methods_supported: ["header"],
          },
          null,
          2,
        ),
        browserWouldBlock: false,
        middlewareOrder: ["PublicMetadataCORS", "ProtectedResourceMetadataHandler"],
        summary: "Returns RFC 9728 OAuth protected-resource metadata for browser OAuth discovery.",
      };
    }

    return {
      status: 405,
      statusText: "Method Not Allowed",
      headers: {
        ...baseHeaders,
        Allow: "GET, OPTIONS",
      },
      body: "method not allowed",
      browserWouldBlock: false,
      middlewareOrder: ["PublicMetadataCORS", "ProtectedResourceMetadataHandler"],
      summary: "Metadata endpoint only allows GET and OPTIONS.",
    };
  }

  // 2. /health endpoint
  if (path === "/health") {
    const corsHeaders: Record<string, string> =
      mode === "after_fix" && originAllowed
        ? {
            "Access-Control-Allow-Origin": origin,
            Vary: "Origin",
          }
        : {};

    if (method === "OPTIONS") {
      return {
        status: 204,
        statusText: "No Content",
        headers: {
          ...corsHeaders,
          ...(mode === "after_fix" ? { "Access-Control-Allow-Methods": "GET, OPTIONS" } : {}),
        },
        body: "",
        browserWouldBlock: Boolean(origin) && mode === "before_fix",
        middlewareOrder:
          mode === "after_fix" ? ["CorsPreflightMiddleware", "HealthHandler"] : ["HealthHandler"],
        summary:
          mode === "after_fix"
            ? "Health preflight succeeds with CORS headers."
            : "Health endpoint returns 204 without CORS headers.",
      };
    }

    if (method === "GET") {
      return {
        status: 200,
        statusText: "OK",
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "ok", service: "maxima-mcp" }),
        browserWouldBlock: Boolean(origin) && mode === "before_fix",
        middlewareOrder:
          mode === "after_fix" ? ["CorsPreflightMiddleware", "HealthHandler"] : ["HealthHandler"],
        summary: "Health probe returns 200 OK.",
      };
    }

    return {
      status: 405,
      statusText: "Method Not Allowed",
      headers: { ...corsHeaders, Allow: "GET, OPTIONS" },
      body: "method not allowed",
      browserWouldBlock: Boolean(origin) && mode === "before_fix",
      middlewareOrder:
        mode === "after_fix" ? ["CorsPreflightMiddleware", "HealthHandler"] : ["HealthHandler"],
      summary: "Health probe only supports GET and OPTIONS.",
    };
  }

  // 3. Primary /mcp endpoint
  if (mode === "before_fix") {
    const order = ["BearerAuthMiddleware", "CorsPreflightMiddleware", "McpStreamableHttpHandler"];

    // Auth runs BEFORE CORS! Browsers never attach Authorization on OPTIONS preflight.
    if (!hasBearerToken) {
      return {
        status: 401,
        statusText: "Unauthorized",
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "WWW-Authenticate": WWW_AUTHENTICATE_VALUE,
        },
        body: "no bearer token\n",
        browserWouldBlock: Boolean(origin),
        middlewareOrder: order,
        summary:
          method === "OPTIONS"
            ? `Reproduces live 2026-12-21 bug: OPTIONS /mcp from ${origin || "(no origin)"} hit BearerAuth before CORS and returned 401 ('no bearer token') with no Access-Control-Allow-* headers.`
            : "Unauthenticated request returned 401 without Access-Control-Allow-Origin or Access-Control-Expose-Headers, preventing browser JS from reading WWW-Authenticate.",
      };
    }

    if (method === "OPTIONS") {
      return {
        status: 204,
        statusText: "No Content",
        headers: {},
        body: "",
        browserWouldBlock: Boolean(origin),
        middlewareOrder: order,
        summary:
          "Non-browser OPTIONS with bearer token bypassed auth, but response still lacked CORS preflight headers for browser callers.",
      };
    }

    return {
      status: 200,
      statusText: "OK",
      headers: {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "sess_maxima_live_01",
      },
      body: JSON.stringify(
        {
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: "2025-03-26",
            serverInfo: { name: "maxima-mcp", version: "1.0.0" },
          },
        },
        null,
        2,
      ),
      browserWouldBlock: Boolean(origin),
      middlewareOrder: order,
      summary:
        "Server-to-server authenticated call succeeded (200), but missing Access-Control-Allow-Origin still blocks browser clients.",
    };
  }

  // mode === "after_fix": CORS middleware runs BEFORE BearerAuth!
  const order = ["CorsPreflightMiddleware", "BearerAuthMiddleware", "McpStreamableHttpHandler"];

  if (method === "OPTIONS") {
    if (origin && !originAllowed) {
      return {
        status: 403,
        statusText: "Forbidden",
        headers: {
          Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
        },
        body: "origin not allowed",
        browserWouldBlock: true,
        middlewareOrder: order,
        summary: `Rejected preflight from untrusted origin "${origin}" before auth.`,
      };
    }

    return {
      status: 204,
      statusText: "No Content",
      headers: {
        ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
        "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
        "Access-Control-Max-Age": "600",
        Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
      },
      body: "",
      browserWouldBlock: false,
      middlewareOrder: order,
      summary: `Fixed! OPTIONS /mcp handled by CORS middleware before BearerAuth -> 204 No Content with full MCP headers for ${origin || "request"}.`,
    };
  }

  const responseCorsHeaders: Record<string, string> =
    origin && originAllowed
      ? {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
          Vary: "Origin",
        }
      : { Vary: "Origin" };

  if (!hasBearerToken) {
    return {
      status: 401,
      statusText: "Unauthorized",
      headers: {
        ...responseCorsHeaders,
        "Content-Type": "application/json",
        "WWW-Authenticate": WWW_AUTHENTICATE_VALUE,
      },
      body: JSON.stringify(
        {
          error: "unauthorized",
          detail: "no bearer token",
        },
        null,
        2,
      ),
      browserWouldBlock: Boolean(origin) && !originAllowed,
      middlewareOrder: order,
      summary:
        "Enforces RFC 9728 401 + WWW-Authenticate while preserving CORS headers so browser MCP clients can read WWW-Authenticate and start OAuth.",
    };
  }

  return {
    status: 200,
    statusText: "OK",
    headers: {
      ...responseCorsHeaders,
      "Content-Type": "application/json",
      "Mcp-Session-Id": "sess_maxima_fixed_01",
    },
    body: JSON.stringify(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-03-26",
          serverInfo: { name: "maxima-mcp", version: "1.0.0" },
          capabilities: { tools: {}, resources: {} },
        },
      },
      null,
      2,
    ),
    browserWouldBlock: Boolean(origin) && !originAllowed,
    middlewareOrder: order,
    summary:
      "Authenticated MCP request succeeded (200 OK) with Access-Control-Allow-Origin and exposed Mcp-Session-Id.",
  };
}
