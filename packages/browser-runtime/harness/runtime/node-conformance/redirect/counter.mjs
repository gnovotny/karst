// Served to node-worker's ES-module redirect (node-conformance-page.js `esmRedirect`): a browser
// module with state, to tell instances apart and show how exports are bound.
export let n = 0;
export function inc() {
  n += 1;
  return n;
}
export function read() {
  return n;
}
