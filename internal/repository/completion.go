package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/douennn/weorc/internal/models"
)

// NewOpenChildrenConflict is the sweep-or-cancel prompt trigger: a parent with open
// children has exactly two paths — compute-up can never flip a done back to Doing.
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

// CompleteTask marks the task (and optionally its descendants) done; the envelope carries
// `swept`. Idempotent, status-directed: the picked status wins; the instant stamps only on a real crossing into done.
//
//nolint:gocognit // sweep-or-cancel is one linear pipeline; early-extraction would split the completion contract.
func (r *Repository) CompleteTask(ctx context.Context, taskID string, req models.CompleteRequest) (models.MutationResponse, error) {
	// The live row's own status: the existence check and the crossing rule
	// below read it together.
	currentDone, exists, err := r.currentTaskDone(ctx, taskID)
	if err != nil {
		return models.MutationResponse{}, err
	}
	if !exists {
		return models.MutationResponse{}, models.ErrNotFound
	}

	// The target: the picked status when named — validated live and done (completing
	// onto open work would be a different act) — else the create-default done status.
	target := req.StatusID
	if target == "" {
		target, err = r.CompletedStatus(ctx)
		if err != nil {
			return models.MutationResponse{}, err
		}
	} else {
		done, err := r.requireLiveStatus(ctx, target)
		if err != nil {
			return models.MutationResponse{}, err
		}
		if done != 1 {
			return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "completion requires a done status", Field: "status_id"}
		}
	}

	// Non-terminal detection: a cancelled child is closed work the sweep never touches;
	// a backlog child counts — parked work closes with the parent.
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
		// Sweep targets = non-terminal descendants only: `swept` names exactly the rows
		// this sweep completed (terminal rows neither written nor reported).
		rows, err := r.db.QueryContext(ctx, walkSubtreeCTE+`
SELECT sub.id FROM sub
JOIN tasks t ON t.id = sub.id
JOIN statuses s ON s.id = t.status_id
WHERE sub.id != ? AND s.type NOT IN ('done', 'cancelled')`, taskID, taskID)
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
	if err := execEach(ctx, tx, swept, completeSweepSQL, func(id string) []any {
		return []any{target, now, now, id}
	}); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, fmt.Errorf("sweep %w", err)
	}
	if currentDone {
		if _, err := tx.ExecContext(ctx, completeKeepSQL, target, now, taskID); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, fmt.Errorf("complete %s: %w", taskID, err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, completeStampSQL, target, now, now, taskID); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, fmt.Errorf("complete %s: %w", taskID, err)
		}
	}
	// The rule skips terminal levels, so this never writes a parent — it re-derives
	// ancestors of a child whose type just changed.
	if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit complete: %w", err)
	}

	return r.response(ctx, taskID, responseOptions{swept: swept})
}
