package main

import (
	"math"
	"sync"
	"time"
)

const metricsRingSize = 200

type metricSample struct {
	latencyMs float64
	tps       float64
}

// MetricsSummary holds rolling performance metrics reported on /__go_health.
type MetricsSummary struct {
	AvgLatencyMs  float64 `json:"avgLatencyMs"`
	AvgTps        float64 `json:"avgTps"`
	Samples       int     `json:"samples"`
	HourlyUTC     []int64 `json:"hourlyUtc"`
	PeakHourUTC   int     `json:"peakHourUtc"`
	PeakHourCount int64   `json:"peakHourCount"`
}

// MetricsTracker maintains a thread-safe ring buffer of recent fast-path
// request latencies and tokens-per-second alongside a 24-bucket UTC hourly counter.
type MetricsTracker struct {
	mu     sync.Mutex
	ring   [metricsRingSize]metricSample
	pos    int
	count  int
	hourly [24]int64
}

// NewMetricsTracker initializes an empty MetricsTracker.
func NewMetricsTracker() *MetricsTracker {
	return &MetricsTracker{}
}

// Record stores a completed fast-path sample and increments the current UTC hour bucket.
func (m *MetricsTracker) Record(latencyMs float64, completionTokens int, durationSec float64) {
	if latencyMs < 0 {
		latencyMs = 0
	}
	var tps float64
	if completionTokens > 0 && durationSec > 0.05 {
		tps = float64(completionTokens) / durationSec
	}
	hour := time.Now().UTC().Hour()

	m.mu.Lock()
	m.ring[m.pos] = metricSample{
		latencyMs: latencyMs,
		tps:       tps,
	}
	m.pos = (m.pos + 1) % metricsRingSize
	if m.count < metricsRingSize {
		m.count++
	}
	m.hourly[hour]++
	m.mu.Unlock()
}

// Summary computes rolling averages and UTC hourly peak statistics.
func (m *MetricsTracker) Summary() MetricsSummary {
	m.mu.Lock()
	defer m.mu.Unlock()

	var (
		latSum   float64
		tpsSum   float64
		tpsCount int
	)
	for i := 0; i < m.count; i++ {
		latSum += m.ring[i].latencyMs
		if m.ring[i].tps > 0 {
			tpsSum += m.ring[i].tps
			tpsCount++
		}
	}

	var avgLat float64
	if m.count > 0 {
		avgLat = math.Round((latSum/float64(m.count))*100) / 100
	}
	var avgTps float64
	if tpsCount > 0 {
		avgTps = math.Round((tpsSum/float64(tpsCount))*100) / 100
	}

	hourly := make([]int64, 24)
	peakHour := 0
	var peakCount int64
	for h := 0; h < 24; h++ {
		hourly[h] = m.hourly[h]
		if m.hourly[h] > peakCount {
			peakCount = m.hourly[h]
			peakHour = h
		}
	}

	return MetricsSummary{
		AvgLatencyMs:  avgLat,
		AvgTps:        avgTps,
		Samples:       m.count,
		HourlyUTC:     hourly,
		PeakHourUTC:   peakHour,
		PeakHourCount: peakCount,
	}
}
