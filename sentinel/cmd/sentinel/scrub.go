package main

import (
	"bytes"
	"compress/zlib"
	"io"
	"regexp"
	"strconv"
	"strings"
)

var secretPatterns = []*regexp.Regexp{
	regexp.MustCompile(`sk-or-v1-[A-Za-z0-9_-]{20,}`),
	regexp.MustCompile(`sk-[A-Za-z0-9_-]{32,}`),
	regexp.MustCompile(`gh[pousr]_[A-Za-z0-9]{20,}`),
	regexp.MustCompile(`github_pat_[A-Za-z0-9_]{20,}`),
	regexp.MustCompile(`AKIA[0-9A-Z]{16}`),
	regexp.MustCompile(`-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----`),
}

func ScrubSecrets(body []byte, secrets ...string) []byte {
	out := string(body)
	for _, s := range secrets {
		if len(s) >= 6 {
			out = strings.ReplaceAll(out, s, "[REDACTED]")
		}
	}
	for _, pat := range secretPatterns {
		out = pat.ReplaceAllString(out, "[REDACTED]")
	}
	return []byte(out)
}

func ScanForSecrets(payload []byte, extraSecrets ...string) (string, bool) {
	if hit, found := matchSecrets(payload, extraSecrets...); found {
		return hit, true
	}
	if idx := bytes.Index(payload, []byte("PACK")); idx >= 0 && idx+12 < len(payload) {
		pack := payload[idx+12:]
		for i := 0; i < len(pack)-2; i++ {
			if pack[i] == 0x78 && (pack[i+1] == 0x9c || pack[i+1] == 0x01 || pack[i+1] == 0xda) {
				zr, err := zlib.NewReader(bytes.NewReader(pack[i:]))
				if err != nil {
					continue
				}
				inflated, err := io.ReadAll(io.LimitReader(zr, 4<<20))
				_ = zr.Close()
				if len(inflated) > 0 && (err == nil || err == io.ErrUnexpectedEOF) {
					if hit, found := matchSecrets(inflated, extraSecrets...); found {
						return hit, true
					}
				}
			}
		}
	}
	return "", false
}

func matchSecrets(data []byte, extraSecrets ...string) (string, bool) {
	for _, s := range extraSecrets {
		if len(s) >= 6 && bytes.Contains(data, []byte(s)) {
			return "known_secret", true
		}
	}
	for _, pat := range secretPatterns {
		if pat.Match(data) {
			return pat.String(), true
		}
	}
	return "", false
}

type RefUpdate struct {
	OldSHA string
	NewSHA string
	Ref    string
}

func ParseGitReceivePackRefs(body []byte) []RefUpdate {
	var updates []RefUpdate
	pos := 0
	for pos+4 <= len(body) {
		lenHex := string(body[pos : pos+4])
		n, err := strconv.ParseInt(lenHex, 16, 32)
		if err != nil {
			break
		}
		if n == 0 {
			break
		}
		if n < 4 || pos+int(n) > len(body) {
			break
		}
		line := string(body[pos+4 : pos+int(n)])
		pos += int(n)
		if idx := strings.IndexByte(line, 0); idx >= 0 {
			line = line[:idx]
		}
		line = strings.TrimSpace(line)
		parts := strings.Fields(line)
		if len(parts) >= 3 {
			updates = append(updates, RefUpdate{
				OldSHA: parts[0],
				NewSHA: parts[1],
				Ref:    parts[2],
			})
		}
	}
	return updates
}
