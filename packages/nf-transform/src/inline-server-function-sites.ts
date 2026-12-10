/** The inline server function sites of a Module, and restore of their stored source offsets. */
import type {
  InlineServerFunctionSite,
  NormNode,
  NormalizedInlineServerFunctionSite,
} from "@karst/nf-core";
import { collectInlineServerFunctionSites } from "@karst/nf-core";

/**
 * Structural sites by Module, then by module path. A pure function of the two: texts that differ
 * only outside NF (an `@area` comment edit) and copies of a file share one Module and read the
 * same structure, and the path keeps each file's own occurrence subjects. Offsets are per issued
 * file (`authenticatedInlineServerFunctionSitesOf`).
 */
const inlineServerFunctionSitesByModule = new WeakMap<
  NormNode,
  Map<string, readonly InlineServerFunctionSite[]>
>();

export function recordKey(path: readonly number[]): string {
  return path.join(".");
}

/** One site's source offsets, keyed by its NF node path. */
export interface InlineServerFunctionOffsetsV1 {
  readonly nodePath: readonly number[];
  readonly startOffset: number;
  readonly endOffset: number;
}

/**
 * Restart restore (or an NF operation's issued text): bind stored source offsets onto a retained
 * Module's sites. The stored rows must name exactly the Module's sites, in order.
 */
export function restoreInlineServerFunctionSitesV1(
  hashed: NormNode,
  modulePath: string,
  offsets: readonly InlineServerFunctionOffsetsV1[],
): readonly NormalizedInlineServerFunctionSite[] {
  const sites = inlineServerFunctionSitesOf(hashed, modulePath);
  if (
    sites.length !== offsets.length ||
    sites.some((site, index) => recordKey(site.nodePath) !== recordKey(offsets[index]!.nodePath))
  ) {
    throw new TypeError(
      `restored inline server function sites differ from ${JSON.stringify(modulePath)}`,
    );
  }
  return Object.freeze(
    sites.map((site, index) =>
      Object.freeze({
        ...site,
        startOffset: offsets[index]!.startOffset,
        endOffset: offsets[index]!.endOffset,
      }),
    ),
  );
}

/** The inline server function sites of Module `module` at `modulePath`, without source offsets. */
export function inlineServerFunctionSitesOf(
  module: NormNode,
  modulePath: string,
): readonly InlineServerFunctionSite[] {
  let byPath = inlineServerFunctionSitesByModule.get(module);
  if (byPath === undefined) {
    byPath = new Map();
    inlineServerFunctionSitesByModule.set(module, byPath);
  }
  let sites = byPath.get(modulePath);
  if (sites === undefined) {
    sites = collectInlineServerFunctionSites(module, modulePath);
    byPath.set(modulePath, sites);
  }
  return sites;
}
