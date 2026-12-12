package models

import "errors"

var ErrNotFound = errors.New("task not found")

// ErrGoalNotFound marks a missing (or already archived) goal.
var ErrGoalNotFound = errors.New("goal not found")

// ErrStatusNotFound marks a missing (or already archived) status.
var ErrStatusNotFound = errors.New("status not found")

// Error-code vocabulary shared by every BadRequestError. Owned here beside the
// error type so a code is one definition, not a scattered string literal.
const (
	CodeNotFound   = "not_found"
	CodeValidation = "validation"
)

type BadRequestError struct {
	Code    string
	Message string
	Field   string
}

func (e *BadRequestError) Error() string { return e.Code + ": " + e.Message }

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

func NewConflict(code, message string) *ConflictError {
	return &ConflictError{Code: code, Message: message}
}

func IsConflict(err error) (*ConflictError, bool) {
	var conflict *ConflictError
	return conflict, errors.As(err, &conflict)
}
