package engine

import (
	"math"
	"time"
)

const donutTrialCooldown = 3 * time.Second

func (sl *Slot) donutHasUsableCapacity(family Family, now time.Time) bool {
	return sl.present && sl.ip(family) != nil && sl.state[family] != stateDown && !now.Before(sl.downUntil[family])
}

func donutHasMeasuredLink(pool []*Slot, family Family, now time.Time) bool {
	for _, slot := range pool {
		if slot.donutHasUsableCapacity(family, now) && slot.state[family] == stateUp && slot.peak[family] >= minMeasuredPeak {
			return true
		}
	}
	return false
}

func donutResponsiveScore(slot *Slot, family Family, flowScore float64) float64 {
	baseline := time.Duration(slot.donutBaseRTT[family].Load())
	if baseline <= 0 {
		return 1e6 + flowScore
	}
	delay := time.Duration(slot.donutDelay[family].Load())
	return (baseline + 2*delay).Seconds() + math.Min(flowScore, 10)*0.001
}

func donutReferenceCapacity(pool []*Slot, family Family) float64 {
	reference := 0.0
	for _, slot := range pool {
		capacity := slot.peak[family]
		if limit := slot.limit.Load(); limit != nil {
			cap := limit.mbitPerSec * bytesPerMbit
			if capacity < minMeasuredPeak {
				capacity = cap
			} else {
				capacity = math.Min(capacity, cap)
			}
		}
		reference = math.Max(reference, capacity)
	}
	return reference
}

// A configured cap is a capacity ceiling even before this link has a throughput sample.
func donutColdCapScore(slot *Slot, family Family, score, reference float64) float64 {
	if slot.peak[family] >= minMeasuredPeak || reference < minMeasuredPeak {
		return score
	}
	penalty := 2.5
	if limit := slot.limit.Load(); limit != nil {
		penalty = math.Min(20, math.Max(penalty, reference/(limit.mbitPerSec*bytesPerMbit)))
	}
	return score * penalty
}

// Called under the scheduler lock. Learn from ordinary traffic after a successful
// reachability probe, with a bounded share of new TCP connections.
func (s *Scheduler) donutTrialLink(pool []*Slot, family Family, reference float64, now time.Time) *Slot {
	if len(pool) < 2 || reference < minMeasuredPeak {
		return nil
	}
	var candidate *Slot
	hasMeasuredPeer := false
	for _, slot := range pool {
		if !slot.donutHasUsableCapacity(family, now) || slot.state[family] != stateUp {
			continue
		}
		if slot.peak[family] >= minMeasuredPeak {
			hasMeasuredPeer = true
			continue
		}
		if slot.busy(family) != 0 || now.Before(slot.donutTrialAfter[family]) {
			continue
		}
		if limit := slot.limit.Load(); limit != nil && limit.mbitPerSec*bytesPerMbit < reference/4 {
			continue
		}
		if candidate == nil || slot.donutTrialAfter[family].Before(candidate.donutTrialAfter[family]) {
			candidate = slot
		}
	}
	if candidate == nil || !hasMeasuredPeer {
		return nil
	}
	s.donutTrialTurns[family]++
	if s.donutTrialTurns[family]%8 != 0 {
		return nil
	}
	return candidate
}

// Keep flow count as a reservation for new sockets whose traffic has not been sampled.
func donutFlowScore(slot *Slot, family Family, busy int64, automatic bool) float64 {
	score := float64(busy+1) / slot.weight[family]
	peak := slot.peak[family]
	if !automatic || peak < minMeasuredPeak {
		return score
	}

	relayRate := slot.rateIn[family] + slot.rateOut[family]
	linkRate := slot.linkRateIn + slot.linkRateOut
	capacity := peak
	sharedCapacity := math.Max(slot.peak[Fam4], slot.peak[Fam6])
	if limit := slot.limit.Load(); limit != nil {
		// The upstream cap is per direction. A recently capped link can have an
		// old, much higher peak, so weight new work by its current ceiling.
		capacity = math.Min(peak, limit.mbitPerSec*bytesPerMbit)
		sharedCapacity = math.Min(sharedCapacity, limit.mbitPerSec*bytesPerMbit)
		score *= peak / capacity
		relayRate = math.Max(slot.rateIn[family], slot.rateOut[family])
		linkRate = math.Max(slot.linkRateIn, slot.linkRateOut)
	}
	utilization := math.Min(1, math.Max(relayRate/capacity, linkRate/sharedCapacity))
	// Keep measured capacity dominant on lightly loaded links, then favor spare
	// capacity more strongly as a link approaches its observed limit.
	pressure := 0.20*utilization + 0.60*utilization*utilization
	latencyPenalty := math.Min(2, float64(slot.donutDelay[family].Load())/float64(75*time.Millisecond))
	return score * (1 + pressure) * (1 + latencyPenalty)
}
