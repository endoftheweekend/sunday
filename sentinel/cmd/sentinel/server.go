package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	appRepoNameRe = regexp.MustCompile(`^sunday-app-[a-z0-9-]+$`)
	zeroSHA       = strings.Repeat("0", 40)
)

type AuditLogger struct {
	mu   sync.Mutex
	file *os.File
}

func NewAuditLogger(path string) (*AuditLogger, error) {
	if path == "" {
		return &AuditLogger{}, nil
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	return &AuditLogger{file: f}, nil
}

func (a *AuditLogger) Close() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.file == nil {
		return nil
	}
	return a.file.Close()
}

func (a *AuditLogger) Log(entry map[string]any) {
	if a == nil || a.file == nil {
		return
	}
	entry["ts"] = time.Now().UTC().Format(time.RFC3339Nano)
	b, err := json.Marshal(entry)
	if err != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	_, _ = a.file.Write(append(b, '\n'))
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

type Sentinel struct {
	cfg           Config
	secrets       Secrets
	ghTokens      GitHubTokenSource
	orBucket      *TokenBucket
	orProxy       *httputil.ReverseProxy
	ghAPIProxy    *httputil.ReverseProxy
	ghGitProxy    *httputil.ReverseProxy
	httpClient    *http.Client
	audit         *AuditLogger
	logger        *slog.Logger
	knownSecrets  []string
}

func NewSentinel(cfg Config, secrets Secrets, ghTokens GitHubTokenSource, audit *AuditLogger, logger *slog.Logger) (*Sentinel, error) {
	orURL, err := url.Parse(cfg.OpenRouterBaseURL)
	if err != nil {
		return nil, err
	}
	ghAPIURL, err := url.Parse(cfg.GitHubAPIBaseURL)
	if err != nil {
		return nil, err
	}
	ghGitURL, err := url.Parse(cfg.GitHubGitBaseURL)
	if err != nil {
		return nil, err
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(os.Stdout, nil))
	}

	s := &Sentinel{
		cfg:          cfg,
		secrets:      secrets,
		ghTokens:     ghTokens,
		orBucket:     NewTokenBucket(cfg.OpenRouterRPM),
		httpClient:   &http.Client{Timeout: 30 * time.Second},
		audit:        audit,
		logger:       logger,
		knownSecrets: []string{secrets.OpenRouterKey, secrets.CallerToken},
	}

	scrubModify := func(resp *http.Response) error {
		if resp.StatusCode < 400 {
			return nil
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		_ = resp.Body.Close()
		if err != nil {
			return err
		}
		extra := append([]string{}, s.knownSecrets...)
		if resp.Request != nil {
			if auth := resp.Request.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
				extra = append(extra, strings.TrimPrefix(auth, "Bearer "))
			}
		}
		scrubbed := ScrubSecrets(raw, extra...)
		resp.Body = io.NopCloser(bytes.NewReader(scrubbed))
		resp.ContentLength = int64(len(scrubbed))
		resp.Header.Del("Content-Encoding")
		resp.Header.Set("Content-Length", itoa(len(scrubbed)))
		return nil
	}

	s.orProxy = &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(orURL)
			pr.Out.URL.Path = joinURLPath(orURL.Path, strings.TrimPrefix(pr.In.URL.Path, "/v1/openrouter"))
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			pr.Out.Header.Del("X-Sentinel-Token")
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Set("Authorization", "Bearer "+secrets.OpenRouterKey)
			pr.Out.Host = orURL.Host
		},
		ModifyResponse: scrubModify,
	}

	s.ghAPIProxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(ghAPIURL)
			pr.Out.URL.Path = joinURLPath(ghAPIURL.Path, strings.TrimPrefix(pr.In.URL.Path, "/v1/github/api"))
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			pr.Out.Header.Del("X-Sentinel-Token")
			pr.Out.Header.Set("Accept", "application/vnd.github+json")
			pr.Out.Header.Set("X-GitHub-Api-Version", "2022-11-28")
			pr.Out.Host = ghAPIURL.Host
		},
		ModifyResponse: scrubModify,
	}

	s.ghGitProxy = &httputil.ReverseProxy{
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(ghGitURL)
			pr.Out.URL.Path = joinURLPath(ghGitURL.Path, strings.TrimPrefix(pr.In.URL.Path, "/v1/github/git"))
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
			pr.Out.Header.Del("X-Sentinel-Token")
			pr.Out.Host = ghGitURL.Host
		},
		ModifyResponse: scrubModify,
	}

	return s, nil
}

