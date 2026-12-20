package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestURLHelper(t *testing.T) {
	cases := []struct {
		base, target, want string
	}{
		{"", "/api/status", "/api/status"},
		{"/", "api/status", "/api/status"},
		{"/apps/demo/", "/api/status", "/apps/demo/api/status"},
		{"apps/demo", "styles.css", "/apps/demo/styles.css"},
	}
	for _, tc := range cases {
		if got := URL(tc.base, tc.target); got != tc.want {
			t.Errorf("URL(%q, %q) = %q, want %q", tc.base, tc.target, got, tc.want)
		}
	}
}

func TestHandlers(t *testing.T) {
	mux := NewMux(Config{
		Addr:       ":0",
		BasePath:   "/apps/demo",
		StorageDir: t.TempDir(),
		AppName:    "demo",
	})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("healthz status = %d, want 200", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/status", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if payload["home_url"] != "/apps/demo/" {
		t.Fatalf("home_url = %v, want /apps/demo/", payload["home_url"])
	}

	req = httptest.NewRequest(http.MethodGet, "/", nil)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, `href="/apps/demo/api/status"`) {
		t.Fatalf("missing prefixed status link in HTML: %s", body)
	}
}
