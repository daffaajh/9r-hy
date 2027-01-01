package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	fastPathEdgeHeaderValue      = "go-fastpath"
	fastPathComboEdgeHeaderValue = "go-fastpath-combo"
	maxFastPathBodyBytes         = 8 * 1024 * 1024 // 8 MB
	maxAccountFailoverAttempts   = 3
	unsupportedProxyMarker       = "__unsupported_proxy__"
	usageEndpointPath            = "/api/internal/go-usage"
	usageChannelCapacity         = 512
	usageBatchSize               = 20
	usageFlushInterval           = 2 * time.Second
)

// UsageEvent represents a single fast-path completion recorded asynchronously.
type UsageEvent struct {
	Timestamp        int64  `json:"timestamp"`
	Provider         string `json:"provider"`
	Model            string `json:"model"`
	RawModel         string `json:"rawModel"`
	ConnectionID     string `json:"connectionId"`
	AccountName      string `json:"accountName"`
	ApiKey           string `json:"apiKey,omitempty"`
	ApiKeyID         string `json:"apiKeyId,omitempty"`
	ApiKeyName       string `json:"apiKeyName,omitempty"`
	IP               string `json:"ip,omitempty"`
	UserAgent        string `json:"userAgent,omitempty"`
	PromptTokens     int    `json:"promptTokens"`
	CompletionTokens int    `json:"completionTokens"`
	Status           int    `json:"status"`
	DurationMS       int64  `json:"durationMs"`
	BytesOut         int64  `json:"bytesOut"`
}

// FastPathStats holds atomic counters for /__go_health.
type FastPathStats struct {
	Hits      int64
	ComboHits int64
	Fallbacks int64
}

// FastPathHandler routes eligible POST /v1/chat/completions directly to
// OpenAI-compatible upstream providers, falling back transparently to Node
// whenever advanced logic or failover is required.
type FastPathHandler struct {
	snapshots       *SnapshotClient
	usageEndpoint   string
	secret          string
	directTransport *http.Transport
	proxyTransports sync.Map // proxyURL (string) -> *http.Transport
	rrCounters      sync.Map // providerKey (string) -> *atomic.Uint64

	hits      atomic.Int64
	comboHits atomic.Int64
	fallbacks atomic.Int64
	metrics   *MetricsTracker

	usageCh     chan UsageEvent
	usageClient *http.Client
}

// NewFastPathHandler constructs a FastPathHandler with tuned HTTP transports.
func NewFastPathHandler(snapshots *SnapshotClient, upstreamURL, secret string) *FastPathHandler {
	base := strings.TrimRight(upstreamURL, "/")
	return &FastPathHandler{
		snapshots:       snapshots,
		usageEndpoint:   base + usageEndpointPath,
		secret:          secret,
		directTransport: newDirectUpstreamTransport(nil),
		metrics:         NewMetricsTracker(),
		usageCh:         make(chan UsageEvent, usageChannelCapacity),
		usageClient: &http.Client{
			Timeout: 5 * time.Second,
		},
	}
}

// DirectTransport exposes the shared direct http.Transport so the keep-alive
// pre-warmer warms the exact same TLS connection pool used by fast-path requests.
func (h *FastPathHandler) DirectTransport() *http.Transport {
	return h.directTransport
}

func newDirectUpstreamTransport(proxyFunc func(*http.Request) (*url.URL, error)) *http.Transport {
	return &http.Transport{
		Proxy: proxyFunc,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:          512,
		MaxIdleConnsPerHost:   512,
		IdleConnTimeout:       90 * time.Second,
		DisableCompression:    true,
		ResponseHeaderTimeout: 0,
		ForceAttemptHTTP2:     false,
	}
}

// Stats returns atomic fast-path hit and fallback counters.
func (h *FastPathHandler) Stats() FastPathStats {
	return FastPathStats{
		Hits:      h.hits.Load(),
		ComboHits: h.comboHits.Load(),
		Fallbacks: h.fallbacks.Load(),
	}
}

// Metrics returns the rolling latency/TPS and hourly UTC summary.
func (h *FastPathHandler) Metrics() MetricsSummary {
	return h.metrics.Summary()
}

