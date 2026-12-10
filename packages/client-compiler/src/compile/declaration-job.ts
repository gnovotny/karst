import { resolve } from "node:path";

import { transformSync, types as t, type NodePath, type TransformOptions } from "@babel/core";
import { exactStartNfIdLookup, type SlotId } from "@karst/atlas";
import type { AttachmentHostBindingsV1 } from "@karst/nf-core";

import {
  ClientCompileError,
  ClientDuplicateBindingError,
  type AuthoredSiteEmissionInputV1,
  type AuthoredStatementEmissionInputV1,
  type DroppedName,
  type ManagedQueryReadPlan,
  type NativeRouterQueryStub,
  type NfIdLookup,
  type NfIdRecord,
  type TransformInput,
  type TransformOutput,
  type TrackingEmissionPlanV1,
  type ClientSourceMapWarningV1,
} from "./contracts";
import {
  emitAttachmentHooks,
  type AttachmentEmissionPlanV1,
  type AttachmentSupportTableV1,
} from "./attachment-hooks";
import { emitSsrTrackingScopes, emitTrackingRegistrations } from "./tracking-hooks";
import { declarationTag, tagProgramScope } from "./declaration-tag";
import { transformDeclaration } from "./identity-transform";
import { JSX_BACKEND_PLUGINS, TSX_DECLARE_FIELDS_PRESETS, TSX_PRESETS } from "./jsx-backend";
import {
  applyNameRemapWithMap,
  assertNoDroppedNamesReferenced,
  renameProjectReads,
} from "./module-closure";
import { moduleScopeReadStatements, rewriteLiveScopeReferences } from "./module-scope-record";
import { collectBoundNames, pickOccupiedLocal } from "./occupancy";
import { observeCompiledDeclaration, type SiteObservation } from "./site-observation";
import { rewriteSpecifiers } from "./specifier-rewrite";
import { canonicalSourceKeyV1 } from "./source-map";
import { isModuleScopeSlot } from "@karst/client-runtime/image-shared";

const NF_ID_TABLES = new WeakMap<NfIdLookup, readonly NfIdRecord[]>();

/**
 * The one way to build a declaration's `nfIdOf` from printer records. The
 * table, not the function, crosses a worker boundary; `nfIdTableOf` recovers
 * it, so the lookup and the table cannot disagree.
 */
export function nfIdLookupOfTable(table: readonly NfIdRecord[]): NfIdLookup {
  // A frozen copy: the recovered table is exactly the one the lookup answers from.
  const frozen = Object.freeze(
    table.map(({ id, startLine, startColumn }) => Object.freeze({ id, startLine, startColumn })),
  );
  const lookup: NfIdLookup = exactStartNfIdLookup(frozen);
  NF_ID_TABLES.set(lookup, frozen);
  return lookup;
}

/** The table a lookup was built from; undefined for any other function. */
export function nfIdTableOf(lookup: NfIdLookup): readonly NfIdRecord[] | undefined {
  return NF_ID_TABLES.get(lookup);
}

/** Main-thread module-scope emission facts of one declaration, as data. */
interface DeclarationModuleScopeV1 {
  readonly reads: readonly Readonly<{
    slot: SlotId;
    names: readonly string[];
    live: readonly string[];
  }>[];
  readonly recordNames: readonly Readonly<{ authored: string; emitted: string; live: boolean }>[];
  /** Components this declaration calls directly; a link fact the transform does not read. */
  readonly calls?: readonly SlotId[];
  /**
   * A file-pages Router initializer: its deferred wrapper also forwards the
   * Router's `routes` and `config`, which the server render reads for route levels.
   */
  readonly fileRouter?: true;
}

/** Identity-transform inputs of one declaration. Every field is structured-clone data. */
export interface ObserveDeclarationJobV1 {
  readonly def: SlotId;
  readonly source: string;
  readonly placement: "entry" | "scope" | "initializer" | undefined;
  /**
   * Exact-start printer records. Production declarations always carry a table
   * (`nfIdLookupOfTable`). A bare function is accepted for test fixtures that
   * hand-write `nfIdOf`: only the in-process port runs it, and the clone codec
   * refuses it with a coded fault.
   */
  readonly nfIdTable: readonly NfIdRecord[] | NfIdLookup;
  readonly authoredSites: readonly AuthoredSiteEmissionInputV1[] | undefined;
  readonly authoredStatements: readonly AuthoredStatementEmissionInputV1[] | undefined;
  readonly slotIds: ReadonlySet<SlotId>;
  readonly fileRemap: ReadonlyMap<string, string> | undefined;
  readonly wrapRemap: ReadonlyMap<string, string> | undefined;
  /** This file's project component names and their slots; absent when it names none. */
  readonly componentRefs?: ReadonlyMap<string, SlotId>;
  /** This file's function slot body names and their slots; absent when it names none. */
  readonly functionRefs?: ReadonlyMap<string, SlotId>;
  /** This declaration's managed reads; absent when it has none. */
  readonly managedQueryReads?: readonly ManagedQueryReadPlan[];
  readonly moduleScope: DeclarationModuleScopeV1 | undefined;
}

