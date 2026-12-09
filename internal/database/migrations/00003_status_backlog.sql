-- Status model v3: the axis grows a fourth value — backlog (uncommitted,
-- not-started work) — and statuses gain the presentation columns the
-- customisation surface ships: description and color (NULL = the derived
-- type color). SQLite cannot ALTER a CHECK constraint, so the table
-- rebuilds.
--
-- NO TRANSACTION, foreign keys toggled around the rebuild. The connection
-- enforces foreign keys (DSN), and SQLite refuses to change that inside a
-- transaction — but the rebuild must DROP the table tasks references, and
-- that implicit delete records deferred violations the rebuild cannot
-- clear: the commit fails even when foreign_key_check reads clean (the
-- child rows stay bound to the dropped parent). So the rebuild runs with
-- enforcement off, and each direction restores it. This is safe on the
-- single-writer connection the app pins (MaxOpenConns(1)): the pragma is
-- connection-scoped and every statement of this file lands on that one
-- connection.
--
-- Backlog lands at rank 1 — the capture target, first column on the
-- board — and every live rank shifts to stay dense (archived ranks stay
-- frozen for their restore slot). The row arrives through this chain for
-- every database: fresh installs run it right after 00001's four,
-- existing ones insert into the widened set. Re-runnable: an attempt
-- that dies before the drop leaves statuses_v3 behind — cleared first.
--
-- Down is documented-lossy: description and color drop with the table,
-- backlog-typed rows retype to open (their tasks keep the status), and
-- tasks on the seeded Backlog reassign to Todo before it deletes.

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

-- The five seeded statuses ship their tooltip text and lifecycle color
-- with the table — the same principle as 00001 seeding the statuses
-- themselves: product installs never run the seed, and the defaults are
-- data, not frontend derivation. The rebuild's copy wrote NULL for every
-- row (the pre-rebuild table has no such column), so nothing here can
-- clobber text — the fill needs no empty-guard. The colors are the
-- theme's …-6 steps statusColor derives for these five today, so
-- nothing paints differently: backlog violet, open blue, hold orange,
-- done green. They ship as hex rather than the scale name: the color
-- field's picker parses hex only, and StatusDot paints an unresolvable
-- name as nothing.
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
