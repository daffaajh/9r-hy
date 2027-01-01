package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func startTestEdge(t *testing.T, upstreamURL string, maxConcurrency, maxWaitMS int) (*httptest.Server, *ConcurrencyGate) {
	t.Helper()
	edge, comp := startTestEdgeFull(t, upstreamURL, "", maxConcurrency, maxWaitMS)
	return edge, comp.Gate
}

func startTestEdgeFull(t *testing.T, upstreamURL, secret string, maxConcurrency, maxWaitMS int) (*httptest.Server, *EdgeComponents) {
	t.Helper()
	cfg := Config{
		ListenAddr:     "127.0.0.1:0",
		UpstreamURL:    upstreamURL,
		InternalSecret: secret,
		MaxConcurrency: maxConcurrency,
		MaxWaitMS:      maxWaitMS,
	}
	comp, err := newEdgeComponents(cfg, time.Now().Add(-3*time.Second))
	if err != nil {
		t.Fatalf("newEdgeComponents failed: %v", err)
	}
	edge := httptest.NewServer(comp.Handler)
	t.Cleanup(edge.Close)
	return edge, comp
}

func TestGoHealthEndpoint(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("upstream should not be called for /__go_health")
	}))
	defer upstream.Close()

	edge, _ := startTestEdge(t, upstream.URL, 64, 5000)

	resp, err := http.Get(edge.URL + "/__go_health")
	if err != nil {
		t.Fatalf("GET /__go_health failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}

	var body healthResponse
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("failed to decode health JSON: %v", err)
	}

	if !body.OK || body.Phase != 3 {
		t.Fatalf("unexpected ok/phase: %+v", body)
	}
	if body.MaxConcurrency != 64 {
		t.Fatalf("expected maxConcurrency=64, got %d", body.MaxConcurrency)
	}
	if body.Upstream != upstream.URL {
		t.Fatalf("expected upstream=%s, got %s", upstream.URL, body.Upstream)
	}
	if body.GoVersion == "" {
		t.Fatalf("expected non-empty goVersion")
	}
	if body.UptimeSec < 2 {
		t.Fatalf("expected uptimeSec >= 2, got %d", body.UptimeSec)
	}
}

func TestV1SSEStreamingProxyAndHeaders(t *testing.T) {
	var (
		mu            sync.Mutex
		gotHost       string
		gotRealIP     string
		gotXFF        string
		gotProto      string
		releaseChunk2 = make(chan struct{})
	)

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotHost = r.Host
		gotRealIP = r.Header.Get("X-Real-IP")
		gotXFF = r.Header.Get("X-Forwarded-For")
		gotProto = r.Header.Get("X-Forwarded-Proto")
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)

		flusher, ok := w.(http.Flusher)
		if !ok {
			t.Errorf("upstream response writer is not a Flusher")
			return
		}

		_, _ = fmt.Fprint(w, "data: chunk-1\n\n")
		flusher.Flush()

		<-releaseChunk2
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer upstream.Close()

	edge, gate := startTestEdge(t, upstream.URL, 16, 5000)

	req, err := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(`{"stream":true}`))
	if err != nil {
		t.Fatalf("new request failed: %v", err)
	}
	req.Host = "api.example.local"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-Proto", "https")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("SSE request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1, got %q", got)
	}

	reader := bufio.NewReader(resp.Body)
	line1, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("failed reading first SSE chunk before stream end (buffering detected): %v", err)
	}
	if strings.TrimSpace(line1) != "data: chunk-1" {
		t.Fatalf("unexpected first SSE line: %q", line1)
	}

	// Stream is still active; activeV1Streams must be 1.
	if stats := gate.Stats(); stats.Active != 1 {
		t.Fatalf("expected active=1 during stream, got %d", stats.Active)
	}

	close(releaseChunk2)
	rest, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("failed reading remainder of SSE stream: %v", err)
	}
	if !strings.Contains(string(rest), "data: [DONE]") {
		t.Fatalf("expected [DONE] chunk, got %q", string(rest))
	}

	// Give the server handler a brief moment to run defer release().
	waitForCondition(t, 2*time.Second, func() bool {
		return gate.Stats().Active == 0
	}, "activeV1Streams to return to 0 after SSE completion")

	if stats := gate.Stats(); stats.Total != 1 || stats.Rejected != 0 {
		t.Fatalf("unexpected gate stats: %+v", stats)
	}

	mu.Lock()
	defer mu.Unlock()
	if gotHost != "api.example.local" {
		t.Fatalf("expected preserved Host api.example.local, got %q", gotHost)
	}
	if gotProto != "https" {
		t.Fatalf("expected X-Forwarded-Proto=https, got %q", gotProto)
	}
	// Direct loopback request without proxy headers must NOT get X-Real-IP / X-Forwarded-For
	// stamped, otherwise custom-server.js marks x-9r-via-proxy=1 and breaks isLocalRequest().
	if gotRealIP != "" || gotXFF != "" {
		t.Fatalf("expected direct local request to omit X-Real-IP/X-Forwarded-For, got realIP=%q xff=%q", gotRealIP, gotXFF)
	}
}

