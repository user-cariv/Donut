package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"net-merge/internal/engine"
	"net-merge/internal/nics"
	"net-merge/internal/tun"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--check" {
		fmt.Println("Donut Boost System Merge")
		return
	}
	if err := runSystemMerge(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func runSystemMerge() (runErr error) {
	if len(os.Args) < 3 || len(os.Args) > 5 || !windows.GetCurrentProcessToken().IsElevated() {
		return fmt.Errorf("start System merge from Donut Boost")
	}
	pid, err := strconv.ParseUint(os.Args[1], 10, 32)
	if err != nil || pid == 0 {
		return fmt.Errorf("invalid parent process")
	}
	session := os.Args[2]
	if len(session) != 32 || strings.Trim(session, "0123456789abcdef") != "" {
		return fmt.Errorf("invalid session")
	}
	parent, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(parent)
	openEvent := func(suffix string, access uint32) (windows.Handle, error) {
		name := windows.StringToUTF16Ptr("Local\\DonutBoostMerge-" + session + suffix)
		return windows.OpenEvent(access, false, name)
	}
	stop, err := openEvent("-Stop", windows.SYNCHRONIZE)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(stop)
	ready, err := openEvent("-Ready", windows.EVENT_MODIFY_STATE)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(ready)

	report, closeReport, err := openReport(session)
	if err != nil {
		return err
	}
	defer closeReport()
	readWifiLimit, closeWifiLimit, err := openWifiLimit(session)
	if err != nil {
		return err
	}
	defer closeWifiLimit()
	defer func() {
		if runErr != nil {
			report(runErr.Error())
		}
	}()
	var limits map[string]float64
	if len(os.Args) >= 4 {
		limits, err = parseSpeedCaps(os.Args[3])
		if err != nil {
			return err
		}
	}
	options := uint64(1)
	if len(os.Args) == 5 {
		options, err = strconv.ParseUint(os.Args[4], 10, 2)
		if err != nil {
			return fmt.Errorf("invalid System Merge options")
		}
	}

	mutex, err := windows.CreateMutex(nil, false, windows.StringToUTF16Ptr("Global\\DonutBoostSystemMerge"))
	if mutex != 0 {
		defer windows.CloseHandle(mutex)
	}
	if err != nil {
		return err
	}

	if upstreamTunnelActive() {
		return fmt.Errorf("Net Merge is active. Turn it off, then reopen Donut Boost.")
	}

	handles := []windows.Handle{stop, parent}
	report("Waiting for a network adapter.")
	if err := windows.SetEvent(ready); err != nil {
		return err
	}
	var adapters []nics.Nic
	var skipped []nics.Skip
	for len(adapters) == 0 {
		adapters, skipped, err = nics.DiscoverNicsDetailed(nil, nil)
		if err != nil {
			return err
		}
		if len(adapters) != 0 {
			break
		}
		report(summarizeLinks(nil, skipped))
		result, err := windows.WaitForMultipleObjects(handles, false, 1000)
		if err != nil || result != uint32(windows.WAIT_TIMEOUT) {
			return err
		}
	}
	scheduler := engine.NewScheduler(adapters)
	appliedLimits := limitsWithWifiCap(limits, adapters, readWifiLimit())
	scheduler.SetLimits(appliedLimits)
	scheduler.SetAuto(true)
	balancer := engine.NewBalancer(scheduler)
	// Keep IPv6 destinations reachable when only one of the uplinks supports IPv6.
	balancer.SetV6Mode(engine.V6On)
	done := make(chan struct{})
	defer close(done)
	go scheduler.RunProbes(done)
	updates := make(chan adapterScan, 1)
	go scanAdapters(done, updates)
	tunnel := tun.New(balancer)
	defer tunnel.Close()

	pausePolicy := autoPauser{enabled: options&1 != 0}
	pausePolicy.start(true)
	if !pausePolicy.enabled {
		if err := tunnel.On(); err != nil {
			return err
		}
	}
	report(workerLinkReport(tunnel.IsOn(), scheduler.Snapshot(), skipped))
	last := time.Now()
	var nextCapAttempt time.Time
	nextRouteRefresh := time.Now().Add(10 * time.Second)
	var restoreError error
	var connectivity routeRecovery
	congestion := make(map[string]congestionLimit)
	startTunnel := func() {
		restoreError = tunnel.On()
		if restoreError != nil {
			tunnel.Off()
			pausePolicy.resumeFailed()
		}
	}
	for {
		result, err := windows.WaitForMultipleObjects(handles, false, 1000)
		if err != nil {
			return err
		}
		if result != uint32(windows.WAIT_TIMEOUT) {
			return nil
		}
		now := time.Now()
		if !now.Before(nextRouteRefresh) {
			if err := tunnel.RefreshDonutRoutes(); err != nil {
				return fmt.Errorf("System Merge stopped because it could not renew its routes: %w", err)
			}
			nextRouteRefresh = now.Add(10 * time.Second)
		}
		select {
		case scan := <-updates:
			adapters = scan.adapters
			scheduler.Update(scan.adapters)
			skipped = scan.skipped
		default:
		}
		wifiCap := readWifiLimit()
		effectiveLimits := limitsWithWifiCap(limits, adapters, wifiCap)
		scheduler.Tick(now.Sub(last))
		slots := scheduler.Snapshot()
		applyCongestionLimits(effectiveLimits, congestion, slots, now)
		if !maps.Equal(appliedLimits, effectiveLimits) {
			scheduler.SetLimits(effectiveLimits)
			appliedLimits = effectiveLimits
		}
		healthy := healthyLinkCount(slots)
		fallback, waiting := connectivity.tick(now, tunnel.IsOn(), healthy)
		if fallback {
			tunnel.Off()
			pausePolicy.start(true)
			restoreError = nil
		}
		capNeedsTunnel := wifiCap > 0 && hasHealthyWifi(adapters, slots)
		if waiting {
			nextCapAttempt = time.Time{}
		} else if capNeedsTunnel {
			if pausePolicy.enabled {
				pausePolicy.setEnabled(false, tunnel.IsOn())
			}
			if !tunnel.IsOn() && !now.Before(nextCapAttempt) {
				startTunnel()
				nextCapAttempt = now.Add(10 * time.Second)
			}
		} else {
			nextCapAttempt = time.Time{}
			if options&1 != 0 && !pausePolicy.enabled {
				pausePolicy.setEnabled(true, tunnel.IsOn())
			}
			switch pausePolicy.tick(now, tunnel.IsOn(), healthy, movingFlows(slots)) {
			case autoPause:
				tunnel.Off()
			case autoResume:
				startTunnel()
			}
		}
		message := workerLinkReport(tunnel.IsOn(), slots, skipped)
		if count := balancer.DestinationFailovers(); count > 0 {
			message += fmt.Sprintf("\n@destination-failovers %d", count)
		}
		if waiting && !tunnel.IsOn() {
			message = "Windows routing active while connections recover\n" + message
		}
		if capNeedsTunnel && tunnel.IsOn() {
			message += fmt.Sprintf("\nWi-Fi cap: %g Mbps", wifiCap)
		}
		if restoreError != nil {
			message += fmt.Sprintf("\nLast merge attempt: %v", restoreError)
		}
		report(message)
		last = now
	}
}

type congestionLimit struct {
	probe int64
	mbps  float64
	clean int
}

func applyCongestionLimits(limits map[string]float64, state map[string]congestionLimit, slots []engine.SlotStats, now time.Time) {
	for _, slot := range slots {
		if !slot.Present || slot.State != "up" || slot.ProbeAt4 == 0 || now.Sub(time.Unix(0, slot.ProbeAt4)) > 40*time.Second {
			delete(state, slot.Name)
			continue
		}
		current := state[slot.Name]
		if current.probe != slot.ProbeAt4 {
			current.probe = slot.ProbeAt4
			bulkMbps := max(slot.RateIn, slot.RateOut) * 8 / 1_000_000
			switch {
			case slot.ProbeDelay4 >= 75*time.Millisecond && bulkMbps >= 2:
				current.clean = 0
				current.mbps = max(2, bulkMbps*0.85)
			case slot.ProbeDelay4 <= 25*time.Millisecond || bulkMbps < 1:
				current.clean++
				if current.clean >= 2 {
					current.mbps = 0
				}
			default:
				current.clean = 0
			}
			state[slot.Name] = current
		}
		if current.mbps > 0 && (limits[slot.Name] <= 0 || limits[slot.Name] > current.mbps) {
			limits[slot.Name] = current.mbps
		}
	}
}

// Briefly tolerate a missed health sample, but do not leave the tunnel installed
// when all its uplinks disappear. Give Windows time to recover before rejoining.
type routeRecovery struct {
	missingSince time.Time
	retryAfter   time.Time
}

func (r *routeRecovery) tick(now time.Time, tunnelOn bool, healthy int) (fallback, waiting bool) {
	if !tunnelOn || healthy > 0 {
		r.missingSince = time.Time{}
		return false, now.Before(r.retryAfter)
	}
	if r.missingSince.IsZero() {
		r.missingSince = now
	}
	if now.Sub(r.missingSince) < 2*time.Second {
		return false, false
	}
	r.missingSince = time.Time{}
	r.retryAfter = now.Add(5 * time.Second)
	return true, true
}

func openWifiLimit(session string) (func() float64, func(), error) {
	name := windows.StringToUTF16Ptr("Local\\DonutBoostMerge-" + session + "-WifiLimit")
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	handle, _, callErr := kernel.NewProc("OpenFileMappingW").Call(windows.FILE_MAP_READ, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		return nil, nil, callErr
	}
	defer windows.CloseHandle(windows.Handle(handle))
	address, err := windows.MapViewOfFile(windows.Handle(handle), windows.FILE_MAP_READ, 0, 0, 8)
	if err != nil {
		return nil, nil, err
	}
	read := func() float64 {
		raw := atomic.LoadInt64((*int64)(unsafe.Pointer(address)))
		if raw < 100 || raw > 100_000_000 {
			return 0
		}
		return float64(raw) / 1000
	}
	return read, func() { _ = windows.UnmapViewOfFile(address) }, nil
}

func limitsWithWifiCap(base map[string]float64, adapters []nics.Nic, mbps float64) map[string]float64 {
	limits := make(map[string]float64, len(base)+1)
	maps.Copy(limits, base)
	for _, adapter := range adapters {
		if mbps > 0 && adapter.WiFi && (limits[adapter.Name] <= 0 || mbps < limits[adapter.Name]) {
			limits[adapter.Name] = mbps
		}
	}
	return limits
}

func hasHealthyWifi(adapters []nics.Nic, slots []engine.SlotStats) bool {
	for _, adapter := range adapters {
		if !adapter.WiFi {
			continue
		}
		for _, slot := range slots {
			if slot.Name == adapter.Name && slot.Present && (slot.State == "up" || slot.State6 == "up") {
				return true
			}
		}
	}
	return false
}

func parseSpeedCaps(value string) (map[string]float64, error) {
	var limits map[string]float64
	encoded, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(encoded) > 8192 || json.Unmarshal(encoded, &limits) != nil {
		return nil, fmt.Errorf("invalid System merge speed caps")
	}
	for name, cap := range limits {
		if name == "" || cap < 0.1 || cap > 100000 {
			return nil, fmt.Errorf("invalid System merge speed cap")
		}
	}
	return limits, nil
}

type adapterScan struct {
	adapters []nics.Nic
	skipped  []nics.Skip
}

func scanAdapters(done <-chan struct{}, updates chan<- adapterScan) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			adapters, skipped, err := nics.DiscoverNicsDetailed(nil, nil)
			if err != nil {
				continue
			}
			select {
			case updates <- adapterScan{adapters, skipped}:
			case <-done:
				return
			}
		}
	}
}

