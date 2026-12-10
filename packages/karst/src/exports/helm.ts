/**
 * `karst/helm`: imported by the compiler-generated Helm root and an island document's projected
 * module (`mountEmbeddedHelmPanel`). It is not in the project import roster. It holds the root's
 * error boundary and no panel code: the embedded panel loads `karst/helm/panel` after the
 * application's first render. Under the `node` export condition an SSR server render resolves
 * `helm.server.ts` instead.
 */
export { createHelmRoot, mountEmbeddedHelmPanel } from "../../../helm/src/panel/helm-root";
