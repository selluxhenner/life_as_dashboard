-- Zentrale: the server collects the state ("Lage") of all apps. Apps and nodes connect out with a link token
-- (scope 'link'); the server never calls a computer. Times are milliseconds.

-- One row per paired link (an app or a node). The token itself lives in devices (hashed).
CREATE TABLE links (
  id          TEXT PRIMARY KEY,              -- dev_… of the link-scope token
  user_id     INTEGER NOT NULL DEFAULT 1,
  name        TEXT NOT NULL,                 -- what Kevin called it, 1 to 40 characters
  kind        TEXT NOT NULL,                 -- app | node
  source_id   TEXT NOT NULL,                 -- id of the app, or name of the device (node)
  seen_at     INTEGER,                       -- last contact
  snapshot_at INTEGER,                       -- last snapshot
  created_at  INTEGER NOT NULL
);

-- The newest state per app and device that came from outside (a link or the loopback read). States derived from
-- the Workbench picture, health checks and ops reports are computed on every read and never stored here.
CREATE TABLE app_lage (
  app_id  TEXT NOT NULL,                     -- id of the app in the registry
  device  TEXT NOT NULL DEFAULT '',          -- device the state comes from, else empty
  user_id INTEGER NOT NULL DEFAULT 1,
  source  TEXT NOT NULL,                     -- link | loopback
  link_id TEXT,                              -- links.id when source is link, else NULL
  rev     TEXT,                              -- rev the app sent with it
  lage    TEXT NOT NULL,                     -- JSON of a cleaned state, never state off
  at      INTEGER NOT NULL,                  -- received at
  PRIMARY KEY (user_id, app_id, device)
);
CREATE INDEX idx_app_lage_link ON app_lage (link_id);

-- How often the state was asked for or shown, per local day.
CREATE TABLE zentrale_usage (
  user_id INTEGER NOT NULL DEFAULT 1,
  date    TEXT NOT NULL,                     -- local date YYYY-MM-DD
  lage    INTEGER NOT NULL DEFAULT 0,        -- state asked for or shown
  act     INTEGER NOT NULL DEFAULT 0,        -- acted on (counted from a later plan)
  open    INTEGER NOT NULL DEFAULT 0,        -- opened (counted from a later plan)
  PRIMARY KEY (user_id, date)
);
