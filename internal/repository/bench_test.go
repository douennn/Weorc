package repository

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/douennn/weorc/internal/database"
)

// BenchmarkListTasks is the read-amplification trigger at two reference shapes (500, 2000
// rows): depth/cross-product shape, every scan branch; the gate runs it for numbers, no threshold fires it.
func BenchmarkListTasks(b *testing.B) {
	for _, size := range []int{500, 2000} {
		b.Run(fmt.Sprintf("rows=%d", size), func(b *testing.B) {
			repo := newBenchRepo(b)
			seedBenchTree(b, repo, size)
			ctx := context.Background()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if _, err := repo.ListTasks(ctx); err != nil {
					b.Fatalf("ListTasks: %v", err)
				}
			}
		})
	}
}

// Pins the keyword that keeps the read linear: measured 38× (1180 ms → 31 ms). A timing
// gate would be flaky, so the cause is pinned — dropping MATERIALIZED goes red here.
func TestDisplayLiveCTEIsMaterialized(t *testing.T) {
	if !strings.Contains(tasksDisplaySQL, "live AS MATERIALIZED (") {
		t.Fatal("tasksDisplaySQL must declare its live CTE MATERIALIZED — dropping it re-evaluates the CTE per walk row (O(n²), see BenchmarkListTasks)")
	}
}

// newBenchRepo is setupTestTasks' shape for *testing.B — a fresh migrated in-memory db;
// the benchmark drives the same read production serves.
func newBenchRepo(b *testing.B) *Repository {
	b.Helper()
	db, err := database.NewDatabase(context.Background(), newTestLogger(), ":memory:")
	if err != nil {
		b.Fatalf("NewDatabase: %v", err)
	}
	b.Cleanup(func() { _ = db.Close() })
	return New(db, newTestLogger())
}

// seedBenchTree inserts n live tasks in one transaction: a depth/cross-product shape with
// every nullable scan branch, rows by raw SQL because CreateTask re-reads the tree (quadratic setup).
func seedBenchTree(b *testing.B, r *Repository, n int) {
	b.Helper()
	ctx := context.Background()

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		b.Fatalf("begin seed: %v", err)
	}
	rollback := func(err error) {
		_ = tx.Rollback()
		b.Fatalf("seed: %v", err)
	}

	// Three goals, tagged onto every 7th task — attachGoals' scan has rows.
	for g := 0; g < 3; g++ {
		if _, err := tx.ExecContext(ctx,
			"INSERT INTO goals (id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
			fmt.Sprintf("01GB%020d", g), fmt.Sprintf("Goal %d", g), "#336699",
			benchStamp, benchStamp); err != nil {
			rollback(err)
		}
	}

	stmt, err := tx.PrepareContext(ctx, `
INSERT INTO tasks (id, parent_id, title, description, status_id, priority,
                   size_id, due_date, position, completed_at,
                   created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		rollback(err)
	}
	defer func() { _ = stmt.Close() }()

	mostRecentRoot := ""
	sibling := map[string]int{} // parent id → next position index
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("01BT%010d", i)
		parentID := ""
		switch {
		case i%25 == 0:
			mostRecentRoot = id
		case i%3 == 0:
			parentID = mostRecentRoot // anchor to the current root
		default:
			parentID = fmt.Sprintf("01BT%010d", i-1) // chain off the previous row
		}

		statusID := idStatusTodo
		switch {
		case i%11 == 0:
			statusID = onHoldStatusID // blocking — held/blocked/blockers facts
		case i%5 == 0:
			statusID = idStatusDone
		case i%2 == 0:
			statusID = idStatusDoing
		}
		var completedAt any
		if statusID == idStatusDone {
			completedAt = benchStamp
		}

		var priority any
		if i%3 == 0 {
			priority = i%4 + 1
		}
		var sizeID any
		switch i % 4 {
		case 0:
			sizeID = idSizeS
		case 2:
			sizeID = idSizeL
		}
		var dueDate, description any
		if i%4 == 1 {
			dueDate = "2026-11-20"
		}
		if i%9 == 0 {
			description = "benchmark context"
		}

		if _, err := stmt.ExecContext(ctx, id, nullString(parentID),
			fmt.Sprintf("Bench task %05d", i), description, statusID, priority,
			sizeID, dueDate,
			fmt.Sprintf("%010d", sibling[parentID]), completedAt,
			benchStamp, benchStamp); err != nil {
			rollback(err)
		}
		sibling[parentID]++

		if i%7 == 0 {
			if _, err := tx.ExecContext(ctx,
				"INSERT INTO task_goals (task_id, goal_id) VALUES (?, ?)",
				id, fmt.Sprintf("01GB%020d", i%3)); err != nil {
				rollback(err)
			}
		}
	}

	if err := tx.Commit(); err != nil {
		b.Fatalf("commit seed: %v", err)
	}
}

// benchStamp is one fixed ISO-8601 UTC instant for every seeded timestamp —
// the reads compare lexicographically and never read the clock.
const benchStamp = "2026-11-01T00:00:00.000Z"

// nullString maps "" to SQL NULL — parent_id is nullable and an empty string
// would violate the tree's root convention.
func nullString(v string) any {
	if v == "" {
		return nil
	}
	return v
}
