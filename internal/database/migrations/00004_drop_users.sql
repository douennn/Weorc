-- The user row leaves with auth: login's argon2id hash was its only content,
-- and its only child (tasks.owner_id) went in 00003. Nothing references the
-- table anymore — the desktop app is single-user with no credential.
--
-- +goose Up
DROP TABLE IF EXISTS users;

-- +goose Down
-- Schema-only: the table returns empty — the hash cannot be reconstructed.
CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
