package repository

import (
	"context"
	"sort"
	"time"

	"github.com/douennn/weorc/internal/models"
)

// Next-up: the ladder. Actionable = own type open, not own-held, not blocked by a blocking
// ancestor; overdue → priority → due → points → tree position — nothing hides until late.

// NextUp returns the actionable tasks in ladder order. Today is the viewer's local
// calendar day (the window shares this machine; timestamps stay UTC, days local — server mode: this host's day).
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
		// Everything open: own type open (facts ride the record — the ladder never
		// re-queries statuses), not own-held, not blocked by a blocking ancestor.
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

// nextUpLess: overdue leads; priority desc (lower first); nils sort after set values;
// the final tiebreak is depth-first tree position.
func nextUpLess(a, b models.TaskRecord, todayStr string, dfsIndex map[string]int) bool {
	// Overdue = a set, non-empty due before today. Empty strings never read overdue
	// ("" sorts first; legacy rows could predate the NULL-on-clear seam).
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
