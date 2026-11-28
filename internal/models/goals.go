package models

// Goal is a tag-like goal reference (goals are tags, not containers). Notes
// holds the manual review text from the goal page.
type Goal struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
	Notes string `json:"notes,omitempty"`
}

// CreateGoalRequest is the create-goal payload. The name is the goal's
// identity for capture (#tag recognition is exact-name), so live names are
// unique — the service re-validates.
type CreateGoalRequest struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

// UpdateGoalRequest carries only the fields present in the update — absent
// pointer fields mean unchanged.
type UpdateGoalRequest struct {
	Name  *string `json:"name"`
	Color *string `json:"color"`
	Notes *string `json:"notes"`
}