/** One declaration's whole Babel pipeline: identity transform through site observation. */
export interface CompileDeclarationJobV1 extends ObserveDeclarationJobV1 {
  readonly nativeRouterQueryStubs: readonly NativeRouterQueryStub[];
  readonly fileDrops: readonly DroppedName[];
  readonly urls: ReadonlyMap<string, string>;
  /**
   * Specifier to the only names an import of it may take: a held root of the library partition
   * Absent when no linked specifier is limited.
   */
  readonly limits?: ReadonlyMap<string, readonly string[]>;
  readonly authoredImportTableId: string | undefined;
  readonly target: "dom" | "ssr" | undefined;
  /** Present only when `execution.attachmentHooks` is on and the target is DOM. */
  readonly attachmentHooks?: true;
  /**
   * The NF binding facts of this declaration's attachment hosts (`TransformInput`); present only
   * with `attachmentHooks` and an entry placement, set on a job that compiles and outside its key
   * (`clientCompileJobKeyV1`).
   */
  readonly attachmentBindings?: readonly AttachmentHostBindingsV1[];
  /** `execution.runtimeTracking`: present only as `false`, on every target, so the job key moves with the setting. */
  readonly runtimeTracking?: false;
}

export interface CompiledDeclarationJobOutputV1 {
  readonly code: string;
  readonly map: unknown;
  /**
   * The specifiers the code's imports looked up in `urls` and `limits`, sorted. A function of the
   * rest of the job: the output reads no other entry of either map.
   */
  readonly specifiers: readonly string[];
  /**
   * The questions the identity transform asked of `slotIds`, sorted (`clientCompileSlotReadV1`):
   * a function of the rest of the job and the set's answers to them. The output reads no other
   * fact of the set, so two jobs equal but for `slotIds` whose sets answer these alike compile alike.
   */
  readonly slotReads: readonly string[];
  /**
   * The names the code reads from `import.meta.env` with a literal key, sorted and unique
   * (`rewriteSpecifiers`). Publication lists them as the environment names client code reads.
   */
  readonly environmentNames: readonly string[];
  /** Identity-transform facts; absent for scope and initializer placements. */
  readonly facts:
    | Pick<
        TransformOutput,
        | "sites"
        | "authoredSiteBindings"
        | "authoredSiteAttributes"
        | "signalFacts"
        | "signalOriginTags"
      >
    | undefined;
  readonly observation: SiteObservation;
  readonly sourceMapWarnings?: readonly ClientSourceMapWarningV1[];
  /** Attachment support facts of this declaration's DOM output; present only with `attachmentHooks`. */
  readonly attachmentSupport?: AttachmentSupportTableV1;
  /** The chunk calls `_$track`; present only when it does. */
  readonly runtimeTracking?: true;
}

function placedOutsideEntry(job: ObserveDeclarationJobV1): boolean {
  return job.placement === "scope" || job.placement === "initializer";
}

function remapOf(job: ObserveDeclarationJobV1): ReadonlyMap<string, string> | undefined {
  if (job.placement === "scope") return job.fileRemap;
  if (job.fileRemap === undefined) return job.wrapRemap;
  if (job.wrapRemap === undefined) return job.fileRemap;
  return new Map([...job.fileRemap, ...job.wrapRemap]);
}

/**
 * Whether `job` emits runtime tracking: `execution.runtimeTracking` on. The DOM target registers
 * its clones; the SSR target emits server evidence.
 */
function tracksRuntime(job: CompileDeclarationJobV1): boolean {
  return job.runtimeTracking !== false;
}

function transformInputOf(
  job: ObserveDeclarationJobV1,
  attachmentHooks: boolean,
  runtimeTracking: boolean,
  recordSlotRead: (read: string) => void,
): TransformInput {
  const occupiedNames = new Set<string>();
  for (const remap of [job.fileRemap, job.wrapRemap]) {
    if (remap === undefined) continue;
    for (const [from, to] of remap) {
      occupiedNames.add(from);
      occupiedNames.add(to);
    }
  }
  return {
    def: job.def,
    source: job.source,
    nfIdOf:
      typeof job.nfIdTable === "function" ? job.nfIdTable : exactStartNfIdLookup(job.nfIdTable),
    authoredSites: job.authoredSites,
    authoredStatements: job.authoredStatements,
    slotIds: job.slotIds,
    recordSlotRead,
    moduleBound: job.fileRemap === undefined ? undefined : new Set(job.fileRemap.keys()),
    occupiedNames,
    fileRemaps: job.fileRemap,
    ...(job.componentRefs === undefined ? {} : { componentRefs: job.componentRefs }),
    ...(job.functionRefs === undefined ? {} : { functionRefs: job.functionRefs }),
    ...(attachmentHooks ? { attachmentHooks: true as const } : {}),
    ...(attachmentHooks &&
    (job as Partial<CompileDeclarationJobV1>).attachmentBindings !== undefined
      ? { attachmentBindings: (job as CompileDeclarationJobV1).attachmentBindings }
      : {}),
    ...(runtimeTracking
      ? (job as Partial<CompileDeclarationJobV1>).target === "ssr"
        ? { ssrTracking: true as const }
        : { runtimeTracking: true as const }
      : {}),
    ...(job.managedQueryReads === undefined || job.managedQueryReads.length === 0
      ? {}
      : { managedQueryReads: job.managedQueryReads }),
    ...(job.moduleScope === undefined
      ? {}
      : {
          moduleScopeReads: job.moduleScope.reads,
          ...(isModuleScopeSlot(job.def)
            ? { moduleScopeRecordNames: job.moduleScope.recordNames }
            : {}),
        }),
  };
}

