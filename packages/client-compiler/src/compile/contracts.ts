import type { NativeSingleFlightPublicationPlan } from "@karst/client-runtime/image-shared";
export type { NativeSingleFlightPublicationPlan } from "@karst/client-runtime/image-shared";
import type {
  AdmittedDynamicImportTable,
  AuthoredElementHead,
  AuthoredSiteRef,
  AuthoredSiteRoster,
  AuthoredUseRole,
  AuthoredProjectNamespace,
  NativeServerReferenceRecord,
  NativeRouterQueryRecord,
  NativeRouterActionRecord,
  NativeActiveViewRosterEntry,
  NativePreloadExpression,
  NativeQueryReadRecord,
  NativeQuerySettlement,
  NativeRouteRecord,
  NativeRouteRootOwnerV1,
  NativeFileRoutePagesV1,
  NativeServerIdentitiesV1,
  PrintedAuthoredUseRecord,
  PrintedDecl,
  SiteTable,
  CurrentClientRuntimePathV1,
  SlotId,
} from "@karst/atlas";
import type { QueryContract } from "@karst/client-runtime";
import type { AttachmentHostBindingsV1, NormNode } from "@karst/nf-core";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import type { InstalledLibraryIdOf } from "./application-interpreter";
import type { AttachmentEmissionPlanV1, AttachmentSupportTableV1 } from "./attachment-hooks";

export type { AuthoredUseRole, PrintedAuthoredUseRecord, PrintedDecl, SiteTable, SlotId };

/** Exact-start nfId hit. A bare string is an unverified payload. */
export interface NfIdRecord {
  readonly id: string;
  readonly startLine: number;
  readonly startColumn: number;
}

/** Exact canonical source occurrence selected by the project service roster producer. */
export interface AuthoredSiteEmissionInputV1 {
  readonly ref: AuthoredSiteRef;
  readonly contentId: `b3:${string}`;
  readonly head: AuthoredElementHead;
}

/**
 * Exact canonical statement-level occurrence selected by the project service roster
 * producer. One row per `declaration`/`statement` roster row this declaration
 * owns, in the roster's own order. A tagged signal origin reports the nearest
 * enclosing one's ref and content id.
 */
export interface AuthoredStatementEmissionInputV1 {
  readonly ref: AuthoredSiteRef;
  readonly contentId: `b3:${string}`;
  readonly kind: "declaration" | "statement";
}

/** One actual lowered occurrence with source-decided identity. */
export interface AuthoredSiteTokenBindingV1 {
  readonly ref: AuthoredSiteRef;
  readonly contentId: `b3:${string}`;
  readonly head: AuthoredElementHead;
  readonly declarationSlot: SlotId;
  readonly siteId: string;
}

/**
 * The static-attribute digest of one authored JSX element.
 *
 * One row per authored ELEMENT roster row that has one, INCLUDING an intrinsic
 * element: the project service's signal-only site matcher uses the digest to tell two
 * otherwise indistinguishable sibling containers apart (`<section id="a">` and
 * `<section id="b">` each holding one `<Editor />`), and an intrinsic row has no
 * lowered site token to hang the fact on. Rows whose digest is null — no static
 * attribute, or a spread that makes it unknowable — are simply absent.
 */
interface AuthoredSiteStaticAttributesV1 {
  readonly ref: AuthoredSiteRef;
  readonly contentId: `b3:${string}`;
  readonly head: AuthoredElementHead;
  readonly staticAttributes: `b3:${string}`;
}

interface EmittedAuthoredSiteBindingV1 {
  readonly ref: AuthoredSiteRef;
  readonly contentId: `b3:${string}`;
  readonly head: AuthoredElementHead;
  readonly declarationSlot: SlotId;
  readonly runtimePath: CurrentClientRuntimePathV1;
  /**
   * Root-anchored path at which `declarationSlot` was entered on this walk, and
   * a prefix of `runtimePath`. A declaration placed twice has two bases, and
   * this is what lets a consumer pair a row's before/after bindings PER
   * PLACEMENT instead of by arrival order.
   */
  readonly declarationBase: CurrentClientRuntimePathV1;
}

/**
 * One `_$origin`-tagged native `createSignal` call in actual emitted output.
 * The project service adds the static `predecessor`.
 */
export interface EmittedSignalOriginV1 {
  readonly originId: string;
  readonly declarationSlot: SlotId;
  /** Nearest enclosing statement-level roster row (`declaration` or `statement` kind). */
  readonly declaration: { readonly ref: AuthoredSiteRef; readonly contentId: `b3:${string}` };
  /** Local-shape fingerprint; null never transfers. */
  readonly fingerprint: `b3:${string}` | null;
  /** False for a function-argument (writable computed) signal. */
  readonly transferable: boolean;
}

/**
 * Signal-origin placement as the compiler sees it. `receivers` lists every receiving
 * component slot between the site and its slot body, outermost first; the
 * service turns it into `receiversSingleShot` from `@karst/nf-effects` facts.
 */
export type EmittedChainPlacementV1 =
  | { readonly kind: "body" }
  | { readonly kind: "passed-children"; readonly receivers: readonly SlotId[] }
  | {
      readonly kind: "unproved";
      readonly why:
        | "helper-function"
        | "callback"
        | "render-prop"
        | "children-helper"
        | "foreign-receiver";
    };

export interface EmittedChainLinkV1 {
  readonly declarationSlot: SlotId;
  readonly site: string;
  readonly kind: "site" | "show" | "for" | "index";
  readonly placement: EmittedChainPlacementV1;
}

export interface EmittedUntaggedCreationV1 {
  readonly declarationSlot: SlotId;
  readonly site: { readonly ref: AuthoredSiteRef; readonly contentId: `b3:${string}` } | null;
}

/** Compiler half of `RuntimeSignalPlanV1`: facts from actual emitted output only. */
export interface EmittedSignalFactsV1 {
  readonly origins: readonly EmittedSignalOriginV1[];
  readonly links: readonly EmittedChainLinkV1[];
  readonly untagged: readonly EmittedUntaggedCreationV1[];
}

export interface ClientSiteTreeNodeV1 {
  readonly siteId: string;
  readonly kind: "site" | "show" | "for" | "index";
  readonly targetSource: string;
  readonly edgeRole: "root" | "children" | "fallback" | "unlinked";
  readonly eachSource: string | undefined;
  readonly keyedSource: string | undefined;
  readonly keyedCapturesOuter: boolean;
  readonly targetSlot: SlotId | undefined;
  readonly propsSource: string;
  readonly children: readonly ClientSiteTreeNodeV1[];
}

export type NfIdLookup = (line: number, column: number) => string | NfIdRecord | undefined;

