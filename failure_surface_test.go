package main

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/failsurface"
)

func surfaceTestLog() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestSurfaceFailureShowsTheFailureClass(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")
	var shown failsurface.Record

	rolledBack := surfaceFailure(surfaceTestLog(), dbPath, errors.New("boom"),
		func(_ *slog.Logger, rec failsurface.Record) { shown = rec })

	if rolledBack {
		t.Fatal("nothing is due: there is no rollback to report")
	}
	if shown.Class != failsurface.ClassMigration || shown.Error != "boom" || shown.Message == "" {
		t.Fatalf("shown = %+v, want the migration class with its message", shown)
	}
	rec, ok, err := failsurface.LoadUnseen(dbPath)
	if err != nil || !ok || rec.Class != failsurface.ClassMigration {
		t.Fatalf("record = %+v ok=%v err=%v, want an unseen migration record", rec, ok, err)
	}
}

func TestFailureClassFromTheStartupError(t *testing.T) {
	for _, tc := range []struct {
		name  string
		cause error
		want  string
	}{
		{"backup abort", fmt.Errorf("%w: disk full", database.ErrBackupFailed), failsurface.ClassBackupAbort},
		{"skew", fmt.Errorf("%w: recorded 4", database.ErrVersionSkew), failsurface.ClassSkew},
		{"plain migration failure", errors.New("boom"), failsurface.ClassMigration},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "weorc.db")
			var shown failsurface.Record

			surfaceFailure(surfaceTestLog(), dbPath, tc.cause,
				func(_ *slog.Logger, rec failsurface.Record) { shown = rec })

			if shown.Class != tc.want {
				t.Fatalf("class = %q, want %q", shown.Class, tc.want)
			}
		})
	}
}

func TestSurfaceFailureClassifiesAnExhaustedBudget(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "weorc.db")
	statePath := filepath.Join(dir, "rollback", "state.json")
	if err := os.MkdirAll(filepath.Dir(statePath), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(statePath, []byte(`{"pending":true,"attempts":1}`), 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}
	var shown failsurface.Record

	surfaceFailure(surfaceTestLog(), dbPath, errors.New("migration 00003 failed"),
		func(_ *slog.Logger, rec failsurface.Record) { shown = rec })

	if shown.Class != failsurface.ClassRollbackExhausted {
		t.Fatalf("class = %q, want rollback-exhausted", shown.Class)
	}
}

func TestSurfaceFailureRollsBackWhenTheAttemptIsDue(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "weorc.db")
	target := filepath.Join(dir, "weorc-app")
	writeSurfaceFile(t, target, "new-binary")
	writeSurfaceFile(t, dbPath, "post-update")
	writeSurfaceFile(t, filepath.Join(dir, "backups", "weorc-20200101T000000.000000001Z.db"), "pre-update")
	writeSurfaceFile(t, filepath.Join(dir, "rollback", "previous"), "old-binary")
	writeSurfaceFile(t, filepath.Join(dir, "rollback", "state.json"),
		fmt.Sprintf(`{"pending":true,"attempts":0,"pid":%d}`, deadPID(t)))
	t.Setenv("APPIMAGE", target)

	rolledBack := surfaceFailure(surfaceTestLog(), dbPath, errors.New("boom"),
		func(_ *slog.Logger, _ failsurface.Record) {
			t.Fatal("a rolled-back launch must not show the failure dialog")
		})

	if !rolledBack {
		t.Fatal("a due attempt must report the rollback")
	}
	body, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("read target: %v", err)
	}
	if string(body) != "old-binary" {
		t.Fatalf("target = %q, want the retained binary", body)
	}
	rec, ok, err := failsurface.LoadUnseen(dbPath)
	if err != nil || !ok || rec.Class != failsurface.ClassRollbackPerformed {
		t.Fatalf("record = %+v ok=%v err=%v, want an unseen rollback-performed record", rec, ok, err)
	}
}

// deadPID reaps a process that exits immediately.
func deadPID(t *testing.T) int {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	if err := cmd.Run(); err != nil {
		t.Fatalf("run child: %v", err)
	}
	return cmd.Process.Pid
}

func writeSurfaceFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}
