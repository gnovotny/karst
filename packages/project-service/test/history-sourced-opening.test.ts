import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFileAcceptedProjectHistory } from "@karst/authoring/project-session";

import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { acquireProjectMutationLease, type ValidatedProjectRoot } from "../src/index.js";
import { createProjectSessionStateOpening } from "../src/session-composition.js";
import {
  recordedStarterPlaceholders,
  unopenedStarter,
  untouchedStarterReader,
} from "../src/project-starter.js";
import { projectOpeningContent, readProjectOpening } from "../src/source-mode.js";
import {
  readStarter,
  STARTER_RECORD_PATH,
  STARTER_RECORD_SCHEMA,
  starterContentHash,
  starterNames,
  starterOpeningText,
  withStarterConfiguration,
} from "@karst/catalog/starters";
import { parseKarstConfiguration } from "../src/definition.js";
import { CHECKOUT_STARTERS, STARTER_FIXTURES } from "./checkout-starters.js";
import {
  historySourcedHistoryRoot as historyRoot,
  historySourcedOpeningPath as openingPath,
  historySourcedProject as project,
  removeHistorySourcedRoots,
  writeHistorySourcedOpening as writeOpening,
} from "./history-sourced-fixtures.js";

/** The fixture starter's one asset, a PNG. */
const PNG = new Uint8Array(readFileSync(join(STARTER_FIXTURES, "asset-starter/public/logo.png")));

// Refusal and source-mode cases (default lane). The fresh openings that start the checker
// are in history-sourced-fresh-opening.test.ts (slow lane).

afterEach(async () => {
  vi.restoreAllMocks();
  await removeHistorySourcedRoots();
});

async function recordHistory(
  selected: ValidatedProjectRoot,
  nativeFilesystem: boolean,
): Promise<void> {
  await createFileAcceptedProjectHistory(historyRoot(selected), {
    sessionId: "source-mode-session",
    walEpoch: "source-mode-epoch",
    mode: "serving",
    nativeFilesystem,
  }).history.close();
}

/** Opens the session state; authority acquisition marks that the source-mode checks passed. */
async function open(selected: ValidatedProjectRoot): Promise<{
  readonly failure: unknown;
  readonly acquired: boolean;
}> {
  const lease = await acquireProjectMutationLease(selected);
  let acquired = false;
  const acquire = (): never => {
    acquired = true;
    throw new Error("authority acquisition reached");
  };
  try {
    const failure = await createProjectSessionStateOpening({
      admissionRuntime: "native",
      createFreshOpening: acquire,
      createRecoveryAuthoritiesOpening: acquire,
    })(selected, lease)
      .open()
      .catch((error: unknown) => error);
    return { failure, acquired };
  } finally {
    await lease.close();
  }
}

