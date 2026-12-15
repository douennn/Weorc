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

const (
	// walkChainCTE is the recursive ancestor walk, seeded with one id
	// (param: seed id). Callers append the projection.
	walkChainCTE = `
WITH RECURSIVE
chain(id) AS (
    SELECT ?
    UNION ALL
    SELECT t.parent_id FROM tasks t JOIN chain c ON t.id = c.id
    WHERE t.parent_id IS NOT NULL
)`

	// walkSubtreeCTE: the trailing seed param lets a caller exclude the seed from its own
	// projection (the sweep collector); live-only — an archived node stops the walk; archive-inclusive variant inline at call sites.
	walkSubtreeCTE = `
WITH RECURSIVE
sub(id) AS (
    SELECT id FROM tasks WHERE id = ? AND archived_at IS NULL
    UNION ALL
    SELECT t.id FROM sub c JOIN tasks t ON t.parent_id = c.id AND t.archived_at IS NULL
)`
)

// Tree reads carry the server-computed display values (the roll-up home).

const tasksDisplaySQL = `
WITH RECURSIVE
-- MATERIALIZED: without the keyword SQLite re-evaluates the CTE per walk row
-- (measured O(n²): 2000 rows = 1180 ms without, 31 ms with — BenchmarkListTasks).
live AS MATERIALIZED (
    SELECT t.id, t.parent_id, t.title, t.description, t.status_id,
           t.priority, t.size_id, t.due_date, t.position,
           t.completed_at, t.created_at, t.updated_at,
           s.name AS status_name, (s.type = 'done') AS own_done,
           -- Terminal = done OR cancelled: the roll-up reads terminal, the
           -- progress count reads done (a cancelled row was not done).
           (s.type IN ('done', 'cancelled')) AS own_terminal
    FROM tasks t
    JOIN statuses s ON s.id = t.status_id
    WHERE t.archived_at IS NULL
),
-- Every (root, member) pair: each task and every descendant of it.
subtree(root_id, member_id) AS (
    SELECT id, id FROM live
    UNION ALL
    SELECT s.root_id, ch.id
    FROM subtree s
    JOIN live ch ON ch.parent_id = s.member_id
),
-- The Work Log's earliest interval per task: the derived start's only
-- source (a task's start is when work first began or is next planned).
logstart AS MATERIALIZED (
    SELECT task_id, MIN(start_at) AS first_start
    FROM task_log
    GROUP BY task_id
),
agg AS (
    SELECT s.root_id,
           COUNT(*) AS member_count,
           -- Compute-up: a non-terminal descendant means the subtree is active
           -- (the root contributes nothing — collective truth reads the descendants).
           MIN(CASE WHEN m.id = s.root_id THEN 1 WHEN m.own_terminal THEN 1 ELSE 0 END) AS min_desc_terminal,
           -- Σ size points over the descendants (root excluded, unitless Fibonacci);
           -- the sum feeds the ladder tiebreak and the display buckets it back to a letter.
           SUM(CASE WHEN m.id = s.root_id THEN 0 ELSE COALESCE(sz.points, 0) END) AS points_total,
           -- Progress by count: done descendants and total descendants (the
           -- root itself excluded — it is the container, not its own progress).
           SUM(CASE WHEN m.id != s.root_id AND m.own_done THEN 1 ELSE 0 END) AS done_count,
           SUM(CASE WHEN m.id != s.root_id THEN 1 ELSE 0 END) AS total_count,
           -- Date span: descendants' first logged interval and latest due (MIN/MAX skip NULLs);
           -- the root's own dates stay out (subtree footprint, never written back); the start rolls to the viewer's local day.
           MIN(CASE WHEN m.id = s.root_id THEN NULL ELSE ls.first_start END) AS span_start_at,
           MAX(CASE WHEN m.id = s.root_id THEN NULL ELSE m.due_date END) AS span_end
    FROM subtree s
    JOIN live m ON m.id = s.member_id
    LEFT JOIN sizes sz ON sz.id = m.size_id
    LEFT JOIN logstart ls ON ls.task_id = m.id
    GROUP BY s.root_id
),
-- Every (node, ancestor, depth) triple for the blocked label and breadcrumbs.
ancestors(node_id, ancestor_id, depth) AS (
    SELECT id, parent_id, 0 FROM live WHERE parent_id IS NOT NULL
    UNION ALL
    SELECT a.node_id, up.parent_id, a.depth + 1
    FROM ancestors a
    JOIN live up ON up.id = a.ancestor_id
    WHERE up.parent_id IS NOT NULL
)
SELECT
    t.id, t.parent_id, t.title, t.description, t.status_id,
    t.priority, t.size_id, sz.name, t.due_date, t.position,
    t.created_at, t.updated_at,
    st.name AS status_name,
    CASE WHEN ag.points_total = 0 THEN NULL ELSE ag.points_total END,
    -- Progress by count (leaf subtrees emit NULL — a leaf has no progress
    -- to show, same gate as compute-up) and the descendant date span.
    CASE WHEN ag.member_count > 1 THEN ag.done_count END,
    CASE WHEN ag.member_count > 1 THEN ag.total_count END,
    ag.span_start_at,
    ag.span_end,
    -- ready's subtree half: every descendant terminal. The hold half gates in Go (rec.Ready).
    CASE WHEN ag.member_count > 1 AND ag.min_desc_terminal = 1 THEN 1 ELSE 0 END,
    -- Effective display status: a hold leads (its type IS the state), else compute-up
    -- resolves an all-resolved subtree to the done status's name, else the own status (no in-progress name exists).
    CASE
        WHEN st.blocking = 1 THEN st.name
        WHEN ag.member_count > 1 AND ag.min_desc_terminal = 1 THEN
            (SELECT done_s.name FROM statuses done_s
             WHERE done_s.type = 'done' AND done_s.archived_at IS NULL
             ORDER BY done_s.rank LIMIT 1)
        ELSE st.name
    END AS status_display,
    -- Display-done: a hold never reads done; else compute-up over the subtree, else the
    -- own type (types never decide by name; an own-done status under active work stays active).
    CASE WHEN st.blocking = 1 THEN 0
         WHEN ag.member_count > 1 THEN ag.min_desc_terminal
         ELSE CASE WHEN st.type IN ('done', 'cancelled') THEN 1 ELSE 0 END END AS is_display_done,
    -- Derived Inbox: untriaged = live root, not display-done, nothing set (each property
    -- is a triage act; capture stamps nothing; any interval counts — planned = logged; re-derives both ways).
    CASE WHEN t.parent_id IS NULL
              AND t.due_date IS NULL
              AND NOT EXISTS (SELECT 1 FROM task_log lg WHERE lg.task_id = t.id)
              AND t.priority IS NULL AND t.size_id IS NULL
              AND ag.member_count = 1
              AND NOT EXISTS (SELECT 1 FROM task_goals tg WHERE tg.task_id = t.id)
              AND (CASE WHEN ag.member_count > 1 THEN ag.min_desc_terminal
                        ELSE CASE WHEN st.type IN ('done', 'cancelled') THEN 1 ELSE 0 END END) = 0
         THEN 1 ELSE 0 END AS in_inbox,
    t.completed_at,
    st.type,
    CASE WHEN st.type = 'done' THEN 1 ELSE 0 END,
    -- Held = own status blocking, blocked = a blocking ancestor, blockers = a held descendant.
    st.blocking,
    CASE WHEN EXISTS (
        SELECT 1 FROM ancestors an
        JOIN live up ON up.id = an.ancestor_id
        JOIN statuses bs ON bs.id = up.status_id
        WHERE an.node_id = t.id AND bs.blocking = 1
    ) THEN 1 ELSE 0 END,
    CASE WHEN EXISTS (
        SELECT 1 FROM subtree sub
        JOIN live dm ON dm.id = sub.member_id
        JOIN statuses ds ON ds.id = dm.status_id
        WHERE sub.root_id = t.id AND sub.member_id != t.id AND ds.blocking = 1
    ) THEN 1 ELSE 0 END
FROM live t
JOIN agg ag        ON ag.root_id = t.id
JOIN statuses st   ON st.id = t.status_id
LEFT JOIN sizes sz ON sz.id = t.size_id
ORDER BY t.position, t.id
`

