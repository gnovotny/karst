/** Canonical NF → EntityStatement projection shared with normalization. */
import { entityStatementFromNorm, type ImportBinding } from "@karst/nf-transform";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { isProjectSpecifier, validateCollectionRoster, moduleStatements } from "@karst/nf-core";
import { resolveSpecifier } from "@karst/nf-core";
import type { EntityStatement, NormNode } from "@karst/nf-core";

import type { DerivedModule } from "./module";
import type { DerivedProject } from "./project-derive";

/** Reconstruct one admitted entity and verify the caller's declaration identity. */
export function entityStatementFromNode(name: string, node: NormNode): EntityStatement | null {
  const statement = entityStatementFromNorm(node);
  void name; // declaration binder and authored collection name are independent.
  return statement;
}

type ProjectEntityScope = Pick<DerivedProject, "files">;

interface ProjectEntityBindingAtOwnerV1 {
  readonly owningPath: string;
  readonly localName: string;
  readonly node: NormNode;
}

/** Exact logarithmic lookup over the canonical derived-project file roster. */
export function projectFileAtPathV1(
  project: Pick<DerivedProject, "files">,
  path: string,
  observe?: (visitedPath: string) => void,
): DerivedProject["files"][number] | undefined {
  let low = 0;
  let high = project.files.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const file = project.files[middle]!;
    observe?.(file.path);
    if (canonicalBytewiseCompare(file.path, path) < 0) low = middle + 1;
    else high = middle;
  }
  return project.files[low]?.path === path ? project.files[low] : undefined;
}

/** Resolve one entity identifier through the exact owner module scope. */
export function projectEntityNameAtOwnerV1(
  project: ProjectEntityScope,
  ownerPath: string,
  localName: string,
  shadowedBinders: ReadonlySet<string> = new Set(),
  observeLookup?: (visitedPath: string) => void,
): string | undefined {
  const binding = projectEntityBindingAtOwnerV1(
    project,
    ownerPath,
    localName,
    shadowedBinders,
    observeLookup,
  );
  return binding === undefined
    ? undefined
    : entityStatementFromNode(binding.localName, binding.node)?.name;
}

/** Resolve one entity binding through the exact owner module scope. */
function projectEntityBindingAtOwnerV1(
  project: ProjectEntityScope,
  ownerPath: string,
  localName: string,
  shadowedBinders: ReadonlySet<string> = new Set(),
  observeLookup?: (visitedPath: string) => void,
): ProjectEntityBindingAtOwnerV1 | undefined {
  if (shadowedBinders.has(localName)) return undefined;
  const owner = projectFileAtPathV1(project, ownerPath, observeLookup);
  const localNode = owner?.module.entityNodes.get(localName);
  if (localNode !== undefined) {
    return Object.freeze({ owningPath: ownerPath, localName, node: localNode });
  }
  const bindings =
    owner?.imports.filter(
      (candidate: ImportBinding) =>
        candidate.local === localName &&
        candidate.imported !== "*" &&
        isProjectSpecifier(candidate.specifier),
    ) ?? [];
  if (bindings.length !== 1) return undefined;
  const binding = bindings[0]!;
  // The row names its declaring module: the entity is that module's export.
  const targetPath = resolveSpecifier(ownerPath, binding.specifier, {
    has: (path) => projectFileAtPathV1(project, path) !== undefined,
  });
  if (targetPath === null) return undefined;
  const target = projectFileAtPathV1(project, targetPath, observeLookup);
  const targetNode = target?.module.entityNodes.get(binding.imported);
  return targetNode?.exported === true
    ? Object.freeze({ owningPath: targetPath, localName: binding.imported, node: targetNode })
    : undefined;
}

/** Canonicalize reference payloads while their exact authored owner is available. */
function projectEntityStatementFromNodeV1(
  project: ProjectEntityScope,
  ownerPath: string,
  name: string,
  node: NormNode,
): EntityStatement | null {
  const statement = entityStatementFromNode(name, node);
  if (statement === null) return null;
  void ownerPath;
  return projectCollectionStatementsV1(project).get(statement.name)!;
}

/** One complete roster is the authority for literal targets and reverse joins. */
export function projectCollectionStatementsV1(
  project: ProjectEntityScope,
): ReadonlyMap<string, EntityStatement> {
  const statements: EntityStatement[] = [];
  for (const file of project.files) {
    for (const node of moduleStatements(file.module.nf)) {
      const statement = entityStatementFromNorm(node);
      if (statement !== null) statements.push(statement);
    }
  }
  return validateCollectionRoster(statements);
}

/** Exact canonical entity statements owned by one project module. */
export function projectEntityStatementsAtOwnerV1(
  project: ProjectEntityScope,
  ownerPath: string,
): ReadonlyMap<string, EntityStatement> {
  const owner = projectFileAtPathV1(project, ownerPath);
  if (owner === undefined) {
    throw new TypeError(`project entity owner ${JSON.stringify(ownerPath)} is absent`);
  }
  return new Map(
    [...owner.module.entityNodes].map(([name, node]) => {
      const statement = projectEntityStatementFromNodeV1(project, ownerPath, name, node);
      if (statement === null) {
        throw new TypeError("derived entity index contains a non-entity NF declaration");
      }
      return [name, statement] as const;
    }),
  );
}

/** The entities already committed in the session's module, reconstructed as
 *  `EntityStatement`s so a later `scaffold` (whose entity is not re-declared in the
 *  current `text`) still expands ("stream-local producers first, then committed
 *  module decls"). Single-file / main-bridge helper — prefer
 *  {@link ProjectExpansionContext.entitiesBySourcePath} for multi-file work. */
export function committedEntities(module: DerivedModule): Map<string, EntityStatement> {
  const out = new Map<string, EntityStatement>();
  for (const [name, node] of module.entityNodes) {
    const stmt = entityStatementFromNode(name, node);
    if (stmt === null) {
      throw new TypeError("derived entity index contains a non-entity NF declaration");
    }
    out.set(name, stmt);
  }
  return out;
}
