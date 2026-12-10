#!/usr/bin/env node
// scripts/lint-source-bytes.mjs — no tracked text file carries a raw control byte.
//
// WHY THIS EXISTS. A raw NUL in a source file makes `grep` classify it as binary and
// report **zero matches** — silently, with exit code 1, indistinguishable from "the
// string genuinely is not there". Found 2026-08-05 in `packages/daemon/src/session.ts`,
// the daemon's largest file: `grep -c contractAuthority` said nothing, `grep -ac` said
// 20. A sweep then found **15 raw NULs across 9 more files** — daemon, effects, graph,
// ir, mcp, oracle, runtime-ui and one plan doc.
//
// The cost is not cosmetic and not local. Every census this repo has run — "does any
// caller still spell it this way", "which packages reference X" — was silently
// incomplete wherever it crossed one of those files, and nothing distinguishes a
// truthful empty result from a suppressed one. Two house habits depend directly on
// grep-as-census: the reachability discipline (#600) and free-code-range sweeps.
//
// WHAT WAS ACTUALLY WRONG, AND WHY THE FIX IS NOT "DELETE THE BYTE". Every occurrence
// was a DELIBERATE delimiter or sentinel — composite cache keys (`${a}\x00${b}`), hash
// separators, a `"\x00unserializable"` marker, and one intentional NUL test payload.
// Deleting them would have introduced key-collision bugs. They were written as raw
// control characters where the `\x00` ESCAPE produces a byte-identical runtime value,
// so the repair is a source-encoding change with no behavioural component. Proven by
// execution: all seven affected packages stayed green (daemon 3105, graph 2345,
// runtime-ui 1996, mcp 834, ir 554, effects 420, oracle 71).
//
// SCOPE. Tab, newline and carriage return are ordinary text. Everything else below
// 0x20, plus DEL-adjacent C0 codes, is refused. Genuine binaries are skipped by
// extension — deliberately a small list, because the failure mode of a too-broad skip
// is exactly the silence this checker exists to end.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Extensions whose bytes are legitimately arbitrary. Kept short on purpose. */
export const BINARY_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "ico",
  "webp",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "wasm",
  "mp3",
  "mp4",
  "ogg",
  "webm",
  "bin",
]);

/** Tab (9), LF (10), CR (13) are text. Every other C0 byte is not. */
export function isForbiddenByte(byte) {
  return byte < 9 || (byte > 13 && byte < 32) || byte === 11 || byte === 12;
}

/** Offsets of every forbidden byte in a buffer — the testable core. */
export function controlByteOffsets(buffer) {
  const out = [];
  for (let i = 0; i < buffer.length; i += 1) {
    if (isForbiddenByte(buffer[i])) out.push(i);
  }
  return out;
}

function shouldScan(path) {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1).toLowerCase() : "";
  return !BINARY_EXTENSIONS.has(ext);
}

function main() {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: REPO, maxBuffer: 64 << 20 })
    .toString("utf8")
    .split("\0")
    .filter((path) => path.length > 0 && shouldScan(path));

  if (tracked.length === 0) {
    console.error("lint-source-bytes: no tracked files to scan; refusing to report green.");
    return 1;
  }

  const offenders = [];
  for (const path of tracked) {
    let buffer;
    try {
      buffer = readFileSync(resolve(REPO, path));
    } catch {
      continue; // deleted between ls-files and read
    }
    const offsets = controlByteOffsets(buffer);
    if (offsets.length === 0) continue;
    const line = buffer.subarray(0, offsets[0]).toString("utf8").split("\n").length;
    offenders.push({ path, count: offsets.length, offset: offsets[0], line });
  }

  if (offenders.length > 0) {
    console.error(
      `lint-source-bytes: ${offenders.length} tracked text file(s) carry a raw control byte.\n` +
        "grep treats such a file as BINARY and reports zero matches with exit 1 — a suppressed\n" +
        "search result that reads exactly like an honest empty one. Write the escape (\\x00)\n" +
        "instead of the byte; the runtime value is identical.",
    );
    for (const o of offenders) {
      console.error(
        `  ${o.path}: ${o.count} byte(s), first at offset ${o.offset} (line ${o.line})`,
      );
    }
    return 1;
  }

  console.log(`lint-source-bytes: ${tracked.length} tracked text file(s), no raw control bytes.`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main();
}
