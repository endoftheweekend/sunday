package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const dockerAPIVersion = "v1.43"

type DockerClient struct {
	baseURL string
	client  *http.Client
}

func NewDockerUnixClient(socketPath string) *DockerClient {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialer.DialContext(ctx, "unix", socketPath)
		},
	}
	return &DockerClient{
		baseURL: "http://docker/" + dockerAPIVersion,
		client:  &http.Client{Transport: tr, Timeout: 5 * time.Minute},
	}
}

func NewDockerHTTPClient(baseURL string) *DockerClient {
	return &DockerClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		client:  &http.Client{Timeout: 5 * time.Minute},
	}
}

func (d *DockerClient) doJSON(ctx context.Context, method, path string, body any, out any) (int, []byte, error) {
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, d.baseURL+path, r)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	if out != nil && resp.StatusCode >= 200 && resp.StatusCode < 300 && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			return resp.StatusCode, data, err
		}
	}
	return resp.StatusCode, data, nil
}

func CreateTarContext(rootDir string) (*bytes.Buffer, error) {
	absRoot, err := filepath.Abs(rootDir)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	defer tw.Close()

	skipDirs := map[string]bool{".git": true, "node_modules": true, "storage": true}
	err = filepath.WalkDir(absRoot, func(p string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == absRoot {
			return nil
		}
		rel, err := filepath.Rel(absRoot, p)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if skipDirs[entry.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			target, err := filepath.EvalSymlinks(p)
			if err != nil {
				return fmt.Errorf("bad symlink %s: %w", rel, err)
			}
			if !strings.HasPrefix(target, absRoot+string(filepath.Separator)) {
				return fmt.Errorf("symlink escapes build context: %s", rel)
			}
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		hdr, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		hdr.Name = filepath.ToSlash(rel)
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(tw, f)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	return &buf, nil
}

func (d *DockerClient) BuildImage(ctx context.Context, contextDir, tag, platform string) (string, error) {
	return d.BuildImageTarget(ctx, contextDir, tag, platform, "")
}

func (d *DockerClient) BuildImageTarget(ctx context.Context, contextDir, tag, platform, target string) (string, error) {
	tarBuf, err := CreateTarContext(contextDir)
	if err != nil {
		return "", err
	}
	q := url.Values{}
	q.Set("t", tag)
	q.Set("rm", "true")
	q.Set("forcerm", "true")
	if platform != "" {
		q.Set("platform", platform)
	}
	if target != "" {
		q.Set("target", target)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.baseURL+"/build?"+q.Encode(), tarBuf)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-tar")
	resp, err := d.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	var logLines []string
	var buildErr string
	dec := json.NewDecoder(bytes.NewReader(raw))
	for dec.More() {
		var msg struct {
			Stream string `json:"stream"`
			Error  string `json:"error"`
		}
		if err := dec.Decode(&msg); err != nil {
			break
		}
		if msg.Stream != "" {
			logLines = append(logLines, strings.TrimRight(msg.Stream, "\n"))
		}
		if msg.Error != "" {
			buildErr = msg.Error
		}
	}
	if resp.StatusCode >= 300 || buildErr != "" {
		if buildErr == "" {
			buildErr = fmt.Sprintf("docker build failed (%d)", resp.StatusCode)
		}
		return strings.Join(logLines, "\n"), fmt.Errorf("%s", buildErr)
	}
	return strings.Join(logLines, "\n"), nil
}

type ContainerInspect struct {
	ID    string `json:"Id"`
	Name  string `json:"Name"`
	Image string `json:"Image"`
	State struct {
		Status  string `json:"Status"`
		Running bool   `json:"Running"`
	} `json:"State"`
	Config struct {
		Image  string            `json:"Image"`
		Labels map[string]string `json:"Labels"`
	} `json:"Config"`
}

func (d *DockerClient) InspectContainer(ctx context.Context, name string) (*ContainerInspect, int, error) {
	var out ContainerInspect
	code, _, err := d.doJSON(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/json", nil, &out)
	if err != nil {
		return nil, code, err
	}
	if code == http.StatusNotFound {
		return nil, code, nil
	}
	if code >= 300 {
		return nil, code, fmt.Errorf("inspect failed (%d)", code)
	}
	return &out, code, nil
}

func (d *DockerClient) StopContainer(ctx context.Context, name string, timeoutSec int) error {
	q := fmt.Sprintf("?t=%d", timeoutSec)
	code, body, err := d.doJSON(ctx, http.MethodPost, "/containers/"+url.PathEscape(name)+"/stop"+q, nil, nil)
	if err != nil {
		return err
	}
	if code == http.StatusNotFound || code == http.StatusNotModified || (code >= 200 && code < 300) {
		return nil
	}
	return fmt.Errorf("stop failed (%d): %s", code, string(body))
}

func (d *DockerClient) RestartContainer(ctx context.Context, name string, timeoutSec int) error {
	q := fmt.Sprintf("?t=%d", timeoutSec)
	code, body, err := d.doJSON(ctx, http.MethodPost, "/containers/"+url.PathEscape(name)+"/restart"+q, nil, nil)
	if err != nil {
		return err
	}
	if code >= 200 && code < 300 {
		return nil
	}
	return fmt.Errorf("restart failed (%d): %s", code, string(body))
}

func (d *DockerClient) RemoveContainer(ctx context.Context, name string, force bool) error {
	q := fmt.Sprintf("?force=%t", force)
	code, body, err := d.doJSON(ctx, http.MethodDelete, "/containers/"+url.PathEscape(name)+q, nil, nil)
	if err != nil {
		return err
	}
	if code == http.StatusNotFound || (code >= 200 && code < 300) {
		return nil
	}
	return fmt.Errorf("remove failed (%d): %s", code, string(body))
}

func (d *DockerClient) RemoveImage(ctx context.Context, tag string) error {
	code, body, err := d.doJSON(ctx, http.MethodDelete, "/images/"+url.PathEscape(tag)+"?force=true", nil, nil)
	if err != nil {
		return err
	}
	if code == http.StatusNotFound || (code >= 200 && code < 300) {
		return nil
	}
	return fmt.Errorf("remove image failed (%d): %s", code, string(body))
}

func (d *DockerClient) CreateContainer(ctx context.Context, name string, spec map[string]any) (string, error) {
	var out struct {
		ID string `json:"Id"`
	}
	code, body, err := d.doJSON(ctx, http.MethodPost, "/containers/create?name="+url.QueryEscape(name), spec, &out)
	if err != nil {
		return "", err
	}
	if code >= 300 {
		return "", fmt.Errorf("create container failed (%d): %s", code, string(body))
	}
	return out.ID, nil
}

func (d *DockerClient) StartContainer(ctx context.Context, name string) error {
	code, body, err := d.doJSON(ctx, http.MethodPost, "/containers/"+url.PathEscape(name)+"/start", nil, nil)
	if err != nil {
		return err
	}
	if code == http.StatusNotModified || (code >= 200 && code < 300) {
		return nil
	}
	return fmt.Errorf("start container failed (%d): %s", code, string(body))
}

func (d *DockerClient) Logs(ctx context.Context, name string, tail int) (string, error) {
	q := fmt.Sprintf("?stdout=1&stderr=1&tail=%d", tail)
	code, body, err := d.doJSON(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/logs"+q, nil, nil)
	if err != nil {
		return "", err
	}
	if code >= 300 {
		return "", fmt.Errorf("logs failed (%d)", code)
	}
	return stripDockerLogFrames(body), nil
}

func (d *DockerClient) WaitContainer(ctx context.Context, name string) (int, error) {
	var out struct {
		StatusCode int `json:"StatusCode"`
	}
	code, body, err := d.doJSON(ctx, http.MethodPost, "/containers/"+url.PathEscape(name)+"/wait", nil, &out)
	if err != nil {
		return -1, err
	}
	if code >= 300 {
		return -1, fmt.Errorf("wait failed (%d): %s", code, string(body))
	}
	return out.StatusCode, nil
}

func stripDockerLogFrames(raw []byte) string {
	if len(raw) < 8 {
		return string(raw)
	}
	var out bytes.Buffer
	pos := 0
	for pos+8 <= len(raw) {
		stream := raw[pos]
		if (stream != 1 && stream != 2) || raw[pos+1] != 0 || raw[pos+2] != 0 || raw[pos+3] != 0 {
			return string(raw)
		}
		size := int(raw[pos+4])<<24 | int(raw[pos+5])<<16 | int(raw[pos+6])<<8 | int(raw[pos+7])
		pos += 8
		if size < 0 || pos+size > len(raw) {
			return string(raw)
		}
		out.Write(raw[pos : pos+size])
		pos += size
	}
	return out.String()
}

type ImageSummary struct {
	ID       string   `json:"Id"`
	RepoTags []string `json:"RepoTags"`
	Created  int64    `json:"Created"`
}

func (d *DockerClient) PruneAppImages(ctx context.Context, app string, keep int, keepTag string) ([]string, error) {
	prefix := "sunday-app-" + app + ":"
	var images []ImageSummary
	code, _, err := d.doJSON(ctx, http.MethodGet, "/images/json", nil, &images)
	if err != nil {
		return nil, err
	}
	if code >= 300 {
		return nil, fmt.Errorf("list images failed (%d)", code)
	}
	type tagged struct {
		tag     string
		created int64
	}
	var matches []tagged
	for _, img := range images {
		for _, t := range img.RepoTags {
			if strings.HasPrefix(t, prefix) {
				matches = append(matches, tagged{tag: t, created: img.Created})
			}
		}
	}
	sort.Slice(matches, func(i, j int) bool {
		if matches[i].tag == keepTag {
			return true
		}
		if matches[j].tag == keepTag {
			return false
		}
		return matches[i].created > matches[j].created
	})
	var removed []string
	for i := keep; i < len(matches); i++ {
		t := matches[i].tag
		code, _, err := d.doJSON(ctx, http.MethodDelete, "/images/"+url.PathEscape(t), nil, nil)
		if err == nil && code >= 200 && code < 300 {
			removed = append(removed, t)
		}
	}
	return removed, nil
}

type ContainerSummary struct {
	ID     string            `json:"Id"`
	Names  []string          `json:"Names"`
	State  string            `json:"State"`
	Status string            `json:"Status"`
	Labels map[string]string `json:"Labels"`
}

func (d *DockerClient) ListManagedContainers(ctx context.Context) ([]ContainerSummary, error) {
	filters, _ := json.Marshal(map[string][]string{"label": {"managed-by=sunday-app"}})
	var list []ContainerSummary
	code, _, err := d.doJSON(ctx, http.MethodGet, "/containers/json?all=1&filters="+url.QueryEscape(string(filters)), nil, &list)
	if err != nil {
		return nil, err
	}
	if code >= 300 {
		return nil, fmt.Errorf("list containers failed (%d)", code)
	}
	return list, nil
}

type ContainerStats struct {
	App        string  `json:"app"`
	Container  string  `json:"container"`
	State      string  `json:"state"`
	Status     string  `json:"status"`
	CPUPercent float64 `json:"cpu_percent"`
	MemoryMB   float64 `json:"memory_mb"`
	MemLimitMB float64 `json:"memory_limit_mb"`
	PIDs       uint64  `json:"pids"`
}

func (d *DockerClient) GetContainerStats(ctx context.Context, name string) (ContainerStats, error) {
	var raw struct {
		CPUStats struct {
			CPUUsage struct {
				TotalUsage uint64 `json:"total_usage"`
			} `json:"cpu_usage"`
			SystemCPUUsage uint64 `json:"system_cpu_usage"`
			OnlineCPUs     uint64 `json:"online_cpus"`
		} `json:"cpu_stats"`
		PreCPUStats struct {
			CPUUsage struct {
				TotalUsage uint64 `json:"total_usage"`
			} `json:"cpu_usage"`
			SystemCPUUsage uint64 `json:"system_cpu_usage"`
		} `json:"precpu_stats"`
		MemoryStats struct {
			Usage uint64 `json:"usage"`
			Limit uint64 `json:"limit"`
			Stats struct {
				InactiveFile uint64 `json:"inactive_file"`
			} `json:"stats"`
		} `json:"memory_stats"`
		PIDsStats struct {
			Current uint64 `json:"current"`
		} `json:"pids_stats"`
	}
	code, _, err := d.doJSON(ctx, http.MethodGet, "/containers/"+url.PathEscape(name)+"/stats?stream=0", nil, &raw)
	if err != nil {
		return ContainerStats{}, err
	}
	if code >= 300 {
		return ContainerStats{}, fmt.Errorf("stats failed (%d)", code)
	}
	cpuDelta := float64(raw.CPUStats.CPUUsage.TotalUsage - raw.PreCPUStats.CPUUsage.TotalUsage)
	sysDelta := float64(raw.CPUStats.SystemCPUUsage - raw.PreCPUStats.SystemCPUUsage)
	cpuPct := 0.0
	if sysDelta > 0 && cpuDelta > 0 {
		cpus := float64(raw.CPUStats.OnlineCPUs)
		if cpus == 0 {
			cpus = 1
		}
		cpuPct = (cpuDelta / sysDelta) * cpus * 100.0
	}
	ws := raw.MemoryStats.Usage
	if raw.MemoryStats.Stats.InactiveFile < ws {
		ws -= raw.MemoryStats.Stats.InactiveFile
	}
	return ContainerStats{
		CPUPercent: cpuPct,
		MemoryMB:   float64(ws) / (1024 * 1024),
		MemLimitMB: float64(raw.MemoryStats.Limit) / (1024 * 1024),
		PIDs:       raw.PIDsStats.Current,
	}, nil
}