// StartUsageBatcher runs the non-blocking background telemetry flusher until ctx is canceled.
func (h *FastPathHandler) StartUsageBatcher(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(usageFlushInterval)
		defer ticker.Stop()

		batch := make([]UsageEvent, 0, usageBatchSize)
		flush := func() {
			if len(batch) == 0 {
				return
			}
			toSend := make([]UsageEvent, len(batch))
			copy(toSend, batch)
			batch = batch[:0]
			h.sendUsageBatch(toSend)
		}

		for {
			select {
			case <-ctx.Done():
				// Drain any queued events without blocking.
				for {
					select {
					case ev := <-h.usageCh:
						batch = append(batch, ev)
						if len(batch) >= usageBatchSize {
							flush()
						}
					default:
						flush()
						return
					}
				}
			case ev := <-h.usageCh:
				batch = append(batch, ev)
				if len(batch) >= usageBatchSize {
					flush()
				}
			case <-ticker.C:
				flush()
			}
		}
	}()
}

func (h *FastPathHandler) enqueueUsage(ev UsageEvent) {
	select {
	case h.usageCh <- ev:
	default:
		// Channel full: drop gracefully so we never block request goroutines.
	}
}

func (h *FastPathHandler) sendUsageBatch(events []UsageEvent) {
	if len(events) == 0 || h.usageEndpoint == "" {
		return
	}
	payload, err := json.Marshal(struct {
		Events []UsageEvent `json:"events"`
	}{Events: events})
	if err != nil {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.usageEndpoint, bytes.NewReader(payload))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if h.secret != "" {
		req.Header.Set(snapshotSecretHeader, h.secret)
	}

	resp, err := h.usageClient.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
}

// TryHandle attempts to serve POST /v1/chat/completions directly from Go.
// Returns true if the response was written (or client disconnected); returns false
// with r.Body intact if the request should fall back to Node.
func (h *FastPathHandler) TryHandle(w http.ResponseWriter, r *http.Request) bool {
	snap := h.snapshots.Get()
	if snap == nil {
		return false
	}

	origBody := r.Body
	if origBody == nil {
		return false
	}

	// Read up to 8MB + 1 byte to detect oversized payloads without OOM.
	rawBody, err := io.ReadAll(io.LimitReader(origBody, maxFastPathBodyBytes+1))
	if err != nil {
		r.Body = &multiReadCloser{
			Reader: io.MultiReader(bytes.NewReader(rawBody), origBody),
			Closer: origBody,
		}
		return false
	}
	if len(rawBody) > maxFastPathBodyBytes {
		r.Body = &multiReadCloser{
			Reader: io.MultiReader(bytes.NewReader(rawBody), origBody),
			Closer: origBody,
		}
		return false
	}
	_ = origBody.Close()

	restoreBody := func() {
		r.Body = io.NopCloser(bytes.NewReader(rawBody))
		r.ContentLength = int64(len(rawBody))
		r.TransferEncoding = nil
		r.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(rawBody)), nil
		}
	}

	// Always validate presented API keys (even when requireApiKey is false),
	// and never allow unauthenticated remote requests to bypass dashboardGuard.js.
	clientIP := resolveRealClientIP(r)
	apiKey := extractClientAPIKey(r)
	var keyInfo ApiKeyInfo
	if apiKey != "" {
		info, ok := snap.ApiKeys[apiKey]
		if !ok || !info.IsActive || info.Restricted || info.HasLimit ||
			isKeyExpired(info.ExpiresAt) || isIPBlockedForKey(clientIP, info.BlockedIPs) {
			restoreBody()
			return false
		}
		keyInfo = info
	} else if snap.RequireApiKey || !isDirectLocalRequest(r) {
		restoreBody()
		return false
	}

	// Parse JSON body as raw fields so all untouched fields are preserved verbatim.
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(rawBody, &payload); err != nil || payload == nil {
		restoreBody()
		return false
	}

	rawModel, ok := payload["model"]
	if !ok {
		restoreBody()
		return false
	}
	var modelStr string
	if err := json.Unmarshal(rawModel, &modelStr); err != nil || modelStr == "" {
		restoreBody()
		return false
	}

	// Multimodal messages must go through Node (Vision / Capacity Adapter).
	if rawMsgs, exists := payload["messages"]; exists && hasMultimodalMessages(rawMsgs) {
		restoreBody()
		return false
	}

	prefix, modelID, hasSlash := strings.Cut(modelStr, "/")
	if !hasSlash {
		return h.tryHandleCombo(w, r, snap, payload, modelStr, apiKey, keyInfo, clientIP, restoreBody)
	}
	if prefix == "" || modelID == "" {
		restoreBody()
		return false
	}

	providerKey := strings.ToLower(strings.TrimSpace(prefix))
	prov, ok := snap.Providers[providerKey]
	if !ok || prov.BaseURL == "" || len(prov.Accounts) == 0 {
		restoreBody()
		return false
	}

	start := time.Now()
	res := h.tryProviderWithFailover(r, providerKey, prov, modelID, payload)
	if res.clientDisconnected {
		return true
	}
	if res.resp == nil {
		if res.hadFailure {
			h.fallbacks.Add(1)
		}
		restoreBody()
		return false
	}

	h.finishFastPathResponse(w, r, res.resp, start, fastPathEdgeHeaderValue, false, providerKey, prov, modelID, modelStr, res.account, apiKey, keyInfo, clientIP)
	return true
}

