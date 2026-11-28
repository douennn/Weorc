package services

import (
	"context"
	"log/slog"

	"github.com/douennn/weorc/internal/models"
	"github.com/douennn/weorc/internal/repository"
)

// CatalogService is the reference data: the status lifecycle and the size
// mapping behind the pickers.
type CatalogService struct {
	repo   *repository.Repository
	logger *slog.Logger
}

// StatusLists is the status read: the live half feeds the kanban's
// columns (work states, ranked — never hardcoded names), the archived
// half the settings surface's Restore group.
type StatusLists struct {
	Statuses []models.Status `json:"statuses"`
	Archived []models.Status `json:"archived"`
}

// StatusResult is a status write's answer: the status itself, or the refusal.
type StatusResult struct {
	Status  models.Status `json:"status"`
	Refusal *Refusal      `json:"refusal,omitempty"`
}

// ArchiveResult is the archive acknowledgment: {archived: true}, or the
// refusal (the last-of-type guards ride here as refusals).
type ArchiveResult struct {
	Archived bool     `json:"archived"`
	Refusal  *Refusal `json:"refusal,omitempty"`
}

// ReorderResult is the reorder answer: the renumbered catalog, or the
// refusal.
type ReorderResult struct {
	Statuses []models.Status `json:"statuses"`
	Refusal  *Refusal        `json:"refusal,omitempty"`
}

// ListStatuses serves both halves of the status catalog in one read.
func (s *CatalogService) ListStatuses(ctx context.Context) (StatusLists, error) {
	statuses, err := s.repo.ListStatuses(ctx)
	if err != nil {
		logUnexpected(s.logger, "list statuses failed", err)
		return StatusLists{}, err
	}
	archived, err := s.repo.ListArchivedStatuses(ctx)
	if err != nil {
		logUnexpected(s.logger, "list archived statuses failed", err)
		return StatusLists{}, err
	}
	return StatusLists{Statuses: statuses, Archived: archived}, nil
}

// ListSizes serves the size list: the unitless size-points mapping
// behind the deep-edit size picker.
func (s *CatalogService) ListSizes(ctx context.Context) ([]models.Size, error) {
	sizes, err := s.repo.ListSizes(ctx)
	if err != nil {
		logUnexpected(s.logger, "list sizes failed", err)
		return nil, err
	}
	return sizes, nil
}

// CreateStatus appends a status at the end of the rank order.
func (s *CatalogService) CreateStatus(ctx context.Context, req models.CreateStatusRequest) (StatusResult, error) {
	status, err := s.repo.CreateStatus(ctx, req)
	return writeStatus(s.logger, "create status failed", status, err)
}

// UpdateStatus applies a partial update (rename, retype, toggle
// blocking); a type flip carries the completed_at maintenance with it.
func (s *CatalogService) UpdateStatus(ctx context.Context, id string, req models.UpdateStatusRequest) (StatusResult, error) {
	status, err := s.repo.UpdateStatus(ctx, id, req)
	return writeStatus(s.logger, "update status failed", status, err)
}

// ArchiveStatus soft-deletes the status after moving its tasks to
// reassignTo ("" = the create-default target). The last-of-type guards
// arrive as refusals.
func (s *CatalogService) ArchiveStatus(ctx context.Context, id, reassignTo string) (ArchiveResult, error) {
	if err := s.repo.ArchiveStatus(ctx, id, reassignTo); err != nil {
		if refusal, ok := AsRefusal(err, "no such status"); ok {
			return ArchiveResult{Refusal: refusal}, nil
		}
		s.logger.Error("archive status failed", "error", err)
		return ArchiveResult{}, err
	}
	return ArchiveResult{Archived: true}, nil
}

// RestoreStatus re-admits an archived status at its former rank; its
// tasks stay where they moved.
func (s *CatalogService) RestoreStatus(ctx context.Context, id string) (StatusResult, error) {
	status, err := s.repo.RestoreStatus(ctx, id)
	return writeStatus(s.logger, "restore status failed", status, err)
}

// ReorderStatuses rewrites the live rank order from the full list a drag
// produces; the result carries the new ordered catalog.
func (s *CatalogService) ReorderStatuses(ctx context.Context, order []string) (ReorderResult, error) {
	statuses, err := s.repo.ReorderStatuses(ctx, order)
	if err != nil {
		if refusal, ok := AsRefusal(err, "no such status"); ok {
			return ReorderResult{Refusal: refusal}, nil
		}
		s.logger.Error("reorder statuses failed", "error", err)
		return ReorderResult{}, err
	}
	return ReorderResult{Statuses: statuses}, nil
}
