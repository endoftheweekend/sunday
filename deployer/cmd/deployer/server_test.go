package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDeployerPoliciesAndImageRetention(t *testing.T) {
	var mu sync.Mutex
	images := []ImageSummary{}
	var deletedImages []string
	var createdSpecs []map[string]any
	createdSeq := 0

	fakeDocker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/build":
			tag := r.URL.Query().Get("t")
			createdSeq++
			images = append(images, ImageSummary{ID: tag, RepoTags: []string{tag}, Created: int64(createdSeq)})
			_, _ = w.Write([]byte(`{"stream":"built ok\n"}`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/containers/") && strings.HasSuffix(r.URL.Path, "/json"):
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/containers/create"):
			var spec map[string]any
			_ = json.NewDecoder(r.Body).Decode(&spec)
			createdSpecs = append(createdSpecs, spec)
			_, _ = w.Write([]byte(`{"Id":"cid123"}`))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/start"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/stop"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/containers/"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/images/json":
			_ = json.NewEncoder(w).Encode(images)
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/images/"):
			tag := strings.TrimPrefix(r.URL.Path, "/images/")
			deletedImages = append(deletedImages, tag)
			next := images[:0]
			for _, img := range images {
				if img.RepoTags[0] != tag {
					next = append(next, img)
				}
			}
			images = next
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer fakeDocker.Close()

	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer healthSrv.Close()

	wsRoot := t.TempDir()
	appDir := filepath.Join(wsRoot, "demo")
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "Dockerfile"), []byte("FROM scratch\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	d := NewDeployer(DeployerConfig{
		Token:         "deploy-secret",
		WorkspaceRoot: wsRoot,
		DataRoot:      t.TempDir(),
		HostDataRoot:  "/srv/sunday/data/apps",
		AppsNetwork:   "sunday-apps-net",
		HealthTimeout: 2 * time.Second,
		HealthURLFunc: func(string) string { return healthSrv.URL },
	}, NewDockerHTTPClient(fakeDocker.URL), nil)

	ts := httptest.NewServer(d.Handler())
	defer ts.Close()

	for _, protected := range []string{"sentinel", "nginx", "deployer", "kernel"} {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/apps/"+protected+"/stop", nil)
		req.Header.Set("X-Deployer-Token", "deploy-secret")
		resp, _ := http.DefaultClient.Do(req)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("stop %s status = %d, want 403", protected, resp.StatusCode)
		}
	}

	for _, badSHA := range []string{"0000000", "0000000000000000000000000000000000000000", "short", "zzzzzzz"} {
		body := `{"commit_sha":"` + badSHA + `","workspace_rel_path":"demo","llm_enabled":false}`
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/apps/demo/deploy", strings.NewReader(body))
		req.Header.Set("X-Deployer-Token", "deploy-secret")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("deploy bad SHA %s status = %d, want 400", badSHA, resp.StatusCode)
		}
	}

	shas := []string{"1111111", "2222222", strings.Repeat("a", 64)}
	for _, sha := range shas {
		body := `{"commit_sha":"` + sha + `","workspace_rel_path":"demo","llm_enabled":false}`
		req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/apps/demo/deploy", strings.NewReader(body))
		req.Header.Set("X-Deployer-Token", "deploy-secret")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("deploy %s status = %d, want 200", sha, resp.StatusCode)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(images) != 2 {
		t.Fatalf("retained images = %d, want 2 (%+v)", len(images), images)
	}
	if len(deletedImages) != 1 || deletedImages[0] != "sunday-app-demo:1111111" {
		t.Fatalf("deletedImages = %v, want [sunday-app-demo:1111111]", deletedImages)
	}
	spec := createdSpecs[len(createdSpecs)-1]
	if spec["User"] != "10001:10001" {
		t.Fatalf("expected non-root user, got %v", spec["User"])
	}
	hc := spec["HostConfig"].(map[string]any)
	caps := hc["CapDrop"].([]any)
	if len(caps) != 1 || caps[0] != "ALL" {
		t.Fatalf("expected CapDrop ALL, got %v", caps)
	}
}

func TestRunTestsSandboxPolicies(t *testing.T) {
	var mu sync.Mutex
	var createdSpec map[string]any
	var removedContainers []string

	fakeDocker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/containers/create"):
			_ = json.NewDecoder(r.Body).Decode(&createdSpec)
			_, _ = w.Write([]byte(`{"Id":"testcid"}`))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/start"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/wait"):
			_, _ = w.Write([]byte(`{"StatusCode":0}`))
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/logs"):
			_, _ = w.Write([]byte("ok 3 tests passed"))
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/containers/"):
			removedContainers = append(removedContainers, r.URL.Path)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer fakeDocker.Close()

	baseDir := t.TempDir()
	wsRoot := filepath.Join(baseDir, "apps")
	stagingDir := filepath.Join(baseDir, "sunday-staging")
	if err := os.MkdirAll(filepath.Join(wsRoot, "demo"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(stagingDir, 0o755); err != nil {
		t.Fatal(err)
	}

	d := NewDeployer(DeployerConfig{
		Token:         "deploy-secret",
		WorkspaceRoot: wsRoot,
		DataRoot:      t.TempDir(),
		HostDataRoot:  "/srv/sunday/data/apps",
		AppsNetwork:   "sunday-apps-net",
	}, NewDockerHTTPClient(fakeDocker.URL), nil)
	ts := httptest.NewServer(d.Handler())
	defer ts.Close()

	// Invalid suite rejected (400)
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/v1/tests/run", strings.NewReader(`{"scope":"app","app_name":"demo","suite":"rm_rf"}`))
	req.Header.Set("X-Deployer-Token", "deploy-secret")
	resp, _ := http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid suite status = %d, want 400", resp.StatusCode)
	}

	// kernel_test on app scope rejected (400)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/tests/run", strings.NewReader(`{"scope":"app","app_name":"demo","suite":"kernel_test"}`))
	req.Header.Set("X-Deployer-Token", "deploy-secret")
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("kernel_test on app status = %d, want 400", resp.StatusCode)
	}

	// Path traversal app_name rejected (403)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/tests/run", strings.NewReader(`{"scope":"app","app_name":"../secret","suite":"ts_test"}`))
	req.Header.Set("X-Deployer-Token", "deploy-secret")
	resp, _ = http.DefaultClient.Do(req)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("traversal app status = %d, want 403", resp.StatusCode)
	}

	// Valid app ts_test enforces offline non-root sandbox and cleans up container
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/v1/tests/run", strings.NewReader(`{"scope":"app","app_name":"demo","suite":"ts_test"}`))
	req.Header.Set("X-Deployer-Token", "deploy-secret")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || out["ok"] != true {
		t.Fatalf("valid ts_test status=%d out=%v", resp.StatusCode, out)
	}

	mu.Lock()
	defer mu.Unlock()
	if createdSpec["User"] != "10001:10001" {
		t.Fatalf("expected non-root 10001:10001, got %v", createdSpec["User"])
	}
	hc := createdSpec["HostConfig"].(map[string]any)
	if hc["NetworkMode"] != "none" {
		t.Fatalf("expected NetworkMode none, got %v", hc["NetworkMode"])
	}
	if hc["ReadonlyRootfs"] != true {
		t.Fatalf("expected ReadonlyRootfs true, got %v", hc["ReadonlyRootfs"])
	}
	caps := hc["CapDrop"].([]any)
	if len(caps) != 1 || caps[0] != "ALL" {
		t.Fatalf("expected CapDrop ALL, got %v", caps)
	}
	if len(removedContainers) != 1 {
		t.Fatalf("expected container cleanup, removed=%v", removedContainers)
	}
}
