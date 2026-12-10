/** Effect model: edges and tiers. */

import type {
  BindingRef,
  ExternalPartitionTarget,
  LinkedBinding,
  NfDiagnostic,
  NfEntry,
  NfRecordView,
  NormNode,
} from "@karst/nf-core";

export type Tier = "exact" | "entity" | "envelope";

export type EffectKind = "reads" | "writes" | "calls";

/**
 * One effect edge. Subjects:
 *   data        — "Task" | "Task.status" | "db.*"
 *   external    — "email.send" (capability call path)
 *   env         — "env.API_URL"
 *   context     — "ctx.me.role"
 *   module state— "module:hits" (implicit entity)
 */
export interface EffectEdge {
  readonly kind: EffectKind;
  readonly subject: string;
  readonly tier: Tier;
}

/**
 * A local binding whose module specifier resolves to a publisher-minted
 * capability module. Imports live beside the NF, so the caller supplies the
 * binding and the capability path it denotes (`DB` from `karst/db` →
 * `["db"]`). Aliases and namespace imports differ only in `local`.
 */
export interface CapabilityImport {
  readonly local: string;
  readonly path: readonly string[];
  /**
   * Present only for `import * as local`: the capability module's sole
   * canonical export. The local receives a frozen namespace object whose one
   * property names the value at `path`; it is not itself that capability.
   */
  readonly namespaceExport?: string;
}

/**
 * A named import the gate cannot read into — a package specifier the project
 * does not own. Imports live beside the NF,
 * not in it (`nf` keeps `{ local, imported, specifier }` per file), so the
 * caller names them; the analyzer resolves `local` to a foreign value that
 * emits `calls foreign:<specifier>#<imported>` (envelope) when called, iterated,
 * coerced or escaped, and charges every {@link GrantDecl} beside it.
 */
export interface ForeignImport {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
}

/**
 * One grant the analyzed module's execution context holds — what foreign code
 * reached from this module may exercise without being handed anything.
 * Rendered `calls grant:<grant>` (envelope). Policy is the caller's: a stricter
 * tier passes a narrower roster; effects owns no roster of its own.
 */
export interface GrantDecl {
  readonly grant: string;
}

/** Subject prefix of a foreign callee edge: `foreign:<specifier>#<imported>`. */
export const FOREIGN_SUBJECT_PREFIX = "foreign:";
/** Subject prefix of a grant edge: `grant:<grant>`. */
export const GRANT_SUBJECT_PREFIX = "grant:";

/**
 * True for the two subjects the gate cannot read into and the author cannot
 * narrow: a directly imported package callee and a grant the execution context
 * already holds. Every consumer that
 * reasons about "an external call the author could route, confirm or restore"
 * must exclude them, or it names a repair that does not exist. One owner here
 * rather than a prefix test per consumer.
 *
 * The test is by namespace rather than by individual grant spelling so new
 * caller-owned grant rosters receive the same envelope-authority treatment.
 */
export function isEnvelopeAuthoritySubject(subject: string): boolean {
  return subject.startsWith(FOREIGN_SUBJECT_PREFIX) || subject.startsWith(GRANT_SUBJECT_PREFIX);
}

export function foreignSubject(specifier: string, imported: string): string {
  return `${FOREIGN_SUBJECT_PREFIX}${specifier}#${imported}`;
}

export function grantSubject(grant: string): string {
  return `${GRANT_SUBJECT_PREFIX}${grant}`;
}

export interface Signature {
  readonly name: string;
  readonly effects: readonly EffectEdge[];
}

export interface ModuleEffects {
  readonly functions: Record<string, Signature>;
  /** Statically resolved intra-module call edges, [caller, callee], sorted. */
  readonly callEdges: readonly [string, string][];
  /** Module-level mutable bindings as implicit entities, "module:<name>". */
  readonly moduleState: readonly string[];
}

/**
 * Signal-continuity facts for one top-level definition. Fails closed: anything
 * the analysis cannot prove is `false`.
 */
export interface SignalContinuityDefinitionFacts {
  /**
   * Proven that the component reads `props.children` exactly once, as a
   * direct JSX child, and never spreads, aliases or passes `props` on.
   */
  readonly childrenReadOnce: boolean;
}

/**
 * One import local bound to an exported top-level function of another project
 * module, resolved through the project's import edge. The declaration is the
 * callee's canonical normalized node, read afresh at every analysis; the
 * analyzer names the instantiated callable `#import:<modulePath>#<exportName>`.
 */
export interface ProjectFunctionImport {
  readonly local: string;
  readonly modulePath: string;
  readonly exportName: string;
  readonly declaration: NormNode;
  /**
   * Every name the declaring module binds at top level: its declarations and
   * import locals. A free read in the declaration outside this set is a global.
   */
  readonly moduleBindings: ReadonlySet<string>;
}

/** One linker-resolved project import local supplied to linked analysis. */
export interface LinkedModuleImport {
  readonly local: string;
  /**
   * Omitted is a callable that may be a class. `cell` is another module's `let`: readable as
   * data; calling or escaping what it holds refuses. `class` is a callable whose static members
   * a member read reaches: the read and any use of its value use the class. `value` is another
   * module's computed `const`: unmodelled data here, whose row the reader is charged on any read.
   */
  readonly kind?: "callable" | "class" | "plain" | "cell" | "value" | "unsupported";
  /** A function of the analyzed module itself, linked as a sibling rather than imported. */
  readonly own?: true;
}

