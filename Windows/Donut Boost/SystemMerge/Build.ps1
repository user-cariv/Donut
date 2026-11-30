param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$EngineArchive,
    [string]$DriverArchive
)
$ErrorActionPreference = 'Stop'
$destination = [IO.Path]::GetFullPath($OutputDirectory)
$work = Join-Path ([IO.Path]::GetTempPath()) ('donut-merge-' + [guid]::NewGuid())
New-Item -ItemType Directory -Force $work, $destination | Out-Null

$archive = if ($EngineArchive) { [IO.Path]::GetFullPath($EngineArchive) } else { Join-Path $work 'source.zip' }
if (!$EngineArchive) {
    curl.exe -4 -fsSL --retry 2 --retry-all-errors --max-time 60 'https://codeload.github.com/net-merge/net-merge/zip/refs/tags/v0.3.7' -o $archive
    if ($LASTEXITCODE -ne 0) { throw 'System Merge source download failed.' }
}
$driverZip = if ($DriverArchive) { [IO.Path]::GetFullPath($DriverArchive) } else { Join-Path $work 'wintun.zip' }
if ((Get-FileHash $archive).Hash -ne 'D837B54075CEEA5565996EFF0CBE6CE5072A11299F0E105851DD881C05CB3DBA') {
    throw 'System Merge upstream source checksum mismatch.'
}
Expand-Archive $archive $work
$source = Join-Path $work 'net-merge-0.3.7'
$command = Join-Path $source 'cmd/donut-system-merge'
New-Item -ItemType Directory $command | Out-Null
Copy-Item (Join-Path $PSScriptRoot '*.go') $command

function Update-PinnedSource($Path, $Before, $After) {
    $content = [IO.File]::ReadAllText($Path)
    if (!$content.Contains($Before)) { throw "Pinned source changed in $Path." }
    [IO.File]::WriteAllText($Path, $content.Replace($Before, $After))
}

# Windows can assign different interface indices to IPv4 and IPv6, and can
# change either index when a USB tether reconnects under the same display name.
$nicDirectory = Join-Path $source 'internal/nics'
$windowsInfo = Join-Path $nicDirectory 'info_windows.go'
Update-PinnedSource $windowsInfo 'v4, v6  bool' "wifi bool`nipv6Index int`nv4, v6  bool"
Update-PinnedSource $windowsInfo 'cur.virtual, cur.desc = info.virtual, info.desc' "cur.virtual, cur.desc = info.virtual, info.desc`ncur.ipv6Index = int(a.Ipv6IfIndex)`ncur.wifi = a.IfType == 71"
$nicDiscovery = Join-Path $nicDirectory 'nics.go'
Update-PinnedSource $nicDiscovery 'Index  int' "WiFi bool`nIndex6 int`nIndex  int"
Update-PinnedSource $nicDiscovery 'IP: ip4, IP6: ip6, Weight: w' 'WiFi: ai.wifi, Index6: ai.ipv6Index, IP: ip4, IP6: ip6, Weight: w'

# Retain the pinned scheduler's health and fallback logic while accounting for link load.
$engineDirectory = Join-Path $source 'internal/engine'
$socksPath = Join-Path $engineDirectory 'socks5.go'
# Windows can reset a TCP connection closed with unread input before the rejection reaches the client.
$unsupportedCommand = @'
		socksReply(c, repCmdUnsupported)
		c.Close()
'@
$cleanRejection = @'
		socksReply(c, repCmdUnsupported)
		if tcp, ok := c.(*net.TCPConn); ok {
			_ = tcp.CloseWrite()
			_ = tcp.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
			_, _ = io.Copy(io.Discard, io.LimitReader(tcp, 258))
		}
		c.Close()