func healthyLinkCount(slots []engine.SlotStats) int {
	count := 0
	for _, slot := range slots {
		if slot.Present && (slot.State == "up" || slot.State6 == "up") {
			count++
		}
	}
	return count
}

func movingFlows(slots []engine.SlotStats) int64 {
	var count int64
	var rate float64
	for _, slot := range slots {
		if slot.Present {
			count += slot.Active
			rate += slot.RateIn + slot.RateOut
		}
	}
	if rate < quietRate {
		return 0
	}
	return count
}

func upstreamTunnelActive() bool {
	iface, err := net.InterfaceByName("net-merge")
	if err != nil || iface.Flags&net.FlagUp == 0 {
		return false
	}
	addresses, err := iface.Addrs()
	if err != nil {
		return true
	}
	captureRange := netip.MustParsePrefix("198.18.0.0/15")
	for _, address := range addresses {
		prefix, err := netip.ParsePrefix(address.String())
		if err == nil && captureRange.Contains(prefix.Addr()) {
			return true
		}
	}
	return false
}

func summarizeLinks(slots []engine.SlotStats, skipped []nics.Skip) string {
	var lines []string
	for _, slot := range slots {
		if !slot.Present {
			continue
		}
		traffic := ""
		if slot.BytesIn > 0 {
			traffic = ", data received"
		}
		lines = append(lines, fmt.Sprintf("%s (IPv4 %s, IPv6 %s%s)", slot.Name, slot.State, slot.State6, traffic))
	}
	if len(lines) == 0 {
		lines = append(lines, "No eligible network links")
	}
	for _, adapter := range skipped {
		if strings.HasPrefix(adapter.Reason, "no default gateway") || adapter.Reason == "no usable IP address" {
			lines = append(lines, fmt.Sprintf("%s excluded (%s)", adapter.Name, adapter.Reason))
		}
	}
	return "Links: " + strings.Join(lines, "; ")
}

