// Package repository owns every SQL statement in the app and the logic
// that operates on it: the task tree (roll-up reads, mutations, the mutation
// envelope, ladder ordering, position math), goals, work notes, the task
// log, the statuses/sizes catalog, and the key-value settings. The bound
// services call repository methods directly — error classification and
// refusal mapping live in internal/services, SQL and the domain logic on it
// live here; no HTTP handler sits on the path.
//
// Portability invariant (the database-swap seam): method signatures carry
// the models package's domain types only — ids, records, typed errors.
// Placeholder style, PRAGMA config, driver types, and SQLite-flavored SQL
// (recursive CTEs, INSERT OR IGNORE) stay inside this package. A future
// database swap rewrites these files and database.NewDatabase only.
package repository

import (
	"context"
	"database/sql"
	"log/slog"
	"reflect"
	"strings"

	"github.com/douennn/weorc/internal/utilities"
)

// Repository is the single SQL-facing module. One instance serves the process
// (single writer, SQLite); the logger records mutation-level events.
type Repository struct {
	db     *sql.DB
	logger *slog.Logger
	// now is the clock seam: unexported,
	// defaulted in New — the in-package tests inject advancing fakes without
	// widening the exported constructor.
	now func() string
}

// New builds a Repository over an already-open, migrated database handle.
func New(db *sql.DB, logger *slog.Logger) *Repository {
	return &Repository{db: db, logger: logger, now: utilities.NowISO}
}

// dbtx is the executor seam: the statement subset that both the pool and
// *sql.Tx satisfy. Composite writes thread a *sql.Tx through their helpers
// so every statement of one logical write runs on the same connection (the
// pool is a single writer — a pool read from inside a tx would deadlock it).
type dbtx interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// Field names the validation envelope reports — the wire's field
// vocabulary in one place (a typo would silently split the error contract).
const (
	fieldParentID = "parent_id"
	fieldBeforeID = "before_id"
	fieldDissolve = "dissolve"
	fieldPosition = "position"
	fieldPriority = "priority"
	fieldName     = "name"
	fieldType     = "type"
	fieldBlocking = "blocking"
	fieldOrder    = "order"
	fieldReassign = "reassign_to"
	// fieldCompletedAt names the explicit completion instant the PATCH accepts
	// (the undo replay's restore path); it validates like every other wire
	// field in the refusal contract.
	fieldCompletedAt = "completed_at"
)

// The status lifecycle vocabulary — the closed axis the rules read
// (never names), shared by validation, guards, and the ladder.
const (
	statusTypeBacklog   = "backlog"
	statusTypeOpen      = "open"
	statusTypeDone      = "done"
	statusTypeCancelled = "cancelled"
)

// Validation messages shared across the write paths.
const (
	msgNameRequired       = "name is required"
	msgEmptyPatch         = "empty patch"
	msgInsertionExhausted = "insertion point exhausted"
)

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

// hasPresentFields reports whether any field of a PATCH request struct is
// set, reading presence off the struct's shape instead of a hand-kept field
// list: every PATCH field is a pointer and nil means absent (JSON null
// decodes to nil, identical to an absent field, so the pointer IS the
// presence signal). skipTags names json tags excluded from the check
// (archive rides alone under its own rule). The struct is therefore the
// single source of truth — a field joins the contract the moment it joins
// the type. A non-pointer field fails fast: JSON cannot distinguish its
// zero from its absence, so the pointer convention is load-bearing for the
// empty-patch refusal.
func hasPresentFields(req any, skipTags ...string) bool {
	skip := make(map[string]bool, len(skipTags))
	for _, tag := range skipTags {
		skip[tag] = true
	}
	v := reflect.ValueOf(req)
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		field := t.Field(i)
		if field.PkgPath != "" { // unexported: never set by a decode
			continue
		}
		if skip[strings.Split(field.Tag.Get("json"), ",")[0]] {
			continue
		}
		value := v.Field(i)
		if value.Kind() != reflect.Pointer {
			panic("repository: " + t.Name() + "." + field.Name + " must be a pointer (nil = absent)")
		}
		if !value.IsNil() {
			return true
		}
	}
	return false
}

func nullStringPtr(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	out := v.String
	return &out
}

// nullIfEmpty maps the writes' empty-string-means-cleared convention onto
// the store's NULL: "" → nil, any other string → its value.
func nullIfEmpty(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}

func nullIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	out := int(v.Int64)
	return &out
}
