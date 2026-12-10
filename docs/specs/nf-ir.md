# NF / IR

## Scope

NF (normal form) is the one canonical internal representation of admitted TypeScript/TSX source:
a tree of content-addressed nodes from which identity, analysis, printing, linking and
interpretation all read. NF / IR owns:

- the node model, the kind schema and the structural validator;
- normalization (TypeScript/TSX source to NF) and canonical printing, and the round-trip law
  `parse(print(g)) ≅ g`;
- the source-bound comment table that rides beside NF;
- content ids, the module wire codec and the module-set congruence check for NF that did not come
  from this process's own normalizer;
- normalized-project identity: the module and styled project ids and the persistent normalized
  project tree (`npr2_b3:`, `dm2_b3:`);
- the stylesheet normal form value;
- declaration identity (`path#name`), import targets and the derived import manifest;
- derived lift names (`__m_`, `__h_`) and the fuel step table;
- the NF record: partition manifest, linking, initialization order, record and unit
  identity, admitted record views and the qualification refusal vocabulary (KST_EXECUTION_PROFILE_UNSUPPORTED, KST_ADMISSION_ARTIFACT_MISMATCH,
  KST_EXECUTION_UNIT_UNDECODABLE). [Execution](execution.md) links here for these and keeps instantiation, invocation
  and disposal;
- authored-site identity: the authored-site roster, site addresses and their handle spelling;
- correspondence: declaration correspondence rows, the authored-site matcher, lineage witnesses,
  and the correspondence index codec;
- the retained streaming-ladder values: prop values, reference markers and the collection-schema
  statement.

