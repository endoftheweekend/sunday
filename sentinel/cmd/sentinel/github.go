package main

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

type GitHubTokenSource interface {
	Token() (string, error)
}

type GitHubAppTokenMinter struct {
	appID          string
	installationID string
	privateKey     *rsa.PrivateKey
	apiBaseURL     string
	httpClient     *http.Client
	now            func() time.Time

	mu      sync.Mutex
	token   string
	expires time.Time
}

func NewGitHubAppTokenMinter(appID, installationID string, keyPEM []byte, apiBaseURL string, client *http.Client) (*GitHubAppTokenMinter, error) {
	block, _ := pem.Decode(keyPEM)
	if block == nil {
		return nil, fmt.Errorf("invalid github app private key pem")
	}
	var rsaKey *rsa.PrivateKey
	if k, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		rsaKey = k
	} else if pkcs8, err2 := x509.ParsePKCS8PrivateKey(block.Bytes); err2 == nil {
		var ok bool
		rsaKey, ok = pkcs8.(*rsa.PrivateKey)
		if !ok {
			return nil, fmt.Errorf("github app private key must be RSA")
		}
	} else {
		return nil, fmt.Errorf("parse github app private key: %w", err)
	}
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	return &GitHubAppTokenMinter{
		appID:          appID,
		installationID: installationID,
		privateKey:     rsaKey,
		apiBaseURL:     apiBaseURL,
		httpClient:     client,
		now:            time.Now,
	}, nil
}

func (m *GitHubAppTokenMinter) signJWT(now time.Time) (string, error) {
	header, _ := json.Marshal(map[string]string{"alg": "RS256", "typ": "JWT"})
	claims, _ := json.Marshal(map[string]any{
		"iat": now.Add(-60 * time.Second).Unix(),
		"exp": now.Add(9 * time.Minute).Unix(),
		"iss": m.appID,
	})
	enc := base64.RawURLEncoding
	unsigned := enc.EncodeToString(header) + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(unsigned))
	sig, err := rsa.SignPKCS1v15(rand.Reader, m.privateKey, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return unsigned + "." + enc.EncodeToString(sig), nil
}

func (m *GitHubAppTokenMinter) Token() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := m.now()
	if m.token != "" && now.Add(5*time.Minute).Before(m.expires) {
		return m.token, nil
	}
	jwtStr, err := m.signJWT(now)
	if err != nil {
		return "", fmt.Errorf("sign github jwt: %w", err)
	}
	url := fmt.Sprintf("%s/app/installations/%s/access_tokens", m.apiBaseURL, m.installationID)
	req, err := http.NewRequest(http.MethodPost, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+jwtStr)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("mint installation token: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("github token mint failed with status %d", resp.StatusCode)
	}
	var out struct {
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return "", err
	}
	if out.Token == "" {
		return "", fmt.Errorf("github returned empty installation token")
	}
	if out.ExpiresAt.IsZero() {
		out.ExpiresAt = now.Add(time.Hour)
	}
	m.token = out.Token
	m.expires = out.ExpiresAt
	return m.token, nil
}
