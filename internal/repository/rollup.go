package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// The promotion roll-up: parents follow children only along backlog <-> open (promote on
// a non-blocking open child, re-park when ALL are backlogged); never held/terminal/childless/completion; runs on events, never on read.

// rollUpAbove re-derives every ancestor of nodeID after a change below it; nodeID may
// itself be archived (the archive path starts here) — only live parents are walked.
func (r *Repository) rollUpAbove(ctx context.Context, e dbtx, nodeID string) error {
	parentID, ok, err := liveParentOf(ctx, e, nodeID)
	if err != nil || !ok {
		return err
	}
	return r.rollUpChain(ctx, e, parentID, nodeID)
}

// rollUpChain evaluates levelID — changedChild names the child whose change started the
// pass (its status is the promotion target when it reads open) — walking up however it resolved.
func (r *Repository) rollUpChain(ctx context.Context, e dbtx, levelID, changedChild string) error {
	id := levelID
	child := changedChild
	for {
		target, err := r.rollUpTarget(ctx, e, id, child)
		if err != nil {
			return err
		}
		if target != "" {
			if _, err := e.ExecContext(ctx,
				"UPDATE tasks SET status_id = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
				target, r.now(), id); err != nil {
				return fmt.Errorf("promotion roll-up: %w", err)
			}
		}
		next, ok, err := liveParentOf(ctx, e, id)
		if err != nil || !ok {
			return err
		}
		child = id
		id = next
	}
}

// rollUpTasksOn re-derives every live task carrying the status and walks upward from each:
// a catalog type flip or un-hold changes what the rule reads there and at their ancestors.
func (r *Repository) rollUpTasksOn(ctx context.Context, e dbtx, statusID string) error {
	ids, err := taskIDsOn(ctx, e, statusID)
	if err != nil {
		return err
	}
	return r.rollUpTaskIDs(ctx, e, ids)
}

// rollUpTaskIDs runs the chain from each task — archive collects the ids
// before its reassign (after it, the old status finds none).
func (r *Repository) rollUpTaskIDs(ctx context.Context, e dbtx, taskIDs []string) error {
	for _, id := range taskIDs {
		if err := r.rollUpChain(ctx, e, id, ""); err != nil {
			return err
		}
	}
	return nil
}

func taskIDsOn(ctx context.Context, e dbtx, statusID string) ([]string, error) {
	rows, err := e.QueryContext(ctx,
		"SELECT id FROM tasks WHERE status_id = ? AND archived_at IS NULL", statusID)
	if err != nil {
		return nil, fmt.Errorf("roll-up tasks on status: %w", err)
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan roll-up task: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return ids, nil
}

// rollUpTarget returns the status id the level must take, or "" when it
// stays as-is.
func (r *Repository) rollUpTarget(ctx context.Context, e dbtx, levelID, changedChild string) (string, error) {
	state, err := readLevelState(ctx, e, levelID)
	if err != nil || !state.exists {
		return "", err // the level is gone — nothing to re-derive
	}
	// The edge the roll-up owns: backlog <-> open. Terminal statuses are the
	// user's call, and a held parent leads — never written.
	if (state.typ != statusTypeBacklog && state.typ != statusTypeOpen) || state.blocking == 1 {
		return "", nil
	}

	kids, err := readChildSet(ctx, e, levelID, changedChild)
	if err != nil {
		return "", err
	}
	if kids.count == 0 {
		return "", nil // childless level — the rule never fires
	}
	if state.typ == statusTypeBacklog {
		// Promote: the parked parent follows a non-blocking open child — the changed
		// child when it qualifies, else first in tree order (no qualifying child parks).
		if kids.preferred != "" {
			return kids.preferred, nil
		}
		return kids.promoteTo, nil
	}
	// Re-park: only EVERY live child backlogged parks the parent — a mixed set
	// (terminal children among the parked) leaves it open.
	if kids.allBacklog {
		return resolveDefaultStatus(ctx, e, "")
	}
	return "", nil
}

// levelState is what the rule reads of one level: its lifecycle type, its
// hold flag, and whether the row still exists.
type levelState struct {
	typ      string
	blocking int
	exists   bool
}

func readLevelState(ctx context.Context, e dbtx, levelID string) (levelState, error) {
	var state levelState
	var blocking int
	err := e.QueryRowContext(ctx, `
SELECT s.type, s.blocking FROM tasks t
JOIN statuses s ON s.id = t.status_id
WHERE t.id = ? AND t.archived_at IS NULL`, levelID).Scan(&state.typ, &blocking)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return levelState{}, nil
	case err != nil:
		return levelState{}, fmt.Errorf("roll-up read level: %w", err)
	}
	state.blocking = blocking
	state.exists = true
	return state, nil
}

// childSet is what the rule reads of a level's live children: count, all-backlogged, and
// the promotion candidates (non-blocking open only — see rollUpTarget).
type childSet struct {
	count      int
	allBacklog bool
	promoteTo  string
	preferred  string
}

func readChildSet(ctx context.Context, e dbtx, levelID, changedChild string) (childSet, error) {
	rows, err := e.QueryContext(ctx, `
SELECT t.id, s.id, s.type, s.blocking FROM tasks t
JOIN statuses s ON s.id = t.status_id
WHERE t.parent_id = ? AND t.archived_at IS NULL
ORDER BY t.position, t.id`, levelID)
	if err != nil {
		return childSet{}, fmt.Errorf("roll-up read children: %w", err)
	}
	defer rows.Close()

	var kids childSet
	kids.allBacklog = true
	for rows.Next() {
		var childID, childStatus, childType string
		var childBlocking int
		if err := rows.Scan(&childID, &childStatus, &childType, &childBlocking); err != nil {
			return childSet{}, fmt.Errorf("scan roll-up child: %w", err)
		}
		kids.count++
		if childType != statusTypeBacklog {
			kids.allBacklog = false
		}
		// Only a non-blocking open child counts as work in progress — a held child is
		// waiting, not worked, and a hold must not mirror up the chain.
		if childType == statusTypeOpen && childBlocking == 0 {
			if childID == changedChild {
				kids.preferred = childStatus
			}
			if kids.promoteTo == "" {
				kids.promoteTo = childStatus
			}
		}
	}
	if err := rows.Err(); err != nil {
		return childSet{}, err
	}
	return kids, nil
}

// liveParentOf reads nodeID's parent when that parent is live. nodeID may
// itself be archived — the archive path re-derives from the removed node.
func liveParentOf(ctx context.Context, e dbtx, nodeID string) (string, bool, error) {
	var parent string
	err := e.QueryRowContext(ctx, `
SELECT p.id FROM tasks t
JOIN tasks p ON p.id = t.parent_id AND p.archived_at IS NULL
WHERE t.id = ?`, nodeID).Scan(&parent)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return "", false, nil
	case err != nil:
		return "", false, fmt.Errorf("read parent: %w", err)
	}
	return parent, true, nil
}
