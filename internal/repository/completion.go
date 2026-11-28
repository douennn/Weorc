package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/douennn/weorc/internal/models"
)

// NewOpenChildrenConflict is the sweep-or-cancel prompt trigger: completing
// a parent with open children has exactly two paths (sweep or cancel —
// compute-up can never silently flip a done back to Doing).
func NewOpenChildrenConflict() *models.ConflictError {
	return models.NewConflict("open_children", "subtree still has open work")
}

// CompletedStatus resolves the live (never archived) done-type status —
// completion may never write onto an archived row.
func (r *Repository) CompletedStatus(ctx context.Context) (string, error) {
	var id string
	err := r.db.QueryRowContext(ctx,
		"SELECT id FROM statuses WHERE type = 'done' AND archived_at IS NULL ORDER BY rank LIMIT 1").Scan(&id)
	if err != nil {
		return "", fmt.Errorf("resolve completed status: %w", err)
	}
	return id, nil
}

// CompleteTask marks the task (and optionally its descendants) done; the
// uniform envelope carries the swept records in `swept`.
//
//nolint:gocognit // sweep-or-cancel is one linear pipeline the review locked as-is; early-extraction would split the completion contract.
func (r *Repository) CompleteTask(ctx context.Context, taskID string, req models.CompleteRequest) (models.MutationResponse, error) {
	exists, err := r.taskExists(ctx, taskID)
	if err != nil {
		return models.MutationResponse{}, err
	}
	if !exists {
		return models.MutationResponse{}, models.ErrNotFound
	}

	doneStatus, err := r.CompletedStatus(ctx)
	if err != nil {
		return models.MutationResponse{}, err
	}

	// Open work detection: any live descendant that is not terminal (done
	// or cancelled — a cancelled child is closed work the sweep never
	// touches).
	var openCount int
	err = r.db.QueryRowContext(ctx, walkSubtreeCTE+`
SELECT COUNT(*)
FROM sub
JOIN tasks t ON t.id = sub.id
JOIN statuses s ON s.id = t.status_id
WHERE sub.id != ? AND s.type NOT IN ('done', 'cancelled')`, taskID, taskID).Scan(&openCount)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return models.MutationResponse{}, fmt.Errorf("check open children: %w", err)
	}
	if openCount > 0 && !req.Sweep {
		return models.MutationResponse{}, NewOpenChildrenConflict()
	}

	now := r.now()
	var swept []string
	if req.Sweep && openCount > 0 {
		rows, err := r.db.QueryContext(ctx, walkSubtreeCTE+
			"\nSELECT id FROM sub WHERE id != ?", taskID, taskID)
		if err != nil {
			return models.MutationResponse{}, fmt.Errorf("collect sweep targets: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return models.MutationResponse{}, fmt.Errorf("scan sweep target: %w", err)
			}
			swept = append(swept, id)
		}
		if err := rows.Err(); err != nil {
			return models.MutationResponse{}, err
		}
	}

	// One tx: the swept ids and the task itself complete together — a
	// mid-loop failure rolls back the whole completion.
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.MutationResponse{}, fmt.Errorf("begin complete: %w", err)
	}
	if err := execEach(ctx, tx, swept, completeTaskSQL, func(id string) []any {
		return []any{doneStatus, now, now, id}
	}); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, fmt.Errorf("sweep %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		completeTaskSQL, doneStatus, now, now, taskID); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, fmt.Errorf("complete %s: %w", taskID, err)
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit complete: %w", err)
	}

	return r.response(ctx, taskID, responseOptions{swept: swept})
}