'@
Update-PinnedSource $socksPath $unsupportedCommand.Replace("`r`n", "`n") $cleanRejection.Replace("`r`n", "`n")
Copy-Item (Join-Path $PSScriptRoot 'Scheduler/*.go') $engineDirectory
$schedulerPath = Join-Path $engineDirectory 'sched.go'
Update-PinnedSource $schedulerPath 'sl.setLimit(s.limits[sl.key])' "if next := s.limits[sl.key]; sl.limitMbps() != next {`nsl.setLimit(next)`n}"
Update-PinnedSource $schedulerPath 'Index int' "Index int`nindex6 int`ndonutDelay [2]atomic.Int64`ndonutBaseRTT [2]atomic.Int64`ndonutProbeAt [2]atomic.Int64`ndonutFailovers atomic.Int64`ndonutTrialAfter [2]time.Time"
Update-PinnedSource $schedulerPath 'type Scheduler struct {' "type Scheduler struct {`ndonutTrialTurns [2]uint64"
Update-PinnedSource $schedulerPath 'found.peak[f] = 0' "found.peak[f] = 0`nfound.donutTrialAfter[f] = time.Time{}"
Update-PinnedSource $schedulerPath 'sl.state[f] = stateUp' "if sl.state[f] == stateDown || !sl.downUntil[f].IsZero() { sl.peak[f] = 0; sl.weight[f] = 1; sl.donutTrialAfter[f] = time.Time{} }`nsl.state[f] = stateUp"
Update-PinnedSource $schedulerPath 'live, measured := 0, true' 'live := 0'
$requiresAllMeasured = @'
		for _, sl := range s.slots {
			if sl.present && sl.ip(f) != nil && sl.peak[f] < minMeasuredPeak {
				measured = false
			}
		}
'@
Update-PinnedSource $schedulerPath $requiresAllMeasured.Replace("`r`n", "`n") ''
Update-PinnedSource $schedulerPath 'if live < 2 || !measured {' 'if live < 2 || maxPeak < minMeasuredPeak || sl.peak[f] < minMeasuredPeak {'
Update-PinnedSource $schedulerPath 'sec := dt.Seconds()' "sec := dt.Seconds()`nnow := s.now()"
$includeInCapacity = @'
			if !sl.present || sl.ip(f) == nil {
				continue
			}
			live++
'@
$healthyCapacity = @'
			if !sl.donutHasUsableCapacity(f, now) {
				continue
			}
			live++
'@
Update-PinnedSource $schedulerPath $includeInCapacity.Replace("`r`n", "`n") $healthyCapacity.Replace("`r`n", "`n")
Update-PinnedSource $schedulerPath 'if sl.present && sl.ip(f) != nil && sl.peak[f] > 0 {' 'if sl.donutHasUsableCapacity(f, now) && sl.peak[f] > 0 {'
Update-PinnedSource $schedulerPath 'type SlotStats struct {' "type SlotStats struct {`nProbeRTT4 time.Duration`nProbeRTT6 time.Duration`nProbeDelay4 time.Duration`nProbeAt4 int64`nTCPFailovers int64`nRateIn4, RateOut4, RateIn6, RateOut6 float64"
Update-PinnedSource $schedulerPath 'BytesIn:  sl.bytesIn' "ProbeRTT4: time.Duration(sl.donutBaseRTT[Fam4].Load() + sl.donutDelay[Fam4].Load()),`nProbeRTT6: time.Duration(sl.donutBaseRTT[Fam6].Load() + sl.donutDelay[Fam6].Load()),`nProbeDelay4: time.Duration(sl.donutDelay[Fam4].Load()),`nProbeAt4: sl.donutProbeAt[Fam4].Load(),`nTCPFailovers: sl.donutFailovers.Load(),`nBytesIn: sl.bytesIn"
Update-PinnedSource $schedulerPath 'LinkIn: sl.linkRateIn' "RateIn4: sl.rateIn[Fam4], RateOut4: sl.rateOut[Fam4], RateIn6: sl.rateIn[Fam6], RateOut6: sl.rateOut[Fam6],`nLinkIn: sl.linkRateIn"
$resetPresence = @'
	for _, sl := range s.slots {
		sl.present = false
	}
