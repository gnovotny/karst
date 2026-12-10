/**
 * The reader of the release's `icons.bin` (`lucideIconsFile`). Release assembly bundles this file to
 * `frozen/lucide/read.mjs`, beside the data it resolves from its own URL, and it imports only Node
 * builtins. A Worker holds one instance: its loader hooks import it directly and the generated
 * server factory imports it as its `supplier` (`LUCIDE_SUPPLIER_EXPORT`), so both share one index.
 */
import { Buffer } from "node:buffer";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export interface LucideIconsIndex {
  readonly icons: Readonly<Record<string, readonly [offset: number, length: number]>>;
  readonly aliases: Readonly<Record<string, string>>;
  /** JSON text, parsed only for a barrel import. */
  readonly barrels: string;
  /** The first byte after the index line. */
  readonly start: number;
}

const FILE = new URL("icons.bin", import.meta.url);
const CHUNK_BYTES = 256 * 1024;

function readIndex(fd: number): LucideIconsIndex {
  const chunks: Buffer[] = [];
  let start = 0;
  for (let newline = -1; newline < 0;) {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    const read = readSync(fd, chunk, 0, chunk.length, start);
    if (read === 0) throw new Error("icons.bin has no index line");
    newline = chunk.subarray(0, read).indexOf(10);
    chunks.push(chunk.subarray(0, newline < 0 ? read : newline));
    start += newline < 0 ? read : newline + 1;
  }
  const index = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Omit<
    LucideIconsIndex,
    "start"
  >;
  let end = 0;
  for (const [offset, length] of Object.values(index.icons)) {
    if (offset !== end) throw new Error("icons.bin's ranges are not contiguous");
    end += length;
  }
  if (start + end !== fstatSync(fd).size) throw new Error("icons.bin's ranges do not end the file");
  return { ...index, start };
}

let index: LucideIconsIndex | undefined;

/** The validated index, read once per Worker. Throws on an unreadable or truncated file. */
export function lucideIconsIndex(): LucideIconsIndex {
  if (index !== undefined) return index;
  const fd = openSync(FILE, "r");
  try {
    return (index = readIndex(fd));
  } finally {
    closeSync(fd);
  }
}

/** A data-file name's JSON literal text, read per call: the factory keeps what it parses. */
export function iconLiteral(name: string): string {
  const { icons, start } = lucideIconsIndex();
  const [offset, length] = icons[name]!;
  const bytes = Buffer.allocUnsafe(length);
  const fd = openSync(FILE, "r");
  try {
    readSync(fd, bytes, 0, length, start + offset);
  } finally {
    closeSync(fd);
  }
  return bytes.toString("utf8");
}
