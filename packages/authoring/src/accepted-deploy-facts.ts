/**
 * What Helm's Cloudflare Deploy takes from one accepted revision instead of re-deriving it from the
 * exported tree: the file-page tree the gate admitted, the modules holding server functions, and
 * the `"use transaction"` sites a Worker refuses. Each reads the normal form history retained for
 * the revision, as the exporter's route reads do (`accepted-record-routes.ts`).
 */
import type { NormNode, RoutingConfigurationV1 } from "@karst/nf-core";
import { isServerModule, someChild } from "@karst/nf-core";
import {
  commitDirectiveRowsV1,
  isServerFunctionNodeV1,
  stripRouteGroups,
} from "@karst/nf-transform";

import type { NormalizedProjectPublicationV2 } from "./accepted-project-history/history.js";
import { acceptedModules, acceptedRouteInventoryV1 } from "./accepted-record-routes.js";

type Normalized = Pick<NormalizedProjectPublicationV2, "material" | "nodes">;

/** One page of the accepted file-page tree, as `filesystem-routing`'s Vite plugin serves it. */
export interface AcceptedFileRoutePageV1 {
  readonly file: string;
  /** The flat manifest path: `:param`, `:param?`, `*rest`, groups retained (`/(app)/docs/:slug`). */
  readonly manifestPath: string;
  /** The tree node's id: the manifest path relative to the parent page, groups retained. */
  readonly id: string;
  /** The tree node's path: `id` without its group segments. */
  readonly path: string;
  /** The parent page's file; null at the top level. */
  readonly parent: string | null;
  /** The module exports `route` configuration. */
  readonly config: boolean;
}

/** The file pages of the revision in manifest (pre-)order; empty without file pages. */
export function acceptedFileRoutePagesV1(
  normalized: Normalized,
  routing: RoutingConfigurationV1,
): readonly AcceptedFileRoutePageV1[] {
  const inventory = acceptedRouteInventoryV1(normalized, routing);
  const entries = new Map(inventory.entries.map((entry) => [entry.file, entry]));
  return Object.freeze(
    inventory.pages.map((page) => {
      const entry = entries.get(page.file)!;
      return Object.freeze({
        file: page.file,
        manifestPath: entry.routePath,
        id: page.treePath,
        path: stripRouteGroups(page.treePath),
        parent: page.parent,
        config: entry.roles.config,
      });
    }),
  );
}

function someNode(node: NormNode, test: (node: NormNode) => boolean): boolean {
  if (test(node)) return true;
  return someChild(node, (child) => someNode(child, test));
}

/** The modules that hold a server function or the module `"use server"` directive, in path order. */
export function acceptedServerFunctionModulesV1(normalized: Normalized): readonly string[] {
  return Object.freeze(
    (acceptedModules(normalized) as { path: string; nf: NormNode }[])
      .filter(
        (file) =>
          isServerModule(file.nf) ||
          someNode(file.nf, (node) => isServerFunctionNodeV1(node as never)),
      )
      .map((file) => file.path),
  );
}

/** A `"use transaction"` function: its module and its name (null for an unnamed one). */
export interface AcceptedTransactionSiteV1 {
  readonly file: string;
  readonly name: string | null;
}

/** Every `"use transaction"` directive of the revision, in path and document order. */
export function acceptedTransactionSitesV1(
  normalized: Normalized,
): readonly AcceptedTransactionSiteV1[] {
  return Object.freeze(
    (acceptedModules(normalized) as { path: string; nf: NormNode }[]).flatMap((file) =>
      commitDirectiveRowsV1(file.nf)
        .filter((row) => row.directive === "use transaction")
        .map((row) => Object.freeze({ file: file.path, name: row.name })),
    ),
  );
}
