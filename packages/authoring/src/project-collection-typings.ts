import { sha256Hex } from "@karst/crypto";
import {
  emitCollectionDtsV1,
  entityStatementFromNorm,
  type CollectionDtsEntryV1,
  isEntityDecl,
  type DtsServingProjection,
  type NormProject,
} from "@karst/nf-transform";
import { declarationLocalNames, moduleStatements, type EntityStatement } from "@karst/nf-core";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { projectShape, type ShapeProjection } from "@karst/db/shape";
export type { CollectionView } from "@karst/db/shape";
import type { NormalizedProjectPublicationV2 } from "./accepted-project-history/history.js";
export { createFsCandidateTypingsPublisher } from "./candidate-typings-publisher";

export interface ProjectCollectionTypings {
  readonly projection: ShapeProjection;
  readonly declarations: string;
  /** The registry and title entries of `declarations` and their relation targets, per collection. */
  readonly entries: ReadonlyMap<string, CollectionDtsEntryV1>;
  /** Digest of the typings file without the registry and title entries, the `karst/db/schema` block and the `// Projection:` comment. */
  readonly remainderSha256: `sha256:${string}`;
}

/**
 * Shared generation boundary for candidate preparation and stopped-project CLI
 * generation. The input is the exact parsed source snapshot; no checker,
 * database, service or accepted-history lookup is involved.
 */
export function generateProjectCollectionTypings(
  project: Pick<NormProject, "files">,
  serving: DtsServingProjection,
): ProjectCollectionTypings {
  const { projection } = projectCollectionShapeV1(project);
  const { declarations, entries, remainder } = emitCollectionDtsV1(
    projection.collectionFacts,
    serving,
  );
  return Object.freeze({
    projection,
    declarations,
    entries,
    remainderSha256: `sha256:${sha256Hex(remainder)}` as const,
  });
}

/** One collection declaration: its module, its statement index there, its binding when it has one, and its statement. */
export interface ProjectCollectionDeclarationV1 {
  readonly path: string;
  readonly index: number;
  readonly binding?: string;
  readonly statement: EntityStatement;
}

/**
 * The collection declarations of `project` in module order and the shape they project, read with
 * the canonical collection reader. It needs no markers, catalog or checker.
 */
export function projectCollectionShapeV1(project: Pick<NormProject, "files">): {
  readonly declarations: readonly ProjectCollectionDeclarationV1[];
  readonly projection: ShapeProjection;
} {
  const declarations = project.files.flatMap((file) =>
    moduleStatements(file.nf).flatMap((node, index) => {
      if (!isEntityDecl(node)) return [];
      const statement = entityStatementFromNorm(node);
      if (statement === null)
        throw new TypeError("Collection declaration index and canonical reader disagree");
      const binding = declarationLocalNames(node)[0];
      return [{ path: file.path, index, ...(binding === undefined ? {} : { binding }), statement }];
    }),
  );
  return { declarations, projection: projectShape(declarations.map((row) => row.statement)) };
}

/**
 * The collection declarations of one accepted revision with their module paths, read from the
 * normal form that history retained for it with the same canonical collection reader as
 * {@link generateProjectCollectionTypings}. Nothing is parsed, normalized or compiled.
 */
export function acceptedCollectionDeclarationsV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
): readonly { readonly path: string; readonly statement: EntityStatement }[] {
  const materialById = new Map(
    normalized.material
      .filter((row) => row.kind === "module")
      .map((row) => [row.id as string, row] as const),
  );
  return normalized.nodes.flatMap((node) => {
    if (node.kind !== "leaf" || node.value.kind !== "module") return [];
    const row = materialById.get(node.value.nfId);
    if (row === undefined)
      throw new TypeError(`accepted normal form omits ${JSON.stringify(node.value.path)}`);
    const nf = decodeRetainedNfModule(row.bytes, node.value.nfId);
    const { path } = node.value;
    return moduleStatements(nf).flatMap((child) => {
      if (!isEntityDecl(child)) return [];
      const statement = entityStatementFromNorm(child);
      if (statement === null)
        throw new TypeError("Collection declaration index and canonical reader disagree");
      return [{ path, statement }];
    });
  });
}

/** The shape of one accepted revision, in its declarations' module order. */
export function acceptedCollectionProjectionV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
): ShapeProjection {
  return projectShape(acceptedCollectionDeclarationsV1(normalized).map((row) => row.statement));
}

/** The `karst/db/schema` export names of one accepted revision. */
export function acceptedSchemaExportNamesV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
): readonly string[] {
  return Object.freeze(
    acceptedCollectionProjectionV1(normalized).collectionFacts.nativeExports.map((row) => row.name),
  );
}
