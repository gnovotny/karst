# Accounts

## Scope

`@karst/auth` is one better-auth instance per project, loaded only with `auth.enabled: true`. It is a
leaf of the package graph: it takes plain values and returns `Response`s. The library reads
`BETTER_AUTH_*` and a few URL names from the environment (`library-environment.ts`), and they override
the settings below on every request. `openProjectAuth` removes them from its thread's `process.env`
before its first import of the library. With auth enabled, each host launch also builds the child's
inherited environment and the pages' `PUBLIC_` environment without them (`withoutLibraryEnvironment`,
`launchEnvironmentsOf`), whichever thread launches it; a project `.env` value of one still reaches both.

Owns the account store, sign-in, sign-up, invites, the operations behind an admin's account routes, the sign-in page and the session read. The gateway mounts
it, states the user to the host child ([Client delivery: Gateway](client-delivery.md#gateway)) and holds
routes for a signed-in account or a platform role ([Gate](#gate)); [Project: Configuration](project.md#configuration) owns the `auth`
block. Enabling auth makes [access rules](access-rules.md) bind application paths; nothing here binds a non-author's program's reach yet. The application's own identity
tables are a separate surface ([Data: End-user identity](data.md#end-user-identity)).
Sources: `packages/auth/src/`, `packages/project-service/src/project-auth-module.ts`, `project-auth-start.ts`,
`project-route-gate.ts` and `project-accounts-route.ts`, and `packages/helm/src/accounts-protocol.ts`.

## Contract

### Mount and start

With auth enabled, the service generates its assertion key before it composes the lifecycle, because
every launch's payload carries the public half. Authoring generates it (`createUserAssertionKey`:
the Ed25519 seed and the project instance id, under the mutation lease) and hands serving that key
as data with `listen` (`ServingPortsV1.listen`); each side builds its own signer from it
(`userAssertionSignerFromKey`, the public half derived from the seed), so both mint identical tokens,
and serving keeps only its signer. The key stays in the service's memory: no log, file, event or HTTP
response carries it, and its `toJSON` and `util.inspect` print a placeholder. The service opens auth before the browser port listens
(`project-auth-start.ts`) and closes it after the listener on every path; with auth disabled nothing loads,
the key's module and the route table included. A store or module failure ends `karst start` with KST_ACCOUNT_STORE_UNAVAILABLE. After its Host
and Origin guard and before any phase check, the gateway hands `/__karst/sign-in` and `/__karst/auth/*`, the
user tag's read apart ([Main path](#main-path)), to `handle` with the socket's address, and a `POST` there needs a same-origin `Origin`. `karst start` prints
two lines inside the startup block (`projectAuthStartupLines`, `project-auth-start.ts`): that auth gates
Helm, chats and control routes by role; that access rules bind application paths on the collections that declare
`access`, and a collection with no `access` stays open to every caller, signed out included, followed by the accepted
project's collections (`no access:` the first 20 names of those with no `access` and a count of the rest, then how many
declare `access`; `every collection declares access (<n>)`; `no collections` when it has none; `collections could
not be read` when its publication is absent or does not read). A third line appears with auth enabled when an accepted rule names a role `auth.roles` does not list: it
names each such role and the rule's location (`acceptedRulesUnheldRoles`), and says nobody holds it, so that rule
admits no one until the list names it. The terminal lines read the accepted publication once, at start, so an edit
after start changes them only at the next start. The optional `auth` field of the settings snapshot
(`SettingsAuthStatusV1`), present with auth enabled only, carries the same two lines as fixed text with no names, and
`collections`: `{open, ruled}`, the first 200 names of the collections with no `access` and how many declare it
(null when unread), with `omitted`, the count of names left out. Each settings read takes the accepted publication
as it is then, so Helm shows a rule or a new collection after the edit is accepted, with no restart. With auth disabled
the snapshot and the terminal carry nothing of the two. The agent is taught end-user auth with auth enabled
(`authEnabled`, [Authoring surface](authoring-surface.md)). With auth enabled its project facts also carry one line naming the
collections with no `access`, from the same listing and cap as Helm's (the first 200 names, `, and <n> more` for the rest), saying that
every caller, signed out included, can read and write them on application paths; the runtime reads the accepted snapshot at each
attach, so an edit shows at the next attach and nothing is pushed to an attached agent. The line is absent with auth disabled and when
every collection declares `access`.
While no admin exists it also prints `admin link: <origin><path>`, fresh each start: the advertised
origin, else a specific `--host` address, else loopback. Status, control, activity and `.karst/logs` carry
neither the link nor a mailed code. `.env`, not the process environment, holds `KARST_AUTH_SMTP_USER` and
`KARST_AUTH_SMTP_PASSWORD` (optional as a pair) and `KARST_AUTH_OIDC_<ID>_CLIENT_SECRET` (`<ID>`: the
provider id uppercased, `-` as `_`); an empty value counts as unset, and a missing secret or one SMTP name alone refuses KST_AUTH_CREDENTIAL_MISSING.

### Main path

With auth enabled or disabled, the gateway's `handle` first removes a client's `x-karst-user`, rebuilding the
request only when one is present, so no carrier can pass a client's value on. With auth enabled, these read
the session at most once per request, a held response's one further read at its open apart ([Live views](#live-views)): `/_server*`, `/storage*`, HTTP entries, documents, UI delivery
routes other than settle and retire, the program call, a reload target's reservation, a mount's attach,
`/__karst/auth/user-tag` and each route the [gate](#gate) holds. No other route reads it, assets included. No session is anonymous, and a store fault answers KST_ACCOUNT_STORE_UNAVAILABLE before any host call; on `/_server*` that
answer is the coded pre-accept refusal the page's invocation transport decodes (`x-server-function-error`,
format 8, `{ok: false, code, fault, message, repair}`), so a page sees KST_ACCOUNT_STORE_UNAVAILABLE with nothing run, and a
correlation resolve reads it as `unknown`. The one read returns the session with its user's name and
email, platform role and app roles (`readSession`), so a role change reaches the next request with no
new sign-in. Each send of a session's request mints the EdDSA assertion
`{sub, sid, name, email, platformRole, roles, aud, iat, exp}`
(`@karst/app-host/user-assertion`) immediately before it leaves, so waiting for a body or a route cannot
expire it; it is valid 30 s, `aud` the project instance id, under a key generated for each opening of the
running service, so a restart inside one process makes a new key. A request other than GET
or HEAD with no same-origin `Origin` stays anonymous without reading, so a webhook runs as nobody and a
cross-site POST cannot act as the user.

The assertion crosses as `x-karst-user` on `forward`, `forwardHttpEntry` and each bootstrap and UI
delivery host control call made while answering a request, and as `userToken` on the program call. A
settle or retire states no user, so a page can clean up whoever it now belongs to. A host
verifies the token and keeps its id, name, email, session and roles beside `me`, which stays `{id}` (`assertedCallerOf`, `me-stage.ts`),
so a role exists on a host only inside a token this opening's key signed. Forwarding `/_server*`, `/storage*` and HTTP entries
removes the login cookies from `cookie` and drops `Set-Cookie` lines for those names, so a handler never
holds or changes the session. With auth disabled nothing is read or stripped but the client's header.

A document's attempt, its reload targets and its mount record their user, null signed out, the one
value of an anonymous visitor. With another user's request: a UI delivery route answers 409 KST_PAGE_USER_CHANGED
without calling the host; a mount's attach or an attempt-scoped `/_server` exchange answers the same
and ends the attempt; the page's transport reloads the document on it, holding the refusal from its
caller for the reload's settle window so a cancelled reload still answers. A document naming a reload
target cancels it, clears the reload cookie and renders fresh for the current user on the active
release. A CSR page's exact-reload capsule, in `sessionStorage`, is keyed by release, so it is
imported if that release is the same. A mounted page's `/_server` request runs as its request's user
and is not compared to the mount's, and the request acts for whoever holds the cookie, so it gains no
authority. Program stream, updates and feed are not bound to a user.

An open page refetches its queries, with no reload, when the cookie's user changes. An auth-enabled
document states `userTag` in its bootstrap, an opaque digest of its user (`signed-out` with none), and
each answer the host gave on `/_server*` states its request's user in `x-karst-user-tag`, over any value
the host set; KST_PAGE_USER_CHANGED and other gateway refusals state none. The page's transport compares each tag it
carries with the last it read. On another tag it keeps the new one and calls Router's `revalidate()`
with no key, once: every cached query goes stale and those with a reader refetch. An answer to a request
older than the last one read moves nothing. An idle page gets no answer, so it asks
(`page-user-watch.ts`): on `focus`, on `visibilitychange` to visible, and when page code's `fetch` of a
path under `/__karst/auth/` other than `get-session` and `sign-in-view` settles. It asks `GET /__karst/auth/user-tag`, which
the gateway answers 204 with the same header and `no-store`, or KST_ACCOUNT_STORE_UNAVAILABLE on a store fault, from one
`readSession`, so it extends no session. A tag that did not change refetches nothing. A change also reopens the page's feed, from the same event id,
so a tab that gains a user in another tab hears its own programs, since the gateway reads a feed's viewer at its open.
`karst/catalog`'s `UserMenu` relies on this rather than a client copy of the session: it reads `currentUser()` through a
query, and its Sign out is a page `fetch` of `/__karst/auth/sign-out`, so a sign-out, or a sign-in in another tab seen on
focus, refetches it ([Catalog: Library templates](catalog.md#library-templates)).

A chat's conversation stream (`chat/src/binding.ts`) stops asking on its 401 KST_SIGN_IN_REQUIRED and shows what it showed while retrying.
Any tag read naming a user resumes it, changed or not, because a page that never read the tag while signed out sees the same
user come back as no change; a resume during the refused request asks again. Auth-disabled pages read no tag and never stop. A 503
KST_ACCOUNT_STORE_UNAVAILABLE, a network error and a 403 keep the backoff: the first two say nothing of the user, and no user change answers a role,
while every signed-in account meets this route's `authenticated`.

A success that ends sessions closes their [live views](#live-views) before the answer leaves. `handle` reads
the holder from the session row ahead of the library's handler, on these routes alone, and passes
`SessionsEnded` to the caller's `onSessionsEnded`: sign-out `{only: <its session>}`; `revoke-sessions`
`"all"`; `change-password` with `revokeOtherSessions` `"all"`, since the library deletes the holder's own
session too and the new one it makes has no bindings yet; `revoke-other-sessions` `{except: <its session>}`. `change-password`
without it leaves every session live and reports nothing, as does `set-password`, and a failed answer
reports nothing. The gateway sends that value to the host control route
([Data: Live refresh](data.md#live-refresh)) on each distinct host child among the active release, the
recent ones and each page's attempt and mount, waiting at most 2 s per child; a refused connection is a
child that is gone, which holds no bindings. A close that fails changes no answer: `handle` writes one
terminal line and nothing retries (FILE, COMMENT at `onSessionsEnded`). The row is gone, so the next
request on any carrier is signed out, and frames carry no rows; only that stream stays open, until its
next `refresh` makes the page refetch signed out and replace it. A request in flight across a close can
still mint a binding under the ended session, with the same result; an attach that loses the race gets
the `failure` frame. With `change-password` revocation that frame can reach another tab before the
answer sets the new cookie: its refetch reads signed out, and its next refetch on the new cookie
corrects it.

### Live views

Two things close, by the same selector on the same call (`closeEndedSessionLiveViews`), both before the
answer leaves. Query bindings close as above. A long response on a route the gate holds ends, in the service
process, so its close cannot fail: `GET /__karst/conversations/events`, which also carries history status and
activity frames, and `GET /__karst/settings/login`, a read of up to 25 s whose abort cancels the model login it
waits on. These two are all the census found: the page feed, which [updates in place](#program-reach), the stream mux carrier, UI delivery frames, SSR documents and forwarded `/_server`,
`/storage` and HTTP entry responses need no role, and every other held route answers once. With auth enabled, a held
response records its user, session and required role when it opens (`holdLiveView`), then reads the session
once more, because a close that ran after the gate's read never saw the record. A role change reports `{userId, sessions: "all"}`
and the new role, `null` for none. A model login ends only if that role no longer meets its route's requirement. An events stream ends once the role
leaves the tier it opened under, either way, because what it shows depends on the tier
([Conversations](#conversations)): the reconnect opens the view the new role gets. An admin becoming an author leaves both
open. A held stream the page reached through its stream mux ends as its own virtual stream; the carrier and the tab's
other streams stay open. A query binding closes on any role change, so its refetch sees the new role. An app role change reports the same selector to
the host's binding close alone (`closeUserQueryBindings`): no held response, turn or generation depends on an app role, so none ends.

Its frames carry conversation and history content, so a held response also ends at its session's expiry, with one
timer per response cleared on close, read from the gate's session read; a session the sign-in page's `get-session`
extended meanwhile reconnects past the gate. A query binding has no such timer, because its frames carry no rows. A
store that cannot answer the read at open ends the response too, and its reconnect gets KST_ACCOUNT_STORE_UNAVAILABLE.

### Account operations

`POST /__karst/accounts/commands` (`accounts-protocol.ts`) holds for an admin and exists only with auth enabled: with it disabled,
and in a gateway composed without `accountsRoute`, the path answers as an unknown one. It runs right after the gate, in
every phase, so it works with the application down. It is outside `/__karst/auth/`, whose routes run ahead of the gate. Each
command answers `AccountsStatusV1`, the accounts and invites its own transaction leaves, so a read after the change
cannot misreport it; `status` is the read. Accounts carry id, email, name, role (`null` for none), app roles, creation time and whether a session is
unexpired; invites carry id, email, role (`null` for none) and their times; neither carries a token, hash or password. `callerId` names the
account asking, and `appRoles` is the list `auth.roles` configures. The route needs no client id: a JSON POST with a
same-origin `Origin` carries the caller, so application code can call it. `karst/catalog`'s `InviteForm` reads `status`
each time the page's signed-in user changes, renders only on a 200, and sends `create-invite`; it sets no app roles.

| Command | Effect | Refusals, each changing nothing |
|---|---|---|
| `set-role` | Writes the role row, or removes it for `null`, and admits the user, so one with no admission can then get a session; takes effect on the next request, since the gate reads the role per request. A change closes that user's query bindings and the held responses the new role no longer admits ([Live views](#live-views)); setting the role already held closes nothing | 409 KST_LAST_ADMIN_REMOVAL when no admin would remain with this change applied; 409 KST_HISTORY_REQUEST_INVALID when no account has the id |
| `set-app-roles` | Replaces that user's `user_role` rows with the list given, which also drops any row for a role `auth.roles` no longer lists; takes effect on the next request. A change closes only that user's query bindings ([Live views](#live-views)); setting the list already held closes nothing | 409 KST_HISTORY_REQUEST_INVALID when a role is not in `auth.roles` or no account has the id |
| `create-invite` | One invite ([Invites](#invites)); its link answers once as `createdInvite`, a path and query for the caller to resolve against its origin | 400 for a bad role, address shape or lifetime |
| `revoke-invite` | Deletes the row, whatever its state; an unknown id changes nothing | |
| `revoke-sessions` | Deletes every session of that user, the caller's own included, and closes their live views; the next request is signed out. A caller ending only their own uses `/__karst/auth/revoke-sessions` | |

Each is `ProjectAuth.accounts`, one `adapter.transaction` on the store's connection, and every answer `no-store`.
The gate reads the role before the request's body arrives, so a held body can outlast it: each write reads
its caller's role again inside its transaction, and a caller no longer an admin gets 403 KST_ROLE_REQUIRED in the reply's envelope
with nothing changed. Writes queue on that lock, so of two admins demoting each other the first lands and the second answers
KST_ROLE_REQUIRED. An admin demoting themselves answers KST_LAST_ADMIN_REMOVAL when no other admin exists, and is otherwise allowed. Live views close after the commit, and a close that fails keeps the answer
and writes one terminal line, as on `handle`. A fault answers 503 KST_ACCOUNT_STORE_UNAVAILABLE in the reply's envelope with nothing
changed; a fault of the gate's own read answers its flat body first.

### Gate

With auth enabled, `handle` classifies the pathname every later branch matches (`classifyRoute`,
`project-route-gate.ts`) ahead of dispatch. Four answers come first, in this order: the Host and Origin guard; `/_server/ui-bootstrap*`,
the host's `/__karst/ui-delivery/*` and the host's binding-close route, which answer 404 to every browser; the `POST`
origin refusal; and the login routes. With auth disabled the table is neither loaded nor consulted.

| Requires | Routes |
|---|---|
| Nothing | Documents, public files, HTTP entries, `/assets/*`, `/m/*` other than `/m/debug/*`, `/__karst/project/shell/*`, `/__karst/style/*`, `/__karst/stylesheet/*`, `/__karst/project/{events,snapshot,client-state,diagnostics,bootstrap-recovery,reload-target,reload-target/cancel}`, `/__karst/interpreted/successor`, the UI delivery routes (`/__karst/ui/...`), `/_server*`, `/storage*`, `/__karst/mux`, `/__karst/mux/control`, `/__karst/sign-in`, `/__karst/auth/*`, `/__karst/program/{open,open-revision,call,release,status,rebind,update,updated,stream,styles,resolve-name,generation}` |
| Authenticated | `/__karst/project/attachment-status`, `/__karst/program/{generate,cancel,repair,retry,save,release-program,reset}`, `/__karst/program/questions/*`, `/__karst/conversations` and everything under it ([Conversations](#conversations)) |
| Author | `/__karst/program/{helm-repair,programs,history,source,restore,discard}`, `/__karst/settings*`, `/__karst/history/commands`, `/__karst/dependencies/commands`, `/__karst/configuration/commands`, `/__karst/preview`, `/__karst/application/*`, `/__karst/project/logs`, `/m/debug/*` |
| Admin | `/__karst/secrets/commands`, `/__karst/project/{restart,reset,export}`, `/__karst/accounts/commands`, and any other path under `/__karst/`, including `/__karst/internal/*` |

The [stream mux](client-delivery.md#gateway) routes need nothing because they carry no user: each inner request a
carrier runs re-enters `handle`, so it meets the Origin guard and the gate on its own path, and a conversations stream a
signed-out tab opens through the mux gets its own 401 KST_SIGN_IN_REQUIRED.

Authenticated is any signed-in account, and is not a role. An account holds at most one role, author or admin, a missing role
row reads as `null`, no role, and an admin meets a route that needs an author. A signed-out caller on a held route
gets 401 KST_SIGN_IN_REQUIRED, and a signed-in one short of its role 403 KST_ROLE_REQUIRED with `{role}`, the role it needs, which ends none of
their live views; a fault on the session read answers 503 KST_ACCOUNT_STORE_UNAVAILABLE and never reads as signed out or as no role. In each case nothing past the gate
ran: no route's port was fetched. The gate takes the role from the request's one session read (`requestRole`), and a route
needing nothing reads none, a document apart. Past the gate, an account write reads the
role again in its transaction ([Account operations](#account-operations)), and a held response reads the session once
more at its open ([Live views](#live-views)). A request other than GET or HEAD with no same-origin
`Origin` has no identity, so a held route answers KST_SIGN_IN_REQUIRED unless the `POST` origin refusal answered first.

`/__karst/configuration/commands` is an author's route, but its `auth` block is an admin's, because disabling auth or
opening sign-up takes effect at the next start on a public port. A `replace` from a caller below admin whose `auth` block
differs from the file's, key order aside, or over a file that is not a JSON object, answers 403 KST_ROLE_REQUIRED with `{role: "admin"}`
in the route's envelope and writes nothing. No `set` row names `auth`. With auth disabled the comparison does not run.

`/__karst/project/logs` needs an author because whoever authors server source can already read what the log can
hold, such as `.env` values. With auth disabled it serves any caller holding an issued client, as Helm's other routes do.

A document varies by role. It reads the role through `requestRole` before anything else it does, once per document, and
a fault on that read answers KST_ACCOUNT_STORE_UNAVAILABLE and serves no document. A signed-out visitor's or a no-role account's document says
`helmWithheld: true` in its bootstrap on every path (CSR shell, exact-image CSR, SSR attempt, reload target, failure),
and omits the Helm aside, the dock's host and the panel's `modulepreload` links; the `host-project-shell` meta stays,
so a shell swap still reloads it. The shell marks `<html data-helm-withheld>` before any release installs, so no panel mounts
and none of its code loads ([Helm: Generated root](helm.md#generated-root)), and the page fetches no preview. A bootstrap that cannot be read
installs no release, and without the aside no shell panel has a host. An author's or admin's document has the bytes of a
auth-disabled document apart from its `userTag` ([Main path](#main-path)), which a page needs before its first response to notice
a change. Every document is `Cache-Control: no-store`. This is presentation only: page code can clear the mark,
and the gate still holds every route Helm calls. A document's role is fixed when it is served: an account promoted to author gets Helm at
their next document, and a demoted author's open panel gets KST_ROLE_REQUIRED until a reload.

The page reads the gate's coded 401 or 403 on a program generation route as itself: `generate`, `repair`, `retry`,
`cancel`, `save`, `release-program` and `reset` answer `karst/programs` with `{ok: false, code}`. Any other non-answer
stays KST_PROGRAM_MOUNT_HOST_FAILED `gateway-unavailable`.

A row is an exact path or a prefix ending in `/`, as dispatch itself matches, and the strongest prefix wins, so a
spelling that misses its row (a trailing or doubled slash, percent-encoding, another case) misses its route too; `..`
and its encoded forms are gone from the pathname before either looks. Every `client-debug` file, whether a
publication serves it or retention does, has a path under `/m/debug/`, so an authored source map or snapshot needs
author, while the module whose `sourceMappingURL` names it stays public. Each such answer is `private, no-store`, so
no cache can answer the next caller past the gate. `project-route-gate.test.ts` walks every exported path constant
and every `/__karst/` literal in package source, and sweeps the gateway (`project-browser-service.ts` and every module in `gateway/`) for each way it reads a
`pathname`, so a new literal, prefix, constant or predicate there fails until it has a witnessed row.

### Program reach

Past the gate, a route naming a program asks who may reach it (`program-reach.ts`). The owner is `ProgramIds.ownerOf`, null
for a project program and an unknown ID. A caller's tier is author for the author and admin roles, authenticated for a signed-in
account with no role, or anonymous signed out. Read reaches a project program or the caller's own; write reaches the caller's own and, for the author tier, a
project program. So an author does not reach another user's program, while `/__karst/program/{programs,history,source}` still show it, the
last with its source text, which Helm's workspace panel shows read-only as plain text in the program's Source view.

| Rule | Routes |
|---|---|
| Read | `open`, `open-revision`, `status`, `generation`; through the program of an activation this page's client opened, `call`, `rebind`, `update`, `updated`, `stream`, `release` |
| Write | `generate` with a `programId`, `repair`, `helm-repair`, `retry`, `cancel`, `save`, `release-program`; `questions/*` through a program question's program, or a `choices` or row-hold question's conversation under the [conversation rule](#conversations), by the row owner the question recorded when asked |

A refused caller gets the route's answer for an absent program or activation, after the route's own request checks:
KST_PROGRAM_HEAD_CONFLICT `missing` (`repair`, `helm-repair`, `save`, `release-program`, `open`, `generate`, and `retry` with an expected head),
KST_PROGRAM_GENERATION_REFUSED `not-retryable` or `run-not-running` (`retry`, `cancel`), KST_ATTACHED_REVISION_NOT_EXECUTING (`open-revision`), a null `generation` status, no
`status` row, no `release`, KST_QUESTION_CLOSED (`questions/*`), and on activation routes the owner's own KST_PROGRAM_DISPATCH_REFUSED, because a refused
request acts as a browser client that holds no activation. Another client's activation reaches the owner as this client,
which refuses it the same way. A no-role account naming an ID that is not theirs is refused whether or not it
exists, so only a name mints their program. An author naming an unknown ID still creates a project program. `styles` names no
program. `resolve-name`, `reset` and a named `generate` act on the caller's own set. `resolve-name` adds `writable: false` when the
caller cannot write the program it answers, so a no-role account's mount showing the project's program has no conversation until their own
exists ([Catalog](catalog.md)).

An activation of a project program, and an unknown activation, cost no session read. Every author route (generation, names, save
and release, the workspace, questions) reads the session once and carries the caller to authoring as data. With auth disabled
nothing here reads a session, a role or an owner. A session fault answers KST_ACCOUNT_STORE_UNAVAILABLE on a program no anonymous caller reaches, and on
any author route.

`ownerOf` is known once both startup rebuilds succeeded (`ownersKnown`). Serving (these routes, the feed, Helm) reads a mirror
of the index that authoring's `program-owners` events write (`program-owners-mirror.ts`). Until then a `user` program would read as a
project one, so with auth enabled these routes, `resolve-name` and `reset` answer text 503 `project-program-unavailable`, which a
page reads as KST_PROGRAM_MOUNT_HOST_FAILED `gateway-unavailable`, and a named `generate` answers KST_PROGRAM_GENERATION_REFUSED `generation-unavailable`. An absent answer would
tell every page its project programs were gone.

The page feed needs no role, and carries a program's event only to a page that may name it. `program-changed`,
`program-streamed`, `program-generation-changed` and `program-name-bound` or `-freed` go to every page for a project program,
and for a `user` program to its owner and the author tier, whose mounts re-resolve the name and keep the project's program. A
question carries its form's props, so its events go only to whoever writes its program; `resolve-name` answers a question on
the same rule, in the caller's own set. A feed records who opened it, answering KST_ACCOUNT_STORE_UNAVAILABLE on a fault. A signed-in feed ends at its session's expiry, with one timer per
stream cleared on close, so the page reconnects (no reload) and reads who it is again: a session extended meanwhile keeps its
events and an expired one comes back signed out. An expiry beyond the longest timer ends it at about 24.8 days instead. At send,
an expired session reads as signed out, since a frame can beat the timer. `closeEndedSessionLiveViews` updates a matching feed in
place, to the new tier on a role change and signed out when sessions end, which leaves it open past that expiry. With owners
unknown the feed carries none of these.

A close between a feed's read and its record leaves the old viewer until the page's next open (FILE, COMMENT at the read). A
gateway-built absent answer differs from a truly absent ID while the project is at its run cap, is closing, or sits behind a
promotion, and a session fault differs too, which tells a caller already holding a private ID that it exists (FILE, COMMENT at
`ProgramRouteReach`). A no-role account's chat create opens the store for an unknown ID and not for another user's program, so latency
tells those two apart for the same caller (FILE, COMMENT at the branch). `/m/*` has no reach check: it serves installed library closures and their link modules, content-addressed
by BLAKE3, never authored code (FILE, COMMENT at the route).

### Conversations

A conversation row's `ownerUserId` is its bound program's owner, written with the row and never rewritten. It selects the
row's policy ([Authoring surface](authoring-surface.md#conversations)), so a row outliving a role change keeps its policy.
With auth enabled, every caller reaches a conversation under the write rule with that owner (`reachesConversation` and
`conversationsReachedBy`, `conversation-reach.ts`): a no-role account reaches its own rows; the author tier reaches every row with no owner: Helm, application and
project program chats. An `ask_questions` question has no program, so its answer route reaches it through its conversation the same way.

| Route | Below the author tier, and for a row the caller cannot reach |
|---|---|
| `POST /__karst/conversations` | `program` only, on a program the caller writes. A project program that exists answers 403 KST_ROLE_REQUIRED with `{role: "author"}`, saying they cannot change it, since they can read it; any other ID, or one whose existence cannot be read, answers the absent KST_PROGRAM_HEAD_CONFLICT, so another user's program reads as a truly absent one. `helm` and `app` answer KST_ROLE_REQUIRED with `{role: "author"}`. An author on a `user` program answers KST_PROGRAM_HEAD_CONFLICT too. With owners unknown a `program` create answers text 503 `project-program-unavailable`. |
| `GET /__karst/conversations` | The caller's rows only. |
| Commands, `subscriptions` | Asked of an id no conversation has, so the answer is byte for byte an unknown conversation's. A subscribe's reply names only rows the caller reaches. |
| `events` | A cursor gets an unknown conversation's `unavailable` frame. Every frame is checked at the stream, because a client id outlives who holds it and keeps its set. History and activity frames go to the author tier only. |

A chat's tools act as its row's owner, or at the author tier with no user when it has none, whoever sends the turn. A
program chat keeps its own scope ([Authoring surface](authoring-surface.md#conversations)), under which `writesProgram` also
decides each program but its bound one. A chat with no bound program takes any target but a `user` program, which refuses
KST_PROGRAM_HEAD_CONFLICT `missing` on reads and writes (`projectChatTargetScope`), and so does `await_program`. `read_programs` lists the project's
programs and the caller's own, resolves `mounts` through `resolveMount` with that owner, and answers any other program as
absent, ended or not, on reads and on `save_program`, `restore_program` and an update; Helm's workspace routes use the same
ingress with no caller and show everything. A no-role account's chat's unnamed ephemeral create mints a `user` program for the
owner its grant carries: Helm's attach binding names the bound program's owner (`ownerUserId`), and authoring reads it from
the grant (live or socket-retired, until detach) whose conversation the call's attachment key names, never from the index. A call no such grant names, a
terminal's included, creates a `project` program. Its unnamed durable create refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT, because that path has no mint and no owner mark. `attach_program` and
`set_program_attachment` refuse a `user` program in any chat (KST_ATTACHMENT_REQUEST_REFUSED `program-missing`, KST_PROGRAM_HEAD_CONFLICT, or absent from a no-role account's
roster), so no such code enters the selection a page's release and snapshot name. With owners unknown each refuses coded.

With auth disabled none of this reads a session, a role or an owner. A row with an owner from an earlier auth-enabled run keeps its owner
and opens, and its child runs as any program chat: the reach rule is off, and the catalogue still shows the row's `NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1`.

### Store

`.karst/state/auth/` (0700) holds `accounts.sqlite` and `secret` (both 0600), opened on
one `node:sqlite` connection in WAL mode. The secret is generated once and never rotated; a changed
secret invalidates every session. `openProjectAuth` finishes first-open migration before it
resolves. `PRAGMA user_version` holds `ACCOUNT_STORE_FORMAT`, written last. A reopen with another
format, a missing secret beside a nonzero format (only a first open generates one), a damaged secret,
a library migration pending, or a changed `platform_role`, `user_role`, `admitted_user` or `invite` table refuses KST_ACCOUNT_STORE_UNAVAILABLE. Opening
narrows the directory's and database's modes first, and that is all a refused reopen changes: the
format and secret refusals come before WAL conversion and secret generation, and the schema checks
only read, on a store this build left in WAL mode. Pre-existing `-wal` and `-shm` files keep their
modes, behind the directory's 0700. Stores are not migrated: the recovery is deleting the directory,
which loses accounts and sessions but no project data. In the browser runtime the store is
`/accounts.sqlite` in the OPFS pool `.karst-accounts-<32 hex>` under the Web Lock
`karst/accounts/<32 hex>` (`initializeBrowserAccountDatabase`, `@karst/os/browser-sqlite`), with no
WAL and no files under `.karst/state/auth/`: the secret is the one row of its `store_secret` table,
which a first open writes before the format, and the format and secret refusals are the same. A held
lock refuses KST_ACCOUNT_STORE_UNAVAILABLE `open-failed`. Browser Reset deletes the pool
([Browser durable stores](browser-runtime.md#browser-durable-stores)). A missing `platform_role` row reads as
no role (`null`). An `admitted_user` row records that a user was let in, so losing a role leaves them able to sign in.
A `user_role` row grants one app role, which no [gate](#gate) route reads. The table refuses `author` and `admin`, so an app role
cannot read as a platform one. A row for a role `auth.roles` does not list reads as not held and stays until that user's next
`set-app-roles`, so listing the role again restores it.

### Routes

`handle` serves a closed table of method and path under `/__karst/auth`
(`auth-routes.ts`), and `GET /__karst/auth/sign-in-view` beside it ([Sign-in page](#sign-in-page));
anything else answers 404 without reaching the library. With auth disabled no path under it is
claimed: with an application served one answers 404 `project-artifact-refused`, and with none 503.

| Configuration | Routes |
|---|---|
| Always | `POST sign-in/email`, `POST sign-in/social`, `POST sign-out`, `GET get-session`, `POST change-password`, `POST revoke-sessions`, `POST revoke-other-sessions` |
| Mail off | `POST sign-up/email` |
| Mail on | `POST email-otp/send-verification-otp`, `POST sign-in/email-otp`, `POST set-password`, `GET list-accounts` |
| Per OIDC provider | `GET callback/<id>` |

`list-sessions` and `revoke-session` stay out. Every JSON body loses the raw session token, top-level
`token` and `session.token`, and the HttpOnly cookie stays. `handle` removes client address headers and
sets one private header from the socket, so a client cannot choose its limiter bucket; requests with no
address share one fixed bucket.

### Faults

A store fault answers 503 KST_ACCOUNT_STORE_UNAVAILABLE and never reads as signed out. `readSession` is the library's
`getSession` with `disableRefresh`, outside the limiter. `null` is a real absence: no cookie, a bad
signature, or a session that expired, was revoked or whose user is gone. With refresh disabled the
branch where the library reads a failed write as no session cannot run, and every other failure, of the
read or of its delete of an expired row, rejects and answers `fault`, which carries KST_ACCOUNT_STORE_UNAVAILABLE. Sign-out deletes the
session row itself, after the library's origin check and limiter, and only then lets the library
clear the cookies, so a failed sign-out clears nothing and the session stays valid. A library 5xx
(including an empty body), a rejected handler, and sign-up's 422 `FAILED_TO_CREATE_USER` all map to
KST_ACCOUNT_STORE_UNAVAILABLE with no detail, which covers a `get-session` whose read or due refresh fails.
`change-password`, `revoke-sessions`, `revoke-other-sessions`, `set-password` and `list-accounts` check
the library's answer against the store, because their session middleware answers 401 when a read or a
due session refresh fails, and the library's session delete skips itself and answers 200 when its first
read fails. A 401 to a validly signed cookie whose session row is live answers KST_ACCOUNT_STORE_UNAVAILABLE, and so does a success while a live session it claims to have removed remains: the
holder's others for `revoke-other-sessions`, all of the holder's for `revoke-sessions` and for
`change-password` with `revokeOtherSessions`, as read before the handler ran, so a sign-in racing a
revocation is not a fault. A failed check read answers the same. An OIDC callback is a browser
navigation, so every coded failure there, a store fault or a rejected handler included, redirects to
`/__karst/sign-in?error=<code>` rather than answering JSON; the library's own redirect for a store fault
during a callback carries `internal_server_error`, which the page words as KST_ACCOUNT_STORE_UNAVAILABLE.

## Rules

### Settings

`instance-settings.ts` fixes each value with an environment-derived default, so
`NODE_ENV` decides nothing: cookies are `Secure` and `__Secure-` prefixed exactly when the advertised
origin is `https`, the limiter and origin check are always on, and no `baseURL` is set, so each
request's own origin is its base. No native composition has an `https` advertised origin today: the
`Secure` cookie and OIDC-over-HTTPS branches are reachable only where a composition passes
`advertisedOrigin`, and the only one that sets it is the browser profile, which refuses OIDC
(KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED), so a native `--host` deployment gets OIDC only on a loopback origin. The cookie prefix is `karst-`
plus 12 hex digits of the SHA-256 of `karst-cookie-prefix\0` and the store secret, because cookies
ignore ports and two projects on one host must not collide, and native Reset, which keeps accounts,
mints a new project id (browser Reset deletes the account pool). `isLoginCookie` answers for `<prefix>.*` and `__Secure-<prefix>.*`, which covers every
session cookie and the invite. Passwords hash with Node's argon2id (19 MiB, 2 passes, parallelism 1) in
`password-hash.ts`; the browser runtime's `crypto.argon2` gives the same hashes
([Browser runtime](browser-runtime.md#node-layer)). Library logging keeps error lines' level and message only, and goes to the
operator's terminal, never a file. Those messages quote client text, so every line goes through
`terminalLine` (no control characters, 500 characters at most), and a console code's address does too.

### Login methods

Password sign-in is always on. On the `browser-runtime` profile it is the only method: with auth
enabled, configuration resolution refuses an SMTP `auth.mail` (KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED) and any `auth.oidc` provider
(KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED), since the guest reaches no mail server or identity provider; console mail runs. With mail off, `sign-up/email` makes an account from a
password; nothing can prove an address, so `user.emailVerified` and `invite.email` prove nothing there,
and the `emailOTP` plugin is not registered, because its sign-in deletes an unverified account's password.

With mail on (`auth.mail`), no route creates an unverified account. Sign-up is code-first:
`email-otp/send-verification-otp` with type `sign-in`, then `sign-in/email-otp`, whose one request proves
the address, creates the user with `emailVerified` true, and claims a held invite. `sign-up/email` and
`email-otp/verify-email` are not routes. `user.create.before` refuses any new user whose `emailVerified`
is not true, which leaves an OIDC identity whose provider did not verify its email with KST_OIDC_EMAIL_UNVERIFIED and no
rows. `set-password` is an endpoint of the library's router, so its origin check and limiter apply, that
runs the library's server-only `setPassword`, one call at a time: a session, the length bounds, and
`PASSWORD_ALREADY_SET` once the account has one. A code sign-in leaves a verified account's password in place.
`requireEmailVerification` stays on as a guard, for a project that turned mail on with accounts from
mail off: their password sign-in answers 403 `EMAIL_NOT_VERIFIED` and sends nothing, and a code sign-in
verifies the account and deletes the unproven password, its other sessions and provider links, keeping
its role, after which the page offers to set one (HRD-416). A session from mail off keeps working until
it expires. Turning mail off strands an account with no password once its sessions expire; no route
resets a forgotten password either. Recovery from either is deleting the store (HRD-415).

Codes are `storeOTP: "hashed"`. `console` writes one through `writeTerminal` only; SMTP goes through
nodemailer with the caller's credentials, `requireTLS` unless the host is loopback, and 10-second
connection, greeting and socket timeouts. A code is queued during the request and sent after the
library's handler returns, so a mail server's round trip holds no transaction open. The library logs and
swallows a failed send, so `handle` does the sending and answers KST_LOGIN_MAIL_FAILED itself; no account changes.

An anonymous code request names type `sign-in`; any other type answers 400 before anything is stored or
sent. With no admin only an address fitting a held admin invite gets mail. With `signup: "invite"` an
address gets mail when it has an account or fits a held invite. With `signup: "open"` any address gets
mail (HRD-414). An address that gets none is answered the same `{success: true}`, with
no code stored.

`auth.oidc` registers `genericOAuth` providers with PKCE. A provider's `email_verified` counts only as
the boolean `true`. `sign-in/social` answers KST_OIDC_ORIGIN_INSECURE unless the served host is `127.0.0.1` or
`localhost` or the origin is the `https` advertised origin; that says why before a browser leaves, and is
not a boundary, since a LAN client can send `Host: localhost` and gets only its own identity with no
role. A body with `idToken` answers 400 before the library, so only the redirect flow signs in, and the
callback is `GET` alone. The library's implicit linking stays, with no trusted providers: it needs a
provider-verified email and a verified local account, and otherwise the callback redirects with
`account_not_linked` and no session. Access and refresh tokens are encrypted at rest. ID tokens are
dropped, because the library stores those in clear and nothing reads them.

### Admission

Two hooks are the chokepoints: `databaseHooks.user.create.before` for every path that
creates a user, and `session.create.before` for every path that creates a session. What the request
carries reaches them through an `AsyncLocalStorage` that `handle` opens. In the browser runtime, whose
`AsyncLocalStorage` loses its store at an `await`, `handle`, `readSession`, `issueAdminLink` and each
account operation run one at a time, and that storage and the library's are single-threaded stores
that hold until their promise settles (`request-turns-browser.ts` and better-auth's `pure` entry, both
selected by the browser release). Both apply one rule to the
address, and the session hook allows a user with an `admitted_user` row outright. With no admin only a
valid admin invite admits, even with `auth.signup: "open"`; otherwise KST_SIGN_UP_REFUSED, or KST_INVITE_LINK_INVALID when the
request holds a dead invite. With `signup: "invite"` a valid invite admits, with the same two refusals,
and an invite bound to another email counts as dead. With `signup: "open"` anyone is admitted, with
no role: a valid invite still applies, and a dead one is dropped and its cookie cleared. `handle` writes
the `admitted_user` row after the library answers, through the same lock as the claim; a fault there answers
KST_ACCOUNT_STORE_UNAVAILABLE, and the next sign-in writes it. So turning `signup` from open to invite stops new accounts and
keeps existing ones.
`sign-up/email` applies the rule ahead of the library as well, so a refusal does not depend on whether
the address has an account; in open mode the library's 422 for an address in use stays.
`handle` answers a refusal from what the hook recorded.

A user's `name` comes from where the account is created, and no route changes it or the email later:
`sign-up/email`'s `name`, a code sign-in's `name` only when that sign-in creates the user (the library
ignores it for an existing one), or a provider's `name` claim, empty when it sends none. An empty name is
stored as given. After the admission rule, `user.create.before` refuses KST_ACCOUNT_DETAILS_TOO_LONG (400) when the new
user's `name` is over 256 (`ACCOUNT_NAME_MAX_LENGTH`) or its `email` over 320 (`ACCOUNT_EMAIL_MAX_LENGTH`)
UTF-16 code units (`string.length`), on every path that creates a user. A provider's name over the bound
refuses too rather than being cut. The hook runs before the insert, so a refusal leaves no user row; a
code sign-in's code is spent by then.

### Invites

`invite` stores the SHA-256 of a 32-byte token, a random id that names it to an admin and derives from
nothing secret, an optional email, an optional role and an expiry.
`issueAdminLink` answers null when an admin exists; otherwise it replaces every unused admin invite
with a fresh one valid for 24 hours. An admin's `create-invite` makes one at any role or none, valid 7 days by default and 30 at
most. `issueAdminLink` cannot destroy one: an admin made it, and no route removes the last admin or any account, so it
never finds no admin beside it. An admin invite's link is a bearer's path to the admin role, whoever created it. With
mail off `email` binds a typed string and proves nothing ([Login methods](#login-methods)). `GET /__karst/sign-in?invite=` validates the token, sets the
HttpOnly `<prefix>.invite` cookie (`Path=/__karst`, 15 minutes, `SameSite=Lax` because an OIDC callback
is a cross-site navigation, `Secure` with an `https` advertised origin) and answers 303 to the same
path without the token. A dead token shows KST_INVITE_LINK_INVALID on the page, status 400. An invite is valid while
`expires_at` is after now. The hooks validate and do not consume, so a request that ends without a
session does not burn the link. Consumption happens once a route that signs someone in (`sign-up/email`,
`sign-in/email`, `sign-in/email-otp`, an OIDC callback) has made a session, and no other route's session
counts: `change-password` with `revokeOtherSessions` has already changed the password by then.
`claimInvite` is the `claim-admin` operation for an admin invite: it marks the invite used, admits the
user and writes the invite's role, if it has one, never lowering one. A loser, or an invite dead by then, answers KST_INVITE_LINK_INVALID with session
cookies cleared. A user this request created is deleted with its sessions, unless another request's claim
has admitted it; otherwise only this request's session is revoked. A refusal at the session hook also
deletes a user this request created. Parallel redemptions can all pass the hook, so the claim picks the winner. The claim
queues on the library's connection lock (`adapter.transaction`) rather than a raw `BEGIN`, because the
library holds real transactions open across awaits on the one connection. A fault at the claim answers
KST_ACCOUNT_STORE_UNAVAILABLE and leaves the user with no admission; signing in holding the link finishes it, and the page offers
that.

### Sign-in page

`GET /__karst/sign-in` (`sign-in-page.ts`) is one self-contained HTML page with
inline style and script under a per-response-nonce CSP that allows only itself (`connect-src 'self'`),
`no-store`, so it needs nothing but `/__karst/auth/*` and works with the application down. It offers what
can succeed from this origin and state:

- With no admin and no admin invite held, it says to use the admin link printed in the terminal and
  renders no form.
- Mail off: password sign-in, plus Create account with an invite held or with open sign-up and an admin.
- Mail on: password sign-in and an email code. After a code sign-in, `list-accounts` tells it whether the
  account has a `credential`; with none it offers to set a password, and skipping keeps code sign-in.
- One button per OIDC provider, hidden where the route would answer KST_OIDC_ORIGIN_INSECURE.

Where an account can be created, it offers an optional Name input (`maxlength` 256), with the hint that
left blank, other members see the email: in the password form, shown in Create account mode, and in the
email-code form, which says it is used only for a new account. It sends the trimmed value, or `""` when
blank, as `name` to `sign-up/email` or `sign-in/email-otp`.

Every form is `method="post"`, so with the script off a submit cannot put a password in a URL; that POST
answers 404. `error` shows its words only for a code the page knows, and a fixed line for anything else,
since the value is the client's text. `return` follows the library's relative-URL rule (a single leading
`/`, no backslash or control character, no encoded `/` or `\` in the path) and also refuses whitespace and
a path that normalises to a leading `//`; otherwise it is dropped. The kept value, by default `/`, is
the post-sign-in destination and the OIDC `callbackURL`.

The page renders from one view, `SignInView` (`signInView`): `methods` (`{emailCode, oidc}`, `oidc`
already empty where KST_OIDC_ORIGIN_INSECURE would answer), `signup`, `adminExists`, `inviteHeld`, and the two it
derives, `blocked` (no admin and no admin link held) and `canCreateAccount`. `GET
/__karst/auth/sign-in-view` answers that view as JSON, `no-store`, from the same builder
(`readSignInView`), so a sign-in form in the application's document offers what the page offers. It
reads the invite cookie and the store and no session, so it extends none; it ignores `?invite=`, which
only the page redeems, and sets no cookie. It needs no role: the page shows these facts to any visitor, except
while `blocked`, when the page shows only the admin-link notice and the view still names the sign-in
methods and `signup`. A store fault answers KST_ACCOUNT_STORE_UNAVAILABLE, as the page does, and another method 404.
`SignInForm` ([Catalog](catalog.md#library-templates)) renders the page's states in the application's
document from this view, sends the page's bodies to the same routes, words the page's known codes the
same way, and finishes as the page does: `get-session`, then a document load of its return path,
which follows the page's `return` rule, reloading where `location.assign` would only change the
fragment. A view answering 404 says accounts need `auth.enabled`; KST_ACCOUNT_STORE_UNAVAILABLE shows the store message
with its code, a plain 503 says only that sign-in is unavailable, and both link to
`/__karst/sign-in?return=<path>`. Invite links and OIDC refusals stay on the page.
A signed-out `UserMenuView` reads it only to tell auth disabled from enabled: only a 404 means disabled.
A 503, whether KST_ACCOUNT_STORE_UNAVAILABLE or the plain-text answer of a service with no application, says nothing about
auth, so the menu keeps its Sign in link.

## Limits

- Access rules do not bind a non-author's program, and a collection with no `access` stays open.
- A non-author's page takes each `preview-changed` notice on the feed and fetches nothing for it. A refused
  `/__karst/program/questions/*` answer reaches its question as `Question request failed: HTTP <status>`, not its code.
- Only the routes under [Main path](#main-path) and [Account operations](#account-operations) report a close. A session
  that expires closes no query binding, and the code sign-in that deletes a mail-off account's other sessions (HRD-416)
  closes nothing: the next request on each is signed out, and a role-gated response on such a deleted session lasts until
  that session's expiry time.
- An open page learns of another user only as [Main path](#main-path) says. Until it does, these keep the old user's data:
  a visible window without focus while another window changes the user; a page in focus whose session expires or is revoked
  elsewhere; a login call through `XMLHttpRequest`, a `fetch` captured before the shell ran, or an iframe. Program calls state
  no tag, so a page making only those learns by asking. A revalidation refreshes queries only: a value page code kept
  from an earlier call stays, and a live query whose close led to the change refetches twice, for the close and for the sweep.
- An author is not separate from an admin in practice (HRD-418). Authored server modules have Node ambient
  authority ([Ambient authority policies](execution.md#ambient-authority-policies)) and can open
  `.karst/state/auth/accounts.sqlite` or rewrite `karst.config.json`; authored client code runs same-origin in an admin's
  browser and can POST `set-role` with that admin's cookie. An agent under an author's chat reaches both by authoring such
  code; none of its tools writes the file. Author means full control of the project's runtime.
- A configuration `replace` uses the role the gate read, so an admin demoted while holding that request's body can still
  change `auth`, unlike an account write. The chokepoint is the `authLocked` argument in `handle`.
- A running agent turn outlives its author's sign-out or session revocation and keeps editing: it is not a stream of authority
  back to the caller, and that author's next request is refused. Another author's `abort` command stops it. A change to no role
  cancels each ownerless conversation that person last sent a prompt, steer, follow-up or send to, waiting at most 2 s per conversation
  (`cancelTurnsSentBy`), never a chat on their own program, and the generations they started on `project` programs, waiting at most 2 s for those aborts
  (`cancelStartedBy`): an author's program is shared with the whole app. A generation on their own `user` program keeps running.
  A failed cancel of either writes one terminal line.
- `read_programs` page status counts every signed-in page, because its values reach the agent and any account's page chooses
  them: `code`, `phase` and `cause` are closed vocabularies (`PROJECT_BROWSER_ATTACHMENT_FAILURE_*`), which
  `ownProjectBrowserAttachmentStatusV1` enforces for every caller and the page maps unknown values into. A signed-out page does
  not post (`userTag` is `signed-out`), and the route answers it KST_SIGN_IN_REQUIRED, because counts stay forgeable by whoever can post
  (HRD-417).
- A demoted author's open Helm reconnects its events stream as a no-role view, which shows only their own rows, and gets
  KST_ROLE_REQUIRED on anything else until a reload.
- An author's source tool on an unknown program ID observes an empty create basis, while one on another user's program refuses
  KST_PROGRAM_HEAD_CONFLICT, so that answer differs from an unknown ID's. Helm's workspace routes list that program to the same author. A
  no-role account's chat answers both KST_TARGET_OUTSIDE_PROGRAM_GRANT.
- A no-role account's chat reads the accepted application source as read-only context through its program target, server modules
  included, unlike `/m/debug/*`; a generated program needs the application's exports (FILE, COMMENT at
  `programSourceTargetHost`). A no-role account's chat takes `set_model` and `compact` like any program chat, on the project's provider
  credentials (FILE, COMMENT at `conversationsReachedBy`).
- An invite outlives its creator's role, and records no creator. Demoting an admin leaves invites they made live; an admin
  revokes them.
- Native `karst start` has no advertised origin (#1278), so OIDC works only on a loopback origin.
- Only `get-session` refreshes a session, and only the sign-in page and `SignInForm` call it, as a
  sign-in finishes, so application use does not extend one: it ends at the library's default lifetime
  after sign-in, and the next request is anonymous.
- `SignInForm` runs in the application's document under no CSP of its own, so same-page client code
  can read a password typed into it; the gateway page keeps its CSP.
- A `SignInForm` that a page-user revalidation swaps out during a code sign-in, as the fallback of a
  `Show` over the user does, never shows the set-password offer. The sign-in holds, and the next code
  sign-in offers again.
- No route resets a forgotten password, removes an account or replaces a password without the old one
  (HRD-415).

## Decisions

- An account holds at most one platform role, author or admin, and admission has its own table, because any-account checks test for a signed-in user, and `owner` names who owns a row. Rejected: a stored role for any
  account whose row also proves admission, which makes every demotion write a role that means none.
- `auth.roles` reaches admission as a startup parameter of the assessment (`refuseUndeclaredAccessRolesV1`), outside the
  admission configuration, so removing a role leaves an accepted rule standing and failing closed. It counts each unlisted role against the
  accepted image, so an unrelated save proceeds and a second such rule refuses. Rejected: an admission input, which would
  move artifacts and force re-admission when a role is removed.
- A session ends 7 days after sign-in however it is used, because the disposable dogfood trust class
  needs nothing longer and application requests then write nothing to the account store. Rejected: sliding sessions.
- An idle page asks for its user's tag on focus, on visibility and after its own login calls, because that also covers a
  session that ended elsewhere and needs no sender. Rejected: a `BroadcastChannel` from each page, which reaches a hidden tab
  sooner but misses those endings and still needs a read after a page's own call; and resource timing for that call,
  which Chrome 151 never reported within 10 s for this route's answer with its body unread, though it did on a plain Node
  server with the same status and body. The cause is unknown; the route's answer is chunked and the server's was not tested so.
- A correlation token another user claimed answers `unknown` on a retransmit, with nothing run,
  because keying the token by user would let a page retransmitting after a sign-out run the action
  again under the new identity. Rejected: a digest over token and user, which reads as absent but
  executes twice.
- With mail on an account starts from a code, in the request that proves the address, and a password is
  added afterwards, because an unverified account holding a credential let an attacker pre-register an
  address and keep that password after its real owner verified it. Rejected: password-first sign-up with
  the verifying request re-proving the password, which keeps the unverified row and with it a mistyped
  admin address and a code sign-in that deletes a password.
- With auth disabled `/__karst/project/logs` serves the log, because whoever reaches the browser port then already holds
  author authority (Helm, the product agent, server source that can read `.env`), so a refusal only hid the person's own
  log. Rejected: keeping the 403 refusal with auth disabled.
