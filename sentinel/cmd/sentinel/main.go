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
	secrets, err := LoadSecrets(cfg)
	if err != nil {
		logger.Error("load secrets failed", "err", err)
		os.Exit(1)
	}
	minter, err := NewGitHubAppTokenMinter(
		secrets.GitHubAppID,
		secrets.GitHubInstallationID,
		secrets.GitHubAppPrivateKeyPEM,
		cfg.GitHubAPIBaseURL,
		nil,
	)
	if err != nil {
		logger.Error("init github app minter failed", "err", err)
		os.Exit(1)
	}
	audit, err := NewAuditLogger(auditPath)
	if err != nil {
		logger.Error("init audit logger failed", "err", err)
		os.Exit(1)
	}
	defer func() { _ = audit.Close() }()

	s, err := NewSentinel(cfg, secrets, minter, audit, logger)
	if err != nil {
		logger.Error("init sentinel failed", "err", err)
		os.Exit(1)
	}

	srv := &http.Server{
		Addr:              addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	go func() {
		logger.Info("sentinel started", "addr", addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("listen failed", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("shutdown error", "err", err)
		os.Exit(1)
	}
}