func workerLinkReport(merging bool, slots []engine.SlotStats, skipped []nics.Skip) string {
	report := trayLinkReport(merging, slots, skipped)
	if !merging {
		return report
	}
	var down4, up4, down6, up6 float64
	for _, slot := range slots {
		if !slot.Present {
			continue
		}
		down4 += slot.RateIn4
		up4 += slot.RateOut4
		down6 += slot.RateIn6
		up6 += slot.RateOut6
	}
	const bytesToMbps = 8.0 / 1_000_000
	rates := fmt.Sprintf("@protocol-rates IPv4 ↓%.1f ↑%.1f Mbps · IPv6 ↓%.1f ↑%.1f Mbps",
		down4*bytesToMbps, up4*bytesToMbps, down6*bytesToMbps, up6*bytesToMbps)
	if received := mergedReceiveReport(slots); received != "" {
		rates += "\n@merged-receive " + received
	}
	header, details, hasDetails := strings.Cut(report, "\n")
	if hasDetails {
		return header + "\n" + rates + "\n" + details
	}
	return header + "\n" + rates
}

func mergedReceiveReport(slots []engine.SlotStats) string {
	var receiving []string
	for _, slot := range slots {
		mbps := (slot.RateIn4 + slot.RateIn6) * (8.0 / 1_000_000)
		if !slot.Present || mbps <= 0 {
			continue
		}
		rate := fmt.Sprintf("%.1f Mbps", mbps)
		if mbps < 0.1 {
			rate = "<0.1 Mbps"
		}
		name := strings.Join(strings.Fields(slot.Name), " ")
		receiving = append(receiving, name+" "+rate)
	}
	if len(receiving) == 0 {
		return ""
	}
	return fmt.Sprintf("Download traffic used %d link(s) · %s", len(receiving), strings.Join(receiving, " / "))
}

