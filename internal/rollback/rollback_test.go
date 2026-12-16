package rollback

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestRecoverRestoresBothHalvesAndClearsState(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	staleAside := target + ".old-stale"
	writeFile(t, staleAside, "junk")

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if !recovered {
		t.Fatal("a due update must report recovery")
	}

	if got := readFile(t, target); got != "old-binary" {
		t.Fatalf("target = %q, want the retained binary", got)
	}
	asides := glob(t, target+".old-*")
	if len(asides) != 1 || asides[0] == staleAside {
		t.Fatalf("binary asides = %v, want the stale one swept and exactly one new aside", asides)
	}
	if got := readFile(t, dbPath); got != "pre-update" {
		t.Fatalf("db = %q, want the backup's content", got)
	}
	if failed := glob(t, dbPath+".failed-*"); len(failed) != 1 {
		t.Fatalf("failed databases = %v, want exactly 1", failed)
	}
	if _, err := os.Stat(statePath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("state survived recovery (stat err = %v)", err)
	}
	if _, err := os.Stat(retainedPath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("retained copy survived recovery (stat err = %v)", err)
	}
}

func TestRecoverSkipsWhenNothingIsDue(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, false)

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if recovered {
		t.Fatal("the first launch of an update is not a failed one")
	}
	if got := readFile(t, target); got != "new-binary" {
		t.Fatalf("target = %q, must be untouched", got)
	}
	if got := readFile(t, dbPath); got != "post-update" {
		t.Fatalf("db = %q, must be untouched", got)
	}
	if _, err := os.Stat(statePath(dbPath)); err != nil {
		t.Fatalf("state must survive an unclaimed launch: %v", err)
	}
}

func TestRecoverKeepsStateWhenAHalfIsMissing(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	if err := os.Remove(retainedPath(dbPath)); err != nil {
		t.Fatalf("remove retained: %v", err)
	}

	if _, err := recoverFrom(dbPath, target); err == nil {
		t.Fatal("a paired rollback without its binary half must fail")
	}
	if got := readFile(t, target); got != "new-binary" {
		t.Fatalf("target = %q, must be untouched when a half is missing", got)
	}
	if got := readFile(t, dbPath); got != "post-update" {
		t.Fatalf("db = %q, must be untouched when a half is missing", got)
	}
	if _, err := os.Stat(statePath(dbPath)); err != nil {
		t.Fatalf("state must survive a failed recovery for the retry: %v", err)
	}
	if st := readState(t, dbPath); st.Attempts != 1 {
		t.Fatalf("attempts = %d, want the failed attempt to spend the N=1 budget", st.Attempts)
	}
}

// seedFailedUpdate builds the layout of an update that started then died: post-update
// database, pre-update backup, new binary in the slot, retained old, claimed state.
func seedFailedUpdate(t *testing.T, due bool) (dbPath, target string) {
	t.Helper()
	dir := t.TempDir()
	dbPath = filepath.Join(dir, "weorc.db")
	target = filepath.Join(dir, "weorc-app")

	writeFile(t, target, "new-binary")
	writeFile(t, dbPath, "post-update")
	writeFile(t, filepath.Join(dir, "backups", "weorc-20200101T000000.000000001Z.db"), "pre-update")
	writeFile(t, retainedPath(dbPath), "old-binary")

	st := state{Pending: true}
	if due {
		st.PID = deadProcessPID(t)
	}
	writeState(t, dbPath, st)
	return dbPath, target
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(body)
}

func glob(t *testing.T, pattern string) []string {
	t.Helper()
	hits, err := filepath.Glob(pattern)
	if err != nil {
		t.Fatalf("glob %s: %v", pattern, err)
	}
	return hits
}

func writeState(t *testing.T, dbPath string, st state) {
	t.Helper()
	raw, err := json.Marshal(st)
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	writeFile(t, statePath(dbPath), string(raw))
}

func TestBeginWithNoStateIsANoop(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")

	recovered, err := Begin(dbPath)
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	if recovered {
		t.Fatal("nothing to recover on a plain launch")
	}
	if _, err := os.Stat(statePath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("Begin must not create state on a plain launch (stat err = %v)", err)
	}
}

