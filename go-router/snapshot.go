package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

const (
	defaultSnapshotInitialDelay = 1500 * time.Millisecond
	defaultSnapshotPollInterval = 15 * time.Second
	snapshotSecretHeader        = "X-9R-Go-Secret"
	snapshotEndpointPath        = "/api/internal/go-snapshot"
)

// Snapshot mirrors the JSON payload produced by Node's /api/internal/go-snapshot.
type Snapshot struct {
	GeneratedAt   int64                   `json:"generatedAt"`
	RequireApiKey bool                    `json:"requireApiKey"`
	ApiKeys       map[string]ApiKeyInfo   `json:"apiKeys"`
	Providers     map[string]ProviderInfo `json:"providers"`
	Combos        map[string]ComboInfo    `json:"combos"`
}

// ComboInfo describes a model combo eligible for fast-path failover.
type ComboInfo struct {
	Name     string   `json:"name"`
	Models   []string `json:"models"`
	Strategy string   `json:"strategy"`
}

// ApiKeyInfo describes an API key entry in the snapshot.
type ApiKeyInfo struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	IsActive   bool     `json:"isActive"`
	ExpiresAt  string   `json:"expiresAt"`
	Restricted bool     `json:"restricted"`
	HasLimit   bool     `json:"hasLimit"`
	BlockedIPs []string `json:"blockedIps"`
}

// ProviderInfo describes an upstream OpenAI-compatible provider.
type ProviderInfo struct {
	ID       string            `json:"id"`
	BaseURL  string            `json:"baseUrl"`
	Headers  map[string]string `json:"headers"`
	Accounts []AccountInfo     `json:"accounts"`
}

// AccountInfo describes a single credentialed account for a provider.
type AccountInfo struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Token        string            `json:"token"`
	Priority     int               `json:"priority"`
	ProxyURL     string            `json:"proxyUrl"`
	ExtraHeaders map[string]string `json:"extraHeaders"`
}

// SnapshotStats holds metadata reported on /__go_health.
type SnapshotStats struct {
	Ready     bool
	Providers int
	Combos    int
	AgeSec    int64
}

// SnapshotClient periodically polls Node for routing/key snapshots and exposes
// them lock-free via atomic.Pointer.
type SnapshotClient struct {
	endpoint     string
	secret       string
	initialDelay time.Duration
	pollInterval time.Duration
	httpClient   *http.Client

	current  atomic.Pointer[Snapshot]
	loadedAt atomic.Int64
}

// NewSnapshotClient creates a SnapshotClient targeting upstreamURL.
func NewSnapshotClient(upstreamURL, secret string) *SnapshotClient {
	base := strings.TrimRight(upstreamURL, "/")
	return &SnapshotClient{
		endpoint:     base + snapshotEndpointPath,
		secret:       secret,
		initialDelay: defaultSnapshotInitialDelay,
		pollInterval: defaultSnapshotPollInterval,
		httpClient: &http.Client{
			Timeout: 10 * time.Second,
		},
	}
}

// Get returns the current snapshot lock-free, or nil if not yet loaded.
func (c *SnapshotClient) Get() *Snapshot {
	return c.current.Load()
}

// Store installs a snapshot (normalizing provider and combo lookup keys to lowercase).
func (c *SnapshotClient) Store(snap *Snapshot) {
	if snap == nil {
		return
	}
	if len(snap.Providers) > 0 {
		normalized := make(map[string]ProviderInfo, len(snap.Providers))
		for k, v := range snap.Providers {
			normalized[strings.ToLower(strings.TrimSpace(k))] = v
		}
		snap.Providers = normalized
	}
	if len(snap.Combos) > 0 {
		normalizedCombos := make(map[string]ComboInfo, len(snap.Combos))
		for k, v := range snap.Combos {
			key := strings.ToLower(strings.TrimSpace(k))
			if key == "" {
				key = strings.ToLower(strings.TrimSpace(v.Name))
			}
			if key != "" {
				normalizedCombos[key] = v
			}
		}
		snap.Combos = normalizedCombos
	}
	c.current.Store(snap)
	c.loadedAt.Store(time.Now().Unix())
}

// SnapshotStats returns readiness, provider count, and snapshot age in seconds.
func (c *SnapshotClient) SnapshotStats() SnapshotStats {
	snap := c.current.Load()
	if snap == nil {
		return SnapshotStats{
			Ready:     false,
			Providers: 0,
			AgeSec:    0,
		}
	}

	nowSec := time.Now().Unix()
	var ageSec int64
	if snap.GeneratedAt > 0 {
		genSec := snap.GeneratedAt
		// Normalize JS Date.now() milliseconds to Unix seconds.
		if genSec > 1_000_000_000_000 {
			genSec /= 1000
		}
		ageSec = nowSec - genSec
	} else if loaded := c.loadedAt.Load(); loaded > 0 {
		ageSec = nowSec - loaded
	}
	if ageSec < 0 {
		ageSec = 0
	}

	return SnapshotStats{
		Ready:     true,
		Providers: len(snap.Providers),
		Combos:    len(snap.Combos),
		AgeSec:    ageSec,
	}
}

// RefreshOnce fetches a single snapshot from Node and atomically swaps it in.
func (c *SnapshotClient) RefreshOnce(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint, nil)
	if err != nil {
		return err
	}
	if c.secret != "" {
		req.Header.Set(snapshotSecretHeader, c.secret)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("snapshot HTTP %d", resp.StatusCode)
	}

	var snap Snapshot
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16*1024*1024)).Decode(&snap); err != nil {
		return fmt.Errorf("decode snapshot: %w", err)
	}

	c.Store(&snap)
	return nil
}

// Start launches the background polling loop until ctx is canceled.
func (c *SnapshotClient) Start(ctx context.Context) {
	go func() {
		if c.initialDelay > 0 {
			timer := time.NewTimer(c.initialDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}

		if err := c.RefreshOnce(ctx); err != nil && ctx.Err() == nil {
			log.Printf("[go-router] initial snapshot fetch failed (will retry): %v", err)
		}

		ticker := time.NewTicker(c.pollInterval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := c.RefreshOnce(ctx); err != nil && ctx.Err() == nil {
					log.Printf("[go-router] snapshot refresh failed: %v", err)
				}
			}
		}
	}()
}