What source may be written, and what is refused, is [Authored dialect](dialect.md): NF / IR covers
how admitted source is represented, not what is admitted. The native data leaves are listed in
[Data](data.md#declarations). Preparation, the gate basis, the derivation context,
incremental and interpreter preparation belong to
[Preparation & admission](preparation-and-admission.md); the successor message that delivers units
and unit deltas to hosts is [Client delivery](client-delivery.md#interpreted-successor-message).
[Accepted history](accepted-history.md) stores and retains rosters, correspondence parts, witnesses
and consumption records, and owns the accepted-revision identities that name normalized ids.
[Execution](execution.md) owns executor and profile selection, interpreter instantiation,
invocation, disposal and publication, the meter, allocation axis and budgets, interpreter semantics, programs and attachment
composition. [Client delivery](client-delivery.md) owns the compile lane, emitted site tokens,
runtime key plans, application plans and UI placement. NF operations and the address handle as a
tool argument belong to [Authoring surface](authoring-surface.md). Catalog instance and assembly
records are NF kinds here; their meaning is [Catalog](catalog.md)'s. Stylesheet preparation is
[Styling](styling.md)'s.

Packages:

- `packages/nf-core/src/`: `node.ts` (`NormNode`, `validateNode`, `IrError`), `schema/kind-schema.ts`
  (the kind schema), `schema/` (builders, walkers, type walker, atom grammar, rules,
  `roster-vocabulary.ts`), `generated/` (output of `scripts/gen-nf-schema.mts`), `kinds.ts`,
  `payload.ts` and `content-address.ts` (content ids), `codec.ts` (wire), `fuel.ts`,
  `import-target.ts`, `import-routing.ts`, `decl-index.ts`,
  `instance-record.ts`, `assembly-record.ts`, `ladder.ts`, `nf.ts` (record and view types),
  `nf-unit.ts` (unit and record codecs), `execution-selection.ts`.
- `packages/nf-transform/src/`: `normalize.ts`, `normalize-source.ts`, `project.ts`
  (`normalizeProjectModules`), `nf-model.ts` (`NormFile`, spans, restore), `issued-file-state.ts`
  (issued scopes and sidecars), `top-level-declarations.ts`, `inline-server-function-sites.ts`,
  `styled-project.ts` and `styled-project-hash.ts`, `print.ts`,
  `print-project.ts`, `print-comments.ts`, `source-comments.ts`, `hash.ts`, `lift-name.ts` and
  `lift-identity.ts`, `jsx-text.ts`, `instance-markers.ts`, `wire-admission.ts`,
  `final-normalized-project-codecs.ts`, `stylesheet.ts`, `project-correspondence.ts`,
  `client-entry.ts`, `native-facts.ts`, `native-data-classification.ts` and `server-values.ts`.
- `packages/nf-interpreter/src/record/`: `link-support.ts`, `unit-preparation.ts`,
  `nf-record.ts`, `cold-preparation.ts`, `record-view.ts`, `admission.ts`,
  `qualification.ts`.
- `packages/atlas/src/`: `authored-site-roster.ts`, `authored-nf-vocabulary.gen.ts`,
  `authored-site-correspondence.ts`, `authored-site-lineage.ts`,
  `accepted-project-correspondence.ts`, `project-correspondence.ts`, `nf-record-id.ts`.
- `packages/authoring/src/authored-site-occurrences.ts` (roster derivation) and the declaration
  correspondence in `project-revision-preparer.ts`.

## Contract

### Node model

A node is `{ kind, atoms, children, id }` plus the optional literal flags `exported` and
`defaultExport`. Atoms are strings; children are nodes; `id` is the node's content id. `NormNode`
is the discriminated union of `NormNodeOf<K>` (`generated/kinds.gen.ts`).

The kind schema `KIND_SCHEMA` (`packages/nf-core/src/schema/kind-schema.ts`) is the authority for
every kind: its class (`expr`, `stmt`, `neither`, `type`), named atom fields and named
child fields in stored order, cardinality, allowed kinds, type-edge and metadata marks, roles and
consistency rules. The kind table, per-kind semantics and arity live there and are not restated
here. `scripts/gen-nf-schema.mts` generates from it the kind list, `KIND_CLASS`, per-kind accessors
(including count and index accessors for lists), `with<Member>` atom writers, builders, local-shape
checks, visitor keys, the child-role function and the authored-site
roster's kind and role tags (`atlas/src/authored-nf-vocabulary.gen.ts`); `--check` fails on stale
output. `EXPR_KINDS`, `STMT_KINDS` and `TYPE_KINDS` derive from the class.

- An absent fixed field stores `Missing`; arity is never ambiguous. A kind has at most one
  unwrapped list, and it is the last field; other lists are wrapped (for example `AttrList`,
  `TypeArgs`, `VarDeclList`, `InterfaceHeritageList`).
- No atom value selects a layout. A marker atom may modify a construct (`ClassMethod`'s
  `method`, `get` or `set` role); a different construct is its own kind (for example
  `CollectionDecl`, `InlineServerFunction`, `MethodProp`, `Case` and `Default`, `NonNull`,
  `NamespaceImportDecl`, `ComponentPropsParam`).
- Outside the generated schema code, the registered whole-node walkers and code reading non-NF
  trees (DOM, Solid props, TypeScript and Babel ASTs, Merkle and route trees), NF `children` and
  `atoms` are read only through the generated accessors and the walker API (`forEachChild`,
  `forEachRuntimeChild`, `childAt`, `atomAt`), and atoms are written through the generated
  `with<Member>` writers. `scripts/lint-nf-positional-access.mjs` fails on any property, element
  or destructuring access to `children` or `atoms` there, and on `childAt` or `atomAt` with a
  constant index.
- A type-edge field holds a type node (a `type` class kind or `TypeAnn`); runtime walks skip it.
- A metadata field (`Instance`, `InstanceMember`) is identity-bearing and skipped by runtime, type
  and fact walks. `Assembly` is a module's last statement.
- `exported` is legal on an exportable direct child of the root `Module`; `defaultExport` on one
  direct `FuncDecl` or `ComponentDecl`. Both may sit on one declaration.
- A `ComponentDecl`'s `declaratorType` (`const Name: T = (props) => …`) resolves in the scope
  around the declaration: neither the component's type parameters nor its parameters bind over it
  (`declaredTypeParamNamesForChild`, `lexical-scope.ts`).
- A `ClassDecl` binds its name in the module, unhoisted like a `let` (lexical binding kind
  `class`), as a value and a type. Its member keys bind nothing; each method's and the
  constructor's `FunctionExpr` opens a function scope, and the heritage and field initializers
  resolve in the module scope (`lexical-scope.ts`).
- An `EnumDecl` is a direct `Module` statement. It binds its name in the module, unhoisted like a
  `let` (lexical binding kind `enum`), as a value and a type. It opens a scope in which each
  identifier member key binds (`enum-member`), so a member initializer resolves an earlier member
  by its bare name. The `enumMembers` rule requires unique keys and constant initializers
  (`enumInitializerValueV1`, which folds each value): a string literal, or a numeric expression
  over number literals and earlier numeric members whose value is not `-0`. Module validation
  refuses a module binding `Infinity` or `NaN` beside an enum member of that
  value (`enumGlobalShadowV1`).
- A `TypeAliasDecl` or `InterfaceDecl` below the module binds its name in its block's type
  namespace, which no reader models: each resolves a type name among type parameters, module types
  and imports. Validation therefore refuses one whose name the module binds at its scope as a type
  (`moduleTypeScopeNamesV1`: a type alias, interface, class, enum or import local), so no reader
  takes a block type for a module one. One that reuses an enclosing type parameter's name is
  admitted, and readers take its uses for the type parameter. A use of a block type reads as an
  unbound name; `rename`
  refuses a block type, and `component.extract` and `jsx.move` refuse moving a use out from under
  the statement list declaring it, or under another one.
- A `GlobalAugmentation` (`declare global`) is a direct `Module` statement holding `InterfaceDecl`,
  `TypeAliasDecl` and `AmbientVar` (`var`, `let` or `const` name and a type) nodes. They are
  global: they bind no module name, the rule above does not apply to them, and every executor
  erases the block. It is an authored statement row; its declarations' rows declare no ref.
- A `#private` class member keeps its `#` in its `ClassField` or `ClassMethod` key (`#n`); no
  string key starts with `#`. A read or write `o.#n` is a `PrivateMember` (atom `n`, child
  `object`), never a `Member`, so no string-keyed reader takes it for a property. Validation
  requires a `PrivateMember` to name a private name of an enclosing class (`classPrivateNames`)
  and refuses one as a destructuring leaf; a private name is unique per class, except a getter and
  setter pair of one placement.
- `ClassComputedField` and `ClassComputedMethod` are non-static members keyed `[Symbol.iterator]`
  or `[Symbol.asyncIterator]` (`CLASS_COMPUTED_KEY_SYMBOLS`), legal only in a module that binds no
  `Symbol` (`moduleBindsNameV1`), so the key always names the well-known symbol.
- `ClassMethodOverload` (a `MethodSig`) and `FuncOverload` (a `CallSig`, `name` and its own
  `export` flag, a direct `Module` statement) are bodiless overload signatures. They are erased,
  bind nothing and export nothing; the implementation's declaration does.

### Module interface

| Operation | Result |
|---|---|
| `normalizeSource(source, options?)` (`nf-transform`) | One module's NF, or a `NormalizeError` with code and typed repair. |
| `normalizeProjectModules(source, options)` | `NormProject`: per file the canonical path, NF root, derived import manifest, comment table and source correlation; plus the repair journal. Refuses with the first coded error. `options.catalogRecords` (`CatalogRecordResolverV1`, required) resolves record digests. |
| `normalizeProject(input, options)` | `StyledNormProject`: the module project plus an already-normalized stylesheet, the styled project id and the class-candidate harvest. Authored class strings are never rewritten. |
| `printModule` / `printProject` | Canonical TSX for one module or the whole project, import specifiers spelled against each file's path, comments from the paired table. |
| `assignContentIds(tree, hash?)` (`nf-core`) / `assignIds` (`nf-transform`) | A frozen, issued tree whose every node carries its content id. Input ids are ignored and recomputed. |
| `validateNode(root)` | Throws `IrError` on any local-shape or contextual violation: KST_TEMPLATE_INSTANCE_MARKER_INVALID for catalog instance metadata, KST_ASSEMBLY_RECORD_INVALID for an assembly record, KST_MALFORMED_WIRE_INPUT otherwise. |
| `encode(root)` / `decode(wire)` | Wire module v10 and back; `decode` refuses any other version and validates the tree. |
| `admitWireProject(files, provenance, options?)` | `ProjectAdmission {projectId, exportsByPath}` for NF whose ids and manifests are claims; KST_MALFORMED_WIRE_INPUT (`wire`) or KST_INTERNAL_FAULT (`internal`) otherwise. |
| `deriveImportManifestV1` (`nf-core`) | A file's value-import manifest, derived from its import nodes and routed to declaring modules. |
| `prepareNfRecordCold(input)` (`nf-interpreter`) | NF record, units and admitted view for one projection, or NF diagnostics. |
| `admitNfRecordView({record, id, units})` | An opaque admitted record assembled by reference from decoded units, or KST_ADMISSION_ARTIFACT_MISMATCH when record and units do not form one view. |
| `deriveAuthenticatedAuthoredSiteRoster` (`authoring`) | The head-bound authored-site roster of a derived project. |
| `deriveDirectProjectCorrespondenceV3` (`atlas`) | The complete correspondence rows, the retained index and parts, and the ambiguity report for one accepted successor. |

### Identities

All ids are canonical BLAKE3: a 16-byte digest spelled as 32 lowercase hex characters after the
prefix. `@karst/crypto` (`canonical.ts`) owns that width and spelling (`CANONICAL_DIGEST_BYTES`,
`formatCanonicalId`, `parseCanonicalId`, `isCanonicalId`), and `hashCanonicalId` hashes and formats
in one step; each domain module owns its preimage, domain tag, prefix and branded type. Full-width digests (raw `blake3_256`, npm `sha512-` integrity,
HMAC-SHA256) never pass through the canonical formatter.

| Id | Prefix | Commits to | Excludes |
|---|---|---|---|
| Node content id | `b3:` | Kind, atoms, ordered child ids, export flags (as hash-only atoms `export`, `export-default`), under domain `nf-v6`. Payload: `payload.ts`. | Formatting, comments, parentheses, literal spelling, quote and escape choice, property shorthand, the source-bound comment table. |
| Module project id | `prj_` | `projectIdPayload` (`hash.ts`): UTF-8 `project-v1`, a zero byte, `uvarint(count)`, then per file in canonical path order `uvarint(path length)`, the path bytes and the 16-byte NF id digest. | Stylesheet, comments, source bytes, import manifests, source-use provenance. |
| Styled project id | `prj_` | Module pairs plus the stylesheet id under `styled-project-v1`. | Comments, source bytes. |
| Normalized project revision | `npr2_b3:` | Normalization revision, identity-codec revision `normalized-project-persistent/3`, leaf count and the persistent tree root (`nprr2_b3:`) over module leaves (path, NF id, derived imports, exports), stylesheet leaves and asset leaves. | Source spelling that normalizes equal, comments, executable artifacts, lineage. |
| Derived manifest | `dm2_b3:` | The normalized revision id and its root tuple. | — |
| Tree nodes | `nprl3_b3:`, `nprb2_b3:` | One leaf; one radix branch and its two authenticated children. | — |
| Stylesheet id | `b3:` | Canonical stylesheet text and resolved imports (`style-engine/src/stylesheet-identity.ts`). | Source formatting. |
| Lift names | `__m_`, `__h_` | The alpha-canonical arrow (a memo expression as a zero-parameter arrow) as the only child of a synthetic `MemoLift` or `HandlerLift` node, hashed as an NF node. Binders are spelled `0:tpl-binder:<depth>:<index>`, with depth starting after the enclosing template-binder scope, so the name depends on template nesting. `__t_` stays reserved; nothing mints it. | Binder spelling. |
| Declaration | `path#name` | Canonical module path and top-level local name. | Export status. |
| NF unit | `b3:` | Canonical JSON of one owned module's unit under `nf-unit/7`. | ESM-owned modules, artifact digests. |
| NF record (`NfRecordId`) | `b3:` | Canonical JSON of the record root under `nf-record/6`: every record member, with `bindingParts` (`{ path, partId }` by path) in place of the host-binding rows. | The part bytes (named by their ids), live capability values, meters, clocks, instance ids, activation id, module state. |
| Authored-site roster | `b3:` | Revision, head, and the root of its module parts' part tree ([Accepted history](accepted-history.md#records)), under `authored-site-roster-v8` (program rosters: `program-authored-site-roster-v9`). | Runtime keys, Solid owner paths, DOM ids. |
| Roster part | `b3:` | One module's rows in ref order, under `authored-site-roster-part-v2`. | The head. |
| Roster content id | `b3:` | The sorted `(path, partId)` pairs of a roster's parts for some module paths (an application client record's units), under `authored-site-roster-content-v1`; a path with no rows adds nothing. | The head, revision, the parts of modules outside the client record. |
| Lineage witness | `aslw1_b3:` | Both heads, source manifests, roster ids, endpoints, span fingerprints and the canonical origin map. | Protocol, request ids. |
| Site span fingerprint | `b3:` | Roster id, site ref, module path, source content hash and span, under `authored-site-span-v1`. | — |
| Correspondence part | `pcp1_b3:` | One module side's retained rows, under `project-correspondence-part-v5`. | Full evidence, declaration rows. |
| Correspondence index | `pci1_b3:` | Both heads, both roster ids and the root of its parts' part tree ([Accepted history](accepted-history.md#identities)). | `CandidateKey`, workspace refs, protocol, patch ids. |

The persistent normalized tree (`final-normalized-project-codecs.ts`) is a radix tree keyed by
BLAKE3 of each path under `normalized-project-tree-key-v2`, not by path order. Leaves,
branches, the root, the revision and the derived manifest hash under
`normalized-project-leaf-v3`, `-branch-v2`, `-root-v2`, `-revision-v2` and
`derived-project-manifest-v2`; encoded bytes are bounded at 32,000,000. A module leaf path
is `.ts`/`.tsx` and not `.d.ts`; a stylesheet leaf is a non-module `.css`; an asset leaf is a
[project asset](project.md#source-modes) with suffix and MIME type agreeing. Import rows carry the resolution kind
`project-module`, `installed-module`, `reserved-capability` or `generated-module`.

`ModuleProjectId` and `StyledProjectId` (`atlas/src/project-id.ts`) are disjoint nominal brands over
the one `prj_` spelling: neither is assignable where the other is required. `asModuleProjectId` and
`asStyledProjectId` are their only constructors (`projectIdOf` and `styledProjectIdOf` mint through
them); a value other than `prj_` plus 32 lowercase hex refuses `ProjectIdError`, KST_INTERNAL_FAULT
`invalid-module-project-id` or `invalid-styled-project-id` (system fault).

### Wire module

The wire module (`codec.ts`) is JSON `{ nfWireVersion: 10, strings, nodes, root, exports,
defaultExport? }`. Kinds and atoms are interned in first-occurrence order; the node table is
post-order and deduplicated by content id, so a repeated subtree encodes once. `exports` is the
strictly increasing list of exported direct `Module` children, exported `ImportDecl` and
`NamespaceImportDecl` nodes (named re-exports) included; `defaultExport` names at most one direct
`FuncDecl` or `ComponentDecl`. Equal trees encode to identical bytes. The comment table is not in
the wire. A recorded version other than 10 throws `NfWireVersionError` (KST_MALFORMED_WIRE_INPUT).

### Normalized project and comments

`NormFile` carries the path, the NF root, the derived import manifest and the source-bound comment
table. A file normalization issued (parsed, printed by an NF operation, spliced or restored) also
has a span table, outside every hash: the source span of every NF node that has source text, keyed
by occurrence path, the module spanning the whole source (`issuedSpansOfV1`, null for a copy or a
reconstruction). A node lowering synthesized (the `Block` of a braceless `if`/loop body, the
`BoolLit` of a valueless attribute) has none; an empty list (`ParamList`, `AttrList`) spans its
empty position. Printed spans are trimmed of white space. Three roles are predicates over the
table, by kind, parent and child index (`spanRolesV1`): authored statements and declarations;
source-use rows, a `Call`, `ChainCall`, `CollectionDecl` or non-binder `Ident`
(`sourceUseRowsV1`); and source-map rows, statements, expressions and members other than a binder,
a tagged template's literal and a string `Attr` value. A `VarDecl` under `VarDeclList` and an empty span
have no role. Comment owners are the authored, source-use and type rows; anchors are the
source-map and type rows. The stored sidecar (`NormalizationSidecarV1`, from
`normalizationSidecarOfV1`) holds the whole table as one array of numbers (`encodeSpanTable`,
`nf-model.ts`): one entry per occurrence below the module in preorder, `Missing` included, `0` for a
node without a span, else its length plus one and its start less the previous span's start. A
restored file's table is the table it was stored from. `restoreNormalizedProjectFilesV1` refuses a
table without exactly one entry per occurrence, or with a span outside the source or outside its
nearest spanned ancestor's (an instance marker spans its comment above the declaration and is
checked for range only).
`unresolvedProjectImports` lists manifest rows whose target module exists but does not export the
name; a consumer never binds such a row by name to another module. The comment table holds
each comment's token text, source placement (`leading`, `trailing`, `inline`, `jsx`, `directive`,
`scoped`) and a direct or scoped association to an NF occurrence. It is bound to the exact source
it was derived from and is never a mutation input.

