package engine

import (
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type destinationRoutes struct {
	mu        sync.Mutex
	until     map[destinationRoute]time.Time
	failovers atomic.Uint64
}

type destinationRoute struct {
	endpoint string
	adapter  string
}

func destinationEndpoint(host, port string) string {
	if ip := net.ParseIP(host); ip != nil {
		host = ip.String()
	}
	return net.JoinHostPort(strings.ToLower(host), port)
}

func (r *destinationRoutes) excluded(endpoint string, now time.Time) map[string]struct{} {
	r.mu.Lock()
	defer r.mu.Unlock()
	excluded := make(map[string]struct{})
	for route, expiry := range r.until {
		if !now.Before(expiry) {
			delete(r.until, route)
		} else if route.endpoint == endpoint {
			excluded[route.adapter] = struct{}{}
		}
	}
	return excluded
}

func (r *destinationRoutes) connected(endpoint, adapter string, failed []string, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.until, destinationRoute{endpoint, adapter})
	if len(failed) == 0 {
		return
	}
	r.failovers.Add(1)
	if r.until == nil {
		r.until = make(map[destinationRoute]time.Time)
	}
	for _, previous := range failed {
		route := destinationRoute{endpoint, previous}
		if _, exists := r.until[route]; !exists && len(r.until) >= 256 {
			var oldest destinationRoute
			var earliest time.Time
			for candidate, expiry := range r.until {
				if earliest.IsZero() || expiry.Before(earliest) {
					oldest, earliest = candidate, expiry
				}
			}
			delete(r.until, oldest)
		}
		r.until[route] = now.Add(25 * time.Second)
	}
}

func (b *Balancer) DestinationFailovers() uint64 {
	return b.destinations.failovers.Load()
}
