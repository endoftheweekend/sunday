package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func getenv(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	addr := getenv("DEPLOYER_ADDR", ":8082")
	socketPath := getenv("DEPLOYER_DOCKER_SOCKET", "/var/run/docker.sock")
	tokenFile := getenv("DEPLOYER_TOKEN_FILE", "/run/secrets/kernel_to_deployer_token")

	tokenBytes, err := os.ReadFile(tokenFile)
	if err != nil {
		logger.Error("read deployer token failed", "err", err)
		os.Exit(1)
	}
	token := strings.TrimSpace(string(tokenBytes))
	if token == "" {
		logger.Error("deployer token is empty")
		os.Exit(1)
	}

	cfg := DeployerConfig{
		Token:         token,
		WorkspaceRoot: getenv("DEPLOYER_WORKSPACE_ROOT", "/srv/sunday/workspace/apps"),
		DataRoot:      getenv("DEPLOYER_DATA_ROOT", "/srv/sunday/data/apps"),
		HostDataRoot:  getenv("DEPLOYER_HOST_DATA_ROOT", "/srv/sunday/data/apps"),
		AppsNetwork:   getenv("DEPLOYER_APPS_NETWORK", "sunday-apps-net"),
		Platform:      getenv("DEPLOYER_PLATFORM", "linux/arm64"),
		LLMBaseURL:    getenv("DEPLOYER_LLM_BASE_URL", "http://kernel:3000/internal/llm/v1"),
	}

	d := NewDeployer(cfg, NewDockerUnixClient(socketPath), logger)
	srv := &http.Server{
		Addr:              addr,
		Handler:           d.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	go func() {
		logger.Info("deployer started", "addr", addr)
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