const taskGoalsSQL = `
SELECT tg.task_id, g.id, g.name, COALESCE(g.color, '')
FROM task_goals tg
JOIN goals g ON g.id = tg.goal_id
JOIN tasks ta ON ta.id = tg.task_id
WHERE ta.archived_at IS NULL
ORDER BY tg.task_id, g.name
`

func (r *Repository) attachGoals(ctx context.Context, records []models.TaskRecord) error {
	rows, err := r.db.QueryContext(ctx, taskGoalsSQL)
	if err != nil {
		return fmt.Errorf("query task goals: %w", err)
	}
	defer rows.Close()

	byTask := make(map[string][]models.Goal)
	for rows.Next() {
		var taskID, goalID, name, color string
		if err := rows.Scan(&taskID, &goalID, &name, &color); err != nil {
			return fmt.Errorf("scan task goal: %w", err)
		}
		byTask[taskID] = append(byTask[taskID], models.Goal{ID: goalID, Name: name, Color: color})
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate task goals: %w", err)
	}
	for i := range records {
		if goalList, ok := byTask[records[i].ID]; ok {
			records[i].Goals = goalList
		}
	}
	return nil
}

const tasksBreadcrumbsSQL = `
WITH RECURSIVE
live AS (
    SELECT t.id, t.parent_id
    FROM tasks t
    WHERE t.archived_at IS NULL
),
chain(node_id, ancestor_id, depth) AS (
    SELECT id, parent_id, 0 FROM live WHERE parent_id IS NOT NULL
    UNION ALL
    SELECT c.node_id, up.parent_id, c.depth + 1
    FROM chain c
    JOIN live up ON up.id = c.ancestor_id
    WHERE up.parent_id IS NOT NULL
)
SELECT c.node_id, p.title
FROM chain c
JOIN tasks p ON p.id = c.ancestor_id
ORDER BY c.node_id, c.depth DESC
`

