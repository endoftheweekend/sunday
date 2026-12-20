package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"strings"
	"sync"
	"time"
)

func computeTOTPCode(secretBase32 string, ts time.Time) (string, int64, error) {
	clean := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secretBase32), " ", ""))
	if clean == "" {
		return "", 0, fmt.Errorf("empty_totp_secret")
	}
	dec := base32.StdEncoding.WithPadding(base32.NoPadding)
	key, err := dec.DecodeString(strings.TrimRight(clean, "="))
	if err != nil {
		return "", 0, fmt.Errorf("invalid_totp_secret")
	}
	step := ts.Unix() / 30
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(step))
	mac := hmac.New(sha1.New, key)
	mac.Write(buf[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	code := (uint32(sum[offset]&0x7f) << 24) |
		(uint32(sum[offset+1]) << 16) |
		(uint32(sum[offset+2]) << 8) |
		uint32(sum[offset+3])
	return fmt.Sprintf("%06d", code%1_000_000), step, nil
}

type AdminGuard struct {
	mu           sync.Mutex
	now          func() time.Time
	lastStep     int64
	failTimes    []time.Time
	consecFails  int
	lockedUntil  time.Time
	window       time.Duration
	maxFailsInWin int
}

func NewAdminGuard() *AdminGuard {
	return &AdminGuard{
		now:           time.Now,
		window:        5 * time.Minute,
		maxFailsInWin: 3,
	}
}

func (g *AdminGuard) CheckAllowed() (bool, time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	if now.Before(g.lockedUntil) {
		return false, g.lockedUntil.Sub(now)
	}
	g.pruneFailsLocked(now)
	if len(g.failTimes) >= g.maxFailsInWin {
		oldest := g.failTimes[0]
		retry := oldest.Add(g.window).Sub(now)
		if retry < time.Second {
			retry = time.Second
		}
		return false, retry
	}
	return true, 0
}

func (g *AdminGuard) pruneFailsLocked(now time.Time) {
	cutoff := now.Add(-g.window)
	kept := g.failTimes[:0]
	for _, t := range g.failTimes {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	g.failTimes = kept
}

func (g *AdminGuard) RecordFailure() (locked bool, lockUntil time.Time, consec int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.pruneFailsLocked(now)
	g.failTimes = append(g.failTimes, now)
	g.consecFails++
	switch {
	case g.consecFails >= 5:
		g.lockedUntil = now.Add(30 * time.Minute)
		return true, g.lockedUntil, g.consecFails
	case g.consecFails >= 3:
		g.lockedUntil = now.Add(5 * time.Minute)
		return true, g.lockedUntil, g.consecFails
	default:
		return false, time.Time{}, g.consecFails
	}
}

func (g *AdminGuard) RecordSuccess() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.failTimes = nil
	g.consecFails = 0
	g.lockedUntil = time.Time{}
}

func (g *AdminGuard) VerifyTOTPNoReplay(secretBase32, code string) bool {
	normalized := strings.TrimSpace(code)
	if len(normalized) != 6 {
		return false
	}
	for _, ch := range normalized {
		if ch < '0' || ch > '9' {
			return false
		}
	}

	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	for _, delta := range []time.Duration{-30 * time.Second, 0, 30 * time.Second} {
		expected, step, err := computeTOTPCode(secretBase32, now.Add(delta))
		if err != nil {
			return false
		}
		if subtle.ConstantTimeCompare([]byte(normalized), []byte(expected)) == 1 {
			if step <= g.lastStep {
				return false
			}
			g.lastStep = step
			return true
		}
	}
	return false
}
