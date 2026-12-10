import * as router from "@solidjs/router";
import { render } from "@solidjs/web";
import { createRoot, flush, getOwner } from "solid-js";
import * as reactiveData from "../../../../karst/src/exports/reactive-data/index";
import * as logic from "../../../../karst/src/exports/catalog/logic";
import { ECOSYSTEM_LIBRARY_IDS_EXPORT, ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT } from "@karst/atlas";
import { SERVER_LOADED_KARST_ENTRIES } from "../../../../app-host/src/publication";

/** Mirrors a stable partition link while preserving each real root module's namespace object. */
export function installedEcosystem(libraryIds: Readonly<Record<string, string>>,
  namespaces: Readonly<Record<string, Readonly<Record<string, unknown>>>>) {
  return Object.freeze({ libraryIds, namespace: Object.freeze({
    [ECOSYSTEM_LIBRARY_IDS_EXPORT]: libraryIds,
    [ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT]: namespaces,
  }) });
}

/** Client dependencies of the library templates: each catalog view loads through a live Router query. */
export const TEMPLATE_CLIENT_SPECIFIERS: readonly string[] = ["solid-js", "@solidjs/router", "karst/catalog", "karst/catalog/logic", "karst/reactive-data"];

/** A template program's dependency port, as production's (`installedProgramDependencies`): the client specifiers above, and on the server, for a relaxed module only, the `karst` entries every server image loads (`karst/catalog/logic`). */
export const TEMPLATE_DEPENDENCIES = Object.freeze({
  dependsOn: (specifier: string, projection: "client" | "server", profile: "strict" | "relaxed") =>
    projection === "client"
      ? TEMPLATE_CLIENT_SPECIFIERS.includes(specifier)
      : profile === "relaxed" && SERVER_LOADED_KARST_ENTRIES.includes(specifier),
});

/** The template ecosystem's specifier identities: `catalogId` for the catalog, a fixture library each for the others. */
export function templateClientEcosystem(catalogId: string): ReadonlyMap<string, string> {
  return new Map([["karst/catalog", catalogId], ["karst/catalog/logic", `b3:${"6".repeat(32)}`], ["@solidjs/router", `b3:${"8".repeat(32)}`], ["karst/reactive-data", `b3:${"9".repeat(32)}`]]);
}

/** `installedEcosystem` for the library templates: the given catalog namespace beside the real Router and reactive-data modules. */
export function templateEcosystem(id: string, catalog: Readonly<Record<string, unknown>>) {
  return installedEcosystem(Object.fromEntries([...templateClientEcosystem(id)]), {
    "karst/catalog": catalog, "karst/catalog/logic": logic, "@solidjs/router": router, "karst/reactive-data": reactiveData,
  });
}

let routed: unknown;
const history = router.memoryHistory();
/** The fixture Router's memory history, for a test that navigates. */
export const templateRouterHistory = history;
/**
 * A Solid owner inside a memory-history Router: a Router query reads its router, so a mount of a
 * library template passes this as `owner`. One per test file; its detached root lives as long as the file,
 * and each call clears the Router's query cache and returns the Router to `/`.
 */
export function templateRouterOwner(): unknown {
  // Each mount starts from an empty Router cache: instance keys repeat across a file's mounts.
  router.query.clear();
  // And from a URL without a query: lists keep their filters in it.
  if (history.get() !== "/") {
    history.set({ value: "/", replace: true });
    flush();
  }
  if (routed !== undefined) return routed;
  const Router = router.createRouter({ history, routes: [{ path: "/", component: () => {
    // A root beneath the route: it reads the Router's context, and the mount is not a component's child.
    routed = createRoot(() => getOwner());
    return null;
  } }] });
  render(() => Router({}), document.createElement("div"));
  flush();
  if (routed === undefined) throw new Error("the fixture Router did not render its route");
  return routed;
}
