package engine

import (
	"net"
	"testing"

	"net-merge/internal/nics"
)

func TestDonutTetherRejoinsWithNewInterfaceIndices(t *testing.T) {
	tether := nics.Nic{Name: "USB tether", Index: 14, Index6: 29, IP: net.ParseIP("192.168.42.2"), IP6: net.ParseIP("2001:db8::2"), Weight: 1}
	s := NewScheduler([]nics.Nic{tether})
	old := s.AcquireFor(Fam6, nil)
	defer s.ReleaseFor(old, Fam6)
	if old.donutInterfaceIndex(Fam4) != 14 || old.donutInterfaceIndex(Fam6) != 29 {
		t.Fatal("IPv4 and IPv6 must bind using their respective Windows interface indices")
	}
	s.SetState(old, Fam6, false)
	s.Update(nil)
	tether.Index, tether.Index6 = 15, 30
	s.Update([]nics.Nic{tether})

	current := s.AcquireFor(Fam6, nil)
	defer s.ReleaseFor(current, Fam6)
	if current == old || current.donutInterfaceIndex(Fam4) != 15 || current.donutInterfaceIndex(Fam6) != 30 {
		t.Fatal("reconnected tether must use its new indices while old connections drain")
	}
	if current.state[Fam6] != stateUnknown {
		t.Fatal("reconnected tether must receive a fresh reachability check")
	}
}
