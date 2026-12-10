/**
 * Provenance-backed native Solid getter and tuple ownership.
 *
 * Recognition uses NF value resolution (`resolveValueV1`) at the initializer callee's occurrence.
 * Local or shadowed lookalikes fail closed. Helper returns are not inferred here; const factory
 * aliases are only those value resolution follows.
 */
import { initializerPackageCalleeV1 } from "@karst/nf-transform/project";
import {
  declarationLocalNames,
  resolutionCacheV1,
  type AuthoredDeclarationKind,
  type DeclNode,
  type NormNode,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  moduleStatements,
} from "@karst/nf-core";
import { ArrayPattern, Ident, VarDecl } from "@karst/nf-core/nodes";

const SOLID_JS = "solid-js";
const SOLID_JS_STORE = "solid-js/store";

const NATIVE_GETTER_EXPORTS: ReadonlySet<string> = new Set([
  "createSignal",
  "createOptimistic",
  "createMemo",
]);

const NATIVE_TUPLE_GETTER_EXPORTS: ReadonlySet<string> = new Set([
  "createSignal",
  "createOptimistic",
]);
const NATIVE_TUPLE_OWNER_EXPORTS: ReadonlySet<string> = new Set([
  ...NATIVE_TUPLE_GETTER_EXPORTS,
  "createStore",
]);

export type NativeSolidReadableKind = "signal" | "memo";
export type NativeSolidAuthoredKind = Extract<
  AuthoredDeclarationKind,
  "signal" | "createMemo" | "effect"
>;

export interface NativeSolidReadableBinding {
  readonly name: string;
  readonly kind: NativeSolidReadableKind;
  readonly nf: NormNode;
}

export interface NativeSolidAuthoredBinding {
  readonly name: string;
  readonly kind: NativeSolidAuthoredKind;
  readonly nf: NormNode;
}

/** Value resolution over one project's modules, one cache for the caller's pass. */
export interface NativeSolidResolution {
  readonly project: ResolutionProjectV1;
  readonly cache: ResolutionCacheV1;
}

export function nativeSolidResolutionOf(
  files: ReadonlyArray<{ readonly path: string; readonly module: { readonly nf: NormNode } }>,
): NativeSolidResolution {
  const modules = new Map(files.map((file) => [file.path, file.module.nf]));
  return { project: { moduleAt: (path) => modules.get(path) }, cache: resolutionCacheV1() };
}

/** The solid-js export (or solid-js/store `createStore`) the initializer call of `declaration` names. */
function solidExportOfDeclaration(
  resolution: NativeSolidResolution,
  filePath: string,
  declaration: DeclNode,
): string | undefined {
  const identity = initializerPackageCalleeV1(resolution.project, filePath, declaration, {
    cache: resolution.cache,
  });
  return identity?.export !== undefined &&
    (identity.package === SOLID_JS ||
      (identity.package === SOLID_JS_STORE && identity.export === "createStore"))
    ? identity.export
    : undefined;
}

function nativeAuthoredKindForExport(
  exportName: string,
  binding: "ident" | "tuple-getter",
): NativeSolidAuthoredKind | undefined {
  if (binding === "tuple-getter" && NATIVE_TUPLE_OWNER_EXPORTS.has(exportName)) {
    return "signal";
  }
  if (binding === "ident" && exportName === "createMemo") return "createMemo";
  if (binding === "ident" && exportName === "createEffect") return "effect";
  return undefined;
}

function readableKindForExport(exportName: string): NativeSolidReadableKind | undefined {
  if (NATIVE_TUPLE_GETTER_EXPORTS.has(exportName)) return "signal";
  if (exportName === "createMemo") return "memo";
  return undefined;
}

function arrayPatternGetterName(target: DeclNode | undefined): string | undefined {
  if (target === undefined || !ArrayPattern.is(target) || ArrayPattern.elementCount(target) === 0) {
    return undefined;
  }
  const getter = ArrayPattern.element(target, 0);
  return Ident.is(getter) ? Ident.name(getter) : undefined;
}

function identBindingName(target: DeclNode | undefined): string | undefined {
  return target !== undefined && Ident.is(target) ? Ident.name(target) : undefined;
}

/** The binding target of a `VarDecl` initialized by a call (a CollectionDecl has no callee). */
function factoryTargetOfVarDecl(declaration: DeclNode): DeclNode | undefined {
  if (!VarDecl.is(declaration) || VarDecl.init(declaration) === undefined) return undefined;
  return VarDecl.target(declaration);
}

export function nativeSolidAuthoredKindOfBinding(
  resolution: NativeSolidResolution,
  filePath: string,
  declaration: DeclNode,
  bindingName: string,
): NativeSolidAuthoredKind | undefined {
  const target = factoryTargetOfVarDecl(declaration);
  if (target === undefined) return undefined;
  const exportName = solidExportOfDeclaration(resolution, filePath, declaration);
  if (exportName === undefined) return undefined;
  if (arrayPatternGetterName(target) === bindingName) {
    return nativeAuthoredKindForExport(exportName, "tuple-getter");
  }
  if (identBindingName(target) === bindingName) {
    return nativeAuthoredKindForExport(exportName, "ident");
  }
  return undefined;
}

export function nativeSolidReadableOfBinding(
  resolution: NativeSolidResolution,
  filePath: string,
  declaration: DeclNode,
  bindingName: string,
): NativeSolidReadableKind | undefined {
  const authored = nativeSolidAuthoredKindOfBinding(resolution, filePath, declaration, bindingName);
  if (authored === "signal") return "signal";
  if (authored === "createMemo") return "memo";
  return undefined;
}

export function nativeSolidReadableBinding(
  resolution: NativeSolidResolution,
  filePath: string,
  declaration: NormNode,
): NativeSolidReadableBinding | undefined {
  const target = factoryTargetOfVarDecl(declaration);
  if (target === undefined) return undefined;
  const exportName = solidExportOfDeclaration(resolution, filePath, declaration);
  if (exportName === undefined || !NATIVE_GETTER_EXPORTS.has(exportName)) return undefined;
  const kind = readableKindForExport(exportName);
  if (kind === undefined) return undefined;
  if (kind === "memo") {
    const name = identBindingName(target);
    return name === undefined ? undefined : { name, kind, nf: declaration };
  }
  const name = arrayPatternGetterName(target);
  return name === undefined ? undefined : { name, kind, nf: declaration };
}

export function nativeSolidAuthoredBindingsInModule(
  resolution: NativeSolidResolution,
  filePath: string,
  moduleNf: NormNode,
): readonly NativeSolidAuthoredBinding[] {
  const rows: NativeSolidAuthoredBinding[] = [];
  for (const child of moduleStatements(moduleNf)) {
    for (const name of declarationLocalNames(child)) {
      const kind = nativeSolidAuthoredKindOfBinding(resolution, filePath, child, name);
      if (kind !== undefined) rows.push({ name, kind, nf: child });
    }
  }
  return rows;
}