// insertTaskSQL is shared by CreateTask and DuplicateTask — byte-identical at both call
// sites, so a column change updates both writes at once instead of drifting one.
const insertTaskSQL = `
INSERT INTO tasks (id, parent_id, title, description, status_id, completed_at, priority,
                   size_id, due_date, position, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

// completeStampSQL completes on a crossing into done; completeKeepSQL is the other half:
// an already-done task keeps the instant it earned — the sweep variant guards descendants the same way.
const completeStampSQL = `UPDATE tasks SET status_id = ?, completed_at = ?, updated_at = ? WHERE id = ?`
const completeKeepSQL = `UPDATE tasks SET status_id = ?, updated_at = ? WHERE id = ?`

// completeSweepSQL writes only NON-TERMINAL work: done keeps the instant it earned,
// cancelled never stamps — even if the row reached the sweep's target list.
const completeSweepSQL = `UPDATE tasks SET status_id = ?, completed_at = ?, updated_at = ?
WHERE id = ? AND NOT EXISTS (
    SELECT 1 FROM statuses s WHERE s.id = tasks.status_id AND s.type IN ('done', 'cancelled'))`

// insertTaskGoalSQL tags a task in attachGoalIDs and restoreGoalMembers.
const insertTaskGoalSQL = `INSERT OR IGNORE INTO task_goals (task_id, goal_id) VALUES (?, ?)`

// archiveTaskSQL archives a live task in place — archiveSubtree (the
// cascade) and dissolve (the single node) both run it.
const archiveTaskSQL = `UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL`

// parentPositionSQL reads the placement facts dissolve and createPlacement
// both need: a live task's parent and position key.
const parentPositionSQL = `SELECT parent_id, position FROM tasks WHERE id = ? AND archived_at IS NULL`

// ListTasks returns every live task with computed display values.
// Rows are ordered by position with the ULID tiebreak.
func (r *Repository) ListTasks(ctx context.Context) ([]models.TaskRecord, error) {
	records, err := r.queryDisplay(ctx, tasksDisplaySQL, nil)
	if err != nil {
		return nil, err
	}
	if err := r.attachBreadcrumbs(ctx, records); err != nil {
		return nil, err
	}
	if err := r.attachGoals(ctx, records); err != nil {
		return nil, err
	}
	return records, nil

}

func (r *Repository) queryDisplay(ctx context.Context, sqlText string, args []any) ([]models.TaskRecord, error) {
	rows, err := r.db.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return nil, fmt.Errorf("query tasks: %w", err)
	}
	defer rows.Close()

	records := []models.TaskRecord{}
	for rows.Next() {
		var (
			rec           models.TaskRecord
			description   sql.NullString
			parentID      sql.NullString
			priority      sql.NullInt64
			sizeID        sql.NullString
			sizeName      sql.NullString
			pointsTotal   sql.NullInt64
			doneCount     sql.NullInt64
			totalCount    sql.NullInt64
			spanStart     sql.NullString
			spanEnd       sql.NullString
			dueDate       sql.NullString
			completedAt   sql.NullString
			statusType    string
			blocked       int
			blockers      int
			held          int
			ownDone       int
			ready         int
			isDisplayDone int
			inInbox       int
		)
		if err := rows.Scan(
			&rec.ID, &parentID, &rec.Title, &description, &rec.StatusID,
			&priority, &sizeID, &sizeName, &dueDate, &rec.Position,
			&rec.CreatedAt, &rec.UpdatedAt, &rec.StatusName,
			&pointsTotal, &doneCount, &totalCount, &spanStart, &spanEnd, &ready, &rec.StatusDisplay, &isDisplayDone, &inInbox, &completedAt,
			&statusType, &ownDone, &held, &blocked, &blockers,
		); err != nil {
			return nil, fmt.Errorf("scan task: %w", err)
		}
		rec.ParentID = nullStringPtr(parentID)
		rec.Description = nullStringPtr(description)
		rec.Priority = nullIntPtr(priority)
		rec.SizeID = nullStringPtr(sizeID)
		rec.SizeName = nullStringPtr(sizeName)
		rec.PointsTotal = nullIntPtr(pointsTotal)
		rec.DoneCount = nullIntPtr(doneCount)
		rec.TotalCount = nullIntPtr(totalCount)
		rec.SpanStart = spanDay(spanStart)
		rec.SpanEnd = nullStringPtr(spanEnd)
		rec.DueDate = nullStringPtr(dueDate)
		// The gate sits here, not in the SQL: its blocking subqueries cost ~15% of ListTasks
		// there, and this one field is what every consumer reads.
		rec.Ready = ready == 1 && held == 0 && blocked == 0 && blockers == 0 &&
			statusType != statusTypeDone && statusType != statusTypeCancelled
		rec.IsDisplayDone = isDisplayDone == 1
		rec.InInbox = inInbox == 1
		rec.CompletedAt = nullStringPtr(completedAt)
		rec.StatusType = statusType
		rec.IsOwnDone = ownDone == 1
		rec.Held = held == 1
		rec.Blocked = blocked == 1
		rec.Blockers = blockers == 1
		rec.Breadcrumbs = []string{}
		records = append(records, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate tasks: %w", err)
	}
	return records, nil
}

// spanDay rolls the earliest interval's UTC instant to the viewer's local calendar day —
// only the day is local (instants stay UTC on the wire); an unparseable instant is absent, not guessed.
func spanDay(instant sql.NullString) *string {
	if !instant.Valid {
		return nil
	}
	parsed, err := time.Parse(utilities.TimeFormat, instant.String)
	if err != nil {
		return nil
	}
	day := parsed.In(time.Local).Format("2006-01-02")
	return &day
}

func (r *Repository) attachBreadcrumbs(ctx context.Context, records []models.TaskRecord) error {
	rows, err := r.db.QueryContext(ctx, tasksBreadcrumbsSQL)
	if err != nil {
		return fmt.Errorf("query breadcrumbs: %w", err)
	}
	defer rows.Close()

	byTask := make(map[string][]string)
	for rows.Next() {
		var taskID, title string
		if err := rows.Scan(&taskID, &title); err != nil {
			return fmt.Errorf("scan breadcrumb: %w", err)
		}
		// Rows are depth-DESC ordered: root first.
		byTask[taskID] = append(byTask[taskID], title)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate breadcrumbs: %w", err)
	}
	for i := range records {
		if bc, ok := byTask[records[i].ID]; ok {
			records[i].Breadcrumbs = bc
		}
	}
	return nil
}

// responseOptions carries the write's neighborhood facts: old/new parent of a move, swept
// ids, created ids (each lands in `created` as well as the envelope's task).
type responseOptions struct {
	oldParent *string
	newParent *string
	swept     []string
	created   []string
}

// response builds the uniform envelope: one recursive query per neighborhood root, never
// per record, selected from one full recomputed read; an archived task is the marker case (display values absent).
func (r *Repository) response(ctx context.Context, taskID string, opts responseOptions) (models.MutationResponse, error) {
	roots := []string{taskID}
	if opts.oldParent != nil && *opts.oldParent != "" {
		roots = append(roots, *opts.oldParent)
	}
	if opts.newParent != nil && *opts.newParent != "" {
		roots = append(roots, *opts.newParent)
	}

	affected := make(map[string]bool)
	for _, root := range roots {
		chain, err := r.chainIDs(ctx, root)
		if err != nil {
			return models.MutationResponse{}, err
		}
		for _, id := range chain {
			affected[id] = true
		}
	}
	sweptSet := make(map[string]bool, len(opts.swept))
	for _, id := range opts.swept {
		sweptSet[id] = true
		affected[id] = true
	}
	createdSet := make(map[string]bool, len(opts.created))
	for _, id := range opts.created {
		createdSet[id] = true
	}

	records, err := r.ListTasks(ctx)
	if err != nil {
		return models.MutationResponse{}, err
	}

	resp := models.MutationResponse{Ancestors: []models.TaskRecord{}, Swept: []models.TaskRecord{}}
	for _, rec := range records {
		switch {
		case rec.ID == taskID:
			resp.Task = rec
		case sweptSet[rec.ID]:
			resp.Swept = append(resp.Swept, rec)
		case affected[rec.ID]:
			resp.Ancestors = append(resp.Ancestors, rec)
		}
		// A duplicate's rows land in `created` too — the root included (it
		// is also Task above); no other write sets the id list.
		if createdSet[rec.ID] {
			resp.Created = append(resp.Created, rec)
		}
	}
	if resp.Task.ID == "" {
		// Archived task: out of the live read — the marker case.
		marker, err := r.rawArchivedRecord(ctx, taskID)
		if err != nil {
			return models.MutationResponse{}, err
		}
		resp.Task = marker
	}
	return resp, nil
}

// chainIDs returns a task id plus every ancestor id. Archived rows stay in
// the walk — the restore path operates on archived chains.
func (r *Repository) chainIDs(ctx context.Context, rootID string) ([]string, error) {
	rows, err := r.db.QueryContext(ctx, walkChainCTE+"\nSELECT id FROM chain", rootID)
	if err != nil {
		return nil, fmt.Errorf("query chain: %w", err)
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan chain: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// resolveCreateStatus picks the status on create (explicit choice, else the create-default);
// one query serves both facts — the live check and the done flag that stamps completed_at on insert (born done is completed like any other).
func (r *Repository) resolveCreateStatus(ctx context.Context, req models.CreateTaskRequest) (string, int, error) {
	statusID := req.StatusID
	if statusID == "" {
		id, err := resolveDefaultStatus(ctx, r.db, "")
		if err != nil {
			return "", 0, err
		}
		statusID = id
	}
	targetDone, err := r.requireLiveStatus(ctx, statusID)
	if err != nil {
		return "", 0, err
	}
	return statusID, targetDone, nil
}

// CreateTask inserts a task; a bare root is an untriaged capture by
// construction (the derived Inbox).
func (r *Repository) CreateTask(ctx context.Context, req models.CreateTaskRequest) (models.MutationResponse, error) {
	title := strings.TrimSpace(req.Title)
	if title == "" {
		return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "title is required", Field: "title"}
	}
	if req.ParentID != "" {
		ok, err := r.taskExists(ctx, req.ParentID)
		if err != nil {
			return models.MutationResponse{}, err
		}
		if !ok {
			return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "unknown parent task", Field: fieldParentID}
		}
	}
	if req.Priority != nil && (*req.Priority < 1 || *req.Priority > 4) {
		return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "priority must be 1..4", Field: fieldPriority}
	}
	if err := requireDateString(req.DueDate, "due_date"); err != nil {
		return models.MutationResponse{}, err
	}
	statusID, targetDone, err := r.resolveCreateStatus(ctx, req)
	if err != nil {
		return models.MutationResponse{}, err
	}

	uid := ulid.Make()
	// Placement: an insertion point inherits its sibling's parent and takes the midpoint
	// key in front of it; otherwise create appends at the bottom (move's seam) — no collision with moved keys.
	parentID, positionKey, err := r.createPlacement(ctx, req)
	if err != nil {
		return models.MutationResponse{}, err
	}

	now := r.now()
	var completedAt any
	if targetDone == 1 {
		completedAt = now
	}

	// One tx: the insert and its goal tags are one logical write — a refused
	// tag rolls back the row (no orphans).
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.MutationResponse{}, fmt.Errorf("begin create: %w", err)
	}
	if _, err = tx.ExecContext(ctx, insertTaskSQL,
		uid.String(), sql.NullString{String: parentID, Valid: parentID != ""},
		title, sql.NullString{String: req.Description, Valid: req.Description != ""},
		statusID, completedAt, req.Priority,
		sql.NullString{String: req.SizeID, Valid: req.SizeID != ""},
		sql.NullString{String: req.DueDate, Valid: req.DueDate != ""},
		positionKey, now, now,
	); err != nil {
		_ = tx.Rollback()
		r.logger.Error("insert task failed", "error", err)
		return models.MutationResponse{}, fmt.Errorf("insert task: %w", err)
	}
	if err := r.tagGoals(ctx, tx, uid.String(), req.Goals); err != nil {
		_ = tx.Rollback()
		r.logger.Error("task goal tagging failed", "error", err)
		return models.MutationResponse{}, err
	}
	// The promotion roll-up re-derives the new child's ancestors — a
	// born-open child adopts a parked parent in the same write.
	if err := r.rollUpAbove(ctx, tx, uid.String()); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit create: %w", err)
	}

	r.logger.Info("task created", "id", uid.String(), "title", title)

	return r.response(ctx, uid.String(), responseOptions{})
}

// DuplicateTask copies the task (cascade widens to the live subtree) with new ULIDs in one
// tx: fields verbatim, no journal/log history; the root lands as the next sibling, descendants mirror keys; archived rows never cloned.
func (r *Repository) DuplicateTask(ctx context.Context, taskID string, req models.DuplicateTaskRequest) (models.MutationResponse, error) {
	ok, err := r.taskExists(ctx, taskID)
	if err != nil {
		return models.MutationResponse{}, err
	}
	if !ok {
		return models.MutationResponse{}, models.ErrNotFound
	}

	// Source rows, parents-first (archived rows are never sources).
	sources, err := r.duplicateSources(ctx, taskID, req.Cascade)
	if err != nil {
		return models.MutationResponse{}, err
	}

	// The status rides verbatim; its done flag re-stamps completed_at the born-done way,
	// and the copy re-validates the reference (a live row never points at an archived status — the copy refuses rather trusts).
	doneByStatus, err := r.duplicateDoneFlags(ctx, sources)
	if err != nil {
		return models.MutationResponse{}, err
	}

	rootParent := sources[0].parentID
	var group *string
	if rootParent.Valid {
		group = &rootParent.String
	}
	rootPos, err := r.duplicatePosition(ctx, taskID, sources[0].position, group)
	if err != nil {
		return models.MutationResponse{}, err
	}

	newID := make(map[string]string, len(sources))
	for _, s := range sources {
		newID[s.id] = ulid.Make().String()
	}

	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.MutationResponse{}, fmt.Errorf("begin duplicate: %w", err)
	}
	for i, s := range sources {
		parent := rootParent
		position := rootPos
		if i > 0 {
			parent = sql.NullString{String: newID[s.parentID.String], Valid: true}
			position = s.position
		}
		var completedAt any
		if doneByStatus[s.statusID] == 1 {
			completedAt = now
		}
		if _, err := tx.ExecContext(ctx, insertTaskSQL,
			newID[s.id], parent,
			s.title, s.description, s.statusID, completedAt, s.priority,
			s.sizeID, s.dueDate, position, now, now,
		); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, fmt.Errorf("insert duplicate: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO task_goals (task_id, goal_id) SELECT ?, goal_id FROM task_goals WHERE task_id = ?`,
			newID[s.id], s.id); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, fmt.Errorf("copy task goals: %w", err)
		}
	}
	// The copy lands in its own neighborhood: a copied open root adopts a
	// parked parent, same rule as create.
	if err := r.rollUpAbove(ctx, tx, newID[sources[0].id]); err != nil {
		_ = tx.Rollback()
		return models.MutationResponse{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit duplicate: %w", err)
	}

	newRoot := newID[sources[0].id]
	r.logger.Info("task duplicated", "id", newRoot, "cascade", req.Cascade)
	created := make([]string, 0, len(sources))
	for _, s := range sources {
		created = append(created, newID[s.id])
	}
	return r.response(ctx, newRoot, responseOptions{created: created})
}

