package repository

import (
	"testing"

	"github.com/douennn/weorc/internal/models"
)

// Pure comparator tests for the Next-up ladder — the lock is the ORDER:
// overdue → priority desc → due asc → effort asc → tree position.
func TestNextUpLess(t *testing.T) {
	today := "2026-10-10"
	rec := func(id string, opts func(*models.TaskRecord)) models.TaskRecord {
		r := models.TaskRecord{ID: id, Title: id, Position: id}
		opts(&r)
		return r
	}

	t.Run("an empty-string due never reads overdue (legacy cleared rows)", func(t *testing.T) {
		cleared := rec("cleared", func(r *models.TaskRecord) { r.DueDate = strPtr("") })
		old := rec("old", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-01") })
		if !nextUpLess(old, cleared, today, nil) {
			t.Fatal("a real overdue date must lead a legacy empty-string due")
		}
		if nextUpLess(cleared, old, today, nil) {
			t.Fatal("an empty-string due must not lead (it is not overdue)")
		}
	})

	t.Run("overdue leads, earlier due first among overdue", func(t *testing.T) {
		old := rec("old", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-01") })
		newer := rec("newer", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-09") })
		future := rec("future", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-20") })
		undated := rec("undated", func(*models.TaskRecord) {})
		if !nextUpLess(old, newer, today, nil) || nextUpLess(newer, old, today, nil) {
			t.Fatal("earlier overdue due-date should lead")
		}
		if !nextUpLess(newer, future, today, nil) || !nextUpLess(newer, undated, today, nil) {
			t.Fatal("overdue should lead everything not overdue")
		}
	})

	t.Run("priority desc after the overdue group; unset priority last", func(t *testing.T) {
		p1 := rec("p1", func(r *models.TaskRecord) { r.Priority = intPtr(1) })
		p2 := rec("p2", func(r *models.TaskRecord) { r.Priority = intPtr(2) })
		none := rec("none", func(*models.TaskRecord) {})
		if !nextUpLess(p1, p2, today, nil) || nextUpLess(p2, p1, today, nil) {
			t.Fatal("p1 should lead p2 (priority desc = lower number first)")
		}
		if !nextUpLess(p2, none, today, nil) {
			t.Fatal("a set priority should beat an unset one")
		}
	})

	t.Run("due asc after priority; unset due last", func(t *testing.T) {
		early := rec("early", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-12") })
		late := rec("late", func(r *models.TaskRecord) { r.DueDate = strPtr("2026-10-15") })
		undated := rec("undated", func(*models.TaskRecord) {})
		if !nextUpLess(early, late, today, nil) {
			t.Fatal("earlier due should lead")
		}
		if !nextUpLess(late, undated, today, nil) {
			t.Fatal("a set due should beat an unset one")
		}
	})

	t.Run("effort asc as the last data key", func(t *testing.T) {
		small := rec("small", func(r *models.TaskRecord) { r.PointsTotal = intPtr(1) })
		big := rec("big", func(r *models.TaskRecord) { r.PointsTotal = intPtr(8) })
		none := rec("none", func(*models.TaskRecord) {})
		if !nextUpLess(small, big, today, nil) {
			t.Fatal("smaller effort should lead")
		}
		if !nextUpLess(big, none, today, nil) {
			t.Fatal("an estimated effort should beat an unestimated one")
		}
	})

	t.Run("tree position breaks the fully-unprioritised undated tail", func(t *testing.T) {
		a := rec("a", func(*models.TaskRecord) {})
		b := rec("b", func(*models.TaskRecord) {})
		index := map[string]int{"a": 0, "b": 5}
		if !nextUpLess(a, b, today, index) || nextUpLess(b, a, today, index) {
			t.Fatal("the DFS index should order the tail")
		}
	})
}