describe("history-sourced source mode", () => {
  it.each([
    ["configured folder, recorded history", true, false],
    ["configured history, recorded folder", false, true],
    ["absent key, recorded folder", undefined, true],
  ] as const)(
    "refuses %s with the recorded value as repair",
    async (_label, configured, recorded) => {
      const selected = await project(configured);
      await recordHistory(selected, recorded);
      const { failure, acquired } = await open(selected);
      expect(acquired).toBe(false);
      expect(isProjectDiagnosticError(failure)).toBe(true);
      expect(failure).toMatchObject({
        code: "KST_SOURCE_MODE_MISMATCH",
        fault: "user",
        repair: {
          id: "set-native-filesystem",
          params: { path: selected.configurationPath, nativeFilesystem: recorded },
        },
      });
    },
  );

  it.each([
    ["folder", true, true],
    ["history", false, false],
    ["history under an absent key", undefined, false],
  ] as const)("opens past the check when %s mode matches", async (_label, configured, recorded) => {
    const selected = await project(configured);
    await recordHistory(selected, recorded);
    if (configured !== true) await writeOpening(selected, "empty");
    const { failure, acquired } = await open(selected);
    expect(acquired).toBe(true);
    expect(isProjectDiagnosticError(failure)).toBe(false);
  });

  it.each(["src", "public"] as const)(
    "refuses a fresh history-sourced root holding %s/ before touching history",
    async (folder) => {
      const selected = await project(false);
      await mkdir(join(selected.root, folder));
      const { failure, acquired } = await open(selected);
      expect(acquired).toBe(false);
      expect(isProjectDiagnosticError(failure)).toBe(true);
      expect(failure).toMatchObject({
        code: "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT",
        fault: "user",
        repair: {
          id: "set-native-filesystem",
          params: { path: selected.configurationPath, nativeFilesystem: true },
        },
      });
      expect(existsSync(historyRoot(selected))).toBe(false);
    },
  );

  it.each(["src", "public"] as const)(
    "asks to remove %s/ once the history records history sourcing, not to flip the mode",
    async (folder) => {
      const selected = await project(false);
      await recordHistory(selected, false);
      await writeOpening(selected, "empty");
      await mkdir(join(selected.root, folder));
      const { failure, acquired } = await open(selected);
      expect(acquired).toBe(false);
      expect(isProjectDiagnosticError(failure)).toBe(true);
      expect(failure).toMatchObject({
        code: "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT",
        fault: "user",
        repair: {
          id: "remove-project-source-folder",
          params: { path: join(selected.root, folder), folder },
        },
      });
    },
  );

  it("names deleting the empty history, not its sources, when the recorded history is empty", async () => {
    const selected = await project(false);
    await recordHistory(selected, false);
    await writeOpening(selected, "empty");
    await mkdir(join(selected.root, "src"));
    const { failure } = await open(selected);
    expect(failure).toMatchObject({ code: "KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT" });
    const message = (failure as Error).message;
    expect(message).toContain("recorded but empty");
    expect(message).toContain("delete the empty .karst/state/accepted-history");
    expect(message).not.toContain("holds its sources");
  });

  it("reports a recorded folder mode before a stray folder under history sourcing", async () => {
    const selected = await project(false);
    await recordHistory(selected, true);
    await mkdir(join(selected.root, "src"));
    const { failure } = await open(selected);
    expect(failure).toMatchObject({
      code: "KST_SOURCE_MODE_MISMATCH",
      repair: { id: "set-native-filesystem", params: { nativeFilesystem: true } },
    });
  });

  it("does not check folders in a folder-sourced root", async () => {
    const selected = await project(true);
    await mkdir(join(selected.root, "src"));
    const { acquired } = await open(selected);
    expect(acquired).toBe(true);
  });
});

