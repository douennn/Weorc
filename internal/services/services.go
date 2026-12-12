// Package services holds the app's bound services: each method owns its repository call;
// error classification lives in AsRefusal and the write helpers — expected → refusal, infrastructure → error.
package services

import (
	"errors"
	"log/slog"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/repository"
)

// Set is the app's service set, constructed once in main and wrapped as
// the Wails services the frontend calls through the generated bindings.
type Set struct {
	Tasks   *TaskService
	Catalog *CatalogService
	Goals   *GoalService
	System  SystemService
}

func New(repo *repository.Repository, logger *slog.Logger) *Set {
	return &Set{
		Tasks:   &TaskService{repo: repo, logger: logger},
		Catalog: &CatalogService{repo: repo, logger: logger},
		Goals:   &GoalService{repo: repo, logger: logger},
		System:  SystemService{repo: repo},
	}
}

// Refusal is an expected API outcome carried as a value so bindings clients branch instead
// of catching a rejection; Go errors stay reserved for infrastructure, which reject the bindings promise.
type Refusal struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Field   string `json:"field,omitempty"`
}

// AsRefusal classifies a repository error onto the refusal its API outcome carries;
// ok=false means infrastructure — the caller logs it and returns it as an error.
func AsRefusal(err error, notFoundMsg string) (*Refusal, bool) {
	if errors.Is(err, models.ErrNotFound) || errors.Is(err, models.ErrGoalNotFound) || errors.Is(err, models.ErrStatusNotFound) {
		return &Refusal{Code: models.CodeNotFound, Message: notFoundMsg}, true
	}
	if conflict, ok := models.IsConflict(err); ok {
		return &Refusal{Code: conflict.Code, Message: conflict.Message}, true
	}
	if bad, ok := models.IsBadRequest(err); ok {
		return &Refusal{Code: bad.Code, Message: bad.Message, Field: bad.Field}, true
	}
	return nil, false
}

// isExpected reports whether err is an outcome the API answers with a
// refusal rather than a failure.
func isExpected(err error) bool {
	_, ok := AsRefusal(err, "")
	return ok
}

// logUnexpected logs an operation error unless it is an expected outcome —
// refusals are the API's answers, not failures.
func logUnexpected(logger *slog.Logger, op string, err error) {
	if isExpected(err) {
		return
	}
	logger.Error(op, "error", err)
}

// DeleteResult is the delete acknowledgment shared by the note, log, and
// goal deletes: {deleted: true} on success.
type DeleteResult struct {
	Deleted bool     `json:"deleted"`
	Refusal *Refusal `json:"refusal,omitempty"`
}

// The write helpers: a classified refusal lands in the result with a nil error (clients
// branch on it), anything else logs and returns an error (rejects the promise); concrete, not generic — Go cannot set a Refusal field on an arbitrary T.
func writeTask(logger *slog.Logger, op string, resp models.MutationResponse, err error) (TaskMutationResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, "no such task"); ok {
			return TaskMutationResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return TaskMutationResult{}, err
	}
	return TaskMutationResult{Task: resp}, nil
}

func writeNote(logger *slog.Logger, op, notFoundMsg string, note models.WorkNote, err error) (NoteResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, notFoundMsg); ok {
			return NoteResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return NoteResult{}, err
	}
	return NoteResult{Note: note}, nil
}

func writeLogEntry(logger *slog.Logger, op, notFoundMsg string, entry models.WorkLogEntry, err error) (LogEntryResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, notFoundMsg); ok {
			return LogEntryResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return LogEntryResult{}, err
	}
	return LogEntryResult{Entry: entry}, nil
}

// writeDelete carries no payload — success is the fixed {deleted: true}
// acknowledgment, so only the repository error arrives here.
func writeDelete(logger *slog.Logger, op, notFoundMsg string, err error) (DeleteResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, notFoundMsg); ok {
			return DeleteResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return DeleteResult{}, err
	}
	return DeleteResult{Deleted: true}, nil
}

func writeStatus(logger *slog.Logger, op string, status models.Status, err error) (StatusResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, "no such status"); ok {
			return StatusResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return StatusResult{}, err
	}
	return StatusResult{Status: status}, nil
}

func writeGoal(logger *slog.Logger, op string, goal models.Goal, err error) (GoalResult, error) {
	if err != nil {
		if refusal, ok := AsRefusal(err, "no such goal"); ok {
			return GoalResult{Refusal: refusal}, nil
		}
		logger.Error(op, "error", err)
		return GoalResult{}, err
	}
	return GoalResult{Goal: goal}, nil
}
