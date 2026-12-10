/**
 * Host-side source facts seam.
 *
 * One internal module derives a target observation's authenticated source
 * facts and projects them into candidate targets for host helpers. It is not
 * a public observation surface: candidates carry exact roster addresses and
 * come from the same observation the source-target tools read.
 */
import { compareUtf8 } from "./authoring-results-v2.js";
import {
  createSourceFactsV1,
  sourceDeclarationRefV1,
  sourceElementTagV1,
  type SourceComponentRefV1,
  type SourceDeclarationRefV1,
  type SourceModuleIdentityV1,
  type SourceStructuralFactV1,
  type SourceRouteRefV1,
  type SourceFactsV1,
} from "./source-facts.js";
import { authoredSiteRefKey } from "@karst/atlas";
import type {
  AuthoredDeclarationNormKind,
  AuthoredDeclarationRef,
  AuthoredElementHead,
  AuthoredSiteAddress,
  NativeFileRoutePagesV1,
  SourceAuthoredSiteRosterV1,
} from "@karst/atlas";
import type { NormProject, SourceCommentTableV1 } from "@karst/nf-transform";
import type { SourceTargetDraftV1 } from "./source-target-contract.js";

/**
 * What the facts read of a source-target snapshot (project-service `source-target-authoring.ts`);
 * an observation adds its draft.
 */
export interface SourceFactsSnapshotV1 {
  readonly norm: Pick<NormProject, "files">;
  readonly roster: SourceAuthoredSiteRosterV1;
  readonly comments: readonly SourceCommentTableV1[];
  readonly filePages?: NativeFileRoutePagesV1;
  readonly semanticUnavailable?: unknown;
  readonly draft?: Pick<SourceTargetDraftV1, "dirty">;
}

/** The coordinator member a peek calls: an observation without reconcile, or undefined. */
export interface SourceCandidatesPeekV1 {
  peek(attachmentKey: string): Promise<SourceFactsSnapshotV1 | undefined>;
}

/** Import statement kinds: named bindings, namespace imports and bare side-effect imports. */
const IMPORT_STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "ImportDecl",
  "NamespaceImportDecl",
  "SideEffectImport",
]);

/**
 * Source facts for one coordinator observation, or for an accepted snapshot
 * (no draft), or undefined when they cannot correspond to clean accepted
 * bytes. A dirty draft has no accepted roster; never combine its bytes with
 * accepted site facts. `previous`, facts of an earlier revision of the same
 * target, lends its unchanged modules' hashes and parse.
 */
export function targetSourceFactsV1(
  observed: SourceFactsSnapshotV1,
  previous?: SourceFactsV1,
): SourceFactsV1 | undefined {
  if (observed.draft?.dirty === true || observed.semanticUnavailable !== undefined)
    return undefined;
  return createSourceFactsV1({
    norm: observed.norm,
    roster: observed.roster,
    sourceComments: observed.comments,
    ...(observed.filePages === undefined ? {} : { filePages: observed.filePages }),
    ...(previous === undefined ? {} : { previous }),
  });
}

export type SourceCandidateKindV1 = "jsx-site" | "component" | "declaration" | "route";

/** Excerpt bound in UTF-16 code units; a longer source keeps this prefix and ends with "…". */
const SOURCE_CANDIDATE_EXCERPT_CHARS_V1 = 240;

interface SourceCandidateBaseV1 {
  /**
   * The authenticated roster address of the element, component or declaration
   * row, or the route address.
   */
  readonly address: AuthoredSiteAddress | SourceRouteRefV1;
  /** Short display label: component name, bound names, or `<tag>`. */
  readonly label: string;
  /** The site's own accepted source, bounded by SOURCE_CANDIDATE_EXCERPT_CHARS_V1. */
  readonly excerpt: string;
  /** Path and accepted source hash of the module that holds the site. */
  readonly module: SourceModuleIdentityV1;
  /** Module-scope component whose body contains the site; absent at module level and for a component itself. */
  readonly component?: SourceComponentRefV1;
}

export type SourceCandidateV1 =
  | (SourceCandidateBaseV1 & { readonly kind: "route"; readonly ref: SourceRouteRefV1 })
  | (SourceCandidateBaseV1 & {
      readonly kind: "component";
      /** The named reference of this component. */
      readonly ref: SourceComponentRefV1;
    })
  | (SourceCandidateBaseV1 & {
      readonly kind: "declaration";
      readonly declarationKind: AuthoredDeclarationNormKind;
      /** The roster's bindings, in order, and their named references. */
      readonly bindings: readonly AuthoredDeclarationRef[];
      readonly refs: readonly SourceDeclarationRefV1[];
    })
  | (SourceCandidateBaseV1 & {
      readonly kind: "jsx-site";
      /** The roster's element head; a component head names its binding. */
      readonly head: AuthoredElementHead;
      /** JSX tag as written; absent for fragments. */
      readonly tag?: string;
      readonly parent: AuthoredSiteAddress | null;
    });

