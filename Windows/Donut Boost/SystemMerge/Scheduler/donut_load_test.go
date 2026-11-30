package engine

import (
	"net"
	"testing"
	"time"

	"net-merge/internal/nics"
)

func TestDonutSchedulerUsesColdSpeedCap(t *testing.T) {
	scheduler := NewScheduler([]nics.Nic{
		{Name: "capped", IP: net.ParseIP("192.0.2.1"), Weight: 1},
		{Name: "fast", IP: net.ParseIP("198.51.100.1"), Weight: 1},
	})
	scheduler.SetAuto(true)
	scheduler.SetLimit("capped", 5)
	for _, slot := range scheduler.slots {
		if slot.Name == "fast" {
			slot.peak[Fam4] = 40_000_000
		}
	}
	for i := 0; i < 20; i++ {
		slot := scheduler.AcquireFor(Fam4, nil)
		if slot == nil || slot.Name != "fast" {
			t.Fatal("cold capped link should not tie the fast idle link")
		}
		scheduler.ReleaseFor(slot, Fam4)
	}
	slot := scheduler.AcquireFor(Fam4, map[string]struct{}{"fast": {}})
	if slot == nil || slot.Name != "capped" {
		t.Fatal("capped link should still work when it is the only eligible link")
	}
	scheduler.ReleaseFor(slot, Fam4)
}

func TestDonutTrialIsBoundedAndOnlyUsesHealthyLinks(t *testing.T) {
	s := NewScheduler([]nics.Nic{
		{Name: "wifi", IP: net.ParseIP("192.0.2.1"), IP6: net.ParseIP("2001:db8::1"), Weight: 1},
		{Name: "tether", IP: net.ParseIP("198.51.100.1"), IP6: net.ParseIP("2001:db8::2"), Weight: 1},
	})
	s.SetAuto(true)
	now := time.Now()
	s.now = func() time.Time { return now }
	wifi, tether := s.slots[0], s.slots[1]
	wifi.peak = [2]float64{20_000_000, 20_000_000}
	for _, family := range []Family{Fam4, Fam6} {
		s.SetState(wifi, family, true)
		s.SetState(tether, family, false)
	}
	for i := 0; i < 12; i++ {
		if link := s.AcquireFor(Fam4, nil); link != wifi {
			t.Fatal("a down tether received a connection")
		} else {
			s.ReleaseFor(link, Fam4)
		}
	}
	s.SetState(tether, Fam4, true)
	for i := 1; i <= 16; i++ {
		link := s.AcquireFor(Fam4, nil)
		expected := wifi
		if i == 8 {
			expected = tether
		}
		if link != expected {
			t.Fatalf("connection %d used %s, wanted %s", i, link.Name, expected.Name)
		}
		s.ReleaseFor(link, Fam4)
	}
	if !tether.donutTrialAfter[Fam6].IsZero() || s.donutTrialTurns[Fam6] != 0 {
		t.Fatal("IPv4 trials leaked into IPv6 state")
	}
	tether.peak = [2]float64{7_000_000, 35_000_000}
	s.SetState(tether, Fam6, true)
	if tether.peak[Fam4] != 7_000_000 || tether.peak[Fam6] != 0 {
		t.Fatal("IPv6 recovery should reset only the IPv6 estimate")
	}
}

func TestDonutFlowScoreSeparatesProtocolAndSharedUtilization(t *testing.T) {
	link := &Slot{weight: [2]float64{1, 1}, peak: [2]float64{5_000_000, 80_000_000},
		linkRateIn: 10_000_000, rateIn: [2]float64{0, 10_000_000}}
	if score := donutFlowScore(link, Fam4, 0, true); score >= 1.1 {
		t.Fatalf("IPv6 traffic made an idle IPv4 path look saturated: %.2f", score)
	}
	link.rateIn[Fam4] = 5_000_000
	if score := donutFlowScore(link, Fam4, 0, true); score < 1.75 {
		t.Fatalf("IPv4 traffic did not count against its own capacity: %.2f", score)
	}
}

func TestDonutWeightsExcludeUnavailableCapacity(t *testing.T) {
	s := NewScheduler([]nics.Nic{
		{Name: "fast", IP: net.ParseIP("192.0.2.1"), Weight: 1},
		{Name: "slow", IP: net.ParseIP("192.0.2.2"), Weight: 1},
		{Name: "unavailable", IP: net.ParseIP("192.0.2.3"), Weight: 1},
	})
	s.SetAuto(true)
	fast, slow, unavailable := s.slots[0], s.slots[1], s.slots[2]
	fast.peak[Fam4], slow.peak[Fam4], unavailable.peak[Fam4] = 20e6, 5e6, 1e9
	s.SetState(fast, Fam4, true)
	s.SetState(slow, Fam4, true)
	s.SetState(unavailable, Fam4, true)
	for _, failedProbe := range []bool{false, true} {
		if failedProbe {
			s.SetState(unavailable, Fam4, false)
		} else {
			s.Fail(unavailable, Fam4, time.Minute)
		}
		s.Tick(time.Second)
		if fast.weight[Fam4] != 1 || slow.weight[Fam4] < 0.24 || slow.weight[Fam4] > 0.27 {
			t.Fatalf("unavailable peak distorted healthy weights: %.2f and %.2f", fast.weight[Fam4], slow.weight[Fam4])
		}
	}
}

