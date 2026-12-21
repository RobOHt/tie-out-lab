package mcpcors

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testTokenValidator(token string) bool {
	return token == "valid-maxima-token"
}

func testMCPHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Mcp-Session-Id", "sess_test_01")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"ok":true}}`))
	})
}

func TestPreflightClaudeAIAllowedWithoutAuth(t *testing.T) {
	handler := NewMCPHandler(DefaultConfig(), testTokenValidator, testMCPHandler())

	req := httptest.NewRequest(http.MethodOptions, "/mcp", nil)
	req.Header.Set("Origin", "https://claude.ai")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "authorization,content-type,mcp-protocol-version")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 No Content on OPTIONS /mcp, got %d (body=%q)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://claude.ai" {
		t.Fatalf("expected Access-Control-Allow-Origin https://claude.ai, got %q", got)
	}
	allowHeaders := rec.Header().Get("Access-Control-Allow-Headers")
	for _, required := range []string{"Authorization", "Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"} {
		if !strings.Contains(allowHeaders, required) {
			t.Errorf("Access-Control-Allow-Headers %q missing %q", allowHeaders, required)
		}
	}
	exposeHeaders := rec.Header().Get("Access-Control-Expose-Headers")
	for _, required := range []string{"Mcp-Session-Id", "WWW-Authenticate"} {
		if !strings.Contains(exposeHeaders, required) {
			t.Errorf("Access-Control-Expose-Headers %q missing %q", exposeHeaders, required)
		}
	}
}

func TestPreflightMCPInspectorLocalhostAllowed(t *testing.T) {
	handler := NewMCPHandler(DefaultConfig(), testTokenValidator, testMCPHandler())

	req := httptest.NewRequest(http.MethodOptions, "/mcp", nil)
	req.Header.Set("Origin", "http://localhost:6274")
	req.Header.Set("Access-Control-Request-Method", "POST")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 No Content for MCP Inspector preflight, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:6274" {
		t.Fatalf("expected Access-Control-Allow-Origin http://localhost:6274, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Methods"); !strings.Contains(got, "POST") || !strings.Contains(got, "DELETE") {
		t.Fatalf("unexpected Access-Control-Allow-Methods: %q", got)
	}
}

func TestPreflightDisallowedOriginRejected(t *testing.T) {
	handler := NewMCPHandler(DefaultConfig(), testTokenValidator, testMCPHandler())

	req := httptest.NewRequest(http.MethodOptions, "/mcp", nil)
	req.Header.Set("Origin", "https://untrusted.example")
	req.Header.Set("Access-Control-Request-Method", "POST")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for untrusted origin, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("expected empty Access-Control-Allow-Origin for untrusted origin, got %q", got)
	}
}

func TestUnauthenticatedPostReturns401WithWWWAuthenticateAndCORS(t *testing.T) {
	cfg := DefaultConfig()
	handler := NewMCPHandler(cfg, testTokenValidator, testMCPHandler())

	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Origin", "https://claude.ai")
	req.Header.Set("Content-Type", "application/json")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 Unauthorized on unauthenticated POST /mcp, got %d", rec.Code)
	}
	wantWWWAuth := `Bearer resource_metadata="` + cfg.ResourceMetadataURL + `"`
	if got := rec.Header().Get("WWW-Authenticate"); got != wantWWWAuth {
		t.Fatalf("expected WWW-Authenticate %q, got %q", wantWWWAuth, got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://claude.ai" {
		t.Fatalf("expected Access-Control-Allow-Origin https://claude.ai on 401 response, got %q", got)
	}
	if got := rec.Header().Get("Access-Control-Expose-Headers"); !strings.Contains(got, "WWW-Authenticate") {
		t.Fatalf("expected WWW-Authenticate in Access-Control-Expose-Headers, got %q", got)
	}
}

func TestAuthenticatedPostSucceedsWithCORS(t *testing.T) {
	handler := NewMCPHandler(DefaultConfig(), testTokenValidator, testMCPHandler())

	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	req.Header.Set("Origin", "https://claude.ai")
	req.Header.Set("Authorization", "Bearer valid-maxima-token")
	req.Header.Set("Content-Type", "application/json")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on authenticated POST /mcp, got %d (body=%q)", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://claude.ai" {
		t.Fatalf("expected Access-Control-Allow-Origin https://claude.ai, got %q", got)
	}
	if got := rec.Header().Get("Mcp-Session-Id"); got != "sess_test_01" {
		t.Fatalf("expected Mcp-Session-Id sess_test_01, got %q", got)
	}
	if !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("unexpected response body: %q", rec.Body.String())
	}
}
