// Package mcpcors provides standard-library net/http middleware that fixes
// browser MCP CORS preflight failures by handling OPTIONS before bearer auth,
// while preserving RFC 9728 WWW-Authenticate discovery on unauthenticated calls.
package mcpcors

import (
	"net/http"
	"strings"
)

const (
	// DefaultAllowedMethods lists the HTTP methods used by Streamable HTTP MCP servers.
	DefaultAllowedMethods = "GET, POST, DELETE, OPTIONS"
	// DefaultAllowedHeaders lists request headers sent by MCP browser clients (Claude, ChatGPT, MCP Inspector).
	DefaultAllowedHeaders = "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID"
	// DefaultExposedHeaders exposes session & RFC 9728 OAuth discovery headers to browser JS.
	DefaultExposedHeaders = "Mcp-Session-Id, WWW-Authenticate"
)

// Config controls origin validation and RFC 9728 OAuth metadata discovery.
type Config struct {
	AllowedOrigins      []string
	AllowLocalhost      bool
	ResourceMetadataURL string
	MaxAgeSeconds       string
}

// DefaultConfig returns Maxima-focused MCP CORS defaults including Claude web,
// ChatGPT web, app.maximahq.com, and local MCP Inspector (localhost:6274).
func DefaultConfig() Config {
	return Config{
		AllowedOrigins: []string{
			"https://claude.ai",
			"https://chatgpt.com",
			"https://app.maximahq.com",
			"http://localhost:6274",
			"http://127.0.0.1:6274",
		},
		AllowLocalhost:      true,
		ResourceMetadataURL: "https://mcp.maximahq.com/.well-known/oauth-protected-resource/mcp",
		MaxAgeSeconds:       "600",
	}
}

// OriginAllowed reports whether an Origin header value is permitted by cfg.
func OriginAllowed(origin string, cfg Config) bool {
	if origin == "" {
		return false
	}
	for _, allowed := range cfg.AllowedOrigins {
		if origin == allowed {
			return true
		}
	}
	if cfg.AllowLocalhost {
		if origin == "http://localhost" || strings.HasPrefix(origin, "http://localhost:") ||
			origin == "http://127.0.0.1" || strings.HasPrefix(origin, "http://127.0.0.1:") {
			return true
		}
	}
	return false
}

// CORS returns middleware that handles CORS headers and OPTIONS preflight
// requests BEFORE authentication middleware runs.
func CORS(cfg Config) func(http.Handler) http.Handler {
	maxAge := cfg.MaxAgeSeconds
	if maxAge == "" {
		maxAge = "600"
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			allowed := OriginAllowed(origin, cfg)

			if r.Method == http.MethodOptions {
				w.Header().Add("Vary", "Origin")
				w.Header().Add("Vary", "Access-Control-Request-Method")
				w.Header().Add("Vary", "Access-Control-Request-Headers")

				if origin != "" && !allowed {
					http.Error(w, "origin not allowed", http.StatusForbidden)
					return
				}
				if allowed {
					w.Header().Set("Access-Control-Allow-Origin", origin)
				}
				w.Header().Set("Access-Control-Allow-Methods", DefaultAllowedMethods)
				w.Header().Set("Access-Control-Allow-Headers", DefaultAllowedHeaders)
				w.Header().Set("Access-Control-Expose-Headers", DefaultExposedHeaders)
				w.Header().Set("Access-Control-Max-Age", maxAge)
				w.WriteHeader(http.StatusNoContent)
				return
			}

			w.Header().Add("Vary", "Origin")
			if allowed {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Expose-Headers", DefaultExposedHeaders)
			}

			next.ServeHTTP(w, r)
		})
	}
}

// BearerAuth enforces Authorization: Bearer <token> on non-preflight requests
// and emits an RFC 9728 WWW-Authenticate header on HTTP 401 responses.
func BearerAuth(resourceMetadataURL string, validateToken func(token string) bool) func(http.Handler) http.Handler {
	wwwAuth := "Bearer"
	if resourceMetadataURL != "" {
		wwwAuth = `Bearer resource_metadata="` + resourceMetadataURL + `"`
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			scheme, token, ok := strings.Cut(strings.TrimSpace(r.Header.Get("Authorization")), " ")
			token = strings.TrimSpace(token)
			if !ok || !strings.EqualFold(scheme, "Bearer") || token == "" || (validateToken != nil && !validateToken(token)) {
				w.Header().Set("WWW-Authenticate", wwwAuth)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"unauthorized","detail":"no bearer token"}`))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// NewMCPHandler composes CORS -> BearerAuth -> mcpHandler in the exact required order.
func NewMCPHandler(cfg Config, validateToken func(token string) bool, mcpHandler http.Handler) http.Handler {
	return CORS(cfg)(BearerAuth(cfg.ResourceMetadataURL, validateToken)(mcpHandler))
}