func TestProxyForwardingHeadersAndSecretStrip(t *testing.T) {
	var (
		mu          sync.Mutex
		gotRealIP   string
		gotXFF      string
		gotGoSecret string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotRealIP = r.Header.Get("X-Real-IP")
		gotXFF = r.Header.Get("X-Forwarded-For")
		gotGoSecret = r.Header.Get("X-9R-Go-Secret")
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	edge, _ := startTestEdgeFull(t, upstream.URL, "super-secret", 16, 5000)

	req, _ := http.NewRequest(http.MethodGet, edge.URL+"/dashboard", nil)
	req.Header.Set("X-Forwarded-For", "203.0.113.42")
	req.Header.Set("X-9R-Go-Secret", "attacker-guess")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	_ = resp.Body.Close()

	mu.Lock()
	defer mu.Unlock()
	if gotRealIP != "203.0.113.42" {
		t.Fatalf("expected preserved real client IP 203.0.113.42, got %q", gotRealIP)
	}
	if !strings.HasPrefix(gotXFF, "203.0.113.42") {
		t.Fatalf("expected X-Forwarded-For starting with 203.0.113.42, got %q", gotXFF)
	}
	if gotGoSecret != "" {
		t.Fatalf("expected X-9R-Go-Secret stripped on proxied request, got %q", gotGoSecret)
	}
}

func TestConcurrencyLimitAndClientAbortZeroLeak(t *testing.T) {
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("hold") == "1" {
			close(firstStarted)
			select {
			case <-releaseFirst:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()

	// Concurrency = 1, maxWait = 120ms.
	edge, gate := startTestEdge(t, upstream.URL, 1, 120)

	// 1. Occupy the single slot with a cancelable client request.
	ctx1, cancel1 := context.WithCancel(context.Background())
	req1, _ := http.NewRequestWithContext(ctx1, http.MethodPost, edge.URL+"/v1/chat/completions?hold=1", nil)
	errCh1 := make(chan error, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req1)
		if err == nil {
			_ = resp.Body.Close()
		}
		errCh1 <- err
	}()

	<-firstStarted
	if stats := gate.Stats(); stats.Active != 1 {
		t.Fatalf("expected active=1, got %d", stats.Active)
	}

	// 2. Second request should time out with 503 + Retry-After: 5 + exact queue_full JSON.
	resp2, err := http.Post(edge.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("second request failed unexpectedly: %v", err)
	}
	body2, _ := io.ReadAll(resp2.Body)
	_ = resp2.Body.Close()

	if resp2.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d (body=%s)", resp2.StatusCode, string(body2))
	}
	if resp2.Header.Get("Retry-After") != "5" {
		t.Fatalf("expected Retry-After=5, got %q", resp2.Header.Get("Retry-After"))
	}
	if string(body2) != queueFullJSON {
		t.Fatalf("expected exact queue_full JSON %s, got %s", queueFullJSON, string(body2))
	}

	// 3. Abort client 1 mid-flight; slot must be released immediately (zero slot leak).
	cancel1()
	<-errCh1

	waitForCondition(t, 2*time.Second, func() bool {
		return gate.Stats().Active == 0 && gate.Stats().Waiting == 0
	}, "slot to release immediately after client abort")

	// 4. Subsequent /v1/ request must succeed immediately.
	resp3, err := http.Post(edge.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("post-abort request failed: %v", err)
	}
	_ = resp3.Body.Close()
	if resp3.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after slot release, got %d", resp3.StatusCode)
	}

	waitForCondition(t, 2*time.Second, func() bool {
		return gate.Stats().Active == 0
	}, "active to return to 0 after third request")

	stats := gate.Stats()
	if stats.Rejected != 1 || stats.Total != 3 {
		t.Fatalf("expected total=3 rejected=1, got %+v", stats)
	}
	close(releaseFirst)
}

func TestNonV1PassthroughBypassesGate(t *testing.T) {
	v1Started := make(chan struct{})
	releaseV1 := make(chan struct{})

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/") {
			close(v1Started)
			<-releaseV1
			w.WriteHeader(http.StatusOK)
			return
		}
		w.Header().Set("Content-Type", "text/plain")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("passthrough:" + r.URL.Path))
	}))
	defer upstream.Close()

	edge, gate := startTestEdge(t, upstream.URL, 1, 5000)

	// Fill the /v1/ concurrency gate completely.
	doneV1 := make(chan struct{})
	go func() {
		defer close(doneV1)
		resp, err := http.Get(edge.URL + "/v1/models")
		if err == nil {
			_ = resp.Body.Close()
		}
	}()
	<-v1Started

	// Non-/v1/ route must bypass the gate immediately without blocking.
	resp, err := http.Get(edge.URL + "/dashboard/settings")
	if err != nil {
		t.Fatalf("non-/v1/ request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if string(body) != "passthrough:/dashboard/settings" {
		t.Fatalf("unexpected body: %q", string(body))
	}
	if resp.Header.Get("X-9R-Edge") != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1 on passthrough, got %q", resp.Header.Get("X-9R-Edge"))
	}
	// Gate total should only count the /v1/ request.
	if stats := gate.Stats(); stats.Total != 1 || stats.Active != 1 {
		t.Fatalf("expected gate total=1 active=1, got %+v", stats)
	}

	close(releaseV1)
	<-doneV1
}

