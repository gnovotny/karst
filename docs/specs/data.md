# Data

## Scope

Data is everything an application reads, writes and stores, and how server functions reach it. It owns:

- native Solid data declarations: server functions, Router queries and actions, their NF leaves,
  their admitted projection (the native data-operation artifact) and the `/_server` wire;
- the shared server-operation foundation: callable contracts, the canonical transport codec,
  host-minted invocation identity, the invocation journal and fenced attempts;
- action response selection and revalidation, the managed query lifecycle, query coverage,
  managed optimism and the managed submission lifecycle;
- the application database: `karst/db` collections and the `drizzle` facade, the database kinds
  (SQLite, lazy PGlite, Karst-managed PostgreSQL), borrowed transactions, the physical schema, database
  error translation and database cleanup;
- the application transaction and the request record (pins, transaction identity, argument
  hashing);
- recoverable refresh: change facts, the change journal, live refresh bindings and the refresh
  stream;
- data shape and its transitions under undo, redo and restore: retained storage,
  misfits and row rules, renames;
- end-user identity: `currentUser()` and the request's verified user.

It hands to [Execution](execution.md) the choice of executor for server code, the server worker and its
database packet capture, deadlines, fuel and executor permissions; to [Storage](storage.md) blob storage
and the guards on blob columns; to [Preparation & admission](preparation-and-admission.md) the gate,
effect inference and blast radius over data calls, misfit counting at admission and the compile witness
proofs; to [NF / IR](nf-ir.md) the node grammar the declaration leaves live in; to [Client
delivery](client-delivery.md) publication and serving of the artifact, server rendering and hydration
transport, and the record and list route registry in each render mode; to [Accepted
history](accepted-history.md) the accepted record that carries confirmed row rules and renames; to
[Project](project.md) the `data.database.*` configuration keys, the `.karst/` layout, reset and the
`karst db cleanup` command line; to [Authoring surface](authoring-surface.md) the `cleanup_database`
and data tools, declared renames on agent saves and the confirmation flow that carries misfit choices; to [Browser
runtime](browser-runtime.md) the browser PGlite and SQLite stores; to [Catalog](catalog.md) `recordHref`
and `listHref`; and to [Authored dialect](dialect.md) what authored data code may spell.

Packages:

- `packages/server-operation/src/`: callable contracts, the transport codec, `journal.ts`, `execution.ts`
  (execution coordinator), the privileged `./host` export; `query/` (`QueryRuntime`, the change stream).
- `packages/atlas/src/native-solid-data-operations.ts`: the artifact records, admission, the index
  and module-part codecs, record and list route lookups.
- `packages/db/src/`: `collection-authoring.ts` (the `karst/db` surface), `collection-runtime.ts`
  (operation translation over `CollectionOperationPort`), `collection-dialect.ts`, `collection-dialect-pg.ts` and
  `collection-dialect-sqlite.ts` (the SQL the runtime asks of its engine; `sqliteTablesOf`), `collection-decoder.ts` and `decoder.ts`
  (static effect decoders), `standalone-scope.ts` with its `standalone-postgres.ts`, `standalone-sqlite.ts` and `standalone-save-at-end.ts` bindings (save-at-end's stores `standalone-d1.ts` and `standalone-durable-object.ts`, over `standalone-workers.ts`), `schema-emit.ts`; `shape/` (projection, transitions,
  activation, generation).
