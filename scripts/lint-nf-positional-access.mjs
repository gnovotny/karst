#!/usr/bin/env node
/**
 * scripts/lint-nf-positional-access.mjs — guard: no positional reads of NF `children`/`atoms`.
 *
 * WHY THIS EXISTS. NF nodes carry untyped
 * `children` (NormNode[]) and `atoms` (string[]). A reader that indexes, slices, searches or
 * destructures them silently breaks when a kind's shape changes (for example
 * `children.find(c => c.kind === "TypeAnn")` returns `undefined` once type arguments move into
 * `TypeArgs`). Every such read must go through generated named accessors.
 *
 * HOW IT WORKS. Allowlist, syntactic. Every file under `packages/*\/src` is parsed. Any property
 * access, string element access or destructuring of a member named `children` or `atoms` is a
 * violation, whatever the receiver, unless it is in generated schema code (`GENERATED_PATHS`), in a
 * registered whole-node walker (`WALKERS`), or in code that reads a non-NF tree (`NON_NF`: DOM
 * nodes, Solid props, TypeScript and Babel ASTs, Merkle and route trees). Recursive walkers read
 * children through the walker API (`@karst/nf-core`: `forEachChild`, `forEachRuntimeChild`,
 * `childAt`, ...), which reads no layout; `childAt` with a constant index is a positional
 * read and is flagged. Atoms a table names by index (name rows) are read with `atomAt` and written
 * with the generated `with<Member>` writers; `atomAt` with a constant index is flagged too. Violations are keyed by file + enclosing function + prop + access kind.
 *
 * The check fails on any violation, on a malformed or unjustified `WALKERS` or `NON_NF` entry, and
 * on an entry that exempts nothing (or, for an exact-key entry, fewer accesses than its count), so
 * migrated code leaves the lists.
 *
 * Usage:
 *   node scripts/lint-nf-positional-access.mjs                         # check; exit 1 on any violation
 *   node scripts/lint-nf-positional-access.mjs --summary               # counts per package and kind
 *   node scripts/lint-nf-positional-access.mjs --summary --package nf  # one package, per file
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = resolve(SCRIPT_DIR, "..");

/**
 * Schema code that owns raw layouts: the generated accessors and tables, the consistency rules
 * between fields (`schema/rules.ts`) and the walker API (`schema/walk.ts`). Files under a prefix
 * may read `children`/`atoms` freely.
 */
export const GENERATED_PATHS = [
  "packages/nf-core/src/generated/",
  "packages/nf-core/src/schema/rules.ts",
  "packages/nf-core/src/schema/walk.ts",
];

/**
 * @typedef {{ readonly walker: string, readonly why: string }} WalkerEntry
 * `walker` is `path#enclosing` (one function, named as in violation keys) or a repo-relative
 * path (a whole file); `why` says why the walker API does not fit.
 */

/**
 * Registered walkers that must read `children`/`atoms` of every kind directly: whole
 * nodes copied or serialized (codec, hashing, structural equality). A walker that only recurses
 * uses the walker API instead and is not registered. An entry that exempts no access fails the
 * check, so a migrated walker leaves the list.
 *
 * @type {readonly WalkerEntry[]}
 */
