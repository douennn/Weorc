// Package failsurface records what a launch that could not start failed on: the eager
// record behind the failing launch's dialog and the next launch's banner.
package failsurface

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/douennn/weorc/internal/database"
	"github.com/douennn/weorc/internal/updatecheck"
	"github.com/douennn/weorc/internal/utilities"
)

const fileName = "last-failure.json"

// The five classes are plain strings on purpose: a named string type makes the bindings
// generator emit a TypeScript enum, which this repo's erasableSyntaxOnly forbids.
const (
	ClassBackupAbort       = "backup-abort"
	ClassMigration         = "migration"
	ClassSkew              = "skew"
	ClassRollbackExhausted = "rollback-exhausted"
	ClassRollbackPerformed = "rollback-performed"
)

type Record struct {
	Time       string `json:"time"`
	Level      string `json:"level"`
	Msg        string `json:"msg"`
	Class      string `json:"class"`
	AppVersion string `json:"app_version"`
	Error      string `json:"error,omitempty"`
	DBPath     string `json:"db_path"`
	Migration  string `json:"migration,omitempty"`
	Rollback   string `json:"rollback,omitempty"`
	Message    string `json:"message,omitempty"`
	Headline   string `json:"headline,omitempty"`
	Action     string `json:"action,omitempty"`
	RecordPath string `json:"record_path,omitempty"`
	IssueURL   string `json:"issue_url,omitempty"`
	Unseen     bool   `json:"unseen"`
}

func recordPath(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), fileName)
}

// Write stores the record unseen; a failure here is the caller's to log — the record
// must never keep a launch from failing fast.
func Write(dbPath string, rec Record) error {
	rec.stamp()
	rec.Unseen = true
	if rec.Migration == "" {
		rec.Migration = database.MigrationSummary(dbPath)
	}
	rec.compose(advice(rec.Class))
	return save(dbPath, rec)
}

// LoadUnseen returns the record only while it has not been dismissed; a corrupt record
// surfaces as an error, never as an absence.
func LoadUnseen(dbPath string) (Record, bool, error) {
	rec, err := load(dbPath)
	if err != nil || rec == nil {
		return Record{}, false, err
	}
	rec.stamp()
	rec.compose(bannerAdvice(rec.Class))
	rec.IssueURL = rec.issueURL()
	return *rec, rec.Unseen, nil
}

// Dismiss flips the record seen but keeps it for forensics.
func Dismiss(dbPath string) error {
	rec, err := load(dbPath)
	if err != nil {
		return err
	}
	if rec == nil {
		return nil
	}
	rec.Unseen = false
	return save(dbPath, *rec)
}

func load(dbPath string) (*Record, error) {
	raw, err := os.ReadFile(recordPath(dbPath))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read failure record: %w", err)
	}
	var rec Record
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, fmt.Errorf("parse failure record: %w", err)
	}
	return &rec, nil
}

func save(dbPath string, rec Record) error {
	raw, err := json.Marshal(rec)
	if err != nil {
		return fmt.Errorf("marshal failure record: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(recordPath(dbPath)), 0o700); err != nil {
		return fmt.Errorf("create record directory: %w", err)
	}
	if err := os.WriteFile(recordPath(dbPath), raw, 0o600); err != nil {
		return fmt.Errorf("write failure record: %w", err)
	}
	return nil
}

// stamp fills the slog envelope the record shares with the app's stderr logs; a
// record already carrying one keeps it.
func (r *Record) stamp() {
	if r.Time == "" {
		r.Time = utilities.NowISO()
	}
	if r.Level == "" {
		r.Level = "ERROR"
	}
	if r.Msg == "" {
		r.Msg = "startup failure"
	}
}

// compose fills the banner's three fields — headline, action, record path — and the
// dialog's message from them, so the surfaces cannot disagree.
func (r *Record) compose(action string) {
	r.Headline = headline(r.Class)
	r.Action = action
	r.RecordPath = recordPath(r.DBPath)
	msg := r.Headline
	if action != "" {
		msg += "\n\n" + action
	}
	if r.Error != "" {
		msg += "\n\nTechnical details:\n" + r.Error
	}
	r.Message = msg + "\n\nSaved to: " + r.RecordPath
}

// headline is the class's one-line summary — the same event description on both
// surfaces, phrased for a reader who did not watch the failure happen.
func headline(class string) string {
	switch class {
	case ClassBackupAbort:
		return "The update was cancelled before anything changed — your data is untouched."
	case ClassRollbackPerformed:
		return "The update failed, so the previous version was restored."
	case ClassRollbackExhausted:
		return "The update failed, and the previous version couldn't be restored."
	case ClassSkew:
		return "This database doesn't match this version of Weorc — this build stopped rather than run against a schema it doesn't know."
	case ClassMigration:
		return "The database couldn't be upgraded, so Weorc has stopped."
	default:
		return "Weorc couldn't start."
	}
}

// bannerAdvice points the action at the future: the banner is seen only by a launch
// that already started, and the headline classes that carry their own outcome need none.
func bannerAdvice(class string) string {
	switch class {
	case ClassMigration, ClassSkew:
		return "This launch started normally — if it fails again, restore a backup or reinstall the latest version."
	case ClassRollbackExhausted:
		return "This launch started normally — restore a backup manually if anything looks wrong."
	default:
		return ""
	}
}

// advice is the dialog's action, only where one exists beyond the headline.
func advice(class string) string {
	switch class {
	case ClassMigration, ClassSkew:
		return "Restore a backup or reinstall the latest version."
	case ClassRollbackExhausted:
		return "Restore a backup manually if anything looks wrong."
	default:
		return ""
	}
}

// issueURL is the pre-filled GitHub issue for this failure — title carries the class,
// body the headline, details and environment, with the home directory redacted: the
// issue will be public.
func (r Record) issueURL() string {
	body := headline(r.Class)
	if r.Error != "" {
		body += "\n\n```\n" + r.Error + "\n```"
	}
	body += "\n\n- Weorc version: " + r.AppVersion
	if r.Migration != "" {
		body += "\n- Migration state: " + r.Migration
	}
	body += "\n- Platform: " + runtime.GOOS + "/" + runtime.GOARCH
	body += "\n- Record: " + redactHome(recordPath(r.DBPath))
	title := "Startup failure: " + r.Class
	return "https://github.com/" + updatecheck.RepoSlug + "/issues/new?title=" +
		url.QueryEscape(title) + "&body=" + url.QueryEscape(body)
}

func redactHome(path string) string {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return strings.ReplaceAll(path, home, "~")
	}
	return path
}

// NewRecord builds the failure record for a launch — class, cause, migration state and
// composed message in one place, so the dialog and the file cannot disagree.
func NewRecord(dbPath string, class string, appVersion string, cause error) Record {
	rec := Record{Class: class, AppVersion: appVersion, DBPath: dbPath}
	if cause != nil {
		rec.Error = cause.Error()
	}
	rec.Migration = database.MigrationSummary(dbPath)
	rec.compose(advice(rec.Class))
	rec.IssueURL = rec.issueURL()
	return rec
}

// FailureService is the banner's seam: the SPA reads and dismisses the record over it.
type FailureService struct{}

func (FailureService) GetLastFailure(_ context.Context) (Record, error) {
	rec, ok, err := LoadUnseen(database.DefaultPath())
	if err != nil {
		return Record{}, err
	}
	if !ok {
		return Record{}, nil
	}
	return rec, nil
}

func (FailureService) DismissFailure(_ context.Context) error {
	return Dismiss(database.DefaultPath())
}