export interface TransformInput {
  readonly def: SlotId;
  readonly source: string;
  readonly nfIdOf: NfIdLookup;
  readonly authoredSites?: readonly AuthoredSiteEmissionInputV1[];
  readonly slotIds: ReadonlySet<SlotId>; // wrap-placed slots. A tag takes _$ref only when
  // this file's binding is that slot — never by spelling
  // across files. Derived by clientInputForRevision.
  /**
   * Receives each question the transform asks of `slotIds` (a slot, or a file path of its slots),
   * so the caller can key the output by what it read of the set.
   */
  readonly recordSlotRead?: (read: string) => void;
  /**
   * Module-scope names bound in this file but absent from the isolated chunk
   * (other VarDecl / FuncDecl in the same file). Occupancy for wrap-injected
   * locals, not primitive identity.
   */
  readonly moduleBound?: ReadonlySet<string>;
  /**
   * Spellings the rewrite must not emit as a compiler-introduced local
   * (file/wrap remap keys and values, wrap-injected client names). A synthesized
   * identifier is taken from the client namespace and must miss this set.
   */
  readonly occupiedNames?: ReadonlySet<string>;
  /**
   * Module-scope remaps for this file. Applied to author identifiers before
   * the wrap is inserted, so a module-scope `_$define` is rewritten while it
   * still resolves to the author's binding (or is free), not the wrap
   * destructure.
   */
  readonly fileRemaps?: ReadonlyMap<string, string>;
  /**
   * This file's names for project components (declared here or imported), with each one's slot.
   * A value read of one is `_$ref(slot)`; a direct call from another chunk is `_$ref(slot, "call")`.
   */
  readonly componentRefs?: ReadonlyMap<string, SlotId>;
  /**
   * This file's names for project functions that are slot bodies (a function holding an
   * `import()`), declared here or imported, with each one's slot. Every read of one outside its
   * own declaration, a call or a value, is `_$ref(slot, "call")`.
   */
  readonly functionRefs?: ReadonlyMap<string, SlotId>;
  /**
   * Informational. Skip of an already-rewritten site is a WeakSet of the
   * JSXElement nodes this transform rewrote, not this name set.
   */
  readonly mintedSiteWrappers?: ReadonlySet<string>;
  /**
   * Census-classified managed Router reads for this declaration. Absent means ordinary Router
   * query uses stay ordinary — the transform never guesses a census.
   */
  readonly managedQueryReads?: readonly ManagedQueryReadPlan[];
  /**
   * Statement-level rows of the verified roster this declaration owns. Absent
   * means no `createSignal` call can report a declaration ref, so every
   * creation is reported untagged.
   */
  readonly authoredStatements?: readonly AuthoredStatementEmissionInputV1[];
  /**
   * Compiler-internal reads through the existing slot store for authored module bindings. `live`
   * names a module `let`/`var`; it is read and written through the record, never copied.
   */
  readonly moduleScopeReads?: readonly Readonly<{
    slot: SlotId;
    names: readonly string[];
    live: readonly string[];
  }>[];
  /** Present only for the one synthetic module-scope unit of a source file. */
  readonly moduleScopeRecordNames?: readonly Readonly<{
    authored: string;
    emitted: string;
    live: boolean;
  }>[];
  /**
   * Prepare dormant attachment hooks for the DOM target. Present only when
   * `execution.attachmentHooks` is on; the SSR target never receives it.
   */
  readonly attachmentHooks?: true;
  /**
   * The bindings at the top of each attachment host body, keyed by host site: the NF binding-fact
   * pass over the printed declaration (`clientAttachmentHostBindingsV1`). Read only with
   * `attachmentHooks`; a host the transform registers without an entry here fails the transform.
   */
  readonly attachmentBindings?: readonly AttachmentHostBindingsV1[];
  /**
   * Emit runtime tracking tables for the DOM target. Present only when
   * `execution.runtimeTracking` is on; the SSR target never receives it.
   */
  readonly runtimeTracking?: true;
  /**
   * Emit server evidence tracking for the SSR target
   * (`server/ssr-observation.ts`). Present only when `execution.runtimeTracking` is on; the DOM
   * target never receives it.
   */
  readonly ssrTracking?: true;
}
export interface TransformOutput {
  readonly code: string;
  readonly map: unknown;
  readonly sites: SiteTable;
  readonly authoredSiteBindings: readonly AuthoredSiteTokenBindingV1[];
  /** Static-attribute digests, one per authored element that has one. */
  readonly authoredSiteAttributes: readonly AuthoredSiteStaticAttributesV1[];
  /** Signal-origin and placement facts from this declaration's actual emitted output. */
  readonly signalFacts: EmittedSignalFactsV1;
  /**
   * Calls this declaration actually wrapped in `_$origin`. Import provenance
   * alone decides the wrap, so this count — unlike
   * `signalFacts.origins` — is the same for every accepted head, and it is what
   * gates the conditional `_$origin` register binding.
   */
  readonly signalOriginTags: number;
  readonly tag: string; // declarationTag(def): 8 hex, wide enough that the +9-column
  // shift is a fixed, testable number
  readonly mintedSiteWrappers: readonly string[];
  /** Pre-JSX attachment facts the post-JSX hook pass consumes; present only with `attachmentHooks`. */
  readonly attachment?: AttachmentEmissionPlanV1;
  /** Pre-JSX tracking facts the post-JSX pass consumes; present only when a table was emitted. */
  readonly tracking?: TrackingEmissionPlanV1;
}

/** What the identity transform hands the post-JSX tracking pass (`tracking-hooks.ts`). */
export interface TrackingEmissionPlanV1 {
  /** The `prop:` marker each tracked intrinsic carries into the JSX backend (DOM target). */
  readonly markProperty: string;
  /** The local bound to this declaration's table. */
  readonly table: string;
  /** SSR target: the post-JSX pass scopes the backend's holes instead of registering markers. */
  readonly ssr?: true;
  /** DOM: a marked intrinsic has its own spread, whose props the post-JSX pass edits. */
  readonly spread?: true;
}

/** First emitter of a client compile failure. */
export const CLIENT_COMPILE_CODE = "KST_CLIENT_COMPILE_FAILED" as const;

/** Unbound capitalized JSX tag — user fault; bind, import, or declare it. */
export const CLIENT_UNBOUND_TAG_CODE = "KST_UNBOUND_COMPONENT_TAG" as const;

/** NF-admitted redeclaration that JS rejects as a SyntaxError. */
export const CLIENT_DUPLICATE_BINDING_CODE = "KST_DUPLICATE_LOCAL_BINDING" as const;

/** More than one client entry and no declared App / unique main. */
export const CLIENT_AMBIGUOUS_ENTRY_CODE = "KST_CLIENT_ENTRY_AMBIGUOUS" as const;

/** Explicit default export resolves to a non-component client declaration. */
export const CLIENT_INVALID_DEFAULT_ENTRY_CODE = "KST_CLIENT_ENTRY_NOT_COMPONENT" as const;

/** An import of a name a held root of the library partition does not offer. */
export const CLIENT_HELD_EXPORT_CODE = "KST_HELD_LIBRARY_EXPORT_UNAVAILABLE" as const;

/**
 * Coded reasons an installed package cannot load in the browser, by the
 * exclusion reason of its library partition or extension.
 */
export const CLIENT_INSTALLED_PACKAGE_CODES = Object.freeze({
  /** A `require` whose argument is not a string literal, or a glob-shaped `require` or `import()`. */
  "computed-require": "KST_DEPENDENCY_COMPUTED_REQUIRE",
  /** A Node builtin without a `browser` replacement. */
  builtin: "KST_DEPENDENCY_NODE_BUILTIN",
  /** A second instance of a release package, or of a package instance the partition holds. */
  "partition-instance": "KST_DEPENDENCY_SECOND_INSTANCE",
  /** A package the lockfile does not record. */
  "not-locked": "KST_DEPENDENCY_NOT_LOCKED",
  /** An import of an installed file that resolves to no file: a missing file or export, or an invalid manifest. */
  "unresolved-import": "KST_DEPENDENCY_IMPORT_UNRESOLVED",
} as const);
export type ClientInstalledPackageReason = keyof typeof CLIENT_INSTALLED_PACKAGE_CODES;