/** Compile one declaration. Pure: the output depends only on `job`. */
export function compileDeclarationJob(
  job: CompileDeclarationJobV1,
): CompiledDeclarationJobOutputV1 {
  const reads = new Set<string>();
  const output = compileDeclarationJobReading(job, (read) => reads.add(read));
  return { ...output, slotReads: [...reads].sort() };
}

function compileDeclarationJobReading(
  job: CompileDeclarationJobV1,
  recordSlotRead: (read: string) => void,
): Omit<CompiledDeclarationJobOutputV1, "slotReads"> {
  const warnings: ClientSourceMapWarningV1[] = [];
  const warn = (warning: ClientSourceMapWarningV1) => warnings.push(warning);
  const warningOutput = () =>
    warnings.length === 0 ? {} : { sourceMapWarnings: Object.freeze(warnings) };
  // Generated initializers retain the authored scope slot but already contain registration code.
  if (isModuleScopeSlot(job.def) && job.placement !== "initializer") {
    const transformed = transformDeclaration(
      transformInputOf(job, false, tracksRuntime(job), recordSlotRead),
      warn,
    );
    const bound = bindModuleScopeValues(transformed.code, transformed.map, job);
    const compiled = compileDeclarationChunk(
      job,
      bound.code,
      bound.map,
      { tag: transformed.tag, tagMode: "templates", tracking: transformed.tracking },
      warn,
    );
    assertNoDroppedNamesReferenced(compiled.code, job.fileDrops, job.def);
    return {
      code: compiled.code,
      map: compiled.map,
      specifiers: compiled.specifiers,
      environmentNames: compiled.environmentNames,
      facts: factsOf(transformed),
      observation: observeCompiledDeclaration(job.source, undefined, job.def),
      ...warningOutput(),
      ...(transformed.tracking === undefined ? {} : { runtimeTracking: true as const }),
    };
  }
  const remap = remapOf(job);
  if (placedOutsideEntry(job)) {
    const compiled = compileDeclarationChunk(
      job,
      job.source,
      undefined,
      { tag: declarationTag(job.def), tagMode: "templates", strip: true },
      warn,
    );
    const remapped =
      remap === undefined
        ? compiled
        : applyNameRemapWithMap(compiled.code, compiled.map, remap, job.def, warn);
    const bound = bindModuleScopeValues(remapped.code, remapped.map, job);
    assertNoDroppedNamesReferenced(bound.code, job.fileDrops, job.def);
    return {
      code: bound.code,
      map: bound.map,
      specifiers: compiled.specifiers,
      environmentNames: compiled.environmentNames,
      facts: undefined,
      observation: observeCompiledDeclaration(job.source, undefined, job.def),
      ...warningOutput(),
    };
  }
  const transformed = transformDeclaration(
    transformInputOf(
      job,
      job.attachmentHooks === true && job.target !== "ssr",
      tracksRuntime(job),
      recordSlotRead,
    ),
    warn,
  );
  const compiled = compileDeclarationChunk(
    job,
    transformed.code,
    transformed.map,
    {
      tag: transformed.tag,
      tagMode: "all",
      attachment: transformed.attachment,
      tracking: transformed.tracking,
    },
    warn,
  );
  const remapped =
    remap === undefined
      ? compiled
      : applyNameRemapWithMap(compiled.code, compiled.map, remap, job.def, warn);
  const bound = bindComponentQueryValues(remapped.code, remapped.map, job);
  assertNoDroppedNamesReferenced(bound.code, job.fileDrops, job.def);
  return {
    code: bound.code,
    map: bound.map,
    specifiers: compiled.specifiers,
    environmentNames: compiled.environmentNames,
    facts: factsOf(transformed),
    observation: observeCompiledDeclaration(job.source, transformed, job.def),
    ...warningOutput(),
    ...(compiled.attachmentSupport === undefined
      ? {}
      : { attachmentSupport: compiled.attachmentSupport }),
    ...(transformed.tracking === undefined ? {} : { runtimeTracking: true as const }),
  };
}