type providerAttemptResult struct {
	resp               *http.Response
	account            AccountInfo
	attempted          int
	hadFailure         bool
	clientDisconnected bool
}

func (h *FastPathHandler) tryHandleCombo(
	w http.ResponseWriter,
	r *http.Request,
	snap *Snapshot,
	payload map[string]json.RawMessage,
	rawModel string,
	apiKey string,
	keyInfo ApiKeyInfo,
	clientIP string,
	restoreBody func(),
) bool {
	comboKey := strings.ToLower(strings.TrimSpace(rawModel))
	combo, ok := snap.Combos[comboKey]
	if !ok || len(combo.Models) == 0 {
		restoreBody()
		return false
	}

	strategy := strings.ToLower(strings.TrimSpace(combo.Strategy))
	if strategy == "fusion" || strategy == "smart" {
		restoreBody()
		return false
	}

	start := time.Now()
	hadFailure := false

	for _, entry := range combo.Models {
		cPrefix, cModelID, cHasSlash := strings.Cut(strings.TrimSpace(entry), "/")
		if !cHasSlash || cPrefix == "" || cModelID == "" {
			if hadFailure {
				h.fallbacks.Add(1)
			}
			restoreBody()
			return false
		}

		providerKey := strings.ToLower(strings.TrimSpace(cPrefix))
		prov, exists := snap.Providers[providerKey]
		if !exists || prov.BaseURL == "" || len(prov.Accounts) == 0 {
			// Respect combo priority order: fall back immediately to Node for non-OpenAI / unknown providers.
			if hadFailure {
				h.fallbacks.Add(1)
			}
			restoreBody()
			return false
		}

		res := h.tryProviderWithFailover(r, providerKey, prov, cModelID, payload)
		if res.clientDisconnected {
			return true
		}
		if res.resp != nil {
			if res.resp.StatusCode >= 200 && res.resp.StatusCode < 300 {
				h.finishFastPathResponse(w, r, res.resp, start, fastPathComboEdgeHeaderValue, true, providerKey, prov, cModelID, rawModel, res.account, apiKey, keyInfo, clientIP)
				return true
			}
			_, _ = io.Copy(io.Discard, io.LimitReader(res.resp.Body, 4096))
			_ = res.resp.Body.Close()
			h.fallbacks.Add(1)
			restoreBody()
			return false
		}

		if res.attempted == 0 {
			// No eligible accounts on this provider (e.g. unsupported proxy) -> preserve order via Node.
			if hadFailure {
				h.fallbacks.Add(1)
			}
			restoreBody()
			return false
		}
		if res.hadFailure {
			hadFailure = true
		}
	}

	if hadFailure {
		h.fallbacks.Add(1)
	}
	restoreBody()
	return false
}