`attachSourceCommentsV1` (`source-comments.ts`) derives every row's owner, placement and print
anchor from positions alone: from the parsed source in normalization, and from the printer's
recorded positions after an NF operation. Adjacent line comments, each on its own line, attach as
one group. The first rule that applies decides: a JSX attribute slot; a JSX child; a same-line
trailing comment to the nearest preceding code unit; a contiguous leading comment to the following
unit (a blank line breaks it); inline to an enclosing non-block unit; otherwise scoped to the
nearest enclosing `Block`, `FuncDecl` or `ComponentDecl`, or to the module when none encloses it.
A comment is a `directive` when it names `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`,
`@ts-check`, `@jsxImportSource`, `@jsx`, `@reference`, `eslint-disable`/`eslint-enable`,
`prettier-ignore` or `biome-ignore`, or starts with `///`. A `@ts-nocheck`, `@ts-check`, `@jsx`,
`@jsxImportSource` or `///` directive with only whitespace before it is a header directive,
printable without an owner. Equal NF subtrees at different occurrences are
distinct owners, and comments inside types attach to type nodes. An inline or JSX-child comment's
exact printed slot is the one fact an edit keeps from its own printer rather than rereading.
`/// <reference>` lines are `Module` atoms, not comments.

`StylesheetNF` (`nf-transform/src/stylesheet.ts`, version `stylesheet-nf-v1`) is the required
`style.css` as ordered import, at-rule, rule and declaration nodes, with provenance from node path
to source span. The style engine produces it ([Styling](styling.md)); normalization consumes its id
and never re-derives it.

### NF record

An NF record is one host projection's interpreted partition, linked over the admitted
normalized project. Types: `nf-core/src/nf.ts`; codecs: `nf-unit.ts`.

- **Project envelope** (`NfProjectEnvelope`): each file's path, NF root and carried import
  rows, and the export roster as `(name, modulePath)` rows; two modules may export one name.
- **Partition manifest** (`PartitionManifest`): partition id, projection (`client` | `server`),
  owned modules with their NF ids, owned cells (definition or state), the entry roster with call
  ABI `linked-call/1`, external partition dependencies, partition dependency edges and
  environment requirements. Program declaration-grain manifests add cross-host links.
- **Binding classes** (`LinkedBinding`): `internal-cell` (a read-only alias to an exporter's cell in
  the same partition), `external-export` (an exact slot naming a target partition, the declaring
  module path, the export name and the call ABI; a program `external-image` target also names its
  `releaseImageId`), `environment` (a symbolic capability or library slot). Live values are never
  stored.
- **Record view** (`NfRecordView`): linking ABI (`nf-application/2`, or
  `nf-declaration-grain/2` for declaration-grain linking), linker ABI
  `nf-linker/2`, the envelope, the manifest, per-module bodies in authored order,
  bindings, initialization steps (`allocate`, `hoist`, `alias`, `evaluate`) and entries.
- **Unit and record**: one unit per owned module (its NF as an embedded wire module, imports,
  exports, bindings, site rows and initialization dependencies) and one NF record per
  projection (profile, unit refs, entries, external targets, partition edges, host bindings, call
  grants, module evaluation order, `siteRosterId` (an application client record: the roster content
  id over its units, so equal client content at any head names one record; a program record: its
  program roster's id; otherwise null); on the server, `commit: "autocommit"` when that
  is the project default; on the client, `attachmentHooks: true` when `execution.attachmentHooks`
  is on). Both are canonical JSON; the bytes are the id
  preimage, the stored file and the delivered payload. A stored record is a root plus parts: its
  host-binding rows are grouped by the module their slot names (`<path>#<local>` or
  `environment:<path>#<local>`) into one part per module, canonical JSON
  `{ domain: "nf-record-bindings/1", modulePath, rows }` under its `b3:` content id, and the root
  names each part by id (`encodeNfRecordWithPartsV1`). A change to one module's bindings rewrites
  only that part and the root. The root is written from each kept row's text: an encode (a delta
  rebuild included) keeps its rows and a decode keeps none, so a successor that holds an encoded
  record's rows validates and encodes only its new rows. Decoding
  resolves the parts through a reader and returns the
  record with `hostBindings` expanded; a part the reader lacks throws `NfRecordPartMissingError`,
  which callers map to KST_HISTORY_INTEGRITY_FAILED `missing-closure`. A part must name its root path, hold only that
  module's rows, at least one, in order. An in-process record value (structured clone to a
  worker) decodes as an object with `hostBindings` and needs no parts. Decoding takes `verify: "stored"` for bytes
  read from storage (it also re-encodes and refuses differing bytes, `noncanonical`) or
  `verify: "issuer"` for values the issuer delivered from memory (no re-encode; `stored` also
  hashes each part against its id). `issuer` also
  decodes bytes whose id this process already verified: the commit's check of the records it is
  accepting, and a program NF record read back from its store. Both check structure, key
  populations, field types, row order, the embedded module and `moduleId`.