/**
 * An authored intrinsic names an attribute reserved for server-rendered page evidence (`data-tro`,
 * `data-tro-table`, any letter case). Refused in both projections whatever
 * `execution.runtimeTracking` is (`@karst/atlas` `ssr-observation-evidence.ts`).
 */
export const CLIENT_RESERVED_ATTRIBUTE_CODE = "KST_RESERVED_ATTRIBUTE" as const;

/** An authored import of a Karst-internal library partition root (`@lucide/solid/#host-core`). */
export const CLIENT_UNLOADABLE_SPECIFIER_CODE = "KST_UNLOADABLE_IMPORT_SPECIFIER" as const;

/** An authored binding spelled as the name Karst emits for a module-scope binding of its file. */
export const CLIENT_RESERVED_BINDING_CODE = "KST_RESERVED_BINDING_NAME" as const;

/** An interpreted module declares two Router queries over one imported server function binding. */
export const CLIENT_SHARED_QUERY_SOURCE_CODE = "KST_SERVER_FUNCTION_SHARED_BY_QUERIES" as const;

/** Native Solid compile-witness or detached action-occurrence refusal. */
const NATIVE_SOLID_DATA_COMPILE_CODE = "KST_COMPILE_WITNESS_INVALID" as const;

export type ClientCompileCode =
  | typeof CLIENT_COMPILE_CODE
  | typeof CLIENT_UNBOUND_TAG_CODE
  | typeof CLIENT_DUPLICATE_BINDING_CODE
  | typeof CLIENT_AMBIGUOUS_ENTRY_CODE
  | typeof CLIENT_INVALID_DEFAULT_ENTRY_CODE
  | typeof CLIENT_HELD_EXPORT_CODE
  | (typeof CLIENT_INSTALLED_PACKAGE_CODES)[ClientInstalledPackageReason]
  | typeof CLIENT_RESERVED_ATTRIBUTE_CODE
  | typeof CLIENT_UNLOADABLE_SPECIFIER_CODE
  | typeof CLIENT_RESERVED_BINDING_CODE
  | typeof CLIENT_SHARED_QUERY_SOURCE_CODE;

/**
 * The getter of a scoped tag's site holder: `const Icon$s7$tag = { get at() { return _$at(Icon, …); } }`
 * with the element `<Icon$s7$tag.at />`. `identity-transform` emits it and `site-observation` reads it.
 */
export const SITE_HOLDER_MEMBER = "at";

/**
 * Names the injected `client` object binds. They are real AST bindings (the
 * default-export parameter and the destructure merge re-emits).
 */
export const CLIENT_INJECTED_BINDINGS = [
  "client",
  "_$at",
  "_$define",
  "_$ref",
  "_$route",
  "_$notFound",
  "_$sites",
  "_$import",
  "_$namespace",
  "_$origin",
  "_$managedQueryFactories",
  "_$attach",
  "_$track",
] as const;

/**
 * Identity passthrough wrapped around each native `createSignal` call whose
 * callee resolves to the installed `solid-js` export. Like
 * {@link MANAGED_QUERY_FACTORIES_BINDING} it reaches a merged module as an
 * extra register parameter, so a chunk without origins keeps its exact bytes.
 */
export const CLIENT_SIGNAL_ORIGIN_BINDING = "_$origin" as const;

/**
 * Dormant attachment port (`runtime/attachment-port.ts`). Like
 * {@link CLIENT_SIGNAL_ORIGIN_BINDING} it reaches a merged module as an extra register parameter
 * only when a chunk emitted a hook, so a module compiled with the setting off keeps its bytes.
 */
export const CLIENT_ATTACHMENT_BINDING = "_$attach" as const;

/**
 * Runtime tracking tables (`runtime/compiled-observation.ts`). Like
 * {@link CLIENT_ATTACHMENT_BINDING} it reaches a merged module as an extra register parameter only
 * when a chunk emitted a table, so a module compiled with tracking off keeps its bytes.
 */
export const CLIENT_TRACKING_BINDING = "_$track" as const;

export type ClientInjectedBinding = (typeof CLIENT_INJECTED_BINDINGS)[number];

export class ClientCompileError extends Error {
  readonly code: ClientCompileCode = CLIENT_COMPILE_CODE;
  readonly fault: "system" | "user" = "system";
  readonly slot: SlotId;
  readonly phase: "transform" | "jsx" | "tag" | "imports" | "transpile" | "specifier" | "closure";
  readonly params: { readonly slot: string; readonly phase: string };
  readonly repair: {
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  };
  constructor(slot: SlotId, phase: ClientCompileError["phase"], message: string, cause?: unknown) {
    super(`${CLIENT_COMPILE_CODE}: ${message}`, cause === undefined ? undefined : { cause });
    this.name = "ClientCompileError";
    this.slot = slot;
    this.phase = phase;
    this.params = { slot, phase };
    this.repair = { id: "report-system-fault", params: { slot, phase } };
  }
}

/**
 * A complete client emission stopped because its caller's signal aborted. It is no compile fault:
 * the caller reports it as its own cancellation, never as a diagnostic.
 */
export class ClientEmissionCancelledError extends Error {
  constructor() {
    super("client emission cancelled");
    this.name = "ClientEmissionCancelledError";
  }
}

export type NativeSolidDataCompileReason =
  | "malformed-admission"
  | "source-correlation"
  | "identity-mismatch"
  | "missing-occurrence"
  | "duplicate-occurrence"
  | "leftover-occurrence"
  | "emitted-source-mismatch";

