package engine

func (sl *Slot) donutInterfaceIndex(f Family) int {
	if f == Fam6 && sl.index6 > 0 {
		return sl.index6
	}
	return sl.Index
}
