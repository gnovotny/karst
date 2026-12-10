import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { ImageBootConfig } from "../../src/image.js";
import { parseBootConfig } from "../../web/runtime-image.js";

/** Select a prepared tree without rebuilding it from the current checkout's pins. */
export async function existingImage(tree: string): Promise<{ dir: string; boot: ImageBootConfig }> {
  const dir = resolve(tree);
  const bytes = await readFile(join(dir, "boot.json"));
  const header: unknown = JSON.parse(bytes.toString("utf8"));
  if (
    typeof header !== "object" ||
    header === null ||
    !("version" in header) ||
    typeof header.version !== "string"
  )
    throw new TypeError("selected image boot has no version");
  const boot = parseBootConfig(bytes, header.version);
  if (typeof boot.pins !== "object" || boot.pins === null) {
    throw new TypeError("selected image boot has no build pins");
  }
  for (const pack of boot.packs) {
    const file = await stat(join(dir, pack.path));
    if (!file.isFile() || file.size !== pack.size)
      throw new TypeError(`selected image pack is missing or resized: ${pack.path}`);
  }
  return { dir, boot };
}
