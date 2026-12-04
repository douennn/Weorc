-- XS: the micro-task slot — "five minutes or less" (reply to an email,
-- book a meeting) is its mental use case. The size vocabulary stays
-- letter-only: no time language ships, because a visible "5min" is the
-- first step to a hidden letter→hours mapping — the unitless boundary
-- docs/weorc-data-model.md §sizes draws deliberately.
-- A committed migration file is never edited — this ships the fifth
-- default beside 00001's four.
--
-- +goose Up
INSERT INTO sizes (id, name, points) VALUES ('01JS0000000000000000000000', 'XS', 1);

-- +goose Down
-- NULL the references first — the foreign key refuses a referenced delete.
UPDATE tasks SET size_id = NULL WHERE size_id = '01JS0000000000000000000000';
DELETE FROM sizes WHERE id = '01JS0000000000000000000000';
