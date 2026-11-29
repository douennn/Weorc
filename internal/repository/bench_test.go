package repository

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/douennn/weorc/internal/database"
)

// BenchmarkListTasks is the read-amplification trigger (architecture §11):
// ns/op for the full-tree display CTE at the two reference shapes — 500 and
// 2000 live rows. The shape is generated here so it carries depth and subtree
// cross-products rather than a flat list; the field spread walks every scan
// branch the read shape has. The gate runs it for the numbers — no threshold
// fires it. A future fix (NextUp record reuse, then the scoped envelope
// recompute — the order architecture §11 locks) compares its before/after
// against these baselines.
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

// TestDisplayLiveCTEIsMaterialized pins the keyword that keeps the read
// linear. It carries a measured 38×: without it SQLite re-evaluates the live
// CTE once per row of the recursive subtree walk (2000 rows = 1180 ms; with
// the keyword 31 ms — BenchmarkListTasks). A timing gate would be the other
// way to catch a regression and would be flaky on any slower machine, so the
// cause is pinned instead: a "simplification" that drops the keyword goes
// red here rather than reintroducing the O(n²) read silently.
func TestDisplayLiveCTEIsMaterialized(t *testing.T) {
	if !strings.Contains(tasksDisplaySQL, "live AS MATERIALIZED (") {
		t.Fatal("tasksDisplaySQL must declare its live CTE MATERIALIZED — dropping it re-evaluates the CTE per walk row (O(n²), see BenchmarkListTasks)")
	}
}

// newBenchRepo is setupTestTasks' shape for *testing.B: a fresh migrated
// in-memory database behind the repository seam. Test fixtures take the raw
// handle (ADR-0002) — the benchmark drives the same read production serves.
func newBenchRepo(b *testing.B) *Repository {
	b.Helper()
	db, err := database.NewDatabase(context.Background(), newTestLogger(), ":memory:")
	if err != nil {
		b.Fatalf("NewDatabase: %v", err)
	}
	b.Cleanup(func() { _ = db.Close() })
	return New(db, newTestLogger())
}

// seedBenchTree inserts n live tasks in one transaction. Shape: a root every
// 25th row; within a window most rows chain off the previous row and every
// third anchors to the current root — depth up to 3, root subtrees of ~25
// members, so the display CTE's subtree and ancestor cross-products both do
// work. Field spread: the four seeded statuses (including the blocking hold,
// so held/blocked/blockers ride records), sizes, priorities, dates,
// descriptions, and goal tags — every nullable scan branch included. Seed
// rows go in by SQL, not through CreateTask: each CreateTask re-reads the
// whole tree for its envelope, which would make setup quadratic.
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
