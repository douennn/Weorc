package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/douennn/weorc/internal/models"
)

// MoveTask re-parents (or reorders within the parent) a task and returns the
// task plus the recomputed records of both the old and the new neighborhood —
// every record whose roll-ups changed goes back through the cache patch.
func (r *Repository) MoveTask(ctx context.Context, taskID string, req models.MoveRequest) (models.MutationResponse, error) {
	var oldParent sql.NullString
	err := r.db.QueryRowContext(ctx,
		"SELECT parent_id FROM tasks WHERE id = ? AND archived_at IS NULL",
		taskID).Scan(&oldParent)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return models.MutationResponse{}, models.ErrNotFound
	case err != nil:
		return models.MutationResponse{}, fmt.Errorf("load task: %w", err)
	}
	oldParentID := nullStringPtr(oldParent)

	var newParent *string
	if req.ParentID != nil && *req.ParentID != "" {
		if err := r.validateMoveTarget(ctx, taskID, *req.ParentID); err != nil {
			return models.MutationResponse{}, err
		}
		newParent = req.ParentID
	}

	position, err := r.resolveMovePosition(ctx, taskID, newParent, req)
	if err != nil {
		return models.MutationResponse{}, err
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.MutationResponse{}, fmt.Errorf("begin move: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		"UPDATE tasks SET parent_id = ?, position = ?, updated_at = ? WHERE id = ?",
		sql.NullString{String: stringOrEmpty(newParent), Valid: newParent != nil},
		position, r.now(), taskID); err != nil {
		_ = tx.Rollback()
		r.logger.Error("move task failed", "id", taskID, "error", err)
		return models.MutationResponse{}, fmt.Errorf("move task: %w", err)
	}
	// Both sides of a reparent changed their children — re-derive each in
	// the same write; a reorder within one parent changes neither set.
	leftOld := oldParentID != nil && (newParent == nil || *oldParentID != *newParent)
	joinedNew := newParent != nil && (oldParentID == nil || *oldParentID != *newParent)
	if leftOld {
		if err := r.rollUpChain(ctx, tx, *oldParentID, taskID); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, err
		}
	}
	if joinedNew {
		if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit move: %w", err)
	}

	return r.response(ctx, taskID, responseOptions{oldParent: oldParentID, newParent: newParent})
}

func stringOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// validateMoveTarget refuses unknown parents and cycles (a task can never
// move under its own subtree).
func (r *Repository) validateMoveTarget(ctx context.Context, taskID, newParent string) error {
	if newParent == taskID {
		return &models.BadRequestError{Code: models.CodeValidation, Message: "cannot move a task under itself", Field: fieldParentID}
	}
	ok, err := r.taskExists(ctx, newParent)
	if err != nil {
		return err
	}
	if !ok {
		return &models.BadRequestError{Code: models.CodeValidation, Message: "unknown parent task", Field: fieldParentID}
	}

	// Cycle check via the chain CTE — one query, natural termination.
	var clash int
	err = r.db.QueryRowContext(ctx, walkChainCTE+"\nSELECT COUNT(*) FROM chain WHERE id = ?", newParent, taskID).Scan(&clash)
	if err != nil {
		return fmt.Errorf("cycle check: %w", err)
	}
	if clash > 0 {
		return &models.BadRequestError{Code: models.CodeValidation, Message: "cannot move a task under its own subtree", Field: fieldParentID}
	}
	return nil
}

// appendPosition computes the position key for a newly created task at the
// bottom of its parent — the same seam move uses for bottom placement, so
// create and move share one "append at bottom" code path.
func (r *Repository) appendPosition(ctx context.Context, parentID string) (string, error) {
	var newParent *string
	if parentID != "" {
		newParent = &parentID
	}
	return r.resolveMovePosition(ctx, "", newParent, models.MoveRequest{})
}

// resolveMovePosition computes the insertion key: an explicit position wins;
// otherwise the task goes to the bottom of the target parent.
func (r *Repository) resolveMovePosition(ctx context.Context, taskID string, newParent *string, req models.MoveRequest) (string, error) {
	if req.Position != "" {
		if _, err := parsePosition(req.Position); err != nil {
			return "", &models.BadRequestError{Code: models.CodeValidation, Message: "invalid position", Field: fieldPosition}
		}
		return req.Position, nil
	}

	siblings, err := r.orderedSiblings(ctx, newParent, taskID)
	if err != nil {
		return "", err
	}
	// No siblings: bottomPosition reads an empty last as the first slot,
	// so the empty case needs no key of its own.
	lastPos := ""
	if len(siblings) > 0 {
		lastPos, err = r.positionOf(ctx, siblings[len(siblings)-1])
		if err != nil {
			return "", err
		}
	}
	return bottomPosition(lastPos)
}

// orderedSiblings lists live sibling ids of a parent in stored order
// (excluding the moving task itself so reorder-in-place stays consistent).
func (r *Repository) orderedSiblings(ctx context.Context, parent *string, excludeSelf string) ([]string, error) {
	query := "SELECT id FROM tasks WHERE archived_at IS NULL AND parent_id IS NULL AND id != ? ORDER BY position, id"
	args := make([]any, 0, 1)
	if parent != nil {
		query = "SELECT id FROM tasks WHERE archived_at IS NULL AND parent_id = ? AND id != ? ORDER BY position, id"
		args = append(args, *parent)
	}
	args = append(args, excludeSelf)
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query siblings: %w", err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan sibling: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// positionOf reads one position; a missing row means a stale caller id.
func (r *Repository) positionOf(ctx context.Context, taskID string) (string, error) {
	var pos string
	err := r.db.QueryRowContext(ctx, "SELECT position FROM tasks WHERE id = ?", taskID).Scan(&pos)
	if err != nil {
		return "", fmt.Errorf("position of %s: %w", taskID, err)
	}
	return pos, nil
}
