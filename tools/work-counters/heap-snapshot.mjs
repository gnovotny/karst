/**
 * Reads a V8 `.heapsnapshot` without holding it as one string, so a snapshot larger than V8's
 * maximum string length (about 512 MiB) loads. Returns the parsed object's shape: `snapshot`
 * (with `meta`), `nodes` and `edges` as `Uint32Array`s, and `strings`.
 *
 *   import { readHeapSnapshot } from "./heap-snapshot.mjs";
 */
import { readFileSync } from "node:fs";

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

function find(bytes, text, from) {
  const at = bytes.indexOf(text, from, "latin1");
  if (at === -1) throw new Error(`heap snapshot lacks ${text}`);
  return at + text.length;
}

/** Unsigned integers from `start` up to the closing `]`, into `out`; returns the index after `]`. */
function readNumbers(bytes, start, out) {
  let count = 0;
  let value = 0;
  let inNumber = false;
  for (let at = start; ; at += 1) {
    const byte = bytes[at];
    if (byte >= 0x30 && byte <= 0x39) {
      value = value * 10 + (byte - 0x30);
      inNumber = true;
    } else {
      if (inNumber) {
        out[count++] = value;
        value = 0;
        inNumber = false;
      }
      if (byte === 0x5d) {
        if (count !== out.length) throw new Error(`expected ${out.length} numbers, read ${count}`);
        return at + 1;
      }
    }
  }
}

export function readHeapSnapshot(file) {
  const bytes = readFileSync(file);
  const nodesAt = find(bytes, '"nodes":[', 0);
  const header = bytes.toString("utf8", 0, nodesAt - '"nodes":['.length).replace(/,\s*$/u, "");
  const snapshot = JSON.parse(`${header}}`).snapshot;
  const meta = snapshot.meta;
  const nodes = new Uint32Array(snapshot.node_count * meta.node_fields.length);
  const afterNodes = readNumbers(bytes, nodesAt, nodes);
  const edges = new Uint32Array(snapshot.edge_count * meta.edge_fields.length);
  readNumbers(bytes, find(bytes, '"edges":[', afterNodes), edges);
  const strings = [];
  let at = find(bytes, '"strings":[', afterNodes);
  for (;;) {
    while (bytes[at] !== QUOTE && bytes[at] !== 0x5d) at += 1;
    if (bytes[at] === 0x5d) break;
    let end = at + 1;
    while (bytes[end] !== QUOTE) end += bytes[end] === BACKSLASH ? 2 : 1;
    strings.push(JSON.parse(bytes.toString("utf8", at, end + 1)));
    at = end + 1;
  }
  return { snapshot, nodes, edges, strings };
}