- `packages/app-host/src/`: `physical-database.ts` (the physical database and change journal),
  `physical-engine.ts`, `physical-database-pg.ts` and `physical-database-sqlite.ts` (what those run
  that depends on the engine, chosen from the session's provider), `database-port.ts`,
  `sqlite-database.ts`, `sqlite-boot-ddl.ts`, `application-*.ts`, `record.ts`, `pipeline.ts`
  (`argsHash`), `pin-*.ts`, `operation-ingress.ts`, `server-operation-*.ts`,
  `invocation-journal-*.ts`, `query-*.ts`, `module-database.ts`, `shape-*.ts`, `me-stage.ts`.
- `packages/os/src/`: `sqlite-connection.ts` (the SQLite core over a `SqliteConnection` driver),
  `database-source.ts` (port refusals, vehicle failures, the queued source), neither importing Node;
  `browser-sqlite-driver.ts` and `sqlite-worker-protocol.ts` (the browser driver's shared parts, the Worker's messages).
- `packages/project-service/src/`: `sqlite-infrastructure.ts`, `browser-sqlite-infrastructure.ts`, `pglite-infrastructure.ts`,
  `pglite-transport.ts`, `pglite-worker.ts`, `managed-postgres.ts`, `project-database-cleanup*.ts`.
- `packages/client-runtime/src/`: `invocation-*.ts`, `submission-ledger.ts`, `query-transport.ts`,
  `single-flight-settlement.ts`; `image/` (managed queries, live refresh, managed optimism).
- `packages/karst/src/exports/`: `db.ts`, `reactive-data/`, `auth.ts`.
- `packages/auth/src/`: project accounts, everything in that directory.

## Contract

### Declarations

Karst keeps ordinary Solid source and resolves the imported factory before choosing one of five
NF leaves:

| Factory | Client source | Admitted server source |
|---|---|---|
| `solid-js` `action` | `CoreActionDecl` | `CoreActionDecl` |
| `@solidjs/router` `action` | `RouterClientActionDecl` | `RouterServerActionDecl` |
| `@solidjs/router` `query` | `RouterClientQueryDecl` | `RouterServerQueryDecl` |

Each leaf retains the authored initializer call, including the Router key. Resolved `solid-js` or
`@solidjs/router` provenance and the admitted source callable select the leaf; spelling, name and
arity do not. The leaves are legal only as direct statements of a module or of a component body. A
server source is a top-level `"use server"` function, a `"use server"` module export, or an inline
`"use server"` function, the `InlineServerFunction` expression (named `inline-source` in callable
parts and diagnostics; its legal positions are in [NF / IR](nf-ir.md)), used as the source argument
of a server action or query. A callable root (`isCallableRootDecl`, `@karst/nf-core`) is a
`FuncDecl`, an `InlineServerCallableDecl` (a named top-level server declaration) or one of the five
leaves; an inline server function, `useAction(...)`, `.with(...)` and functions a signal or memo
returns are not. Direct calls, `useAction`, `.with`, forms, `.onSubmit`, `.onSettled`,
`useSubmissions`, query calls, preloads and reactive reads are use-site records in
`NativeSolidDataCompileWitness` (`@karst/authoring`), not NF kinds and not artifact rows.

### Server references and the `/_server` wire

A server reference names one callable and one transport class (`operation` or `query`).

| Identity | Commits to | Excludes |
|---|---|---|
| Callable identity | `<module path>#<declaration name>` for a named server function ([NF IR](nf-ir.md#declarations-and-imports)); a directive's content id otherwise. | — |
| Callable version | Contract, effects, authorization, every declaration the callable reaches, the activation pin. | The artifact's `programId` pin, projection kind, export binding, Router key. |
| `serverReferenceId` | `sha256:` over the domain `native-server-reference-v1`, callable identity, version, transport and activation id (`nativeServerReferenceIdOf`). | `programId`, the final image id. |
| Route path | `serverRoutePathOf(callableId)` (`@karst/nf-core`): `<module path>/<name>`. | — |

The artifact's `programId` stays only in the artifact-level pins on every operation row. Admission
compares row pins with the host's, and the query scope narrows by `programId`, so programs stay
isolated without it entering a server reference or query version. Journal rows carry it through the
contract pins (`encodedBinding`, `correlation_request`) as request equality. Compiled client and SSR
UI code carry none of them: a stub names a callable by its callable key (`nativeCallableKeyOf`,
one-to-one with `(callableId, transport)`), a managed action by its action-projection id and
declaration site and a query by its `queryId`, and reads the reference id and query version from the
installed server identity table (`nativeServerIdentitiesV1`; a preview's while one runs) at send.
A plain stub's call returns a promise and never throws: a key the table does not serve, or a retired
runtime, rejects KST_SERVER_TRANSPORT_UNAVAILABLE `pre-accept`. A refusal the gateway answers before
running the call (KST_IMAGE_TRANSITION_PENDING during a release switch) reaches the caller as that code;
the stub does not retry it.

The client calls `/_server/data/<percent-encoded serverReferenceId>` (`/_server/<id>` is also accepted);
`serverFunctionIdFromPathname` percent-decodes the id before lookup. Queries are `GET` with `?args=`; actions are `POST`
with `x-server-function-format` `8` (JSON tuple), `2` (`FormData`) or `3` (URL-encoded). The client transport
(`createHttpInvocationTransport`, `fetchRead`) sends a `GET` that got no answer again after 0.5 s, 1.5 s and 3 s, then
answers KST_SERVER_OPERATION_OUTCOME_UNKNOWN `outcome-unknown`. No answer means the fetch rejected or the try went
15 s unanswered and was aborted. A response of any status is an answer, so a refusal or an undecodable body is not
sent again. The caller's signal, or a query publication guard that fences the read, ends the tries; the caller's
signal also aborts the answered try until its body is read. A `POST` is sent
once with no deadline, since a write whose outcome is unknown may have run. An id the admitted artifact
does not own is KST_SERVER_OPERATION_ROUTE_NOT_FOUND. `/_server/query-refresh` and `/_server/ui-bootstrap/*` are host
paths under the same mount. A `POST` under a mounted UI coverage continuation that cannot reserve continuity runs nothing
and answers KST_MOUNTED_OPERATION_CONTINUITY_UNAVAILABLE (`mount`: an unknown, retired or other-image mount, or a
malformed token; `capacity`: the mount's bound is full).

Headers:

| Header | Direction | Meaning |
|---|---|---|
| `x-karst-transport-codec: canonical-v1` | both | The body uses a typed codec domain (Date, explicit `undefined`, `__proto__` keys). |
| `x-karst-submission-correlation` | request | Base64url canonical JSON `{revision: 1, token}` on a managed optimistic action. |
| `x-karst-correlation-resolve: 1` / `x-karst-correlation-state` | both | Resolve an earlier correlated request without executing; the host answers its state. |
| `x-karst-query-coverage` | request | Revision-1 coverage roster on a query read. |
| `X-Karst-Active-Query-Keys` | request | Revision 3: the client's Router match with each level's params, the active query rows and coverage rosters for single-flight (12,288 bytes, 256 rows). |
| `x-karst-query-binding` | response | Opaque live refresh handle on a query response. |
| `x-karst-unit-result: 1` | response | The action returned the unit result; the value position is omitted. |
| `x-karst-redirect` | response | A thrown `redirect(...)`: status and authored `Location`. |
| `x-karst-invocation-id` | response | The host-minted invocation id. |
| `x-karst-requester: agent` | request | The page made the call while an agent's app action ran on it; the journal row's `requester` is `agent`. |

### Native data-operation artifact

`NativeSolidDataOperations` is syntax-neutral admitted data from which native server references,
Router queries and actions, preloads, active-view refresh and same-response settlement are
generated. It carries no capability, endpoint, query scope, producer generation or committed value.
The semantic revision is `5`.

| Collection | Row identity and rules |
|---|---|
| `serverReferences` | `serverReferenceId`, `(declaration subject, transport)` and `(callableId, transport)` each unique; declaration subject and callable identity correspond one to one. One callable may own one operation and one query reference; they agree on subject, callable and version. |
| `queries` | `queryId` (source `callableId`, normalized declaration site, Router key; for a component-scoped query also module, component and place) and `queryVersion` (argument and result contracts, source callable version, query authority, activation pin, Router key; `nativeRouterQueryVersion`) each unique. Source must be a read-only `query` reference. Component-scoped rows add `declarationOccurrencePath`. |
| `actions` | Action-projection id unique (declaring module, and component and place when nested). Source must be an `operation` reference; several actions may share one. |
| `routes` | Exactly one tree: one root, every other route names an existing parent, no cycle. |
| `reads` | `queryUseSiteId` and `(ownerId, occurrence)` unique; settlement class `route-preload` (one owner route, literal or route-parameter projections, an argument count from the source's required count up to its full count, unbounded with a rest parameter; another count refuses user KST_ROUTE_PRELOAD_ARGUMENT_COUNT), `active-key`, or `ordinary-revalidation` (no owner route). |
| `activeView` | For each leaf route, every `route-preload` or `active-key` read owned by that leaf or an ancestor. |
| `exports` | `(side, projectionId)` unique; one server coordinate may carry the operation and query references of the same callable. |
| `optimisticMappings` | `OptimisticMappingV1`, one per mapping site. |
| `routerRoutes` | Router rows, with optional `record` (revision 4) and `list` (revision 5) collection names. |

Router keys are Solid cache-sharing keys and may repeat across producers; refresh authority is
bound to the exact source reference, arguments, scope and generation. Collections order bytewise;
discovery order never selects identity.

Encoding (ReleaseImage entry `native-solid/data-operations.bin`): a canonical JSON index `{domain:
"native-solid-data-index-v2", revision: 5, rootRouteId, parts}`, where `parts` lists the part ids, one
per module, by module path. Each part is canonical JSON `{domain: "native-solid-data-module-v1",
modulePath, rows}` stored at `native-solid/data-parts/<hex>.bin` under its `b3:` id. The self-contained browser
carrier uses domain `native-solid-data-serving-v1`. The data authority digest always names the index;
neither index nor parts contain the ReleaseImage id. Lookups: `nativeRecordRoutesV1` and
`nativeListRoutesV1` (collection → full paths in depth-first pre-order), and `nativeServerIdentitiesV1`
(revision 2: each callable key's reference id; each action's declaration site and reference; each query's
version, source reference, Router key and declaration; the single-flight roster of active-view reads by
leaf route with their query versions; and optimistic mappings).

### Transport

Arguments and results cross one codec (`canonical-codec.ts`). Domains:
`karst.server-operation.v1/value`, `…/tuple`, `…/native-tuple` (a tuple holding a supplied
`undefined`, `FormData` or `URLSearchParams`), `…/unit` (the unit result is the
fixed string `karst.server-operation.v1/unit\n`), `…/response` (a result with a revalidation
selection or redirect), each optionally suffixed `/dated` or `/optional`. A revalidation selection
is at most 4,096 characters (`REVALIDATE_SELECTION_LIMIT`). Canonical tuple bytes own equality and
durable identity; object insertion order does not change them. Admitted values: JSON data, plain
and null-prototype records (every own enumerable data property, including `__proto__` and
`constructor`), exact-prototype finite `Date` with no own properties, explicit `undefined` in
supplied optional positions and in own record properties, and native forms in the trailing action
position. A callable contract (`TransportTupleContract`) may name `optionalFrom` and a `rest`
contract: a server function's final rest parameter makes `rest` its trailing action position, and
every argument past `elements` validates against it, explicit `undefined` included. A tuple
holds at most 4,096 arguments (`MAX_TRANSPORT_ARGUMENTS`, `transport-value.ts`), because an
executor spreads it into the call; a longer one refuses `tuple-arity` (KST_SERVER_OPERATION_INPUT_REFUSED on the `/_server`
transport). Tuples of different supplied length are distinct identities.

### Invocation journal

`JournalPort` (`journal.ts`) is the durability port; `invocation-journal-pg.ts` implements it over
`karst.invocation_journal` and `karst.invocation_attempts` through a `DatabasePort`, with the
`karst_`-prefixed tables and statements of `invocation-journal-sql.ts` on a SQLite port (its
`provider`); `memory-journal.ts` in memory. Each write method runs in one `transaction`, and
`get`/`recover` run one `readStatement`: one statement and no transaction, an extended query on `pg`
and a leaseless worker statement on borrowed PGlite. It takes only selects the host wrote, since
nothing enforces read-only. A failed start, commit or rollback, a statement failure no body answers
(a repeated open attempt answers `attempt-already-open`, found by constraint name, or on SQLite by
re-reading the open attempt), a failed release on `pg`, or the port's `nested-transaction` refusal,
is `adapter-failure` on a write and throws `InvocationJournalReadError` on a read; a row that fails
re-validation throws `InvocationJournalCorruptError`. No driver error crosses. A write refused as
full is `adapter-failure` carrying the closed KST_BROWSER_STORAGE_QUOTA_EXCEEDED (`refusal`); a claim or acceptance carries it
unless its insert found the row, and `resolveCorrelation` never does.

The journal's port is `hostWritten`, so it has no parameter limit, because query results are written
through it, where an application statement binds at most 8 MiB. Postgres gives it its own pool, and
PGlite and a browser SQLite store use `hostPort`, so their 64 MiB frame is the limit.

| Operation | Result |
|---|---|
| `accept(record)` | Durably accepts a host-minted invocation with callable, version, encoded binding and encoded arguments. |
| `claimCorrelation(claim)` / `resolveCorrelation(request)` | `accepted` · `joined` · `committed` · `terminal` (with the invocation id) · `unknown` · `refused` · `invalid-value` · `adapter-failure`. |
| `openAttempt(id)` | Opens the next monotonic fence. |
| `transactAttempt(id, fence, work)` | Runs `work`, then records its decision in one transaction that locks the invocation and rechecks the fence first; that recheck is the guarantee. Here `work` gets no database access, so it runs before that transaction, and is skipped when an unlocked read already shows the fence is not open (the application runner skips that read). `commit` and `discard-and-commit` write the fence and encoded result in that transaction; `rollback`, an invalid decision or a throw marks the attempt `rolled-back`; `keep-open` rolls back the work and leaves the attempt open. A failed recheck rolls back, records nothing and answers its refusal (`stale-fence` after a later fence). Calls for one fence are not serialized: a second may run `work`, and at most one records. Application work joins an attempt through `transactInvocationAttempt` on the application transaction, where `rollback` and `discard-and-commit` also undo its writes. |
| `rollbackAttempt(id, fence)` | Durable proof that the fence's database work never commits; refused once a terminal stands. It takes the invocation lock, so it waits for an attempt transaction that has begun; a body still before its first database call keeps running, and its first database call then refuses. |
| `settle(id, outcome)` | Publishes `succeeded` (encoded result), `failed` (sanitized fault), `rejected` (published handler reject), `kept-writes` (the immediate terminal: sanitized fault or published reject, on the open attempt) or `outcome-unknown` (KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN, on an open or rolled-back attempt with no committed fence). A committed fence refuses both new kinds. |
| `get(id)` / `recover(id)` | The encoded-only `DurableJournalRecord`. |

Phases are `accepted`, `attempting`, `committed`, `settled`. Errors are a closed `JournalErr`
reason set. Production invocation ids are `inv:<random UUID>`. Each row records `requester`: `agent` when its
request carried `x-karst-requester: agent` (`REQUESTER_HEADER`; the page's transport sets it while an `app_act` or
`app_observe` runs on it, from the run's start to its end); else the adapter writes `person` (the column has no
default). It only attributes the row, for a replay's extract, and grants nothing.

A replay sends the person's recorded writes again through the host control route `/__karst/replay/invoke`
(`replay-invoke-protocol.ts`): one row's callable id, version, encoded arguments and invocation id. The host runs
the operation the image it serves holds at that version, under its anonymous session, with that id in place of a
minted one (`invokeRecorded`, `operation-ingress.ts`), so the rows it writes get their recorded ids; a second send
joins the first as a duplicate `accept` does. It answers the terminal kind and code that invocation's journal row
holds (`terminalOf`), or the refusal's code, never the result. Only the host's bearer reaches it: the gateway refuses the path to browsers, and the service's replay route
(`replayInvoke`, `project-browser-service.ts`) is its one caller, for the entries of the replay it serves.

A call the host accepts afresh reads no record. `openAttempt`, `transactAttempt` and `settle` each
check the phase, fence and rollback proof under the invocation's row lock, so the coordinator
(`execution.ts`) drives from what `accept` wrote and what those writes returned. A drive calls `get` only where
durable truth decides: after a duplicate `accept`, a correlated call's first request included; after a refused
write, an adapter failure, a throw or a commit report that disagrees with its work; and before reporting an
open attempt. `observeTerminal` polls `get`. A stale record ends in a refusal, which re-reads. The exception:
after an ambiguous `openAttempt`, the record's `maxFence` tells a fence opened since, so a fence
another process opened can be adopted. Both processes may then run the handler's work before its
first database call, but at most one run commits, and if it rejects, the other process can settle
`failed` first. A host never adopts a fence it is running: transactional runs join the runtime's
`ImmediateRunSet` for the length of their attempt, as immediate runs do.

Native `/_server` queries are not journaled: like a program query, one runs once in a `repeatable read read
only` snapshot and writes no row (`invokeQuery`, `server-operation-runtime.ts`). It answers its value, its
coded reject, or a KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN that names no fence. The host names the query on its Worker invocation
(`executeQuery`); each write of the Worker's database port (collection write, `drizzle` `insert`/`update`/
`delete`, raw `execute`) then refuses user KST_WRITE_IN_QUERY `{reason:"query-snapshot-write", query}` before insert
preparation or any packet, and an author `catch` decides the answer. In server rendering, after the page shell
is sent, it refuses the document (KST_SSR_REFUSED_AFTER_SHELL with that cause). A write reaching the snapshot is the system KST_QUERY_HOST_AUTHORITY_FAILED.

Correlation: a client token is 128 random bits as 32 lowercase hex. The host stores
`correlation_digest` = SHA-256 of `invocation-correlation-v1\0<token>` (unique index),
`correlation_owner` (session id and incarnation), `correlation_user` (the user who claimed it, null
signed out) and `correlation_request` (program, version, image, activation and server-reference
pins) beside the callable, version, binding and arguments (`invocation-correlation.ts`).

### Action responses

A server action may return `reload({ revalidate })` (unit result) or `respond(value, { revalidate })`
from the pinned `@solidjs/web`, or throw `redirect(path, { status?, revalidate? })`.

| Selection | Collection and client revalidation |
|---|---|
| Omitted | The admitted active reads are collected; Router revalidates every key. |
| `""` | None. The action still commits. |
| `*` | All: the full roster is collected and `*` forwarded. |
| Keys | Prefix match on the comma-split pieces (`orders` also selects `ordersByCustomer`). |
| Unmatched key | Collects nothing; never widened. |

`revalidateSelectionMatcher` is the one matcher for server collection and client revalidation.
Server code reads query keys with `query.key` and `query.keyFor(args)` under the Karst key rule.

### Managed queries

`QueryRuntime` (`query/runtime.ts`) behind an injected `QueryProducerPort`: `openBinding`,
`offerSnapshot`, `refreshSnapshot`, `beginSubscriberReplacement`, `retireScope`, `shutdown`. The
entry key is query version × canonical argument tuple × host-issued query scope; the subscriber key
is runtime owner × read occurrence.

| State | Value | Error |
|---|---|---|
| `unresolved` | No selected entry. | — |
| `pending` | No authoritative value yet. | — |
| `ready` | Validated, complete, server-committed value for the exact key. | — |
| `stale` | Last matching value during refresh or disconnect, or after failure. | Sanitized failure when present. |
| `failed` | No successful value for this key. | Sanitized failure. |

A page's managed read returns a `stale` entry's value, except when its failure is a server code fault (the server
function's own code failed): it throws that failure, as it throws a `failed` entry's
([Client delivery: Limits](client-delivery.md#limits)).

A query scope (`QueryScopeId`, `query-scope.ts`) is an opaque host-minted value narrowed by
tenant, activation, anonymous session id and incarnation, program, and user (null signed out, one
value for every visitor). Equal scopes guarantee that sharing a result is authorized.

Typed Router keys: a tuple that needs a typed codec domain or holds an own `__proto__` key uses the
native query name `authoredName~karst~<encodeURIComponent(canonical tuple)>` and a zero-argument
source (`createTransportQuery`). Compiled and interpreted clients, SSR and the host's key admission all key by it.

### Coverage and optimism

The public library is `karst/reactive-data`: `withLiveRefresh(query, { pollIntervalMs? })`,
`withOptimism(action, { updates })` and `createOptimisticView(query, args, { key? })`. The
composition root may install `ReactiveDataProviderV1` with optional `refresh` and `optimism` drivers.
`withOptimism` only adds submit hooks; the action keeps stock Solid semantics, so a plain signal write made in the
synchronous handler run that invokes it commits when the action settles (a `createOptimistic` flag shows at once).

| Record | Owner | Content |
|---|---|---|
| `OptimisticMappingV1` | `@karst/atlas` | Mapping site, action site and operation reference, query site and query reference, argument template, ordered prediction templates, view contract (finite-number scalar, or record list with one scalar key). |
| `ManagedDispatchV1` | `@karst/client-runtime` | Fresh token, submission id and sequence, owner and occurrence, image and mapping, frozen arguments, enrolled views with expanded operations. |
| `QueryCoverageRequestV1` | `server-operation/query` | Roster revision and the ordered token array for one query request. |
| `InvocationCoverageV1` | `server-operation/query` | One row per token: `covered` (committed fence and encoded result), `uncovered`, `unknown`. |
| `QueryResponseMetadataV3` | `server-operation/query` | Native key, source reference, encoded arguments, opaque binding, paired stream head, value digest (SHA-256, domain `query-response-value-v1`), coverage or `null`, optional `coverageFault`. |

`x-karst-query-coverage` (`query/coverage.ts`) is base64url canonical JSON `{revision: 1, rosterRevision, tokens}`:
`rosterRevision` a positive safe integer, at most 256 distinct tokens of 32 lowercase hex, the header at most 12,288
bytes. Its closed refusals are `malformed-request`, `too-many-tokens`, `duplicate-token`, `request-too-large` and
`noncanonical-request`; the host answers each, and the header on a non-`GET` request, with KST_SERVER_OPERATION_INPUT_REFUSED
`invalid-coverage-roster`. A token is `covered` when its journal row has a positive committed fence and a decodable
result, `uncovered` when both are null, and `unknown` when the row is missing, belongs to another session or
incarnation, or is anything else (`readInvocationCoverage`, `physical-database.ts`). Evidence over 262,144 bytes yields
coverage `null` with a `coverage-bytes` capacity fault.

Predictions are a closed union: `set` (key, fields), `add` (scalar `by`, or key, field, `by`), `remove` (key), `insert`
(row, result key). A list row exposes `key`, `id`, `data`, `provisional` and per-submission provenance with status
`pending`, `awaiting-data`, `outcome-unknown`, `target-missing` or `native-held`.

Bounds (`SUBMISSION_LEDGER_LIMITS`, `submission-ledger.ts`): 16 pending per owner and action, 256 per session; 64
terminal per owner and action, 4,096 per session; arguments 65,536 bytes (`QUERY_WIRE_MAX_ARGUMENT_BYTES`); results and
one coverage record 262,144 bytes. Per managed view (`karst/src/exports/reactive-data/managed-optimism.ts`): 65,536
bytes of predictions per dispatch and 256 roster tokens.

### Live refresh

A live refresh binding (`QueryRefreshBindingRecord`, `query-refresh-binding.ts`) holds its handle, identity (session
and incarnation, user, login session, release image, activation), value head, read dependency, scan position, optional
dirty head (the latest relevant change after the head, or the scan position an environment change marked it at) and an
optional shape fence. The read dependency is a set of journal table names or unknown, frozen at mint from the query's
read union ([Live refresh](#live-refresh-1); `readDependencyOf`, `query-snapshot-producer.ts`).

The refresh stream is `POST /_server/query-refresh` with `{bindings}` (1–64 distinct handles; `query-wire.ts`). The
answer is `application/x-ndjson`, one `{index, event}` per line for `bindings[index]`: `ready`, `refresh`, `disconnect`
(carried elsewhere; it ends the binding here), `close` (fence) or `failure` (KST_QUERY_PRODUCER_INVARIANT_BROKEN). Within a response each binding
keeps its own generation pin, after-head scan, live subscription and terminal frame (scans begun in one turn, a response's
attach scans or a wake's or poll's recovery scans, share a read snapshot and one journal read per scan position); a binding can be subscribed on several responses at once ([Live refresh](#live-refresh-1)). When every binding is refused the request is refused before
response headers; otherwise a refused binding gets its own `failure` frame and the others stream. A binding attaches
only for the user and roles it read as: another user's, a signed-out or a changed-role request is refused as for any
binding it cannot attach, and the client refetches. This covers a binding minted after its user's close. A blank
keepalive line goes out every 30 s; the client synthesizes `disconnect`.

`POST /__karst/query-bindings/close` (`user-assertion-protocol.ts`) closes bindings when a user's sessions or role
change. It is a host control route: bearer-only, refused to browsers by the gateway. Its body is `{userId, sessions}`,
with `sessions` `"all"`, `{only: <session>}` or `{except: <session>}`; it answers `{ok: true, value: {closed}}`, and a
malformed body answers 400. It scans every image's bindings on this host: each match on a stream gets the `failure`
frame a refused binding gets, and each match is disposed, so its handle attaches for nobody afterwards; a stream still
admitting a closed binding's siblings sends it that frame in place of `ready`. Another user's bindings are not touched.

Change facts (`query/change-stream.ts`): one group per transaction, kinds `row` (table), `shape` (scope
`table:<journal table>`, or `project`), `scope-unknown`; `none` writes nothing. A group is deduplicated and ordered
row < shape < scope-unknown, text order within a kind; `ordinal` is the index in that order (`canonicalChangeFacts`).
More than 128 facts throws an uncoded `RangeError`. A transaction that records `scope-unknown` stores only that fact
and drops its row facts. Stored in `karst.change_stream_heads` (stream id, incarnation, head, floor) and
`karst.change_facts` (stream id, incarnation, position, ordinal, kind, scope). The journal id is `project-changes`;
its incarnation is the constant `project-changes-incarnation-2`, which nothing rotates, so a reset database reuses the
same cursor identity. An append increments the single head row (`head = head + 1`), whose lock is held to commit, so
position order is commit order and a missing position is corruption. A scan returns `incremental` groups after a
cursor, or `full-snapshot` with reason `initial`, `malformed`, `stream-mismatch`, `below-floor` or `gap` (also for a
cursor past the head).

### Collections

`karst/db` exports `collection`, `find`, `findOne`, `findById`, `count`, `aggregate`, `distinct`, `create`,
`createMany`, `update`, `remove`, `updateMany`, `removeMany`, `relationshipOptions`, `transaction` and `drizzle`
(`collection-authoring.ts`). `collection(name, fields, { title?, access? })` returns a frozen declaration marker with no
database authority. While `collectCollectionDeclarations` (`collection-collector.ts`) runs, `collection()` also records
its name, fields, title and access; with no collector installed it retains nothing.

| Descriptor | Members | Physical column |
|---|---|---|
| `text`, `number`, `boolean`, `date` | `required?`, `unique?`, `default?` (a date default is epoch ms), date `stampWhen?`, number `decimals?` | `text`, `double precision`, `boolean`, `timestamptz` |
| `enum` | `values`, `colors?`, `multiple?`, `required?`, `unique?`, `default?` | `text` (no CHECK); with `multiple: true`, `jsonb` |
| `json` | `required?`, `unique?`, `default?` | `jsonb` |
| `blob` | `required?`, `unique?` | `jsonb` holding `{ref, name?}` |
| `relationship` | `collection`, `required?`, `unique?` | `<name>Id uuid`, foreign key `ON DELETE RESTRICT` |
| `join` | `collection`, `on`, `hasMany?` | none (reverse relation) |

Fields are optional unless `required: true`. A number's `decimals`, a whole number from 0 to 10, is display metadata like an enum's `colors`: catalog views show that many digits after the decimal point and forms step by it (`price: { type: "number", decimals: 2 }` shows 5.2 as 5.20); stored values keep full precision, and a change of only `decimals` or `colors` is no shape change. Any other value refuses `invalid-member`. `title` names one scalar field. `id` and names beginning `_` are reserved. A date's `stampWhen` is `"create"`, or names another enum, boolean or text field and a value it holds (`{ status: "Resolved" }`), on a date with no `required` or `default` (else `invalid-stamp`); [writes keep it](#collections-and-writes).

`multiple: true` makes an enum hold a set of its values (`sharedBy: { type: "enum", values: ["Ana", "Ben"], multiple: true }`); it decodes to the `enum-set` `FieldType` kind (`ladder.ts`), whose physical column kind is `json`, and `data_schema` and the collection facts report it as `{ type: "enum", multiple: true }`. `multiple` is `true` or absent and only on an enum, and a multiple enum is not `unique` (both `invalid-member`); it is no `title` and no `stampWhen`'s watched field (`invalid-stamp`). Its `default` is a non-empty array of listed values, each once, decoded in `values` order. A row stores the set as a JSON array in `values` order, and an empty set as NULL, so `required` means non-empty. A later reorder of `values` rewrites no row.

`access` declares who may read and write a collection's rows, as literal data. [Access rules](access-rules.md) owns its grammar, admission and compile: the compile binds reads and writes when a binding supplies a context.

Operations: `find` (where, sort, limit, offset, select, labels, rollups), `findOne`, `findById`, `count`,
`aggregate` (where, groupBy, measures, sort, limit), `distinct` (field, where, sort, limit), `create`, `createMany`
(returns `{count}`), `update` (requires `id`; an optional `where`, taking what `find`'s does, guards the row), `remove`,
`updateMany` and `removeMany` (require `where`, return `{count}`), `relationshipOptions({collection, field})` (at most
500, else KST_RELATIONSHIP_OPTIONS_TOO_MANY). In `update` and `updateMany` data, a number field also takes `{ $inc: n }`
with `n` finite; any other object on a number field, `$inc` on a field that is neither number nor `json`, and `$inc` on
`create` are KST_COLLECTION_OPERATION_INVALID (KST_BULK_CREATE_ROWS_INVALID on `createMany`). A `json` field's object
stays data. Where operators: `equals`, `not_equals`, `in`, `not_in`, `exists`; ordered comparisons for number and date;
`days: {from?, to?}` or `months: {from?, to?}` (one per field) for date: whole days within ±36,500 of today's UTC date at
capture, or whole calendar months within ±1,200 of its UTC month, integers, both inclusive, an omitted end open, read as
Date bounds; `contains`, `like`, `not_like` for text; `exists` only for blob. A multiple
enum takes only `includes` (one listed value), `includes_any` (a non-empty list of them) and `exists`: `includes` is
`includes_any` of one value, `coalesce(col ?| array[...]::text[], false)` on Postgres and `exists (select 1 from
json_each(col) ...)` on SQLite (`includesAny`, `collection-dialect.ts`), and a null set matches neither. Any other
operator, a bare value, or an `includes` or `includes_any` value of another form on one refuses KST_COLLECTION_OPERATION_INVALID `invalid-filter`, its message naming the
three; so do `sort`, `groupBy` and `distinct`'s `field` (`invalid-sort`, `invalid-option`), whose message names a
count per value with `where: { f: { includes: v } }`. A rollup pick of one returns its array. To-many relation
filters take `some`, `none`, `every`. A bare field value is `equals` (`{ customerId: id }`) in `Where` and at runtime;
`json`, `blob` and a multiple enum take operators only. Default `limit` is 100 per level (`null` for all); `id asc` is always the final
order. `labels: true` adds `_labels` (stored key → `{label, collection, field?}`, `field` the title field when the label is
its value) and `_label`, a missing or empty title labelling by id; only stored to-one relationships carry labels, each target's title read through the relational query's
`with` in the rows' query (`collection-runtime.ts`). `rollups` (`find`, `findById`) maps a name to `{from, on, where?}`
and one `aggregate` measure, `{count: "all"}`, or a pick `{latest | earliest: field, by}` over the `from` records whose
reference `on` stores the row's id, `where` over `from`'s stored fields. A pick is `field` (no json or blob field) of
the record with the greatest (`latest`) or least `by`, a number or date field, the greater or lesser id among equal
ones; a record whose `by` is null is skipped. It adds `_rollups` (name → value; over no records `count` and `sum` are 0, others
null), each a correlated subquery under `from`'s read rule, except that `count: "all"` counts every linked record `where` matches;
a name that is a field or relation, an unknown `from` or an `on` not linking to the row's collection is KST_COLLECTION_OPERATION_INVALID.

`aggregate` and `distinct` are reads, each one `select ... group by` statement through `count`'s reader; `where` works
as in `find`. `aggregate` returns one row per group, the `groupBy` fields then `measures`. A measure is `{count: true}`,
`{sum: field}` or `{average: field}` on a number, or `{min: field}` or `{max: field}` on a number or date. `measures` is
required and non-empty; no measure repeats a `groupBy` name or is named `__proto__`. `groupBy` and `distinct`'s `field`
name a stored field that is no `json`, `blob` or multiple enum. With no `groupBy` it returns exactly one row and refuses `sort` and `limit`;
over no records a `count` is 0 and every other measure is null. `sort` names a group field or a measure, unsorted group
fields last, ascending; `limit` is as in `find`. `distinct` returns `field`'s values, a null once, ordered by value
(`sort` `asc`, the default, or `desc`). Invalid options refuse KST_COLLECTION_OPERATION_INVALID naming their path.
Measures are unaliased and `order by` repeats them: rows map by position; two long aliases truncate to one 63-byte name.

The `drizzle` facade exposes `select`, `selectDistinct`, `selectDistinctOn`, `insert`, `update`, `delete`, `execute`,
`$with` and `with` over the generated `pgTable` objects (`createDatabase`, `module-executor.ts`). `$with(alias).as(q)`
takes only an unconsumed accounted SELECT builder, or a function of the facade returning one, and `with` only
same-request CTEs and selects. Refused with user KST_DRIZZLE_FORM_UNSUPPORTED naming the member, before any packet:
other CTE forms; `prepare` on a write; `onConflictDoUpdate`, and `using`, `from`, `onConflictDoNothing`, `limit`,
`orderBy` on writes; `insert(...).select(...)`; a builder inside another query (`inArray`, `exists`, `union`); a callback
argument; `returning` beyond the written table's columns; a builder's second step; any member outside the roster
(`$count`, `db.query`). `drizzle.transaction` refuses KST_DRIZZLE_TRANSACTION_UNAVAILABLE.

`CollectionOperationPort` (`collection-runtime.ts`) is the one port both the host and standalone
exports implement: `transaction` (one operation's), `group?` (authored `transaction`), `validateCreate?`, `query`, `insert`, `insertMany`, `update`
(with its optional guard and increments, apart from the plain values), `remove` (with its optional guard). Each write takes `returning`, the fields it needs beside the id, and answers those fields and the id; `update` and `remove` answer `undefined` when they wrote no row. Unbound, every operation and the facade throw KST_CAPABILITY_USED_OUTSIDE_REQUEST.

Row ids: `mintRowId(mutationId, counter)` (`shape/mint.ts`) is a UUIDv8 from SHA-256 of `mutationId
\0 counter`. The mutation id is the invocation id for a server operation and the request id for other
host requests. A replayed `data_create` writes its recorded ids instead ([Authoring surface](authoring-surface.md)).

### Application database

| Kind (`data.database.kind`) | Database | Started | Ownership |
|---|---|---|---|
| `pglite` | One PGlite worker per project at `.karst/runtime/pglite`, socket `.karst/sockets/pglite.sock` | Lazily (see Rules) | The project process; generations borrow transactions. |
| `postgres-managed` | A Docker container from a digest-pinned image (PostgreSQL 16.14), a port on `127.0.0.1` (Rules), database and user `karst`, named volume | Eagerly on each reconcile | Karst creates, starts and stops it (`docker rm --force`, a kill; the volume is kept and committed data survives through WAL crash recovery). Karst never removes the volume. |
| `sqlite` | The file `.karst/runtime/sqlite`, with no process of its own; on a browser host a store in OPFS, owned by one dedicated Worker | When a host or a parent read first opens it (see Rules) | Native: each host child opens its own connection on its host thread; the parent opens one per use through `sqlite-infrastructure.ts`. Browser: the Worker holds the only connection, and every host child and parent read is a client of it (`browser-sqlite-infrastructure.ts`). |

PGlite data templates (`pglite-data-template.ts`): only an empty data directory (or one holding an
interrupted-restore marker) is restored, from `<template dir>/<key>`
(`KARST_PGLITE_TEMPLATE_DIRECTORY`, an empty value unset, else `~/.local/share/karst/pglite-templates`).
The key digests the format, runtime files, open options and boot-DDL marker
(`pgliteDataTemplateKey`). Every PGlite open adds `-c shared_buffers=16MB` (`pgliteOpenOptions`; the
browser Worker repeats it), because initdb's 128 MB pool would stay resident in wasm memory. A
missing, unreadable or size-mismatched template falls back to PGlite's own creation, which then
publishes the template and removes every other key's, other Karst versions' included.

Boot DDL: PGlite applies schema `karst`, the invocation journal and the storage tables in one
statement only when the schema comment `boot-ddl b3:<digest of the DDL>` differs, so boot
DDL must stay idempotent. `postgres-managed` runs `applyBootDdl` on every host boot: the namespace,
signing-key (`karst.jwks`), storage and invocation-journal DDL.

SQLite source (`sqlite-connection.ts`, the core every host runs over a `SqliteConnection` driver: `node:sqlite` in `sqlite-database.ts`, sqlite-wasm in the browser's Worker):
`openSqliteDatabaseSource` installs the engine, which no other host loads, and opens one `node:sqlite` connection on the host thread. Before anything else it reads `application_id` and `user_version`: a file that is not SQLite, holds another `application_id`, or holds objects with no identity refuses KST_SQLITE_FILE_REFUSED `foreign`; a Karst file of another `user_version` refuses KST_SQLITE_FILE_REFUSED `format`, and nothing migrates; a Karst file whose `project-instance` row in `karst_control` names another project refuses KST_SQLITE_FILE_REFUSED `other-project`, and one with no such row refuses `foreign`. None of these changes the file, and starting a project that has served keeps the code and its repair. `readSqliteDatabaseProjectInstance` reads the same row for the Project Instance Identity without changing the file: read-only, and immutable (no `-wal` or `-shm` created) when no `-wal` lies beside it; a `-wal` is read through, which may create a `-shm`. It answers nothing where the open would claim the file or refuse it `foreign` or `format`. An empty file is stamped, with its `project-instance` row, in one `BEGIN IMMEDIATE`. The connection then sets the driver's `journal_mode` (`WAL`, on Node and in the browser's Worker; read back, and refused if the file answers another), `synchronous=NORMAL` (a commit survives a process crash; an OS crash or power loss can drop the latest commits after they were reported), `foreign_keys=ON`, a 4 MB
`journal_size_limit` and, on Node, `timeout: 0`, and returns `port` and `hostPort` over one queue, so no statement
lands in another's transaction. The whole open retries on errcodes 5, 517 and 261. Opened `lazy` over an absent file, the source answers reads from an in-memory database stamped and given the boot DDL as the file would be; its first `transaction` opens the file as above and serves from it from then on, a read that finds the file present opens it first, a refusal of that file keeps KST_SQLITE_FILE_REFUSED and its repair through the port, and `close` stops that open's retry and, before any write, leaves no file. Boot DDL (`SQLITE_BOOT_DDL`: the control row
table and its `position` row, the journal and storage tables) reads the `boot-ddl` row of
`karst_control` first, so an unchanged open takes no write lock, and applies in one `BEGIN IMMEDIATE`
only when its digest differs. `transaction` is `BEGIN IMMEDIATE`, retried with async
backoff until `SQLITE_BUSY_RETRY_LIMIT_MS` (past the longest handler deadline; 0 in the browser's Worker, which holds the only connection), then a `busy` failure
(KST_DATABASE_EXECUTION_FAILED); a failed COMMIT is rolled back. `transaction` with `{ foreignKeys: "checked-at-commit" }`, which only shape code passes and only SQLite reads, sets `foreign_keys=OFF` before `BEGIN IMMEDIATE`. A transaction that wrote commits only if
`pragma_foreign_key_check` finds nothing, else it rolls back with errcode 787, and foreign keys return in `finally`; if they do not read back on, the connection closes. `readSnapshot` is a lazy deferred `BEGIN` with `query_only=ON`, reset on every settle, under the 1 s idle timer. `previewSnapshot` is a deferred `BEGIN` that reads `main.sqlite_master` at once, because temporary DDL reads nothing of `main` and would leave the snapshot unfixed, with `query_only` off until the source's `readOnly`, which the port calls after its temporary DDL; it rolls back on every path, the body's return included, and turns `query_only` off, and a failed rollback, or a row still in `temp.sqlite_master`, closes the connection and throws a failure that has no errcode. On Node the port rejects with it; in the browser Worker it records a storage failure and the Worker stops, while the frame client's rollback hears no failure, so the preview's reads return, and the successor Worker opens a new connection. SQLite fails only the statement, so `transactionAborted` stays false; a statement that leaves no transaction (`isTransaction`), or a driver failure with no errcode (a RETURNING integer past 2^53 cannot read), ends the session: it answers every later statement and the commit, rolls back, and nothing autocommits. A statement takes `$1..$n` or `?` with a matching count. By SQLite's tokens, a second statement, a NUL, transaction control, `PRAGMA`, `ATTACH` and `DETACH` refuse. Safe integers and booleans bind as INTEGER, bytes as BLOB. The source yields through its driver (`setImmediate` on Node, `setTimeout` in the Worker) once 4 ms passed since its last yield. `close` rolls back a held transaction and stops a `BEGIN` retry; what follows answers a vehicle fault. The connection registers `karst_backend_pid()` (the pid on Node, a number minted per open in the Worker) and `karst_write_transaction()`, a counter bumped per `BEGIN IMMEDIATE` and NULL while no write lock is held; a storage mutation proves its lock with them.

On a browser host the `opfs-sahpool` VFS keeps every access handle of its pool for its whole life, so one context holds the store and the parent cannot open a second connection beside a host as it does on Node. A dedicated Worker of the service's serving side (`providers/sqlite-worker.mjs`, from `sqlite-worker.ts`) holds the pool, opens `/data.sqlite` and runs the core unchanged over an oo1 adapter, because the core's SQL functions must answer synchronously beside the connection. Every host child and parent read reaches that connection by the frames below, and a long statement stalls every client of the store, not the host thread. The adapter copies oo1's `resultCode` to `errcode`, binds a JS number as REAL, sets `locking_mode=EXCLUSIVE` and `wal_autocheckpoint=0` before the first read so that the core's `journal_mode=WAL` takes, retries nothing on `busy`, yields through `setTimeout`, and refuses an integer result past 2^53 with a failure that has no errcode, as `node:sqlite` does. The start message carries the registry's project instance id (never `.karst/state/project-instance.json`'s, which a browser host re-mints each boot), whether the registry says the project has served from the store (`retained`), and the boot DDL as text, because the physical engine's graph cannot load in the Worker. A retained store whose pool has no `/data.sqlite` refuses KST_SQLITE_FILE_REFUSED `absent`. The store's lifetime, locks, registry and failure rules are in [Browser runtime](browser-runtime.md#browser-durable-stores).

Borrowed transactions (`pglite-transport.ts`): `connectBorrowedPGlite` returns `port` for application
statements and `hostPort` for host-written SQL over one source, and speaks `bind`, `connect`,
`begin`, `query`, `commit`/`rollback`, `release` to the worker server
(`startPGliteWorkerServer`). A lease reuses a connection whose last lease settled (any other end releases it); its session refuses once the lease ends. A refused `begin` leaves the connection open and answers a `release` sent meanwhile. `connectBorrowedSqliteStore` speaks the same frames to the same server over a SQLite database (on
a browser host the store's Worker, whose connection applied the boot DDL at open) and returns the same pair of ports over a
`SerializedDatabaseSource`. The frames gain `control` (a savepoint statement of a held lease, which `query` refuses as transaction control, or a preview lease's `PRAGMA query_only=ON`), `begin` options `mode` (`write`, `snapshot` or `preview`) and `foreignKeys`, and `query`'s `expectation` and `temporary` (a preview's temporary statement, valid only in a lease). The server refuses a preview lease's `commit` frame with `transaction-control` and holds the lease until its rollback or release. A `COMMIT` statement inside a `query` frame ends PGlite's transaction early, so after a PGlite preview lease rolls back the server reads the catalog with `pg`'s end statement and, when a temporary object remains, answers the rollback with a failure and makes the worker unavailable; SQLite's Worker core runs its own check (`previewEndedByDatabase`). When nothing remains (after a rollback, release or dropped socket alike) and the lease ran a `temporary` query, the PGlite server answers the rollback, then, before the next lease, runs a plain `VACUUM` of `pg_class`, `pg_attribute`, `pg_type`, `pg_depend`, `pg_rewrite` and `pg_namespace` through `query`, outside a transaction: a rolled-back temporary view leaves about 3.4 KB of dead catalog rows, PGlite runs no autovacuum, and a vacuum deferred over many previews ratchets, since index pages do not shrink. A failed vacuum leaves the worker serving and counts `pglite.preview.vacuum-failed`; the next preview lease that runs a `temporary` query vacuums again. A failed commit is answered and the server serves on: the Worker rolled back or stopped itself. On a browser host serving runs the server and publishes it on the sandbox channel at `.karst/sockets/sqlite.sock` (or `pglite.sock`), so a page's database read never waits on authoring; authoring's lifecycle reaches the store through serving's `databaseStore` requests (`browser-store-port.ts`: `inspect`, `binding`, `ensure`, `validateRetainedBinding`, `serving`, `stop`), verifying its mutation lease before SQLite's `binding` and every PGlite request (serving's own stop at its close, after a store was opened that authoring did not stop, checks no lease: it only releases the store this process holds), and its own reads connect to the socket as a host does. `readStatement` is one `query` frame with no lease, on one connection
the source opens at the first read and shares between reads; the worker's scheduler runs it between
transactions, outside any. A socket's first request must be `bind` carrying the worker's exact
binding `{revision: 1, projectInstanceId, incarnation, token, manifestDigest}`; any other first
request, a mismatch or a second `bind` destroys the socket. The token is minted per incarnation
and kept in the lifecycle record and `startup.json`. A frame is a length-prefixed tagged JSON body
(`pglite-wire-codec.ts`) of 1 byte to 64 MiB; requests and replies carry protocol revision 1, and
request ids are unique among a socket's in-flight requests. A value past that bound refuses `statement-limit` before a byte
reaches the socket, which stays open. A request past it never ran. A result past it did, so the server
answers that lease's later `commit` by rolling back and refusing it. A reply a client cannot take ends
only that client. `close` lets replies already answered finish writing, for up to 1 s, before it
destroys the sockets. A failure is `{operation, sqlstate?, severity?, constraint?, errcode?, refusal?}`,
`errcode` being SQLite's extended result code and `refusal` a closed `DatabasePortRefusal` kind that the far port rebuilds as a refusal,
where `severity` is PostgreSQL's `ERROR`, `FATAL` or `PANIC`, and any other value refuses on decode;
a KST_BROWSER_STORAGE_QUOTA_EXCEEDED quota refusal crosses as SQLSTATE `53100` with no severity, since PostgreSQL failed no statement and the Worker is stopped.

Preview transactions (`DatabasePort.previewSnapshot(preview, callback, signal)`, `database-port.ts`): a snapshot that may add temporary objects, then turns read-only, and always rolls back. On `pg` it first takes `preview.shapeLocks` as session-level shared advisory locks (`hashtextextended(name, 0)`, the keys shape code takes, sorted) on its client before `BEGIN`: at REPEATABLE READ the first statement fixes the snapshot, so a lock taken inside the transaction can be granted after a save committed while the snapshot predates it, and a view then binds to a table that save rewrote over rows the snapshot cannot see (it reads empty). Session-level locks need a session lasting the preview, which a transaction-mode pooler lacks. PGlite takes none, having one connection, and SQLite none, whose preview reads `main` right after `BEGIN` and so fixes a table's rows and schema together first. On PGlite and SQLite `preview.opening` runs first, at the preview's turn on the one connection, and its throw refuses the preview with nothing sent; `pg`, whose shape locks keep a save's shape commit and a preview apart, does not call it. Then `BEGIN` (REPEATABLE READ on `pg` and PGlite, a deferred `BEGIN` with no write lock on SQLite), `preview.check`, and `callback(session, metadata)`. Before the first statement on `session` run `preview.temporary` (host-written, one statement each) and read-only (`SET TRANSACTION READ ONLY`, SQLite's `query_only`), all at once: Postgres refuses DDL after it; a callback that runs none makes none. Writes on `session` refuse as a read snapshot's do; on SQLite a write to a view is errcode 1, KST_DATABASE_EXECUTION_FAILED. `metadata`, for host-written reads of Karst's tables, shares the snapshot and runs neither (read-write before the switch). `check` gets its own session in the snapshot; its throw refuses the preview, and a write it makes, before read-only, is rolled back, not refused. `ROLLBACK` ends it on every path; `pg` then drops its advisory locks and reads `pg_my_temp_schema()` in one statement, and destroys the client when the rollback failed or an object remains. A failed temporary statement fails its statement, later ones on `session` and the preview (operation `statement`), even if the callback returns; the rollback removes objects made before it. `signal` rejects the preview with `snapshot-cancelled` at once on every engine, and no step after it starts: on `pg` a cancel during the lock wait or `BEGIN` destroys the client, since a lock wait cannot be withdrawn and a session lock granted later would outlive the preview. An open preview has the 1 s idle limit (`snapshot-idle-timeout`); on `pg` its expiry rolls back, drops the locks and destroys the client. PGlite queues every other use of its database while a preview is open, and SQLite every other use of the port's connection (not other processes'), so `check` and the callback must not await work the preview does not own; an open `pg` preview holds off a save of its entities.

Preview views (`previewViews({engine, transition, target, rowRules})`, `shape/preview-views.ts`; a SQLite caller also passes `sqliteTablesOf`, which the binding imports on its first SQLite preview, never on Postgres) present a candidate's shape over the saved tables, from the shape transition activation would apply (answered drops and renames only, so a retype, a reference retarget and an unanswered retained collision refuse at derivation, KST_FIELD_TYPE_CHANGE_UNSUPPORTED and KST_RETAINED_FIELD_COLLISION) and its answered row rules. One `CREATE TEMP VIEW` per target entity that is new, renamed, has a column that is new, renamed or filled, or has a row rule step, named by its table, with the target projection's columns in order, over its base table named by schema (`"main"."x"` on SQLite, `"public"."x"` on Postgres and PGlite), since a view takes its table's name. A new collection with no retained table selects NULLs (typed on Postgres, bare on SQLite) with no row; a rebound one reads its retained table. A column the saved table holds reads its values (a rename target reads the renamed column); one made required with a default reads `COALESCE(src.x, default)`, as activation fills NULLs; a physically new column reads its default in every row, or NULL. A default is the value `preparedDefault` (`shape/validate.ts`) prepares, which activation writes too, printed in its stored form: on SQLite through the column codec of `sqliteTablesOf` (a REAL literal keeps a `.0`, a boolean or date is INTEGER, a uuid lowercased text, JSON canonical text); on Postgres as a text literal cast to the column type (`toISOString()` for a date, `JSON.stringify` for JSON), a boolean as `true`/`false`. A default that does not prepare refuses KST_DATABASE_EXECUTION_FAILED, as activation does. Row rules lower with activation's `shapeRowRuleSteps`, skipping a rule whose misfit the transition no longer has; drops are the transition's. The view reads its saved columns in a first subquery, and each other step, in activation's order, is one subquery over the one before: a `map-value` as `CASE WHEN x = from THEN to ELSE x END` (a set's and `remove-value` as in [activation](#data-shape)), an existing column's `set-value` as `COALESCE(x, value)`, and each row filter as the negation of activation's delete (`delete-rows` by `equals` on the column's text, `includes` on a set, `null`, or `all`, which keeps no row; `keep-one` keeps `row_number() over (partition by key order by id) = 1`, keyed by the column with NULL rows kept unranked, by `COALESCE(x, default)` when it has a default, by `1` for a new column with a default, and deleting nothing on a new column without one). The fills and defaults read over the last layer, and a new column's `set-value` reads its value in every row, as activation fills it last. A `set-value` whose value does not prepare refuses KST_SHAPE_ROW_RULE_INVALID. `previewShapeLocks(transition)` is the sorted names of every saved entity (`transition.physicalCurrent`).

The preview binding (`createPreviewDatabaseBinding`, `preview-database-binding.ts`) serves one candidate's provisional image. Once per candidate it reads `successorCatalogSql` in one snapshot (after probing `karst.version_activations`, absent in an empty database), refuses KST_SHAPE_CHANGED_DURING_WRITE when the latest accepted activation is not the saved image's record, derives the transition as activation does (the saved image's declarations, the retained rows, the candidate's declared or answered renames and confirmed row rules; KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_RETAINED_FIELD_COLLISION, KST_SHAPE_ROW_RULE_INVALID or a default that does not prepare (KST_DATABASE_EXECUTION_FAILED) is returned to the caller, which holds the candidate), and keeps the views, the lock set (`previewShapeLocks`) and a fingerprint of the catalog's latest activation, roster and retained rows. A database with no accepted activation derives from no prior: every entity is new and nothing is locked. On PGlite and SQLite a query snapshot whose connection turn comes during an activation (`activating`, as its `opening`) refuses KST_SHAPE_CHANGED_DURING_WRITE before `BEGIN`: the activated save replaces the preview, and the transaction would hold the connection ahead of that save's shape commit (a page's GET then reads on the save's image, [Execution](execution.md#previews)). Otherwise each query snapshot is one preview transaction: its `check` runs the same one statement with no lock; a different latest activation is KST_SHAPE_CHANGED_DURING_WRITE (a save landed); an equal one whose roster or retained rows changed is a cleanup, so the check rederives the views, locks and fingerprint from the rows it read (same renames and rules) and reruns the read in a new preview transaction, where a second mismatch is KST_SHAPE_CHANGED_DURING_WRITE. Journal, coverage and storage-object reads use `metadata`, so a request reading only those makes no view; every packet runs on `session`. Its snapshot binder has no image shapes, so a missing view or column is KST_DATABASE_EXECUTION_FAILED, never KST_SHAPE_CHANGED_DURING_WRITE's retry. The query assembly runs produce and refresh re-reads through it and journal scans (`scanBinding`) through a plain read snapshot, since no view shadows the change journal. It never writes the journal: its bootstrap reads the head, and before an activation creates the journal's tables (a probe per snapshot until it sees them) or initializes its head row, the head and floor read as 0 of `PROJECT_CHANGE_JOURNAL_INCARNATION` with no facts (as initialized), so a cursor from it scans the first activation's and later writes' facts at the positions after 0; a read of a renamed entity depends on its saved table, which the journal records, so a data tool's write wakes the binding. Reads equal the reads after the save only when ordered: the collection runtime orders by `id`; a native select without `ORDER BY` may reorder rows once the save fills or rebuilds a table.
The binding's application runner and write stage refuse every other use of project data by an action, HTTP handler, module route or server function with KST_PREVIEW_BLOCKS_DATA_ACCESS user before any statement (a typed handler reject: the page's error carries its fixed message, which says a preview is in progress and to retry shortly): every facet method outside an allowlist (`request.append`, `request.appendSuccess`, `invocation.transactAttempt`, and the statement-free `project.transactionAborted`) refuses, a read and an operation's or authored transaction's savepoint included, as does a staged write or `writeRowsIn`; a prepared packet that holds only the request record commits it. A server function whose route effects show reads of project data (the database or `Storage.metadata`), no write but module state and no upload grant (`routeReadsInPreview`, `route-database-authority.ts`; none under `admission.effectsAnalysis: false`, which gives every route every capability) reads as a query does, in both commit modes: its body runs outside its attempt in one read-only preview transaction through the views, with the Worker in query mode, and writes no request record; its attempt commits only its journal row. A write it still reaches (the Worker's query-mode refusal before any packet, or the read-only transaction's KST_WRITE_IN_QUERY `query-snapshot-write`) answers KST_PREVIEW_BLOCKS_DATA_ACCESS `write`; a transaction idle past the preview snapshot limit, or refused KST_SHAPE_CHANGED_DURING_WRITE because a save is activating or landed, answers KST_PREVIEW_BLOCKS_DATA_ACCESS `read`, since a call has no re-read on the saved image as a query's GET has; a call that arrives while an activation runs waits for it first, and runs on the saved image when that save committed the preview ([Execution](execution.md#previews)). That holds for a write too: a preview's write arriving while its equal save activates, the preview lowering no renames or row rules, is not refused but runs for real on the saved image, as it would a moment later on the saved page; under any other save, or a preview with renames or row rules, it is refused as a stale reference and writes nothing. The host builds it at `applyPreview` under its provisional key, with the renames and row rules the apply carries (`shape`), where an entry's lazily begun transaction (an immediate server function's, an HTTP handler's, a module route's) refuses KST_PREVIEW_BLOCKS_DATA_ACCESS `transaction` before its `BEGIN`, an immediate server function's throw is marked as writing nothing, `Storage.metadata` outside a query with no transaction refuses KST_PREVIEW_BLOCKS_DATA_ACCESS `read`, and `grantUpload` refuses KST_PREVIEW_BLOCKS_UPLOAD_GRANT (in a query KST_STORAGE_REQUEST_INVALID first). Writes that do not come from preview code go through during a preview: the agent's and Helm's data tools, cleanup, and an upload completing on a grant minted before it write the saved tables, and the views show those rows.
While a page is shown a partial component preview ([Client delivery: Source previews](client-delivery.md#source-previews)), its marked writes refuse whether or not the host applied a server preview, and whatever the fence setting. `PARTIAL_PREVIEW_HEADER` (`@karst/server-operation`) marks them: the page sets it while a `partial` fence lease is held (`partialPreviewShownV1`, `partial-preview-interaction.ts`), on its transport's POSTs (server functions, program calls) and on its own code's same-origin fetches other than GET and HEAD (`markPartialPreviewWritesV1`); the gateway adds it to a server-function POST or program call while its preview carries a `partialProjectionId` and reaches the page (`previewEligible`), and passes a browser's `1` on, since the mark only takes authority away. The runtime (`partialPreview` on the invocation authority) refuses a marked server function before acceptance, so it ran nothing and the journal holds nothing, unless it is a query or its route effects show no write but module state and no upload grant (`routeWritesNothing`, `route-database-authority.ts`; none under `admission.effectsAnalysis: false`); a correlated call whose token the journal already holds joins it instead, so a retransmit never reports a committed write as refused. The host answers a marked HTTP entry other than GET and HEAD under the same test before its body or transaction. Both answer KST_PREVIEW_BLOCKS_DATA_ACCESS user `write` with the fixed data message. The program owner refuses a marked entry call (not a query source call) KST_PREVIEW_BLOCKS_DATA_ACCESS `program`, a read included; a program mount's partial takes a lease, so its page marks its calls. With no partial preview the cost per call is a field read on each side. Other write channels are not marked ([Client delivery: Limits](client-delivery.md#limits)).

### Physical schema

Collection tables live in `public`: the lowercased collection name, `id uuid` primary key
`<table>_pkey`, every authored column nullable, unique index `<t>_<f>_unique`, reference foreign
key `<t>_<f>_reference_fk` and index `<t>_<f>_reference_idx`. Identifiers are capped at 63 bytes.

One emitter (`emitCollectionSchemaModule`, `shape/collection-schema-source.ts`) writes the
collections as a TypeScript module of `pgTable` objects in one of two profiles. `karst` is the shape above:
required-ness and defaults live in the validator, so later transitions can expand and contract. `standalone` is an
exported app's schema: required columns are `NOT NULL` (nullable with `requiredColumns: "nullable"`, which a
`--karst-compatible` export takes, as Karst's own tables are), scalar defaults are column defaults, a multiple
enum's column is `jsonb` typed `$type<string[]>()`, `id` defaults to
a random UUID, primary key, unique and foreign keys (`ON DELETE RESTRICT`) are declared, and each blob column carries
a named `CHECK (column IS NULL)` that `karst/db/postgres` translates to KST_STANDALONE_BLOB_WRITE. The emitted schema module carries each collection's `access`, which `karst/db/postgres` enforces given a `currentUser` provider ([Access rules: Exports](access-rules.md#exports)).

`emitSqliteCollectionSchemaModule` (same file) writes an exported SQLite app's schema as `drizzle-orm/sqlite-core` source whose tables are `sqliteTablesOf`'s: the same types, unnamed primary and foreign keys (`ON DELETE RESTRICT`) and named indexes, no defaults and no blob `CHECK`, except that required columns are `NOT NULL` unless `requiredColumns` is `"nullable"`. A schema with a table also declares save-at-end's guard table `karst_write_guard`: two nullable integers, each under a named check that fails on a value. It declares Karst's SQLite encodings as custom types in the file (lowercased uuid text, canonical JSON text, a real read back at 17 digits), so rows the app writes read back through `collection-dialect-sqlite`, and carries the Postgres module's binding metadata.
A projection whose names SQLite folds together refuses (`assertSqliteIdentifiers`). The app's tables are not STRICT: neither `sqliteTable` nor Kit can declare it, and the shipped migration and later Kit diffs must agree.

In an exported app `db/schema.ts` and `karst-env.d.ts` are generated from the `collection()` declarations, not authored. `emitStandaloneSchemaFiles(declarations, engine, requiredColumns)` (`schema-emit.ts`, the release entry `karst/db/schema-emit`; defaults `postgres` and `not-null`) decodes the recorded declarations, projects them in collection name order (`shape/standalone-files.ts`) and returns both files, with the Postgres or SQLite schema module; the eject writes the same bytes from the accepted projection.
`shape/standalone-migration.ts` writes the app's initial migration, `drizzle/20000101000000_initial/` (`migration.sql`, `snapshot.json`), from Kit's diff of the evaluated schema module against an empty database, with an id derived from the module's bytes, so the app's own `drizzle-kit generate` finds no change. A SQLite export's `migration.sql` starts with one comment naming how each column is stored (`sqliteStorageComment`; a multiple enum's is `json`), since kinds share SQL types and Update of a deployed app compares the file's hash ([Browser runtime: Deploy](browser-runtime.md#deploy)).
One decoder, `collectionStatementFromDescriptorsV1` (`@karst/nf-core`), serves the NF path (`collectionStatementFromNode`) and this emitter; runtime descriptors refuse non-JSON
values, and an own `undefined` member counts as absent.

Karst metadata lives in `karst`:

| Table | Holds |
|---|---|
| `version_activations` | Each accepted activation, with its row rules, renames, LSN and `activatedSeq` order. |
| `shape_registry` | Per-entity shape history: ordinal, content id, LSN. |
| `retained_storage` | Retained fields and entities (`field = ''`) with the last declaration and `drop`. |
| `row_rule_applications` | The rows each activation's row rules changed. |
| `request_records` | Request records. |
| `change_stream_heads`, `change_facts` | The change journal. |
| `invocation_journal`, `invocation_attempts` | The invocation journal. |
| `storage_object`, `storage_bytes`, `storage_ref`, `storage_quota`, `storage_pending`, `storage_grant_jti` | Blob storage ([Storage](storage.md)). |
| `jwks` | The standalone host's storage signing key ([Storage](storage.md)). |
| `anonymous_perimeter_records` | Anonymous perimeter records. |

On SQLite (`physical-database-sqlite.ts`, `storage/sqlite.ts`) the invocation journal, the attempts
and the storage tables, with their indexes, share the file with the collections under a reserved `karst_` prefix (a collection taking it, or `sqlite_`, in any case refuses KST_COLLECTION_NAME_RESERVED), STRICT
and without triggers; `jwks` has no SQLite table. The write lock of `BEGIN IMMEDIATE` replaces every row,
advisory and table lock. A timestamp is ISO-8601 UTC text, which compares lexically; the storage
ledger refuses an injected time that is not an instant and stores the canonical spelling, on every
engine. Rows of `karst_control` replace
the schema comment and supply positions: 16 hex digits that roll back with their transaction and sort
lexically. A project's tables are `sqliteTablesOf`'s, STRICT with an unnamed primary key and foreign keys inline in `CREATE TABLE`: a uuid or reference is lowercased TEXT, a
number REAL, a boolean INTEGER, a date INTEGER milliseconds, JSON canonical TEXT. `verifyTables` reads them back through `pragma_*`, STRICT included; a table that differs is KST_DATABASE_EXECUTION_FAILED. A
Karst roster the control row does not name is verified the same way and marked, with no convergence. A table has no blob guard, so `readBlobInventory` lists no blob column, and a delete releases
its refs from the ledger.

Error translation: `normalizeDatabaseVehicleFailure` (`database-source.ts`; `database-port.ts` exports it with a proxy reading as no fields) classifies SQLSTATE into
a failure kind (`23505` unique, `23001`/`23503` foreign key, `23502`, `23514`, `40001`, `40P01`,
`P0001`, `42P01`/`42703` undefined object, `25006` read-only transaction, `53100` storage quota on
PGlite, else vehicle fault). On SQLite it reads `errcode`, never `errstr` (`2067`/`1555`/`2579` unique,
`787`, `1299`, `275`, `1811` raised, `5`/`517`/`261` busy, `8` read-only, else vehicle fault; a failure with no errcode and SQLSTATE `53100`, the browser's quota refusal crossing the frames, is storage quota), and
there is no constraint name, so a constraint failure there reaches KST_DATABASE_EXECUTION_FAILED, past a write's own checks ([Rules](#collections-and-writes)). `translateVehicleFailure` (`physical-database.ts`) reads the kind,
never the SQLSTATE, and resolves the constraint name through the projection's roster.

| Failure | Diagnostic |
|---|---|
| `23505` on a roster unique constraint | KST_UNIQUE_FIELD_CONFLICT |
| `23001`/`23503` on a roster reference | KST_REFERENCE_CONSTRAINT_VIOLATED |
| `23001`/`23503` on a delete a retained reference blocks | KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE |
| `42P01`/`42703` on an image read or a guarded write; on SQLite, errcode 1 once the registry has moved past the image | KST_SHAPE_CHANGED_DURING_WRITE |
| `25006`, SQLite `8` (write inside a query snapshot) | KST_QUERY_HOST_AUTHORITY_FAILED |
| PGlite or SQLite storage quota (browser storage, or a full disk under PGlite in Node; the repair names the engine; a server function's caller reads it too) | KST_BROWSER_STORAGE_QUOTA_EXCEEDED |
| anything else, including a primary-key collision | KST_DATABASE_EXECUTION_FAILED |

### Application transaction and request record

`ApplicationTransactionRunner.transaction(callback)` (`application-transaction.ts`) runs one database
transaction. The callback receives an `ApplicationTransaction` with facets `project` (select, insert,
update, delete, authorized packets, operation savepoints), `request` (`append`, `appendSuccess`),
`invocation.transactAttempt` and `storage` (`lookupObject`, `lookupRefs`, `executeWriteBatch`).
`transactInvocationAttempt(id, fence, work)` gives a transactional server function's body these
facets with no transaction open. The first facet call begins it (after the body returns, if none did),
locking the invocation and rechecking the fence first; a failed recheck refuses that call KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
(system) and commits nothing. The begun facets, and handles they return such as a savepoint, run in
its async context, so statements arriving from Worker messages land inside its rollback boundary.
The body's nested `invocation.transactAttempt` answers `attempt-already-open`. A crash before the
first call leaves the attempt open with nothing written.
Before commit the runner appends the recorded change facts; after commit it wakes refresh bindings
(lossy). `ApplicationWriteStage` (`application-write-stage.ts`) prepares and validates rows before the
transaction and writes rows and the success record inside it.

Collection-operation savepoints (`invokeApplicationDatabaseWorker`,
`application-database-error-roundtrip.ts`): in a server-function or HTTP-handler transaction each
`karst/db` collection operation opens one adapter-internal savepoint with its first statement. A failed
operation rolls back to it and throws, so authored code that catches the failure keeps the transaction
and its other writes; a successful one is released when the next operation opens or the transaction ends.
The Worker serializes an invocation's database work, so no other statement lands inside an open
operation. Native `drizzle` statements run outside any savepoint, and a read snapshot has none. Three
failures are sticky and fail the invocation even when authored code catches them: a native multi-row
insert that failed before PostgreSQL ran its failing row (earlier rows may be written), an operation
failure whose rollback never ran, and a failed rollback. A statement PostgreSQL fails at ERROR severity
aborts the transaction until a rollback to an earlier savepoint restores it; both PostgreSQL adapters
track this (`transactionAborted`, `database-port.ts`). A connection failure is not an abort. PostgreSQL
answers COMMIT of an aborted transaction with ROLLBACK and no error, so `DatabasePort.transaction` itself
returns the callback's value with the writes gone; only the session's readers refuse. When authored code
catches such a failure outside an operation (a native statement), the invocation's next statement or
operation refuses KST_REQUEST_TRANSACTION_ABORTED (user fault, repair `isolate-failed-statement`, status 500) without reaching
the database, and so does its return, before COMMIT; the transaction rolls back. A server action's thrown
redirect is answered instead, since its attempt discards its writes. A native statement refused before
any SQL, such as an update whose target is not an exact id, leaves the transaction usable. A read
snapshot has no such check: its next statement, at the latest the head read after the callback, fails on
the aborted snapshot, and the lane answers KST_DATABASE_EXECUTION_FAILED (`report-system-fault`, reason `vehicle-failure`).

Authored `transaction` (`runDatabaseTransaction`, `module-executor.ts`): the callback stays in the
Worker, under a context carrying its scope (the async context, or a `browserExplicit` token). The
Worker sends `transaction-open`, `-commit` and `-rollback` on `["db", "operation"]`, and the host
stacks the open scopes: a savepoint in a server-function or whole-handler transaction or when nested,
one runner transaction on an immediate entry (`transactionScope`). A throw rolls the scope back and
rejects with the throw; a return commits or releases it. Operations inside keep their savepoints, so
a caught failure keeps earlier writes. Rolling back clears the sticky failures raised inside the
scope and its recorded tables; a commit refuses and rolls back on such a failure, or KST_REQUEST_TRANSACTION_ABORTED in an
aborted scope. The scope holds its parent's work queue and has its own. Work reaching it after its
queue drained refuses KST_TRANSACTION_WORK_OUTLIVED_CALLBACK `used-after-callback`; work still running when the callback returns
finishes, then the scope rolls back and rejects KST_TRANSACTION_WORK_OUTLIVED_CALLBACK `operation-still-running`. An invocation
whose answer reaches the host with a scope open rolls it back and answers KST_TRANSACTION_WORK_OUTLIVED_CALLBACK `open-at-return`;
an unawaited `transaction` finishes first and is KST_CAPABILITY_USED_AFTER_RETURN. The deadline and request end roll an open
scope back through its owner, which frees the transport's connection. In `browserExplicit` mode an
interpreted callback runs on a derived `InvocationFrame` (`derive`, `shared-server-instance.ts`) whose
token is the scope's, so other continuations of the invocation queue on the parent. Strict
interpretation refuses the import (KST_STRICT_MODULE_IMPORTS_TRANSACTION, `serverInterpreterHostBindings`). The analyzer walks the callback as a
may-invocation (`DB_TRANSACTION_CAP`, `analyze.ts`); the call has no effect of its own.

HTTP-handler saves (`#serveHttpEntry`, `host.ts`; `http-entry.ts`): a `"use autocommit"` or
`"use transaction"` directive in the handler's body chooses the mode, else `data.database.commit`.
KST_COMMIT_DIRECTIVE_INVALID refuses other placements. `HttpEntryBindingV1.commit` records only immediate handlers. A
handler called directly runs in its caller's mode.

- Whole-handler (`lazyHttpEntryTransaction`): an entry whose route reaches the database runs in one
  `ApplicationTransactionRunner.transaction`; an image without a runner refuses KST_DATABASE_ADAPTER_MISSING before the
  handler runs. The transaction begins at the handler's first database statement or operation
  savepoint. A handler that never uses the database issues no BEGIN or COMMIT. A handler appends no
  request record.
- A handler or server function that returns with database work still queued answers KST_CAPABILITY_USED_AFTER_RETURN once
  it finishes within the invocation deadline, reads included (`refuseUnawaitedDatabaseWork`). Otherwise the host scans the response
  head for secrets, commits, then writes the head. A scan hit, a throw, a sticky failure or a failed COMMIT
  rolls back and answers coded; an aborted transaction answers KST_REQUEST_TRANSACTION_ABORTED with params `{method, path}`.
  A GET that falls through to its page does so after the commit.
- Commit or rollback settles the transaction; a later statement refuses KST_CAPABILITY_USED_AFTER_RETURN
  (`http-capability-lifetime`). A streamed body continues after the commit on the pinned image,
  outside the transaction: its database use refuses KST_CAPABILITY_USED_AFTER_RETURN, and a body failure (KST_HTTP_STREAM_FAILED) or a
  secret in a later chunk (KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN) cuts the connection and leaves the commit in place
  ([Client delivery](client-delivery.md#file-routes-1)).
- Immediate (`immediateHttpEntryTransaction`): each collection operation runs in its own runner
  transaction from its first statement. When it succeeds the Worker awaits `{action: "end"}` on
  `["db", "operation"]`, and the host commits before the operation resolves, so nothing is held
  across the handler's next `await` and a failed commit rejects the operation. A whole-handler entry
  sends no such message. A native statement takes its own transaction, so neither KST_REQUEST_TRANSACTION_ABORTED nor the
  row-list sticky failure applies; inside an authored `transaction` both do. Change facts and the
  wake run per commit. A throw, a scan hit or a later failure answers coded and rolls back only what
  is open; commits stay. A return with database work running answers KST_CAPABILITY_USED_AFTER_RETURN as above.
- The native export (`standalone-scope.ts`) follows these modes, with no journal or retry. A generated Vite
  transform (`karst/commit-modes.ts`) reads each directive at build time; `connect`'s `commit` holds the
  project default. `runInRequestScope` and `wrapServerFunctionInvocation` open one scope per call. An
  immediate scope holds no client, so each operation takes its own `db.transaction`. `transaction` is
  a child scope with its own queue, a real transaction on an immediate scope, otherwise a savepoint.
  Direct calls between modes follow the immediate-function rules below, a first write being a
  collection write or a statement not starting with `select`. Work queued at the return finishes,
  then answers KST_CAPABILITY_USED_AFTER_RETURN and rolls a whole-handler scope back. Later use refuses KST_CAPABILITY_USED_AFTER_RETURN, or KST_CAPABILITY_USED_OUTSIDE_REQUEST for a server function. The Node bindings code a collection write's unique and foreign-key violations as KST_UNIQUE_FIELD_CONFLICT and KST_REFERENCE_CONSTRAINT_VIOLATED (Postgres by SQLSTATE and the derived constraint name, SQLite by its message).
- Save-at-end (`standalone-save-at-end.ts`) binds the same scopes to a store with `read` and an atomic `commit`, for an engine that holds no transaction across authored code: a transaction is a list of recorded writes, savepoints mark and cut it, and its end commits the list once, so a throw saves nothing. Reads run at once on saved state. `create` returns the row it built; `findById`, `update` and `remove` see the request's writes by id; any other read of a written collection, a relation into one, or a `where` the unsaved row alone cannot decide refuses KST_READ_AFTER_UNSAVED_WRITE. A `findById` of a saved row the request updated may take rollups that read no collection it wrote: the row is the unsaved one and each rollup reads saved rows. Unique and reference checks, `where` and access rules run at the operation on saved rows plus the list, and guard statements recheck them in the list: before an `update` or `remove` of a saved row or with a `where` (an access rule included), one that fails if the row is then gone or no longer matches, after earlier writes in the list; after a write whose rule only the database can decide (one through a relation), one that fails unless the written rows satisfy it; after such a rollup read, one that fails, as for that update, unless the rollups still hold their values, where an engine holding the row's lock would read them current. A guard inserts into `karst_write_guard`, whose named checks fail; the export's SQLite schema declares that table. A failed commit refuses KST_WRITE_TARGET_STALE, KST_ACCESS_RULE_DENIED, KST_UNIQUE_FIELD_CONFLICT or KST_REFERENCE_CONSTRAINT_VIOLATED and saves nothing. An `$inc` stays an increment in the SQL.
- Save-at-end's Worker stores: `karst/db/d1` reads with `prepare().bind().raw()` and commits with one `batch()`; `karst/db/durable-object` sends both over RPC to the one `KarstData` object named `karst`, which commits in one `transactionSync` and throws when the callback returns a promise, rolling back what ran before its first `await` (the rest runs outside the transaction). `connect` takes the `wrangler.jsonc` binding's name and reads it from `env` at each data call; the D1 entry imports `cloudflare:workers` at its first data call, keeping the module (not the promise, which a request must not await from another's context), and the object's entry at module load, through a top-level `await import` that falls back to a plain base class on Node's unsupported-scheme error, so Node loads both. The installed port draws its id allocation key at its first create, as workerd refuses a random value at module load. D1 applies the bundled migrations `__drizzle_migrations` does not record, until a call has seen them applied, in one batch that records each as Drizzle's migrators do, the record first and with the next id; of two first calls the later batch fails at that record before any migration statement, and its caller rereads the record. The object's constructor applies the migrations `connect` registered with Drizzle's synchronous `durable-sqlite` migrator, and throws when none were registered. The runtime package gives each entry with a server file a `workerd` condition beside `node`, so a Worker build's `karst/db` is the file the bindings install into.

Module routes and program entries (`#lazyApplicationInvocation`, `host.ts`) use the whole-handler
helper; `Storage.metadata` joins its transaction once begun, else reads in its own. After pending
storage work settles, the success record lands in a begun transaction before COMMIT, else in its own.
A throw, a failed record or a failed COMMIT rolls back writes and record. Later use refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST.

Immediate server functions (`executeImmediate`, `server-operation-runtime.ts`;
`executeImmediateAttempt`, `execution.ts`): `execution.commit: "autocommit"` comes from the function's
directive, else `data.database.commit`, and enters its version only when set. A query source never
carries it, nor a program's function; there `"use autocommit"` refuses KST_COMMIT_DIRECTIVE_INVALID `query` or `program`.

- Fence 1 commits first as the run-once claim. Authored code runs outside any transaction, each
  operation committing as on an immediate handler. On return `transactInvocationAttempt` writes the
  request record and result together. A thrown redirect keeps every write and succeeds.
- Every failure after the fence opens (a throw, a typed reject with its payload, an encoding failure, a failed result
  write) settles `kept-writes`, the attempt open with no rollback or commit, and a retransmission reads it and never
  runs again; a throw the host marks as writing nothing (`immediateWroteNothing`) rolls back (`rejected`, `failed`).
- The runtime's `ImmediateRunSet` holds each run, entered before `openAttempt` and left in `finally`.
  A join that finds an open attempt outside the set, or any spent fence with no terminal, settles
  `outcome-unknown` (KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN). A predecessor's later settle or result write refuses and changes
  nothing, but a write it already sent can land, because application writes do not check the journal.
- The correlation owner is `[1, sessionId, incarnation]` and each `ServerHost` mints its own session,
  so the owner does not survive a restart. A join after a real restart answers `refused`, coded, with
  no hang and no rerun; the attempt stays open and the client keeps the call `outcome-unknown`. A join
  in the same session with the run gone from the set is what reaches `outcome-unknown`: the run's
  terminal write failed, or a second runtime holds the journal. A failed `openAttempt` that leaves an
  attempt also settles `outcome-unknown` and runs nothing, because the attempt may be another actor's.
  A stopping host's run settles its own failure as `kept-writes`.
- Emitted server code calls a server function as plain JavaScript, so in a project with an immediate
  function each compiled one carries its mode in its binding (`commitBoundary`, `module-executor.ts`),
  set where it is declared or, inline, written; other projects emit none. The interpreter hands every
  call of an interpreted one to `interpretedCommitBoundary`, in its directive or the server NF record's
  default (`commit`). From an immediate request a whole-handler callee runs as an implicit
  `transaction` (a savepoint in an open scope) opened at its first database call, if any, which then
  holds the caller's queue until it settles: the request's other immediate work never lands inside it
  on a one-session engine. Like a `transaction` callback, it rolls
  back and refuses KST_TRANSACTION_WORK_OUTLIVED_CALLBACK `operation-still-running` when its work still runs at its return. An
  immediate callee inside any transaction runs there; its first write (a collection write, a native
  non-select or any `execute`) refuses KST_COMMIT_MODE_CONFLICT `immediate-inside-transaction` before reaching the
  database. A refusal no code handles ends its request refused with it, ahead of KST_CAPABILITY_USED_AFTER_RETURN and KST_TRANSACTION_WORK_OUTLIVED_CALLBACK.
- With effects analysis on (the default), publication refuses KST_COMMIT_MODE_CONFLICT `interpreted-direct-call`
  when a root's closure reaches an interpreted function that writes in another mode, or an immediate
  one from code importing `transaction`, and `nested-inline` when an inline server function no
  top-level `const` binds writes and sits inside a root, or under a declaration a root's closure
  reaches, in another mode, or immediate under code importing `transaction`. A client component's
  inline action has no such root and crosses through its server reference.
- A return with work running finishes it and answers KST_CAPABILITY_USED_AFTER_RETURN; its writes may have saved.
  `withOptimism` refuses at admission (KST_OPTIMISM_ON_IMMEDIATE_SERVER_FUNCTION): a kept write is visible before the update settles.

`RequestRecord` (`record.ts`), one row of `karst.request_records`:

| Field | Meaning |
|---|---|
| `requestId`, `tenantId`, `route`, `v` | The request and the serving version. Server operations use route `[server-operation]`. |
| `pins` | `now` (epoch ms), `prngSeed`, `grants` (minted upload grants in mint order); each present only when sampled. |
| `meters` | `fuelUsed`, `allocUnits`, `wallMs`. |
| `substrateTxn` | `{kind: "pg-lsn" \| "sqlite-seq", value}`: the write's transaction identity; absent on reads and rejects. |
| `outcome` | `ok`, `rejected:KST_NAME` or `aborted:KST_NAME`. |
| `argsHash` | BLAKE3 canonical id (`b3:` + 32 hex, domain `karst.request.args-hash/v1`) of the arguments' canonical transport encoding (`canonical-codec.ts`, the `/_server` wire bytes): an array takes the tuple domain, any other value the value domain (`argsHash`, `pipeline.ts`). `Date`, explicit `undefined` record fields and `FormData`/`URLSearchParams` tuple entries keep their tagged encodings; a value the codec refuses (`Map`, `Set`, `-0`, non-finite numbers, `bigint`) throws. A plain JSON request body that is no transport value (`-0`, a number literal overflowing to `±Infinity`) refuses KST_SERVER_ARGUMENTS_INVALID (user fault, `fix-args`) before hashing, with no request record, like malformed JSON (`transportArgsReject`). |
| `pin` | Version-pin provenance `{source: "default" \| "policy" \| "operator" \| "preview", policyRef?}`; `preview` marks a request a server preview's provisional image served. |
| `capture`, `args`, `tape` | Present only under full capture. |

### Data shape

The shape registry, retained storage and row-rule tables above are the realized database. A
transition (`deriveShapeTransition`, `shape/transition.ts`) compares the realized prior (declared
plus retained) with the target:

| Class | Changes | Execution |
|---|---|---|
| identical | title-only, rule-only and other non-physical changes | nothing |
| compatible | add optional field, add defaulted field, required → optional, add enum value | DDL; a new defaulted column is filled in the same transaction |
| destructive | remove field or entity, add required field, unique-ify, optional → required, narrow enum | removal becomes retained storage; the rest become row checks |
| refused | retype (single ↔ multiple enum too), reference retarget | KST_FIELD_TYPE_CHANGE_UNSUPPORTED |

Row checks (`ShapeRowCheck`): `not-null`, `fill-default`, `enum`, `unique`.

Misfits (`shape/misfits.ts`), counted at admission in a read-only snapshot, are transition steps (an identity has none):

| Kind | Options |
|---|---|
| `enum` (rows hold a removed value) | `map-value` to a target value, `remove-value` (multiple enum), `delete-rows` |
| `not-null` (NULL in a newly required field) | `set-value` (a multiple enum's: a non-empty set of its values), `delete-rows` |
| `unique` (duplicates under a new `unique`) | `keep-one` (lowest id) |
| `retained-collision` | `delete-retained-column` |
| `removed-data` (only under `removedData: "delete"`) | `delete-removed` |

On a multiple enum a row matches when its set holds the value: `map-value` replaces it in the set and
`remove-value` drops it, both keeping `values` order and storing an emptied set as NULL; `delete-rows`
deletes the rows that hold it. One SQL per engine (`ENUM_SET_SQL`, `shape/enum-set-sql.ts`) serves
activation and preview views. A required field's `remove-value` is omitted when a row would empty, and
`emptying` counts those rows; such a rule refuses KST_SHAPE_ROW_RULE_INVALID `empties-required`, and the
activation's `enum` check counts a required set's NULLs as misfits, so no set empties unchosen.

A confirmed choice is a `ShapeRowRule`: one per misfit, sorted by misfit id
(`kind/entity/field[/value]`). Renames are `ShapeRename` (`{kind: "entity", from, to}` or
`{kind: "field", entity, from, to}`; `shape/renames.ts`). Both enter `ActivationInput` and
`karst.version_activations`.

### End-user identity

[Accounts](accounts.md) owns `@karst/auth`, the sign-in `auth.enabled` turns on. `karst/auth` exports `currentUser(): { id, name, email } | null` and [`asSystem(fn)`](access-rules.md#bypasses); `name` and `email` are the account's as created, `name` empty when it was created without one. The request's user is `RequestCtx.me`, `{id}` or
`null`, which keys the query scope and the host's map of what its assertion stated. The gateway states it in `x-karst-user` as the signed assertion
[Accounts](accounts.md#main-path) defines; a host verifies it with the public key and audience of its
launch payload (`userAssertion`) and reads no store. A host launched without them has no user path.
A failed assertion answers 401 `{ok: false, code: "KST_USER_ASSERTION_INVALID", fault: "system", message}`.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_UNSUPPORTED_SOURCE_FORM / KST_SERVER_FUNCTION_INVALID / KST_MALFORMED_WIRE_INPUT / KST_EXECUTION_PROFILE_UNSUPPORTED | A misplaced or malformed native data declaration: wrong NF shape, a declaration kind that differs from its classification, a `GET(...)` action source or an action over a `GET(...)` definition, non-literal `withLiveRefresh` or `withOptimism` options / server-function admission: a data declaration in a `"use server"` module, an inline server function capturing an enclosing client binding, a malformed contract, effect envelope or placement / Malformed NF or wire at a rehydration boundary / NF qualification refusal; reason `unsupported-server-form` refuses native data declarations the selected profile cannot serve (see Rules). |
| KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN / KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN / KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED / KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED / KST_ACTION_OUTCOME_UNKNOWN / KST_ACTION_OBSERVATION_ABORTED / KST_ACTION_ARGUMENTS_TOO_LARGE / KST_ACTION_RESULT_TOO_LARGE / KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE / KST_ACTION_RESULT_NOT_TRANSPORTABLE / KST_OPTIMISTIC_PREDICTION_INVALID / KST_OPTIMISTIC_PREDICTION_TOO_LARGE | Owner-bound invocation runtime invariant / live-query occurrence runtime invariant / pending submission ceiling per owner and action / per session / uncorrelated action outcome unknown and unrecoverable in this session / pending submission settled failed because its declaration was disposed / Managed action argument / result over its byte bound / argument / result outside the canonical transport subset / Optimistic prediction refused (`fix-optimistic-prediction`; `invalid-record`, `invalid-key`, `invalid-result-key`, `missing-field`, `field-type`, `non-finite-delta`, `numeric-overflow`) / optimistic projection over a bound (`reduce-optimistic-projection`; axes `owner-records`, `session-records`, `prediction-bytes`, `coverage-tokens`, `coverage-bytes`, `request-header-bytes`). |
| KST_CONFIRMATION_STALE / KST_UNCAUGHT_THROW / KST_SERVER_ACTION_RESPONSE_UNSUPPORTED / KST_USER_ASSERTION_INVALID / KST_SERVER_OPERATION_ROUTE_NOT_FOUND / KST_REQUEST_RECORD_WRITE_FAILED | `person-only`: an agent relayed a confirmation that lists misfits; `misfits-changed`: the person's choices name other misfits than the current assessment. The other reasons are [Authoring surface](authoring-surface.md#diagnostics)'s / A deliberate authored `throw` of an ordinary `Error` or an authored `Error` subclass: user rejection with the bounded `name: message` display / unsupported server action response helper / a user assertion that does not verify, `fault: "user"`: 401 on a request; a program call's answer carries the refusal / unknown server-function id or route / request-record write failure. |
| KST_DATABASE_ADAPTER_MISSING / KST_CAPABILITY_USED_OUTSIDE_REQUEST / KST_SERVER_OPERATION_INPUT_REFUSED / KST_SERVER_RESULT_NOT_TRANSPORTABLE / KST_SERVER_OPERATION_IDENTITY_REFUSED / KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN / KST_SERVER_TRANSPORT_UNAVAILABLE / KST_SERVER_OPERATION_OUTCOME_UNKNOWN | Database adapter or transaction not wired (system, host misconfiguration): an admitted database operation reached a host with no adapter, or a profile read found no application transaction or an entity other than the admitted image's profile entity / data or capability call with no active invocation or installed binding / Invocation envelope or argument refusal / a returned value outside the transport subset or its result contract (user; see Rules) / forged or stale invocation identity / durable acceptance, fence, transaction or settlement invariant / transport or session refusal (`pre-accept`) / transport loss with the outcome unknown (`outcome-unknown`). A browser quota refusal is KST_BROWSER_STORAGE_QUOTA_EXCEEDED instead, except a refused settlement of a committed attempt. |
| KST_WRITE_IN_QUERY / KST_QUERY_HOST_AUTHORITY_FAILED / KST_LIVE_QUERY_ATTACHMENT_REFUSED / KST_QUERY_PRODUCER_INVARIANT_BROKEN / KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN / KST_COLLECTION_OPERATION_INVALID / KST_EMPTY_INSERT / KST_BULK_CREATE_ROWS_INVALID / KST_REQUIRED_FIELD_MISSING / KST_ENUM_VALUE_INVALID / KST_FIELD_TYPE_MISMATCH / KST_RESERVED_FIELD_WRITTEN / KST_UNKNOWN_FIELD / KST_STANDALONE_BLOB_WRITE / KST_STANDALONE_DATABASE_UNAVAILABLE / KST_CAPABILITY_USED_AFTER_RETURN / KST_REQUEST_TRANSACTION_ABORTED / KST_DRIZZLE_TRANSACTION_UNAVAILABLE / KST_READ_AFTER_UNSAVED_WRITE | A query's write, refused by the Worker / query artifact or scope source mismatch, write reaching a query snapshot / attachment forgery or retired scope / producer invariant or invalid coverage / scope retirement invariant / Invalid collection operation (unknown collection or field, invalid value, option, filter, select, sort, pagination, `stale-generation`); from a data tool also a result past its page (`row-too-large`, `rows-too-large`, `cell-too-large`, `result-too-large`) / Native `insert().values([])` / `createMany` rejected one or more rows; nothing written / required field missing, enum violation, type mismatch, reserved name, unknown field (`correct-write-value` names the entity and field, and its `detail` the shape message, which follows the code in the message, such as `KST_FIELD_TYPE_MISMATCH: field "lastWatered" expects a valid Date`) / Exported app: blob write without storage / no `DATABASE_URL` / capability used after the handler returned / request transaction aborted outside an operation savepoint / `drizzle.transaction`, or in an exported app a pool client inside the request scope / a save-at-end read of a collection with unsaved writes. |
| KST_COMMIT_MODE_CONFLICT / KST_TRANSACTION_WORK_OUTLIVED_CALLBACK / KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN / KST_STRICT_MODULE_IMPORTS_TRANSACTION / KST_UNIQUE_FIELD_CONFLICT / KST_REFERENCE_CONSTRAINT_VIOLATED / KST_DATABASE_EXECUTION_FAILED / KST_EXISTING_ROWS_VIOLATE_SHAPE / KST_WRITE_TARGET_STALE | Commit modes cross on a direct call / database work outlived a `transaction` callback or a server function's implicit transaction / an immediate function's run ended with no recorded answer / `transaction` imported by a strict module / Unique collision / referential rejection / shape or physical database system fault / rows violate a target rule at activation / update or delete target absent, or a guarded write's guard no longer matches it. |
| KST_SHAPE_RENAMES_INVALID / KST_FIELD_TYPE_CHANGE_UNSUPPORTED / KST_DATABASE_IDENTIFIER_INVALID / KST_COLLECTION_DECLARATIONS_INVALID / KST_RETAINED_FIELD_COLLISION / KST_SHAPE_CHANGED_DURING_WRITE / KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE / KST_ENTITY_NAME_CASE_CHANGE / KST_SHAPE_ROW_RULE_INVALID / KST_RENAME_ANSWERS_INVALID / KST_DATA_CHANGE_REFUSED / KST_DATA_CHANGE_OUTCOME_UNKNOWN / KST_DATA_TOOL_APP_UNAVAILABLE / KST_DATA_CREATE_OUTCOME_UNKNOWN | Bad declared rename / retype or retarget / identifier limit, collision or a name SQLite cannot hold / invalid collection graph / retained-column collision / entity shape changed after image bound / delete blocked by retained reference / undeclared case-only entity rename / row rule cannot be applied (`delete-blocked`, `creates-duplicates`, …) / rename answers cannot be taken / Database cleanup, `data_update` or `data_remove` refused, stale or waiting on drain / outcome unknown / a data tool found no active saved revision or no application (`revision-not-active`, `no-application`; repair `retry-after`) / `data_create`'s commit is not proved (`commit-unproved`). |
| KST_DATA_OPERATION_ARTIFACT_INVALID / KST_ROUTER_QUERY_SOURCE_INVALID / KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION / KST_QUERY_SOURCE_GET_AT_CALL_SITE / KST_ROUTER_QUERY_KEY_INVALID / KST_QUERY_CAPABILITY_INVALID / KST_COMPILE_WITNESS_INVALID / KST_ACTION_TRANSFER_UNSUPPORTED / KST_ACTION_PENDING_SIGNAL_UNSUPPORTED / KST_QUERY_CACHE_ACCESS_UNSUPPORTED / KST_ROUTER_FORM_BINDING_INVALID / KST_QUERY_RENDER_OWNER_UNRESOLVED / KST_OPTIMISTIC_MAPPING_UNSUPPORTED | Malformed or inconsistent admitted data-operation artifact (system) / query source refused (`dynamic-source`, `lost-reference`, …) / a query source from another module without `GET(...)` at its definition / a call-site `GET(fn)` over a `GET(...)` definition / query key refused (`dynamic-key`, `duplicate-query`, `reserved-key`) / query projection capability refused, or a client live-query runtime invariant (`live-query-refresh.ts`, reason `runtime-fault`: hydration registry or provider shape drift, refused cache key, overlapping invocation, refused binding acceptance or request; `duplicate-capability`: ambiguous provider ownership, duplicate registration; `missing-capability`: unavailable transport; `image-mismatch`: a binding-only successor that does not follow the installed image, `patch-loader.ts`) / Compile witness / action transfer / a `createSignal` pending flag set to `true` before a Router action call and back to `false` after it, in one tick: [Preparation & admission](preparation-and-admission.md#compile-witness-and-action-transfers) / Managed query cache authority: `query.set`, a computed query-factory member, or the factory or Router namespace escaping to unknown code / Router form binding not literal POST, or its remaining arguments are not empty or exactly one `FormData`/`URLSearchParams` / no static render owner, ambiguous owner, or several active instances of one read / optimistic mapping refused (`unsupported-query-vehicle`, …). |
| KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE / KST_SERVER_MODULE_VALUE_READ_BY_CLIENT / KST_RELATIONSHIP_OPTIONS_TOO_MANY / KST_ROUTE_RECORD_NOT_STATIC / KST_ROUTE_RECORD_UNKNOWN_COLLECTION / KST_ROUTE_RECORD_PATH_INVALID / KST_ROUTE_RECORD_MISMATCH / KST_SQL_ON_SQLITE_PROJECT / KST_COLLECTION_NAME_RESERVED / KST_DRIZZLE_ON_SQLITE_AT_RUNTIME / KST_SQLITE_FILE_REFUSED / KST_DATABASE_KIND_CHANGED / KST_RESET_MANAGED_DATABASE | A named server function used as a client value / a `"use server"` non-function export used by client code / more than 500 relationship options / a route's `info.record` is not a literal / names no collection / sits on a full path that is not `:id`-only / differs from its RecordPage's `collection` fill / A SQLite project imports `drizzle`, `karst/db/schema` or `drizzle-orm` / names a collection `karst_…` or `sqlite_…` ([Dialect](dialect.md)) / `drizzle` read at run time on SQLite / a SQLite database a host does not own / a start on an empty database of the configured kind while another kind's is retained (on a browser host, by its registry records) / reset of a database kind other than `pglite` or `sqlite`. |

## Rules

### Declarations and projection

- A Router action is a `RouterServerActionDecl` when its first argument is an inline server function or resolves,
  directly or through `const` aliases, to a server value; otherwise it stays a client action. Classification grants no
  authority: operation admission must mint the reference; a disagreement refuses the project, never relabels the leaf.
- A query source names a server function declaration or a `GET(...)` definition, never a `"use server"` module export,
  directly or as `GET(fn)`; a local alias refuses KST_ROUTER_QUERY_SOURCE_INVALID `dynamic-source`. `GET(...)` as an
  action source, or an action over a `GET(...)` definition, refuses KST_UNSUPPORTED_SOURCE_FORM.
- A KST_ROUTER_QUERY_SOURCE_INVALID, KST_ROUTER_QUERY_KEY_INVALID or KST_QUERY_CACHE_ACCESS_UNSUPPORTED message says in
  words what its `reason` means, names the refused source when its span is one identifier (or calls it an inline
  function), and places it at the one-based `path:line:column` of the authored text (`path:offset` only when no text is
  at hand; `native-router-query-refusal-text.ts`). A `non-callable` or `dynamic-source` message gives the working form, where
  the source is declared (an inline or local source: at module level):
  `const <name> = GET(async () => { "use server"; return find({ collection: "<the name passed to collection(...)>" }); });`,
  its two imports, and `query(<name>, "<the call's key>")`.
- A source from another module than its `query(...)` call must be a `GET(...)` definition there ([Dialect](dialect.md)):
  any other server function of another module, and each `GET(fn)` or `S.GET(fn)` whose `fn` another module declares,
  refuses KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION `cross-module-without-get` (`refuseCrossModuleQuerySourcesV1`, an
  incremental preparation checks the affected modules); a call-site `GET` over a `GET(...)` definition refuses
  KST_QUERY_SOURCE_GET_AT_CALL_SITE. Program query sources, host-only and never exported, are not checked.
- A named server function reaches client code only as a direct call or as a Router source. Any other client value use
  refuses KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE `call-server-function-directly`; its message names the fix for a
  `useAction`, `createMemo`, `createResource` or `createAsync` argument (`valueUseFixOf`). A client use of a
  `"use server"` non-function export refuses KST_SERVER_MODULE_VALUE_READ_BY_CLIENT `server-value`.
- An inline server function is a client value holding its server reference. A `const` bound to one passes as a JSX
  attribute value directly, through a `const` alias or as a `const` object's member; retained-callable analysis does not
  follow it, whatever its body names (`canCarryCallable`). The function itself as an attribute value refuses
  KST_SERVER_FUNCTION_INVALID, and a module-scope `const` bound to one on a custom component of its own module refuses
  KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION.
- A server helper is a top-level function declaration or class that server bodies and HTTP handlers reach and no client
  code reaches
  (`serverHelperOwnership`, `server-operation-admission.ts`). A class is one helper under its name: any value reference
  reaches it (`new C`, `C.m()`, `extends C`), and so does a JSX tag rooted at it (`<C.View />`). Its heritage and static
  field initializers run at module evaluation, outside the helper: a member-path heritage (`extends C.Inner`) is client
  reach of `C`, and a static field initializer that reads `this` or `super` makes its class client-reached. Collection
  operations, `drizzle` and `karst/db/schema` tables are read only in a server body, an HTTP handler or a server helper;
  an inert `collection(...)` declaration is the one module-evaluation read; any other read refuses
  KST_SERVER_FUNCTION_INVALID (`dbPlacementRefusal`), the first use of the refused module first by path, with a message naming the import, the
  module and top-level declaration that hold the read, and the `GET(async (...) => { "use server"; ... })` form read
  through `query(fn, key)`, and `modulePath`, so a normalization that parsed that module adds the read's candidate
  line:column (a bounded derivation, which holds an unchanged module as stored NF, names the use without it); a
  write operation gets the server function a Router action calls, a read the `GET` a Router query reads, and a use in a
  component or outside a function a new server function. A use in a top-level function that neither a server body nor client code reaches
  yet, other than a default export, refuses too, since that function's module may run in the browser; its message names the server
  functions that call it, to add in the same write (a guard saved before its actions). A `const` bound to an arrow or
  function expression is no helper, since the client projection ships every declaration no server code reaches; a
  use in one no client code reaches refuses with the function declaration to write instead. A server helper's body is server code for the client `process` check
  (KST_CLIENT_READS_PROCESS) and for server function value uses (KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE).
- A route object may declare the collection whose records it shows, `info: { record: "<name>" }`; a file route declares
  it in its configuration object. Admission reads it statically over every route of the revision, hand-written ones
  included, with the other route refusals before any owner compiles (`native-record-routes.ts`), at most one diagnostic
  per route: `info` not an object literal of keyed members, or `record` not a string literal (or a file-route
  configuration that is not one object literal), KST_ROUTE_RECORD_NOT_STATIC; any full path without exactly one required
  parameter (reason `path`), or whose parameter is neither `:id` nor a text field of the collection declared
  `unique: true` (reason `key-field`, `/recipes/:title` admits a unique `title`; a route object several parents share has
  one full path per parent), KST_ROUTE_RECORD_PATH_INVALID; a name no collection
  of the revision declares, KST_ROUTE_RECORD_UNKNOWN_COLLECTION; a `component` naming a RecordPage catalog instance's
  declaration directly whose `collection` fill differs or is not a literal, KST_ROUTE_RECORD_MISMATCH. A route without
  `info.record` is not checked and stays unlinked. `info.list` marks a list page and refuses nothing.
- A Router form binding must use literal POST and leave, after every `.with` prefix argument, no argument or exactly one
  `FormData` or `URLSearchParams`; anything else refuses KST_ROUTER_FORM_BINDING_INVALID (`method`, `arguments`).
- A project with an admitted managed query may not write Router's cache: `query.set`, a computed query-factory member,
  or the factory or a Router namespace escaping to unknown code refuses KST_QUERY_CACHE_ACCESS_UNSUPPORTED
  (`cache-write`, `dynamic-query-member`, `query-factory-escape`, `router-namespace-escape`). Recognition follows exact
  imports, aliases, re-exports and namespace chains.
- Under the relaxed profile a Router declaration outside its admitted positions is a `unsupported-server-form`
  qualification refusal (KST_EXECUTION_PROFILE_UNSUPPORTED), as are a core action on the server projection,
  `withLiveRefresh` and `withOptimism` wrappers not imported from `karst/reactive-data` and a module-level
  `withOptimism` action with no managed binding ([Execution](execution.md)). A client core action, at module level or
  in a component body, evaluates as the `const` its `action(...)` call initializes: Solid's own action, which no census
  or managed binding names; its server calls send as direct calls do, and an edit to it updates in place (a call
  suspended across the update rejects, `superseded-run`, at its next step; a guard fallback still restarts).
- A query declared by a direct statement of a component body is component-scoped. The client evaluates it once per
  activation and reuses the value for every instance and render; a name in its source or key that the component binds
  refuses KST_ROUTER_QUERY_SOURCE_INVALID or KST_ROUTER_QUERY_KEY_INVALID. A second declaration with the same source and
  key refuses KST_ROUTER_QUERY_KEY_INVALID `duplicate-query`. A `query(...)` or Router `action(...)` call that is not a
  declaration's whole value makes no managed record: the query consumes the reference directly, and the action
  (`useAction(action(save))`) is a Router action over its source's operation reference, minted as for a direct call.
- A component read is `active-key` when its component is on routes with exactly one instance per active leaf. A read
  under `? :`, `&&` or an `if` is the same read. A read reached by no static render path, or by two paths on one leaf,
  is `ordinary-revalidation`: it leaves the active view and single-flight values but still refreshes through Router
  revalidation and live refresh. A read of a query that a `withOptimism` mapping names keeps
  KST_QUERY_RENDER_OWNER_UNRESOLVED instead.
- Admission checks every cross-row relation of the artifact; any failure is KST_DATA_OPERATION_ARTIFACT_INVALID
  (system). External parts are copied and digest-verified at admission; missing, duplicate, unreferenced or noncanonical
  parts refuse. Earlier revisions refuse; there is no migration.
- A Router row's `record` requires a full path with exactly one required parameter (the gate admits `:id` or a unique
  text field); `list` is taken only on a leaf route
  with a component and refuses on a row with children. A list route under a parameter publishes nothing. How
  `recordHref` and `listHref` choose among several paths is [Catalog](catalog.md)'s rule.

### Transport and invocation

- Every argument and result crosses the canonical codec before dispatch or publication.
  Unsupported values, noncanonical encodings and contract mismatches refuse; adapters never coerce.
- The host binds the admitted callable and its argument bytes to the selected image, activation and
  authorization context before exercising any capability. Forged references and mismatched callable,
  version, arguments or attachment refuse. A server-local call stays in its request's invocation.
- The host mints the invocation id and durably accepts an operation before execution. Only the current open
  fence may commit. Application writes, the journal's committed fence and result
  and change facts share one transaction. Failed or rejected work rolls back before its terminal
  outcome is published. A thrown redirect rolls back the domain work and commits its result
  (`discard-and-commit`). Recovery replaces an open attempt only after confirmed rollback; committed
  work is never relabelled failed. An immediate server function is the exception:
  [its writes commit alone](#application-transaction-and-request-record) and it has no rollback.
- This gives at most one committed transactional outcome per accepted invocation; ambient external effects are not
  exactly-once. Retransmission and recovery keep the invocation; a semantic retry is a new request.
- A correlated token claim and its invocation are accepted in one transaction. The same token and
  request join that invocation or read its outcome; a changed request or owning incarnation
  refuses. A resolve or coverage read of a missing claim is `unknown`. A claim, resolve or coverage
  read of another user's claim, signed out included, is `unknown` too: nothing runs and the row is
  untouched. Only a claim tells the two apart, since an absent token runs, and it takes the 128-bit
  token to ask. Only the original incarnation can resolve a claim. Correlated rows require every
  correlation field; a null `correlation_user` is a signed-out claim.
- A callable that completes with top-level `undefined` has the unit result, decided by the runtime
  value. Unit is legal only under the canonical result contract; a Router query that completes with
  `undefined` refuses KST_SERVER_RESULT_NOT_TRANSPORTABLE. The client restores `undefined` only when
  `x-karst-unit-result` is exactly `1`; any other combination is a protocol failure.
- The selection and redirect are part of the encoded result written at commit. Retransmission,
  join and recovery return them without re-executing. A thrown non-redirect helper, a returned
  redirect, another status or header, a non-http(s) target, or `reload`/`redirect` as `respond`'s
  value refuses KST_SERVER_ACTION_RESPONSE_UNSUPPORTED and rolls back.
- The client resolves a redirect against the data address it called, then hands Router an absolute
  `X-Server-Function-Redirect`: soft navigation for same-origin, `window.location` otherwise.
- Only a declared Router action's accepted submission sends `X-Single-Flight`; the host refuses it for any other
  reference (`single-flight-action-not-admitted`). A plain server function call sends a direct request, inside a Solid
  core `action` too: a Karst-bound reference sends through the Karst transport, not stock Solid's, whose `actionDepth`
  check adds the header, and [live refresh](#live-refresh-1) updates its queries. On stock Solid (an exported app) the
  same call inside an action asks for single flight and Router refreshes its queries from the answer.
  Either way a core action holds the signal writes its caller made before the call until it settles.
- A `DrizzleQueryError` escaping an entry answers the code in its cause or a system fault. Only that
  class is looked through: an author's `new Error("x", { cause })` stays KST_UNCAUGHT_THROW.
- A deliberate `throw` of an `Error` or authored `Error` subclass with a message is KST_UNCAUGHT_THROW with
  `inspect-thrown-value` and a `thrown` display of at most 4,096 UTF-16 units, taken at the throw:
  `name: message`, the name an own string data property else `Error`. Emitted server modules and
  relaxed interpreted classes register their class prototypes; a native error is marked when its
  prototype chain is registered prototypes followed by `Error.prototype` and no own `code`, `fault`,
  `repair` or `thrown` key is an accessor or holds a value other than `undefined`. A package's
  `Error` subclass is never registered, but a package's plain `Error` that authored code rethrows
  shows its message. The page's call rejects with `code` KST_UNCAUGHT_THROW and, as `message`, the display
  less a leading `name: ` (`settledFaultError`), as an export's does. Any other thrown value, and a rejection no
  `throw` raised, is KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN with
  phase `handler` from a server function, with bounded text (no failed query's parameters) only in
  `read_server_failures` and the log; from an HTTP entry KST_UNCODED_INTERNAL_ERROR, with its text kept the same way.
  An interpreted function's or entry's KST_INTERPRETED_FORM_UNSUPPORTED (an uncaught runtime error, or a form the
  interpreter refuses) keeps its coded answer, and its text is kept the same way (`serializeError`, `module-executor.ts`).
  A page whose managed read failed on either reports it by the query's Router name
  ([Client delivery: Limits](client-delivery.md#limits)).
  A server function result outside the transport subset, or that its result contract refuses, is the
  user rejection KST_SERVER_RESULT_NOT_TRANSPORTABLE `return-plain-data` with `{operation?, path, type, expected?}`: the
  contract's `meaning` (an export name, or `Component#index` for an inline function; absent where a
  program query or a mutation route surfaces the Worker's refusal), the first
  refused value's path (`result.paid`, `result[0]`), its type (`Map`, `Set`, `undefined`, `missing`, `hole`, `Promise`, `Order
  instance`, `circular reference`, …) and the type a typed contract admits there. The host's result
  validation refuses what structured cloning carries across (a Map, Set, bigint, nested
  `undefined`, a cycle, a live interpreted instance); the compiled Worker refuses before it posts a
  value cloning would change or cannot carry: an authored-class instance, found by its registered
  prototype in own data properties and array elements, and, when the post fails, the first Map or
  Set, function, symbol, Promise, WeakMap, WeakSet or proxy, else the deepest value whose own clone
  fails (a Response). A compiled instance behind an accessor is not detected and crosses as plain data. An
  action's refused result rolls back; an immediate function's keeps its writes. A collection rejection keeps KST_COLLECTION_OPERATION_INVALID and `correct-collection-operation`
  through the rejected terminal, replay and HTTP settlement; the repairs of KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS, KST_STORAGE_ACCESS_DENIED, KST_STORAGE_REQUEST_INVALID,
  KST_REQUIRED_FIELD_MISSING, KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, KST_RESERVED_FIELD_WRITTEN, KST_UNKNOWN_FIELD, KST_UNIQUE_FIELD_CONFLICT, KST_REFERENCE_CONSTRAINT_VIOLATED, KST_DATABASE_EXECUTION_FAILED, KST_WRITE_TARGET_STALE, KST_BROWSER_STORAGE_QUOTA_EXCEEDED, and `query-snapshot-write` (user KST_WRITE_IN_QUERY, system KST_QUERY_HOST_AUTHORITY_FAILED) travel the same way, each checked by its row in `handlerRejectDiagnostic`. Any other user fault keeps its
  code too: its wire message is the code and a repair has string or string-list params. A malformed answer settles KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN. Other failures keep system diagnostics; raw database errors, stacks and
  arguments never reach the wire.
- A durable write refused as full (the browser's quota, or a full disk under PGlite in Node) answers
  the caller KST_BROWSER_STORAGE_QUOTA_EXCEEDED; a record that shows the fence committed outranks it. A refused claim or
  acceptance leaves no record, and the answer has no invocation id. A refused fence leaves
  `accepted`. A refused attempt commit leaves its fence open with none of its work and no terminal;
  a statement's refusal settles `rejected` only if its rollback mark and settlement land. An
  immediate function's refused result leaves its fence open. A same-token retransmission in the same
  host session runs `accepted`, reads KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN on an immediate function's open fence, and on a
  transactional one answers `attempt-in-progress`, then polls `observeTerminal` with no end; after a
  restart the owner differs and it answers `refused`.

### Queries

- The host keys a request's query binding by declaring module path and export name, never Router key.
- Argument, version or scope changes never expose the old key's value as the new key's value. A refused selection opens
  no producer. Producer generations and attachment fences drop late updates.
- Snapshots must certify server commitment and completeness and validate against the contract before `ready`. A
  disconnect adds no failure. `refetch` targets the exact entry and coalesces; a post-commit refresh always starts a new
  read. Freshness is producer and response evidence, never a TTL or an action-success flag.
- The final subscriber erases its entry. A replacement window parks an exact affected owner's empty entry and Router
  reader until successor mounting ends, so a successor's read hits Router's cache; an entry consumes each source
  revision once. Retiring a scope marks it unavailable, detaches subscribers, closes producers and erases entries.
- A response snapshot binds the exact entry, scope and producer generation captured before dispatch. A value the entry
  already holds at or past the response's paired head settles it; otherwise a fresh post-commit read runs.
- Server rendering hands a managed query's live refresh binding to hydration beside its value. The server's
  `transformDirectResult` hook (`module-executor.ts`) checks the response's `QueryResponseMetadataV3` against the
  query's `keyFor(...args)`, its source server reference and the `x-karst-query-binding` header, serializes it under the
  reserved key `_$karst.query-binding:<cache key>`, and returns the envelope unchanged, so the value stays under
  Router's own key. The browser (`live-query-refresh.ts`) reads and deletes that sibling once and opens the binding only
  when the value and its sibling are both present and validate for the same key, source reference, arguments and value
  digest. The stream writes the sibling before it resolves the value, so for a value still pending the sibling is read
  when it resolves. A value already settled with no sibling is dropped and Router refetches. A value that resolves
  without a valid sibling, and a pending value that rejects, stay pending for their reader while a live refresh reads
  again, and that reader gets the first replacing read's answer. A Router subscriber is what reads again: with none, or
  no answer within 30 s, the reader gets KST_QUERY_PRODUCER_INVARIANT_BROKEN or the rejection. A read of a checked
  hydrated value does not wait for its binding to attach; a binding that fails takes the recovery path and is no base
  for a later managed view. Producers that share a Router key keep separate bindings; a later producer reads fresh over
  the first one's pending value. The hook uses the pinned Solid's internal hydration serializer; any server pairing
  mismatch, a drifted serializer shape included, refuses KST_SERVER_MODULE_UNAVAILABLE `invalid-layout`.

### Live refresh

- Each transaction that changes application rows records its change facts: a `row` fact per touched table, one
  `scope-unknown` for a raw statement's rows, a `shape` fact per journal table whose shape or declaration (`access`,
  relations, title too) a transition or cleanup changes (`project` for a renamed entity, one neither declared nor
  retained, a dropped retained table or over 128 tables). A change fact is a refresh command, never data.
- Live delivery accelerates the durable stream: a wake or the poll scans unseen facts, so a missed wake is recovered; a
  gap, a floor above the cursor or a stream mismatch selects a fresh snapshot. Bindings live in host memory
  (`query-refresh-binding.ts`): a host restart drops them, and a handle presented afterwards is refused
  `binding-inactive`. The journal recovers missed wakes only within the process.
- A query snapshot reads the change-journal head and runs the authorized select in one read snapshot
  (`createQuerySnapshotProducer`, `query-snapshot-producer.ts`), so no commit falls between the value and the position
  the binding watches from.
- A binding's dependency is its query's read union at mint: the physical tables every packet of the callable's snapshot
  runs read (a program's run of it included), per query `callableId`, added at the chokepoint before the packet runs
  (`captureAuthorizedAttempt`). `db.*` (a `sql` fragment with SQL text beyond operators, `noteSqlArgument`) or a table
  with no journal name makes it unknown. The union only grows, so a skipped branch and a run the author's cache answers
  keep earlier runs' tables; a run outside a snapshot adds nothing. It lives per server execution instance (`host.ts`),
  as long as the Worker's module state: `reused` and `updated` images keep it across a query version change, `created`
  and a generation an environment change replaces reset it.
- A scan merge is monotonic, and every fact touches an unknown dependency: a `shape` fact on a dependency table or
  `project` fences the binding (`close`); a group touching the dependency, a `scope-unknown` fact or a full snapshot
  marks it dirty. Attachment publishes `refresh` when dirty and `ready` only when current. An applied [environment
  change](project.md#environment-changes), which no commit records, marks every binding of the host dirty
  (`refreshLiveQueries`, `markAllDirty`): an attached one gets `refresh`, and one minted from a read that began before
  the mark is minted dirty.
- An image switch (a preview's apply or end, a release's flip, a retirement) moves each binding whole (lease, hold,
  announced `refresh`) to the image requests pin next, sending `disconnect` on its old responses (the page reattaches
  the handle), or fences it (`query-binding-carry.ts`). It moves when the execution identity (instance, interpreter
  instance, image, re-import revision), program, activation, query version, reference and each dependency table's entity
  (every entity, if unknown) match, no preview view presents such a table, its session incarnation is the one requests
  presented to the image it leaves, and, except at a preview's apply or its replacement by the next step, the successor
  runs the record the answer was read under (`readUnderRecord`; none on both counts; else `server-code`). A preview
  carries past a nameless statement, which no query version covers, only because the in-place updater holds its edit
  (held `module-statement-changed`). A flip rewrites each moved binding's incarnation; a commit moves a preview's
  bindings on. One carried mid-attach answers `close`. Refresh is at least once.
- The server wakes bindings after a commit through its image's runner and polls every `KARST_QUERY_REFRESH_POLL_MS`,
  default 1,000 ms; a `refresh` with no new dirty position repeats after 5 s, doubling to 30 s; pending-attach grace is
  15 s, as is disconnect grace, from a binding's last stream detaching. A UI bootstrap or frame-delivery hold
  (`retainPending`, `query-refresh-recovery.ts`) keeps a render's pending bindings past the grace until it releases
  them; a shape fence still disposes a held binding. The client reattaches the same handle once on `disconnect`, with no
  read; a `query-release-pending` refusal (a flip carried it before the page installed the release) reattaches after
  each update, up to 10 s. Then it refetches, backing off 1 s to 30 s. A `failure` refetches once no in-place update is
  in flight (`holdInPlaceUpdate`); a `close` asks once for a binding after the next update settles, or 1 s on if none
  does, so it presents the successor's release, and refreshes only a value whose digest differs (below). A Router read
  of the key sent or asked for meanwhile is that read; a binding attaching ends the wait; after 10 s it goes.
- Overlapping checked reads of one live query take the newest read's value; a fenced response refuses KST_QUERY_CAPABILITY_INVALID.
- A read claims the transport only while it sends, so reads of different keys overlap freely, including a read the
  Router answers from cache while it asks for a binding (none if a Router read of the key went out since, or a changed
  source asked for one). A later cache hit of the key waits for that binding request. A Router read of the key that goes
  out while the request is on the wire answers for it: the waiting reads get their value when that read's binding
  opens, or at once if none is opening yet, and recovery backs them up. A binding request refused KST_IMAGE_TRANSITION_PENDING, by the gateway (a save's promotion
  reached it before the page heard of that release) or by the page's transport during a UI release switch, goes again
  under the session's current enrollment once the next update settles (at once if one settled while it was on the
  wire), or after 1 s if none begins, and the read's value waits for it; a binding or a Router read of the key that
  opened or went out meanwhile answers for it. 10 s after the first refusal, or at once on a document whose operations
  closed for good (a route navigation, a failed delivery), it fails as any refused binding, unreported, and recovery
  goes on. A binding request whose query ran and failed fails the waiting read as that fault, reported only when it is
  neither a user fault (a streamed preview's draft selecting a field the collection lacks) nor a server code fault, and
  recovery goes on. A differing or unknown value digest delivers a `refresh` and Router reads the value; a moved head alone does
  not, because the new binding reports what follows that same value. An answer the session no longer takes (an
  in-place update replaced the query's producer while the answer was on the wire, and a cache hit of the new producer
  joined the request) opens no binding, and the session reads again after the recovery delay.
- A read's value reaches its reader once its binding is ready; until then the browser transport counts the read as a
  server call in flight (`InvocationTransportPort.countInFlight`, `counted` in `project-browser-transport.ts`), so an
  app request's settle waits for it.
- `withLiveRefresh` without a refresh driver polls by Router `revalidate` every 30 s (or
  `pollIntervalMs`). A refresh driver, whether installed globally or supplied through
  `withLiveRefresh.Context`, replaces polling for a query it subscribes. A subscription that
  returns nothing declines the query (the client hub when no driver owns it, or an inactive
  driver), and the key polls. A subscription that throws faults the read: the error reaches the
  reader through Solid's error path (`<Errored>`), and the key never polls.
- Every open binding of one browser transport shares one refresh stream (`query-transport.ts`), on a project page a
  virtual stream of the tab's [stream mux](client-delivery.md#gateway). When the open set changes, a new one presents
  the whole set, newest first, and the previous one is aborted (a mux `close`). A replacement is never reported as a
  disconnect; an established binding's replayed `ready` is dropped, as is a replayed `refresh` once it has had one.
- A replacement waits while a live read is on the wire, until the last answer is decoded or for at most
  50 ms (`READ_WAIT_MS`), so a burst of reads sends one stream POST. With no other read out it goes in
  its answer's turn. Every value still waits for its binding's `ready`. A read under a bootstrap attempt
  holds nothing back, because the attempt transfers its bindings once their attachments are sent.
- The host does not order a page's streams, so an aborted older stream can attach after its
  replacement. A binding therefore keeps every attached stream (`query-refresh-recovery.ts`) and scans
  once for all of them. Each frame goes to every stream and the client ignores an aborted stream's
  frames; a shape fence or terminal frame ends them all. A dirty position counts as announced once
  any stream accepts it. An attach frame reaches only its own stream, so a position first seen by an
  attach is sent to the binding's other streams at once.
- An action answer with flight data carries each selected query's value and its paired binding, which
  the client opens in place of the query's current one (`acceptPairedValue`, `live-query-refresh.ts`)
  unless a newer read's candidate is opening. Router has seeded its cache with that value, so a later
  cache hit's binding compares against its digest, unless a request of the query (a Router read or a binding
  request) went out after the action was sent (`captureRequestSequence`): the page may then show either value, and the digest is
  unknown. A query the selection omits uses live refresh.
- A commit's wake races the action's answer, so until the action settles, or for 5 s
  (`ACTION_REFRESH_HOLD_MS`), a `refresh` on a query the flight could answer for is held (`holdRefresh`).
  An answer that carries the query drops it, because its binding reports every later fact.
- Every operation request also holds `refresh` on all the page's queries (`holdSessions`), until one
  macrotask after its answer is decoded, or 5 s if none comes. A read that begins under a hold drops a
  held `refresh` and holds until its binding opens, or for 5 s; a query nothing reads publishes its
  `refresh` when the hold ends.
- Opening a binding detaches the query's previous binding in the same turn, so one stream replaces
  the old one. A binding that fails to attach takes the failure path above, which reads again.

### Optimism and submissions

- Without an optimism driver, `withOptimism` evaluates the authored arrows once and freeze-copies
  their output (native mode). With one, the compiler admits `OptimisticMappingV1` templates:
  literals, action-argument field paths, arrays and records; no calls, getters, loops or captured
  mutable values. An annotation or assertion on a query vehicle alias refuses KST_OPTIMISTIC_MAPPING_UNSUPPORTED `unsupported-query-vehicle`.
- A view fixes its mode for its lifetime. Only the same query reference and argument tuple select a
  mapping; a shared Router key neither enrols a view nor authorizes coverage.
- Only existing rows can be set or incremented (`target-missing` otherwise); removing an absent row
  is a no-op; inserts append; predictions never rerun filters or sorts or edit the key.
- `ManagedDispatchV1` is captured immediately before transport; cancellation before that makes no
  record. Transport loss exposes `outcome-unknown`, never rollback. Success without coverage is
  `awaiting-data`. Coverage retires a prediction for that view even while its action response is
  pending; retirement is monotonic per view and an older response cannot undo it.
- Covered means the invocation's commit is visible in the query's own snapshot, read through the
  same connection as the query (`readInvocationCoverage`). A display base advances only with known
  coverage for every replayed prediction and a head not behind the prior base.
- A coverage capacity failure (KST_OPTIMISTIC_PREDICTION_TOO_LARGE `coverage-tokens`, `coverage-bytes`, `request-header-bytes`)
  suppresses every guess of that view until an uncovered base; it never fails an accepted write. A
  dispatch whose predictions exceed 65,536 bytes (KST_OPTIMISTIC_PREDICTION_TOO_LARGE `prediction-bytes`) or do not fit the
  view (KST_OPTIMISTIC_PREDICTION_INVALID) refuses only that submission's guess. An error thrown while folding suppresses
  every guess for that publication. Rosters and results are never truncated and certified complete.
- A managed view stays pending until its first base and, after a reset, holds its last display
  until a new base arrives. A base behind the shown head, or one that leaves a required record
  neither covered nor uncovered, is not taken. A covered insert's server key becomes an alias of
  its UI key `temporary:<sequence>:<ordinal>` unless a displayed row has that id, so the row keeps it.
- A view mounted while a submission for its exact query (query id, query site, encoded
  arguments) is pending, or has succeeded and awaits coverage another live view still holds,
  folds that submission before its first base, in sequence order (`adoptOutstanding`,
  `client-runtime/src/image/managed-optimism.ts`). A view whose arguments, key, query site or
  producer change resets without adoption and drops its predictions.
- `outcome-unknown` hides the guess and keeps its status entry until coverage retires it. A failure
  with no committed write removes the record; a failure after commit stays `awaiting-data`, keeps
  its token and requests a refresh. `outcome-unknown` and an uncommitted failure drop the token from
  the view's roster and request a refresh. None of them rolls back or edits the submission ledger.
- A mapped view the selection excludes requests one managed refresh after success. An action answers
  direct when its document names no route or its setup has no response hook (a preview's first
  action), or while a relaxed interpreted component runs a query read with no read row
  (`managedQueryViewAnswersDirectly`). It also answers direct when the page cannot capture its active view at
  acceptance or again at the request (for example a read off the leaf's roster, such as one a source preview changed, a
  compiled read without delivery, a leaf the roster does not list, as a client-only preview's new page has, a leaf that moved, or active keys over the header's limit): the request carries no `X-Single-Flight` and Router reads again. A capture that throws is a Karst fault: the page also
  reports KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN `single-flight-capture`, once per setup.
  The host refuses a route chain, leaf, param or key off the sealed route tree (KST_LIVE_QUERY_ATTACHMENT_REFUSED) before the
  action runs, and reads each preload with the chain's params merged leaf last, as Router mounts it.
  After the commit no read refuses the action: if a read fails, or its flight data fails encoding or
  the anonymous secret scan, the host logs `single-flight-collection-failed` once every started read
  settled and answers the result alone, which the client settles direct; every mapped view refreshes.
- Every call of a managed action mints its own client record (`submission:<n>`,
  `SubmissionLedger.create`) synchronously, before transport, together with its correlation.
  Overlapping calls of one action, from one owner or several, are never merged, and are refused only
  for the bounds below: each keeps a separate record and identity and settles independently, in any
  order. The host's invocation id is correlated onto the record at acceptance and never replaces it;
  one host id correlates at most one record.
- A refusal before transport settles that call's record `failed` with its code and sends nothing: an
  argument outside the transport subset (KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE) or over its bound (KST_ACTION_ARGUMENTS_TOO_LARGE), the pending bound
  per owner and action (KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED) or per session (KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED), or an unresolved lost response for the
  same owner, occurrence and action (KST_ACTION_OUTCOME_UNKNOWN, or KST_SERVER_OPERATION_OUTCOME_UNKNOWN `outcome-unknown` on the correlated
  path). A bound caps live records, never drops a call.
- Transport loss leaves the record pending: `outcome-unknown` and resolvable with its token on the
  correlated path while owner and session live (disposal detaches observation, cancelling and retrying
  nothing), `unrecoverable` otherwise. Only a conclusive server answer settles it. A result
  over 262,144 bytes (KST_ACTION_RESULT_TOO_LARGE) or outside the transport subset (KST_ACTION_RESULT_NOT_TRANSPORTABLE) settles the record failed;
  a failure after the write committed is marked `committed` and is never retried.
- Terminal records beyond their bounds evict oldest first; pending records never evict. Disposing an
  owner subtree settles its pending records failed (KST_ACTION_OBSERVATION_ABORTED) and hides its records; accepted server
  work continues.
- Each live terminal consumer receives its outcome at most once. Every managed failure reaches the
  session feed with safe identity and code; notices never carry arguments or server internals.

### Collections and writes

- Inside Karst the worker installs the collection binding with the authorized port; the generated
  capability module re-exports the library operations. Derivation refuses a project import of
  `karst/db/postgres` or `karst/db/schema-emit` (KST_UNRESOLVED_IMPORT, or KST_SIDE_EFFECT_IMPORT_UNSUPPORTED for a side-effect import).
- A `stampWhen` date follows its rule through collection operations, not `drizzle` or SQL (`stampedData`, at capture, so `createMany` and the data tools' inserts keep it). A `"create"` date: a `create` keeps a given non-null date or takes now; an update drops the date from its data, so no write after the insert changes or clears it. A `create` holding the value keeps a given non-null date or takes now, else stores none. An update setting the field to another value writes null; to the value, it keeps a given non-null date, else sets now after the write by a second `update` guarded on the date being null, so a row that held the value keeps its date; one not naming the field writes the date as given. The data tools' update refuses a `"create"` date (`invalid-value`) and decides the other rule per row in its preview, which the confirmed write stores ([Shape transitions and cleanup](#shape-transitions-and-cleanup)). Adding the rule fills no existing row; a save that adds it over stored rows says how many (KST_STAMPED_DATE_LEFT_EMPTY).
- Validation (`validate`) runs on every insert and update, collecting every diagnostic: reserved
  name KST_RESERVED_FIELD_WRITTEN, unknown field KST_UNKNOWN_FIELD, type KST_FIELD_TYPE_MISMATCH, enum KST_ENUM_VALUE_INVALID, required KST_REQUIRED_FIELD_MISSING after
  defaults on insert. JSON values are frozen snapshots of dense arrays, plain records,
  strings, finite numbers, booleans and nested nulls. Null clears an optional field. A multiple enum takes an array
  of strings (a bare string is KST_FIELD_TYPE_MISMATCH, its message giving the array form), each listed
  (KST_ENUM_VALUE_INVALID naming the element's position), stored deduplicated in `values` order with `[]` as null; a
  null or empty one on a required field is KST_REQUIRED_FIELD_MISSING. Capture puts an operation's `data` sets, and
  a raw Drizzle update's `set` ones, in that form, because the host validates an update's values again and refuses
  any it would change.
- PostgreSQL arbitrates identity, uniqueness and referential integrity; Karst owns requiredness,
  enum vocabulary, defaults and types. There is no reference preflight, key-share lock or reverse
  scan. Constraint failures translate only through the roster; provider prose is never parsed.
- `insert(table).values(rows)` takes one record or a non-empty array; an empty array refuses
  KST_EMPTY_INSERT. Rows without an explicit `id` take consecutive allocation ordinals; the counter advances
  only after every row prepares. The host re-prepares each row and refuses a mismatch, a reused or
  non-consecutive ordinal as KST_SERVER_MODULE_UNAVAILABLE. Rows stage in order in the invocation's transaction; any row
  failure aborts all of them even if authored code catches it. `.returning` yields one row per input row.
- `createMany` validates every row before dispatch; any invalid row refuses the batch with KST_BULK_CREATE_ROWS_INVALID
  listing every invalid index, its message counting the invalid rows and giving the first one's index and message. A
  name that is no field refuses KST_COLLECTION_OPERATION_INVALID `unknown-field`, its message naming it and listing the
  collection's fields (in `select` and `where` also its relationships); both messages keep within 512 bytes. An empty array returns `{count: 0}` with no write; a valid batch is
  one accounted insert packet in the current transaction.
- A write's result comes from its own statement: `create`, `update` and `remove` name the selected
  fields in `returning`, or every field with no `select`, with no second statement but a stamp's. A relation
  `select` reads by id instead, after `create` and `update` and before `remove`. `update` with no changes reads.
- `updateMany` and `removeMany` select ids, then write each; the bulk writes return only ids. An update or delete that affects no row is KST_WRITE_TARGET_STALE.
- `{ $inc: n }` sets `coalesce(column, 0) + n` in the write statement with `n` bound, so a null
  counts as zero and concurrent increments of one row all count. `update` and each row of
  `updateMany` may take it, alone or beside plain values and, on `update`, under `where`. An
  increment alone is a write with a change fact. Overflow (SQLSTATE `22003`) is KST_DATABASE_EXECUTION_FAILED.
- `update` with `where` is one statement, `update … where <where> and id = $id`, so the second of
  two concurrent updates waits on the row and tests `where` against the first's commit; on a
  collection with a blob field the wait is at the planning `select … for update`, and the update
  then runs with a new snapshot. Zero rows is KST_WRITE_TARGET_STALE, for a missing row or one that stopped
  matching. It is no PostgreSQL error, so a caught KST_WRITE_TARGET_STALE keeps earlier writes; uncaught, the
  invocation rolls back. Only the written row is locked: a relation filter holds no related row. A
  relation `select` reads by `id` alone after the write; with no changes there is no write, and that
  read carries `where`. The Node export's port (`standalone-scope.ts`) runs the same statement; save-at-end tests `where` at the operation and again at commit.
- The port's `remove` takes a guard the same way, in `delete … where <guard> and id = $id`: zero rows
  is KST_WRITE_TARGET_STALE and earlier writes stay. On SQLite the write checks run only for a row the guard
  matches, so a hidden row's references answer nothing. No authored option supplies this guard.
- The authoring data tools (`project-rows.ts`) run `find`, `count`, `distinct`, `aggregate`, an
  all-or-none insert with `createMany`'s checks returning the new ids, and the row plans below, with
  access rules off on the saved revision: a draft-only collection is KST_COLLECTION_OPERATION_INVALID `unknown-collection`,
  and no active saved revision or application is KST_DATA_TOOL_APP_UNAVAILABLE. `labels`, `rollups`, `$inc` and a null
  `limit` or one above 200 refuse KST_PROJECT_CHANGE_INVALID. A date is `YYYY-MM-DD` or a date-time with `Z` or an
  offset, decoded by declared kind, and reads back as an ISO string. `find` omits blob fields and cuts
  a text or JSON cell past 1,024 bytes to its head unless `wholeCells` (at most 50 rows); its page
  ends early at 60,000 bytes, and a first row, whole rows or another read's result past that refuse
  KST_COLLECTION_OPERATION_INVALID. A system fault after an insert began is KST_DATA_CREATE_OUTCOME_UNKNOWN; a repeat may add the rows again.
- An insert row, or an update's `data` or `where`, that names a to-one relationship by its relation name (`tool`)
  is read under its stored key (`toolId`) when the name is no stored key, the same object does not name the stored
  key too, and the value is one only the stored key holds: in `data`, null or a row id (a uuid, `UUID_RE`; a stored
  reference holds nothing else); in `where`, null, a row id, or `equals`/`not_equals` of null or a row id,
  `in`/`not_in` of a non-empty list of row ids, or `exists` of a boolean, under operator names the related
  collection's fields and relations do not also name, since a relation name there filters the related rows
  (`data-relation-keys.ts`). A name, a nested row or any other value is left for the operation. The write as read
  runs every check. A `data_create` or `data_update`, on every outcome after the reading, carries
  KST_RELATION_NAME_AS_STORED_KEY naming each name read and the parts (`data`, `where`) it was read in; a
  `data_remove` `where` is never read this way. A to-one relation name in `data` that is not read
  this way refuses KST_COLLECTION_OPERATION_INVALID `unknown-field` with `storedKey`.
- `drizzle.execute(sql)` reads and writes `db.*`. It is refused in query snapshots; otherwise it
  takes shape locks on every entity, requires the current image's shapes, and records
  `scope-unknown`. Its constraint failures are KST_DATABASE_EXECUTION_FAILED.
- Each packet passes exact-image, table, operation and read/write authorization: artifact admission
  recomputes the physical → entity map and the host checks the packet's physical reach against it
  and the route envelope before the database adapter runs (`authorizeModuleDatabaseQuery`,
  `module-database.ts`). The host never parses SQL: the reach is what the Worker's builders record,
  `execute` declares `db.*` reads and writes, and a physical table outside the entity map passes
  whenever the envelope grants `db.*`. A collection write is a structured packet with no SQL on every
  engine, rendered by the host's write stage. Its `returning` names the columns the statement returns, and a packet returning a field beside the id states a read of its table, so a route with no read effect is KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS. An `update` carries `guard` and `increments` apart from `values`, and a `delete` carries `guard`: the host derives
  the guard's reads (`renderCollectionGuard`, `collection-runtime.ts`) and refuses a packet whose
  reads omit one as KST_SERVER_MODULE_UNAVAILABLE, refuses an increment that is not a finite number on a declared number
  field absent from `values` as KST_SERVER_MODULE_UNAVAILABLE, and `executeStorageWriteBatch` (`physical-database.ts`)
  renders the statement from the image's tables. The guard's reads join the batch's shape check, so
  a superseded related table is KST_SHAPE_CHANGED_DURING_WRITE. Blob planning sets no `expectedRow` under a guard, so a
  lost race on a blob-bearing row is KST_WRITE_TARGET_STALE. An envelope denial is KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS (`sync-declaration`),
  as is an insert into an entity the envelope does not write: the host prepares inserts only for
  written entities, so the Worker refuses it before any packet;
  a missing, malformed or non-corresponding packet, or a stale collection generation, is KST_SERVER_MODULE_UNAVAILABLE
  `route-not-loaded`; a host with no database adapter is KST_DATABASE_ADAPTER_MISSING.
- A Worker loads `__karst/collection-dialect-<engine>.js` per isolate from `HostConfig.databaseEngine` (absent is Postgres; an attached SQLite database sets it for later boots), and SQLite's tables come
  from the collection facts (`tablesOf`). A collection read carries its dialect's engine; another provider's session refuses it KST_DATABASE_EXECUTION_FAILED `collection-dialect-mismatch`.
- SQLite and Postgres order nulls alike, last ascending and first descending. On SQLite, `limit: null`
  with an offset is `limit -1`, JSON `equals` compares canonical text, and a number in relation JSON
  renders 17 digits. A `like` pattern ending in a lone escape, or a malformed uuid in authored
  Drizzle, becomes a call of the unregistered `karst_refused_value()`: the statement fails on the host
  as KST_DATABASE_EXECUTION_FAILED, because a Worker cannot raise that code. [Limits](#limits) names where the engines
  still differ.
- On every engine, a string that is not a uuid (`UUID_RE`, `shape/validate.ts`) matches no row of a
  `uuid` or `reference` field, as an absent id does: `findById` and `findOne` answer null, `equals` and
  `in` match nothing, `not_equals` and `not_in` exclude nothing (`neverStoredId`, `collection-runtime.ts`),
  and `update` and `remove` refuse KST_WRITE_TARGET_STALE. Writing one into a reference field refuses KST_FIELD_TYPE_MISMATCH.
- On every engine, `validate` refuses KST_FIELD_TYPE_MISMATCH and a filter refuses KST_COLLECTION_OPERATION_INVALID for text or JSON holding
  a NUL, and a date outside years 100 to 9999. `sort` refuses KST_COLLECTION_OPERATION_INVALID on a `json` or `blob` field, whose
  order is each engine's storage. `in` renders one list, `coalesce(col in (...), false)`, plus `is
  null` for a null value. A row id reaches a write lowercased (`authorizeModuleDatabaseQuery`), so
  `update` and `remove` take a uuid in any case, as reads do, and the storage ledger keys one spelling.
- A SQLite write has no constraint name to translate, so `insertEntityRow`, `updateEntityRow` and `deleteEntityRow` first run `createSqliteWriteChecks` in its
  transaction: unique KST_UNIQUE_FIELD_CONFLICT (excluding its own row, an increment at its next value), reference KST_REFERENCE_CONSTRAINT_VIOLATED (a self-reference on insert passes), referencing
  row KST_REFERENCE_CONSTRAINT_VIOLATED or retained KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE. A missing or guard-failed row passes to the write's KST_WRITE_TARGET_STALE. `foreign_keys=ON` and unique indexes are the backstop,
  as KST_DATABASE_EXECUTION_FAILED. A STRICT REAL holds no integer past 2^53, so `$inc` needs no refusal; a non-finite result is KST_DATABASE_EXECUTION_FAILED.

### Database lifecycle

- A PGlite database starts when the delivered image declares server functions, HTTP handlers or collections, when a first server's preview attaches it (below), or when the database already exists (`publicationNeedsProjectDatabase`, `startNeededDatabase`, `ensurePglite`). Once created it stays attached to every later image. An existing database starts at service open; a newly needed one when delivery publishes the image or the preview's attach needs it. A database that did not exist does not hold up its first host: once the native worker's launch is recorded (`ensure`'s `onLaunching`), the first reconcile builds the host's manifest on that binding, with no predecessor and every entity at shape ordinal 0 (a created database holds no activation and no registry row), and launches the host while the worker starts (`FreshPgliteV1`, `takeFreshPglite`). The host decodes and admits its artifact meanwhile; the parent ends its `database-credential` descriptor with the launch token only once the worker is ready and the manifest validates, and the host opens nothing before that line. A worker that fails meanwhile closes that descriptor unanswered, the host is removed, and the reconcile refuses KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN `runtime-unproved` (`PGlite worker start failed`) as before. A host that ends meanwhile is refused with the failure it wrote on readiness, if any, and its stderr. Any other candidate, a restart's included, launches after the worker is ready, since its predecessor is read from the database. Admission's misfit and rename assessment also starts a stopped database: PGlite only while no application borrows it (otherwise KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE `database-unavailable`), `postgres-managed` always.
- `pglite-infrastructure.json` pins the data directory's device, inode and file type. A symlink, a
  different real path or inode, or data without a record refuses with lifecycle failure
  `runtime-unproved`, so a copied project folder does not open its database.
- A host child launched without a database attaches one the first time it is needed, once, and keeps it until it exits (`database-attach`, `#attachDatabase` in `local-process-lifecycle.ts`, `ServerHost.attachDatabase`): before a preview whose basis names no record applies a candidate with an interpreted record, whose code may reach the database as it loads (one without a record attaches nothing; the host holds it `executor`), and when a save that needs the database finds a live host whose static identity differs only by its database (on native SQLite, for an image with collections or server functions, already at its delivery's start, before its `prepare-candidate`). Native SQLite opens `lazy`, so a cancelled preview leaves no file unless a page called a server function during it: its invocation-journal row creates the file, while a query, read through the preview binding, writes nothing (the file holds no activation row, so the first save expects no predecessor and keeps the host), and the project then keeps a database; native PGlite first starts its worker, whose data directory stays, so later opens start it and later launches bind it. Browser stores are never attached: their first server save launches a new host. An attach writes no manifest and no row; the first save that needs the database names it, its predecessor read creates the SQLite file, and its successor activates on the attached port, where a successor naming no database runs without it. A failed attach changes nothing: the preview is held `database-unprovisioned` (`project-service.database-attach.failed`), the save launches a new host. Until its host has a database, storage reads find no object (KST_STORAGE_ACCESS_DENIED), and grants and uploads refuse KST_STORAGE_REQUEST_INVALID `no-project-database`.
- Application generations borrow transactions; they never open the directory or own worker
  shutdown. Replacement and failed readiness keep committed work. Project stop closes application
  work before the worker. Only a confirmed reset removes the directory.
- The worker runs one whole transaction at a time across all borrowers. Statements on an active lease
  queue in arrival order; a statement for a waiting, settling or unknown lease fails, and one on a
  connection without a lease runs alone, outside a transaction. A commit or rollback while statements
  are still queued fails at once and the client destroys the socket; only release waits for the queue.
  Release cancels a waiting lease with a `release` failure and rolls an active one back. Transport EOF
  cancels waiting leases, skips queued statements that have not started and rolls active leases back. A
  failed commit or rollback after the transaction was entered makes a PGlite worker unavailable (browser
  SQLite serves on, see Borrowed transactions): it destroys every socket and exits, as it does when its
  parent's lifeline ends. The next inspect or reconcile stops a borrowing application and the worker,
  and the next reconcile launches a new incarnation with a new token. Nothing is replayed. A ready
  worker this process launched skips the probes while `/proc` shows it running and no reconcile failed.
- The worker trims free glibc malloc (`malloc_trim(0)`) after 5 s with no operation (`PGLITE_IDLE_MS`,
  `pglite-worker.ts`; the open and every operation hold it busy), through `--experimental-ffi` where
  Node has it; without FFI, on another libc and in the browser nothing is trimmed (`service-idle.ts`).
- A SQLite database needs the same images a PGlite one does, and once it exists every later image attaches to it. On a native host nothing stops with a project: `stop` ends the host, whose connection closes. On a browser host `stop` also ends the store's Worker after the last host, and the next use opens the pool again; a Worker or frame server that fails ends the store the same way, and its successor has a new token, so the next activation gets a fresh host. A retained manifest naming an absent database refuses KST_SQLITE_FILE_REFUSED `absent` at start and in stopped status, so a moved or deleted file does not start empty and hide lost data; restoring the file or a reset clears it, and stopping needs no file. On a browser host the registry is the manifest: its record says `retained` once the store has served, and only Reset clears an absent store. Parent reads (`withDatabasePort`, admission's assessment, cleanup) open a connection beside a live host on a native host, and are clients of the Worker's one connection on a browser host. A successor's `BEGIN IMMEDIATE` waits for a predecessor's transaction, so a handler holding one across a `fetch` delays activation. Status reads `running` while an active host has the database and `stopped` for a database under no host (on a browser host also under a host whose store's Worker has ended), and does not wait for a successor holding the serial lifecycle.
- `postgres-managed` starts the container on every reconcile and stops it when reconcile, or the
  start itself, fails with no active generation; a failed start's error propagates out of reconcile.
  The probe requires database and user `karst`. The project `.env` cannot set `DATABASE_URL` or `PG*`;
  a borrowing host child also loses those names from the inherited environment, and receives host,
  port, user and database in its payload and the password on its own `database-credential` descriptor.
- `postgres-managed` identity derives from the project instance id and the database kind only, so
  changing `removedData` keeps the same database. With `c = canonicalDigest({databaseKind})` and `s`
  the first 20 hex of `canonicalDigest({projectInstanceId, configurationDigest: c})`, the container
  is `karst-pg-<s>` and the volume `karst-pgdata-<s>`; the port is `20000 + n mod 20000`, `n` being
  the first 8 hex of the same digest with `endpoint: "postgres"`; the MAC is `02:` and 10 hex of the
  `postgres-mac` endpoint digest. Resources carry `dev.karst.*` labels. The password file is
  bind-mounted read-only.
- Ownership is proved before use: a missing `postgres-managed.json` while its password file or
  resources labelled with this project root remain refuses; the labelled container and volume must
  be exactly that pair and match the manifest's full inspect; a volume anchor
  (`/var/lib/postgresql/data/.karst-volume-anchor-v1`), the volume `CreatedAt` and the cluster
  system identifier (`pg_control`) are committed once and re-checked on every start.
- Changing database kind never copies or adopts data. A start that finds no database of the configured kind and another kind's retained reports KST_DATABASE_KIND_CHANGED for that service's lifetime, and serves.

#### Emptying in place

Karstbox's in-place replay load ([Project: In-place replay load](project.md#in-place-replay-load)) empties a
retained SQLite database without deleting it: a browser store's files stay open in its Worker and its registry record
stays `retained`. `ProjectSqliteLifecycle.emptyDatabase` runs `stop` and then, in the same serial lifecycle section so
no reconcile lands between, one transaction with `foreignKeys: "checked-at-commit"` (`emptySqliteDatabase`,
`sqlite-boot-ddl.ts`; the port refuses `PRAGMA`):

- Every table but the boot tables (those `SQLITE_BOOT_DDL` creates) is dropped: the project's tables and Karst's
  catalog, the change journal included.
- The boot tables' rows are deleted, except that `karst_storage_quota`'s singleton is reset to 0/0 (the boot DDL
  inserts it only when its `boot-ddl` digest changes, so a deleted row would refuse every later upload) and
  `karst_control` keeps `boot-ddl`, `project-instance` and `position`, losing only `karst-schema`. The change position
  only grows.
- The service then removes `database-cleanup-confirmation.json` and reloads the cleanup state.

The stop comes first because it forgets the lifecycle's acknowledged activation: an emptied catalog under a remembered
activation refuses the next activation with `conflicting-version-activation-selector`. After it, the next accepted
delivery launches a new host that finds no catalog and no prior activation and realizes its shape as new, every entity
at ordinal 0. Karstbox's delivery of a record already served activates again (`recheckCompletedServing`,
`project-delivery-adapter.ts`). Open pages' query bindings and their change cursors live in the stopped host, so they
are refused on the new one and refetch. On a browser host the stop ends the store's Worker; the emptying's
`withDatabasePort` opens a new one over the same files.

### Shape transitions and cleanup

- Undo, redo, restore and agent saves all move the realized database to the target revision's declarations by the same
  rules; nothing rewinds data.
- A transition runs synchronously in the activation transaction under entity locks: verify that rules, renames and
  retained storage match the packet; rename tables; apply row rules; apply row checks (a newly required field fills
  its NULLs from its default, any remaining violation is KST_EXISTING_ROWS_VIOLATE_SHAPE); run the DDL and verify the tables it changes (new,
  with another physical declaration, renamed, or losing a retained column), so drift on another table is not reported;
  write new-column defaults; record retained storage, row-rule applications, the activation and registry rows;
  converge blob guards. Several entities and mixed changes are one transaction. Once it has read the registered entities, it takes its locks in
  one statement: its roster's entity locks in sorted order, then the activation lock. Holding them, it reads the activation rows,
  `shape_registry` and `retained_storage` once each and drops a copy after its own write there: every other writer holds the activation
  lock (an activation; a database has one tenant) or its entities' locks (a cleanup). A live successor whose packet changes nothing and whose shapes are the
  current roster writes only its row and the WAL position (no `shape` fact), verifying no table, under the activation
  lock while the latest row is its expected predecessor; a moved latest row or this occurrence's existing row takes
  the full transaction (`activateUnchangedSuccessor`).
- Removing a field or entity retains its column or table and rows in `retained_storage` with the last declaration,
  which rebinds it when declared again; another declaration is classified against it. Retained fields enter the prior
  physical form as optional columns, so DDL never drops them.
- Activation (`runProductionProjectShapeLifecycle`, `shape-activation.ts`) takes its accepted selector only from the
  publisher's `ActivationInput`; nothing reconstructs it from the active pointer, the database or module bytes. Every
  refusal below is KST_DATABASE_EXECUTION_FAILED with a `compose` reason and comes before any write. A missing or invalid selector is
  `missing-successor-activation-input`; a tenant or module other than the process's is `activation-tenant-mismatch` or
  `-module-mismatch`. An empty database realizes the whole target in one activation. On a realized database an accepted
  selector whose shapes are already current is a no-op that only converges blob guards; the same selector with other row
  rules or renames is `conflicting-version-activation-row-rules` or `-renames`. Otherwise the input's expected
  predecessor must be the latest accepted activation (`conflicting-version-activation-selector`), and the prior
  declarations must exist and match the complete current shape roster (`authoritative-prior-version-unreadable`); a
  successor that reuses the current module must carry the exact prior declarations.
- DDL comes from drizzle-kit: `renderApprovedKitDiff` over aliased identifiers on Postgres, `renderApprovedSqliteDiff`
  (`drizzle-kit/payload/sqlite`, real names) on SQLite, which `port.provider` selects. A changed column type or an
  unhinted destructive diff refuses KST_DATABASE_EXECUTION_FAILED. Approved renames reach Kit as hints; Kit never decides a rename. A
  reference gaining or losing `unique` replaces its index, which `generation.ts` approves from the declarations. Kit
  is reached only through `@karst/db/shape/generation`, which the host imports on its first activation, and each
  dialect's Kit is a separate module that loads when a shape changes on it, region-stripped in a release
  (`drizzle-kit-release-bundle.mjs`, pinned by hash). Serving code receives only the rendered transition packet.
- A SQLite plan drops Kit's `PRAGMA`s, adds `STRICT` to each `CREATE TABLE`, and double-quotes each backticked name and
  the unquoted target of an added foreign key; any other `PRAGMA`, or a quote or second statement outside a name,
  refuses. An activation whose packet carries DDL, `dropRemoved` and `cleanup` run in a `checked-at-commit` transaction,
  and a violation there is KST_DATABASE_EXECUTION_FAILED (`unresolved-constraint`). An activation with no DDL keeps foreign keys on. Nothing
  else writes unchecked: the queue holds this connection's other work, and another connection keeps its own foreign keys
  and waits for the write lock.
- `assertSqliteIdentifiers` (`projection.ts`) refuses KST_DATABASE_IDENTIFIER_INVALID `fix-entity-decl`, before Kit, a plan's
  target holding what SQLite cannot: two names of one catalog namespace equal under ASCII case, a name
  with a backtick or NUL, or a table or index under `sqlite_`, `karst_` or `__new_`. Keys and foreign
  keys are unnamed, so their names claim nothing. Any other name works, quoted.
- `dropColumns` on SQLite rebuilds the table from `pragma_table_xinfo`, `pragma_foreign_key_list` and
  `pragma_index_list`, without the columns and their indexes. A rename derives no constraint name to
  follow, so `renameDerivedConstraints` does nothing there.
- Rename questions are settled before misfits are counted: while one is open the result is `confirmation-required` with
  `renameQuestions` and no misfits, and misfits are then counted under the settled renames, for a source write in one
  snapshot (`assessProjectShapeTransition`, [skipped](client-delivery.md#delivery-sequence) for an unchanged shape and
  one that only adds entities). A [streamed preview](authoring-surface.md#source-targets-and-previews)'s candidate is assessed the same way,
  read-only. Answers that cannot be taken (KST_RENAME_ANSWERS_INVALID) ask again with the refusal beside the questions. A removed field
  against an added one of equal kind and target, and a removed entity against an added one with equal fields, offer
  "rename" or "unrelated"; a case-only entity rename has no "unrelated" option and is KST_ENTITY_NAME_CASE_CHANGE if undeclared.
  Declared renames that do not fit refuse KST_SHAPE_RENAMES_INVALID. A restore composes the inverse renames of the records it crosses, newest first.
- Admission counts misfit rows and returns `confirmation-required` with the options; only a person answers them (Helm or
  `karst confirm --choices`), independently of `admission.confirmations`, except an `enum` misfit of a value an
  `application_write` field add renames, which takes `map-value` to the new name unasked, and one of a value a field add
  left out of its values unnamed, which refuses the save
  ([Application writes](authoring-surface.md#application-writes)). A confirmation an agent relays that lists
  misfits is asked again with KST_CONFIRMATION_STALE `person-only`; choices naming other misfits than the current ones, with KST_CONFIRMATION_STALE
  `misfits-changed`; a choice the assessment does not offer, with KST_SHAPE_ROW_RULE_INVALID. Delete options that references would block,
  value options that would create duplicates, and a `remove-value` that would empty a required set, are omitted and
  named. Activation applies each rule to whatever rows
  match then, records the changed ids, and checks a retry or restart against the stored rules; a mismatch is KST_DATABASE_EXECUTION_FAILED.
  An open question or misfit holds a [streamed preview](authoring-surface.md#source-targets-and-previews) and asks on
  its tool row; answers preview in the [views](#application-database), and the save takes them by id: a choice applies
  while offered, a destructive one at any row count, `keep-one` and `delete-rows` only while their delete selects as
  answered (`selections`: kept-rows digest or `where`); a rename answer while offered, onto a free name. Else it asks
  again with `prefilledChoices` (choices still offered), KST_SHAPE_ROW_RULE_INVALID beside an unoffered one, never KST_CONFIRMATION_STALE.
- The same read counts, for each `stampWhen` rule the transition adds on an entity the prior shape declares (a new
  date field with a rule, or an existing one whose rule is new or changed; renames followed), the rows it leaves
  without a date (`ShapeTransitionAssessment.stamped`, `catalog.countUnstamped`): every row for `"create"`, the rows
  at the rule's value for `{field: value}` (none when the prior shape lacks that field), and of those only the rows
  with no value for an existing field. A saved project source write carries KST_STAMPED_DATE_LEFT_EMPTY for each rule
  with rows (`stamped-date-notice.ts`), a note with the count, the `where` that lists those records, and the backfill:
  for `{field: value}` a `data_update` per record, or one with that `where` when one date suits all; for `"create"`,
  which the data tools refuse to write, the field without `stampWhen` first and the rule again after. A skipped read
  counts nothing: it adds no rule.
- `removedData: "delete"` adds a `removed-data` misfit; its confirmation marks storage `drop = 'after-drain'`.
  `dropRemoved` runs at startup and after each delivery and drops marked storage once the predecessor has drained and
  removes its retained entry, so declaring it again creates it empty; it reports referenced entities as kept and
  otherwise waits with KST_DATA_CHANGE_REFUSED. Under `"delete"` it also drops, unasked, retained storage that holds no value: retained
  tables with no row and retained columns of a declared entity whose values are all NULL (a still referenced empty table
  is kept, unreported).
- Database cleanup lists one plan per declared entity's retained columns and per retained entity; `data_remove` and
  `data_update` request `row-remove` and `row-update` plans. One hold record (`database-cleanup-confirmation.json`)
  exists. A request stores `confirmation-required` with id `dbc1_<b3 id>` and replaces any held outcome; the same
  preview returns the same id, and so does a `row-update` with the same pinned rows and request, whose `stamped` times
  differ (`sameHold`). While a chat call waits on the hold, every request but one written at once (below) refuses KST_DATA_CHANGE_REFUSED `refused`,
  the same preview's too (that chat's own later calls, fills and own-row changes among them, wait and request after the answer, so the
  refusal reaches another chat's call; after a decline the waiting calls, fills too, run nothing and refuse
  `refused` naming it; `conversationRowHold`). A fill is known only once its request plans the rows, so the queue
  cannot let one pass; while one is `waiting` or `unknown`, a storage request for its plan returns it; any other,
  every row request included, refuses. Only `karst confirm <id>`, or Helm's card for a row plan, consents; another id
  refuses; a decline stores `declined` unless a confirmation came first. A start declines an unanswered hold a chat call
  waited on. The preview binds the saved content id, the active manifest and the database identity. Confirmation
  re-inspects (`completed`; `stale` when the preview or the saved files changed, also during the lock wait;
  `not-eligible`, as for an entity plan another table references); confirming `unknown` first checks if it ran.
- A row plan pins at most 50 rows that `removeMany`'s or `updateMany`'s `where` matches in one snapshot, `data` checked
  as its write is (a blob field refused). `row-remove` holds `rows` as `{id, cells, cut}`; `row-update` holds `after`
  once, whole, and `rows` as `{id, label, before, stamped, cut}` (`label`: title, else first text field, else id;
  `stamped`: each `stampWhen` date the write stores other than `after` or the row gives, null when the watched field
  leaves its value, the preview's time when it reaches it; `stampedProjectRowUpdate`), leaving out rows already holding
  those values; `before` shows each field `after` or `stamped` names. `labels` holds each shown field's label and, per
  reference field, each named row's label. A cell past 1,024 bytes shows its head, named in `cut`. `rowsDigest` hashes
  the stored rows whole, dates as ISO strings; `resultDigest`, them with `after` and their `stamped` dates applied. A
  `where` that matches no row is `completed` with `matched: 0`, no operation or preview, and KST_DATA_CHANGE_NO_MATCH in
  `notices` quoting `where` as read, replacing no hold; a pending hold refuses it first, as it does every row request. Over 50
  rows, a preview past 24,000 bytes, no row to change, a refused request or a pending hold is KST_DATA_CHANGE_REFUSED
  `refused` with no operation or preview, replacing no hold; every request selects again.
  Confirmation locks the pinned rows in `id` order, compares `rowsDigest` (`stale` on any change), then deletes them or
  writes `after` with each row's `stamped` dates, running no stamp rule of its own; a blocking reference or a broken
  unique or reference rule is `not-eligible` and rolls all back. `unknown` is `completed` once no pinned row remains, or for an update once the rows
  match `resultDigest`. A `row-update` that changes only NULL values runs that locked compare and write at once under a
  new id: no hold, no 24,000-byte limit, also while a chat call waits; a lost reply is `unknown` with no operation. So
  does a `row-update` or `row-remove` whose every pinned row the calling chat's own `data_create` calls created
  (`createdRows`, `compileConversationGrant`): the service keeps each conversation's created ids, by collection, in
  memory, so a restart forgets them and those rows ask again, and drops the ids a delete removed; a terminal attachment
  has none. Creation decides: a row the application or `app_act` created never counts, and a row the chat created stays
  its own after the application changes it. A selection with any other row holds. Its `dataLossWarning` says so.
- Cleanup requires a ready active runtime; a revision blocks only when its entities declare the planned entity or
  column. It never starts, stops or drains application work, but runs inside lifecycle serialization, so reconcile and
  delivery wait behind it. A storage plan's transaction takes an advisory lock and an `ACCESS EXCLUSIVE` table lock (no
  timeout), re-checks, drops, and records a shape change fact. An interrupted cleanup recovers as `unknown` (KST_DATA_CHANGE_OUTCOME_UNKNOWN).

### Request records and pins

- A served request writes at most one request record (KST_REQUEST_RECORD_WRITE_FAILED on failure): by `appendSuccess` in its transaction, with
  that `substrateTxn`, when a server function returns or a handler's, module route's or program call's transaction
  commits, a read's included; by a standalone `append` when the request opened none or a handler or module route
  rejects. A rejected server function, a query and a preview read write none.
- `now` is sampled at most once per request (`makeNowPin`); every consumer in the request reads that value. The
  interpreted handler stage and every server-operation invocation sample it.
- `substrateTxn` is `pg_current_wal_insert_lsn()` read inside the transaction (`readCurrentTransactionIdentity`),
  normalized to 16 hex digits (`normalizeLsn`), or a SQLite position. It identifies the transaction, not a commit order,
  and nothing sorts request records by it. Live refresh and the change journal order by the head position; activations
  order by `activatedSeq`, assigned under the tenant's activation lock. Request replay selects an activation by the
  record's `v`, never by comparing positions: it reports that version's latest activation in the current lineage, which
  need not be the one live when the request was served ([Accepted history](accepted-history.md)).
- A request record stores `argsHash`, never the arguments; full capture (`route.capture === "full"`
  or `FULL_CAPTURE_ROUTES`) adds `args` and a read `tape`, and server operations never use it.
- Version pin policy (`pin-policy.ts`) picks the serving version per request by BLAKE3 of
  `requestId:policyRef` modulo 100 over cumulative weights; `canPin` refuses below the shape floor
  or outside retention, which pin-policy admission refuses KST_PIN_POLICY_INVALID `canpin-refused`. Both prongs are constants (`noFloor`, `keepForever`).

### Identity

- With no `userAssertion` a host's every request is anonymous: `currentUser()` returns `null` and
  there is no substitute user. Application data, storage and server functions are open to every
  request that reaches the host ([trust class](product-invariants.md#trust-class)); with auth enabled,
  [access rules](access-rules.md) bind the collections that declare them.
- With one, the request boundary (`me-stage.ts`) verifies `x-karst-user` once per request, signature, `aud` and time
  only: liveness is the gateway's. A verified request acts as `{id}`; no header is anonymous; a value that does not
  verify refuses KST_USER_ASSERTION_INVALID on every route before any handler, `/storage` included.
- The anonymous perimeter's `x-karst-user` site admits exactly the value that verified and refuses
  any other; every other attachment coordinate refuses as for an anonymous request.
- A verified `me` carries its assertion's `sid`, `name` and `email` through a host-private map
  (`me-stage.ts`): the `sid` to a binding's mint, and the three values `currentUser()` returns to
  each crossing into authored code (`currentUserOf`), a frozen copy, so authored code never holds the
  `me` that keys the map. A bootstrap lease captures the user of the
  request that creates it and every frame of its mount runs as that user, at the session of the last
  request stating that user, so a binding minted from a mount or a reload target names a live session;
  a request stating no user leaves it. A request carrying its attempt header, or opening its reservation, as any other
  user finds nothing: the attempt refuses KST_BOOTSTRAP_EXCHANGE_REFUSED `not-issued`, the reservation `terminal`.
- A retransmit that re-runs a durable invocation after a restart runs as the retransmitting request's
  user, the one user the journal admits for its token; nothing re-runs without a request.
- Authored code never sees the assertion: `x-karst-user` is absent from a module's request event and
  an HTTP entry's headers.
- Program server code's `currentUser()` is the user of its program call's `userToken`, verified by
  the program route; it returns `null` with no key or no token, a failing token refuses KST_USER_ASSERTION_INVALID, and
  a caller-supplied identity is never accepted.

## Limits

- PGlite is single-connection: borrowers are serialized, and a PGlite lane cannot prove contention.
- A module route (`#serveModule`, a direct POST to `/app/<file>/<name>`), an NF mutation and a
  program run one transaction whatever the commit directive or `data.database.commit` says, so a
  throw there saves nothing. Only `/_server` and HTTP entries honour immediate mode.
- A byte parameter binds to `pg` as hex text, so Postgres refuses it for a non-`bytea` target. A
  `hostWritten` port, whose SQL names only `bytea`, binds it in binary, with no hex step or string limit.
- SQLite has no interrupt, so a deadline cannot cut a statement, and a long one stalls the host
  thread (on a browser host, the store's Worker and so every client), for requests that need no database too. A long enough stall fails `/health` (2 s × 3),
  which refuses as `runtime-unproved` and kills nothing. Authored code reaches only collections there,
  so table size bounds the worst case. One connection serves reads too, so a transaction held across
  an `await` queues this host's reads. Waiters from other processes poll, in no order.
- Where SQLite and Postgres answer differently. `like` and `contains` fold ASCII case only on SQLite.
  `sum` and `average` differ in low bits. JSON reads back in insertion key order on SQLite and in
  jsonb's on Postgres (`{aa,b}` against `{b,aa}`); `equals` ignores key order on both. A `like` pattern
  ending in a lone escape refuses on SQLite whatever the rows hold, and on Postgres only once a row
  reaches the escape, so PGlite can answer 0. After a caught failed read in a query snapshot,
  SQLite's next read works and PGlite's answers KST_DATABASE_EXECUTION_FAILED.
- Statement size. An authored `or` of about 1,000 branches fails KST_DATABASE_EXECUTION_FAILED on SQLite, at its expression
  depth of 1,000, and Postgres answers. A statement holds at most 32,766 parameters on SQLite and
  65,535 on Postgres, an `in` value taking one each.
- `postgres-managed` needs local Docker. No external PostgreSQL or production database profile exists.
- Production never compacts change facts: the floor stays 0 and the journal grows without bound.
- A live query whose first snapshot run is answered from a cache filled elsewhere has an empty
  dependency until a run reads a table. A storage read makes no packet, so it never refreshes one.
- `QueryRuntime` does not support `DEFERRED_QUERY_FEATURES` (`server-operation/src/query/contracts.ts`),
  among them retained snapshots, hot-version carryover and cross-principal caching. Preload, server
  rendering and hydration are Solid Router's native paths ([Client delivery](client-delivery.md)).
- `aggregate` has no `having`, joins, measures over relations or paging beyond `limit`; `distinct`
  has no paging beyond `limit`. Nothing signals that `limit`'s default cut off groups.
- A multiple enum has no "includes none of" filter (`Where` has no `not`) and no index: `includes` scans. An
  exported app's raw Drizzle writes can store `[]` or an unsorted array; collection operations never do.
- Large-table online migration, composite uniques and on-delete policies other than restrict do not
  exist. A transition holds entity locks for its whole transaction.
- Retained tables and columns accumulate until cleanup.
- Request records have no replayer: nothing re-seeds from their pins, and `prngSeed` is never sampled.
- Session epochs, general session replay, acknowledgement and journal compaction do not exist.
  Invocation journal and outcome rows are never deleted; every operation call adds them.
- Storage content addresses, `mintRowId`, `serverReferenceId`, the correlation digest and the query
  response digest use SHA-256, not BLAKE3 (deferred).
- A `db.*` route's raw SQL runs with the application's full privileges: it can read and write every
  `karst.*` table and set the guard settings, so the blob and delete guards are not secure against it.
- Exported apps have no live refresh, blob storage, identity, effect analysis or authorization
  packets. An exported database starts empty. A commit directive on a wrapped handler
  (`export const POST = wrap(handler)`) is ignored in an export.

## Decisions

- An action whose page cannot capture its active view goes as a direct call (no flight data; Router reads again), because refusing it made every action of a page fail KST_SERVER_TRANSPORT_UNAVAILABLE while a source preview changed the page's reads. Rejected: the fallback only during a preview, and a user-facing preview refusal.
- A `karst/db` read in a top-level function no server function calls yet refuses, with a message naming the server functions to
  write beside it, because the client projection owns every declaration no server code reaches, so the browser unit
  would import the capability and preparation faults. Rejected: admitting it until a client caller arrives.
- A chat changes or deletes rows its own `data_create` calls created without the person's confirmation, because a
  held correction of a seeded value (stock 20 to 19) was declined during a build and test rows could go only by
  clicking through the app. The record is per conversation, not per turn, and lives in memory, so a restart asks again
  rather than misattributing a row. The owner ruled same chat over same turn. Rejected: the same turn only, which still
  holds a correction a later turn makes; always confirming.
- A `data_update` or `data_remove` whose `where` matches no row completes with `matched: 0` and a notice, because
  nothing needs the person's consent and a refusal read as a failure to retry (6 trial refusals). Rejected: refusing it
  KST_DATA_CHANGE_REFUSED, which hid that the selection, not the write, was wrong.
- The data tools take a relationship's relation name as its stored key where that is the only reading (the value
  null or a row id, or reference operators over row ids), with a notice, because agents name the field they declared
  (`tool`) and resend `toolId` after the refusal. Rejected: refusing it, which cost a call per such write; taking any
  string, since `{customer: {not_equals: "Priya"}}` would select every row; taking it in a `data_remove` `where`,
  where a misread selects rows to delete.
- Save-at-end holds the rollups a `findById` reads from a row the request updated to their values with a commit guard,
  so a lock-then-count write (`CreateLinkedRecordAction`'s `totalField`) needs no lock. The guard is equality: a racing
  request refuses KST_WRITE_TARGET_STALE even where its decision would still hold, and the caller tries again.
  Rejected: a declared bound (a count in `where`, a capped `create`), which changes the PostgreSQL statements; a
  version column on every row, which changes the export's schema.
- A host launched without a database attaches it when first needed, once, rather than being relaunched at the first save that needs it, so a first server's preview Worker can become the saved generation in the same process; the database still starts only when an image or preview needs it, and a cancelled PGlite preview may leave an empty database. Rejected: binding the database at every launch, which needs a lost-versus-never-created rule for KST_SQLITE_FILE_REFUSED and changes every client-only host; relaunching at that save, which cannot keep the preview's Worker.
- An unchanged live successor's row verifies no table, so a hand edit to project tables under a running
  project is caught only by a DDL activation or a boot on an unrecorded selector; a restart on a
  recorded one checks only the Karst schema marker and blob guards. Rejected: per-write verification.
- A server function's attempt transaction begins at its first database call: run-once rests on the stored
  open attempt, not a lock, and a lock across the body held SQLite's write lock through a `fetch`. Rejected:
  the transaction before the body, whose lock only kept an unused outside rollback from overtaking it.
- A quota refusal reaches the caller through the journal's result, not as a terminal, because a browser's store
  has stopped and cannot record one. Rejected: a `rejected` terminal written first, which that refusal stops.
- PGlite stays a supported local Postgres engine beside SQLite and managed Postgres, so a Postgres project runs
  locally and in the browser without a server. Rejected: removing it once the browser default moved to SQLite.
- The SQLite core runs unchanged in the browser's Worker, and its frames reuse the PGlite frame server, whose
  names stay `pglite`. Rejected: an async core driven from the host child, since the core's SQL functions must
  answer synchronously, and an engine flag on `borrowedPglite`, which would then claim the wrong engine.
- A SQLite project table leaves its keys unnamed, because Kit rebuilds a table whose constraint name holds
  a renamed table or column. Rejected: named constraints, which turn each rename into a rebuild.
- Kit's SQLite plans gain `STRICT` by rewriting each `CREATE TABLE`, and `verifyTables` refuses a table without it. Rejected: forking Kit.
- A name only SQLite cannot hold, such as `name` beside `Name`, refuses on SQLite alone, because Postgres
  keeps both. Rejected: the same rule on both engines, which would newly refuse authors on Postgres.
- `dropColumns` on SQLite reads the table from the catalog, because a retained entity has no projection.
  Rejected: Kit's rebuild, which needs table definitions from both sides.
- SQLite shape checks read the table's structure, because a recorded list would state what the catalog
  answers. Rejected: a control table and a digest of `sqlite_schema.sql`.
- `DatabasePort` has `readStatement` beside `readSnapshot`, and a normal call reads no journal record,
  because each read through `readSnapshot` made a call 32% slower. Rejected: one read path.
- A native query runs only its snapshot and writes no journal row: a read changes nothing, so no write can apply
  twice or be lost, and its four journal transactions queued other reads. Rejected: merging them into two.
- During a server preview a server function whose effects show no write but module state reads through the views as a query does, because a page that loads its data by a plain call otherwise shows KST_PREVIEW_BLOCKS_DATA_ACCESS for the whole preview. Rejected: HTTP handlers and module routes now; every entry in a rolled-back transaction refused at its first write, since a function that reads, calls an outside service, then writes would make the outside call during a preview; refusing such functions before acceptance.
- A `pg` preview takes its shape locks per session before `BEGIN`: one taken inside REPEATABLE READ can be
  granted after a save rewrote the table, and a view then reads empty. Rejected: a transaction-level lock.
- A null counts as zero under `$inc`, because `null + n` stays null and a counter that starts unset
  would silently never count. Rejected: refusing nulls, which fails a common case.
- A guarded write reports no match as KST_WRITE_TARGET_STALE from one host-rendered statement. Rejected: a second read to
  separate "gone" from "stopped matching", which adds a race, and Worker-rendered SQL, whose reach is underivable.
- Each call of a managed action keeps its own client record, so overlapping calls settle independently.
  Rejected: one pending call per occurrence, which refuses a second call or collapses overlapping mutations.
- All live queries of one browser transport share one refresh stream, a virtual stream of the tab's mux, because browsers
  allow six HTTP/1.1 connections per host and a stream per query left none for actions. Rejected: one stream per binding.
- A stream replacement waits a bounded time, only while a live read is out. Rejected: a timer on every
  replacement, an unbounded wait, and adding a binding to an open stream, which needs a new wire operation.
- A binding keeps every attached stream and sends each frame to all of them, because an aborted older stream
  can attach after its replacement and must not take the binding from the live stream. Rejected: a client
  stream sequence number or other wire change, and serializing a page's attaches (a new stream waits on stale scans).
- A compiled page's add moves each query to the binding its action answer carries, which holds the value, so a
  GET and a second stream say nothing new. Rejected: moving the old binding's head in place, a second way to move it.
- A save or a preview's end carries a binding only under its read-under record; a preview's apply or replacement carries
  by version (#1558). Rejected: classifying reach from source (closed queries ran changed code); fencing all at apply.
- An operation's hold ends one macrotask after its answer, because a direct answer does not say whether
  Router will revalidate. Rejected: reading the selection from its headers, and hooking Router's revalidation.
- After acceptance the browser keeps any well-formed user fault, because an allowlist there hid nothing
  on the wire and showed the app system KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN. Rejected: a table row per code, which fails each new code.
- A refused write value crosses as KST_REQUIRED_FIELD_MISSING, KST_ENUM_VALUE_INVALID, KST_FIELD_TYPE_MISMATCH, KST_RESERVED_FIELD_WRITTEN, KST_UNKNOWN_FIELD with `{entity, field, detail}`, `detail` its shape message,
  so a page's action failure and app_act's log say what the field expects. Rejected: remapping it to
  KST_COLLECTION_OPERATION_INVALID, which would give one mistake two codes by caller; keeping the message on the
  server, which left the page and the authoring model only the bare code.
- A comparison with a non-uuid string matches no row, because a record URL is user input and the app's
  not-found handling should answer it. Rejected: KST_DATABASE_EXECUTION_FAILED, a system fault, and a coded user refusal.
- Program server code always receives `currentUser` and `Storage` through the image's own bridges,
  whatever the base project imports. Rejected: offering them only when the base project imports them.
- Server references and query versions exclude the artifact's `programId`, so an edit changes only the
  identities of entries that reach it. Rejected: hashing the project-wide `programId` into every identity.
- Live refresh has one backend, the change journal in the application database. Rejected: a second
  backend behind a substrate seam.
- Undo, redo and restore are forward transitions that retain removed storage and ask a person about rows
  that do not fit, so data is lost only by choice. Rejected: rewinding data, and asynchronous shape plans.
- A client-minted per-call token resolves a lost action response and joins a retransmission, because sibling
  instances of one action site send the same tuple and a remount keeps the position. Rejected: keying on the occurrence.
- A direct call between commit modes is decided at run time at the callee's emitted binding, because the runtime
  never sees a plain JavaScript call. Rejected: a static refusal of mixed modes (stops a webhook reusing them).
- Live refresh recovers from change facts written in the change's own transaction, because a process can die
  between a commit and a notification. Rejected: an in-memory callback or a database notification as authority.
- There is no seed declaration, because an ordinary server function inserts sample data. Rejected:
  a second, host-owned write path beside server functions.
- A query source from another module declares `GET(...)` at its definition, because stock Solid records a GET
  declaration only by evaluating the module that calls `GET` or `query`, which a client-mode server loads for the
  page only when a single-flight write first imports the Router, if ever. Rejected: an export-time codemod, generated
  declarations in the server config, auto-repair.
- Native data declarations keep five NF leaves that print the exact Solid and Router call, because authoring,
  identity and impact analysis need a stable subject. Rejected: one generic declaration shape.
- Shape activation takes its selector and predecessor only from the publisher's input, so no transition
  applies against a guessed prior shape. Rejected: deriving the selector from the active pointer or the database.
- Server rendering carries a managed query's binding in a reserved hydration entry, so hydration runs one
  query; this depends on the pinned Solid's serializer. Rejected: a refetch after every hydration.
- `db:schema` records `collection()` calls during module evaluation, because missing an unexported one would
  drop its table. Rejected: a manifest of re-exports, and refusing those declarations.
- Collection operations are library code over one `CollectionOperationPort`, so an exported app runs what Karst
  ran. Rejected: authoring raw `pgTable`, rewriting call sites at export, and vendoring the runtime.
- A collection names its label field (`title`) and a record route its collection (`info.record`), read at
  runtime, so labels and links follow the revision. Rejected: label slots, a heuristic, and paths baked into fills.
- A class instance is not a transport value, and a thrown authored `Error` subclass crosses only as KST_UNCAUGHT_THROW.
  Rejected: sending an instance's own fields, which silently loses its prototype, getters and `instanceof`.
- An interpreted query read with no read row answers the action direct; Router's revalidation refreshes it.
  Rejected: the compiled refusal of an unclassified read, which would fail every action of its page.
- A `data_update` preview decides each row's `stampWhen` dates, a date reaching its value taking the preview's time, and
  the confirmed write stores them as shown, so the person confirms the stored date and `resultDigest` settles a lost
  reply. Rejected: stamping at the write, which the preview could name only symbolically and the digest not at all.