func (h *FastPathHandler) tryProviderWithFailover(
	r *http.Request,
	providerKey string,
	prov ProviderInfo,
	modelID string,
	payload map[string]json.RawMessage,
) providerAttemptResult {
	modelBytes, err := json.Marshal(modelID)
	if err != nil {
		return providerAttemptResult{}
	}
	payload["model"] = modelBytes
	rewrittenBody, err := json.Marshal(payload)
	if err != nil {
		return providerAttemptResult{}
	}

	numAccounts := len(prov.Accounts)
	if numAccounts == 0 {
		return providerAttemptResult{}
	}
	maxAttempts := numAccounts
	if maxAttempts > maxAccountFailoverAttempts {
		maxAttempts = maxAccountFailoverAttempts
	}

	startOffset := h.nextAccountOffset(providerKey, numAccounts)
	var result providerAttemptResult

	for i := 0; i < numAccounts && result.attempted < maxAttempts; i++ {
		account := prov.Accounts[(startOffset+i)%numAccounts]
		if account.ProxyURL == unsupportedProxyMarker || account.Token == "" {
			continue
		}
		transport, ok := h.transportForProxy(account.ProxyURL)
		if !ok {
			continue
		}

		upReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, prov.BaseURL, bytes.NewReader(rewrittenBody))
		if err != nil {
			continue
		}
		upReq.Header.Set("Content-Type", "application/json")
		upReq.Header.Set("Accept-Encoding", "identity")
		upReq.Header.Set("Authorization", "Bearer "+account.Token)
		for k, v := range prov.Headers {
			if k != "" {
				upReq.Header.Set(k, v)
			}
		}
		for k, v := range account.ExtraHeaders {
			if k != "" {
				upReq.Header.Set(k, v)
			}
		}

		result.attempted++
		upResp, err := transport.RoundTrip(upReq)
		if err != nil {
			if r.Context().Err() != nil {
				result.clientDisconnected = true
				return result
			}
			result.hadFailure = true
			continue
		}

		if shouldFallbackStatus(upResp.StatusCode) {
			_, _ = io.Copy(io.Discard, io.LimitReader(upResp.Body, 4096))
			_ = upResp.Body.Close()
			result.hadFailure = true
			continue
		}

		result.resp = upResp
		result.account = account
		return result
	}

	return result
}

func (h *FastPathHandler) finishFastPathResponse(
	w http.ResponseWriter,
	r *http.Request,
	upResp *http.Response,
	start time.Time,
	edgeHeader string,
	isCombo bool,
	providerKey string,
	prov ProviderInfo,
	modelID string,
	rawModel string,
	account AccountInfo,
	apiKey string,
	keyInfo ApiKeyInfo,
	clientIP string,
) {
	defer upResp.Body.Close()

	// Copy non-hop-by-hop headers, ensure CORS header, and stamp edge header.
	copyResponseHeaders(w.Header(), upResp.Header)
	if w.Header().Get("Access-Control-Allow-Origin") == "" {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	w.Header().Set(edgeHeaderName, edgeHeader)
	w.WriteHeader(upResp.StatusCode)

	flusher, _ := w.(http.Flusher)
	isSSE := strings.Contains(strings.ToLower(upResp.Header.Get("Content-Type")), "text/event-stream")
	bytesOut, promptTokens, completionTokens := streamWithImmediateFlushAndUsage(w, upResp.Body, flusher, isSSE)

	elapsed := time.Since(start)
	latencyMs := float64(elapsed.Microseconds()) / 1000.0
	h.metrics.Record(latencyMs, completionTokens, elapsed.Seconds())

	h.hits.Add(1)
	if isCombo {
		h.comboHits.Add(1)
	}

	provID := prov.ID
	if provID == "" {
		provID = providerKey
	}
	h.enqueueUsage(UsageEvent{
		Timestamp:        time.Now().UnixMilli(),
		Provider:         provID,
		Model:            modelID,
		RawModel:         rawModel,
		ConnectionID:     account.ID,
		AccountName:      account.Name,
		ApiKey:           apiKey,
		ApiKeyID:         keyInfo.ID,
		ApiKeyName:       keyInfo.Name,
		IP:               clientIP,
		UserAgent:        r.UserAgent(),
		PromptTokens:     promptTokens,
		CompletionTokens: completionTokens,
		Status:           upResp.StatusCode,
		DurationMS:       elapsed.Milliseconds(),
		BytesOut:         bytesOut,
	})
}

func (h *FastPathHandler) nextAccountOffset(providerKey string, n int) int {
	if n <= 1 {
		return 0
	}
	val, ok := h.rrCounters.Load(providerKey)
	if !ok {
		actual, _ := h.rrCounters.LoadOrStore(providerKey, &atomic.Uint64{})
		val = actual
	}
	counter := val.(*atomic.Uint64)
	idx := counter.Add(1) - 1
	return int(idx % uint64(n))
}

func (h *FastPathHandler) transportForProxy(proxyURL string) (*http.Transport, bool) {
	trimmed := strings.TrimSpace(proxyURL)
	if trimmed == "" {
		return h.directTransport, true
	}
	if existing, ok := h.proxyTransports.Load(trimmed); ok {
		return existing.(*http.Transport), true
	}

	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, false
	}

	tr := newDirectUpstreamTransport(http.ProxyURL(parsed))
	actual, _ := h.proxyTransports.LoadOrStore(trimmed, tr)
	return actual.(*http.Transport), true
}

