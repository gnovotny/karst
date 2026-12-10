import { build } from "esbuild";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { LUCIDE_SUPPLIER_EXPORT } from "../../client-compiler/src/compile/lucide-generator.js";
import census from "../release-input-census.json" with { type: "json" };
import {
  assertProjectExportServerVariant,
  buildLucideAssets,
  createDistManifest,
  LUCIDE_ASSETS_DIR,
  projectExportServerBuildOptions,
} from "../scripts/assemble-release.mjs";

test.each(["node", "browser"] as const)(
  "karst/catalog has a genuine %s SSR build with one external Solid runtime",
  async (variant) => {
    const row = census.projectExports.find(({ specifier }) => specifier === "karst/catalog");
    if (row?.server === undefined) throw new Error("catalog server variant is absent");
    const result = await build({
      ...projectExportServerBuildOptions(census, row, "/virtual/dist/catalog/server.js", variant),
      write: false,
    });
    if (result.metafile === undefined || result.outputFiles?.[0] === undefined)
      throw new Error("missing build output");
    assertProjectExportServerVariant(row, result.metafile);
    const imports = Object.values(result.metafile.outputs).flatMap(({ imports }) =>
      imports.map(({ path }) => path),
    );
    // The Node crypto binding uses the builtin; the browser release must use its browser binding.
    // Lucide stays external: the server loader generates its modules from the release's assets.
    // `@solidjs/meta` is a release direct package a project imports too; it stays external.
    expect(
      imports.filter(
        (path) =>
          !/^(?:solid-js(?:\/|$)|@solidjs\/(?:web|router|meta)(?:\/|$))/u.test(path) &&
          !path.startsWith("@lucide/solid/icons/") &&
          !(variant === "node" && path === "node:crypto"),
      ),
    ).toEqual([]);
    expect(imports.filter((path) => path.startsWith("@lucide/solid/"))).toEqual(
      expect.arrayContaining(["@lucide/solid/icons/copy"]),
    );
    expect(result.outputFiles[0].text).toMatch(/\bssr\(/u);
    expect(result.outputFiles[0].text).not.toMatch(/\b(?:createTemplate|template)\(/u);
    expect(
      Object.keys(result.metafile.inputs).some((path) =>
        path.endsWith("@kobalte/core/dist/select/index.jsx"),
      ),
    ).toBe(true);
    const manifest = createDistManifest(census, "0".repeat(40), ["package.json"]);
    expect(manifest.exports["./catalog"]).toEqual({
      types: "./dist/catalog/index.d.ts",
      node: "./dist/catalog/server.js",
      import: "./dist/catalog/index.js",
    });
  },
  60_000,
);

test("the catalog server build keeps Lucide external for the server loader", async () => {
  const row = census.projectExports.find(({ specifier }) => specifier === "karst/catalog");
  if (row?.server === undefined) throw new Error("catalog server variant is absent");
  // Stage 5's catalog references Lucide; resolved from the catalog, it would otherwise be bundled.
  const lucideRow = {
    ...row,
    emittedPackageReferences: [...row.emittedPackageReferences, "@lucide/solid"],
  };
  const { entryPoints: _, ...options } = projectExportServerBuildOptions(
    census,
    lucideRow,
    "/virtual/dist/catalog/server.js",
  );
  const result = await build({
    ...options,
    stdin: {
      contents: 'export { default as Bell } from "@lucide/solid/icons/bell";\n',
      resolveDir: resolve(import.meta.dirname, "../../catalog"),
      loader: "js",
    },
    write: false,
  });
  expect(
    Object.values(result.metafile.outputs).flatMap(({ imports }) =>
      imports.map(({ path }) => path),
    ),
  ).toEqual(["@lucide/solid/icons/bell"]);
});

test("the Lucide assets are an SSR core, one literal per icon, an import-free generator and its reader", async () => {
  const staging = await mkdtemp(join(tmpdir(), "lucide-assets-"));
  try {
    await buildLucideAssets(staging);
    const root = join(staging, LUCIDE_ASSETS_DIR);
    expect((await readdir(root)).sort()).toEqual([
      "core.mjs",
      "generate.mjs",
      "icons.bin",
      "read.mjs",
    ]);

    // Compiled for SSR; Solid and Web are its only imports.
    const core = await readFile(join(root, "core.mjs"), "utf8");
    expect(
      [...new Set([...core.matchAll(/\bfrom\s+"([^"]+)"/gu)].map((match) => match[1]))].sort(),
    ).toEqual(["@solidjs/web", "solid-js"]);
    expect(core).toMatch(/\bssrElement\(/u);
    expect(core).not.toMatch(/\b(?:createTemplate|template)\(/u);
    const exported = /^export \{([^}]*)\}/mu.exec(core)?.[1];
    expect(
      exported
        ?.split(",")
        .map((name) => name.trim().split(" as ").at(-1))
        .sort(),
    ).toEqual(["Icon", "LucideContext", "LucideProvider"]);

    // The index line's ranges cover the rest of the file exactly, in order.
    const file = await readFile(join(root, "icons.bin"));
    const newline = file.indexOf(10);
    const index = JSON.parse(file.subarray(0, newline).toString()) as {
      icons: Record<string, [number, number]>;
      aliases: Record<string, string>;
      barrels: string;
    };
    const ranges = Object.values(index.icons);
    expect(ranges).toHaveLength(2091);
    let end = 0;
    for (const [offset, length] of ranges) {
      expect(offset).toBe(end);
      end += length;
    }
    expect(newline + 1 + end).toBe(file.length);
    const [offset, length] = index.icons.bell!;
    const literal = file.subarray(newline + 1 + offset, newline + 1 + offset + length);
    expect(JSON.parse(literal.toString())).toMatchObject({ name: "bell" });
    expect(Object.keys(index.aliases)).toHaveLength(311);
    expect(index.aliases["alert-triangle"]).toBe("triangle-exclamation-point");
    const barrels = JSON.parse(index.barrels) as Record<string, object>;
    expect(Object.keys(barrels).sort()).toEqual(["@lucide/solid", "@lucide/solid/icons/index"]);
    expect(barrels["@lucide/solid"]).toMatchObject({
      Bell: "bell",
      Icon: { core: "Icon" },
      icons: { namespace: "icons" },
    });

    // The Worker imports it before its hooks register, so it can resolve nothing of its own.
    const generator = await build({
      entryPoints: [join(root, "generate.mjs")],
      bundle: true,
      format: "esm",
      metafile: true,
      write: false,
    });
    expect(Object.values(generator.metafile.inputs).flatMap(({ imports }) => imports)).toEqual([]);

    // The reader imports only builtins and finds icons.bin beside itself, and it is the supplier.
    const reader = await build({
      entryPoints: [join(root, "read.mjs")],
      bundle: true,
      format: "esm",
      platform: "node",
      metafile: true,
      write: false,
    });
    expect(
      Object.values(reader.metafile.inputs).flatMap(({ imports }) =>
        imports.map(({ path }) => path),
      ),
    ).toEqual(["node:buffer", "node:fs"]);
    const { lucideIconsIndex, [LUCIDE_SUPPLIER_EXPORT]: supplier } = (await import(
      /* @vite-ignore */ pathToFileURL(join(root, "read.mjs")).href
    )) as Record<string, (name?: string) => any>;
    expect(lucideIconsIndex!().start).toBe(newline + 1);
    expect(supplier!("bell")).toBe(literal.toString());
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}, 120_000);