export class NativeSolidDataCompileError extends Error {
  readonly code = NATIVE_SOLID_DATA_COMPILE_CODE;
  readonly fault = "system" as const;
  readonly slot: SlotId;
  readonly phase = "transform" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly reason: NativeSolidDataCompileReason;
      readonly slot?: string;
      readonly occurrenceId?: string;
    };
  };
  readonly params: NativeSolidDataCompileError["repair"]["params"];

  constructor(
    slot: SlotId,
    reason: NativeSolidDataCompileReason,
    detail: string,
    occurrenceId?: string,
    cause?: unknown,
  ) {
    super(
      `${NATIVE_SOLID_DATA_COMPILE_CODE}: native Solid data compile refused: ${detail}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "NativeSolidDataCompileError";
    this.slot = slot;
    this.params = Object.freeze({
      reason,
      ...(slot === "<project>" ? {} : { slot }),
      ...(occurrenceId === undefined ? {} : { occurrenceId }),
    });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

export class ClientUnboundTagError extends ClientCompileError {
  override readonly code = CLIENT_UNBOUND_TAG_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "bind-or-import-component";
    readonly params: { readonly tag: string };
  };
  constructor(slot: SlotId, tag: string) {
    const detail = `unbound component tag ${JSON.stringify(tag)}`;
    super(slot, "transform", detail);
    this.name = "ClientUnboundTagError";
    this.message = `${CLIENT_UNBOUND_TAG_CODE}: ${detail}`;
    this.repair = { id: "bind-or-import-component", params: { tag } };
  }
}

/**
 * An import of `name` (`*` for a namespace or a dynamic import, which can read any name) from
 * `specifier`, whose library partition root is held: it offers only `exports`, the names the
 * installed packages that depend on it use.
 */
export class ClientHeldExportError extends ClientCompileError {
  override readonly code = CLIENT_HELD_EXPORT_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "remove-import";
    readonly params: {
      readonly specifier: string;
      readonly name: string;
      readonly exports: readonly string[];
    };
  };
  constructor(slot: SlotId, specifier: string, name: string, exports: readonly string[]) {
    const detail =
      `${name === "*" ? "a namespace or dynamic import" : `import of ${JSON.stringify(name)}`} of ` +
      `${JSON.stringify(specifier)} cannot load in the browser: the library partition holds it only for other ` +
      `installed packages, with ${exports.map((exported) => JSON.stringify(exported)).join(", ")}`;
    super(slot, "specifier", detail);
    this.name = "ClientHeldExportError";
    this.message = `${CLIENT_HELD_EXPORT_CODE}: ${detail}`;
    this.repair = { id: "remove-import", params: { specifier, name, exports: [...exports] } };
  }
}

/**
 * An import of `specifier`, whose installed package cannot load in the browser for `reason`
 * (KST_DEPENDENCY_COMPUTED_REQUIRE–KST_DEPENDENCY_IMPORT_UNRESOLVED). `detail` names the file or edge at fault; `pkg` is the package the repair
 * replaces or reinstalls, the specifier's own by name when the build did not reach one.
 */
export class ClientInstalledPackageError extends ClientCompileError {
  override readonly code: (typeof CLIENT_INSTALLED_PACKAGE_CODES)[ClientInstalledPackageReason];
  override readonly fault = "user" as const;
  override readonly params: {
    readonly slot: string;
    readonly phase: string;
    readonly specifier: string;
    readonly reason: ClientInstalledPackageReason;
    readonly detail: string;
  };
  override readonly repair: {
    readonly id: "replace-dependency" | "reinstall-dependencies";
    readonly params: { readonly package: string; readonly version: string | null };
  };
  constructor(
    specifier: string,
    reason: ClientInstalledPackageReason,
    detail: string,
    pkg?: Readonly<{ name: string; version: string }>,
  ) {
    const code = CLIENT_INSTALLED_PACKAGE_CODES[reason];
    const text = `${JSON.stringify(specifier)} cannot load in the browser (${reason}: ${detail})`;
    super("<ecosystem>", "specifier", text);
    this.name = "ClientInstalledPackageError";
    this.code = code;
    this.message = `${code}: ${text}`;
    this.params = { slot: "<ecosystem>", phase: "specifier", specifier, reason, detail };
    const name =
      pkg?.name ??
      (specifier.startsWith("@")
        ? specifier.split("/").slice(0, 2).join("/")
        : specifier.split("/")[0]!);
    this.repair = {
      id: reason === "not-locked" ? "reinstall-dependencies" : "replace-dependency",
      params: { package: name, version: pkg?.version ?? null },
    };
  }
}

export class ClientReservedAttributeError extends ClientCompileError {
  override readonly code = CLIENT_RESERVED_ATTRIBUTE_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "rename-reserved-attribute";
    readonly params: { readonly name: "data-tro" | "data-tro-table" };
  };
  constructor(slot: SlotId, name: "data-tro" | "data-tro-table") {
    const detail = `attribute ${JSON.stringify(name)} is reserved for server-rendered page evidence`;
    super(slot, "transform", detail);
    this.name = "ClientReservedAttributeError";
    this.message = `${CLIENT_RESERVED_ATTRIBUTE_CODE}: ${detail}`;
    this.repair = { id: "rename-reserved-attribute", params: { name } };
  }
}

/** An authored import of a specifier no browser library serves (`isInternalPartitionSpecifier`). */
export class ClientUnloadableSpecifierError extends ClientCompileError {
  override readonly code = CLIENT_UNLOADABLE_SPECIFIER_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "remove-import";
    readonly params: { readonly specifier: string };
  };
  constructor(slot: SlotId, specifier: string) {
    const detail = `${JSON.stringify(specifier)} is not an installed browser library`;
    super(slot, "specifier", detail);
    this.name = "ClientUnloadableSpecifierError";
    this.message = `${CLIENT_UNLOADABLE_SPECIFIER_CODE}: ${detail}`;
    this.repair = { id: "remove-import", params: { specifier } };
  }
}

/**
 * An authored binding of `path` spelled exactly as the name Karst emits for one of the file's
 * module-scope bindings (`moduleScopeBindingName`: `name$` and 32 hex digits of its path hash).
 */
export class ClientReservedBindingError extends ClientCompileError {
  override readonly code = CLIENT_RESERVED_BINDING_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "rename-declaration";
    readonly params: { readonly name: string };
  };
  constructor(slot: SlotId, name: string) {
    const detail = `binding ${JSON.stringify(name)} is the name Karst emits for a module-scope binding of this file`;
    super(slot, "transform", detail);
    this.name = "ClientReservedBindingError";
    this.message = `${CLIENT_RESERVED_BINDING_CODE}: ${detail}`;
    this.repair = { id: "rename-declaration", params: { name } };
  }
}

/**
 * An interpreted module declares more than one Router query over the server function one import
 * binding `local` names. The interpreter links each imported server binding to one query.
 */
export class ClientSharedQuerySourceError extends ClientCompileError {
  override readonly code = CLIENT_SHARED_QUERY_SOURCE_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "import-server-function-per-query";
    readonly params: { readonly local: string; readonly path: string };
  };
  constructor(slot: SlotId, path: string, local: string) {
    const detail =
      `two Router queries in an interpreted module read the server function ${JSON.stringify(local)}; ` +
      "import it once per query under its own local name";
    super(slot, "transform", detail);
    this.name = "ClientSharedQuerySourceError";
    this.message = `${CLIENT_SHARED_QUERY_SOURCE_CODE}: ${detail}`;
    this.repair = { id: "import-server-function-per-query", params: { local, path } };
  }
}

export class ClientDuplicateBindingError extends ClientCompileError {
  override readonly code = CLIENT_DUPLICATE_BINDING_CODE;
  override readonly fault = "user" as const;
  readonly repair: {
    readonly id: "rename-duplicate-binding";
    readonly params: { readonly name: string; readonly path: string };
  };
  constructor(path: string, name: string) {
    const detail =
      `duplicate binding ${JSON.stringify(name)} in ${JSON.stringify(path)}: ` +
      `JavaScript rejects a second declaration of this name`;
    super(`${path}#${name}` as SlotId, "transform", detail);
    this.name = "ClientDuplicateBindingError";
    this.message = `${CLIENT_DUPLICATE_BINDING_CODE}: ${detail}`;
    this.repair = { id: "rename-duplicate-binding", params: { name, path } };
  }
}

/**
 * Branded missing-client-entry fault. Remap must switch on this token
 * (`kind` / `instanceof`), never on (`slot`, `phase`) === ("<project>", "transform").
 */
export const CLIENT_MISSING_CLIENT_ENTRY_KIND = "missing-client-entry" as const;

export class ClientMissingClientEntryError extends ClientCompileError {
  readonly kind = CLIENT_MISSING_CLIENT_ENTRY_KIND;
  constructor() {
    super("<project>", "transform", "revision has no client declaration to enter");
    this.name = "ClientMissingClientEntryError";
  }
}

/**
 * Branded ambiguous-entry fault. Not {@link ClientMissingClientEntryError}:
 * candidates exist; sort order must not pick one.
 */
export const CLIENT_AMBIGUOUS_CLIENT_ENTRY_KIND = "ambiguous-client-entry" as const;

