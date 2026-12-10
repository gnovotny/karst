/** Native SSR uses the same declaration lowering and source-site conservation as DOM emission. */
import { parseSync, traverse, types as t } from "@babel/core";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import { isProjectSpecifier } from "@karst/nf-core";
import {
  authoredSiteRefKey,
  authoredSiteRosterRowsByRefV1,
  clientModuleUrl,
  ecosystemLibraryIdsFromBytes,
  libraryBindingFromBytes,
  libraryLinkRootUrls,
  libraryLinkPreloadsFromBytes,
  libraryLinkWildcardFromBytes,
  UiPlanError,
  validateAuthoredSiteRoster,
  type AuthoredSiteRoster,
  type SlotId,
} from "@karst/atlas";
import {
  ClientCompileError,
  type ClientCompiledOwnerV1,
  type EmitRevisionInput,
  type EmitRevisionOutput,
  type EmittedModule,
} from "./contracts";
import {
  acceptRestoredClientScanSessionV1,
  restoredClientScanSessionOfV1,
  clientCompileInvocationV1,
  clientCompiledOwnerCompileInputV1,
  clientCompiledOwnerLinkInputsV1,
  clientUiAuthoredOccurrencesV1,
  compileRevisionChunks,
  compiledOwnerLinkInputsV1,
  composeClientOwnerLinkInputsV1,
  clientCompiledOwnerClosureFactV1,
  emitCompiledChunks,
  isAuthenticClientCompiledOwnerV1,
  linkedClientCompositionV1,
  registerClientUiBrowserEmissionOriginV1,
  uiCompilerSourceInputIdOfRowsV1,
  uiCompilerSourceRowV1,
  type ClientCompiledOwnerLinkInputsV1,
  type ClientUiBrowserEmissionV1,
  type CompiledDeclarationChunk,
  type CompiledRevisionChunks,
  type EcosystemBundleBuilder,
  type UiCompilerSourceRowV1,
} from "./emit-revision-core";
import { foreignDefinedNamesV1 } from "./module-closure";
import {
  ClientAnalysisRestoreRejectedError,
  encodeClientChunkScanUnitV1,
  encodeClientCompileUnitV1,
  type ClientChunkScanRecordV1,
  type ClientCompileJobRecordV1,
  type ClientCompileJobRestoreV1,
  type ClientDeclarationSourceFactsV1,
  type ClientRestoreGuardV1,
} from "./compile-job-restore";
import { clientChunkScanSessionV1, type ClientChunkScanSessionV1 } from "./import-merge";
import { clientTransformPort } from "./client-transform-port";
import { ecosystemSpecifiers, SOLID_CORE } from "./ecosystem-specifiers";
import { isModuleScopeSlot } from "@karst/client-runtime/image-shared";
import { emittedModuleMatchesHashV1, retainVerifiedEmittedModuleV1 } from "./verified-module";
import { HELM_ROOT_SPECIFIER, moduleScopeEmissionForDeclaration } from "./client-input";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  ADMITTED_SERVER_OPERATION_BINDER_REFUSAL,
  HELM_PANEL_MOUNT_EXPORT,
  HELM_ROOT_SLOT_NAME,
  ISLAND_HELM_PANEL_EXPORT,
  MANAGED_ROUTER_ACTION_BINDER,
} from "@karst/client-runtime/image-shared";

/** The SSR host must supply a binder executing generic server calls with read-only Karst capabilities. */
export const UI_RENDER_READ_BINDER = "_$bindUiRenderRead" as const;

export interface NativeUiServerEmissionV1 {
  readonly sourceRosterId: string | null;
  readonly sourceInputId: string;
  readonly module: EmittedModule;
  readonly runtimeModule: EmittedModule;
  /** Shared immutable publication data; its default initializer registers namespaces per install. */
  readonly projectModule: EmittedModule;
  readonly ownerModules: ReadonlyMap<string, EmittedModule>;
  readonly entry: string;
  readonly chunks: CompiledRevisionChunks["chunks"];
  /**
   * Each owner path's share of `chunks`. An owner retained across successors keeps the identical
   * array, so a consumer may key retained per-owner work on it.
   */
  readonly ownerChunks: ReadonlyMap<string, CompiledRevisionChunks["chunks"]>;
  /** Dependency binding still belongs to image admission. These are compiler requirements. */
  readonly runtimeSpecifier: string;
}
const EMITTED = new WeakSet<NativeUiServerEmissionV1>();
/** The owner units each emission linked. */
const LINKED_UNITS = new WeakMap<NativeUiServerEmissionV1, ReadonlySet<NativeUiServerUnitV1>>();

/**
 * One source owner's native SSR compiler output. It is produced by the same
 * compiler invocation input as its DOM owner and is linked, never recompiled,
 * while that owner is retained.
 */
interface NativeUiServerUnitV1 {
  readonly path: string;
  readonly projectId: string;
  readonly libraryHash: string;
  readonly link: ClientCompiledOwnerLinkInputsV1;
  readonly renderCases: readonly string[];
  readonly rows: readonly UiCompilerSourceRowV1[];
  readonly assets: Readonly<Record<string, readonly string[]>>;
}
const OWNER_UNITS = new WeakMap<ClientCompiledOwnerV1, NativeUiServerUnitV1>();
/** The SSR compile jobs whose outputs are a unit's chunks, for the restart snapshot. */
const UNIT_COMPILE_JOBS = new WeakMap<NativeUiServerUnitV1, readonly ClientCompileJobRecordV1[]>();
const UNIT_COMPILE_SNAPSHOTS = new WeakMap<NativeUiServerUnitV1, Uint8Array | null>();
const OWNER_MODULES = new WeakMap<NativeUiServerUnitV1, Promise<EmittedModule>>();
/**
 * The restore a unit was compiled from during a restore attempt, until its owner link settles.
 * The link reads its stored scans; the caller admits its result only when the accepted server
 * artifact is reproduced.
 */
const UNIT_RESTORED_SCANS = new WeakMap<NativeUiServerUnitV1, ClientCompileJobRestoreV1>();
/** The scan records a unit's completed owner link consumed, for the restart snapshot. */
const UNIT_LINK_SCANS = new WeakMap<NativeUiServerUnitV1, readonly ClientChunkScanRecordV1[]>();
const UNIT_LINK_SCAN_SNAPSHOTS = new WeakMap<NativeUiServerUnitV1, Uint8Array>();
/**
 * The scan records each projected island module's link consumed, for the restart snapshot. A link
 * that reused its layout returns the layout's records, so an unchanged island keeps one map.
 */
const ISLAND_LINK_SCANS = new WeakMap<
  ClientUiBrowserEmissionV1,
  ReadonlyMap<string, ClientChunkScanRecordV1>
>();
/** Encoded island scan units by their records, so a flush encodes an unchanged island once. */
const ISLAND_LINK_SCAN_SNAPSHOTS = new WeakMap<
  ReadonlyMap<string, ClientChunkScanRecordV1>,
  Uint8Array
>();

/**
 * The island link's scan session under a restore guard, over the attempt's stored scans: the
 * module it links is the UI artifact's browser module, named there by the content hash of its
 * bytes (with authored source maps, the bytes name the map's hash), and the server artifact names
 * the UI artifact, so the guard's server id comparison rejects a stored scan or check that changed
 * it. A stored check can pass only a job whose module is then the accepted one, which passed it.
 * The session's scans and layouts reach the process caches only once recovery accepts the
 * attempt, so the first edit after restart finds what a cold restart leaves.
 */
