import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { commentBrowserExecutableShebangs } from "../scripts/assemble-release.mjs";

it("comments generated browser entry hashbangs without changing lines or ordinary entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-shebang-"));
  try {
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist/entry.js"), "#!/custom/node\nexport const value = 1;\n");
    await writeFile(join(root, "dist/worker.js"), "export const value = 2;\n");
    const census = {
      productionEntries: [{ output: "dist/entry.js" }, { output: "dist/worker.js" }],
    };
    await commentBrowserExecutableShebangs(root, census);
    expect(await readFile(join(root, "dist/entry.js"), "utf8")).toBe(
      "///custom/node\nexport const value = 1;\n",
    );
    expect(await readFile(join(root, "dist/worker.js"), "utf8")).toBe("export const value = 2;\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