function factsOf(
  transformed: TransformOutput,
): NonNullable<CompiledDeclarationJobOutputV1["facts"]> {
  return {
    sites: transformed.sites,
    authoredSiteBindings: transformed.authoredSiteBindings,
    authoredSiteAttributes: transformed.authoredSiteAttributes,
    signalFacts: transformed.signalFacts,
    signalOriginTags: transformed.signalOriginTags,
  };
}

/** The passes `compileDeclarationChunk` runs after the JSX backend, and the strip before it. */
interface ChunkPasses {
  readonly tag: string;
  readonly tagMode: "all" | "templates";
  /** Strip types and bind initializer references first: scope and initializer placements. */
  readonly strip?: true;
  readonly attachment?: AttachmentEmissionPlanV1;
  readonly tracking?: TrackingEmissionPlanV1;
}

/**
 * One Babel call runs the JSX backend, then the tag pass, as separate traversals of one AST
 * (`passPerPreset`): one parse, one generate and one map. The tag pass shares the backend's
 * `File`, whose scope predates the `_tmpl$` declarations the backend inserted without registering
 * them. It re-crawls the program scope first, as a reparse would; without that, `tagProgramScope`
 * leaves `_tmpl$` untagged.
 *
 * The output keeps the code and the mapped positions of separate calls; only map `names` differ.
 * A name now comes from the AST the fused call parsed, not from a reparse of printed output: the
 * backend's hoisted declarations carry their tagged name (`_tmpl$$<tag>`, and SSR's `_P$`, `_d$`,
 * `_m$`, `_sk$` helpers), and an authored binding the call renames (a module binding the tag pass
 * suffixes, an initializer's slot read) carries its authored name.
 * The backend's own nodes have no `loc`: in a generate each inherits the location printed before
 * it, while a reparse locates every token. So two cases keep a call boundary:
 * - Attachment hooks and the marker of a tracked element's own spread remove located marker
 *   nodes, which changes what later unlocated output inherits. The tag pass reparses the
 *   backend's output in a second call.
 * - A scope or initializer placement whose source may hold JSX (`<`) strips its types in a
 *   separate call. Through that strip, the backend's unlocated output inherits a location the
 *   strip's map composes to a segment start, not the exact authored end. A source without `<`
 *   holds no JSX: one call strips it and tags it, with no backend pass.
 */
function compileDeclarationChunk(
  job: CompileDeclarationJobV1,
  source: string,
  inputSourceMap: unknown,
  passes: ChunkPasses,
  warn: (warning: ClientSourceMapWarningV1) => void,
): {
  readonly code: string;
  readonly map: unknown;
  readonly specifiers: readonly string[];
  readonly environmentNames: readonly string[];
  readonly attachmentSupport?: AttachmentSupportTableV1;
} {
  const slot = job.def;
  const target = job.target ?? "dom";
  const { attachment, tracking } = passes;
  // A refusal names its pass, as when the strip, the backend and the tag pass were separate calls.
  let phase: "transform" | "jsx" | "tag" = passes.strip === true ? "transform" : "jsx";
  let attachmentSupport: AttachmentSupportTableV1 | undefined;
  const tagProgram = (path: NodePath<t.Program>) => {
    phase = "tag";
    path.scope.crawl();
    // Hook emission reads the backend's actual output.
    if (attachment !== undefined) attachmentSupport = emitAttachmentHooks(path, attachment, slot);
    // Tracking registrations (DOM) or hole scopes (SSR) read the same backend output.
    if (tracking?.ssr === true) emitSsrTrackingScopes(path, tracking, slot);
    else if (tracking !== undefined) emitTrackingRegistrations(path, tracking, slot);
    tagProgramScope(
      path as unknown as Parameters<typeof tagProgramScope>[0],
      passes.tag,
      passes.tagMode,
    );
  };
  const tagPass = () => ({ visitor: { Program: tagProgram } });
  const filename = `${slot.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`;
  // Babel prefixes its messages with the absolute filename, which names the process cwd.
  const babelPrefix = `${resolve(filename)}: `;
  const transform = (
    code: string,
    map: unknown,
    pipeline: Pick<TransformOptions, "plugins" | "presets"> & { readonly passPerPreset?: boolean },
  ): { readonly code: string; readonly map: unknown } => {
    // `passPerPreset` is a Babel option its type declarations omit.
    const options: TransformOptions & { passPerPreset?: boolean } = {
      babelrc: false,
      configFile: false,
      ast: false,
      code: true,
      sourceMaps: true,
      filename,
      sourceFileName: canonicalSourceKeyV1(slot),
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      passPerPreset: true,
      ...pipeline,
    };
    if (map != null && typeof map === "object") {
      options.inputSourceMap = map as TransformOptions["inputSourceMap"];
    }
    let result;
    try {
      result = transformSync(code, options);
    } catch (e) {
      if (e instanceof ClientCompileError) throw e;
      const raw = e instanceof Error ? e.message : String(e);
      const message = raw.startsWith(babelPrefix) ? raw.slice(babelPrefix.length) : raw;
      const duplicate = phase === "transform" ? babelDuplicateBindingName(message) : undefined;
      if (duplicate !== undefined) {
        const hash = slot.indexOf("#");
        throw new ClientDuplicateBindingError(hash === -1 ? slot : slot.slice(0, hash), duplicate);
      }
      throw new ClientCompileError(slot, phase, message, e);
    }
    if (result?.code == null) {
      throw new ClientCompileError(slot, phase, "declaration chunk compile produced no code");
    }
    return { code: result.code, map: result.map ?? null };
  };
  const reparse = attachment !== undefined || tracking?.spread === true;
  const tagPreset = () => ({ plugins: [tagPass] });
  const backend = { plugins: JSX_BACKEND_PLUGINS[target], presets: reparse ? [] : [tagPreset] };
  let result;
  if (passes.strip !== true) result = transform(source, inputSourceMap, backend);
  else {
    // Without `<`, the tag pass runs on the strip's finished AST in the same call.
    const jsx = source.includes("<");
    const stripped = transform(source, undefined, {
      plugins: [
        () => ({
          visitor: {
            Program(path: NodePath<t.Program>) {
              bindInitializerReferences(path, job);
            },
          },
          ...(jsx ? {} : { post: (file: { path: NodePath<t.Program> }) => tagProgram(file.path) }),
        }),
      ],
      presets: TSX_DECLARE_FIELDS_PRESETS,
      passPerPreset: false,
    });
    if (jsx) {
      phase = "jsx";
      result = transform(stripped.code, stripped.map, backend);
    } else result = stripped;
  }
  if (reparse) {
    phase = "tag";
    result = transform(result.code, result.map, { plugins: [tagPass] });
  }

  let rewritten: ReturnType<typeof rewriteSpecifiers>;
  try {
    rewritten = rewriteSpecifiers(
      result.code,
      job.urls,
      slot,
      job.authoredImportTableId,
      result.map ?? null,
      warn,
      job.limits,
    );
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(slot, "specifier", e instanceof Error ? e.message : String(e), e);
  }
  return {
    code: rewritten.code,
    map: rewritten.map,
    specifiers: rewritten.specifiers,
    environmentNames: rewritten.environmentNames,
    ...(attachmentSupport === undefined ? {} : { attachmentSupport }),
  };
}

