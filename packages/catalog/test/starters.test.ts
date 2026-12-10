import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex } from "@karst/crypto";
import * as ts from "@typescript/typescript6";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  startersDirectory,
  DEFAULT_STARTER,
  PROJECT_OPENING_SCHEMA,
  readStarter,
  starterContentHash,
  starterNames,
  starterOpeningText,
  starterPlaceholders,
  withStarterConfiguration,
  withStarterDependencies,
  withStarterManifest,
} from "../src/starters.js";

const STARTERS = fileURLToPath(new URL("../starters/", import.meta.url));
/** Test-only starters: offered nowhere, unlike every directory under `STARTERS`. */
const FIXTURES = fileURLToPath(new URL("./fixtures/starters/", import.meta.url));
const PNG = new Uint8Array(readFileSync(`${FIXTURES}asset-starter/public/logo.png`));

/** The packages a created project declares (`starterDependencies`), which starter source may import. */
const PROJECT_PACKAGES = new Set([
  "karst/catalog",
  "karst/chat",
  "solid-js",
  "@solidjs/web",
  "@solidjs/router",
  "@solidjs/meta",
  "@lucide/solid",
  // A file-pages starter's router: `@solidjs/router`'s adapter and the route manifest, which the
  // file-routes plugin serves.
  "@solidjs/router/fs",
  "virtual:file-routes",
]);