export const WALKERS = [
  {
    walker: "packages/authoring/src/semantic-invalidation-basis.ts#walk",
    why: "spelled-name closure collects every atom of every kind in a declaration subtree, to find the names it may refer to",
  },
  {
    walker: "packages/project-service/src/library-templates.ts#strip",
    why: "semantic version structural projection copies every kind and atom while excluding ids and only known hole-spec doc members",
  },
  {
    walker: "packages/nf-transform/src/instance-projection.ts#instanceDeclarationProjectionV1",
    why: "canonical structural correspondence projection copies all atom tails, renaming only scope-resolved reference heads",
  },
  {
    walker: "packages/nf-core/src/instance-record.ts#withInstanceMetadataV1",
    why: "metadata rebuilder: preserves every atom of any declaration kind and rehashes export flags",
  },
  {
    walker: "packages/nf-core/src/assembly-record.ts#withAssemblyRecordV1",
    why: "module rebuilder: preserves every Module atom while setting, replacing or removing the assembly record",
  },
  {
    walker: "packages/nf-transform/src/template/fold.ts#visitChildren",
    why: "fill fold rewriter: copies the child list of a node of any kind when a runtime child folds",
  },
  {
    walker: "packages/nf-transform/src/template/fold.ts#rebuilt",
    why: "fill fold rewriter: keeps a node of any kind whose child list is still its own",
  },
  {
    walker: "packages/nf-transform/src/template/place.ts#same",
    why: "structural equality of a page shell with the one pageShellV1 writes: every kind, atom and child",
  },
  {
    walker: "packages/nf-core/src/codec.ts#visit",
    why: "wire encode: interns every atom and child of every kind verbatim",
  },
  {
    walker: "packages/nf-core/src/nf-delta.ts#visit",
    why: "unit delta: copies every kind, atom and child of a node the basis lacks into the wire table",
  },
  {
    walker: "packages/nf-core/src/content-address.ts#walk",
    why: "content ids: hashes every atom and child digest of every kind and copies the node",
  },
  {
    walker: "packages/nf-core/src/content-address.ts#branch",
    why: "content ids: reads a parent's atoms once for the walk's hash-and-copy step",
  },
  {
    walker: "packages/nf-core/src/content-address.ts#leaf",
    why: "content ids: the walk keys a childless node's digest by its kind and atoms",
  },
  {
    walker: "packages/nf-core/src/content-address.ts#isImmutableNfNode",
    why: "deep immutability: checks every node's atoms and children containers are frozen arrays and recurses into every child of any kind",
  },
  {
    walker: "packages/nf-core/src/local-literal-candidate.ts#replaceLiteralV1",
    why: "content ids: rehashes each path ancestor of any kind from every atom, its export atoms and its child digests",
  },
  {
    walker: "packages/nf-core/src/node.ts#deepEqualNode",
    why: "structural equality: compares every atom of every kind verbatim",
  },
  {
    walker: "packages/nf-transform/src/lift-identity.ts#protoCopy",
    why: "deep copy: one node of any kind into a pre-hash proto, atoms verbatim",
  },
  {
    walker: "packages/nf-transform/src/wire-admission.ts#stripIds",
    why: "deep copy: every node into a proto for the id recompute, atoms verbatim, export flags kept",
  },
  {
    walker: "packages/nf-transform/src/nf-operations/tree.ts#withChildren",
    why: "the one structural rebuilder for edits: kind and atoms verbatim, new children",
  },
  {
    walker: "packages/nf-transform/src/nf-operations/rename.ts#AtomEdits.edit",
    why: "atom-edit rebuilder: a node of any kind with its children and flags verbatim and the atoms the edit returns",
  },
  {
    walker: "packages/nf-transform/src/nf-operations/trusted.ts#frozenCopy",
    why: "deep copy: frozen copy of every atom and child of host-issued fill fragments",
  },
  {
    walker: "packages/nf-transform/src/nf-operations/apply.ts#spells",
    why: "conservative spelling check: refuses when any atom of any kind equals a rename target",
  },
  {
    walker: "packages/nf-transform/src/nf-operations/source.ts#isRawNfNodeRecord",
    why: "raw agent NF intake: checks the kind, atoms and children containers before any accessor reads them",
  },
  {
    walker: "packages/authoring/src/server-analysis-cutoff.ts#isNfNodeV1",
    why: "NF node test on an unknown analysis output value: checks the kind, id, atoms and children containers before any accessor reads them",
  },
  {
    walker: "packages/nf-transform/src/template/fill.ts#FillSession.scanTokens",
    why: "conservative token superset: every atom of every kind, type text included",
  },
  {
    walker: "packages/nf-transform/src/template/fill.ts#respellNode",
    why: "respell's rebuilder: every node of any kind, replacing each fenced placeholder run in every atom with its final name",
  },
  {
    walker: "packages/nf-transform/src/template/fill.ts#renameWalk",
    why: "renameTemplate's rebuilder: copies every atom, then writes binder renames at the atom indexes the lexical-scope oracle reports",
  },
  {
    walker: "packages/nf-interpreter/src/evaluator/occurrence-view.ts#copy",
    why: "occurrence view: copies every node of any kind once per JSX occurrence, atoms and export flags verbatim, in the decoder's literal object shape",
  },
  {
    walker: "packages/nf-interpreter/src/record/program-inline-server-view.ts#rewrite",
    why: "inline-server view rebuilder: remakes ancestors of any kind from kind and atoms verbatim with rewritten children",
  },
  {
    walker: "packages/nf-interpreter/src/record/unit-preparation.ts#clientUnitModule",
    why: "client unit module rebuilder: preserves every Module atom while replacing withheld statements",
  },
];

/**
 * @typedef {{ readonly scope: string, readonly why: string, readonly count?: number }} NonNfEntry
 * `scope` is one of:
 * - a directory (`packages/<pkg>/`, ending in `/`) or one file (`packages/<pkg>/src/<file>`):
 *   every access below it;
 * - `<file>#<function>`: every access in one function, named as in violation keys;
 * - an exact key `<file>|<function>|<prop>|<kind>` with `count`: exactly `count` accesses of that
 *   key. Use it for a function that also reads NF, so a new NF read there still fails.
 * `why` names the non-NF tree.
 */

/**
 * Code that reads `children`/`atoms` of trees that are not NF (the guard is syntactic). An entry
 * that exempts nothing, or an exact-key entry that exempts fewer accesses than its `count`, fails
 * the check.
 *
 * @type {readonly NonNfEntry[]}
 */
