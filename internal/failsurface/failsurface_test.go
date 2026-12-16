package failsurface

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteThenLoadUnseenRoundTrips(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")

	if err := Write(dbPath, Record{
		Class:      ClassMigration,
		AppVersion: "v0.0.6",
		Error:      "apply migrations: 00003 failed",
		DBPath:     dbPath,
	}); err != nil {
		t.Fatalf("Write: %v", err)
	}

	rec, ok, err := LoadUnseen(dbPath)
	if err != nil {
		t.Fatalf("LoadUnseen: %v", err)
	}
	if !ok {
		t.Fatal("a fresh record must be unseen")
	}
	if rec.Class != ClassMigration || rec.AppVersion != "v0.0.6" || rec.Error != "apply migrations: 00003 failed" {
		t.Fatalf("record = %+v, want the written fields", rec)
	}
	if rec.Time == "" {
		t.Fatal("Write must stamp the record")
	}
	if rec.Level != "ERROR" || rec.Msg != "startup failure" {
		t.Fatalf("envelope = %s/%s, want the slog keys", rec.Level, rec.Msg)
	}
	if rec.Headline != "The database couldn't be upgraded, so Weorc has stopped." {
		t.Fatalf("headline = %q, want the class headline", rec.Headline)
	}
	if !strings.Contains(rec.Action, "This launch started normally") ||
		!strings.Contains(rec.Action, "restore a backup") {
		t.Fatalf("action = %q, want the banner advice", rec.Action)
	}
	if rec.RecordPath != filepath.Join(filepath.Dir(dbPath), "last-failure.json") {
		t.Fatalf("record path = %q, want the record file beside the database", rec.RecordPath)
	}
	if !strings.HasPrefix(rec.Message, "The database couldn't be upgraded, so Weorc has stopped.") {
		t.Fatalf("banner message = %q, want the class headline first", rec.Message)
	}
	if !strings.Contains(rec.Message, "This launch started normally") {
		t.Fatalf("banner message = %q, want the running-launch framing", rec.Message)
	}
	if !strings.Contains(rec.IssueURL, "github.com/douennn/Weorc/issues/new") ||
		!strings.Contains(rec.IssueURL, "Startup+failure") {
		t.Fatalf("issue url = %q, want a pre-filled issue link", rec.IssueURL)
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(dbPath), "last-failure.json"))
	if err != nil {
		t.Fatalf("read record file: %v", err)
	}
	if !strings.Contains(string(raw), "Restore a backup or reinstall the latest version.") {
		t.Fatal("the file must keep the dialog text the failing launch showed")
	}
	for _, key := range []string{`"time"`, `"level":"ERROR"`, `"msg":"startup failure"`} {
		if !strings.Contains(string(raw), key) {
			t.Errorf("record file lacks the slog key %s", key)
		}
	}
}

func TestBannerAdviceKeepsTheActionButPointsItForward(t *testing.T) {
	compose := func(class string) Record {
		rec := Record{Class: class, Error: "boom", DBPath: "/x/last-failure.json"}
		rec.compose(bannerAdvice(rec.Class))
		return rec
	}
	t.Run("migration", func(t *testing.T) {
		rec := compose(ClassMigration)
		if !strings.Contains(rec.Action, "This launch started normally — if it fails again") {
			t.Fatalf("action = %q", rec.Action)
		}
	})
	t.Run("skew", func(t *testing.T) {
		rec := compose(ClassSkew)
		if !strings.Contains(rec.Action, "This launch started normally — if it fails again") {
			t.Fatalf("action = %q", rec.Action)
		}
	})
	t.Run("rollback exhausted", func(t *testing.T) {
		rec := compose(ClassRollbackExhausted)
		if !strings.Contains(rec.Action, "restore a backup manually if anything looks wrong") {
			t.Fatalf("action = %q", rec.Action)
		}
	})
	t.Run("backup abort needs no action", func(t *testing.T) {
		rec := compose(ClassBackupAbort)
		if !strings.Contains(rec.Headline, "your data is untouched") || strings.Contains(rec.Action, "restore a backup") {
			t.Fatalf("headline = %q action = %q", rec.Headline, rec.Action)
		}
	})
	t.Run("rollback performed needs no action", func(t *testing.T) {
		rec := compose(ClassRollbackPerformed)
		if !strings.Contains(rec.Headline, "the previous version was restored") || strings.Contains(rec.Action, "restore a backup") {
			t.Fatalf("headline = %q action = %q", rec.Headline, rec.Action)
		}
	})
}

