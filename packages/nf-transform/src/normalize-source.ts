import type { NormNode, NormalizedInlineServerFunctionSite } from "@karst/nf-core";
import { validateNode } from "@karst/nf-core";
import { assignIds } from "./hash";
import {
  inlineServerFunctionSourceRecordsOf,
  parseModuleToProto,
  type InlineServerFunctionSourceRecord,
  type NormalizeSourceOptions,
} from "./normalize";
import type { ProtoNode } from "./proto";
import { MAX_NF_DEPTH, NormalizeError } from "./proto";
import { enforceSourceAstDepth } from "./source-ast-depth";
import { observeSourceParsing } from "./source-parse-observer";
import { inlineServerFunctionSitesOf, recordKey } from "./inline-server-function-sites";

export {
  inlineServerFunctionSitesOf,
  restoreInlineServerFunctionSitesV1,
  type InlineServerFunctionOffsetsV1,
} from "./inline-server-function-sites";

const DEFAULT_INLINE_SERVER_MODULE_PATH = "app/main.tsx";

/**
 * Bind a parse's offsets onto reconstructed semantic sites. Offsets never hash. Every site of a
 * source-parsed Module has its parser record; a site without one is a broken invariant (KST_NORMALIZATION_INVARIANT_BROKEN),
 * never a site with no offsets.
 */
export function bindInlineServerFunctionSites(
  hashed: NormNode,
  proto: ProtoNode,
  modulePath: string,
  records: readonly InlineServerFunctionSourceRecord[] = inlineServerFunctionSourceRecordsOf(proto),
): readonly NormalizedInlineServerFunctionSite[] {
  const byPath = new Map(records.map((record) => [recordKey(record.nodePath), record]));
  const sites = inlineServerFunctionSitesOf(hashed, modulePath).map((site) => {
    const record = byPath.get(recordKey(site.nodePath));
    if (record === undefined) {
      throw new NormalizeError(
        "KST_NORMALIZATION_INVARIANT_BROKEN",
        `inline server function at ${recordKey(site.nodePath)} in ${modulePath} has no source record`,
        {
          id: "report-system-fault",
          params: { path: modulePath, nodePath: recordKey(site.nodePath) },
        },
        { fault: "system" },
      );
    }
    return Object.freeze({ ...site, startOffset: record.startOffset, endOffset: record.endOffset });
  });
  return Object.freeze(sites);
}

/** Source text → normal form with blake3 content ids. */
export async function normalizeSource(
  source: string,
  options: NormalizeSourceOptions,
  observeParse?: () => void,
): Promise<NormNode> {
  // F-1: counted AST-depth (incl. type annotations) + host RangeError → KST_SOURCE_NESTING_DEPTH_EXCEEDED
  // at the single-file entry, mirroring normalizeProjectModules.
  try {
    const parsed = observeSourceParsing(observeParse, () => {
      enforceSourceAstDepth(source);
      return parseModuleToProto(source, options);
    });
    const root = await assignIds(parsed.proto);
    validateNode(root); // self-check against the kind schema (nf-core/src/schema/kind-schema.ts)
    // Checks that every site has its parser record (KST_NORMALIZATION_INVARIANT_BROKEN); a single-file parse issues no file
    // to carry the offsets.
    bindInlineServerFunctionSites(root, parsed.proto, DEFAULT_INLINE_SERVER_MODULE_PATH);
    return root;
  } catch (e) {
    if (e instanceof NormalizeError) throw e;
    if (e instanceof RangeError) {
      throw new NormalizeError(
        "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
        `source nesting exceeds the normal-form depth bound (${MAX_NF_DEPTH}); split the expression or reduce nesting`,
      );
    }
    throw e;
  }
}
