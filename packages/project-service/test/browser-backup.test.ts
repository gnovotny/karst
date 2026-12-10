// `karst create --from-backup`'s archive check (`readBrowserBackup`): each restorable file of a karstbox backup
// mapped to its native path, what restore leaves out named, and each refusal coded before anything
// is written. Archives are synthesized in the backup's layout (`project-backup.js`) around a real
// accepted-history file; `packages/browser-runtime/harness/test/karstbox-journey.test.ts` restores
// one Chrome built.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { closeStarterHistory, createStarterHistory } from "../src/admitted-starter-history.js";
import {
  BrowserBackupRefusal,
  nativeManifest,
  nativeSessionBytes,
  readBrowserBackup,
} from "../src/browser-backup.js";

const HISTORY =
  "history/host-accepted-history-01/workspace/.karst/state/accepted-history/history.sqlite";
const SQLITE = "sqlite/karst-sqlite-01/data.sqlite";
const ARCHIVE = "/backups/karst-backup-empty.zip";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

let scratch: string;
/** A history file as a browser backup holds one now: this release's format, in WAL. */
let walHistory: Uint8Array;
/** The same history in the rollback journal, the format before browser history moved to WAL. */
let rollbackHistory: Uint8Array;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "karst-browser-backup-"));
  const root = join(scratch, "history");
  await closeStarterHistory(
    root,
    createStarterHistory(root, "ab".repeat(32), `sha256:${"cd".repeat(32)}`),
  );
  rollbackHistory = new Uint8Array(await readFile(join(root, "history.sqlite")));
  const database = new DatabaseSync(join(root, "history.sqlite"));
  database.exec("PRAGMA journal_mode=WAL");
  database.close();
  walHistory = new Uint8Array(await readFile(join(root, "history.sqlite")));
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

interface Archive {
  files: Record<string, Uint8Array>;
  manifest?: Record<string, unknown>;
  /** Zip entries the manifest does not list, or listed ones replaced after listing. */
  entries?: Record<string, Uint8Array | undefined>;
}

/** A backup zip in `project-backup.js`'s layout: the manifest lists every file with its digest. */
function archive({ files, manifest = {}, entries = {} }: Archive): Uint8Array {
  const listed = Object.entries(files).map(([path, bytes]) => ({
    path,
    bytes: bytes.byteLength,
    sha256: sha256(bytes),
  }));
  const zipped: Record<string, Uint8Array> = {
    "karst-backup.json": text(
      JSON.stringify({
        schema: "karst.browser-backup.v1",
        createdAt: "2026-12-07T09:21:12.000Z",
        reason: "download",
        imageVersion: "image",
        sourceCommit: COMMIT,
        starter: "empty",
        formats: {},
        registries: {},
        files: listed,
        unreadable: [],
        excluded: [],
        secrets: false,
        resetPending: false,
        ...manifest,
      }),
    ),
    ...files,
  };
  for (const [path, bytes] of Object.entries(entries)) {
    if (bytes === undefined) delete zipped[path];
    else zipped[path] = bytes;
  }
  return zipSync(zipped);
}

const minimal = (): Record<string, Uint8Array> => ({ [HISTORY]: walHistory });

async function refusal(bytes: Uint8Array): Promise<BrowserBackupRefusal> {
  const error = await readBrowserBackup(bytes, ARCHIVE).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BrowserBackupRefusal);
  const refused = error as BrowserBackupRefusal;
  expect(refused).toMatchObject({ code: "KST_BROWSER_BACKUP_REFUSED", fault: "user" });
  expect(refused.message).toContain("nothing was written");
  return refused;
}

