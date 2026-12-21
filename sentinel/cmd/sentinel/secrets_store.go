package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type SecretSpec struct {
	ID          string
	Filename    string
	Group       string
	Label       string
	Description string
	InputKind   string
	Validator   string
	Required    bool
	Rotatable   bool
}

type SecretMeta struct {
	ID          string `json:"id"`
	Fingerprint string `json:"fingerprint"`
	UpdatedAt   string `json:"updated_at"`
	LastStatus  string `json:"last_status"`
	Source      string `json:"source"`
	Configured  bool   `json:"configured"`
}

type persistedMeta struct {
	Fingerprint string `json:"fingerprint"`
	UpdatedAt   string `json:"updated_at"`
	LastStatus  string `json:"last_status"`
}

func DefaultSecretSpecs() []SecretSpec {
	return []SecretSpec{
		{
			ID:          "openrouter_key",
			Filename:    "openrouter_key",
			Group:       "OpenRouter",
			Label:       "OpenRouter API Key",
			Description: "Used for /v1/openrouter/* chat completions, models, and key usage.",
			InputKind:   "password",
			Validator:   "openrouter_key",
			Required:    true,
			Rotatable:   true,
		},
		{
			ID:          "github_pat",
			Filename:    "github_pat",
			Group:       "GitHub",
			Label:       "GitHub Personal Access Token",
			Description: "Used for sub-app repo creation, PR API, and smart-HTTP git pushes.",
			InputKind:   "password",
			Validator:   "github_pat",
			Required:    false,
			Rotatable:   true,
		},
		{
			ID:          "kernel_to_sentinel_token",
			Filename:    "kernel_to_sentinel_token",
			Group:       "Internal",
			Label:       "Kernel Caller Token",
			Description: "Host-managed shared token authenticating kernel requests.",
			InputKind:   "password",
			Validator:   "non_empty",
			Required:    true,
			Rotatable:   false,
		},
		{
			ID:          "admin_totp_secret",
			Filename:    "admin_totp_secret",
			Group:       "Admin Auth",
			Label:       "Secrets Rotation TOTP Secret",
			Description: "Host-managed Base32 TOTP secret guarding /admin/secrets rotations.",
			InputKind:   "password",
			Validator:   "non_empty",
			Required:    false,
			Rotatable:   false,
		},
	}
}

func LoadSecretSpecsYAML(path string) ([]SecretSpec, error) {
	specs := DefaultSecretSpecs()
	if path == "" {
		return specs, nil
	}
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return specs, nil
		}
		return nil, err
	}
	defer f.Close()

	byID := map[string]int{}
	for i, s := range specs {
		byID[s.ID] = i
	}

	var cur *SecretSpec
	flush := func() {
		if cur == nil || cur.ID == "" {
			cur = nil
			return
		}
		if cur.Filename == "" {
			cur.Filename = cur.ID
		}
		if cur.Group == "" {
			cur.Group = "Custom"
		}
		if cur.Label == "" {
			cur.Label = cur.ID
		}
		if cur.InputKind == "" {
			cur.InputKind = "password"
		}
		if cur.Validator == "" {
			cur.Validator = "non_empty"
		}
		if idx, exists := byID[cur.ID]; exists {
			specs[idx] = *cur
		} else {
			byID[cur.ID] = len(specs)
			specs = append(specs, *cur)
		}
		cur = nil
	}

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		raw := strings.TrimSpace(scanner.Text())
		if raw == "" || strings.HasPrefix(raw, "#") || raw == "secrets:" {
			continue
		}
		if strings.HasPrefix(raw, "- ") {
			flush()
			cur = &SecretSpec{Rotatable: true}
			raw = strings.TrimSpace(strings.TrimPrefix(raw, "- "))
		}
		if cur == nil {
			continue
		}
		k, v, ok := strings.Cut(raw, ":")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch k {
		case "id":
			cur.ID = v
		case "filename":
			cur.Filename = filepath.Base(v)
		case "group":
			cur.Group = v
		case "label":
			cur.Label = v
		case "description":
			cur.Description = v
		case "input_kind":
			cur.InputKind = v
		case "validator":
			cur.Validator = v
		case "required":
			if b, err := strconv.ParseBool(v); err == nil {
				cur.Required = b
			}
		case "rotatable":
			if b, err := strconv.ParseBool(v); err == nil {
				cur.Rotatable = b
			}
		}
	}
	flush()
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return specs, nil
}