export class ClientAmbiguousClientEntryError extends ClientCompileError {
  override readonly code = CLIENT_AMBIGUOUS_ENTRY_CODE;
  override readonly fault = "user" as const;
  readonly kind = CLIENT_AMBIGUOUS_CLIENT_ENTRY_KIND;
  override readonly repair: {
    readonly id: "name-the-client-entry";
    readonly params: {
      readonly candidates: readonly string[];
      readonly rung: number;
      readonly entryModule: string;
    };
  };
  /** `entryModule` is the configured entry module, whose default export marks the entry. */
  constructor(candidates: readonly string[], rung: number, entryModule: string) {
    const listed = [...candidates].sort();
    const detail =
      `revision has ${listed.length} client entries (${listed.map((c) => JSON.stringify(c)).join(", ")}); ` +
      `export the entry component as default from ${entryModule}, or leave exactly one component at this entry-selection rung`;
    super("<project>", "transform", detail);
    this.name = "ClientAmbiguousClientEntryError";
    this.message = `${CLIENT_AMBIGUOUS_ENTRY_CODE}: ${detail}`;
    this.repair = {
      id: "name-the-client-entry",
      params: { candidates: listed, rung, entryModule },
    };
  }
}

export class ClientInvalidDefaultClientEntryError extends ClientCompileError {
  override readonly code = CLIENT_INVALID_DEFAULT_ENTRY_CODE;
  override readonly fault = "user" as const;
  override readonly repair: {
    readonly id: "export-default-component";
    readonly params: { readonly candidates: readonly string[]; readonly rung: number };
  };
  constructor(candidates: readonly string[], rung: number) {
    const listed = [...candidates].sort();
    const detail =
      `default client entry at resolver rung ${rung} is not a component ` +
      `(${listed.map((item) => JSON.stringify(item)).join(", ")})`;
    super("<project>", "transform", detail);
    this.name = "ClientInvalidDefaultClientEntryError";
    this.message = `${CLIENT_INVALID_DEFAULT_ENTRY_CODE}: ${detail}`;
    this.repair = {
      id: "export-default-component",
      params: { candidates: listed, rung },
    };
  }
}

/** Diagnostic-only occurrence metadata; never part of executable compiler authority. */
export interface ClientSourceOriginsV1 {
  readonly warnings?: readonly ClientSourceMapWarningV1[];
  readonly canonicalSource: string;
  readonly source: Readonly<{ path: string; text: string; fingerprint: string }>;
  readonly spans: readonly Readonly<{
    generatedStart: number;
    generatedEnd: number;
    authoredStart: number;
    authoredEnd: number;
    occurrencePath: string;
  }>[];
  readonly generatedRanges: readonly Readonly<{ start: number; end: number }>[];
}

export interface ClientSourceMapRepairParamsV1 {
  readonly stage: "origins" | "projection" | "transform" | "merge" | "binding";
  readonly path: string;
  readonly reason:
    | "missing-origin"
    | "invalid-map"
    | "invalid-span"
    | "canonical-mismatch"
    | "conflicting-origin";
}

export interface ClientSourceMapWarningV1 {
  readonly code: "KST_CLIENT_SOURCE_MAP_PARTIAL";
  readonly fault: "system";
  readonly severity: "warning";
  readonly message: string;
  readonly params: ClientSourceMapRepairParamsV1;
  readonly repair: Readonly<{ id: "report-system-fault"; params: ClientSourceMapRepairParamsV1 }>;
}

export interface ClientDebugArtifactV1 {
  readonly kind: "source-map" | "source";
  readonly url: string;
  readonly hash: string;
  readonly bytes: Uint8Array;
}

export interface EmittedModule {
  readonly bytes: Uint8Array;
  readonly hash: string;
  readonly url: string;
  readonly map: Uint8Array;
  readonly debugArtifacts?: readonly ClientDebugArtifactV1[];
  readonly sourceMapWarnings?: readonly ClientSourceMapWarningV1[];
}

/** The base library module and its export names, sorted. */
export interface ClientLibraryModule extends EmittedModule {
  readonly exports: readonly string[];
}

export interface DroppedName {
  readonly name: string;
  readonly from: string;
}

export type AuthoredImportTargetPlan =
  | Readonly<{ kind: "project-namespace"; namespaceId: string }>
  | Readonly<{ kind: "module"; specifier: string }>;

export type AuthoredImportTablePlan = Readonly<{
  /** Canonical normalized identity of the importing source module. */
  importerIdentity: string;
  importer: string;
  entries: readonly Readonly<{
    authoredSpecifier: string;
    target: AuthoredImportTargetPlan;
  }>[];
}>;

export type ResolvedAuthoredImportTable = AdmittedDynamicImportTable;

/**
 * One installed namespace thunk, and everything that decides its text: the rows of a revision
 * are equal to the installed ones exactly when the installed thunk is correct for it (the patch
 * loader reloads otherwise). An export's `emitted` is the slot id of a component export (it
 * holds `#`, which no emitted name does), `slotCallExportV1` of a function slot body, and
 * the emitted scope name of any other export.
 */
export type ProjectNamespacePlan = AuthoredProjectNamespace;

export interface ClientResolvedProjectExportV1 {
  readonly authored: string;
  readonly targetSlot: SlotId;
  /**
   * `entry`: a component. `call`: a function that is a slot body (it holds an `import()`), read
   * through `_$ref(slot, "call")`. `scope`: a binding of the target's module scope record.
   */
  readonly targetPlacement: "scope" | "entry" | "call";
}

export interface ClientResolvedProjectSpecifierV1 {
  readonly importerPath: string;
  /**
   * The key the compile joins on: the routed manifest specifier of a static import (the
   * declaring module's canonical spelling, `ImportBinding.specifier`), or the literal text of a
   * dynamic `import()`, which its runtime import table matches.
   */
  readonly routedSpecifier: string;
  readonly targetPath: string;
  readonly targetModuleId: string;
  /** Named imports carry only the requested rows; namespace/dynamic imports carry the target roster. */
  readonly exports: readonly ClientResolvedProjectExportV1[];
  /**
   * An import statement's target a computed `import()` of the importer may load
   * (`computedImportStatementSpecifiersV1`): it takes an import-table entry. Part of the importer's
   * compile reuse key, so a target that starts or stops re-exporting a value re-derives it.
   */
  readonly computedImportTarget?: true;
}

/** Exact current owner inputs shared by cold and warm partition construction. */
export interface ClientOwnerCompilationFactsV1 {
  readonly revision: 1;
  readonly entry: SlotId;
  readonly resolvedProjectSpecifiers: readonly ClientResolvedProjectSpecifierV1[];
}

export interface ClientOwnerResolvedTargetInputV1 {
  /** As `ClientResolvedProjectSpecifierV1.routedSpecifier`. */
  readonly routedSpecifier: string;
  readonly targetPath: string;
  readonly targetModuleId: string;
  /** As `ClientResolvedProjectSpecifierV1.computedImportTarget`. */
  readonly computedImportTarget?: true;
  /** Exact indexed target declarations required by this import. */
  readonly exports: readonly Readonly<{
    readonly authored: string;
    readonly declaration: NormNode;
  }>[];
}

/**
 * The library partition's barrel table (`library-partition.ts`): entry specifier to export name to
 * the root specifier and export name that define it. A browser import of a mapped name binds that
 * root, so it loads the root's closure instead of the whole entry.
 */
export type LibraryPartitionBarrels = ReadonlyMap<
  string,
  ReadonlyMap<string, readonly [specifier: string, name: string]>
>;

