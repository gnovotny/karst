import { canonicalDeclKey } from "@karst/nf-core";
import type { DrizzleOperatorImport, TableImport } from "@karst/db";

import { EffectsRejectError } from "./analyze";
import type { CapabilityImport, EffectEdge, Signature } from "./model";
import { renderEffect } from "./model";
import type {
  ProjectCallableAnalysis,
  ProjectCallableClosure,
  ProjectCallableRoot,
  ReachedProjectCallable,
} from "./project-callable";
import { analyzeReferenceReach, type ReferenceReachFile } from "./reference-reach";

/**
 * Off mode (`admission.effectsAnalysis: false`) runs no effects analysis. Every project route gets
 * one constant open authority instead: it reads `ctx.*` and reads and writes `db.*`, and its
 * capability roster covers every capability root. Its bytes are fixed and project-independent.
 * It states no static fact: a consumer that derives a write or a widening from effects reads the
 * mode (`effectsAnalysisEnabledV1`), not these edges.
 */
export const OPEN_AUTHORITY_EDGES: readonly EffectEdge[] = Object.freeze([
  Object.freeze({ kind: "reads", subject: "ctx.*", tier: "envelope" } as const),
  Object.freeze({ kind: "reads", subject: "db.*", tier: "envelope" } as const),
  Object.freeze({ kind: "writes", subject: "db.*", tier: "envelope" } as const),
]);

const OPEN_AUTHORITY_RENDERED: readonly string[] = Object.freeze(
  OPEN_AUTHORITY_EDGES.map(renderEffect),
);

/**
 * The open authority as a closure's effects. It is no declaration's own effect, so `direct` is
 * empty: an interpreted operation row keeps its empty direct data slice.
 */
export const OPEN_AUTHORITY_EFFECTS: ProjectCallableClosure["effects"] = Object.freeze({
  direct: Object.freeze([] as string[]),
  transitive: OPEN_AUTHORITY_RENDERED,
});

/**
 * Every capability root, by the path the host materializes: `db`, `me` (`karst/auth`),
 * `storage` and `auth.asSystem`. Locals are the root names; the host reads only paths.
 */
export const OPEN_AUTHORITY_CAPABILITY_IMPORTS: readonly CapabilityImport[] = Object.freeze([
  Object.freeze({ local: "asSystem", path: Object.freeze(["auth", "asSystem"]) }),
  Object.freeze({ local: "db", path: Object.freeze(["db"]) }),
  Object.freeze({ local: "me", path: Object.freeze(["me"]) }),
  Object.freeze({ local: "storage", path: Object.freeze(["storage"]) }),
]);