function excerpt(source: string): string {
  if (source.length <= SOURCE_CANDIDATE_EXCERPT_CHARS_V1) return source;
  let end = SOURCE_CANDIDATE_EXCERPT_CHARS_V1;
  const last = source.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${source.slice(0, end)}…`;
}

function siteKey(address: AuthoredSiteAddress): string {
  return authoredSiteRefKey(address.ref);
}

/**
 * Facts that disagree with themselves are a host fault, not a request fault.
 * Served like the target surface serves any tool's host fault.
 */
function hostFact<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw Object.assign(new Error(`source candidates failed: ${reason}`), {
      code: "KST_INTERNAL_FAULT",
      fault: "system" as const,
      repair: Object.freeze({ id: "report-system-fault", params: Object.freeze({ reason }) }),
    });
  }
}

/**
 * Candidate targets of `kind` (every kind when omitted) in source order.
 * Components are module-scope components; declarations are named declaration
 * rows other than components and imports; JSX sites are every element row.
 *
 * The list is complete and unbounded. A caller that offers candidates as one
 * classifier `Choice` (at most 255 options) shortlists them first.
 */
export function sourceCandidatesV1(
  facts: SourceFactsV1,
  kind?: SourceCandidateKindV1,
): readonly SourceCandidateV1[] {
  const modules = new Map(
    facts.modules.map((module) => [
      module.path,
      Object.freeze({ path: module.path, sourceHash: module.contentHash }),
    ]),
  );
  const moduleOf = (fact: SourceStructuralFactV1): SourceModuleIdentityV1 =>
    hostFact(() => {
      const module = modules.get(fact.coverage.path);
      if (module === undefined)
        throw new TypeError(
          `source row names missing module ${JSON.stringify(fact.coverage.path)}`,
        );
      return module;
    });
  const owners = new Map<string, SourceComponentRefV1>();
  const components = new Map<string, SourceComponentRefV1>();
  for (const component of facts.components) {
    const ref = Object.freeze({
      kind: "component" as const,
      path: component.path,
      name: component.name,
    });
    components.set(siteKey(component.declaration.address), ref);
    for (const member of [...component.declarations, ...component.jsx]) {
      owners.set(siteKey(member.address), ref);
    }
  }
  const base = (fact: SourceStructuralFactV1, label: string): SourceCandidateBaseV1 => {
    const component = owners.get(siteKey(fact.address));
    return {
      address: fact.address,
      label,
      excerpt: excerpt(fact.source),
      module: moduleOf(fact),
      ...(component === undefined ? {} : { component }),
    };
  };
  const candidates: SourceCandidateV1[] = [];
  if (kind === undefined || kind === "route")
    for (const route of facts.routes) {
      candidates.push(
        Object.freeze({
          kind: "route",
          address: route.address,
          ref: route.address,
          label: route.address.fullPath,
          excerpt: excerpt(route.source),
          module: modules.get(route.address.path)!,
        }),
      );
    }
  const ordered = [...facts.rows].sort(
    (left, right) =>
      compareUtf8(left.coverage.path, right.coverage.path) ||
      left.coverage.startByte - right.coverage.startByte ||
      left.coverage.endByte - right.coverage.endByte,
  );
  for (const fact of ordered) {
    const row = fact.row;
    if (row.kind === "element") {
      if (kind !== undefined && kind !== "jsx-site") continue;
      const tag = hostFact(() => sourceElementTagV1(facts, fact));
      candidates.push(
        Object.freeze({
          ...base(fact, tag === undefined ? "<>" : `<${tag}>`),
          kind: "jsx-site" as const,
          head: row.head,
          ...(tag === undefined ? {} : { tag }),
          parent: row.syntacticParent,
        }),
      );
    } else if (row.kind === "declaration") {
      const component = components.get(siteKey(fact.address));
      if (component !== undefined) {
        if (kind !== undefined && kind !== "component") continue;
        candidates.push(
          Object.freeze({
            ...base(fact, component.name),
            kind: "component" as const,
            ref: component,
          }),
        );
        continue;
      }
      if (kind !== undefined && kind !== "declaration") continue;
      if (
        row.declarations.length === 0 ||
        IMPORT_STATEMENT_KINDS.has(row.nfKind) ||
        row.nfKind === "ComponentDecl"
      )
        continue;
      candidates.push(
        Object.freeze({
          ...base(fact, row.declarations.map((binding) => binding.localName).join(", ")),
          kind: "declaration" as const,
          declarationKind: row.nfKind,
          bindings: row.declarations,
          refs: Object.freeze(row.declarations.map(sourceDeclarationRefV1)),
        }),
      );
    }
  }
  return Object.freeze(candidates);
}

/**
 * A conversation's candidates read without observing: no reconcile, no draft reset and no
 * authoring-state write, so the conversation's draft basis does not move (classifier context
 * selection). The adapter's snapshot may record its idempotent roster evidence, as `observe` does.
 * Undefined when the coordinator cannot serve accepted facts without changing state (a dirty
 * draft) or the owner has no current semantic proof.
 */
export async function peekSourceCandidatesV1(
  coordinator: SourceCandidatesPeekV1,
  attachmentKey: string,
  kind?: SourceCandidateKindV1,
): Promise<readonly SourceCandidateV1[] | undefined> {
  const observed = await coordinator.peek(attachmentKey);
  const facts = observed === undefined ? undefined : targetSourceFactsV1(observed);
  return facts === undefined ? undefined : sourceCandidatesV1(facts, kind);
}