/** Keep query correlation and Router construction inside the scope that owns their values. */
function bindModuleScopeValues(
  source: string,
  map: unknown,
  job: CompileDeclarationJobV1,
): { readonly code: string; readonly map: unknown } {
  const queries = [
    ...new Map(
      job.nativeRouterQueryStubs
        .filter((stub) => stub.ownerSlot === job.def)
        .map((stub) => [stub.queryId, stub]),
    ).values(),
  ];
  const reads = job.placement === "initializer" ? (job.moduleScope?.reads ?? []) : [];
  if (queries.length === 0 && reads.length === 0) return { code: source, map };
  const remaining = new Set(queries);
  const result = transformSync(source, {
    babelrc: false,
    configFile: false,
    sourceMaps: true,
    filename: `${job.def.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`,
    sourceFileName: canonicalSourceKeyV1(job.def),
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    inputSourceMap: (map ?? undefined) as TransformOptions["inputSourceMap"],
    plugins: [
      () => ({
        visitor: {
          CallExpression(path: NodePath<t.CallExpression>) {
            const call = path.node;
            if (
              !t.isIdentifier(call.callee, { name: "_$define" }) ||
              !t.isStringLiteral(call.arguments[0], { value: job.def })
            )
              return;
            const body = trackedDefinitionOf(call.arguments[1]);
            if (
              queries.length > 0 &&
              t.isArrowFunctionExpression(body) &&
              t.isBlockStatement(body.body)
            ) {
              const cacheAt = path.getStatementParent();
              body.body.body = bindQueryDeclarations(
                body.body.body,
                queries,
                remaining,
                job.def,
                (cached) => {
                  cacheAt?.insertBefore(
                    t.variableDeclaration("let", [t.variableDeclarator(cached)]),
                  );
                },
                () => path.scope.generateUidIdentifier("queryValue"),
              );
            }
            if (reads.length === 0) return;
            const statement = path.parentPath;
            const block = statement.parentPath;
            if (
              !statement.isExpressionStatement() ||
              !block?.isBlockStatement() ||
              !t.isExpression(body)
            ) {
              throw new ClientCompileError(
                job.def,
                "transform",
                "native Router initializer has no registration body",
              );
            }
            const statements = block.node.body;
            if (statements.at(-1) !== statement.node || !t.isVariableDeclaration(statements[0])) {
              throw new ClientCompileError(
                job.def,
                "transform",
                "native Router initializer has an unexpected registration order",
              );
            }
            const args = path.scope.generateUidIdentifier("routerArgs");
            const router = path.scope.generateUidIdentifier("router");
            const getRouter = path.scope.generateUidIdentifier("getRouter");
            const scopePlan = moduleScopeReadStatements(
              reads,
              () => t.identifier("_$ref"),
              () => path.scope.generateUidIdentifier("scopeRecord").name,
            );
            const fail = (detail: string): never => {
              throw new ClientCompileError(job.def, "transform", detail);
            };
            const blockBody = block.get("body");
            for (const item of blockBody.slice(1, -1))
              rewriteLiveScopeReferences(item, scopePlan.live, fail);
            rewriteLiveScopeReferences(path.get("arguments.1") as NodePath, scopePlan.live, fail);
            const scopeReads = scopePlan.statements;
            // Preparation registers a body only. Reading scope values here would
            // execute successor code early and capture the predecessor's record.
            const routerFactory = t.arrowFunctionExpression(
              [],
              t.blockStatement([
                ...scopeReads,
                ...statements.slice(1, -1),
                t.returnStatement(call.arguments[1] as t.Expression),
              ]),
            );
            const get = () => t.callExpression(t.cloneNode(getRouter), []);
            // Single-flight installs before mount and checks `.match`, but calls
            // it only when capturing an invocation. Both paths share one Router.
            const match = t.arrowFunctionExpression(
              [t.restElement(t.cloneNode(args))],
              t.callExpression(t.memberExpression(get(), t.identifier("match")), [
                t.spreadElement(t.cloneNode(args)),
              ]),
            );
            const wrapper = t.arrowFunctionExpression(
              [t.restElement(t.cloneNode(args))],
              t.callExpression(get(), [t.spreadElement(t.cloneNode(args))]),
            );
            // A file-pages Router: the server render reads `routes` and `config` for route levels,
            // on first use. A declared tree's wrapper keeps `match` only.
            const getter = (name: string) =>
              t.objectProperty(
                t.identifier(name),
                t.objectExpression([
                  t.objectProperty(
                    t.identifier("get"),
                    t.arrowFunctionExpression([], t.memberExpression(get(), t.identifier(name))),
                  ),
                ]),
              );
            // Both carry `paths`; reading it builds the Router. Authored code takes it through the
            // slot handle (`export const { paths } = Router`), whose `paths` reads this member only
            // on use (`showSlotDefinitionMembers`), after every module scope has finished.
            const registered = t.callExpression(
              t.memberExpression(t.identifier("Object"), t.identifier("defineProperties")),
              [
                wrapper,
                t.objectExpression([
                  t.objectProperty(
                    t.identifier("match"),
                    t.objectExpression([t.objectProperty(t.identifier("value"), match)]),
                  ),
                  ...(job.moduleScope?.fileRouter === true
                    ? [getter("routes"), getter("config")]
                    : []),
                  getter("paths"),
                ]),
              ],
            );
            block.node.body = [
              statements[0]!,
              t.variableDeclaration("let", [t.variableDeclarator(router)]),
              t.variableDeclaration("const", [
                t.variableDeclarator(
                  getRouter,
                  t.arrowFunctionExpression(
                    [],
                    t.assignmentExpression(
                      "??=",
                      t.cloneNode(router),
                      t.callExpression(routerFactory, []),
                    ),
                  ),
                ),
              ]),
              statement.node,
            ];
            call.arguments[1] = registered;
            path.skip();
          },
        },
      }),
    ],
  });
  if (result?.code == null || remaining.size > 0) {
    throw new ClientCompileError(
      job.def,
      "transform",
      "native Router query has no owning scope declaration",
    );
  }
  return { code: result.code, map: result.map };
}

