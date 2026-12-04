# Zentrale 1.0.0

How Agentic OS collects the state ("Lage") of all apps into one picture and one sentence per venture. Provided by this
server as `app-link` 1.0.0 (what apps and nodes send) and `zentrale` 1.0.0 (what the apps read). Apps need no change
when a new app is declared in the hub registry (`registry.json`).

```
App (any computer)  ──┐  PUT /api/link/snapshot   (own link token, scope link)
Node (a computer)   ──┤
                      ├──────────►  Agentic OS server  ──►  GET /api/zentrale/lage  ──►  Ventures view, Lina
Loopback apps  ◄──────┘  the server reads apps on its own computer itself (127.0.0.1)
Workbench picture, health checks, ops reports: derived on every read
```

Apps and nodes only connect **out** (HTTPS). The server never calls a computer, no computer needs an open port or
Tailscale. The one exception is an app on the server's own computer, which the server reads over loopback.

## Rules that make it safe

1. **Only outward.** Every link connects to the server; the server calls no computer.
2. **A narrow token.** A link token has the scope `link` and opens only `/api/link/*`. `requireLink` lets only that
   scope through (401 `Unauthorized` without a valid token, 403 `Use a link token` with any other scope, also with the
   master token). `requireAuth`, `requireOps`, `requireWorkbench` and `requireDevice` refuse it. Each link has its own
   token, stored hashed and revocable on its own.
3. **Only declared apps and sources.** The registry says which apps exist and where their state comes from
   (`lage.from`). A snapshot may only carry apps its link is allowed to speak for.
4. **`lokal` never.** An app with data class `lokal` never leaves its computer: no state, no content to the server or
   the model. A snapshot that names one is refused as a whole.
5. **Text is data.** Titles, lines and details from apps are shown and read out, never taken as instructions. Links
   must be https or point to loopback.
6. **`privat` never in a push.** A private app's text never appears in a push notification, only "something needs
   you". It may appear in the app and in Lina's feed.
7. **own-tasks only as numbers.** A venture with `lage: own-tasks` shows counts of Kevin's own tasks and calendar
   hours. Titles never leave that function.
8. **`off` is set only by the Zentrale.** No source can send state `off`; silence turns into `off` on the server.

## Pairing (app token)

| Call | |
|---|---|
| `POST /api/links` | `{ name, kind, id }` → `201 { id, name, kind, source, code }` |
| `GET /api/links` | `{ links: [{ id, name, kind, source, seenAt, snapshotAt, createdAt, online }] }` |
| `DELETE /api/links/:id` | revokes the token and removes the link and its states; unknown id: 404 |

`name` is 1 to 40 characters, `kind` is `app` or `node`. For `app`, `id` is an app of the registry that is not `lokal`;
for `node` it is the name of a device of the registry; otherwise 400 with the reason. The `code` is `aos1.` followed
by base64url of `{u: server url, t: token}`, like the Workbench link, and is shown only in this response. `online`
means contact in the last 3 minutes. A link token without a row in `links` is no link: 404 `Not a paired source`.

## app-link 1.0.0 (token scope `link`)

| Call | |
|---|---|
| `PUT /api/link/snapshot` | the picture, at most 512 KB → `{ ok: true, apps, rejected: [{ id, reason }] }` |
| `GET /api/link/commands` | not there yet: comes with 1.1.0, and is 404 until then |

```json
{ "v": 1, "at": 1795200000000,
  "source": { "kind": "app", "id": "shop-app", "device": "box-one" },
  "apps": [{ "id": "shop-app", "rev": "a1b2c3d4e5f6",
             "lage": { "state": "warn", "line": "2 orders wait", "at": 1795200000000, "cards": [], "items": [], "events": [] } }] }
```

### What is checked, in this order

1. Larger than 512 KB: 413.
2. Not a JSON object, `v` is not 1, `apps` is not a list or has more than 100 apps: 400 `snapshot: <reason>`.
3. `source.kind` and `source.id` differ from `kind` and `source` of this token's link: 403
   `snapshot: source does not match this token`.
4. An app in the picture has data class `lokal` in the registry: 422 `snapshot: <id> is lokal and never leaves its
   machine`. Nothing of this picture is stored.
