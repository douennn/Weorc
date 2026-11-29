package models

// TaskRecord is a flat task row plus its service-computed display values.
type TaskRecord struct {
	ID            string  `json:"id"`
	ParentID      *string `json:"parent_id,omitempty"`
	Title         string  `json:"title"`
	Description   *string `json:"description,omitempty"`
	StatusID      string  `json:"status_id"`
	StatusName    string  `json:"status_name"`
	StatusDisplay string  `json:"status_display"`
	// StatusType and IsOwnDone are the own-status facts (type is the
	// lifecycle axis — open|done|cancelled): the ladder and any reader
	// consume them off the record — never a second statuses query.
	StatusType  string  `json:"status_type"`
	IsOwnDone   bool    `json:"is_own_done"`
	Priority    *int    `json:"priority,omitempty"`
	SizeID      *string `json:"size_id,omitempty"`
	SizeName    *string `json:"size_name,omitempty"`
	PointsTotal *int    `json:"points_total,omitempty"`
	// Progress by count (done/total descendants; both NULL on leaves) and
	// the descendant date span — computed on read like every roll-up, never
	// written back. Display-only: the ladder and filters read a task's own
	// dates and status, never these.
	DoneCount     *int    `json:"done_count,omitempty"`
	TotalCount    *int    `json:"total_count,omitempty"`
	SpanStart     *string `json:"span_start,omitempty"`
	SpanEnd       *string `json:"span_end,omitempty"`
	DueDate       *string `json:"due_date,omitempty"`
	Position      string  `json:"position"`
	CreatedAt     string  `json:"created_at"`
	UpdatedAt     string  `json:"updated_at"`
	Archived      bool    `json:"archived,omitempty"`
	Ready         bool    `json:"ready_to_complete"`
	IsDisplayDone bool    `json:"is_display_done"`
	// Held (own status blocking), Blocked (a blocking-status ancestor) and
	// Blockers (a held descendant exists) are the derived hold facts —
	// display-only labels at any depth; Held alone drives the ladder's own-
	// hold exclusion. Computed on read like every roll-up, never written back.
	Held    bool `json:"held"`
	Blocked bool `json:"blocked"`

	Blockers bool `json:"blockers"`
	// InInbox is the derived triage fact (data model doc §4): an untriaged
	// capture is a live, unfinished top-level task with nothing set — every
	// property (dates, priority, size, goals, children) is a triage act.
	InInbox     bool     `json:"in_inbox"`
	CompletedAt *string  `json:"completed_at,omitempty"`
	Goals       []Goal   `json:"goals,omitempty"`
	Breadcrumbs []string `json:"breadcrumbs"`
}

// MutationResponse is the uniform envelope every write returns: the task
// plus the recomputed records of every neighborhood the write touched.
// `swept` is always present (empty when nothing was swept — never null on
// the wire). `created` carries every row a duplicate created (the root
// included — it is also `task`) so the client's landing holds the whole
// copy; it is absent on every other write. The client refetches the
// affected slices after each write; the envelope is the contract the
// bindings marshal, pinned by TestResultJSONShape.
type MutationResponse struct {
	Task      TaskRecord   `json:"task"`
	Ancestors []TaskRecord `json:"ancestors"`
	Swept     []TaskRecord `json:"swept"`
	Created   []TaskRecord `json:"created,omitempty"`
}

// CreateTaskRequest is the create-task payload the bindings pass to the
// service. The service re-validates everything (client on-blur validation
// is UX, not trust). Sigils never
// auto-create: a #goal capture tags the task only when the goal already
// exists (conservative recognition).
type CreateTaskRequest struct {
	Title       string   `json:"title"`
	Description string   `json:"description"`
	ParentID    string   `json:"parent_id"`
	BeforeID    string   `json:"before_id"` // insert before this sibling: parent implied by it, exclusive with parent_id
	StatusID    string   `json:"status_id"`
	Priority    *int     `json:"priority"`
	SizeID      string   `json:"size_id"`
	DueDate     string   `json:"due_date"`
	Goals       []string `json:"goals"`
}

// UpdateTaskRequest carries only the fields present in the update — absent
// pointer fields mean unchanged.
type UpdateTaskRequest struct {
	Title       *string `json:"title"`
	Description *string `json:"description"`
	StatusID    *string `json:"status_id"`
	// CompletedAt carries an explicit completion instant: absent = the
	// transition rule (stamped when a status write crosses into done, cleared
	// when it crosses out, untouched otherwise), "" = clear, a value must be
	// the canonical instant and is legal only while the resulting status is
	// done. The undo replay sends the snapshot's time with it.
	CompletedAt *string `json:"completed_at"`
	Priority    *int    `json:"priority"`
	// ClearPriority clears the priority (priority is int-valued on the wire,
	// so clearing needs its own signal: JSON null decodes to nil, identical
	// to an absent field, and nil means "unchanged"). Mutually exclusive
	// with Priority — sending both is a validation error.
	ClearPriority *bool   `json:"clear_priority"`
	SizeID        *string `json:"size_id"`
	DueDate       *string `json:"due_date"`
	Archive       *bool   `json:"archived"`
	// Dissolve narrows an archive to the node itself: its live children
	// lift to the grandparent before the archive lands. Only legal beside
	// archived: true — the single/cascade menu split on the wire.
	Dissolve *bool     `json:"dissolve,omitempty"`
	Goals    *[]string `json:"goals"`
}

// DuplicateTaskRequest is the duplicate-task payload: the cascade flag
// widens the copy from the row to its live subtree.
type DuplicateTaskRequest struct {
	Cascade bool `json:"cascade"`
}

// MoveRequest carries the move target: a parent (nil = top level) and either
// an explicit position (undo/redo restores) or bare parent_id = bottom of
// the target parent (every UI path).
type MoveRequest struct {
	ParentID *string `json:"parent_id"`
	Position string  `json:"position"`
}

// CompleteRequest drives the sweep semantics: sweep=true completes the whole
// subtree (the sweep prompt's "Sweep children & complete");
// sweep=false refuses when the subtree holds open work. StatusID names the
// done status to complete ONTO — the cell or column the user aimed at — and
// "" takes the create-default done status (what every caller sent before the
// field existed).
type CompleteRequest struct {
	Sweep    bool   `json:"sweep"`
	StatusID string `json:"status_id"`
}