/**
 * `statements` with each statement declaring a stub's public query bound to that stub: its inner
 * query constructor goes through the stub's factory, its value is cached in a binding `cache`
 * declares outside the evaluated body, and the stub is correlated with it after the statement.
 */
function bindQueryDeclarations(
  statements: readonly t.Statement[],
  queries: readonly NativeRouterQueryStub[],
  remaining: Set<NativeRouterQueryStub>,
  slot: SlotId,
  cache: (cached: t.Identifier) => void,
  uid: () => t.Identifier,
): t.Statement[] {
  return statements.flatMap<t.Statement>((statement) => {
    if (!t.isVariableDeclaration(statement)) return [statement];
    const owned = queries.filter((stub) =>
      statement.declarations.some((row) =>
        t.isIdentifier(row.id, { name: stub.publicQueryEmittedName }),
      ),
    );
    for (const stub of owned) {
      const declaration = statement.declarations.find((row) =>
        t.isIdentifier(row.id, { name: stub.publicQueryEmittedName }),
      );
      if (declaration?.init == null) continue;
      let queryFactories = 0;
      // The admitted source was replaced with this exact generated
      // stub. Wrap its inner query constructor, before optional
      // withLiveRefresh wrapping, rather than guessing an import name.
      t.traverseFast(declaration.init, (node) => {
        if (
          !t.isCallExpression(node) ||
          !t.isIdentifier(node.arguments[0], { name: stub.emittedName })
        )
          return;
        if (
          node.arguments.length !== 2 ||
          !t.isExpression(node.callee) ||
          !t.isExpression(node.arguments[1])
        ) {
          throw new ClientCompileError(
            slot,
            "transform",
            "native Router query lost its exact factory call",
          );
        }
        queryFactories += 1;
        node.arguments = [node.callee, ...node.arguments];
        node.callee = t.memberExpression(
          t.identifier(stub.emittedName),
          t.identifier("_$queryFactory"),
        );
      });
      if (queryFactories !== 1) {
        throw new ClientCompileError(
          slot,
          "transform",
          "native Router query requires one exact factory call",
        );
      }
      // Structural rollback replays the predecessor's scope body, and every render of a component
      // re-runs its body: either keeps the exact same public query.
      const cached = uid();
      cache(t.cloneNode(cached));
      declaration.init = t.assignmentExpression("??=", cached, declaration.init);
    }
    return [
      statement,
      ...owned.map((stub) => {
        remaining.delete(stub);
        return t.expressionStatement(
          t.assignmentExpression(
            "=",
            t.memberExpression(t.identifier(stub.emittedName), t.identifier("_$target")),
            t.callExpression(
              t.memberExpression(t.identifier(stub.emittedName), t.identifier("_$correlate")),
              [t.identifier(stub.publicQueryEmittedName)],
            ),
          ),
        );
      }),
    ];
  });
}

