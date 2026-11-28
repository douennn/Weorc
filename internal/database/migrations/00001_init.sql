-- Weorc schema (single consolidated migration).
-- Schema contract: docs/weorc-design.md §4.
-- FROZEN at the alpha: every schema change after this ships as a NEW
-- versioned migration file. Never edit a committed migration — goose tracks
-- versions, not content, so an edited file silently leaves existing databases
-- on the old shape.
-- TEXT ids are ULID-compatible strings (time-sortable, hosted-ready).
-- created_at/updated_at are ISO-8601 UTC TEXT; archived_at NULL = live.
--
-- Statuses carry one semantic axis: type ∈ todo|doing|done|on-hold plus a
-- blocking flag; rules read type and blocking, never names or ranks. On hold
-- is the seeded on-hold + blocking status (rank 3, Done shifts to 4). No
-- override mechanism — a held task's status IS the hold.
-- Sizes map to unitless Fibonacci-style points (S=2, M=3, L=5, XL=8); the
-- number exists for arithmetic (Σ roll-up, ladder tiebreak) and never surfaces
-- in the UI — parents bucket the sum back to the nearest letter.

-- +goose Up
CREATE TABLE statuses (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    rank        INTEGER NOT NULL,
    type        TEXT NOT NULL CHECK (type IN ('todo', 'doing', 'done', 'on-hold')),
    blocking    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

CREATE TABLE sizes (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    points      INTEGER NOT NULL CHECK (points >= 0),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, -- argon2id, PHC format
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE tasks (
    id            TEXT PRIMARY KEY,
    owner_id      TEXT NOT NULL REFERENCES users (id),
    parent_id     TEXT REFERENCES tasks (id),
    title         TEXT NOT NULL,
    description   TEXT,
    status_id     TEXT NOT NULL REFERENCES statuses (id),
    priority      INTEGER CHECK (priority BETWEEN 1 AND 4),
    size_id       TEXT REFERENCES sizes (id),
    start_date    TEXT,
    due_date      TEXT,
    position      TEXT NOT NULL,
    completed_at  TEXT,
    archived_at   TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_tasks_owner_archived ON tasks (owner_id, archived_at);
CREATE INDEX idx_tasks_tree ON tasks (owner_id, parent_id);

CREATE TABLE goals (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    color       TEXT,
    notes       TEXT, -- the goal page's manual review section
    member_snapshot TEXT, -- goal-delete undo: the tasks tagged at delete
                          -- time; NULL = live goal (unarchive replays it)
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    archived_at TEXT
);

CREATE TABLE task_goals (
    task_id TEXT NOT NULL REFERENCES tasks (id),
    goal_id TEXT NOT NULL REFERENCES goals (id),
    PRIMARY KEY (task_id, goal_id)
);

-- Work Notes: the task journal — timestamped, user-written entries attached to
-- any task. Inert text: they never affect statuses, the ladder, or any
-- computed fact, and ride neither the mutation envelope nor undo.
CREATE TABLE task_notes (
    id         TEXT PRIMARY KEY,
    task_id    TEXT NOT NULL REFERENCES tasks (id),
    body       TEXT NOT NULL CHECK (length(trim(body)) > 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_task_notes_task ON task_notes (task_id, created_at DESC);

-- Work Log: after-the-fact intervals of when work happened on a task — start +
-- end as absolute UTC instants. No timer ever, no running state. Pure time:
-- the Work Notes journal owns prose. Entries never feed the date span, never
-- ride the mutation envelope or undo. The interval shape is deliberately
-- generic — the future timeblocking/scheduler half reuses it as its
-- planned-block producer.
CREATE TABLE task_log (
    id         TEXT PRIMARY KEY,
    task_id    TEXT NOT NULL REFERENCES tasks (id),
    start_at   TEXT NOT NULL,
    end_at     TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (end_at > start_at)
);

CREATE INDEX idx_task_log_task ON task_log (task_id, start_at DESC);

-- Static defaults: a fresh install cannot function without them (locked
-- decision). 4 statuses — Todo, Doing, Done, and the on-hold + blocking On
-- hold — and 4 sizes with the point mapping.

INSERT INTO statuses (id, name, rank, type, blocking) VALUES
    ('01JT1000000000000000000000', 'Todo',    1, 'todo',    0),
    ('01JT2000000000000000000000', 'Doing',   2, 'doing',   0),
    ('01JT4000000000000000000000', 'On hold', 3, 'on-hold', 1),
    ('01JT3000000000000000000000', 'Done',    4, 'done',    0);

INSERT INTO sizes (id, name, points) VALUES
    ('01JS1000000000000000000000', 'S',  2),
    ('01JS2000000000000000000000', 'M',  3),
    ('01JS4000000000000000000000', 'L',  5),
    ('01JS8000000000000000000000', 'XL', 8);

-- +goose Down
DROP TABLE IF EXISTS task_log;
DROP INDEX IF EXISTS idx_task_notes_task;
DROP TABLE IF EXISTS task_notes;
DROP TABLE IF EXISTS task_goals;
DROP TABLE IF EXISTS goals;
DROP INDEX IF EXISTS idx_tasks_tree;
DROP INDEX IF EXISTS idx_tasks_owner_archived;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS sizes;
DROP TABLE IF EXISTS statuses;