func TestUpstreamDownReturns502(t *testing.T) {
	// Create and immediately close a server to get a guaranteed-refused local address.
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	deadURL := dead.URL
	dead.Close()

	edge, _ := startTestEdge(t, deadURL, 8, 1000)

	resp, err := http.Get(edge.URL + "/v1/models")
	if err != nil {
		t.Fatalf("request to edge failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d (body=%s)", resp.StatusCode, string(body))
	}
	if resp.Header.Get("X-9R-Edge") != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1 on 502, got %q", resp.Header.Get("X-9R-Edge"))
	}
	if string(body) != badGatewayJSON {
		t.Fatalf("unexpected 502 body: %s", string(body))
	}
}

func TestPublicBlocksInternalGoEndpoints(t *testing.T) {
	var upstreamHits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	edge, _ := startTestEdge(t, upstream.URL, 16, 5000)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/internal/go-snapshot"},
		{http.MethodPost, "/api/internal/go-usage"},
		{http.MethodGet, "/api/internal//go-snapshot"},
		{http.MethodPost, "/api/internal/go-usage/extra"},
	} {
		req, err := http.NewRequest(tc.method, edge.URL+tc.path, nil)
		if err != nil {
			t.Fatalf("new request failed: %v", err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", tc.method, tc.path, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 for %s %s, got %d", tc.method, tc.path, resp.StatusCode)
		}
	}

	if got := upstreamHits.Load(); got != 0 {
		t.Fatalf("internal endpoints leaked to upstream %d times", got)
	}
}

func TestFastPathDirectStreamingAndHeaders(t *testing.T) {
	var (
		mu             sync.Mutex
		gotAuth        string
		gotCustomHdr   string
		gotAccountHdr  string
		gotPayload     map[string]any
		releaseChunk2  = make(chan struct{})
		nodeHits       atomic.Int32
		usageReceived  atomic.Int32
	)

	// Mock direct OpenRouter upstream.
	mockOpenRouter := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(bodyBytes, &parsed)

		mu.Lock()
		gotAuth = r.Header.Get("Authorization")
		gotCustomHdr = r.Header.Get("HTTP-Referer")
		gotAccountHdr = r.Header.Get("X-Account-Tag")
		gotPayload = parsed
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("X-Upstream-Provider", "mock-openrouter")
		w.WriteHeader(http.StatusOK)

		flusher := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"delta\":\"hello\"}\n\n")
		flusher.Flush()

		<-releaseChunk2
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer mockOpenRouter.Close()

	// Mock Node upstream (serves snapshot & usage, should NOT receive chat completion).
	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/internal/go-snapshot" {
			if r.Header.Get("X-9R-Go-Secret") != "test-secret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			snap := Snapshot{
				GeneratedAt:   time.Now().UnixMilli(),
				RequireApiKey: true,
				ApiKeys: map[string]ApiKeyInfo{
					"sk-valid-key": {
						ID:         "k1",
						Name:       "primary",
						IsActive:   true,
						Restricted: false,
						HasLimit:   false,
					},
				},
				Providers: map[string]ProviderInfo{
					"oro": {
						ID:      "openrouter",
						BaseURL: mockOpenRouter.URL,
						Headers: map[string]string{"HTTP-Referer": "https://9router.local"},
						Accounts: []AccountInfo{
							{
								ID:           "acc-1",
								Name:         "or-main",
								Token:        "or-token-123",
								Priority:     1,
								ExtraHeaders: map[string]string{"X-Account-Tag": "fast-acct"},
							},
						},
					},
				},
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(snap)
			return
		}
		if r.URL.Path == "/api/internal/go-usage" {
			usageReceived.Add(1)
			w.WriteHeader(http.StatusOK)
			return
		}
		nodeHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "test-secret", 16, 5000)

	// Load snapshot directly via RefreshOnce.
	if err := comp.Snapshots.RefreshOnce(context.Background()); err != nil {
		t.Fatalf("RefreshOnce failed: %v", err)
	}

	reqBody := `{"model":"oro/deepseek/r1:free","stream":true,"temperature":0.7,"messages":[{"role":"user","content":"hi"}]}`
	req, err := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(reqBody))
	if err != nil {
		t.Fatalf("new request failed: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer sk-valid-key")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("fast-path request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-fastpath" {
		t.Fatalf("expected X-9R-Edge=go-fastpath, got %q", got)
	}
	if got := resp.Header.Get("X-Upstream-Provider"); got != "mock-openrouter" {
		t.Fatalf("expected upstream header preserved, got %q", got)
	}

	reader := bufio.NewReader(resp.Body)
	firstLine, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("failed reading first SSE chunk immediately: %v", err)
	}
	if strings.TrimSpace(firstLine) != `data: {"delta":"hello"}` {
		t.Fatalf("unexpected first SSE chunk: %q", firstLine)
	}

	close(releaseChunk2)
	rest, err := io.ReadAll(reader)
	if err != nil {
		t.Fatalf("failed reading rest of SSE stream: %v", err)
	}
	if !strings.Contains(string(rest), "data: [DONE]") {
		t.Fatalf("expected [DONE], got %q", string(rest))
	}

	waitForCondition(t, 2*time.Second, func() bool {
		return comp.FastPath.Stats().Hits == 1
	}, "fastPathHits to increment to 1")

	if nodeHits.Load() != 0 {
		t.Fatalf("expected 0 Node fallback hits, got %d", nodeHits.Load())
	}

	mu.Lock()
	defer mu.Unlock()
	if gotAuth != "Bearer or-token-123" {
		t.Fatalf("expected upstream Authorization Bearer or-token-123, got %q", gotAuth)
	}
	if gotCustomHdr != "https://9router.local" {
		t.Fatalf("expected provider header HTTP-Referer, got %q", gotCustomHdr)
	}
	if gotAccountHdr != "fast-acct" {
		t.Fatalf("expected account header X-Account-Tag, got %q", gotAccountHdr)
	}
	if gotPayload["model"] != "deepseek/r1:free" {
		t.Fatalf("expected stripped model deepseek/r1:free, got %v", gotPayload["model"])
	}
	if gotPayload["temperature"] != 0.7 {
		t.Fatalf("expected preserved temperature=0.7, got %v", gotPayload["temperature"])
	}
}