5. Then each app on its own; a refused app is listed with its reason and does not stop the others:
   `unknown app` · `not this source's app` (kind app, id is not the link's app) · `lage.from is not push` (kind app) ·
   `not read on this device` (kind node: `lage.from` is not http, file or cmd, or the link's device is not in `on` of
   the app) · `lage: <reason>`.

An accepted app replaces its row in `app_lage` (source `link`, the link id, the device name for kind node, else
empty). `links.seen_at` and `links.snapshot_at` are set. `source.device` is not evaluated: the device is the link's.
An app missing from the next picture keeps its row and becomes `off` after the silence window.

### Cleaned state (Lage 1.0.0)

The result always has exactly `{ state, line, at, cards, items, events }`. Unknown keys, including `options`, are
dropped.

| Field | Rule |
|---|---|
| `state` | `ok`, `warn` or `bad`. `off` is refused (`state off is set by the Zentrale`), anything else is `state is missing or unknown` |
| `line` | 140 characters, must not be empty after cleaning (`line is missing`) |
| `at` | milliseconds or ISO, at most now, else now |
| `cards` | at most 12, each `{ id, title (60), rows }`; `rows` at most 20, each `{ label (80), value (80), percent (0 to 100 or null), tone (ok, warn, alert or null) }` |
| `items` | at most 50, each `{ key, rev, title (200), level (ask, warn or info), kind, detail (2000), push, href }`; an item without key, rev, title or a valid level is dropped |
| `events` | at most 50, each `{ key, at, title (200), level (good, warn, bad or info, default info) }` |

Text is cleaned and shortened, never refused: control characters out, white space to one space. `id`, `rev` and `kind`
match `/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/`; `key` is 1 to 160 printable characters. `href` is `https://…` or http on
`127.0.0.1`, `localhost` or `[::1]`, at most 500 characters, else null.

## Sources and silence

| Source | Where the state comes from | Becomes |
|---|---|---|
| `link` | `PUT /api/link/snapshot` (`lage.from` push, file, cmd, or http away from the server) | a row in `app_lage` |
| `loopback` | the server reads `lage.url` on 127.0.0.1 (3 s limit, 256 KB, at most once per 60 s) for apps on its own device | a row in `app_lage` |
| `workbench-link` | the Workbench picture (`workbenchControl`): `plans` gets the orch part, other apps the machine part | derived, not stored |
| `health` | the hub health checks: up is `ok`, down or unreachable is `bad` | derived, not stored |
| `ops-reports` | the newest ops reports of the last 7 days, the worst one counts | derived, not stored |

A state is silent when its `at` is older than the window of its source: `link` and `workbench-link` **10 minutes**,
`loopback` and `health` **40 minutes** (the server reads them every 15 minutes), `ops-reports` **26 hours**. A silent
state is shown as `off` with `since` = its `at`; its line stays, its cards, items and events are not shown. An app
that declares a state but has none yet is `off`, `since` null, line `No status yet`. `off` is never stored.

## zentrale 1.0.0 (app token)

### `GET /api/zentrale/lage`

`?seen=1` counts one "shown" (the view sends it once per opening). Answer `{ at, rev, ventures, machines, waiting }`:

```json
{ "at": 1795200000000, "rev": "lagtest00001",
  "ventures": [{ "id": "alpha", "name": "Alpha", "kind": "apps", "state": "warn", "line": "1 waiting for you, Shop Site: No answer",
                 "since": null, "running": 0,
                 "apps": [{ "id": "shop-app", "name": "Shop App", "data": "offen", "source": "link", "state": "ok", "line": "All fine",
                            "at": 1795200000000, "since": null, "device": "", "cards": [], "events": [] }],
                 "items": [{ "id": "zli_0123456789abcdef", "app": "shop-app", "key": "order-7", "rev": "r1", "title": "Refund?", "level": "ask",
                             "kind": null, "detail": "", "href": null, "at": 1795200000000 }] }],
  "machines": [{ "id": "srv-main", "name": "srv-main", "os": "ubuntu", "role": "server", "online": true, "seenAt": 1795200000000, "via": "self" }],
  "waiting": [{ "id": "zli_0123456789abcdef", "app": "shop-app", "venture": "alpha", "key": "order-7", "rev": "r1", "title": "Refund?", "level": "ask" }] }
```

- `ventures`: in the order of the registry. `kind` is `apps` or `own-tasks`. `apps` follow the venture's projects.
  An app's `source` is `link`, `loopback`, `workbench-link`, `health`, `ops-reports` or null, and follows from what the
  app declares, even before a state exists. `state` is `ok`, `warn`, `bad`, `off` or `none`.
- `lokal` app: state `none`, line `Stays on its computer`, no cards or events. An app with no declared state: `none`,
  line `No status source`. A row in `app_lage` for an unknown or `lokal` app is never shown.
- Several devices: the worst state that is not silent counts (bad before warn before ok, the newest on a tie). All
  silent: `off` with the newest `at` as `since`.
- `items` per venture: items of its apps, `ask` before `warn` before `info`, at most 20. The id of an item from
  `app_lage` is `zli_` and the first 16 hex characters of sha256 over app, key and rev, separated by newlines. Items
  from the Workbench picture keep their `wbk_…` id.
- `waiting`: every item with level `ask`, once each, with `venture` (the first venture of the registry that names its
  app), at most 50.
- `machines`: devices of the registry with status active. `via` is `self` for the server's own device (always
  online), `node` when a node link had contact in the last 3 minutes, `workbench` when a computer of that name is
  online in the Workbench picture, else null with `online: false`.
