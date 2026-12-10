import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("applies pinned Node patches when the source cache is inside another Git repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-node-source-test-"));
  try {
    const packageRoot = join(root, "package");
    const repository = join(root, "repository");
    const archiveRoot = join(root, "archive");
    const cacheRoot = join(repository, ".karst", "sources");
    await Promise.all([
      mkdir(join(packageRoot, "node-patches"), { recursive: true }),
      mkdir(join(archiveRoot, "node-v0.0.0", "lib"), { recursive: true }),
      mkdir(cacheRoot, { recursive: true }),
    ]);
    execFileSync("git", ["init", "--quiet", repository]);
    await writeFile(
      join(archiveRoot, "node-v0.0.0", "lib", "example.js"),
      "module.exports = 'unpatched';\n",
    );
    await writeFile(join(archiveRoot, "node-v0.0.0", "LICENSE"), "fixture license\n");
    const archive = join(root, "source.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", archiveRoot, "node-v0.0.0"]);
    const bytes = await readFile(archive);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(cacheRoot, `node-${sha256}.tar.gz`), bytes);
    await writeFile(
      join(packageRoot, "node-pins.json"),
      JSON.stringify({
        nodeCore: {
          version: "v0.0.0",
          archiveSha256: sha256,
          archiveUrl: "https://invalid.test/must-not-fetch",
        },
      }),
    );
    await writeFile(
      join(packageRoot, "node-patches", "0001.patch"),
      [
        "diff --git a/lib/example.js b/lib/example.js",
        "--- a/lib/example.js",
        "+++ b/lib/example.js",
        "@@ -1 +1 @@",
        "-module.exports = 'unpatched';",
        "+module.exports = 'patched';",
        "",
      ].join("\n"),
    );
    const script = fileURLToPath(new URL("../scripts/prepare-node-source.mjs", import.meta.url));
    const prepare = () =>
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          [
            `import {prepareNodeSource} from ${JSON.stringify(script)};`,
            `console.log(await prepareNodeSource(${JSON.stringify({ packageRoot, cacheRoot })}));`,
          ].join("\n"),
        ],
        { encoding: "utf8" },
      ).trim();
    const prepared = prepare();
    expect(await readFile(join(prepared, "lib", "example.js"), "utf8")).toBe(
      "module.exports = 'patched';\n",
    );
    expect(prepare()).toBe(prepared);
    expect(await readFile(join(prepared, "LICENSE"), "utf8")).toBe("fixture license\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