export interface EmitRevisionInput {
  /** Authored debugging artifacts are opt-in; intermediate compiler maps remain internal. */
  readonly authoredSourceMaps?: boolean;
  /**
   * The partition's barrel table. Client compilation binds each mapped installed import to its
   * defining root: the roster, the printed imports and interpreted bindings name that root.
   */
  readonly barrels?: LibraryPartitionBarrels;
  /**
   * `execution.attachmentHooks`: emit dormant attachment hooks into DOM
   * modules. Present only when on, so setting-off compile jobs, keys and layouts are unchanged.
   */
  readonly attachmentHooks?: true;
  /**
   * `execution.runtimeTracking`, independent of `attachmentHooks`. Present
   * only as `false`, so tracking-on compile jobs, keys and layouts are unchanged; absent means on.
   */
  readonly runtimeTracking?: false;
  readonly projectId: string;
  /** Current revision binding, retained on the main thread separately from canonical jobs. */
  readonly sourceOrigins?: ReadonlyMap<SlotId, ClientSourceOriginsV1>;
  readonly generatedSourceSlots?: ReadonlySet<SlotId>;
  /** Complete verified successor roster used to check compiler site inputs. */
  readonly authoredSiteRoster?: AuthoredSiteRoster;
  /**
   * The interpreted client graph. Its slots never enter a
   * compile job: the emission prepares the record once with the served library identity, and
   * the browser installs the published units and record as data.
   */
  readonly interpretedClient?: InterpretedClientEmissionV1;
  /** Authenticated wrap targets imported by an addressed owner but compiled in another partition. */
  readonly resolvedProjectEntrySlots?: readonly SlotId[];
  readonly declarations: readonly {
    readonly def: SlotId;
    /** Authored declaration owner for generated query/action companion slots. */
    readonly ownerAuthoredSlot?: SlotId;
    readonly source: string;
    readonly nfIdOf: NfIdLookup;
    readonly authoredSites?: readonly AuthoredSiteEmissionInputV1[];
    /** Statement-level roster rows this declaration owns; signal-origin refs. */
    readonly authoredStatements?: readonly AuthoredStatementEmissionInputV1[];
    readonly placement?: "entry" | "scope" | "initializer";
    /** Synthetic declaration that allocates one admitted operation lexical. */
    readonly admittedServerStub?: AdmittedServerOperationStub;
    /** Empty authored carrier; executable binding is owned by each consuming partition. */
    readonly admittedServerDeclarationCarrier?: true;
    /**
     * Exact source-binding provenance for operation references used by this
     * declaration. Planned before allocation/remap; emission must not recover
     * it from the final identifier spelling.
     */
    readonly admittedServerUses?: readonly AdmittedServerOperationStub[];
    /** Synthetic callable passed to one emitted native Router query(...). */
    readonly nativeRouterQueryStub?: NativeRouterQueryStub;
    /** Exact native query references this declaration closes over. */
    readonly nativeRouterQueryUses?: readonly NativeRouterQueryStub[];
  }[];
  readonly entry: SlotId; // selected by the default-first client-entry resolver
  /** Authored source carrier even when a generated Router slot is the executable entry. */
  readonly entryCarrier?: SlotId;
  readonly foreignSpecifiers: readonly string[];
  /** Names the client saw as bindings and chose not to emit under that spelling. */
  readonly droppedNames?: readonly DroppedName[];
  /** Per source-file identifier remaps (original spelling → emitted spelling). */
  readonly fileRemaps?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * Wrap-resident remaps (declared `ComponentDecl` names and project-import
   * locals whose target lives wrap-only). Applied only to wrap chunks so a
   * leftover module-scope reference keeps the original spelling and hits the
   * drop check (KST_CLIENT_COMPILE_FAILED), rather than being rewritten to a wrap-only name.
   * A value read or direct call of a component is not such a leftover: see `componentRefs`.
   */
  readonly wrapRemaps?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * Per source file: each name it has for a project component (a declared `ComponentDecl` or a
   * project-import local that resolves to one) and that component's slot. A value read of such a
   * name is the slot handle (`_$ref(slot)`) in every chunk, the component's own included, so the
   * value is one object everywhere and follows a patch of the component. A direct call from
   * another chunk runs the slot's current definition (`_$ref(slot, "call")`).
   */
  readonly componentRefs?: ReadonlyMap<string, ReadonlyMap<string, SlotId>>;
  /** Per source file: its names for function slot bodies and their slots (`functionRefs`). */
  readonly functionRefs?: ReadonlyMap<string, ReadonlyMap<string, SlotId>>;
  readonly authoredImportTables?: readonly AuthoredImportTablePlan[];
  readonly projectNamespaces?: readonly ProjectNamespacePlan[];
  /** Authenticated URL modules supplied by the admitting host. */
  readonly authenticatedModules?: ReadonlyMap<string, EmittedModule>;
  /**
   * The release's server identity table (`nativeServerIdentitiesV1` of its admitted native data).
   * Only the interpreted client's linked records read it (`clientTransportIndexOf`).
   * It never enters a compile job, a link input or owner authority, so a server body edit
   * leaves those equal.
   */
  readonly nativeServerIdentities?: NativeServerIdentitiesV1;
  /**
   * Injected Router-query census. Absent: authored Router query stays ordinary.
   * Present: classified uses lower to QueryRuntime; a use whose query is
   * missing refuses rather than guessing a projection.
   */
  readonly nativeRouterQueries?: NativeRouterQueryCensusInput;
  /** Per-slot rewrite plans derived from {@link nativeRouterQueries}. */
  readonly managedQueryReads?: readonly ManagedQueryReadPlan[];
  /** The admitted route/read roster and executable Router emission plan. */
  readonly nativeRouterTree?: AdmittedNativeRouterTreeProjection;
  /** Runtime delivery roster derived only from the admitted native Router artifact. */
  readonly nativeActiveKeyDelivery?: NativeActiveKeyDeliveryInput;
  /**
   * The complete action/active-view publication plan from the admitted Router artifact plus the
   * delivery roster.
   */
  readonly nativeSingleFlightPublication?: NativeSingleFlightPublicationPlan;
  /**
   * The detached action-use occurrence projection. The emitter consumes the
   * complete expected roster but performs no action/reference rewrite.
   */
  readonly nativeRouterActionEmission?: AdmittedNativeRouterActionEmissionProjection;
  /** Candidate action/reference rewrite plan; not a ReleaseImage projection. */
  readonly managedRouterActions?: AdmittedNativeRouterActionProjection;
}

export type NativeQueryComputationKind =
  | "createMemo"
  | "createProjection"
  | "createOptimistic"
  | "createOptimisticStore"
  | "direct";

/** Canonical, runtime-verified managed-query binding authority. */
export type ManagedQueryBindingId =
  | `decl:${number}:${number}:${number}:${number}`
  | `import:${string}:${string}:${string}`
  | `module:${SlotId}`
  | `local:${string}:${string}:${string}`;

/** Compiler-only plan-bound factories; never contains the broad client context. */
export const MANAGED_QUERY_FACTORIES_BINDING = "_$managedQueryFactories" as const;

export interface NativeQueryUseSite {
  readonly queryUseSiteId: string;
  readonly ownerSlot: SlotId;
  readonly bindingId: ManagedQueryBindingId;
  readonly invocation: NativeQueryComputationKind;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly contract: Pick<QueryContract, "arguments" | "result">;
  readonly sourceUse: {
    readonly path: string;
    readonly start: number;
    readonly end: number;
    readonly role: "call" | "value";
    readonly occurrencePath: string;
  };
  readonly printed: PrintedAuthoredUseRecord;
}

export interface NativeRouterQueryCensusInput {
  readonly queries: readonly NativeRouterQueryRecord[];
  readonly sources: readonly Readonly<{
    readonly serverReferenceId: string;
    readonly modulePath: string;
    readonly exportName: string;
  }>[];
  readonly bindings: readonly Readonly<{
    readonly bindingId: ManagedQueryBindingId;
    readonly queryId: string;
    readonly references: readonly string[];
  }>[];
  readonly uses: readonly NativeQueryUseSite[];
}