func extractClientAPIKey(r *http.Request) string {
	auth := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
		return strings.TrimSpace(auth[7:])
	}
	if key := strings.TrimSpace(r.Header.Get("x-api-key")); key != "" {
		return key
	}
	if key := strings.TrimSpace(r.Header.Get("x-goog-api-key")); key != "" {
		return key
	}
	if r.URL != nil {
		if key := strings.TrimSpace(r.URL.Query().Get("key")); key != "" {
			return key
		}
	}
	return ""
}

func isIPBlockedForKey(clientIP string, blockedIPs []string) bool {
	if len(blockedIPs) == 0 {
		return false
	}
	trimmed := strings.TrimSpace(clientIP)
	if trimmed == "" {
		// Fail safe to Node if key has blocked IPs and client IP is unknown.
		return true
	}
	normClient := normalizeIPForCompare(trimmed)
	for _, b := range blockedIPs {
		if normalizeIPForCompare(b) == normClient {
			return true
		}
	}
	return false
}

func normalizeIPForCompare(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(s, "::ffff:") {
		s = s[7:]
	}
	return s
}

func isKeyExpired(expiresAt string) bool {
	trimmed := strings.TrimSpace(expiresAt)
	if trimmed == "" {
		return false
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, trimmed); err == nil {
			return time.Now().After(t)
		}
	}
	// Unparseable expiry -> fail safe to Node.
	return true
}

func hasMultimodalMessages(rawMsgs json.RawMessage) bool {
	if len(rawMsgs) == 0 {
		return false
	}
	var msgs []struct {
		Content json.RawMessage `json:"content"`
	}
	if err := json.Unmarshal(rawMsgs, &msgs); err != nil {
		return true
	}
	for _, m := range msgs {
		trimmed := bytes.TrimSpace(m.Content)
		if len(trimmed) == 0 || trimmed[0] == '"' || bytes.Equal(trimmed, []byte("null")) {
			continue
		}
		if trimmed[0] == '[' {
			var parts []map[string]json.RawMessage
			if err := json.Unmarshal(trimmed, &parts); err != nil {
				return true
			}
			for _, part := range parts {
				if rawType, ok := part["type"]; ok {
					var typ string
					if err := json.Unmarshal(rawType, &typ); err == nil {
						switch strings.ToLower(typ) {
						case "image_url", "input_audio", "audio", "video", "file", "image":
							return true
						}
					}
				}
				for _, key := range []string{"image_url", "input_audio", "audio", "video", "file"} {
					if _, exists := part[key]; exists {
						return true
					}
				}
			}
		}
	}
	return false
}

func shouldFallbackStatus(status int) bool {
	switch status {
	case http.StatusUnauthorized,
		http.StatusForbidden,
		http.StatusTooManyRequests,
		http.StatusInternalServerError,
		http.StatusBadGateway,
		http.StatusServiceUnavailable,
		http.StatusGatewayTimeout:
		return true
	default:
		return false
	}
}

