package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultListenAddr  = "0.0.0.0:20127"
	defaultUpstreamURL = "http://127.0.0.1:30127"
	notFoundJSON       = `{"error":{"message":"Not Found","type":"not_found","code":"not_found"}}`
)

// Config holds runtime settings parsed from environment variables.
type Config struct {
	ListenAddr        string
	UpstreamURL       string
	InternalSecret    string
	MaxConcurrency    int
	MaxWaitMS         int
	PrewarmEnabled    bool
	PrewarmIntervalS  int
}

type healthResponse struct {
	OK                 bool    `json:"ok"`
	Phase              int     `json:"phase"`
	UptimeSec          int64   `json:"uptimeSec"`
	ActiveV1Streams    int64   `json:"activeV1Streams"`
	WaitingV1Requests  int64   `json:"waitingV1Requests"`
	TotalV1Requests    int64   `json:"totalV1Requests"`
	RejectedV1Requests int64   `json:"rejectedV1Requests"`
	MaxConcurrency     int     `json:"maxConcurrency"`
	FastPathHits       int64   `json:"fastPathHits"`
	ComboFastPathHits  int64   `json:"comboFastPathHits"`
	FastPathFallbacks  int64   `json:"fastPathFallbacks"`
	AvgLatencyMs       float64 `json:"avgLatencyMs"`
	AvgTps             float64 `json:"avgTps"`
	MetricsSamples     int     `json:"metricsSamples"`
	HourlyUTC          []int64 `json:"hourlyUtc"`
	PeakHourUTC        int     `json:"peakHourUtc"`
	SnapshotReady      bool    `json:"snapshotReady"`
	SnapshotProviders  int     `json:"snapshotProviders"`
	SnapshotCombos     int          `json:"snapshotCombos"`
	SnapshotAgeSec     int64        `json:"snapshotAgeSec"`
	Prewarm            PrewarmStats `json:"prewarm"`
	Upstream           string       `json:"upstream"`
	GoVersion          string       `json:"goVersion"`
}

// EdgeComponents exposes internal components for lifecycle control and tests.
type EdgeComponents struct {
	Handler   http.Handler
	Gate      *ConcurrencyGate
	Snapshots *SnapshotClient
	FastPath  *FastPathHandler
	Prewarmer *Prewarmer
}

func loadConfig() Config {
	prewarmEnv := strings.ToLower(strings.TrimSpace(os.Getenv("GO_PREWARM_ENABLED")))
	return Config{
		ListenAddr:       envString("GO_LISTEN_ADDR", defaultListenAddr),
		UpstreamURL:      envString("GO_UPSTREAM_URL", defaultUpstreamURL),
		InternalSecret:   envString("GO_INTERNAL_SECRET", ""),
		MaxConcurrency:   envInt("GO_MAX_CONCURRENCY", defaultMaxConcurrency),
		MaxWaitMS:        envInt("GO_MAX_WAIT_MS", defaultMaxWaitMS),
		PrewarmEnabled:   prewarmEnv != "false" && prewarmEnv != "0",
		PrewarmIntervalS: envInt("GO_PREWARM_INTERVAL_SEC", defaultPrewarmIntervalSec),
	}
}