// sourceRow is one row to copy: the raw columns duplicate reads (display
// facts are computed on the way out, never copied).
type sourceRow struct {
	id          string
	parentID    sql.NullString
	title       string
	description sql.NullString
	statusID    string
	priority    sql.NullInt64
	sizeID      sql.NullString
	dueDate     sql.NullString
	position    string
}

// duplicateSources collects the rows to copy, parents-first (root, then live descendants by
// depth), so each insert's parent is already mapped.
func (r *Repository) duplicateSources(ctx context.Context, taskID string, cascade bool) ([]sourceRow, error) {
	const rootOnly = `SELECT id, parent_id, title, description, status_id, priority, size_id,
		due_date, position
		FROM tasks WHERE id = ? AND archived_at IS NULL`
	const liveSubtree = `WITH RECURSIVE
sub(id, depth) AS (
    SELECT id, 0 FROM tasks WHERE id = ? AND archived_at IS NULL
    UNION ALL
    SELECT t.id, c.depth + 1 FROM sub c JOIN tasks t ON t.parent_id = c.id AND t.archived_at IS NULL
)
SELECT t.id, t.parent_id, t.title, t.description, t.status_id, t.priority, t.size_id,
       t.due_date, t.position
FROM sub JOIN tasks t ON t.id = sub.id
ORDER BY sub.depth, t.position, t.id`
	query := rootOnly
	if cascade {
		query = liveSubtree
	}
	rows, err := r.db.QueryContext(ctx, query, taskID)
	if err != nil {
		return nil, fmt.Errorf("collect duplicate sources: %w", err)
	}
	defer rows.Close()
	var sources []sourceRow
	for rows.Next() {
		var s sourceRow
		if err := rows.Scan(&s.id, &s.parentID, &s.title, &s.description, &s.statusID,
			&s.priority, &s.sizeID, &s.dueDate, &s.position); err != nil {
			return nil, fmt.Errorf("scan duplicate source: %w", err)
		}
		sources = append(sources, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate duplicate sources: %w", err)
	}
	if len(sources) == 0 {
		return nil, models.ErrNotFound
	}
	return sources, nil
}

// duplicateDoneFlags resolves each distinct source status once: the copy
// stamps completed_at exactly when the status is the done type.
func (r *Repository) duplicateDoneFlags(ctx context.Context, sources []sourceRow) (map[string]int, error) {
	flags := make(map[string]int, len(sources))
	for _, s := range sources {
		if _, seen := flags[s.statusID]; seen {
			continue
		}
		done, err := r.requireLiveStatus(ctx, s.statusID)
		if err != nil {
			return nil, err
		}
		flags[s.statusID] = done
	}
	return flags, nil
}

// duplicatePosition keys the copy as the original's next sibling (midpoint above it,
// appended when last — create's insertion math facing the other way); the gap-exhaustion refusal matches create's.
func (r *Repository) duplicatePosition(ctx context.Context, taskID, origPos string, group *string) (string, error) {
	siblings, err := r.orderedSiblings(ctx, group, "")
	if err != nil {
		return "", err
	}
	for i, id := range siblings {
		if id != taskID {
			continue
		}
		if i+1 < len(siblings) {
			nextPos, err := r.positionOf(ctx, siblings[i+1])
			if err != nil {
				return "", err
			}
			key, err := midpointBetween(origPos, nextPos)
			if err != nil {
				return "", &models.BadRequestError{Code: models.CodeValidation, Message: msgInsertionExhausted, Field: fieldPosition}
			}
			return key, nil
		}
		break
	}
	return bottomPosition(origPos)
}

// createPlacement resolves where a new task goes: before_id inherits that sibling's parent
// (implied, so create and the band's placement rule can never disagree); the returned parent is the effective one (empty = top level).
func (r *Repository) createPlacement(ctx context.Context, req models.CreateTaskRequest) (string, string, error) {
	if req.BeforeID != "" && req.ParentID != "" {
		return "", "", &models.BadRequestError{Code: models.CodeValidation, Message: "before_id and parent_id are mutually exclusive", Field: fieldBeforeID}
	}
	if req.BeforeID == "" {
		key, err := r.appendPosition(ctx, req.ParentID)
		return req.ParentID, key, err
	}

	var parent sql.NullString
	var beforePos string
	err := r.db.QueryRowContext(ctx, parentPositionSQL, req.BeforeID).Scan(&parent, &beforePos)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return "", "", &models.BadRequestError{Code: models.CodeValidation, Message: "unknown before task", Field: fieldBeforeID}
	case err != nil:
		return "", "", fmt.Errorf("load insertion point: %w", err)
	}

	var group *string
	if parent.Valid {
		group = &parent.String
	}
	siblings, err := r.orderedSiblings(ctx, group, "")
	if err != nil {
		return "", "", err
	}
	prev := ""
	for i, id := range siblings {
		if id != req.BeforeID {
			continue
		}
		if i > 0 {
			if prev, err = r.positionOf(ctx, siblings[i-1]); err != nil {
				return "", "", err
			}
		}
		break
	}
	key, err := midpointBetween(prev, beforePos)
	if err != nil {
		// The gap cannot be subdivided inside the key format —
		// refuse rather than write a key the format would reject.
		return "", "", &models.BadRequestError{Code: models.CodeValidation, Message: msgInsertionExhausted, Field: fieldBeforeID}
	}
	parentID := ""
	if parent.Valid {
		parentID = parent.String
	}
	return parentID, key, nil
}