function restoredIslandScanSessionV1(
  guard: ClientRestoreGuardV1 | undefined,
  restored: ReadonlyMap<string, unknown> | undefined,
): ClientChunkScanSessionV1 | undefined {
  if (guard === undefined || restored === undefined) return undefined;
  workCount("client-executor.ui-island-link.restored");
  const session = clientChunkScanSessionV1(restored);
  guard.use(() => acceptRestoredClientScanSessionV1(session));
  return session;
}
type ProjectLinkInputs = Pick<
  ReturnType<typeof composeClientOwnerLinkInputsV1>,
  "projectNamespaces" | "publication"
>;
const PROJECT_MODULES = new Map<
  string,
  Readonly<{ inputs: ProjectLinkInputs; module: Promise<EmittedModule> }>
>();
function equalProjectLinkValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        equalProjectLinkValue(Reflect.get(left, key), Reflect.get(right, key)),
    )
  );
}
function projectModuleOf(
  projectId: string,
  entry: SlotId,
  inputs: ProjectLinkInputs,
): Promise<EmittedModule> {
  const key = JSON.stringify([projectId, entry]);
  const prior = PROJECT_MODULES.get(key);
  if (prior !== undefined && equalProjectLinkValue(prior.inputs, inputs)) {
    workCount("client-executor.ui-project-link.reused");
    return prior.module;
  }
  workCount("client-executor.ui-project-link.linked");
  const module = emitCompiledChunks(
    [],
    entry,
    "./runtime.js",
    [],
    inputs.projectNamespaces,
    [],
    inputs.publication,
  ).then((result) => immutableModule(result.module));
  const retained = Object.freeze({ inputs, module });
  PROJECT_MODULES.delete(key);
  PROJECT_MODULES.set(key, retained);
  if (PROJECT_MODULES.size > 64) PROJECT_MODULES.delete(PROJECT_MODULES.keys().next().value!);
  module.catch(() => {
    if (PROJECT_MODULES.get(key) === retained) PROJECT_MODULES.delete(key);
  });
  return module;
}
/** Roster rows each owner's site tokens matched when last checked, keyed by the owner's link inputs. */
const CHECKED_TOKENS = new WeakMap<
  ClientCompiledOwnerLinkInputsV1,
  Readonly<{
    keys: readonly string[];
    rows: readonly unknown[];
  }>
>();

/** Content hashes of projected modules whose imports were already checked. */
const CHECKED_PROJECTIONS = new Set<string>();

function rememberCheckedProjection(hash: string): void {
  CHECKED_PROJECTIONS.add(hash);
  if (CHECKED_PROJECTIONS.size > 64)
    CHECKED_PROJECTIONS.delete(CHECKED_PROJECTIONS.values().next().value!);
}

/** A fresh process's state: no projected island module has been checked yet. */
export function resetUiProjectionChecksForTests(): void {
  CHECKED_PROJECTIONS.clear();
}
const PARSE_OPTIONS = {
  babelrc: false,
  configFile: false,
  parserOpts: { sourceType: "module" as const, plugins: ["jsx" as const, "typescript" as const] },
};

/**
 * What composition reads from parsed code is kept with the owner, per declaration
 * (`clientCompiledOwnerClosureFactV1`). Each is a function of the owner's compile input, so an
 * owner that was not recompiled is not parsed again, and an owner restored from the snapshot reads
 * the facts stored with its outputs.
 */
function countClosureFact(from: "derived" | "reused" | "restored", restored: { value: boolean }) {
  workCount(
    from === "derived"
      ? "client-executor.ui-closure-parse.parsed"
      : `client-executor.ui-closure-parse.${from}`,
  );
  if (from === "restored") restored.value = true;
}

/**
 * A browser module scope on an island page holds code the author must move: a binding only the
 * server reads, or a top-level effect that would run in the browser and not during the server-owned
 * part of the page.
 */
class IslandModuleScopeError extends Error {
  readonly code = "KST_ISLAND_MODULE_SCOPE_UNSUPPORTED" as const;
  readonly fault = "user" as const;
  readonly params: { readonly reason: string; readonly slot: string };
  readonly repair: {
    readonly id: "move-island-scope-code";
    readonly params: { readonly reason: string; readonly slot: string };
  };
  constructor(
    readonly reason: "unused-scope-binding" | "scope-side-effect",
    readonly slot: string,
    readonly field: string,
  ) {
    super(`KST_ISLAND_MODULE_SCOPE_UNSUPPORTED: island module scope ${slot} refused: ${reason}`);
    this.name = "IslandModuleScopeError";
    this.params = Object.freeze({ reason, slot });
    this.repair = Object.freeze({ id: "move-island-scope-code", params: this.params });
  }
}

/** Slots a compiled chunk reads through `_$ref`. */
function slotRefsOfChunkV1(
  owner: ClientCompiledOwnerV1,
  chunk: Readonly<{ slot: SlotId; code: string }>,
  restored: { value: boolean },
): readonly string[] {
  const fact = clientCompiledOwnerClosureFactV1(owner, chunk.slot, "slotRefs", () => {
    const ast = parseSync(chunk.code, PARSE_OPTIONS);
    if (ast === null) throw new UiPlanError("reference", "browser-closure.parse");
    const refs = new Set<string>();
    traverse(ast, {
      CallExpression(path) {
        if (
          t.isIdentifier(path.node.callee, { name: "_$ref" }) &&
          t.isStringLiteral(path.node.arguments[0])
        )
          refs.add(path.node.arguments[0].value);
      },
    });
    return Object.freeze([...refs]);
  });
  countClosureFact(fact.from, restored);
  return fact.value;
}

/** Whether a declaration's source has a top-level side effect, and whether it imports Router. */
function declarationSourceFactsV1(
  owner: ClientCompiledOwnerV1,
  declaration: Readonly<{ def: SlotId; source: string }>,
  restored: { value: boolean },
): ClientDeclarationSourceFactsV1 {
  const fact = clientCompiledOwnerClosureFactV1(owner, declaration.def, "source", () => {
    const ast = parseSync(declaration.source, PARSE_OPTIONS);
    const body = ast?.program.body ?? [];
    const foreign = new Set<string>();
    let importsRouter = false;
    if (ast !== null)
      traverse(ast, {
        ImportDeclaration(path) {
          if (
            path.node.importKind !== "type" &&
            path.node.specifiers.some(
              (specifier) =>
                (!t.isImportSpecifier(specifier) || specifier.importKind !== "type") &&
                path.scope.getBinding(specifier.local.name)?.referenced === true,
            )
          ) {
            foreign.add(path.node.source.value);
            if (path.node.source.value === "@solidjs/router") importsRouter = true;
          }
        },
        CallExpression(path) {
          if (t.isImport(path.node.callee) && t.isStringLiteral(path.node.arguments[0]))
            foreign.add(path.node.arguments[0].value);
        },
      });
    return Object.freeze({
      parsed: ast !== null,
      scopeSideEffect:
        ast === null ||
        ast.program.directives.some((directive) => directive.value.value === "use server") ||
        body.some(
          (statement) =>
            !t.isDeclaration(statement) ||
            (t.isImportDeclaration(statement) && statement.specifiers.length === 0) ||
            t.isExportDefaultDeclaration(statement) ||
            t.isExportAllDeclaration(statement),
        ),
      importsRouter,
      foreignSpecifiers: Object.freeze(
        ecosystemSpecifiers([...foreign].filter((specifier) => !isProjectSpecifier(specifier))),
      ),
    });
  });
  countClosureFact(fact.from, restored);
  return fact.value;
}

