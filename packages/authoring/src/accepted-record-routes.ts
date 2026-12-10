/**
 * The record and list routes of one accepted revision, read from the normal form history
 * retained for it: collection → full path patterns in route order, exactly as the revision's native Router rows
 * give `nativeRecordRoutesV1` and `nativeListRoutesV1`. Native eject generates its route module
 * from this.
 */
import {
  exportedNamesV1,
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  nativeFactsViewV1,
  nativeRouteAuthoredRouterSlotV1,
  nativeRouteProjectionV1,
  nativeRouteRoutingOfProjectV1,
  type FileRouteHttpMethodV1,
  type FileRouteInventoryV1,
  type NormProject,
} from "@karst/nf-transform";
import type { RoutingConfigurationV1 } from "@karst/nf-core";

import {
  acceptedModuleIdsV1,
  acceptedModuleNfV1,
} from "./accepted-project-history/accepted-module-nf.js";
import type { NormalizedProjectPublicationV2 } from "./accepted-project-history/history.js";
import { nativeRecordRoutesOfProjectV1 } from "./native-router-tree";

export function acceptedRecordRoutesV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
  /** The accepted revision's admission configuration `routing`. */
  routing: RoutingConfigurationV1 | undefined,
): Readonly<{
  records: ReadonlyMap<string, readonly string[]>;
  lists: ReadonlyMap<string, readonly string[]>;
}> {
  return nativeRecordRoutesOfProjectV1(
    { files: acceptedModules(normalized) } as unknown as NormProject,
    routing,
  );
}

/** One route module with HTTP method exports, as the export dispatches it. */
export interface AcceptedHttpRouteModuleV1 {
  /** Canonical project path of the route module. */
  readonly file: string;
  /** Upstream manifest path: `:param`, `:param?`, `*rest`, groups retained. */
  readonly routePath: string;
  /** The module also renders a page (a default export under `pages: "files"`). */
  readonly page: boolean;
  /** Exported HTTP methods, in upstream order. */
  readonly methods: readonly FileRouteHttpMethodV1[];
}

/**
 * The route modules of one accepted revision that export HTTP methods, in canonical file order,
 * from the same retained facts and inventory the gate admitted them with. Native eject generates
 * its server manifest from this.
 */
export function acceptedHttpRouteModulesV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
  routing: RoutingConfigurationV1,
): readonly AcceptedHttpRouteModuleV1[] {
  return Object.freeze(
    acceptedRouteInventoryV1(normalized, routing)
      .entries.filter((entry) => entry.roles.methods.length > 0)
      .map((entry) =>
        Object.freeze({
          file: entry.file,
          routePath: entry.routePath,
          page: entry.roles.page,
          methods: entry.roles.methods,
        }),
      ),
  );
}

/** Every module of one accepted revision in the gate's canonical file order (`canonicalFileOrder`). */
/** The revision's file-route inventory, from the same retained facts the gate admitted it with. */
export function acceptedRouteInventoryV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
  routing: RoutingConfigurationV1,
): FileRouteInventoryV1 {
  const files = acceptedModules(normalized);
  const view = nativeFactsViewV1({
    files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const project = { moduleAt: (path: string) => view.moduleAt(path) as never };
  const modules = files.flatMap(
    (file) => fileRouteModuleFactsV1(project, routing, file.path, file.nf as never) ?? [],
  );
  return fileRouteInventoryV1({ routing, modules, reservedHostPath: () => undefined });
}

/** A module-level Router declaration its module exports. */
export interface AcceptedExportedRouterV1 {
  /** Canonical project path of the module that declares it. */
  readonly file: string;
  /** The exported name. */
  readonly name: string;
}

/**
 * The revision's authored Router (a file-pages root or a `createRouter` table) when its module
 * exports it under its declared name, so a generated module can import it, and at least one of its
 * routes has a `preload:` property, the only reads single flight collects; undefined otherwise. The
 * projection does not read a method `preload() {}`, a spread or a root `createRouter({ preload })`.
 */
export function acceptedPreloadingRouterV1(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
  routing: RoutingConfigurationV1 | undefined,
): AcceptedExportedRouterV1 | undefined {
  const files = acceptedModules(normalized);
  const view = nativeFactsViewV1({
    files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const paths = files.map((file) => file.path);
  // The owner's route ids are not read, so any fixed project scope serves.
  const input = nativeRouteRoutingOfProjectV1(view, paths, routing, "router");
  const projection = nativeRouteProjectionV1({ view, paths, ...input });
  const slot = nativeRouteAuthoredRouterSlotV1(projection.owner);
  if (
    slot === undefined ||
    !projection.rows.some(({ row }) => row.kind !== "unresolved" && row.preload !== null)
  )
    return undefined;
  const hash = slot.lastIndexOf("#");
  const file = slot.slice(0, hash);
  const name = slot.slice(hash + 1);
  const module = view.moduleAt(file);
  return module !== undefined && exportedNamesV1(module).includes(name)
    ? Object.freeze({ file, name })
    : undefined;
}

/** The revision's modules with their NF, in canonical path order. */
export function acceptedModules(
  normalized: Pick<NormalizedProjectPublicationV2, "material" | "nodes">,
) {
  const moduleAt = acceptedModuleNfV1(normalized);
  // Route roots across modules keep the canonical order.
  return [...acceptedModuleIdsV1(normalized).keys()]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((path) => ({ path, nf: moduleAt(path)! }));
}