func copyResponseHeaders(dst, src http.Header) {
	// RFC 7230 §6.1: strip any header names listed inside Connection headers too.
	var connTokens map[string]struct{}
	if connVals := src.Values("Connection"); len(connVals) > 0 {
		connTokens = make(map[string]struct{})
		for _, v := range connVals {
			for _, field := range strings.Split(v, ",") {
				if f := strings.ToLower(strings.TrimSpace(field)); f != "" {
					connTokens[f] = struct{}{}
				}
			}
		}
	}
	for k, vals := range src {
		if isHopByHopHeader(k) {
			continue
		}
		if connTokens != nil {
			if _, listed := connTokens[strings.ToLower(k)]; listed {
				continue
			}
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

func isHopByHopHeader(name string) bool {
	switch strings.ToLower(name) {
	case "connection",
		"keep-alive",
		"proxy-authenticate",
		"proxy-authorization",
		"te",
		"trailer",
		"trailers",
		"transfer-encoding",
		"upgrade":
		return true
	default:
		return false
	}
}

const (
	maxNonStreamUsageCaptureBytes = 512 * 1024
	maxSSELineBufferBytes         = 128 * 1024
)

type usagePayload struct {
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
		InputTokens      int `json:"input_tokens"`
		OutputTokens     int `json:"output_tokens"`
	} `json:"usage"`
}

func extractTokensFromJSON(data []byte) (int, int, bool) {
	if !bytes.Contains(data, []byte(`"usage"`)) {
		return 0, 0, false
	}
	var parsed usagePayload
	if err := json.Unmarshal(data, &parsed); err != nil || parsed.Usage == nil {
		return 0, 0, false
	}
	pt := parsed.Usage.PromptTokens
	if pt == 0 {
		pt = parsed.Usage.InputTokens
	}
	ct := parsed.Usage.CompletionTokens
	if ct == 0 {
		ct = parsed.Usage.OutputTokens
	}
	if pt == 0 && ct == 0 {
		return 0, 0, false
	}
	return pt, ct, true
}

func streamWithImmediateFlushAndUsage(w http.ResponseWriter, src io.Reader, flusher http.Flusher, isSSE bool) (int64, int, int) {
	buf := make([]byte, 32*1024)
	var (
		total            int64
		promptTokens     int
		completionTokens int
		sseCarry         []byte
		jsonBuf          bytes.Buffer
		jsonOverflow     bool
	)

	scanSSELine := func(line []byte) {
		trimmed := bytes.TrimSpace(line)
		if !bytes.HasPrefix(trimmed, []byte("data:")) {
			return
		}
		payload := bytes.TrimSpace(trimmed[5:])
		if len(payload) == 0 || bytes.Equal(payload, []byte("[DONE]")) {
			return
		}
		if pt, ct, ok := extractTokensFromJSON(payload); ok {
			promptTokens = pt
			completionTokens = ct
		}
	}

	for {
		n, readErr := src.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			written, writeErr := w.Write(chunk)
			total += int64(written)
			if flusher != nil {
				flusher.Flush()
			}

			if isSSE {
				// Incrementally scan newline-delimited SSE lines with bounded carry buffer.
				data := chunk
				if len(sseCarry) > 0 {
					if len(sseCarry)+len(data) <= maxSSELineBufferBytes {
						sseCarry = append(sseCarry, data...)
						data = sseCarry
						sseCarry = nil
					} else {
						sseCarry = nil
					}
				}
				for {
					idx := bytes.IndexByte(data, '\n')
					if idx < 0 {
						if len(data) > 0 && len(data) <= maxSSELineBufferBytes {
							sseCarry = append(sseCarry[:0], data...)
						}
						break
					}
					scanSSELine(data[:idx])
					data = data[idx+1:]
				}
			} else if !jsonOverflow {
				if jsonBuf.Len()+len(chunk) <= maxNonStreamUsageCaptureBytes {
					_, _ = jsonBuf.Write(chunk)
				} else {
					jsonOverflow = true
					jsonBuf.Reset()
				}
			}

			if writeErr != nil {
				break
			}
		}
		if readErr != nil {
			break
		}
	}

	if isSSE {
		if len(sseCarry) > 0 {
			scanSSELine(sseCarry)
		}
	} else if !jsonOverflow && jsonBuf.Len() > 0 {
		if pt, ct, ok := extractTokensFromJSON(jsonBuf.Bytes()); ok {
			promptTokens = pt
			completionTokens = ct
		}
	}

	return total, promptTokens, completionTokens
}

type multiReadCloser struct {
	io.Reader
	io.Closer
}
