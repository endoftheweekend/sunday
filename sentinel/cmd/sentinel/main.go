package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	addr := os.Getenv("SENTINEL_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	adminAddr := os.Getenv("SENTINEL_ADMIN_ADDR")
	if adminAddr == "" {
		adminAddr = ":8083"
	}
	cfgPath := os.Getenv("SENTINEL_CONFIG")
	if cfgPath == "" {
		cfgPath = "/etc/sentinel/routes.yaml"
	}
	auditPath := os.Getenv("SENTINEL_AUDIT_LOG")

	cfg, err := LoadConfig(cfgPath)
	if err != nil {
		logger.Error("load config failed", "err", err)
		os.Exit(1)
	}
	if v := os.Getenv("SENTINEL_SECRETS_CONFIG"); v != "" {
		cfg.SecretsConfigPath = v
	}
	specs, err := LoadSecretSpecsYAML(cfg.SecretsConfigPath)
	if err != nil {
		logger.Error("load secret specs failed", "err", err)
		os.Exit(1)
	}
	store, err := NewSecretStore(cfg.SecretsDir, cfg.SecretsRWDir, cfg.EnforceSecretPerms, specs)
	if err != nil {
		logger.Error("init secret store failed", "err", err)
		os.Exit(1)
	}
	audit, err := NewAuditLogger(auditPath)
	if err != nil {
		logger.Error("init audit logger failed", "err", err)
		os.Exit(1)
	}
	defer func() { _ = audit.Close() }()

	ghTokens := NewStaticPATSource(store)
	s, err := NewSentinel(cfg, store, Secrets{}, ghTokens, audit, logger)
	if err != nil {
		logger.Error("init sentinel failed", "err", err)
		os.Exit(1)
	}
	admin := NewAdminServer(cfg, store, audit, NewAdminGuard())

	srv := &http.Server{
		Addr:              addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	adminSrv := &http.Server{
		Addr:              adminAddr,
		Handler:           admin.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	go func() {
		logger.Info("sentinel started", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("caller listen failed", "err", err)
			os.Exit(1)
		}
	}()
	go func() {
		logger.Info("sentinel admin started", "addr", adminAddr)
		if err := adminSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("admin listen failed", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("caller shutdown error", "err", err)
	}
	if err := adminSrv.Shutdown(shutdownCtx); err != nil {
		logger.Error("admin shutdown error", "err", err)
	}
}
