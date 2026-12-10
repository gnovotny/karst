/**
 * The one way the service reaches `@karst/auth`. Only an auth-enabled composition calls this, so with
 * auth disabled neither the package nor its libraries load. Release assembly refuses any other edge
 * into them (`assertAuthLoadedLazily`).
 */
export type ProjectAuthModule = typeof import("@karst/auth");

export function loadProjectAuthModule(): Promise<ProjectAuthModule> {
  return import("@karst/auth");
}