export interface ManagedQueryReadPlan {
  readonly ownerSlot: SlotId;
  readonly bindingId: ManagedQueryBindingId;
  readonly queryUseSiteId: string;
  readonly invocation: NativeQueryComputationKind;
  /** The query's source key; its version and source reference are per-release table data. */
  readonly queryId: string;
  readonly contract: NativeQueryUseSite["contract"];
  readonly sourceUse: NativeQueryUseSite["sourceUse"];
  readonly printed: PrintedAuthoredUseRecord;
  /**
   * Absent only on compiler fixtures without an admitted Router artifact; such a read cannot
   * auto-refresh.
   */
  readonly delivery?: NativeManagedQueryDeliveryInput;
}

export interface NativeManagedQueryDeliveryInput {
  readonly settlement: NativeQuerySettlement;
  readonly activeLeafRouteIds: readonly string[];
}

export interface NativeActiveKeyDeliveryReadInput extends NativeManagedQueryDeliveryInput {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly ownerRouteIds: readonly string[];
}

export interface NativeActiveKeyDeliveryInput {
  readonly revision: 1;
  readonly reads: readonly NativeActiveKeyDeliveryReadInput[];
}

export interface NativeRouterQueryReferenceEmissionInput {
  readonly querySiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly sourceServerReferenceId: string;
  readonly modulePath: string;
  readonly exportName: string;
  /** A declaration inside a component: its NF path in the module (`NativeRouterQueryRecord`). */
  readonly declarationOccurrencePath?: string;
  readonly routerKey: string;
  readonly contract: Pick<QueryContract, "arguments" | "result">;
}

export interface NativeRouterComponentEmissionInput {
  readonly localName: string | null;
  readonly containerSlot: SlotId;
  readonly slot: SlotId;
}

export interface NativeRouterPreloadCallEmissionInput {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly queryModulePath: string;
  readonly queryExportName: string;
  readonly ownerSlot: SlotId;
  readonly sourceUse: Readonly<{
    path: string;
    start: number;
    end: number;
    role: "call";
    occurrencePath: string;
  }>;
  readonly arguments: readonly NativePreloadExpression[];
}

export interface NativeQueryRosterEntryInput {
  readonly queryUseSiteId: string;
  readonly queryId: string;
  readonly queryVersion: string;
  readonly ownerRouteIds: readonly string[];
  readonly arguments: readonly NativePreloadExpression[];
  readonly settlement: "route-preload" | "active-key" | "ordinary-revalidation";
}

interface NativeRouterFilePagesEmissionInput {
  readonly structure: NativeFileRoutePagesV1;
  readonly pages: readonly Readonly<{
    routeId: string;
    component: SlotId;
    config: SlotId | null;
  }>[];
}

export interface NativeRouterTreeProjectionInput {
  readonly emission: Readonly<{
    readonly syntheticRoot: boolean;
    /**
     * The page-tree owner: the authored `createRouter` table, the authored file-routes Router,
     * or the generated root over the client entry.
     */
    readonly owner: NativeRouteRootOwnerV1;
    /**
     * Exactly with a file-routes owner: the image's bound page structure and, per page in manifest
     * order, its default export's component slot and its `route` declaration slot (null without
     * one). The Router initializer generates `virtual:file-routes` from these rows.
     */
    readonly filePages?: NativeRouterFilePagesEmissionInput;
    readonly queryReferences: readonly NativeRouterQueryReferenceEmissionInput[];
    readonly authoredRouteSourceSlots: readonly SlotId[];
    readonly authoredPreloadOwnerSlots: readonly SlotId[];
    readonly preloadCalls: readonly NativeRouterPreloadCallEmissionInput[];
    readonly components: readonly NativeRouterComponentEmissionInput[];
  }>;
  readonly routes: readonly NativeRouteRecord[];
  readonly reads: readonly NativeQueryReadRecord[];
  readonly activeView: readonly NativeActiveViewRosterEntry[];
  readonly serverPreloadRoster: readonly NativeQueryRosterEntryInput[];
  readonly clientQueryRoster: readonly NativeQueryRosterEntryInput[];
}

export type AdmittedNativeRouterTreeProjection = NativeRouterTreeProjectionInput;

export interface NativeRouterQueryStub {
  readonly ownerSlot: SlotId;
  readonly emittedName: string;
  readonly publicQueryEmittedName: string;
  readonly querySiteId: string;
  readonly queryId: string;
  /**
   * The callable key (`nativeCallableKeyOf`, transport `"query"`) of the query's source reference:
   * the generated Solid reference id. The query's version and source reference are per-release
   * data the runtime reads from its release's identity table by `queryId`.
   */
  readonly sourceCallableKey: string;
  readonly routerKey: string;
  readonly contract: Pick<QueryContract, "arguments" | "result">;
}

export type NativeRouterActionUseKind =
  | "call"
  | "invoker"
  | "bound"
  | "form"
  | "hook"
  | "submissions"
  | "submission-operation"
  | "delegation-target";

/** Minimal service-owned structural projection admitted by the emitter. */
export interface NativeRouterActionEmissionUseInput {
  readonly emissionOccurrenceId: string;
  readonly actionUseSiteIds: readonly string[];
  readonly kinds: readonly NativeRouterActionUseKind[];
  /** Root-neutral helper calls required by these single-root transfer occurrences. */
  readonly delegationTargetIds?: readonly string[];
  readonly ownerSlot: SlotId;
  readonly sourceUse: {
    readonly path: string;
    readonly start: number;
    readonly end: number;
    readonly role: "call" | "value";
    readonly occurrencePath: string;
  };
  readonly printed: PrintedAuthoredUseRecord;
  readonly expectedText: string;
}

/** Raw closed projection received from the service-owned compile witness. */
export interface NativeRouterActionEmissionProjectionInput {
  readonly occurrenceIds: readonly string[];
  readonly uses: readonly NativeRouterActionEmissionUseInput[];
}

export interface NativeRouterActionRootProjectionInput {
  readonly actionRootId: string;
  readonly declarationId: string;
  /** The declaration's NF path in its module (`root.<statement>...`): one module may hold `declarationId` twice. */
  readonly declarationOccurrencePath: string;
  readonly modulePath: string;
  readonly exportName: string;
  readonly sourceKind: "named" | "inline";
  readonly sourceDeclarationId: string;
  readonly serverReferenceId: string;
  readonly actionProjectionId: string;
  readonly inlineReferenceExportName?: string;
}

export interface NativeRouterActionEmissionFactInput {
  readonly kind: "action" | "server-reference";
  readonly side: "client" | "server";
  readonly modulePath: string;
  readonly exportName: string;
  readonly projectionId: string;
}

export interface NativeRouterActionProjectionInput {
  readonly actions: readonly NativeRouterActionRecord[];
  readonly roots: readonly NativeRouterActionRootProjectionInput[];
  readonly emission: readonly NativeRouterActionEmissionFactInput[];
}

export type AdmittedNativeRouterActionProjection = NativeRouterActionProjectionInput;

/** Client-admitted source/print correspondence retained through emission. */
export type AdmittedNativeRouterActionEmissionUse = NativeRouterActionEmissionUseInput;

export interface AdmittedNativeRouterActionEmissionProjection {
  readonly occurrenceIds: readonly string[];
  readonly uses: readonly AdmittedNativeRouterActionEmissionUse[];
}

