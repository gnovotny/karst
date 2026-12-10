// karstbox starter bundles (`docs/specs/browser-runtime.md#starter-bundles`) against the real browser image.
import { existsSync } from "node:fs";
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";

import {
  readStarter,
  starterContentHash,
  starterHistoryIdentity,
  starterOpeningText,
  withStarterManifest,
} from "../../../catalog/src/starters.js";
import { ensureImage } from "../../src/image.js";
import { CHECKOUT_STARTERS, ensureStarterBundle } from "../../src/starter-bundles.js";

/** Test-only starters (`asset-starter`: one package, one execution setting, one PNG). */
const STARTER_FIXTURES = join(CHECKOUT_STARTERS, "../test/fixtures/starters");

it(
  "builds a starter's bundle once per content, and an edit rebuilds only that starter's",
  { timeout: 900_000 },
  async () => {
    const image = await ensureImage();
    const starters = await mkdtemp(join(tmpdir(), "karst-starter-bundles-"));
    const bundles: string[] = [];
    onTestFinished(async () => {
      await rm(starters, { recursive: true, force: true });
      await Promise.all(bundles.map((dir) => rm(dir, { recursive: true, force: true })));
    });
    // A starter not named in the file-pages set configures no routing, so its copy of the empty
    // starter drops the file pages and keeps a plain app.
    for (const name of ["bundle-test-a", "bundle-test-b"]) {
      await cp(join(CHECKOUT_STARTERS, "empty"), join(starters, name), { recursive: true });
      await rm(join(starters, name, "src/routes"), { recursive: true });
      await rm(join(starters, name, "src/router.ts"));
      await writeFile(
        join(starters, name, "src/app.tsx"),
        'import "./app.css";\n\nexport default function App() {\n  return <main>BLANK</main>;\n}\n',
      );
    }
    await appendFile(
      join(starters, "bundle-test-b/src/app.tsx"),
      '\nexport const variant = "b";\n',
    );
    const ensure = async (name: string) => {
      const result = await ensureStarterBundle(image, name, starters);
      bundles.push(result.dir);
      return result;
    };

    const a = await ensure("bundle-test-a");
    expect(a.built).toBe(true);
    const starter = readStarter("bundle-test-a", starters);
    const contentHash = starterContentHash(starter);
    // The picker's title and description come from the starter's `starter.json` (the empty one's).
    expect(a.bundle).toMatchObject({
      name: "bundle-test-a",
      title: "Default",
      description: starter.description,
      contentHash,
      imageVersion: image.boot.version,
    });
    expect(await readFile(join(a.dir, "opening.json"), "utf8")).toBe(starterOpeningText(starter));
    expect(a.bundle.files.map((file) => file.path)).toEqual([
      "history.sqlite.zst",
      "karst.config.json",
      "opening.json",
    ]);
    const history = join(starters, "history.sqlite");
    const seed = new Uint8Array(
      zstdDecompressSync(await readFile(join(a.dir, "history.sqlite.zst"))),
    );
    await writeFile(history, seed);
    const database = new DatabaseSync(history, { readOnly: true });
    try {
      const lineage = starterHistoryIdentity(image.boot.version, contentHash);
      expect(
        database.prepare("SELECT session_id, wal_epoch, current_sequence FROM store_meta").get(),
      ).toEqual({
        session_id: lineage.sessionId,
        wal_epoch: lineage.walEpoch,
        current_sequence: 0,
      });
      expect(database.prepare("SELECT COUNT(*) AS count FROM accepted_entries").get()).toEqual({
        count: 1,
      });
      // The accepted revision's analysis snapshot, which a session restores instead of deriving
      // the starter cold; the producer refuses one that does not bind the accepted context.
      expect(
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM analysis_snapshots s JOIN accepted_entries e
               ON e.accepted_revision_id = s.accepted_revision_id
              AND e.accepted_record_id = s.accepted_record_id`,
          )
          .get(),
      ).toEqual({ count: 1 });
    } finally {
      database.close();
    }

    expect(await ensure("bundle-test-a")).toEqual({ ...a, built: false });
    const b = await ensure("bundle-test-b");
    expect(b.built).toBe(true);
    expect(b.bundle.contentHash).not.toBe(contentHash);

    await appendFile(
      join(starters, "bundle-test-a/src/app.tsx"),
      "\nexport const edited = true;\n",
    );
    const edited = await ensure("bundle-test-a");
    expect(edited.built).toBe(true);
    expect(edited.dir).not.toBe(a.dir);
    // A build from a folder other than the checkout's deletes no other bundle.
    expect(existsSync(a.dir)).toBe(true);
    expect(await ensure("bundle-test-b")).toEqual({ ...b, built: false });
  },
);

it(
  "a variant of a checkout starter built from another folder leaves the checkout's bundle in place",
  { timeout: 900_000 },
  async () => {
    const image = await ensureImage();
    const checkout = await ensureStarterBundle(image, "empty");
    const starters = await mkdtemp(join(tmpdir(), "karst-starter-variant-"));
    let variant: string | undefined;
    onTestFinished(async () => {
      await rm(starters, { recursive: true, force: true });
      if (variant !== undefined) await rm(variant, { recursive: true, force: true });
    });
    await cp(join(CHECKOUT_STARTERS, "empty"), join(starters, "empty"), { recursive: true });
    await appendFile(join(starters, "empty/src/app.tsx"), "\nexport const variant = true;\n");
    const built = await ensureStarterBundle(image, "empty", starters);
    variant = built.dir;
    expect(built.built).toBe(true);
    expect(built.dir).not.toBe(checkout.dir);
    // A server given the checkout's bundle still finds it whole.
    expect(await ensureStarterBundle(image, "empty")).toEqual({ ...checkout, built: false });
  },
);

it(
  "bundles only the configuration, the opening and the history of a starter with its own roster",
  { timeout: 900_000 },
  async () => {
    const image = await ensureImage();
    // The checkout's own bundle, which dogfood serves: kept, not removed.
    const { dir, bundle } = await ensureStarterBundle(image, "ui-demo");
    expect(bundle.files.map((file) => file.path)).toEqual([
      "history.sqlite.zst",
      "karst.config.json",
      "opening.json",
    ]);
    // ui-demo configures no routing: its configuration is the image starter's.
    expect(JSON.parse(await readFile(join(dir, "karst.config.json"), "utf8"))).toEqual(
      JSON.parse(await readFile(join(image.dir, "starter/karst.config.json"), "utf8")),
    );
    expect(JSON.parse(await readFile(join(dir, "opening.json"), "utf8")).routing).toBeNull();
  },
);

it(
  "installs a starter's packages, bundles its dependency files and records them and its asset",
  { timeout: 900_000 },
  async () => {
    const image = await ensureImage();
    const starters = await mkdtemp(join(tmpdir(), "karst-starter-bundles-"));
    let bundleDir: string | undefined;
    onTestFinished(async () => {
      await rm(starters, { recursive: true, force: true });
      if (bundleDir !== undefined) await rm(bundleDir, { recursive: true, force: true });
    });
    await cp(join(STARTER_FIXTURES, "asset-starter"), join(starters, "asset-starter"), {
      recursive: true,
    });
    const starter = readStarter("asset-starter", starters);
    // The starter's source imports its package, so it compiles only once the package is installed.
    expect(starter.files.find((file) => file.path === "src/app.tsx")?.content).toContain(
      'from "p-limit"',
    );
    const imageManifest = await readFile(join(image.dir, "starter/package.json"), "utf8");
    const imageLockText = await readFile(join(image.dir, "starter/package-lock.json"), "utf8");
    const { dir, bundle } = await ensureStarterBundle(image, "asset-starter", starters);
    bundleDir = dir;
    expect(bundle.files.map((file) => file.path)).toEqual([
      "history.sqlite.zst",
      "karst.config.json",
      "opening.json",
      "package-lock.json",
      "package.json",
    ]);
    // The install wrote into a hard-linked copy: the image's starter is unchanged.
    expect(await readFile(join(image.dir, "starter/package.json"), "utf8")).toBe(imageManifest);
    expect(await readFile(join(image.dir, "starter/package-lock.json"), "utf8")).toBe(
      imageLockText,
    );
    expect(existsSync(join(image.dir, "starter/node_modules/p-limit"))).toBe(false);
    // The image starter's manifest and configuration with the starter's package and setting, and
    // a lock that keeps every image entry and adds the package, so the launch installs it frozen.
    const manifest = await readFile(join(dir, "package.json"), "utf8");
    expect(manifest).toBe(withStarterManifest(imageManifest, starter));
    const lockText = await readFile(join(dir, "package-lock.json"), "utf8");
    const lock = JSON.parse(lockText) as {
      packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
    };
    expect(lock.packages[""]?.dependencies?.["p-limit"]).toBe("7.3.2");
    expect(lock.packages["node_modules/p-limit"]?.version).toBe("7.3.2");
    const imageLock = JSON.parse(imageLockText) as { packages: Record<string, unknown> };
    for (const [location, row] of Object.entries(imageLock.packages)) {
      if (location !== "") expect(lock.packages[location], location).toEqual(row);
    }
    expect(JSON.parse(await readFile(join(dir, "karst.config.json"), "utf8"))).toEqual({
      ...JSON.parse(await readFile(join(image.dir, "starter/karst.config.json"), "utf8")),
      execution: { defaultExecutor: "esm" },
    });
    expect(await readFile(join(dir, "opening.json"), "utf8")).toBe(starterOpeningText(starter));
    // The seed history records the dependency files the launch installs, and the asset. Its rows are
    // raw, but a large row spans SQLite pages, so each row is searched whole.
    const history = join(starters, "history.sqlite");
    await writeFile(history, zstdDecompressSync(await readFile(join(dir, "history.sqlite.zst"))));
    const database = new DatabaseSync(history, { readOnly: true });
    let rows: Buffer[];
    try {
      rows = database
        .prepare("SELECT bytes FROM canonical_objects")
        .all()
        .map((row) => Buffer.from(row.bytes as Uint8Array));
    } finally {
      database.close();
    }
    expect(rows.some((row) => row.includes(Buffer.from(manifest)))).toBe(true);
    expect(rows.some((row) => row.includes(Buffer.from(lockText)))).toBe(true);
    expect(rows.some((row) => row.includes(Buffer.from(starter.assets[0]!.bytes)))).toBe(true);
  },
);

it("opens the empty starter as a file-pages project", { timeout: 900_000 }, async () => {
  const image = await ensureImage();
  // The checkout's own bundle, which dogfood serves: kept, not removed.
  const { dir } = await ensureStarterBundle(image, "empty");
  const filePages = { directory: "src/routes", pages: "files" };
  const opening = JSON.parse(await readFile(join(dir, "opening.json"), "utf8")) as {
    routing: unknown;
  };
  expect(opening.routing).toEqual(filePages);
  // karstbox writes this configuration; the history was compiled under it.
  expect(JSON.parse(await readFile(join(dir, "karst.config.json"), "utf8"))).toEqual({
    ...JSON.parse(await readFile(join(image.dir, "starter/karst.config.json"), "utf8")),
    routing: filePages,
  });
});