// The server ABI takes the original callable, unlike the browser ABI's id-only
// transport proxy. The callable still delegates to the injected admitted binder.
// A refusal is recorded at its raise site through the render's request-local sink, so an authored
// error owner that catches it cannot turn the render into a success.
const REFERENCE_RUNTIME = `import { createServerReference, withMeta } from "@solidjs/web/server-functions";
import { getRequestEvent } from "@solidjs/web";
function refuseOperation(referenceId) {
  const refusal = Object.freeze({ code: "KST_ACTION_DURING_RENDER", fault: "user", message: "Managed operation invoked during UI rendering",
    params: Object.freeze({ referenceId }),
    repair: Object.freeze({ id: "move-managed-operation-out-of-render", params: Object.freeze({ referenceId }) }) });
  const sink = getRequestEvent()?.locals?.[Symbol.for("karst.ui-render.refusal-sink.v1")];
  if (typeof sink === "function") sink(refusal);
  throw refusal;
}
export function _$createGeneratedSolidServerReference(id, transport, invoke) {
  const reference = createServerReference({ id, fn: invoke });
  if (transport !== "query") return new Proxy(reference, { apply() { return refuseOperation(id); } });
  withMeta(reference, { method: "GET" });
  return reference;
}\n`;

/** Each dynamic target is emitted as a literal dependency, never a browser URL. */
function renderCasesOf(
  revision: EmitRevisionInput,
  tables: EmitRevisionOutput["authoredImportTables"],
): readonly string[] {
  return Object.freeze(
    tables.map((table) => {
      const source = revision.authoredImportTables?.find(
        (candidate) => candidate.importer === table.importer,
      );
      if (source === undefined)
        throw new ClientCompileError(
          revision.entry,
          "specifier",
          "SSR dynamic import lost its source table",
        );
      const entries = source.entries.map((entry) => {
        const target = entry.target;
        // A captured browser callback may carry a URL without invoking it during
        // SSR. Keep that callback legal; refuse only an actual unbound server load.
        const unboundUrl =
          target.kind === "module" &&
          (/^(?:[./]|https?:)/u.test(target.specifier) || target.specifier.includes("://"));
        const expression =
          target.kind === "project-namespace"
            ? `Promise.resolve().then(() => namespaces.get(${JSON.stringify(target.namespaceId)})())`
            : `import(${JSON.stringify(target.specifier)})`;
        // An authored URL import is vendored: the worker maps the URL itself.
        if (/^https?:\/\//u.test(entry.authoredSpecifier)) {
          return `case ${JSON.stringify(entry.authoredSpecifier)}: return import(${JSON.stringify(entry.authoredSpecifier)});`;
        }
        if (unboundUrl) return `case ${JSON.stringify(entry.authoredSpecifier)}: break;`;
        return `case ${JSON.stringify(entry.authoredSpecifier)}: return ${expression};`;
      });
      return `case ${JSON.stringify(table.tableId)}: switch (request.authoredSpecifier) { ${entries.join("\n")} } break;`;
    }),
  );
}

function renderContextSource(): string {
  return `export function _$uiRenderContext(context, load) {
    const namespaces = new Map();
    const deny = binding => () => refuseOperation(binding.callableKey);
    return { ...context,
      ${ADMITTED_SERVER_OPERATION_BINDER}: binding => {
        const bind = context.${UI_RENDER_READ_BINDER};
        if (typeof bind !== "function") return () => { throw ${JSON.stringify(ADMITTED_SERVER_OPERATION_BINDER_REFUSAL)}; };
        return bind(binding);
      },
      ${MANAGED_ROUTER_ACTION_BINDER}: deny,
      _$namespace(id, factory) { namespaces.set(id, factory); context._$namespace(id, factory); },
      _$import(request) { return load(request, namespaces); }
    };
  }\n`;
}

/**
 * Freeze a module whose bytes this compiler just hashed to `hash` (a literal module hashed here or
 * an `emitCompiledChunks` result) and register it as verified: the UI plan seal
 * and publication read `hash` instead of hashing the bytes again.
 */
