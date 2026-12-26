package main

import (
	"bufio"
	"bytes"
	"compress/zlib"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeGH struct{ tok string }

func (f fakeGH) Token() (string, error) { return f.tok, nil }

func pktLine(s string) []byte {
	n := len(s) + 4
	return []byte(fmt.Sprintf("%04x%s", n, s))
}

func makeReceivePack(oldSHA, newSHA, ref string, packContent []byte, compress bool) []byte {
	var buf bytes.Buffer
	buf.Write(pktLine(fmt.Sprintf("%s %s %s\x00report-status\n", oldSHA, newSHA, ref)))
	buf.WriteString("0000")
	if len(packContent) > 0 {
		buf.WriteString("PACK")
		buf.Write([]byte{0, 0, 0, 2, 0, 0, 0, 1})
		if compress {
			zw := zlib.NewWriter(&buf)
			_, _ = zw.Write(packContent)
			_ = zw.Close()
		} else {
			buf.Write(packContent)
		}
	}
	return buf.Bytes()
}

func newTestSentinel(t *testing.T, orSrv, ghAPISrv, ghGitSrv *httptest.Server) (*Sentinel, string, string) {
	t.Helper()
	orKey := "sk-or-v1-supersecretkeyvalue1234567890"
	caller := "caller-internal-token-123"
	cfg := Config{
		OpenRouterBaseURL: orSrv.URL,
		OpenRouterRPM:     60,
		GitHubAPIBaseURL:  ghAPISrv.URL,
		GitHubGitBaseURL:  ghGitSrv.URL,
		GitHubOrg:         "acme-sunday-apps",
		ControlRepoOwner:  "acme",
		ControlRepoName:   "sunday",
	}
	auditPath := filepath.Join(t.TempDir(), "audit.jsonl")
	audit, err := NewAuditLogger(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = audit.Close() })
	s, err := NewSentinel(cfg, nil, Secrets{OpenRouterKey: orKey, CallerToken: caller}, fakeGH{tok: "ghs_testtoken1234567890123456"}, audit, nil)
	if err != nil {
		t.Fatal(err)
	}
	return s, caller, orKey
}

func TestSentinelAuthAndPolicies(t *testing.T) {
	orSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Sentinel-Token") != "" {
			t.Error("X-Sentinel-Token leaked to upstream")
		}
		if r.URL.Path == "/models" {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":"bad key sk-or-v1-supersecretkeyvalue1234567890"}`))
			return
		}
		if r.URL.Path == "/chat/completions" {
			w.Header().Set("Content-Type", "text/event-stream")
			fl := w.(http.Flusher)
			_, _ = io.WriteString(w, "data: chunk1\n\n")
			fl.Flush()
			_, _ = io.WriteString(w, "data: chunk2\n\n")
			fl.Flush()
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer orSrv.Close()

	var createdRepo map[string]any
	ghAPISrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/orgs/acme-sunday-apps/repos" {
			_ = json.NewDecoder(r.Body).Decode(&createdRepo)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"full_name":"acme-sunday-apps/sunday-app-demo"}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer ghAPISrv.Close()

	ghGitSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer ghGitSrv.Close()

	s, caller, orKey := newTestSentinel(t, orSrv, ghAPISrv, ghGitSrv)
	ts := httptest.NewServer(s.Handler())
	defer ts.Close()

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/v1/openrouter/models", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauth status = %d, want 401", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/v1/openrouter/credits", nil)
	req.Header.Set("X-Sentinel-Token", caller)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("disallowed path status = %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/v1/openrouter/models", nil)
	req.Header.Set("X-Sentinel-Token", caller)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("scrubbed status = %d, want 500", resp.StatusCode)
	}
	if strings.Contains(string(body), orKey) || !strings.Contains(string(body), "[REDACTED]") {
		t.Fatalf("secret not scrubbed: %s", string(body))
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/openrouter/chat/completions", strings.NewReader(`{}`))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(resp.Body)
	line1, err := br.ReadString('\n')
	if err != nil || !strings.Contains(line1, "chunk1") {
		t.Fatalf("SSE chunk1 missing: %q err=%v", line1, err)
	}
	_ = resp.Body.Close()

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/create-app-repo", strings.NewReader(`{"name":"bad-name"}`))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("invalid repo name status = %d, want 403", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/create-app-repo", strings.NewReader(`{"name":"sunday-app-demo"}`))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusCreated || createdRepo["private"] != false || createdRepo["hash_algorithm"] != "sha256" || createdRepo["auto_init"] != false {
		t.Fatalf("create repo status=%d private=%v hash=%v auto_init=%v", resp.StatusCode, createdRepo["private"], createdRepo["hash_algorithm"], createdRepo["auto_init"])
	}

	req, _ = http.NewRequest(http.MethodDelete, ts.URL+"/v1/github/api/repos/acme-sunday-apps/sunday-app-demo", nil)
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("delete repo status = %d, want 403", resp.StatusCode)
	}

	shaA := strings.Repeat("a", 40)
	shaB := strings.Repeat("b", 40)
	pushMain := makeReceivePack(shaA, shaB, "refs/heads/main", []byte("clean commit"), true)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/git/acme/sunday.git/git-receive-pack", bytes.NewReader(pushMain))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("control repo main push status = %d, want 403", resp.StatusCode)
	}

	pushForce := makeReceivePack(shaA, shaB, "refs/heads/feat/x", []byte("ok"), true)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/git/acme/sunday.git/git-receive-pack", bytes.NewReader(pushForce))
	req.Header.Set("X-Sentinel-Token", caller)
	req.Header.Set("X-Git-Force-Push", "true")
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("force push status = %d, want 403", resp.StatusCode)
	}

	pushSecret := makeReceivePack(zeroSHA, shaB, "refs/heads/feat/x", []byte("token=ghp_1234567890abcdefghij1234567890"), true)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/git/acme-sunday-apps/sunday-app-demo.git/git-receive-pack", bytes.NewReader(pushSecret))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("secret in zlib pack status = %d, want 403", resp.StatusCode)
	}

	pushClean := makeReceivePack(zeroSHA, shaB, "refs/heads/feat/x", []byte("hello world"), true)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/github/git/acme-sunday-apps/sunday-app-demo.git/git-receive-pack", bytes.NewReader(pushClean))
	req.Header.Set("X-Sentinel-Token", caller)
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("clean push status = %d, want 200", resp.StatusCode)
	}
}

func TestSecretPermsCheck(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "openrouter_key")
	if err := os.WriteFile(p, []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readSecretFile(dir, "openrouter_key", true); err == nil {
		t.Fatal("expected error for world-readable secret file")
	}
	if err := os.Chmod(p, 0o400); err != nil {
		t.Fatal(err)
	}
	if _, err := readSecretFile(dir, "openrouter_key", true); err != nil {
		t.Fatalf("unexpected error for 0400 secret file: %v", err)
	}
}
