/**
 * NF-only project-source candidate generator, and the catalog activation both discovery arms and
 * the corpus read. This module imports harvestClassCandidates and must never import Oxide or the
 * scanner adapter.
 */
import {
  canonicalBytewiseCompare,
  harvestClassCandidates,
  type CandidateHarvest,
  type CandidateProvenance,
  type CandidateSite,
  type NormFile,
} from "@karst/nf-transform";

import { inspectStyleGraphEnvelope, projectCandidateSetIdOf } from "./identity";
import type {
  OxideScannerReason,
  ProjectSourceDiagnostic,
  ProjectSourceDiscovery,
} from "./project-candidates";

/** `karst/catalog` values that render no catalog class: importing only these leaves the catalog off. */
export const CLASS_FREE_CATALOG_EXPORTS: ReadonlySet<string> = new Set(["provideApp", "pageTitle"]);

/**
 * Whether a module set activates the catalog: some module binds a `karst/catalog` value other than
 * a class-free one. A namespace binding (`*`) counts; a module's bindings hold no type-only import.
 * The corpus depends on its modules only through this, the stylesheet selection and the modules.
 */
export function coldStyleCatalogActiveV1(
  modules: readonly Readonly<{
    readonly imports: readonly Readonly<{ specifier: string; imported: string }>[];
  }>[],
): boolean {
  return modules.some((file) =>
    file.imports.some(
      (binding) =>
        binding.specifier === "karst/catalog" && !CLASS_FREE_CATALOG_EXPORTS.has(binding.imported),
    ),
  );
}

class StyleProjectSourceError extends Error {
  readonly diagnostic: ProjectSourceDiagnostic;

  constructor(diagnostic: ProjectSourceDiagnostic) {
    super(`${diagnostic.code}`);
    this.name = "StyleProjectSourceError";
    this.diagnostic = diagnostic;
  }
}

/** Each module's own candidates, from its harvested sites. */
export function moduleTokensOf(
  sites: readonly CandidateSite[],
): readonly Readonly<{ readonly logicalPath: string; readonly tokens: readonly string[] }>[] {
  const byPath = new Map<string, Set<string>>();
  for (const site of sites) {
    if (site.candidate.length === 0) continue;
    let tokens = byPath.get(site.modulePath);
    if (tokens === undefined) byPath.set(site.modulePath, (tokens = new Set()));
    tokens.add(site.candidate);
  }
  return Object.freeze(
    [...byPath].map(([logicalPath, tokens]) =>
      Object.freeze({ logicalPath, tokens: Object.freeze([...tokens]) }),
    ),
  );
}

const NF_INPUT_KEYS = new Set(["modules", "provenance"]);
const PROVENANCE_KEYS = new Set(["origin", "generationTier"]);
const IMPORT_KEYS = new Set(["local", "imported", "specifier"]);
const utf8 = new TextEncoder();

function diag3837(reason: OxideScannerReason): ProjectSourceDiagnostic {
  return Object.freeze({
    code: "KST_STYLE_SCANNER_FAILED",
    fault: "system",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "nf-candidates" as const, reason }),
    }),
  });
}

function refuse(reason: OxideScannerReason = "oxide-throw"): never {
  throw new StyleProjectSourceError(diag3837(reason));
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function ownData(
  container: object,
  key: string,
): { readonly missing: true } | { readonly missing: false; readonly value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(container, key);
  } catch {
    return refuse();
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    return refuse();
  }
  return { missing: false, value: descriptor.value };
}

function refuseUnknownOwnKeys(container: object, allowed: ReadonlySet<string>): void {
  let names: string[];
  let symbols: symbol[];
  try {
    names = Object.getOwnPropertyNames(container);
    symbols = Object.getOwnPropertySymbols(container);
  } catch {
    refuse();
  }
  if (symbols.length > 0) refuse();
  for (const name of names) {
    if (!allowed.has(name)) refuse();
  }
}

function ownArray(value: unknown): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    refuse();
  }
  if (!isArray || value === null || typeof value !== "object") refuse();
  const lengthField = ownData(value, "length");
  if (
    lengthField.missing ||
    typeof lengthField.value !== "number" ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0
  ) {
    refuse();
  }
  const items: unknown[] = [];
  for (let index = 0; index < lengthField.value; index += 1) {
    const item = ownData(value, String(index));
    if (item.missing) refuse();
    items.push(item.value);
  }
  return items;
}

function closeProvenance(value: unknown): CandidateProvenance {
  if (!isRecord(value)) refuse();
  refuseUnknownOwnKeys(value, PROVENANCE_KEYS);
  const originField = ownData(value, "origin");
  const tierField = ownData(value, "generationTier");
  if (
    originField.missing ||
    (originField.value !== "session" && originField.value !== "end-user") ||
    tierField.missing ||
    (tierField.value !== "workspace-author" && tierField.value !== "end-user")
  ) {
    refuse();
  }
  return Object.freeze({
    origin: originField.value,
    generationTier: tierField.value,
  });
}

