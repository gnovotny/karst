import { afterEach, describe, expect, it, vi } from "vitest";

import {
  browserRuntimeAuthorityManifest,
  parseBrowserRuntimeBootConfig,
} from "@karst/os/browser-profile";
import { parseKarstConfiguration } from "../src/definition.js";
import type { ValidatedProjectRoot } from "../src/project-root.js";
import { readOpeningHistory, requireOpeningHistoryLineage } from "../src/source-mode.js";
import {
  readStarter,
  starterContentHash,
  starterHistoryIdentity,
  starterOpeningText,
} from "@karst/catalog/starters";
import { CHECKOUT_STARTERS, STARTER_FIXTURES } from "./checkout-starters.js";

const filesystem = vi.hoisted(() => ({
  files: new Map<string, string | Uint8Array>(),
  folders: new Map<string, string[]>(),
  failures: new Map<string, Error>(),
  reads: [] as string[],
}));

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const present = actual.statSync("/tmp");
  return {
    ...actual,
    lstatSync(path: string) {
      if (filesystem.folders.has(path) || filesystem.files.has(path)) return present;
      throw Object.assign(new Error("absent"), { code: "ENOENT" });
    },
  };
});
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  async readFile(path: string, encoding?: string) {
    filesystem.reads.push(path);
    if (filesystem.failures.has(path)) throw filesystem.failures.get(path);
    const bytes = filesystem.files.get(path);
    if (bytes === undefined) throw Object.assign(new Error("absent"), { code: "ENOENT" });
    const buffer = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
    return encoding === "utf8" ? buffer.toString("utf8") : buffer;
  },
  async readdir(path: string) {
    if (filesystem.failures.has(path)) throw filesystem.failures.get(path);
    const entries = filesystem.folders.get(path);
    if (entries === undefined) throw Object.assign(new Error("absent"), { code: "ENOENT" });
    return [...entries];
  },
}));

const IMAGE_CONFIGURATION = "/runtime/starter/karst.config.json";
const SEED = "/workspace/.karst/opening-history.sqlite";
const OPENING = "/workspace/.karst/opening.json";
const LINEAGE = starterHistoryIdentity(
  "a".repeat(64),
  starterContentHash(readStarter("empty", CHECKOUT_STARTERS)),
);
const HISTORY = "/workspace/.karst/state/accepted-history";
/** The image's starter configuration, which configures no routing. */
const imageConfiguration = () => ({
  data: { database: { kind: "pglite" } },
  authoring: { nativeFilesystem: false },
  agent: { protocols: ["patch", "source-edit"] },
});
/** karstbox's configuration for the `empty` starter: the image's with its file pages. */
const configuration = () => ({
  ...imageConfiguration(),
  routing: { directory: "src/routes", pages: "files" },
});

function project(value: unknown = configuration()): ValidatedProjectRoot {
  const root = "/workspace";
  const karstDirectory = `${root}/.karst`;
  const configurationPath = `${root}/karst.config.json`;
  return {
    root,
    karstDirectory,
    configurationPath,
    socketsDirectory: `${karstDirectory}/sockets`,
    controlSocketPath: `${karstDirectory}/sockets/control.sock`,
    configuration: parseKarstConfiguration(JSON.stringify(value), configurationPath),
  };
}

function profile() {
  const npm = Object.fromEntries(
    [
      "@tailwindcss/oxide-wasm32-wasi",
      "lightningcss-wasm",
      "esbuild-wasm",
      "@sqlite.org/sqlite-wasm",
    ].map((name) => [name, { version: "1.0.0", integrity: "sha512-YWJjZA==" }]),
  );
  const version = "a".repeat(64);
  return parseBrowserRuntimeBootConfig(
    {
      version,
      pins: { npm },
      packs: [],
      authority: browserRuntimeAuthorityManifest({ readinessMs: 30_000, probeMs: 15_000 }, []),
    },
    "/runtime/boot.json",
    version,
  );
}

/** The image's starter configuration, and the opening and seed karstbox wrote from a bundle. */
function seeded() {
  filesystem.files.set(IMAGE_CONFIGURATION, JSON.stringify(imageConfiguration()));
  filesystem.files.set(OPENING, starterOpeningText(readStarter("empty", CHECKOUT_STARTERS)));
  const bytes = new Uint8Array([7, 11, 13]);
  filesystem.files.set(SEED, bytes);
  return bytes;
}

afterEach(() => {
  filesystem.files.clear();
  filesystem.folders.clear();
  filesystem.failures.clear();
  filesystem.reads.length = 0;
});

