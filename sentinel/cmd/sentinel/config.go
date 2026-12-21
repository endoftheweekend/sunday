package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Config struct {
	OpenRouterBaseURL  string
	OpenRouterRPM      int
	GitHubAPIBaseURL   string
	GitHubGitBaseURL   string
	GitHubOrg          string
	ControlRepoOwner   string
	ControlRepoName    string
	SecretsDir         string
	SecretsRWDir       string
	SecretsConfigPath  string
	EnforceSecretPerms bool
}

type Secrets struct {
	OpenRouterKey string
	GitHubPAT     string
	CallerToken   string
}

func DefaultConfig() Config {
	return Config{
		OpenRouterBaseURL:  "https://openrouter.ai/api/v1",
		OpenRouterRPM:      60,
		GitHubAPIBaseURL:   "https://api.github.com",
		GitHubGitBaseURL:   "https://github.com",
		SecretsDir:         "/run/secrets",
		SecretsRWDir:       "/run/secrets-rw",
		SecretsConfigPath:  "/etc/sentinel/secrets.yaml",
		EnforceSecretPerms: true,
	}
}

func LoadConfig(path string) (Config, error) {
	cfg := DefaultConfig()
	f, err := os.Open(path)
	if err != nil {
		return cfg, fmt.Errorf("open config: %w", err)
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	lineNo := 0
	for scanner.Scan() {
		lineNo++
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, val, ok := strings.Cut(line, ":")
		if !ok {
			return cfg, fmt.Errorf("config line %d: expected key: value", lineNo)
		}
		key = strings.TrimSpace(key)
		val = strings.Trim(strings.TrimSpace(val), `"'`)
		switch key {
		case "openrouter_base_url":
			cfg.OpenRouterBaseURL = strings.TrimRight(val, "/")
		case "openrouter_rpm":
			n, err := strconv.Atoi(val)
			if err != nil || n <= 0 {
				return cfg, fmt.Errorf("config line %d: invalid openrouter_rpm", lineNo)
			}
			cfg.OpenRouterRPM = n
		case "github_api_base_url":
			cfg.GitHubAPIBaseURL = strings.TrimRight(val, "/")
		case "github_git_base_url":
			cfg.GitHubGitBaseURL = strings.TrimRight(val, "/")
		case "github_org":
			cfg.GitHubOrg = val
		case "control_repo_owner":
			cfg.ControlRepoOwner = val
		case "control_repo_name":
			cfg.ControlRepoName = val
		case "secrets_dir":
			cfg.SecretsDir = val
		case "secrets_rw_dir":
			cfg.SecretsRWDir = val
		case "secrets_config_path":
			cfg.SecretsConfigPath = val
		case "enforce_secret_perms":
			b, err := strconv.ParseBool(val)
			if err != nil {
				return cfg, fmt.Errorf("config line %d: invalid enforce_secret_perms", lineNo)
			}
			cfg.EnforceSecretPerms = b
		default:
			return cfg, fmt.Errorf("config line %d: unknown key %q", lineNo, key)
		}
	}
	if err := scanner.Err(); err != nil {
		return cfg, fmt.Errorf("read config: %w", err)
	}
	return cfg, nil
}

func readSecretFile(dir, name string, enforcePerms bool) ([]byte, error) {
	p := filepath.Join(dir, name)
	info, err := os.Stat(p)
	if err != nil {
		return nil, fmt.Errorf("missing secret %s: %w", name, err)
	}
	if info.IsDir() {
		return nil, fmt.Errorf("secret %s is a directory", name)
	}
	if enforcePerms && info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("secret %s has insecure permissions %04o", name, info.Mode().Perm())
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return nil, fmt.Errorf("read secret %s: %w", name, err)
	}
	return data, nil
}
