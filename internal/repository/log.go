package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/oklog/ulid/v2"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/utilities"
)

// Work Log: a task's time — planned up front or recorded after the fact
// (planned = logged: a schedule block IS an entry). NO timer ever —
// entries are written freely, editable and deletable outright — PURE TIME:
// no per-entry note; the task's Work Notes journal owns prose (calendar =
// when, journal = what). Entries never ride the mutation envelope (they
// mutate no task row), so every handler answers with the entry itself.

const (
	// logMaxDuration refuses entries longer than 24h — a forgotten log,
	// not a session.
	logMaxDuration = 24 * time.Hour
)

// parseLogInstant validates a wire instant against the canonical format.
func parseLogInstant(value, field string) (time.Time, error) {
	t, err := time.Parse(utilities.TimeFormat, value)
	if err != nil {
		return time.Time{}, &models.BadRequestError{Code: models.CodeValidation, Message: field + " must be an ISO-8601 UTC instant", Field: field}
	}
	return t, nil
}

// normalizeLogEntry validates the interval against the contract: both
// instants required, end > start, ≤ 24h, start >= the task's created_at,
// and no overlap with another entry on the task (you cannot work one
// task twice at once — the invariant is enforced at the server, not just
// the grid). Future intervals are legal — planning IS logging. excludeID
// skips one entry (update rewrites itself).
//
// It runs on the CALLER's executor, so the check and the write share one
// transaction. As separate statements the pair is check-then-write: two
// writers can both pass the overlap test before either inserts and both
// land (the pool's single connection serializes statements, not the pair),
// and the loser would then be invisible to a rule the grid enforces.
// The transaction covers this process's writers only — the app is the
// database's sole writer — so a second process sharing the database file
// can still surface a busy/snapshot error the invariant cannot prevent;
// that failure is the caller's to retry or report.
func (r *Repository) normalizeLogEntry(ctx context.Context, e dbtx, taskID, excludeID, startAt, endAt string) (start, end time.Time, err error) {
	start, err = parseLogInstant(startAt, "start_at")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	end, err = parseLogInstant(endAt, "end_at")
	if err != nil {
		return time.Time{}, time.Time{}, err
	}
	if !end.After(start) {
		return time.Time{}, time.Time{}, &models.BadRequestError{Code: models.CodeValidation, Message: "end_at must be after start_at", Field: "end_at"}
	}
	if end.Sub(start) > logMaxDuration {
		return time.Time{}, time.Time{}, &models.BadRequestError{Code: models.CodeValidation, Message: "an entry cannot exceed 24h", Field: "end_at"}
	}
	// start >= the task's created_at — time predating the task's existence
	// is refused (archived tasks included: backdating INTO an archived
	// task is legitimate, predating its creation is not). The task must
	// exist; unlike Work Notes, archived tasks ACCEPT writes (you remember
	// Friday's hour after archiving).
	var createdAt string
	err = e.QueryRowContext(ctx, "SELECT created_at FROM tasks WHERE id = ?", taskID).Scan(&createdAt)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return time.Time{}, time.Time{}, models.ErrNotFound
	case err != nil:
		return time.Time{}, time.Time{}, err
	}
	created, parseErr := time.Parse(utilities.TimeFormat, createdAt)
	if parseErr == nil && start.Before(created) {
		return time.Time{}, time.Time{}, &models.BadRequestError{Code: models.CodeValidation, Message: "start_at predates the task", Field: "start_at"}
	}

	// Overlap: entries on one task are disjoint — you can't work the same
	// task twice at once. Adjacent intervals (end == next start) are legal.
	var clash int
	err = e.QueryRowContext(ctx, `
SELECT 1 FROM task_log
WHERE task_id = ? AND id != ? AND start_at < ? AND end_at > ? LIMIT 1`,
		taskID, excludeID, end.UTC().Format(utilities.TimeFormat), start.UTC().Format(utilities.TimeFormat)).Scan(&clash)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return start, end, nil
	case err != nil:
		return time.Time{}, time.Time{}, err
	default:
		return time.Time{}, time.Time{}, models.NewConflict("overlap", "the interval overlaps another entry on this task")
	}
}

