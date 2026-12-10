// The project `.env` grammar and its KST_ENV_FILE_LINE_INVALID refusal.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  isProjectEnvName,
  parseProjectEnv,
  parseProjectEnvBytes,
  projectEnvNameNeedsRestart,
  readProjectEnvironment,
} from "../src/project-env.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("project .env", () => {
  it("parses entries, comments and blanks, keeping every line's exact text", () => {
    const text = [
      "# provider secrets",
      "PLAIN=value with spaces  ",
      "  SPACED = padded ",
      'DOUBLE="quoted # not a comment"',
      "SINGLE='a=b'",
      "EMPTY=",
      "HASH=abc#def",
      "",
      "CRLF=windows\r",
      "",
    ].join("\n");
    const lines = parseProjectEnv(text);
    expect(lines.map((line) => line.text).join("\n")).toBe(text);
    expect(
      lines.map((line) =>
        line.kind === "entry" ? [line.line, line.name, line.value] : [line.line, line.kind],
      ),
    ).toEqual([
      [1, "comment"],
      [2, "PLAIN", "value with spaces"],
      [3, "SPACED", "padded"],
      [4, "DOUBLE", "quoted # not a comment"],
      [5, "SINGLE", "a=b"],
      [6, "EMPTY", ""],
      [7, "HASH", "abc#def"],
      [8, "blank"],
      [9, "CRLF", "windows"],
      [10, "blank"],
    ]);
  });

  it.each([
    ["no-equals", "JUST_A_VALUE"],
    ["invalid-name", "export NAME=value"],
    ["invalid-name", "1NAME=value"],
    ["invalid-name", "=value"],
    ["invalid-name", `${"N".repeat(257)}=value`],
    ["reserved-name", "PG_FOO=x"],
    ["reserved-name", "PGPASSWORD=x"],
    ["reserved-name", "DATABASE_URL=x"],
    ["unterminated-quote", 'NAME="open'],
    ["unterminated-quote", "NAME='"],
    ["nul-character", "NAME=a\0b"],
    ["duplicate-name", "FIRST=again"],
  ] as const)("marks %s: %j", (reason, line) => {
    expect(parseProjectEnv(`FIRST=1\n${line}\n`)[1]).toEqual({
      kind: "malformed",
      line: 2,
      text: line,
      reason,
    });
  });

  it("settable names: the grammar, at most 256 characters, not reserved", () => {
    expect(["A", "_x", "N".repeat(256), "ZERO", "DATABASE_URL_EXTRA"].every(isProjectEnvName)).toBe(
      true,
    );
    expect(
      ["x-api-key", "1A", "", "N".repeat(257), "PG", "PGP_SIGNING_KEY", "DATABASE_URL"].some(
        isProjectEnvName,
      ),
    ).toBe(false);
  });

  it("names read only when a process starts, and Karst's own, need a restart; every other name applies live", () => {
    const restart = [
      "KARST_AUTH_SMTP_PASSWORD",
      "KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET",
      "KARST_RUNTIME_PROFILE",
      "NODE_OPTIONS",
      "NODE_EXTRA_CA_CERTS",
      "NODE_PG_FORCE_NATIVE",
      "UV_THREADPOOL_SIZE",
      "TZ",
      "LANG",
      "LC_ALL",
      "https_proxy",
      "NO_PROXY",
      "SSL_CERT_FILE",
      "ESBUILD_BINARY_PATH",
      "STORAGE_SWEEP_INTERVAL_MS",
    ];
    expect(restart.filter((name) => !projectEnvNameNeedsRestart(name))).toEqual([]);
    const live = ["STRIPE_KEY", "PUBLIC_DOCS_URL", "NODE_ENV", "TZDATA", "LANGUAGE", "MY_NODE_ID"];
    expect(live.filter(projectEnvNameNeedsRestart)).toEqual([]);
  });

  it("marks lines that are not UTF-8 invalid-utf8 and parses the rest; a valid file keeps every byte, BOM included", () => {
    const bytes = Buffer.concat([
      Buffer.from("A=1\nB="),
      Buffer.from([0xff, 0xfe]),
      Buffer.from("\nC=3\n\u00e9=4\n"),
    ]);
    expect(
      parseProjectEnvBytes(bytes).map((line) =>
        line.kind === "malformed" ? [line.line, line.reason] : [line.line, line.kind],
      ),
    ).toEqual([
      [1, "entry"],
      [2, "invalid-utf8"],
      [3, "entry"],
      [4, "invalid-name"],
      [5, "blank"],
    ]);
    const text = "\ufeff# keys\nA=\u00e9\u{1f511}\n";
    const lines = parseProjectEnvBytes(new TextEncoder().encode(text));
    expect(lines.map((line) => line.text).join("\n")).toBe(text);
    expect(lines[1]).toMatchObject({ kind: "entry", name: "A", value: "\u00e9\u{1f511}" });
  });

  it("refuses a reserved name and invalid UTF-8 at launch, naming the line", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-project-env-"));
    roots.push(root);
    await writeFile(join(root, ".env"), "A=1\nPG_FOO=x\n");
    await expect(readProjectEnvironment(join(root, ".env"))).rejects.toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      repair: { params: { line: "2", reason: "reserved-name" } },
    });
    await writeFile(
      join(root, ".env"),
      Buffer.concat([Buffer.from("A=1\n# ok\nB="), Buffer.from([0xc3, 0x28]), Buffer.from("\n")]),
    );
    await expect(readProjectEnvironment(join(root, ".env"))).rejects.toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      repair: { params: { line: "3", reason: "invalid-utf8" } },
    });
  });

  it("reads none when the file is absent, and refuses the first malformed line without its text", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-project-env-"));
    roots.push(root);
    await expect(readProjectEnvironment(join(root, ".env"))).resolves.toEqual({});
    await writeFile(join(root, ".env"), "A=1\n__proto__=2\n");
    const values = await readProjectEnvironment(join(root, ".env"));
    expect(Object.keys(values)).toEqual(["A", "__proto__"]);
    expect(Object.getPrototypeOf(values)).toBe(Object.prototype);

    const secret = "sk-unquoted-secret";
    await writeFile(join(root, ".env"), `# keys\nA=1\n${secret}\nB="${secret}\n`);
    const refused = await readProjectEnvironment(join(root, ".env")).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isProjectDiagnosticError(refused)).toBe(true);
    expect(refused).toMatchObject({
      code: "KST_ENV_FILE_LINE_INVALID",
      fault: "user",
      repair: {
        id: "fix-project-env-file",
        params: { path: join(root, ".env"), line: "3", reason: "no-equals" },
      },
    });
    expect((refused as Error).message).toContain(`${join(root, ".env")} line 3 `);
    expect(JSON.stringify(refused)).not.toContain(secret);
    expect((refused as Error).message).not.toContain(secret);
  });
});
