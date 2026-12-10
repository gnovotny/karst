import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { normalizeSource as normalizeSourceImpl } from "../src/normalize-source";
import { withSolidCreateSignalImport } from "./solid-source";
import { printModule } from "../src/print";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/**
 * Conformance family `await-residue-lane`.
 *
 * Sync and async `"use server"` functions use the same named `FuncDecl`
 * representation. Source `async` only admits JavaScript suspension; it does
 * not select transport or execution. Module-level `"use esm"` and
 * `"use interpreter"` select execution at publication. An `await` outside an
 * async function, module top level included, refuses during normalization.
 */

const VIEW = `export function View(props: {}) {\n  return <Stack />;\n}\n`;
const STORAGE_IMPORT = 'import { Storage } from "karst/storage";\n';

const normalizeSource = (source: string) =>
  normalizeSourceImpl(
    withSolidCreateSignalImport(
      source.includes("Storage") && !source.includes('from "karst/storage"')
        ? `${STORAGE_IMPORT}${source}`
        : source,
    ),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );

async function refusal(source: string): Promise<NormalizeError> {
  return normalizeSource(source).then(
    () => {
      throw new Error("expected a normalization refusal, got an admission");
    },
    (caught) => caught as NormalizeError,
  );
}

// ── ADMIT: async server suspension ───────────────────────────────────────────

describe("await-residue-lane · admits", () => {
  test("an unannotated async `use server` function may await", async () => {
    const module = await normalizeSource(
      `async function inspect(blob: { ref: string }) {
  "use server";
  const meta = await Storage.metadata(blob);
  return meta.size;
}
`,
    );
    const decl = statements(module)[0]!;
    // Await requires the compiled-capable FuncDecl representation. Publication
    // still chooses the executor from the module directive.
    expect(decl.kind).toBe("FuncDecl");
    expect(decl.atoms[0]).toBe("inspect");
    expect(decl.atoms).toContain("server");
  });

  test("the awaited call lowers to a single-slot `Await` over the capability call", async () => {
    const module = await normalizeSource(
      `async function inspect(blob: { ref: string }) {
  "use server";
  return await Storage.metadata(blob);
}
`,
    );
    const awaits = collect(module, "Await");
    expect(awaits).toHaveLength(1);
    expect(awaits[0]!.atoms).toEqual([]);
    expect(awaits[0]!.children).toHaveLength(1);
    expect(awaits[0]!.children[0]!.kind).toBe("Call");
  });

  test("`grantUpload` — the other half of the capability — awaits in the same lane", async () => {
    const module = await normalizeSource(
      `async function mint() {
  "use server";
  return await Storage.grantUpload("avatar");
}
`,
    );
    expect(collect(module, "Await")).toHaveLength(1);
  });

  test("an async server function retains its async marker without await", async () => {
    const module = await normalizeSource(
      `async function inspect(blob: { ref: string }) {
  "use server";
  return Storage.metadata(blob);
}
`,
    );
    expect(statements(module)[0]!.kind).toBe("FuncDecl");
    expect(statements(module)[0]!.atoms).toEqual(["inspect", "server", "async"]);
    expect(collect(module, "Await")).toHaveLength(0);
  });

  test("an annotated async named declaration uses the same FuncDecl representation", async () => {
    const module = await normalizeSource(
      `export async function echo(value: string): Promise<string> {
  "use server";
  return value;
}
`,
    );
    expect(statements(module)[0]!.kind).toBe("FuncDecl");
    expect(statements(module)[0]!.atoms).toEqual(["echo", "server", "async"]);
  });
});

// ── REFUSE: everything else. This half is the point. ─────────────────────────

