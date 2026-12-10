import { hashCanonicalId, isCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import { buildDeclIndex, moduleStatements, type DeclNode } from "./decl-index";
import { Call, Ident } from "./generated/nodes.gen";
import { nativeDataDeclarationParts } from "./native-data-declarations";
import { isServerTierFunction, serverModuleExportCallable } from "./tier";
import type { NfRecordView } from "./nf";

/** A program native constructor's exact application callable source, never an ordinary query alias. */
export interface ProgramNativeQuerySource {
  readonly querySourceId: `b3:${string}`;
  readonly importingModulePath: string;
  readonly declarationNodeId: `b3:${string}`;
  readonly callNodeId: `b3:${string}`;
  readonly localName: string;
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly sourceDeclarationNodeId: `b3:${string}`;
}

/**
 * Whether an application declaration may be a program native query source: a server function
 * declaration, or a `"use server"` module's `export const` of an arrow or function expression.
 */
export function admittedQuerySourceDeclaration(declaration: DeclNode): boolean {
  return (
    (declaration.kind === "FuncDecl" && isServerTierFunction(declaration)) ||
    serverModuleExportCallable(declaration) !== undefined
  );
}

export function ownProgramNativeQuerySources(value: unknown): readonly ProgramNativeQuerySource[] {
  if (!Array.isArray(value)) throw new TypeError("Program native query sources must be an array");
  const keys = [
    "callNodeId",
    "declarationNodeId",
    "exportName",
    "importingModulePath",
    "localName",
    "querySourceId",
    "sourceDeclarationNodeId",
    "targetModulePath",
  ];
  const rows = value.map((candidate: unknown): ProgramNativeQuerySource => {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
      throw new TypeError("Program native query source must be a record");
    const row = candidate as Record<string, unknown>;
    const actual = Object.keys(row).sort(canonicalBytewiseCompare);
    if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index]))
      throw new TypeError("Program native query source has unexpected fields");
    for (const key of keys) {
      if (typeof row[key] !== "string" || row[key].length === 0)
        throw new TypeError("Program native query source field is invalid");
      if (
        ["querySourceId", "declarationNodeId", "callNodeId", "sourceDeclarationNodeId"].includes(
          key,
        ) &&
        !isCanonicalId("b3:", row[key])
      )
        throw new TypeError("Program native query source identity is invalid");
    }
    return Object.freeze({
      querySourceId: row.querySourceId,
      importingModulePath: row.importingModulePath,
      declarationNodeId: row.declarationNodeId,
      callNodeId: row.callNodeId,
      localName: row.localName,
      targetModulePath: row.targetModulePath,
      exportName: row.exportName,
      sourceDeclarationNodeId: row.sourceDeclarationNodeId,
    }) as ProgramNativeQuerySource;
  });
  if (
    rows.some(
      (row, index) =>
        index > 0 &&
        canonicalBytewiseCompare(rows[index - 1]!.querySourceId, row.querySourceId) >= 0,
    )
  )
    throw new TypeError("Program native query sources must be sorted and unique");
  return Object.freeze(rows);
}

/** Derive only from the actual client projection and its full authenticated source declarations. */
export function programNativeQuerySourcesOf(
  program: Pick<NfRecordView, "project" | "modules" | "bindings">,
  options?: { readonly sourceModulePaths: readonly string[] },
): readonly ProgramNativeQuerySource[] {
  const index = buildDeclIndex(program.project.files);
  const rows: ProgramNativeQuerySource[] = [];
  const ownPaths = new Set(
    options?.sourceModulePaths ?? program.modules.map((module) => module.path),
  );
  const modules =
    options === undefined
      ? program.modules
      : program.project.files
          .filter((file) => ownPaths.has(file.path))
          .map((file) => ({ path: file.path, body: moduleStatements(file.module) }));
  if (options !== undefined && modules.length !== ownPaths.size)
    throw new TypeError("Program native query source roster names an absent module");
  for (const module of modules)
    for (const node of module.body) {
      if (node.kind !== "RouterServerQueryDecl") continue;
      const parts = nativeDataDeclarationParts(node);
      if (parts === null) throw new TypeError("Program native query declaration is invalid");
      const call = parts.call;
      // Split kind: CollectionDecl cannot be a Router declaration's call (module-level declarations only).
      const source = Call.is(call) && Call.argCount(call) > 0 ? Call.arg(call, 0) : undefined;
      if (source === undefined || !Ident.is(source))
        throw new TypeError("Program native query source is not a static declaration binding");
      const localName = Ident.name(source);
      const ref = index.imports.get(module.path)?.get(localName);
      if (
        options === undefined &&
        !program.bindings.some(
          (binding) =>
            binding.kind === "external-export" &&
            binding.from.modulePath === module.path &&
            binding.from.localName === localName,
        )
      )
        continue;
      if (options !== undefined && (ref === undefined || ownPaths.has(ref.modulePath))) continue;
      const declaration = ref === undefined ? undefined : index.decls.get(ref)?.declaration;
      if (
        ref === undefined ||
        declaration === undefined ||
        !admittedQuerySourceDeclaration(declaration)
      )
        throw new TypeError(
          "Program native query source is not an admitted application server function",
        );
      const querySourceId = hashCanonicalId(
        "b3:",
        new TextEncoder().encode(
          JSON.stringify([
            "program-native-query-source/2",
            module.path,
            node.id,
            localName,
            ref.modulePath,
            ref.localName,
            declaration.id,
          ]),
        ),
      ) as `b3:${string}`;
      rows.push({
        querySourceId,
        importingModulePath: module.path,
        declarationNodeId: node.id as `b3:${string}`,
        callNodeId: call.id as `b3:${string}`,
        localName,
        targetModulePath: ref.modulePath,
        exportName: ref.localName,
        sourceDeclarationNodeId: declaration.id as `b3:${string}`,
      });
    }
  // Identical interned calls remain distinct only with a unique actual declaration owner.
  if (
    rows.some((row, index) =>
      rows.some(
        (other, otherIndex) =>
          index !== otherIndex &&
          row.importingModulePath === other.importingModulePath &&
          row.localName === other.localName,
      ),
    )
  )
    throw new TypeError("Program query source binding has ambiguous declaration ownership");
  return ownProgramNativeQuerySources(
    rows.sort((a, b) => canonicalBytewiseCompare(a.querySourceId, b.querySourceId)),
  );
}