func TestBeginClaimsTheFirstLaunchOfAnUpdate(t *testing.T) {
	dbPath, _ := seedFailedUpdate(t, false)

	recovered, err := Begin(dbPath)
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	if recovered {
		t.Fatal("the first launch of an update continues, it does not recover")
	}

	st := readState(t, dbPath)
	if !st.Pending || st.Attempts != 0 || st.PID != os.Getpid() {
		t.Fatalf("state after claim = %+v, want pending, budget untouched, own pid", st)
	}
	if got := readFile(t, filepath.Join(filepath.Dir(dbPath), "weorc-app")); got != "new-binary" {
		t.Fatalf("target = %q, must be untouched on the claiming launch", got)
	}
}

func TestBeginRecoversThePreviousDeadAttempt(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	t.Setenv("APPIMAGE", target)

	recovered, err := Begin(dbPath)
	if err != nil {
		t.Fatalf("Begin: %v", err)
	}
	if !recovered {
		t.Fatal("a claimed attempt that never reached health must recover")
	}
	if got := readFile(t, target); got != "old-binary" {
		t.Fatalf("target = %q, want the retained binary", got)
	}
	if _, err := os.Stat(statePath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("state survived recovery (stat err = %v)", err)
	}
}

func TestBeginSurfacesAnUnreadableState(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")
	writeFile(t, statePath(dbPath), "{not json")

	if _, err := Begin(dbPath); !errors.Is(err, ErrUnreadableState) {
		t.Fatalf("err = %v, want ErrUnreadableState — the caller logs it and continues", err)
	}
}

func TestBeginTreatsANonRegularStateAsUnreadable(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")
	real := filepath.Join(t.TempDir(), "real.json")
	writeFile(t, real, `{"pending":true}`)
	if err := os.MkdirAll(filepath.Dir(statePath(dbPath)), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.Symlink(real, statePath(dbPath)); err != nil {
		t.Fatalf("symlink: %v", err)
	}

	if _, err := Begin(dbPath); !errors.Is(err, ErrUnreadableState) {
		t.Fatalf("err = %v, want ErrUnreadableState for a non-regular file", err)
	}
}

func readState(t *testing.T, dbPath string) state {
	t.Helper()
	raw, err := os.ReadFile(statePath(dbPath))
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	var st state
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatalf("parse state: %v", err)
	}
	return st
}

func TestBeforeRestartRetainsAndMarksPending(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")

	if err := BeforeRestart(dbPath); err != nil {
		t.Fatalf("BeforeRestart: %v", err)
	}

	self, err := os.Executable()
	if err != nil {
		t.Fatalf("executable: %v", err)
	}
	want, err := os.Stat(self)
	if err != nil {
		t.Fatalf("stat self: %v", err)
	}
	got, err := os.Stat(retainedPath(dbPath))
	if err != nil {
		t.Fatalf("retained copy missing: %v", err)
	}
	if got.Size() != want.Size() {
		t.Fatalf("retained size = %d, want the running binary's %d", got.Size(), want.Size())
	}

	st := readState(t, dbPath)
	if !st.Pending || st.Attempts != 0 {
		t.Fatalf("state = %+v, want pending and unclaimed", st)
	}
}

func TestBeforeRestartFailsClosedWhenTheStateDirIsBlocked(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "weorc.db")
	// A directory where the retained file must land: the copy itself fails.
	if err := os.MkdirAll(retainedPath(dbPath), 0o700); err != nil {
		t.Fatalf("block retained path: %v", err)
	}

	if err := BeforeRestart(dbPath); err == nil {
		t.Fatal("a retain that cannot land must fail — the restart must be cancelled")
	}
	if _, err := os.ReadFile(statePath(dbPath)); err == nil {
		t.Fatal("pending state must never be written without its retained half")
	}
	if _, err := os.ReadFile(retainedPath(dbPath)); err == nil {
		t.Fatal("no retained copy should exist")
	}
}

func TestMarkHealthyCommitsTheUpdate(t *testing.T) {
	dbPath, _ := seedFailedUpdate(t, false)

	if err := MarkHealthy(dbPath); err != nil {
		t.Fatalf("MarkHealthy: %v", err)
	}
	if _, err := os.Stat(statePath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("state survived the commit (stat err = %v)", err)
	}
	if _, err := os.Stat(retainedPath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("retained copy survived the commit (stat err = %v)", err)
	}
}

