/** Concrete cold style projection from an immutable cold fact snapshot into the pinned style corpus. */
import {
  canonicalBytewiseCompare,
  FILE_ROUTE_MANIFEST_SPECIFIER,
  nativeFileRoutePagesV1,
  type CandidateDiscoveryMode,
  type CandidateProvenance,
  type NormFile,
} from "@karst/nf-transform";
import {
  importTargetOf,
  moduleStatements,
  routeImportBindingV1,
  type NormNode,
} from "@karst/nf-core";
import { ImportDecl, SideEffectImport } from "@karst/nf-core/nodes";
import {
  buildColdStyleCorpus,
  coldStyleCatalogActiveV1,
  type ColdStyleAdmittedManifestV1,
  type ColdStyleCorpusBuildAttempt,
} from "@karst/style-engine/cold-style-runtime";
import { workCount } from "@karst/crypto/work";
import type { ColdStyleCorpusV1 } from "@karst/style-engine/cold-style-provider";
import type { StyleCompileNativeAuthority } from "@karst/style-engine/project-authority";
import type { CatalogCandidateStyleContract } from "@karst/style-engine/catalog-style-contract";

import { resolveClientEntry } from "@karst/client-compiler/session-compile";

import {
  retainedCurrentOwnerFactsV1,
  retainedFileRouteInventoryV1,
  type ColdFactSnapshot,
} from "./project-revision-preparer.js";
import { findSortedPath } from "./project-sorted-path-internal.js";
import type {
  ProjectColdStyleCorpusAttempt,
  ProjectColdStyleCorpusProvider,
} from "./project-cold-style-provider.js";

function mapAttempt(result: ColdStyleCorpusBuildAttempt): ProjectColdStyleCorpusAttempt {
  if (result.kind === "selected") return { kind: "selected", corpus: result.corpus };
  if (result.kind === "unselected") return result;
  return { kind: result.kind, diagnostics: result.diagnostics };
}

type DerivedFile = ColdFactSnapshot["derived"]["files"][number];

/**
 * The client executor's entry module for these facts: the authored route owner,
 * else `resolveClientEntry` over the producer-issued NF files with the same
 * preferred-module hint the owner compiler receives. `null` when no single
 * entry resolves; the client compile owns that diagnostic, and selection then
 * falls back to path order.
 */
function coldClientEntryPathV1(
  facts: ColdFactSnapshot,
  preferredModule: string | undefined,
): string | null {
  const slot = coldClientEntrySlotV1(facts, preferredModule);
  return slot === null ? null : slot.slice(0, slot.lastIndexOf("#"));
}

/** The client entry slot (`path#name`) of these facts, as `coldClientEntryPathV1` selects it. */
export function coldClientEntrySlotV1(
  facts: ColdFactSnapshot,
  preferredModule: string | undefined,
): string | null {
  if (facts.derived.files.length === 0) return null;
  const current = facts.derived.files.map((file) => {
    const row = retainedCurrentOwnerFactsV1(facts, file.path);
    if (row?.file !== file || row.source === null || row.normalizedFile === null) {
      throw new TypeError(`client entry source is unavailable at ${file.path}`);
    }
    return row;
  });
  const routing = facts.admissionConfiguration.routing;
  try {
    return resolveClientEntry(
      Object.freeze({
        files: Object.freeze(current.map((row) => row.normalizedFile!)),
        autofixCount: 0,
        rewrites: Object.freeze([]),
        classDegrades: Object.freeze([]),
      }),
      preferredModule,
      routing,
    ).slot;
  } catch {
    return null;
  }
}

function isCssTarget(statement: NormNode): boolean {
  return (
    SideEffectImport.is(statement) &&
    SideEffectImport.targetKind(statement) === "project" &&
    SideEffectImport.target(statement).endsWith(".css")
  );
}

/** Page modules in the order the generated manifest imports them; none without an inventory. */
const nativeFileRoutePagesOfV1 = (
  inventory: Parameters<typeof nativeFileRoutePagesV1>[0] | undefined,
): readonly string[] =>
  inventory === undefined ? [] : nativeFileRoutePagesV1(inventory).map((page) => page.file);

/**
 * Walk import nodes depth-first in authored statement order
 * from the client entry, recording each CSS side-effect import where it is first
 * encountered. A module side-effect import is visited; an `ImportDecl` is
 * visited through each value binding's routed declaring module (type-only and
 * re-export statements add no edge). Visited modules
 * and CSS are skipped. Dynamic imports are not static edges; CSS of modules the
 * walk does not reach follows in path order. Under file pages an import of the generated
 * `virtual:file-routes` manifest (the router root's) is an ordered edge to each page module in
 * manifest order, as the manifest imports them.
 */
