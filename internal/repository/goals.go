package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/oklog/ulid/v2"

	"github.com/douennn/weorc/internal/models"
)

// Goals are mutable tags (rename, recolor, review notes). Delete archives the
// goal and untags every task — nothing is hard-removed, everything stays
// queryable forever.

// ListGoals returns every live goal, ordered by name.
func (r *Repository) ListGoals(ctx context.Context) ([]models.Goal, error) {
	rows, err := r.db.QueryContext(ctx, `
SELECT id, name, COALESCE(color, ''), COALESCE(notes, '')
FROM goals WHERE archived_at IS NULL ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("query goals: %w", err)
	}
	defer rows.Close()

	goals := []models.Goal{}
	for rows.Next() {
		var goal models.Goal
		if err := rows.Scan(&goal.ID, &goal.Name, &goal.Color, &goal.Notes); err != nil {
			return nil, fmt.Errorf("scan goal: %w", err)
		}
		goals = append(goals, goal)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate goals: %w", err)
	}
	return goals, nil
}

// CreateGoal inserts a goal; an empty or duplicate live name is a validation
// error (no auto-merge, no silent ambiguity in #tag capture).
func (r *Repository) CreateGoal(ctx context.Context, req models.CreateGoalRequest) (models.Goal, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return models.Goal{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgNameRequired, Field: fieldName}
	}
	if err := r.requireUniqueName(ctx, name, ""); err != nil {
		return models.Goal{}, err
	}

	uid := ulid.Make().String()
	color := strings.TrimSpace(req.Color)
	_, err := r.db.ExecContext(ctx,
		"INSERT INTO goals (id, name, color) VALUES (?, ?, ?)",
		uid, name, nullIfEmpty(color))
	if err != nil {
		return models.Goal{}, fmt.Errorf("insert goal: %w", err)
	}
	return models.Goal{ID: uid, Name: name, Color: color}, nil
}

// UpdateGoal applies a partial update (rename, recolor, review notes). The
// locked PATCH-body semantics (§6): a body with no recognized field is
// refused 400 — no more silent updated_at bumps.
func (r *Repository) UpdateGoal(ctx context.Context, id string, req models.UpdateGoalRequest) (models.Goal, error) {
	if !hasPresentFields(req) {
		return models.Goal{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgEmptyPatch, Field: ""}
	}
	sets := []string{"updated_at = ?"}
	args := []any{r.now()}

	if req.Name != nil {
		name := strings.TrimSpace(*req.Name)
		if name == "" {
			return models.Goal{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgNameRequired, Field: fieldName}
		}
		if err := r.requireUniqueName(ctx, name, id); err != nil {
			return models.Goal{}, err
		}
		sets = append(sets, "name = ?")
		args = append(args, name)
	}
	if req.Color != nil {
		color := strings.TrimSpace(*req.Color)
		sets = append(sets, "color = ?")
		args = append(args, nullIfEmpty(color))
	}
	if req.Notes != nil {
		sets = append(sets, "notes = ?")
		args = append(args, *req.Notes)
	}

	args = append(args, id)
	result, err := r.db.ExecContext(ctx,
		fmt.Sprintf("UPDATE goals SET %s WHERE id = ? AND archived_at IS NULL", strings.Join(sets, ", ")), args...)
	if err != nil {
		return models.Goal{}, fmt.Errorf("update goal: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		return models.Goal{}, models.ErrGoalNotFound
	}
	return r.get(ctx, id)
}

// DeleteGoal archives the goal and untags every task that carried it — the
// locked contract: delete = untag; nothing is hard-removed. One transaction:
// a failed untag must not strand tags on an archived goal. The member
// snapshot rides the same transaction — the hard wipe below is the only
// place the tag set ceases to exist, so this is the last moment it can be
// recorded for undo.
func (r *Repository) DeleteGoal(ctx context.Context, id string) error {
	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin goal delete: %w", err)
	}

	rows, err := tx.QueryContext(ctx, "SELECT task_id FROM task_goals WHERE goal_id = ?", id)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("read goal members: %w", err)
	}
	members := []string{}
	for rows.Next() {
		var taskID string
		if err := rows.Scan(&taskID); err != nil {
			_ = rows.Close()
			_ = tx.Rollback()
			return fmt.Errorf("scan goal member: %w", err)
		}
		members = append(members, taskID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		_ = tx.Rollback()
		return fmt.Errorf("iterate goal members: %w", err)
	}
	_ = rows.Close()
	snapshot, err := json.Marshal(members)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("encode member snapshot: %w", err)
	}

	result, err := tx.ExecContext(ctx,
		"UPDATE goals SET archived_at = ?, updated_at = ?, member_snapshot = ? WHERE id = ? AND archived_at IS NULL",
		now, now, string(snapshot), id)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("archive goal: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.ErrGoalNotFound
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM task_goals WHERE goal_id = ?", id); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("untag tasks from goal: %w", err)
	}
	return tx.Commit()
}

// UnarchiveGoal restores a deleted goal — the delete-undo surface (the only
// one; there is no archived-goal browser). The archive flips back and the
// member snapshot re-tags the tasks that are still live: a task archived
// since the delete is skipped — its world moved on. A live-name collision
// refuses with the same validation error create answers (restoring a goal
// never mints two live goals with one name). A goal archived before the
// snapshot existed has none recorded — it restores untagged.
func (r *Repository) UnarchiveGoal(ctx context.Context, id string) (models.Goal, error) {
	name, members, err := r.readArchivedGoal(ctx, id)
	if err != nil {
		return models.Goal{}, err
	}
	if err := r.requireUniqueName(ctx, name, id); err != nil {
		return models.Goal{}, err
	}

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.Goal{}, fmt.Errorf("begin goal unarchive: %w", err)
	}
	if err := restoreGoalMembers(ctx, tx, id, members); err != nil {
		_ = tx.Rollback()
		return models.Goal{}, err
	}
	result, err := tx.ExecContext(ctx,
		"UPDATE goals SET archived_at = NULL, updated_at = ?, member_snapshot = NULL WHERE id = ? AND archived_at IS NOT NULL",
		r.now(), id)
	if err != nil {
		_ = tx.Rollback()
		return models.Goal{}, fmt.Errorf("unarchive goal: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.Goal{}, models.ErrGoalNotFound
	}
	if err := tx.Commit(); err != nil {
		return models.Goal{}, fmt.Errorf("commit goal unarchive: %w", err)
	}
	return r.get(ctx, id)
}

// readArchivedGoal reads the delete-time state of an archived goal: its
// name (for the uniqueness rule) and its member snapshot — empty when the
// goal predates snapshots or carried no tags.
func (r *Repository) readArchivedGoal(ctx context.Context, id string) (string, []string, error) {
	var name string
	var snapshot sql.NullString
	err := r.db.QueryRowContext(ctx,
		"SELECT name, member_snapshot FROM goals WHERE id = ? AND archived_at IS NOT NULL",
		id).Scan(&name, &snapshot)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return "", nil, models.ErrGoalNotFound
	case err != nil:
		return "", nil, fmt.Errorf("read archived goal: %w", err)
	}
	if !snapshot.Valid || snapshot.String == "" {
		return name, nil, nil
	}
	var members []string
	if err := json.Unmarshal([]byte(snapshot.String), &members); err != nil {
		return "", nil, fmt.Errorf("read member snapshot: %w", err)
	}
	return name, members, nil
}

// restoreGoalMembers re-tags the snapshot's tasks that still exist and are
// live, inside the caller's transaction.
func restoreGoalMembers(ctx context.Context, tx *sql.Tx, goalID string, members []string) error {
	if len(members) == 0 {
		return nil
	}
	placeholders := strings.Repeat("?,", len(members)-1) + "?"
	args := make([]any, len(members))
	for i, m := range members {
		args[i] = m
	}
	liveRows, err := tx.QueryContext(ctx,
		fmt.Sprintf("SELECT id FROM tasks WHERE id IN (%s) AND archived_at IS NULL", placeholders), args...)
	if err != nil {
		return fmt.Errorf("resolve live members: %w", err)
	}
	var live []string
	for liveRows.Next() {
		var taskID string
		if err := liveRows.Scan(&taskID); err != nil {
			_ = liveRows.Close()
			return fmt.Errorf("scan live member: %w", err)
		}
		live = append(live, taskID)
	}
	if err := liveRows.Err(); err != nil {
		_ = liveRows.Close()
		return fmt.Errorf("iterate live members: %w", err)
	}
	_ = liveRows.Close()

	for _, taskID := range live {
		// IGNORE: the snapshot owns recreating its tag rows; a PK hit means
		// they somehow survived the wipe and are already correct.
		if _, err := tx.ExecContext(ctx,
			insertTaskGoalSQL, taskID, goalID); err != nil {
			return fmt.Errorf("restore goal member: %w", err)
		}
	}
	return nil
}

// get reads one live goal by id.
func (r *Repository) get(ctx context.Context, id string) (models.Goal, error) {
	var goal models.Goal
	err := r.db.QueryRowContext(ctx,
		"SELECT id, name, COALESCE(color, ''), COALESCE(notes, '') FROM goals WHERE id = ? AND archived_at IS NULL",
		id).Scan(&goal.ID, &goal.Name, &goal.Color, &goal.Notes)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return models.Goal{}, models.ErrGoalNotFound
	case err != nil:
		return models.Goal{}, fmt.Errorf("read goal: %w", err)
	}
	return goal, nil
}

// requireUniqueName refuses a live-name collision (exact match — the same
// rule #tag capture resolves by). excludeID skips the goal being updated.
func (r *Repository) requireUniqueName(ctx context.Context, name, excludeID string) error {
	var count int
	err := r.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM goals WHERE name = ? AND archived_at IS NULL AND id <> ?",
		name, excludeID).Scan(&count)
	if err != nil {
		return fmt.Errorf("check goal name: %w", err)
	}
	if count > 0 {
		return &models.BadRequestError{Code: models.CodeValidation, Message: "a goal with this name already exists", Field: fieldName}
	}
	return nil
}