describe("a karstbox backup read for restore", () => {
  it("maps each restorable file to its native path and names what it leaves out", async () => {
    const files = {
      [HISTORY]: walHistory,
      [`${HISTORY}-wal`]: text("history wal"),
      [SQLITE]: text("database"),
      [`${SQLITE}-wal`]: text("database wal"),
      "project.json": text('{"starter":"empty"}'),
      "folders/conversations/index.json": text("{}"),
      "folders/conversations/dev-1.jsonl": text("{}\n"),
      "folders/outcomes/source-targets/k/state.0.json": text("{}"),
      "folders/secrets/.env": text("PUBLIC_SITE=Demo\n"),
      "folders/secrets/deploys.json": text("[]"),
      "folders/pi/host-karstbox/agent-provider.json": text("{}"),
      "folders/pi/host-karstbox/classifier.json": text("{}"),
      "folders/pi/host-karstbox/route.json": text("{}"),
      "folders/pi/host-karstbox/settings.json": text("{}"),
      "folders/library-extensions/x/index.js": text(""),
      "accounts/karst-accounts-01/accounts.sqlite": text("accounts"),
      "unreadable/folders/outcomes/torn.json": text("?"),
    };
    const plan = await readBrowserBackup(
      archive({
        files,
        manifest: {
          unreadable: [
            { path: "unreadable/folders/outcomes/torn.json", reason: "torn" },
            { path: "folders/library-extensions", reason: "held (not copied)" },
          ],
        },
      }),
      ARCHIVE,
    );
    expect(plan.starter).toBe("empty");
    expect(plan.sourceCommit).toBe(COMMIT);
    expect(
      Object.fromEntries(
        plan.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)]),
      ),
    ).toEqual({
      ".karst/state/accepted-history/history.sqlite": new TextDecoder().decode(walHistory),
      ".karst/state/accepted-history/history.sqlite-wal": "history wal",
      ".karst/runtime/sqlite": "database",
      ".karst/runtime/sqlite-wal": "database wal",
      ".karst/state/conversations/index.json": "{}",
      ".karst/state/conversations/dev-1.jsonl": "{}\n",
      ".karst/outcomes/source-targets/k/state.0.json": "{}",
      ".env": "PUBLIC_SITE=Demo\n",
      ".karst/state/secrets/deploys.json": "[]",
      ".karst/state/agent-provider.json": "{}",
      ".karst/state/classifier.json": "{}",
      ".karst/state/route.json": "{}",
    });
    expect(plan.leftOut).toEqual(
      expect.arrayContaining([
        { part: "Pi's own files", paths: ["folders/pi/host-karstbox/settings.json"] },
        {
          part: "library extension builds (rebuilt on demand)",
          paths: ["folders/library-extensions/x/index.js"],
        },
        {
          part: "accounts (the browser's account store)",
          paths: ["accounts/karst-accounts-01/accounts.sqlite"],
        },
        {
          part: "files the browser could not read",
          paths: ["unreadable/folders/outcomes/torn.json", "folders/library-extensions"],
        },
      ]),
    );
    expect(plan.leftOut).toHaveLength(4);
  });

  it("refuses each archive it cannot restore, naming the file and the reason", async () => {
    const cases: readonly [string, Uint8Array, Record<string, unknown>][] = [
      ["archive-unreadable", text("not a zip"), {}],
      ["archive-unreadable", zipSync({ "history.sqlite": walHistory }), {}],
      [
        "schema",
        archive({ files: minimal(), manifest: { schema: "karst.browser-backup.v2" } }),
        {},
      ],
      [
        "file-missing",
        archive({
          files: { ...minimal(), [SQLITE]: text("db") },
          entries: { [SQLITE]: undefined },
        }),
        { file: SQLITE },
      ],
      [
        "file-digest",
        archive({
          files: { ...minimal(), [SQLITE]: text("db") },
          entries: { [SQLITE]: text("DB") },
        }),
        { file: SQLITE },
      ],
      [
        "file-unlisted",
        archive({ files: minimal(), entries: { "folders/secrets/.env": text("A=1\n") } }),
        { file: "folders/secrets/.env" },
      ],
      [
        "file-path",
        archive({ files: { ...minimal(), "folders/outcomes/../../../x": text("x") } }),
        { file: "folders/outcomes/../../../x" },
      ],
      ["history-count", archive({ files: { [SQLITE]: text("db") } }), {}],
      [
        "history-count",
        archive({
          files: { ...minimal(), [HISTORY.replace("-01/", "-02/")]: walHistory },
        }),
        {},
      ],
      [
        "sqlite-count",
        archive({
          files: {
            ...minimal(),
            [SQLITE]: text("db"),
            [SQLITE.replace("-01/", "-02/")]: text("db"),
          },
        }),
        {},
      ],
      [
        "pglite",
        archive({ files: { ...minimal(), "pglite/karst-pglite-01/base/1": text("x") } }),
        { file: "pglite/karst-pglite-01/base/1" },
      ],
      [
        "unreadable-store",
        archive({ files: { ...minimal(), "unreadable/sqlite/karst-sqlite-01/7f": text("x") } }),
        { file: "unreadable/sqlite/karst-sqlite-01/7f" },
      ],
      [
        "history-format",
        archive({ files: { [HISTORY]: rollbackHistory } }),
        { file: HISTORY, sourceCommit: COMMIT },
      ],
      ["starter-missing", archive({ files: minimal(), manifest: { starter: null } }), {}],
      ["reset-pending", archive({ files: minimal(), manifest: { resetPending: true } }), {}],
      // A negative or fractional size is a malformed manifest: it would shrink the size cap's sum.
      ...[-(2 * 1024 ** 3), 1.5].map((bytes): [string, Uint8Array, Record<string, unknown>] => [
        "archive-unreadable",
        archive({
          files: minimal(),
          manifest: {
            files: [
              { path: HISTORY, bytes: walHistory.byteLength, sha256: sha256(walHistory) },
              { path: SQLITE, bytes, sha256: "0".repeat(64) },
            ],
          },
        }),
        {},
      ]),
      [
        "file-digest",
        archive({
          files: { ...minimal(), [SQLITE]: text("db") },
          entries: { [SQLITE]: text("a larger database") },
        }),
        { file: SQLITE },
      ],
      [
        "archive-too-large",
        archive({
          files: minimal(),
          manifest: {
            files: [
              { path: HISTORY, bytes: walHistory.byteLength, sha256: sha256(walHistory) },
              { path: SQLITE, bytes: 2 * 1024 ** 3, sha256: "0".repeat(64) },
            ],
          },
        }),
        {},
      ],
      [
        "wal-unpaired",
        archive({ files: { ...minimal(), [`${SQLITE}-wal`]: text("wal") } }),
        { file: `${SQLITE}-wal` },
      ],
      [
        "wal-unpaired",
        archive({
          files: {
            ...minimal(),
            [SQLITE]: text("db"),
            [`${SQLITE.replace("-01/", "-02/")}-wal`]: text("wal"),
          },
        }),
        { file: `${SQLITE.replace("-01/", "-02/")}-wal` },
      ],
      [
        "file-conflict",
        archive({
          files: {
            ...minimal(),
            "folders/outcomes/a": text("file"),
            "folders/outcomes/a/b": text("in a folder"),
          },
        }),
        { file: "folders/outcomes/a/b" },
      ],
    ];
    for (const [reason, bytes, params] of cases) {
      const refused = await refusal(bytes);
      expect(refused.repair, reason).toEqual({
        id: "use-restorable-backup",
        params: { path: ARCHIVE, reason, ...params },
      });
    }
    const format = await refusal(archive({ files: { [HISTORY]: rollbackHistory } }));
    expect(format.message).toMatch(/journal-mode: 1, this release reads 2/u);
    expect(format.message).toContain(`the Karst release built from ${COMMIT}`);
  });

  it("moves a chat's session header from the browser's /workspace to the project root", () => {
    const header = {
      type: "session",
      version: 3,
      id: "dev-1",
      timestamp: "2026-12-07T09:00:00.000Z",
      cwd: "/workspace",
      parentSession: "/workspace/.karst/state/conversations/dev-0.jsonl",
    };
    const body = '{"type":"message","message":{"role":"user","content":"cwd /workspace"}}\n';
    const moved = new TextDecoder().decode(
      nativeSessionBytes(text(`${JSON.stringify(header)}\n${body}`), "/home/me/app"),
    );
    expect(moved).toBe(
      `${JSON.stringify({
        ...header,
        cwd: "/home/me/app",
        parentSession: "/home/me/app/.karst/state/conversations/dev-0.jsonl",
      })}\n${body}`,
    );
    for (const unchanged of ["not json\n{}", '{"type":"message"}\n'])
      expect(nativeSessionBytes(text(unchanged), "/home/me/app")).toEqual(text(unchanged));
    // Only the header line's bytes change: a BOM, a CRLF and bytes after it that are no UTF-8 stay.
    const tail = new Uint8Array([0x0d, 0x0a, 0xff, 0xfe, 0x0a]);
    const raw = new Uint8Array([0xef, 0xbb, 0xbf, ...text(JSON.stringify(header)), ...tail]);
    expect(nativeSessionBytes(raw, "/home/me/app")).toEqual(
      new Uint8Array([
        0xef,
        0xbb,
        0xbf,
        ...text(
          JSON.stringify({
            ...header,
            cwd: "/home/me/app",
            parentSession: "/home/me/app/.karst/state/conversations/dev-0.jsonl",
          }),
        ),
        ...tail,
      ]),
    );
    // A header that is no UTF-8 is left alone.
    const invalid = new Uint8Array([
      ...text('{"type":"session","cwd":"/workspace","x":"'),
      0xff,
      ...text('"}\n'),
    ]);
    expect(nativeSessionBytes(invalid, "/home/me/app")).toEqual(invalid);
  });

  it("replaces the browser release's overrides with this release's, keeping the project's", () => {
    const json = (value: unknown) => text(JSON.stringify(value));
    const signals = { "@solidjs/signals": "2.0.5" };
    // The browser's release pinned `left` (its starter revision); this release pins `right`.
    const starter = {
      dependencies: { karst: "file:.karst-release/karst.tgz" },
      overrides: { "left@^1.0.0": "1.0.0", ...signals },
    };
    const head = {
      name: "starter",
      dependencies: { karst: "file:.karst-release/karst.tgz", "p-limit": "7.3.2" },
      overrides: {
        "left@^1.0.0": "1.0.0",
        ...signals,
        "chosen@^2.0.0": "2.1.0",
        "kept@^3.0.0": "3.0.0",
      },
    };
    const shell = {
      dependencies: { karst: "0.0.0-dev.gb" },
      overrides: { "right@^4.0.0": "4.0.0", ...signals },
    };
    // The project changed one inherited pin's value: that override is the project's now.
    const changed = { ...head, overrides: { ...head.overrides, "left@^1.0.0": "1.0.1" } };
    const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    expect(parse(nativeManifest(json(head), json(starter), json(shell)))).toEqual({
      name: "starter",
      dependencies: { karst: "0.0.0-dev.gb", "p-limit": "7.3.2" },
      overrides: {
        "right@^4.0.0": "4.0.0",
        ...signals,
        "chosen@^2.0.0": "2.1.0",
        "kept@^3.0.0": "3.0.0",
      },
    });
    // No starter `package.json`: nothing tells the browser release's overrides from the project's.
    expect(() => nativeManifest(json(head), undefined, json(shell))).toThrow(
      /starter revision records no package\.json/u,
    );
    expect(
      Object.keys(
        (parse(nativeManifest(json(changed), json(starter), json(shell))) as { overrides: object })
          .overrides,
      ),
    ).toEqual(["right@^4.0.0", "@solidjs/signals", "left@^1.0.0", "chosen@^2.0.0", "kept@^3.0.0"]);
  });
});