function selectedCssPaths(
  facts: ColdFactSnapshot,
  preferredModule: string | undefined,
): readonly string[] {
  const entry = coldClientEntryPathV1(facts, preferredModule);
  const manifestPages =
    facts.admissionConfiguration.routing?.pages === "files"
      ? nativeFileRoutePagesOfV1(retainedFileRouteInventoryV1(facts)?.inventory)
      : undefined;
  const files = new Map(facts.derived.files.map((file) => [file.path, file]));
  const moduleAt = (path: string) => files.get(path)?.module.nf;

  const selected: string[] = [];
  const seenCss = new Set<string>();
  const select = (statement: NormNode): void => {
    const target = importTargetOf(statement)!.target;
    if (!seenCss.has(target)) {
      seenCss.add(target);
      selected.push(target);
    }
  };
  const visited = new Set<string>();
  const visitTarget = (path: string, statement: NormNode): void => {
    const target = importTargetOf(statement)!;
    if (target.kind === "package") return;
    if (target.kind === "unresolved") {
      throw new TypeError(
        `client module import ${JSON.stringify(target.target)} from ${JSON.stringify(path)} is unresolved`,
      );
    }
    visit(target.target);
  };
  const visit = (path: string): void => {
    if (visited.has(path)) return;
    visited.add(path);
    const file = files.get(path);
    if (file === undefined) throw new TypeError(`client module ${JSON.stringify(path)} is absent`);
    for (const statement of moduleStatements(file.module.nf)) {
      if (SideEffectImport.is(statement)) {
        if (isCssTarget(statement)) select(statement);
        else visitTarget(path, statement);
        continue;
      }
      if (
        manifestPages !== undefined &&
        ImportDecl.is(statement) &&
        statement.exported !== true &&
        ImportDecl.targetKind(statement) === "package" &&
        ImportDecl.target(statement) === FILE_ROUTE_MANIFEST_SPECIFIER
      ) {
        for (const page of manifestPages) visit(page);
        continue;
      }
      if (
        !ImportDecl.is(statement) ||
        statement.exported === true ||
        ImportDecl.targetKind(statement) === "package"
      )
        continue;
      const target = ImportDecl.target(statement);
      for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
        if (ImportDecl.bindingMode(statement, index) !== "value") continue;
        if (ImportDecl.targetKind(statement) === "unresolved") visitTarget(path, statement);
        visit(
          routeImportBindingV1(target, ImportDecl.bindingImported(statement, index), moduleAt) ??
            target,
        );
      }
    }
  };
  if (entry !== null) visit(entry);
  // CSS of modules the static walk does not reach (dynamic-only routes, orphans)
  // stays selected after the entry's, in path order: a stock bundler still loads
  // it when that chunk loads, so dropping it would silently unstyle the page.
  for (const file of facts.derived.files) {
    if (visited.has(file.path)) continue;
    for (const statement of moduleStatements(file.module.nf)) {
      if (isCssTarget(statement)) select(statement);
    }
  }
  return Object.freeze(selected);
}

function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

function runtimeModule(file: DerivedFile) {
  return Object.freeze({
    path: file.path,
    nf: file.module.nf,
    imports: file.imports,
  });
}

function currentModules(corpus: ColdStyleCorpusV1): readonly NormFile[] {
  const previous = corpus.providerInput.warmChangedModules;
  if (previous === undefined) return corpus.providerInput.modules;
  const modules = new Map(corpus.providerInput.modules.map((module) => [module.path, module]));
  for (const { path, module } of previous) {
    if (module === null) modules.delete(path);
    else modules.set(path, module);
  }
  return Object.freeze(
    [...modules.values()].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
  );
}