func execEach(ctx context.Context, e dbtx, ids []string, query string, args func(id string) []any) error {
	for _, id := range ids {
		if _, err := e.ExecContext(ctx, query, args(id)...); err != nil {
			return fmt.Errorf("%s: %w", id, err)
		}
	}
	return nil
}

// resolveGoalIDs maps goal names to live goal ids (conservative recognition:
// unknown names are refused before any tag write).
func (r *Repository) resolveGoalIDs(ctx context.Context, e dbtx, names []string) ([]string, error) {
	ids := make([]string, 0, len(names))
	for _, name := range names {
		goalID, err := r.goalIDByName(ctx, e, name)
		if err != nil {
			return nil, err
		}
		ids = append(ids, goalID)
	}
	return ids, nil
}

func attachGoalIDs(ctx context.Context, e dbtx, taskID string, ids []string) error {
	for _, goalID := range ids {
		if _, err := e.ExecContext(ctx, insertTaskGoalSQL, taskID, goalID); err != nil {
			return fmt.Errorf("tag task with goal %s: %w", goalID, err)
		}
	}
	return nil
}

// tagGoals attaches existing goals by name through the caller's executor; sigils never
// auto-create — an unknown name is a validation error (the frontend only recognizes existing goals).
func (r *Repository) tagGoals(ctx context.Context, e dbtx, taskID string, goalNames []string) error {
	ids, err := r.resolveGoalIDs(ctx, e, goalNames)
	if err != nil {
		return err
	}
	return attachGoalIDs(ctx, e, taskID, ids)
}