func TestFastPathRestrictedKeyFallsBackToNode(t *testing.T) {
	var upstreamHits atomic.Int32
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer mockUpstream.Close()

	var nodeReceivedModel string
	var mu sync.Mutex
	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(bodyBytes, &parsed)
		mu.Lock()
		if m, ok := parsed["model"].(string); ok {
			nodeReceivedModel = m
		}
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"handledBy":"node"}`))
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: true,
		ApiKeys: map[string]ApiKeyInfo{
			"sk-restricted": {
				ID:         "k-res",
				Name:       "restricted-key",
				IsActive:   true,
				Restricted: true,
				HasLimit:   false,
			},
		},
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:      "openrouter",
				BaseURL: mockUpstream.URL,
				Accounts: []AccountInfo{
					{ID: "a1", Token: "tok-1"},
				},
			},
		},
	})

	reqBody := `{"model":"oro/deepseek/r1:free","messages":[{"role":"user","content":"hello"}]}`
	req, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer sk-restricted")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from Node fallback, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1, got %q", got)
	}
	if !strings.Contains(string(body), `"handledBy":"node"`) {
		t.Fatalf("expected Node response body, got %s", string(body))
	}
	if upstreamHits.Load() != 0 {
		t.Fatalf("expected direct upstream not called for restricted key, got %d", upstreamHits.Load())
	}

	mu.Lock()
	defer mu.Unlock()
	if nodeReceivedModel != "oro/deepseek/r1:free" {
		t.Fatalf("expected original unstripped model forwarded to Node, got %q", nodeReceivedModel)
	}
}

func TestFastPath429FallsBackToNode(t *testing.T) {
	var upstreamHits atomic.Int32
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"rate_limited"}`))
	}))
	defer mockUpstream.Close()

	var nodeBody string
	var mu sync.Mutex
	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		nodeBody = string(b)
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"failover":"node-recovered"}`))
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:      "openrouter",
				BaseURL: mockUpstream.URL,
				Accounts: []AccountInfo{
					{ID: "a1", Token: "tok-1"},
				},
			},
		},
	})

	origReqBody := `{"model":"oro/deepseek/r1:free","messages":[{"role":"user","content":"retry me"}]}`
	resp, err := http.Post(edge.URL+"/v1/chat/completions", "application/json", strings.NewReader(origReqBody))
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after transparent Node failover, got %d (body=%s)", resp.StatusCode, string(body))
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1 after fallback, got %q", got)
	}
	if !strings.Contains(string(body), `"failover":"node-recovered"`) {
		t.Fatalf("expected Node failover body, got %s", string(body))
	}
	if upstreamHits.Load() != 1 {
		t.Fatalf("expected 1 upstream attempt before fallback, got %d", upstreamHits.Load())
	}

	fpStats := comp.FastPath.Stats()
	if fpStats.Fallbacks != 1 || fpStats.Hits != 0 {
		t.Fatalf("expected fastPathFallbacks=1 hits=0, got %+v", fpStats)
	}

	mu.Lock()
	defer mu.Unlock()
	if nodeBody != origReqBody {
		t.Fatalf("expected original body restored for Node, got %q", nodeBody)
	}
}

func TestGoHealthPhase2(t *testing.T) {
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"chatcmpl-1"}`))
	}))
	defer mockUpstream.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 32, 5000)

	// Before snapshot is loaded: snapshotReady=false, phase=3.
	resp1, err := http.Get(edge.URL + "/__go_health")
	if err != nil {
		t.Fatalf("GET /__go_health failed: %v", err)
	}
	var h1 healthResponse
	if err := json.NewDecoder(resp1.Body).Decode(&h1); err != nil {
		t.Fatalf("decode health failed: %v", err)
	}
	_ = resp1.Body.Close()

	if h1.Phase != 3 || h1.SnapshotReady || h1.SnapshotProviders != 0 {
		t.Fatalf("unexpected pre-snapshot health: %+v", h1)
	}

	// Load snapshot with 2 providers and execute 1 fast-path request.
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().Add(-5 * time.Second).UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockUpstream.URL,
				Accounts: []AccountInfo{{ID: "a1", Token: "t1"}},
			},
			"groq": {
				ID:       "groq",
				BaseURL:  mockUpstream.URL,
				Accounts: []AccountInfo{{ID: "a2", Token: "t2"}},
			},
		},
	})

	chatResp, err := http.Post(edge.URL+"/v1/chat/completions", "application/json", strings.NewReader(`{"model":"oro/test-model","messages":[{"role":"user","content":"ping"}]}`))
	if err != nil {
		t.Fatalf("chat request failed: %v", err)
	}
	_, _ = io.ReadAll(chatResp.Body)
	_ = chatResp.Body.Close()
	if chatResp.Header.Get("X-9R-Edge") != "go-fastpath" {
		t.Fatalf("expected go-fastpath, got %q", chatResp.Header.Get("X-9R-Edge"))
	}

	resp2, err := http.Get(edge.URL + "/__go_health")
	if err != nil {
		t.Fatalf("GET /__go_health (2) failed: %v", err)
	}
	var h2 healthResponse
	if err := json.NewDecoder(resp2.Body).Decode(&h2); err != nil {
		t.Fatalf("decode health (2) failed: %v", err)
	}
	_ = resp2.Body.Close()

	if !h2.OK || h2.Phase != 3 {
		t.Fatalf("expected ok=true phase=3, got %+v", h2)
	}
	if !h2.SnapshotReady || h2.SnapshotProviders != 2 {
		t.Fatalf("expected snapshotReady=true providers=2, got %+v", h2)
	}
	if h2.SnapshotAgeSec < 4 {
		t.Fatalf("expected snapshotAgeSec >= 4, got %d", h2.SnapshotAgeSec)
	}
	if h2.FastPathHits != 1 || h2.FastPathFallbacks != 0 {
		t.Fatalf("expected fastPathHits=1 fastPathFallbacks=0, got %+v", h2)
	}
}