describe("history-sourced opening file", () => {
  it.each([
    ["no history", false],
    ["an initialized empty history", true],
  ] as const)("refuses %s without an opening file", async (_label, initialized) => {
    const selected = await project(false);
    if (initialized) await recordHistory(selected, false);
    const { failure, acquired } = await open(selected);
    expect(acquired).toBe(false);
    expect(isProjectDiagnosticError(failure)).toBe(true);
    expect(failure).toMatchObject({
      code: "KST_PROJECT_OPENING_UNUSABLE",
      fault: "user",
      repair: {
        id: "write-project-opening",
        params: { path: openingPath(selected), reason: "opening-missing" },
      },
    });
    expect(existsSync(historyRoot(selected))).toBe(initialized);
  });

  const valid = JSON.parse(starterOpeningText(readStarter("empty", CHECKOUT_STARTERS))) as {
    schema: string;
    starter: string;
    contentHash: string;
    routing: { directory: "src/routes"; pages: "files" } | null;
    files: { path: string; content: string }[];
  };
  /** A starter without `starter.json` or `public/`. */
  const NO_MANIFEST = { dependencies: {}, configuration: {}, assets: [] };
  /** The default opening with `files` replaced and its hash recomputed, so only the files are wrong. */
  const withFiles = (files: { path: string; content: string }[]) =>
    JSON.stringify({
      ...valid,
      files,
      contentHash: starterContentHash({ ...NO_MANIFEST, files, routing: valid.routing }),
    });
  /** The default opening with this manifest and these assets, hashed, so only they can be wrong. */
  const withContent = (
    manifest: { dependencies?: unknown; configuration?: unknown },
    assets: { path: string; bytes: string }[],
  ) => {
    const decoded = assets.map((asset) => ({
      path: asset.path,
      bytes: new Uint8Array(Buffer.from(asset.bytes, "base64")),
    }));
    const dependencies = manifest.dependencies ?? {};
    const configuration = manifest.configuration ?? {};
    return JSON.stringify({
      ...valid,
      dependencies,
      configuration,
      assets,
      contentHash: starterContentHash({
        files: valid.files,
        routing: valid.routing,
        dependencies: dependencies as Record<string, string>,
        configuration: configuration as Record<string, Record<string, unknown>>,
        assets: decoded,
      }),
    });
  };
  const png = Buffer.from(PNG).toString("base64");
  const app = valid.files.find((file) => file.path === "src/app.tsx")!;

  it.each([
    ["the v1 schema", `{"schema":"karst.opening.v1","starter":"default"}`],
    ["the v3 schema", JSON.stringify({ ...valid, schema: "karst.opening.v3" })],
    [
      "the v3 keys",
      JSON.stringify({
        ...valid,
        dependencies: undefined,
        configuration: undefined,
        assets: undefined,
      }),
    ],
    ["an asset outside public/", withContent({}, [{ path: "src/logo.png", bytes: png }])],
    ["an asset path with ..", withContent({}, [{ path: "public/../logo.png", bytes: png }])],
    // A folder capture would not take it, so the opening refuses it rather than dropping it.
    [
      "an asset the saved-workspace roster does not select",
      withContent({}, [{ path: "public/notes.xyz", bytes: png }]),
    ],
    ["asset bytes that are not base64", withContent({}, [{ path: "public/a.png", bytes: "$$" }])],
    [
      "unordered assets",
      withContent({}, [
        { path: "public/b.png", bytes: png },
        { path: "public/a.png", bytes: png },
      ]),
    ],
    [
      "asset bytes that differ from the hash",
      JSON.stringify({
        ...JSON.parse(withContent({}, [{ path: "public/a.png", bytes: png }])),
        assets: [{ path: "public/a.png", bytes: Buffer.from("other").toString("base64") }],
      }),
    ],
    [
      "a configuration other than execution",
      withContent({ configuration: { routing: { directory: "src/routes", pages: "files" } } }, []),
    ],
    ["a ranged dependency", withContent({ dependencies: { "p-limit": "^7.3.2" } }, [])],
    [
      "dependencies that differ from the hash",
      JSON.stringify({
        ...JSON.parse(withContent({ dependencies: { "p-limit": "7.3.2" } }, [])),
        dependencies: { "p-limit": "7.3.3" },
      }),
    ],
    ["an unknown key", JSON.stringify({ ...valid, extra: 1 })],
    ["a missing hash", JSON.stringify({ ...valid, contentHash: undefined })],
    ["a missing routing", JSON.stringify({ ...valid, routing: undefined })],
    ["routing that differs from the hash", JSON.stringify({ ...valid, routing: null })],
    [
      "routing in another directory",
      JSON.stringify({ ...valid, routing: { directory: "src/pages", pages: "files" } }),
    ],
    [
      "files that differ from the hash",
      JSON.stringify({ ...valid, files: [...valid.files, { path: "src/x.ts", content: "" }] }),
    ],
    ["an invalid starter name", JSON.stringify({ ...valid, starter: "Default" })],
    ["a path outside src/", withFiles([{ path: "public/x.ts", content: "" }, ...valid.files])],
    ["a path with ..", withFiles([{ path: "src/../App.tsx", content: "" }, ...valid.files])],
    ["a non-source file", withFiles([...valid.files, { path: "src/notes.md", content: "" }])],
    ["a declaration file", withFiles([...valid.files, { path: "src/types.d.ts", content: "" }])],
    ["a CSS module", withFiles([...valid.files, { path: "src/x.module.css", content: "" }])],
    ["a lone surrogate", withFiles([...valid.files, { path: "src/x.ts", content: "\ud800" }])],
    ["unordered files", withFiles([...valid.files].reverse())],
    ["a repeated path", withFiles([...valid.files, app])],
    ["no src/app.tsx", withFiles(valid.files.filter((file) => file !== app))],
    [
      "a file with another key",
      withFiles(valid.files.map((file) => ({ ...file, kind: "source" }))),
    ],
    ["an array", `[]`],
    ["malformed JSON", `{"schema":`],
  ])("refuses an opening file with %s", async (_label, bytes) => {
    const selected = await project(false);
    await mkdir(selected.karstDirectory, { recursive: true });
    await writeFile(openingPath(selected), bytes);
    const { failure, acquired } = await open(selected);
    expect(acquired).toBe(false);
    expect(failure).toMatchObject({
      code: "KST_PROJECT_OPENING_UNUSABLE",
      repair: { id: "write-project-opening", params: { reason: "opening-invalid" } },
    });
    expect(existsSync(historyRoot(selected))).toBe(false);
    expect(await readFile(openingPath(selected), "utf8")).toBe(bytes);
  });

  it("names the check an opening file fails", async () => {
    const selected = await project(false);
    await mkdir(selected.karstDirectory, { recursive: true });
    const [first, second, ...rest] = valid.files;
    await writeFile(openingPath(selected), withFiles([second!, first!, ...rest]));
    const { failure } = await open(selected);
    expect((failure as Error).message).toContain(
      "src/app-config.ts is not after src/app.css in bytewise path order",
    );
  });

  it("reads an opening's own files, whatever starters the release has", async () => {
    const selected = await project(false);
    await mkdir(selected.karstDirectory, { recursive: true });
    const files = [
      ...valid.files,
      { path: "src/pages/blog.tsx", content: "export default () => null;\n" },
    ].sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
    const contentHash = starterContentHash({ ...NO_MANIFEST, files, routing: null });
    await writeFile(
      openingPath(selected),
      JSON.stringify({ ...valid, starter: "blog", routing: null, files, assets: [], contentHash }),
    );
    await expect(readProjectOpening(selected)).resolves.toEqual({
      starter: "blog",
      contentHash,
      routing: null,
      ...NO_MANIFEST,
      files,
    });
  });

  it("reads a starter's manifest and its assets, base64-encoded, back as the starter has them", async () => {
    const starter = readStarter("asset-starter", STARTER_FIXTURES);
    const selected = await project(false);
    await mkdir(selected.karstDirectory, { recursive: true });
    await writeFile(openingPath(selected), starterOpeningText(starter));
    const opening = await readProjectOpening(selected);
    expect(opening).toEqual({
      starter: "asset-starter",
      contentHash: starterContentHash(starter),
      routing: null,
      dependencies: { "p-limit": "7.3.2" },
      configuration: { execution: { defaultExecutor: "esm" } },
      files: starter.files,
      assets: [{ path: "public/logo.png", bytes: PNG }],
    });
    // The opening request carries the asset as a folder capture of `public/` does.
    expect(projectOpeningContent(opening).assets).toEqual({
      revision: 1,
      assets: [{ path: "public/logo.png", bytes: PNG }],
    });
  });

  // `readStarter` checks a starter's configuration only for its shape: its `execution` settings
  // are checked here, by the parser every `karst.config.json` goes through.
  it("parses every starter's execution settings as karst.config.json does", () => {
    const created = JSON.stringify({
      data: { database: { kind: "sqlite" } },
      authoring: { nativeFilesystem: true },
      agent: { protocols: ["bash", "patch", "source-edit"] },
    });
    for (const root of [CHECKOUT_STARTERS, STARTER_FIXTURES]) {
      for (const name of starterNames(root)) {
        const text = withStarterConfiguration(created, readStarter(name, root));
        expect(
          () => parseKarstConfiguration(text, `${name}/karst.config.json`),
          name,
        ).not.toThrow();
      }
    }
    expect(
      parseKarstConfiguration(
        withStarterConfiguration(created, readStarter("asset-starter", STARTER_FIXTURES)),
      ).execution?.defaultExecutor,
    ).toEqual({ client: "esm", server: "esm" });
    const invalid = { routing: null, configuration: { execution: { defaultExecutor: "jit" } } };
    expect(() => parseKarstConfiguration(withStarterConfiguration(created, invalid))).toThrow();
  });

  it("refuses an unreadable opening file", async () => {
    const selected = await project(false);
    await mkdir(openingPath(selected), { recursive: true });
    const { failure } = await open(selected);
    expect(failure).toMatchObject({
      code: "KST_PROJECT_OPENING_UNUSABLE",
      repair: { params: { reason: "opening-invalid" } },
    });
  });

  it("does not read an opening file in a folder-sourced project", async () => {
    const selected = await project(true);
    await mkdir(selected.karstDirectory, { recursive: true });
    await writeFile(openingPath(selected), "not an opening file");
    const { acquired } = await open(selected);
    expect(acquired).toBe(true);
  });
});

