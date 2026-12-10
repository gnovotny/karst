// `internal/source_map/source_map_cache` for `lib/util.js` (`getCallSites` with `sourceMap`).
// browser-node runs with source maps off, and Node then caches none, so `findSourceMap` answers
// as Node does for every file. Node's module reaches the CommonJS loader, which the worker bundle
// does not carry.

export function findSourceMap(_sourceURL) {
  return undefined;
}

export default { findSourceMap };
