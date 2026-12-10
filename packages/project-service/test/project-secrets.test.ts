import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256Hex } from "@karst/crypto";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import {
  SECRETS_COMMANDS_PATH,
  parseSecretsReplyV1,
  SECRETS_APPLIED_OUTCOMES,
  type SecretChangeV1,
  type SecretsAppliedV1,
  type SecretsCommandV1,
  type SecretsStatusV1,
} from "@karst/helm/secrets-protocol";

import { nodeProjectSecretsFileSystem } from "../src/node-adapters.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { projectEnvironmentFile, readProjectEnvironment } from "../src/project-env.js";
import {
  createProjectSecretsCommands,
  savedEnvironmentApply,
  type ProjectSecretsCommandsV1,
} from "../src/project-secrets.js";

const SECRET = "s3cr3t-value-never-returned";
const nativeFile = (root: string) =>
  projectEnvironmentFile({ root, karstDirectory: join(root, ".karst") }, "native");

describe("secrets commands", () => {
  let root: string;
  let path: string;
  let commands: ProjectSecretsCommandsV1;
  /** Every reply of the case, checked for values at the end. */
  let replies: unknown[];
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-secrets-"));
    path = join(root, ".env");
    commands = createProjectSecretsCommands({
      file: nativeFile(root),
      fileSystem: nodeProjectSecretsFileSystem,
    });
    replies = [];
  });
  afterEach(async () => {
    for (const reply of replies) expect(JSON.stringify(reply)).not.toContain(SECRET);
    await rm(root, { recursive: true, force: true });
  });
  const run = async (
    command: SecretsCommandV1,
    referenced: readonly string[] = [],
  ): Promise<SecretsStatusV1> => {
    const reply = await commands.run(command, referenced);
    replies.push(reply);
    return reply;
  };
  const refusal = async (
    command: SecretsCommandV1,
  ): Promise<{ code: string; message: string; repair: unknown }> => {
    const error = await commands.run(command, []).then(
      () => {
        throw new Error("not refused");
      },
      (caught: unknown) => caught,
    );
    replies.push(error, (error as Error).message);
    return error as { code: string; message: string; repair: unknown };
  };

  it("sets, replaces and deletes through .env, keeping comments, blank lines and CRLF", async () => {
    const original = "# provider keys\r\nFOO=one\r\n\r\n  # indented note\nBAR='two'\nTAIL=three";
    await writeFile(path, original);
    // Wider than a umask leaves a created file, so only an exact chmod keeps it.
    await chmod(path, 0o666);
    let status = await run({ kind: "status" }, ["BAR", "NEW_KEY", "FOO"]);
    expect(status).toEqual({
      revision: 1,
      outcome: "status",
      digest: sha256Hex(original),
      names: ["FOO", "BAR", "TAIL"],
      values: [],
      missing: ["NEW_KEY"],
      malformed: [],
    });

    status = await run(
      {
        kind: "set",
        basis: status.digest,
        changes: [
          { name: "FOO", value: SECRET },
          { name: "BAR", remove: true },
          { name: "NEW_KEY", value: " padded " },
        ],
      },
      ["BAR", "NEW_KEY", "FOO"],
    );
    const written = `# provider keys\r\nFOO=${SECRET}\r\n\r\n  # indented note\nTAIL=three\nNEW_KEY=" padded "\n`;
    expect(await readFile(path, "utf8")).toBe(written);
    expect(status).toEqual({
      revision: 1,
      outcome: "status",
      digest: sha256Hex(written),
      names: ["FOO", "TAIL", "NEW_KEY"],
      values: [],
      missing: ["BAR"],
      malformed: [],
    });
    // The launcher reads exactly the values set; the mode of the replaced file is kept.
    expect(await readProjectEnvironment(path)).toEqual({
      FOO: SECRET,
      TAIL: "three",
      NEW_KEY: " padded ",
    });
    expect((await lstat(path)).mode & 0o777).toBe(0o666);
    expect((await readdir(root)).sort()).toEqual([".env", ".karst"]);
    expect(await readdir(join(root, ".karst"))).toEqual([]);
  });

  it("creates an absent file as 0600 from the digest of no bytes, and quotes what a bare value cannot hold", async () => {
    const status = await run({ kind: "status" }, ["API_KEY"]);
    expect(status).toMatchObject({ digest: sha256Hex(""), names: [], missing: ["API_KEY"] });
    const values = {
      API_KEY: SECRET,
      EMPTY: "",
      HASH: "a#b c",
      QUOTED: '"x"',
      SINGLE: "'",
      TABBED: "\tx",
    };
    const after = await run(
      {
        kind: "set",
        basis: status.digest,
        changes: Object.entries(values).map(([name, value]) => ({ name, value })),
      },
      ["API_KEY"],
    );
    expect(after).toMatchObject({ names: Object.keys(values), missing: [] });
    expect(await readFile(path, "utf8")).toBe(
      `API_KEY=${SECRET}\nEMPTY=\nHASH=a#b c\nQUOTED=""x""\nSINGLE="'"\nTABBED="\tx"\n`,
    );
    expect(await readProjectEnvironment(path)).toEqual(values);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
  });

  it("refuses a stale basis, bad names and values, and a malformed file, writing nothing", async () => {
    const original = "FOO=one\n";
    await writeFile(path, original);
    const basis = sha256Hex(original);
    expect(
      await refusal({
        kind: "set",
        basis: sha256Hex(""),
        changes: [{ name: "FOO", value: SECRET }],
      }),
    ).toMatchObject({
      code: "KST_ENV_FILE_CHANGED_ON_DISK",
      repair: { id: "reload-project-env", params: { path } },
    });
    const cases: readonly [SecretsCommandV1, string, string?][] = [
      [
        {
          kind: "set",
          basis,
          changes: [
            { name: "BAR", value: "ok" },
            { name: `${SECRET}=x`, value: "v" },
          ],
        },
        "invalid-name",
        "1",
      ],
      [
        { kind: "set", basis, changes: [{ name: "BAR", value: `${SECRET}\nX=1` }] },
        "unrepresentable-value",
        "0",
      ],
      [
        { kind: "set", basis, changes: [{ name: "BAR", value: `${SECRET}\r` }] },
        "unrepresentable-value",
        "0",
      ],
      [
        { kind: "set", basis, changes: [{ name: "BAR", value: `${SECRET}\0` }] },
        "unrepresentable-value",
        "0",
      ],
      [
        { kind: "set", basis, changes: [{ name: "BAR", value: "\ud800" }] },
        "unrepresentable-value",
        "0",
      ],
      [
        {
          kind: "set",
          basis,
          changes: [
            { name: "FOO", value: SECRET },
            { name: "FOO", remove: true },
          ],
        },
        "duplicate-name",
        "1",
      ],
      [{ kind: "set", basis, changes: [{ name: "MISSING", remove: true }] }, "unknown-name", "0"],
    ];
    for (const [command, reason, change] of cases) {
      expect(await refusal(command)).toMatchObject({
        code: "KST_SECRET_CHANGE_INVALID",
        repair: { id: "revise-secret-change", params: { path, reason, change } },
      });
    }
    expect(await readFile(path, "utf8")).toBe(original);

    const malformed = `FOO=one\nexport TOKEN=${SECRET}\n`;
    await writeFile(path, malformed);
    expect(await run({ kind: "status" })).toMatchObject({
      names: ["FOO"],
      malformed: [{ line: 2, reason: "invalid-name" }],
    });
    expect(
      await refusal({
        kind: "set",
        basis: sha256Hex(malformed),
        changes: [{ name: "FOO", value: "two" }],
      }),
    ).toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      repair: { params: { path, line: "2", reason: "invalid-name" } },
    });
    expect(await readFile(path, "utf8")).toBe(malformed);

    // A symbolic link is read, but a rename would replace the link, not the file it names.
    await rm(path);
    await writeFile(join(root, "target.env"), original);
    await symlink(join(root, "target.env"), path);
    expect(await run({ kind: "status" })).toMatchObject({ names: ["FOO"], digest: basis });
    expect(
      await refusal({ kind: "set", basis, changes: [{ name: "FOO", value: "two" }] }),
    ).toMatchObject({
      code: "KST_SECRET_CHANGE_INVALID",
      repair: { params: { path, reason: "not-regular-file" } },
    });
    expect(await readFile(join(root, "target.env"), "utf8")).toBe(original);
  });

  it("writes the replacement under the gitignored .karst directory, never beside .env", async () => {
    const created: string[] = [];
    commands = createProjectSecretsCommands({
      file: nativeFile(root),
      fileSystem: {
        ...nodeProjectSecretsFileSystem,
        writeFile: async (target, data, options) => {
          created.push(target);
          await nodeProjectSecretsFileSystem.writeFile(target, data, options);
        },
        rename: async () => {
          throw Object.assign(new Error("crash before rename"), { code: "EIO" });
        },
      },
    });
    await expect(
      commands.run(
        { kind: "set", basis: sha256Hex(""), changes: [{ name: "API_KEY", value: SECRET }] },
        [],
      ),
    ).rejects.toThrow("crash before rename");
    expect(created).toHaveLength(1);
    expect(dirname(created[0]!)).toBe(join(root, ".karst"));
    expect(await readdir(root)).toEqual([".karst"]);
  });

  it("refuses a reserved name at save without echoing it, and a reserved or non-UTF-8 line in the file", async () => {
    expect(
      await refusal({
        kind: "set",
        basis: sha256Hex(""),
        changes: [{ name: "PGP_SIGNING_KEY", value: SECRET }],
      }),
    ).toMatchObject({
      code: "KST_SECRET_CHANGE_INVALID",
      repair: { params: { path, reason: "reserved-name", change: "0" } },
    });
    expect(replies.at(-1)).not.toContain("PGP_SIGNING_KEY");
    await writeFile(path, "A=1\nPG_FOO=x\n");
    expect(await run({ kind: "status" })).toMatchObject({
      names: ["A"],
      malformed: [{ line: 2, reason: "reserved-name" }],
    });
    expect(
      await refusal({
        kind: "set",
        basis: sha256Hex("A=1\nPG_FOO=x\n"),
        changes: [{ name: "A", value: "2" }],
      }),
    ).toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      repair: { params: { path, line: "2", reason: "reserved-name" } },
    });

    // The digest is of the raw bytes; the undecodable line is reported, and a save rewrites nothing.
    const bytes = Buffer.concat([Buffer.from("A=1\nB="), Buffer.from([0xff]), Buffer.from("\n")]);
    await writeFile(path, bytes);
    const status = await run({ kind: "status" });
    expect(status).toMatchObject({
      digest: sha256Hex(bytes),
      names: ["A"],
      malformed: [{ line: 2, reason: "invalid-utf8" }],
    });
    expect(
      await refusal({ kind: "set", basis: status.digest, changes: [{ name: "A", value: "2" }] }),
    ).toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      repair: { params: { path, line: "2", reason: "invalid-utf8" } },
    });
    expect(Buffer.compare(await readFile(path), bytes)).toBe(0);
  });

  it("refuses status and set on a .env directory as not-regular-file", async () => {
    await mkdir(path);
    for (const command of [
      { kind: "status" },
      { kind: "set", basis: sha256Hex(""), changes: [{ name: "A", value: "1" }] },
    ] as const) {
      expect(await refusal(command)).toMatchObject({
        code: "KST_SECRET_CHANGE_INVALID",
        repair: { params: { path, reason: "not-regular-file" } },
      });
    }
  });

  it("answers the values of PUBLIC_ names only, in file order", async () => {
    await writeFile(
      path,
      `PUBLIC_DOCS_URL=https://docs.example\nAPI_KEY=${SECRET}\nPUBLICKEY=${SECRET}\npublic_lower=${SECRET}\n`,
    );
    const status = await run({ kind: "status" });
    const after = await run({
      kind: "set",
      basis: status.digest,
      changes: [{ name: "PUBLIC_EMPTY", value: "" }],
    });
    expect(after).toMatchObject({
      names: ["PUBLIC_DOCS_URL", "API_KEY", "PUBLICKEY", "public_lower", "PUBLIC_EMPTY"],
      values: [
        { name: "PUBLIC_DOCS_URL", value: "https://docs.example" },
        { name: "PUBLIC_EMPTY", value: "" },
      ],
    });
    expect(parseSecretsReplyV1(JSON.parse(JSON.stringify(after)))).toEqual(after);
  });

  it("keeps karstbox's file and its temporary file in the storage-backed folder, which keeps no modes", async () => {
    const file = projectEnvironmentFile(
      { root, karstDirectory: join(root, ".karst") },
      "browser-runtime",
    );
    const folder = join(root, ".karst", "state", "secrets");
    expect(file).toEqual({
      path: join(folder, ".env"),
      temporaryDirectory: folder,
      keepsModes: false,
    });
    const created: string[] = [];
    commands = createProjectSecretsCommands({
      file,
      fileSystem: {
        ...nodeProjectSecretsFileSystem,
        writeFile: async (target, data, options) => {
          created.push(target);
          await nodeProjectSecretsFileSystem.writeFile(target, data, options);
        },
        // As browser-node answers a folder mount, which has no modes.
        chmod: async () => {
          throw Object.assign(new Error("chmod"), { code: "ENOTSUP" });
        },
      },
    });
    const status = await run({ kind: "status" }, ["API_KEY"]);
    const after = await run(
      {
        kind: "set",
        basis: status.digest,
        changes: [
          { name: "API_KEY", value: SECRET },
          { name: "PUBLIC_SITE", value: "Demo" },
        ],
      },
      ["API_KEY"],
    );
    expect(after).toMatchObject({
      names: ["API_KEY", "PUBLIC_SITE"],
      values: [{ name: "PUBLIC_SITE", value: "Demo" }],
      missing: [],
    });
    expect(created.map((target) => dirname(target))).toEqual([folder]);
    expect(await readdir(folder)).toEqual([".env"]);
    expect(await readdir(root)).toEqual([".karst"]);
    // The next launch reads the folder's file.
    expect(await readProjectEnvironment(file.path)).toEqual({
      API_KEY: SECRET,
      PUBLIC_SITE: "Demo",
    });
  });

  it("runs saves one at a time, so the second save on one basis is refused", async () => {
    const basis = (await run({ kind: "status" })).digest;
    const results = await Promise.allSettled([
      commands.run({ kind: "set", basis, changes: [{ name: "A", value: "1" }] }, []),
      commands.run({ kind: "set", basis, changes: [{ name: "B", value: "2" }] }, []),
    ]);
    expect(results[0]).toMatchObject({ status: "fulfilled", value: { names: ["A"] } });
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: { code: "KST_ENV_FILE_CHANGED_ON_DISK" },
    });
    expect(await readFile(path, "utf8")).toBe("A=1\n");
  });

  describe("applying a save", () => {
    const FAILED: SecretsAppliedV1 = {
      outcome: "failed",
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "initialization-threw",
    };
    const OUTCOMES: readonly SecretsAppliedV1[] = [
      ...SECRETS_APPLIED_OUTCOMES.filter((outcome) => outcome !== "failed").map((outcome) => ({
        outcome,
      })),
      FAILED,
      { outcome: "failed", code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", reason: "host-lost" },
    ];

    it("answers each outcome of the apply on the save's reply, with the file saved in every case", async () => {
      await writeFile(path, "# keys\nKEPT=kept\n");
      const applies: Readonly<Record<string, string>>[] = [];
      let next = 0;
      commands = createProjectSecretsCommands({
        file: nativeFile(root),
        fileSystem: nodeProjectSecretsFileSystem,
        apply: async (environment) => {
          // The file is replaced before the apply sees its entries.
          expect(await readProjectEnvironment(path)).toEqual(environment);
          applies.push(environment);
          return OUTCOMES[next++]!;
        },
      });
      // A status applies nothing and carries no outcome.
      let status = await run({ kind: "status" });
      expect(status).not.toHaveProperty("applied");
      for (const [index, expected] of OUTCOMES.entries()) {
        status = await run({
          kind: "set",
          basis: status.digest,
          changes: [{ name: "API_KEY", value: `${SECRET}-${String(index)}` }],
        });
        expect(status.applied).toEqual(expected);
        // The reply is one the panel's parser admits.
        expect(parseSecretsReplyV1(JSON.parse(JSON.stringify(status)))).toEqual(status);
        expect(status.names).toEqual(["KEPT", "API_KEY"]);
        // Every entry of the file in file order, not only the changed one.
        expect(Object.entries(applies[index]!)).toEqual([
          ["KEPT", "kept"],
          ["API_KEY", `${SECRET}-${String(index)}`],
        ]);
        expect(await readFile(path, "utf8")).toBe(
          `# keys\nKEPT=kept\nAPI_KEY=${SECRET}-${String(index)}\n`,
        );
      }
      expect(applies).toHaveLength(OUTCOMES.length);
      expect(new Set(OUTCOMES.map((applied) => applied.outcome))).toEqual(
        new Set(SECRETS_APPLIED_OUTCOMES),
      );
    });

    it("applies nothing for a refused save, and runs each save's apply before the next save", async () => {
      const order: string[] = [];
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      commands = createProjectSecretsCommands({
        file: nativeFile(root),
        fileSystem: nodeProjectSecretsFileSystem,
        apply: async (environment) => {
          order.push(`apply ${Object.keys(environment).join(",")}`);
          await held;
          order.push("applied");
          return { outcome: "in-place" };
        },
      });
      const basis = (await run({ kind: "status" })).digest;
      const stale = "0".repeat(64);
      const first = commands.run({ kind: "set", basis, changes: [{ name: "A", value: "1" }] }, []);
      // Queued behind the first save and its apply: its stale basis is refused with no apply.
      const refused = commands
        .run({ kind: "set", basis: stale, changes: [{ name: "B", value: "2" }] }, [])
        .then(
          () => "saved",
          (error: { code?: string }) => {
            order.push(`refused ${String(error.code)}`);
            return "refused";
          },
        );
      await expect.poll(() => order).toEqual(["apply A"]);
      release();
      expect((await first).applied).toEqual({ outcome: "in-place" });
      expect(await refused).toBe("refused");
      expect(order).toEqual(["apply A", "applied", "refused KST_ENV_FILE_CHANGED_ON_DISK"]);
      expect(await readFile(path, "utf8")).toBe("A=1\n");
    });

    it("asks for a restart when no app runs and the save changed a name only a restart applies", async () => {
      // The service read such a name at its own start (auth opens once): the app's next launch
      // does not read it again, so "reads it when it starts" would be wrong.
      await writeFile(path, "KARST_AUTH_SMTP_PASSWORD=old\nTZ=UTC\n");
      commands = createProjectSecretsCommands({
        file: nativeFile(root),
        fileSystem: nodeProjectSecretsFileSystem,
        apply: async () => ({ outcome: "not-running" }),
      });
      let status = await run({ kind: "status" });
      const set = async (changes: readonly SecretChangeV1[]) => {
        status = await run({ kind: "set", basis: status.digest, changes });
        return status.applied;
      };
      // An ordinary name beside unchanged restart-only ones: the next launch reads the file.
      expect(await set([{ name: "API_KEY", value: SECRET }])).toEqual({ outcome: "not-running" });
      // A restart-only name saved with the value it has is no change.
      expect(await set([{ name: "TZ", value: "UTC" }])).toEqual({ outcome: "not-running" });
      // Changed, added and removed.
      for (const changes of [
        [{ name: "KARST_AUTH_SMTP_PASSWORD", value: SECRET }],
        [
          { name: "API_KEY", value: `${SECRET}-2` },
          { name: "NODE_OPTIONS", value: "--no-warnings" },
        ],
        [{ name: "TZ", remove: true }],
      ] as const)
        expect(await set(changes)).toEqual({ outcome: "restart-required" });
      expect(await readFile(path, "utf8")).toBe(
        `KARST_AUTH_SMTP_PASSWORD=${SECRET}\nAPI_KEY=${SECRET}-2\nNODE_OPTIONS=--no-warnings\n`,
      );
    });
  });

  describe("the apply of a saved environment", () => {
    /** A service whose live process holds `held` and whose served record carries `record.pages`. */
    const service = () => {
      const state = {
        record: { pages: "one" } as { pages: string } | null,
        held: "one" as string | undefined,
        applied: { outcome: "in-place" } as SecretsAppliedV1,
        promotion: { active: true } as { active: true } | { active: false; code: string },
        promoted: 0,
        applyThrows: undefined as Error | undefined,
      };
      const apply = savedEnvironmentApply<{ pages: string }>({
        served: () => state.record,
        apply: async (environment) => {
          if (state.applyThrows !== undefined) throw state.applyThrows;
          // The live process takes the values of an apply that reached it.
          if (["in-place", "generation", "no-server-code"].includes(state.applied.outcome))
            state.held = environment.PUBLIC_SITE;
          return state.applied;
        },
        pagesStale: (record) => state.held !== undefined && state.held !== record.pages,
        promote: async (record) => {
          state.promoted += 1;
          expect(record).toBe(state.record);
          if (state.promotion.active) state.record = { pages: state.held! };
          return state.promotion;
        },
      });
      return { state, apply };
    };

    it("promotes the served record whenever the process holds public values the record lacks", async () => {
      const { state, apply } = service();
      // No public value moved: nothing is promoted.
      expect(await apply({ PUBLIC_SITE: "one", API_KEY: SECRET })).toEqual({ outcome: "in-place" });
      expect(state.promoted).toBe(0);
      expect(await apply({ PUBLIC_SITE: "two" })).toEqual({ outcome: "in-place" });
      expect([state.promoted, state.record]).toEqual([1, { pages: "two" }]);

      // A held promotion: the server runs on the value and the pages were not told.
      state.promotion = { active: false, code: "KST_EMPTY_INSERT" };
      expect(await apply({ PUBLIC_SITE: "three" })).toEqual({
        outcome: "failed",
        code: "KST_EMPTY_INSERT",
        reason: "pages-not-updated",
      });
      expect([state.promoted, state.record]).toEqual([2, { pages: "two" }]);
      // A code that is not one never crosses as written.
      state.promotion = { active: false, code: "promotion held: PUBLIC_SITE=three" };
      expect(await apply({ PUBLIC_SITE: "three" })).toEqual({
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "pages-not-updated",
      });
      // The next save changes nothing for the process, which already holds the file; the pages
      // still get the values.
      state.promotion = { active: true };
      expect(await apply({ PUBLIC_SITE: "three", API_KEY: SECRET })).toEqual({
        outcome: "in-place",
      });
      expect([state.promoted, state.record]).toEqual([4, { pages: "three" }]);
      // So does a save whose own apply asks for a restart or fails: its answer stands.
      state.held = "four";
      state.applied = { outcome: "restart-required" };
      expect(await apply({ PUBLIC_SITE: "four", TZ: "UTC" })).toEqual(state.applied);
      expect([state.promoted, state.record]).toEqual([5, { pages: "four" }]);
      state.held = "five";
      state.applied = {
        outcome: "failed",
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        reason: "activation-failed",
      };
      state.promotion = { active: false, code: "KST_EMPTY_INSERT" };
      expect(await apply({ PUBLIC_SITE: "five" })).toEqual(state.applied);
      expect(state.promoted).toBe(6);
    });

    it("promotes nothing without a served record, for a process that is gone, or once the record moved", async () => {
      const { state, apply } = service();
      state.record = null;
      expect(await apply({ PUBLIC_SITE: "two" })).toEqual({ outcome: "in-place" });
      state.record = { pages: "one" };
      state.applied = { outcome: "not-running" };
      state.held = undefined;
      expect(await apply({ PUBLIC_SITE: "two" })).toEqual({ outcome: "not-running" });
      // A delivery replaced the served record while the apply ran: its promotion carries the values.
      const moved = service();
      const applyMoved = savedEnvironmentApply<{ pages: string }>({
        served: () => moved.state.record,
        apply: async () => {
          moved.state.record = { pages: "one" };
          moved.state.held = "two";
          return { outcome: "generation" };
        },
        pagesStale: () => true,
        promote: async () => {
          moved.state.promoted += 1;
          return { active: true };
        },
      });
      expect(await applyMoved({ PUBLIC_SITE: "two" })).toEqual({ outcome: "generation" });
      expect([state.promoted, moved.state.promoted]).toEqual([0, 0]);
    });

    it("answers a thrown error as a code and a reason token, never its message", async () => {
      const { state, apply } = service();
      state.applyThrows = new Error(`cannot apply API_KEY=${SECRET}`);
      const answer = await apply({ API_KEY: SECRET });
      expect(answer).toEqual({
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "apply-failed",
      });
      state.applyThrows = undefined;
      const promotionThrows = savedEnvironmentApply<{ pages: string }>({
        served: () => state.record,
        apply: async () => ({ outcome: "in-place" }),
        pagesStale: () => true,
        promote: async () => {
          throw new Error(`cannot promote PUBLIC_SITE=${SECRET}`);
        },
      });
      expect(await promotionThrows({ PUBLIC_SITE: SECRET })).toEqual(answer);
      expect(JSON.stringify(answer)).not.toContain(SECRET);
    });
  });
});

