package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/oklog/ulid/v2"

	"github.com/douennn/weorc/internal/models"
)

// Statuses are the user-definable catalog behind every kanban column and
// task status. Rules read `type` and `blocking` only — names and ranks are
// the user's presentation. Seeded:
// Backlog (the capture target), Todo, Doing, On hold (open + blocking),
// Done. Archive is soft and reversible; the live set always keeps at least
// one backlog status (the create-default resolves one) and one done status
// (completion, display, and the sweep resolve one).

// statusTypes is the closed lifecycle vocabulary the rules read: backlog
// (uncommitted, not-started work — out of the ladder, the capture target),
// open (work that may still happen), done (finished), cancelled (terminal
// but not finished). Unlimited statuses share each value.
var statusTypes = map[string]bool{
	statusTypeBacklog:   true,
	statusTypeOpen:      true,
	statusTypeDone:      true,
	statusTypeCancelled: true,
}

// lastOfTypeCopy is the refusal for archiving the last live status of a
// load-bearing type — each sentence names the rule that would break.
// Open and cancelled are absent: nothing resolves an open status (the
// ladder displays work, it never resolves a row) and nothing resolves a
// cancelled one.
var lastOfTypeCopy = map[string]string{
	statusTypeBacklog: "The last Backlog status can't be archived — new tasks start there",
	statusTypeDone:    "The last Done status can't be archived — completions write it",
}

// ListStatuses returns every live status by rank — the kanban builds its
// columns from this list. Every status is own-able (a task status and a
// column); the blocking flag marks held states for the labels.
func (r *Repository) ListStatuses(ctx context.Context) ([]models.Status, error) {
	return r.listStatusesByArchival(ctx, false)
}

// ListArchivedStatuses returns the archived statuses by rank — the
// settings surface's Restore group. Archived rows keep their rank so a
// restore can return them to their former position.
func (r *Repository) ListArchivedStatuses(ctx context.Context) ([]models.Status, error) {
	return r.listStatusesByArchival(ctx, true)
}

func (r *Repository) listStatusesByArchival(ctx context.Context, archived bool) ([]models.Status, error) {
	query := `
SELECT id, name, rank, type, blocking, COALESCE(description, ''), COALESCE(color, '') FROM statuses
WHERE archived_at IS NULL
ORDER BY rank, name`
	if archived {
		query = `
SELECT id, name, rank, type, blocking, COALESCE(description, ''), COALESCE(color, '') FROM statuses
WHERE archived_at IS NOT NULL
ORDER BY rank, name`
	}
	rows, err := r.db.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("query statuses: %w", err)
	}
	defer rows.Close()

	statuses := []models.Status{}
	for rows.Next() {
		var st models.Status
		var blocking int
		if err := rows.Scan(&st.ID, &st.Name, &st.Rank, &st.Type, &blocking, &st.Description, &st.Color); err != nil {
			return nil, fmt.Errorf("scan status: %w", err)
		}
		st.Blocking = blocking == 1
		statuses = append(statuses, st)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate statuses: %w", err)
	}
	return statuses, nil
}

// CreateStatus appends a status at the end of the live rank order.
func (r *Repository) CreateStatus(ctx context.Context, req models.CreateStatusRequest) (models.Status, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return models.Status{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgNameRequired, Field: fieldName}
	}
	if !statusTypes[req.Type] {
		return models.Status{}, &models.BadRequestError{Code: models.CodeValidation, Message: "type must be backlog, open, done, or cancelled", Field: fieldType}
	}
	if req.Blocking && req.Type != statusTypeOpen && req.Type != statusTypeBacklog {
		return models.Status{}, &models.BadRequestError{Code: models.CodeValidation, Message: "only an open or backlog status can block", Field: fieldBlocking}
	}
	if err := r.requireUniqueStatusName(ctx, name, ""); err != nil {
		return models.Status{}, err
	}

	var rank int
	if err := r.db.QueryRowContext(ctx,
		"SELECT COALESCE(MAX(rank), 0) + 1 FROM statuses WHERE archived_at IS NULL").Scan(&rank); err != nil {
		return models.Status{}, fmt.Errorf("next status rank: %w", err)
	}
	uid := ulid.Make().String()
	if _, err := r.db.ExecContext(ctx,
		"INSERT INTO statuses (id, name, rank, type, blocking, description, color) VALUES (?, ?, ?, ?, ?, ?, ?)",
		uid, name, rank, req.Type, boolInt(req.Blocking), nullIfEmpty(req.Description), nullIfEmpty(req.Color)); err != nil {
		return models.Status{}, fmt.Errorf("insert status: %w", err)
	}
	return models.Status{ID: uid, Name: name, Rank: rank, Type: req.Type, Blocking: req.Blocking,
		Description: req.Description, Color: req.Color}, nil
}

