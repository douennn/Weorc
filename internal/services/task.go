package services

import (
	"context"
	"log/slog"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/repository"
)

// TaskService is the task aggregate: the tree, its work notes, its log
// entries, and the next-up ladder.
type TaskService struct {
	repo   *repository.Repository
	logger *slog.Logger
}

// TaskMutationResult is a task write's answer: the mutation response
// (task + recomputed ancestors + swept), or the refusal when the write
// was expected-but-rejected. Shared by the five task writes — one shape.
type TaskMutationResult struct {
	Task    models.MutationResponse `json:"task"`
	Refusal *Refusal                `json:"refusal,omitempty"`
}

type NoteResult struct {
	Note    models.WorkNote `json:"note"`
	Refusal *Refusal        `json:"refusal,omitempty"`
}

type LogEntryResult struct {
	Entry   models.WorkLogEntry `json:"entry"`
	Refusal *Refusal            `json:"refusal,omitempty"`
}

// ListTasks serves the full tree in the computed read shape. View
// switches are instant client-side; there are no per-view fetches.
func (s *TaskService) ListTasks(ctx context.Context) ([]models.TaskRecord, error) {
	records, err := s.repo.ListTasks(ctx)
	if err != nil {
		logUnexpected(s.logger, "list tasks failed", err)
		return nil, err
	}
	return records, nil
}

// NextUp serves the ladder: actionable tasks in
// overdue → priority desc → due asc → size-points asc order, the
// undated/unprioritised tail in tree-position order.
func (s *TaskService) NextUp(ctx context.Context) ([]models.TaskRecord, error) {
	tasks, err := s.repo.NextUp(ctx)
	if err != nil {
		logUnexpected(s.logger, "list next-up failed", err)
		return nil, err
	}
	return tasks, nil
}

// CreateTask creates a task and returns the updated records (task +
// recomputed ancestors) in the computed read shape.
func (s *TaskService) CreateTask(ctx context.Context, req models.CreateTaskRequest) (TaskMutationResult, error) {
	resp, err := s.repo.CreateTask(ctx, req)
	return writeTask(s.logger, "create task failed", resp, err)
}

// PatchTask applies a partial update; the result carries the mutation
// response (task + recomputed ancestors), cacheable without a refetch.
func (s *TaskService) PatchTask(ctx context.Context, id string, req models.UpdateTaskRequest) (TaskMutationResult, error) {
	resp, err := s.repo.UpdateTask(ctx, id, req)
	return writeTask(s.logger, "patch task failed", resp, err)
}

// MoveTask re-parents (or reorders); the result carries the mutation
// response with both neighborhoods' recomputed ancestors.
func (s *TaskService) MoveTask(ctx context.Context, id string, req models.MoveRequest) (TaskMutationResult, error) {
	resp, err := s.repo.MoveTask(ctx, id, req)
	return writeTask(s.logger, "move task failed", resp, err)
}

// DuplicateTask copies a task (the cascade flag widens the copy to its
// live subtree); the result carries the envelope with every created row.
func (s *TaskService) DuplicateTask(ctx context.Context, id string, req models.DuplicateTaskRequest) (TaskMutationResult, error) {
	resp, err := s.repo.DuplicateTask(ctx, id, req)
	return writeTask(s.logger, "duplicate task failed", resp, err)
}

// CompleteTask implements the completion semantics: sweep drives the
// sweep-or-cancel prompt; open-children conflicts arrive as a refusal.
func (s *TaskService) CompleteTask(ctx context.Context, id string, req models.CompleteRequest) (TaskMutationResult, error) {
	resp, err := s.repo.CompleteTask(ctx, id, req)
	return writeTask(s.logger, "complete task failed", resp, err)
}

func (s *TaskService) ListNotes(ctx context.Context, taskID string) ([]models.WorkNote, error) {
	notes, err := s.repo.ListNotes(ctx, taskID)
	if err != nil {
		logUnexpected(s.logger, "list work notes failed", err)
		return nil, err
	}
	return notes, nil
}

func (s *TaskService) CreateNote(ctx context.Context, taskID, body string) (NoteResult, error) {
	note, err := s.repo.CreateNote(ctx, taskID, body)
	return writeNote(s.logger, "create work note failed", "no such task", note, err)
}

func (s *TaskService) UpdateNote(ctx context.Context, taskID, noteID, body string) (NoteResult, error) {
	note, err := s.repo.UpdateNote(ctx, taskID, noteID, body)
	return writeNote(s.logger, "update work note failed", "no such note", note, err)
}

func (s *TaskService) DeleteNote(ctx context.Context, taskID, noteID string) (DeleteResult, error) {
	return writeDelete(s.logger, "delete work note failed", "no such note", s.repo.DeleteNote(ctx, taskID, noteID))
}

// ListLogEntriesInRange serves the intervals overlapping a window across
// every live task — the schedule grid's read. from/to are ISO-8601 UTC
// instants on the half-open [from, to); either may be omitted (unbounded).
func (s *TaskService) ListLogEntriesInRange(ctx context.Context, from, to string) ([]models.WorkLogEntry, error) {
	entries, err := s.repo.ListLogEntriesInRange(ctx, from, to)
	if err != nil {
		logUnexpected(s.logger, "list log range failed", err)
		return nil, err
	}
	return entries, nil
}

func (s *TaskService) CreateLogEntry(ctx context.Context, taskID, start, end string) (LogEntryResult, error) {
	entry, err := s.repo.CreateLogEntry(ctx, taskID, start, end)
	return writeLogEntry(s.logger, "create log entry failed", "no such task", entry, err)
}

func (s *TaskService) UpdateLogEntry(ctx context.Context, taskID, entryID, start, end string) (LogEntryResult, error) {
	entry, err := s.repo.UpdateLogEntry(ctx, taskID, entryID, start, end)
	return writeLogEntry(s.logger, "update log entry failed", "no such log entry", entry, err)
}

func (s *TaskService) DeleteLogEntry(ctx context.Context, taskID, entryID string) (DeleteResult, error) {
	return writeDelete(s.logger, "delete log entry failed", "no such log entry", s.repo.DeleteLogEntry(ctx, taskID, entryID))
}
