-- The owner column leaves the task tree — the single-user posture has no
-- owner to scope by. The two indexes that carried owner_id are re-cut to
-- the columns their queries actually filter on (EXPLAIN QUERY PLAN verified
-- against the statements that used them: same SEARCH shape on idx_tasks_tree,
-- identical plans elsewhere).
--
-- +goose Up
DROP INDEX IF EXISTS idx_tasks_owner_archived;
DROP INDEX IF EXISTS idx_tasks_tree;
ALTER TABLE tasks DROP COLUMN owner_id;
CREATE INDEX idx_tasks_archived ON tasks (archived_at);
CREATE INDEX idx_tasks_tree ON tasks (parent_id);

-- +goose Down
-- Schema-only with accepted data loss: owner_id returns NULL for every row
-- (NOT NULL cannot be restored without a value). The column is vestigial
-- on the way back down.
DROP INDEX IF EXISTS idx_tasks_tree;
DROP INDEX IF EXISTS idx_tasks_archived;
ALTER TABLE tasks ADD COLUMN owner_id TEXT REFERENCES users (id);
CREATE INDEX idx_tasks_owner_archived ON tasks (owner_id, archived_at);
CREATE INDEX idx_tasks_tree ON tasks (owner_id, parent_id);