func TestFastPathBlockedIPFallsBackToNode(t *testing.T) {
	var upstreamHits atomic.Int32
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"ok-fast"}`))
	}))
	defer mockUpstream.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":"ip_blocked"}}`))
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: true,
		ApiKeys: map[string]ApiKeyInfo{
			"sk-key-1": {
				ID:         "k1",
				Name:       "main",
				IsActive:   true,
				BlockedIPs: []string{"198.51.100.7"},
			},
		},
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockUpstream.URL,
				Accounts: []AccountInfo{{ID: "a1", Token: "t1"}},
			},
		},
	})

	body := `{"model":"oro/test-model","messages":[{"role":"user","content":"hi"}]}`

	// 1. Blocked IP via X-Real-IP -> must fall back to Node (403), NOT hit direct upstream.
	reqBlocked, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(body))
	reqBlocked.Header.Set("Content-Type", "application/json")
	reqBlocked.Header.Set("Authorization", "Bearer sk-key-1")
	reqBlocked.Header.Set("X-Real-IP", "198.51.100.7")
	resp1, err := http.DefaultClient.Do(reqBlocked)
	if err != nil {
		t.Fatalf("blocked IP request failed: %v", err)
	}
	_ = resp1.Body.Close()
	if resp1.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 from Node for blocked IP, got %d", resp1.StatusCode)
	}
	if upstreamHits.Load() != 0 {
		t.Fatalf("expected 0 direct upstream hits for blocked IP, got %d", upstreamHits.Load())
	}

	// 2. Unblocked IP -> succeeds on fast-path.
	reqAllowed, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(body))
	reqAllowed.Header.Set("Content-Type", "application/json")
	reqAllowed.Header.Set("Authorization", "Bearer sk-key-1")
	reqAllowed.Header.Set("X-Real-IP", "198.51.100.8")
	resp2, err := http.DefaultClient.Do(reqAllowed)
	if err != nil {
		t.Fatalf("allowed IP request failed: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || resp2.Header.Get("X-9R-Edge") != "go-fastpath" {
		t.Fatalf("expected 200 go-fastpath for unblocked IP, got %d (%s)", resp2.StatusCode, resp2.Header.Get("X-9R-Edge"))
	}
}

