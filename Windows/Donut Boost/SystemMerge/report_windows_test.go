package main

import (
	"encoding/base64"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
	"net-merge/internal/engine"
	"net-merge/internal/nics"
)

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
