/**
 * `karst/helm` under the `node` export condition: the server UI module of an
 * SSR project resolves here. Same runtime exports as `helm.ts`, without the panel.
 */
export { createHelmRoot, mountEmbeddedHelmPanel } from "../../../helm/src/panel/helm-root.server";
