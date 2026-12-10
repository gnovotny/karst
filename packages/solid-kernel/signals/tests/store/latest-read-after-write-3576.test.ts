// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/store/latest-read-after-write-3576.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

import { createStore, flush, latest } from "../../src/index.js";

// #3576: one `latest()` read of a projection key must not change what later
// untracked reads of it serve (an orphan override opened a transaction
// nobody started, and every later write in the tick was held by it). The
// pin is parity with and without the `latest()` read. What a read serves
// follows F-10: a write is visible from the flush that carries it.
function writeAndReadBack(withLatest: boolean, flushEach: boolean): number[] {
  const [store, setStore] = createStore(() => ({ value: 0 }), { value: 0 });
  flush();
  if (withLatest) latest(() => store.value);
  const reads = [store.value];
  for (let i = 1; i < 5; i++) {
    setStore(v => {
      v.value = i;
    });
    if (flushEach) flush();
    reads.push(store.value);
  }
  flush();
  reads.push(store.value);
  return reads;
}

// The current deep engine serves a projection's pending backing to an
// untracked read before the flush (an F-10 deviation, ruled 2026-11-13: F-10
// holds). The thin engine (spike) follows F-10.
it("unflushed writes stay invisible to untracked reads, with or without latest() (#3576, F-10)", () => {
  expect(writeAndReadBack(false, false)).toEqual([0, 0, 0, 0, 0, 4]);
  expect(writeAndReadBack(true, false)).toEqual([0, 0, 0, 0, 0, 4]);
});

it("flushed writes show to untracked reads, with or without latest() (#3576)", () => {
  expect(writeAndReadBack(false, true)).toEqual([0, 1, 2, 3, 4, 4]);
  expect(writeAndReadBack(true, true)).toEqual([0, 1, 2, 3, 4, 4]);
});
