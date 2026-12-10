/**
 * A server function's commit mode: its directive over `data.database.commit`, carried in its
 * contract and identity, and at its own binding in emitted code, because emitted server code calls
 * it as plain JavaScript.
 */
import { describe, expect, it } from "vitest";

import { browserInvocationContextModule } from "../src/browser-invocation-context.js";
import { deriveProject } from "../src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";

const PINS = { programId: "program:modes", activationId: "activation:modes" };

const SCHEMA = `import { collection } from "karst/db";
export const Tasks = collection("tasks", { title: { type: "text" } });
`;
const WRITE = `removeMany({ collection: "tasks", where: { title: { equals: "x" } } })`;
const READ = `find({ collection: "tasks", select: { title: true } })`;

/** `app/ops.ts` with an action per named function; `query` names a query source instead. */
function sources(ops: string, actions: readonly string[], queries: readonly string[] = []) {
  const names = [...actions, ...queries];
  return [
    { path: "app/tasks.ts", source: SCHEMA },
    {
      path: "app/ops.ts",
      source: `import { GET } from "@solidjs/web/server-functions";\nimport { find, removeMany } from "karst/db";\n${ops}`,
    },
    {
      path: "app/main.tsx",
      source: `import { action, query } from "@solidjs/router";
import { ${names.join(", ")} } from "./ops";
${actions.map((name) => `export const ${name}Action = action(${name}, "${name}");`).join("\n")}
${queries.map((name) => `export const ${name}Query = query(${name}, "${name}");`).join("\n")}
export function App() { return <main />; }
`,
    },
  ];
}

function derived(
  files: readonly { readonly path: string; readonly source: string }[],
  defaultCommit?: "autocommit",
  effectsAnalysis = true,
) {
  return deriveProject(files, {
    routing: undefined,
    artifactPins: PINS,
    ...(defaultCommit === undefined ? {} : { defaultCommit }),
    ...(effectsAnalysis ? {} : { effectsAnalysis: false }),
  });
}

async function commitsOf(
  files: readonly { readonly path: string; readonly source: string }[],
  defaultCommit?: "autocommit",
): Promise<Record<string, string | null>> {
  const project = await derived(files, defaultCommit);
  return Object.fromEntries(
    project.serverOperations!.map((row) => [
      row.contract.meaning,
      row.contract.execution.commit ?? null,
    ]),
  );
}

async function emitted(
  files: readonly { readonly path: string; readonly source: string }[],
  defaultCommit?: "autocommit",
  effectsAnalysis = true,
): Promise<string> {
  const project = await derived(files, defaultCommit, effectsAnalysis);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(defaultCommit === undefined ? {} : { commit: defaultCommit }),
      ...(effectsAnalysis ? {} : { effectsAnalysis: false as const }),
    },
    project,
    tenantId: "modes",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: project.serverOperations!,
    },
  });
  return Object.entries(artifact.serverModules ?? {})
    .filter(([path]) => path.endsWith("ops.js"))
    .map(([, text]) => text)
    .join("\n");
}