describe("await-residue-lane · refuses", () => {
  test("an annotated function that awaits uses a FuncDecl without selecting its executor", async () => {
    // Publication applies the module's execution directive independently of
    // annotations and the presence of Await.
    const module = await normalizeSource(
      `async function inspect(blob: { ref: string }): Promise<number> {
  "use server";
  const meta = await Storage.metadata(blob);
  return meta.size;
}
`,
    );
    const declaration = statements(module)[0]!;
    expect(declaration.kind).toBe("FuncDecl");
    expect(declaration.atoms).toContain("server");

    const carriesAwait = (n: NormNode): boolean =>
      n.kind === "Await" || n.children.some(carriesAwait);
    expect(carriesAwait(declaration)).toBe(true);
  });

  test("module top-level `await` refuses — this is why the storage guidance fence needs a function, not just this leg", async () => {
    const err = await refusal(`const v = await Promise.resolve(1);\n`);
    expect(err.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });

  test("an unmarked async function admits with the canonical async marker", async () => {
    const module = await normalizeSource(
      `async function inspect(blob: { ref: string }) {
  return blob.ref;
}
` + VIEW,
    );
    const declaration = module.children.find((child) => child.kind === "FuncDecl");
    expect(declaration?.atoms).toEqual(["inspect", "async"]);
  });

  test("async and synchronous marked arrows both admit", async () => {
    const module = await normalizeSource(
      `const inspect = async (blob: { ref: string }) => {
  "use server";
  return await Storage.metadata(blob);
};
`,
    );
    // The marked arrow stays an arrow: an inline server function bound by its `const`.
    expect(statements(module)[0]!.kind).toBe("VarDecl");
    expect(statements(module)[0]!.children[2]!.kind).toBe("InlineServerFunction");
    expect(statements(module)[0]!.children[2]!.atoms).toEqual(["async"]);
    expect(collect(module, "Await")).toHaveLength(1);

    const syncArrow = await normalizeSource(
      `const inspect = (blob: { ref: string }) => {
  "use server";
  return Storage.metadata(blob);
};
`,
    );
    expect(statements(syncArrow)[0]!.kind).toBe("VarDecl");
    expect(statements(syncArrow)[0]!.children[2]!.kind).toBe("InlineServerFunction");
    expect(statements(syncArrow)[0]!.children[2]!.atoms).toEqual([]);
  });

  test("an annotated synchronous marked function admits without changing representation", async () => {
    const module = await normalizeSource(
      `function inspect(blob: { ref: string }): number {
  "use server";
  return 1;
}
`,
    );
    expect(statements(module)[0]!.kind).toBe("FuncDecl");
    expect(statements(module)[0]!.atoms).toEqual(["inspect", "server"]);
  });
});

// ── Outside an async function, an await refuses ─────────────────────────────

describe("await-residue-lane · placement inside a function", () => {
  test.each([
    [
      "an unmarked synchronous function",
      "function inspect(p: Promise<number>) {\n  return await p;\n}\n",
    ],
    ["a memo body", "const [n, setN] = createSignal(0);\nconst c = createMemo(() => await n());\n"],
    [
      "a nested synchronous arrow in an async server function",
      'async function inspect(p: Promise<number>) {\n  "use server";\n  const later = () => await p;\n  return later;\n}\n',
    ],
    [
      "a synchronous server function",
      'function inspect(p: Promise<number>) {\n  "use server";\n  return await p;\n}\n',
    ],
  ])("%s refuses its await", async (_label, source) => {
    const err = await refusal(source + VIEW);
    expect(err.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(err.message).toMatch(/await outside an async function/);
  });

  test("module top-level await names the rule", async () => {
    const err = await refusal(`const v = await Promise.resolve(1);\n`);
    expect(err.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    expect(err.fault).toBe("user");
    expect(err.message).toMatch(/top-level await/);
  });
});

// ── Identity: parse(print(g)) ≅ g over an await-bearing residue function ─────

describe("await-residue-lane · parse(print(g)) ≅ g", () => {
  const sources = [
    `async function inspect(blob: { ref: string }) {
  "use server";
  const meta = await Storage.metadata(blob);
  return meta.size;
}
`,
    `async function mint(view: string) {
  "use server";
  return await Storage.grantUpload(view);
}
`,
    // Precedence hazards: `await` binds tighter than the binary/member forms
    // around it, and the printer must not lose that on the way back out.
    `async function chained(blob: { ref: string }) {
  "use server";
  return (await Storage.metadata(blob)).size + 1;
}
`,
    `async function nested(blob: { ref: string }) {
  "use server";
  return await Storage.metadata(await Storage.metadata(blob));
}
`,
  ];

  for (const [i, src] of sources.entries()) {
    test(`round-trip[${i}]`, async () => {
      const g = await normalizeSource(src);
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed);
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
      // Canonical text is a fixed point.
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    });
  }

  test("the printed unannotated function carries `async` and retains its representation", async () => {
    const g = await normalizeSource(
      `async function inspect(blob: { ref: string }) {
  "use server";
  return await Storage.metadata(blob);
}
`,
    );
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toMatch(/async function inspect/);
    // The printer preserves the authored absence of a return annotation.
    expect(printed).not.toMatch(/\):\s*Promise</);
    expect(statements(await normalizeSource(printed))[0]!.kind).toBe("FuncDecl");
  });

  test("the content id ignores formatting and comments, as it does for every other kind", async () => {
    const a = await normalizeSource(
      `async function inspect(blob: { ref: string }) {\n  "use server";\n  return await Storage.metadata(blob);\n}\n`,
    );
    const b = await normalizeSource(
      `async function inspect(blob: { ref: string }) {\n  "use server";\n  // reads the ledger row\n  return await   Storage.metadata( blob );\n}\n`,
    );
    expect(b.id).toBe(a.id);
  });
});

// ── Adversarial tail — present as skips (dev admission) ──────────

describe("await-residue-lane · adversarial (skipped — dev admission, disposable-local)", () => {
  test.skip("`for await (… of …)` refuses rather than lowering to a bare ForOf", async () => {
    const err = await refusal(
      `async function drain(xs: string[]) {
  "use server";
  for await (const x of xs) { Storage.metadata(x); }
}
`,
    );
    expect(err.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  });

  test.skip("`await` inside a try/catch in a residue body keeps the fault axis of the awaited call", async () => {
    // Owed by whichever leg gives the residue lane a fault-axis contract; the
    // NF admits the shape today and says nothing about the fault.
    expect(true).toBe(false);
  });

  test.skip("an `await` node reaching the interpreter fails closed with a coded diagnostic", async () => {
    expect(true).toBe(false);
  });
});

/** Module statements after the injected `karst/storage` import. */
function statements(module: NormNode): readonly NormNode[] {
  return module.children.filter((child) => child.kind !== "ImportDecl");
}

function collect(node: NormNode, kind: string, out: NormNode[] = []): NormNode[] {
  if (node.kind === kind) out.push(node);
  for (const child of node.children) collect(child, kind, out);
  return out;
}
