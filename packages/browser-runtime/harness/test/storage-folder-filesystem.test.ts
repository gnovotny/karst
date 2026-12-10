// The browser runtime's storage-backed folders in Chrome. A
// runtime process writes under `/home/karstbox/.pi` and `.karst/outcomes` with sync, fd and
// async `fs`, takes proper-lockfile locks, and stops; a reopen finds its bytes, the lock time it
// set, and the left-behind lock stale. An exhausted quota refuses growing writes with ENOSPC and
// KST_BROWSER_STORAGE_QUOTA_EXCEEDED. No Web Lock outlives a closed run.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { headerTable } from "../../src/headers.js";
import { openHarness, type Harness } from "../src/harness.js";

const DIR = fileURLToPath(new URL("../runtime/folders", import.meta.url));
const PACKAGES = fileURLToPath(
  new URL("../../../../node_modules/.pnpm/proper-lockfile@4.1.2/node_modules", import.meta.url),
);

/** proper-lockfile and its dependencies, as `node_modules/<name>/<file>` sources. */
function lockfileModules(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of ["proper-lockfile", "graceful-fs", "retry", "signal-exit"]) {
    const root = realpathSync(join(PACKAGES, name));
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          if (entry !== "test" && entry !== "node_modules") walk(path);
        } else if (entry.endsWith(".js") || entry === "package.json") {
          files[`node_modules/${name}/${relative(root, path)}`] = readFileSync(path, "utf8");
        }
      }
    };
    walk(root);
  }
  return files;
}

interface Run {
  readonly exitCode: number | string;
  readonly stdout: string;
  readonly stderr: string;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly repair: { readonly id: string; readonly params: Record<string, string> };
  }[];
}

function result<T>(run: Run): T {
  const line = run.stdout.split("\n").find((text) => text.startsWith("RESULT "));
  if (line === undefined) throw new Error(`no result: ${JSON.stringify(run)}`);
  return JSON.parse(line.slice("RESULT ".length)) as T;
}

/** A harness page that runs `runtime/folders/` scripts in one runtime process each. */
async function openFolderHarness(): Promise<{
  readonly harness: Harness;
  readonly run: (name: string, workerUrl?: string) => Promise<Run>;
}> {
  const scripts = {
    ...lockfileModules(),
    ...Object.fromEntries(
      readdirSync(DIR).map((file) => [file, readFileSync(join(DIR, file), "utf8")]),
    ),
  };
  let version = "";
  const harness: Harness = await openHarness({
    image: true,
    originMode: "separate",
    embedding: false,
    expected: (origins) => headerTable(origins, {}, "separate"),
    webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
    karstbox: () => ({ imageVersion: version }),
  });
  version = harness.boot!.version;
  const run = (name: string, workerUrl?: string) =>
    harness.page.evaluate(`import('/host/folders-page.js').then((page) =>
    page.runFolderScript(${JSON.stringify({ imageVersion: version, scripts, name, ...(workerUrl === undefined ? {} : { workerUrl }) })}))`) as Promise<Run>;
  return { harness, run };
}