func envString(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func isBlockedInternalPath(rawPath string) bool {
	cleaned := strings.ToLower(path.Clean("/" + rawPath))
	return cleaned == snapshotEndpointPath ||
		strings.HasPrefix(cleaned, snapshotEndpointPath+"/") ||
		cleaned == usageEndpointPath ||
		strings.HasPrefix(cleaned, usageEndpointPath+"/")
}

func newEdgeComponents(cfg Config, startTime time.Time) (*EdgeComponents, error) {
	proxy, err := NewEdgeProxy(cfg.UpstreamURL)
	if err != nil {
		return nil, err
	}

	snapshots := NewSnapshotClient(cfg.UpstreamURL, cfg.InternalSecret)
	fastPath := NewFastPathHandler(snapshots, cfg.UpstreamURL, cfg.InternalSecret)
	prewarmInterval := time.Duration(cfg.PrewarmIntervalS) * time.Second
	prewarmer := NewPrewarmer(snapshots, fastPath.DirectTransport(), cfg.PrewarmEnabled, prewarmInterval)
	gate := NewConcurrencyGate(cfg.MaxConcurrency, time.Duration(cfg.MaxWaitMS)*time.Millisecond)

	v1Handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/v1/chat/completions" {
			if fastPath.TryHandle(w, r) {
				return
			}
		}
		proxy.ServeHTTP(w, r)
	})
	gatedV1 := gate.Wrap(v1Handler)

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Security: never expose internal sidecar endpoints to external callers.
		if isBlockedInternalPath(r.URL.Path) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(notFoundJSON))
			return
		}

		if r.URL.Path == "/__go_health" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			stats := gate.Stats()
			fpStats := fastPath.Stats()
			metricsSummary := fastPath.Metrics()
			snapStats := snapshots.SnapshotStats()
			resp := healthResponse{
				OK:                 true,
				Phase:              3,
				UptimeSec:          int64(time.Since(startTime).Seconds()),
				ActiveV1Streams:    stats.Active,
				WaitingV1Requests:  stats.Waiting,
				TotalV1Requests:    stats.Total,
				RejectedV1Requests: stats.Rejected,
				MaxConcurrency:     stats.MaxConcurrency,
				FastPathHits:       fpStats.Hits,
				ComboFastPathHits:  fpStats.ComboHits,
				FastPathFallbacks:  fpStats.Fallbacks,
				AvgLatencyMs:       metricsSummary.AvgLatencyMs,
				AvgTps:             metricsSummary.AvgTps,
				MetricsSamples:     metricsSummary.Samples,
				HourlyUTC:          metricsSummary.HourlyUTC,
				PeakHourUTC:        metricsSummary.PeakHourUTC,
				SnapshotReady:      snapStats.Ready,
				SnapshotProviders:  snapStats.Providers,
				SnapshotCombos:     snapStats.Combos,
				SnapshotAgeSec:     snapStats.AgeSec,
				Prewarm:            prewarmer.Stats(),
				Upstream:           cfg.UpstreamURL,
				GoVersion:          runtime.Version(),
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set(edgeHeaderName, edgeHeaderValue)
			w.WriteHeader(http.StatusOK)
			if r.Method == http.MethodGet {
				_ = json.NewEncoder(w).Encode(resp)
			}
			return
		}

		if strings.HasPrefix(r.URL.Path, "/v1/") || r.URL.Path == "/v1" {
			gatedV1.ServeHTTP(w, r)
			return
		}

		proxy.ServeHTTP(w, r)
	})

	return &EdgeComponents{
		Handler:   handler,
		Gate:      gate,
		Snapshots: snapshots,
		FastPath:  fastPath,
		Prewarmer: prewarmer,
	}, nil
}

func newEdgeHandler(cfg Config, startTime time.Time) (http.Handler, *ConcurrencyGate, error) {
	comp, err := newEdgeComponents(cfg, startTime)
	if err != nil {
		return nil, nil, err
	}
	return comp.Handler, comp.Gate, nil
}

func main() {
	cfg := loadConfig()
	startTime := time.Now()

	comp, err := newEdgeComponents(cfg, startTime)
	if err != nil {
		log.Fatalf("[go-router] failed to initialize edge handler: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	comp.Snapshots.Start(ctx)
	comp.FastPath.StartUsageBatcher(ctx)
	comp.Prewarmer.Start(ctx)

	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           comp.Handler,
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("[go-router] phase 3 listening on %s -> upstream %s (maxConcurrency=%d, maxWaitMs=%d)",
			cfg.ListenAddr, cfg.UpstreamURL, cfg.MaxConcurrency, cfg.MaxWaitMS)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[go-router] server error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("[go-router] shutting down gracefully...")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("[go-router] shutdown error: %v", err)
	}
}
