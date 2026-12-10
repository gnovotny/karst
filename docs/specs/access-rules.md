# Access rules

## Scope

A collection's `access` option says who may read and write its rows. This spec owns its grammar, its admission, the compile that binds it to reads and writes, and the reach that puts a rule's tables in a route's envelope.

Sources: `packages/db/src/collection-access.ts` (the compile); the rule sites in `packages/db/src/collection-runtime.ts` (`captureCollectionOperationInner`, `validateWhere`, `whereSql`, `orderSql`, `queryConfig`, `labelled`, `rootAccess`, `incomingData`, `checkPostImage`); `collectionAccessRefusalV1` in `packages/nf-core/src/collection-roster.ts` (admission); `packages/db/src/collection-decoder.ts` (static reach); `entityReadable` in `packages/app-host/src/physical-database.ts` (host reads); `installStandaloneCollectionDatabase` in `packages/db/src/standalone-postgres.ts` and `installCollectionPort` in `packages/db/src/standalone-scope.ts` (exports). The rule's types are `AccessRule`, `AccessFieldRule` and `CollectionAccess` in `packages/nf-core/src/ladder.ts`.

[Data: Collections](data.md#collections) owns the operations a rule binds. [Accounts](accounts.md) owns the accounts and roles a caller holds.

## Contract

### Declaration

`access` is literal data, checked at admission. `EntityStatement`, `CollectionView`, the generated schema module and the Worker's `CollectionDefinition` hold it. It moves the generation as `title` does and has no physical effect, so a rule-only edit is an identical shape change. `collectionAccessRefusalV1` is the one check: the decoder runs it on one statement, and `validateCollectionRoster` again with the roster to walk paths; assessment adds `auth.roles` (`refuseUndeclaredAccessRolesV1`); a refusal is KST_COLLECTION_ACCESS_INVALID.

Keys: `read`, `create`, `update`, `remove`; `write`, for whichever of those last three the declaration does not name; `ownerField`, a text field that is neither `required` nor has a `default`, so optional in generated `create` data, and a signed-out create can't plant a row under a named owner; `fields`, per stored field (`<name>Id` for a relationship, not `id`), with `create`, `update` and `write`.

Rules: `"public"`, `"authenticated"`, `"none"`; `"owner"`, which needs an `ownerField`; `{role: "a" | ["a", ...]}`, with `author` and `admin` nameable, and other names checked at assessment against `auth.roles`, not by this grammar; `{field, equals}` on a stored field or `id`; `{path, contains}`; `{any: [...]}`, `{all: [...]}`, neither empty. A field rule looks at the caller only: `"authenticated"`, `"none"`, a role, `any` or `all`.

`equals` and `contains` take `"$userId"` or a literal, and any other `$` value refuses. `"$userId"` needs a text field: an enum is not one, and `id` or a reference is a uuid column. A literal fits its field: a string for text, a listed value for an enum, a uuid for `id` or a reference, a finite number for a number, epoch ms in years 100 to 9999 for a date, any JSON for `json`, nothing for a blob or a multiple enum; `null` only on an optional field. A path crosses at most 3 relationships and joins, reaches no collection twice (the rule's own included) and ends on a text field of the last one. A rule's `field`, a path segment and `ownerField` refuse `unknown-field` when named `and` or `or`, which a logical `where` reads as booleans.

### Caller

`AccessContext` is `"off"`, `"unprovided"` or `{caller}`, where `caller` is `{id, roles}` or `null` for signed out. `roles` holds app roles and the platform role flattened: an admin's list holds both `admin` and `author`, so `{role: "author"}` matches an admin with no special case. `"off"` means rules do not apply: auth is disabled, or the operation runs inside [`asSystem`](#bypasses). `"unprovided"` is an exported app's with rules and no caller ([Exports](#exports)): `contextCaller` refuses KST_CURRENT_USER_PROVIDER_MISSING when the compile or `incomingData` reaches a collection that has `access`, and a collection that has none never reads it.

`CollectionDatabaseBinding.accessContext` supplies it. `runInstalledCollectionOperation` reads it once per operation, including `relationshipOptions`. A binding with no reader is `"off"`. A reader that returns anything but `"off"`, `"unprovided"` or an object whose `caller` is `null` or has a string `id` and a `roles` array refuses KST_WORKER_INVOCATION_ACCESS_MISSING, the host's fault (`checkedAccessContext`). A missing `caller` passed to `accessWhere` directly reads as signed out.

### Compile

`accessWhere(schema, collection, rule, caller)` is pure. It returns `true`, `false` or a logical `where`, the form `find` takes:

| Form | Result |
|---|---|
| `"public"` | true |
| `"authenticated"` | signed in: true; else false |
| `"none"` | false |
| `"owner"`, `{field, equals: "$userId"}` | signed in: `{field: {equals: id}}`; else false |
| `{field, equals: <literal>}` | `{field: {equals: literal}}`; a date's epoch ms becomes a `Date` |
| `{role}` | true if the caller holds a listed role; else false |
| `{path: "team.members.user", contains: "$userId"}` | signed in: `{team: {members: {some: {user: {equals: id}}}}}`; else false |
| `{path, contains: <literal>}` | the same with the literal, whoever the caller is |
| `{any}`, `{all}` | `or`, `and`, dropping constants; one member left stands alone |

`accessRuleFor(access, operation)` picks the rule of `read`, `create`, `update` or `remove`: the named key, then `write` for the last three, then `"none"`. `operationAccessWhere(schema, collection, operation, context)` is `accessWhere` on that rule, and `true` with `"off"` or a collection with no `access`. `constrainWhere(collection, where, access)` ANDs a result into a `where`: true returns `where`, and false renders as `{id: {in: []}}`, which is SQL `false`.

`captureCollectionOperation` takes the context and compiles once, after validating authored input and before collecting reach, so reach holds every rule's tables. Execution reads the compiled options; the operation's public `options` stay the authored input.

| Operation part | Effect | Where |
|---|---|---|
| Root of `find`, `findOne`, `findById`, `count`, `aggregate`, `distinct` | ANDs the read rule | `compileOperationAccess` |
| Root of a write | See [Writes](#writes) | `rootAccess` |
| Each `select` level | ANDs the target's rule: a hidden to-one is `null`, a hidden to-many row is gone, and the stored key keeps its id | `expandSelect` |
| `labels` | ANDs the target's rule on the label relation. A hidden target has no `_labels` entry. A titleless target with a rule loads through a label relation too, reading its id | `queryConfig`, `labelled` |
| `rollups` | ANDs each `from` collection's rule to the rollup's `where`, inside its correlated subquery. A `count: "all"` takes no rule: it counts every linked record its `where` matches and returns no field | `rollupMeasures`, `queryConfig` |
| `where` across a to-one, `some`, `none` | The hop's predicate becomes `{and: [predicate, rule]}`, inside one `exists`, so the rule and the filter test the same row | `expandWhere` |
| `every` | `not exists (link and rule and not (cond))`, through the internal `visible` member | `expandQuantifiers`, `whereSql` |
| Label `sort` | The rule sits inside the title subselect, so a hidden target sorts as one with no title: by stored id for a text title, as null otherwise | `orderSql` |
| `relationshipOptions` | Its internal `find` carries the target's rule, and KST_RELATIONSHIP_OPTIONS_TOO_MANY counts visible rows | `readRelationshipOptions` |

Authored `where` and `select` on a write take the same target rules at each hop. A write's root row returns with no read rule: the caller supplied those values, or could read the row a moment earlier.

`visible` sits beside `every` in a to-many predicate. `validateWhere` refuses it from authored input (KST_COLLECTION_OPERATION_INVALID); `collectionGuardReads` admits it beside an `every`, so a guard that crosses to the host validates there; `collectReach` reads it as one more predicate. A to-one predicate is the target's own `where`, so a field named `visible` is ordinary there.

### Writes

A write has two checks: which rows it may touch, as a `where` inside its own statement, and what row it may leave, after the write. With `"off"` or no `access`, neither runs.

| Operation | Target | The row it leaves |
|---|---|---|
| `update` | The guard is `and[where, update rule, read rule]`, in the write's statement; a miss is KST_WRITE_TARGET_STALE, like an absent row. With no changes nothing is sent, and its read carries the same `and` | Checked per the [table below](#the-post-image-check); a miss is KST_ACCESS_RULE_DENIED |
| `remove` | The guard is `and[remove rule, read rule]`; a miss is KST_WRITE_TARGET_STALE. A relation `select`'s read before the delete carries the same rules | None |
| `updateMany` | `idsForWhere` ANDs the update and read rules; a row outside them is not counted | One check over the written ids; a miss is KST_ACCESS_RULE_DENIED for the whole operation |
| `removeMany` | `idsForWhere` ANDs the remove and read rules | None |
| `create` | None. A constant false refuses at capture, KST_ACCESS_RULE_DENIED, and writes nothing | Checked under the create rule |
| `createMany` | None. A constant false refuses as `create` | The insert returns the ids and the fields the rule reads, then one check over all of them |

A target must pass the read rule, so `update({id: bobsRow, data: {}})` under `update: "authenticated", read: "owner"` is KST_WRITE_TARGET_STALE rather than Bob's row. A role that writes must therefore also read. `create` has no such need: `create: "public", read: {role: "staff"}` takes a contact form from anyone, and each sender gets back the row they sent.

`updateMany` and `removeMany` select their ids under the rules in the operation's transaction and then write with no per-row guard, so a race only means the caller was allowed an instant earlier.

A guard does not change how a write fails. A collision or a held reference reaches authored code in a failed query's `cause` (`writeResult`, `module-executor.ts`), with rules on or off, so a `catch` reads the same `error.cause.code`.

#### The post-image check

The guard held in the write's own statement, so a rule's condition on a key the write did not name still holds. `updateCheck` keeps only what the write can change (`changedPart`): a required condition that reads no named key drops, and an `or` stays whole if any branch reads one, since the guard does not say which branch held. A relationship's condition reads its stored key. `create` has no guard, so `createCheck` keeps the whole rule.

| Rule, and the write | Check | Added statements |
|---|---|---|
| A constant on `update`, or a constant true on `create` | None | 0 |
| `write: "owner"`, `update({id, data: {amount: 5}})` | None: no named key is read | 0 |
| `write: "owner"`, `update({id, data: {ownerId: x}})`, by an author | The returned row | 0 |
| A `field` form on `create` | The returned row, including column defaults | 0 |
| `{path}`, `update({id, data: {amount: 5}})` | None: the path's key is not named | 0 |
| `{path: "team.members.user"}`, `update({id, data: {teamId: t}})` | A count by id under the rule | 1 |
| `{path}` on `create` | A count by id under the rule | 1 |
| A rule mixing the two | The returned row first. A count only if the row can't decide it | 0 or 1 |

`writeReturning` adds the fields `ruleRowFields` names to the statement's `returning`, and the row returned to the code is still only what it selected. `rowVerdict` reads the rule on a returned row in three values: true, false, or undefined when only the database can tell, which leads to the count. It compares as both engines do: `null` matches only `null`, text and enums are exact, a uuid or reference reads in any case, and a date is its instant. A `json` or `blob` field, a field the row does not hold, and a relation are undefined. The check runs inside the operation, so a miss throws and [`runCollectionOperation`](execution.md#server-execution) rolls back its savepoint: a caught KST_ACCESS_RULE_DENIED keeps the invocation's earlier writes and not this one. The export's request scope (`standalone-scope.ts`) rolls back the same way.

A rule that reads a relation is what stops a row moving. Under `update: {path: "team.members.user", contains: "$userId"}`, a non-member's move into another team refuses KST_ACCESS_RULE_DENIED and leaves the row. Under `write: "owner"` the same move succeeds, since that rule does not read `team`.

#### Fields and the owner field

`incomingData` checks incoming keys at capture, so nothing is written on a refusal, and a `createMany` reports each row under KST_BULK_CREATE_ROWS_INVALID at its index, with `validateCreate` seeing the stamped row. `$inc` counts as a key. A key's presence is what is checked: the value is not compared with the stored one, since that needs a read, and a key is never silently dropped.

`fields[key]` takes `create`, `update` and `write`: the named key beats `write`, and a missing one leaves that operation unrestricted, since the collection's own rule still applies. A denied key is KST_FIELD_ACCESS_DENIED. So `{update: {role: "author"}}` is immutable to non-authors.

| `ownerField` | Author or admin | Below author, signed in | Signed out |
|---|---|---|---|
| `create`, key absent | Stamps the caller's id | Stamps the caller's id | Left empty |
| `create`, key names the caller's id | Passes | Passes | KST_OWNER_FIELD_DENIED |
| `create`, key is `null` | Passes, and the row has no owner | KST_OWNER_FIELD_DENIED | Passes |
| `create`, any other value | Passes | KST_OWNER_FIELD_DENIED | KST_OWNER_FIELD_DENIED |
| `update`, `updateMany`, key present | Passes | KST_OWNER_FIELD_DENIED, whatever the value | KST_OWNER_FIELD_DENIED |

The owner check does not replace the collection's rule: under `write: "owner"`, an author's `update` giving a row to someone else refuses KST_ACCESS_RULE_DENIED on the row it would leave.

### Host reads

`/storage` and `Storage.metadata` ask whether a referencing row is readable ([Storage](storage.md#rules)), so the host runs the same compile. `entityReadable(entity, id, context)` on the application physical database takes `operationAccessWhere` for `read` and `constrainWhere(collection, undefined, result)`, renders it with `renderCollectionGuard`, and selects the row's id in one statement, as an `update` guard does. Constant false runs no statement, and constant true selects by id alone.

The context comes from the request's `me` (`invocationAccessOf`, `#hostAccessContext`): `"off"` with auth disabled, and `{caller: null}` for a `me` no assertion verified. A program's comes from its invocation's `access`. `asSystem` reaches `metadata` as the capability message's `system` flag.

### Bypasses

`asSystem(fn)` from `karst/auth` returns a promise and runs `fn` with rules off: while the invocation token's `systemExtent` is open, `collectionAccessContext` (`module-executor.ts`) answers `"off"`, so the compile adds nothing. Writes still validate and record change facts, and a `transaction` either side of it keeps its scope. The extent lives only in the Worker's context and never crosses to the host. It closes when `fn` returns, throws, or its promise settles:

| Code | Rules |
|---|---|
| `fn`'s body, on both sides of its own awaits, and a function it calls | Off |
| After a nested `asSystem` in `fn` ends | Off: each call has its own extent, and the outer one stays open |
| An operation `fn` started that is still running when `fn` settles | Off: an operation compiles once, when it starts |
| The caller's code after `await asSystem(fn)` | The caller's |
| A callback `fn` kept, or a timer it set, that runs after `fn` settles | The caller's whose invocation runs it: every copy of the token shares the extent, so it reads as closed |
| A reaction `fn` queued that runs in the microtask `fn`'s promise settles in | Off: the extent closes on the reaction to that promise, the first point a settle is observable, in the same invocation |
| Another invocation | Its own |

An author's relaxed export that passes a strict callback to `asSystem` runs it with rules off; that is the author's bypass, as any export is. It refuses KST_AS_SYSTEM_REFUSED in a strict module, at binding, and at the call when the entry is a `user`-scope program, including through a linked export in the same context; `fn` does not run. A program's query source can't use it either: it is outside the source's closed read envelope (KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED). With auth disabled it runs `fn`. An author route that uses it is the author's responsibility, like any exported function.

The authoring data tools (`data_find`, `data_count`, `data_distinct`, `data_aggregate`, `data_create`, `data_update`, `data_remove`; [Authoring surface](authoring-surface.md#database-and-dependency-tools)) bypass rules as `asSystem` does: their capture's context is `"off"`, through relation filters and selections too, so a collection with `read: "none"` still answers, `create: "none"` still takes a row, and a `data_update` or `data_remove` the person confirmed, or one on rows the chat created, changes or deletes rows under `update: "none"` or `remove: "none"`. `data_create` stamps no `ownerField`, since a chat may have no user, so under `read: "owner"` an ownerless row is read by nobody until the application sets its owner.

### Exports

An exported app runs the same compile through `karst/db/postgres`: the generated `db/schema.ts` carries each collection's `access`, and the port needs no rule code, since the guard, `returning` and the post-image count are the shared runtime's. `connect` and `installStandaloneCollectionDatabase` take an optional `currentUser`, a synchronous `() => {id, roles} | null`, because a capture reads its context before the operation's first await, so the app resolves its session first. Its value becomes `{caller}` once per operation, and `roles` is exactly what the app returns: standalone flattens nothing, so an app that wants author authority, the owner field's included, returns `author`.

With no provider, a schema with no `access` is `"off"` and a schema with any is `"unprovided"`. KST_CURRENT_USER_PROVIDER_MISSING follows the collections an operation reaches, not the schema: `find` on `tag` works when only `invoice` has rules, and refuses once it selects, filters on or labels through to `invoice`, or rolls up `invoice` records by a measure other than `count: "all"`, since each of those compiles the target's rule. A refused operation sends no statement.

A refused write rolls back its savepoint (or its own transaction outside a request scope) whether or not the authored code catches the refusal, as on the host. A guarded failure reaches the code as an unguarded one does, as Drizzle's error with the driver's `cause`.

Karst's login does not ship in exports, so the app's provider is its only caller source. There is no working `asSystem`: `karst/auth` keeps its coded refusals there, so a call throws `KARST_CAPABILITY_CONTEXT_REQUIRED`. An app's trusted path uses the Drizzle database `connect` returns, which no rule binds.

### Reach

A rule that crosses tables reads them, so they have to be in the route's envelope before any caller exists: the host refuses a packet that reads outside it (KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS). At run time the rule's path tables are in the packet's `reach.reads` (`collectReach`, `collection-runtime.ts`, over the compiled `where` and `select`), so a live query's read union holds them ([Live refresh](data.md#live-refresh-1)). `decodeCollectionOperationArguments` adds them to the envelope, so `find({collection: "invoice"})` under `{path: "team.members.user", contains: "$userId"}` declares `invoice`, `team` and `membership`.

| Operation | Tables added |
|---|---|
| A read, or a write's nested `select` and `where` | The path tables of each collection's read rule: the root, and each target that `select`, `where` or `labels` reaches, and each `rollups` `from` but a `count: "all"`'s |
| `relationshipOptions` | The path tables of each target's read rule |
| `create`, `createMany` | Those of `create`. The root's read rule does not apply, since a `create` returns its own row |
| `update`, `updateMany` | Those of `update`, and of the root's read rule |
| `remove`, `removeMany` | Those of `remove`, and of the root's read rule |

A `labels` read joins a relationship target with a title or with `access`, whatever the rule says. On `create`, a declared `ownerField` joins the write's `fields`; a `createMany` or a non-literal `data` names no fields, which covers it.

The static reach holds every branch of every rule, whoever the caller is, so a caller's runtime reach (`collectReach`) is a subset. The union across callers is the static reach, except for a titleless label target whose read rule is `"public"`, which only the static reach names. The envelope takes no auth input: auth enabled or disabled, a route declares the same tables, and with auth disabled it is wider than what it reads.

A rule edit changes the collection facts' generation and each route's derived envelope, so it publishes a new image, as a title edit does. It changes no physical table.

## Rules

- With `"off"`, or across collections with no `access`, the compile adds nothing and the statements are byte-identical to a schema with no rules.
- With rules off too, a label relation that loads no row has no `_labels` entry, so a dangling reference to a titled target has none. A titleless target with no rule loads nothing and labels by the stored id.
- A rule is never negated, so a rule that evaluates to SQL `NULL` only hides a row. `scalarCondition` is two-valued besides.
- A hidden row is one the operation does not see: empty, `null` or 0, never an error.
- A path reads raw joins. `expandWhere` walks only authored input, and a rule's tree is attached after it, so rules never recurse and no mark on a tree exists for authored input to set.
- A compiled option can't be authored: `targetRules` is added after `assertKeys`, which refuses any key outside the method's list.
- A stored key is the root's own column, so `{teamId: {equals}}` matches a hidden target's id, while `{team: {id: {equals}}}` crosses the relation and takes the target's rule.

## Limits

- Not covered by rules, and accepted: a uniqueness or reference failure reveals that a row exists. A held reference naming a row the caller can't read reveals it (KST_REFERENCE_CONSTRAINT_VIOLATED names `held.<field>`), and a create pointing at a hidden target succeeds where an absent one is KST_REFERENCE_CONSTRAINT_VIOLATED. Refresh and head metadata reveal when a table changed, and so does response timing.
- A write returns its row, including column defaults the caller did not supply; `select` limits that.
- A non-author's program is not bound: its collection operations take the rules, but a relaxed program can bind `drizzle` on Postgres and tamper with its Worker.
- An `updateMany`'s check names every written id in one statement, so a very large write can hit the engine's parameter limit and fail loudly.
- An exported app's rules bind only operations through `karst/db`; the `drizzle` database `connect` returns, and a raw statement, bypass them.
- A rule edit binds on the new image. A mounted page or a program pinned to an older image keeps calling that image's Worker under its older rule until it promotes; `/storage` uses the current image's rule (HRD-426).
- A rule's `and` levels count toward the 32-level limits of `collectReach` and of a guard's validation. With a rule on each hop, a to-one self-reference chain refuses KST_COLLECTION_OPERATION_INVALID from 16 hops; with rules off it still passes at 28.
- A hidden to-one below `every` fails its condition, unlike a hidden row `every` ranges over. A hidden target can't be told from a non-matching one, so nothing leaks.
- A `count: "all"` rollup returns only how many rows the caller can't read link to a readable row and match the rollup's `where`. The code chooses that `where`, so it can test any stored field of those rows. An author can read them through `asSystem` anyway; a non-author's program, strict ones included, gets this count although `asSystem` refuses there.

## Decisions

- The envelope holds every rule branch for every caller, independent of whether auth is enabled. Rejected: deriving it from that state or from a caller, which would re-admit a project when auth is toggled and could not hold what a later caller reads.
- `relationshipOptionsReadsV1` stays the relation's targets, and the decoder adds their rule tables. The application projection's `reads` edges name what code names (a `find` edge is its literal collection, with no `select` or `where` hop), and an area's data affinity follows them. Rejected: rule tables on those edges, which would pull a route into the area of a collection its code never names.
- A rule compiles to a logical `where`, then to SQL, because reach, validation and the host's guard already work on that form. Rejected: rendering rule SQL directly, which needs new reach accounting and a new way to send a guard to the host.
- Only `every` has an internal member. `where` has no `not`, so a logical tree can't say `every` with a rule beside it; `some`, `none` and to-one take the rule through `and`. Rejected: a general `not` operator, or a reserved key on every predicate, which would take a name from authored fields on a to-one.
- A post-image check queries only when the row can't decide it, because the guard already held in the write's own statement and a value the write did not change can't fail afterwards. Rejected: a count after every write, which costs a statement on the common case that needs none.
- A key is refused by its presence, not by comparing it with the stored value. A client that PATCHes a whole row gets a coded refusal naming the key. Rejected: Payload's unchanged-value pass and silent drop: the first needs a read, and the second is the failure class behind its advisories.
- A capacity, such as a `RecordList` `remaining` column's spots left, counts every linked row: a rollup's `count: "all"` takes no read rule and returns the count alone, since under an owner-only rule a viewer-scoped count showed too many free spots. Only a count takes `all`: a sum or extreme returns hidden rows' values directly, with no `where` the code has to choose. Rejected: `asSystem` around the loader, which would also read the listed rows unscoped.
- `accessWhere` takes the schema and the collection beside the rule and the caller, because a path hop's cardinality and a literal's field kind live there. Rejected: resolving them at admission into the rule, which would change the declared form the generation hashes.