export const NON_NF = [
  // Packages without NF.
  { scope: "packages/helm/", why: "DOM nodes, Solid props and protocol JSON trees" },
  { scope: "packages/chat/", why: "Solid props and conversation protocol JSON trees" },
  {
    scope: "packages/browser-runtime/src/node/",
    why: "VFS maps, CommonJS module children and the process tree",
  },
  { scope: "packages/catalog/", why: "Solid props.children and TanStack table.atoms" },
  {
    scope: "packages/dependencies/",
    why: "in-memory filesystem directory entries and pnpm override rule trees",
  },
  // Files without NF reads.
  { scope: "packages/browser-shell/src/project-browser-helm.ts", why: "DOM element children" },
  { scope: "packages/browser-shell/src/project-document-host.ts", why: "DOM element children" },
  {
    scope: "packages/client-compiler/src/compile/lucide-extract.ts",
    why: "rolldown ESTree JSX children of Lucide's source",
  },
  {
    scope: "packages/client-compiler/src/compile/emit-revision-core.ts",
    why: "ClientSiteTreeNode trees",
  },
  {
    scope: "packages/client-compiler/src/compile/site-observation.ts",
    why: "ClientSiteTreeNode trees and Babel JSX",
  },
  {
    scope: "packages/client-compiler/src/compile/attachment-hooks.ts",
    why: "parsed HTML template trees and Babel paths",
  },
  {
    scope:
      "packages/client-compiler/src/compile/identity-transform.ts|recordAttachmentAnchor|children|search",
    count: 1,
    why: "Babel JSX children",
  },
  {
    scope: "packages/client-compiler/src/compile/identity-transform.ts#rowCallbackCount",
    why: "Babel JSX children",
  },
  { scope: "packages/client-runtime/src/image/chain.ts", why: "Solid props.children" },
  { scope: "packages/client-runtime/src/image/client-only.ts", why: "Solid props.children" },
  { scope: "packages/client-runtime/src/image/native-list.ts", why: "Solid props.children" },
  { scope: "packages/client-runtime/src/image/stable-host.ts", why: "Solid props.children" },
  {
    scope: "packages/client-runtime/src/image/ui-island-revision.ts",
    why: "Solid props.children and UI route rows",
  },
  {
    scope: "packages/client-runtime/src/image/ui-route-navigation.ts",
    why: "Solid props.children and UI route rows",
  },
  { scope: "packages/client-runtime/src/image/web-backend.ts", why: "Solid props.children" },
  {
    scope: "packages/client-compiler/src/server/ui-render.ts",
    why: "Solid props.children and UI route rows",
  },
  {
    scope: "packages/authoring/src/accepted-project-history/history.ts",
    why: "project source and normalized project Merkle tree branches",
  },
  {
    scope: "packages/authoring/src/native-solid-data-artifact.ts",
    why: "native router route trees",
  },
  {
    scope: "packages/authoring/src/project-analysis-parts.ts",
    why: "project-analysis Piece graph edges, read-set snapshot rows and decoded part JSON rows",
  },
  { scope: "packages/authoring/src/project-content-index.ts", why: "16-way content index trie" },
  {
    scope: "packages/authoring/src/project-resolution-index.ts",
    why: "16-way resolution index trie",
  },
  {
    scope: "packages/authoring/src/project-revision-codecs.ts",
    why: "project asset Merkle tree branches",
  },
  {
    scope: "packages/authoring/src/project-semantic-inventory.ts",
    why: "16-way semantic inventory trie",
  },
  {
    scope: "packages/authoring/src/runtime-signal-site-match.ts",
    why: "authored element row maps",
  },
  { scope: "packages/authoring/src/ui-plan-emission.ts", why: "UI plan route trees" },
  {
    scope: "packages/nf-transform/src/final-normalized-project-codecs.ts",
    why: "normalized project radix-tree branches",
  },
  { scope: "packages/atlas/src/accepted-project-source.ts", why: "project source Merkle tree" },
  {
    scope: "packages/atlas/src/part-tree.ts",
    why: "accepted-history part trees of content-addressed objects",
  },
  { scope: "packages/atlas/src/native-solid-data-operations.ts", why: "route child id lists" },
  { scope: "packages/atlas/src/ui-plan.ts", why: "UI plan route child id lists" },
  { scope: "packages/project-service/src/helm-session.ts", why: "helm session tree maps" },
  {
    scope: "packages/project-service/src/removed-children-notice.ts",
    why: "removed-children rows' children (CatalogRemovedChildrenV1 JSON)",
  },
  {
    scope: "packages/classifier/src/rounds.ts",
    why: "classifier plan and ask trees",
  },
  { scope: "packages/app-host/src/native-single-flight.ts", why: "native router route trees" },
  { scope: "packages/app-host/src/ui-frame-delivery.ts", why: "UI plan route trees" },
  {
    scope: "packages/nf-core/src/html-content-model.ts",
    why: "HTML content-model allowed-child tag lists",
  },
  { scope: "packages/nf-transform/src/file-route-http-matcher.ts", why: "radix-router child maps" },
  // Functions without NF reads, in files that read NF.
  {
    scope: "packages/authoring-surface/src/source-target-contract.ts#ownAppend",
    why: "catalog append request children (JSON)",
  },
  {
    scope: "packages/project-service/src/application-batch-refs.ts#mapApplicationEntryRefsV1",
    why: "application operation append children (JSON)",
  },
  {
    scope: "packages/project-service/src/catalog-instance.ts#appended",
    why: "catalog append request children (JSON)",
  },
  {
    scope: "packages/project-service/src/catalog-instance.ts#catalogPartAppendsV1",
    why: "catalog append request children (JSON)",
  },
  {
    scope: "packages/project-service/src/catalog-instance.ts#written",
    why: "catalog append rows' children (JSON)",
  },
  {
    scope: "packages/project-service/src/catalog-instance.ts#markCatalogInstanceFillV1",
    why: "catalog append rows' children (JSON)",
  },
  {
    scope: "packages/project-service/src/catalog-instance.ts#updatedFillsV1",
    why: "removed-children rows' children (CatalogRemovedChildrenV1 JSON)",
  },
  {
    scope: "packages/project-service/src/application-write.ts#applicationRemovedFitV1",
    why: "an entry's removedChildren rows' children (CatalogRemovedChildrenV1 JSON)",
  },
  {
    scope: "packages/project-service/src/application-batch-refs.ts#foldApplicationBatchV1",
    why: "application operation append children (JSON)",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts#abandon",
    why: "HotParent component run children",
  },
  {
    scope: "packages/project-service/src/program-template-fill.ts#coreUpdateAt",
    why: "application operation append children (JSON)",
  },
  {
    scope: "packages/client-compiler/src/compile/client-input.ts#canonicalNativeRouteShape",
    why: "native route shape trees",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts#closeRun",
    why: "HotRun component run children",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts#hotInstance",
    why: "HotParent component run children",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts#resetView",
    why: "HotParent component run children",
  },
  {
    scope: "packages/authoring/src/client-revision-core.ts#clientPartitionChild",
    why: "16-way client partition trie",
  },
  {
    scope: "packages/authoring/src/client-revision-core.ts#clientSourceIdentityChild",
    why: "16-way client source identity trie",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#activeLeaves",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#assignIds",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#checkPaths",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#makeEntry",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#routeNode",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#routeRecordOf",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#recordRows",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#visitTree",
    why: "native router tree nodes",
  },
  {
    scope: "packages/authoring/src/project-revision-preparer.ts#readSet",
    why: "read-set path tree snapshots",
  },
  {
    scope: "packages/authoring/src/project-revision-preparer.ts#updateReadSetPath",
    why: "read-set path tree",
  },
  {
    scope: "packages/atlas/src/authored-site-roster.ts#indexOccurrence",
    why: "occurrence-path index trie",
  },
  {
    scope: "packages/atlas/src/authored-site-roster.ts#nearestIndexedAncestor",
    why: "occurrence-path index trie",
  },
  {
    scope: "packages/authoring/src/browser-host-path-admission.ts#visit",
    why: "native router route row children",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#buildFileRoutes",
    why: "file-route tree entries and row children",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#fileRouteObjectFacts",
    why: "native router route entries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts#nativeRecordRoutesOfProjectV1",
    why: "native router route records",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts#planChildren",
    why: "HotRun component run children",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts|claim|children|search",
    count: 1,
    why: "HotParent component run children",
  },
  {
    scope: "packages/nf-transform/src/native-facts-file-routes.ts#place",
    why: "file-route tree children",
  },
  {
    scope: "packages/nf-transform/src/native-facts-file-routes.ts#walkRouteTree",
    why: "file-route tree children",
  },
  // Exact keys in functions that also read NF, or whose name an NF walker in the file shares.
  {
    scope: "packages/client-runtime/src/application-client.ts|mountedFilePages|children|argument",
    count: 3,
    why: "generated file-page descriptors and native Router route children, not NF nodes",
  },
  {
    scope: "packages/client-runtime/src/application-client.ts|mountedFilePages|children|other",
    count: 1,
    why: "generated file-page descriptor's optional native route children, not NF nodes",
  },
  {
    scope: "packages/client-runtime/src/application-client.ts|mount|children|alias",
    count: 1,
    why: "an interpreted createRouter table's native route row children, not NF nodes",
  },
  {
    scope:
      "packages/client-runtime/src/image-shared/native-router-not-found.ts|root|children|other",
    count: 1,
    why: "the native Router root's props.children, not NF nodes",
  },
  {
    scope: "packages/client-runtime/src/image-shared/native-router-not-found.ts|get|children|other",
    count: 1,
    why: "the native Router's props.children getter, not NF nodes",
  },
  {
    scope:
      "packages/client-runtime/src/image-shared/native-router-not-found.ts|children|children|alias",
    count: 1,
    why: "the wrapped Router's props.children (its authored root), not NF nodes",
  },
  {
    scope: "packages/client-compiler/src/compile/client-input.ts|visit|children|for-of",
    count: 1,
    why: "native route shape tree",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts|applyUpdate|children|alias",
    count: 1,
    why: "HotParent view root children",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts|applyUpdate|children|other",
    count: 1,
    why: "HotParent view root children",
  },
  {
    scope: "packages/client-runtime/src/shared-client-adapter.ts|applyUpdate|children|destructure",
    count: 1,
    why: "the commit's held-children plan (planChildren's result), not NF nodes",
  },
  {
    scope: "packages/client-runtime/src/partial-preview-interaction.ts|collect|children|for-of",
    count: 1,
    why: "DOM body subtree element children",
  },
  {
    scope:
      "packages/authoring/src/client-revision-core.ts|clientRevisionClaimPartitionV1|children|index",
    count: 1,
    why: "16-way client partition trie",
  },
  {
    scope:
      "packages/authoring/src/client-revision-core.ts|clientRevisionPartitionAuthorityV1|children|index",
    count: 1,
    why: "16-way client partition trie",
  },
  {
    scope:
      "packages/authoring/src/client-revision-core.ts|clientRevisionSourceModuleIdV1|children|index",
    count: 1,
    why: "16-way client source identity trie",
  },
  {
    scope:
      "packages/authoring/src/client-revision-core.ts|prepareClientRevisionClaimPartitionV1|children|index",
    count: 1,
    why: "16-way client partition trie",
  },
  {
    scope: "packages/authoring/src/client-revision-core.ts|visit|children|for-of",
    count: 3,
    why: "16-way client source identity and partition tries",
  },
  {
    scope: "packages/authoring/src/native-router-tree.ts|visit|children|for-of",
    count: 1,
    why: "native router tree nodes (flattenTree)",
  },
  {
    scope:
      "packages/authoring/src/project-revision-preparer.ts|restoreProjectFactAnalysisV1|children|iterate",
    count: 1,
    why: "normalized project tree branches",
  },
  {
    scope: "packages/authoring/src/project-revision-preparer.ts|visit|children|for-of",
    count: 2,
    why: "asset and normalized project tree branches",
  },
  {
    scope: "packages/nf-transform/src/nf-operations/source.ts|parseOperand|children|for-of",
    count: 1,
    why: "TypeScript JSX fragment children",
  },
  {
    scope: "packages/nf-transform/src/normalize.ts|jsxElement|children|for-of",
    count: 1,
    why: "TypeScript JSX children",
  },
  {
    scope: "packages/nf-transform/src/normalize.ts|jsxElement|children|length",
    count: 1,
    why: "TypeScript JSX children",
  },
  {
    scope: "packages/nf-transform/src/normalize.ts|jsxFragment|children|for-of",
    count: 1,
    why: "TypeScript JSX children",
  },
  {
    scope: "packages/nf-transform/src/normalize.ts|visitJsx|children|for-of",
    count: 2,
    why: "TypeScript JSX children",
  },
  {
    scope: "packages/nf-transform/src/source-comments.ts|preparePrintAnchors|children|search",
    count: 1,
    why: "TypeScript JSX children",
  },
  {
    scope: "packages/project-service/src/partial-component-projector.ts|jsx|children|for-of",
    count: 1,
    why: "TypeScript JSX AST children",
  },
  {
    scope: "packages/classifier/src/controller.ts|planMove|children|iterate",
    count: 1,
    why: "SourceElementHolderV1 child handles",
  },
  {
    scope: "packages/authoring-surface/src/route-pages.ts|build|children|argument",
    count: 1,
    why: "semantic page route tree children",
  },
  {
    scope: "packages/authoring-surface/src/route-pages.ts|matchTree|children|other",
    count: 1,
    why: "semantic page route tree children",
  },
];