// goalIDByName resolves an existing goal or refuses (no auto-create).
func (r *Repository) goalIDByName(ctx context.Context, e dbtx, name string) (string, error) {
	var goalID string
	err := e.QueryRowContext(ctx, "SELECT id FROM goals WHERE name = ? AND archived_at IS NULL LIMIT 1", name).Scan(&goalID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: "no such goal: " + name, Field: "goals"}
	case err != nil:
		return "", fmt.Errorf("find goal %s: %w", name, err)
	}
	return goalID, nil
}

// UpdateTask applies a partial update: the archive flag rides alone (archive/restore are
// their own calls) and a body must carry at least one recognized field; both refusals leave the row untouched.
//
//nolint:gocognit // the PATCH-field cascade: one flat if-per-field block is the test-pinned shape — splitting it would scatter the write contract.
func (r *Repository) UpdateTask(ctx context.Context, taskID string, req models.UpdateTaskRequest) (models.MutationResponse, error) {
	if req.Dissolve != nil && *req.Dissolve && (req.Archive == nil || !*req.Archive) {
		return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "dissolve requires archived: true", Field: fieldDissolve}
	}
	// Presence reads the struct's shape (hasPresentFields). Archive and dissolve ride
	// together under their own rules above, so neither counts as a second field here.
	if req.Archive != nil {
		if hasPresentFields(req, "archived", "dissolve") {
			return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "archive cannot be combined with other fields", Field: "archived"}
		}
	} else if !hasPresentFields(req, "archived", "dissolve") {
		return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: msgEmptyPatch, Field: ""}
	}

	// The archive/restore branch runs first: restore must accept an archived
	// root, so the live-only existence check below does not apply to it.
	if req.Archive != nil { //nolint:nestif // the archive branch is the first move of the PATCH contract — hoisting it would split the write path for a metric
		exists, err := r.taskExistsIncludingArchived(ctx, taskID)
		if err != nil {
			return models.MutationResponse{}, err
		}
		if !exists {
			return models.MutationResponse{}, models.ErrNotFound
		}
		if *req.Archive {
			if req.Dissolve != nil && *req.Dissolve {
				if err := r.dissolve(ctx, taskID); err != nil {
					return models.MutationResponse{}, err
				}
			} else if err := r.archiveSubtree(ctx, taskID); err != nil {
				return models.MutationResponse{}, err
			}
		} else {
			if err := r.restoreSubtree(ctx, taskID); err != nil {
				return models.MutationResponse{}, err
			}
		}
		return r.response(ctx, taskID, responseOptions{})
	}

	// The live row's own status serves two jobs: the existence check, and the completed_at
	// crossing rule below (an unchanged status must not move a completion time the snapshot holds).
	currentDone, exists, err := r.currentTaskDone(ctx, taskID)
	if err != nil {
		return models.MutationResponse{}, err
	}
	if !exists {
		return models.MutationResponse{}, models.ErrNotFound
	}

	sets := []string{"updated_at = ?"}
	args := []any{r.now()}

	if req.Title != nil {
		title := strings.TrimSpace(*req.Title)
		if title == "" {
			return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "title cannot be empty", Field: "title"}
		}
		sets = append(sets, "title = ?")
		args = append(args, title)
	}
	if req.Description != nil {
		sets = append(sets, "description = ?")
		args = append(args, *req.Description)
	}
	targetDone := 0
	if req.StatusID != nil {
		// One query serves both facts: the live own-able-type check and the
		// done flag the crossing rule below reads.
		targetDone, err = r.requireLiveStatus(ctx, *req.StatusID)
		if err != nil {
			return models.MutationResponse{}, err
		}
		sets = append(sets, "status_id = ?")
		args = append(args, *req.StatusID)
	}

	// completed_at follows the crossing into or out of done — written only when this PATCH
	// moves the task between them (done→done keeps the original); an explicit value overrides and is refused unless the result is done.
	if req.StatusID != nil || req.CompletedAt != nil {
		resultDone := currentDone
		if req.StatusID != nil {
			resultDone = targetDone == 1
		}
		value, write, err := r.completedAtValue(req.CompletedAt, currentDone, resultDone)
		if err != nil {
			return models.MutationResponse{}, err
		}
		if write {
			sets = append(sets, "completed_at = ?")
			args = append(args, value)
		}
	}
	if req.ClearPriority != nil && req.Priority != nil {
		return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "send priority or clear_priority, not both", Field: fieldPriority}
	}
	if req.ClearPriority != nil && *req.ClearPriority {
		sets = append(sets, "priority = ?")
		args = append(args, nil)
	}
	if req.Priority != nil {
		if *req.Priority < 1 || *req.Priority > 4 {
			return models.MutationResponse{}, &models.BadRequestError{Code: models.CodeValidation, Message: "priority must be 1..4", Field: fieldPriority}
		}
		sets = append(sets, "priority = ?")
		args = append(args, *req.Priority)
	}
	if req.SizeID != nil {
		// "" clears the size (NULL — the FK would reject an empty id).
		sets = append(sets, "size_id = ?")
		args = append(args, nullIfEmpty(*req.SizeID))
	}
	if req.DueDate != nil {
		if err := requireDateString(*req.DueDate, "due_date"); err != nil {
			return models.MutationResponse{}, err
		}
		sets = append(sets, "due_date = ?")
		args = append(args, nullIfEmpty(*req.DueDate))
	}

	args = append(args, taskID)
	query := fmt.Sprintf("UPDATE tasks SET %s WHERE id = ?", strings.Join(sets, ", "))
	// One tx: the row update and the wholesale goal replace are one logical write — a
	// refused name anywhere rolls back everything, then the envelope reads post-commit state.
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return models.MutationResponse{}, fmt.Errorf("begin update: %w", err)
	}
	result, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		_ = tx.Rollback()
		r.logger.Error("update task failed", "id", taskID, "error", err)
		return models.MutationResponse{}, fmt.Errorf("update task: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		_ = tx.Rollback()
		return models.MutationResponse{}, models.ErrNotFound
	}
	// Goals are a full replacement by name (nil = unchanged): unknown names
	// are refused (sigils never auto-create) and deselected goals untag.
	if req.Goals != nil {
		if err := r.replaceGoals(ctx, tx, taskID, *req.Goals); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, err
		}
	}
	// A status write hands its ancestors to the roll-up — the promotion
	// built-in owns the backlog <-> open edge above the task.
	if req.StatusID != nil {
		if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
			_ = tx.Rollback()
			return models.MutationResponse{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return models.MutationResponse{}, fmt.Errorf("commit update: %w", err)
	}
	return r.response(ctx, taskID, responseOptions{})
}

