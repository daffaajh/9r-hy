package main

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultPrewarmIntervalSec = 45
	defaultPrewarmMaxHosts    = 8
	prewarmRequestTimeout     = 4 * time.Second
	prewarmConcurrency        = 4
	prewarmInitialDelay       = 4 * time.Second
)

// PrewarmStats exposes keep-alive pre-warm telemetry for /__go_health.
type PrewarmStats struct {
	Enabled       bool  `json:"enabled"`
	WarmedHosts   int   `json:"warmedHosts"`
	Cycles        int64 `json:"cycles"`
	Errors        int64 `json:"errors"`
	LastRunSecAgo int64 `json:"lastRunSecAgo"`
}

// Prewarmer periodically sends lightweight HEAD probes through FastPathHandler's
// shared http.Transport so TLS + TCP keep-alive sockets to active upstream hosts
// stay warm in the idle pool (eliminating 100-300ms cold TLS handshakes on TTFT).
type Prewarmer struct {
	enabled   bool
	interval  time.Duration
	maxHosts  int
	snapshots *SnapshotClient
	client    *http.Client

	warmedHosts atomic.Int64
	cycles      atomic.Int64
	errors      atomic.Int64
	lastRunUnix atomic.Int64
}

// NewPrewarmer creates a keep-alive pre-warmer sharing the given http.Transport.
func NewPrewarmer(snapshots *SnapshotClient, transport *http.Transport, enabled bool, interval time.Duration) *Prewarmer {
	if interval <= 0 {
		interval = time.Duration(defaultPrewarmIntervalSec) * time.Second
	}
	return &Prewarmer{
		enabled:   enabled,
		interval:  interval,
		maxHosts:  defaultPrewarmMaxHosts,
		snapshots: snapshots,
		client: &http.Client{
			Transport: transport,
			Timeout:   prewarmRequestTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// Start launches the background keep-alive pre-warm loop until ctx is canceled.
func (p *Prewarmer) Start(ctx context.Context) {
	if p == nil || !p.enabled {
		return
	}
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(prewarmInitialDelay):
		}

		p.RunOnce(ctx)

		ticker := time.NewTicker(p.interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				p.RunOnce(ctx)
			}
		}
	}()
}

// RunOnce probes up to maxHosts unique active upstream origins concurrently.
func (p *Prewarmer) RunOnce(ctx context.Context) int {
	if p == nil || !p.enabled || p.snapshots == nil {
		return 0
	}
	origins := p.collectActiveOrigins()
	if len(origins) == 0 {
		p.warmedHosts.Store(0)
		return 0
	}

	sem := make(chan struct{}, prewarmConcurrency)
	var wg sync.WaitGroup
	var warmed atomic.Int64

	for _, origin := range origins {
		select {
		case <-ctx.Done():
			break
		case sem <- struct{}{}:
		}
		wg.Add(1)
		go func(target string) {
			defer wg.Done()
			defer func() { <-sem }()
			if p.probeOrigin(ctx, target) {
				warmed.Add(1)
			} else {
				p.errors.Add(1)
			}
		}(origin)
	}
	wg.Wait()

	count := int(warmed.Load())
	p.warmedHosts.Store(int64(count))
	p.cycles.Add(1)
	p.lastRunUnix.Store(time.Now().Unix())
	return count
}

func (p *Prewarmer) collectActiveOrigins() []string {
	snap := p.snapshots.Get()
	if snap == nil || len(snap.Providers) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(snap.Providers))
	origins := make([]string, 0, len(snap.Providers))
	for _, prov := range snap.Providers {
		if len(prov.Accounts) == 0 || prov.BaseURL == "" {
			continue
		}
		// Only warm direct origins when at least one account does not use a custom proxy.
		hasDirect := false
		for _, acc := range prov.Accounts {
			if acc.Token != "" && acc.ProxyURL == "" {
				hasDirect = true
				break
			}
		}
		if !hasDirect {
			continue
		}
		u, err := url.Parse(prov.BaseURL)
		if err != nil || u.Scheme == "" || u.Host == "" {
			continue
		}
		origin := u.Scheme + "://" + u.Host
		if _, exists := seen[origin]; exists {
			continue
		}
		seen[origin] = struct{}{}
		origins = append(origins, origin)
	}
	sort.Strings(origins)
	if len(origins) > p.maxHosts {
		origins = origins[:p.maxHosts]
	}
	return origins
}

func (p *Prewarmer) probeOrigin(ctx context.Context, origin string) bool {
	reqCtx, cancel := context.WithTimeout(ctx, prewarmRequestTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodHead, origin+"/", nil)
	if err != nil {
		return false
	}
	req.Header.Set("User-Agent", "9router-go-prewarm/1.0")
	req.Header.Set("Accept", "*/*")

	resp, err := p.client.Do(req)
	if err != nil {
		return false
	}
	// Drain and close body so http.Transport returns the warm TLS socket to the idle pool.
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	return true
}

// Stats returns a snapshot of pre-warmer metrics for /__go_health.
func (p *Prewarmer) Stats() PrewarmStats {
	if p == nil {
		return PrewarmStats{}
	}
	last := p.lastRunUnix.Load()
	var age int64 = -1
	if last > 0 {
		age = time.Now().Unix() - last
		if age < 0 {
			age = 0
		}
	}
	return PrewarmStats{
		Enabled:       p.enabled,
		WarmedHosts:   int(p.warmedHosts.Load()),
		Cycles:        p.cycles.Load(),
		Errors:        p.errors.Load(),
		LastRunSecAgo: age,
	}
}
