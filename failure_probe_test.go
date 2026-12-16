package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/douennn/weorc/internal/failsurface"
)

// The no-display fallback: the dev-only failure-demo argument poisons the database,
// then GTK's no-display exit(1) fires inside Run — the record must be on disk, exit 1.
func TestStartupFailureWithoutADisplayRecordsAndExitsOne(t *testing.T) {
	dir := t.TempDir()
	binary := filepath.Join(dir, "weorc-failprobe")
	build := exec.Command("go", "build", "-o", binary, ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build probe: %v\n%s", err, out)
	}

	dbPath := filepath.Join(dir, "weorc.db")

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "failure-demo")
	cmd.Env = append(withoutDisplay(os.Environ()), "DB_PATH="+dbPath)
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("probe hung — the dialog must never wait without a display:\n%s", out)
	}
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("exit = %v, want 1\n%s", err, out)
	}

	rec, ok, rerr := failsurface.LoadUnseen(dbPath)
	if rerr != nil || !ok {
		t.Fatalf("record = %+v ok=%v err=%v, want an unseen record on disk", rec, ok, rerr)
	}
	if rec.Class != failsurface.ClassMigration {
		t.Fatalf("class = %q, want migration", rec.Class)
	}
	if rec.Message == "" || rec.Migration == "" {
		t.Fatalf("record = %+v, want the composed message and migration state", rec)
	}
}

func withoutDisplay(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if strings.HasPrefix(kv, "DISPLAY=") || strings.HasPrefix(kv, "WAYLAND_DISPLAY=") {
			continue
		}
		out = append(out, kv)
	}
	return out
}