function closeModule(value: unknown): NormFile {
  if (!isRecord(value)) refuse();
  const pathField = ownData(value, "path");
  const nfField = ownData(value, "nf");
  const importsField = ownData(value, "imports");
  if (pathField.missing || typeof pathField.value !== "string" || pathField.value.length === 0) {
    refuse();
  }
  if (nfField.missing || !isRecord(nfField.value)) refuse();
  if (importsField.missing) refuse();
  const imports = ownArray(importsField.value).map((binding): NormFile["imports"][number] => {
    if (!isRecord(binding)) return refuse();
    refuseUnknownOwnKeys(binding, IMPORT_KEYS);
    const local = ownData(binding, "local");
    const imported = ownData(binding, "imported");
    const specifier = ownData(binding, "specifier");
    if (
      local.missing ||
      imported.missing ||
      specifier.missing ||
      typeof local.value !== "string" ||
      typeof imported.value !== "string" ||
      typeof specifier.value !== "string" ||
      local.value.length === 0 ||
      imported.value.length === 0 ||
      specifier.value.length === 0
    ) {
      return refuse();
    }
    return Object.freeze({
      local: local.value,
      imported: imported.value,
      specifier: specifier.value,
    });
  });
  return {
    path: pathField.value,
    nf: nfField.value as NormFile["nf"],
    imports: Object.freeze(imports),
  };
}

export function closeNfModules(value: unknown): readonly NormFile[] {
  return Object.freeze(ownArray(value).map(closeModule));
}

export function closeNfProvenance(value: unknown): CandidateProvenance {
  return closeProvenance(value);
}

function tokenUtf8Bytes(token: string): number {
  return utf8.encode(token).length;
}

function copySites(sites: readonly CandidateSite[]): readonly CandidateSite[] {
  return Object.freeze(sites.map((site) => Object.freeze({ ...site })));
}

function copyDegradations(
  degradations: CandidateHarvest["degradations"],
): CandidateHarvest["degradations"] {
  return Object.freeze(degradations.map((row) => Object.freeze({ ...row })));
}

function fail(diagnostic: ProjectSourceDiagnostic): ProjectSourceDiscovery {
  return Object.freeze({ ok: false, diagnostic: Object.freeze(diagnostic) });
}

function diagnosticFromProjectSourceError(error: unknown): ProjectSourceDiagnostic {
  if (error instanceof StyleProjectSourceError) return error.diagnostic;
  return diag3837("oxide-throw");
}

export function discoverNfProjectCandidates(input: unknown): ProjectSourceDiscovery {
  try {
    if (!isRecord(input)) refuse();
    refuseUnknownOwnKeys(input, NF_INPUT_KEYS);
    const modulesField = ownData(input, "modules");
    const provenanceField = ownData(input, "provenance");
    if (modulesField.missing || provenanceField.missing) refuse();
    const modules = closeNfModules(modulesField.value);
    const provenance = closeProvenance(provenanceField.value);
    let harvest: CandidateHarvest;
    try {
      harvest = harvestClassCandidates(modules, provenance);
    } catch {
      return fail(diag3837("oxide-throw"));
    }
    const tokens = Object.freeze(
      [
        ...new Set(harvest.sites.map((site) => site.candidate).filter((token) => token.length > 0)),
      ].sort(canonicalBytewiseCompare),
    );
    let candidateBytes = 0;
    for (const token of tokens) {
      const size = tokenUtf8Bytes(token);
      if (size > candidateBytes) candidateBytes = size;
    }
    const envelope = inspectStyleGraphEnvelope({
      fileCount: 0,
      graphDepth: 0,
      totalBytes: 0,
      globMatches: 0,
      candidateCount: tokens.length,
      candidateBytes,
      assetCount: 0,
      assetBytes: 0,
      outputBytes: 0,
    });
    if (!envelope.ok) return fail(envelope.diagnostic);
    return Object.freeze({
      ok: true,
      candidateDiscovery: "nf",
      usesSolidCatalog: coldStyleCatalogActiveV1(modules),
      candidateSetId: projectCandidateSetIdOf(tokens),
      tokens,
      moduleTokens: moduleTokensOf(harvest.sites),
      fixedTokens: Object.freeze([]),
      sourceMatchSet: Object.freeze([]),
      oxideSites: Object.freeze([]),
      nfSites: copySites(harvest.sites),
      harvestDegradations: copyDegradations(harvest.degradations),
    });
  } catch (error) {
    return fail(diagnosticFromProjectSourceError(error));
  }
}