func TestDonutOrdinarySelectionRespectsColdCooldown(t *testing.T) {
	s := NewScheduler([]nics.Nic{
		{Name: "wifi", IP: net.ParseIP("192.0.2.1"), Weight: 1},
		{Name: "tether", IP: net.ParseIP("192.0.2.2"), Weight: 1},
	})
	s.SetAuto(true)
	now := time.Now()
	s.now = func() time.Time { return now }
	wifi, tether := s.slots[0], s.slots[1]
	wifi.peak[Fam4] = 20e6
	wifi.actF[Fam4].Store(6)
	s.SetState(wifi, Fam4, true)
	s.SetState(tether, Fam4, true)
	if link := s.AcquireFor(Fam4, nil); link != tether {
		t.Fatal("busy Wi-Fi should let the cold tether try one connection")
	} else {
		s.ReleaseFor(link, Fam4)
	}
	for range 2 {
		if link := s.AcquireFor(Fam4, nil); link != wifi {
			t.Fatal("ordinary scheduling bypassed the tether cooldown")
		} else {
			s.ReleaseFor(link, Fam4)
		}
	}
	s.SetState(wifi, Fam4, false)
	if link := s.AcquireFor(Fam4, nil); link != tether {
		t.Fatal("cooldown should allow the only healthy link to carry traffic")
	} else {
		s.ReleaseFor(link, Fam4)
	}
}

func TestDonutFlowScorePenalizesLatencyAboveBaseline(t *testing.T) {
	clear := &Slot{weight: [2]float64{1}, peak: [2]float64{20_000_000}}
	delayed := &Slot{weight: [2]float64{1}, peak: [2]float64{20_000_000}}
	delayed.donutDelay[Fam4].Store(int64(75 * time.Millisecond))
	if donutFlowScore(delayed, Fam4, 0, true) != 2*donutFlowScore(clear, Fam4, 0, true) {
		t.Fatal("elevated latency should increase the automatic score")
	}
	if donutFlowScore(delayed, Fam4, 0, false) != donutFlowScore(clear, Fam4, 0, false) {
		t.Fatal("manual weights should ignore latency")
	}
}

func TestDonutFlowScorePrefersSpareCapacity(t *testing.T) {
	saturated := &Slot{weight: [2]float64{1}, peak: [2]float64{20_000_000}, linkRateIn: 20_000_000}
	spare := &Slot{weight: [2]float64{0.9}, peak: [2]float64{18_000_000}}
	if donutFlowScore(spare, Fam4, 1, true) >= donutFlowScore(saturated, Fam4, 1, true) {
		t.Fatal("a link with spare capacity should outrank the saturated link")
	}
	if donutFlowScore(saturated, Fam4, 1, false) != 2 {
		t.Fatal("manual weights should ignore throughput measurements")
	}
	slow := &Slot{weight: [2]float64{0.25}, peak: [2]float64{5_000_000}}
	if donutFlowScore(saturated, Fam4, 1, true) >= donutFlowScore(slow, Fam4, 0, true) {
		t.Fatal("a busy fast link should still outrank a much slower idle tether")
	}
	unmeasured := &Slot{weight: [2]float64{1}, linkRateIn: 20_000_000}
	if donutFlowScore(unmeasured, Fam4, 1, true) != 2 {
		t.Fatal("an unmeasured link should keep the original score")
	}
}

func TestDonutFlowScoreAppliesNewCapBeforeOldPeakDecays(t *testing.T) {
	capped := &Slot{weight: [2]float64{1}, peak: [2]float64{15_000_000}}
	free := &Slot{weight: [2]float64{0.5}, peak: [2]float64{7_500_000}}
	capped.limit.Store(&limitPair{mbitPerSec: 5})
	if donutFlowScore(capped, Fam4, 0, true) <= donutFlowScore(free, Fam4, 1, true) {
		t.Fatal("a fresh speed cap should reduce scheduled work immediately")
	}
}

func TestDonutFlowScoreUsesFasterLinkUntilItsCapacityIsBusy(t *testing.T) {
	fast := &Slot{weight: [2]float64{1}, peak: [2]float64{40_000_000}, linkRateIn: 5_000_000}
	other := &Slot{weight: [2]float64{0.6}, peak: [2]float64{24_000_000}}
	if donutFlowScore(fast, Fam4, 0, true) >= donutFlowScore(other, Fam4, 0, true) {
		t.Fatal("spare capacity on the faster link should get the new connection")
	}
	fast.linkRateIn = 40_000_000
	if donutFlowScore(fast, Fam4, 0, true) <= donutFlowScore(other, Fam4, 0, true) {
		t.Fatal("the second link should get new work while the faster link is saturated")
	}
}