func TestFastPathRequireApiKeyFalseStillEnforcesKeyAndRemoteAuth(t *testing.T) {
	var upstreamHits atomic.Int32
	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"fast"}`))
	}))
	defer mockUpstream.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"handledBy":"node"}`))
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		ApiKeys: map[string]ApiKeyInfo{
			"sk-restricted": {
				ID:         "k-res",
				IsActive:   true,
				Restricted: true,
			},
		},
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockUpstream.URL,
				Accounts: []AccountInfo{{ID: "a1", Token: "t1"}},
			},
		},
	})

	body := `{"model":"oro/test-model","messages":[{"role":"user","content":"hi"}]}`

	// 1. Restricted key sent via x-goog-api-key while requireApiKey=false -> MUST fall back to Node.
	req1, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(body))
	req1.Header.Set("Content-Type", "application/json")
	req1.Header.Set("x-goog-api-key", "sk-restricted")
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("req1 failed: %v", err)
	}
	_ = resp1.Body.Close()
	if resp1.Header.Get("X-9R-Edge") != "go-phase1" {
		t.Fatalf("expected restricted key to fall back to Node even when requireApiKey=false, got %q", resp1.Header.Get("X-9R-Edge"))
	}

	// 2. Unauthenticated remote (proxied) request while requireApiKey=false -> MUST fall back to Node.
	req2, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Forwarded-For", "203.0.113.55")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("req2 failed: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.Header.Get("X-9R-Edge") != "go-phase1" {
		t.Fatalf("expected remote unauth request to fall back to Node, got %q", resp2.Header.Get("X-9R-Edge"))
	}
	if upstreamHits.Load() != 0 {
		t.Fatalf("expected 0 direct upstream hits, got %d", upstreamHits.Load())
	}
}