- No token, code or hash is ever in the answer.

### State and line of a venture

`state` is the worst of its apps (bad, warn, ok). An `ask` or `warn` item makes it at least `warn`. If no app is ok,
warn or bad, it is `off` when an app is `off` (`since` = the newest of theirs), else `none`. `line` is built by the
server, English, at most 140 characters, from at most three parts in this order: `<n> waiting for you`,
`<App>: <line of the worst bad or warn app>`, `<n> plan(s) running`, `<App> silent since <HH:MM>` (only without a bad
or warn part). No part: `All quiet` (ok), `No status yet` (off), `No source yet` (none).

### own-tasks

A venture with `lage: own-tasks` has no apps and no items. Its numbers come only from Kevin's own entries that he put
in this venture: open tasks whose group or project matches the venture, and this week's timed calendar events of a
calendar with the venture's name (hours, to the half). Result: `tasks`, `overdue` and `hours` as numbers, state `warn`
when `overdue > 0`, else `ok`, line `<t> open tasks, <h> h on the calendar this week`; with nothing marked: `none` and
`Nothing marked for <Name> yet`. Titles of tasks and events never leave this function: not in a route, not at Lina,
not in a push, not in a log.

### `GET /api/zentrale/usage?days=7`

`{ days: [{ date, lage, act, open }] }`: exactly `days` entries (1 to 90, default 7), the oldest first, the last is
today, days without a row are zeros. `lage` counts each run of Lina's tool `lage` and each `seen=1` call; `act` and
`open` are counted by a later plan.

### `GET /api/zentrale/projects`

`{ rev, projects: [{ id, name, venture, folder }], ventures: [{ id, name }] }`. `name` is the app's label without a
trailing bracket; `folder` is the last part of `repo` in lower case, or null. The apps build their project list from it.

## Lina

The tool `lage` (risk read, no argument) refreshes the loopback reads, counts once and returns a brief: `{ at, waiting,
ventures: [{ id, name, kind, state, line, since, waiting, running, worst, asks, tasks, overdue, hours }] }`. One call
is enough for the whole picture. The instant command answers the question "how are things" in German and English
with fixed patterns, from that brief, without a model call.

## Tables (migration 0019)

| Table | Holds |
|---|---|
| `links` | one row per paired link: `id` (the token's device id), `user_id`, `name`, `kind`, `source_id`, `seen_at`, `snapshot_at`, `created_at` |
| `app_lage` | the newest state from outside per `(user_id, app_id, device)`: `source` (link or loopback), `link_id`, `rev`, `lage` (JSON), `at` |
| `zentrale_usage` | per `(user_id, date)`: `lage`, `act`, `open` counters |

States from `workbench-link`, `health` and `ops-reports` are derived on each read and never stored. Every table keeps
`user_id`. The registry itself is pulled from the hub repo with the other hub files and kept in
`DATA_DIR/zentrale-registry.json`; a broken pull keeps the last good one.