/** Property names whose direct access is flagged. */
export const GUARDED = new Set(["children", "atoms"]);

const SEARCH_METHODS = new Set([
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "filter",
  "some",
  "every",
  "indexOf",
  "lastIndexOf",
  "includes",
]);
const ITERATE_METHODS = new Set([
  "map",
  "forEach",
  "flatMap",
  "flat",
  "reduce",
  "reduceRight",
  "entries",
  "values",
  "keys",
  "join",
  "toSorted",
  "toReversed",
  "concat",
]);

const FN_LIKE = (n) =>
  ts.isFunctionDeclaration(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessorDeclaration(n) ||
  ts.isSetAccessorDeclaration(n);

function nameText(name) {
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isPrivateIdentifier(name)) return name.text;
  return "[computed]";
}

/** Nearest enclosing named function, `Class.method`, or `<module>`. */
function enclosingName(node) {
  for (let cur = node.parent; cur !== undefined; cur = cur.parent) {
    if (!FN_LIKE(cur)) continue;
    let name = cur.name === undefined ? undefined : nameText(cur.name);
    if (ts.isConstructorDeclaration(cur)) name = "constructor";
    if (name === undefined) {
      const p = cur.parent;
      if (p !== undefined && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name))
        name = p.name.text;
      else if (p !== undefined && ts.isPropertyAssignment(p)) name = nameText(p.name);
      else if (p !== undefined && ts.isPropertyDeclaration(p)) name = nameText(p.name);
    }
    if (name === undefined) continue; // anonymous callback: attribute to the outer function
    if (
      ts.isMethodDeclaration(cur) ||
      ts.isConstructorDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur) ||
      ts.isSetAccessorDeclaration(cur)
    ) {
      const cls = cur.parent;
      if (
        cls !== undefined &&
        (ts.isClassDeclaration(cls) || ts.isClassExpression(cls)) &&
        cls.name !== undefined
      ) {
        return `${cls.name.text}.${name}`;
      }
    }
    return name;
  }
  return "<module>";
}

