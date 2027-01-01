package main

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultMaxConcurrency = 128
	defaultMaxWaitMS      = 60000
	queueFullJSON         = `{"error":{"message":"System sedang mengantri penuh, coba lagi sebentar.","type":"queue_full","code":"queue_full"}}`
)

// ErrQueueFull is returned when a request times out waiting for a concurrency slot.
var ErrQueueFull = errors.New("concurrency queue full")

// GateStats holds a point-in-time snapshot of concurrency gate counters.
type GateStats struct {
	Active         int64
	Waiting        int64
	Total          int64
	Rejected       int64
	MaxConcurrency int
}

// ConcurrencyGate is a leak-proof semaphore for /v1/* requests.
type ConcurrencyGate struct {
	sem            chan struct{}
	maxConcurrency int
	maxWait        time.Duration

	active   atomic.Int64
	waiting  atomic.Int64
	total    atomic.Int64
	rejected atomic.Int64
}

// NewConcurrencyGate creates a new ConcurrencyGate with safe defaults.
func NewConcurrencyGate(maxConcurrency int, maxWait time.Duration) *ConcurrencyGate {
	if maxConcurrency <= 0 {
		maxConcurrency = defaultMaxConcurrency
	}
	if maxWait <= 0 {
		maxWait = time.Duration(defaultMaxWaitMS) * time.Millisecond
	}
	return &ConcurrencyGate{
		sem:            make(chan struct{}, maxConcurrency),
		maxConcurrency: maxConcurrency,
		maxWait:        maxWait,
	}
}

// Acquire attempts to acquire a slot, respecting context cancellation and maxWait.
// The returned release function is idempotent and must always be called when err == nil.
func (g *ConcurrencyGate) Acquire(ctx context.Context) (func(), error) {
	g.total.Add(1)

	if err := ctx.Err(); err != nil {
		g.rejected.Add(1)
		return nil, err
	}

	// Fast path: non-blocking acquire when a slot is immediately available.
	select {
	case g.sem <- struct{}{}:
		return g.makeRelease(), nil
	default:
	}

	// Slow path: wait until a slot opens, client disconnects, or maxWait expires.
	g.waiting.Add(1)
	defer g.waiting.Add(-1)

	timer := time.NewTimer(g.maxWait)
	defer timer.Stop()

	select {
	case g.sem <- struct{}{}:
		return g.makeRelease(), nil
	case <-ctx.Done():
		g.rejected.Add(1)
		return nil, ctx.Err()
	case <-timer.C:
		g.rejected.Add(1)
		return nil, ErrQueueFull
	}
}

func (g *ConcurrencyGate) makeRelease() func() {
	g.active.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() {
			<-g.sem
			g.active.Add(-1)
		})
	}
}

// Stats returns current atomic metrics for the gate.
func (g *ConcurrencyGate) Stats() GateStats {
	return GateStats{
		Active:         g.active.Load(),
		Waiting:        g.waiting.Load(),
		Total:          g.total.Load(),
		Rejected:       g.rejected.Load(),
		MaxConcurrency: g.maxConcurrency,
	}
}

// Wrap guards an http.Handler with the concurrency gate.
func (g *ConcurrencyGate) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		release, err := g.Acquire(r.Context())
		if err != nil {
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				// Client already disconnected while waiting; no response needed.
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Retry-After", "5")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(queueFullJSON))
			return
		}
		defer release()

		next.ServeHTTP(w, r)
	})
}
