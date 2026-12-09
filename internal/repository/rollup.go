package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// The promotion roll-up — the one shipped built-in of the automation
// doctrine. A parent's status follows its children along the backlog <->
// open edge, and nothing else ever writes a parent:
//
//   - promote: a parked (backlog-typed) parent holding a non-blocking open
//     child takes the promoting child's status — a holding child never
//     promotes (a hold is the waiting task's own state: labels ripple,
//     statuses don't);
//   - re-park: an open parent whose live children are ALL backlogged
//     returns to the capture default (the lowest-rank non-blocking backlog
//     — a re-parked parent is never born held);
//   - never: a held parent (hold leads), a done or cancelled parent (the
//     user's terminal call), a childless level, and completion itself — the
//     roll-up moves statuses only along backlog <-> open and never stamps
//     completed_at.
//
// The pass re-evaluates a level and then walks the whole chain upward in
// the caller's transaction, so a promotion cascades to the root as one
// write. It runs from events — every child status change and every
// structural change (create, move, archive, restore, dissolve, duplicate,
// catalog type flips, archive reassigns) — never on read.

// rollUpAbove re-derives every ancestor of nodeID after a change below it.
// nodeID itself may be archived (the archive path starts here); only live
// parents are walked.
func (r *Repository) rollUpAbove(ctx context.Context, e dbtx, nodeID string) error {
	parentID, ok, err := liveParentOf(ctx, e, nodeID)
	if err != nil || !ok {
		return err
	}
	return r.rollUpChain(ctx, e, parentID, nodeID)
}

// rollUpChain evaluates levelID — changedChild names the child whose change
// started the pass, so its status is the promotion target when it reads
// open — and keeps walking upward however the level resolved.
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

// rollUpTasksOn re-derives every live task carrying the status as a level
// of its own and walks upward from each — a catalog type flip or un-hold
// changes what the rule reads at those tasks (a re-typed parent may need
// to leave backlog again) and at their ancestors.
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

// taskIDsOn lists the live tasks carrying a status.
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
		// Promote: the parked parent follows a non-blocking open child — the
		// child whose change fired the pass when it qualifies, else the first
		// in tree order (a structural change has no single promoter). No
		// qualifying child (including a held-only set) leaves it parked.
		if kids.preferred != "" {
			return kids.preferred, nil
		}
		return kids.promoteTo, nil
	}
	// Re-park: every live child backlogged returns an open parent to the
	// capture default. A mixed set (terminal children among the parked)
	// leaves it open — only EVERY child backlogged parks the parent.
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

// childSet is what the rule reads of a level's live children: the count,
// whether every one is backlogged, and the promotion candidates (non-
// blocking open only — see rollUpTarget).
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
		// Only a non-blocking open child counts as work in progress — a
		// held child is waiting, not being worked, and a hold must not
		// mirror up the chain (the leaf would read Blocked by its own
		// parent's copy).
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