// UpdateStatus applies a partial update (name, type, blocking,
// description, color). A type flip carries the completed_at maintenance a
// task-level status write performs: onto done stamps, off done clears —
// the stamp follows the type, or the performance time-series would keep
// reading a completion the edit revoked (and miss one it granted).
func (r *Repository) UpdateStatus(ctx context.Context, id string, req models.UpdateStatusRequest) (models.Status, error) {
	if !hasPresentFields(req) {
		return models.Status{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgEmptyPatch, Field: ""}
	}
	current, err := r.getStatus(ctx, id, false)
	if err != nil {
		return models.Status{}, err
	}
	name, typ, blocking, err := r.resolveStatusPatch(ctx, current, req)
	if err != nil {
		return models.Status{}, err
	}
	description := current.Description
	if req.Description != nil {
		description = *req.Description
	}
	color := current.Color
	if req.Color != nil {
		color = *req.Color
	}

	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.Status{}, fmt.Errorf("begin status update: %w", err)
	}
	result, err := tx.ExecContext(ctx,
		"UPDATE statuses SET name = ?, type = ?, blocking = ?, description = ?, color = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
		name, typ, boolInt(blocking), nullIfEmpty(description), nullIfEmpty(color), now, id)
	if err != nil {
		_ = tx.Rollback()
		return models.Status{}, fmt.Errorf("update status: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.Status{}, models.ErrStatusNotFound
	}
	if err := syncCompletedOnTypeFlip(ctx, tx, id, current.Type, typ, now); err != nil {
		_ = tx.Rollback()
		return models.Status{}, err
	}
	// A type flip re-types the tasks carrying the status (a re-typed parent
	// may need to leave backlog again), and an un-hold releases a level the
	// rule had skipped while it held — both re-derive, tasks first.
	if current.Type != typ || (current.Blocking && !blocking) {
		if err := r.rollUpTasksOn(ctx, tx, id); err != nil {
			_ = tx.Rollback()
			return models.Status{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return models.Status{}, fmt.Errorf("commit status update: %w", err)
	}
	return r.getStatus(ctx, id, false)
}

// resolveStatusPatch validates a status PATCH against its current row and
// returns the full post-patch state: trimmed name, type, blocking. The
// terminal×blocking refusal covers both directions of a flip (retyping a
// blocking row to done, or blocking a done row); the name check runs last
// so a patch failing the type/blocking rule spends no name query.
// Description and color carry no rule — they ride UpdateStatus verbatim
// ("" clears to NULL — the wire's empty-means-absent convention).
func (r *Repository) resolveStatusPatch(ctx context.Context, current models.Status, req models.UpdateStatusRequest) (string, string, bool, error) {
	name := current.Name
	if req.Name != nil {
		name = strings.TrimSpace(*req.Name)
		if name == "" {
			return "", "", false, &models.BadRequestError{Code: models.CodeValidation, Message: msgNameRequired, Field: fieldName}
		}
	}
	typ := current.Type
	if req.Type != nil {
		if !statusTypes[*req.Type] {
			return "", "", false, &models.BadRequestError{Code: models.CodeValidation, Message: "type must be backlog, open, done, or cancelled", Field: fieldType}
		}
		typ = *req.Type
	}
	blocking := current.Blocking
	if req.Blocking != nil {
		blocking = *req.Blocking
	}
	if typ != statusTypeOpen && typ != statusTypeBacklog && blocking {
		return "", "", false, &models.BadRequestError{Code: models.CodeValidation, Message: "only an open or backlog status can block", Field: fieldBlocking}
	}
	if req.Name != nil {
		if err := r.requireUniqueStatusName(ctx, name, current.ID); err != nil {
			return "", "", false, err
		}
	}
	return name, typ, blocking, nil
}

// syncCompletedOnTypeFlip keeps completed_at honest when a status changes
// lifecycle type under its tasks — the same stamp rule a task-level
// status write follows, applied to every row carrying the status.
func syncCompletedOnTypeFlip(ctx context.Context, tx *sql.Tx, statusID, fromType, toType, now string) error {
	if fromType == toType {
		return nil
	}
	if toType == statusTypeDone {
		if _, err := tx.ExecContext(ctx,
			"UPDATE tasks SET completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE status_id = ?",
			now, now, statusID); err != nil {
			return fmt.Errorf("stamp completed tasks: %w", err)
		}
		return nil
	}
	if fromType == statusTypeDone {
		if _, err := tx.ExecContext(ctx,
			"UPDATE tasks SET completed_at = NULL, updated_at = ? WHERE status_id = ? AND completed_at IS NOT NULL",
			now, statusID); err != nil {
			return fmt.Errorf("clear completed tasks: %w", err)
		}
	}
	return nil
}

// ArchiveStatus soft-deletes a status and moves every task that sat on it
// in the same transaction — a task left on an archived status would fall
// off the board with no column and could never be written back, so
// nothing may be stranded. The last live status of a load-bearing type
// refuses. An empty reassignTo resolves the create-default target; an
// explicit one must name a different live status.
func (r *Repository) ArchiveStatus(ctx context.Context, id, reassignTo string) error {
	current, err := r.getStatus(ctx, id, false)
	if err != nil {
		return err
	}
	if err := r.guardLastOfType(ctx, current); err != nil {
		return err
	}
	target, targetDone, err := r.resolveArchiveTarget(ctx, id, reassignTo)
	if err != nil {
		return err
	}
	return r.archiveStatusTx(ctx, current, target, targetDone)
}

// guardLastOfType refuses to archive the last live status of a
// load-bearing type (backlog, done); open and cancelled have no guard —
// nothing resolves one.
func (r *Repository) guardLastOfType(ctx context.Context, st models.Status) error {
	copy, ok := lastOfTypeCopy[st.Type]
	if !ok {
		return nil
	}
	var count int
	if err := r.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM statuses WHERE type = ? AND archived_at IS NULL",
		st.Type).Scan(&count); err != nil {
		return fmt.Errorf("count live statuses of type: %w", err)
	}
	if count <= 1 {
		return models.NewConflict("last_of_type", copy)
	}
	return nil
}

// resolveArchiveTarget resolves the reassign destination and whether it
// is a done status (the completed_at stamp follows the target's type).
func (r *Repository) resolveArchiveTarget(ctx context.Context, id, reassignTo string) (string, int, error) {
	target, err := r.archiveTargetID(ctx, id, reassignTo)
	if err != nil {
		return "", 0, err
	}
	var targetDone int
	if err := r.db.QueryRowContext(ctx,
		"SELECT CASE WHEN type = 'done' THEN 1 ELSE 0 END FROM statuses WHERE id = ? AND archived_at IS NULL",
		target).Scan(&targetDone); err != nil {
		return "", 0, fmt.Errorf("resolve reassign target: %w", err)
	}
	return target, targetDone, nil
}

// archiveTargetID resolves the reassign destination alone: the
// create-default when none is given (excluding the row being archived —
// it is still live at this point), otherwise a validated live status
// other than the one leaving.
func (r *Repository) archiveTargetID(ctx context.Context, id, reassignTo string) (string, error) {
	target := strings.TrimSpace(reassignTo)
	if target == "" {
		return resolveDefaultStatus(ctx, r.db, id)
	}
	if target == id {
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: "cannot reassign to the status being archived", Field: fieldReassign}
	}
	_, err := r.getStatus(ctx, target, false)
	switch {
	case errors.Is(err, models.ErrStatusNotFound):
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: "unknown status", Field: fieldReassign}
	case err != nil:
		return "", err
	}
	return target, nil
}

