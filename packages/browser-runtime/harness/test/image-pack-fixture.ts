import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

import type { ImageBootConfig } from "../../src/image.js";
import { parseImagePack } from "../../web/runtime-image.js";

/** Inspect the shipped pack directory; boot metadata deliberately has no file catalog. */
export async function packedImageFiles(
  dir: string,
  boot: ImageBootConfig,
  late?: string,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const pack of boot.packs) {
    if (late !== undefined && pack.late !== late) continue;
    const raw = zstdDecompressSync(await readFile(join(dir, pack.path)));
    for (const [path, bytes] of parseImagePack(pack, raw)) files.set(path, bytes);
  }
  return files;
}