func TestFastPathUsageTelemetrySSEAndJSON(t *testing.T) {
	var (
		mu             sync.Mutex
		gotAcceptEnc   string
		receivedEvents []UsageEvent
	)

	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		gotAcceptEnc = r.Header.Get("Accept-Encoding")
		mu.Unlock()

		var reqMap map[string]any
		_ = json.NewDecoder(r.Body).Decode(&reqMap)
		w.Header().Set("Connection", "keep-alive, X-Custom-Hop")
		w.Header().Set("X-Custom-Hop", "must-strip")

		if stream, _ := reqMap["stream"].(bool); stream {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			flusher := w.(http.Flusher)
			_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
			flusher.Flush()
			_, _ = fmt.Fprint(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":34}}\n\n")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			flusher.Flush()
			return
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"cmpl-1","usage":{"prompt_tokens":50,"completion_tokens":75}}`))
	}))
	defer mockUpstream.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/internal/go-usage" {
			var batch struct {
				Events []UsageEvent `json:"events"`
			}
			if err := json.NewDecoder(r.Body).Decode(&batch); err == nil {
				mu.Lock()
				receivedEvents = append(receivedEvents, batch.Events...)
				mu.Unlock()
			}
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: true,
		ApiKeys: map[string]ApiKeyInfo{
			"sk-telemetry": {ID: "kid-9", Name: "tel", IsActive: true},
		},
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockUpstream.URL,
				Accounts: []AccountInfo{{ID: "conn-42", Name: "acct", Token: "t1"}},
			},
		},
	})

	ctx, cancel := context.WithCancel(context.Background())
	comp.FastPath.StartUsageBatcher(ctx)

	// 1. Streaming SSE request
	reqSSE, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(`{"model":"oro/m1","stream":true,"messages":[{"role":"user","content":"a"}]}`))
	reqSSE.Header.Set("Content-Type", "application/json")
	reqSSE.Header.Set("Authorization", "Bearer sk-telemetry")
	reqSSE.Header.Set("User-Agent", "test-agent/1.0")
	respSSE, err := http.DefaultClient.Do(reqSSE)
	if err != nil {
		t.Fatalf("SSE request failed: %v", err)
	}
	_, _ = io.ReadAll(respSSE.Body)
	_ = respSSE.Body.Close()
	if respSSE.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("expected CORS Access-Control-Allow-Origin=*, got %q", respSSE.Header.Get("Access-Control-Allow-Origin"))
	}
	if respSSE.Header.Get("X-Custom-Hop") != "" {
		t.Fatalf("expected Connection-listed hop header X-Custom-Hop stripped, got %q", respSSE.Header.Get("X-Custom-Hop"))
	}

	// 2. Non-streaming JSON request
	reqJSON, _ := http.NewRequest(http.MethodPost, edge.URL+"/v1/chat/completions", strings.NewReader(`{"model":"oro/m2","stream":false,"messages":[{"role":"user","content":"b"}]}`))
	reqJSON.Header.Set("Content-Type", "application/json")
	reqJSON.Header.Set("Authorization", "Bearer sk-telemetry")
	respJSON, err := http.DefaultClient.Do(reqJSON)
	if err != nil {
		t.Fatalf("JSON request failed: %v", err)
	}
	_, _ = io.ReadAll(respJSON.Body)
	_ = respJSON.Body.Close()

	// Cancel context to force immediate flush of queued usage batch.
	cancel()

	waitForCondition(t, 3*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(receivedEvents) == 2
	}, "2 usage events flushed to /api/internal/go-usage")

	mu.Lock()
	defer mu.Unlock()
	if gotAcceptEnc != "identity" {
		t.Fatalf("expected Accept-Encoding=identity sent to upstream, got %q", gotAcceptEnc)
	}
	ev1, ev2 := receivedEvents[0], receivedEvents[1]
	if ev1.ConnectionID != "conn-42" || ev1.ApiKey != "sk-telemetry" || ev1.ApiKeyID != "kid-9" || ev1.IP == "" || ev1.UserAgent != "test-agent/1.0" {
		t.Fatalf("unexpected SSE usage metadata: %+v", ev1)
	}
	if ev1.PromptTokens != 12 || ev1.CompletionTokens != 34 {
		t.Fatalf("expected SSE tokens 12/34, got %d/%d", ev1.PromptTokens, ev1.CompletionTokens)
	}
	if ev2.ConnectionID != "conn-42" || ev2.PromptTokens != 50 || ev2.CompletionTokens != 75 {
		t.Fatalf("expected JSON tokens 50/75 and conn-42, got %+v", ev2)
	}
}

func TestFastPathComboFailoverAndMetrics(t *testing.T) {
	var (
		model1Hits atomic.Int32
		model2Hits atomic.Int32
		nodeHits   atomic.Int32
	)

	mockProv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		model1Hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"rate_limited"}`))
	}))
	defer mockProv1.Close()

	mockProv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		model2Hits.Add(1)
		// Sleep >50ms so durationSec > 0.05 and TPS is computed.
		time.Sleep(65 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"combo-ok","usage":{"prompt_tokens":15,"completion_tokens":40}}`))
	}))
	defer mockProv2.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nodeHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockProv1.URL,
				Accounts: []AccountInfo{{ID: "a1", Name: "or1", Token: "t1"}},
			},
			"kc": {
				ID:       "kilocode",
				BaseURL:  mockProv2.URL,
				Accounts: []AccountInfo{{ID: "a2", Name: "kc1", Token: "t2"}},
			},
		},
		Combos: map[string]ComboInfo{
			"Free-Auto": {
				Name:     "Free-Auto",
				Models:   []string{"oro/deepseek/deepseek-r1:free", "kc/kilo-auto/free"},
				Strategy: "fallback",
			},
		},
	})

	resp, err := http.Post(
		edge.URL+"/v1/chat/completions",
		"application/json",
		strings.NewReader(`{"model":"free-auto","messages":[{"role":"user","content":"hello combo"}]}`),
	)
	if err != nil {
		t.Fatalf("combo request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from combo failover, got %d (body=%s)", resp.StatusCode, string(body))
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-fastpath-combo" {
		t.Fatalf("expected X-9R-Edge=go-fastpath-combo, got %q", got)
	}
	if !strings.Contains(string(body), `"combo-ok"`) {
		t.Fatalf("unexpected response body: %s", string(body))
	}
	if model1Hits.Load() != 1 || model2Hits.Load() != 1 || nodeHits.Load() != 0 {
		t.Fatalf("expected model1=1 model2=1 node=0, got %d/%d/%d", model1Hits.Load(), model2Hits.Load(), nodeHits.Load())
	}

	healthResp, err := http.Get(edge.URL + "/__go_health")
	if err != nil {
		t.Fatalf("GET /__go_health failed: %v", err)
	}
	var h healthResponse
	if err := json.NewDecoder(healthResp.Body).Decode(&h); err != nil {
		t.Fatalf("decode health failed: %v", err)
	}
	_ = healthResp.Body.Close()

	if h.Phase != 3 {
		t.Fatalf("expected phase=3, got %d", h.Phase)
	}
	if h.ComboFastPathHits != 1 || h.FastPathHits != 1 {
		t.Fatalf("expected comboFastPathHits=1 fastPathHits=1, got %d/%d", h.ComboFastPathHits, h.FastPathHits)
	}
	if h.SnapshotCombos != 1 {
		t.Fatalf("expected snapshotCombos=1, got %d", h.SnapshotCombos)
	}
	if h.AvgLatencyMs <= 0 || h.AvgTps <= 0 || h.MetricsSamples != 1 {
		t.Fatalf("expected non-zero avgLatencyMs/avgTps and metricsSamples=1, got lat=%v tps=%v samples=%d", h.AvgLatencyMs, h.AvgTps, h.MetricsSamples)
	}
	if len(h.HourlyUTC) != 24 {
		t.Fatalf("expected 24 hourlyUtc buckets, got %d", len(h.HourlyUTC))
	}
}

func TestFastPathMultiAccountFailover(t *testing.T) {
	var (
		mu          sync.Mutex
		seenTokens  []string
		nodeHits    atomic.Int32
	)

	mockUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		mu.Lock()
		seenTokens = append(seenTokens, auth)
		mu.Unlock()

		if auth == "Bearer tok-1" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"account_1_rate_limited"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"ok-from-acc2","usage":{"prompt_tokens":5,"completion_tokens":10}}`))
	}))
	defer mockUpstream.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nodeHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:      "openrouter",
				BaseURL: mockUpstream.URL,
				Accounts: []AccountInfo{
					{ID: "a1", Name: "acct1", Token: "tok-1"},
					{ID: "a2", Name: "acct2", Token: "tok-2"},
				},
			},
		},
	})

	resp, err := http.Post(
		edge.URL+"/v1/chat/completions",
		"application/json",
		strings.NewReader(`{"model":"oro/deepseek/r1:free","messages":[{"role":"user","content":"failover acct"}]}`),
	)
	if err != nil {
		t.Fatalf("multi-account request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after multi-account failover, got %d (body=%s)", resp.StatusCode, string(body))
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-fastpath" {
		t.Fatalf("expected X-9R-Edge=go-fastpath, got %q", got)
	}
	if !strings.Contains(string(body), `"ok-from-acc2"`) {
		t.Fatalf("expected response from account #2, got %s", string(body))
	}
	if nodeHits.Load() != 0 {
		t.Fatalf("expected 0 Node hits, got %d", nodeHits.Load())
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seenTokens) != 2 || seenTokens[0] != "Bearer tok-1" || seenTokens[1] != "Bearer tok-2" {
		t.Fatalf("expected attempts [Bearer tok-1, Bearer tok-2], got %v", seenTokens)
	}
}

