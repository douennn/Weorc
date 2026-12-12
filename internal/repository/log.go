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

// Work Log: a task's time, planned up front or recorded after the fact (planned = logged:
// a schedule block IS an entry). No timer, pure time — the journal owns prose; entries never ride the envelope.

const (
	// logMaxDuration refuses entries longer than 24h — a forgotten log,
	// not a session.
	logMaxDuration = 24 * time.Hour
)

func parseLogInstant(value, field string) (time.Time, error) {
	t, err := time.Parse(utilities.TimeFormat, value)
	if err != nil {
		return time.Time{}, &models.BadRequestError{Code: models.CodeValidation, Message: field + " must be an ISO-8601 UTC instant", Field: field}
	}
	return t, nil
}

// normalizeLogEntry validates the interval (both instants, end > start, ≤24h, no overlap;
// excludeID skips one entry) on the caller's executor so check and write share one tx — the pool serializes statements, not the pair.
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
	// The task must exist — any date is loggable against it (back-fill: work happened
	// first, the record after); unlike Work Notes, archived tasks ACCEPT writes.
	var exists int
	err = e.QueryRowContext(ctx, "SELECT 1 FROM tasks WHERE id = ?", taskID).Scan(&exists)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return time.Time{}, time.Time{}, models.ErrNotFound
	case err != nil:
		return time.Time{}, time.Time{}, err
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

// ListLogEntriesInRange returns the intervals overlapping the half-open window [from, to)
// across LIVE tasks (the per-task list stays the modal's, archived included); empty bound = unbounded; start-ascending.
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
	// The WHERE fragments are compile-time literals — bounds append "= ?" clauses,
	// no interpolation.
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
	// One tx: the overlap check and the insert are one unit — the second writer's check
	// runs only after the first one's commit (both passing and inserting is what's forbidden).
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
