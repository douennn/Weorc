package repository

import (
	"context"
	"sort"
	"time"

	"github.com/douennn/weorc/internal/models"
)

// Next-up: the locked ladder (design §1/§3) — the targeted query behind
// Home's first section. Ready set = "everything open": own type open
// (in-progress work APPEARS), not held by an own blocking status, and not
// blocked by a blocking-status ancestor. Cancelled and done both drop out
// through their type. Order: overdue → priority desc → due asc →
// size-points asc, with the undated/unprioritised tail in tree-position
// order — nothing hides until it's late.

// NextUp returns the actionable tasks in ladder order. Today is the
// VIEWER's calendar day: this process and the window share a machine (the
// single-user desktop posture), so the machine's local date is their day —
// the same clock the SPA's due badges, filters and capture grammar read
// (frontend/src/lib/day.ts). Timestamps stay UTC; only day comparisons are
// local. A browser on another machine (server mode) reads the ladder against
// this host's day — accepted, and recorded on the audit map's ticket 02.
func (r *Repository) NextUp(ctx context.Context) ([]models.TaskRecord, error) {
	records, err := r.ListTasks(ctx)
	if err != nil {
		return nil, err
	}

	children := make(map[string][]string)
	for _, rec := range records {
		if rec.ParentID != nil {
			children[*rec.ParentID] = append(children[*rec.ParentID], rec.ID)
		}
	}

	// The viewer's local calendar day — one reading, no parse.
	todayStr := time.Now().Format("2006-01-02")
	ready := []models.TaskRecord{}
	for _, rec := range records {
		// Everything open: own type open (facts ride the record — the ladder
		// never re-queries statuses), not held by an own blocking status
		// (Held — the own-hold exclusion), and not blocked by a blocking-
		// status ancestor. Done and cancelled drop through their type.
		if rec.StatusType != statusTypeOpen || rec.Held || rec.Blocked {
			continue
		}
		ready = append(ready, rec)
	}

	dfsIndex := treeDFSIndex(records, children)
	sort.SliceStable(ready, func(i, j int) bool {
		return nextUpLess(ready[i], ready[j], todayStr, dfsIndex)
	})
	return ready, nil
}

// nextUpLess: the ladder comparator. Overdue leads (the dated-pin rung was
// retired with the pins cut — data model doc §5; a task due today leads
// naturally); then priority desc = lower number first (p1 leads); nil
// priority/due/points sort after set values; the final tiebreak is
// depth-first tree position.
func nextUpLess(a, b models.TaskRecord, todayStr string, dfsIndex map[string]int) bool {
	// Overdue = a set, non-empty due before today. Empty strings never read
	// overdue ("" sorts before every date lexicographically — legacy cleared
	// rows could exist before the write seam enforced NULL-on-clear).
	aOverdue := a.DueDate != nil && *a.DueDate != "" && *a.DueDate < todayStr
	bOverdue := b.DueDate != nil && *b.DueDate != "" && *b.DueDate < todayStr
	if aOverdue != bOverdue {
		return aOverdue
	}
	if aOverdue && a.DueDate != nil && b.DueDate != nil && *a.DueDate != *b.DueDate {
		return *a.DueDate < *b.DueDate
	}

	aPri, bPri := a.Priority, b.Priority
	if (aPri == nil) != (bPri == nil) {
		return aPri != nil
	}
	if aPri != nil && *aPri != *bPri {
		return *aPri < *bPri
	}

	if (a.DueDate == nil) != (b.DueDate == nil) {
		return a.DueDate != nil
	}
	if a.DueDate != nil && *a.DueDate != *b.DueDate {
		return *a.DueDate < *b.DueDate
	}

	aEff, bEff := a.PointsTotal, b.PointsTotal
	if (aEff == nil) != (bEff == nil) {
		return aEff != nil
	}
	if aEff != nil && *aEff != *bEff {
		return *aEff < *bEff
	}

	return dfsIndex[a.ID] < dfsIndex[b.ID]
}

// treeDFSIndex: depth-first tree order (siblings by position, ULID tiebreak)
// — the tail order the ladder promises.
func treeDFSIndex(records []models.TaskRecord, children map[string][]string) map[string]int {
	// One lookup map — the sibling sort runs many comparisons; an O(n) scan
	// per comparison made the ordering O(n^2 log n)-ish.
	byID := make(map[string]*models.TaskRecord, len(records))
	for i := range records {
		byID[records[i].ID] = &records[i]
	}

	siblingOrder := func(ids []string) {
		sort.Slice(ids, func(i, j int) bool {
			ra, rb := byID[ids[i]], byID[ids[j]]
			if ra == nil || rb == nil {
				return ids[i] < ids[j]
			}
			if ra.Position != rb.Position {
				return ra.Position < rb.Position
			}
			return ra.ID < rb.ID
		})
	}

	index := make(map[string]int, len(records))
	next := 0
	var walk func(id string)
	walk = func(id string) {
		index[id] = next
		next++
		kids := append([]string{}, children[id]...)
		siblingOrder(kids)
		for _, kid := range kids {
			walk(kid)
		}
	}

	var roots []string
	for _, rec := range records {
		if rec.ParentID == nil {
			roots = append(roots, rec.ID)
		}
	}
	siblingOrder(roots)
	for _, root := range roots {
		walk(root)
	}
	return index
}
