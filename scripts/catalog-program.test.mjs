import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import * as ts from "@typescript/typescript6";
import { loadCatalogProgram, warmCatalogProgram } from "./catalog-program.mts";

const root = mkdtempSync(join(tmpdir(), "karst-catalog-program-"));
try {
  mkdirSync(join(root, "src/solid"), { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] },
      include: ["src/**/*.ts", "src/**/*.tsx"],
    }),
  );
  writeFileSync(join(root, "src/index.ts"), 'export { value } from "./solid/index";\n');
  const source = join(root, "src/solid/index.ts");
  writeFileSync(source, 'export const value: string = "first";\n');
  const generated = join(root, "src/templates/elements/stale.gen.tsx");
  mkdirSync(join(root, "src/templates/elements"), { recursive: true });
  writeFileSync(generated, "const stale: string = 1;\n");
  const classes = join(root, "src/component-classes.gen.ts");
  writeFileSync(classes, "const stale: string = 1;\n");
  const first = loadCatalogProgram(root);
  assert.equal(
    first.program.getSourceFile(generated),
    undefined,
    "stale derivation output does not block source regeneration",
  );
  assert.equal(
    first.program.getSourceFile(classes),
    undefined,
    "the component class table is an output, not a source input",
  );
  assert.equal(first.publicRoot, first.publicEntry);
  assert.match(first.entry.text, /first/u);

  writeFileSync(source, "export const value: string = 1;\n");
  assert.throws(() => loadCatalogProgram(root), /TypeScript Program is invalid/u);
  writeFileSync(source, 'export const value: string = "successor";\n');
  const successor = loadCatalogProgram(root);
  assert.notEqual(successor.program, first.program);
  assert.match(successor.entry.text, /successor/u);
  assert.match(first.entry.text, /first/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}

// Warm = cold for the warm program's syntax-tree cache (dev --watch): after each edit its program
// holds the files a fresh load holds, and its exports have the types a fresh load gives them.
function warmCase(name, files, steps) {
  const base = mkdtempSync(join(tmpdir(), "karst-catalog-warm-"));
  const write = (path, text) => {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  /** The program's files under `base` and the type of each export of `src/index.ts`. */
  const shape = ({ program, checker, publicEntry }) => ({
    files: program
      .getSourceFiles()
      .map((file) => relative(base, file.fileName))
      .filter((path) => !path.startsWith(".."))
      .sort(),
    exports: checker.getExportsOfModule(checker.getSymbolAtLocation(publicEntry)).map((symbol) => {
      const target =
        symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return `${symbol.name}: ${checker.typeToString(checker.getTypeOfSymbol(target))}`;
    }),
  });
  try {
    write(
      "cat/tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
          module: "esnext",
          moduleResolution: "bundler",
          target: "ES2022",
        },
        include: ["src/**/*.ts"],
      }),
    );
    for (const [path, text] of Object.entries(files)) write(path, text);
    const warm = warmCatalogProgram(join(base, "cat"));
    const compare = (label) =>
      assert.deepEqual(
        shape(warm.load().loaded),
        shape(loadCatalogProgram(join(base, "cat"))),
        `${name}: ${label}`,
      );
    compare("opening");
    for (const [label, change] of steps) {
      change({ write, remove: (path) => rmSync(join(base, path)) });
      compare(label);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

// A text edit to a file that stays in the program; a deleted file moves what an unchanged
// re-export resolves to.
warmCase(
  "text edit, deleted re-export target",
  {
    "cat/src/index.ts": 'export { value } from "./solid/index";\nexport { x } from "./barrel";\n',
    "cat/src/solid/index.ts": 'export const value: string = "first";\n',
    "cat/src/barrel.ts": 'export * from "./x";\n',
    "cat/src/x.ts": 'export const x: string = "file";\n',
    "cat/src/x/index.ts": "export const x: number = 1;\n",
  },
  [
    ["value retyped", ({ write }) => write("cat/src/solid/index.ts", "export const value = 1;\n")],
    ["x.ts deleted", ({ remove }) => remove("cat/src/x.ts")],
  ],
);

// A new file outside the roots that an unchanged import now resolves to.
warmCase(
  "new shadowing file",
  {
    "cat/src/index.ts":
      'export { value } from "./solid/index";\nexport { ext } from "../../ext/foo";\n',
    "cat/src/solid/index.ts": 'export const value: string = "first";\n',
    "ext/foo/index.ts": 'export const ext: string = "dir";\n',
  },
  [["ext/foo.ts added", ({ write }) => write("ext/foo.ts", "export const ext = 1;\n")]],
);

const invalid = spawnSync(
  process.execPath,
  [new URL("./catalog-generators.mts", import.meta.url).pathname, "--bogus"],
  {
    encoding: "utf8",
  },
);
assert.equal(invalid.status, 2, invalid.stderr);
assert.match(invalid.stderr, /usage:.*catalog-generators/u);
console.log(
  "catalog program: fresh invocation, invalid successor refusal, warm parity and generator usage passed",
);
