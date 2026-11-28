package models

import "errors"

// ErrNotFound marks a missing task.
var ErrNotFound = errors.New("task not found")

// ErrGoalNotFound marks a missing (or already archived) goal.
var ErrGoalNotFound = errors.New("goal not found")

// ErrStatusNotFound marks a missing (or already archived) status.
var ErrStatusNotFound = errors.New("status not found")

// Error-code vocabulary shared by every BadRequestError. Owned here beside the
// error type so a code is one definition, not a scattered string literal.
const (
	// CodeNotFound marks a missing resource.
	CodeNotFound = "not_found"
	// CodeValidation marks a field-level validation failure.
	CodeValidation = "validation"
)

// BadRequestError marks validation failures.
type BadRequestError struct {
	Code    string
	Message string
	Field   string
}

func (e *BadRequestError) Error() string { return e.Code + ": " + e.Message }

// IsBadRequest returns the typed validation error, if any.
func IsBadRequest(err error) (*BadRequestError, bool) {
	var bad *BadRequestError
	return bad, errors.As(err, &bad)
}

// ConflictError marks integrity conflicts (409): the sweep-or-cancel decision is
// the canonical case.
type ConflictError struct {
	Code    string
	Message string
}

func (e *ConflictError) Error() string { return e.Code + ": " + e.Message }

// NewConflict builds a typed conflict error.
func NewConflict(code, message string) *ConflictError {
	return &ConflictError{Code: code, Message: message}
}

// IsConflict returns the typed conflict error, if any.
func IsConflict(err error) (*ConflictError, bool) {
	var conflict *ConflictError
	return conflict, errors.As(err, &conflict)
}
