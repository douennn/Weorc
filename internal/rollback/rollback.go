// Package rollback implements update rollback: a retained copy of the previous binary and
// a paired recovery of binary and database — both halves or neither, never skew.
package rollback

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/utilities"
)

const (
	stateDirName       = "rollback"
	stateFile          = "state.json"
	retainedName       = "previous"
	oldSuffix          = ".old-"
	maxRestoreAttempts = 1
)

// ErrUnreadableState marks a state file the caller may log and continue past; any other
// Begin error failed mid-recovery and must abort.
var ErrUnreadableState = errors.New("update state unreadable")

type state struct {
	Pending bool `json:"pending"`
	// Attempts counts restores against this update: the N=1 budget, spent by the attempt
	// itself so a failed restore is never retried.
	Attempts int `json:"attempts"`
	// PID is the instance that claimed the attempt: recovery waits for it to die so a
	// second launch racing the first never rolls back an update still starting up.
	PID int `json:"pid,omitempty"`
}

func statePath(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), stateDirName, stateFile)
}

func retainedPath(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), stateDirName, retainedName)
}

// recoverable is the N=1 budget still open plus proof the claimant is gone: our own PID
// means this failing launch recovers in-process, a live foreign PID an update starting up.
func recoverable(st state) bool {
	return st.Pending && st.Attempts < maxRestoreAttempts && st.PID != 0 &&
		(st.PID == os.Getpid() || !processAlive(st.PID))
}

func loadState(dbPath string) (state, bool, error) {
	path := statePath(dbPath)
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return state{}, false, nil
	}
	if err != nil {
		return state{}, false, fmt.Errorf("%w: %w", ErrUnreadableState, err)
	}
	// A state file that is not a regular file is never consumed.
	if !info.Mode().IsRegular() {
		return state{}, false, fmt.Errorf("%w: not a regular file", ErrUnreadableState)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return state{}, false, fmt.Errorf("%w: %w", ErrUnreadableState, err)
	}
	var st state
	if err := json.Unmarshal(raw, &st); err != nil {
		return state{}, false, fmt.Errorf("%w: %w", ErrUnreadableState, err)
	}
	return st, true, nil
}

func saveState(dbPath string, st state) error {
	raw, err := json.Marshal(st)
	if err != nil {
		return fmt.Errorf("marshal update state: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(statePath(dbPath)), 0o700); err != nil {
		return fmt.Errorf("create state directory: %w", err)
	}
	if err := os.WriteFile(statePath(dbPath), raw, 0o600); err != nil {
		return fmt.Errorf("write update state: %w", err)
	}
	return nil
}

func clearState(dbPath string) error {
	for _, path := range []string{statePath(dbPath), retainedPath(dbPath)} {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("clear %s: %w", filepath.Base(path), err)
		}
	}
	return nil
}

// Begin claims the first launch of an update or recovers a dead claimant's attempt — the
// caller relaunches and exits on true. Only ErrUnreadableState is safe to continue past.
func Begin(dbPath string) (bool, error) {
	st, ok, err := loadState(dbPath)
	if err != nil || !ok {
		return false, err
	}
	if st.PID == 0 {
		st.PID = os.Getpid()
		return false, saveState(dbPath, st)
	}
	self, err := selfPath()
	if err != nil {
		return false, err
	}
	return recoverFrom(dbPath, self)
}

// Recover is the in-process recovery on a failing startup path: it restores only when an
// update is due, and reports whether it did.
func Recover(dbPath string) (bool, error) {
	self, err := selfPath()
	if err != nil {
		return false, err
	}
	return recoverFrom(dbPath, self)
}

// recoverFrom performs the paired restore and clears the state; the attempt spends the
// N=1 budget whether it succeeds or fails, and a failed half keeps the state.
func recoverFrom(dbPath, target string) (bool, error) {
	st, ok, err := loadState(dbPath)
	if err != nil {
		return false, err
	}
	if !ok || !recoverable(st) {
		return false, nil
	}
	st.Attempts++
	if err := saveState(dbPath, st); err != nil {
		return false, err
	}
	if err := restoreBinary(retainedPath(dbPath), target); err != nil {
		return false, err
	}
	if err := database.RestoreLatestBackup(dbPath); err != nil {
		return false, fmt.Errorf("restore database half: %w", err)
	}
	if err := clearState(dbPath); err != nil {
		return false, err
	}
	return true, nil
}

// restoreBinary puts source into target's slot: the running file renames aside first
// (Windows allows renaming an open file).
func restoreBinary(source, target string) error {
	if _, err := os.Stat(source); err != nil {
		return fmt.Errorf("stat retained binary: %w", err)
	}
	if _, err := utilities.SetAside(target, oldSuffix); err != nil {
		return err
	}
	return utilities.CopyFileSync(source, target)
}

// BeforeRestart retains the running binary and marks the update pending. Fail-closed:
// an update without its retained half can never be rolled back, so an error cancels it.
func BeforeRestart(dbPath string) error {
	target, err := selfPath()
	if err != nil {
		return fmt.Errorf("resolve running binary: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(retainedPath(dbPath)), 0o700); err != nil {
		return fmt.Errorf("create state directory: %w", err)
	}
	if err := utilities.CopyFileSync(target, retainedPath(dbPath)); err != nil {
		return err
	}
	return saveState(dbPath, state{Pending: true})
}

// MarkHealthy commits a boot that reached the window: the update is permanent, so the
// state and the retained copy go.
func MarkHealthy(dbPath string) error {
	_, ok, err := loadState(dbPath)
	if err != nil {
		return err
	}
	if !ok {
		return nil
	}
	return clearState(dbPath)
}

// selfPath resolves the running binary: $APPIMAGE names the real file — inside an
// AppImage, os.Executable is the read-only mount path.
func selfPath() (string, error) {
	if path := os.Getenv("APPIMAGE"); path != "" {
		return path, nil
	}
	return os.Executable()
}

// Relaunch starts the binary in target's slot again; a failed relaunch still leaves a
// restored install the user can open normally.
func Relaunch() error {
	target, err := selfPath()
	if err != nil {
		return err
	}
	return exec.CommandContext(context.Background(), target).Start()
}

// Spent reports an N=1 budget already used: this launch must not restore again, and the
// failure surface should say so.
func Spent(dbPath string) (bool, error) {
	st, ok, err := loadState(dbPath)
	if err != nil || !ok {
		return false, err
	}
	return st.Pending && st.Attempts >= maxRestoreAttempts, nil
}