func trayLinkReport(merging bool, slots []engine.SlotStats, skipped []nics.Skip) string {
	const bytesToMbps = 8.0 / 1_000_000
	var down, up float64
	var lines []string
	for _, slot := range slots {
		if !slot.Present {
			continue
		}
		down += slot.LinkIn
		up += slot.LinkOut
		lines = append(lines, fmt.Sprintf("%s · ↓%.1f ↑%.1f Mbps · IPv4 %s / IPv6 %s",
			slot.Name, slot.LinkIn*bytesToMbps, slot.LinkOut*bytesToMbps, slot.State, slot.State6))
		latency := []string{}
		if slot.State == "up" && slot.ProbeRTT4 > 0 {
			latency = append(latency, fmt.Sprintf("IPv4 %s", slot.ProbeRTT4.Round(time.Millisecond)))
		}
		if slot.State6 == "up" && slot.ProbeRTT6 > 0 {
			latency = append(latency, fmt.Sprintf("IPv6 %s", slot.ProbeRTT6.Round(time.Millisecond)))
		}
		detail := fmt.Sprintf("Received %.1f MiB · TCP failovers to link %d", float64(slot.BytesIn)/(1024*1024), slot.TCPFailovers)
		if len(latency) > 0 {
			detail += " · Probe RTT " + strings.Join(latency, " / ")
		}
		lines = append(lines, detail)
	}
	for _, adapter := range skipped {
		if strings.HasPrefix(adapter.Reason, "no default gateway") || adapter.Reason == "no usable IP address" {
			lines = append(lines, fmt.Sprintf("%s · %s", adapter.Name, adapter.Reason))
		}
	}
	status := "Merging"
	if !merging {
		status = "Waiting for two links"
	}
	header := fmt.Sprintf("%s · ↓%.1f ↑%.1f Mbps", status, down*bytesToMbps, up*bytesToMbps)
	return strings.Join(append([]string{header}, lines...), "\n")
}

func openReport(session string) (func(string), func(), error) {
	const size = 4096
	name := windows.StringToUTF16Ptr("Local\\DonutBoostMerge-" + session + "-Report")
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	handle, _, callErr := kernel.NewProc("OpenFileMappingW").Call(windows.FILE_MAP_WRITE, 0, uintptr(unsafe.Pointer(name)))
	if handle == 0 {
		return nil, nil, callErr
	}
	defer windows.CloseHandle(windows.Handle(handle))
	address, err := windows.MapViewOfFile(windows.Handle(handle), windows.FILE_MAP_WRITE, 0, 0, size)
	if err != nil {
		return nil, nil, err
	}
	buffer := unsafe.Slice((*byte)(unsafe.Pointer(address)), size)
	sequence := (*uint32)(unsafe.Pointer(address))
	length := (*uint32)(unsafe.Pointer(address + 4))
	var previous string
	write := func(message string) {
		if message == previous {
			return
		}
		previous = message
		atomic.AddUint32(sequence, 1)
		n := copy(buffer[8:], message)
		atomic.StoreUint32(length, uint32(n))
		atomic.AddUint32(sequence, 1)
	}
	return write, func() { _ = windows.UnmapViewOfFile(address) }, nil
}
