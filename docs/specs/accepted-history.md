# Accepted history

## Scope

Accepted history is the durable record of every admitted project revision. It owns:

- the complete source and asset manifests of each accepted revision;
- accepted revision, record and transition identities;
- the acceptance transaction and its durability point;
- cold recovery and reads of retained revisions;
- retention of every accepted row and its closure;
- the correspondence index each successor retains;
- binding of the delivery intent and the single pending delivery;
- logical checkpoints and the detached evidence export;
- revision annotations, milestones, restore provenance and the stored viewing selection;
- the reported revision numbers, the short revision id length and the resolution of revision refs;
- the project's catalog record store, outside acceptance.

It receives a prepared, assessed candidate from [Preparation & admission](preparation-and-admission.md)
and hands delivery intents and completion to [Client delivery](client-delivery.md). Authoring
protocols and working drafts end before history: they hold unaccepted bytes and retry evidence
and grant no accepted-history, recovery or replay authority ([Authoring
surface](authoring-surface.md)). History stores the invocation key (id, attachment, request
fingerprint, `bash` binding) of an agent call that commits (a source-target save, `reprint`,
program promotion) beside its annotation, read only by that caller's lookup.

The module is `packages/authoring/src/accepted-project-history/`: `history.ts` (the module and its
interface), `codec.ts` (WAL entry, checkpoint), `objects.ts` (closure objects), `sqlite-store.ts`
(physical store), `annotations.ts` (annotations and milestones), `evidence.ts` (export and
verification), `read-only.ts` (read-only consumers). Accepted values are in
`packages/authoring/src/project-revision-values.ts`; transition codecs in
`packages/atlas/src/final-project-transition-codecs.ts`; the title formatter in
`packages/authoring/src/project-history-metadata.ts`; historical activation in
`packages/project-service/src/project-historical-activation.ts`.

## Contract

### Module interface

`AcceptedProjectHistory` (`history.ts`) is the only writer. Callers submit one prospective accepted
project and receive one closed outcome. They cannot publish blobs, insert WAL rows, run SQL,
install a head or advance serving separately.

