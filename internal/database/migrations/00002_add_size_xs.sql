-- XS: the micro-task slot. The size vocabulary stays letter-only — a visible "5min" is
-- the first step to a hidden letter→hours mapping. New file: committed migrations never edited.
-- +goose Up
INSERT INTO sizes (id, name, points) VALUES ('01JS0000000000000000000000', 'XS', 1);

-- +goose Down
-- NULL the references first — the foreign key refuses a referenced delete.
UPDATE tasks SET size_id = NULL WHERE size_id = '01JS0000000000000000000000';
DELETE FROM sizes WHERE id = '01JS0000000000000000000000';