describe("untouched starter", () => {
  /** Accepted history's `openingContentKept`, as the test sets it. */
  const history = (kept: () => boolean) => ({ openingContentKept: kept });
  const record = async (selected: ValidatedProjectRoot, text: string) => {
    await mkdir(join(selected.root, ".karst"), { recursive: true });
    await writeFile(join(selected.root, STARTER_RECORD_PATH), text);
  };

  it("names the recorded starter while the opening content is kept and null after a content change", async () => {
    const selected = await project(false);
    await record(
      selected,
      JSON.stringify({ schema: STARTER_RECORD_SCHEMA, starter: "empty", nativeFilesystem: false }),
    );
    let kept = false;
    const read = untouchedStarterReader(
      selected,
      history(() => kept),
    );
    expect(read()).toBeNull();
    kept = true;
    expect(read()).toBe("empty");
    // A restart reads the record again: nothing but the record and history is consulted.
    expect(
      untouchedStarterReader(
        selected,
        history(() => true),
      )(),
    ).toBe("empty");
    // The record is read once per reader, not per status.
    await rm(join(selected.root, STARTER_RECORD_PATH));
    expect(read()).toBe("empty");
    kept = false;
    expect(read()).toBeNull();
  });

  it("names a never-opened project's recorded starter, and none once its history file exists", async () => {
    const selected = await project(false);
    expect(unopenedStarter(selected)).toBeNull();
    await record(
      selected,
      JSON.stringify({ schema: STARTER_RECORD_SCHEMA, starter: "empty", nativeFilesystem: false }),
    );
    expect(unopenedStarter(selected)).toBe("empty");
    const history = join(selected.karstDirectory, "state", "accepted-history");
    await mkdir(history, { recursive: true });
    await writeFile(join(history, "history.sqlite"), "");
    expect(unopenedStarter(selected)).toBeNull();
  });

  it("names the opening's starter, and reads its placeholders from the opening, without a starter record (karstbox)", async () => {
    const selected = await project(false);
    await writeOpening(selected, "empty");
    expect(
      untouchedStarterReader(
        selected,
        history(() => true),
      )(),
    ).toBe("empty");
    // The opening's own text, not the starters directory's, so a release need not ship starters.
    const opening = JSON.parse(await readFile(openingPath(selected), "utf8")) as {
      files: { path: string; content: string }[];
    };
    const home = opening.files.find((file) => file.path === "src/routes/index.tsx")!;
    home.content = `${home.content}// the opening's bytes\n`;
    await writeFile(openingPath(selected), JSON.stringify(opening));
    expect([...recordedStarterPlaceholders(selected)]).toEqual([[home.path, home.content]]);
    // A starter with no placeholder files has none.
    await writeOpening(selected, "ui-demo");
    expect(recordedStarterPlaceholders(selected).size).toBe(0);
  });

  it("prefers a starter record to the opening, and does not fall back to it from an invalid record", async () => {
    const selected = await project(false);
    await writeOpening(selected, "ui-demo");
    await record(
      selected,
      JSON.stringify({ schema: STARTER_RECORD_SCHEMA, starter: "empty", nativeFilesystem: false }),
    );
    expect(
      untouchedStarterReader(
        selected,
        history(() => true),
      )(),
    ).toBe("empty");
    expect([...recordedStarterPlaceholders(selected).keys()]).toEqual(["src/routes/index.tsx"]);
    await record(selected, `{"schema":"${STARTER_RECORD_SCHEMA}","starter":"empty"}`);
    expect(
      untouchedStarterReader(
        selected,
        history(() => true),
      )(),
    ).toBeNull();
    expect(recordedStarterPlaceholders(selected).size).toBe(0);
  });

  it.each([
    ["no opening file", undefined],
    ["an opening that is not JSON", "{"],
    ["an opening of another schema", '{"schema":"karst.opening.v1","starter":"empty","files":[]}'],
    [
      "an opening whose files are not path and content",
      `{"schema":"karst.opening.v4","starter":"empty","files":[{"path":1}]}`,
    ],
  ] as const)(
    "names no starter and no placeholders with no record and %s",
    async (_label, text) => {
      const selected = await project(false);
      if (text !== undefined) {
        await mkdir(selected.karstDirectory, { recursive: true });
        await writeFile(openingPath(selected), text);
      }
      expect(
        untouchedStarterReader(
          selected,
          history(() => true),
        )(),
      ).toBeNull();
      expect(recordedStarterPlaceholders(selected).size).toBe(0);
    },
  );

  it.each([
    ["no starter record", undefined],
    ["an invalid starter record", `{"schema":"${STARTER_RECORD_SCHEMA}","starter":"empty"}`],
    [
      "an unknown starter",
      JSON.stringify({ schema: STARTER_RECORD_SCHEMA, starter: "nope", nativeFilesystem: false }),
    ],
  ] as const)("is null at the opening with %s", async (_label, text) => {
    const selected = await project(false);
    if (text !== undefined) await record(selected, text);
    const read = untouchedStarterReader(
      selected,
      history(() => true),
    );
    expect(read()).toBeNull();
    // Not read again: a valid record written later stays unseen until the next run.
    await record(
      selected,
      JSON.stringify({ schema: STARTER_RECORD_SCHEMA, starter: "empty", nativeFilesystem: false }),
    );
    expect(read()).toBeNull();
  });
});