// archiveStatusTx runs the archive: reassign every task carrying the
// status (archived tasks included — no row may keep referencing an
// archived status; the completed_at stamp follows the target's type,
// same rule as a task-level status write), archive the row, and close
// the rank gap so live ranks stay dense 1..N.
func (r *Repository) archiveStatusTx(ctx context.Context, current models.Status, target string, targetDone int) error {
	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin status archive: %w", err)
	}
	// The reassign changes those tasks' type under their parents — collect
	// them first (the old status finds none after the move), re-derive
	// after the rewrites.
	moved, err := taskIDsOn(ctx, tx, current.ID)
	if err != nil {
		_ = tx.Rollback()
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE tasks SET status_id = ?,
 completed_at = CASE WHEN ? = 1 THEN COALESCE(completed_at, ?) ELSE NULL END,
		    updated_at = ?
		 WHERE status_id = ?`,
		target, targetDone, now, now, current.ID); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("reassign tasks: %w", err)
	}
	result, err := tx.ExecContext(ctx,
		"UPDATE statuses SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
		now, now, current.ID)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("archive status: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.ErrStatusNotFound
	}
	if _, err := tx.ExecContext(ctx,
		"UPDATE statuses SET rank = rank - 1 WHERE archived_at IS NULL AND rank > ?",
		current.Rank); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("close status rank gap: %w", err)
	}
	if err := r.rollUpTaskIDs(ctx, tx, moved); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit status archive: %w", err)
	}
	return nil
}

// RestoreStatus re-admits an archived status at its former rank — the
// shift keeps live ranks dense. Its tasks stay where they moved: restore
// re-admits the catalog row, it does not undo the reassignment. A
// live-name collision refuses with the same validation create answers.
func (r *Repository) RestoreStatus(ctx context.Context, id string) (models.Status, error) {
	archived, err := r.getStatus(ctx, id, true)
	if err != nil {
		return models.Status{}, err
	}
	if err := r.requireUniqueStatusName(ctx, archived.Name, id); err != nil {
		return models.Status{}, err
	}

	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.Status{}, fmt.Errorf("begin status restore: %w", err)
	}
	// Shift first, while the row is still archived and excluded from the
	// shift itself; it then lands in the gap at its former rank.
	if _, err := tx.ExecContext(ctx,
		"UPDATE statuses SET rank = rank + 1 WHERE archived_at IS NULL AND rank >= ?",
		archived.Rank); err != nil {
		_ = tx.Rollback()
		return models.Status{}, fmt.Errorf("open status rank slot: %w", err)
	}
	result, err := tx.ExecContext(ctx,
		"UPDATE statuses SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL",
		now, id)
	if err != nil {
		_ = tx.Rollback()
		return models.Status{}, fmt.Errorf("restore status: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.Status{}, models.ErrStatusNotFound
	}
	if err := tx.Commit(); err != nil {
		return models.Status{}, fmt.Errorf("commit status restore: %w", err)
	}
	return r.getStatus(ctx, id, false)
}

// ReorderStatuses rewrites the live rank order in one shot — a drag
// sends the full order, so the server validates it as an exact
// permutation of the live set and renumbers densely 1..N.
func (r *Repository) ReorderStatuses(ctx context.Context, order []string) ([]models.Status, error) {
	live, err := r.ListStatuses(ctx)
	if err != nil {
		return nil, err
	}
	liveIDs := make(map[string]bool, len(live))
	for _, st := range live {
		liveIDs[st.ID] = true
	}
	errOrder := &models.BadRequestError{Code: models.CodeValidation, Message: "order must list every live status exactly once", Field: fieldOrder}
	seen := make(map[string]bool, len(order))
	for _, id := range order {
		if !liveIDs[id] || seen[id] {
			return nil, errOrder
		}
		seen[id] = true
	}
	if len(order) != len(live) {
		return nil, errOrder
	}

	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin status reorder: %w", err)
	}
	for i, id := range order {
		if _, err := tx.ExecContext(ctx,
			"UPDATE statuses SET rank = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
			i+1, now, id); err != nil {
			_ = tx.Rollback()
			return nil, fmt.Errorf("reorder status: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit status reorder: %w", err)
	}
	return r.ListStatuses(ctx)
}

// resolveDefaultStatus picks where a task lands when the caller names no
// status: the lowest-rank live backlog status, non-blocking preferred —
// new work can never be born held — falling back to a blocking one only
// when every remaining backlog status blocks. excludeID skips a row the
// caller is about to remove (archive's reassign default).
func resolveDefaultStatus(ctx context.Context, q dbtx, excludeID string) (string, error) {
	var id string
	err := q.QueryRowContext(ctx, `
SELECT id FROM statuses
WHERE type = 'backlog' AND archived_at IS NULL AND id <> ?
ORDER BY blocking, rank, name
LIMIT 1`, excludeID).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("resolve default status: %w", err)
	}
	return id, nil
}

// getStatus reads one status in the given archived state.
func (r *Repository) getStatus(ctx context.Context, id string, archived bool) (models.Status, error) {
	query := "SELECT id, name, rank, type, blocking, COALESCE(description, ''), COALESCE(color, '') FROM statuses WHERE id = ? AND archived_at IS NULL"
	if archived {
		query = "SELECT id, name, rank, type, blocking, COALESCE(description, ''), COALESCE(color, '') FROM statuses WHERE id = ? AND archived_at IS NOT NULL"
	}
	var st models.Status
	var blocking int
	err := r.db.QueryRowContext(ctx, query, id).Scan(&st.ID, &st.Name, &st.Rank, &st.Type, &blocking, &st.Description, &st.Color)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return models.Status{}, models.ErrStatusNotFound
	case err != nil:
		return models.Status{}, fmt.Errorf("read status: %w", err)
	}
	st.Blocking = blocking == 1
	return st, nil
}

// requireUniqueStatusName refuses a live-name collision, case-insensitive
// (ASCII fold — SQLite's LOWER). Rules never read names, so this is a UX
// guard: pickers, badges, and columns are name-keyed for the human.
func (r *Repository) requireUniqueStatusName(ctx context.Context, name, excludeID string) error {
	var count int
	err := r.db.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM statuses WHERE archived_at IS NULL AND LOWER(name) = LOWER(?) AND id <> ?",
		name, excludeID).Scan(&count)
	if err != nil {
		return fmt.Errorf("check status name: %w", err)
	}
	if count > 0 {
		return &models.BadRequestError{Code: models.CodeValidation, Message: fmt.Sprintf("A live status named '%s' already exists", name), Field: fieldName}
	}
	return nil
}
