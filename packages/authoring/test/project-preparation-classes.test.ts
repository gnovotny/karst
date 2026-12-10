import { describe, expect, it } from "vitest";

import { asReleaseImageId } from "@karst/atlas";

import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform/project";
import { authenticatedAuthoredSourceOccurrencesOf, normalizeSource } from "@karst/nf-transform";

import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences.js";
import { walkAuthoredProject } from "../src/authored-project-inventory.js";
import { compileRevisionImage } from "../src/client-revision.js";
import { deriveModuleFromNorm } from "../src/module.js";
import { bindNormalizedSourceFileForDerivedV1, deriveProject } from "../src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";
import { declarationInventoryEvidenceV1 } from "../src/project-revision-preparer.js";
import { publicContractIdForModuleV1 } from "../src/semantic-invalidation-basis.js";
import { clientEcosystemBuilderFixture } from "./fixtures.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PATH = "app/model.ts";

const MODEL = `export class Counter {
  private value = 0;
  increment() {
    this.value++;
    return this.value;
  }
}

export class Store extends Counter {
  static readonly kind = "store";
  constructor() {
    super();
  }
  get size(): number {
    if (this.increment() > 3) {
      return 0;
    }
    return 1;
  }
}
`;

async function deriveClasses(source: string) {
  const norm = await normalizeProjectModules([{ path: PATH, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const files = await Promise.all(
    norm.files.map(async (file) => {
      const derived = {
        path: file.path,
        module: await deriveModuleFromNorm(source, file.nf, file.path, {
          authoredOccurrences: authenticatedAuthoredSourceOccurrencesOf(file) ?? [],
          imports: file.imports,
        }),
        imports: file.imports,
      };
      bindNormalizedSourceFileForDerivedV1(file, derived);
      return derived;
    }),
  );
  return { norm, project: { files } };
}

const head = (projectId: string) =>
  Object.freeze({
    sessionId: "session",
    walEpoch: "wal",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(projectId)),
  });

describe("class declarations in the roster and declaration inventory", () => {
  it("gives a class one declaration row and its member bodies block and statement rows", async () => {
    const { norm } = await deriveClasses(MODEL);
    const roster = deriveAuthenticatedAuthoredSiteRoster(norm, head("classes"));
    const declarations = roster.rows.filter((row) => row.kind === "declaration");
    expect(
      declarations.map((row) => [
        row.nfKind,
        row.declarations.map((declaration) => declaration.localName),
      ]),
    ).toEqual([
      ["ClassDecl", ["Counter"]],
      ["ClassDecl", ["Store"]],
    ]);
    // Members own no row: the nearest row of a member body is its Block.
    const memberRoles = roster.rows.map((row) => row.occurrencePath.at(-1)?.role);
    expect(memberRoles).not.toContain("class-member");
    const store = declarations.find((row) => row.declarations[0]!.localName === "Store")!;
    const storeBodies = roster.rows.filter(
      (row) => row.kind === "block" && row.sourceParent?.siteId === store.ref.siteId,
    );
    // The constructor body and the getter body.
    expect(storeBodies).toHaveLength(2);
    for (const row of roster.rows) {
      expect(row.ref.container).toEqual({ kind: "module", modulePath: PATH });
    }
    expect(roster.rows.filter((row) => row.kind === "statement").map((row) => row.nfKind)).toEqual([
      "ExprStmt",
      "Return",
      "ExprStmt",
      "If",
      "Return",
      "Return",
    ]);
  });

  it("inventories each class as a `class` declaration", async () => {
    const { project } = await deriveClasses(MODEL);
    expect(
      walkAuthoredProject(project)
        .inventory.declarations.map((row) => [row.ref.localName, row.kind])
        .sort(),
    ).toEqual([
      ["Counter", "class"],
      ["Store", "class"],
    ]);
  });

  it("keeps an unchanged class's identity and changes an edited one's under the same name", async () => {
    // The declaration transition pairs rows by path and name: equal ids are `exact-content`,
    // different ids `name-contract`.
    const before = await deriveClasses(MODEL);
    const after = await deriveClasses(MODEL.replace('kind = "store"', 'kind = "shop"'));
    const rows = (project: (typeof before)["project"]) =>
      new Map(
        declarationInventoryEvidenceV1(project).map((row) => [
          row.localName,
          [row.declarationKind, row.id],
        ]),
      );
    const left = rows(before.project);
    const right = rows(after.project);
    expect([...left.keys()]).toEqual(["Counter", "Store"]);
    expect([...right.keys()]).toEqual(["Counter", "Store"]);
    expect(right.get("Counter")).toEqual(left.get("Counter"));
    expect(right.get("Counter")![0]).toBe("class");
    expect(right.get("Store")![0]).toBe("class");
    expect(right.get("Store")![1]).not.toBe(left.get("Store")![1]);
  });

  it("changes the module's public contract when a private class an exported signature names changes", async () => {
    const contract = async (field: string) =>
      publicContractIdForModuleV1(
        PATH,
        "module",
        await normalizeSource(
          `class Point {\n  x: ${field} = 0 as never;\n}\nexport function origin(): Point {\n  return new Point();\n}\n`,
          { catalogRecords: NO_CATALOG_RECORDS_V1 },
        ),
        () => {},
      );
    expect(await contract("number")).not.toBe(await contract("string"));
  });

  it("changes the module's public contract when a private enum an exported signature names changes", async () => {
    const contract = async (value: string) =>
      publicContractIdForModuleV1(
        PATH,
        "module",
        await normalizeSource(
          `enum Unit {\n  One = ${value},\n}\nexport function unit(): Unit {\n  return Unit.One;\n}\n`,
          { catalogRecords: NO_CATALOG_RECORDS_V1 },
        ),
        () => {},
      );
    expect(await contract("1")).not.toBe(await contract('"one"'));
  });
});

// Gate A: the outcome module, used by a client component and by a server function.
const OUTCOME_MODEL = `export class HttpError extends Error {
  static readonly kind = "http";
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
  }
  get retryable(): boolean { return this.status >= 500; }
}
export class Counter {
  private value = 0;
  label?: string;
  increment() { this.value++; return this.value; }
}
`;

const OUTCOME_PROJECT = [
  { path: "app/model.ts", source: OUTCOME_MODEL },
  {
    path: "app/server.ts",
    source: `import { HttpError } from "./model";
export async function check(mode: string): Promise<string> {
  "use server";
  try {
    throw new HttpError("unavailable", 503);
  } catch (caught) {
    if (!(caught instanceof HttpError)) throw caught;
    if (mode === "throw") throw new HttpError(HttpError.kind + " " + caught.status, 404);
    return HttpError.kind + ":" + caught.retryable;
  }
}
`,
  },
  {
    path: "app/main.tsx",
    source: `import { createSignal } from "solid-js";
import { Counter } from "./model";
import { check } from "./server";
const counter = new Counter();
export function App() {
  const [count, setCount] = createSignal(0);
  const [reply, setReply] = createSignal("");
  return (
    <main>
      <button onClick={() => setCount(counter.increment())}>{count()}</button>
      <button onClick={async () => setReply(await check("throw"))}>{reply()}</button>
    </main>
  );
}
`,
  },
];

const PINS = { programId: "program:classes", activationId: "activation:classes" };

/** Client emission of a derived project; the published module texts joined. */
async function compileClient(derived: Awaited<ReturnType<typeof deriveProject>>) {
  const published = new Map<string, string>();
  const manifest = await compileRevisionImage({
    project: {
      files: derived.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: derived.autofixCount,
      rewrites: [],
      classDegrades: [],
    },
    projectId: "classes",
    admittedServerReferences: derived.nativeServerReferences,
    clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
    ports: {
      publish: async (modules) => {
        for (const module of modules)
          published.set(module.url, new TextDecoder().decode(module.bytes));
        return { imageId: asReleaseImageId(modules[0]!.hash) };
      },
    },
  });
  return { manifest, client: [...published.values()].join("\n") };
}

describe("the outcome module in a project", () => {
  it("passes preparation, admission, and client and server emission", async () => {
    const derived = await deriveProject(OUTCOME_PROJECT, {
      routing: undefined,
      artifactPins: PINS,
    });
    expect(
      walkAuthoredProject(derived)
        .inventory.declarations.filter((row) => row.kind === "class")
        .map((row) => row.ref.localName)
        .sort(),
    ).toEqual(["Counter", "HttpError"]);
    expect(derived.nativeServerReferences?.references.map((row) => row.exportName)).toEqual([
      "check",
    ]);

    const { manifest, client } = await compileClient(derived);
    expect(manifest!.entry).toBe("app/main.tsx#App");
    expect(client).toMatch(/let Counter\$[0-9a-f]{32} = class Counter \{/u);
    expect(client).toMatch(/let HttpError\$[0-9a-f]{32} = class HttpError extends Error \{/u);

    const carrier = derived.files.find((file) => file.path === "app/server.ts")!;
    const artifact = await buildPartitionedVersionArtifact({
      project: derived,
      tenantId: "classes",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: carrier.imports, modulePath: carrier.path },
    });
    const model = artifact.serverModules!["app/model.js"]!;
    expect(model).toContain("class HttpError extends Error");
    expect(model).toMatch(/__karstAuthoredClass\$0\(HttpError\);/u);
    expect(artifact.serverModules!["app/server.js"]).toContain("instanceof HttpError");
  }, 120_000);

  // The relaxed interpreter admits classes on both executors; the strict profile refuses them.
  it("admits an interpreted module's class; a strict-profile module refuses KST_EXECUTION_PROFILE_UNSUPPORTED naming the relaxed profile", async () => {
    const client = await deriveProject(
      [
        {
          path: "app/model.ts",
          source:
            '"use interpreter";\nexport class Box { n = 1; }\nexport function make() { return new Box().n; }\n',
        },
        {
          path: "app/main.tsx",
          source:
            'import { make } from "./model";\nexport function App() { return <main>{String(make())}</main>; }\n',
        },
      ],
      { routing: undefined, artifactPins: PINS },
    );
    await expect(compileClient(client)).resolves.toBeDefined();

    const serverOf = async (directives: string) => {
      const server = await deriveProject([
        {
          path: "app/main.tsx",
          source: `"use server";\n${directives}class Box { n = 1; }\nexport function read() { return new Box().n; }\n`,
        },
      ]);
      const carrier = server.files[0]!;
      return buildPartitionedVersionArtifact({
        project: server,
        tenantId: "classes",
        profile: BOUNDED_SERVER_NF_PROFILE,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        base: { imports: carrier.imports, modulePath: carrier.path },
      });
    };
    await expect(serverOf('"use interpreter";\n')).resolves.toBeDefined();
    await expect(serverOf('"use interpreter";\n"use strict-profile";\n')).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "unsupported-construct",
          repair: {
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({ kind: "ClassDecl", directive: "use relaxed" }),
          },
        }),
      ]),
    });
  }, 120_000);
});
