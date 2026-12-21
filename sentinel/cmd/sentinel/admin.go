package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type AdminServer struct {
	cfg        Config
	store      *SecretStore
	audit      *AuditLogger
	guard      *AdminGuard
	csrfSecret []byte
	allowNet   *net.IPNet
	httpClient *http.Client
}

func NewAdminServer(cfg Config, store *SecretStore, audit *AuditLogger, guard *AdminGuard) *AdminServer {
	csrfKey := make([]byte, 32)
	_, _ = rand.Read(csrfKey)
	if guard == nil {
		guard = NewAdminGuard()
	}
	return &AdminServer{
		cfg:        cfg,
		store:      store,
		audit:      audit,
		guard:      guard,
		csrfSecret: csrfKey,
		httpClient: &http.Client{Timeout: 10 * time.Second},
	}
}

func (a *AdminServer) SetAllowCIDR(cidr string) error {
	if cidr == "" {
		return nil
	}
	_, ipNet, err := net.ParseCIDR(cidr)
	if err != nil {
		return err
	}
	a.allowNet = ipNet
	return nil
}

func (a *AdminServer) cidrGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.allowNet != nil {
			host, _, err := net.SplitHostPort(r.RemoteAddr)
			ip := net.ParseIP(host)
			if err != nil || ip == nil || !a.allowNet.Contains(ip) {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *AdminServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /admin/secrets", a.handleGetPage)
	mux.HandleFunc("GET /admin/secrets/", a.handleGetPage)
	mux.HandleFunc("POST /admin/secrets/{id}", a.handleRotate)
	return a.cidrGuard(mux)
}

func (a *AdminServer) signCSRF(user string, now time.Time) string {
	window := strconv.FormatInt(now.Unix()/900, 10)
	msg := user + ":" + window
	mac := hmac.New(sha256.New, a.csrfSecret)
	mac.Write([]byte(msg))
	return window + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *AdminServer) verifyCSRF(user, token string, now time.Time) bool {
	winStr, sigB64, ok := strings.Cut(token, ".")
	if !ok || winStr == "" || sigB64 == "" {
		return false
	}
	win, err := strconv.ParseInt(winStr, 10, 64)
	if err != nil {
		return false
	}
	cur := now.Unix() / 900
	if win != cur && win != cur-1 {
		return false
	}
	mac := hmac.New(sha256.New, a.csrfSecret)
	mac.Write([]byte(user + ":" + winStr))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return subtle.ConstantTimeCompare([]byte(sigB64), []byte(expected)) == 1
}

func sameOriginAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func (a *AdminServer) buildGroups() []adminSecretGroup {
	order := []string{}
	byGroup := map[string][]adminSecretItem{}
	for _, spec := range a.store.Specs() {
		if _, exists := byGroup[spec.Group]; !exists {
			order = append(order, spec.Group)
		}
		byGroup[spec.Group] = append(byGroup[spec.Group], adminSecretItem{
			Spec: spec,
			Meta: a.store.Meta(spec.ID),
		})
	}
	out := make([]adminSecretGroup, 0, len(order))
	for _, name := range order {
		out = append(out, adminSecretGroup{Name: name, Items: byGroup[name]})
	}
	return out
}

func (a *AdminServer) render(w http.ResponseWriter, r *http.Request, status int, notice string, isErr bool) {
	setAdminSecurityHeaders(w)
	user := r.Header.Get("X-Auth-User")
	if user == "" {
		user = "owner"
	}
	allowed, retry := a.guard.CheckAllowed()
	lockMsg := ""
	if !allowed {
		lockMsg = fmt.Sprintf("Too many failed attempts. Retry in %s.", retry.Round(time.Second))
	}
	data := adminPageData{
		CSRFToken:   a.signCSRF(user, a.guard.now()),
		User:        user,
		Notice:      notice,
		NoticeError: isErr,
		Locked:      !allowed,
		LockMessage: lockMsg,
		TOTPReady:   a.store.Get("admin_totp_secret") != "",
		Groups:      a.buildGroups(),
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_ = adminPageTmpl.Execute(w, data)
}

func (a *AdminServer) handleGetPage(w http.ResponseWriter, r *http.Request) {
	a.render(w, r, http.StatusOK, "", false)
}

func (a *AdminServer) recordUnauthorized(w http.ResponseWriter, r *http.Request, secretID, reason string) {
	locked, lockUntil, fails := a.guard.RecordFailure()
	a.audit.Log(map[string]any{
		"event":     "secret_rotation_failed",
		"secret_id": secretID,
		"status":    reason,
	})
	if locked {
		a.audit.Log(map[string]any{
			"event":           "secret_admin_lockout",
			"secret_id":       secretID,
			"status":          "locked",
			"failed_attempts": fails,
			"lock_until":      lockUntil.UTC().Format(time.RFC3339),
		})
	}
	a.render(w, r, http.StatusForbidden, "Rotation denied: invalid verification code or request.", true)
}

func (a *AdminServer) handleRotate(w http.ResponseWriter, r *http.Request) {
	setAdminSecurityHeaders(w)
	secretID := r.PathValue("id")
	spec, ok := a.store.Spec(secretID)
	if !ok {
		a.render(w, r, http.StatusNotFound, "Unknown secret.", true)
		return
	}
	if !spec.Rotatable {
		a.render(w, r, http.StatusForbidden, "This secret is host-managed only.", true)
		return
	}

	if allowed, retry := a.guard.CheckAllowed(); !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
		a.render(w, r, http.StatusTooManyRequests, fmt.Sprintf("Rate limited. Retry in %s.", retry.Round(time.Second)), true)
		return
	}

	if !sameOriginAllowed(r) {
		a.audit.Log(map[string]any{
			"event":     "secret_rotation_failed",
			"secret_id": secretID,
			"status":    "bad_origin",
			"host":      r.Host,
			"origin":    r.Header.Get("Origin"),
		})
		locked, lockUntil, fails := a.guard.RecordFailure()
		if locked {
			a.audit.Log(map[string]any{
				"event":           "secret_admin_lockout",
				"secret_id":       secretID,
				"status":          "locked",
				"failed_attempts": fails,
				"lock_until":      lockUntil.UTC().Format(time.RFC3339),
			})
		}
		a.render(w, r, http.StatusForbidden, "Rotation denied: invalid verification code or request.", true)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	if err := r.ParseForm(); err != nil {
		a.render(w, r, http.StatusBadRequest, "Invalid form submission.", true)
		return
	}

	user := r.Header.Get("X-Auth-User")
	if user == "" {
		user = "owner"
	}
	if !a.verifyCSRF(user, r.PostForm.Get("csrf"), a.guard.now()) {
		a.recordUnauthorized(w, r, secretID, "bad_csrf")
		return
	}

	totpSecret := a.store.Get("admin_totp_secret")
	if totpSecret == "" {
		a.render(w, r, http.StatusServiceUnavailable, "Rotation TOTP secret is not configured.", true)
		return
	}
	if !a.guard.VerifyTOTPNoReplay(totpSecret, r.PostForm.Get("totp")) {
		a.recordUnauthorized(w, r, secretID, "invalid_or_replayed_totp")
		return
	}

	candidate := strings.TrimSpace(r.PostForm.Get("value"))
	if err := a.validateCandidate(r.Context(), spec, candidate); err != nil {
		a.audit.Log(map[string]any{
			"event":     "secret_rotation_failed",
			"secret_id": secretID,
			"status":    "validation_failed",
		})
		a.render(w, r, http.StatusBadRequest, "Validation failed: "+err.Error(), true)
		return
	}

	meta, err := a.store.Rotate(secretID, candidate)
	if err != nil {
		a.render(w, r, http.StatusInternalServerError, "Failed to persist secret.", true)
		return
	}

	a.guard.RecordSuccess()
	a.audit.Log(map[string]any{
		"event":       "secret_rotated",
		"secret_id":   secretID,
		"fingerprint": meta.Fingerprint,
		"status":      "ok",
	})
	a.render(w, r, http.StatusOK, fmt.Sprintf("Rotated %s (%s).", spec.Label, meta.Fingerprint), false)
}

func (a *AdminServer) validateCandidate(ctx context.Context, spec SecretSpec, val string) error {
	if val == "" {
		return fmt.Errorf("value must not be empty")
	}
	switch spec.Validator {
	case "digits":
		for _, ch := range val {
			if ch < '0' || ch > '9' {
				return fmt.Errorf("must contain digits only")
			}
		}
		return nil
	case "openrouter_key":
		if !strings.HasPrefix(val, "sk-or-") || len(val) < 16 {
			return fmt.Errorf("invalid OpenRouter key format")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.cfg.OpenRouterBaseURL+"/key", nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+val)
		resp, err := a.httpClient.Do(req)
		if err != nil {
			return fmt.Errorf("OpenRouter probe failed")
		}
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return fmt.Errorf("OpenRouter rejected key (HTTP %d)", resp.StatusCode)
		}
		return nil
	case "github_pat":
		if !(strings.HasPrefix(val, "ghp_") || strings.HasPrefix(val, "github_pat_")) || len(val) < 20 {
			return fmt.Errorf("invalid GitHub PAT format")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.cfg.GitHubAPIBaseURL+"/user", nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+val)
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
		resp, err := a.httpClient.Do(req)
		if err != nil {
			return fmt.Errorf("GitHub probe failed")
		}
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return fmt.Errorf("GitHub rejected PAT (HTTP %d)", resp.StatusCode)
		}
		return nil
	default:
		return nil
	}
}
