package services

import (
	"context"
	"log/slog"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/repository"
)

// GoalService is the tag-like goal surface: goals are tags, not
// containers, so the writes are rename/recolor/untag plus the
// delete-undo (unarchive).
type GoalService struct {
	repo   *repository.Repository
	logger *slog.Logger
}

// GoalResult is a goal write's answer: the goal itself, or the refusal.
type GoalResult struct {
	Goal    models.Goal `json:"goal"`
	Refusal *Refusal    `json:"refusal,omitempty"`
}

// ListGoals serves the live goal list (the conservative-recognition
// source for capture: sigils never auto-create).
func (s *GoalService) ListGoals(ctx context.Context) ([]models.Goal, error) {
	goals, err := s.repo.ListGoals(ctx)
	if err != nil {
		logUnexpected(s.logger, "list goals failed", err)
		return nil, err
	}
	return goals, nil
}

// CreateGoal inserts a tag (name unique among live goals — capture
// resolves #tags by exact name).
func (s *GoalService) CreateGoal(ctx context.Context, req models.CreateGoalRequest) (GoalResult, error) {
	goal, err := s.repo.CreateGoal(ctx, req)
	return writeGoal(s.logger, "create goal failed", goal, err)
}

// UpdateGoal renames, recolors, or updates a goal's manual review notes.
func (s *GoalService) UpdateGoal(ctx context.Context, id string, req models.UpdateGoalRequest) (GoalResult, error) {
	goal, err := s.repo.UpdateGoal(ctx, id, req)
	return writeGoal(s.logger, "update goal failed", goal, err)
}

// DeleteGoal archives the goal and untags every task (delete = untag;
// nothing hard-removed).
func (s *GoalService) DeleteGoal(ctx context.Context, id string) (DeleteResult, error) {
	return writeDelete(s.logger, "delete goal failed", "no such goal", s.repo.DeleteGoal(ctx, id))
}

// UnarchiveGoal restores a deleted goal — the delete-undo surface: the
// archive flips back, the member snapshot re-tags the tasks that are
// still live, and a reused name refuses with the same validation create
// answers.
func (s *GoalService) UnarchiveGoal(ctx context.Context, id string) (GoalResult, error) {
	goal, err := s.repo.UnarchiveGoal(ctx, id)
	return writeGoal(s.logger, "unarchive goal failed", goal, err)
}