/** Skip wrappers that do not change what the access is used for. */
function usageParent(node) {
  let child = node;
  let parent = node.parent;
  while (
    parent !== undefined &&
    (ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isTypeAssertionExpression(parent))
  ) {
    child = parent;
    parent = parent.parent;
  }
  return { child, parent };
}

function accessKind(node) {
  const { child, parent } = usageParent(node);
  if (parent === undefined) return "other";
  if (ts.isElementAccessExpression(parent) && parent.expression === child) return "index";
  if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
    const m = parent.name.text;
    if (m === "length") return "length";
    if (m === "at") return "at";
    if (m === "slice") return "slice";
    if (SEARCH_METHODS.has(m)) return "search";
    if (ITERATE_METHODS.has(m)) return "iterate";
    return "method";
  }
  if (ts.isForOfStatement(parent) && parent.expression === child) return "for-of";
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return "spread";
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    if (parent.expression !== child) return "argument";
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === child) {
    return ts.isArrayBindingPattern(parent.name) || ts.isObjectBindingPattern(parent.name)
      ? "destructure"
      : "alias";
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === child &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return ts.isArrayLiteralExpression(parent.left) || ts.isObjectLiteralExpression(parent.left)
      ? "destructure"
      : "alias";
  }
  return "other";
}