func TestMarkHealthyWithoutStateIsANoop(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")

	if err := MarkHealthy(dbPath); err != nil {
		t.Fatalf("MarkHealthy: %v", err)
	}
	if _, err := os.Stat(statePath(dbPath)); !os.IsNotExist(err) {
		t.Fatalf("noop must not create state (stat err = %v)", err)
	}
}

func TestSelfPathPrefersTheAppImagePath(t *testing.T) {
	t.Setenv("APPIMAGE", filepath.Join(t.TempDir(), "Weorc.AppImage"))

	path, err := selfPath()
	if err != nil {
		t.Fatalf("SelfPath: %v", err)
	}
	if filepath.Base(path) != "Weorc.AppImage" {
		t.Fatalf("SelfPath = %q, want the AppImage path", path)
	}
}

func TestSelfPathFallsBackToTheExecutable(t *testing.T) {
	t.Setenv("APPIMAGE", "")

	path, err := selfPath()
	if err != nil {
		t.Fatalf("SelfPath: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("SelfPath %q does not exist: %v", path, err)
	}
}

func TestRecoverSkipsWhileTheClaimingInstanceIsAlive(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	foreign := startForeignProcess(t)
	writeState(t, dbPath, state{Pending: true, PID: foreign})

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if recovered {
		t.Fatal("a live claiming instance means an update in flight, not a dead one")
	}
	if got := readFile(t, target); got != "new-binary" {
		t.Fatalf("target = %q, must be untouched while the claimant lives", got)
	}
	if got := readFile(t, dbPath); got != "post-update" {
		t.Fatalf("db = %q, must be untouched while the claimant lives", got)
	}
}

func TestRecoverProceedsWhenTheClaimantIsDead(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	writeState(t, dbPath, state{Pending: true, PID: deadProcessPID(t)})

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if !recovered {
		t.Fatal("a dead claimant is a died-before-health attempt")
	}
	if got := readFile(t, target); got != "old-binary" {
		t.Fatalf("target = %q, want the retained binary", got)
	}
}

func TestRecoverProceedsForTheClaimingProcessItself(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	writeState(t, dbPath, state{Pending: true, PID: os.Getpid()})

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if !recovered {
		t.Fatal("the failing launch itself recovers in-process")
	}
}

// startForeignProcess leaves a live process running and kills it on cleanup.
func startForeignProcess(t *testing.T) int {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	if err := cmd.Start(); err != nil {
		t.Fatalf("start foreign: %v", err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
	})
	return cmd.Process.Pid
}

// deadProcessPID reaps a process that exits immediately.
func deadProcessPID(t *testing.T) int {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	if err := cmd.Run(); err != nil {
		t.Fatalf("run child: %v", err)
	}
	return cmd.Process.Pid
}

func TestRecoverStopsAfterOneRestore(t *testing.T) {
	dbPath, target := seedFailedUpdate(t, true)
	st := readState(t, dbPath)
	st.Attempts = 1
	writeState(t, dbPath, st)

	recovered, err := recoverFrom(dbPath, target)
	if err != nil {
		t.Fatalf("recover: %v", err)
	}
	if recovered {
		t.Fatal("N=1: the budget is spent by the first attempt, success or not")
	}
	if got := readFile(t, target); got != "new-binary" {
		t.Fatalf("target = %q, must be untouched once the budget is spent", got)
	}
	if got := readFile(t, dbPath); got != "post-update" {
		t.Fatalf("db = %q, must be untouched once the budget is spent", got)
	}
}

func TestSpentReportsAnExhaustedBudget(t *testing.T) {
	dbPath, _ := seedFailedUpdate(t, true)
	st := readState(t, dbPath)
	st.Attempts = 1
	writeState(t, dbPath, st)

	spent, err := Spent(dbPath)
	if err != nil {
		t.Fatalf("Spent: %v", err)
	}
	if !spent {
		t.Fatal("a used N=1 budget must report spent")
	}
}

func TestSpentIsFalseWithoutAnUpdate(t *testing.T) {
	spent, err := Spent(filepath.Join(t.TempDir(), "weorc.db"))
	if err != nil {
		t.Fatalf("Spent: %v", err)
	}
	if spent {
		t.Fatal("no state means nothing spent")
	}
}
