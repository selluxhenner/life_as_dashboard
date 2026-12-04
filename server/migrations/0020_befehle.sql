-- Commands and approvals (plan BEF): the Zentrale accepts a call, checks it against the app's contract and Kevin's
-- rights, hands it out at most once to a computer, an app or Hermes, and writes everything to a log. Times are
-- milliseconds. Docs: docs/zentrale.md.

-- One row per accepted command. The Zentrale runs nothing itself: a link or Hermes picks it up.
CREATE TABLE commands (
  id          TEXT PRIMARY KEY,              -- cmd_ and 24 hex characters
  user_id     INTEGER NOT NULL DEFAULT 1,
  app         TEXT NOT NULL,                 -- app id of the registry
  kind        TEXT NOT NULL,                 -- action | open
  name        TEXT NOT NULL,                 -- the action or view id
  args        TEXT NOT NULL DEFAULT '{}',    -- JSON, checked against the declared schema
  rev         TEXT NOT NULL,                 -- the app's contract revision when the command was made
  by          TEXT NOT NULL,                 -- who triggered it: kevin, lina, hermes, orch or an app id
  risk        TEXT NOT NULL,                 -- read | internal | outward | critical
  target      TEXT NOT NULL,                 -- node | app | hermes
  device      TEXT NOT NULL DEFAULT '',      -- the computer it runs on; empty for target app
  status      TEXT NOT NULL,                 -- waiting | ready | sent | done | failed | rejected | expired | unknown
  decided_by  TEXT,                          -- device id of Kevin's yes or no, or lina-voice
  decided_how TEXT,                          -- typed | word
  decided_at  INTEGER,
  ready_at    INTEGER,
  sent_at     INTEGER,
  sent_to     TEXT,                          -- links.id it was handed to
  finished_at INTEGER,
  ok          INTEGER,                       -- 1 or 0 once a result is in
  message     TEXT,                          -- the result text (text from another machine; never kept for lokal apps)
  task_id     TEXT,                          -- agent task id when target is hermes
  approval_id TEXT,                          -- Hermes's own approval id while it waits
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_commands_target ON commands (target, device, status);
CREATE INDEX idx_commands_status ON commands (status, created_at);

-- The log: one line per call, decision, result and expiry. Lines are never changed or deleted. Never a token.
CREATE TABLE audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL DEFAULT 1,
  at          INTEGER NOT NULL,
  kind        TEXT NOT NULL,                 -- act | open | decide | result | expire
  caller      TEXT NOT NULL,                 -- kevin | lina | hermes | orch | an app id
  how         TEXT,                          -- typed | word
  app         TEXT,
  name        TEXT,
  risk        TEXT,
  device      TEXT,
  outcome     TEXT NOT NULL,                 -- sent | waiting | refused | approved | rejected | done | failed | expired | unknown
  reason      TEXT,
  args        TEXT,                          -- JSON, cleaned: shortened, secrets as [redacted]
  ref         TEXT,                          -- the command id or the id of the item
  message     TEXT                           -- at most 200 characters, only for apps with data offen
);
CREATE INDEX idx_audit_at ON audit (at);
