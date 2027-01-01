package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

const (
	edgeHeaderName  = "X-9R-Edge"
	edgeHeaderValue = "go-phase1"
	badGatewayJSON  = `{"error":{"message":"Upstream gateway error","type":"upstream_error","code":"bad_gateway"}}`
)

// NewEdgeProxy creates a high-throughput reverse proxy tuned for SSE streaming.
func NewEdgeProxy(rawUpstream string) (*httputil.ReverseProxy, error) {
	targetURL, err := url.Parse(rawUpstream)
	if err != nil {
		return nil, err
	}
	if targetURL.Scheme == "" || targetURL.Host == "" {
		return nil, errors.New("upstream URL must include scheme and host")
	}

	transport := &http.Transport{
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

	proxy := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(targetURL)

			// Preserve original Host header for upstream routing/redirects.
			if pr.In.Host != "" {
				pr.Out.Host = pr.In.Host
			}

			// Preserve X-Forwarded-Proto or derive from TLS state.
			proto := pr.In.Header.Get("X-Forwarded-Proto")
			if proto == "" {
				if pr.In.TLS != nil {
					proto = "https"
				} else {
					proto = "http"
				}
			}
			pr.Out.Header.Set("X-Forwarded-Proto", proto)

			// Never allow external callers to smuggle internal sidecar auth headers.
			pr.Out.Header.Del(snapshotSecretHeader)
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Del("X-Real-IP")

			socketIP := extractClientIP(pr.In.RemoteAddr)
			inXFF := pr.In.Header.Values("X-Forwarded-For")
			inRealIP := strings.TrimSpace(pr.In.Header.Get("X-Real-IP"))
			hadProxyHeaders := len(inXFF) > 0 || inRealIP != ""

			if isLoopbackIP(socketIP) {
				if hadProxyHeaders {
					// Came through a local reverse proxy (e.g. Nginx/Cloudflare Tunnel):
					// preserve real client IP and forwarding headers so Node sets viaProxy=1.
					realIP := inRealIP
					if realIP == "" {
						realIP = firstForwardedIP(inXFF)
					}
					if realIP != "" {
						pr.Out.Header.Set("X-Real-IP", realIP)
					}
					if len(inXFF) > 0 {
						pr.Out.Header.Set("X-Forwarded-For", strings.Join(inXFF, ", ")+", "+socketIP)
					} else if realIP != "" {
						pr.Out.Header.Set("X-Forwarded-For", realIP+", "+socketIP)
					}
				}
				// Direct local client (loopback peer with no proxy headers):
				// omit X-Real-IP / X-Forwarded-For so custom-server.js preserves
				// isLocalRequest() == true for local-only dashboard routes.
			} else if socketIP != "" {
				// Direct remote client: ignore any spoofed forwarding headers and stamp
				// the unspoofable TCP peer IP.
				pr.Out.Header.Set("X-Real-IP", socketIP)
				pr.Out.Header.Set("X-Forwarded-For", socketIP)
			}
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Set(edgeHeaderName, edgeHeaderValue)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
				// Client aborted the request; suppress noisy upstream error logs.
				return
			}
			log.Printf("[go-router] upstream error %s %s: %v", r.Method, r.URL.Path, err)
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set(edgeHeaderName, edgeHeaderValue)
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(badGatewayJSON))
		},
	}

	return proxy, nil
}

func extractClientIP(remoteAddr string) string {
	if remoteAddr == "" {
		return ""
	}
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return host
}

func firstForwardedIP(values []string) string {
	for _, v := range values {
		for _, part := range strings.Split(v, ",") {
			if ip := strings.TrimSpace(part); ip != "" {
				return ip
			}
		}
	}
	return ""
}

func isLoopbackIP(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	if strings.EqualFold(trimmed, "localhost") {
		return true
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		trimmed = trimmed[1 : len(trimmed)-1]
	}
	if strings.HasPrefix(strings.ToLower(trimmed), "::ffff:") {
		trimmed = trimmed[7:]
	}
	parsed := net.ParseIP(trimmed)
	return parsed != nil && parsed.IsLoopback()
}

func resolveRealClientIP(r *http.Request) string {
	socketIP := extractClientIP(r.RemoteAddr)
	if isLoopbackIP(socketIP) {
		if xReal := strings.TrimSpace(r.Header.Get("X-Real-IP")); xReal != "" {
			return xReal
		}
		if xff := firstForwardedIP(r.Header.Values("X-Forwarded-For")); xff != "" {
			return xff
		}
	}
	return socketIP
}

func isDirectLocalRequest(r *http.Request) bool {
	if len(r.Header.Values("X-Forwarded-For")) > 0 || strings.TrimSpace(r.Header.Get("X-Real-IP")) != "" {
		return false
	}
	if !isLoopbackIP(extractClientIP(r.RemoteAddr)) {
		return false
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || !isLoopbackIP(u.Hostname()) {
			return false
		}
	}
	return true
}