func (s *Sentinel) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "sentinel"})
	})
	mux.Handle("/v1/openrouter/", s.authMiddleware("openrouter", s.handleOpenRouter))
	mux.Handle("/v1/github/create-app-repo", s.authMiddleware("github_create_repo", s.handleCreateAppRepo))
	mux.Handle("/v1/github/api/", s.authMiddleware("github_api", s.handleGitHubAPI))
	mux.Handle("/v1/github/git/", s.authMiddleware("github_git", s.handleGitHubGit))
	return mux
}

func (s *Sentinel) authMiddleware(route string, next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		approvalID := r.Header.Get("X-Approval-Id")
		provided := r.Header.Get("X-Sentinel-Token")
		r.Header.Del("X-Sentinel-Token")

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			s.audit.Log(map[string]any{
				"route":       route,
				"method":      r.Method,
				"path":        r.URL.Path,
				"status":      rec.status,
				"latency_ms":  time.Since(start).Milliseconds(),
				"approval_id": approvalID,
			})
		}()

		if len(provided) == 0 || subtle.ConstantTimeCompare([]byte(provided), []byte(s.secrets.CallerToken)) != 1 {
			writeJSON(rec, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(rec, r)
	})
}

func (s *Sentinel) handleOpenRouter(w http.ResponseWriter, r *http.Request) {
	sub := strings.TrimPrefix(r.URL.Path, "/v1/openrouter/")
	allowed := (r.Method == http.MethodPost && sub == "chat/completions") ||
		(r.Method == http.MethodGet && (sub == "models" || sub == "key"))
	if !allowed {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "path_not_allowed"})
		return
	}
	if !s.orBucket.Allow() {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate_limited"})
		return
	}
	s.orProxy.ServeHTTP(w, r)
}

