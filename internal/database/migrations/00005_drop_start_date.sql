-- The start date leaves the task: a start is now DERIVED from the Work Log
-- (the subtree span's earliest logged interval, and "has a log interval" in
-- the Inbox rule). A stored planned date cannot be turned into a logged
-- interval without fabricating work, so the typed values go with the column.
--
-- +goose Up
ALTER TABLE tasks DROP COLUMN start_date;

-- +goose Down
-- Schema-only: the typed dates cannot be reconstructed — the column returns
-- empty.
ALTER TABLE tasks ADD COLUMN start_date TEXT;