// requireDateString enforces YYYY-MM-DD on the date-keyed field the ladder orders by;
// "" means absent and passes (create NULLs it, update clears to NULL).
func requireDateString(value, field string) error {
	if value == "" {
		return nil
	}
	if _, err := time.Parse("2006-01-02", value); err != nil {
		return &models.BadRequestError{Code: models.CodeValidation, Message: field + " must be YYYY-MM-DD", Field: field}
	}
	return nil
}

// currentTaskDone reads whether the live task's own status is the done type; false (no row)
// is the not-found answer the PATCH's existence check needs — one query serves both jobs.
func (r *Repository) currentTaskDone(ctx context.Context, taskID string) (bool, bool, error) {
	var done int
	err := r.db.QueryRowContext(ctx, `
SELECT CASE WHEN s.type = 'done' THEN 1 ELSE 0 END
FROM tasks t JOIN statuses s ON s.id = t.status_id
WHERE t.id = ? AND t.archived_at IS NULL`, taskID).Scan(&done)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return false, false, nil
	case err != nil:
		return false, false, fmt.Errorf("check task: %w", err)
	}
	return done == 1, true, nil
}

// completedAtValue resolves the column for one PATCH: an explicit value wins (validated,
// refused where the result is not done, "" clears); otherwise stamp in, clear out, write nothing while unchanged.
func (r *Repository) completedAtValue(explicit *string, currentDone, resultDone bool) (value any, write bool, err error) {
	if explicit != nil {
		v, err := completionInstant(*explicit, fieldCompletedAt)
		if err != nil {
			return nil, false, err
		}
		if v != "" && !resultDone {
			return nil, false, &models.BadRequestError{Code: models.CodeValidation, Message: "completed_at requires a done status", Field: fieldCompletedAt}
		}
		return nullIfEmpty(v), true, nil
	}
	if resultDone == currentDone {
		return nil, false, nil
	}
	if resultDone {
		return r.now(), true, nil
	}
	return nil, true, nil
}

// completionInstant validates an explicit completed_at against the schema's canonical
// instant; "" is the clear signal the wire uses everywhere else (size_id, the dates) — anything else is refused, not written.
func completionInstant(value, field string) (string, error) {
	if value == "" {
		return "", nil
	}
	if _, err := time.Parse(utilities.TimeFormat, value); err != nil {
		return "", &models.BadRequestError{Code: models.CodeValidation, Message: field + " must be an ISO-8601 UTC instant", Field: field}
	}
	return value, nil
}

// replaceGoals re-tags a task wholesale through the caller's executor: validate every name
// first (a refused replacement leaves the existing tags intact — the whole PATCH rolls back), then clear and attach.
func (r *Repository) replaceGoals(ctx context.Context, e dbtx, taskID string, names []string) error {
	ids, err := r.resolveGoalIDs(ctx, e, names)
	if err != nil {
		return err
	}
	if _, err := e.ExecContext(ctx, "DELETE FROM task_goals WHERE task_id = ?", taskID); err != nil {
		return fmt.Errorf("clear task goals: %w", err)
	}
	return attachGoalIDs(ctx, e, taskID, ids)
}

// requireLiveStatus validates a task status reference — the FK only proves existence, not
// liveness; returns 1 when the target is the done type (the completed_at stamp reads it).
func (r *Repository) requireLiveStatus(ctx context.Context, statusID string) (int, error) {
	var found string
	err := r.db.QueryRowContext(ctx, "SELECT type FROM statuses WHERE id = ? AND archived_at IS NULL", statusID).Scan(&found)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return 0, &models.BadRequestError{Code: models.CodeValidation, Message: "unknown status", Field: "status_id"}
	case err != nil:
		return 0, fmt.Errorf("check status: %w", err)
	}
	if found == statusTypeDone {
		return 1, nil
	}
	return 0, nil
}

// restoreSubtree clears the archive timestamp on the task and its same-operation group
// (archived_at equality is the marker — earlier-archived rows stay archived); a task under an archived parent is refused: the client tree-builder cannot place it.
func (r *Repository) restoreSubtree(ctx context.Context, taskID string) error {
	var parentID, rootArchived, parentArchived sql.NullString
	err := r.db.QueryRowContext(ctx,
		`SELECT t.parent_id, t.archived_at, p.archived_at
		 FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id
		 WHERE t.id = ?`, taskID).
		Scan(&parentID, &rootArchived, &parentArchived)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return models.ErrNotFound
	case err != nil:
		return fmt.Errorf("check restore parent: %w", err)
	case parentID.Valid && parentArchived.Valid:
		return &models.BadRequestError{Code: models.CodeValidation,
			Message: "cannot restore under an archived parent — restore the parent instead", Field: "archived"}
	}

	ids, err := r.subtree(ctx, taskID)
	if err != nil {
		return err
	}
	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin restore: %w", err)
	}
	if err := execEach(ctx, tx, ids, `UPDATE tasks SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at = ?`, func(id string) []any {
		return []any{now, id, rootArchived}
	}); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("restore %w", err)
	}
	// The restored subtree re-enters its parent's children — re-derive.
	if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit restore: %w", err)
	}
	return nil
}