func (s *Sentinel) handleCreateAppRepo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method_not_allowed"})
		return
	}
	if s.cfg.GitHubOrg == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "github_org_not_configured"})
		return
	}
	var req struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Private     *bool  `json:"private"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	if !appRepoNameRe.MatchString(req.Name) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_repo_name"})
		return
	}
	private := false
	if req.Private != nil {
		private = *req.Private
	}
	token, err := s.ghTokens.Token()
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "github_auth_failed"})
		return
	}
	payload, _ := json.Marshal(map[string]any{
		"name":        req.Name,
		"description": req.Description,
		"private":     private,
		"auto_init":   false,
	})
	upURL := s.cfg.GitHubAPIBaseURL + "/orgs/" + url.PathEscape(s.cfg.GitHubOrg) + "/repos"
	upReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, upURL, bytes.NewReader(payload))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "request_build_failed"})
		return
	}
	upReq.Header.Set("Authorization", "Bearer "+token)
	upReq.Header.Set("Accept", "application/vnd.github+json")
	upReq.Header.Set("Content-Type", "application/json")
	upReq.Header.Set("X-GitHub-Api-Version", "2022-11-28")

	resp, err := s.httpClient.Do(upReq)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "github_upstream_error"})
		return
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode >= 400 {
		body = ScrubSecrets(body, append(s.knownSecrets, token)...)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(body)
}

func (s *Sentinel) isAllowedGitHubAPIRoute(method, subPath string) bool {
	if method == http.MethodDelete {
		return false
	}
	clean := "/" + strings.TrimPrefix(subPath, "/")
	if strings.Contains(clean, "..") {
		return false
	}
	parts := strings.Split(strings.TrimPrefix(clean, "/"), "/")
	if len(parts) < 3 || parts[0] != "repos" {
		return false
	}
	owner, repo := parts[1], parts[2]
	if !s.isAllowedRepo(owner, repo) {
		return false
	}
	rest := strings.Join(parts[3:], "/")
	if method == http.MethodGet {
		return rest == "" || rest == "pulls" || strings.HasPrefix(rest, "pulls/") ||
			rest == "branches" || strings.HasPrefix(rest, "branches/") ||
			strings.HasPrefix(rest, "commits")
	}
	if method == http.MethodPost {
		return rest == "pulls" || (strings.HasPrefix(rest, "issues/") && strings.HasSuffix(rest, "/comments"))
	}
	if method == http.MethodPatch {
		return strings.HasPrefix(rest, "pulls/") && !strings.Contains(rest, "/merge")
	}
	return false
}

func (s *Sentinel) isAllowedRepo(owner, repo string) bool {
	if owner == "" || repo == "" {
		return false
	}
	repo = strings.TrimSuffix(repo, ".git")
	if s.cfg.GitHubOrg != "" && strings.EqualFold(owner, s.cfg.GitHubOrg) && appRepoNameRe.MatchString(repo) {
		return true
	}
	if s.cfg.ControlRepoOwner != "" && s.cfg.ControlRepoName != "" &&
		strings.EqualFold(owner, s.cfg.ControlRepoOwner) && strings.EqualFold(repo, s.cfg.ControlRepoName) {
		return true
	}
	return false
}

func (s *Sentinel) isControlRepo(owner, repo string) bool {
	repo = strings.TrimSuffix(repo, ".git")
	return s.cfg.ControlRepoOwner != "" && s.cfg.ControlRepoName != "" &&
		strings.EqualFold(owner, s.cfg.ControlRepoOwner) && strings.EqualFold(repo, s.cfg.ControlRepoName)
}

func (s *Sentinel) handleGitHubAPI(w http.ResponseWriter, r *http.Request) {
	sub := strings.TrimPrefix(r.URL.Path, "/v1/github/api")
	if !s.isAllowedGitHubAPIRoute(r.Method, sub) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "github_route_not_allowed"})
		return
	}
	token, err := s.ghTokens.Token()
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "github_auth_failed"})
		return
	}
	r.Header.Set("Authorization", "Bearer "+token)
	s.ghAPIProxy.ServeHTTP(w, r)
}

func (s *Sentinel) handleGitHubGit(w http.ResponseWriter, r *http.Request) {
	sub := strings.TrimPrefix(r.URL.Path, "/v1/github/git/")
	if strings.Contains(sub, "..") {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_path"})
		return
	}
	parts := strings.Split(sub, "/")
	if len(parts) < 3 {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_git_path"})
		return
	}
	owner, repo := parts[0], parts[1]
	if !s.isAllowedRepo(owner, repo) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "repo_not_allowed"})
		return
	}

	isReceivePack := strings.HasSuffix(sub, "/git-receive-pack") || r.URL.Query().Get("service") == "git-receive-pack"
	if isReceivePack && r.Method == http.MethodPost {
		if r.Header.Get("X-Git-Force-Push") == "true" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "force_push_blocked"})
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "read_body_failed"})
			return
		}
		updates := ParseGitReceivePackRefs(body)
		for _, u := range updates {
			if u.NewSHA == zeroSHA {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "ref_deletion_blocked"})
				return
			}
			if s.isControlRepo(owner, repo) && u.Ref == "refs/heads/main" {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "control_main_push_blocked"})
				return
			}
		}
		if _, found := ScanForSecrets(body, s.knownSecrets...); found {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "secret_detected_in_push"})
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
	}

	token, err := s.ghTokens.Token()
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "github_auth_failed"})
		return
	}
	r.SetBasicAuth("x-access-token", token)
	s.ghGitProxy.ServeHTTP(w, r)
}

func joinURLPath(base, add string) string {
	b := strings.TrimRight(base, "/")
	if !strings.HasPrefix(add, "/") {
		add = "/" + add
	}
	return b + add
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
