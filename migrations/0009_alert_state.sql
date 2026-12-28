-- SPDX-License-Identifier: AGPL-3.0-or-later
-- One-time upgrade for a database created before `alert_state` existed (it was in schema.sql but in no migration).
--   wrangler d1 execute ratatoskr --remote --file=./migrations/0009_alert_state.sql
-- Repeatable: applying it to a database that already has the table changes nothing.

CREATE TABLE IF NOT EXISTS alert_state (
  alert_key TEXT PRIMARY KEY,
  level INTEGER NOT NULL,
  notified_at TEXT NOT NULL
);