'@
Update-PinnedSource $schedulerPath $resetPresence.Replace("`r`n", "`n") '	seen := make(map[*Slot]bool, len(nics))'
Update-PinnedSource $schedulerPath 'if sl.key == n.Name {' 'if sl.present && sl.key == n.Name && sl.Index == n.Index && sl.index6 == n.Index6 {'
Update-PinnedSource $schedulerPath 'Index: n.Index, key:' 'Index: n.Index, index6: n.Index6, key:'
Update-PinnedSource $schedulerPath 's.slots = append(s.slots, sl)' "s.slots = append(s.slots, sl)`nseen[sl] = true"
Update-PinnedSource $schedulerPath 'found.present = true' 'seen[found] = true'
Update-PinnedSource $schedulerPath 'if sl.present || sl.active.Load() > 0 {' "sl.present = seen[sl]`nif sl.present || sl.active.Load() > 0 {"
foreach ($name in 'probe.go', 'balancer.go', 'flowconn.go') {
    Update-PinnedSource (Join-Path $engineDirectory $name) 'nics.ForceEgress(sl.Index, f == Fam6)' 'nics.ForceEgress(sl.donutInterfaceIndex(f), f == Fam6)'
}
$balancerFile = Join-Path $engineDirectory 'balancer.go'
Update-PinnedSource $balancerFile 'type Balancer struct {' "type Balancer struct {`ndestinations destinationRoutes"
Update-PinnedSource $balancerFile 'tried := map[string]struct{}{}' @'
endpoint := destinationEndpoint(host, strconv.Itoa(port))
tried := map[string]struct{}{}
excluded := b.destinations.excluded(endpoint, time.Now())
var destinationFailures []string
'@
Update-PinnedSource $balancerFile 'sl := b.S.AcquireFor(f, tried)' @'
sl := b.S.AcquireFor(f, excluded)
if sl == nil {
    sl = b.S.AcquireFor(f, tried)
}
'@
Update-PinnedSource $balancerFile 'tried[sl.key] = struct{}{}' "tried[sl.key] = struct{}{}`nexcluded[sl.key] = struct{}{}"
Update-PinnedSource $balancerFile 'return conn, sl, f, nil' @'
if len(tried) > 1 {
    sl.donutFailovers.Add(1)
}
b.destinations.connected(endpoint, sl.key, destinationFailures, time.Now())
return conn, sl, f, nil
'@
Update-PinnedSource $balancerFile 'rep, lastErr = c.rep, err' @'
if !c.linkDown && c.retry {
    destinationFailures = append(destinationFailures, sl.key)
}
rep, lastErr = c.rep, err
'@
Update-PinnedSource (Join-Path $engineDirectory 'flowconn.go') 'b.S.AcquireFor(f, tried)' 'b.S.acquireDonutFlow(f, tried, true)'
Update-PinnedSource $schedulerPath 'func (s *Scheduler) AcquireFor(f Family, skip map[string]struct{}) *Slot {' @'
func (s *Scheduler) AcquireFor(f Family, skip map[string]struct{}) *Slot {
    return s.acquireDonutFlow(f, skip, false)
}

