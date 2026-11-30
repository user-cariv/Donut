package engine

import (
	"fmt"
	"testing"
	"time"
)

func TestDestinationRoutesScopeAndExpiry(t *testing.T) {
	var routes destinationRoutes
	now := time.Now()
	endpoint := destinationEndpoint("2001:0DB8::1", "443")
	routes.connected(endpoint, "wifi", []string{"mobile"}, now)
	excluded := routes.excluded(destinationEndpoint("2001:db8::1", "443"), now)
	if _, found := excluded["mobile"]; !found || len(excluded) != 1 {
		t.Fatalf("expected only the failing adapter to be excluded, got %v", excluded)
	}
	if len(routes.excluded(destinationEndpoint("2001:db8::1", "80"), now)) != 0 ||
		len(routes.excluded(destinationEndpoint("2001:db8::2", "443"), now)) != 0 {
		t.Fatal("destination failure affected another endpoint")
	}
	if len(routes.excluded(endpoint, now.Add(25*time.Second))) != 0 {
		t.Fatal("destination exclusion did not expire")
	}
}

func TestDestinationRoutesRecoveryAndCapacity(t *testing.T) {
	var routes destinationRoutes
	now := time.Now()
	routes.connected("server:443", "wifi", []string{"mobile"}, now)
	routes.connected("server:443", "mobile", nil, now)
	if len(routes.excluded("server:443", now)) != 0 || routes.failovers.Load() != 1 {
		t.Fatal("successful retry did not clear exclusion or miscounted failovers")
	}
	for i := range 300 {
		routes.connected(fmt.Sprintf("server%d:443", i), "wifi", []string{"mobile"}, now.Add(time.Duration(i)))
	}
	if len(routes.until) != 256 || len(routes.excluded("server0:443", now)) != 0 ||
		len(routes.excluded("server299:443", now)) != 1 {
		t.Fatal("destination cache did not evict oldest entry at capacity")
	}
}
