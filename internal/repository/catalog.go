package repository

import (
	"context"
	"fmt"

	"github.com/douennn/weorc/internal/models"
)

// ListSizes returns every live size, smallest first — the point mapping the
// the deep-edit size picker reads.
func (r *Repository) ListSizes(ctx context.Context) ([]models.Size, error) {
	rows, err := r.db.QueryContext(ctx, `
SELECT id, name, points FROM sizes
WHERE archived_at IS NULL
ORDER BY points, name`)
	if err != nil {
		return nil, fmt.Errorf("query sizes: %w", err)
	}
	defer rows.Close()

	sizes := []models.Size{}
	for rows.Next() {
		var sz models.Size
		if err := rows.Scan(&sz.ID, &sz.Name, &sz.Points); err != nil {
			return nil, fmt.Errorf("scan size: %w", err)
		}
		sizes = append(sizes, sz)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate sizes: %w", err)
	}
	return sizes, nil
}
