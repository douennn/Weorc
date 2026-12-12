-- Status model v3: the axis grows backlog and statuses gain the presentation columns
-- (description, color). SQLite cannot ALTER a CHECK constraint, so the table rebuilds.
--
-- NO TRANSACTION: the implicit delete of the referenced table records deferred FK
-- violations that fail the commit; pragma is connection-scoped (app pins one writer).
--
-- Backlog lands at rank 1 with live ranks shifting dense (archived ranks frozen for
-- their restore slot). Re-runnable: a run dying before the drop clears statuses_v3 first.
--
-- Down is documented-lossy: description and color drop with the table, backlog rows
-- retype to open, and tasks on the seeded Backlog reassign to Todo before it deletes.

-- +goose NO TRANSACTION
-- +goose Up
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS statuses_v3;

CREATE TABLE statuses_v3 (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    rank        INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('backlog', 'open', 'done', 'cancelled')),
    blocking    INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    color       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

INSERT INTO statuses_v3 (id, name, rank, type, blocking, description, color, created_at, updated_at, archived_at)
SELECT id, name,
       CASE WHEN archived_at IS NULL THEN rank + 1 ELSE rank END,
       type, blocking, NULL, NULL, created_at, updated_at, archived_at
FROM statuses;

INSERT INTO statuses_v3 (id, name, rank, type, blocking)
VALUES ('01JT0000000000000000000000', 'Backlog', 1, 'backlog', 0);

DROP TABLE statuses;

ALTER TABLE statuses_v3 RENAME TO statuses;

PRAGMA foreign_keys = ON;

-- Defaults are data, not frontend derivation (product installs never run the seed); ship
-- as hex: the picker parses hex only and StatusDot paints an unresolvable name as nothing.
UPDATE statuses
SET description = 'Captured but not committed — parked out of Next-up until promoted.',
    color = '#7950f2'
WHERE id = '01JT0000000000000000000000';
UPDATE statuses
SET description = 'Committed work, not yet started.',
    color = '#228be6'
WHERE id = '01JT1000000000000000000000';
UPDATE statuses
SET description = 'Work in progress.',
    color = '#228be6'
WHERE id = '01JT2000000000000000000000';
UPDATE statuses
SET description = 'Waiting — descendants show Blocked and stay out of Next-up.',
    color = '#fd7e14'
WHERE id = '01JT4000000000000000000000';
UPDATE statuses
SET description = 'Finished — completions land here.',
    color = '#40c057'
WHERE id = '01JT3000000000000000000000';

-- +goose Down
PRAGMA foreign_keys = OFF;

UPDATE tasks SET status_id = '01JT1000000000000000000000'
WHERE status_id = '01JT0000000000000000000000';
DELETE FROM statuses WHERE id = '01JT0000000000000000000000';
UPDATE statuses SET type = 'open' WHERE type = 'backlog';

CREATE TABLE statuses_v2 (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    rank        INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('open', 'done', 'cancelled')),
    blocking    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

INSERT INTO statuses_v2 (id, name, rank, type, blocking, created_at, updated_at, archived_at)
SELECT id, name,
       CASE WHEN archived_at IS NULL THEN rank - 1 ELSE rank END,
       type, blocking, created_at, updated_at, archived_at
FROM statuses;

DROP TABLE statuses;

ALTER TABLE statuses_v2 RENAME TO statuses;

PRAGMA foreign_keys = ON;
