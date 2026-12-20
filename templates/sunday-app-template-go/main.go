package main

import (
	"context"
	"encoding/json"
	"errors"
	"html/template"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type Config struct {
	Addr       string
	BasePath   string
	StorageDir string
	AppName    string
}

func NormalizeBasePath(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" || trimmed == "/" {
		return ""
	}
	if !strings.HasPrefix(trimmed, "/") {
		return "/" + trimmed
	}
	return trimmed
}

// URL prefixes an app-relative path with BASE_PATH for strip-prefix Nginx routing.
func URL(basePath, target string) string {
	base := NormalizeBasePath(basePath)
	clean := target
	if !strings.HasPrefix(clean, "/") {
		clean = "/" + clean
	}
	return base + clean
}

var indexTmpl = template.Must(template.New("index").Parse(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{.AppName}}</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
    a { color: #2563eb; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 1.25rem; }
  </style>
</head>
<body>
  <main class="card">
    <h1>{{.AppName}}</h1>
    <p>Running under base path <code>{{.DisplayBase}}</code>.</p>
    <p>Storage entries: <strong>{{.StorageCount}}</strong></p>
    <p>
      <a href="{{.StatusURL}}">Status JSON</a>
      &middot;
      <a href="{{.HealthURL}}">Healthz</a>
    </p>
  </main>
  <script>
    const BASE_PATH = {{.BasePathJSON}};
    const appUrl = (p) => BASE_PATH + (p.startsWith("/") ? p : "/" + p);
    fetch(appUrl("/api/status")).catch(() => {});
  </script>
</body>
</html>`))

func countStorageEntries(dir string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	return len(entries)
}

func NewMux(cfg Config) *http.ServeMux {
	mux := http.NewServeMux()
	base := NormalizeBasePath(cfg.BasePath)

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "app": cfg.AppName})
	})

	mux.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":            true,
			"app":           cfg.AppName,
			"base_path":     base,
			"storage_items": countStorageEntries(cfg.StorageDir),
			"home_url":      URL(base, "/"),
		})
	})

	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		displayBase := base
		if displayBase == "" {
			displayBase = "/"
		}
		bpJSON, _ := json.Marshal(base)
		data := struct {
			AppName      string
			DisplayBase  string
			StorageCount int
			StatusURL    string
			HealthURL    string
			BasePathJSON template.JS
		}{
			AppName:      cfg.AppName,
			DisplayBase:  displayBase,
			StorageCount: countStorageEntries(cfg.StorageDir),
			StatusURL:    URL(base, "/api/status"),
			HealthURL:    URL(base, "/healthz"),
			BasePathJSON: template.JS(bpJSON),
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_ = indexTmpl.Execute(w, data)
	})

	return mux
}

func loadConfig() Config {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	storageDir := os.Getenv("STORAGE_DIR")
	if storageDir == "" {
		storageDir = "/storage"
	}
	appName := os.Getenv("APP_NAME")
	if appName == "" {
		appName = "sunday-app-template-go"
	}
	return Config{
		Addr:       ":" + port,
		BasePath:   NormalizeBasePath(os.Getenv("BASE_PATH")),
		StorageDir: filepath.Clean(storageDir),
		AppName:    appName,
	}
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cfg := loadConfig()

	if err := os.MkdirAll(cfg.StorageDir, 0o750); err != nil {
		logger.Warn("storage dir init failed", "dir", cfg.StorageDir, "err", err)
	}

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           NewMux(cfg),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	go func() {
		logger.Info("started", "app", cfg.AppName, "addr", cfg.Addr, "base_path", cfg.BasePath)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("listen failed", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown error", "err", err)
		os.Exit(1)
	}
	logger.Info("stopped cleanly")
}