function immutableModule(value: EmittedModule): EmittedModule {
  const bytes = Uint8Array.from(value.bytes);
  const map = Uint8Array.from(value.map);
  // Emitter descriptors own immutable snapshots; sharing them preserves source-byte deduplication.
  const debugArtifacts = value.debugArtifacts === undefined ? undefined : [...value.debugArtifacts];
  const sourceMapWarnings = value.sourceMapWarnings?.map((warning) => {
    const params = Object.freeze({ ...warning.params });
    return Object.freeze({
      ...warning,
      params,
      repair: Object.freeze({ id: warning.repair.id, params }),
    });
  });
  const issued = Object.freeze({
    hash: value.hash,
    url: value.url,
    get bytes() {
      return Uint8Array.from(bytes);
    },
    get map() {
      return Uint8Array.from(map);
    },
    ...(debugArtifacts === undefined ? {} : { debugArtifacts: Object.freeze(debugArtifacts) }),
    ...(sourceMapWarnings === undefined
      ? {}
      : { sourceMapWarnings: Object.freeze(sourceMapWarnings) }),
  });
  retainVerifiedEmittedModuleV1(issued, bytes);
  return issued;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export function nativeUiServerEmissionV1(
  value: NativeUiServerEmissionV1,
): NativeUiServerEmissionV1 {
  if (!EMITTED.has(value))
    throw new ClientCompileError("<ui-ssr>", "jsx", "SSR projection lacks compiler provenance");
  return value;
}

/** Compile every declaration of `revision` with the native SSR backend, grouped by source owner. */
async function compileNativeUiServerUnitsV1(input: {
  readonly revision: EmitRevisionInput;
  readonly ecosystemBuilder: EcosystemBundleBuilder;
  readonly ecosystem?: EmittedModule;
  readonly compileInputOf: (path: string) => EmitRevisionInput;
  readonly restored?: ClientCompileJobRestoreV1;
}): Promise<ReadonlyMap<string, NativeUiServerUnitV1>> {
  const library = input.ecosystemBuilder.library;
  if (library === undefined || !emittedModuleMatchesHashV1(library)) {
    throw new ClientCompileError(
      "<ui-ssr>",
      "transpile",
      "SSR compilation requires the exact installed compiler library authority",
    );
  }
  const urls = new Map(
    [...SOLID_CORE, ...input.revision.foreignSpecifiers].map((specifier) => [specifier, specifier]),
  );
  const compiled = await compileRevisionChunks(
    input.revision,
    library,
    input.ecosystemBuilder,
    input.ecosystem,
    { target: "ssr", specifierUrls: urls },
    input.restored,
  );
  const assets =
    input.ecosystem === undefined || input.ecosystemBuilder.uiAssetsOf === undefined
      ? Object.freeze({})
      : await input.ecosystemBuilder.uiAssetsOf(input.ecosystem);
  const declarations = new Map(input.revision.declarations.map((row) => [row.def, row]));
  const byPath = new Map<string, CompiledDeclarationChunk[]>();
  for (const chunk of compiled.chunks) {
    const rows = byPath.get(chunk.ownerPath) ?? [];
    rows.push(chunk);
    byPath.set(chunk.ownerPath, rows);
  }
  const units = new Map<string, NativeUiServerUnitV1>();
  for (const [path, chunks] of byPath) {
    const tables = compiled.authoredImportTables.filter((table) => table.importer === path);
    const unit: NativeUiServerUnitV1 = Object.freeze({
      path,
      projectId: input.revision.projectId,
      libraryHash: library.hash,
      link: deepFreeze(
        compiledOwnerLinkInputsV1({
          chunks,
          compileInput: input.compileInputOf(path),
          authoredImportTables: tables,
        }),
      ),
      renderCases: renderCasesOf(input.revision, tables),
      rows: Object.freeze(
        chunks.map((chunk) => {
          const declaration = declarations.get(chunk.slot);
          if (declaration === undefined) {
            throw new ClientCompileError(
              chunk.slot,
              "transform",
              "SSR chunk lacks its compiler declaration",
            );
          }
          return uiCompilerSourceRowV1(declaration);
        }),
      ),
      assets,
    });
    const jobs = chunks.map((chunk) => compiled.compileJobs.get(chunk.slot));
    if (jobs.every((job) => job !== undefined)) UNIT_COMPILE_JOBS.set(unit, Object.freeze(jobs));
    if (input.restored !== undefined) UNIT_RESTORED_SCANS.set(unit, input.restored);
    units.set(path, unit);
  }
  return units;
}

/** The SSR runtime module: its source is constant, so it is encoded and hashed once. */
let SSR_RUNTIME_MODULE: EmittedModule | undefined;
function ssrRuntimeModuleV1(): EmittedModule {
  if (SSR_RUNTIME_MODULE !== undefined) return SSR_RUNTIME_MODULE;
  const bytes = new TextEncoder().encode(REFERENCE_RUNTIME + renderContextSource());
  const hash = hashCanonicalId("b3:", bytes);
  return (SSR_RUNTIME_MODULE = immutableModule({
    bytes,
    hash,
    url: clientModuleUrl(hash),
    map: new Uint8Array(),
  }));
}

/** Link owner units in canonical path order. Linking may process the complete output. */
async function linkNativeUiServerUnitsV1(input: {
  readonly units: readonly NativeUiServerUnitV1[];
  readonly entry: SlotId;
  readonly runtimeSpecifier: string;
  readonly sourceRosterId: string | null;
}): Promise<NativeUiServerEmissionV1> {
  const units = [...input.units].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const first = units[0];
  if (
    first === undefined ||
    units.some(
      (unit) => unit.projectId !== first.projectId || unit.libraryHash !== first.libraryHash,
    )
  ) {
    throw new ClientCompileError(
      input.entry,
      "closure",
      "SSR owner units disagree on compiler authority",
    );
  }
  const composition = composeClientOwnerLinkInputsV1(
    units.map((unit) => unit.link),
    input.entry,
  );
  const ownerModules = new Map<string, EmittedModule>();
  const linkChunks = units.flatMap((unit) => unit.link.chunks);
  const pending = units.map((unit) => {
    let linked = OWNER_MODULES.get(unit);
    if (linked === undefined) {
      workCount("client-executor.ui-owner-link.linked");
      const part = composeClientOwnerLinkInputsV1([unit.link], input.entry);
      const restored = UNIT_RESTORED_SCANS.get(unit);
      UNIT_RESTORED_SCANS.delete(unit);
      // A restored session's scans and layout enter the process caches with the restore's
      // outputs, once recovery accepts it (`acceptRestoredClientCompileJobsV1`).
      const scans =
        restored === undefined
          ? clientChunkScanSessionV1()
          : restoredClientScanSessionOfV1(restored);
      linked = emitCompiledChunks(
        part.emissionChunks,
        unit.link.chunks[0]!.slot,
        "./runtime.js",
        part.droppedNames,
        [],
        part.managedQueryReads,
        undefined,
        undefined,
        false,
        false,
        scans,
        undefined,
        undefined,
        undefined,
        "",
        false,
        true,
        foreignDefinedNamesV1(unit.link.chunks, linkChunks),
      ).then(
        (result) => {
          UNIT_LINK_SCANS.set(unit, Object.freeze([...scans.records.values()]));
          return immutableModule(result.module);
        },
        (cause: unknown) => {
          // Restored scans are refused on any failure, so recovery links cold and reports it.
          if (restored === undefined || cause instanceof ClientAnalysisRestoreRejectedError)
            throw cause;
          throw new ClientAnalysisRestoreRejectedError(
            "restored scans could not link the SSR owner module",
            { cause },
          );
        },
      );
      OWNER_MODULES.set(unit, linked);
      linked.catch(() => OWNER_MODULES.delete(unit));
    } else workCount("client-executor.ui-owner-link.reused");
    return linked;
  });
  for (let index = 0; index < units.length; index += 1)
    ownerModules.set(units[index]!.path, await pending[index]!);
  // Keep unchanged publication bodies out of the changing import index. The module exports
  // only frozen data and an initializer; namespace registration still runs for each install.
  const projectModule = await projectModuleOf(first.projectId, input.entry, {
    projectNamespaces: composition.projectNamespaces,
    publication: composition.publication,
  });
  const assets: Record<string, readonly string[]> = {};
  for (const unit of units)
    for (const [id, urls] of Object.entries(unit.assets)) {
      if (Object.hasOwn(assets, id) && JSON.stringify(assets[id]) !== JSON.stringify(urls)) {
        throw new ClientCompileError(
          input.entry,
          "closure",
          `SSR lazy module ${id} names two client closures`,
        );
      }
      assets[id] = urls;
    }
  const source = [
    `import { _$uiRenderContext } from "./runtime.js";`,
    ...[...ownerModules.values()].map(
      (module, index) => `import _$owner${index} from "./${module.hash.slice(3)}.js";`,
    ),
    `import _$project from "./${projectModule.hash.slice(3)}.js";`,
    `export * from "./${projectModule.hash.slice(3)}.js";`,
    `export const _$uiAssetManifest = Object.freeze(${JSON.stringify(
      Object.fromEntries(Object.entries(assets).sort(([a], [b]) => canonicalBytewiseCompare(a, b))),
    )});`,
    `export default context => {`,
    `const client = _$uiRenderContext(context, (request, namespaces) => {`,
    `switch (request.tableId) { ${units.flatMap((unit) => unit.renderCases).join("\n")} }`,
    `throw Object.freeze({ code: "KST_UI_PLAN_INVALID", fault: "system", params: { reason: "reference", field: "server-dynamic-import" }, repair: { id: "report-system-fault", params: { reason: "reference", field: "server-dynamic-import" } } });`,
    `});`,
    `const owners = [${[...ownerModules.keys()].map((_, index) => `_$owner${index}(client)`).join(", ")}];`,
    `for (const owner of owners) owner[0]();`,
    `for (const owner of owners) owner[1]();`,
    `_$project(client);`,
    `};\n`,
  ].join("\n");
  const bytes = new TextEncoder().encode(source);
  const hash = hashCanonicalId("b3:", bytes);
  const module = immutableModule({
    bytes,
    hash,
    url: clientModuleUrl(hash),
    map: new Uint8Array(),
  });
  const runtimeModule = ssrRuntimeModuleV1();
  // Each unit's link chunks are already detached and deep-frozen (`compileNativeUiServerUnitsV1`), so
  // they are the owner's data snapshot until the project service's complete-plan supplier validates the join.
  // A retained unit keeps the identical array; composition order is every scope chunk first.
  const ownerChunks = new Map(units.map((unit) => [unit.path, unit.link.chunks] as const));
  const all = [...ownerChunks.values()].flat();
  const snapshot = Object.freeze([
    ...all.filter((chunk) => isModuleScopeSlot(chunk.slot)),
    ...all.filter((chunk) => !isModuleScopeSlot(chunk.slot)),
  ]);
  const result = Object.freeze({
    module,
    runtimeModule,
    projectModule,
    ownerModules,
    entry: input.entry,
    sourceRosterId: input.sourceRosterId,
    sourceInputId: uiCompilerSourceInputIdOfRowsV1({
      projectId: first.projectId,
      sourceRosterId: input.sourceRosterId,
      entry: input.entry,
      libraryHash: first.libraryHash,
      rows: units.flatMap((unit) => unit.rows),
    }),
    chunks: snapshot,
    ownerChunks,
    runtimeSpecifier: input.runtimeSpecifier,
  });
  EMITTED.add(result);
  LINKED_UNITS.set(result, new Set(units));
  return result;
}

/**
 * Start the native SSR link of `owners`. It reads only their retained SSR units, so a caller may
 * start it before the browser module is linked and hand the pending link to
 * `composeNativeUiEmissionV1`, which accepts it only for the same owners, entry and roster.
 */
export async function startNativeUiServerLinkV1(input: {
  readonly owners: readonly ClientCompiledOwnerV1[];
  readonly entry: SlotId;
  readonly runtimeSpecifier: string;
  readonly sourceRosterId: string;
}): Promise<NativeUiServerEmissionV1> {
  return linkNativeUiServerUnitsV1({
    units: input.owners.map((owner) => {
      const unit = OWNER_UNITS.get(owner);
      if (unit === undefined)
        throw new ClientCompileError(
          "<ui-plan>",
          "closure",
          "UI composition requires retained SSR output for every owner",
        );
      return unit;
    }),
    entry: input.entry,
    runtimeSpecifier: input.runtimeSpecifier,
    sourceRosterId: input.sourceRosterId,
  });
}

/**
 * Compile the native SSR projection of the exact compiler invocation that
 * produced `owners`, and retain it beside each DOM owner. This produces
 * executable bytes, not a render grant: the project service joins the emitted site
 * tokens to its placement plan before a renderer sees them.
 */
export async function attachNativeUiServerUnitsV1(input: {
  readonly revision: EmitRevisionInput;
  readonly owners: readonly ClientCompiledOwnerV1[];
  readonly ecosystemBuilder: EcosystemBundleBuilder;
  readonly ecosystem?: EmittedModule;
  /**
   * Restart snapshot outputs; a job whose exact input has one is not compiled. The caller admits
   * what links from them only when the accepted server artifact is reproduced.
   */
  readonly restored?: ClientCompileJobRestoreV1;
}): Promise<void> {
  const invocation = clientCompileInvocationV1(input.revision);
  const owners = new Map<string, ClientCompiledOwnerV1>();
  for (const owner of input.owners) {
    const compile = clientCompiledOwnerCompileInputV1(owner);
    if (
      !isAuthenticClientCompiledOwnerV1(owner) ||
      compile?.invocation !== invocation ||
      owners.has(owner.path)
    ) {
      throw new ClientCompileError(
        input.revision.entry,
        "closure",
        "SSR owner units require the exact DOM compiler invocation",
      );
    }
    owners.set(owner.path, owner);
  }
  const units = await compileNativeUiServerUnitsV1({
    revision: input.revision,
    ecosystemBuilder: input.ecosystemBuilder,
    ...(input.ecosystem === undefined ? {} : { ecosystem: input.ecosystem }),
    ...(input.restored === undefined ? {} : { restored: input.restored }),
    compileInputOf: (path) => {
      const owner = owners.get(path);
      if (owner === undefined) {
        throw new ClientCompileError(
          input.revision.entry,
          "closure",
          `SSR owner ${JSON.stringify(path)} has no DOM owner`,
        );
      }
      return clientCompiledOwnerCompileInputV1(owner)!.compileInput;
    },
  });
  for (const [path, owner] of owners) {
    const unit = units.get(path);
    if (unit === undefined || OWNER_UNITS.has(owner)) {
      throw new ClientCompileError(
        input.revision.entry,
        "closure",
        `DOM owner ${JSON.stringify(path)} lacks one SSR unit`,
      );
    }
    OWNER_UNITS.set(owner, unit);
  }
}

/** Whether a retained DOM owner carries its SSR compiler output. */
export function hasNativeUiServerUnitV1(owner: ClientCompiledOwnerV1): boolean {
  return OWNER_UNITS.has(owner);
}

/**
 * The restart snapshot unit of a DOM owner's SSR compiler output (its SSR compile jobs and
 * outputs), or undefined when the owner has none or it cannot be restored.
 */
export function nativeUiServerCompileUnitV1(owner: ClientCompiledOwnerV1): Uint8Array | undefined {
  const unit = OWNER_UNITS.get(owner);
  if (unit === undefined) return undefined;
  let bytes = UNIT_COMPILE_SNAPSHOTS.get(unit);
  if (bytes === undefined) {
    const jobs = UNIT_COMPILE_JOBS.get(unit);
    bytes = jobs === undefined ? null : (encodeClientCompileUnitV1(jobs) ?? null);
    UNIT_COMPILE_SNAPSHOTS.set(unit, bytes);
  }
  return bytes ?? undefined;
}

/**
 * The restart snapshot unit of the scans a DOM owner's SSR owner link consumed, or undefined
 * before that link completes.
 */
export function nativeUiServerLinkScanUnitV1(owner: ClientCompiledOwnerV1): Uint8Array | undefined {
  const unit = OWNER_UNITS.get(owner);
  if (unit === undefined) return undefined;
  let bytes = UNIT_LINK_SCAN_SNAPSHOTS.get(unit);
  if (bytes === undefined) {
    const records = UNIT_LINK_SCANS.get(unit);
    if (records === undefined) return undefined;
    bytes = encodeClientChunkScanUnitV1(records);
    UNIT_LINK_SCAN_SNAPSHOTS.set(unit, bytes);
    UNIT_LINK_SCANS.delete(unit);
  }
  return bytes;
}

/**
 * Compose both UI projections from one complete set of authenticated owners.
 * `browser.cold` must be this linker's composition of exactly `owners`; the
 * native SSR module links their retained SSR units. Only linking runs here.
 */
export async function composeNativeUiEmissionV1(input: {
  readonly owners: readonly ClientCompiledOwnerV1[];
  readonly entry: SlotId;
  readonly entryCarrier: SlotId;
  readonly sourceRoster: AuthoredSiteRoster;
  readonly browser: Omit<ClientUiBrowserEmissionV1, "cold"> & { readonly cold?: EmittedModule };
  readonly runtimeSpecifier: string;
  /** Same admitted partition and exact-closure authority used to compile the retained owners. */
  readonly ecosystemBuilder?: EcosystemBundleBuilder;
  /** A link of the same owners started by `startNativeUiServerLinkV1`; absent links here. */
  readonly serverLink?: Promise<NativeUiServerEmissionV1>;
  readonly authoredSourceMaps?: boolean;
  readonly sourceOrigins?: EmitRevisionInput["sourceOrigins"];
  readonly generatedSourceSlots?: EmitRevisionInput["generatedSourceSlots"];
  readonly projectId?: string;
  /** Island client owners after handoff. Absent retains the whole-root projection. */
  readonly clientDeclarationSlots?: readonly SlotId[];
  readonly serverOwnedDeclarationSlots?: readonly SlotId[];
  /**
   * A restart restore attempt's guard: the projected island module's import check is skipped, and
   * its link reads `restoredScans`.
   */
  readonly restoreGuard?: ClientRestoreGuardV1;
  /** The attempt's stored chunk scans and merged-module checks; read only under `restoreGuard`. */
  readonly restoredScans?: ReadonlyMap<string, unknown>;
}): Promise<Readonly<{ browser: ClientUiBrowserEmissionV1; server: NativeUiServerEmissionV1 }>> {
  const refuse = (message: string): never => {
    throw new ClientCompileError("<ui-plan>", "closure", message);
  };
  // The link recipe takes owners in canonical path order, as the DOM materializer and the SSR
  // linker sort them: the island module's bytes, which the UI artifact names, follow this order.
  const owners = [...input.owners].sort((left, right) =>
    canonicalBytewiseCompare(left.path, right.path),
  );
  const units = owners.map((owner) => {
    const unit = OWNER_UNITS.get(owner);
    if (
      !isAuthenticClientCompiledOwnerV1(owner) ||
      unit === undefined ||
      unit.path !== owner.path
    ) {
      return refuse("UI composition requires retained SSR output for every owner");
    }
    return unit;
  });
  const linked =
    input.browser.cold === undefined ? undefined : linkedClientCompositionV1(input.browser.cold);
  if (
    input.browser.cold !== undefined &&
    (linked === undefined ||
      linked.owners.size !== owners.length ||
      owners.some((owner) => !linked.owners.has(owner)) ||
      linked.entry !== input.entry ||
      linked.entryCarrier !== input.entryCarrier ||
      linked.libraryUrl !== input.browser.library.url)
  )
    refuse("browser module is not the link composition of the supplied owners");
  if (input.browser.cold === undefined && input.clientDeclarationSlots === undefined) {
    refuse("a whole-root publication requires its complete browser module");
  }
  const modules = [
    input.browser.library,
    ...(input.browser.ecosystem === undefined ? [] : [input.browser.ecosystem]),
    ...input.browser.dynamicModules,
  ];
  if (modules.some((module) => !emittedModuleMatchesHashV1(module))) {
    refuse("browser module bytes differ from their content identity");
  }
  const links = owners.map(clientCompiledOwnerLinkInputsV1);
  const referenced = new Set(
    links.flatMap((link) =>
      link.authoredImportTables.flatMap((table) =>
        table.entries.flatMap((entry) =>
          entry.target.kind === "module" ? [entry.target.ref.hash] : [],
        ),
      ),
    ),
  );
  const supplied = new Set(modules.map((module) => module.hash));
  if (
    [...referenced].some((hash) => !supplied.has(hash)) ||
    input.browser.dynamicModules.some((module) => !referenced.has(module.hash))
  ) {
    refuse("browser dynamic modules differ from the owners' import tables");
  }
  if (units.some((unit) => unit.libraryHash !== input.browser.library.hash)) {
    refuse("SSR owner units were compiled against another library");
  }
  // Retained owners carry head-independent refs. Bind every emitted token to
  // the supplied successor roster before any origin names that roster. An owner
  // whose tokens match the identical roster rows it matched before was already
  // checked; only a changed owner, or one whose rows changed, compares rows.
  const roster = validateAuthoredSiteRoster(input.sourceRoster);
  const rows = authoredSiteRosterRowsByRefV1(roster);
  for (const link of [...links, ...units.map((unit) => unit.link)]) {
    const checked = CHECKED_TOKENS.get(link);
    if (
      checked !== undefined &&
      checked.keys.every((key, index) => rows.get(key) === checked.rows[index])
    ) {
      workCount("client-executor.ui-token-check.reused");
      continue;
    }
    workCount("client-executor.ui-token-check.checked");
    const keys: string[] = [];
    const matched: unknown[] = [];
    for (const chunk of link.chunks) {
      for (const token of chunk.authoredSiteBindings) {
        const key = authoredSiteRefKey(token.ref);
        const row = rows.get(key);
        if (
          row?.kind !== "element" ||
          row.contentId !== token.contentId ||
          JSON.stringify(row.head) !== JSON.stringify(token.head)
        ) {
          refuse("retained UI owner token is absent from the successor roster");
        }
        keys.push(key);
        matched.push(row);
      }
    }
    CHECKED_TOKENS.set(
      link,
      Object.freeze({ keys: Object.freeze(keys), rows: Object.freeze(matched) }),
    );
  }
  const server =
    input.serverLink === undefined
      ? await linkNativeUiServerUnitsV1({
          units,
          entry: input.entry,
          runtimeSpecifier: input.runtimeSpecifier,
          sourceRosterId: roster.rosterId,
        })
      : await input.serverLink;
  const linkedUnits = LINKED_UNITS.get(server);
  if (
    linkedUnits === undefined ||
    linkedUnits.size !== units.length ||
    units.some((unit) => !linkedUnits.has(unit)) ||
    server.entry !== input.entry ||
    server.runtimeSpecifier !== input.runtimeSpecifier ||
    server.sourceRosterId !== roster.rosterId
  ) {
    refuse("SSR link is not the composition of the supplied owners");
  }
  const domChunks = links.flatMap((link) => link.chunks);
  const selectedSlots =
    input.clientDeclarationSlots === undefined
      ? new Set(domChunks.map((chunk) => chunk.slot))
      : new Set(input.clientDeclarationSlots);
  const chunksBySlot = new Map(domChunks.map((chunk) => [chunk.slot, chunk]));
  const ownerOfSlot = new Map(
    links.flatMap((link, index) => link.chunks.map((chunk) => [chunk.slot, owners[index]!])),
  );
  // Set once a closure fact stored in the snapshot is read: a refusal after it may come from a
  // wrong stored fact, so it refuses the restore and recovery composes cold.
  const restoredFacts = { value: false };
  const projectionRefuse = (
    field: string,
    refusal: Error = new UiPlanError("reference", field),
  ): never => {
    if (restoredFacts.value) {
      throw new ClientAnalysisRestoreRejectedError(
        "restored closure facts refused the island projection",
        { cause: refusal },
      );
    }
    throw refusal;
  };
  if ([...selectedSlots].some((slot) => !chunksBySlot.has(slot)))
    projectionRefuse("browser-closure.absent-declaration");
  if (input.clientDeclarationSlots !== undefined) {
    const serverOnlySlots = new Set(input.serverOwnedDeclarationSlots ?? []);
    if ([...serverOnlySlots].some((slot) => !chunksBySlot.has(slot) || selectedSlots.has(slot))) {
      projectionRefuse("browser-closure.overlap");
    }
    const declarations = new Map(
      owners.flatMap((owner) =>
        clientCompiledOwnerCompileInputV1(owner)!.compileInput.declarations.map(
          (row) => [row.def, row] as const,
        ),
      ),
    );
    // A load read needs only the scope's statements and effect imports. A file with no scope code
    // has no chunk. On a page with server-owned components a scope with neither is not shipped for
    // it; a whole-page document ships it as CSR does.
    const loadSelects = (scope: string): boolean => {
      if (!chunksBySlot.has(scope)) return false;
      if (serverOnlySlots.size === 0) return true;
      const declaration = declarations.get(scope as SlotId)!;
      return (
        declarationSourceFactsV1(ownerOfSlot.get(scope)!, declaration, restoredFacts)
          .scopeSideEffect ||
        moduleScopeEmissionForDeclaration(declaration)?.reads.some((read) => read.load === true) ===
          true
      );
    };
    const pending = [...selectedSlots];
    while (pending.length > 0) {
      const slot = pending.pop()!;
      const chunk = chunksBySlot.get(slot)!;
      const loadReads = new Set<string>(
        moduleScopeEmissionForDeclaration(declarations.get(slot)!)?.reads.flatMap((read) =>
          read.load === true ? [read.slot] : [],
        ),
      );
      for (const ref of slotRefsOfChunkV1(ownerOfSlot.get(slot)!, chunk, restoredFacts)) {
        if (loadReads.has(ref) && !loadSelects(ref)) continue;
        if (!chunksBySlot.has(ref)) projectionRefuse(`browser-closure.absent-slot:${ref}`);
        if (serverOnlySlots.has(ref)) projectionRefuse(`browser-closure.server-slot:${ref}`);
        if (!selectedSlots.has(ref)) {
          selectedSlots.add(ref);
          pending.push(ref);
        }
      }
    }
    // The compiler groups a file's module declarations in one scope chunk, and
    // server-owned components stay in their own slots. A selected scope chunk is
    // admitted only when every binding in it is read by a selected client slot
    // and its initializer has no unproved side effect, so no server-only body
    // reaches the browser even when the file also holds server-owned components.
    // A whole-page client document (nothing server-owned) ships every module to
    // the browser exactly as CSR does from the same source, so its scope chunks
    // are admitted as CSR admits them.
    const neededScopeNames = new Map<SlotId, Set<string>>();
    for (const slot of selectedSlots) {
      for (const read of moduleScopeEmissionForDeclaration(declarations.get(slot)!)?.reads ?? []) {
        const names = neededScopeNames.get(read.slot) ?? new Set<string>();
        for (const name of read.names) names.add(name);
        neededScopeNames.set(read.slot, names);
      }
    }
    if (serverOnlySlots.size !== 0)
      for (const slot of selectedSlots)
        if (slot.endsWith("#<module-scope>")) {
          const declaration = declarations.get(slot);
          const scope =
            declaration === undefined ? undefined : moduleScopeEmissionForDeclaration(declaration);
          if (scope === undefined || declaration === undefined) {
            throw new UiPlanError("reference", `browser-closure.scope-proof:${slot}`);
          }
          const needed = neededScopeNames.get(slot) ?? new Set<string>();
          const reason = scope.recordNames.some((row) => !needed.has(row.emitted))
            ? "unused-scope-binding"
            : declarationSourceFactsV1(ownerOfSlot.get(slot)!, declaration, restoredFacts)
                  .scopeSideEffect
              ? "scope-side-effect"
              : undefined;
          if (reason !== undefined) {
            const field = `browser-closure.${reason}:${slot}`;
            projectionRefuse(field, new IslandModuleScopeError(reason, slot, field));
          }
        }
  }
  const projectedComposition =
    input.clientDeclarationSlots === undefined
      ? undefined
      : composeClientOwnerLinkInputsV1(links, input.entry);
  const selectedPaths = new Set(
    domChunks.filter((chunk) => selectedSlots.has(chunk.slot)).map((chunk) => chunk.ownerPath),
  );
  const selectedTables = links
    .flatMap((link) => link.authoredImportTables)
    .filter((table) => selectedPaths.has(table.importer));
  if (
    projectedComposition !== undefined &&
    selectedTables.some((table) =>
      domChunks.some(
        (chunk) =>
          chunk.ownerPath === table.importer &&
          input.serverOwnedDeclarationSlots?.includes(chunk.slot),
      ),
    )
  ) {
    projectionRefuse("browser-closure.mixed-dynamic-import");
  }
  if (
    projectedComposition !== undefined &&
    selectedTables.some((table) =>
      table.entries.some((entry) => entry.target.kind === "project-namespace"),
    )
  ) {
    projectionRefuse("browser-closure.project-namespace");
  }
  const selectedDynamicHashes = new Set(
    selectedTables.flatMap((table) =>
      table.entries.flatMap((entry) =>
        entry.target.kind === "module" ? [entry.target.ref.hash] : [],
      ),
    ),
  );
  const selectedForeign = new Set<string>();
  let selectedRouterImport = false;
  for (const owner of owners)
    for (const declaration of clientCompiledOwnerCompileInputV1(owner)!.compileInput.declarations) {
      if (!selectedSlots.has(declaration.def)) continue;
      const facts = declarationSourceFactsV1(owner, declaration, restoredFacts);
      if (!facts.parsed) projectionRefuse("browser-closure.declaration-parse");
      for (const specifier of facts.foreignSpecifiers) selectedForeign.add(specifier);
      selectedRouterImport ||= facts.importsRouter;
    }
  const allForeign = new Set(
    ecosystemSpecifiers(
      owners.flatMap(
        (owner) => clientCompiledOwnerCompileInputV1(owner)!.compileInput.foreignSpecifiers,
      ),
    ),
  );
  // An island projection leaves the generated Helm root on the server; its specifier reaches
  // the browser only through the panel re-export below, never through a selected island.
  const rootSelected = selectedSlots.has(input.entry);
  const generatedServerHelm =
    !rootSelected &&
    owners.some((owner) => {
      const compile = clientCompiledOwnerCompileInputV1(owner)!.compileInput;
      return (
        input.entry === `${compile.projectId}#${HELM_ROOT_SLOT_NAME}` &&
        compile.declarations.some(
          (row) => row.def === input.entry && row.placement === "initializer",
        )
      );
    });
  // Each selected owner retains the complete invocation import roster. Remove only
  // the authenticated generated root's reserved import from this island selection;
  // the panel below still uses the exact retained ecosystem module and namespace.
  if (generatedServerHelm) selectedForeign.delete(HELM_ROOT_SPECIFIER);
  // The retained island's Router imports use the ecosystem module, not the
  // client runtime library. Re-export the provider API from that exact module
  // so the Frame claim and authored hooks share one RouterContext instance.
  // Only islands that import Router get it: its presence selects the island root
  // Frame inside an island Router.
  // A cold owner retains the complete invocation import roster; an addressed
  // owner retains its own roster. Select the provider from the actual admitted
  // declarations so both paths make the same choice.
  const islandRouter = projectedComposition !== undefined && selectedRouterImport;
  // A levelled document builds the per-level browser Router from the same module, so a project
  // that routes carries it as one separate export even when no island imports
  // Router; a single-root-Frame island document never reads it.
  const levelRouter = projectedComposition !== undefined && allForeign.has("@solidjs/router");
  // An island document (its generated Helm root is not in the browser
  // projection) never boots that root, so the projection re-exports the ecosystem module's panel
  // mount for the island runtime. A whole-root document's root renders the panel itself.
  const helmPanel =
    projectedComposition !== undefined &&
    allForeign.has(HELM_ROOT_SPECIFIER) &&
    generatedServerHelm;
  if (levelRouter) selectedForeign.add("@solidjs/router");
  if (helmPanel) selectedForeign.add(HELM_ROOT_SPECIFIER);
  let selectedEcosystem = input.browser.ecosystem;
  if (projectedComposition !== undefined) {
    if (selectedForeign.size === 0 && input.browser.ecosystem === undefined)
      selectedEcosystem = undefined;
    else {
      const builder = input.ecosystemBuilder;
      if (builder?.libraryModulesOf === undefined)
        projectionRefuse("browser-closure.library-authority");
      const original = input.browser.ecosystem;
      if (original === undefined) projectionRefuse("browser-closure.library-link");
      selectedEcosystem = await builder!({
        specifiers: [...selectedForeign].sort(),
        dev: false,
        libraryUrl: input.browser.library.url,
        libraryHash: input.browser.library.hash,
        // The selection binds the revision link's extension, whose roots its own roster may not import.
        extensionImports: libraryLinkWildcardFromBytes(original!.bytes),
      });
      const before = libraryBindingFromBytes(original!.bytes);
      const after = libraryBindingFromBytes(selectedEcosystem.bytes);
      if (
        before === undefined ||
        after === undefined ||
        before.partition !== after.partition ||
        (before.extension !== undefined &&
          after.extension !== undefined &&
          before.extension !== after.extension)
      ) {
        projectionRefuse("browser-closure.library-binding");
      }
      const ids = ecosystemLibraryIdsFromBytes(selectedEcosystem.bytes);
      if (
        Object.keys(ids).length !== selectedForeign.size ||
        [...selectedForeign].some((specifier) => ids[specifier] === undefined)
      ) {
        projectionRefuse("browser-closure.library-roots");
      }
      const closure = new Map(
        (await builder!.libraryModulesOf!(selectedEcosystem)).map((module) => [module.url, module]),
      );
      const roots = libraryLinkRootUrls(selectedEcosystem.bytes);
      if (
        roots === undefined ||
        [...roots.values()].some((url) => !closure.has(url)) ||
        libraryLinkPreloadsFromBytes(selectedEcosystem.bytes).some(
          (ref) => closure.get(ref.url)?.hash !== ref.hash,
        )
      ) {
        projectionRefuse("browser-closure.library-closure");
      }
    }
  }
  const selectedRootUrls =
    selectedEcosystem === undefined ? undefined : libraryLinkRootUrls(selectedEcosystem.bytes);
  const helmPanelSource = (): string => {
    const url = selectedRootUrls?.get(HELM_ROOT_SPECIFIER);
    if (url === undefined) return projectionRefuse("browser-closure.helm-module");
    return `\nexport { ${HELM_PANEL_MOUNT_EXPORT} as ${ISLAND_HELM_PANEL_EXPORT} } from ${JSON.stringify(url)};\n`;
  };
  const routerSource = !levelRouter
    ? ""
    : (() => {
        const routerUrl = selectedRootUrls?.get("@solidjs/router");
        if (routerUrl === undefined) return projectionRefuse("browser-closure.router-module");
        return (
          (islandRouter
            ? `\nexport { createRouter as _$karstCreateUiRouter, defineRoutes as _$karstDefineUiRoutes, ` +
              `browserHistory as _$karstUiBrowserHistory, createBeforeLeave as _$karstUiCreateBeforeLeave } ` +
              `from ${JSON.stringify(routerUrl)};\n`
            : "\n") +
          `import { createRouter as _$karstUiLevel0, defineRoutes as _$karstUiLevel1, ` +
          `browserHistory as _$karstUiLevel2, createBeforeLeave as _$karstUiLevel3, ` +
          // Router's branded level component; the island runtime installs its Karst render on it.
          `serverRouteComponent as _$karstUiLevel4 } from ${JSON.stringify(routerUrl)};\n` +
          `export const _$karstUiLevelRouter = Object.freeze({ createRouter: _$karstUiLevel0, ` +
          `defineRoutes: _$karstUiLevel1, browserHistory: _$karstUiLevel2, createBeforeLeave: _$karstUiLevel3, ` +
          `serverRouteComponent: _$karstUiLevel4 });\n`
        );
      })();
  const syntheticSuffix = routerSource + (helmPanel ? helmPanelSource() : "");
  const selectedEmissionChunks = projectedComposition?.emissionChunks.filter((chunk) =>
    selectedSlots.has(chunk.slot),
  );
  const restoredIslandScans =
    projectedComposition === undefined || selectedSlots.size === 0
      ? undefined
      : restoredIslandScanSessionV1(input.restoreGuard, input.restoredScans);
  let islandRecords: ReadonlyMap<string, ClientChunkScanRecordV1> | undefined;
  const projectedModule =
    projectedComposition === undefined
      ? input.browser.cold!
      : selectedSlots.size === 0
        ? (() => {
            const bytes = new TextEncoder().encode(
              "export default (_client) => {};\n" + syntheticSuffix,
            );
            const hash = hashCanonicalId("b3:", bytes);
            return immutableModule({
              bytes,
              hash,
              url: clientModuleUrl(hash),
              map: new Uint8Array(),
            });
          })()
        : await (async () => {
            const linked = await emitCompiledChunks(
              selectedEmissionChunks!,
              input.entry,
              input.browser.library.url,
              projectedComposition.droppedNames,
              [],
              projectedComposition.managedQueryReads.filter((read) =>
                selectedSlots.has(read.ownerSlot),
              ),
              projectedComposition.publication,
              undefined,
              false,
              // Shared imports also name bindings of unselected declarations.
              true,
              restoredIslandScans,
              input.sourceOrigins,
              input.projectId,
              input.generatedSourceSlots,
              syntheticSuffix,
              input.authoredSourceMaps === true,
              false,
              // The island shares no scope with unselected declarations of its files.
              foreignDefinedNamesV1(selectedEmissionChunks!, projectedComposition.emissionChunks),
            );
            islandRecords = linked.records;
            return immutableModule(linked.module);
          })();
  if (projectedComposition !== undefined && CHECKED_PROJECTIONS.has(projectedModule.hash)) {
    workCount("client-executor.ui-projection-check.reused");
  } else if (projectedComposition !== undefined && input.restoreGuard !== undefined) {
    // The check reads only the module's bytes. The UI artifact names this module by the content
    // hash of its bytes and the server artifact names the UI artifact, so the guard's server id
    // comparison proves them the accepted island module's, which passed this check. The hash
    // counts as checked only once recovery accepts the attempt.
    workCount("client-executor.ui-projection-check.skipped");
    const hash = projectedModule.hash;
    input.restoreGuard.use(() => rememberCheckedProjection(hash));
  } else if (projectedComposition !== undefined) {
    workCount("client-executor.ui-projection-check.checked");
    // On the transform port: the gate's thread is the edit's bottleneck, the worker mostly idle.
    const checked = await clientTransformPort().run("checkProjectedModule", {
      code: new TextDecoder().decode(projectedModule.bytes),
    });
    if (checked.kind === "unparsed") projectionRefuse("browser-closure.projected-parse");
    if (checked.kind === "unused-import") projectionRefuse("browser-closure.unused-import");
    // The check reads the module's bytes only, so the same bytes pass again.
    rememberCheckedProjection(projectedModule.hash);
  }
  // The DOM side derives its source selection from its own owners' compile
  // inputs; the seal requires it to equal the SSR units' selection.
  const domRows = owners.flatMap((owner, index) => {
    const compileInput = clientCompiledOwnerCompileInputV1(owner)?.compileInput;
    const declarations = new Map(compileInput?.declarations.map((row) => [row.def, row]));
    return links[index]!.chunks.map((chunk) => {
      const declaration = declarations.get(chunk.slot);
      return declaration === undefined
        ? refuse("DOM owner chunk lacks its compiler declaration")
        : uiCompilerSourceRowV1(declaration);
    });
  });
  const projectIds = new Set(
    owners.map((owner) => clientCompiledOwnerCompileInputV1(owner)!.compileInput.projectId),
  );
  if (projectIds.size !== 1) refuse("DOM owners disagree on their project");
  const browser: ClientUiBrowserEmissionV1 = Object.freeze({
    cold: projectedModule,
    library: input.browser.library,
    ecosystem: selectedEcosystem,
    dynamicModules: Object.freeze(
      input.browser.dynamicModules.filter(
        (module) => projectedComposition === undefined || selectedDynamicHashes.has(module.hash),
      ),
    ),
  });
  registerClientUiBrowserEmissionOriginV1(browser, {
    sourceRosterId: roster.rosterId,
    sourceInputId: uiCompilerSourceInputIdOfRowsV1({
      projectId: [...projectIds][0]!,
      sourceRosterId: roster.rosterId,
      entry: input.entry,
      libraryHash: input.browser.library.hash,
      rows: domRows,
    }),
    entry: input.entry,
    declarationSlots: Object.freeze([...selectedSlots].sort(canonicalBytewiseCompare)),
    coldHash: projectedModule.hash,
    libraryHash: input.browser.library.hash,
    authoredOccurrences: clientUiAuthoredOccurrencesV1(
      domChunks.filter((chunk) => selectedSlots.has(chunk.slot)),
    ),
  });
  if (islandRecords !== undefined) ISLAND_LINK_SCANS.set(browser, islandRecords);
  return Object.freeze({ browser, server });
}

/**
 * The restart snapshot unit of the scans and checks the link of `browser`'s projected island
 * module consumed, or undefined when `browser` projects no linked island.
 */
export function nativeUiIslandLinkScanUnitV1(
  browser: ClientUiBrowserEmissionV1,
): Uint8Array | undefined {
  const records = ISLAND_LINK_SCANS.get(browser);
  if (records === undefined) return undefined;
  let bytes = ISLAND_LINK_SCAN_SNAPSHOTS.get(records);
  if (bytes === undefined) {
    bytes = encodeClientChunkScanUnitV1(records.values());
    ISLAND_LINK_SCAN_SNAPSHOTS.set(records, bytes);
  }
  return bytes;
}
