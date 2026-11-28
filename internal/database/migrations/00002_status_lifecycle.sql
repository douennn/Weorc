-- Status model v2:
-- `type` becomes the fixed open|done|cancelled lifecycle axis. todo/doing
-- collapse into open; on-hold moves to open (its blocking flag already
-- carries the hold); cancelled is new. Tasks reference statuses(id), so the
-- table is rebuilt — SQLite cannot alter a CHECK. defer_foreign_keys defers
-- the drop's implicit-delete violations to commit, by which moment every id
-- exists again in the renamed table (it resets at commit, per SQLite).
-- The Down is best-effort: todo and doing are indistinguishable after the
-- Up mapping, and cancelled has no legacy home (it falls back to todo).
--
-- +goose Up
PRAGMA defer_foreign_keys = ON;

CREATE TABLE statuses_new (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    rank        INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('open', 'done', 'cancelled')),
    blocking    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

INSERT INTO statuses_new (id, name, rank, type, blocking, created_at, updated_at, archived_at)
SELECT id, name, rank,
       CASE WHEN type = 'done' THEN 'done' ELSE 'open' END,
       blocking, created_at, updated_at, archived_at
FROM statuses;

DROP TABLE statuses;
ALTER TABLE statuses_new RENAME TO statuses;

-- +goose Down
PRAGMA defer_foreign_keys = ON;

CREATE TABLE statuses_new (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    rank        INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('todo', 'doing', 'done', 'on-hold')),
    blocking    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

INSERT INTO statuses_new (id, name, rank, type, blocking, created_at, updated_at, archived_at)
SELECT id, name, rank,
       CASE
           WHEN type = 'done' THEN 'done'
           WHEN type = 'open' AND blocking = 1 THEN 'on-hold'
           WHEN name = 'Doing' THEN 'doing'
           ELSE 'todo'
       END,
       blocking, created_at, updated_at, archived_at
FROM statuses;

DROP TABLE statuses;
ALTER TABLE statuses_new RENAME TO statuses;
