/**
 * The G6 runtime the projection graph view uses, built as one frozen, self-contained browser-shell
 * asset (`buildProjectionGraphBundle` in `packages/browser-shell/build.mjs`), like Helm's Shiki
 * highlighter. It is not part of `karst/helm`: the view imports only its type, and the shell
 * hands it the module on the graph's first open.
 */
export { Graph } from "@antv/g6";