/**
 * The definition a `_$define` call registers: with runtime tracking the identity transform wraps it
 * as `<table>.d(definition)` (`trackedDefinition`).
 */
function trackedDefinitionOf(
  argument: t.CallExpression["arguments"][number] | undefined,
): t.CallExpression["arguments"][number] | undefined {
  return t.isCallExpression(argument) &&
    t.isMemberExpression(argument.callee) &&
    t.isIdentifier(argument.callee.object) &&
    t.isIdentifier(argument.callee.property, { name: "d" }) &&
    !argument.callee.computed &&
    argument.arguments.length === 1
    ? argument.arguments[0]
    : argument;
}

/**
 * Bind the queries a component declares in its body (component-scoped declarations,
 * `docs/specs/data.md#declarations-and-projection`).
 * The cached value lives in the chunk's registration body, which runs once per activation, so
 * every instance and every render of the component shares one public query object.
 */
function bindComponentQueryValues(
  source: string,
  map: unknown,
  job: CompileDeclarationJobV1,
): { readonly code: string; readonly map: unknown } {
  const queries = [
    ...new Map(
      job.nativeRouterQueryStubs
        .filter((stub) => stub.ownerSlot === job.def)
        .map((stub) => [stub.queryId, stub]),
    ).values(),
  ];
  if (queries.length === 0) return { code: source, map };
  const remaining = new Set(queries);
  const result = transformSync(source, {
    babelrc: false,
    configFile: false,
    sourceMaps: true,
    filename: `${job.def.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`,
    sourceFileName: canonicalSourceKeyV1(job.def),
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    inputSourceMap: (map ?? undefined) as TransformOptions["inputSourceMap"],
    plugins: [
      () => ({
        visitor: {
          CallExpression(path: NodePath<t.CallExpression>) {
            const call = path.node;
            if (
              !t.isIdentifier(call.callee, { name: "_$define" }) ||
              !t.isStringLiteral(call.arguments[0], { value: job.def })
            )
              return;
            const component = trackedDefinitionOf(call.arguments[1]);
            const binding = t.isIdentifier(component)
              ? path.scope.getBinding(component.name)
              : undefined;
            const declared = binding?.path.node;
            const fn = t.isFunctionDeclaration(declared)
              ? declared
              : t.isVariableDeclarator(declared) &&
                  (t.isFunctionExpression(declared.init) ||
                    t.isArrowFunctionExpression(declared.init))
                ? declared.init
                : t.isFunctionExpression(component) || t.isArrowFunctionExpression(component)
                  ? component
                  : undefined;
            const cacheAt = path.getStatementParent();
            if (fn === undefined || !t.isBlockStatement(fn.body) || cacheAt === null) {
              throw new ClientCompileError(
                job.def,
                "transform",
                "component-scoped native Router query has no component body",
              );
            }
            fn.body.body = bindQueryDeclarations(
              fn.body.body,
              queries,
              remaining,
              job.def,
              (cached) => {
                cacheAt.insertBefore(t.variableDeclaration("let", [t.variableDeclarator(cached)]));
              },
              () => path.scope.generateUidIdentifier("queryValue"),
            );
            path.skip();
          },
        },
      }),
    ],
  });
  if (result?.code == null || remaining.size > 0) {
    throw new ClientCompileError(
      job.def,
      "transform",
      "component-scoped native Router query has no declaration in its component body",
    );
  }
  return { code: result.code, map: result.map };
}

