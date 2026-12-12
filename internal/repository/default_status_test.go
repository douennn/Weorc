package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"testing"
)

// The same table drives frontend/src/lib/statuses.test.ts: the server rule and its client
// mirror must pick the same status for every row here, or CI fails on whichever side drifted.

type defaultStatusCase struct {
	Name     string `json:"name"`
	Exclude  string `json:"exclude"`
	Statuses []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Type     string `json:"type"`
		Rank     int    `json:"rank"`
		Blocking bool   `json:"blocking"`
		Archived bool   `json:"archived"`
	} `json:"statuses"`
	Want *string `json:"want"`
}

func TestDefaultLandingStatusFixture(t *testing.T) {
	raw, err := os.ReadFile("testdata/default-status.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture struct {
		Cases []defaultStatusCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("fixture carries no cases")
	}

	for _, c := range fixture.Cases {
		t.Run(c.Name, func(t *testing.T) {
			ctx := context.Background()
			repo := setupTestTasks(t)
			if _, err := repo.db.ExecContext(ctx, "DELETE FROM statuses"); err != nil {
				t.Fatalf("clear seeded statuses: %v", err)
			}
			for _, s := range c.Statuses {
				var archived any
				if s.Archived {
					archived = "2026-01-01T00:00:00.000Z"
				}
				blocking := 0
				if s.Blocking {
					blocking = 1
				}
				if _, err := repo.db.ExecContext(ctx,
					"INSERT INTO statuses (id, name, rank, type, blocking, archived_at) VALUES (?, ?, ?, ?, ?, ?)",
					s.ID, s.Name, s.Rank, s.Type, blocking, archived); err != nil {
					t.Fatalf("insert status %q: %v", s.ID, err)
				}
			}

			got, err := resolveDefaultStatus(ctx, repo.db, c.Exclude)
			if c.Want == nil {
				if !errors.Is(err, sql.ErrNoRows) {
					t.Fatalf("err = %v, want ErrNoRows", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("resolve default status: %v", err)
			}
			if got != *c.Want {
				t.Fatalf("picked %q, want %q", got, *c.Want)
			}
		})
	}
}