/** The walker API's index reads and the count each is bounded by. */
const WALKER_INDEX_READS = new Map([
  ["childAt", { prop: "children", kind: "childAt-constant", count: "childCount" }],
  ["atomAt", { prop: "atoms", kind: "atomAt-constant", count: "atomCount" }],
]);

/** `childAt(node, i)` / `atomAt(node, i)`, or `x.childAt(node, i)`: the walker API's index read. */
function walkerIndexCall(call) {
  const callee = call.expression;
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : undefined;
  return call.arguments.length === 2 ? WALKER_INDEX_READS.get(name) : undefined;
}

/** A literal index (`1`, `-1`) or one computed from the count (`childCount(n) - 1`). */
function isConstantIndex(arg, count) {
  if (ts.isNumericLiteral(arg)) return true;
  if (ts.isPrefixUnaryExpression(arg) && ts.isNumericLiteral(arg.operand)) return true;
  if (ts.isParenthesizedExpression(arg)) return isConstantIndex(arg.expression, count);
  return (
    ts.isBinaryExpression(arg) &&
    ts.isCallExpression(arg.left) &&
    ts.isIdentifier(arg.left.expression) &&
    arg.left.expression.text === count
  );
}

/**
 * @param {string} source
 * @param {string} file repo-relative path
 * @returns {{ file: string, fn: string, prop: string, kind: string }[]}
 */
