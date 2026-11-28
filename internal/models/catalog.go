package models

// Status is one row of statuses. `type` is the lifecycle axis
// (open|done|cancelled) — rules read type, never names or ranks.
// `blocking` is the per-status hold flag, settable only on an open status
// (the service refuses it elsewhere): a task on a blocking status is
// held, and the derived Blocked/Blockers labels read the flag. Every
// status is own-able (a task status and a kanban column) — there is no
// override mechanism.
type Status struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Rank     int    `json:"rank"`
	Type     string `json:"type"`
	Blocking bool   `json:"blocking"`
}

// Size is one row of sizes: the t-shirt label and its unitless point
// value (Fibonacci-style: S=2 M=3 L=5 XL=8). The number is arithmetic
// only — the UI shows letters; sums bucket back to the nearest letter.
type Size struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Points int    `json:"points"`
}

// CreateStatusRequest is the create-status payload. The form never
// offers blocking on a done status; the service re-validates anyway.
type CreateStatusRequest struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Blocking bool   `json:"blocking"`
}

// UpdateStatusRequest carries only the fields present in the update — absent
// pointer fields mean unchanged.
type UpdateStatusRequest struct {
	Name     *string `json:"name"`
	Type     *string `json:"type"`
	Blocking *bool   `json:"blocking"`
}