export function createT3fColdStyleCorpusProvider(input: {
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly provenance: CandidateProvenance;
  readonly native: StyleCompileNativeAuthority;
  readonly admitted: ColdStyleAdmittedManifestV1;
  /** The session's catalog style contract. */
  readonly catalogContract: CatalogCandidateStyleContract;
  /** Same client-entry hint the owner provider passes to `resolveClientEntry`. */
  readonly preferredModule?: string;
}): ProjectColdStyleCorpusProvider {
  const select = async (
    facts: ColdFactSnapshot,
    signal: AbortSignal,
  ): Promise<ProjectColdStyleCorpusAttempt> => {
    if (signal.aborted) return { kind: "cancelled" };
    workCount("service.style-corpus.builds");
    try {
      const result = await buildColdStyleCorpus({
        sourceFiles: facts.source.source.files,
        selectedCssPaths: selectedCssPaths(facts, input.preferredModule),
        modules: facts.derived.files.map(runtimeModule),
        assets: facts.assets.saved.map((asset) => ({
          path: asset.path,
          contentId: asset.contentId,
          bytes: asset.bytes,
          mimeType: asset.mimeType,
        })),
        candidateDiscovery: facts.admissionConfiguration.candidateDiscoveryMode,
        catalogCss: facts.admissionConfiguration.catalogCss ?? "prebuilt",
        provenance: input.provenance,
        native: input.native,
        admitted: input.admitted,
        catalogContract: input.catalogContract,
      });
      if (signal.aborted) return { kind: "cancelled" };
      return mapAttempt(result);
    } catch (error) {
      return {
        kind: "held",
        diagnostics: [
          {
            code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
            fault: "system",
            message: error instanceof Error ? error.message : "cold style fact projection failed",
            repair: {
              id: "report-system-fault",
              params: { component: "project-cold-style-corpus" },
            },
          },
        ],
      };
    }
  };
  return Object.freeze({
    select,

    async warmSelect(
      request: Readonly<{
        before: ColdFactSnapshot;
        prospective: ColdFactSnapshot;
        acceptedCorpus: ColdStyleCorpusV1;
        changedSourcePaths: readonly string[];
        changedAssetPaths: readonly string[];
      }>,
      signal: AbortSignal,
    ): Promise<ProjectColdStyleCorpusAttempt> {
      if (signal.aborted) return { kind: "cancelled" };
      try {
        const accepted = request.acceptedCorpus;
        if (
          request.before.admissionConfiguration.candidateDiscoveryMode !==
          request.prospective.admissionConfiguration.candidateDiscoveryMode
        )
          return select(request.prospective, signal);
        if (
          (request.before.admissionConfiguration.catalogCss ?? "prebuilt") !==
          (request.prospective.admissionConfiguration.catalogCss ?? "prebuilt")
        )
          return select(request.prospective, signal);
        if (
          request.changedSourcePaths.some((path) => {
            const before = findSortedPath(request.before.semanticUnits, path);
            const after = findSortedPath(request.prospective.semanticUnits, path);
            return (
              (before?.unitKind === "stylesheet" || after?.unitKind === "stylesheet") &&
              findSortedPath(accepted.providerInput.selectedStyleSources, path) !== undefined
            );
          })
        )
          return select(request.prospective, signal);
        if (
          request.changedAssetPaths.some(
            (path) => findSortedPath(accepted.selectedAssets, path) !== undefined,
          )
        ) {
          return select(request.prospective, signal);
        }
        // The corpus depends on modules only through the stylesheet selection, catalog activation
        // and the modules themselves (the overlay below). Any module-import edit, addition or
        // removal can change entry reachability or CSS order.
        if (
          !sameSelection(
            selectedCssPaths(request.before, input.preferredModule),
            selectedCssPaths(request.prospective, input.preferredModule),
          ) ||
          coldStyleCatalogActiveV1(request.prospective.derived.files) !== accepted.catalogActive
        )
          return select(request.prospective, signal);

        const changedModules: Array<Readonly<{ path: string; module: NormFile | null }>> = [];
        for (const path of request.changedSourcePaths) {
          const before = findSortedPath(request.before.derived.files, path);
          const after = findSortedPath(request.prospective.derived.files, path);
          if (before === undefined && after === undefined) continue;
          changedModules.push(
            Object.freeze({
              path,
              module: after === undefined ? null : runtimeModule(after),
            }),
          );
        }
        if (
          changedModules.length === 0 &&
          accepted.providerInput.warmChangedModules === undefined
        ) {
          return { kind: "selected", corpus: accepted };
        }
        return {
          kind: "selected",
          corpus: Object.freeze({
            ...accepted,
            providerInput: Object.freeze({
              ...accepted.providerInput,
              modules: currentModules(accepted),
              warmChangedModules:
                changedModules.length === 0 ? undefined : Object.freeze(changedModules),
            }),
          }),
        };
      } catch (error) {
        return {
          kind: "held",
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message: error instanceof Error ? error.message : "warm style fact projection failed",
              repair: {
                id: "report-system-fault",
                params: { component: "project-cold-style-corpus" },
              },
            },
          ],
        };
      }
    },
  });
}
