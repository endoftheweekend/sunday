package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	appSlugRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,30}$`)
	commitSHARe  = regexp.MustCompile(`^[a-fA-F0-9]{7,64}$`)
	reservedApps = map[string]bool{
		"nginx": true, "sentinel": true, "deployer": true, "kernel": true,
		"sunday-nginx": true, "sunday-sentinel": true, "sunday-deployer": true, "sunday-kernel": true,
	}
)

type DeployerConfig struct {
	Token         string
	WorkspaceRoot string
	DataRoot      string
	HostDataRoot  string
	AppsNetwork   string
	Platform      string
	LLMBaseURL    string
	HealthTimeout time.Duration
	HealthURLFunc func(app string) string
}

type Deployer struct {
	cfg        DeployerConfig
	docker     *DockerClient
	httpClient *http.Client
	logger     *slog.Logger
}

func NewDeployer(cfg DeployerConfig, docker *DockerClient, logger *slog.Logger) *Deployer {
	if cfg.AppsNetwork == "" {
		cfg.AppsNetwork = "sunday-apps-net"
	}
	if cfg.Platform == "" {
		cfg.Platform = "linux/arm64"
	}
	if cfg.HealthTimeout <= 0 {
		cfg.HealthTimeout = 30 * time.Second
	}
	if cfg.HealthURLFunc == nil {
		cfg.HealthURLFunc = func(app string) string {
			return fmt.Sprintf("http://sunday-app-%s:8080/healthz", app)
		}
	}
	if logger == nil {
		logger = slog.New(slog.NewJSONHandler(os.Stdout, nil))
	}
	return &Deployer{
		cfg:        cfg,
		docker:     docker,
		httpClient: &http.Client{Timeout: 3 * time.Second},
		logger:     logger,
	}
}

func (d *Deployer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "deployer"})
	})
	mux.Handle("POST /v1/apps/{app}/deploy", d.auth(d.handleDeploy))
	mux.Handle("POST /v1/apps/{app}/stop", d.auth(d.handleStop))
	mux.Handle("POST /v1/apps/{app}/restart", d.auth(d.handleRestart))
	mux.Handle("GET /v1/apps/{app}/logs", d.auth(d.handleLogs))
	mux.Handle("GET /v1/stats", d.auth(d.handleStats))
	mux.Handle("POST /v1/tests/run", d.auth(d.handleRunTests))
	return mux
}

func (d *Deployer) auth(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := r.Header.Get("X-Deployer-Token")
		r.Header.Del("X-Deployer-Token")
		if len(tok) == 0 || subtle.ConstantTimeCompare([]byte(tok), []byte(d.cfg.Token)) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, r)
	})
}

func validateAppSlug(app string) bool {
	if reservedApps[strings.ToLower(app)] {
		return false
	}
	return appSlugRe.MatchString(app)
}

func (d *Deployer) ensureManaged(ctx context.Context, app string) (*ContainerInspect, error) {
	info, _, err := d.docker.InspectContainer(ctx, "sunday-app-"+app)
	if err != nil {
		return nil, err
	}
	if info == nil {
		return nil, nil
	}
	if info.Config.Labels["managed-by"] != "sunday-app" {
		return nil, fmt.Errorf("container_not_managed")
	}
	return info, nil
}

type DeployRequest struct {
	CommitSHA        string  `json:"commit_sha"`
	WorkspaceRelPath string  `json:"workspace_rel_path"`
	LLMEnabled       bool    `json:"llm_enabled"`
	LLMToken         string  `json:"llm_token"`
	ApprovalID       string  `json:"approval_id"`
	MemoryMB         int64   `json:"memory_mb"`
	CPUs             float64 `json:"cpus"`
}

func (d *Deployer) buildContainerSpec(app, imageTag, shortSHA string, req DeployRequest) map[string]any {
	memMB := req.MemoryMB
	if memMB <= 0 {
		memMB = 256
	}
	if memMB < 64 {
		memMB = 64
	}
	if memMB > 1024 {
		memMB = 1024
	}
	cpus := req.CPUs
	if cpus <= 0 {
		cpus = 0.5
	}
	if cpus < 0.1 {
		cpus = 0.1
	}
	if cpus > 2.0 {
		cpus = 2.0
	}

	env := []string{
		"PORT=8080",
		"APP_NAME=" + app,
		"BASE_PATH=/apps/" + app,
		"STORAGE_DIR=/storage",
	}
	if req.LLMEnabled && req.LLMToken != "" {
		llmURL := d.cfg.LLMBaseURL
		if llmURL == "" {
			llmURL = "http://kernel:3000/internal/llm/v1"
		}
		env = append(env, "SUNDAY_LLM_BASE_URL="+llmURL, "SUNDAY_APP_TOKEN="+req.LLMToken)
	}

	hostMount := filepath.Join(d.cfg.HostDataRoot, app) + ":/storage"
	return map[string]any{
		"Image": imageTag,
		"User":  "10001:10001",
		"Env":   env,
		"Labels": map[string]string{
			"managed-by":    "sunday-app",
			"sunday.app":    app,
			"sunday.commit": shortSHA,
		},
		"HostConfig": map[string]any{
			"Binds":       []string{hostMount},
			"CapDrop":     []string{"ALL"},
			"SecurityOpt": []string{"no-new-privileges:true"},
			"PidsLimit":   128,
			"Memory":      memMB * 1024 * 1024,
			"NanoCpus":    int64(cpus * 1e9),
			"RestartPolicy": map[string]any{
				"Name": "unless-stopped",
			},
			"LogConfig": map[string]any{
				"Type": "json-file",
				"Config": map[string]string{
					"max-size": "100m",
					"max-file": "5",
				},
			},
		},
		"NetworkingConfig": map[string]any{
			"EndpointsConfig": map[string]any{
				d.cfg.AppsNetwork: map[string]any{},
			},
		},
	}
}

func (d *Deployer) handleDeploy(w http.ResponseWriter, r *http.Request) {
	app := r.PathValue("app")
	if !validateAppSlug(app) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_or_protected_app"})
		return
	}
	var req DeployRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	if !commitSHARe.MatchString(req.CommitSHA) || strings.Trim(req.CommitSHA, "0") == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_commit_sha"})
		return
	}
	rel := req.WorkspaceRelPath
	if rel == "" {
		rel = app
	}
	cleanRel := filepath.Clean(rel)
	if strings.HasPrefix(cleanRel, "..") || filepath.IsAbs(cleanRel) || strings.Contains(cleanRel, "..") {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_workspace_path"})
		return
	}
	contextDir := filepath.Join(d.cfg.WorkspaceRoot, cleanRel)
	absRoot, _ := filepath.Abs(d.cfg.WorkspaceRoot)
	absCtx, _ := filepath.Abs(contextDir)
	if !strings.HasPrefix(absCtx, absRoot+string(filepath.Separator)) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "workspace_escape_blocked"})
		return
	}

	shortSHA := req.CommitSHA
	if len(shortSHA) > 8 {
		shortSHA = shortSHA[:8]
	}
	imageTag := fmt.Sprintf("sunday-app-%s:%s", app, shortSHA)
	containerName := "sunday-app-" + app
	ctx := r.Context()

	prev, err := d.ensureManaged(ctx, app)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	}
	var prevImage string
	if prev != nil {
		prevImage = prev.Config.Image
	}

	buildLogs, err := d.docker.BuildImage(ctx, absCtx, imageTag, d.cfg.Platform)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": err.Error(),
			"logs":  buildLogs,
		})
		return
	}

	storageDir := filepath.Join(d.cfg.DataRoot, app)
	if err := os.MkdirAll(storageDir, 0o770); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "storage_dir_failed"})
		return
	}
	if os.Geteuid() == 0 {
		if err := os.Chown(storageDir, 10001, 10001); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "storage_chown_failed: " + err.Error(),
			})
			return
		}
	}

	_ = d.docker.StopContainer(ctx, containerName, 15)
	_ = d.docker.RemoveContainer(ctx, containerName, true)

	spec := d.buildContainerSpec(app, imageTag, shortSHA, req)
	if _, err := d.docker.CreateContainer(ctx, containerName, spec); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if err := d.docker.StartContainer(ctx, containerName); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	if !d.waitHealthy(ctx, app) {
		appLogs, _ := d.docker.Logs(ctx, containerName, 100)
		rolledBack := false
		if prevImage != "" {
			_ = d.docker.StopContainer(ctx, containerName, 5)
			_ = d.docker.RemoveContainer(ctx, containerName, true)
			prevSpec := d.buildContainerSpec(app, prevImage, "rollback", req)
			if _, err := d.docker.CreateContainer(ctx, containerName, prevSpec); err == nil {
				if err := d.docker.StartContainer(ctx, containerName); err == nil {
					rolledBack = true
				}
			}
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"ok":          false,
			"error":       "healthz_failed",
			"rolled_back": rolledBack,
			"logs":        appLogs,
		})
		return
	}

	pruned, _ := d.docker.PruneAppImages(ctx, app, 2, imageTag)
	d.logger.Info("deployed app", "app", app, "image", imageTag, "approval_id", req.ApprovalID, "pruned", len(pruned))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"app":       app,
		"image":     imageTag,
		"route":     "/apps/" + app + "/",
		"pruned":    pruned,
		"build_log": buildLogs,
	})
}

func (d *Deployer) waitHealthy(ctx context.Context, app string) bool {
	deadline := time.Now().Add(d.cfg.HealthTimeout)
	healthURL := d.cfg.HealthURLFunc(app)
	for time.Now().Before(deadline) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthURL, nil)
		if err == nil {
			resp, err := d.httpClient.Do(req)
			if err == nil {
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return true
				}
			}
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(150 * time.Millisecond):
		}
	}
	return false
}

func (d *Deployer) handleRunTests(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Scope   string `json:"scope"`
		AppName string `json:"app_name"`
		Suite   string `json:"suite"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	var image string
	var testCmd string
	var buildContextDir string
	var checkNodeModulesDir string
	switch req.Suite {
	case "ts_typecheck":
		image = "node:24-alpine"
		testCmd = "npm run typecheck"
	case "ts_test":
		image = "node:24-alpine"
		testCmd = "npm run build && npm test"
	case "go_test":
		image = "golang:1.24-alpine"
		testCmd = "go vet ./... && go test ./..."
	case "kernel_test":
		if req.Scope != "staging" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "kernel_test_requires_staging_scope"})
			return
		}
		image = "node:24-alpine"
		testCmd = "npm run build && node --test dist/features/agent/agent.test.js dist/server.test.js"
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_test_suite"})
		return
	}

	var targetDir string
	switch req.Scope {
	case "app":
		if !validateAppSlug(req.AppName) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_or_protected_app"})
			return
		}
		targetDir = filepath.Join(d.cfg.WorkspaceRoot, req.AppName)
		absRoot, _ := filepath.Abs(d.cfg.WorkspaceRoot)
		absTarget, _ := filepath.Abs(targetDir)
		if !strings.HasPrefix(absTarget, absRoot+string(filepath.Separator)) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "workspace_escape_blocked"})
			return
		}
		buildContextDir = targetDir
		checkNodeModulesDir = filepath.Join(targetDir, "node_modules")
	case "staging":
		targetDir = filepath.Join(filepath.Dir(d.cfg.WorkspaceRoot), "sunday-staging")
		buildContextDir = filepath.Join(targetDir, "kernel")
		checkNodeModulesDir = filepath.Join(buildContextDir, "node_modules")
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_scope"})
		return
	}
	if _, err := os.Stat(targetDir); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "workspace_not_found"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()

	start := time.Now()
	useBuilderImage := false
	if req.Suite == "ts_typecheck" || req.Suite == "ts_test" || req.Suite == "kernel_test" {
		if _, err := os.Stat(checkNodeModulesDir); err != nil {
			if _, dfErr := os.Stat(filepath.Join(buildContextDir, "Dockerfile")); dfErr == nil {
				tmpTag := fmt.Sprintf("sunday-test-img:%d", time.Now().UnixNano())
				buildLogs, err := d.docker.BuildImageTarget(ctx, buildContextDir, tmpTag, d.cfg.Platform, "builder")
				if err != nil {
					writeJSON(w, http.StatusOK, map[string]any{
						"ok":          false,
						"exit_code":   -1,
						"duration_ms": time.Since(start).Milliseconds(),
						"output":      "builder stage failed: " + err.Error() + "\n" + buildLogs,
						"truncated":   false,
					})
					return
				}
				image = tmpTag
				useBuilderImage = true
				defer func() {
					cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 10*time.Second)
					defer cleanCancel()
					_ = d.docker.RemoveImage(cleanCtx, tmpTag)
				}()
			}
		}
	}

	var shellCmd string
	var binds []string
	if useBuilderImage {
		shellCmd = "for item in /app/*; do n=$(basename \"$item\"); [ \"$n\" = \"node_modules\" ] && ln -s \"$item\" \"/work/$n\" || cp -r \"$item\" \"/work/$n\"; done && cd /work && " + testCmd
	} else {
		subDir := ""
		if req.Suite == "kernel_test" {
			subDir = "/kernel"
		}
		shellCmd = "cp -r /src/. /work && cd /work" + subDir + " && " + testCmd
		binds = []string{targetDir + ":/src:ro"}
	}

	containerName := fmt.Sprintf("sunday-test-%d", time.Now().UnixNano())
	hostCfg := map[string]any{
		"NetworkMode":    "none",
		"CapDrop":        []string{"ALL"},
		"SecurityOpt":    []string{"no-new-privileges:true"},
		"Memory":         int64(1024) * 1024 * 1024,
		"NanoCpus":       int64(1_000_000_000),
		"PidsLimit":      int64(128),
		"Tmpfs":          map[string]string{"/tmp": "rw,exec,size=512m", "/work": "rw,exec,size=256m"},
		"ReadonlyRootfs": true,
	}
	if len(binds) > 0 {
		hostCfg["Binds"] = binds
	}
	spec := map[string]any{
		"Image": image,
		"User":  "10001:10001",
		"Cmd":   []string{"sh", "-c", shellCmd},
		"Labels": map[string]string{
			"managed-by": "sunday-test",
		},
		"Env": []string{
			"HOME=/tmp",
			"GOCACHE=/tmp/gocache",
			"NPM_CONFIG_CACHE=/tmp/npmcache",
			"CI=true",
		},
		"HostConfig": hostCfg,
	}

	defer func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cleanCancel()
		_ = d.docker.RemoveContainer(cleanCtx, containerName, true)
	}()

	if _, err := d.docker.CreateContainer(ctx, containerName, spec); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if err := d.docker.StartContainer(ctx, containerName); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	exitCode, waitErr := d.docker.WaitContainer(ctx, containerName)
	timedOut := ctx.Err() == context.DeadlineExceeded
	if timedOut {
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer stopCancel()
		_ = d.docker.StopContainer(stopCtx, containerName, 1)
	}
	logCtx, logCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer logCancel()
	out, _ := d.docker.Logs(logCtx, containerName, 2000)
	const maxOut = 16000
	truncated := false
	if len(out) > maxOut {
		out = out[len(out)-maxOut:]
		truncated = true
	}
	durationMs := time.Since(start).Milliseconds()
	if timedOut {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          false,
			"timed_out":   true,
			"exit_code":   -1,
			"duration_ms": durationMs,
			"output":      out,
			"truncated":   truncated,
		})
		return
	}
	if waitErr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":          false,
			"error":       waitErr.Error(),
			"duration_ms": durationMs,
			"output":      out,
			"truncated":   truncated,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          exitCode == 0,
		"exit_code":   exitCode,
		"duration_ms": durationMs,
		"output":      out,
		"truncated":   truncated,
	})
}

