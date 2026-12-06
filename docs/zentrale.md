# Zentrale 1.2.0

How Agentic OS collects the state ("Lage") of all apps into one picture and one sentence per venture. Provided by this
server as `app-link` 1.1.0 (what apps and nodes send, and the commands they pick up) and `zentrale` 1.2.0 (what the apps
read and trigger). Both contain 1.0.0 unchanged. Apps need no change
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
9. **The Zentrale runs nothing.** It never executes an action and never calls a computer. A command is picked up by a
   link (or handed to Hermes as an agent task) and is handed out at most once.
10. **No stage is skipped.** `read`, `internal`, `outward` and `critical` apply to every caller, Kevin included.
    `outward` waits for Kevin's yes; `critical` needs his typed yes and never runs over a link.
11. **No token in the log.** The `audit` log never holds a token, a code, a hash or a typed text; secrets in arguments
    are written as `[redacted]`.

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

The commands of `app-link` 1.1.0 are under [Commands](#commands).

| Call | |
|---|---|
| `PUT /api/link/snapshot` | the picture, at most 512 KB → `{ ok: true, apps, rejected: [{ id, reason }] }` |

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

The tool `lage` (risk read, one optional argument `app`) refreshes the loopback reads, counts once and returns a
brief: `{ at, waiting, ventures: [{ id, name, kind, state, line, since, waiting, running, worst, asks, tasks, overdue,
hours }] }`. One call is enough for the whole picture.

With `app` (an app's id or name; else the one app whose id or name contains the word, three letters or more) it
returns only that app, also when it is fine: `{ id, name, ventures, state, line, at, since, cards: [{ title, rows:
[{ label, value, percent, tone }] }], items: [{ title, level }] }`, at most 10 items, asks first. Cards lose their links,
items their detail and links; events are never in it. A `lokal` app gives `Stays on its computer` and nothing else.
An unknown app gives `{ error, apps: [{ id, name }] }` without the `lokal` ones. So "Gibt es neue Zimmer?" is answered
with the numbers the app itself reports. The instant command answers the question "how are things" in German and English
with fixed patterns, from that brief, without a model call.

## Commands

A command is one accepted call to run a declared action or open a declared view. It lives in the table `commands`
and has exactly one of eight states. No other state exists.

| State | Meaning | Becomes |
|---|---|---|
| `waiting` | waits for Kevin's yes | `ready` (yes), `rejected` (no), `expired` (`60 minutes` without a decision) |
| `ready` | may be picked up (`ready_at` set) | `sent`, or `expired` (`10 minutes` after `ready_at` without pickup) |
| `sent` | handed out once (`sent_at` set) | `done` (result ok true), `failed` (ok false), `unknown` (`3 minutes` after `sent_at` without a result) |
| `done` | finished, ok | final |
| `failed` | finished, not ok | final |
| `rejected` | Kevin said no | final |
| `expired` | not decided or not picked up in time | final |
| `unknown` | no result in time; the command is not repeated | final |

A command of stage `read` or `internal` is born `ready`; one of stage `outward` or `critical` is born `waiting`. For
target `hermes` there is no `unknown`: the end follows from the agent task. `rejected`, `expired`, `unknown`, `done`
and `failed` are final: nothing is repeated or made up later. Every move is one `UPDATE` that names the old state in
its condition, so it succeeds exactly once. A sweep moves due commands to `expired` or `unknown` and writes one `audit`
line per command (kind `expire`); it runs before every read, every handout and every result, on no schedule.

Every command carries the `rev` of the app's contract, runs at most once, and runs only if the app declares it.
Arguments are checked against the declared schema and passed one by one (argv), never put into a shell line. A
declared action is the only thing that runs; there is no "run this command".

### app-link 1.1.0 (token scope `link`)

`app-link` 1.1.0 is 1.0.0 (`PUT /api/link/snapshot`) and these two calls. Both sit behind `requireLink`. The link is
the row in `links` whose `id` is the token's device id; without it: 404 `Not a paired source`. Every call sets
`links.seen_at`.

| Call | |
|---|---|
| `GET /api/link/commands?wait=25` | → `{ commands: [{ id, app, kind, name, args, rev, by }] }` |
| `POST /api/link/commands/:id` | `{ ok: boolean, message: string }` → `{ ok: true }` |

**Pick up.** At most 10 commands in state `ready` for this link, oldest first, set to `sent` in one transaction
(`sent_to` is the link's id) and never handed out again. A link of kind `node` gets commands with target `node` and
`device` equal to its `source_id`; a link of kind `app` gets commands with target `app` and `app` equal to its
`source_id`. With none, the call holds the request for at most `min(wait, 25)` seconds and answers as soon as one is
ready. Without `wait` it is 25; with `wait=0` it answers at once.

**Result.** The body is at most 8 KB. Answers:

| Status | Text | When |
|---|---|---|
| 400 | `result: <reason>` | the body is wrong, or `message` is longer than 500 characters |
| 404 | `No such command` | unknown id, or a command that was not handed to this link |
| 409 | `Command is <status>` | the command is not `sent` |
| 200 | `{ ok: true }` | the command becomes `done` or `failed` |

`message` is cleaned (control characters out, white space to one space) and is not stored for an app with data class
`lokal`. It is text from another machine: shown, never followed.

```json
{ "commands": [{ "id": "cmd_0123456789abcdef01234567", "app": "desk-tool", "kind": "action", "name": "sync",
                 "args": { "mode": "fast" }, "rev": "desk-tool012", "by": "lina" }] }
```

## Act and open

**Who triggers.** The caller is `kevin`, `lina`, `hermes`, `orch` or the id of an app. A token with scope `full`
(Kevin's apps, the master token) is `kevin`; scope `ops` is `hermes`; any other token is no caller: 401
`Unauthorized` without a valid token, 403 `This token cannot call actions`. `lina` is never a token: only Lina's tools
call `act` and `openView` inside the server. A `caller` field in a request is never read. Until the grants layer is
built, both routes accept only scope `full` and refuse every other caller with `no grant`.

**Routes** (body at most 16 KB):

| Call | Body |
|---|---|
| `POST /api/zentrale/act` | `{ app, action, args, device? }` |
| `POST /api/zentrale/open` | `{ app, view, device? }` |

`mayCall` and `mayOpen` follow the rules in `scripts/rules.mjs` in the hub; if the hub changes the rule, the Zentrale
must follow. They read the registry and give `{ allowed, risk, reason }`. Unknown things are not allowed (`unknown
app`, `unknown action`, `unknown view`); a view has stage `read`. Kevin needs no grant, but his stage applies. For
everyone else: `critical is never granted`; otherwise a grant with `to` equal to the caller must cover the app (equal
or `*`) and name the action (or `*`) at most up to `max_risk`; for a view any grant for the app is enough; else `no
grant`. An empty registry allows nothing.

**The ten checks**, in this order. The first failure counts and its reason is written exactly:

| Step | Status | reason |
|---|---|---|
| 1. Shape: `app` and `action` match `/^[a-z0-9][a-z0-9_-]{0,59}$/`, `args` is a plain object with at most 20 values (string up to 500 characters, finite number or boolean), `device` is absent or a string up to 60 characters | 400 | `malformed request` (no `audit` line) |
| 2. Registry loaded (`rev` is not null) | 503 | `registry not loaded` |
| 3. App known | 404 | `unknown app` |
| 4. Action known (view: `unknown view`) | 404 | `unknown action` |
| 5. App with data class `lokal` (only actions) | 422 | `lokal apps only open views` |
| 6. Right (`mayCall`, view: `mayOpen`) | 403 | the reason of `mayCall`: `no grant` or `critical is never granted` |
| 7. Arguments against the declared `args` (only actions) | 422 | `undeclared argument <n>`, `missing argument <n>`, `argument <n> is not a <type>` (string, number, boolean), `argument <n> is not one of its values`, `argument <n> looks like a secret` |
| 8. Target and way | see below | see below |
| 9. `critical` with target `node` or `app` (only actions) | 422 | `critical actions do not run over a link yet` |
| 10. Already 50 commands in `waiting`, `ready` or `sent` | 429 | `too many open commands` |

Then the command is made with the app's `rev` and `by` equal to the caller. A view has no arguments and stage `read`.

**Target and way**, in this order:

1. An action of an app that has a paired link of kind `app`: target `app`, device empty; a `device` in the call does
   not count.
2. Otherwise the device. Candidates are `on` of the action or view, else `on` of the app; a view with no `on` at all
   gets every device of the registry with status active. With a `device` in the call only that one counts; if it is
   not among the candidates: 422 `not available on <device>`. Without it, the first reachable candidate counts, else
   the first. The own device is always reachable; another one only if its link of kind `node` had contact in the last
   `3 minutes`. No candidates: 422 `no device to run on`.
3. If the device is the Zentrale's own: target `hermes`.
4. Otherwise target `node`. No link of kind `node` for the device: 409 `<device> has no link`. A paired but silent
   device still gets the command, which expires after `10 minutes`; the answer then has `online` false.

**The way over Hermes.** The contract has no `via`; target `hermes` applies when the device is the Zentrale's own. The
action's `run` (plain argv or the `linux` variant) must then be `['agent-ops', <verb>, <arg> …]` with a verb from
`READ_VERBS` or `WRITE_VERBS` (`server/src/routes/tasks.js`) and at most 6 more elements; otherwise 422
`no way to run this on the server`. A placeholder `{name}` is replaced by the checked argument, and every element must then match
`/^[A-Za-z0-9_.:@/-]{1,120}$/`, otherwise 422 `argument <n> is not safe for the server`. `{uid}` and `{home}` are
filled only by a node, so with them it is `no way to run this on the server`. A view on the own device: 422
`no way to open this on the server`. `dispatch` takes a `ready` command with target `hermes` and creates the agent task
`server-op` (title the action's label, params `{ verb, args }`, reason `confirm` or label), then sets `task_id` and
`sent`. If the task then waits for Hermes's own approval (a write verb): when the command came through Kevin's yes the
Zentrale approves it in the same step; otherwise it stays open, `approval_id` is set and the answer is `waiting` with
`apr_…`. The sweep reads the task of a `sent` command: `done` becomes `done`; `failed`, `cancelled`, `rejected` and
`expired` become `failed`; `message` is its result (500 characters).

**Stages.** `read` and `internal`: the command is born `ready` (for Hermes `dispatch` runs at once). `outward`: born
`waiting`, runs only after Kevin's yes. `critical`: never over a link (check 9, Kevin is not asked); over Hermes it is
born `waiting` and only a typed yes counts. This holds for every caller, `kevin` too.

**Answer.** Both routes return `{ status, command, approval, reason, risk, device, online, task }`:

- `sent` (200): accepted and ready to be picked up, or handed to Hermes. `command` is the id; `approval` and `reason`
  are null.
- `waiting` (202): `command` is the id; `approval` is the id under which Kevin decides in the list (the command's, or
  `apr_…` when Hermes's own approval waits).
- `refused` (the status of the check): `command` and `approval` are null, `reason` is set, and `error` repeats it.
- `task` is the id of the agent task for target `hermes`, else null.

Every call after step 1 writes exactly one `audit` line.

```json
{ "status": "sent", "command": "cmd_0123456789abcdef01234567", "approval": null, "reason": null,
  "risk": "internal", "device": "box-one", "online": true, "task": null }
```

```json
{ "status": "waiting", "command": "cmd_89abcdef0123456789abcdef", "approval": "cmd_89abcdef0123456789abcdef", "reason": null,
  "risk": "outward", "device": "", "online": true, "task": null }
```

```json
{ "status": "refused", "command": null, "approval": null, "reason": "no grant", "error": "no grant",
  "risk": "outward", "device": null, "online": null, "task": null }
```

## Waiting list and decisions

`GET /api/zentrale/waiting` (app token) answers `{ at, items, counts: { hub, lina, workbench, command, app } }`.
Every item has the same shape: `{ id, source, app, title, detail, risk, by, at, expiresAt, href, options: [{ id,
label, style, yes, text, confirm }] }`; what a source lacks is null, `options` then `[]`. The id is the source's, its
prefix shows it:

| Source | Id | From |
|---|---|---|
| `hub` | `apr_…` | `pendingApprovals()`; title `Approve: <verb> <args>` or the title of the task the approval belongs to; stage `outward` |
| `lina` | `act_…` | `pendingActions()`; title is the summary, detail the preview; stage `outward` |
| `workbench` | `wbk_…` | `workbenchControl(now).items` with level `ask`, with options and no decision on its way; options unchanged |
| `command` | `cmd_…` | commands in `waiting`; title `<App>: <label>`; detail is the action's `confirm`, then the arguments as `name=value`; `expiresAt` is `created_at` plus `60 minutes` |
| `app` | `zli_…` | items from the Lage with level `ask`; no options, but an `href` |

`hub`, `lina` and `command` have the options `approve` (`Approve`, style `primary`, `yes` true, `text` `none`) and
`reject` (`Reject`, style `danger`, `text` `none`). For `critical`, `approve` has `text` `required`, `yes` false and
`confirm` `Type <id> to approve`. Newest first, at most 100. No token is in the answer.

`POST /api/zentrale/waiting/:id/decide` with `{ option, text? }` (app token, body at most 16 KB, `text` at most 2000
characters) calls the existing path of the source by the prefix: `apr_` `decideApproval`, `act_` `decideAction`, `wbk_`
`decideItem`, `cmd_` `decideCommand`. The result is what the source returns: `200 { ok: true, id, source, result }`.

| Status | Text |
|---|---|
| 409 | `Decide this in the app itself` (an `zli_` id) |
| 404 | `Nothing waiting with this id` |
| 400 | `No such option` (`apr_`, `act_` and `cmd_` know only `approve` and `reject`) |
| 409 | `Command is <status>` (a command that is not `waiting`) |
| 403 | `A critical action needs a typed yes` (a spoken yes for a `critical` command) |
| 409 | `Too late for a spoken yes. Decide it in Needs you.` |
| 403 | `Type <id> to approve` (`critical` without the exact typed id of the action) |

An error of the source passes through with its status and text; if `decideAction` returns `{ error }` it is a 409 with
that text. A spoken yes or no counts only if the stage is `outward`, the command's `by` is `lina`, and it is at most
`120 seconds` old (from `created_at`); it comes only from the fixed words of the voice path, with `by` `lina-voice`,
never from the model. A `critical` approve needs `how` typed, a token with scope `full` and a paired device (not
`master`), and `text` exactly equal to the id of the action. `approve` sets `ready` and, for target `hermes`, calls
`dispatch`; `reject` sets `rejected`. The existing routes for approvals, agent actions and the Workbench, and Lina's
tool `decide_approval`, stay beside it as they are.

## Audit

Every call to `act` or `open` after check 1, every decision, every result and every expiry writes one line to the table
`audit`: `{ id, at, kind, caller, how, app, name, risk, device, outcome, reason, args, ref, message }`. `kind` is `act`,
`open`, `decide`, `result` or `expire`. `outcome` is `sent`, `waiting`, `refused`, `approved`, `rejected`, `done`,
`failed`, `expired` or `unknown`. `ref` is the id of the command or item. A token, a code, a hash or a typed text is
never written. `args` are cleaned: strings are cut to 80 characters and whatever looks secret becomes `[redacted]`. A
name matching `token|secret|passw|api_?key|auth|cookie|bearer` (any case) looks secret, so does a value that starts
with `aos1.`, `sk-`, `ghp_`, `gho_`, `xox` or `Bearer `, or that is 32 or more characters of `[A-Za-z0-9+/_=-]` without
white space. `message` (at most 200 characters) is kept only for apps with data class `offen`; for `privat` and `lokal`
it stays null.

`GET /api/zentrale/audit?limit=50&before=<id>` (app token) answers `{ lines: [...] }`, newest first, `limit` at most
200. Lines are never changed or deleted, and no route writes to the log.

## Counter, feed and push

- **Counter.** `act` counts once per call with status `sent` or `waiting` and caller `kevin` or `lina` (`zentrale_usage.act`);
  `open` counts the same way (`zentrale_usage.open`). `refused` and other callers do not count.
- **Feed.** When a command becomes `done`, `failed`, `expired` or `unknown`, exactly one feed entry is made (source
  `zentrale`, title `<App> · <label>: done|failed|expired|no answer`, level good for `done`, else warn, url `#/needs`,
  ref `zc:<id>`). The text of a result is never in the feed.
- **Push.** Only when a command is born `waiting` and the caller is neither `kevin` nor `lina`. For data class `offen`
  the title is `Approve: <App> · <label>` and the body the `confirm` or the label; for `privat` the title is `<App>:
  something needs you` and the body `Open Needs you to decide.` Results, expiries and refusals never push. A failure of
  the push or the feed does not stop the call.

## Speaker's computer

A view that Kevin opens opens on the computer he sits at. `server/src/zentrale/speaker.js` holds the pure functions;
the rule applies only to sentences from Kevin, by voice or chat.

- **`devices.hub_device`** (migration 0021) is the registry name of the computer a paired desktop app runs on, `null`
  when it never reported. The app reports itself at every start with `PUT /api/devices/self { hostname, os }`
  (`hostname` a string of 1 to 253 characters, `os` a string of up to 20). The node's `os`, `hostnames`,
  `tailnet_name` and `name` are matched without case, with and without the domain. Each call overwrites the old
  value; the answer is `200 { ok: true, hub_device }`. Errors: `403` `The master token is no device`; `400`
  `hostname and os are required`; `503` `registry not loaded`; `422` `no device matches hostname <hostname>`.
  `GET /api/devices` returns `hub_device` per device.
- **The hint `computer`.** The push-to-talk window sends `computer` (query parameter) with every sentence, so two
  computers with one token do not switch each other. The speaker of a sentence is: (1) `computer`, when it is a
  registry device with status `active`; (2) else `hub_device` of the paired device; (3) else none (master token,
  phone, never reported). The speaker is set only around the Lina turn routes under `/voice` and `/agent/chat`; no
  other route, job or Hermes order has one.
- **The rule.** Only for `open`, only without `device`, only in Kevin's sentences by voice and chat: the target is the
  speaker's computer when it is one of the candidates, else the first reachable candidate, else the first candidate.
  The speaker's computer counts even when its node is not reachable: the command is born with `online` false and
  expires after 10 minutes like any other. A `device` in the call always goes first. `kind` `action` is unchanged,
  and `POST /api/zentrale/open` with a token has no speaker and chooses as before.
- **A computer in the sentence.** A sentence that ends with `auf|am|an|im|on|at`, an optional article (`dem`, `den`,
  `der`, `meinem`, `meinen`, `the`, `my`) and one word names a computer. Among active devices the word is (1) the
  device name, (2) else one piece of the name split at `-`, (3) else `mac` or `macbook` for the one macOS device,
  `pc` or `windows` for the one Windows device. Two or more matches in one step mean no computer. The reply names it
  with `the Mac`, `the laptop` or `the PC` (`dem Mac`, `dem Laptop`, `dem PC` in German), else the device name.

## Venture page and work layouts

Plan VEN gives every venture a page and lets a work layout open all its views on the computer Kevin sits at. The page
and the layout come only from the registry and the state; no code knows an app by name. Texts from the registry
(view, layout and app labels) are data and never choose a layout, a computer or an action.

- **`GET /api/zentrale/venture/:id?computer=&seen=1`** (app token) answers one venture: its name, its apps with their
  state, actions and views, its work layouts, and `here`, the computer the page is read from (`computer`, when it is a
  registry device with status `active`, else the paired device's `hub_device`, else `null`). The page reads only the
  registry and the state: no answer contains the `run` of an action or the address (`open`) of a view. An unknown venture
  is `404`, an unloaded registry `503` `registry not loaded`.
- **`POST /api/zentrale/layout { venture, layout?, device? }`** (full or ops token, like `act` and `open`) opens the
  views of a work layout, one `open` call each, and answers
  `{ ok, venture: { id, name }, layout: { id, label }, device, opened: [...], skipped: [...] }`. Without `layout` the
  venture's first layout is used. The target is `device` when named, else the speaker's computer, else `route()`
  chooses per view as before. Errors: `400` `malformed request`, `503` `registry not loaded`, `404` `unknown venture`,
  `404` `unknown layout`, `404` `no layout` (no layout named and the venture has none), `422` `unknown device <d>`
  (neither empty nor the name of an active device).
- **`skipped`** is a list of `{ app, view, label, reason }`. An entry that is not `app/view` (lower case letters,
  digits, `-` and `_`, up to 60 characters each) is skipped with `malformed view` and `app` and `view` `null`; a pair
  that came before falls away silently. The reasons are: `unknown view` (app or view not in the registry), the reason
  of the grant check when the caller may not open it, `not on <device>` (a device was chosen and the view does not run
  there), and `more than 12 views` (at most 12 views are opened per layout).
- **The rule.** A layout goes to the named computer (`device` in the call or in the sentence), else to the speaker's
  computer (the sentence's speaker, or the tapping device's `hub_device`), else `route()` chooses per view. A view
  that does not exist on the target is skipped and named, never redirected to another computer. Actions are
  unchanged: a button for an action sends no `device`.
- **The instant command** `open <venture> for work` (German `öffne <Venture> zum Arbeiten`) opens the first layout of
  that venture, with a computer in the sentence as `on the PC` or `auf dem PC`.
- **Windows are opened, never placed.** A layout is a sequence of `open` commands: no monitor, no position and no size.

These two routes are zentrale 1.2.0.

## A working day

The six sentences of a working day, as Kevin says them in general form, and the way each one takes. Every path is one
that exists above; nothing here is new.

| Sentence | Way |
|---|---|
| "How is the situation?" | The instant command of the Lage answers without the model; the apps read `GET /api/zentrale/lage?seen=1`. |
| "Open Nest for work." | The instant command `open <venture> for work` or `POST /api/zentrale/layout` opens the first work layout on the speaker's computer. |
| "Render the video again, ready for the rehearsal." | The tool `act` or `POST /api/zentrale/act`. An `internal` action runs; the message `done` comes into the feed. |
| "Stop the video." | An `outward` action waits in Needs you for the spoken yes (at most 120 seconds old) or `POST /api/zentrale/waiting/:id/decide`. |
| "Are there new rooms?" | A question to an app is answered from its Lage and the venture page; the view opens with `POST /api/zentrale/open`. |
| A new app, without code | Only through the registry; see the top of this page. |

### A computer that is off

A command for a computer that is off goes to `sent` with `online` `false`. It runs when the computer is back within
10 minutes, otherwise it becomes `expired`. Needs you and the audit log show both.

### Revoking a link

`DELETE /api/links/:id` revokes a link (in the app under Ventures › Sources). Every later request with its token gets
`401`. A poll that is already waiting (up to 25 seconds, `wait=25`) ends at once with no commands, and a poll that
began before the revoke is never handed a command afterwards: the server checks that the link still exists before it
hands anything out. A command that becomes ready for that computer stays `ready` for another live link of it, or
expires.

### Usage

`GET /api/zentrale/usage?days=7` counts `lage`, `act` and `open` calls. It is a report, not a limit; nothing stops
because of the numbers.

### What stays from before

`HUB_PROJECTS` is gone, and so is the old fetch of the Workbench over the tailnet (the file
`server/src/routes/workbench.js`, the routes `GET /api/workbench/sessions` and `GET /api/workbench/plans`, configured by
`WORKBENCH_URL` and `WORKBENCH_TOKEN`). Every reader now uses the Workbench link (`workbenchControl`,
docs/workbench-link.md): Lina's tool `workbench_status`, her snapshot (`linaSnapshot`), the watch that turns session
changes into feed entries (`watchWorkbench`) and the Workbench panel of the Plan page. The server no longer reads
`WORKBENCH_URL` or `WORKBENCH_TOKEN`; they can be removed from the server's `.env`. The browser link to the Workbench
(`WORKBENCH_URL` in the app's views) is a link for the device, not a fetch of the server, and stays.

## Tables (migrations 0019, 0020 and 0021)

| Table | Holds |
|---|---|
| `links` | one row per paired link: `id` (the token's device id), `user_id`, `name`, `kind`, `source_id`, `seen_at`, `snapshot_at`, `created_at` |
| `app_lage` | the newest state from outside per `(user_id, app_id, device)`: `source` (link or loopback), `link_id`, `rev`, `lage` (JSON), `at` |
| `zentrale_usage` | per `(user_id, date)`: `lage`, `act`, `open` counters |
| `commands` | one row per accepted command (migration 0020): `id` (`cmd_` and 24 hex characters), `user_id`, `app`, `kind` (`action` or `open`), `name`, `args` (JSON), `rev`, `by`, `risk`, `target` (`node`, `app` or `hermes`), `device`, `status`, `decided_by`, `decided_how` (`typed` or `word`), `decided_at`, `ready_at`, `sent_at`, `sent_to` (`links.id`), `finished_at`, `ok`, `message`, `task_id`, `approval_id`, `created_at` |
| `audit` | the log (migration 0020): `id`, `user_id`, `at`, `kind`, `caller`, `how`, `app`, `name`, `risk`, `device`, `outcome`, `reason`, `args`, `ref`, `message`; indexes on `commands` `(target, device, status)` and `(status, created_at)`, on `audit` `(at)` |

`devices.hub_device` (migration 0021) is a nullable `TEXT` column on the existing `devices` table.

States from `workbench-link`, `health` and `ops-reports` are derived on each read and never stored. Every table keeps
`user_id`. The registry itself is pulled from the hub repo with the other hub files and kept in
`DATA_DIR/zentrale-registry.json`; a broken pull keeps the last good one.