describe("server commit modes", () => {
  const OPS = `export async function plain() { "use server"; await ${WRITE}; return 1; }
export async function kept() { "use server"; "use autocommit"; await ${WRITE}; return 1; }
export async function whole() { "use server"; "use transaction"; await ${WRITE}; return 1; }
`;
  const ACTIONS = ["plain", "kept", "whole"];

  it("carries the directive, over the project default, in the contract", async () => {
    await expect(commitsOf(sources(OPS, ACTIONS))).resolves.toEqual({
      plain: null,
      kept: "autocommit",
      whole: null,
    });
    await expect(commitsOf(sources(OPS, ACTIONS), "autocommit")).resolves.toEqual({
      plain: "autocommit",
      kept: "autocommit",
      whole: null,
    });
  });

  it("makes the mode part of the operation's version, and leaves the default's unchanged", async () => {
    const version = async (directive: string) => {
      const project = await derived(
        sources(
          `export async function run() { "use server"; ${directive} await ${WRITE}; return 1; }\n`,
          ["run"],
        ),
      );
      return project.serverOperations![0]!.operationVersion;
    };
    expect(await version('"use autocommit";')).not.toBe(await version('"use transaction";'));
  });

  it("a query source has no mode under the default, and refuses the directive", async () => {
    const reader = `export const read = GET(async () => { "use server"; return ${READ}; });\n`;
    const project = await derived(sources(reader, [], ["read"]), "autocommit");
    expect(project.nativeRouterQueryCallables![0]!.contract.execution.commit).toBeUndefined();

    await expect(
      derived(
        sources(
          `export const read = GET(async () => { "use server"; "use autocommit"; return ${READ}; });\n`,
          [],
          ["read"],
        ),
      ),
    ).rejects.toMatchObject({
      code: "KST_COMMIT_DIRECTIVE_INVALID",
      fault: "user",
      repair: {
        id: "fix-commit-directive",
        params: { file: "app/ops.ts", directive: "use autocommit", reason: "query" },
      },
    });
    await expect(
      derived(
        sources(
          `export const read = GET(async () => { "use server"; "use transaction"; return ${READ}; });\n`,
          [],
          ["read"],
        ),
      ),
    ).resolves.toBeDefined();
  });

  it("emits a boundary for every server function, and none without an immediate function", async () => {
    const mixed = await emitted(
      sources(
        `${OPS}export async function reader() { "use server"; "use autocommit"; await ${READ}; return 1; }\n`,
        [...ACTIONS, "reader"],
      ),
    );
    expect(mixed).toContain('kept = __karstCommitBoundary$0("autocommit", kept)');
    expect(mixed).toContain('plain = __karstCommitBoundary$0("transaction", plain)');
    expect(mixed).toContain('whole = __karstCommitBoundary$0("transaction", whole)');
    // The mode is decided at run time from what the function does, so a reader has one too.
    expect(mixed).toContain('reader = __karstCommitBoundary$0("autocommit", reader)');

    const none = await emitted(
      sources(`export async function plain() { "use server"; await ${WRITE}; return 1; }\n`, [
        "plain",
      ]),
    );
    expect(none).not.toContain("commitBoundary");
    expect(none).not.toContain("__karstCommitBoundary");
  });

  it("wraps an inline callable's initializer in place, and its caller inherits its writes", async () => {
    const text = await emitted(
      sources(
        `export const run = async () => { "use server"; "use autocommit"; await ${WRITE}; return 1; };
export async function caller() { "use server"; "use transaction"; return run(); }
`,
        ["run", "caller"],
      ),
    );
    expect(text).toMatch(/const run = __karstCommitBoundary\$0\("autocommit", async/);
    expect(text).toContain('caller = __karstCommitBoundary$0("transaction", caller)');
  });

  it("wraps an inline callable no top-level const binds where it is written", async () => {
    const text = await emitted(
      sources(
        `export const holder = { run: async () => { "use server"; "use autocommit"; await ${WRITE}; } };
export function make() { return async function () { "use server"; await ${READ}; }; }
export async function caller() {
  "use server"; "use transaction";
  const run = async () => { "use server"; "use transaction"; await ${WRITE}; };
  return run();
}
`,
        ["caller"],
      ),
    );
    expect(text).toMatch(/run: __karstCommitBoundary\$0\("autocommit", async \(\) =>/);
    expect(text).toMatch(/return __karstCommitBoundary\$0\("transaction", async function \(\)/);
    expect(text).toMatch(/const run = __karstCommitBoundary\$0\("transaction", async \(\) =>/);
    expect(text).toContain('caller = __karstCommitBoundary$0("transaction", caller)');
    expect(text.match(/import \{ commitBoundary as __karstCommitBoundary\$0 \}/g)).toHaveLength(1);
  });

  it("refuses an interpreted inline callable called across modes", async () => {
    const ops = `"use interpreter";
import { removeMany } from "karst/db";
export const run = async () => { "use server"; "use autocommit"; await ${WRITE}; return 1; };
export async function caller() { "use server"; "use transaction"; return run(); }
`;
    await expect(
      emitted(
        sources(ops, ["run", "caller"]).map((file) =>
          file.path === "app/ops.ts" ? { ...file, source: ops } : file,
        ),
      ),
    ).rejects.toMatchObject({
      code: "KST_COMMIT_MODE_CONFLICT",
      repair: { params: { reason: "interpreted-direct-call", callee: "run" } },
    });
  });

  describe("an inline root reaching an interpreted function", () => {
    const interpretedOps = (callee: string, root: string) => {
      const ops = `"use interpreter";
import { removeMany } from "karst/db";
export async function callee() { "use server"; ${callee} await ${WRITE}; return 1; }
${root}
`;
      return sources(ops, []).map((file) =>
        file.path === "app/ops.ts" ? { ...file, source: ops } : file,
      );
    };
    const REFUSED = {
      code: "KST_COMMIT_MODE_CONFLICT",
      repair: { params: { reason: "interpreted-direct-call", callee: "callee" } },
    };

    it("refuses a const root in either direction, and allows one mode", async () => {
      const root = (mode: string) =>
        `export const root = async () => { "use server"; "use ${mode}"; return callee(); };`;
      const withRoot = (callee: string, mode: string) => {
        const files = interpretedOps(callee, root(mode));
        return files.map((file) =>
          file.path === "app/main.tsx"
            ? {
                ...file,
                source: `import { action } from "@solidjs/router";
import { root } from "./ops";
export const rootAction = action(root, "root");
export function App() { return <main />; }
`,
              }
            : file,
        );
      };
      await expect(emitted(withRoot('"use transaction";', "autocommit"))).rejects.toMatchObject(
        REFUSED,
      );
      await expect(emitted(withRoot('"use autocommit";', "transaction"))).rejects.toMatchObject(
        REFUSED,
      );
      await expect(emitted(withRoot('"use transaction";', "transaction"))).resolves.toBeDefined();
    });

    it("refuses a root passed straight to action, in either direction", async () => {
      const withAction = (callee: string, mode: string) => {
        const ops = `"use interpreter";
import { removeMany } from "karst/db";
export async function callee() { "use server"; ${callee} await ${WRITE}; return 1; }
`;
        return [
          { path: "app/tasks.ts", source: SCHEMA },
          { path: "app/ops.ts", source: ops },
          {
            path: "app/main.tsx",
            source: `import { action } from "@solidjs/router";
import { callee } from "./ops";
export const run = action(async () => { "use server"; "use ${mode}"; return callee(); }, "run");
export function App() { return <main />; }
`,
          },
        ];
      };
      await expect(emitted(withAction('"use transaction";', "autocommit"))).rejects.toMatchObject(
        REFUSED,
      );
      await expect(emitted(withAction('"use autocommit";', "transaction"))).rejects.toMatchObject(
        REFUSED,
      );
      await expect(emitted(withAction('"use autocommit";', "autocommit"))).resolves.toBeDefined();
    });
  });

  describe("an inline server function no top-level const binds", () => {
    const nested = (outer: string, inner: string, write = WRITE) =>
      sources(
        `export async function caller() {
  "use server"; ${outer}
  const run = async () => { "use server"; ${inner} await ${write}; };
  await run();
  throw new Error("after");
}
`,
        ["caller"],
      );
    const REFUSED = {
      code: "KST_COMMIT_MODE_CONFLICT",
      repair: { params: { reason: "nested-inline", module: "app/ops.ts", callee: "caller" } },
    };

    it("refuses inside a server function when the modes differ", async () => {
      await expect(
        emitted(nested('"use transaction";', '"use autocommit";')),
      ).rejects.toMatchObject(REFUSED);
      await expect(
        emitted(nested('"use autocommit";', '"use transaction";')),
      ).rejects.toMatchObject(REFUSED);
    });

    it("follows the project default", async () => {
      await expect(emitted(nested('"use transaction";', ""), "autocommit")).rejects.toMatchObject(
        REFUSED,
      );
    });

    it("allows one mode, and a function that only reads", async () => {
      await expect(
        emitted(nested('"use autocommit";', '"use autocommit";')),
      ).resolves.toBeDefined();
      await expect(
        emitted(nested('"use transaction";', '"use transaction";')),
      ).resolves.toBeDefined();
      await expect(
        emitted(nested('"use transaction";', '"use autocommit";', READ)),
      ).resolves.toBeDefined();
    });

    it("refuses inside an inline root and inside a helper a root reaches", async () => {
      const inner = `const run = async () => { "use server"; "use autocommit"; await ${WRITE}; }; return run();`;
      await expect(
        emitted(
          sources(
            `export const caller = async () => { "use server"; "use transaction"; ${inner} };\n`,
            ["caller"],
          ),
        ),
      ).rejects.toMatchObject(REFUSED);
      await expect(
        emitted(
          sources(
            `function helper() { ${inner} }
export async function caller() { "use server"; "use transaction"; return helper(); }
`,
            ["caller"],
          ),
        ),
      ).rejects.toMatchObject({
        code: "KST_COMMIT_MODE_CONFLICT",
        repair: { params: { reason: "nested-inline", callee: "helper" } },
      });
    });

    it("leaves a client action alone: it reaches the server through a reference", async () => {
      await expect(
        emitted([
          { path: "app/tasks.ts", source: SCHEMA },
          { path: "app/ops.ts", source: "export const unused = 1;\n" },
          {
            path: "app/main.tsx",
            source: `import { action } from "@solidjs/router";
import { removeMany } from "karst/db";
export function App() {
  const run = action(async () => { "use server"; "use autocommit"; await ${WRITE}; }, "run");
  return <main onClick={() => void run()} />;
}
`,
          },
        ]),
      ).resolves.toBeDefined();
    });
  });

  it("keeps a boundary through the browser invocation rewrite", () => {
    const rewritten = browserInvocationContextModule(
      `import { commitBoundary as __karstCommitBoundary$0 } from "../__karst/runtime.js";
kept = __karstCommitBoundary$0("autocommit", kept);
export async function kept() { return 1; }
`,
      "app/ops.js",
    );
    expect(rewritten).toContain('__karstCommitBoundary$0("autocommit", kept)');
  });

  it("refuses an interpreted direct call across modes at publish", async () => {
    const interpreted = (callee: string, caller: string) => {
      const ops = `"use interpreter";
import { removeMany } from "karst/db";
export async function callee() { "use server"; ${callee} await ${WRITE}; return 1; }
export async function caller() { "use server"; ${caller} return callee(); }
`;
      return sources(ops, ["caller"]).map((file) =>
        file.path === "app/ops.ts" ? { ...file, source: ops } : file,
      );
    };
    await expect(
      emitted(interpreted('"use transaction";', '"use autocommit";')),
    ).rejects.toMatchObject({
      code: "KST_COMMIT_MODE_CONFLICT",
      repair: {
        id: "fix-commit-directive",
        params: { reason: "interpreted-direct-call", module: "app/ops.ts", callee: "callee" },
      },
    });
    await expect(
      emitted(interpreted('"use autocommit";', '"use transaction";')),
    ).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
    await expect(
      emitted(interpreted('"use autocommit";', '"use autocommit";')),
    ).resolves.toBeDefined();
  });

  describe("with effects analysis off", () => {
    // No static write fact: every crossing publishes, and an interpreted crossing refuses at run time.
    it("publishes a mixed-mode project the static check would refuse", async () => {
      const ops = `"use interpreter";
import { removeMany } from "karst/db";
export async function callee() { "use server"; "use transaction"; await ${WRITE}; return 1; }
export async function caller() { "use server"; "use autocommit"; return callee(); }
export const run = async () => { "use server"; "use autocommit"; await ${WRITE}; return 1; };
export async function inlineCaller() { "use server"; "use transaction"; return run(); }
`;
      const files = sources(ops, ["caller", "run", "inlineCaller"]).map((file) =>
        file.path === "app/ops.ts" ? { ...file, source: ops } : file,
      );
      await expect(emitted(files)).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      await expect(emitted(files, undefined, false)).resolves.toBeDefined();
    });

    it("publishes a compiled nested inline server function in another mode", async () => {
      const files = sources(
        `export async function caller() {
  "use server"; "use transaction";
  const run = async () => { "use server"; "use autocommit"; await ${WRITE}; };
  await run();
}
`,
        ["caller"],
      );
      await expect(emitted(files)).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      const text = await emitted(files, undefined, false);
      expect(text).toContain('caller = __karstCommitBoundary$0("transaction", caller)');
    });

    it("keeps the directive in the contract, and the contract's effects open", async () => {
      const project = await derived(
        sources(
          `export async function kept() { "use server"; "use autocommit"; await ${WRITE}; return 1; }\n`,
          ["kept"],
        ),
        undefined,
        false,
      );
      const [row] = project.serverOperations!;
      expect(row!.contract.execution.commit).toBe("autocommit");
      expect(row!.contract.effects.direct).toEqual([]);
      expect(row!.contract.effects.transitive).toEqual([
        "reads ctx.* (envelope)",
        "reads db.* (envelope)",
        "writes db.* (envelope)",
      ]);
    });
  });
});