func (s *Scheduler) acquireDonutFlow(f Family, skip map[string]struct{}, responsive bool) *Slot {
'@
$probePath = Join-Path $engineDirectory 'probe.go'
$sampleProbe = @'
started := time.Now()
if c, err := d.Dial(network, t); err == nil {
    if t == probeTargets[f][0] {
        elapsed := int64(time.Since(started))
        baseline := sl.donutBaseRTT[f].Load()
        if baseline == 0 || elapsed < baseline {
            baseline = elapsed
            sl.donutBaseRTT[f].Store(baseline)
        }
        sl.donutDelay[f].Store(elapsed - baseline)
        sl.donutProbeAt[f].Store(time.Now().UnixNano())
    }
'@
Update-PinnedSource $probePath 'if c, err := d.Dial(network, t); err == nil {' $sampleProbe
Update-PinnedSource $schedulerPath 'bestScore := math.Inf(1)' "bestScore := math.Inf(1)`nreference := 0.0`nhasMeasuredLink := false`nif s.auto { reference = donutReferenceCapacity(pool, f); hasMeasuredLink = donutHasMeasuredLink(pool, f, now) }"
$scheduler = [IO.File]::ReadAllText($schedulerPath)
$originalScore = 'if score := float64(load+1) / sl.weight[f]; score < bestScore {'
if (!$scheduler.Contains($originalScore)) { throw 'Pinned scheduler scoring code changed.' }
[IO.File]::WriteAllText($schedulerPath, $scheduler.Replace($originalScore,
    "if hasMeasuredLink && sl.peak[f] < minMeasuredPeak && (load > 0 || now.Before(sl.donutTrialAfter[f])) { continue }`nscore := donutFlowScore(sl, f, load, s.auto)`nif s.auto { score = donutColdCapScore(sl, f, score, reference) }`nif responsive && s.auto { score = donutResponsiveScore(sl, f, score) }`nif score < bestScore {"))
Update-PinnedSource $schedulerPath 'best.active.Add(1)' "if s.auto && !responsive { if trial := s.donutTrialLink(pool, f, reference, now); trial != nil { best = trial } }`nif s.auto && best.peak[f] < minMeasuredPeak { best.donutTrialAfter[f] = now.Add(donutTrialCooldown) }`nbest.active.Add(1)"

# Reuse the pinned engine's automatic pause/resume policy without starting its tray app.
foreach ($name in 'autopause.go', 'autopause_test.go') {
    $policy = [IO.File]::ReadAllText((Join-Path $source "internal/tray/$name"))
    [IO.File]::WriteAllText((Join-Path $command $name), $policy.Replace('package tray', 'package main'))
}

# Give Donut its own tunnel identity. Keep changes to physical adapter settings in memory.
$tun = Join-Path $source 'internal/tun/tun.go'
$windowsTun = Join-Path $source 'internal/tun/tun_windows.go'
$nics = Join-Path $source 'internal/nics/nics.go'
[IO.File]::WriteAllText($tun, [IO.File]::ReadAllText($tun).Replace('tunName = "net-merge"', 'tunName = "Donut Boost Merge"'))
Update-PinnedSource $tun 'routes6 = []string{"::/1", "8000::/1"}' 'routes6 = []string{"2000::/3"}'
[IO.File]::WriteAllText($nics, [IO.File]::ReadAllText($nics).Replace('wintun|net-merge|', 'wintun|net-merge|donut boost merge|'))
$platform = [IO.File]::ReadAllText($windowsTun).
    Replace('wun.WintunTunnelType = "net-merge"', 'wun.WintunTunnelType = "Donut Boost Merge"').
    Replace('3f0d5a7e-9b1c-4e52-8a47-1c6b2d9e5f30', '0c03e9f2-8af7-47b9-b408-89c7994c925a').
    Replace('staleHook = restoreStrongHost', '').
    Replace('"os"', '').
    Replace('var strongHostFile = filepath.Join(os.TempDir(), "net-merge-weakhost.txt")', '').
    Replace('os.WriteFile(strongHostFile, []byte(strings.Join(strongHost.restore, "\n")), 0o600)', '').
    Replace('os.Remove(strongHostFile)', '').
    Replace('exec.Command("powershell",', 'exec.Command(filepath.Join(systemDirectory(), "WindowsPowerShell", "v1.0", "powershell.exe"),').
    Replace('exec.Command(name, args...)', 'exec.Command(filepath.Join(systemDirectory(), name+".exe"), args...)')
$platform = [regex]::Replace($platform, '(?s)func restoreStrongHost\(\) \{.*?\n\}', '')
$platform = $platform.
    Replace('"fmt"', "`"context`"`n`"fmt`"").
    Replace('run("route", "add", dst[0], "mask", dst[1], "0.0.0.0", "metric", "1", "if", idx)', 'leasedRoute("ipv4", "add", dst[0]+"/1", idx)').
    Replace('run("route", "delete", dst[0], "mask", dst[1], "0.0.0.0", "if", strconv.Itoa(idx))', 'run("netsh", "interface", "ipv4", "delete", "route", "prefix="+dst[0]+"/1", "interface="+strconv.Itoa(idx), "store=active")').
    Replace('run("netsh", "interface", "ipv6", "add", "route", "prefix="+p, "interface="+idx, "metric=1", "store=active")', 'leasedRoute("ipv6", "add", p, idx)').
    Replace('cmd := exec.Command(filepath.Join(systemDirectory(), name+".exe"), args...)', "ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)`ndefer cancel()`ncmd := exec.CommandContext(ctx, filepath.Join(systemDirectory(), name+`".exe`"), args...)")
$platform += @"

func leasedRoute(family, verb, prefix, index string) error {
    return run("netsh", "interface", family, verb, "route", "prefix="+prefix,
        "interface="+index, "metric=1", "validlifetime=35", "preferredlifetime=35", "store=active")
}

func (t *Tun) RefreshDonutRoutes() error {
    t.mu.Lock()
    defer t.mu.Unlock()
    if !t.on {
        return nil
    }
    idx := strconv.Itoa(t.idx)
    for _, dst := range routes4win {
        if err := leasedRoute("ipv4", "set", dst[0]+"/1", idx); err != nil {
            return err
        }
    }
    for _, prefix := range routes6 {
        // IPv6 installation is best-effort, and an absent route leaves Windows routing active.
        _ = leasedRoute("ipv6", "set", prefix, idx)
    }
    return nil
}

func systemDirectory() string {
    dir, err := windows.GetSystemDirectory()
    if err != nil {
        panic(err)
    }
    return dir
}
"@
[IO.File]::WriteAllText($windowsTun, $platform)

Push-Location $source
try {
    gofmt -w internal/nics/nics.go internal/nics/info_windows.go internal/engine/sched.go internal/engine/probe.go internal/engine/balancer.go internal/tun/tun.go internal/tun/tun_windows.go
    if ($LASTEXITCODE -ne 0) { throw 'System Merge sources could not be formatted.' }
    go test ./cmd/donut-system-merge ./internal/engine ./internal/nics ./internal/tun
    if ($LASTEXITCODE -ne 0) { throw 'System Merge engine tests failed.' }
    go build -trimpath -o (Join-Path $destination 'DonutBoost.SystemMerge.exe') ./cmd/donut-system-merge
    if ($LASTEXITCODE -ne 0) { throw 'System Merge engine build failed.' }
    & (Join-Path $destination 'DonutBoost.SystemMerge.exe') --check
    if ($LASTEXITCODE -ne 0) { throw 'System Merge executable check failed.' }
    if (!$DriverArchive) {
        curl.exe -fsSL --retry 2 --max-time 60 'https://www.wintun.net/builds/wintun-0.14.1.zip' -o $driverZip
        if ($LASTEXITCODE -ne 0) { throw 'Wintun download failed.' }
    }
    if ((Get-FileHash $driverZip).Hash -ne '07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51') {
        throw 'Wintun download failed verification.'
    }
    Expand-Archive -LiteralPath $driverZip -DestinationPath $work
    $dll = Join-Path $work 'wintun/bin/amd64/wintun.dll'
    $signature = Get-AuthenticodeSignature $dll
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'WireGuard LLC') {
        throw "Wintun signature check failed: $($signature.Status)"
    }
    Copy-Item $dll $destination
    Copy-Item (Join-Path $work 'wintun/LICENSE.txt') (Join-Path $destination 'wintun-LICENSE.txt')
    Copy-Item LICENSE (Join-Path $destination 'SystemMerge-LICENSE.txt')
    Copy-Item THIRD-PARTY-NOTICES.md (Join-Path $destination 'SystemMerge-THIRD-PARTY-NOTICES.md')
} finally {
    Pop-Location
}