func TestFastPathComboRespectsNonOpenAIOrder(t *testing.T) {
	var (
		oroHits  atomic.Int32
		nodeHits atomic.Int32
	)

	mockOro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		oroHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer mockOro.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nodeHits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"handledBy":"node-combo-order"}`))
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter",
				BaseURL:  mockOro.URL,
				Accounts: []AccountInfo{{ID: "a1", Token: "t1"}},
			},
		},
		Combos: map[string]ComboInfo{
			"mixed-combo": {
				Name:     "mixed-combo",
				Models:   []string{"oc/big-pickle", "oro/deepseek/r1:free"},
				Strategy: "fallback",
			},
		},
	})

	resp, err := http.Post(
		edge.URL+"/v1/chat/completions",
		"application/json",
		strings.NewReader(`{"model":"mixed-combo","messages":[{"role":"user","content":"respect order"}]}`),
	)
	if err != nil {
		t.Fatalf("mixed combo request failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 from Node fallback, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("X-9R-Edge"); got != "go-phase1" {
		t.Fatalf("expected X-9R-Edge=go-phase1, got %q", got)
	}
	if !strings.Contains(string(body), `"node-combo-order"`) {
		t.Fatalf("expected Node response, got %s", string(body))
	}
	if oroHits.Load() != 0 || nodeHits.Load() != 1 {
		t.Fatalf("expected oroHits=0 nodeHits=1, got %d/%d", oroHits.Load(), nodeHits.Load())
	}
}

func waitForCondition(t *testing.T, timeout time.Duration, cond func() bool, desc string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", desc)
}

func TestPrewarmerWarmsActiveHosts(t *testing.T) {
	var headHits atomic.Int64
	mockOrigin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead {
			headHits.Add(1)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer mockOrigin.Close()

	mockNode := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer mockNode.Close()

	edge, comp := startTestEdgeFull(t, mockNode.URL, "secret", 16, 5000)
	// Replace prewarmer with enabled instance using the shared DirectTransport.
	comp.Snapshots.Store(&Snapshot{
		GeneratedAt:   time.Now().UnixMilli(),
		RequireApiKey: false,
		Providers: map[string]ProviderInfo{
			"oro": {
				ID:       "openrouter-oauth",
				BaseURL:  mockOrigin.URL + "/api/v1/chat/completions",
				Accounts: []AccountInfo{{ID: "a1", Token: "t1"}},
			},
			"openrouter": {
				ID:       "openrouter",
				BaseURL:  mockOrigin.URL + "/api/v1/chat/completions",
				Accounts: []AccountInfo{{ID: "a2", Token: "t2"}},
			},
		},
	})

	pw := NewPrewarmer(comp.Snapshots, comp.FastPath.DirectTransport(), true, 30*time.Second)
	warmed := pw.RunOnce(context.Background())
	if warmed != 1 {
		t.Fatalf("expected 1 deduplicated warmed host, got %d", warmed)
	}
	if headHits.Load() != 1 {
		t.Fatalf("expected 1 HEAD probe, got %d", headHits.Load())
	}
	stats := pw.Stats()
	if !stats.Enabled || stats.WarmedHosts != 1 || stats.Cycles != 1 || stats.Errors != 0 {
		t.Fatalf("unexpected prewarm stats: %+v", stats)
	}

	// Verify /__go_health exposes prewarm field cleanly.
	resp, err := http.Get(edge.URL + "/__go_health")
	if err != nil {
		t.Fatalf("health request failed: %v", err)
	}
	defer resp.Body.Close()
	var h map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&h); err != nil {
		t.Fatalf("decode health failed: %v", err)
	}
	if _, ok := h["prewarm"]; !ok {
		t.Fatalf("expected prewarm section in /__go_health, got %+v", h)
	}
}