/** The open authority as the signature of `name`. */
export function openAuthoritySignature(name: string): Signature {
  return Object.freeze({ name, effects: OPEN_AUTHORITY_EDGES });
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * The declaration and statement ids an operation version covers besides its root: the reached
 * declarations other than the root, then, in off mode, the reached nameless statements.
 */
export function closureReachableIds(closure: ProjectCallableClosure): readonly string[] {
  const root = canonicalDeclKey(closure.root);
  return [
    ...closure.reachedDeclarations
      .filter((reached) => canonicalDeclKey(reached) !== root)
      .map((reached) => reached.declarationId),
    ...(closure.reachedStatements ?? []).map((statement) => statement.statementId),
  ];
}

export interface OpenProjectCallableFile extends ReferenceReachFile {
  readonly tableImports?: readonly TableImport[];
  readonly drizzleOperatorImports?: readonly DrizzleOperatorImport[];
}

/**
 * Analysis-only declarations (an inline server function's `#karst-inline:` view) have names no
 * code can mention; their code is their owning statement's, which reach covers.
 */
function isAnalysisView(row: ReachedProjectCallable): boolean {
  return row.localName.startsWith("#");
}

function sameRows<T>(
  left: readonly T[],
  right: readonly T[],
  same: (left: T, right: T) => boolean,
): boolean {
  return left.length === right.length && left.every((row, at) => same(row, right[at]!));
}

/**
 * Whether two open closures state the same facts. The open authority (effects, envelope,
 * capability roster) is a function of the root's name, so only the root, its ids, its reach and
 * its imports are compared.
 */
function sameOpenClosure(left: ProjectCallableClosure, right: ProjectCallableClosure): boolean {
  return (
    left.root.modulePath === right.root.modulePath &&
    left.root.localName === right.root.localName &&
    left.declarationId === right.declarationId &&
    left.runtimeIdentity === right.runtimeIdentity &&
    sameRows(
      left.reachedDeclarations,
      right.reachedDeclarations,
      (a, b) =>
        a.modulePath === b.modulePath &&
        a.localName === b.localName &&
        a.declarationId === b.declarationId &&
        a.runtimeIdentity === b.runtimeIdentity,
    ) &&
    sameRows(
      left.reachedStatements ?? [],
      right.reachedStatements ?? [],
      (a, b) => a.modulePath === b.modulePath && a.statementId === b.statementId,
    ) &&
    sameRows(
      left.tableImports,
      right.tableImports,
      (a, b) => a.local === b.local && a.entity === b.entity && a.exported === b.exported,
    ) &&
    sameRows(
      left.drizzleOperatorImports,
      right.drizzleOperatorImports,
      (a, b) => a.local === b.local && a.operator === b.operator,
    )
  );
}

/**
 * The off-mode twin of `analyzeProjectCallables`: the same closures, from reference reach and the
 * open authority. `reachedDeclarations` and `reachedStatements` are each root's reference reach;
 * `tableImports` and `drizzleOperatorImports` are the imports of those kinds that reached code
 * mentions. Closures are in the analyzer's order: root keys by UTF-16 code unit.
 *
 * Reach is computed for every root. `previous` offers a root's closure from an earlier derivation
 * (another open closure of the same root); it is returned in place of a new closure that states
 * the same facts, so what is derived from the closure object can be reused with it.
 *
 * Throws KST_UNSUPPORTED_SOURCE_FORM, as analysis does, when reached server code has an `import()` other than a
 * constant `"karst/db"`.
 */
export function openProjectCallables(
  input: Readonly<{
    readonly files: readonly OpenProjectCallableFile[];
    readonly roots: readonly ProjectCallableRoot[];
    readonly previous?: (root: ProjectCallableRoot) => ProjectCallableClosure | undefined;
  }>,
): ProjectCallableAnalysis {
  const roots = [...input.roots].sort((left, right) =>
    compareText(canonicalDeclKey(left), canonicalDeclKey(right)),
  );
  const filesByPath = new Map(input.files.map((file) => [file.path, file] as const));
  const reach = analyzeReferenceReach({ files: input.files, roots });
  const closures = reach.map((closure): ProjectCallableClosure => {
    const dynamicImport = closure.serverDynamicImport;
    if (dynamicImport !== undefined) {
      throw new EffectsRejectError(
        "KST_UNSUPPORTED_SOURCE_FORM",
        `${dynamicImport.localName}: dynamic import requires a constant reserved DB module in compiled server code`,
        { localName: dynamicImport.localName, modulePath: dynamicImport.modulePath },
      );
    }
    const rootRow = closure.reachedDeclarations[0]!;
    const tables = new Map<string, TableImport>();
    const operators = new Map<string, DrizzleOperatorImport>();
    for (const { modulePath, local } of closure.importLocals) {
      const file = filesByPath.get(modulePath);
      for (const table of file?.tableImports ?? []) {
        const key = `${table.local}\u0000${table.exported ?? ""}`;
        if (table.local === local && !tables.has(key)) tables.set(key, table);
      }
      for (const operator of file?.drizzleOperatorImports ?? []) {
        if (operator.local === local && !operators.has(local)) operators.set(local, operator);
      }
    }
    const next: ProjectCallableClosure = Object.freeze({
      root: Object.freeze({ ...closure.root }),
      declarationId: rootRow.declarationId,
      runtimeIdentity: rootRow.runtimeIdentity,
      effects: OPEN_AUTHORITY_EFFECTS,
      envelope: openAuthoritySignature(closure.root.localName),
      reachedDeclarations: Object.freeze(
        closure.reachedDeclarations.filter((row) => row === rootRow || !isAnalysisView(row)),
      ),
      ...(closure.reachedStatements.length === 0
        ? {}
        : { reachedStatements: closure.reachedStatements }),
      capabilityImports: OPEN_AUTHORITY_CAPABILITY_IMPORTS,
      tableImports: Object.freeze(
        [...tables.values()].sort((left, right) => compareText(left.local, right.local)),
      ),
      drizzleOperatorImports: Object.freeze(
        [...operators.values()].sort((left, right) => compareText(left.local, right.local)),
      ),
    });
    const previous = input.previous?.(closure.root);
    return previous !== undefined && sameOpenClosure(previous, next) ? previous : next;
  });
  return Object.freeze({ closures: Object.freeze(closures) });
}