export type LinkedEffectOwner =
  | { readonly kind: "definition"; readonly localName: string }
  | { readonly kind: "module-init" };

export interface LinkedLexicalCallFact {
  readonly caller: LinkedEffectOwner;
  readonly calleeLocalName: string;
  readonly mode: "direct-call" | "may-call";
}

export interface LinkedModuleEffectFacts {
  readonly modulePath: string;
  readonly directFunctions: Readonly<Record<string, Signature>>;
  readonly lexicalCalls: readonly LinkedLexicalCallFact[];
  readonly moduleInitDirect: readonly EffectEdge[];
}

export interface ExternalEffectSummary {
  readonly target: ExternalPartitionTarget;
  /** The module that declares the export: two modules of one partition may export one name. */
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly callAbi: "linked-call/1";
  readonly signature: Signature;
}

export interface LinkedDefinitionEffects {
  readonly definition: BindingRef;
  readonly direct: Signature;
  readonly effective: Signature;
}

export interface LinkedEntryEffects {
  readonly entryId: string;
  readonly target: BindingRef;
  readonly effective: Signature;
}

export interface LinkedModuleInitializationEffects {
  readonly modulePath: string;
  readonly direct: readonly EffectEdge[];
  readonly effective: readonly EffectEdge[];
}

export interface RecordEffects {
  readonly definitions: readonly LinkedDefinitionEffects[];
  readonly entries: readonly LinkedEntryEffects[];
  readonly moduleInitializations: readonly LinkedModuleInitializationEffects[];
}

export type RecordEffectsResult =
  | { readonly ok: true; readonly value: RecordEffects }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

export interface ProjectRecordEffectsInput {
  readonly view: NfRecordView;
  readonly modules: readonly LinkedModuleEffectFacts[];
  readonly external: readonly ExternalEffectSummary[];
}

/**
 * One unit's effect rows. The record's rows are the units' rows
 * concatenated in path order; `exported` is the unit summary's `effects`.
 */
export interface LinkedUnitEffectsV1 {
  readonly modulePath: string;
  /** By local name. */
  readonly definitions: readonly LinkedDefinitionEffects[];
  /** The record entries this unit owns, by entry id. */
  readonly entries: readonly LinkedEntryEffects[];
  readonly moduleInitialization: LinkedModuleInitializationEffects;
  /** Each exported definition's effective signature, by export name. */
  readonly exported: readonly { readonly name: string; readonly signature: Signature }[];
  /** Other units whose exported signatures this unit's calls read, by path. */
  readonly reads: readonly string[];
}

export type LinkedUnitEffectsResult =
  | { readonly ok: true; readonly value: LinkedUnitEffectsV1 }
  /** Empty only when every failure is a callee unit's (`unavailable`): that unit reports it. */
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

/** What a unit reads of an imported definition: its unit's exported signature. */
export type LinkedImportedEffectV1 =
  | { readonly kind: "signature"; readonly signature: Signature }
  /** The callee unit has no effect rows: its own analysis or projection refused. */
  | { readonly kind: "unavailable" };

export interface LinkedUnitEffectsInput {
  readonly modulePath: string;
  /** `analyzeLinkedModuleFacts` over the unit's statements. */
  readonly facts: LinkedModuleEffectFacts;
  /** The unit's binding rows (`from.modulePath === modulePath`), in record order. */
  readonly bindings: readonly LinkedBinding[];
  readonly exports: readonly { readonly exportName: string; readonly localName: string }[];
  /** The record entries whose target this unit owns. */
  readonly entries: readonly NfEntry[];
  /**
   * The effective signature of another unit's exported definition `target`: the unit
   * `target.modulePath` and its export named `target.localName`. Undefined when that unit
   * exports no definition of that name.
   */
  readonly imported: (target: BindingRef) => LinkedImportedEffectV1 | undefined;
  /** Exact ESM summaries of the unit's used external rows. */
  readonly external: readonly ExternalEffectSummary[];
}
const TIER_RANK: Record<Tier, number> = { exact: 0, entity: 1, envelope: 2 };

/** Lower precision wins (path floors, degradation). */
export function weakestTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

/** Higher precision wins (dedupe of a subject seen at several tiers). */
export function strongestTier(a: Tier, b: Tier): Tier {
  return TIER_RANK[a] <= TIER_RANK[b] ? a : b;
}

export function tierRank(t: Tier): number {
  return TIER_RANK[t];
}

/**
 * Canonical rendered form used by goldens and reports: "writes Task.status (exact)".
 * An unmodellable (`UNKNOWN`) bind degrades authority to envelope tier and
 * renders here as `(envelope)`. That is a precision degrade, not an authoring
 * repair: `UNKNOWN` has no author-facing diagnostic or typed repair today.
 */
export function renderEffect(e: EffectEdge): string {
  return `${e.kind} ${e.subject} (${e.tier})`;
}
