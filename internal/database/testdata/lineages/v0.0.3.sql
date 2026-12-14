-- weorc lineage v0.0.3: schema and seeded defaults as shipped.
-- versions: 0,1,2
CREATE TABLE statuses ( id TEXT PRIMARY KEY, name TEXT NOT NULL, rank INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN ('open', 'done', 'cancelled')), blocking INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), archived_at TEXT );
CREATE TABLE sizes ( id TEXT PRIMARY KEY, name TEXT NOT NULL, points INTEGER NOT NULL CHECK (points >= 0), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), archived_at TEXT );
CREATE TABLE settings ( key TEXT PRIMARY KEY, value TEXT NOT NULL );
CREATE TABLE tasks ( id TEXT PRIMARY KEY, parent_id TEXT REFERENCES tasks (id), title TEXT NOT NULL, description TEXT, status_id TEXT NOT NULL REFERENCES statuses (id), priority INTEGER CHECK (priority BETWEEN 1 AND 4), size_id TEXT REFERENCES sizes (id), due_date TEXT, position TEXT NOT NULL, completed_at TEXT, archived_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) );
CREATE INDEX idx_tasks_archived ON tasks (archived_at);
CREATE INDEX idx_tasks_tree ON tasks (parent_id);
CREATE TABLE goals ( id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, notes TEXT, member_snapshot TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), archived_at TEXT );
CREATE TABLE task_goals ( task_id TEXT NOT NULL REFERENCES tasks (id), goal_id TEXT NOT NULL REFERENCES goals (id), PRIMARY KEY (task_id, goal_id) );
CREATE TABLE task_notes ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks (id), body TEXT NOT NULL CHECK (length(trim(body)) > 0), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) );
CREATE INDEX idx_task_notes_task ON task_notes (task_id, created_at DESC);
CREATE TABLE task_log ( id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks (id), start_at TEXT NOT NULL, end_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), CHECK (end_at > start_at) );
CREATE INDEX idx_task_log_task ON task_log (task_id, start_at DESC);
INSERT INTO "statuses" ("id", "name", "rank", "type", "blocking", "archived_at") VALUES ('01JT1000000000000000000000', 'Todo', 1, 'open', 0, NULL);
INSERT INTO "statuses" ("id", "name", "rank", "type", "blocking", "archived_at") VALUES ('01JT2000000000000000000000', 'Doing', 2, 'open', 0, NULL);
INSERT INTO "statuses" ("id", "name", "rank", "type", "blocking", "archived_at") VALUES ('01JT4000000000000000000000', 'On hold', 3, 'open', 1, NULL);
INSERT INTO "statuses" ("id", "name", "rank", "type", "blocking", "archived_at") VALUES ('01JT3000000000000000000000', 'Done', 4, 'done', 0, NULL);
INSERT INTO "sizes" ("id", "name", "points", "archived_at") VALUES ('01JS1000000000000000000000', 'S', 2, NULL);
INSERT INTO "sizes" ("id", "name", "points", "archived_at") VALUES ('01JS2000000000000000000000', 'M', 3, NULL);
INSERT INTO "sizes" ("id", "name", "points", "archived_at") VALUES ('01JS4000000000000000000000', 'L', 5, NULL);
INSERT INTO "sizes" ("id", "name", "points", "archived_at") VALUES ('01JS8000000000000000000000', 'XL', 8, NULL);
INSERT INTO "sizes" ("id", "name", "points", "archived_at") VALUES ('01JS0000000000000000000000', 'XS', 1, NULL);
