import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";

import census from "../release-input-census.json" with { type: "json" };
import {
  assertProjectExportSelfReferences,
  assertProjectExportServerVariant,
  assertRuntimeExportRoster,
  createDistManifest,
  projectExportBuildOptions,
  projectExportServerBuildOptions,
} from "../scripts/assemble-release.mjs";

const SOURCE = join(import.meta.dirname, "../src/exports/helm/panel.ts");
const ROOT_SOURCE = join(import.meta.dirname, "../src/exports/helm.ts");
const CHAT_SOURCE = join(import.meta.dirname, "../src/exports/chat/index.ts");
const isChatSource = (path: string) => path.includes("packages/chat/src/");

describe("karst/helm release export", () => {
  test("the generated root holds no panel code and reaches the panel by one literal import()", async () => {
    const row = census.projectExports.find((candidate) => candidate.specifier === "karst/helm");
    if (row === undefined) throw new Error("karst/helm census row is absent");
    const result = await build({
      ...projectExportBuildOptions(census, row, ROOT_SOURCE, "/virtual/dist/helm/index.js"),
      write: false,
    });
    const metafile = result.metafile;
    const text = result.outputFiles?.[0]?.text;
    if (text === undefined || metafile === undefined)
      throw new Error("helm build omitted output or metafile");
    const inputs = Object.keys(metafile.inputs).filter((path) => !path.includes("node_modules"));
    expect(inputs.some((path) => path.endsWith("panel/helm-root.tsx"))).toBe(true);
    expect(inputs.filter((path) => /packages\/(?:catalog|chat)\/|helm-panel/u.test(path))).toEqual(
      [],
    );
    expect(text).toContain('import("karst/helm/panel")');
    expect(assertProjectExportSelfReferences(census, row, metafile)).toEqual(["karst/helm/panel"]);
    assertRuntimeExportRoster(
      row.specifier,
      row.runtimeExports,
      Object.values(metafile.outputs).flatMap((output) => output.exports),
    );
  }, 60_000);

  test("imports the catalog through the external karst/catalog subpath", async () => {
    const row = census.projectExports.find(
      (candidate) => candidate.specifier === "karst/helm/panel",
    );
    if (row === undefined) throw new Error("karst/helm/panel census row is absent");
    const result = await build({
      ...projectExportBuildOptions(census, row, SOURCE, "/virtual/dist/helm/panel.js"),
      write: false,
    });
    const output = result.outputFiles?.[0];
    const metafile = result.metafile;
    if (output === undefined || metafile === undefined)
      throw new Error("helm build omitted output or metafile");
    const text = output.text;
    expect(text).toMatch(/from "karst\/catalog"/u);
    expect(text).toMatch(/from "karst\/chat"/u);
    expect(assertProjectExportSelfReferences(census, row, metafile).sort()).toEqual([
      "karst/catalog",
      "karst/chat",
    ]);
    // The only catalog source bundled has no runtime identity: the generated component tables (the
    // move planner's) and theme list, the stateless app mode module (Appearance settings), Helm's
    // look (pure functions the launcher shares) and `@karst/catalog/internal` (the GitHub link).
    expect(
      Object.keys(metafile.inputs)
        .filter((path) => path.includes("packages/catalog/"))
        .sort(),
    ).toEqual([
      "packages/catalog/src/color-mode.ts",
      "packages/catalog/src/component-classes.gen.ts",
      "packages/catalog/src/helm-look/helm-look.js",
      "packages/catalog/src/icons.gen.tsx",
      "packages/catalog/src/icons.tsx",
      "packages/catalog/src/internal/constants.ts",
      "packages/catalog/src/internal/internal.tsx",
      "packages/catalog/src/themes.gen.ts",
    ]);
    expect(
      Object.keys(metafile.inputs).some((path) => path.includes("packages/helm/src/panel/")),
    ).toBe(true);
    expect(
      Object.keys(metafile.inputs).some((path) => /(?:^|\/)(?:shiki|@shikijs)\//u.test(path)),
    ).toBe(false);
    // Every chat module the panel reaches is read through `karst/chat`'s
    // `chatInternals`, so the page holds the one copy `karst/chat` bundles.
    const chatInputs = Object.entries(metafile.inputs).filter(([path]) => isChatSource(path));
    expect(chatInputs.length).toBeGreaterThan(5);
    for (const [path, input] of chatInputs) {
      expect(input.imports, path).toEqual([
        { path: "karst/chat", kind: "import-statement", external: true },
      ]);
    }
    expect(text).not.toMatch(/karst\.helm\.page-channel|karst\.chat\.composer-store/u);
    assertRuntimeExportRoster(
      row.specifier,
      row.runtimeExports,
      Object.values(metafile.outputs).flatMap((output) => output.exports),
    );
  }, 60_000);

  test("the node-condition server variant builds without the panel, the catalog or JSX", async () => {
    const row = census.projectExports.find((candidate) => candidate.specifier === "karst/helm");
    if (row?.server === undefined) throw new Error("karst/helm server variant is absent");
    const result = await build({
      ...projectExportServerBuildOptions(census, row, "/virtual/dist/helm/server.js"),
      write: false,
    });
    const metafile = result.metafile;
    if (metafile === undefined) throw new Error("server variant build omitted its metafile");
    assertProjectExportServerVariant(row, metafile);
    const inputs = Object.keys(metafile.inputs);
    expect(inputs.some((path) => path.endsWith("panel/helm-root.server.ts"))).toBe(true);
    expect(
      inputs.some((path) =>
        /helm-panel|binding\.ts|conversations\.tsx|packages\/catalog\//u.test(path),
      ),
    ).toBe(false);
    expect(
      new Set(
        Object.values(metafile.outputs).flatMap((output) => output.imports.map((row) => row.path)),
      ),
    ).toEqual(new Set(["solid-js"]));
    const manifest = createDistManifest(census, "0".repeat(40), ["package.json"]);
    expect(Object.entries(manifest.exports["./helm"]!)).toEqual([
      ["types", "./dist/helm/index.d.ts"],
      ["node", "./dist/helm/server.js"],
      ["import", "./dist/helm/index.js"],
    ]);
  }, 60_000);

  test("refuses a server variant that reaches JSX modules or another karst subpath", () => {
    const row = { specifier: "karst/helm", runtimeExports: ["createHelmRoot"] };
    const outputs = (imports: { path: string; external: boolean }[]) => ({
      "dist/helm/server.js": { imports, exports: ["createHelmRoot"] },
    });
    expect(() =>
      assertProjectExportServerVariant(row, {
        inputs: { "packages/helm/src/panel/helm-panel.tsx": {} },
        outputs: outputs([]),
      }),
    ).toThrow(/bundles JSX modules/u);
    expect(() =>
      assertProjectExportServerVariant(row, {
        inputs: {},
        outputs: outputs([{ path: "karst/catalog", external: true }]),
      }),
    ).toThrow(/server variant imports karst\/catalog/u);
  });

  test("refuses an export other than karst/chat that bundles chat source", () => {
    const row = { specifier: "karst/helm" };
    expect(() =>
      assertProjectExportSelfReferences(census, row, {
        inputs: {
          "packages/chat/src/binding.ts": {
            imports: [{ path: "./protocol", kind: "import-statement" }],
          },
        },
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toThrow(
      /bundled chat source instead of importing karst\/chat: packages\/chat\/src\/binding\.ts/u,
    );
  });

  test("refuses a non-catalog export that bundles catalog source", () => {
    const row = { specifier: "karst/helm" };
    expect(() =>
      assertProjectExportSelfReferences(census, row, {
        inputs: { "packages/catalog/src/index.ts": {} },
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toThrow(
      /bundled catalog source instead of importing karst\/catalog: packages\/catalog\/src\/index\.ts/u,
    );
    // The icons Helm and chat draw are plain SVG components: any export may bundle them. The
    // animated mark keeps a per-page id counter, so a copy is refused.
    expect(
      assertProjectExportSelfReferences(census, row, {
        inputs: {
          "packages/catalog/src/icons.tsx": {},
          "packages/catalog/src/icons.gen.tsx": {},
        },
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toEqual([]);
    expect(() =>
      assertProjectExportSelfReferences(census, row, {
        inputs: { "packages/catalog/src/karst-mark/karst-mark.js": {} },
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toThrow(/karst-mark\/karst-mark\.js/u);
    // The generated component tables are data, which Helm's move planner bundles; the theme list
    // and the app mode module, which keeps no state of its own, are Helm panel's Appearance's alone.
    const appearance = {
      "packages/catalog/src/themes.gen.ts": {},
      "packages/catalog/src/color-mode.ts": {},
    };
    expect(
      assertProjectExportSelfReferences(census, row, {
        inputs: { "packages/catalog/src/component-classes.gen.ts": {} },
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toEqual([]);
    expect(
      assertProjectExportSelfReferences(
        census,
        { specifier: "karst/helm/panel" },
        { inputs: appearance, outputs: { "dist/helm/panel.js": { imports: [], exports: [] } } },
      ),
    ).toEqual([]);
    expect(() =>
      assertProjectExportSelfReferences(census, row, {
        inputs: appearance,
        outputs: { "dist/helm/index.js": { imports: [], exports: [] } },
      }),
    ).toThrow(/bundled catalog source/u);
  });

  test("refuses a self-reference to a subpath the release does not build", () => {
    const row = { specifier: "karst/helm" };
    expect(() =>
      assertProjectExportSelfReferences(census, row, {
        inputs: {},
        outputs: {
          "dist/helm/index.js": {
            imports: [{ path: "karst/panel-internals", kind: "import-statement", external: true }],
            exports: [],
          },
        },
      }),
    ).toThrow(/unbuilt karst subpath/u);
  });
});

describe("karst/programs release export", () => {
  test("exports the census roster and imports only solid-js", async () => {
    const row = census.projectExports.find((candidate) => candidate.specifier === "karst/programs");
    if (row === undefined) throw new Error("karst/programs census row is absent");
    const result = await build({
      ...projectExportBuildOptions(
        census,
        row,
        join(import.meta.dirname, "../src/exports/programs/index.ts"),
        "/virtual/dist/programs/index.js",
      ),
      write: false,
    });
    const metafile = result.metafile;
    if (metafile === undefined) throw new Error("programs build omitted its metafile");
    assertRuntimeExportRoster(
      row.specifier,
      row.runtimeExports,
      Object.values(metafile.outputs).flatMap((output) => output.exports),
    );
    expect(row.runtimeExports).toEqual(["Program"]);
    expect(
      new Set(
        Object.values(metafile.outputs).flatMap((output) =>
          output.imports.map((entry) => entry.path),
        ),
      ),
    ).toEqual(new Set(["solid-js"]));
  }, 60_000);
});

describe("karst/chat release export", () => {
  const row = census.projectExports.find((candidate) => candidate.specifier === "karst/chat");
  if (row?.server === undefined)
    throw new Error("karst/chat census row or its server variant is absent");
  const PUBLIC = [
    "conversations",
    "Chat",
    "CompactChat",
    "ChatRoot",
    "ChatTranscript",
    "ChatComposer",
    "ChatQueue",
    "ChatStop",
    "ChatRoutePicker",
    "ChatModelPicker",
    "ChatPicks",
    "ChatPageContext",
  ];

  test("the browser module bundles the one copy of chat, its public names and chatInternals", async () => {
    expect(row.runtimeExports).toEqual([...PUBLIC, "chatInternals"]);
    expect(row.typeExports).toEqual([
      "Conversation",
      "ConversationSummary",
      "ConversationState",
      "OpenConversationOptions",
      "ChatProps",
      "ChatRootProps",
      "ChatTranscriptProps",
      "ChatComposerProps",
      "ChatQueueProps",
    ]);
    const result = await build({
      ...projectExportBuildOptions(census, row, CHAT_SOURCE, "/virtual/dist/chat/index.js"),
      write: false,
    });
    const metafile = result.metafile;
    if (metafile === undefined) throw new Error("chat build omitted its metafile");
    assertRuntimeExportRoster(
      row.specifier,
      row.runtimeExports,
      Object.values(metafile.outputs).flatMap((output) => output.exports),
    );
    expect(assertProjectExportSelfReferences(census, row, metafile)).toEqual(["karst/catalog"]);
    expect(
      new Set(
        Object.values(metafile.outputs).flatMap((output) =>
          output.imports.map((entry) => entry.path),
        ),
      ),
    ).toEqual(new Set(["solid-js", "@solidjs/web", "karst/catalog"]));
    const inputs = Object.keys(metafile.inputs);
    for (const module of [
      "binding.ts",
      "chat.tsx",
      "conversations.tsx",
      "model-picker.tsx",
      "questions.tsx",
      "route-picker.tsx",
      "run-status.ts",
      "settings-channel.ts",
      "transcript-gate.ts",
    ]) {
      expect(
        inputs.some((path) => path.endsWith(`packages/chat/src/${module}`)),
        module,
      ).toBe(true);
    }
    expect(inputs.some((path) => /packages\/helm\/|(?:^|\/)(?:shiki|@shikijs)\//u.test(path))).toBe(
      false,
    );
  }, 60_000);

  test("the node-condition server variant renders without JSX, chat source or another karst subpath", async () => {
    expect(row.server.runtimeExports).toEqual(PUBLIC);
    const result = await build({
      ...projectExportServerBuildOptions(census, row, "/virtual/dist/chat/server.js"),
      write: false,
    });
    const metafile = result.metafile;
    if (metafile === undefined) throw new Error("chat server variant build omitted its metafile");
    assertProjectExportServerVariant(row, metafile);
    expect(Object.keys(metafile.inputs).some(isChatSource)).toBe(false);
    expect(
      new Set(
        Object.values(metafile.outputs).flatMap((output) =>
          output.imports.map((entry) => entry.path),
        ),
      ),
    ).toEqual(new Set(["solid-js"]));
    const manifest = createDistManifest(census, "0".repeat(40), ["package.json"]);
    expect(Object.entries(manifest.exports["./chat"]!)).toEqual([
      ["types", "./dist/chat/index.d.ts"],
      ["node", "./dist/chat/server.js"],
      ["import", "./dist/chat/index.js"],
    ]);
    expect(manifest.exports["./conversations"]).toBeUndefined();
  }, 60_000);
});