describe("the opening's admitted history", () => {
  it("returns the seed's exact bytes for an empty history-sourced workspace", async () => {
    const bytes = seeded();
    await expect(readOpeningHistory(project(), profile(), HISTORY)).resolves.toEqual({
      bytes,
      lineage: LINEAGE,
    });
    expect(filesystem.reads).toEqual([IMAGE_CONFIGURATION, OPENING, SEED]);
  });

  it("permits an existing empty physical history directory", async () => {
    const bytes = seeded();
    filesystem.folders.set(HISTORY, []);
    await expect(readOpeningHistory(project(), profile(), HISTORY)).resolves.toEqual({
      bytes,
      lineage: LINEAGE,
    });
  });

  it("derives the lineage from the opening's content hash", async () => {
    seeded();
    filesystem.files.set(OPENING, starterOpeningText(readStarter("ui-demo", CHECKOUT_STARTERS)));
    const seed = await readOpeningHistory(project(imageConfiguration()), profile(), HISTORY);
    expect(seed?.lineage).toEqual(
      starterHistoryIdentity(
        "a".repeat(64),
        starterContentHash(readStarter("ui-demo", CHECKOUT_STARTERS)),
      ),
    );
    expect(seed?.lineage).not.toEqual(LINEAGE);
  });

  it("selects the seed under the image's configuration with the opening's execution settings", async () => {
    seeded();
    // The fixture starter's sources with its configuration set here: `readStarter` finds its
    // `starter.json` through `lstatSync`, which this file's `node:fs` mock answers ENOENT.
    const starter = {
      ...readStarter("asset-starter", STARTER_FIXTURES),
      configuration: { execution: { defaultExecutor: "esm" } },
    };
    filesystem.files.set(OPENING, starterOpeningText(starter));
    const withExecution = { ...imageConfiguration(), execution: { defaultExecutor: "esm" } };
    const seed = await readOpeningHistory(project(withExecution), profile(), HISTORY);
    expect(seed?.lineage).toEqual(
      starterHistoryIdentity("a".repeat(64), starterContentHash(starter)),
    );
    await expect(
      readOpeningHistory(project(imageConfiguration()), profile(), HISTORY),
    ).resolves.toBeUndefined();
  });

  it("declines a configuration without the opening's routing", async () => {
    seeded();
    await expect(
      readOpeningHistory(project(imageConfiguration()), profile(), HISTORY),
    ).resolves.toBeUndefined();
    expect(filesystem.reads).toEqual([IMAGE_CONFIGURATION, OPENING]);
  });

  it.each([undefined, "malformed"])(
    "keeps the opening owner refusal for opening %s",
    async (text) => {
      seeded();
      if (text === undefined) filesystem.files.delete(OPENING);
      else filesystem.files.set(OPENING, text);
      await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toMatchObject({
        code: "KST_PROJECT_OPENING_UNUSABLE",
      });
      expect(filesystem.reads).toEqual([IMAGE_CONFIGURATION, OPENING]);
    },
  );

  it("uses canonical parser defaults and property order rather than configuration text bytes", async () => {
    const bytes = seeded();
    const requested = configuration();
    filesystem.files.set(
      IMAGE_CONFIGURATION,
      JSON.stringify({
        agent: { ...requested.agent },
        execution: {
          defaultExecutor: { client: "interpreter", server: "interpreter" },
          interpreterProfile: "relaxed",
          previews: true,
        },
        delivery: { ssr: false },
        admission: { confirmations: false },
        style: { nfCandidateDiscovery: false },
        authoring: requested.authoring,
        data: requested.data,
      }),
    );
    await expect(readOpeningHistory(project(requested), profile(), HISTORY)).resolves.toEqual({
      bytes,
      lineage: LINEAGE,
    });
  });

  it("declines native filesystem mode without reading anything", async () => {
    await expect(
      readOpeningHistory(
        project({ ...configuration(), authoring: { nativeFilesystem: true } }),
        profile(),
        HISTORY,
      ),
    ).resolves.toBeUndefined();
    expect(filesystem.reads).toEqual([]);
  });

  it.each([
    ["database", { ...configuration(), data: { database: { kind: "postgres-managed" } } }],
    ["admitted execution", { ...configuration(), execution: { defaultExecutor: "esm" } }],
    ["non-admission setting", { ...configuration(), execution: { previews: false } }],
    [
      "authoring repair",
      { ...configuration(), authoring: { nativeFilesystem: false, autoRepair: true } },
    ],
    [
      "protocol order",
      {
        ...configuration(),
        agent: { ...configuration().agent, protocols: ["source-edit", "patch"] },
      },
    ],
  ])("declines changed %s without reading seed bytes", async (_label, requested) => {
    seeded();
    filesystem.folders.set(HISTORY, ["unexpected"]);
    await expect(
      readOpeningHistory(project(requested), profile(), HISTORY),
    ).resolves.toBeUndefined();
    expect(filesystem.reads).toEqual([IMAGE_CONFIGURATION, OPENING]);
  });

  it.each(["src", "public"])("refuses a present %s before reading the seed", async (folder) => {
    seeded();
    filesystem.folders.set(`/workspace/${folder}`, []);
    await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toMatchObject({
      code: "KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT",
      repair: { id: "set-native-filesystem", params: { nativeFilesystem: true } },
    });
    expect(filesystem.reads).toEqual([]);
  });

  it("refuses nonempty physical history without changing the retained file", async () => {
    seeded();
    const path = `${HISTORY}/unexpected`;
    const retained = new Uint8Array([17, 19]);
    filesystem.folders.set(HISTORY, ["unexpected"]);
    filesystem.files.set(path, retained);
    const original = new Map(filesystem.files);
    await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toMatchObject({
      code: "KST_HISTORY_LOCATION_NOT_EMPTY",
      message:
        `KST_HISTORY_LOCATION_NOT_EMPTY: a new project's history location ${HISTORY} is not ` +
        "empty (it holds unexpected). Reset starts a fresh project.",
      repair: {
        id: "select-empty-project-history",
        params: {
          requiredSchema: "source-complete-incremental-basis+authored-sites/6",
          action: "select-absent-or-empty-location",
        },
      },
    });
    expect(filesystem.files).toEqual(original);
    expect(filesystem.files.get(path)).toBe(retained);
  });

  it.each([
    [
      "the image configuration is absent",
      "opening-history-unreadable",
      () => filesystem.files.delete(IMAGE_CONFIGURATION),
    ],
    ["the seed is absent", "opening-history-missing", () => filesystem.files.delete(SEED)],
    [
      "the seed is unreadable",
      "opening-history-unreadable",
      () => filesystem.failures.set(SEED, Object.assign(new Error("denied"), { code: "EACCES" })),
    ],
  ])("holds when %s", async (_label, reason, fault) => {
    seeded();
    fault();
    await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "browser-runtime-profile", reason },
      },
    });
  });

  /** A seed's connection whose `store_meta` row is `row`, or which has no such table. */
  const seed = (row: Record<string, string> | undefined | "no-table") =>
    ({
      exec() {},
      close() {},
      prepare(sql: string) {
        expect(sql).toBe("SELECT session_id, wal_epoch FROM store_meta WHERE singleton = 1");
        if (row === "no-table") throw new Error("no such table: store_meta");
        return { get: () => row, all: () => [], run: () => ({ changes: 0 }) };
      },
    }) as unknown as Parameters<typeof requireOpeningHistoryLineage>[0];

  it("accepts a seed whose store identity is the opening's lineage", () => {
    expect(() =>
      requireOpeningHistoryLineage(
        seed({ session_id: LINEAGE.sessionId, wal_epoch: LINEAGE.walEpoch }),
        LINEAGE,
      ),
    ).not.toThrow();
  });

  it.each([
    ["another session", seed({ session_id: "session:other", wal_epoch: LINEAGE.walEpoch })],
    ["another epoch", seed({ session_id: LINEAGE.sessionId, wal_epoch: "epoch:other" })],
    ["no identity row", seed(undefined)],
    ["no store_meta table", seed("no-table")],
  ])("refuses a seed with %s", (_label, connection) => {
    expect(() => requireOpeningHistoryLineage(connection, LINEAGE)).toThrow(
      expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID",
        params: { component: "browser-runtime-profile", reason: "opening-history-mismatched" },
      }),
    );
  });

  it("keeps invalid immutable configuration diagnostics with the canonical parser", async () => {
    seeded();
    filesystem.files.set(IMAGE_CONFIGURATION, "malformed");
    await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
    });
    expect(filesystem.reads).toEqual([IMAGE_CONFIGURATION]);
  });

  it("does not treat an unreadable physical history root as empty", async () => {
    seeded();
    const error = Object.assign(new Error("unreadable history"), { code: "EACCES" });
    filesystem.failures.set(HISTORY, error);
    await expect(readOpeningHistory(project(), profile(), HISTORY)).rejects.toBe(error);
  });
});
