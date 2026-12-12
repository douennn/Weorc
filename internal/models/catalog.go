package models

// Status is one row of statuses: `type` is the lifecycle axis (rules read type,
// never names or ranks); `blocking` is settable only on an open or backlog status.
type Status struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Rank        int    `json:"rank"`
	Type        string `json:"type"`
	Blocking    bool   `json:"blocking"`
	Description string `json:"description"`
	Color       string `json:"color"`
}

// Size is one row of sizes: the t-shirt label and its unitless point value (Fibonacci);
// the number is arithmetic only — the UI shows letters, sums bucket to letters.
type Size struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Points int    `json:"points"`
}

// CreateStatusRequest: the form never offers blocking on a terminal status (the
// service re-validates anyway); description/color ride verbatim ("" = absent).
type CreateStatusRequest struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Blocking    bool   `json:"blocking"`
	Description string `json:"description"`
	Color       string `json:"color"`
}

// UpdateStatusRequest carries only the fields present in the update — absent
// pointer fields mean unchanged; "" on description/color clears to NULL.
type UpdateStatusRequest struct {
	Name        *string `json:"name"`
	Type        *string `json:"type"`
	Blocking    *bool   `json:"blocking"`
	Description *string `json:"description"`
	Color       *string `json:"color"`
}