func SecretFingerprint(value string) string {
	if value == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(value))
	hexStr := hex.EncodeToString(sum[:])
	return "sha256:" + hexStr[:12]
}

type SecretStore struct {
	mu           sync.RWMutex
	seedDir      string
	rwDir        string
	enforcePerms bool
	specs        []SecretSpec
	specByID     map[string]SecretSpec
	values       map[string]string
	meta         map[string]SecretMeta
	oldScrub     []string
}

func NewSecretStore(seedDir, rwDir string, enforcePerms bool, specs []SecretSpec) (*SecretStore, error) {
	if len(specs) == 0 {
		specs = DefaultSecretSpecs()
	}
	s := &SecretStore{
		seedDir:      seedDir,
		rwDir:        rwDir,
		enforcePerms: enforcePerms,
		specs:        append([]SecretSpec{}, specs...),
		specByID:     make(map[string]SecretSpec, len(specs)),
		values:       make(map[string]string, len(specs)),
		meta:         make(map[string]SecretMeta, len(specs)),
	}
	for _, spec := range specs {
		s.specByID[spec.ID] = spec
	}
	if err := s.loadAll(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *SecretStore) metaPath() string {
	if s.rwDir == "" {
		return ""
	}
	return filepath.Join(s.rwDir, ".meta.json")
}

func (s *SecretStore) loadPersistedMeta() map[string]persistedMeta {
	out := map[string]persistedMeta{}
	mp := s.metaPath()
	if mp == "" {
		return out
	}
	raw, err := os.ReadFile(mp)
	if err != nil {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func (s *SecretStore) savePersistedMetaLocked() error {
	mp := s.metaPath()
	if mp == "" {
		return nil
	}
	disk := map[string]persistedMeta{}
	for id, m := range s.meta {
		if m.Source == "rotated" {
			disk[id] = persistedMeta{
				Fingerprint: m.Fingerprint,
				UpdatedAt:   m.UpdatedAt,
				LastStatus:  m.LastStatus,
			}
		}
	}
	b, err := json.MarshalIndent(disk, "", "  ")
	if err != nil {
		return err
	}
	return atomicWriteFile(s.rwDir, ".meta.json", append(b, '\n'), 0o600)
}

func (s *SecretStore) loadAll() error {
	persisted := s.loadPersistedMeta()
	for _, spec := range s.specs {
		var val string
		var source string
		var modTime time.Time

		if s.rwDir != "" {
			if data, info, ok, err := tryReadSecretFile(s.rwDir, spec.Filename, s.enforcePerms); err != nil {
				return err
			} else if ok {
				val = strings.TrimSpace(string(data))
				source = "rotated"
				modTime = info.ModTime().UTC()
			}
		}
		if source == "" && s.seedDir != "" {
			if data, info, ok, err := tryReadSecretFile(s.seedDir, spec.Filename, s.enforcePerms); err != nil {
				return err
			} else if ok {
				val = strings.TrimSpace(string(data))
				source = "seed"
				modTime = info.ModTime().UTC()
			}
		}
		if spec.Required && val == "" {
			return fmt.Errorf("missing required secret %s", spec.ID)
		}

		s.values[spec.ID] = val
		meta := SecretMeta{
			ID:          spec.ID,
			Fingerprint: SecretFingerprint(val),
			Source:      source,
			Configured:  val != "",
			LastStatus:  "unknown",
		}
		if !modTime.IsZero() {
			meta.UpdatedAt = modTime.Format(time.RFC3339)
		}
		if pm, ok := persisted[spec.ID]; ok && source == "rotated" {
			if pm.UpdatedAt != "" {
				meta.UpdatedAt = pm.UpdatedAt
			}
			if pm.LastStatus != "" {
				meta.LastStatus = pm.LastStatus
			}
		}
		s.meta[spec.ID] = meta
	}
	return nil
}

func tryReadSecretFile(dir, name string, enforcePerms bool) ([]byte, os.FileInfo, bool, error) {
	p := filepath.Join(dir, name)
	info, err := os.Stat(p)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil, false, nil
		}
		return nil, nil, false, fmt.Errorf("stat secret %s: %w", name, err)
	}
	if info.IsDir() {
		return nil, nil, false, fmt.Errorf("secret %s is a directory", name)
	}
	if enforcePerms && info.Mode().Perm()&0o077 != 0 {
		return nil, nil, false, fmt.Errorf("secret %s has insecure permissions %04o", name, info.Mode().Perm())
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return nil, nil, false, fmt.Errorf("read secret %s: %w", name, err)
	}
	return data, info, true, nil
}

func atomicWriteFile(dir, name string, content []byte, mode os.FileMode) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+name+".tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(content); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, filepath.Join(dir, name)); err != nil {
		return err
	}
	cleanup = false
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func (s *SecretStore) Get(id string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.values[id]
}