describe("browser storage-backed folders in Chrome", () => {
  it("keeps sync and async writes, lock times and stale locks across a stop and reopen; refuses the quota", async () => {
    const { harness, run } = await openFolderHarness();
    const heldLocks = () =>
      harness.page.evaluate(
        "import('/host/folders-page.js').then((page) => page.heldLocks())",
      ) as Promise<string[]>;
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);

      const first = await run("write.cjs");
      expect(first.exitCode, JSON.stringify(first)).toBe(0);
      const written = result<{
        outcomesParent: boolean;
        lockedSync: boolean;
        unlockedSync: boolean;
        asyncUnlocked: boolean;
        asyncLock: { refreshedMs: number; compromised: string | null; held: boolean };
        leftLockMtime: number;
        expectedLeftLockMtime: number;
        mtimes: Record<string, number>;
        listing: string[];
      }>(first);
      process.stdout.write(`T10a write: ${JSON.stringify(written)}\n`);
      expect(written).toMatchObject({
        outcomesParent: true,
        lockedSync: true,
        unlockedSync: true,
        asyncUnlocked: true,
        asyncLock: { compromised: null, held: true },
      });
      // proper-lockfile refreshed the lock's time at least once and read back the time it set.
      expect(written.asyncLock.refreshedMs).toBeGreaterThan(0);
      expect(written.leftLockMtime).toBe(written.expectedLeftLockMtime);
      expect(written.listing).toEqual([
        "async-dir",
        "async.txt",
        "fd.txt",
        "left.txt.lock",
        "sync.txt",
      ]);
      expect(first.diagnostics).toEqual([]);
      expect(await heldLocks()).toEqual([]);

      const again = await run("read.cjs");
      expect(again.exitCode, JSON.stringify(again)).toBe(0);
      const reopened = result<{
        files: Record<string, string>;
        mtimes: Record<string, number>;
        leftLockMtime: number;
        listing: string[];
        nested: boolean;
        staleLockTaken: boolean;
        leftLockGone: boolean;
        removed: boolean;
      }>(again);
      process.stdout.write(`T10a reopen: ${JSON.stringify(reopened)}\n`);
      expect(reopened).toMatchObject({
        files: {
          sync: "sync bytes appended",
          fd: "fd bytes",
          async: "async bytes",
          draft: '{"draft":true}',
          slot: "newer slot",
        },
        nested: true,
        staleLockTaken: true,
        leftLockGone: true,
        removed: true,
      });
      expect(reopened.listing).toEqual(written.listing);
      // A directory's time is journaled exactly. A file's comes from OPFS at open: its last write's
      // time as the browser recorded it, which may differ from the session's by a few ms.
      expect(reopened.leftLockMtime).toBe(written.expectedLeftLockMtime);
      for (const [name, mtime] of Object.entries(written.mtimes)) {
        expect(Math.abs(reopened.mtimes[name]! - mtime), name).toBeLessThan(1_000);
      }
      expect(await heldLocks()).toEqual([]);

      const quota = await run("quota.cjs", "/host/folders-quota-worker.js?budget=4096");
      expect(quota.exitCode, JSON.stringify(quota)).toBe(0);
      const refused = result<Record<string, string>>(quota);
      process.stdout.write(
        `T10a quota: ${JSON.stringify({ refused, diagnostics: quota.diagnostics })}\n`,
      );
      expect(refused).toEqual({
        sync: "ENOSPC",
        async: "ENOSPC",
        append: "ENOSPC",
        small: "small",
        after: "fits",
      });
      expect(quota.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
          repair: { id: "free-browser-storage", params: { component: "storage-folder" } },
        }),
      ]);
      expect(await heldLocks()).toEqual([]);
    } finally {
      await harness.close();
    }
  }, 900_000);

  it("gives every read that overlaps a replacing rename one whole record, on each mount kind", async () => {
    const { harness, run } = await openFolderHarness();
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const raced = await run("rename-race.cjs", undefined);
      expect(raced.exitCode, JSON.stringify(raced)).toBe(0);
      const kinds = result<
        Record<
          string,
          {
            reads: number;
            final: number;
            failures: {
              missing: number;
              unlisted: number;
              empty: number;
              malformed: number;
              other: string[];
            };
          }
        >
      >(raced);
      process.stdout.write(`rename race: ${JSON.stringify(kinds)}\n`);
      for (const kind of ["memory", "folder", "cached"]) {
        expect(kinds[kind]!.final, kind).toBe(300);
        expect(kinds[kind]!.reads, kind).toBeGreaterThan(0);
        expect(kinds[kind]!.failures, kind).toEqual({
          missing: 0,
          unlisted: 0,
          empty: 0,
          malformed: 0,
          other: [],
        });
      }
    } finally {
      await harness.close();
    }
  }, 300_000);
});
