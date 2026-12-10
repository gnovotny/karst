#!/usr/bin/env node
// Self-test for lint-source-bytes.mjs (auto-discovered by run-script-tests.mjs).
//
// The checker's own claim is an ABSENCE ("no file carries a raw control byte"), so the
// cases that matter are the ones proving it can still SEE one. A checker that scanned
// nothing, or whose predicate had drifted, would report the same green.
import assert from "node:assert/strict";

import { BINARY_EXTENSIONS, controlByteOffsets, isForbiddenByte } from "./lint-source-bytes.mjs";

// 1 · The predicate admits ordinary text bytes and refuses the C0 controls.
for (const ok of [9 /* tab */, 10 /* LF */, 13 /* CR */, 32, 65, 126, 200]) {
  assert.equal(isForbiddenByte(ok), false, `byte ${ok} should be text`);
}
for (const bad of [0 /* NUL */, 1, 7 /* BEL */, 8, 11 /* VT */, 12 /* FF */, 27 /* ESC */, 31]) {
  assert.equal(isForbiddenByte(bad), true, `byte ${bad} should be refused`);
}

// 2 · The detector finds a planted byte, and reports EVERY offset rather than the first.
assert.deepEqual(controlByteOffsets(Buffer.from("clean text\n")), []);
assert.deepEqual(controlByteOffsets(Buffer.from("a\x00b\x00c", "latin1")), [1, 3]);

// 3 · The ESCAPED spelling — the repair this checker asks for — is clean. Without this
//     the fix and the defect would be indistinguishable to the gate.
assert.deepEqual(
  controlByteOffsets(Buffer.from(String.raw`const k = \`${"${a}"}\x00${"${b}"}\``)),
  [],
);

// 4 · The skip list cannot silently grow to cover source. A too-broad list reproduces
//     the exact silence the checker exists to end.
for (const ext of ["ts", "mts", "tsx", "js", "mjs", "json", "md", "yml", "yaml", "css", "html"]) {
  assert.equal(BINARY_EXTENSIONS.has(ext), false, `${ext} must be scanned, not skipped`);
}

console.log(
  `lint-source-bytes tests: predicate, multi-offset detection, escaped-form cleanliness, ` +
    "and skip-list narrowness passed; the standalone CI step owns the live-tree sweep.",
);
