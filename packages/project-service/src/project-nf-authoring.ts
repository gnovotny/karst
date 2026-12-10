/** Project NF edits print into the ordinary source admission path. */
import { acceptedSourceAuthorImportableMembership } from "@karst/authoring/program-admission";
import type { CatalogRecordResolverV1, RoutingConfigurationV1 } from "@karst/nf-core";
import {
  applyNfOperationsV1,
  type NfOperationsInputV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import {
  writtenPaths,
  type ProgramNfExecutedV1,
  type ProgramNfOperationsResultV1,
  type ProgramNfSourceV1,
} from "./program-nf-authoring.js";
import { DEFAULT_KARST_ENTRY_MODULE } from "./definition.js";
import { sourceTypePortV1 } from "./source-type-port.js";
import { projectNfWritablePathV1 } from "@karst/authoring-surface/source-write-paths";

/** The `karst/catalog` membership NF operations on project source check imported reads against. */
export function projectCatalogMembershipV1(): ReadonlySet<string> | undefined {
  return acceptedSourceAuthorImportableMembership().get("karst/catalog");
}

/** A plan's printed run (`applyNfOperationsV1`): the exact input it applied and its applied outcome. */
export interface NfOperationsRunV1 {
  readonly input: NfOperationsInputV1;
  readonly outcome: Extract<NfOperationsOutcomeV1, { readonly kind: "applied" }>;
}

/**
 * Whether `ran` applied `input`: the same basis files array, the same operation objects and every
 * other option the same value. `applyNfOperationsV1` is a function of its input, so `ran`'s outcome
 * is the outcome `input` gives. Operations equal by content are not enough: an operand's trust is
 * its object's (`issueTrustedNfOperandV1`), so a copy verifies `direct`.
 */
function sameNfOperationsRunV1(ran: NfOperationsRunV1, input: NfOperationsInputV1): boolean {
  const before = ran.input;
  if (
    before.files !== input.files ||
    before.operations.length !== input.operations.length ||
    !before.operations.every((operation, index) => operation === input.operations[index])
  )
    return false;
  const keys = new Set([...Object.keys(before), ...Object.keys(input)]);
  keys.delete("files");
  keys.delete("operations");
  return [...keys].every((key) =>
    Object.is(before[key as keyof NfOperationsInputV1], input[key as keyof NfOperationsInputV1]),
  );
}

/**
 * An executor refusal as the host serves it: a KST_SOURCE_OPERATION_INAPPLICABLE `unproven-reference` or `still-referenced`
 * names its `sites` as `<path>:<line>:<kind>` strings (NF repair params are scalars), here one
 * `{path, line, kind}` each, the shape the host's `record-reference` sites share.
 * The executor caps them; `siteCount` keeps the total.
 */
export function nfRefusalSitesV1<
  D extends { readonly repair: { readonly params?: Readonly<Record<string, unknown>> } },
>(diagnostic: D): D {
  const sites = diagnostic.repair.params?.sites;
  if (!Array.isArray(sites) || !sites.every((site) => typeof site === "string")) return diagnostic;
  return {
    ...diagnostic,
    repair: {
      ...diagnostic.repair,
      params: {
        ...diagnostic.repair.params,
        sites: sites.map((site) => {
          // The kind and line are the last two fields; a path may hold a colon.
          const kindAt = site.lastIndexOf(":"),
            lineAt = site.lastIndexOf(":", kindAt - 1);
          return {
            path: site.slice(0, lineAt),
            line: Number(site.slice(lineAt + 1, kindAt)),
            kind: site.slice(kindAt + 1),
          };
        }),
      },
    },
  };
}

/**
 * `routing` is the accepted admission configuration's: under file pages route operations refuse (KST_SOURCE_REQUEST_INVALID).
 * `writable` holds the paths the operations may name and change; others refuse (KST_SOURCE_REQUEST_INVALID).
 * `typeOf` is `component.extract`'s type lookup over the basis files (`sourceTypePortV1`); by default
 * one without installed package types.
 */
export function executeProjectNfOperationsOnV1(
  source: ProgramNfSourceV1,
  operations: readonly NfOperationV1[],
  /** The project's records the operand texts name (`nfOperationTextsV1`). */
  catalogRecords: CatalogRecordResolverV1,
  entryPath: string = DEFAULT_KARST_ENTRY_MODULE,
  reprint = false,
  routing?: RoutingConfigurationV1,
  writable: (path: string) => boolean = projectNfWritablePathV1,
  typeOf: NonNullable<NfOperationsInputV1["typeOf"]> = sourceTypePortV1(
    source.normalized.files,
    undefined,
  ),
  /** The plan's printed run, whose outcome is taken when it applied this input (`sameNfOperationsRunV1`). */
  ran?: NfOperationsRunV1,
): ProgramNfExecutedV1 | Extract<ProgramNfOperationsResultV1, { kind: "refused" }> {
  const outside = operations.flatMap(writtenPaths).find((path) => !writable(path));
  const refused = (path: string) => ({
    kind: "refused" as const,
    selector: source.selector,
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        fault: "user" as const,
        message: "The catalog change names source outside its project target",
        repair: {
          id: "fix-source-request",
          params: { component: "source-target", reason: "request-shape", path },
        },
      },
    ],
  });
  if (outside !== undefined) return refused(outside);
  const input: NfOperationsInputV1 = {
    files: source.normalized.files,
    operations,
    catalogRecords,
    entryPath,
    reprint,
    ...(routing === undefined ? {} : { routing }),
    catalogMembership: projectCatalogMembershipV1(),
    typeOf,
  };
  const outcome =
    ran !== undefined && sameNfOperationsRunV1(ran, input)
      ? ran.outcome
      : applyNfOperationsV1(input);
  if (outcome.kind === "refused")
    return {
      kind: "refused",
      selector: source.selector,
      diagnostics: [{ ...nfRefusalSitesV1(outcome.diagnostic), fault: "user" }],
      ...(outcome.index === undefined ? {} : { index: outcome.index }),
    };
  const escaped = outcome.changed.find((change) => !writable(change.path));
  if (escaped !== undefined) return refused(escaped.path);
  const files = new Map(source.modules.map((file) => [file.path, file.source]));
  for (const path of outcome.removed ?? []) files.delete(path);
  for (const change of outcome.changed) files.set(change.path, change.text);
  return Object.freeze({
    kind: "executed",
    retained: source,
    outcome,
    applied: { operations: outcome.operations, aliases: outcome.aliases },
    files: [...files].map(([path, source]) => ({ path, source })),
  });
}