- **Wire site rows**: a unit carries its authored-site rows as kind, site number, container, child
  indexes, span (its start as an offset from the previous row's start, plus its length) and
  declarations or head. The encoder takes the issuer's module node and refuses a row that does not
  rebuild exactly from its wire form; the decoder rebuilds the full rows from the unit's module NF
  (`expandSiteRows`).

Qualification refusals are KST_EXECUTION_PROFILE_UNSUPPORTED with a closed reason: `missing-binding`, `duplicate-binding`,
`ownership-gap`, `ownership-overlap`, `mixed-module-ownership`, `invalid-entry`,
`dependency-cycle`, `unsupported-construct`, `unsupported-external-binding`, `unsupported-profile`,
`unsupported-projection`, `conflicting-execution-directives`,
`conflicting-profile-directives`, `program-esm-directive`,
`unsupported-execution-directive-scope`, `unsupported-server-form` and `unknown-global`. A carried import row that disagrees with
its import nodes or the export roster, or a record and units that do not assemble into one view,
is KST_ADMISSION_ARTIFACT_MISMATCH `project-envelope-mismatch` (system fault); an execution profile descriptor that
disagrees with the host's is KST_ADMISSION_ARTIFACT_MISMATCH `profile-descriptor-mismatch`. Undecodable unit or
record bytes are KST_EXECUTION_UNIT_UNDECODABLE (`malformed`, `noncanonical`, `unsupported-abi`, `id-mismatch`).

### Authored-site roster

`AuthoredSiteRoster` (`atlas/src/authored-site-roster.ts`) is revision 1, bound to one head; a
program roster is revision 2, bound to its program basis. It has one row per selected authored
occurrence:

- **Containers**: `module` (by path) or `declaration` (an `AuthoredDeclarationRef`, scope `module`
  or `component`). A row's ref is `{container, siteId}`; site ids are `s0`, `s1`, … in canonical NF
  preorder within each container.
- **Row kinds**: `declaration` (its NF kind and the sorted set of every binding ref it declares),
  `statement` (its NF kind), `block`, `element`.
- **Namespaces**: a declaration ref names a binding by scope and name, not by namespace. A
  module-scope type alias, interface or type-only import binding whose name the module also binds
  as a value (a declaration or value import) declares no ref, so the ref names the value; so does
  a component-body type alias or interface whose name the component binds as a value.
- **Common fields**: `sourceParent` (nearest selected source ancestor, possibly in an enclosing
  namespace, or null at module scope), `occurrencePath` (typed `(parentKind, role, index)` steps
  from the module root), `contentId`, `span`.
- **Element fields**: `head`, `syntacticParent` (nearest JSX ancestor in the same owner),
  `childPath` from it, and `attributes`: the literal attributes by name and value content id, sorted
  by name, and whether the element also has an expression value, a spread or a `ref`.
- **Heads**: `intrinsic` (the native tag), `component` (the root binding's declaration ref and an
  optional nonempty member path), `control-flow` (an import from `solid-js` or `@solidjs/web`, which re-exports them: `Show`, `For`,
  `Switch`, `Match`, `Loading`, `Errored`, `Repeat`, `Reveal`), `fragment`, `lexical` (root
  spelling and member path when the innermost binding has no declaration ref: a parameter, a loop
  or catch binding, or a declaration nested below the module or component body).

The declaration NF kinds and statement NF kinds that can own rows are the closed lists
`AUTHORED_DECLARATION_NORM_KINDS` and `AUTHORED_STATEMENT_NORM_KINDS`. Rows are laid out as module
parts, one per module, sorted by encoded ref; the parts are the leaves of the roster's part tree,
keyed by module path.

The roster carrier (`encodeAuthoredSiteRoster`) of a project or program roster is
`LP(rosterId) || LP(index) || framed part*`, parts in module-path order; its prefix is the index
carrier. Encoding refuses a carrier over 4 MiB, which building a program roster does not check.
`authoredSiteRosterDecodeStepsV1(bytes, known?)` decodes it, yielding after each part it decodes;
`decodeAuthoredSiteRoster(bytes, known?)` runs it to the end. A carrier part whose framed bytes
equal a part of `known` (a roster atlas built, decoded or validated) is that part; the part id only
finds the candidate. Every other part is decoded as `decodeAuthoredSiteRosterPartV1` decodes it,
and a noncanonical part refuses `roster-id-mismatch`. The decoder then checks module paths strictly
ascending, component heads across parts, the index recomputed from the head or basis and the part
tree and the roster id, so a decode against `known` gives the roster or the refusal a decode
without it gives. It returns a fresh frozen roster; reused parts share their rows with `known`.

An `AuthoredSiteAddress` is `{rosterId, ref}`. Its one-string handle is
`rosterId:modulePath[#declaration]:siteId`, where `declaration` is `localName` or
`componentName.localName` (`formatAuthoredSiteHandle`, `parseAuthoredSiteHandle`); parsing is
lossless and a non-canonical handle refuses `malformed-address`. `resolveAuthoredSiteAddress`
checks roster membership and the required row kind. A project or program roster object that atlas
derived, decoded or validated is known by identity, so a lookup on it validates nothing; any other roster
object, such as a structured clone, is validated whole first.

### Correspondence

Declaration correspondence rows (`DeclarationCorrespondence`, `atlas/src/project-correspondence.ts`)
pair a previous and next `AuthoredDeclarationRef` with identity `equal` or `break` and one
evidence value: `exact-content`, `name-contract`, `structural` or `explicit-break`.
The preparer derives the successor's declaration inventory and component-scoped declarations per
module, and reuses a module's rows while its file is the same object and every module its
native-Solid kind resolution read has the same NF.

The authored-site matcher (`deriveAuthoredSiteCorrespondence`) takes both rosters, the verified
declaration rows, the unresolved declaration candidate edges, verified lineage edges,
the sorted carried module paths and, for an NF operation batch, its kept nodes per module
(`keptNodes`, [Evidence](#evidence)). It returns one row per endpoint:
`preserve` or `break` with evidence (`lineage`, `declaration`, `structural` with rung
`equal-head` | `tie-refinement` | `literal-attributes` | `child-overlap` | `shallow-fallback`,
`carried` or `operation`), `remove`, or `add`; plus a bounded ambiguity report. Bounds
(`AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1`): 65,536 roster rows, declaration rows, candidates and
evidence edges (operation pairs and kept nodes included; more kept nodes than that are dropped
whole); 256 ambiguity groups, 1,024 endpoints and 2,048 edges.

`DirectProjectCorrespondenceV3` adds the retained `pci1_b3:` index and `pcp1_b3:` parts. A part
holds each row's kind, refs and evidence reference (the witness id of a lineage row); a
preserve or break row whose refs are equal holds its ref once, as `previous`. A paired row
or removal belongs to its previous module's part; an addition to its next module's part.
A part whose rows equal the predecessor's part for the same side and path is reused without
encoding; otherwise it is encoded and hashed. Declaration rows and full evidence are not stored.
Two transitions with equal rows have different index ids, because their heads differ.

The matcher refuses malformed input by throwing `AuthoredSiteCorrespondenceError` with reason
`invalid-heads`, `bounds-exceeded`, `invalid-declaration-correspondence` or `invalid-evidence`; the
error carries no diagnostic code. A roster or edge set over its bound is `bounds-exceeded`, not a
truncation. Other triggers include a partially paired multi-binding row, bindings that disagree on
their row pair, evidence on a named declaration row, a discontinuous evidence chain and unsorted
carried paths.

`deriveRecordAuthoredSiteCorrespondenceV1` is the record matcher for interpreted state
correspondence ([Execution](execution.md)): the same algorithm without carried modules, followed by
the content-keyed rule for unchanged statement and block rows (`lockUnchangedRows`). It also takes
the issuer's operation pairs
(`AuthoredSiteOperationPairV1`, `operationPairs`; rules under [Site matching](#site-matching) and
[Evidence](#evidence)). After the structural pass, each still-unlocked statement or block row
whose enclosing declaration chain is locked and continuous is keyed by
(module path and that chain's pairs, row kind, `contentId`, occurrence path relative to the
innermost declaration, or with only the top-level index dropped at module scope). A key held by
exactly one row on each side locks that pair `preserve` with evidence `{kind: "structural", rung:
"equal-head"}`, so it reads the same as a head match. This rule decides interpreter state carry,
and, with the accepted matcher's rule for unnamed declaration rows (Site matching), which drops the
occurrence path from the key, and the interpreter relation's declaration candidates below (equal
`contentId` and NF kind), it is where content ids key a pair outside a carried module.

- **Heads.** The record matcher names both NF records and takes `step` (`accepted` | `candidate`)
  from the issuer; a noncanonical record or unknown step refuses `invalid-heads`. It takes no
  lineage or carried evidence and trusts the issuer's rows and operation pairs without
  revalidating them. A result is a proof only by object
  identity (`readVerifiedSourceAuthoredSiteCorrespondenceV1`); a copy has no authority.
- **Declaration rows.** The interpreter state relation builds its own declaration rows
  (`interpreter-source-origins.ts`): a local declaration under the same `path#name` and NF kind is
  `equal` with `exact-content` when its content is unchanged and `name-contract` when its body was
  edited, so its sites carry (the edit preparer gives such a body `break`); an NF kind change or
  an authoring break is `explicit-break`. Breaking one binding of a destructuring row breaks every
  binding of that row; a local row whose binder set changed is remove plus add. Import bindings
  pair as in [Declaration correspondence](#declaration-correspondence) (target and imported name,
  read from the verified NF); other candidates are local pairs of equal content and kind, unlocked.

### Retained streaming-ladder values

`packages/nf-core/src/ladder.ts` keeps the values live code reads:

- `PropValue` (primitives, markers, arrays, records) and `ComponentPropValue` (adds the prop-path
  marker);
- `RefMarker` (`{ $ref }`) and `PropPathMarker` (`{ $prop, path }`), the marker shapes those value
  types admit;
- `EntityStatement` with `FieldSpec`, `FieldType` and `CollectionRelation`: the internal
  collection-schema projection.

They are not the installed Solid prop-type authority and carry no authority.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_PARSE_ERROR | Source does not parse. |
| KST_UNSUPPORTED_SOURCE_FORM | Parses, but is outside the NF slice (including a misplaced directive string). |
| KST_MALFORMED_WIRE_INPUT | Malformed NF or wire module at a re-admission boundary; also decoder structural violations. |
| KST_SOURCE_NESTING_DEPTH_EXCEEDED | Nesting exceeds `MAX_NF_DEPTH` (1,500), in normalization or printing. |
| KST_JSX_IN_SERVER_CODE | Element or fragment in server code. |
| KST_INVALID_JSX_ATTRIBUTE_OR_CHILD | JSX attribute or child grammar violation. |
| KST_UNRESOLVED_IDENTIFIER | Unresolved element reference, a free read nothing binds ([Ambient authority policies](execution.md#ambient-authority-policies)). |
| KST_UNRESOLVED_IMPORT | Import does not resolve, or is ambiguous. |
| KST_PROJECT_TOO_LARGE | Project source envelope exceeded (bytes, 250,000 AST nodes, files), or a history object a save writes (`save-source-bytes`, `style-object-bytes`). |
| KST_EXECUTION_PROFILE_UNSUPPORTED | NF qualification refusal (reasons above). |
| KST_ADMISSION_ARTIFACT_MISMATCH | NF project envelope mismatch. |
| KST_COMMENT_PLACEMENT_UNSUPPORTED | A comment cannot be printed with its exact bytes, order, attachment and directive position (`edit-comment-placement`); accepted source is unchanged. |
| KST_EXECUTION_UNIT_UNDECODABLE | NF unit, record or successor data cannot be decoded. |
| KST_INTERNAL_FAULT | Malformed NF from inside Karst (`internal` wire admission), project identity or style identity: a system fault. |
| KST_AUTHORED_SITE_MATCH_AMBIGUOUS | Authored-site ambiguity report: informational metadata on a successful result. |
| KST_JSX_TEXT_NOT_PRINTABLE | JSX text with no NF form the Solid compiler renders identically. |
| KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE | A `collection()` declaration that is not a top-level `const` binding with literal arguments. |
| KST_DUPLICATE_DECLARATION | A module value name bound twice (two value declarations, or a value import and a value declaration). |
| KST_TEMPLATE_INSTANCE_MARKER_INVALID | Catalog instance marker refused (`malformed`, `unknown-record`, `record-mismatch`), or malformed instance metadata. |
| KST_ASSEMBLY_RECORD_INVALID | Catalog assembly marker refused (`malformed`, `unknown-record`, `record-mismatch`, `duplicate`, `operand`; `fix-assembly-record`), or a misplaced `Assembly`. |

Codes, fault axes and repair ids are in `packages/authoring-surface/src/registry/diagnostics.ts`
([Diagnostics](diagnostics.md)).

## Rules

### Representation

- Formatting, parentheses, semicolons, literal spelling (`1e3`, `1000`, `1_000`), string quote and
  escape choice and object-property shorthand do not reach NF. Two spellings with equal NF have one
  content id and one canonical print.
- NF keeps a form when a fact reads it or when erasing it changes meaning. A module-scope `const`
  arrow outside a `GET(...)` definition (below) is never lowered to a `FuncDecl`, since that would change
  `this`, `arguments`, `new.target`, early-call and `new` behaviour.
- A top-level `const f = GET(fn)` server function definition ([Authored dialect](dialect.md)) is
  the server-tier `FuncDecl` `async function f() { "use server"; ... }` lowers to, plus a `get`
  atom (`get-arrow` or `get-function`, `tier.ts`); no `GET` call stays in NF. Print writes
  `const f = GET(...)` back through the module's `GET` import, over an arrow or a function
  expression named `f` as the atom says. `validateNode` refuses (KST_MALFORMED_WIRE_INPUT) such a `FuncDecl` in a
  `"use server"` module, or in a module without a value import of `GET` (named or namespace) from
  `@solidjs/web/server-functions`.
- Types are NF nodes covering the TypeScript type grammar, below a type edge; `TypeAnn` wraps the
  value/type edge and inside types type nodes nest directly. The printer parenthesizes types by
  precedence, so `(A)` and `A` share an id. Runtime walkers stop at the type edge; the type walker
  serves renaming, import derivation and lift canonicalization. No code parses type text.
- A `this` parameter is a `Param` named `this` and first in its `ParamList`, as in a signature;
  `validateNode` admits it above the type edge only bare (no default, not optional) on a
  `FunctionExpr` that is not a `"use server"` module export's initializer, or a non-server
  `FuncDecl`. It binds no name and takes no argument: argument positions, arity, parameter
  bindings and a native-facts binding's `parameterIndex` read `callParams`, the list without it;
  binding occurrence paths keep the raw child index.
- Every authored import statement, side-effect and CSS imports included, is one NF node at its
  authored position. Import order is identity-bearing and never reordered. An import
  node records its target, not its spelling: a `project` canonical path, a `package` specifier or
  an `unresolved` importer-relative join. Print derives the specifier. Import statement grouping
  is kept as authored. `ImportType` stores its target the same way, and `/// <reference path|lib>`
  directives are the `Module` `references` atoms, sorted and unique.
- A module `"use server"` directive is the `Module` `serverDirective` atom; module and per-function
  placement are different NF. `validateNode` refuses (KST_MALFORMED_WIRE_INPUT) a server-module export marker
  without the atom, and, in a server module, an exported top-level `VarDecl` without that marker or
  an exported `FuncDecl` without the server tier marker. The other
  directive prologue strings are leading `ExprStmt(StrLit)` module children and print first. Seven
  directives are meaningful: `"use client"`, `"use esm"`, `"use interpreter"`, `"use relaxed"`,
  `"use server"`, `"use strict"` (JavaScript strict mode; it selects nothing in Karst) and
  `"use strict-profile"`. Outside the prologue one of these would print as a directive, so
  it refuses: KST_SERVER_FUNCTION_INVALID for a bare `"use server"`, KST_UNSUPPORTED_SOURCE_FORM for the others (`normalize.ts`
  `assertNonPrologueDirectiveV1`). Any other bare string statement is inert and admitted. What each
  directive selects is [Execution](execution.md)'s.
- Spellings the dialect treats as one collapse before identity: `className` and `class` lower to
  one attribute name before duplicate detection and hashing, and `JsxText` holds the text
  the installed Solid compiler renders (`jsx-text.ts` `cookJsxText`), as parent content with no
  node of its own. Which spellings are admitted, what stored source keeps, and the refusals are
  [Authored dialect](dialect.md)'s.
- Attribute values are verbatim and identity-bearing, class token order and duplicates included.
  `Attr` and `SpreadAttr` keep authored order, and reordering them changes identity.
- A DOM `id` is ordinary attribute content in NF; it addresses no occurrence. Authored identity is
  the roster's.
- A component is one `ComponentDecl`: the `name` atom and the `arrow` flag, then the props
  parameter (`ComponentParams` when destructured, `ComponentPropsParam` for `props: T`, or
  `Missing`), the declared return type, one body `Block`, type parameters, the declarator's type
  (`const Name: Component<P> = …`, else `Missing`) and instance metadata. The props parameter's
  type annotation is optional; the `componentContract` rule requires it when no declarator type
  is present, and allows a declarator type only on an `arrow` component.
  The block keeps source-order statements with ordinary `Return` nodes in any branch; print emits
  it as stored and never extracts, moves or synthesizes a return. An expression-bodied arrow lowers
  to a block returning the expression. An `arrow` component prints as `const Name = (…) => {…};`,
  with `: T` after the name when it has a declarator type, keeping its TDZ and `this` behaviour;
  when default-exported it prints `export default Name;` after the module's statements.
- `Element`, `Fragment` and `PropRead` are component values. Inside a `ComponentDecl`, and inside a
  function or arrow of a top-level statement whose ambient policy is open client
  (`ambientAuthorityPolicyForTop` is `compiled-client-open`), `validateNode` admits them wherever an expression is
  admitted, returns, initializers and JSX children included; an inline server function or
  server-tier function body returns to the ordinary context, where they refuse KST_MALFORMED_WIRE_INPUT.
  `Fragment` keeps empty, one-child and many-child `<>…</>` as written and is never rewritten to an
  array literal. A `PropRead` whose root is shadowed by a printable local at its position refuses
  in validation and in print; no binder is renamed.
- Solid reactive primitives (`createSignal`, `createMemo`, the effect functions) are ordinary
  `Call` or `ChainCall` nodes; explicit type arguments are the call's `TypeArgs` field. For them
  import provenance adds analysis facts and never selects a kind. An unimported `createMemo` is an
  unresolved identifier, repaired or refused by the missing-import rule below; a local function of
  the same name is an ordinary function. Native data declarations are the exception: the
  classification pass gives them their own kinds from import provenance ([Native
  facts](#native-facts)). They are the
  five leaves in [Data](data.md#declarations); use sites are compiler records outside NF.
- An arrow or anonymous function expression whose first statement is `"use server"` is one
  `InlineServerFunction` expression: the `async` flag, parameters, return type, body `Block` and
  type parameters. It prints as an arrow whose body opens with exactly one `"use server"`. It is
  legal only in fields typed `Expr` (not JSX attribute values, element children or
  `ComponentValue` fields), and there never as a statement, a switch clause statement or an export
  (`isLegalInlineServerFunctionContext`; KST_MALFORMED_WIRE_INPUT otherwise). It binds no name and is not in
  `DeclIndex`. Its occurrence subject `{modulePath, ownerName, slot}` is rebuilt from its ancestor
  path and the owner's earlier sites (`collectInlineServerFunctionSites`): as the first argument of a Router server action or
  query the owner is that declaration and the slot `initializer-argument-0`. Elsewhere the slot is
  `directive-function` and the owner names the site within its top-level declaration `<top>`
  (its first local name, or `<kind>@<statement index>` for an unnamed statement such as an
  expression statement), never by node path: the declaration's own initializer is `<top>`
  (`const save = async () => { "use server"; … }` gives `save`); the direct initializer of a local
  `const` or `let` binding is `<top>/<binding>` (`App/save`), and a later same-named bound site in
  that owner adds its ordinal among them in source order (`App/save#1`); any other site is
  `<top>#<n>`, its ordinal among the owner's unbound sites in source order (`App#0`). An
  unrelated edit inside the owner keeps every subject; renaming the binding, inserting a
  same-named bound site before a bound one, inserting an unbound site before an unbound one, or
  (for an unnamed owner) inserting a statement above it changes it. Identical bodies under different owners share
  a content id and stay distinct subjects. `inlineServerFunctionSitesOf(module, modulePath)` gives a Module's sites
  without offsets, a pure function of the two, so a copied file or two paths sharing one Module
  each read their own subjects. Source offsets belong to the normalization-issued file
  (`authenticatedInlineServerFunctionSitesOf`, null for a copy), so texts that differ only
  outside NF, such as an `@area` comment edit, share one Module and keep their own offsets.
  Offsets never enter hashing, the wire or callable identity.
- Normalization never produces `InlineServerCallableDecl`. Server-callable analysis views re-kind
  each inline site as a top-level `InlineServerCallableDecl` named `#karst-inline:<callableId>`,
  outside the authored binding namespace, so named and inline server functions share one analysis
  (`server-operation-derive.ts`, `selected-artifact-admission.ts`).
- A catalog instance marker (`/** @template-instance i:<key> r:<digest> */`,
  `@template-instance-member`) on a direct module declaration lifts into that declaration's
  metadata child; a module's `/** @assembly a:<key> r:<digest> */` marker lifts into an `Assembly`
  statement, the module's last statement. The lift (`instance-markers.ts`) asks the
  `catalogRecords` resolver for the digest's record and builds the node's atoms from it: an absent
  record refuses `unknown-record`, a record carrying another id `record-mismatch`, and a malformed
  marker or record `malformed` (KST_TEMPLATE_INSTANCE_MARKER_INVALID for an instance marker; KST_ASSEMBLY_RECORD_INVALID `fix-assembly-record`
  for an assembly marker, which also refuses `duplicate`). The printer writes each marker on one
  line, its digest memoized by the node's content id (`catalog-record-nodes.ts`), so
  `parse(print(g)) ≅ g` holds under a resolver holding the printed records. An NF operation's
  operands lift root markers through `NfOperationsInputV1.catalogRecords`. `validateNode` raises the same two codes for a malformed instance or
  assembly node, instance metadata below a non-`Module` parent, or an `Assembly` that is not the
  last statement. Other comments stay in the comment table.
- Comments never enter atoms, children, content ids or the wire. They live in the paired comment
  table; a print or transformation that cannot keep a comment's exact text, order, association
  and effective directive placement refuses KST_COMMENT_PLACEMENT_UNSUPPORTED without changing accepted source.
  Normalization never refuses for comment placement: a comment in a position the printer cannot
  reproduce is kept with `printSupport: "unsupported"`, and KST_COMMENT_PLACEMENT_UNSUPPORTED (`unsupported-placement`,
  `attachment-mismatch`) is raised only when that module is printed: by reprint, by preparation
  under auto-reprint, or by any NF operation on it.

### Content identity and wire

- A content id is a pure function of kind, atoms, child ids and export flags. Equal subtrees have
  equal ids; any structural or atom change changes the id. `assignContentIds` freezes and marks
  every node it builds; a marked tree's checks hold for its lifetime.
- The decoder trusts carried ids and does not re-hash; it refuses any wire version but 10, forward
  child references, dangling indexes and misplaced export indexes, then runs `validateNode`.
- `@karst/nf-core` runtime dependencies are exactly `@karst/crypto` and `@karst/atlas`; tests
  assert this and the wire size budgets (single-expression patch ≤ 4 KiB, ~50-node module ≤
  32 KiB).
- A content id changes only on NF change. An inert comment edit advances accepted source identity
  and keeps NF ids only when reparsing yields the same NF; final-source validation still runs.

### Canonical print and round trip

- Print is kind-directed: each printer arm inverts one parser case, so `parse(print(g)) ≅ g` on the
  canonical subspace. Parse accepts non-canonical authored input.
- A class prints one member per line. Erased modifiers print in the order accessibility, `static`,
  `override`, `readonly`; a field keeps its `?` or `!` marker; a member key that is not an
  identifier prints as a string literal. An enum prints one member per line, as a class member key
  does, each with its initializer when it has one.
- Print is never applied to stored source implicitly. Reprint is an explicit operation or the
  `authoring.autoReprint` setting; enabled repairs land as span edits on the author's bytes, not as
  print.
- A file with no import or export prints a derived `export {};` marker, never stored in NF.

### Re-admitting NF

- NF from this process's own normalizer of the exact owned source is trusted. So is the NF of an
  exact NF operation outcome that is `trusted` (every operand the template filler issued,
  `issueTrustedNfOperandV1`, `nf-operations/trusted.ts`) or `checked` (operations of
  `CHECKED_OPERATIONS` with no operand; the text of `jsx.content.set` and the fields of
  `collection.field.add`, which the executor checks whole, count as none): its changed modules keep
  their NF with no print and re-lower. So do the modules of an exact `direct` outcome outside its
  `directPaths` on a project target, once each direct module's normalization equals the executor's
  NF. A project target checks that NF
  (`checkKeptProjectNfV1`); a program target qualifies a `trusted` outcome's
  modules as covered (`program-assembly.ts`)
  ([Preparation & admission](preparation-and-admission.md#project-operations-and-covered-fills),
  [Catalog](catalog.md#covered-fills)).
  Any other NF goes through `admitWireProject`: each file is re-hashed and compared node by node, then the whole set
  is printed, re-lowered through `normalizeProjectModules` and required to reproduce every file id
  and the project id. A carried import manifest must equal the derivation. Failure is KST_MALFORMED_WIRE_INPUT
  (`wire`: user, `refuse-wire`) or KST_INTERNAL_FAULT (`internal`: system, `report-system-fault`).
- The `wire` arm re-lowers with no normalization options and refuses any that are passed. Either
  arm's re-lower resolves the printed markers from the claimed NF's own `Instance` and `Assembly`
  nodes (`catalogRecordsOfModulesV1`), never from a store; the printed text serves only the
  fixpoint and is then discarded. The
  `internal` arm forwards the deriving caller's options (`retainedSource`), so its re-lower runs
  under the same options as the derive that produced the project.

### Declarations and imports

- Every top-level declaration, exported or private, is `path#name`. An import binds the pair
  (resolved target file, imported name); no lookup resolves a project declaration by bare name.
  Two modules may export one name, in project and program source.
- A move or rename is a new identity; nothing carries over by matching names or positions.
- A declared server function's callable id is its `path#name`; its route path derives from that
  alone ([Data](data.md#server-references-and-the-_server-wire)).
- `exported` and `defaultExport` are independent identity-bearing flags. A default-exported
  declaration keeps its local name and its `path#name`.
- The mode of an `ImportDecl` binding outside an `import type` statement is canonical
  (`settledImportModeV1`): `type` when no value position reads its local (`moduleValueReadsV1`), and
  `value` when one does and no module value declaration binds the name, whatever the authored
  spelling. A read name that a module value declaration also binds keeps its mode: the read reads
  the declaration beside a `type` binding, and a `value` binding stays one and refuses KST_DUPLICATE_DECLARATION.
  Normalization, NF operations and re-admission apply this one rule. A read `{ type X }` therefore
  settles to `value`, and an unread default
  settles to the binding `{ type default as X }` of its statement, never to an `import type`
  statement. An `import type` statement's bindings stay `type`. Normalization settles modes after
  the body is lowered; re-admission (`admitWireProject`) refuses a binding whose mode differs from
  its settled mode with KST_MALFORMED_WIRE_INPUT, and NF operations settle modes after each batch.
- The value-import manifest is derived from the value bindings of import nodes, routed through
  re-exports to the declaring module and spelled as that module's exact relative path. It is never
  carried beside NF as an independent fact.
- A missing import is repaired or refused KST_UNRESOLVED_IMPORT as [Authoring
  surface](authoring-surface.md#auto-repair-1) states; a name with several providers, or a free
  read of a global, is never repaired. A JSX tag is never repaired from a project module.

### Client entry

- `selectClientEntryV1` (`nf-transform/src/client-entry.ts`) is the one client-entry selector. It
  takes the modules and a preferred entry module (the configured `entry`,
  [Project](project.md#configuration); `app/main.tsx` for a direct caller that names none). The
  first rung that finds a candidate decides: (1) the entry module's default export; (2) its
  exported component `App`; (3) its exported component; (4) its component; (5) an exported
  component; (6) a component. A weaker rung never overrides a stronger one.
- Several candidates on the deciding rung are `ambiguous`; a deciding default export that is not
  a component is `invalid-default`; no candidate is `none`. A default export outside the entry
  module is an ordinary export.

### Native facts

- Lowering writes a native data declaration as an ordinary `VarDecl(Call)`; the classification
  pass (`native-data-classification.ts`), a step of project normalization, rewrites it to its data
  kind, so the classification is NF identity. It reads other modules' lowering-determined
  structure only, never their classification. Admitted or filled NF is checked against what the
  pass would write; a warm admission and an NF operations batch compare each changed module's
  classification surface (`dataClassificationSurfaceV1`) to select the importers they reclassify.
- Native facts are derived per module from that module's NF alone (`nativeModuleFactsV1`) and
  cached by module node. Cross-module targets are keyed by declaration identity and resolved on
  read over current NF (`nativeFactsViewV1`); a module's resolved rows are reused while every
  module they read holds the same node, so an edit to one module resolves only its readers. Each
  resolved call and value-use row also keeps the other modules its own resolution read
  (`nativeFactReadsV1`): a call's callee, source and query key, a use's binding, through imports,
  re-exports and `const` hops. Positions are read through an occurrence handle (`nfOccurrenceV1`:
  the file, the node, its path and `.span`) or, for a location that falls back to an enclosing
  node, `nativeNearestSpanOfV1` (the node's span or its nearest spanned ancestor's), never used as
  keys. Both, and an NF splice's unit positions, read the issued file's span table
  (`issuedSpansOfV1`), which a restored file holds whole.

### Normalization bounds

- Recursion is bounded by `MAX_NF_DEPTH`; a host stack overflow in the TypeScript parser is
  re-coded KST_SOURCE_NESTING_DEPTH_EXCEEDED. Project source over the AST-node or byte envelope refuses KST_PROJECT_TOO_LARGE.

### Fuel step table

- `FUEL_COST` (`nf-core/src/fuel.ts`) gives a fixed cost per kind, charged on evaluation entry, plus
  the surcharges in `FUEL_SURCHARGE` (per element, per template span, per loop back-edge, per
  iterator step, capability call 25). Costs are a pure function of NF. `Await` costs 0:
  its operand charges itself and suspension spends nothing. `Yield` costs 1 (the hand-off; its
  operand charges itself), and a `yield*` charges one iterator step per delegated inner step. `This` and `Super` cost 1, `ClassDecl`
  2, and `ClassField`, `ClassMethod`, `ClassConstructor`, `ClassComputedField` and
  `ClassComputedMethod` 1 each; `PrivateMember` 1, as `Member`; `EnumDecl` 2 and each
  `EnumMember` 1
  ([when each charges](execution.md#profiles-and-crossings)). `RegexLit` costs 5, as `New`, and its
  host `RegExp` construction adds the capability-call surcharge. `DynamicImport` costs 5, as `Call`.
  Each destructuring-assignment kind costs what its binding counterpart does (`AssignArrayPattern`
  as `ArrayPattern`, with the per-slot surcharge). Kinds the interpreter refuses or never evaluates
  (`TaggedTemplate`, `Fragment`, `SpreadAttr`, overload signatures, imports, type and record kinds)
  cost 0.
- The meter, exhaustion behaviour, the allocation axis (`ALLOC_COST`) and the budgets
  (`FUEL_BUDGET`, `ALLOC_BUDGET`), though they also live in `fuel.ts`, are
  [Execution](execution.md)'s.

### Linking

- Admission owns the partition manifest; the linker verifies it and never shrinks or grows it to
  what entries reach. Every owned definition and cell has one owner.
- The linker resolves bindings, not call lists: an imported function remains one value that may be
  assigned, captured, passed or returned.
- Modules stay separate environments. An internal import is a read-only alias to the exporter's
  cell, so a later write to an exported `let` is observed.
- Carried import rows are checked against the file's import nodes and the export roster
  (KST_ADMISSION_ARTIFACT_MISMATCH). A side-effect import of a module the partition does not own refuses `ownership-gap`.
- Module evaluation order is a depth-first post-order over initialization dependencies, roots in
  canonical byte order of paths (`nfInitializationOrder`). A cycle among owned modules or
  partitions refuses `dependency-cycle`.
- An unsupported reachable construct refuses the whole partition; no partial record is returned
  and no failure selects another executor.
- An external slot commits target partition, module path, export and call ABI; no artifact digest
  except a program `external-image` target's `releaseImageId`. An ESM-only edit keeps the NF record
  id.
- A default import of an ESM module crosses as a named import does. A client slot names the
  declaration flagged `defaultExport` (`import A from "./a"` binds `a#A`), whether `export default
  function A` or `const A` with `export default A` (`clientModuleCandidatesOf`, `application-interpreter.ts`). A server row keeps the
  export name `default`, and admission and effects analysis read the declaration it names
  (`serverExternalBinding`, `nf-partition.ts`; `publish.ts`).
- The issuer prepares, encodes and hashes each unit and the record once. A host assembles the
  admitted view by reference from the record and units it received, without relinking,
  re-encoding or re-hashing, and qualifies the record against its actual bindings and grants before
  execution (`qualifyNfRecordForHost`): it keeps unit facts by unit id and re-qualifies a unit only
  when its id or a binding, grant or external-target row it reads changed. It encodes and reads back
  only the execution-profile rows (module profiles, host bindings, call grants) that differ from its
  previous execution's (`encodeSharedNfExecutionProfileV1`); bytes and ids equal a cold encoding,
  which `KARST_REUSE_ASSERT` checks. Cycles, entries, initialization coverage and the profile are the
  issuer's checks of the same record id. Bytes read from storage are verified against their id once.
- Within one process an id binds to the exact byte array that was hashed
  (`nfUnitIdBoundTo`, `nfRecordIdBoundTo`, `contentIdBoundTo`), so a later
  boundary, such as the accepted-history commit, takes the id without hashing again. Copied,
  decoded, received or stored bytes are hashed.
- Analysis keeps direct facts on the definition that owns them; the linker has no authorization
  semantics.

### Roster

- The roster is derived from admitted NF and its authenticated source correlation, for the
  selected occurrences only: declarations, statements, blocks, JSX elements and fragments. Every
  NF child slot is traversed, but expressions, arguments and literals get no row. Synthetic
  wrappers and `Missing` get no row.
- A process derives a fact carrier's roster at one head once (`factAuthoredSiteRosterV1`): the
  gate's successor roster is the one the project service later serves for that accepted head.
  When a successor keeps every module path of its predecessor (a streamed entry's tip, any other
  entry's accepted revision) and edits no stylesheet or asset, that roster is built from the
  predecessor's by changed module (`factAuthoredSiteRosterSuccessorV1`): each module whose source,
  NF or import manifest changed derives its rows again, and so does each module whose routed
  manifest can name one: an importer, and on through each importer that re-exports (a row reads its
  module's NF and the exports of the declaring modules its routed manifest names, at any re-export
  depth). Every other module keeps its part. A refusal, an added or a removed module derives the
  whole roster.
- A declaration that is also a statement has one declaration row. A multi-binding declaration
  lists every binding; each named lookup of a binding resolves to that one row.
- A class declaration has one declaration row, in the module container as a function's is. Its
  members have none: each member body's block and statements are rows whose source parent chain
  reaches the class row. An enum declaration has one declaration row too; its members have none.
- Module-root rows are allocated outside every component namespace; rows
  inside a component are allocated in that component's namespace in preorder. Equal subtrees are
  distinct rows.
- A site id addresses one occurrence in one roster. It is not a content id and claims nothing
  about the next snapshot; continuity between snapshots exists only as a correspondence row.
- Parents and paths agree with authenticated NF; containment is acyclic. The JSX projection uses
  only element rows and their syntactic parents.
- The roster has no runtime key or Solid owner path.
- A component member path is part of the head; changing it cannot preserve the element. A local or
  project component spelled like a Solid control is a component head. A lexical binding shadows
  every import, declaration and control of its name; a lexical head names no row, so two lexical
  heads are equal exactly when spelling and member path are.
- A bare token, source position, DOM id, runtime id or the current occupant of a stale path is not
  an address.

### Declaration correspondence

- Within one edit, and in release upgrade and restore (no hints), the preparer pairs declarations
  in this order: explicit hints (`preserve` gives `structural` or `name-contract`, `break` gives
  `explicit-break`); equal `path#name` (`exact-content` when the declaration id is unchanged,
  otherwise `name-contract` with identity `break`); component-scoped declarations; then, to a fixed
  point, mutually unique equal-content moves (`structural`, identity `equal`). Remaining
  equal-content pairs are emitted as candidate edges.
- A key names its module, so the name and component-scope passes pair each module alone. An edit
  without hints pairs by module (`declarationTransitionByModuleV1`): a closed module, every key of
  which pairs by name or is unheld, gives the moves and candidates nothing, so its rows are its own
  pairing, memoized across entries on its two inventories, roster parts and files, each the exact
  immutable object: one WeakMap per input, every field of `ModulePairingInputsV1`, holding only the
  rows. The open modules pair together. Under `KARST_REUSE_ASSERT` the whole pairing runs too and a
  difference throws; an edit with hints pairs whole.
- A pair is continuous when it has the same ref and `exact-content` or `name-contract` evidence
  (`continuousDeclarationCorrespondence`). It carries its sites when it is `equal` or continuous
  (`siteContinuousDeclarationCorrespondence`). An edited body's row keeps identity `break`;
  `equal` means unchanged content. `explicit-break` is never continuous.
- Each value binding of a package import is its own row (`path#local`), identified by the package
  and the name it imports, so a binding added to its statement leaves the others unchanged. It
  pairs only while both rosters hold its statement (a component head binds one of its bindings),
  with the import of equal key and id, or as an equal-content move within its module (a renamed
  alias). A re-pointed binding, or one replaced by a local declaration, stays unpaired, so its
  heads break. An import statement row pairs with the one successor import row its paired bindings
  land in, when no other import row has a paired binding there; a split or merge is remove plus
  add while each binding keeps its own pair.
- Every other module declaration statement (a plain or destructuring `const` or `let`, a type
  alias or interface whose name the module does not bind as a value, a Router action) is one row
  under its first binding, identified by its content id. It pairs by the rules above, only while
  both rosters hold its statement; a file hint pairs it by name. It moves to another module only
  while its content is in one module on each side, so a many-module move of shared content
  (`type Props`) offers no candidates.

### Site matching

- The matcher runs once per edit (in the structured preparer, its last witness-selection run, whose
  placeholder ids are rebound to the verified ones: `rebindAuthoredSiteCorrespondenceEvidence`); its
  frozen output is consumed by object identity everywhere in that edit. Recovery never reruns it
  ([Accepted history](accepted-history.md#retention)). No whole-project correspondence
  certificate is built, and history install does not re-derive rows.
- Within an edit only changed evidence is verified (the lineage witnesses of the edited files
  against their source bytes). A carried module is emitted without matching when no evidence edge
  or candidate names it, its rows on both sides are one array or one part (equal part ids), each
  named declaration row's bindings all pair `equal` with themselves or all have no pair either way,
  and each component head's binding pairs with itself site-continuously. It gets the rows matching
  gives it: a paired declaration row locks with itself (declaration evidence), and breaks when a
  binderless or unpaired declaration encloses it; an unpaired row and every other row an unpaired
  row encloses are removed and added; every other row preserves as `carried`; it adds no ambiguity group. A module
  whose breaking row's pairs are not continuous is matched. A module on one side only that no
  evidence edge or candidate names, and none of whose declaration rows' bindings pairs, is emitted
  without matching: all its rows `remove`, or all `add`. Every other module is matched. Under
  `KARST_REUSE_ASSERT=assert` a derivation that emits a module also matches every module and throws
  on any difference.
- A carried module's rows are a function of its two roster part arrays, which a roster built by
  change keeps for each module it leaves alone, and of the declaration pairs it reads, only through
  `CarriedPairReadsV1`, which records each read. They are memoized across entries on the two arrays
  and read back while every recorded read gets an equal pair
  (`atlas.authored-site-correspondence.modules-carried`; `modules-emitted` counts those derived
  again). The roster index is built per part array the same way. The matcher hands its rows grouped
  by side and module, and the accepted correspondence keeps the part of each group array it built,
  so an edit encodes and compares only changed modules' parts; under `KARST_REUSE_ASSERT` the parts
  of the regrouped rows are built too and a difference throws.
- The two rosters must bind one session, one WAL epoch and contiguous sequence numbers.
- Locking order: declaration rows (projecting declaration correspondence, so a multi-binding row
  preserves only when every binding pair agrees); verified lineage edges with unique
  endpoints, which may cross syntactic parents; operation pairs; carried modules; in the accepted
  matcher, kept positions; then the structural algorithm; then the content-keyed rule, for unchanged
  statement and block rows in the record matcher, and in the accepted matcher for
  unchanged declaration rows inside a declaration that name no declaration (block-scoped
  bindings), in order of chain depth so a locked row admits the rows its chain names. The accepted
  rule keys a row by its declaration chain's pairs, row kind and `contentId` only, without the
  occurrence path, so a statement inserted before a block keeps its rows' pairs; a key held by more
  than one row on either side pairs nothing, so two equal blocks that swap stay unpaired.
- A JSX or source row is eligible only when every enclosing declaration pair is continuous.
  Source-only statements, blocks and declarations outside the named domain pair only through
  lineage, a carried module, `operation` evidence or the content-keyed rule.
- **Operation pairs.** Each pair whose rows exist, have the same kind, element class and (for a
  declaration row) NF kind, and are not declaration rows that name a declaration locks with
  evidence `operation` when, at its turn, both rows are still unlocked and their declaration chains
  pair; any other pair is dropped, never refused, and its rows match as without it. Pairs lock
  ancestors first, so a kept declaration row that names no declaration (a block-scoped `const`)
  admits the pairs inside it. A pair preserves when its heads are equal (a statement, block or
  declaration pair always, even when its content changed) and its source and syntactic parents are
  locked to each other (`preserve`, or a declaration parent); otherwise it breaks. A node moved to
  another parent therefore breaks, and since matching never recurses through a `break`, its whole
  subtree starts fresh; a node moved within its parent keeps its pair.
- **Kept positions.** In a module with kept nodes, each row that names no declaration and is still
  unlocked, ancestors first, follows the deepest kept node at or above its occurrence path to that
  node's path on the other side, plus the rest of its path; it locks with the row there, evidence
  `operation` and verdict as for an operation pair, when that row is unlocked and of the same
  shape, and the two rows' parents and declaration chains pair. Every node on a path the batch
  edited is a kept node, so below a kept node that is neither a holder nor replaced every node is
  unchanged at its final place, and the row reached is the same unchanged subtree. Unchanged
  siblings of an edited element and unchanged same-file uses (`<Card/><Card/>`) so keep their
  sites. Below a holder (a kept node whose child list the batch edited, every child it left being
  kept or `replaced`) a row at an unkept child was removed or made by the batch: no later rule
  pairs it, so an element removed and an equal one inserted in its place stay remove plus add. A
  replaced node (`jsx.replace`, `expression.replace`, `declaration.replace`, any edit the executor
  applies as a replace) is neither: it is new code at an old place, so neither it nor any row
  inside it pairs by kept position; they go to the structural rungs, as a hand edit's do. Twins
  inside a replaced array (`[<p>A</p>, <p>A</p>]` replaced by `[<p>B</p>, <p>A</p>, <p>A</p>]`)
  so stay remove plus add rather than cross.
- **Carried modules.** A module is carried when its path holds the same source file bytes (equal
  source content id, not NF id) in both source trees, including a rewrite to identical bytes. Each
  remaining non-declaration row pairs with the row of the same kind at the same occurrence path
  when its chain is continuous and its parents are paired to each other. Rows under a relocated
  parent take no part. The preparer computes the carried paths; history never recomputes them.
- **Structural algorithm.** Pools are formed at paired declaration roots and under locked
  `preserve` syntactic parents. A shallow candidate shares the pool, `roleShape` (the role steps
  from the syntactic parent with indexes erased) and element class (`intrinsic`, `component`,
  `control-flow`, `fragment`). Rungs run in order once per pool, locking only edges whose endpoints
  both have degree one: `equal-head`; `tie-refinement` (equal content-free descendant topology
  fingerprints, used only inside a still-competing group); `literal-attributes`; `child-overlap`;
  `shallow-fallback`. A pair's locked `preserve` opens its children's pool.
- `tie-refinement` holds each child type once when rows differ only by duplicate counts, because
  moving a child changes those counts: `<div><C/><C/></div><div><C/></div>` to
  `<div><C/></div><div><C/><C/></div>` reads as two swapped columns. Rows that share such a
  duplicate-free fingerprint keep a tie-refinement pair only at the same source position among them.
  Rows with unchanged columns keep their pairs; a pair across columns falls through to the next rung.
- `literal-attributes` pairs rows of equal head whose complete literal attribute set is nonempty,
  equal and held once on each side. A row with a non-literal attribute (an expression, a spread or
  a `ref`) never pairs by this rung; its literal subset still counts as held, so a fully literal
  row with the same set ties. A set compares whole: one differing value is no evidence.
- `child-overlap` pairs rows of equal head when each is the other's unique best by the number of
  distinct child keys they share, above zero. A child key is the child's shallow key and head; a
  repeated child type counts once. The rung runs one pass, so a row left unpaired can still pair at
  `shallow-fallback` when it is the single candidate.
- Heads are equal when both are fragments, intrinsic tags or control-flow bindings are equal, or
  component bindings are joined by an `equal` or continuous declaration row. The `tie-refinement`
  fingerprint compares component heads by the same rule (`comparisonHead`).
- A locked pair is `preserve` when heads are equal and the declaration chain is continuous,
  otherwise `break`. Matching never recurses through a `break`.
- DOM ids, text, content ids, spans, site ids and cardinality take part in no automatic rung
  outside a carried module, kept positions, the content-keyed rules and declaration candidates;
  non-literal attributes take part in none. Outside a carried module, kept positions and the record
  matcher's content-keyed rule, whose key includes the owner-relative occurrence path, positions and
  child ordinals only veto a `tie-refinement` pair, and never make one. Indistinguishable equal-count
  siblings become remove plus add unless a batch's kept nodes place them.
- Every previous row appears once as `preserve`, `break` or `remove`; every next row once as
  `preserve`, `break` or `add`; pairs are bijective.
- Ambiguity never refuses, holds, asks for confirmation or delays activation. Unresolved endpoints
  are remove plus add, and the bounded KST_AUTHORED_SITE_MATCH_AMBIGUOUS report is attached. Over its bounds the report is
  truncated with counts.
- A `preserve` pair is source continuity only. Runtime transfer separately checks emitted and
  installed endpoints and lifecycle ([Client delivery](client-delivery.md#runtime-signal-continuity)).
- A declaration row that names no declaration links a declaration chain only when its pair is
  `carried` or `operation`, both positional. Runtime signal chain moves (`declarationPairs`,
  `runtime-signal-site-match.ts`) treat its content-keyed pair as no pair, so at a hand edit an
  element under a block-scoped `const` retires.
- A `remove` or `add` row with `operation` evidence is one the batch removed or made (kept
  positions). Runtime signal chain moves pair neither, so when one batch removes an editor and
  inserts another, the removed editor's draft retires instead of moving into the new one. The
  interpreter's record matcher pairs neither either: the issuer sends them as `batchRows`
  (`authoredSiteBatchRowsV1`), the record matcher marks them so no rung pairs them, and its state
  relation leaves them out of identical-sibling pairing. A hand save of the same text carries no
  such rows, and the only editor on each side still pairs (BUGS #6508).

### Evidence

- A lineage witness is a complete retained proof: its verifier loads both source trees, checks the
  origin map against their exact bytes, requires the mapped ranges to cover both selected spans
  through one connected mapping, and checks membership and the declaration-container equations.
  Identical text never creates a map; byte equality only validates a map derived from the change.
- Later evidence cannot reconnect recorded remove-plus-add history.
- A missing or corrupt correspondence part refuses with a coded integrity error; absence never
  means removal.
- `operation` evidence is an NF operation batch's, in both matchers. The executor reports, per
  rewritten module, the nodes it kept (`NfChangedModuleV1.kept`,
  `nf-transform/src/nf-operations/apply.ts`): read back and forward through the module's edit log,
  the holder of every edited child list (marked `holder`), its ancestors and its children, each
  node moved within the module, and each node replaced in place (marked `replaced`, its final id
  the replacement's; no operation pair), with both occurrences and content ids. No tree is
  walked. The project preparer keeps a module's nodes (`savedKeptNodesV1`) only when the batch's
  observed root has the predecessor module's NF id and the saved module's NF root id is the
  executor's result (a batch run on another basis, an auto-repair, reprint or normalizer
  divergence keeps none), and folds them into the prepared change id, so a hand edit of the same
  bytes is another change. The accepted matcher takes them for every module (a carried module has
  none: the executor reports no module whose NF it left as observed), and its stored parts hold
  `operation` evidence on pairs and on the rows the batch removed or made. Pairs come from
  `authoredSiteOperationPairsV1`: one lookup per side in the roster's validated occurrence index
  by module and occurrence path, kept only when both rows hold the reported content ids and are
  the same kind; an ordinary successor with an interpreted predecessor hands the same pairs to the
  record matcher. A text edit, including a hand edit of the same bytes, has none.

## Limits

- `admitWireProject("wire")` has no production caller: nothing in production receives NF from an
  untrusted channel. The strict `internal` re-admission runs only on
  `deriveProjectFromRetainedNorm`, which has no production caller either.
- NF admits only acyclic module and partition dependencies; full ES-module cycle semantics
  do not exist.
- A relocation keeps its site only with byte lineage: a re-indented move breaks the lineage span and
  pairs as remove plus add.
- `DeclarationCorrespondence` also admits the evidence values `stable-identity` and
  `recorded-provenance` in its type; no producer emits them.
- Two project id kinds share the `prj_` prefix; only the domain separates them.
- Internal values outside the ids above still hash with SHA-256 in many files, for example
  normalization's source-use fingerprint (`nf-transform/src/issued-file-state.ts`), module-scope
  slot tags (`atlas/src/module-scope-slot.ts`) and the authored import table id (`ait:sha256:`,
  `atlas/src/client-manifest.ts`), storage content addressing (`sha256-<64 hex>`,
  `app-host/src/storage/hash.ts`) and the browser runtime image (`browser-runtime/src/image.ts`).

## Decisions

- Versioned identity domains and ABI strings carry no product name (`source-change-v1`, not
  `karst-source-change-v1`), and the wire version field is `nfWireVersion`, because a rename moved
  every pinned id without any change in meaning; keeping the name was rejected for that reason.
- NF operation batches report kept nodes as their own site evidence (`operation`), read from the
  executor's edit log, because structural matching can leave same-tag siblings whose children both
  change unpaired (#1269), with every row under them; lineage was rejected because it witnesses byte
  spans, and a holder whose children changed has no carried span.
- Accepted correspondence takes a batch's kept nodes, with every unchanged row at the place they
  put it (kept positions), because the structural rungs alone record the alike siblings of an
  edited element as remove plus add, so one text save drops Helm's selection and suspends
  attachments anchored beside it (#6505). Relying on the structural rungs was rejected for that
  reason, and pairing unchanged rows by content alone because two equal siblings would pair by
  chance; a kept position pairs only where the executor's own record of the batch puts the row.
- The rows a batch removed or made are stored in the correspondence (`remove`/`add` with
  `operation` evidence), because the runtime signal matcher would otherwise pair a removed editor
  with an inserted one and carry its draft over. Recomputing them from the kept nodes at the
  signal plan was rejected: the plan reads only the certified correspondence, and it would repeat
  the kept-position walk.
- The accepted matcher pairs a declaration row that names no declaration (a block-scoped `const`)
  by the content-keyed rule, because no declaration correspondence pairs it and an attached
  program's dependency on its binding would otherwise suspend at every edit of its file; statement
  and block rows stay out of this rule in accepted matching, since nothing reads their accepted
  pairs. Its key has no position: a positional key would suspend the dependency when a statement
  is inserted before the block and pair two swapped equal blocks crosswise, while dropping repeated
  keys leaves only unique content to pair. Signal chains do not link through these pairs, so a
  signal's state never follows equal text into another block; they link through a `carried` or
  `operation` pair, whose position the source or the batch fixes.
- Same-tag siblings pair by literal attributes first, then by overlap of distinct child types, and a
  tie resets, because a wrong pair moves state silently while a reset is visible;
  overlap counting duplicates was rejected because moving a card between two columns pairs the wrong
  columns. For the same reason `tie-refinement` keeps a pair of rows differing only by duplicate
  counts only at their source position, so reordering such columns resets unless attributes pair them.
- A value function's `this` parameter is a `Param` named `this` in its `ParamList`, the form a
  signature and TypeScript use, so only functions that declare one change; a `ParamList` field was
  rejected because it changes the stored shape and id of every function. Consumers that match
  arguments to parameters read `callParams`.
- One declarative kind schema generates accessors, builders, checks and visitor keys, and types
  are NF nodes, because hand-restated layouts let a positional read take the wrong slot silently and
  type text had to be reparsed by every type-aware consumer; per-kind object fields on nodes were
  rejected because they change hashing and the wire for no gain over generated accessors.
- Comments live in a source-bound table beside NF rather than in atoms, so an inert comment edit
  keeps executable ids and state while reprint and NF operations still keep comments; hashing
  comments into nodes was rejected because comment-only edits would change executable ids.
- Native facts and data classification are derived from NF inside normalization, with
  cross-module targets keyed by declaration identity, so one authority decides what Solid code
  means and an edit to one module leaves other modules' facts valid; a second TypeScript-based
  analyzer and byte-span keys were rejected.
- Every top-level declaration, exported or private, is identified by `path#name`, so two files
  may export one name as ordinary TypeScript allows and an import binds the file it names;
  qualifying only colliding names was rejected because adding a second export would change the
  first one's identity.
- Default exports are an NF flag independent of `exported`, and one selector picks the client
  entry from the entry module's default first, because `export default function App` is the
  conventional first attempt; guessing from names alone was rejected because it refused that form.
- Solid reactive primitives (signals, memos, effects) are ordinary calls executed by the
  installed runtime, so overloads, options and lifecycle come from the pinned Solid version;
  dedicated signal, memo and effect declaration kinds were rejected because they needed a parallel
  reactive runtime and rejected valid Solid code.
- An edited declaration stays continuous for its sites when its pair keeps its ref with
  `exact-content` or `name-contract` evidence, so an unrelated insert inside a component keeps its
  nested instances and their state; requiring unchanged content was rejected because any body edit
  then disposed every element inside it.
- Each edit runs the matcher once and stores its rows as per-module parts under a small index,
  because a whole-project certificate re-proved the matcher with the matcher itself while dominating
  publication size; history install re-deriving and verifying a certificate was rejected.
- Canonical ids are BLAKE3 output cut to 16 bytes, with width and spelling owned by
  `@karst/crypto`, because 32-byte ids double the text of every id in hash-dense artifacts and
  about 64 bits of collision resistance suffices for disposable dogfood; width facts copied into
  each caller were rejected because the width could then not change coherently.
- Canonical ids are BLAKE3 and new internal hashing uses it, because a second digest of bytes that
  already carry a `b3:` id is a second identity concept and native SHA-256 saves only
  milliseconds per build; keeping SHA-256 as the internal content hash was rejected for that
  reason.
- Module and styled project ids are distinct nominal brands entered only through validating
  constructors, because both spell `prj_` and a comparison across the two spaces type-checks
  silently as plain strings; a runtime wrapper class was rejected because it costs allocation and
  serialization at every durable boundary to fix a compile-time confusion.
- Execution directives are module-grain and read only from the module's own prologue, so a
  refactor that changes a helper's callers never moves it between ESM and interpretation;
  ownership derived from reachability or from an earlier image was rejected because identical
  source could then run differently, and function-grain ownership because private captures and
  shared module cells would need declaration-grain state.
- An inline `"use server"` function is one `InlineServerFunction` expression with no binding and an
  occurrence subject derived from its owner and its binding name or ordinal, so its body has one authority and identical bodies under
  different owners stay distinct callables; an `Arrow` beside a synthesized operation declaration,
  or a hidden top-level helper, was rejected because each adds a second body authority or changes
  lexical behaviour.
- An inline server function's subject names its owner plus its local binding name, or its
  ordinal among the owner's unbound sites, not its node path: a node path changed the callable id
  on any unrelated edit above the site, so open pages refused KST_SERVER_OPERATION_IDENTITY_REFUSED and confirmations re-asked.
  Matching sites across revisions through the edit correspondence was rejected as more machinery
  for the same stability.
- A component stores its body as one ordinary `Block` and the installed Solid types decide valid
  results, so early, conditional, fragment and scalar returns round-trip as written; a trailing
  structural `Element` child was rejected because extracting and re-synthesizing the return
  refused valid Solid and could move an unreachable statement before it.
- A DOM `id` is attribute data and element continuity is the roster-bound site reference plus
  correspondence rows, so id-less JSX admits everywhere and equal siblings stay distinct; the DOM
  id as element identity was rejected because it made an optional browser attribute mandatory and
  a second identity authority beside correspondence.
- Interpreted code is one content-addressed unit per module plus an NF record, so a body
  edit re-sends and re-qualifies only the changed unit and an ESM-only edit keeps the record id;
  one whole-program blob was rejected because any edit changed its id, re-sent every module's NF
  and made every host relink.
- A host trusts what its own issuer delivered from memory, verifies bytes read from storage once
  and repeats none of the issuer's record-only checks, because linking, hashing and those checks are
  deterministic and repeating them on the receiving side proves nothing new; re-verifying at every
  boundary was rejected for its cost on each warm edit.
- `Await` costs no fuel: the awaited operand and its statement are charged as themselves and
  suspension evaluates nothing, so fuel stays a function of NF alone; charging the wait was
  rejected because metering would then depend on when a promise settles.
- Analysis of an admitted revision reads its NF, the NF's facts and the spans normalization
  issued, slicing saved text only at those spans, and never re-derives from the text a fact NF
  holds, because two readers of one text answer differently (a plain `href="/a&amp;b"` is decoded
  by NF and refused by the text reader) and every NF gap became a reason to reparse; per-consumer
  TypeScript readers were rejected for the reason a second TypeScript analyzer was rejected for
  native facts. Excluded: the normalizer, text not yet admitted (an operation's operand, streamed
  or template-fill text), the type checker and its inputs, emission that compiles text, text that
  is not project source, and oracles and tooling; `scripts/lint-source-parsers.mjs` files each
  reader under one of them.
- An application client record's `siteRosterId` is the roster content id over its units, so equal
  client content at any head names one record, cold module and client image: an edit that leaves the
  client modules' NF and site spans unchanged (for example, a trailing comment) delivers no client
  image bytes, and a revert names the earlier head's client. Rejected: dropping the field
  (program records need their roster id) and a content-only roster id (head-bound site addresses
  name the head's roster).
- Per-module outcomes of the declaration transition and of correspondence are memoized across
  entries on their exact immutable inputs (roster part arrays, inventories, files, and the pair
  reads a derivation recorded), never on a path or a tip, and every input is in the key by
  construction; a ruling accepted this. Rejected: a store of outcomes by path and tip, which needs
  its own validity rule and rebinding.
- A roster decode against a known roster reuses a module part only when its framed bytes equal the
  known part's (about 0.2 ms per turn), so reuse does not rest on blake3 collision resistance; reuse
  by part id alone was rejected because a collision would hand serving another module's validated
  rows.
