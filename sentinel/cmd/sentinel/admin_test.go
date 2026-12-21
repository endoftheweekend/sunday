package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

const testTOTPSecret = "JBSWY3DPEHPK3PXP"

func extractCSRF(t *testing.T, html string) string {
	t.Helper()
	re := regexp.MustCompile(`name="csrf" value="([^"]+)"`)
	m := re.FindStringSubmatch(html)
	if len(m) != 2 {
		t.Fatalf("csrf token not found in HTML")
	}
	return m[1]
}

func TestAdminSecretsWriteOnlyRotationAndLockout(t *testing.T) {
	orKeyOld := "sk-or-v1-oldsecretvalue1234567890"
	orKeyNew := "sk-or-v1-newsecretvalue0987654321"
	ghPatNew := "ghp_1234567890abcdefghij1234567890"

	orSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/key" {
			if r.Header.Get("Authorization") == "Bearer "+orKeyNew {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"data":{"usage":0}}`))
				return
			}
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer orSrv.Close()

	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/user" && r.Header.Get("Authorization") == "Bearer "+ghPatNew {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"login":"owner"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer ghSrv.Close()

	seedDir := t.TempDir()
	rwDir := t.TempDir()
	auditPath := filepath.Join(t.TempDir(), "audit.jsonl")

	writeSeed := func(name, val string) {
		p := filepath.Join(seedDir, name)
		if err := os.WriteFile(p, []byte(val), 0o400); err != nil {
			t.Fatal(err)
		}
	}
	writeSeed("openrouter_key", orKeyOld)
	writeSeed("kernel_to_sentinel_token", "caller-tok-123456")
	writeSeed("admin_totp_secret", testTOTPSecret)

	specsFile := filepath.Join(t.TempDir(), "secrets.yaml")
	customYAML := "secrets:\n  - id: custom_webhook\n    group: Integrations\n    label: Custom Webhook\n    input_kind: password\n    validator: non_empty\n    rotatable: true\n"
	if err := os.WriteFile(specsFile, []byte(customYAML), 0o600); err != nil {
		t.Fatal(err)
	}
	specs, err := LoadSecretSpecsYAML(specsFile)
	if err != nil {
		t.Fatal(err)
	}
	store, err := NewSecretStore(seedDir, rwDir, true, specs)
	if err != nil {
		t.Fatal(err)
	}
	audit, err := NewAuditLogger(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = audit.Close() }()

	cfg := Config{OpenRouterBaseURL: orSrv.URL, GitHubAPIBaseURL: ghSrv.URL}
	guard := NewAdminGuard()
	curTime := time.Unix(1797780000, 0)
	guard.now = func() time.Time { return curTime }
	admin := NewAdminServer(cfg, store, audit, guard)
	srv := httptest.NewServer(admin.Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/admin/secrets")
	if err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	b := make([]byte, 64*1024)
	n, _ := resp.Body.Read(b)
	_ = resp.Body.Close()
	buf.Write(b[:n])
	html := buf.String()

	if !strings.Contains(resp.Header.Get("Content-Security-Policy"), "default-src 'none'") {
		t.Fatalf("missing strict CSP header: %q", resp.Header.Get("Content-Security-Policy"))
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("missing no-store Cache-Control")
	}
	if strings.Contains(html, orKeyOld) || strings.Contains(html, testTOTPSecret) {
		t.Fatal("secret leaked in admin HTML")
	}
	if !strings.Contains(html, "Custom Webhook") {
		t.Fatal("future custom secret from secrets.yaml did not render")
	}
	csrf := extractCSRF(t, html)

	postRotate := func(id, value, totp string) *http.Response {
		form := url.Values{"csrf": {csrf}, "value": {value}, "totp": {totp}}
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/secrets/"+id, strings.NewReader(form.Encode()))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = r.Body.Close()
		return r
	}

	code1, _, err := computeTOTPCode(testTOTPSecret, curTime)
	if err != nil {
		t.Fatal(err)
	}

	if r := postRotate("openrouter_key", "sk-or-v1-badkey1234567890", code1); r.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid key probe = %d, want 400", r.StatusCode)
	}
	if store.Get("openrouter_key") != orKeyOld {
		t.Fatal("invalid candidate overwrote active key")
	}

	if r := postRotate("openrouter_key", orKeyNew, code1); r.StatusCode != http.StatusForbidden {
		t.Fatalf("replayed TOTP = %d, want 403", r.StatusCode)
	}

	guard.RecordSuccess()
	curTime = curTime.Add(30 * time.Second)
	code2, _, _ := computeTOTPCode(testTOTPSecret, curTime)
	if r := postRotate("openrouter_key", orKeyNew, code2); r.StatusCode != http.StatusOK {
		t.Fatalf("valid openrouter rotation = %d, want 200", r.StatusCode)
	}
	if store.Get("openrouter_key") != orKeyNew {
		t.Fatal("new key not swapped into memory")
	}
	scrubbed := ScrubSecrets([]byte("err "+orKeyOld+" and "+orKeyNew), store.ScrubValues()...)
	if strings.Contains(string(scrubbed), orKeyOld) || strings.Contains(string(scrubbed), orKeyNew) {
		t.Fatalf("old/new keys not scrubbed: %s", string(scrubbed))
	}

	curTime = curTime.Add(30 * time.Second)
	code3, _, _ := computeTOTPCode(testTOTPSecret, curTime)
	if r := postRotate("github_pat", ghPatNew, code3); r.StatusCode != http.StatusOK {
		t.Fatalf("back-to-back valid github_pat rotation = %d, want 200", r.StatusCode)
	}

	curTime = curTime.Add(30 * time.Second)
	for i := 0; i < 3; i++ {
		if r := postRotate("openrouter_key", orKeyNew, "000000"); r.StatusCode != http.StatusForbidden {
			t.Fatalf("bad totp attempt %d = %d, want 403", i+1, r.StatusCode)
		}
	}
	if r := postRotate("openrouter_key", orKeyNew, code3); r.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("post-lockout status = %d, want 429", r.StatusCode)
	}

	auditBytes, _ := os.ReadFile(auditPath)
	auditStr := string(auditBytes)
	if strings.Contains(auditStr, orKeyOld) || strings.Contains(auditStr, orKeyNew) || strings.Contains(auditStr, ghPatNew) {
		t.Fatal("secret leaked into audit.jsonl")
	}

	sentinelSrv, err := NewSentinel(cfg, store, Secrets{}, NewStaticPATSource(store), audit, nil)
	if err != nil {
		t.Fatal(err)
	}
	callerTS := httptest.NewServer(sentinelSrv.Handler())
	defer callerTS.Close()

	req, _ := http.NewRequest(http.MethodGet, callerTS.URL+"/v1/secrets/audit", nil)
	req.Header.Set("X-Sentinel-Token", "caller-tok-123456")
	ar, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer ar.Body.Close()
	if ar.StatusCode != http.StatusOK {
		t.Fatalf("audit endpoint = %d, want 200", ar.StatusCode)
	}
	var payload struct {
		Events []SecretAuditEvent `json:"events"`
	}
	if err := json.NewDecoder(ar.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Events) < 3 {
		t.Fatalf("expected >=3 secret audit events, got %d", len(payload.Events))
	}
}