func (s *SecretStore) Specs() []SecretSpec {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return append([]SecretSpec{}, s.specs...)
}

func (s *SecretStore) Spec(id string) (SecretSpec, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	spec, ok := s.specByID[id]
	return spec, ok
}

func (s *SecretStore) Meta(id string) SecretMeta {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.meta[id]
}

func (s *SecretStore) ScrubValues() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]string, 0, len(s.values)+len(s.oldScrub))
	for _, v := range s.values {
		if len(v) >= 6 {
			out = append(out, v)
		}
	}
	out = append(out, s.oldScrub...)
	return out
}

func (s *SecretStore) Rotate(id, newValue string) (SecretMeta, error) {
	newValue = strings.TrimSpace(newValue)
	if newValue == "" {
		return SecretMeta{}, fmt.Errorf("empty_secret")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	spec, ok := s.specByID[id]
	if !ok {
		return SecretMeta{}, fmt.Errorf("unknown_secret")
	}
	if !spec.Rotatable {
		return SecretMeta{}, fmt.Errorf("secret_not_rotatable")
	}
	if s.rwDir == "" {
		return SecretMeta{}, fmt.Errorf("rw_dir_not_configured")
	}

	if err := atomicWriteFile(s.rwDir, spec.Filename, []byte(newValue), 0o400); err != nil {
		return SecretMeta{}, err
	}

	oldVal := s.values[id]
	if len(oldVal) >= 6 && oldVal != newValue {
		s.oldScrub = append([]string{oldVal}, s.oldScrub...)
		if len(s.oldScrub) > 2 {
			s.oldScrub = s.oldScrub[:2]
		}
	}

	s.values[id] = newValue
	meta := SecretMeta{
		ID:          id,
		Fingerprint: SecretFingerprint(newValue),
		UpdatedAt:   time.Now().UTC().Format(time.RFC3339),
		LastStatus:  "ok",
		Source:      "rotated",
		Configured:  true,
	}
	s.meta[id] = meta
	_ = s.savePersistedMetaLocked()
	return meta, nil
}

type GitHubTokenSource interface {
	Token() (string, error)
}

type StaticPATSource struct {
	store *SecretStore
}

func NewStaticPATSource(store *SecretStore) *StaticPATSource {
	return &StaticPATSource{store: store}
}

func (p *StaticPATSource) Token() (string, error) {
	tok := p.store.Get("github_pat")
	if tok == "" {
		return "", fmt.Errorf("github_pat not configured")
	}
	return tok, nil
}
