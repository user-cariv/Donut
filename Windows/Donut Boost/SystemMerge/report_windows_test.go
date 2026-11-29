package main

import (
	"encoding/base64"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"net-merge/internal/engine"
	"net-merge/internal/nics"
)

func TestRouteRecovery(t *testing.T) {
	var recovery routeRecovery
	now := time.Unix(1_700_000_000, 0)
	for _, sample := range []struct {
		seconds  int
		on       bool
		healthy  int
		fallback bool
		waiting  bool
	}{
		{0, true, 0, false, false},
		{1, true, 1, false, false},
		{2, true, 0, false, false},
		{3, true, 0, false, false},
		{4, true, 0, true, true},
		{5, false, 1, false, true},
		{9, false, 2, false, false},
	} {
		fallback, waiting := recovery.tick(now.Add(time.Duration(sample.seconds)*time.Second), sample.on, sample.healthy)
		if fallback != sample.fallback || waiting != sample.waiting {
			t.Fatalf("sample %v: fallback=%v waiting=%v", sample, fallback, waiting)
		}
	}
}

func TestParseSpeedCaps(t *testing.T) {
	encode := func(value string) string { return base64.StdEncoding.EncodeToString([]byte(value)) }
	caps, err := parseSpeedCaps(encode(`{"Ethernet 2":5.5,"Wi-Fi":100}`))
	if err != nil || caps["Ethernet 2"] != 5.5 || caps["Wi-Fi"] != 100 {
		t.Fatalf("valid caps were not accepted: %v, %v", caps, err)
	}
	for _, invalid := range []string{`{"Wi-Fi":0}`, `{"Wi-Fi":100001}`, `{"":5}`, `["Wi-Fi"]`} {
		if _, err := parseSpeedCaps(encode(invalid)); err == nil {
			t.Fatalf("accepted invalid speed caps %s", invalid)
		}
	}
}

func TestHealthyLinkCount(t *testing.T) {
	for _, tc := range []struct {
		name  string
		slots []engine.SlotStats
		want  int
	}{
		{"all links lost", []engine.SlotStats{{Present: true, State: "no internet"}, {Present: false, State: "up"}}, 0},
		{"new adapter checking", []engine.SlotStats{{Present: true, State: "up"}, {Present: true, State6: "checking"}}, 1},
		{"dual-stack link counts once", []engine.SlotStats{{Present: true, State: "up", State6: "up"}}, 1},
		{"two links ready", []engine.SlotStats{{Present: true, State: "up"}, {Present: true, State6: "up"}}, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := healthyLinkCount(tc.slots); got != tc.want {
				t.Fatalf("healthyLinkCount = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestLiveWifiLimit(t *testing.T) {
	const session = "2f10741242014458a661e673f90fdeac"
	name := windows.StringToUTF16Ptr("Local\\DonutBoostMerge-" + session + "-WifiLimit")
	mapping, err := windows.CreateFileMapping(windows.InvalidHandle, nil, windows.PAGE_READWRITE, 0, 8, name)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(mapping)
	addr, err := windows.MapViewOfFile(mapping, windows.FILE_MAP_WRITE, 0, 0, 8)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.UnmapViewOfFile(addr)
	read, closeMapping, err := openWifiLimit(session)
	if err != nil {
		t.Fatal(err)
	}
	defer closeMapping()
	base := map[string]float64{"LAN": 50}
	adapters := []nics.Nic{{Name: "WLAN 2", WiFi: true}, {Name: "LAN"}, {Name: "Phone"}}
	for _, raw := range []int64{100000, 100, 0} {
		*(*int64)(unsafe.Pointer(addr)) = raw
		caps := limitsWithWifiCap(base, adapters, read())
		if caps["WLAN 2"] != float64(raw)/1000 || caps["LAN"] != 50 || caps["Phone"] != 0 || len(base) != 1 {
			t.Fatalf("unexpected caps %v for %d", caps, raw)
		}
	}
	if !hasHealthyWifi(adapters, []engine.SlotStats{{Name: "WLAN 2", Present: true, State6: "up"}}) {
		t.Fatal("one working Wi-Fi link must qualify for cap-only routing")
	}
	if hasHealthyWifi(adapters, []engine.SlotStats{{Name: "Phone", Present: true, State: "up"}}) {
		t.Fatal("mobile connectivity alone must not activate cap-only routing")
	}
}

func TestTrayLinkReport(t *testing.T) {
	report := trayLinkReport(false, []engine.SlotStats{
		{Name: "Wi-Fi", Present: true, State: "up", LinkIn: 1_250_000, LinkOut: 125_000},
		{Name: "Old tether", LinkIn: 2_000_000},
	}, nil)
	lines := strings.Split(report, "\n")
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "Waiting for two links") ||
		!strings.Contains(lines[0], "10.0") || !strings.Contains(lines[1], "Wi-Fi") {
		t.Fatalf("unexpected tray report: %q", report)
	}
}

func TestWorkerReport(t *testing.T) {
	const session = "1f10741242014458a661e673f90fdeac"
	name := windows.StringToUTF16Ptr("Local\\DonutBoostMerge-" + session + "-Report")
	mapping, err := windows.CreateFileMapping(windows.InvalidHandle, nil, windows.PAGE_READWRITE, 0, 4096, name)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(mapping)
	addr, err := windows.MapViewOfFile(mapping, windows.FILE_MAP_READ, 0, 0, 4096)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.UnmapViewOfFile(addr)
	write, closeReport, err := openReport(session)
	if err != nil {
		t.Fatal(err)
	}
	defer closeReport()
	report := summarizeLinks([]engine.SlotStats{{Name: "Wi-Fi", State: "up", Present: true, BytesIn: 42}},
		[]nics.Skip{{Name: "Ethernet 2", Reason: "no default gateway (no internet route)"}})
	write(report)
	sequence, length := *(*uint32)(unsafe.Pointer(addr)), *(*uint32)(unsafe.Pointer(addr + 4))
	received := string(unsafe.Slice((*byte)(unsafe.Pointer(addr+8)), length))
	if sequence != 2 || received != report || !strings.Contains(received, "data received") || !strings.Contains(received, "Ethernet 2 excluded") {
		t.Fatalf("sequence=%d report=%q", sequence, received)
	}
}
