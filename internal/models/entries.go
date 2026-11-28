package models

// WorkNote is one journal entry: the body plus its creation and last-edit
// times (equal until an edit).
type WorkNote struct {
	ID        string `json:"id"`
	TaskID    string `json:"task_id"`
	Body      string `json:"body"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

// WorkLogEntry is one logged interval: absolute UTC instants on the wire.
// Duration derives from the pair; it is never stored.
type WorkLogEntry struct {
	ID        string `json:"id"`
	TaskID    string `json:"task_id"`
	StartAt   string `json:"start_at"`
	EndAt     string `json:"end_at"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}