func (d *Deployer) handleStop(w http.ResponseWriter, r *http.Request) {
	app := r.PathValue("app")
	if !validateAppSlug(app) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_or_protected_app"})
		return
	}
	info, err := d.ensureManaged(r.Context(), app)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	}
	if info == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "app_not_found"})
		return
	}
	if err := d.docker.StopContainer(r.Context(), "sunday-app-"+app, 15); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "app": app, "status": "stopped"})
}

func (d *Deployer) handleRestart(w http.ResponseWriter, r *http.Request) {
	app := r.PathValue("app")
	if !validateAppSlug(app) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_or_protected_app"})
		return
	}
	info, err := d.ensureManaged(r.Context(), app)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	}
	if info == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "app_not_found"})
		return
	}
	if err := d.docker.RestartContainer(r.Context(), "sunday-app-"+app, 15); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "app": app, "status": "running"})
}

func (d *Deployer) handleLogs(w http.ResponseWriter, r *http.Request) {
	app := r.PathValue("app")
	if !validateAppSlug(app) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "invalid_or_protected_app"})
		return
	}
	info, err := d.ensureManaged(r.Context(), app)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	}
	if info == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "app_not_found"})
		return
	}
	tail := 200
	if q := r.URL.Query().Get("tail"); q != "" {
		if n, err := strconv.Atoi(q); err == nil && n > 0 && n <= 1000 {
			tail = n
		}
	}
	logs, err := d.docker.Logs(r.Context(), "sunday-app-"+app, tail)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "app": app, "logs": logs})
}

func (d *Deployer) handleStats(w http.ResponseWriter, r *http.Request) {
	containers, err := d.docker.ListManagedContainers(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	out := make([]ContainerStats, 0, len(containers))
	for _, c := range containers {
		name := ""
		if len(c.Names) > 0 {
			name = strings.TrimPrefix(c.Names[0], "/")
		}
		app := c.Labels["sunday.app"]
		if app == "" {
			app = strings.TrimPrefix(name, "sunday-app-")
		}
		stat := ContainerStats{
			App:       app,
			Container: name,
			State:     c.State,
			Status:    c.Status,
		}
		if c.State == "running" {
			if live, err := d.docker.GetContainerStats(r.Context(), name); err == nil {
				stat.CPUPercent = live.CPUPercent
				stat.MemoryMB = live.MemoryMB
				stat.MemLimitMB = live.MemLimitMB
				stat.PIDs = live.PIDs
			}
		}
		out = append(out, stat)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "containers": out})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