describe("starters", () => {
  it("reads every checkout starter in bytewise path order", () => {
    expect(starterNames(STARTERS)).toContain(DEFAULT_STARTER);
    expect(starterNames(STARTERS)).toContain("empty");
    expect(starterNames(STARTERS)).toContain("ui-demo");
    expect(starterNames(STARTERS)).toContain("melty-karts");
    for (const name of starterNames(STARTERS)) {
      const starter = readStarter(name, STARTERS);
      expect(starter.name).toBe(name);
      // karstbox's picker offers every checkout starter by its title and description.
      expect(starter.title).toEqual(expect.any(String));
      expect(starter.description).toEqual(expect.any(String));
      expect(starter.files.some((file) => file.path === "src/app.tsx")).toBe(true);
      const paths = starter.files.map((file) => file.path);
      expect(paths).toEqual(
        [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))),
      );
    }
  });

  // The page shell declares the default favicon in the theme's colors; a starter declares none.
  it("gives no starter its own icon", () => {
    for (const name of starterNames(STARTERS)) {
      const starter = readStarter(name, STARTERS);
      expect(starter.assets.some((asset) => asset.path.startsWith("public/favicon"))).toBe(false);
      expect(starter.files.find((file) => file.path === "src/app.tsx")?.content).not.toContain(
        'rel="icon"',
      );
    }
  });

  it("makes empty a file-pages project whose home page is src/routes/index.tsx", () => {
    const starter = readStarter("empty", STARTERS);
    expect(starter.routing).toEqual({ directory: "src/routes", pages: "files" });
    const paths = starter.files.map((file) => file.path);
    expect(paths).toContain("src/router.ts");
    expect(paths).toContain("src/routes/index.tsx");
    expect(readStarter("ui-demo", STARTERS).routing).toBeNull();
  });

  it("names the app in src/app-config.ts: empty leaves it unset, ui-demo and melty-karts carry theirs", () => {
    const config = (name: string) =>
      readStarter(name, STARTERS).files.find((file) => file.path === "src/app-config.ts")?.content;
    expect(config("empty")).toMatch(/^export const app: AppConfig = \{\};$/mu);
    expect(config("ui-demo")).toMatch(/^export const app: AppConfig = \{ name: "UI Demo" \}$/mu);
    expect(config("melty-karts")).toMatch(
      /^export const app: AppConfig = \{ name: "Melty Karts" \};$/mu,
    );
    for (const name of starterNames(STARTERS)) {
      expect(config(name)).toMatch(/^import type \{ AppConfig \} from "karst\/catalog";?$/mu);
    }
  });

  it("names the empty starter's empty home page as its one placeholder; ui-demo has none", () => {
    expect(startersDirectory()).toBe(STARTERS);
    const home = readStarter("empty", STARTERS).files.find(
      (file) => file.path === "src/routes/index.tsx",
    )!;
    expect(home.content).toContain('<main class="min-h-screen" />');
    expect([...starterPlaceholders("empty", STARTERS)]).toEqual([[home.path, home.content]]);
    expect(starterPlaceholders("ui-demo", STARTERS).size).toBe(0);
  });

  // The catalog typecheck resolves more packages than a created project installs, so it alone
  // would accept an import the project cannot resolve.
  it("imports only starter files and the packages a created project declares", () => {
    for (const name of starterNames(STARTERS)) {
      const { files } = readStarter(name, STARTERS);
      const paths = new Set(files.map((file) => file.path));
      for (const file of files) {
        if (file.path.endsWith(".css")) continue;
        const parsed = ts.createSourceFile(
          file.path,
          file.content,
          ts.ScriptTarget.Latest,
          false,
          ts.ScriptKind.TSX,
        );
        for (const statement of parsed.statements) {
          if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
          const specifier = statement.moduleSpecifier;
          if (specifier === undefined || !ts.isStringLiteral(specifier)) continue;
          const imported = specifier.text;
          if (PROJECT_PACKAGES.has(imported)) continue;
          // A package the starter declares (`starter.json`), or one of its subpaths.
          const declared = Object.keys(readStarter(name, STARTERS).dependencies);
          if (declared.some((pkg) => imported === pkg || imported.startsWith(`${pkg}/`))) continue;
          expect(imported.startsWith("."), `${name}/${file.path} imports ${imported}`).toBe(true);
          const target = posix.join(posix.dirname(file.path), imported);
          expect(
            paths.has(target) || [".ts", ".tsx"].some((extension) => paths.has(target + extension)),
            `${name}/${file.path} imports ${imported}, which is not a starter file`,
          ).toBe(true);
        }
      }
    }
  });

  it("reads a starter's manifest and its public/ assets, and hashes and opens them", () => {
    const starter = readStarter("asset-starter", FIXTURES);
    expect(starter.dependencies).toEqual({ "p-limit": "7.3.2" });
    expect(starter.configuration).toEqual({ execution: { defaultExecutor: "esm" } });
    expect(starter.assets).toEqual([{ path: "public/logo.png", bytes: PNG }]);
    expect(starter.routing).toBeNull();
    // The hash covers the manifest and the asset bytes.
    const hash = starterContentHash(starter);
    for (const changed of [
      { ...starter, dependencies: {}, configuration: {}, assets: [] },
      { ...starter, dependencies: { "p-limit": "7.3.3" } },
      { ...starter, configuration: { execution: { defaultExecutor: "interpreter" } } },
      { ...starter, assets: [{ path: "public/logo.png", bytes: PNG.subarray(1) }] },
      { ...starter, assets: [{ path: "public/icon.png", bytes: PNG }] },
    ])
      expect(starterContentHash(changed)).not.toBe(hash);
    // The opening carries all of it, the assets base64-encoded.
    expect(JSON.parse(starterOpeningText(starter))).toEqual({
      schema: PROJECT_OPENING_SCHEMA,
      starter: "asset-starter",
      contentHash: hash,
      routing: null,
      dependencies: { "p-limit": "7.3.2" },
      configuration: { execution: { defaultExecutor: "esm" } },
      files: starter.files,
      assets: [{ path: "public/logo.png", bytes: Buffer.from(PNG).toString("base64") }],
    });
  });

  it("declares Melty Karts's six packages on ESM and ships only the assets its game fetches, and the icon", () => {
    const starter = readStarter("melty-karts", STARTERS);
    expect(starter.routing).toBeNull();
    expect(starter.dependencies).toEqual({
      "@oasys/oecs": "0.5.3",
      "@types/three": "0.183.1",
      howler: "2.2.4",
      "solid-three": "https://pkg.pr.new/solid-three@dcd9e3d",
      three: "0.183.2",
      "three-mesh-bvh": "0.9.10",
    });
    expect(starter.configuration).toEqual({ execution: { defaultExecutor: "esm" } });
    // The picker warns before the heavy first open.
    expect(starter.description).toMatch(/[Ff]irst open is slow/u);
    expect(starter.assets.map((asset) => asset.path)).toEqual([
      "public/crash2.mp3",
      "public/engine.mp3",
      "public/models/kart.obj",
      "public/sounds/powerup_item_box.ogg",
      "public/sounds/slot_reel_spin.ogg",
      "public/sounds/slot_spin_loop.ogg",
    ]);
  });

  it("hashes a starter without packages, configuration or public/ by its routing and files alone", () => {
    // Its title and description are no content: they change no hash and no opening.
    const starter = { ...readStarter("empty", STARTERS), assets: [] };
    expect(starter).toMatchObject({ dependencies: {}, configuration: {} });
    // The content hash before starters had manifests: the opening's version is its only change.
    expect(starterContentHash(starter)).toBe(
      `sha256:${sha256Hex(
        JSON.stringify({
          routing: starter.routing,
          files: starter.files.map((file) => [file.path, file.content]),
        }),
      )}`,
    );
    const opening = JSON.parse(starterOpeningText(starter));
    expect(opening.schema).toBe("karst.opening.v4");
    expect(opening).not.toHaveProperty("title");
  });

  it("merges a starter's configuration and packages over a project's", () => {
    const starter = readStarter("asset-starter", FIXTURES);
    const image = `${JSON.stringify({ execution: { previews: false }, routing: { directory: "src/routes", pages: "files" }, data: {} })}\n`;
    expect(JSON.parse(withStarterConfiguration(image, starter))).toEqual({
      execution: { previews: false, defaultExecutor: "esm" },
      data: {},
    });
    expect(JSON.parse(withStarterConfiguration(image, readStarter("empty", STARTERS)))).toEqual({
      execution: { previews: false },
      data: {},
      routing: { directory: "src/routes", pages: "files" },
    });
    expect(
      withStarterDependencies(
        { dependencies: { karst: "1.0.0" }, devDependencies: { vite: "8.1.7" } },
        starter,
      ),
    ).toEqual({ karst: "1.0.0", "p-limit": "7.3.2" });
    // Any group: a dev tool the project declares is not the starter's to declare again.
    for (const group of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ])
      expect(() => withStarterDependencies({ [group]: { "p-limit": "1.0.0" } }, starter)).toThrow(
        "starter asset-starter redeclares p-limit",
      );
    // The bundle's merge reads a whole `package.json`: a name only outside the dependency groups
    // (the release's `ws` override, npm's `allowScripts`) is the starter's to declare.
    const withWs = { ...starter, dependencies: { ws: "8.22.0" } };
    const imageManifest = {
      name: "starter",
      dependencies: { karst: "1.0.0" },
      overrides: { ws: "8.22.0" },
      allowScripts: { ws: true, esbuild: true },
    };
    expect(JSON.parse(withStarterManifest(JSON.stringify(imageManifest), withWs))).toEqual({
      ...imageManifest,
      dependencies: { karst: "1.0.0", ws: "8.22.0" },
    });
  });

  it("refuses an invalid starter.json and a public/ entry that is not a regular file", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-starters-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const starter = async (name: string, manifest?: unknown) => {
      await mkdir(join(root, name, "src"), { recursive: true });
      await writeFile(join(root, name, "src/app.tsx"), "export default () => null;\n");
      if (manifest !== undefined)
        await writeFile(join(root, name, "starter.json"), JSON.stringify(manifest));
    };
    const refusals: [unknown, string][] = [
      [[], "starter.json is not a JSON object"],
      [
        { scripts: {} },
        "has keys other than title, description, dependencies, configuration: scripts",
      ],
      [{ title: "" }, "has a title that is not non-empty text"],
      [{ description: 1 }, "has a description that is not non-empty text"],
      [{ dependencies: { "p-limit": "^7.3.2" } }, "declares p-limit as neither"],
      [{ dependencies: { "p-limit": "http://example.com/p.tgz" } }, "declares p-limit as neither"],
      [{ dependencies: { "P Limit": "1.0.0" } }, 'declares "P Limit", no package name'],
      [{ configuration: { routing: {} } }, "configures more than execution: routing"],
      [{ configuration: { execution: "esm" } }, "configures an execution that is not an object"],
    ];
    for (const [index, [manifest, message]] of refusals.entries()) {
      await starter(`bad-${index}`, manifest);
      expect(() => readStarter(`bad-${index}`, root)).toThrow(message);
    }
    await starter("tarball", {
      dependencies: { "solid-three": "https://pkg.pr.new/solid-three@dcd9e3d" },
    });
    expect(readStarter("tarball", root).dependencies).toEqual({
      "solid-three": "https://pkg.pr.new/solid-three@dcd9e3d",
    });
    await starter("linked-asset");
    await mkdir(join(root, "linked-asset/public"));
    await symlink(join(root, "linked-asset/src/app.tsx"), join(root, "linked-asset/public/a.png"));
    expect(() => readStarter("linked-asset", root)).toThrow("public/a.png is not a regular file");
  });

  it("refuses an unknown name, a non-source file, a declaration file, a link and a starter without src/app.tsx", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-starters-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const starter = async (name: string, files: Record<string, string>) => {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(join(root, name, "src", posix.dirname(path)), { recursive: true });
        await writeFile(join(root, name, "src", path), content);
      }
    };
    await starter("good", {
      "app.tsx": "export default () => null;\n",
      "pages/a.ts": "export {};\n",
    });
    await starter("notes", { "app.tsx": "", "README.md": "" });
    await starter("no-app", { "Main.tsx": "" });
    await starter("typed", { "app.tsx": "", "types.d.ts": "" });
    await starter("linked", { "app.tsx": "" });
    await symlink(join(root, "good/src/app.tsx"), join(root, "linked/src/Other.tsx"));

    expect(readStarter("good", root).files.map((file) => file.path)).toEqual([
      "src/app.tsx",
      "src/pages/a.ts",
    ]);
    expect(() => readStarter("missing", root)).toThrow('unknown starter "missing"');
    expect(() => readStarter("../good", root)).toThrow('unknown starter "../good"');
    expect(() => readStarter("notes", root)).toThrow("README.md is not a source file");
    expect(() => readStarter("linked", root)).toThrow("Other.tsx is not a source file");
    expect(() => readStarter("typed", root)).toThrow("types.d.ts is not a source file");
    expect(() => readStarter("no-app", root)).toThrow("starter no-app has no src/app.tsx");

    await writeFile(join(root, "good/src/bad.ts"), new Uint8Array([0xff, 0xfe]));
    expect(() => readStarter("good", root)).toThrow();
    await mkdir(join(root, "Bad_Name"));
    expect(() => starterNames(root)).toThrow("invalid starter directory name(s): Bad_Name");
  });
});