export interface AdmittedServerReferenceOccurrence {
  readonly declarationId: string;
  readonly ownerId: string;
  readonly occurrence: string;
  readonly callableId: string;
  readonly operationVersion: string;
}

/**
 * Compiler-owned operation stub after whole-revision allocation. The emitted
 * name is the allocator's final spelling; generated code never uses the
 * pre-allocation binding. The stub names its server callable by its callable key
 * (`nativeCallableKeyOf`), never by the per-release reference id: the runtime resolves that from
 * its release's identity table when a call is sent, so a server body edit leaves the stub alone.
 */
export interface AdmittedServerOperationStub {
  readonly callableKey: string;
  readonly emittedName: string;
  readonly binding:
    | {
        readonly callableKey: string;
      }
    | {
        readonly actionProjectionId: string;
        readonly declarationSiteId: string;
        readonly callableKey: string;
      };
}

export interface AdmittedServerReferenceBinding {
  readonly modulePath: string;
  readonly exportName: string;
  readonly serverReferenceId: string;
}

export type AdmittedServerReferenceRecord = NativeServerReferenceRecord;

/** Server references admitted by the native data-operation projection. */
export interface AdmittedServerReferences {
  readonly pins: {
    readonly programId: string;
    readonly activationId: string;
  };
  readonly references: readonly AdmittedServerReferenceRecord[];
  readonly bindings: readonly AdmittedServerReferenceBinding[];
  readonly occurrences: readonly AdmittedServerReferenceOccurrence[];
}

/** Pre-merge executable compiler output for one source or generated owner. */
export interface ClientCompiledLinkChunkV1 {
  readonly sourceMapWarnings?: readonly ClientSourceMapWarningV1[];
  readonly slot: SlotId;
  readonly ownerPath: string;
  /** Lexical preludes retain owner authority but do not register a runtime slot. */
  readonly registersSlot?: false;
  readonly code: string;
  readonly map: unknown;
  readonly sites: SiteTable;
  readonly authoredSiteBindings: readonly AuthoredSiteTokenBindingV1[];
  readonly authoredSiteAttributes: readonly AuthoredSiteStaticAttributesV1[];
  readonly signalFacts: EmittedSignalFactsV1;
  /** Head-independent count of `_$origin` wraps this chunk emitted. */
  readonly signalOriginTags: number;
  readonly siteTree: readonly ClientSiteTreeNodeV1[] | undefined;
  readonly admittedServerStubs: readonly AdmittedServerOperationStub[];
  readonly declaredAdmittedNames: readonly string[];
  readonly nativeRouterQueryStubs: readonly NativeRouterQueryStub[];
  readonly declaredNativeRouterQueryNames: readonly string[];
  /** The names `code` reads from `import.meta.env` with a literal key, sorted and unique. */
  readonly environmentNames: readonly string[];
  /** Attachment support facts of this declaration's DOM output; present only with `attachmentHooks`. */
  readonly attachmentSupport?: AttachmentSupportTableV1;
  /** The chunk calls `_$track` (runtime tracking on, DOM target): the register binds it. */
  readonly runtimeTracking?: true;
}

/** Authenticated, content-addressed input to the deterministic client linker. */
export interface ClientCompiledOwnerV1 {
  readonly revision: 1;
  readonly path: string;
  readonly authorityBytes: Uint8Array;
  readonly authorityId: `b3:${string}`;
}

export interface ClientCompiledOwnerEmissionV1 {
  readonly owners: readonly ClientCompiledOwnerV1[];
  readonly entry: SlotId;
  readonly entryPath: string;
  readonly ecosystem: EmittedModule | undefined;
  readonly dynamicModules: readonly EmittedModule[];
}

/** Canonical executable-recipe authority; it is data and is never loaded as JavaScript. */
export interface ClientLinkCompositionAuthorityV1 {
  readonly revision: 1;
  readonly bytes: Uint8Array;
  readonly authorityId: `b3:${string}`;
}

/** The interpreted client half of one emission. */
interface InterpretedClientEmissionV1 {
  /** Every entry slot and one module-scope slot per unit: registered by the install operation. */
  readonly slots: ReadonlySet<SlotId>;
  /**
   * Prepare the units and the record once, cold, with the served library module that installs
   * each specifier. Called by the emission after the library and ecosystem are known.
   */
  readonly prepare: (installedLibraryIdOf: InstalledLibraryIdOf) => PreparedNfRecord;
}

export interface EmitRevisionOutput {
  readonly cold: EmittedModule;
  readonly library: EmittedModule;
  /** The prepared client NF record whose id the cold module commits. */
  readonly interpreted?: PreparedNfRecord;
  /** Exact owner chunks consumed by the same linker that emitted `cold`. */
  readonly linkOwners: readonly ClientCompiledOwnerV1[];
  readonly ecosystem: EmittedModule | undefined;
  readonly sites: ReadonlyMap<SlotId, SiteTable>;
  readonly authoredSiteBindings: readonly EmittedAuthoredSiteBindingV1[];
  /** Static-attribute digests for every authored element, canonical order. */
  readonly authoredSiteAttributes: readonly AuthoredSiteStaticAttributesV1[];
  readonly signalFacts: EmittedSignalFactsV1;
  readonly ecosystemTouched: readonly string[];
  readonly dynamicModules: readonly EmittedModule[];
  readonly authoredImportTables: readonly ResolvedAuthoredImportTable[];
  readonly projectNamespaces: readonly ProjectNamespacePlan[];
  /** Full-emit proof: every keyed selector is inspectable and closed. */
  readonly keyedCallbacksClosed: boolean;
  /** The exact candidate action emission-plan facts retained as compiler evidence. */
  readonly managedRouterActionEmission?: readonly NativeRouterActionEmissionFactInput[];
  /** Evidence for the exact route/read roster consumed by this emit. */
  readonly nativeRouterTreeEmission?: AdmittedNativeRouterTreeProjection;
  /** Evidence for the active-view delivery roster derived from the admitted Router artifact. */
  readonly nativeActiveKeyDeliveryEmission?: NativeActiveKeyDeliveryInput;
  /** Evidence for the exact action/active-view publication roster. */
  readonly nativeSingleFlightPublicationEmission?: NativeSingleFlightPublicationPlan;
  /**
   * Attachment support facts by declaration slot, from the DOM output; present only with
   * `attachmentHooks`. The executable owner authority covers each chunk's table.
   */
  readonly attachmentSupport?: ReadonlyMap<SlotId, AttachmentSupportTableV1>;
}

// ONE object, both arms, and REAL here rather than an empty placeholder. The stub fence
// covers exported FUNCTIONS; a `const {}` slips through it, and with bare defaults the backend
// emits `import { template } from "dom"` — so both arms would go green over a module importing
// from nothing, with `optionsEqual` true and meaningless.
export const JSX_BACKEND_OPTIONS = {
  moduleName: "@solidjs/web", // the specifier the library rewrite maps to the library URL
  generate: "dom",
  hydratable: true, // claim compatible SSR nodes instead of cloning a detached client tree
  builtIns: [], // LOAD-BEARING: a non-empty list makes the backend inline
  // <Show>/<For> instead of calling them, and the _$at wrapper
  // substitution would have nothing to wrap
  lowerShow: false, // LOAD-BEARING for the same reason: 2.0.0 production builds lower <Show> to a ternary
  wrapConditionals: true,
  contextToCustomElements: false,
  delegateEvents: true,
} as const;