describe("secrets route", () => {
  const origin = "http://127.0.0.1:3000";
  const clientId = `pbc1_${"a".repeat(32)}` as const;
  const bytes = (value: string) => new TextEncoder().encode(value);
  const shell = new ProjectShellAssets({
    javascript: bytes("shell js"),
    stylesheet: bytes("shell css"),
    uiStylesheet: bytes("panel css"),
    graphJavascript: bytes("export class Graph {}"),
    highlighterJavascript: bytes("highlight js"),
    sansFontLatin: new Uint8Array([1]),
    sansFontLatinExt: new Uint8Array([2]),
    programRuntimeJavascript: bytes("program runtime js"),
  });
  function fixture(port: ProjectSecretsCommandsV1 | undefined) {
    const gateway = createAuthoringGateway({
      events: createAuthoringEvents(() => undefined),
      browserOrigin: `${origin}/`,
      shell,
      mintClientId: () => clientId,
      secrets: () => port,
    });
    const ready = gateway.handle(
      new Request(`${origin}/`, {
        headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
      }),
    );
    return async (value: unknown, headers: Record<string, string> = {}, withOrigin = true) => {
      await ready;
      return gateway.handle(
        new Request(`${origin}${SECRETS_COMMANDS_PATH}`, {
          method: "POST",
          body: JSON.stringify(value),
          headers: {
            host: "127.0.0.1:3000",
            ...(withOrigin ? { origin } : {}),
            [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
            "content-type": "application/json",
            ...headers,
          },
        }),
      );
    };
  }

  it("answers 404 without a port and guards origin, client and shape before the port", async () => {
    expect((await fixture(undefined)({ kind: "status" })).status).toBe(404);
    const commands: SecretsCommandV1[] = [];
    const post = fixture({
      run: async (command) => {
        commands.push(command);
        throw new Error("unreached");
      },
    });
    expect((await post({ kind: "status" }, { origin: "http://evil.test" })).status).toBe(403);
    expect((await post({ kind: "status" }, {}, false)).status).toBe(403);
    expect(
      (
        await post(
          { kind: "status" },
          { [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${"b".repeat(32)}` },
        )
      ).status,
    ).toBe(403);
    for (const body of [
      { kind: "status", extra: 1 },
      { kind: "set", basis: "x", changes: [{ name: "A", value: "1" }] },
      { kind: "set", basis: "a".repeat(64), changes: [] },
      { kind: "set", basis: "a".repeat(64), changes: [{ name: "A" }] },
      { kind: "set", basis: "a".repeat(64), changes: [{ name: "A", value: 1 }] },
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(parseSecretsReplyV1(await response.json())).toMatchObject({ outcome: "refused" });
    }
    expect(commands).toEqual([]);
  });

  it("answers names only, with no active release nothing is missing, and a coded refusal is 409", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-secrets-route-"));
    try {
      const post = fixture(
        createProjectSecretsCommands({
          file: nativeFile(root),
          fileSystem: nodeProjectSecretsFileSystem,
        }),
      );
      const first = await post({ kind: "status" });
      expect(first.status).toBe(200);
      const status = parseSecretsReplyV1(await first.json()) as SecretsStatusV1;
      expect(status).toEqual({
        revision: 1,
        outcome: "status",
        digest: sha256Hex(""),
        names: [],
        values: [],
        missing: [],
        malformed: [],
      });
      const saved = await post({
        kind: "set",
        basis: status.digest,
        changes: [{ name: "API_KEY", value: SECRET }],
      });
      const text = await saved.text();
      expect(saved.status).toBe(200);
      expect(text).not.toContain(SECRET);
      expect(parseSecretsReplyV1(JSON.parse(text))).toMatchObject({
        outcome: "status",
        names: ["API_KEY"],
      });
      const stale = await post({
        kind: "set",
        basis: status.digest,
        changes: [{ name: "API_KEY", value: SECRET }],
      });
      const staleText = await stale.text();
      expect(stale.status).toBe(409);
      expect(staleText).not.toContain(SECRET);
      expect(parseSecretsReplyV1(JSON.parse(staleText))).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_ENV_FILE_CHANGED_ON_DISK" }],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("answers 200 with how the save reached the app, a failed apply included, and never a value", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-secrets-route-"));
    try {
      const outcomes: SecretsAppliedV1[] = [
        { outcome: "restart-required" },
        { outcome: "failed", code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", reason: "host-lost" },
      ];
      const post = fixture(
        createProjectSecretsCommands({
          file: nativeFile(root),
          fileSystem: nodeProjectSecretsFileSystem,
          apply: async () => outcomes.shift()!,
        }),
      );
      let basis = sha256Hex("");
      for (const [name, applied] of [
        ["NODE_OPTIONS", { outcome: "restart-required" }],
        [
          "API_KEY",
          { outcome: "failed", code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN", reason: "host-lost" },
        ],
      ] as const) {
        const saved = await post({ kind: "set", basis, changes: [{ name, value: SECRET }] });
        const text = await saved.text();
        // A failed apply is not a refused save.
        expect(saved.status, text).toBe(200);
        expect(text).not.toContain(SECRET);
        const reply = parseSecretsReplyV1(JSON.parse(text)) as SecretsStatusV1;
        expect(reply.applied).toEqual(applied);
        basis = reply.digest;
      }
      expect(await readProjectEnvironment(join(root, ".env"))).toEqual({
        NODE_OPTIONS: SECRET,
        API_KEY: SECRET,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