| Operation | Result |
|---|---|
| `accepted()` | The current accepted revision, which is stored, or `null` before opening. |
| `projectOccurrence(request, signal)` | For an opening (complete source and assets) or a successor (source and asset deltas from the exact current revision): the next `HeadRef`, `acceptedRevisionId` and manifest ids. `projected` · `stale` · `cancelled` · `held`. The gate uses this projection; nothing else computes occurrence identity. |
| `commit(request, signal)` | Accepts a `ProspectiveAcceptedProjectV2` bound to an unchanged projection and assessment, with its `origin` ([Revision origin](#revision-origin)). Closed attempt result; no partial write on any non-success arm. |
| `lookupAcceptedAssessment(assessment)` | Settles a protocol attempt whose response was lost: `accepted` · `not-accepted` · `held`. |
| `lookupInvocation(id)` | Synchronous: the revision whose commit recorded the invocation key with that id, its predecessor's selector and the key · `absent` · `held` (poisoned, or the read failed). |
| `loadAcceptedRevision(selector)` | Complete retained revision and closure for historical preparation or export. Ordinary authoring does not call it to read one path. A revision this process committed keeps its normalized tree as a view over history's own nodes, built on first read. |
| `readSourcePaths(selector, paths)` | Exact retained bytes of named paths. |
| `recover()` | Selects the durable current row; see Rules. |
| `checkpoint()` | Writes a logical checkpoint descriptor for the current point. |
| `writeCatalogRecords(rows)` | Stores catalog record rows (`CatalogRecordRowV1`: digest and canonical text) outside acceptance; see Recovery and reads. |
| `readCatalogRecords(digests)` | Synchronous: the parsed record of each stored digest; an absent digest is absent from the map. |

`NativeAcceptedProjectHistory` adds, for project-service composition only: history, milestone and
member pages; annotation, milestone, default-milestone and viewing-selection reads;
`readDependencyDerivation` and `writeDependencyDerivation`, the one retained dependency derivation
(see Recovery and reads); `retainedDependencyContentIds`, the content ids of a loaded or built
source tree's dependency leaves while the tree is retained;
`mutateHistory` with idempotent operation receipts; `loadAcceptedRecord`; `newestDeliveredSelector`, the
highest-sequence entry whose acknowledgement names its exact delivery intent (null before any); `runIfCurrent`;
`completeDelivery` and `permitPermanentDeliverySupersession`; analysis-snapshot load and write;
`revisionShortLength` and `resolveRevisionRef` ([Revision handles and refs](#revision-handles-and-refs)); and
`nativeFilesystem`, the source mode recorded when the history was created.

`AcceptedProjectHistoryReadOnly` (`read-only.ts`) opens a stopped history for the CLI (eject,
replay) and project-service inspection. It reads pages, annotations, milestones, the viewing
selection, retained revisions and catalog records, and captures evidence exports.

`karst start` and the browser runtime launch open the service's own history once, before the
dependency install (`openProjectServiceHistory`, `session-composition.ts`): one SQLite open, one
`recover` and one full `loadAcceptedRevision` of the head, whose `source.dependencies` the start
installs; then the session opening takes the same instance, and its loads of the head take the
retained material. A load whose material is retained reads no row: the material is kept with its
row's accepted value under the selector's two ids. A held head load refuses the start before the install with
`AcceptedProjectHistoryRecoveryError` and the load's diagnostics: KST_HISTORY_INTEGRITY_FAILED `missing-closure` names
a missing artifact.

`karst replay accepted <projectId>` (`packages/cli/src/accepted-history-replay.ts`, resolver in
`packages/cli/src/replay/accepted-history-resolver.ts`) resolves an exact selector
(`--session --epoch --sequence --head-project --revision --record`) or the occurrence a request
served under (`--request <requestId>`, with `KARST_TENANT_ID` and a Postgres connection). A
request selects by the `v` its request record names: the tenant's latest activation of that version
in the current head's lineage, in `activatedSeq` order. No substrate position takes part: a record's
`substrateTxn` is not ordered against activation rows ([Data](data.md)). `v` is the server artifact
version, so one version commonly has several activations: every client- or style-only edit adds an
activation of the same `v`. Replay therefore reports the server artifact and shapes of the serving
version; the reported accepted occurrence (`selector`, `acceptedRevisionId`, `acceptedRecordId`) is
that version's latest activation, not necessarily the one live when the request was served. A
request without a record, or a version activated only under an earlier lineage or not at all,
refuses KST_REPLAY_SELECTOR_NOT_FOUND; records of one request naming different versions refuse KST_REPLAY_SELECTOR_MISMATCH. Replay skips
records with `pin.source` `preview`, so a request only a server preview served refuses KST_REPLAY_SELECTOR_NOT_FOUND.

### Identities

All ids are BLAKE3 over a canonical, domain-separated preimage. Codecs live in the files
above.

| Id | Prefix | Commits to | Excludes |
|---|---|---|---|
| Source manifest | `sm1_b3:` | The complete persistent path tree of project-owned source: path, kind, content id, byte length per file. | Filesystem metadata, author operations, protocol. |
| Project asset manifest | `pam1_b3:` | The complete roster of retained project assets. | — |
| Normalized project revision | `npr2_b3:` | Normalized authored content: modules, import resolution, exports, stylesheets. | Source spelling the normalizer treats as equivalent, executable artifacts, gate/style state, lineage. |
| Derived manifest | `dm2_b3:` | The normalized/import/export roster and its normalized roots. | — |
| Occurrence request | `paor2_b3:` | Every member of the prospective occurrence request. | Projected manifest, head and revision ids. |
| Accepted revision | `apr2_b3:` | Domain `accepted-project-revision-v2`: prospective `HeadRef`, source manifest, project asset manifest, normalized revision. Known before assessment. | Admission outcome and every sidecar that names the revision. |
| Accepted record | `aprr3_b3:` | The complete `AcceptedProjectRevisionV3` except itself. | — |
| Transition | `apt3_b3:` | Opening or successor endpoints, correspondence index (successor), pins `{now?, prngSeed? (32-byte lowercase hex), grants? (sorted, unique, non-empty)}`; empty pins are absent. | Author commands, patches, source text, producer kind. |
| Correspondence index | `pci1_b3:` | Domain `project-correspondence-index-v2`: both heads, both roster ids, the root of its part tree. | Full matcher evidence and declaration rows. |
| Part tree node | `ptn1_b3:` | Domain `part-tree-node-v1`: its two children, each a node id or a `(key, partId)` entry. | — |
| Delivery intent | `pdi4_b3:` | The intent's root: every scalar member and the chunk ids of each id list (see Records). | `acceptedRecordId`, the chunk bytes (named by their ids). |
| WAL entry | `scw3_b3:` | The `FinalAcceptedHistoryWalEntryV3` preimage: the ids of the objects it names and its embedded fields (see Records). | The named objects' bytes, engine pages, rowids, file names. |
| Checkpoint | `apc2_b3:` | `AcceptedProjectCheckpointDescriptorV2` except itself. | — |
| Closure object | `aho1_b3:` | The canonical object envelope: domain `accepted-history-object-v2`, kind, sorted unique roots (each its 16 digest bytes), payload (at most 16 MiB). An `artifact` object instead hashes domain `accepted-history-artifact-object-v1`, its root count (4 bytes) and roots, its payload length (4 bytes) and its piece digest (the payload's `b3:` id). Every retention root and closure reference names one. | Store rows. |

An `artifact` object's payload is one `artifact-piece` row, stored once under its piece id, and
the object is a reference row naming it, so its id takes the piece id the writer already bound to
the bytes instead of hashing them again. Its own domain keeps it apart from every envelope hash.
Every reader that checks an id checks this rule: the evidence verifier recomputes the piece
digest from the payload, and a verified read admits the piece (its bytes against the piece id)
and then derives the object id from that piece id.

`head.projectId` equals the normalized project revision id. The full `HeadRef` distinguishes A→B→A:
equal source and normalized ids never collapse two occurrences. One `acceptedRevisionId` resolves
to exactly one `acceptedRecordId`; a different record is corruption.

### Records

- **`AcceptedProjectRevisionV3`** binds head, source and asset manifests, derived manifest,
  normalized id, derivation context, admission proof (`AcceptedAdmissionProofV3`: prepared revision,
  assessment, and, when confirmation was required, its id plus confirmed row rules and renames per
  [Data](data.md#shape-transitions-and-cleanup)), authored-site roots, ecosystem identity when
  installed material is imported, the client and server artifact authority ids (the prepared
  owners' `artifactAuthorityId`s, which the delivery intent's client and server artifact ids
  equal), the style root when a style contract selects one, the admission configuration, and the
  delivery intent id in serving mode. Its codec domain is `accepted-project-record-v6`.
- **`FinalAcceptedHistoryWalEntryV3`** (`codec.ts`) is the only WAL record kind. It names the
  `accepted-record`, `accepted-transition`, `assessment` and, in serving mode, `delivery-intent`
  objects that hold its record, transition, assessment and intent root, and embeds no other value,
  under the domain `source-complete-incremental-authored-sites-wal-entry-v8`. Decoding reads the named
  objects; one that is absent holds KST_HISTORY_INTEGRITY_FAILED `missing-closure`. The decoded value carries the
  record, transition, assessment and intent root, bound to each other; the authored-site roots are
  the record's. The record object's roots name the retention tree, which reaches every other
  object of the revision, the named ones included. Its preimage and its envelope are each bounded
  at 4 MiB.
- **Retention tree.** The revision's closure roots (manifests, prepared revision, assessment,
  admission, style objects, sidecars, authored-site objects, delivery intent) are cut into
  content-defined chunks by the delivery intent's rule below; each chunk is a `retention-root`
  object naming its roots, and each layer of chunk ids is cut again until one chunk remains, which
  the record object names. A layer the rule does not shrink is cut every 256 ids. An unchanged
  chunk keeps its object, so a one-file successor writes a few chunks per layer, whatever the
  project size.
- **Assets.** Each asset's bytes are one `asset` object, written once by the commit that adds
  them. The occurrence request (opening assets, successor asset delta), its `sidecar` object, the
  prepared revision and the style artifact's emitted assets name an asset by its `pa1_b3:` content
  id, byte length and MIME, never by its bytes. A load reads each asset row's bytes from its
  `asset` object; one the closure lacks holds KST_HISTORY_INTEGRITY_FAILED `missing-closure`. The loaded material
  carries the rows' references (`assetRefs`) beside their bytes. A serving publication stores no
  piece for a `public/` file or a compiled style asset: its restore
  (`retainedProjectPublicationFromAcceptedRevision`) takes their bytes from the loaded asset rows,
  by path or by the content id a style route ends in, and the publication's asset manifest must
  equal the revision's.
- **Part trees.** A roster's module parts and a correspondence index's parts are the leaves of a
  part tree (`atlas/src/part-tree.ts`): a binary trie over the BLAKE3 hash of each part's key (a
  module path; `side:path` for a correspondence part), one `part-tree-node` object per branch,
  whose roots are its children's objects. The trie is canonical: one set of entries gives one
  tree. A reader parses the nodes and binds them to the root by rebuilding the tree of the
  entries it read: the correspondence decode compares the rebuilt root, a roster's id hashes it.
  The roster and correspondence objects each root their tree's root. A commit walks a tree from
  its root and stops at each object storage holds, found by the carrier object history added or
  by the durable id the carrier names. History indexes by durable id the tree objects it adds and
  the roster and correspondence objects a closure read loads, and keeps the addresses below each
  tree object it adds or reads. A commit that finds neither for an object looks up the head's
  object at the same position through those addresses, reading only one it lacks (stored before a
  reopen) with its children, each indexed by its durable id. So after a reopen each region of the
  head's trees is read once, down the first changed path through it, and every commit stops where
  a warm one does. A
  one-file successor visits the changed part's path and its held siblings, about two nodes per
  tree level, and the previous roster is one held object.
- **`ProjectDeliveryIntentV4`** (`project-revision-values.ts`) fixes, before commit, every input
  delivery may serve: source target, client and server artifacts, ecosystem, style artifact, browser
  shell runtime, serving contract, and the explicit id lists for debug artifacts, interpreted
  records, units and record host-binding parts, server pieces, library modules and publication
  pieces. Every listed id is a required `artifact` object of the record. Stored, each id list is
  cut into content-defined chunks: a chunk ends after each id whose last digest byte is below
  `0x10` and after 256 ids, so changing one id rewrites only the chunk that holds it (and at most
  its neighbour). Each chunk is a `delivery-intent-chunk` object under its `b3:` content id; the
  intent's root (`delivery-intent` object) names the chunk ids, and `intentId` hashes the root.
  A chunk stores each id, and the root each chunk id, as its 16 digest bytes. The host builds
  each intent on the one it built before: a chunk whose ids equal one of that intent's is that
  chunk, not encoded or hashed again.
  The in-memory value and every reader see the expanded lists; a chunk the closure lacks holds the
  load with KST_HISTORY_INTEGRITY_FAILED `missing-closure` naming it. The eject bundle
  (`encodeProjectDeliveryIntentBundleV4`) carries the root with its chunks.
- **Normalized material** (each normalized module's bytes) is stored once, as an `artifact` object
  under its `b3:` content id; the normalized root's leaf names that object, so a carrier module's
  `nfProto` server piece with equal bytes is the same row.
- **Schema selection** is exactly `{ revision: 6, history:
  "source-complete-incremental-basis+authored-sites/6", mode: "offline" | "serving",
  nativeFilesystem }`. Another revision or history schema fails to decode, so a history written
  under an older schema refuses at open. Serving mode requires a delivery intent on every
  acceptance; offline mode forbids it.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_AUTHORING_COORDINATION_FAILED | Malformed internal request, record, selector or diagnostic envelope. |
| KST_HISTORY_INTEGRITY_FAILED | Integrity hold: a required object is missing (`missing-closure`), does not decode, or diverges from a stored id (`divergent-closure`); a catalog record row that does not hash to its digest (`divergent-closure`) or is not JSON (`corrupt-closure`). |
| KST_HISTORY_WRITE_OUTCOME_UNKNOWN | Indeterminate write; the writer is poisoned until recovery resolves it. |
| KST_DELIVERY_PENDING | Delivery pending: the accepted occurrence's delivery has not settled. |
| KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT | Browser store writer refusal (second connection or lock). |
| KST_BROWSER_STORAGE_QUOTA_EXCEEDED | Browser storage quota refused a durable write. |
| KST_HISTORY_REQUEST_INVALID | Malformed revision-metadata or history-control request. |
| KST_HISTORY_STATE_CONFLICT | History or authoring request conflicts with project state, including authoring in historical mode. |
| KST_HISTORY_REF_AMBIGUOUS | A revision ref matches several accepted revisions. |
| KST_HISTORY_TARGET_NOT_ACTIVATABLE | The selected historical application cannot run from its retained artifacts. |

## Rules

### Source-complete revisions

- An accepted revision's body is its complete source manifest, never an operation list. Create,
  replace, delete, move and reorder need no durable verb; a move is a removal plus an addition.
- Project-owned source is TypeScript/TSX modules, CSS stylesheets, `package.json`, the lockfile and
  `.karst/vendor/` ([Project](project.md)). Installed packages and emitted artifacts are not.
- Paths are canonical project-relative POSIX paths: non-empty, no `.`/`..`, no backslash, unique,
  sorted by UTF-8 bytes.
- Opening builds the complete tree once. A successor carries a canonical delta from the exact
  current manifest: sorted, duplicate-free, each `before` equal to the current leaf or absence, no
  row whose result equals `before`. Only changed bytes and tree paths are hashed. The delta is
  disposable mechanics, never replay input.
- Equal ids with different bytes are corruption.
- Accepted bytes are the author's bytes. Normalization repairs and canonical reprint change them
  only when enabled ([Authoring surface](authoring-surface.md#auto-repair)).

### Acceptance

- Inside the session FIFO, commit binds the owner-retained prepared, projected and assessed attempt
  to the still-current basis: an opening still sees `accepted() === null`; a successor's basis is
  the exact current head; the projection, assessment, confirmation and delivery intent agree. Any
  change returns stale. Confirmation never transfers between assessments.
- A no-op never reaches history. Raw equality settles before preparation; normalized equality
  settles from the preparer. Neither creates a row, sequence or delivery.
- A configuration-only successor is a real successor with unchanged manifests and newly prepared
  authority. So is an installed-authority-only successor (a library swap, or installed-authority
  drift at startup or `karst upgrade` under an equal configuration); its title names the libraries
  it replaced, or is `Karst updated` when the derivation context changed.
- Acceptance is the SQLite `COMMIT` of one `BEGIN IMMEDIATE` transaction holding new canonical
  objects, the immutable entry, request and assessment indexes, annotations and the current
  sequence, run inside `commit` on the store's own connection. Only
  after it returns does history install the head, its retained material and its committed ids and
  emit `acceptance`; before it, history writes only staged objects and caches keyed by content.
  `commit` runs in two phases under the session FIFO: phase 1 checks and builds the revision and
  its owned material and writes nothing; the write (publication inputs, staging, the COMMIT, the
  install) is phase 2, which rechecks that the head did not move (else `stale`). With an
  `AcceptedCommitOverlapV1`, history hands phase 1's revision to the caller with a `durable`
  promise (`prospectiveAccepted()` names it meanwhile) and runs phase 2 once the caller's
  promise settles; `durable` settles `true` only when the commit returns accepted, its COMMIT known
  to have landed, and `false` otherwise (a refused write, an unknown outcome, an install that threw
  after the COMMIT), on which the host abandons. It stages only the publication objects its
  committed ids lack, and checks that each staged object's
  roots and durable references are staged or committed (`history.commit.closure-rows`). The last
  installed commit hands the next its publication with each object's address: an artifact with the
  same id and array, an intent chunk with the same id and a retention chunk with the same roots
  are taken as stored, not checked, hashed or staged again
  (`history.commit.committed-publication-objects`); a reopen, or a durable read that refuses a
  row, starts without it. The
  COMMIT inserts each object without reading it first; only an insert that finds the row present
  reads it and compares its bytes (`history.sqlite.commit.object-selects`). A COMMIT that fails
  discards the attempt's staged objects and returns `held` (KST_BROWSER_STORAGE_QUOTA_EXCEEDED quota, KST_HISTORY_INTEGRITY_FAILED integrity)
  with nothing installed.
- History's head state (normalized nodes, their material and addresses, and the authored files'
  content hashes by path) holds exactly the accepted head: only the head's commit or its first
  load writes it, and a load of another revision keeps its own. A commit reads the normalized
  publication from its root, through the tree its issuer (the preparer or a load) registered; an
  unregistered publication is refused KST_AUTHORING_COORDINATION_FAILED. The read stops at every node the head holds,
  which is the predecessor's whole subtree; it checks and stores only the nodes and material the
  head lacks (`history.commit.normalized-nodes`), each under the id its parent names, each new
  leaf's kind, path and payload against the projected source or asset row, and each changed
  path's coverage.
  A commit reads what its install changes before the COMMIT, and the install after it only
  assigns: it adds those nodes, walks the predecessor tree down to the same shared subtrees
  (`history.commit.install-visits`), dropping the nodes between, and replaces the hashes of the
  delta's paths.
  Material is counted per head leaf naming it, since equal content shares one id across paths,
  and goes at zero. A hash the head does not hold for that path and content is computed where it
  is read and not kept, so verifying an acknowledgement that differs from the head rehashes the
  differing files on every call. The retained material's folder-installation view is built on its
  first read. Each asset state holds its complete rows and tree, and an asset-free commit keeps
  its predecessor's; asset states, like source trees, are a bounded cache by manifest id.
- An exception that may have crossed the durability point poisons the writer (KST_HISTORY_WRITE_OUTCOME_UNKNOWN). Reopen
  and read the entry's rows by id, selector, request and sequence together with the current
  pointer: all rows present with the current pointer naming the entry is committed, no rows with
  the current pointer still at the expected basis is not, anything else is an integrity hold.
- Canonical-object insertion is absent-insert or present-exact-equality; a mismatch is KST_HISTORY_INTEGRITY_FAILED
  `divergent-closure`. `INSERT OR IGNORE` and replace-on-conflict are forbidden.
- `commit` returns after the COMMIT; source synchronization and serving follow it. A project source
  target's save starts its delivery from phase 1's revision (`ProspectiveDeliveryV1`) and lets
  phase 2 run once that delivery has sent a live host the successor line, which the host admits and prepares while history writes;
  a launch, a folder step, a delivery that ends or holds first, and startup recovery run phase 2
  first. The host commits the shape, writes rows, publishes and replies only after `durable`
  ([Client delivery](client-delivery.md#host-activation)); a write whose COMMIT is not known to have
  landed leaves nothing served or written, and the save answers as a held commit does; a restart
  delivers whatever the COMMIT stored. The save answers `saved`
  from the commit's revision and its annotation, with no read after it, once that delivery reaches
  `serving` or settles without it.
  The commit's displaced analysis facts are
  let go after `serving`. The delivery's tail (records, predecessor retirement, the host's
  activation-row acknowledgement, `completeDelivery`) runs after the answer. Every commit through
  the gated authoring host (agent and Helm saves, editor saves, restores) waits for such answered
  tails (`AnsweredDeliveriesV1`, `beforeCommit`), and an exclusive dependency change waits for them
  as shared mutations, so a commit that starts after an answer never supersedes that revision before
  its delivery completes (a concurrent writer already past the wait can). A failed delivery or tail
  leaves the save saved, with its status owned by delivery.

### Recovery and reads

- Recovery selects the durable current row and any delivery acknowledgement in one short read
  transaction. It reads no earlier entry and no closure, and never parses, normalizes, compiles or
  replays author operations. The physical preflight and the schema, session and codec checks at
  open still run.
- The first commit after recovery loads the head's material, which installs the predecessor's
  normalized tree and accepted root a successor needs.
- Reads trust stored history: an object decodes under its stored id without re-hashing its
  envelope; a compressed row is decompressed under its frame checksum (Physical store) and not
  hashed. A load reads the closure it needs and re-verifies nothing the writer established at
  commit (record and sidecar objects equal to the row, the occurrence request the row names, tree
  links and payloads, content and manifest ids, site and correspondence cross-references); it
  decodes the request only when verifying. It hashes
  only what it produces: each artifact's bytes to pair them with their ids, authored source
  content for workspace acknowledgement (as do an opening and a successor for their new authored
  files; a dependency file's is hashed only when a read needs it), the rebuilt source and asset
  trees, and a successor's correspondence index and each part, decoded once. A load's closure read
  stops at the roster and correspondence objects (the evidence verifier walks their trees): the
  correspondence decode reads each node and part by durable id, binding the nodes by the rebuilt
  root and each part by its hash, and only the roster load and a commit's walk of the head's
  tree read a roster's tree. Where it is read, a missing node or part refuses KST_HISTORY_INTEGRITY_FAILED
  `missing-closure`, an unparseable or non-canonical one `corrupt-closure`, and a valid part under
  another part's id `divergent-closure`. The loaded material
  carries those decoded values (`correspondence`; a commit's own material carries the accepted
  index and parts), and the session load, the attachment rebaser and the retained publication
  read take them instead of decoding the stored objects. The retained publication read re-derives
  no id or digest its writer derived from the paired bytes; the few hashes it still runs (claim
  manifest ids from checkpoint parts, the style artifact's verifying decode, the server artifact's
  NF blob piece) are listed in [client delivery](client-delivery.md#publication-1). An interpreted
  id's scheme (unit or record) comes from one resolution of the delivery intent, which refuses an id
  listed as both; a record's host-binding part is a plain content id. At commit, each interpreted
  record must decode against parts in the closure, and the intent's `partIds` must equal exactly
  the parts its records name. A record this process's issuer encoded to exactly the committed
  bytes is checked from the issuer's unit and part lists instead of decoded. An absent required object
  holds that read with KST_HISTORY_INTEGRITY_FAILED `missing-closure`, an undecodable one with a coded integrity
  reason; no partial material is returned. A process verifies a stored id once.
- A read of a history object's reference row finds the durable row it names under its codec and
  length, without decoding it, and that read counts as verifying the durable row: a later commit
  neither reads it back nor stages it again, so a byte changed at the same length is refused only
  where the row is decoded. A row a decoding read refused is not verified again in that process,
  and the next commit that needs it refuses it. A load keeps each artifact's address under its piece id, an
  interpreted id's piece id read from that reference row, so a commit after a restart finds an
  unchanged artifact's row by its id without encoding, hashing or reading it back.
- The dependency derivation (`dependency_derivations`) is bytes the project service derives from
  the dependency files of one dependency identity ([Project: Packages](project.md#packages)), keyed
  by that identity, outside acceptance. A write replaces the one retained row. Its id is BLAKE3 over the domain `dependency-derivation-v1`, the identity and
  the bytes; every read hashes the bytes against it, and a row that fails reads `rejected`, a miss
  for the caller, never an integrity hold.
- Catalog records (`catalog_records(digest, bytes)`, `history.ts`, `sqlite-store.ts`) are the
  bodies of the template-instance and assembly records project text names by digest
  ([Catalog](catalog.md#template-instances)), outside acceptance: no closure names a row and no
  object kind holds one. `writeCatalogRecords` recomputes each row's digest and requires its text
  to be the canonical text of a well-formed record (`catalogRecordOfTextV1`), else refuses the
  whole write with KST_AUTHORING_COORDINATION_FAILED; historical mode refuses it as every mutation. It inserts the new rows
  in one `BEGIN IMMEDIATE` transaction of `INSERT OR IGNORE`;
  a failure propagates; a write with no new row runs no transaction. A completed write has the
  durability of every commit (Physical store). Every writer commits its rows before it returns or
  submits text naming them, so a revision's records precede it in the WAL and survive whenever it
  does; an OS crash can drop rows that text outside history (a folder's files, a returned draft, a
  transcript) still names, and a parse of that text refuses `unknown-record`
  ([Catalog](catalog.md#template-instances)). A read is a synchronous lookup that hashes each row
  against its digest once and then serves it from the history instance's cache; a row that fails
  holds with KST_HISTORY_INTEGRITY_FAILED `divergent-closure`, or
  `corrupt-closure` when its bytes are not JSON, naming the digest. Read-only opens read the table.
- Recovery never substitutes workspace source, a newer installation, a rebuilt artifact or an older
  head.
- A missing or incompatible analysis snapshot is a cache miss with measured reconstruction
  ([Preparation & admission](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot)),
  not an integrity hold.

### Retention

- Every accepted entry and accepted canonical object is retained. Nothing deletes them; there is no
  reachability collection or compaction. Only the disposable analysis snapshot and dependency
  derivation are replaced. Nothing deletes a catalog record row.
- Each successor retains its correspondence index and content-addressed module parts, reached
  through its part tree.
  Missing or corrupt parts refuse; recovery never reruns the matcher. A→B→A does not reconnect a
  broken identity.

### Physical store

- One `node:sqlite` database at `<accepted-history-root>/history.sqlite`, written by one process
  under the project mutation lease, separate from the application database. Header markers
  `application_id = 0x54524831` and `user_version = 14`; storage epoch `accepted-history-sqlite/1`.
- **Row codec.** A `canonical_objects` row records its stored codec. The Node writer stores an
  `artifact-piece/1` or `accepted-history-object/1` row of 4 KB or more as a zstd frame (level 3,
  content checksum on) under `artifact-piece+zstd/1` or `accepted-history-object+zstd/1`, when the
  frame is smaller and the row is at most 17 MiB, the largest a read decompresses. An acceptance
  COMMIT stores such a row raw; 250 ms after the revision's delivery completes (or after a commit
  without one, or one that leaves 8 MiB of rows raw), the writer compresses the raw rows on the
  libuv pool and rewrites each row still under its raw codec and length in one transaction;
  while a commit waits between its phases the rows wait for the next schedule, and `close`
  rewrites the rest. Rows a crash left raw, or an acceptance whose COMMIT was indeterminate and
  then found committed, stay raw for good: they read the same, so only space is lost. An
  analysis snapshot entry is compressed
  as it is written, under its writer's codec plus `+zstd`. Every other row, and
  every row of a store created with `rawRows` (the starter seed history, whose close refuses a
  zstd row) or on the browser adapter, is raw. Ids, dedup and every reader's bytes are those of the
  raw bytes. A read decompresses the row; a frame that does not decompress, or fails its checksum,
  refuses KST_HISTORY_INTEGRITY_FAILED `corrupt-closure`. Readers bind the bytes to the id as for a raw row (an
  artifact's pairing hash, a verified read's admission). A stored id the commit supplies again is
  read back, decompressed and compared. The browser store has no zstd, so
  a zstd row there fails as an unsupported codec, KST_HISTORY_INTEGRITY_FAILED `corrupt-closure`. An analysis entry
  that does not decompress is unreadable: read with the snapshot, it rejects the snapshot, which
  rebuilds cold; read later as a closure part, it is a miss for that module.
- Opens use `journal_mode=WAL`, `synchronous=NORMAL` and `cache_size=-8192`, on Node and in the browser's OPFS pool,
  whose adapter makes `locking_mode=EXCLUSIVE` each connection's first statement and refuses one that does not take
  it, since the pool has no shared memory for the WAL index (`browser-sqlite.ts`). A commit, an
  acceptance COMMIT included, is durable against a process crash when it returns; it is fsynced
  only at the next checkpoint, so an OS crash or power loss can drop the latest accepted revisions
  after they were reported, and recovery then selects the last surviving one. `syncCommitted`
  fsyncs the WAL off the service thread. A folder's source acknowledgement, which is fsynced and
  names an accepted head, waits for it before it names a new head
  ([Native reconciliation](preparation-and-admission.md#native-reconciliation)), so after an OS
  crash it names a head history holds, and a folder newer than it (an installed agent edit, or a
  save whose revision was dropped) is an unadmitted save that the next refresh admits as a new
  revision. The writer holds
  one connection (`file-composition.ts`); every write, acceptance commits included, runs on it on
  the service thread. `completeDelivery`, after `serving`, commits its acknowledgement at once;
  when the WAL then holds 1,000 frames not yet in the database file (`walCheckpointDue`), one
  passive checkpoint (`checkpointWal`) runs 250 ms later, after the rows' rewrite (Row codec), or
  first in the next acceptance commit when that starts sooner. So no commit before `serving` checkpoints while deliveries complete,
  and an acceptance never starts with a completed delivery's due checkpoint still waiting. SQLite's automatic checkpoint, at 10,000 pages, is the
  backstop that bounds the WAL when none completes; the commit that crosses it runs it. Closing the
  connection checkpoints the whole WAL and deletes it. In the browser, commits run on the owning thread, and
  `syncCommitted` does nothing: the browser opens only history-sourced projects.
- A database is created only in an absent or empty root. Both hosts commit the schema under `journal_mode=DELETE`
  and `synchronous=FULL`, then switch to WAL. There is no migration, conversion,
  compatibility reader or dedicated refusal for another format. Another `application_id`,
  `user_version` or journal mode fails the header check (`probeSelectedAcceptedHistoryFormat`): the session open refuses
  KST_HISTORY_LOCATION_NOT_EMPTY naming the marker and its found and expected values (`is format 13; this release reads
  format 14`), and a read-only open KST_HISTORY_INTEGRITY_FAILED `corrupt-closure`. Another schema-selection revision fails to decode:
  the session open refuses KST_PROJECT_HOST_OPERATION_FAILED `session-state-failed`.
- Stopped inspection on Node reads a read-only snapshot and never checkpoints, truncates or deletes.
- A browser read-only open first clears a non-empty `-wal` a crash left in the pool, holding the
  pool's writer lock (`checkpointBrowserWal`): the writer open replays it, a TRUNCATE checkpoint
  copies it into the database file, and the close deletes it; a failed checkpoint refuses, a quota
  refusal as KST_BROWSER_STORAGE_QUOTA_EXCEEDED. The read-only open then refuses a non-empty `-wal`
  or any `-journal` with KST_HISTORY_INTEGRITY_FAILED `corrupt-closure`. Its exclusive connection
  creates an empty `-wal` and deletes it at close.

### Delivery

- The delivery intent is fixed before commit and its id enters the accepted record.
- `install-required` binds the saved-workspace revision observed before acceptance; a later save
  holds rather than being overwritten. `already-synchronized` carries the prospective
  acknowledgement, which delivery advances durably before skipping installation.
- An accepted entry with an intent and no acknowledgement is the only pending delivery
  (KST_DELIVERY_PENDING). While its answered tail runs, for under 5 s, status omits KST_DELIVERY_PENDING and the retry
  scheduler starts no second delivery; the tail's settlement arms a retry if it still owes serving. `permitPermanentDeliverySupersession` lets one newer occurrence proceed after the
  candidate is proven permanently undeliverable; it is never recorded as delivered.
- Every activation row binds the full head, accepted revision and accepted record.

### Checkpoints and export

- `checkpoint()` writes an exact point descriptor (head, accepted revision, record and entry ids;
  the entry's record object names the closure) into `logical_archives`. Startup never reads one,
  and a descriptor never enables deletion.
- The evidence export carries the selected records, the ordered WAL rows between baseline and final,
  and the admitted source and artifact closure. It captures the stored closure as written, without
  loading each revision first; an absent or undecodable record or object refuses KST_HISTORY_INTEGRITY_FAILED, and
  browser pool refusals keep KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT and KST_BROWSER_STORAGE_QUOTA_EXCEEDED. The importer verifies it with
  `verifyAcceptedHistoryEvidence` without reopening history or recompiling; that verifier is the
  only reader that runs the full closure checks (`verifyLoadedMaterial`).
- The evidence export carries no catalog record rows, since no closure names them. Evidence
  readers (`verifyAcceptedHistoryEvidence`, `evidence.ts`) read retained NF material and never
  re-derive NF from source text, whose markers would name records the export lacks.

### Annotations and milestones

- Every accepted revision has a non-empty title and optional description, stored beside the
  record, outside accepted identities. Editing them creates no revision.
- Without a supplied title, the versioned formatter generates one from the accepted delta, never a
  model: `Initialize project`; `Add|Remove|Update <path>`; `Add|Remove N files` when every path was
  added or every path removed; `Update <first-path> and N other files` otherwise; `Update project
  revision`; `Karst updated` (a `karst` successor); `Reset for a replay` (a `karst` restore);
  `Restore milestone: <title>`; `Restore
  revision: <title>`; `Helm library updated`, `Catalog library updated`, `Helm and catalog
  libraries updated`. A generated title over the bound
  falls back to `Add|Remove|Update 1 file`, `Update N files`, `Restore milestone` or `Restore
  revision`. The resolved title and format version are stored.
- Bounds: titles are trimmed, non-blank and at most 1,024 UTF-8 bytes; descriptions at most 4,096
  bytes, untrimmed; milestone titles at most 256 bytes. A milestone id is `ms1_<uuid>` (at most
  128 bytes, no whitespace).
- Metadata fields: omission keeps the pending value; `null` clears it (title → fallback,
  milestone → ungrouped). Milestone titles are required.
- `mutateHistory` kinds are closed: `bind-restore`, `settle-restore`, `create-milestone`,
  `edit-milestone`, `complete-milestone`, `reopen-milestone`, `delete-milestone`,
  `set-default-milestone`, `annotate-revision`, `view-revision`, `view-milestone`,
  `view-latest`. Edit, complete, reopen, delete and annotate take `expectedVersion`; a mismatch
  refuses KST_HISTORY_STATE_CONFLICT `stale-observation`. An operation id reused with different input refuses
  KST_HISTORY_STATE_CONFLICT `invocation-conflict`.
- A milestone has an id, title, optional description, `open | completed`, explicit membership and
  an optional exact return target; a completed milestone always has one. Completion targets a
  durable accepted revision (default: latest member). Authoring against a completed milestone, or
  making it the default, refuses. Completing or deleting the default milestone clears the default.
  Deletion ungroups members and retains revisions. Viewing or restoring a milestone needs its
  return target; a never-completed milestone refuses KST_HISTORY_STATE_CONFLICT `empty-milestone` (reopening keeps
  the target).
- New changes take an explicit milestone, explicit `null`, or the project's default milestone,
  captured when the attempt is bound, or, for a source-target save, in the save's turn (the commit
  takes it). Native saves use the default and generated titles.
- Initial annotations and restore provenance commit in the accepting transaction; standalone
  annotation and milestone operations commit durably with idempotent receipts.
- A source-target save's, `reprint`'s or program promotion's commit carries its invocation key
  (`invocation`), stored in the annotation row (`invocation_id` UNIQUE, `invocation_json`) outside
  accepted identity: annotation edits keep it, the evidence snapshot carries it, a restore does not
  copy it. A second commit of the same id fails inside its transaction (`held`, KST_HISTORY_INTEGRITY_FAILED) and
  installs nothing.
- The accepting transaction also writes `accepted_at` (epoch milliseconds, read inside it) and
  `origin` into the annotation row, outside accepted identity like `invocation_json`: annotation
  edits keep them, the evidence snapshot carries them, and `RevisionAnnotationV1` reports them as
  `acceptedAt` and `origin`. An indeterminate acceptance that recovery finds committed reads
  `accepted_at` in the read that finds its rows (`queryIndeterminateOutcome`). A snapshot import
  refuses `opening` at any sequence but 0, a sequence-0 row without it, and an `acceptedAt` that is
  not a non-negative safe integer.

### Revision origin

- `origin` (`RevisionOriginV1`) says what made a revision. The committing caller names it, as the
  required `origin` argument of `ProjectAuthoring.commit`
  ([Preparation & admission](preparation-and-admission.md#coordinator)); it labels the row and
  picks the generated title, and grants nothing. The set is closed:
  - `opening`: history records it for the opening whatever the caller named; a successor naming it
    fails inside the accepting transaction (`held`, KST_HISTORY_INTEGRITY_FAILED).
  - `agent`: an MCP invocation, and a source-target save under any other attachment.
  - `studio`: a person's direct command: a source-target save under Helm's projection attachment
    (projection writes and Structure gestures) and a `program-direct` invocation (`karst reprint`,
    a program promotion).
  - `folder`: a save through the native workspace binding and a held start's repair save.
  - `restore`, `undo`, `redo`: a restore; `undo` or `redo` only through Helm's browser route
    (`helmHistory`), when its operation id starts `undo:` or `redo:` (`helmRestoreOriginV1`). The
    agent's and the CLI's restores are `restore` whatever their id.
  - `dependency`: a dependency change; `library`: a library swap.
  - `karst`: a start's or `karst upgrade`'s successor that changed Karst's derivation context only,
    and a karstbox in-place replay load's restore of the opening (`resetToOpening`).
- A start's or `karst upgrade`'s successor (`upgradeOriginV1`) is `folder` when the admission
  configuration changed (a `karst.config.json` edit, or new release defaults) or its delta names a
  source or asset path other than a dependency file (a folder edit made while stopped); else
  `karst` when the derivation context changed, else `library` (library link drift). `karst upgrade`
  (`releaseUpgradeOriginV1`) counts the dependency files it wrote as a context change, and a
  library-only upgrade carries the library change, so its title names the libraries.
- A `karst` successor's generated title is `Karst updated` (title input `startup`); one whose delta
  names an asset or a path other than a dependency file refuses as malformed input (`refused`,
  KST_AUTHORING_COORDINATION_FAILED). A `karst` restore (with restore provenance) is titled `Reset
  for a replay` (title input `replay-reset`), whatever its target's title. The title format version
  stays 1: no earlier input's title changed.

### Revision handles and refs

- A revision's number is its accepted entry's `sequence`, unique in the project and never reused (a
  restore appends a new entry). History reports it, read from `accepted_entries` at read time, as
  `RevisionAnnotationV1.sequence`, restore provenance's `targetSequence`, a milestone's
  `returnTargetSequence` (null without a return target) and the browser status's `latestSequence`,
  `active.sequence` and `served.sequence` (`BrowserHistoryStatusV1`, from the heads' `seq`); the
  viewing selection's target carries none. The stored forms (`StoredRevisionAnnotationV1` in
  `annotation_json`, milestone rows, operation receipts) hold selectors only; a receipt's replay
  reports the sequences as a first call does.
- `shortLength` is the fewest hex characters, at least 7, that tell every revision id of the
  project apart; `shortRevisionId(id, length)` (`accepted-revision-vocabulary.ts` in `@karst/atlas`,
  with the revision origins, so serving and Helm read it without loading `@karst/authoring`) drops
  the `apr2_b3:` prefix and keeps that many. The SQLite store holds it in memory only (`revisionShortLength`): one
  ordered scan of the revision id index at open; each acceptance compares its id with its two index
  neighbours inside its transaction and takes the larger length once the COMMIT returns; an
  indeterminate acceptance that recovery finds committed scans again. It never shrinks. The history
  status carries it, and so does `delivery-started` ([Project: Activity output](project.md#activity-output)).
- A ref names one revision: `#N` by its sequence, or 4 to 32 lowercase hex characters that start its
  revision id (`REVISION_REF_PATTERN`, `^(#[0-9]+|[0-9a-f]{4,32})$`). `resolveRevisionRef` reads in
  one transaction: `#N` by sequence, a prefix as the index range `[apr2_b3:<prefix>,
  apr2_b3:<prefix>g)`. No match refuses KST_HISTORY_STATE_CONFLICT `missing-revision` naming the ref;
  several refuse KST_HISTORY_REF_AMBIGUOUS, params `{ref, matches}`: at most 10 matches, oldest first,
  each `{sequence, short, title}`. A ref never resolves to a guess.
- The history service resolves a request's ref once, before the request runs, and runs the request
  on the resolved full selector; a replay under the same operation id resolves its ref again. The
  browser route takes full selectors only: a `{ref}` there refuses KST_HISTORY_REQUEST_INVALID
  `request-shape` (`narrowBrowserHistoryRequestV1`).

### Restore and historical mode

- Restore as latest prepares a retained revision's complete source and assets as a new successor
  under current admission. It binds its target from a revision, a milestone's return target or the
  current historical view, settles `unchanged` when manifests already match, may return
  `confirmation-required` (misfits or rename questions,
  [Data](data.md#shape-transitions-and-cleanup)), and records immutable restore provenance. It
  composes the inverse renames of every record it crosses. An assessment that answers
  `cold-required` (no warm basis for latest, as after a restart or a library swap) recovers latest
  cold once and assesses again, as an agent edit does. The next change starts from the facts
  the restore was prepared with, without recovering the new head, unless the preparer's retention
  guards refuse them
  ([Preparation & admission](preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot)).
  It refuses KST_HISTORY_STATE_CONFLICT with these reasons, each covering the cases listed among others:
  - `dirty-draft`: any conversation's working draft is dirty;
  - `dirty-workspace`: unaccepted saves would be overwritten;
  - `stale-observation`: latest or the displayed view changed since binding, a restore's
    `expectedLatest` is no longer latest, a supplied confirmation is no longer needed, or
    dependency changes are not running yet;
  - `missing-revision`;
  - `target-mismatch`: the target is not in history, a crossed record is unreadable, cold
    recovery did not complete, admission did not end ready or would change the bytes, a confirmation has no durable operation, or the commit
    ended neither accepted nor `held-after-commit`.

  A restore whose shape assessment cannot read the database right now refuses the system fault
  KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE `database-unavailable`; retry once it settles.
- A restore request may name `expectedLatest`, the latest accepted revision selector the caller
  planned against. A first invocation whose latest has moved refuses KST_HISTORY_STATE_CONFLICT `stale-observation`
  before binding, so nothing is bound or restored; a replay of a bound restore is not checked
  again. The grammar leaves it optional (the agent's `restore_revision` schema omits it), and the
  Helm browser route requires it (`BrowserHistoryRequestV1`). Without it an Undo planned against
  one latest would revert an agent's save that landed before the restore ran; with it the restore
  refuses and the agent's revision stays latest. Undo and Redo send the latest their click planned against and keep it on every hop (an
  `unchanged` hop saves nothing, so a moved latest is another writer's revision), and on a
  confirmation resend. The browser history status carries `agentEditing`, true while a service
  conversation's turn or run holds the agent writer, which Helm uses to disable editing
  ([Authoring surface](authoring-surface.md#application-writes)).
  It also carries `untouchedStarter`: the project's recorded starter (its `.karst/starter.json`, or without that file
  the `starter` of its `.karst/opening.json`, which karstbox writes in place of a record) while every
  revision since the opening keeps the opening's source and asset manifests
  (`openingContentKept`), in either source mode. Library swaps and startup upgrade or
  configuration successors keep them, as does a restore while the field is set (every target
  then has the opening's content); an agent write, a Helm edit or a dependency change (`karst
  upgrade` included, which records the new `package.json` and lockfile) changes them, and the field
  is null from then on, even when a later revision returns to the opening's content. It is also null with an invalid record, or without one and without a usable opening. History checks
  each revision once per recovery, from the opening forward, stopping at the first that changed the
  content; a status read with no new revision reads nothing. The record is read once per run
  (`untouchedStarterReader`). A folder-sourced opening is the folder's first capture, so folder
  edits made before the first start still read as the starter.
- Restore records the target's dependency files and installs them through the dependency
  transaction when they differ from latest's ([Project](project.md#packages)); without that
  transaction it keeps the current dependency files. It restores no application data, runtime
  state or settings.
- The viewing selection is `latest` or `historical` with an exact durable selector and a
  monotonic generation. Selecting never creates a revision or changes the accepted head.
- While historical mode is selected, pending or failed, every source mutation except restore
  refuses (KST_HISTORY_STATE_CONFLICT `historical-mode`); annotation and milestone management stay available.
  Restore returns the selection to latest before its delivery.
- Historical serving runs the selected revision's retained artifacts against current data, starts
  with a full document load, and refuses with KST_HISTORY_TARGET_NOT_ACTIVATABLE when the artifacts cannot run. A retained
  publication runs only against the base client library and installed dependency graph it was
  compiled for, so a dependency change or Karst upgrade makes earlier revisions unviewable
  (`runtime-incompatible`), and a project held on a refused change of database kind views none, so
  a view opens no database of the new kind. An offline-mode revision has no delivery intent and is never viewable
  (`artifacts-unavailable`). [Client delivery](client-delivery.md#historical-mode-serving) owns
  serving qualification, the hold reasons and restart recovery of the selection.

## Limits

- Corruption that still decodes (a raw row, or a well-formed zstd frame of other bytes) is not
  detected on read unless the reader hashes the bytes; unread corruption is never reported.
- History grows without reclaim. Compression shrinks each large row, but a one-line edit of a
  large artifact still stores the whole compressed artifact again.
- One project-wide viewing selection; no per-tab versions.
- No branches, cherry-picking, nested milestones or automatic milestone inference.
- Node runtime `>=24.15.0 <25 || 26.x` (built-in `node:sqlite`).

## Decisions

- Roster and correspondence parts are the leaves of a binary trie over hashed keys, because its
  shape depends only on its keys, so an unchanged subtree keeps its node object and a one-file
  commit touches about two nodes per level; rejected: the flat sorted entry list each successor
  encoded and walked whole, and a wider fan-out, which adds held siblings per level.
- Commit checks a record its own issuer encoded from the issuer's lists: the issuer built those
  bytes from the lists. Rejected: decoding every record at commit.
- The browser store runs exclusive locking, WAL and `synchronous=NORMAL`, as native history and the browser app
  database do, because a rollback journal costs each commit twice its page writes and at least three flushes, needs its own crash
  recovery and makes the file unreadable natively; it loses the commits since the last checkpoint on an OS crash or
  power loss. Rejected: WAL with `synchronous=FULL`, a flush per commit for a guarantee native history does not give.
- Reads and restart trust stored accepted history: recovery reads only the current row and loads
  decode under stored ids, because the only writer verified the bytes at commit and re-verifying
  cost every boot and first load; eager closure re-hashing and re-decoding at restart or load was
  rejected. Only the evidence verifier, which reads externally supplied history, checks the full
  closure.
- A trusting load's closure read stops at the roster and correspondence objects, and a commit
  reads the head's part trees only where its own differ and history lacks them, because walking
  every tree node made that commit read 19% more objects and cost 27% more CPU than the whole
  index objects the trees replaced. Rejected: an index from durable id to history object address,
  a schema change the commit would query per held subtree.
- Node opens use `synchronous=NORMAL`, losing reported revisions on an OS crash or power loss but
  not on a process crash, because under FULL 5 of 429 acceptance COMMITs in one quiet run waited
  28-52 ms on fsync. Rejected: FULL.
- A folder's source acknowledgement syncs history before it names a new head, because one that
  outlived its head held the folder with KST_HISTORY_INTEGRITY_FAILED `history-gap` and no repair. Rejected: re-basing
  such an acknowledgement on reopen, a non-monotonic acknowledgement write.
- Physical recovery is SQLite's: one project-scoped database in WAL mode,
  where the `COMMIT` is the only acceptance point and canonical bytes are stored in indexed tables,
  because measured against custom pack files and LMDB it was fastest for small durable edits and
  cold opening and needs no extra binding. Rejected: a Karst pack, index and commit-frame format
  with its own recovery, and a parallel history store.
- The Node writer compresses each row of 4 KB or more with zstd level 3, because whole-file
  storage made a 64-page ESM page edit grow history about 1 MB; compression costs a median 2.1 ms
  per ESM commit (p90 3.5 ms). The browser store and the starter seed history keep every row raw,
  because the browser, which opens the seed, has no zstd compressor. Rejected: content-defined chunks and deltas against the predecessor (several times
  the code for at most about 57 KB more per edit; a delta adds a read chain), and retention pruning.
- The acceptance commits those rows raw and rewrites them after delivery, because compressing
  inside the transaction was 3.7-4.0 ms of a CRUD save's critical path; each fresh row is written
  to the WAL twice. Rejected: frames made on the pool while the delivery runs, which puts the
  pool's finish before the COMMIT and needs frames from every producer of a row.
- A project source target answers a save at `serving`, not at `completeDelivery`, because the tail
  (about 31 ms on the catalog-heavy page) changes nothing the author sees; every later commit
  orders behind it at the gate instead. Answering after `delivered` was rejected.
- A commit reads the normalized publication from its root and its retained tree is linked through
  history's own nodes, because the head's maps hold exactly the predecessor and a node id binds its
  subtree, so only the nodes the head lacks need reading. Rejected: validating the whole supplied
  tree, a delta from the preparer (relative to its last tree update, not to the head), the
  preparer's layered tree as the view, and an eager copy.
- One head: `commit` runs the COMMIT before it installs anything, on Node and in the browser, so no
  reader, host or browser observes a revision before it is durable and a failed COMMIT has nothing
  to undo, because the overlap it replaced measured within run-to-run spread on the interpreter
  (+7 to +21 ms on ESM; the browser's OPFS COMMIT 6-8 ms) and cost a second head, deferred
  commits, an acceptance Worker and rollback of installed and served revisions. The one overlap
  kept is the host gate: a live host may admit and prepare a save's successor before the COMMIT,
  and commits its shape, writes rows, publishes and replies only after `durable`, which overlaps
  the write with host preparation and changes no recovery rule (history-commit-off-serving-path
  decisions 1 and 2). Rejected: acceptance before durability (D1), the browser's
  served-before-durable grace, and a small record committed before serving.
- WAL checkpoints run after `serving`, not inside a COMMIT, because with SQLite's automatic
  checkpoint at 1,000 pages on the one service connection 30 of 147 write commits in two
  live-edit runs ran one (9-85 ms against a 4-5 ms median), 6 of 21 acceptance COMMITs among them.
  The automatic checkpoint stays, at 10,000 pages, only as the bound for a history that never
  delivers. The checkpoint waits 250 ms after the acknowledgement because it runs on the thread
  that answers the browsers' revision fetches, which follow `serving` within 100-250 ms; a CRUD
  write's checkpoint took about 12 ms in that window. Rejected: automatic checkpoints alone, a
  second connection on a Worker, an idle timer with no bound before the next acceptance (WAL
  frames are durable; close copies them), and deferring the acknowledgement as well (under 1 ms).
- An `artifact` object's id hashes its piece id and header, not its envelope, because its bytes
  are already hashed into the piece id and stored once under it; the envelope hash re-hashed about
  1.05 MB per warm streamed CRUD save (object-id hashing 2.95 → 1.28 ms). Rejected: the envelope hash, and naming the object by its piece
  id, which leaves its roots out of its id and needs a second root prefix.
- A durable row that any trusted read found under its codec and length counts as verified without
  a decode, until a decoding read refuses it, so the first commit after a restart reuses the rows
  the head load read; rejected: decoding every durable row at the load, which adds start work.
- `shortLength` is kept in memory, scanned from the revision id index at open and raised per
  acceptance from the new id's two index neighbours, because the index already orders every id and
  a stored copy is a second fact a failed or indeterminate commit could leave stale. Rejected: a
  persisted length, which also changes the store format.
- A ref resolves in its own read transaction before the request runs, not inside the request's,
  because accepted entries are never removed or renumbered, so the selector it names still exists
  when the request reads it. Rejected: resolving inside each operation's transaction, which every
  history handler would then take refs for.
- A reported annotation's `sequence`, `acceptedAt` and `origin` and its restore provenance's
  `targetSequence` joined the authoring results v2 and v3 schemas and `reprint`'s result in place, under their existing revision
  numbers, because those numbers name the whole source-authoring wire and no stored data or external
  consumer reads the old annotation shape. Rejected: a new authoring results revision.
- A revision's origin is named by the committing caller, not inferred by history, because only the
  caller knows who acted: one source-target save path serves both Helm and the agent, and a start's
  delta alone does not say whether Karst or a stopped folder edit changed it. Rejected: deriving it
  from the request kind and delta.
- A start or upgrade successor whose delta names only dependency files is `karst`, not `folder`,
  because `karst upgrade` writes those files as part of the release change. Rejected: `folder` for
  any changed path, which labelled every release upgrade a folder edit.
