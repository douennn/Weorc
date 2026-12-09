package repository

import (
	"context"
	"testing"
	"time"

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

// TestNextUpReadsTheViewersLocalDay pins the ladder's day against a fixed
// NON-UTC zone. This machine and CI run UTC, where a UTC-based ladder day
// and the local day read the same — no test on a UTC box can tell them apart —
// so the zone is chosen to differ from UTC at this instant, and each of the
// two assertions catches a UTC reading in one of the two zone directions.
func TestNextUpReadsTheViewersLocalDay(t *testing.T) {
	// Ahead of UTC from 10:00 on (local date = UTC date + 1), behind it
	// before then (local date = UTC date − 1): one of the two always makes
	// the days differ, so the rules can never agree inside this test.
	offset := -12 * 3600
	if time.Now().UTC().Hour() >= 10 {
		offset = 14 * 3600
	}
	previous := time.Local
	time.Local = time.FixedZone("audit", offset)
	t.Cleanup(func() { time.Local = previous })

	localDay := func(offsetDays int) string {
		return time.Now().AddDate(0, 0, offsetDays).Format("2006-01-02")
	}
	if localDay(0) == time.Now().UTC().Format("2006-01-02") {
		t.Fatal("the chosen zone must read a different day than UTC, or this test proves nothing")
	}
	ctx := context.Background()

	t.Run("a task due the viewer's yesterday leads a p1 that is undated", func(t *testing.T) {
		repo := setupTestTasks(t)
		yesterday, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "due yesterday", StatusID: idStatusTodo, DueDate: localDay(-1)})
		if err != nil {
			t.Fatalf("create overdue: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "p1 undated", StatusID: idStatusTodo, Priority: intPtr(1)}); err != nil {
			t.Fatalf("create p1: %v", err)
		}
		ladder, err := repo.NextUp(ctx)
		if err != nil {
			t.Fatalf("next-up: %v", err)
		}
		// Overdue outranks priority — under a UTC reading this date was
		// still "today" in the zone above, so the p1 would have led.
		if len(ladder) != 2 || ladder[0].ID != yesterday.Task.ID {
			t.Fatalf("ladder leads with %v, want the task due the viewer's yesterday", ladderTitles(ladder))
		}
	})

	t.Run("a p1 that is undated leads a task due the viewer's today", func(t *testing.T) {
		repo := setupTestTasks(t)
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "due today", StatusID: idStatusTodo, DueDate: localDay(0)}); err != nil {
			t.Fatalf("create due today: %v", err)
		}
		if _, err := repo.CreateTask(ctx, models.CreateTaskRequest{Title: "p1 undated", StatusID: idStatusTodo, Priority: intPtr(1)}); err != nil {
			t.Fatalf("create p1: %v", err)
		}
		ladder, err := repo.NextUp(ctx)
		if err != nil {
			t.Fatalf("next-up: %v", err)
		}
		// "Due today" is not overdue, so priority decides — under a UTC
		// reading the zone below reads this date as yesterday and leads with it.
		if len(ladder) != 2 || ladder[0].Title != "p1 undated" {
			t.Fatalf("ladder leads with %v, want the p1 (the viewer's today is not overdue)", ladderTitles(ladder))
		}
	})
}

func ladderTitles(records []models.TaskRecord) []string {
	out := make([]string, len(records))
	for i, rec := range records {
		out[i] = rec.Title
	}
	return out
}