// ListLogEntries returns the task's entries, newest-start first. Archived
// tasks read fine (history is history).
func (r *Repository) ListLogEntries(ctx context.Context, taskID string) ([]models.WorkLogEntry, error) {
	ok, err := r.taskExistsIncludingArchived(ctx, taskID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, models.ErrNotFound
	}
	rows, err := r.db.QueryContext(ctx, `
SELECT id, task_id, start_at, end_at, created_at, updated_at
FROM task_log WHERE task_id = ?
ORDER BY start_at DESC, id DESC`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []models.WorkLogEntry{}
	for rows.Next() {
		var e models.WorkLogEntry
		if err := rows.Scan(&e.ID, &e.TaskID, &e.StartAt, &e.EndAt, &e.CreatedAt, &e.UpdatedAt); err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// ListLogEntriesInRange returns the intervals overlapping the
// half-open window [from, to) across every LIVE task — the schedule
// grid's read (the per-task list above stays the modal's, archived
// history included). from/to are wire instants; an empty bound is
// unbounded (the store's load-all reads the whole log). Ordered
// start-ascending — the grid's natural order.
func (r *Repository) ListLogEntriesInRange(ctx context.Context, fromAt, toAt string) ([]models.WorkLogEntry, error) {
	conds := []string{"t.archived_at IS NULL"}
	var args []any
	if fromAt != "" {
		from, err := parseLogInstant(fromAt, "from")
		if err != nil {
			return nil, err
		}
		conds = append(conds, "l.end_at > ?")
		args = append(args, from.UTC().Format(utilities.TimeFormat))
	}
	if toAt != "" {
		to, err := parseLogInstant(toAt, "to")
		if err != nil {
			return nil, err
		}
		conds = append(conds, "l.start_at < ?")
		args = append(args, to.UTC().Format(utilities.TimeFormat))
	}
	// The WHERE fragments are compile-time literals (bounds append "= ?"
	// clauses; no interpolation) — the fmt.Sprintf shape matches goals.go's
	// dynamic-write precedent.
	query := fmt.Sprintf(`
SELECT l.id, l.task_id, l.start_at, l.end_at, l.created_at, l.updated_at
FROM task_log l JOIN tasks t ON t.id = l.task_id
WHERE %s
ORDER BY l.start_at ASC, l.id ASC`, strings.Join(conds, " AND "))
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []models.WorkLogEntry{}
	for rows.Next() {
		var e models.WorkLogEntry
		if err := rows.Scan(&e.ID, &e.TaskID, &e.StartAt, &e.EndAt, &e.CreatedAt, &e.UpdatedAt); err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// CreateLogEntry appends an interval to the task's log. The task must
// exist and may be archived (backdating into archived work).
func (r *Repository) CreateLogEntry(ctx context.Context, taskID, startAt, endAt string) (models.WorkLogEntry, error) {
	// One tx: the overlap check and the insert are one unit, so the second
	// writer's check runs only after the first one's commit — both writers
	// passing the check and both inserting is what the rule forbids.
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.WorkLogEntry{}, fmt.Errorf("begin log entry: %w", err)
	}
	start, end, err := r.normalizeLogEntry(ctx, tx, taskID, "", startAt, endAt)
	if err != nil {
		_ = tx.Rollback()
		return models.WorkLogEntry{}, err
	}
	now := r.now()
	entry := models.WorkLogEntry{
		ID:        ulid.Make().String(),
		TaskID:    taskID,
		StartAt:   start.UTC().Format(utilities.TimeFormat),
		EndAt:     end.UTC().Format(utilities.TimeFormat),
		CreatedAt: now,
		UpdatedAt: now,
	}
	if _, err := tx.ExecContext(ctx, `
INSERT INTO task_log (id, task_id, start_at, end_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?)`,
		entry.ID, entry.TaskID, entry.StartAt, entry.EndAt, entry.CreatedAt, entry.UpdatedAt); err != nil {
		_ = tx.Rollback()
		return models.WorkLogEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.WorkLogEntry{}, fmt.Errorf("commit log entry: %w", err)
	}
	r.logger.Info("work log entry created", "task_id", taskID, "entry_id", entry.ID)
	return entry, nil
}

// UpdateLogEntry rewrites an entry's interval (updated_at advances,
// created_at is preserved — the Work Notes contract shape).
func (r *Repository) UpdateLogEntry(ctx context.Context, taskID, entryID, startAt, endAt string) (models.WorkLogEntry, error) {
	// One tx, for the same reason as create: the overlap check must not run
	// against a state the rewrite then invalidates.
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.WorkLogEntry{}, fmt.Errorf("begin log entry rewrite: %w", err)
	}
	start, end, err := r.normalizeLogEntry(ctx, tx, taskID, entryID, startAt, endAt)
	if err != nil {
		_ = tx.Rollback()
		return models.WorkLogEntry{}, err
	}
	now := r.now()
	result, err := tx.ExecContext(ctx, `
UPDATE task_log SET start_at = ?, end_at = ?, updated_at = ?
WHERE id = ? AND task_id = ?`,
		start.UTC().Format(utilities.TimeFormat), end.UTC().Format(utilities.TimeFormat),
		now, entryID, taskID)
	if err != nil {
		_ = tx.Rollback()
		return models.WorkLogEntry{}, err
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.WorkLogEntry{}, models.ErrNotFound
	}
	if err := tx.Commit(); err != nil {
		return models.WorkLogEntry{}, fmt.Errorf("commit log entry rewrite: %w", err)
	}
	r.logger.Info("work log entry updated", "task_id", taskID, "entry_id", entryID)
	return r.getLogEntry(ctx, taskID, entryID)
}

// DeleteLogEntry removes an entry outright (correction is first-class; no
// soft-delete).
func (r *Repository) DeleteLogEntry(ctx context.Context, taskID, entryID string) error {
	result, err := r.db.ExecContext(ctx, `
DELETE FROM task_log
WHERE id = ? AND task_id = ?`,
		entryID, taskID)
	if err != nil {
		return err
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		return models.ErrNotFound
	}
	r.logger.Info("work log entry deleted", "task_id", taskID, "entry_id", entryID)
	return nil
}

// getLogEntry reads one entry back after a write.
func (r *Repository) getLogEntry(ctx context.Context, taskID, entryID string) (models.WorkLogEntry, error) {
	var e models.WorkLogEntry
	err := r.db.QueryRowContext(ctx, `
SELECT id, task_id, start_at, end_at, created_at, updated_at
FROM task_log
WHERE id = ? AND task_id = ?`,
		entryID, taskID).Scan(&e.ID, &e.TaskID, &e.StartAt, &e.EndAt, &e.CreatedAt, &e.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return models.WorkLogEntry{}, models.ErrNotFound
	}
	return e, err
}