export function scanSource(source, file) {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out = [];
  const add = (node, prop, kind) => out.push({ file, fn: enclosingName(node), prop, kind });
  const visit = (node) => {
    const read = ts.isCallExpression(node) ? walkerIndexCall(node) : undefined;
    if (read !== undefined && isConstantIndex(node.arguments[1], read.count))
      add(node, read.prop, read.kind);
    if (ts.isPropertyAccessExpression(node) && GUARDED.has(node.name.text)) {
      add(node, node.name.text, accessKind(node));
    } else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      GUARDED.has(node.argumentExpression.text)
    ) {
      add(node, node.argumentExpression.text, accessKind(node));
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const prop = node.propertyName ?? node.name;
      const text = ts.isIdentifier(prop) || ts.isStringLiteral(prop) ? prop.text : undefined;
      // Parameter patterns (`function f({ children })`) are reads of the argument too.
      if (text !== undefined && GUARDED.has(text)) add(node, text, "destructure");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const SOURCE = String.raw`packages/[^/#|]+/src/[^#|]+\.[cm]?tsx?`;
const WALKER_FORM = new RegExp(`^${SOURCE}(#[^#|]+)?$`);
const DIRECTORY_FORM = /^packages\/[^/#|]+\/([^#|]+\/)?$/;
const FILE_FORM = new RegExp(`^${SOURCE}$`);
const FUNCTION_FORM = new RegExp(`^${SOURCE}#[^#|]+$`);
const KEY_FORM = new RegExp(`^${SOURCE}\\|[^#|]+\\|(children|atoms)\\|[a-z-]+$`);

const justified = (why) => typeof why === "string" && why.trim() !== "";

/** `WALKERS` entries without a reason or with a malformed path. */
export function malformedWalkers(walkers = WALKERS) {
  return walkers.filter(
    (w) => !justified(w.why) || typeof w.walker !== "string" || !WALKER_FORM.test(w.walker),
  );
}

/** `NON_NF` entries without a reason, with a malformed scope, or with a misplaced `count`. */
export function malformedNonNf(nonNf = NON_NF) {
  return nonNf.filter((e) => {
    if (!justified(e.why) || typeof e.scope !== "string") return true;
    if (KEY_FORM.test(e.scope)) return !Number.isInteger(e.count) || e.count < 1;
    return (
      e.count !== undefined ||
      !(DIRECTORY_FORM.test(e.scope) || FILE_FORM.test(e.scope) || FUNCTION_FORM.test(e.scope))
    );
  });
}

function listSources(repo) {
  const files = [];
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const a = join(abs, e.name);
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(a, r);
      else if (
        /\.(ts|tsx|mts|cts)$/.test(e.name) &&
        !/\.d\.[cm]?ts$/.test(e.name) &&
        !/\.test\.[cm]?tsx?$/.test(e.name)
      )
        files.push(r);
    }
  };
  const pkgs = join(repo, "packages");
  if (!existsSync(pkgs)) return files;
  for (const p of readdirSync(pkgs, { withFileTypes: true })) {
    if (p.isDirectory() && existsSync(join(pkgs, p.name, "src"))) {
      walk(join(pkgs, p.name, "src"), `packages/${p.name}/src`);
    }
  }
  return files.sort();
}

/** The `NON_NF` entry exempting one access, most specific first; exact keys only up to `count`. */
function nonNfEntry(nonNf, used, file, fn, key) {
  const exact = nonNf.find((e) => e.scope === key);
  if (exact !== undefined && (used.get(exact) ?? 0) < exact.count) return exact;
  return (
    nonNf.find((e) => e.scope === `${file}#${fn}`) ??
    nonNf.find((e) => e.scope === file) ??
    nonNf.find((e) => e.scope.endsWith("/") && file.startsWith(e.scope))
  );
}

/**
 * @param {string} repo
 * @param {readonly WalkerEntry[]} walkers
 * @param {readonly NonNfEntry[]} nonNf
 * @returns {{ counts: Record<string, number>, unused: string[] }} violations by sorted key, and
 *   entries that exempt nothing or fewer accesses than their count
 */
export function scan(repo = DEFAULT_REPO, walkers = WALKERS, nonNf = NON_NF) {
  /** @type {Record<string, number>} */
  const counts = {};
  const used = new Map();
  for (const file of listSources(repo)) {
    if (GENERATED_PATHS.some((p) => file.startsWith(p))) continue;
    const source = readFileSync(join(repo, file), "utf8");
    if (!/\b(children|atoms|childAt|atomAt)\b/.test(source)) continue;
    for (const v of scanSource(source, file)) {
      const key = `${v.file}|${v.fn}|${v.prop}|${v.kind}`;
      const entry =
        walkers.find((w) => w.walker === file || w.walker === `${file}#${v.fn}`) ??
        nonNfEntry(nonNf, used, file, v.fn, key);
      if (entry !== undefined) {
        used.set(entry, (used.get(entry) ?? 0) + 1);
        continue;
      }
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  const unused = [
    ...walkers.filter((w) => !used.has(w)).map((w) => `WALKERS ${w.walker}: exempts nothing`),
    ...nonNf
      .filter((e) => (used.get(e) ?? 0) < (e.count ?? 1))
      .map((e) =>
        e.count === undefined
          ? `NON_NF ${e.scope}: exempts nothing`
          : `NON_NF ${e.scope}: exempts ${used.get(e) ?? 0} of count ${e.count}`,
      ),
  ];
  return {
    counts: Object.fromEntries(
      Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    unused,
  };
}

/** @returns {Record<string, number>} sorted key -> count */
export function scanTree(repo = DEFAULT_REPO, walkers = WALKERS, nonNf = NON_NF) {
  return scan(repo, walkers, nonNf).counts;
}

const packageOf = (file) => file.split("/")[1];

/** @param {Record<string, number>} counts */
export function summarize(counts) {
  const byPackage = {};
  const byFile = {};
  const byProp = {};
  const byKind = {};
  let total = 0;
  for (const [key, n] of Object.entries(counts)) {
    const [file, , prop, kind] = key.split("|");
    const pkg = packageOf(file);
    byPackage[pkg] ??= { children: 0, atoms: 0 };
    byPackage[pkg][prop] += n;
    byFile[file] ??= { children: 0, atoms: 0 };
    byFile[file][prop] += n;
    byProp[prop] = (byProp[prop] ?? 0) + n;
    byKind[`${prop}:${kind}`] = (byKind[`${prop}:${kind}`] ?? 0) + n;
    total += n;
  }
  return { total, byPackage, byFile, byProp, byKind };
}

/** Keys of one package, or all keys when `pkg` is undefined. */
export function forPackage(counts, pkg) {
  if (pkg === undefined) return counts;
  return Object.fromEntries(Object.entries(counts).filter(([key]) => packageOf(key) === pkg));
}

const row = (name, c) =>
  `  ${name.padEnd(24)} ${String(c.children).padStart(5)} ${String(c.atoms).padStart(5)}`;

function formatSummary(counts, pkg) {
  const s = summarize(counts);
  const scope = pkg === undefined ? "" : ` in ${pkg}`;
  const lines = [
    `total ${s.total}${scope} (children ${s.byProp.children ?? 0}, atoms ${s.byProp.atoms ?? 0}) in ${Object.keys(counts).length} keys`,
    "",
  ];
  if (pkg === undefined) {
    lines.push("per package (children / atoms):");
    for (const [name, c] of Object.entries(s.byPackage).sort()) lines.push(row(name, c));
  } else {
    lines.push("per file (children / atoms), largest first:");
    const files = Object.entries(s.byFile).sort(
      ([a, x], [b, y]) => y.children + y.atoms - (x.children + x.atoms) || (a < b ? -1 : 1),
    );
    for (const [file, c] of files)
      lines.push(`  ${String(c.children).padStart(5)} ${String(c.atoms).padStart(5)}  ${file}`);
  }
  lines.push("", "per access kind:");
  for (const [k, n] of Object.entries(s.byKind).sort())
    lines.push(`  ${k.padEnd(24)} ${String(n).padStart(5)}`);
  lines.push("", "keys:");
  for (const [key, n] of Object.entries(counts)) lines.push(`  ${key}: ${n}`);
  return lines.join("\n");
}

/**
 * @param {string[]} argv
 * @param {string} [repo]
 * @returns {number}
 */
export function main(
  argv = process.argv.slice(2),
  repo = DEFAULT_REPO,
  walkers = WALKERS,
  nonNf = NON_NF,
) {
  let summary = false;
  let pkg;
  let bad = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--package" && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--"))
      pkg = argv[++i];
    else if (argv[i] === "--summary") summary = true;
    else bad = true;
  }
  if (bad || (pkg !== undefined && !summary)) {
    console.error("usage: lint-nf-positional-access.mjs [--summary [--package <name>]]");
    return 2;
  }
  const malformed = [...malformedWalkers(walkers), ...malformedNonNf(nonNf)];
  if (malformed.length > 0) {
    console.error(
      "lint-nf-positional-access: WALKERS and NON_NF entries need a well-formed packages/<pkg>/ scope and a reason " +
        "(an exact key needs a positive count, other scopes none):",
    );
    for (const e of malformed) console.error(`  ${JSON.stringify(e)}`);
    return 1;
  }
  const { counts, unused } = scan(repo, walkers, nonNf);
  if (summary) {
    console.log(formatSummary(forPackage(counts, pkg), pkg));
    return 0;
  }
  let failed = false;
  if (unused.length > 0) {
    console.error("lint-nf-positional-access: stale entries; remove them or lower their count:");
    for (const u of unused) console.error(`  ${u}`);
    failed = true;
  }
  const s = summarize(counts);
  if (s.total > 0) {
    console.error(
      `lint-nf-positional-access: ${s.total} positional access(es) of NF children/atoms. Use generated ` +
        "accessors or the walker API (D6); register a whole-node walker in WALKERS or a non-NF tree in NON_NF.",
    );
    for (const [key, n] of Object.entries(counts)) console.error(`  ${key}: ${n}`);
    failed = true;
  }
  if (failed) return 1;
  console.log(
    `lint-nf-positional-access: no positional NF access (${walkers.length} walkers, ${nonNf.length} non-NF entries)`,
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
