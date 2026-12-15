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
	// StatusType and IsOwnDone are the own-status facts (type is the lifecycle
	// axis): the ladder and any reader consume them off the record, no second query.
	StatusType  string  `json:"status_type"`
	IsOwnDone   bool    `json:"is_own_done"`
	Priority    *int    `json:"priority,omitempty"`
	SizeID      *string `json:"size_id,omitempty"`
	SizeName    *string `json:"size_name,omitempty"`
	PointsTotal *int    `json:"points_total,omitempty"`
	// Progress by count and the descendant date span: computed on read like every
	// roll-up, never written back; display-only (ladder/filters read own dates).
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
	// Held (own blocking status), Blocked (blocking ancestor), Blockers (held
	// descendant): display-only at any depth; Held and Blocked drive the ladder's exclusion.
	Held    bool `json:"held"`
	Blocked bool `json:"blocked"`

	Blockers bool `json:"blockers"`
	// InInbox: an untriaged capture is a live, unfinished top-level task with
	// nothing set — every property (dates, priority, size, goals) is a triage act.
	InInbox     bool     `json:"in_inbox"`
	CompletedAt *string  `json:"completed_at,omitempty"`
	Goals       []Goal   `json:"goals,omitempty"`
	Breadcrumbs []string `json:"breadcrumbs"`
}

// MutationResponse is the write envelope: `swept` always present (never null),
// `created` only on duplicates (absent otherwise); client refetches the slices.
type MutationResponse struct {
	Task      TaskRecord   `json:"task"`
	Ancestors []TaskRecord `json:"ancestors"`
	Swept     []TaskRecord `json:"swept"`
	Created   []TaskRecord `json:"created,omitempty"`
}

// CreateTaskRequest is the create payload; the service re-validates everything
// (client validation is UX, not trust); sigils never auto-create — #goal tags only existing.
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
	// CompletedAt: absent = transition rule (stamped into done, cleared out),
	// "" = clear, a value legal only while the resulting status is done.
	CompletedAt *string `json:"completed_at"`
	Priority    *int    `json:"priority"`
	// ClearPriority: JSON null decodes to nil (identical to absent), so clearing
	// needs its own signal; mutually exclusive with Priority.
	ClearPriority *bool   `json:"clear_priority"`
	SizeID        *string `json:"size_id"`
	DueDate       *string `json:"due_date"`
	Archive       *bool   `json:"archived"`
	// Dissolve narrows an archive to the node itself: live children lift to the
	// grandparent first; only legal beside archived: true (the menu split).
	Dissolve *bool     `json:"dissolve,omitempty"`
	Goals    *[]string `json:"goals"`
}

// DuplicateTaskRequest is the duplicate-task payload: the cascade flag
// widens the copy from the row to its live subtree.
type DuplicateTaskRequest struct {
	Cascade bool `json:"cascade"`
}

// MoveRequest: a parent (nil = top level) plus either an explicit position
// (undo/redo restores) or bare parent_id = bottom of the target parent.
type MoveRequest struct {
	ParentID *string `json:"parent_id"`
	Position string  `json:"position"`
}

// CompleteRequest: sweep=true completes the whole subtree, sweep=false refuses
// open work; StatusID names the done status, "" takes the create-default.
type CompleteRequest struct {
	Sweep    bool   `json:"sweep"`
	StatusID string `json:"status_id"`
}