// subtree collects the task id and every descendant id (live or archived).
func (r *Repository) subtree(ctx context.Context, taskID string) ([]string, error) {
	rows, err := r.db.QueryContext(ctx, `
WITH RECURSIVE
sub(id) AS (
    SELECT id FROM tasks WHERE id = ?
    UNION ALL
    SELECT t.id FROM sub c JOIN tasks t ON t.parent_id = c.id
)
SELECT id FROM sub`, taskID)
	if err != nil {
		return nil, fmt.Errorf("collect subtree: %w", err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan subtree: %w", err)
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// archiveSubtree soft-archives the task and every live descendant in one tx — nothing is
// hard-removed, a mid-loop failure rolls back; already-archived rows keep their timestamp (a cascade never re-stamps them).
func (r *Repository) archiveSubtree(ctx context.Context, taskID string) error {
	ids, err := r.subtree(ctx, taskID)
	if err != nil {
		return err
	}
	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin archive: %w", err)
	}
	if err := execEach(ctx, tx, ids, archiveTaskSQL, func(id string) []any {
		return []any{now, now, id}
	}); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("archive %w", err)
	}
	// The archived subtree leaves its parent's children — re-derive.
	if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit archive: %w", err)
	}
	return nil
}

// dissolve archives the node while its LIVE children lift to the grandparent, spliced into
// the node's place with order preserved; archived descendants stay under the node; one tx — lifts and archive land together or not at all.
func (r *Repository) dissolve(ctx context.Context, taskID string) error {
	var parentID sql.NullString
	var nodePos string
	err := r.db.QueryRowContext(ctx, parentPositionSQL, taskID).Scan(&parentID, &nodePos)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		// The menu only ever offers live rows; an archived node is not in
		// the live tree to dissolve.
		return models.ErrNotFound
	case err != nil:
		return fmt.Errorf("load dissolve node: %w", err)
	}

	var group *string
	if parentID.Valid {
		group = &parentID.String
	}
	prev, err := r.prevSiblingPosition(ctx, group, taskID)
	if err != nil {
		return err
	}
	children, err := r.liftableChildren(ctx, taskID)
	if err != nil {
		return err
	}

	now := r.now()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin dissolve: %w", err)
	}
	// Each child takes the next key in the gap (prev, node): strictly
	// increasing, strictly below the node's vacated key, order preserved.
	cursor := prev
	for _, childID := range children {
		key, err := midpointBetween(cursor, nodePos)
		if err != nil {
			_ = tx.Rollback()
			// The gap cannot be subdivided inside the key format —
			// refuse the whole dissolve rather than lift half the children.
			return &models.BadRequestError{Code: models.CodeValidation, Message: msgInsertionExhausted, Field: fieldPosition}
		}
		cursor = key
		if _, err := tx.ExecContext(ctx,
			`UPDATE tasks SET parent_id = ?, position = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL`,
			parentID, key, now, childID); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("lift child: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		archiveTaskSQL, now, now, taskID); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("archive dissolved node: %w", err)
	}
	// The lifted children join the parent's set — re-derive it.
	if err := r.rollUpAbove(ctx, tx, taskID); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit dissolve: %w", err)
	}
	return nil
}

// prevSiblingPosition is a gap's floor: the sibling directly above refID ("" when refID
// leads the group — the midpoint seam reads "" as the floor).
func (r *Repository) prevSiblingPosition(ctx context.Context, group *string, refID string) (string, error) {
	siblings, err := r.orderedSiblings(ctx, group, "")
	if err != nil {
		return "", err
	}
	for i, id := range siblings {
		if id != refID {
			continue
		}
		if i > 0 {
			return r.positionOf(ctx, siblings[i-1])
		}
		return "", nil
	}
	return "", nil
}

// liftableChildren lists the node's direct live children in tree order —
// the rows a dissolve lifts (archived descendants never move).
func (r *Repository) liftableChildren(ctx context.Context, taskID string) ([]string, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT id FROM tasks WHERE parent_id = ? AND archived_at IS NULL ORDER BY position, id`,
		taskID)
	if err != nil {
		return nil, fmt.Errorf("collect dissolve children: %w", err)
	}
	defer rows.Close()
	var children []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan dissolve child: %w", err)
		}
		children = append(children, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate dissolve children: %w", err)
	}
	return children, nil
}

// rawArchivedRecord reads the plain row as the envelope's marker case: id/title/archived/
// updated_at, display values absent (not in the live CTE); updated_at round-trips the client's undo write-back.
func (r *Repository) rawArchivedRecord(ctx context.Context, taskID string) (models.TaskRecord, error) {
	var (
		rec       models.TaskRecord
		title     string
		archived  sql.NullString
		updatedAt string
	)
	err := r.db.QueryRowContext(ctx, "SELECT title, archived_at, updated_at FROM tasks WHERE id = ?", taskID).
		Scan(&title, &archived, &updatedAt)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return models.TaskRecord{}, models.ErrNotFound
	case err != nil:
		return models.TaskRecord{}, fmt.Errorf("read archived record: %w", err)
	}
	rec.ID = taskID
	rec.Title = title
	rec.Archived = archived.Valid
	rec.UpdatedAt = updatedAt
	rec.Breadcrumbs = []string{}
	return rec, nil
}

// taskExistsIncludingArchived checks existence without the live filter — the
// restore path operates on archived subtrees.
func (r *Repository) taskExistsIncludingArchived(ctx context.Context, taskID string) (bool, error) {
	var one int
	err := r.db.QueryRowContext(ctx, "SELECT 1 FROM tasks WHERE id = ?", taskID).Scan(&one)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("check task: %w", err)
	}
	return true, nil
}

// taskExists reports whether the live task exists (the archive-inclusive
// variant above covers the restore path).
func (r *Repository) taskExists(ctx context.Context, taskID string) (bool, error) {
	var one int
	err := r.db.QueryRowContext(ctx, "SELECT 1 FROM tasks WHERE id = ? AND archived_at IS NULL", taskID).Scan(&one)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("check task: %w", err)
	}
	return true, nil
}
