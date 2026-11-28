package repository

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/oklog/ulid/v2"

	"github.com/douennn/weorc/internal/models"
)

// Work Notes: timestamped entries attached to any task (the task journal).
// Entries are editable (updated_at rides the
// record) and deletable outright. Notes never ride the mutation envelope or
// touch undo — they mutate no task row, so every handler answers with the
// note itself.

// noteBodyLimit caps an entry — paragraphs of room, not document storage
// (~10k).
const noteBodyLimit = 10000

// requireNoteBody validates the trimmed body (non-empty; length-capped).
func requireNoteBody(body string) (string, error) {
	trimmed := strings.TrimSpace(body)
	if trimmed == "" {
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: "note body is required", Field: "body"}
	}
	if len(trimmed) > noteBodyLimit {
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: "note body too long", Field: "body"}
	}
	return trimmed, nil
}

// ListNotes returns the task's entries newest-first. Archived tasks read
// fine — restore operates on their chains, and history is history.
func (r *Repository) ListNotes(ctx context.Context, taskID string) ([]models.WorkNote, error) {
	ok, err := r.taskExistsIncludingArchived(ctx, taskID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, models.ErrNotFound
	}
	rows, err := r.db.QueryContext(ctx, `
SELECT id, task_id, body, created_at, updated_at
FROM task_notes WHERE task_id = ?
ORDER BY created_at DESC, id DESC`, taskID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []models.WorkNote{}
	for rows.Next() {
		var n models.WorkNote
		if err := rows.Scan(&n.ID, &n.TaskID, &n.Body, &n.CreatedAt, &n.UpdatedAt); err != nil {
			return nil, err
		}
		notes = append(notes, n)
	}
	return notes, rows.Err()
}

// CreateNote appends an entry to the task's journal. The task must be live
// — you don't journal onto archived work.
func (r *Repository) CreateNote(ctx context.Context, taskID, body string) (models.WorkNote, error) {
	trimmed, err := requireNoteBody(body)
	if err != nil {
		return models.WorkNote{}, err
	}
	ok, err := r.taskExists(ctx, taskID)
	if err != nil {
		return models.WorkNote{}, err
	}
	if !ok {
		return models.WorkNote{}, models.ErrNotFound
	}
	now := r.now()
	note := models.WorkNote{ID: ulid.Make().String(), TaskID: taskID, Body: trimmed, CreatedAt: now, UpdatedAt: now}
	if _, err := r.db.ExecContext(ctx, `
INSERT INTO task_notes (id, task_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
		note.ID, note.TaskID, note.Body, note.CreatedAt, note.UpdatedAt); err != nil {
		return models.WorkNote{}, err
	}
	r.logger.Info("work note created", "task_id", taskID, "note_id", note.ID)
	return note, nil
}

// UpdateNote rewrites an entry's body (edited = updated_at advances; the
// record shows both times so the surface can mark the edit).
func (r *Repository) UpdateNote(ctx context.Context, taskID, noteID, body string) (models.WorkNote, error) {
	trimmed, err := requireNoteBody(body)
	if err != nil {
		return models.WorkNote{}, err
	}
	now := r.now()
	result, err := r.db.ExecContext(ctx, `
UPDATE task_notes SET body = ?, updated_at = ?
WHERE id = ? AND task_id = ?`,
		trimmed, now, noteID, taskID)
	if err != nil {
		return models.WorkNote{}, err
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		return models.WorkNote{}, models.ErrNotFound
	}
	r.logger.Info("work note updated", "task_id", taskID, "note_id", noteID)
	return r.getNote(ctx, taskID, noteID)
}

// DeleteNote removes an entry outright (no soft-delete).
func (r *Repository) DeleteNote(ctx context.Context, taskID, noteID string) error {
	result, err := r.db.ExecContext(ctx, `
DELETE FROM task_notes
WHERE id = ? AND task_id = ?`,
		noteID, taskID)
	if err != nil {
		return err
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		return models.ErrNotFound
	}
	r.logger.Info("work note deleted", "task_id", taskID, "note_id", noteID)
	return nil
}

// getNote reads one entry back after a write.
func (r *Repository) getNote(ctx context.Context, taskID, noteID string) (models.WorkNote, error) {
	var n models.WorkNote
	err := r.db.QueryRowContext(ctx, `
SELECT id, task_id, body, created_at, updated_at
FROM task_notes
WHERE id = ? AND task_id = ?`,
		noteID, taskID).Scan(&n.ID, &n.TaskID, &n.Body, &n.CreatedAt, &n.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return models.WorkNote{}, models.ErrNotFound
	}
	return n, err
}