/**
 * Load and initialize Babel, the TypeScript preset and the Solid JSX plugin by running both kinds
 * of transform a declaration job runs once on a tiny module. A release binds Babel on first use, so
 * a pool worker calls this before `ready` to keep that cost off its first job.
 */
export function warmDeclarationCompilers(): void {
  const common = {
    babelrc: false,
    configFile: false,
    ast: false,
    code: true,
    filename: "warm.tsx",
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  } satisfies TransformOptions;
  const typed = transformSync("export const View = (props: { a: string }) => <p>{props.a}</p>;\n", {
    ...common,
    presets: TSX_PRESETS,
  });
  transformSync(typed?.code ?? "", {
    ...common,
    plugins: JSX_BACKEND_PLUGINS.dom,
  });
}

/**
 * Babel's Scope tracker phrases a duplicate binding as a complete message
 * starting with this sentence, then ` (line:col)`. Other failures that
 * merely mention the same words later in a longer string are not this
 * defect — remapping those to KST_DUPLICATE_LOCAL_BINDING would teach the wrong repair.
 */
export function babelDuplicateBindingName(message: string): string | undefined {
  return /^Identifier '([^']+)' has already been declared\./.exec(message)?.[1];
}

/** Generated initializers skip the identity transform, but still read other chunks through slots. */
function bindInitializerReferences(
  program: NodePath<t.Program>,
  job: CompileDeclarationJobV1,
): void {
  if (
    job.placement !== "initializer" ||
    ((job.componentRefs?.size ?? 0) === 0 && (job.functionRefs?.size ?? 0) === 0)
  )
    return;
  const exported = program.node.body.find((statement) => t.isExportDefaultDeclaration(statement));
  const wrapper = exported?.declaration;
  const first =
    t.isArrowFunctionExpression(wrapper) && t.isBlockStatement(wrapper.body)
      ? wrapper.body.body[0]
      : undefined;
  const declaration = t.isVariableDeclaration(first) ? first.declarations[0] : undefined;
  if (
    !t.isArrowFunctionExpression(wrapper) ||
    !t.isBlockStatement(wrapper.body) ||
    !t.isObjectPattern(declaration?.id)
  ) {
    throw new ClientCompileError(
      job.def,
      "transform",
      "initializer has no client destructure for slot references",
    );
  }
  const pattern = declaration.id;
  const refProperty = pattern.properties.find(
    (property) =>
      t.isObjectProperty(property) &&
      !property.computed &&
      t.isIdentifier(property.key, { name: "_$ref" }),
  );
  const taken = collectBoundNames(program.scope, (visitor) => {
    program.traverse(visitor as Parameters<typeof program.traverse>[0]);
  });
  for (const name of Object.keys(program.scope.globals)) taken.add(name);
  for (const remap of [job.fileRemap, job.wrapRemap]) {
    for (const [from, to] of remap ?? []) {
      taken.add(from);
      taken.add(to);
    }
  }
  const allocate = (hint: string): string => {
    const name = pickOccupiedLocal(taken, hint);
    taken.add(name);
    return name;
  };
  const ref =
    t.isObjectProperty(refProperty) && t.isIdentifier(refProperty.value)
      ? refProperty.value.name
      : allocate("_$ref");
  const handles = new Map<string, string>();
  const bindings: t.VariableDeclarator[] = [];
  const handle = (slot: SlotId, name: string, call: boolean): string => {
    const key = JSON.stringify([slot, call]);
    let local = handles.get(key);
    if (local === undefined) {
      local = allocate(`${name}$${call ? "call" : "ref"}$${declarationTag(job.def)}`);
      handles.set(key, local);
      bindings.push(
        t.variableDeclarator(
          t.identifier(local),
          t.callExpression(t.identifier(ref), [
            t.stringLiteral(slot),
            ...(call ? [t.stringLiteral("call")] : []),
          ]),
        ),
      );
    }
    return local;
  };
  if (job.componentRefs !== undefined) {
    const refs = job.componentRefs;
    renameProjectReads(
      program,
      refs,
      () => false,
      (name) => handle(refs.get(name)!, name, false),
      (name) => handle(refs.get(name)!, name, true),
    );
  }
  if (job.functionRefs !== undefined) {
    const refs = job.functionRefs;
    const call = (name: string) => handle(refs.get(name)!, name, true);
    renameProjectReads(program, refs, () => false, call, call, true);
  }
  if (bindings.length === 0) return;
  if (refProperty === undefined)
    pattern.properties.push(t.objectProperty(t.identifier("_$ref"), t.identifier(ref)));
  // The client destructure stays first: merging and lazy Router construction both consume it.
  wrapper.body.body.splice(1, 0, t.variableDeclaration("const", bindings));
}
