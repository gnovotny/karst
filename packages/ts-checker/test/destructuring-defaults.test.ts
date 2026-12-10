import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { TSRS_EXECUTABLE } from "./installed-checker-fixture";

const run = promisify(execFile);

// #975: keep the installed compiler's real verdict and the taught alternatives
// observable. When the nested upstream fix lands, update the pin and this check;
// the unannotated implicit-any diagnostic is intentional and should remain.
it("distinguishes the nested default regression from untyped parameters and checks the workarounds", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-destructuring-defaults-"));
  try {
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          types: [],
          declaration: true,
          emitDeclarationOnly: true,
          noEmitOnError: false,
        },
        files: ["input.ts"],
      }),
    );
    await writeFile(
      join(root, "input.ts"),
      [
        "interface Inner { b?: number }",
        "interface Outer { inner?: Inner }",
        "export function untyped({ limit } = {}) { return limit; }",
        "export function nested({ inner: { b } = {} }: Outer) { return b; }",
        "export function annotated({ limit }: { limit?: number } = {}) { return limit; }",
        "export function body({ inner = {} }: Outer) { const { b } = inner; return b; }",
        "",
      ].join("\n"),
    );
    const result = await run(TSRS_EXECUTABLE, ["-p", root, "--pretty", "false"], {
      cwd: root,
    }).then(
      (value) => ({ status: 0, stdout: value.stdout }),
      (error: { code: number; stdout: string }) => ({ status: error.code, stdout: error.stdout }),
    );
    expect(result.status).toBe(2);
    expect(result.stdout.trim().split("\n")).toEqual([
      "input.ts(3,27): error TS7031: Binding element 'limit' implicitly has an 'any' type.",
      "input.ts(4,35): error TS7031: Binding element 'b' implicitly has an 'any' type.",
    ]);
    const declarations = await readFile(join(root, "input.d.ts"), "utf8");
    expect(declarations).toContain("nested({ inner: { b } }: Outer): number | undefined;");
    expect(declarations).toMatch(
      /export declare function annotated\(\{ limit \}\?: \{\s+limit\?: number;\s+\}\): number \| undefined;/u,
    );
    expect(declarations).toContain("body({ inner }: Outer): number | undefined;");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