func TestDismissFlipsTheFlagButKeepsTheRecord(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")
	if err := Write(dbPath, Record{Class: ClassBackupAbort, DBPath: dbPath}); err != nil {
		t.Fatalf("Write: %v", err)
	}

	if err := Dismiss(dbPath); err != nil {
		t.Fatalf("Dismiss: %v", err)
	}
	if _, ok, err := LoadUnseen(dbPath); err != nil || ok {
		t.Fatalf("after dismiss: ok=%v err=%v, want seen and no error", ok, err)
	}
	if _, err := os.Stat(recordPath(dbPath)); err != nil {
		t.Fatalf("dismiss must keep the record for forensics: %v", err)
	}
}

func TestLoadUnseenWithNoRecordIsQuiet(t *testing.T) {
	if _, ok, err := LoadUnseen(filepath.Join(t.TempDir(), "weorc.db")); err != nil || ok {
		t.Fatalf("ok=%v err=%v, want a quiet absence", ok, err)
	}
}

func TestLoadUnseenSurfacesACorruptRecord(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "weorc.db")
	if err := os.MkdirAll(filepath.Dir(recordPath(dbPath)), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(recordPath(dbPath), []byte("{broken"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}

	if _, _, err := LoadUnseen(dbPath); err == nil {
		t.Fatal("a corrupt record must surface, never be mistaken for none")
	}
}

func TestMessageCarriesWhatFailedWhereTheRecordIsAndWhatToDo(t *testing.T) {
	path := "/home/u/.local/share/weorc/last-failure.json"
	for _, tc := range []struct {
		class  string
		action string
		frame  string
	}{
		{ClassBackupAbort, "cancelled", ""},
		{ClassMigration, "Restore a backup", ""},
		{ClassSkew, "Restore a backup", "doesn't match this version of Weorc"},
		{ClassRollbackExhausted, "Restore a backup", ""},
		{ClassRollbackPerformed, "previous version", ""},
	} {
		rec := Record{Class: tc.class, Error: "boom", DBPath: path, Migration: "3"}
		rec.compose(advice(rec.Class))
		msg := rec.Message
		if !strings.Contains(msg, "boom") {
			t.Errorf("%s: message lacks the failure: %q", tc.class, msg)
		}
		if !strings.Contains(msg, path) {
			t.Errorf("%s: message lacks the record path: %q", tc.class, msg)
		}
		if !strings.Contains(msg, tc.action) {
			t.Errorf("%s: message lacks the action %q: %q", tc.class, tc.action, msg)
		}
		if tc.frame != "" && !strings.Contains(msg, tc.frame) {
			t.Errorf("%s: message lacks the frame %q: %q", tc.class, tc.frame, msg)
		}
	}
}

func TestIssueURLRedactsTheHomeDirectory(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("no home directory to redact")
	}
	rec := NewRecord(filepath.Join(home, "weorc", "weorc.db"), ClassMigration, "v0.0.6", errors.New("boom"))

	escaped := url.QueryEscape(home)
	if strings.Contains(rec.IssueURL, escaped) {
		t.Fatalf("issue url leaks the home directory: %q", rec.IssueURL)
	}
	if !strings.Contains(rec.IssueURL, "~") {
		t.Fatalf("issue url = %q, want the redacted path", rec.IssueURL)
	}
}
