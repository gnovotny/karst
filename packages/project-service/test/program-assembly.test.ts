import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { assemblyMarker, readFixtureCatalogRecords } from "./catalog-record-fixture.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import {
  assemblyRecordSealV1,
  programClientDefaultEntryIdOf,
  moduleStatements,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";

import { normalizeSource } from "@karst/nf-transform";
import { applyNfOperationsV1, type NfOperationV1 } from "@karst/nf-transform/nf-operations";
import { issueTrustedNfOperandV1 } from "../../nf-transform/src/nf-operations/trusted.js";
import type { ProgramSourceFile } from "@karst/authoring-surface/program-id";
import {
  assembleProgram,
  checkProgramPartitionOwnership,
  programCoveredNfV1,
  installedProgramDependencies,
  programMaterialCodecV1,
  type ProgramAssemblyPorts,
  type ProgramAssemblyResult,
  type ProgramMaterialV1,
} from "../src/program-assembly.js";
import { ownProgramMaterial } from "../src/program-records.js";
import { programAppBasisAtV1, type ProgramAppBasisV1 } from "../src/program-basis.js";
import { canonicalJson } from "../src/atomic-store.js";
import {
  programActivationRecordV1,
  type ProgramActivationRecordV1,
} from "../src/program-activation-record.js";
import { activateProgramProjection } from "./helpers/program-basis-port.js";
import { createProgramStyleCompiler, styleEpochForCorpus } from "@karst/style-engine";
import {
  buildColdStyleCorpus,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "@karst/style-engine/cold-style-runtime";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { resolvedBindingsV1 } from "../../authoring/test/support/resolved-bindings.js";
import { writeProjectDependencies } from "./project-dependencies-fixture.js";

const STYLE_NATIVE = styleCompileNativeAuthority();

const SELECTOR: AcceptedProjectRevisionSelectorV2 = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;

/** Accepted application source at SELECTOR. */
const APP: Readonly<Record<string, string>> = Object.freeze({
  "src/Row.tsx": `export function Row(props: { label: string }) { return <li>{props.label}</li>; }\n`,
  "src/state.ts": `import { createSignal } from "solid-js";\nexport const [count, setCount] = createSignal(0);\n`,
  "src/limits.ts": `export const LIMIT = 3;\nexport const THEME = "dark";\n`,
  "src/server.ts": `import { LIMIT } from "./limits";\nexport function capped(value: number) { "use server"; return Math.min(value, LIMIT); }\n`,
});

const encoder = new TextEncoder();

/** Served `.js` keys of the accepted server image: server code and what it imports. */
const SERVED = Object.freeze(["src/limits.js", "src/server.js"]);

function ports(
  options: {
    readonly app?: Readonly<Record<string, string>>;
    /** Accepted stylesheets beside the application modules. */
    readonly css?: Readonly<Record<string, string>>;
    readonly packages?: readonly string[];
    readonly held?: boolean;
    readonly served?: readonly string[] | null;
  } = {},
): ProgramAssemblyPorts {
  const files = [
    ...Object.entries(options.app ?? APP).map(([path, source]) => ({
      path,
      kind: "module" as const,
      bytes: encoder.encode(source),
    })),
    ...Object.entries(options.css ?? {}).map(([path, source]) => ({
      path,
      kind: "stylesheet" as const,
      bytes: encoder.encode(source),
    })),
  ];
  const packages = new Set(options.packages ?? []);
  return {
    records: {
      program: { readCatalogRecords: async (digests) => readFixtureCatalogRecords(digests) },
      project: { readCatalogRecords: readFixtureCatalogRecords },
    },
    history: {
      loadAcceptedRevision: async (selector) =>
        (options.held === true
          ? {
              kind: "held",
              diagnostics: [
                {
                  code: "KST_HISTORY_INTEGRITY_FAILED",
                  fault: "system",
                  repair: { id: "report-system-fault", params: { reason: "missing-revision" } },
                },
              ],
              work: {},
            }
          : {
              kind: "loaded",
              value: {
                ...selector,
                admissionConfiguration: {
                  defaultExecutor: { client: "esm", server: "esm" },
                  interpreterProfile: "relaxed",
                  ssr: false,
                  candidateDiscoveryMode: "nf",
                },
              },
              material: { source: { revision: 1, files } },
              work: {},
            }) as never,
    },
    dependencies: {
      dependsOn: (specifier, projection) => packages.has(`${projection}:${specifier}`),
    },
    servedServerModules: async () =>
      options.served === null ? null : new Set(options.served ?? SERVED),
  };
}

async function assemble(
  files: Readonly<Record<string, string>>,
  options: Parameters<typeof ports>[0] = {},
): Promise<ProgramAssemblyResult> {
  const sources: ProgramSourceFile[] = Object.entries(files).map(([path, source]) => ({
    path,
    source,
  }));
  return assembleProgram({ programId: "demo", files: sources, selector: SELECTOR }, ports(options));
}

async function admitted(
  files: Readonly<Record<string, string>>,
  options: Parameters<typeof ports>[0] = {},
): Promise<ProgramMaterialV1> {
  const result = await assemble(files, options);
  if (!result.ok)
    throw new Error(`assembly refused: ${JSON.stringify(result.diagnostics, null, 2)}`);
  return result.material;
}

async function refusals(
  files: Readonly<Record<string, string>>,
  options: Parameters<typeof ports>[0] = {},
): Promise<readonly { code: string; reason: unknown }[]> {
  const result = await assemble(files, options);
  if (result.ok) throw new Error("assembly unexpectedly admitted");
  return result.diagnostics.map((row) => ({ code: row.code, reason: row.repair.params?.reason }));
}

const MAIN = "karst-programs/demo/Main.tsx";

/** The client default entry an activation record's units name (`defaultExport` flags). */
function defaultEntryOf(activation: ProgramActivationRecordV1): string | null {
  return programClientDefaultEntryIdOf({
    modules: [...activation.units.values()].map(({ unit, node }) => ({
      path: unit.path,
      body: node.children.filter((child) => child.defaultExport === true),
    })),
    entries: activation.issued.record.entries.map((entry) => ({
      entryId: entry.entryId,
      target: { modulePath: entry.modulePath, localName: entry.exportName },
      callAbi: entry.callAbi,
    })),
  } as never);
}

/** Default-client module: a `"use server"` function, its server-only helper and a client component. */
const PANEL = `import { Row } from "../../src/Row";
import { count } from "../../src/state";
import { LIMIT } from "../../src/limits";
function audit(value: number) { return value * LIMIT; }
export async function save(value: number) { "use server"; return audit(value); }
export function Panel() { return <button onClick={() => save(count())}><Row label="saved" /></button>; }
`;

describe("Program assembly", () => {
  it("splits a default-client module into qualified client and server projections", async () => {
    const material = await admitted({ [MAIN]: PANEL });

    expect(
      material.owners.map(({ localName, projection, cellKind }) => [
        localName,
        projection,
        cellKind,
      ]),
    ).toEqual([
      ["Panel", "client", "definition"],
      ["audit", "server", "definition"],
      ["save", "server", "definition"],
    ]);
    // The entry id carries a digest of the server code it reaches.
    const saveEntry = material.serverEntries[0]!.entryId;
    expect(saveEntry).toMatch(new RegExp(`^server:${MAIN}#save@b3:[0-9a-f]+$`));
    expect(material.serverEntries).toEqual([
      { entryId: saveEntry, modulePath: MAIN, localName: "save" },
    ]);
    expect(material.crossHostLinks).toEqual([
      {
        localSlot: `cross-host:${MAIN}#save`,
        importingModulePath: MAIN,
        localName: "save",
        serverPartitionId: "program-server",
        serverModulePath: MAIN,
        serverLocalName: "save",
        entryId: saveEntry,
      },
    ]);
    // Component tag (call ABI), a signal accessor bound live (VarDecl export), and a
    // server-side constant from a module the server graph loads.
    expect(material.externalLinks).toEqual([
      {
        projection: "client",
        importingModulePath: MAIN,
        localName: "Row",
        targetModulePath: "src/Row.tsx",
        exportName: "Row",
        abi: "linked-call/1",
      },
      {
        projection: "client",
        importingModulePath: MAIN,
        localName: "count",
        targetModulePath: "src/state.ts",
        exportName: "count",
        abi: "live-value/1",
      },
      {
        projection: "server",
        importingModulePath: MAIN,
        localName: "LIMIT",
        targetModulePath: "src/limits.ts",
        exportName: "LIMIT",
        abi: "live-value/1",
      },
    ]);
    expect(material.environment).toEqual([]);
    expect(material.profiles.client.projection).toBe("client");
    expect(material.profiles.server.projection).toBe("server");
    expect(material.modules).toHaveLength(1);
    expect(material.modules[0]).toMatchObject({ path: MAIN, directives: [] });
    expect(material.modules[0]!.moduleId).toMatch(/^b3:[0-9a-f]{32}$/u);
  });

  it("binds a non-callable export live", async () => {
    const material = await admitted({
      [MAIN]: `import { THEME } from "../../src/limits";\nexport function Badge() { return <b>{THEME}</b>; }\n`,
    });
    expect(material.externalLinks).toEqual([
      expect.objectContaining({
        projection: "client",
        targetModulePath: "src/limits.ts",
        exportName: "THEME",
        abi: "live-value/1",
      }),
    ]);
  });

  it("refuses an import of an export the application does not have", async () => {
    expect(
      await refusals({
        [MAIN]: `import { Missing } from "../../src/Row";\nexport function List() { return <ul><Missing /></ul>; }\n`,
      }),
    ).toEqual([{ code: "KST_UNRESOLVED_IMPORT", reason: undefined }]);
  });

  it("refuses a default import of a project or program default with user-fault KST_IMPORT_EXPORT_FORM_UNSUPPORTED", async () => {
    const app = {
      ...APP,
      "src/Card.tsx": "export default function Card() { return <p>card</p>; }\n",
    };
    for (const files of [
      {
        [MAIN]: `import Card from "../../src/Card";\nexport function List() { return <ul><Card /></ul>; }\n`,
      },
      {
        [MAIN]: `import Side from "./Side";\nexport function List() { return <ul><Side /></ul>; }\n`,
        "karst-programs/demo/Side.tsx":
          "export default function Side() { return <li>side</li>; }\n",
      },
    ] as readonly Readonly<Record<string, string>>[]) {
      const result = await assemble(files, { app });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
          fault: "user",
          repair: expect.objectContaining({ id: "use-named" }),
        }),
      ]);
    }
  });

  it("refuses a default import of an npm package with user-fault KST_IMPORT_EXPORT_FORM_UNSUPPORTED", async () => {
    const result = await assemble({
      [MAIN]: `import clsx from "clsx";\nexport function Tag() { return <b class={clsx("a")} />; }\n`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
        fault: "user",
        repair: {
          id: "use-named",
          params: { importingModulePath: MAIN, localName: "clsx", specifier: "clsx" },
        },
      }),
    ]);
  });

  it("refuses a server link to a module the accepted server image does not serve", async () => {
    const result = await assemble({
      [MAIN]: `import { count } from "../../src/state";\nexport function read() { "use server"; return count(); }\n`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_LINK_REFUSED",
        repair: {
          id: "revise-program-link",
          params: {
            reason: "wrong-projection",
            projection: "server",
            importingModulePath: MAIN,
            localName: "count",
            module: "src/state.ts",
            export: "count",
          },
        },
      }),
    ]);
  });

  it("admits a bare Solid library import only when the project depends on the package", async () => {
    const files = {
      [MAIN]: `import { template } from "@solidjs/web";\nexport function Tag() { return <b title={String(template)} />; }\n`,
    };
    const refused = await assemble(files);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_PROGRAM_PACKAGE_NOT_PROVIDED",
          repair: {
            id: "add-direct-dependency",
            params: {
              reason: "missing-dependency",
              specifier: "@solidjs/web",
              package: "@solidjs/web",
              importingModulePath: MAIN,
              projection: "client",
            },
          },
        }),
      ]);
    }

    expect(await refusals(files, { packages: ["client:@solidjs/web"] })).toEqual([
      { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
    ]);
  });

  it("refuses a commit directive: a program serves no HTTP handler", async () => {
    const result = await assemble({
      [MAIN]: `export function Tag() { "use autocommit"; return <b />; }\n`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_COMMIT_DIRECTIVE_INVALID",
        repair: {
          id: "fix-commit-directive",
          params: expect.objectContaining({ directive: "use autocommit", reason: "not-handler" }),
        },
      }),
    ]);
  });

  it('refuses a module "use esm" directive', async () => {
    const result = await assemble({
      [MAIN]: `"use esm";\nexport function Tag() { return <b />; }\n`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        repair: {
          id: "choose-supported-execution-profile",
          params: expect.objectContaining({
            reason: "conflicting-execution-directives",
            directive: "use esm",
            executionProfileId: "relaxed/v10",
          }),
        },
      }),
    ]);
  });

  it('preserves a module "use interpreter" directive', async () => {
    const material = await admitted({
      [MAIN]: `"use interpreter";\nexport function Tag() { return <b />; }\n`,
    });
    expect(material.modules[0]!.directives).toEqual(["use interpreter"]);
    expect(material.modules[0]!.source.startsWith(`"use interpreter";`)).toBe(true);
  });

  it("retains a shared helper separately in each host", async () => {
    const material = await admitted({
      [MAIN]: `function label(value: number) { return "#" + value; }
export function save(value: number) { "use server"; return label(value); }
export function Panel() { return <b onClick={() => save(1)}>{label(2)}</b>; }
`,
    });
    expect(
      material.owners.filter((row) => row.localName === "label").map((row) => row.projection),
    ).toEqual(["client", "server"]);
  });

  it("refuses paths outside the program namespace and application source inside it", async () => {
    expect(await refusals({ "src/Other.tsx": "export function O() { return <b />; }\n" })).toEqual([
      { code: "KST_PROGRAM_SOURCE_INVALID", reason: "outside-program" },
    ]);
    expect(
      await refusals(
        { [MAIN]: PANEL },
        {
          app: { ...APP, "karst-programs/demo/Shadow.ts": "export const X = 1;\n" },
        },
      ),
    ).toEqual([{ code: "KST_PROGRAM_SOURCE_INVALID", reason: "namespace-collision" }]);
  });

  it("returns held history diagnostics", async () => {
    expect(await refusals({ [MAIN]: PANEL }, { held: true })).toEqual([
      { code: "KST_HISTORY_INTEGRITY_FAILED", reason: "missing-revision" },
    ]);
  });
});

describe("Program client style candidates", () => {
  it("retains every static class candidate, sorted and unique, without filtering by style epoch", async () => {
    const material = await admitted({
      [MAIN]: `export default function Panel() {
      return <div class="w-13 rotate-12 md:w-auto group peer w-13 unknown-token" />;
    }`,
    });
    expect(material.styleCandidates).toEqual([
      "group",
      "md:w-auto",
      "peer",
      "rotate-12",
      "unknown-token",
      "w-13",
    ]);
    expect(
      programMaterialCodecV1().own(JSON.parse(JSON.stringify(material))).styleCandidates,
    ).toEqual(material.styleCandidates);
  });

  it("does not treat unrelated strings or dynamic fragments as static classes", async () => {
    const material = await admitted({
      [MAIN]: `export default function Panel(props: { width: string }) {
      const unrelated = "w-17";
      return <div class={"w-" + props.width}>{unrelated}</div>;
    }`,
    });
    expect(material.styleCandidates).toEqual([]);
  });

  it("re-assembles identically across a theme edit; the class gets a rule in the epoch that defines it", async () => {
    const BASE = '@import "tailwindcss" source(none);';
    const THEMED = `${BASE} @theme { --color-brand: #123456; }`;
    const program = {
      [MAIN]: `export default function Panel() { return <div class="bg-brand p-2" />; }`,
    };
    // Requalification re-assembles the saved files at the new accepted occurrence and requires
    // byte-identical material (KST_ADMISSION_ARTIFACT_MISMATCH otherwise).
    const saved = await admitted(program, { css: { "styles/app.css": BASE } });
    const requalified = await admitted(program, { css: { "styles/app.css": THEMED } });
    expect(canonicalJson(requalified)).toBe(canonicalJson(saved));
    expect(saved.styleCandidates).toEqual(["bg-brand", "p-2"]);
    // Delivery compiles the stored candidates against the page release's epoch.
    const compileIn = async (css: string) => {
      const built = await buildColdStyleCorpus({
        sourceFiles: [{ path: "styles/app.css", kind: "stylesheet", bytes: encoder.encode(css) }],
        selectedCssPaths: ["styles/app.css"],
        modules: [],
        assets: [],
        candidateDiscovery: "nf",
        provenance: { origin: "session", generationTier: "workspace-author" },
        native: STYLE_NATIVE,
        admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
        catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
      });
      if (built.kind !== "selected") throw new Error(JSON.stringify(built));
      const compiler = await createProgramStyleCompiler({
        epochId: styleEpochForCorpus(built.corpus).epochId,
        corpus: built.corpus,
        native: STYLE_NATIVE,
        catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
      });
      const result = compiler.compile(saved.styleCandidates!);
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result;
    };
    const before = await compileIn(BASE);
    expect(before.classes).toEqual(["p-2"]);
    expect(before.entries.map((entry) => entry.class)).toEqual(["p-2"]);
    const after = await compileIn(THEMED);
    expect(after.classes).toEqual(["bg-brand", "p-2"]);
    expect(after.entries.find((entry) => entry.class === "bg-brand")?.css).toContain(
      "--color-brand",
    );
  });
});

describe("Program assembly: links, dependencies and ownership", () => {
  const READ_LIMIT = `import { LIMIT } from "../../src/limits";\nexport function read() { "use server"; return LIMIT; }\n`;

  it("resolves server links against the served image, and refuses without a retained image", async () => {
    // src/limits.ts is imported by server code but the image does not serve it (for
    // example a "use interpreter" module owned by an NF record): refused before saving.
    expect(await refusals({ [MAIN]: READ_LIMIT }, { served: ["src/server.js"] })).toEqual([
      { code: "KST_PROGRAM_LINK_REFUSED", reason: "wrong-projection" },
    ]);
    expect(await refusals({ [MAIN]: READ_LIMIT }, { served: null })).toEqual([
      { code: "KST_PROGRAM_LINK_REFUSED", reason: "server-image-unavailable" },
    ]);
    const material = await admitted({ [MAIN]: READ_LIMIT });
    expect(material.externalLinks).toEqual([
      expect.objectContaining({ projection: "server", targetModulePath: "src/limits.ts" }),
    ]);
  });

  it("checks a Solid library package against the projection that uses it", async () => {
    const client = {
      [MAIN]: `import { createSignal } from "solid-js";\nexport function Tag() { const [n] = createSignal(1); return <b>{n()}</b>; }\n`,
    };
    expect(await refusals(client, { packages: ["server:solid-js"] })).toEqual([
      { code: "KST_PROGRAM_PACKAGE_NOT_PROVIDED", reason: "missing-dependency" },
    ]);
    expect(await refusals(client, { packages: ["client:solid-js"] })).toEqual([
      { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
    ]);
  });

  it("requires the installed server package and its actual retained binding authority", async () => {
    const server = {
      [MAIN]: `import { z } from "zod";\nexport function check(value: string) { "use server"; return z.string().parse(value); }\n`,
    };
    expect(await refusals(server, { packages: ["server:zod"] })).toEqual([
      { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
    ]);
    expect(await refusals(server)).toEqual([
      { code: "KST_PROGRAM_PACKAGE_NOT_PROVIDED", reason: "missing-dependency" },
    ]);
  });

  it("refuses JSX in server-owned code at save", async () => {
    const result = await assemble({
      [MAIN]: `function view() { return <b>server</b>; }
export function page() { "use server"; const node = view(); return node === undefined; }
`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        repair: {
          id: "choose-supported-execution-profile",
          params: {
            reason: "unsupported-construct",
            kind: "Element",
            modulePath: MAIN,
            localName: "view",
            projection: "server",
            nodeId: expect.stringMatching(/^b3:/u),
          },
        },
      }),
    ]);
  });

  it("refuses a Node builtin import", async () => {
    expect(
      await refusals({
        [MAIN]: `import { readFileSync } from "node:fs";\nexport function read() { "use server"; return readFileSync("x", "utf8"); }\n`,
      }),
    ).toEqual([{ code: "KST_PROGRAM_IMPORT_NOT_BINDABLE", reason: "node-builtin" }]);
  });

  it.each([
    ["karst/auth", "currentUser", "currentUser()"],
    ["karst/storage", "Storage", "Storage.metadata(value)"],
  ])(
    "admits the relaxed server %s bridge and refuses it on the client",
    async (specifier, name, call) => {
      const server = `import { ${name} } from "${specifier}";\nexport function useCap(value: any) { "use server"; return ${call}; }\n`;
      const result = await assembleProgram(
        { programId: "demo", files: [{ path: MAIN, source: server }], selector: SELECTOR },
        {
          ...ports(),
          hostAuthority: async () => ({
            clientLibraryId: null,
            clientEcosystem: new Map(),
            serverModules: {
              [serverInterpreterEnvironmentModulePath(specifier)]: `export const ${name} = 1;\n`,
            },
          }),
        },
      );
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      expect(result.material.sharedProfiles.server.hostBindings).toMatchObject([
        { specifier, exportName: name, profile: "relaxed", adapter: "relaxed-live/v1" },
      ]);
      expect(
        await refusals({
          [MAIN]: `import { ${name} } from "${specifier}";\nexport function Panel() { return <b>{String(${name})}</b>; }\n`,
        }),
      ).toEqual([{ code: "KST_PROGRAM_IMPORT_NOT_BINDABLE", reason: "capability-unsupported" }]);
    },
  );

  it("requires retained host authority for named server database operations", async () => {
    const source =
      'import { create, find, remove } from "karst/db";\nexport async function tasks() { "use server"; const rows = await find({ collection: "tasks" }); await create({ collection: "tasks", data: { title: "new" } }); await remove({ collection: "tasks", id: "one" }); return rows; }\n';
    expect(await refusals({ [MAIN]: source })).toEqual([
      { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
    ]);
    expect(
      await refusals({
        [MAIN]:
          'import { find } from "karst/db";\nexport function Tasks() { return <b>{String(find)}</b>; }\n',
      }),
    ).toEqual([
      {
        code: "KST_SERVER_FUNCTION_INVALID",
        reason: "imported collection operation requires a compiled server function",
      },
    ]);
    expect(
      await refusals({
        [MAIN]:
          'import * as db from "karst/db";\nexport function tasks() { "use server"; return db; }\n',
      }),
    ).toEqual([
      { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
    ]);
  });

  describe("inline server functions", () => {
    const app = {
      ...APP,
      "src/Confirm.tsx":
        "export function Confirm(props: { run: () => Promise<unknown> }) { return <button onClick={() => props.run()}>go</button>; }\n",
    };
    const header =
      'import { Confirm } from "../../src/Confirm";\nimport { LIMIT } from "../../src/limits";\n';
    const BODY = '{ "use server"; return id.length + LIMIT; }';
    const forms = {
      local: `export function Panel(props: { rowId: string }) {\n  const drop = async (id: string) => ${BODY};\n  return <button onClick={() => drop(props.rowId)}>x</button>;\n}\n`,
      attribute: `export function Panel(props: { rowId: string }) {\n  const drop = async (id: string) => ${BODY};\n  return <Confirm run={() => drop(props.rowId)} />;\n}\n`,
      immediate: `export function Panel(props: { rowId: string }) {\n  return <Confirm run={() => (async (id: string) => ${BODY})(props.rowId)} />;\n}\n`,
    };
    const inlineName = /^\$karstInline_[0-9a-f]{32}$/u;

    it("admits local, attribute and immediately-called inline sites as server entries behind a cross-host link", async () => {
      for (const source of Object.values(forms)) {
        const material = await admitted({ [MAIN]: header + source }, { app });
        expect(material.owners.map(({ localName, projection }) => [localName, projection])).toEqual(
          [
            [expect.stringMatching(inlineName), "server"],
            ["Panel", "client"],
          ],
        );
        const name = material.owners[0]!.localName;
        expect(material.serverEntries).toEqual([
          {
            entryId: expect.stringMatching(
              new RegExp(`^server:${MAIN}#\\${name}@b3:[0-9a-f]{32}$`, "u"),
            ),
            modulePath: MAIN,
            localName: name,
          },
        ]);
        expect(material.crossHostLinks).toEqual([
          expect.objectContaining({ localName: name, serverLocalName: name }),
        ]);
        expect(material.crossHostLinks[0]!.entryId).toBe(material.serverEntries[0]!.entryId);
        expect(
          material.externalLinks.map(({ projection, localName }) => [projection, localName]),
        ).toEqual([
          ...(source.includes("<Confirm") ? [["client", "Confirm"]] : []),
          ["server", "LIMIT"],
        ]);
        // Canonical source never contains the appended function; activation re-derives it.
        expect(material.modules[0]!.source).not.toContain("$karstInline_");
        for (const projection of ["client", "server"] as const) {
          const activated = await activateProgramProjection({
            material,
            projection,
            ports: ports({ app }),
            selector: SELECTOR,
          });
          if (!activated.ok) throw new Error(JSON.stringify(activated, null, 2));
          expect(activated.activation.issued.record.externalTargets.map((row) => row.slot)).toEqual(
            projection === "client"
              ? source.includes("<Confirm")
                ? [`external:${MAIN}#Confirm`]
                : []
              : [`external:${MAIN}#LIMIT`],
          );
        }
      }
    });

    it("keeps server code and its site rows out of the client unit", async () => {
      const source =
        'export async function auditSecretFn(id: string) { "use server"; return "AUDIT-SECRET" + id; }\n' +
        'export function Panel(props: { rowId: string }) {\n  return <Confirm run={() => (async (id: string) => { "use server"; return "INLINE-SECRET" + id; })(props.rowId)} />;\n}\n';
      const material = await admitted({ [MAIN]: header + source }, { app });
      const activate = async (projection: "client" | "server") => {
        const activated = await activateProgramProjection({
          material,
          projection,
          ports: ports({ app }),
          selector: SELECTOR,
        });
        if (!activated.ok) throw new Error(JSON.stringify(activated, null, 2));
        return activated.activation;
      };
      const unitText = (activation: Awaited<ReturnType<typeof activate>>) =>
        [...activation.units.values()].map((unit) => new TextDecoder().decode(unit.bytes)).join("");
      const client = await activate("client");
      const server = unitText(await activate("server"));
      // Neither body, nor the withheld function's site rows (its declaration name), reach the client.
      for (const secret of ["INLINE-SECRET", "AUDIT-SECRET", "auditSecretFn"]) {
        expect(unitText(client)).not.toContain(secret);
        expect(server).toContain(secret);
      }
      const unit = client.units.get(MAIN)!;
      // Every row addresses the unit's own NF; the site's body and the withheld function have none.
      expect(unit.unit.sites.length).toBeGreaterThan(0);
      for (const row of unit.unit.sites) {
        let node = unit.node;
        for (const step of row.occurrencePath) node = node.children[step.index]!;
        expect(node).toBeDefined();
        expect(node.id).toBe(row.contentId);
        expect(row.occurrencePath.some((step) => step.parentKind === "InlineServerFunction")).toBe(
          false,
        );
      }
    });

    it("refuses an inline site in a strict module", async () => {
      expect(
        await refusals({ [MAIN]: `"use strict-profile";\n${header}${forms.immediate}` }, { app }),
      ).toContainEqual({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-server-form",
      });
    });

    it("binds a site's capability import on the server projection only", async () => {
      // Refused solely for the absent retained host authority, never as a client capability import.
      expect(
        await refusals(
          {
            [MAIN]:
              'import { remove } from "karst/db";\nimport { Confirm } from "../../src/Confirm";\nexport function Panel(props: { rowId: string }) {\n  return <Confirm run={() => (async (id: string) => { "use server"; await remove({ collection: "projects", id }); })(props.rowId)} />;\n}\n',
          },
          { app },
        ),
      ).toEqual([
        { code: "KST_PROGRAM_SUBMISSION_BASIS_FAILED", reason: "dependency-authority-unavailable" },
      ]);
    });

    it("refuses stored source with a capture at activation (KST_SERVER_FUNCTION_INVALID)", async () => {
      const material = await admitted({ [MAIN]: header + forms.local }, { app });
      const capturing =
        'export function Panel(props: { rowId: string }) {\n  const id = props.rowId;\n  const read = async () => { "use server"; return id; };\n  return <button onClick={() => read()}>x</button>;\n}\n';
      const activated = await activateProgramProjection({
        projection: "client",
        ports: ports({ app }),
        selector: SELECTOR,
        material: {
          ...material,
          modules: material.modules.map((module) => ({ ...module, source: capturing })),
        },
      });
      expect(activated).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({ code: "KST_SERVER_FUNCTION_INVALID" })],
      });
    });

    it("refuses an inline server function held directly in an attribute with a code", async () => {
      expect(
        await refusals(
          {
            [MAIN]: `${header}export function Panel() {\n  return <Confirm run={async () => ${BODY.replace("id.length", "LIMIT")}} />;\n}\n`,
          },
          { app },
        ),
      ).toEqual([
        {
          code: "KST_SERVER_FUNCTION_INVALID",
          reason: expect.stringContaining("attribute run cannot hold an inline server function"),
        },
      ]);
    });

    it("refuses a capture of an enclosing client binding during normalization", async () => {
      expect(
        await refusals({
          [MAIN]:
            'export function Panel(props: { rowId: string }) {\n  const id = props.rowId;\n  const read = async () => { "use server"; return id; };\n  return <button onClick={() => read()}>x</button>;\n}\n',
        }),
      ).toEqual([{ code: "KST_SERVER_FUNCTION_INVALID", reason: "enclosing-capture" }]);
    });

    it("keys each distinct site by its content: identical sites share one entry", async () => {
      const two = await admitted(
        {
          [MAIN]: `${header}export function Panel(props: { rowId: string }) {\n  const a = async (id: string) => ${BODY};\n  const b = async (id: string) => { "use server"; return id.length - LIMIT; };\n  return <button onClick={() => a(props.rowId)}>{String(b)}</button>;\n}\n`,
        },
        { app },
      );
      expect(two.serverEntries).toHaveLength(2);
      expect(two.crossHostLinks).toHaveLength(2);
      const same = await admitted(
        {
          [MAIN]: `${header}export function Panel(props: { rowId: string }) {\n  const a = async (id: string) => ${BODY};\n  return <Confirm run={() => a(props.rowId)} />;\n}\nexport function Other(props: { rowId: string }) {\n  const b = async (id: string) => ${BODY};\n  return <Confirm run={() => b(props.rowId)} />;\n}\n`,
        },
        { app },
      );
      expect(same.serverEntries).toHaveLength(1);
      expect(same.crossHostLinks.map((row) => row.entryId)).toEqual([
        same.serverEntries[0]!.entryId,
      ]);
    });

    it("keeps the entry across edits outside the site and replaces it when the body changes", async () => {
      const entryOf = async (source: string) =>
        (await admitted({ [MAIN]: header + source }, { app })).serverEntries[0]!.entryId;
      const base = await entryOf(forms.immediate);
      expect(await entryOf(forms.immediate.replace("<Confirm ", '<Confirm data-edit="1" '))).toBe(
        base,
      );
      expect(
        await entryOf(forms.immediate.replace("id.length + LIMIT", "id.length * LIMIT")),
      ).not.toBe(base);
    });

    const ROUTER = 'import { query } from "@solidjs/router";\n';
    const SOURCE = 'async (id: string): Promise<string> => { "use server"; return id; }';
    const sourcePositions = {
      "module level": `${ROUTER}export const rows = query(${SOURCE}, "rows");\nexport function Panel() { return <b>{String(rows)}</b>; }\n`,
      "component body": `${ROUTER}export function Panel() {\n  const rows = query(${SOURCE}, "rows");\n  return <b>{String(rows)}</b>;\n}\n`,
    };

    it.each(Object.entries(sourcePositions))(
      "admits a Router query's inline source at %s as a program server function",
      async (_position, source) => {
        const result = await assembleProgram(
          { programId: "demo", files: [{ path: MAIN, source }], selector: SELECTOR },
          {
            ...ports({ packages: ["client:@solidjs/router"] }),
            hostAuthority: async () => ({
              clientLibraryId: `b3:${"c".repeat(32)}`,
              clientEcosystem: new Map([["@solidjs/router", `b3:${"d".repeat(32)}`]]),
              serverModules: {},
            }),
          },
        );
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
        const material = result.material;
        // The query reads the appended server function through its cross-host link; no application source row.
        expect(material.nativeQuerySources).toEqual([]);
        expect(material.serverEntries).toEqual([
          expect.objectContaining({
            modulePath: MAIN,
            localName: expect.stringMatching(inlineName),
          }),
        ]);
        expect(material.crossHostLinks).toEqual([
          expect.objectContaining({ entryId: material.serverEntries[0]!.entryId }),
        ]);
      },
    );

    it.each([
      [
        "a function declaration",
        "export async function listTitles(): Promise<string[]> { return []; }",
      ],
      ["an exported arrow", "export const listTitles = async (): Promise<string[]> => [];"],
      [
        "an exported function expression",
        "export const listTitles = async function (): Promise<string[]> { return []; };",
      ],
    ])(
      'admits %s of a "use server" application module as a Router query source',
      async (_form, declaration) => {
        const result = await assembleProgram(
          {
            programId: "demo",
            files: [
              {
                path: MAIN,
                source: `${ROUTER}import { listTitles } from "../../src/notes";\nexport const titles = query(listTitles, "titles");\nexport function Panel() { return <b>{String(titles)}</b>; }\n`,
              },
            ],
            selector: SELECTOR,
          },
          {
            ...ports({
              app: { ...APP, "src/notes.ts": `"use server";\n${declaration}\n` },
              packages: ["client:@solidjs/router"],
              served: [...SERVED, "src/notes.js"],
            }),
            hostAuthority: async () => ({
              clientLibraryId: `b3:${"c".repeat(32)}`,
              clientEcosystem: new Map([["@solidjs/router", `b3:${"d".repeat(32)}`]]),
              serverModules: {},
            }),
          },
        );
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
        expect(result.material.nativeQuerySources).toEqual([
          expect.objectContaining({
            importingModulePath: MAIN,
            localName: "listTitles",
            targetModulePath: "src/notes.ts",
            exportName: "listTitles",
          }),
        ]);
      },
    );

    it('links a direct client call of a "use server" application module\'s exported arrow as a server call', async () => {
      const material = await admitted(
        {
          [MAIN]:
            'import { listTitles } from "../../src/notes";\nexport function Panel() { return <button onClick={() => listTitles()}>x</button>; }\n',
        },
        {
          app: {
            ...APP,
            "src/notes.ts":
              '"use server";\nexport const listTitles = async (): Promise<string[]> => [];\n',
          },
          served: [...SERVED, "src/notes.js"],
        },
      );
      expect(material.externalLinks).toEqual([
        expect.objectContaining({
          projection: "client",
          localName: "listTitles",
          targetModulePath: "src/notes.ts",
          exportName: "listTitles",
          abi: "linked-call/1",
        }),
      ]);
    });

    it('refuses a typed evaluated export of a "use server" application module as a Router query source', async () => {
      const result = await assembleProgram(
        {
          programId: "demo",
          files: [
            {
              path: MAIN,
              source: `${ROUTER}import { listTitles } from "../../src/notes";\nexport const titles = query(listTitles, "titles");\nexport function Panel() { return <b>{String(titles)}</b>; }\n`,
            },
          ],
          selector: SELECTOR,
        },
        {
          ...ports({
            app: {
              ...APP,
              "src/notes.ts":
                '"use server";\nfunction make() { return async (): Promise<string[]> => []; }\nexport const listTitles: () => Promise<string[]> = make();\n',
            },
            packages: ["client:@solidjs/router"],
            served: [...SERVED, "src/notes.js"],
          }),
          hostAuthority: async () => ({
            clientLibraryId: `b3:${"c".repeat(32)}`,
            clientEcosystem: new Map([["@solidjs/router", `b3:${"d".repeat(32)}`]]),
            serverModules: {},
          }),
        },
      );
      if (result.ok) throw new Error("non-callable query source unexpectedly admitted");
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_PROGRAM_LINK_REFUSED",
          fault: "user",
          repair: expect.objectContaining({
            params: expect.objectContaining({ reason: "wrong-projection", export: "listTitles" }),
          }),
        }),
      ]);
    });

    it.each([
      [
        "nested inside the source",
        `${ROUTER}export const rows = query(async (id: string): Promise<string> => { "use server"; const inner = async (): Promise<string> => { "use server"; return "x"; }; return id + await inner(); }, "rows");\n`,
      ],
      [
        "as the key argument",
        `${ROUTER}import { capped } from "../../src/server";\nexport const rows = query(capped, (async (): Promise<string> => { "use server"; return "rows"; }) as never);\n`,
      ],
    ])(
      "still refuses an inline site %s of a Router query declaration",
      async (_position, source) => {
        const result = await assemble({ [MAIN]: source });
        if (result.ok) throw new Error("Router query inline site unexpectedly admitted");
        expect(result.diagnostics).toEqual([
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            repair: {
              id: "choose-supported-execution-profile",
              params: {
                reason: "unsupported-server-form",
                modulePath: MAIN,
                kind: "InlineServerFunction",
                nodeId: expect.stringMatching(/^b3:/u),
                replacement: "top-level-use-server-function",
              },
            },
          }),
        ]);
      },
    );

    describe("a writing Router query source", () => {
      const WRITE =
        'async (): Promise<string> => { "use server"; await create({ collection: "tasks", data: { title: "x" } }); return "x"; }';
      const DB = 'import { create, find } from "karst/db";\n';
      const effectful = async (source: string): Promise<void> => {
        const result = await assemble({ [MAIN]: source });
        if (result.ok) throw new Error("writing query source unexpectedly admitted");
        expect(result.diagnostics).toEqual([
          expect.objectContaining({
            code: "KST_ROUTER_QUERY_SOURCE_INVALID",
            fault: "user",
            repair: {
              id: "bind-admitted-query-callable",
              params: {
                reason: "effectful",
                path: MAIN,
                start: expect.any(Number),
                end: expect.any(Number),
              },
            },
          }),
        ]);
        const { start, end } = result.diagnostics[0]!.repair.params as {
          start: number;
          end: number;
        };
        // The span is the source function's authored text.
        expect(source.slice(start, end)).toMatch(/^async \(\)/u);
      };

      it.each([
        ["at module level", `${ROUTER}${DB}export const rows = query(${WRITE}, "rows");\n`],
        [
          "in a component body",
          `${ROUTER}${DB}export function Panel() {\n  const rows = query(${WRITE}, "rows");\n  return <b>{String(rows)}</b>;\n}\n`,
        ],
        [
          "through a module helper",
          `${ROUTER}${DB}async function save() { await create({ collection: "tasks", data: { title: "x" } }); }\nexport const rows = query(async (): Promise<string> => { "use server"; await save(); return "x"; }, "rows");\n`,
        ],
        [
          "through a namespace write member",
          `${ROUTER}import * as db from "karst/db";\nexport const rows = query(async (): Promise<string> => { "use server"; await db.remove({ collection: "tasks", id: "one" }); return "x"; }, "rows");\n`,
        ],
      ])("refuses KST_ROUTER_QUERY_SOURCE_INVALID effectful %s", async (_position, source) =>
        effectful(source),
      );

      it("refuses a named program server function source that writes", async () => {
        const source = `${ROUTER}${DB}async function load(): Promise<string> { "use server"; await create({ collection: "tasks", data: { title: "x" } }); return "x"; }\nexport const rows = query(load, "rows");\n`;
        const result = await assemble({ [MAIN]: source });
        expect(
          result.ok ? [] : result.diagnostics.map((row) => [row.code, row.repair.params?.reason]),
        ).toEqual([["KST_ROUTER_QUERY_SOURCE_INVALID", "effectful"]]);
      });

      it("does not refuse a reading source, or a write outside any query source", async () => {
        const source = `${ROUTER}${DB}export const rows = query(async (): Promise<number> => { "use server"; return (await find({ collection: "tasks" })).length; }, "rows");\nexport async function add() { "use server"; await create({ collection: "tasks", data: { title: "x" } }); }\n`;
        expect(
          (await refusals({ [MAIN]: source })).filter(
            (row) => row.code === "KST_ROUTER_QUERY_SOURCE_INVALID",
          ),
        ).toEqual([]);
      });
    });

    it("keeps a module-level async use-server const an inline server function readable during initialization", async () => {
      const material = await admitted(
        {
          [MAIN]: `${header}const drop = async (id: string) => ${BODY};\nconst actions = { drop };\nexport function Panel(props: { rowId: string }) { return <Confirm run={() => actions.drop(props.rowId)} />; }\n`,
        },
        { app },
      );
      // The arrow stays an arrow: `drop` is a client binding holding its inline site's
      // server reference, so `actions` reads it during initialization.
      expect(material.owners.map(({ localName, projection }) => [localName, projection])).toEqual([
        [expect.stringMatching(/^\$karstInline_/u), "server"],
        ["Panel", "client"],
        ["actions", "client"],
        ["drop", "client"],
      ]);
      expect(material.serverEntries).toHaveLength(1);
      expect(material.crossHostLinks).toEqual([
        expect.objectContaining({ entryId: material.serverEntries[0]!.entryId }),
      ]);
    });
  });

  it("names canonical application source as the owner of a program collection declaration", async () => {
    const result = await assemble({
      [MAIN]:
        'import { collection } from "karst/db";\nconst Task = collection("tasks", { title: { type: "text" } });\n',
    });
    if (result.ok) throw new Error("collection schema unexpectedly saved in program material");
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_DECLARES_COLLECTION",
        fault: "user",
        repair: {
          id: "move-collection-to-application",
          params: {
            reason: "canonical-schema-owner",
            modulePath: MAIN,
            collection: "tasks",
            targetModulePath: "src/Row.tsx",
          },
        },
      }),
    ]);
  });

  it("normalizes program JSX identifiers against the relaxed ambient table", async () => {
    // Browser globals resolve through the program table's client rows.
    await admitted({
      [MAIN]:
        "export function View(props: { v: unknown }) { return <b title={navigator.language}>{location.href}{props.v instanceof HTMLInputElement}</b>; }\n",
    });
    expect(
      await refusals({
        [MAIN]: "export function View() { return <b>{notAGlobal}</b>; }\n",
      }),
    ).toEqual([{ code: "KST_UNRESOLVED_IDENTIFIER", reason: undefined }]);
  });

  it("admits Blob construction on the relaxed client and server", async () => {
    for (const constructor of ["Blob", "globalThis.Blob"]) {
      const body = `const csv = ["name", "Zoë", ""].join("\\r\\n");
        const blob = new ${constructor}([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob); URL.revokeObjectURL(url); return blob.size;`;
      const material = await admitted({ [MAIN]: `export function download() { ${body} }` });
      expect(material.profiles.client.id).toBe("relaxed/v10");
      await admitted({ [MAIN]: `export function download() { "use server"; ${body} }` });
    }
  });

  it("refuses an unsupported construct through the program profile", async () => {
    expect(
      await refusals({
        // Async generators require compiled resumable frames: the generator refuses by flavor.
        [MAIN]: `async function* run() { yield 1; }\nexport function View() { return <b>{String(run())}</b>; }\n`,
      }),
    ).toEqual([{ code: "KST_EXECUTION_PROFILE_UNSUPPORTED", reason: "unsupported-construct" }]);
  });

  it("refuses an intrinsic content attribute the browser adapter does not lower at save", async () => {
    const result = await assemble({
      [MAIN]: `export default function View(props: { label: string }) { return <p textContent={props.label}><b>x</b></p>; }\n`,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        repair: {
          id: "choose-supported-execution-profile",
          params: {
            reason: "unsupported-construct",
            kind: "text-content-with-children",
            replacement: "remove-text-content",
            modulePath: MAIN,
            nodeId: expect.stringMatching(/^b3:/u),
          },
        },
      }),
    ]);
  });

  it("assembles a two-module program with a cross-module server call", async () => {
    const API = "karst-programs/demo/api.ts";
    const material = await admitted({
      [API]: `import { LIMIT } from "../../src/limits";\nexport function cap(value: number) { "use server"; return Math.min(value, LIMIT); }\n`,
      [MAIN]: `import { cap } from "./api";\nexport function Panel() { return <button onClick={() => cap(9)}>cap</button>; }\n`,
    });
    expect(material.modules.map((module) => module.path)).toEqual([MAIN, API].sort());
    expect(
      material.owners.map(({ modulePath, localName, projection }) => [
        modulePath,
        localName,
        projection,
      ]),
    ).toEqual(
      [
        [MAIN, "Panel", "client"],
        [API, "cap", "server"],
      ].sort(),
    );
    expect(material.crossHostLinks).toEqual([
      expect.objectContaining({
        importingModulePath: MAIN,
        localName: "cap",
        serverModulePath: API,
        entryId: expect.stringMatching(new RegExp(`^server:${API}#cap@b3:[0-9a-f]+$`)),
      }),
    ]);
    expect(material.externalLinks).toEqual([
      expect.objectContaining({ projection: "server", importingModulePath: API }),
    ]);
  });

  it("admits a program export that reuses an application export name; an import binds the file it names", async () => {
    const result = await assemble({
      [MAIN]:
        `import { Row } from "../../src/Row";\nimport { Row as Local } from "./Row";\n` +
        `export function List() { return <ul><Row label="a" /><Local /></ul>; }\n`,
      "karst-programs/demo/Row.tsx": `export function Row() { return <b />; }\n`,
    });
    if (!result.ok)
      throw new Error(`assembly refused: ${JSON.stringify(result.diagnostics, null, 2)}`);
    // The application `Row` is the only external link; the program `Row` is the program's own.
    expect(
      result.material.externalLinks.map((row) => [
        row.localName,
        row.targetModulePath,
        row.exportName,
      ]),
    ).toEqual([["Row", "src/Row.tsx", "Row"]]);
    const program = {
      files: result.normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    };
    expect(resolvedBindingsV1(program, MAIN, "Row")).toEqual(["src/Row.tsx#Row"]);
    expect(resolvedBindingsV1(program, MAIN, "Local")).toEqual(["karst-programs/demo/Row.tsx#Row"]);
  });

  it("an unread import is a type binding: it links nothing and records no unbound import", async () => {
    const material = await admitted({
      [MAIN]: `import { THEME } from "../../src/limits";\nexport function Tag() { return <b />; }\n`,
    });
    expect(material.externalLinks).toEqual([]);
    expect(material.unboundImports).toEqual([]);
  });

  it("publishes every exported client component as an entry and the default export as the default", async () => {
    const SIDE = "karst-programs/demo/Side.tsx";
    const files = {
      [MAIN]: `import { Side } from "./Side";
function Hidden() { return <i>hidden</i>; }
export function Named() { return <b><Hidden /></b>; }
export async function save(value: number) { "use server"; return value; }
export default function Main() { return <main onClick={() => save(1)}><Side /></main>; }
`,
      [SIDE]: `export function Side() { return <aside />; }\n`,
    };
    const material = await admitted(files);
    // Entries are derived from the saved modules and ownership, not stored beside them.
    expect(Object.keys(material)).not.toContain("clientEntries");
    const activated = await activateProgramProjection({
      material,
      projection: "client",
      ports: ports(),
      selector: SELECTOR,
    });
    if (!activated.ok) throw new Error(JSON.stringify(activated, null, 2));
    // `Hidden` is not exported and `save` is a server entry.
    expect(activated.activation.issued.record.entries).toEqual([
      {
        entryId: `client:${MAIN}#Main`,
        modulePath: MAIN,
        exportName: "Main",
        callAbi: "linked-call/1",
      },
      {
        entryId: `client:${MAIN}#Named`,
        modulePath: MAIN,
        exportName: "Named",
        callAbi: "linked-call/1",
      },
      {
        entryId: `client:${SIDE}#Side`,
        modulePath: SIDE,
        exportName: "Side",
        callAbi: "linked-call/1",
      },
    ]);
    // The default is the units' own `defaultExport` flag.
    expect(defaultEntryOf(activated.activation)).toBe(`client:${MAIN}#Main`);
    // Deterministic: the same source assembles to the same material.
    expect(await admitted(files)).toEqual(material);
  });

  it("saves a program without an exported component, with no entries and no default", async () => {
    const material = await admitted({
      [MAIN]: `function Hidden() { return <i />; }\nexport const LABEL = "x";\n`,
    });
    const activated = await activateProgramProjection({
      material,
      projection: "client",
      ports: ports(),
      selector: SELECTOR,
    });
    if (!activated.ok) throw new Error(JSON.stringify(activated, null, 2));
    expect(activated.activation.issued.record.entries).toEqual([]);
    expect(defaultEntryOf(activated.activation)).toBeNull();
  });

  it("refuses more than one default export, or a default export that is not a client component", async () => {
    const SIDE = "karst-programs/demo/Side.tsx";
    const ambiguous = await assemble({
      [MAIN]: `export default function Main() { return <main />; }\n`,
      [SIDE]: `export default function Side() { return <aside />; }\n`,
    });
    if (ambiguous.ok) throw new Error("expected a refusal");
    expect(ambiguous.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_ENTRY_INVALID",
        fault: "user",
        repair: {
          id: "resubmit-program",
          params: { reason: "ambiguous-default", candidates: [`${MAIN}#Main`, `${SIDE}#Side`] },
        },
      }),
    ]);
    const helper = await assemble({
      [MAIN]: `export default function double(n: number) { return n * 2; }\n`,
    });
    if (helper.ok) throw new Error("expected a refusal");
    expect(helper.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_PROGRAM_CLIENT_ENTRY_INVALID",
        repair: {
          id: "resubmit-program",
          params: { reason: "default-not-component", candidates: [`${MAIN}#double`] },
        },
      }),
    ]);
  });

  it("admits an empty top-level block, which neither projection evaluates", async () => {
    const material = await admitted({ [MAIN]: `${PANEL}{}\n` });
    expect(material.owners.map(({ localName, projection }) => [localName, projection])).toEqual([
      ["Panel", "client"],
      ["audit", "server"],
      ["save", "server"],
    ]);
  });

  it("reports cross-partition ownership faults as system invariants", () => {
    const node = (kind: string, name: string, id: string) =>
      ({ kind, atoms: [name], children: [], id }) as never;
    const a = node("FuncDecl", "a", `b3:${"1".repeat(32)}`);
    const b = node("FuncDecl", "b", `b3:${"2".repeat(32)}`);
    const moduleId = `b3:${"3".repeat(32)}`;
    const files = [
      { path: MAIN, nf: { kind: "Module", atoms: [], children: [a, b], id: moduleId } as never },
    ];
    const owned = (localName: string) => ({
      modulePath: MAIN,
      localName,
      nodeId: "x",
      cellKind: "definition" as const,
    });
    const partition = (partitionId: string, rows: readonly ReturnType<typeof owned>[]) => ({
      partition: {
        partitionId,
        ownedModules: [{ modulePath: MAIN, moduleId }],
        owned: rows,
        crossHostLinks: [],
      },
      modules: [{ path: MAIN, body: [] }],
      entries: [],
    });
    const faults = checkProgramPartitionOwnership(
      files,
      partition("program-client", [owned("a"), owned("a")]),
      partition("program-server", [owned("a")]),
    );
    expect(faults.map((row) => [row.code, row.fault, row.repair.params?.check]).sort()).toEqual([
      ["KST_ADMISSION_ARTIFACT_MISMATCH", "system", "owner-gap"],
      ["KST_ADMISSION_ARTIFACT_MISMATCH", "system", "owner-overlap"],
    ]);
  });
});

// Backlog #1028: strict programs receive `karst/db` as strict call grants.
describe("strict programs and karst/db", () => {
  const app = {
    ...APP,
    "src/schema.ts":
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true } });\n',
  };
  const bridge = {
    [serverInterpreterEnvironmentModulePath("karst/db")]:
      "export const find = 1; export const create = 1; export const update = 1; export const remove = 1;\n",
  };
  const host =
    (serverModules: Readonly<Record<string, string>>): ProgramAssemblyPorts["hostAuthority"] =>
    async () => ({
      clientLibraryId: `b3:${"c".repeat(32)}`,
      clientEcosystem: new Map(),
      serverModules,
    });
  const strictPorts = (serverModules: Readonly<Record<string, string>>): ProgramAssemblyPorts => ({
    ...ports({ app, packages: ["client:solid-js"] }),
    hostAuthority: host(serverModules),
  });
  const strictAssemble = (
    source: string,
    serverModules: Readonly<Record<string, string>> = bridge,
  ) =>
    assembleProgram(
      {
        programId: "demo",
        files: [{ path: MAIN, source }],
        selector: SELECTOR,
        programProfile: "strict",
      },
      strictPorts(serverModules),
    );
  const DB = `"use server";
import { find, create, update, remove } from "karst/db";
export function list() { return find({ collection: "projects" }); }
export function add(title: string) { return create({ collection: "projects", data: { title } }); }
export function rename(id: string, title: string) { return update({ collection: "projects", id, data: { title } }); }
export function drop(id: string) { return remove({ collection: "projects", id }); }
`;

  it("saves find, create, update and remove as strict call grants that qualify again at activation", async () => {
    const result = await strictAssemble(DB);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    expect(result.material.programProfile).toBe("strict");
    const server = result.material.sharedProfiles.server;
    expect(server.modules).toEqual([{ modulePath: MAIN, profile: "strict" }]);
    expect(
      server.hostBindings.map((row) => [
        row.specifier,
        row.exportName,
        row.profile,
        row.operation,
        row.adapter,
      ]),
    ).toEqual(
      ["create", "find", "remove", "update"].map((name) => [
        "karst/db",
        name,
        "strict",
        "call",
        "strict-data/v1",
      ]),
    );
    for (const projection of ["client", "server"] as const) {
      const activated = await activateProgramProjection({
        material: result.material,
        projection,
        ports: strictPorts(bridge),
        selector: SELECTOR,
      });
      if (!activated.ok) throw new Error(JSON.stringify(activated, null, 2));
    }
  });

  it("refuses a missing installed bridge with a coded diagnostic", async () => {
    const result = await strictAssemble(DB, {});
    expect(
      result.ok
        ? []
        : result.diagnostics.map((row) => [
            row.code,
            row.fault,
            row.repair.id,
            row.repair.params?.reason,
          ]),
    ).toEqual([
      [
        "KST_INTERPRETER_EVALUATION_INVALID",
        "system",
        "report-system-fault",
        "host-binding-unavailable",
      ],
    ]);
  });

  it("binds no package through the application's bridge in strict code: a package export is a live read", async () => {
    // zod is installed and the application image serves its bridge, which links the project's copy
    // when the project declares zod. Strict code cannot bind it, so it never reads that copy.
    const zodBridge = {
      ...bridge,
      [serverInterpreterEnvironmentModulePath("zod")]: "export const z = 1;\n",
    };
    const result = await assembleProgram(
      {
        programId: "demo",
        selector: SELECTOR,
        programProfile: "strict",
        files: [
          {
            path: MAIN,
            source: `"use server";\nimport { z } from "zod";\nexport function shape() { return typeof z; }\n`,
          },
        ],
      },
      {
        ...ports({ app, packages: ["client:solid-js", "server:zod"] }),
        hostAuthority: host(zodBridge),
      },
    );
    expect(
      result.ok
        ? []
        : result.diagnostics.map((row) => [
            row.code,
            row.repair.params?.kind,
            row.repair.params?.binding,
          ]),
    ).toContainEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
      "host-registry",
      `environment:${MAIN}#z`,
    ]);
    expect(result.ok).toBe(false);
  });

  it("refuses strict live bindings and strict client execution with codes at assembly and activation", async () => {
    const assembled = await strictAssemble(
      `"use server";\nimport { drizzle } from "karst/db";\nexport function handle() { return drizzle; }\n`,
    );
    expect(
      assembled.ok
        ? []
        : assembled.diagnostics.map((row) => [
            row.code,
            row.repair.params?.kind,
            row.repair.params?.binding,
          ]),
    ).toContainEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
      "host-registry",
      `environment:${MAIN}#drizzle`,
    ]);
    // A strict client component: client host bindings are live, and strict client execution is out of scope.
    const client = await strictAssemble(
      'import { createSignal } from "solid-js";\nexport function Panel() { const [n] = createSignal(1); return <p>{n()}</p>; }\n',
    );
    expect(client.ok).toBe(false);
    if (client.ok) throw new Error("strict client component saved");
    expect(client.diagnostics.map((row) => row.repair.params?.reason)).toEqual(
      expect.arrayContaining(["unsupported-projection", "unsupported-construct"]),
    );
    // Stored material whose profile carries a strict live row does not activate: its saved source
    // assembles to the call grant again, and the issuers refuse the differing material (roster-changed).
    const saved = await strictAssemble(DB);
    if (!saved.ok) throw new Error(JSON.stringify(saved.diagnostics, null, 2));
    const server = saved.material.sharedProfiles.server;
    const material = {
      ...saved.material,
      sharedProfiles: {
        ...saved.material.sharedProfiles,
        server: {
          ...server,
          hostBindings: server.hostBindings.map((row) =>
            row.exportName === "find" ? { ...row, operation: "live" as const } : row,
          ),
        },
      },
    };
    expect(
      await activateProgramProjection({
        material,
        projection: "server",
        ports: strictPorts(bridge),
        selector: SELECTOR,
      }),
    ).toEqual({ ok: false, diagnostics: [], drift: { row: null } });
  });
});

describe("Program assembly preparation", () => {
  /** Calls per span name while `run` executes, as a harness sink observes them. */
  async function observedSpans<T>(
    run: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly calls: ReadonlyMap<string, number> }> {
    const calls = new Map<string, number>();
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = slot.__karstWorkSinkV1;
    slot.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) =>
        calls.set(`#${name}`, (calls.get(`#${name}`) ?? 0) + amount),
      mark: () => undefined,
      span: (name: string) => calls.set(name, (calls.get(name) ?? 0) + 1),
    };
    try {
      return { value: await run(), calls };
    } finally {
      slot.__karstWorkSinkV1 = previous;
    }
  }
  const image = asReleaseImageId(`b3:${"9".repeat(32)}`);

  it("prepares each projection once per assembly and keeps the prepared results", async () => {
    const { value: result, calls } = await observedSpans(() => assemble({ [MAIN]: PANEL }));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    // One interpreted successor prepares each projection's unit once.
    expect(calls.get("service.interpreted.successor")).toBe(1);
    expect(calls.get("#service.interpreted.units-prepared.client")).toBe(1);
    expect(calls.get("#service.interpreted.units-prepared.server")).toBe(1);
    for (const projection of ["client", "server"] as const) {
      const prepared = result.prepared[projection];
      expect(prepared.record.projection).toBe(projection);
      expect([...prepared.units.keys()]).toEqual([MAIN]);
      expect(prepared.record.units).toEqual([{ path: MAIN, unitId: prepared.units.get(MAIN)!.id }]);
      expect(prepared.admitted.id).toBe(prepared.id);
      // The record commits the saved profile's host bindings and grants.
      expect(prepared.record.hostBindings).toEqual(
        result.material.sharedProfiles[projection].hostBindings,
      );
      expect(prepared.record.callGrants).toEqual(
        result.material.sharedProfiles[projection].callGrants,
      );
    }
  });

  it("derives each activation record from the saved basis once per image, preparing no unit", async () => {
    const result = await assemble({ [MAIN]: PANEL });
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    const revisionId = `mpr1_b3:${"c".repeat(32)}` as const;
    const { value: records, calls } = await observedSpans(async () =>
      Promise.all(
        (["client", "server"] as const).flatMap((projection) =>
          [image, image].map((releaseImageId) =>
            programActivationRecordV1({
              basis: result.basis,
              projection,
              releaseImageId,
              revisionId,
            }),
          ),
        ),
      ),
    );
    for (const [index, projection] of (
      ["client", "client", "server", "server"] as const
    ).entries()) {
      const record = records[index]!;
      if (!record.ok) throw new Error(JSON.stringify(record.diagnostics, null, 2));
      const saved = result.prepared[projection];
      // The saved units by reference; the image is written into the external-target table only.
      expect(record.activation.issued.record.units).toEqual(saved.record.units);
      expect([...record.activation.units.values()].map((unit) => unit.id)).toEqual(
        [...saved.units.values()].map((unit) => unit.id),
      );
      expect(
        record.activation.issued.record.externalTargets.every(
          (row) => row.target.kind === "external-image" && row.target.releaseImageId === image,
        ),
      ).toBe(true);
      expect(record.activation.issued.record.siteRosterId === null).toBe(projection === "server");
    }
    expect(calls.get("#project-service.program-activation-record.prepared.client")).toBe(1);
    expect(calls.get("#project-service.program-activation-record.prepared.server")).toBe(1);
    expect(calls.get("#project-service.program-activation-record.reused.client")).toBe(1);
    // Unit facts come from the save's qualification; only composition runs.
    expect(calls.has("#service.interpreted.units-prepared.client")).toBe(false);
    expect(calls.has("nf.prepare-cold")).toBe(false);
    expect(calls.get("#nf.issuer-unit.reused")).toBe(2);
    expect(calls.has("#nf.issuer-unit.checked")).toBe(false);
    // Each new activation record is hashed once; its units keep their saved ids by reference.
    const activations = [records[0]!, records[2]!].map((record) =>
      record.ok ? record.activation : undefined,
    );
    expect(calls.get("#program.nf-record-id.bytes")).toBe(
      activations.reduce((sum, activation) => sum + activation!.issued.recordBytes.byteLength, 0),
    );
    expect(calls.has("#program.nf-unit-id.bytes")).toBe(false);
  });

  it("commits the strict-to-relaxed call grants of a mixed program to its record", async () => {
    const strict = `"use server";\n"use strict-profile";\nimport { helper } from "./Helper";\nexport function run() { return helper(1); }\n`;
    const helper = `"use server";\nexport function helper(value: number) { return value + 1; }\n`;
    const { value: result, calls } = await observedSpans(() =>
      assemble({
        "karst-programs/demo/Run.ts": strict,
        "karst-programs/demo/Helper.ts": helper,
      }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    const grants = result.material.sharedProfiles.server.callGrants;
    expect(grants.map((row) => [row.from.modulePath, row.to.modulePath, row.to.localName])).toEqual(
      [["karst-programs/demo/Run.ts", "karst-programs/demo/Helper.ts", "helper"]],
    );
    expect(result.prepared.server.record.callGrants).toEqual(grants);
    // Grants come from the prepared units, before the record: still one preparation per unit.
    expect(calls.get("service.interpreted.successor")).toBe(1);
    expect(calls.get("#service.interpreted.units-prepared.server")).toBe(2);
  });
});

describe("installed program dependency port", () => {
  const roots: string[] = [];
  let port: ReturnType<typeof installedProgramDependencies>;
  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-program-dependency-port-"));
    roots.push(root);
    const lock = (name: string, version: string) => ({
      version,
      resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
      integrity: `sha512-${name}`,
    });
    const dependencies = { yaml: "2.8.0", "drizzle-orm": "1.0.0-rc.4" };
    port = installedProgramDependencies(
      await writeProjectDependencies(root, {
        manifest: { name: "project", version: "0.0.0", dependencies },
        npmLock: {
          name: "project",
          version: "0.0.0",
          lockfileVersion: 3,
          packages: {
            "": { name: "project", version: "0.0.0", dependencies },
            "node_modules/zod": lock("zod", "4.1.0"),
            "node_modules/drizzle-orm": lock("drizzle-orm", "1.0.0-rc.4"),
            "node_modules/tailwindcss": lock("tailwindcss", "4.1.0"),
            "node_modules/yaml": lock("yaml", "2.8.0"),
          },
        },
      }),
    );
  });
  afterAll(async () => {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  });

  it("admits client specifiers by the bare import rule", () => {
    expect(port.dependsOn("yaml/sub", "client", "relaxed")).toBe(true);
    expect(port.dependsOn("solid-js", "client", "relaxed")).toBe(true);
    expect(port.dependsOn("clsx/lite", "client", "strict")).toBe(false);
    expect(port.dependsOn("tailwindcss", "client", "relaxed")).toBe(false);
  });

  it("admits relaxed server specifiers by the bare import rule and strict ones by the roster", () => {
    // Relaxed: a declared direct dependency, whether or not the strict roster names it.
    expect(port.dependsOn("yaml", "server", "relaxed")).toBe(true);
    expect(port.dependsOn("zod", "server", "relaxed")).toBe(false);
    expect(port.dependsOn("drizzle-orm", "server", "relaxed")).toBe(true);
    expect(port.dependsOn("drizzle-orm/unlisted-entry", "server", "relaxed")).toBe(false);
    // Strict: the roster with an installed package.
    expect(port.dependsOn("yaml", "server", "strict")).toBe(false);
    expect(port.dependsOn("zod", "server", "strict")).toBe(true);
    expect(port.dependsOn("drizzle-orm", "server", "strict")).toBe(true);
    expect(port.dependsOn("drizzle-orm/unlisted-entry", "server", "strict")).toBe(false);
    expect(port.dependsOn("tailwindcss", "server", "strict")).toBe(false);
    expect(port.dependsOn("solid-js", "server", "strict")).toBe(false);
  });
});

describe("Program material codec", () => {
  it("preserves legacy material bytes and content identity without a candidate roster", async () => {
    const { styleCandidates: _candidates, ...legacy } = await admitted({ [MAIN]: PANEL });
    const before = JSON.stringify(legacy);
    const owned = programMaterialCodecV1().own(JSON.parse(before));
    expect(owned).toEqual(legacy);
    expect(Object.hasOwn(owned, "styleCandidates")).toBe(false);
    expect(hashCanonicalId("b3:", encoder.encode(JSON.stringify(owned)))).toBe(
      hashCanonicalId("b3:", encoder.encode(before)),
    );
  });

  it("round-trips through the store's material owner", async () => {
    const material = await admitted({ [MAIN]: PANEL });
    const codec = programMaterialCodecV1();
    const owned = ownProgramMaterial(codec, JSON.parse(JSON.stringify(material)));
    expect(owned).toEqual(material);
    expect(Object.isFrozen(owned.modules[0])).toBe(true);
  });

  it("rejects unknown fields and oversize material", async () => {
    const material = await admitted({ [MAIN]: PANEL });
    const codec = programMaterialCodecV1();
    const copy = () =>
      JSON.parse(JSON.stringify(material)) as Record<string, unknown> & {
        modules: Record<string, unknown>[];
      };

    expect(() => codec.own({ ...copy(), extra: 1 })).toThrow(/extra own key/u);
    const nested = copy();
    nested.modules[0]!.extra = true;
    expect(() => codec.own(nested)).toThrow(/extra own key/u);
    const unsorted = copy();
    unsorted.owners = [...(unsorted.owners as unknown[])].reverse();
    expect(() => codec.own(unsorted)).toThrow(/sorted/u);

    const crossHost = copy();
    (crossHost.crossHostLinks as Record<string, unknown>[])[0]!.entryId = "server:elsewhere";
    expect(() => codec.own(crossHost)).toThrow(/server entry/u);
    const duplicateOwner = copy();
    duplicateOwner.owners = [
      ...(duplicateOwner.owners as unknown[]),
      (duplicateOwner.owners as unknown[]).at(-1),
    ];
    expect(() => codec.own(duplicateOwner)).toThrow(/duplicate-free/u);

    const small = programMaterialCodecV1(256);
    expect(() => small.own(copy())).toThrow(/exceeds 256 canonical bytes/u);
    expect(() => ownProgramMaterial(small, copy())).toThrow(/exceeds 256/u);
  });
});

describe("Program template holes (KST_UNFILLED_TEMPLATE_HOLE)", () => {
  const slots = async (source: string) => {
    const result = await assemble({ [MAIN]: source });
    if (result.ok) throw new Error("assembly unexpectedly admitted");
    return result.diagnostics.map((row) => ({
      code: row.code,
      fault: row.fault,
      slot: row.repair.params?.slot,
    }));
  };

  it("refuses a hole call with its literal name", async () => {
    expect(
      await slots(
        `import { hole } from "karst/templates";\nexport function Panel() { return <p>{hole<string>("title")}</p>; }\n`,
      ),
    ).toEqual([{ code: "KST_UNFILLED_TEMPLATE_HOLE", fault: "user", slot: "title" }]);
  });

  it("refuses an aliased hole import", async () => {
    expect(
      await slots(
        `import { hole as slot } from "karst/templates";\nexport function Panel() { return <p>{slot<string>("label")}</p>; }\n`,
      ),
    ).toEqual([{ code: "KST_UNFILLED_TEMPLATE_HOLE", fault: "user", slot: "label" }]);
  });

  it("refuses a non-call use and names the local binding", async () => {
    expect(
      await slots(
        `import { hole } from "karst/templates";\nconst h = hole;\nexport function Panel() { return <p>{String(h)}</p>; }\n`,
      ),
    ).toEqual([{ code: "KST_UNFILLED_TEMPLATE_HOLE", fault: "user", slot: "hole" }]);
  });
});

describe("Program warm assembly", () => {
  const HELPER = "karst-programs/demo/Helper.ts";
  const EXTRA = "karst-programs/demo/Extra.tsx";
  const BASE: Readonly<Record<string, string>> = Object.freeze({
    [MAIN]: `import { Row } from "../../src/Row";\nimport { label } from "./Helper";\nexport function Panel() { return <ul><Row label={label(1)} /></ul>; }\n`,
    [HELPER]: `export function label(value: number): string { return "n" + value; }\nexport function unused(value: number): number { return value; }\n`,
  });
  const MOVED = Object.freeze({
    ...SELECTOR,
    acceptedRevisionId: `apr2_b3:${"c".repeat(32)}`,
  }) as AcceptedProjectRevisionSelectorV2;

  type Observed = ReadonlyMap<string, number>;
  /** Work counters (`#name`, summed) and spans (`name`, calls) while `run` executes. */
  async function observed<T>(
    run: () => Promise<T>,
  ): Promise<{ readonly value: T; readonly work: Observed }> {
    const work = new Map<string, number>();
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = slot.__karstWorkSinkV1;
    slot.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) =>
        work.set(`#${name}`, (work.get(`#${name}`) ?? 0) + amount),
      mark: () => undefined,
      span: (name: string) => work.set(name, (work.get(name) ?? 0) + 1),
    };
    try {
      return { value: await run(), work };
    } finally {
      slot.__karstWorkSinkV1 = previous;
    }
  }
  const at = (work: Observed, name: string) => work.get(`#${name}`) ?? 0;

  async function assembleFrom(
    files: Readonly<Record<string, string>>,
    previous: ProgramAssemblyResult | undefined,
    options: Parameters<typeof ports>[0] & {
      readonly selector?: AcceptedProjectRevisionSelectorV2;
      readonly covered?: unknown;
      /** The paths the save changes, under auto-reprint. */
      readonly reprint?: readonly string[];
    } = {},
  ): Promise<ProgramAssemblyResult> {
    const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
    return assembleProgram(
      {
        programId: "demo",
        files: sources,
        selector: options.selector ?? SELECTOR,
        ...(previous === undefined || !previous.ok ? {} : { basis: previous.basis }),
        ...(options.covered === undefined ? {} : { covered: options.covered as never }),
        ...(options.reprint === undefined ? {} : { reprint: new Set(options.reprint) }),
      },
      ports(options),
    );
  }
  function ok(result: ProgramAssemblyResult): Extract<ProgramAssemblyResult, { ok: true }> {
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics, null, 2));
    return result;
  }
  /** Units, records and material: what cold and warm assembly must produce byte-identically. */
  function fingerprint(result: ProgramAssemblyResult): string {
    const assembled = ok(result);
    return canonicalJson({
      material: assembled.material,
      projections: (["client", "server"] as const).map((projection) => {
        const prepared = assembled.prepared[projection];
        return {
          record: prepared.record,
          id: prepared.id,
          units: [...prepared.units].map(([path, unit]) => [path, unit.id, encodeUnit(unit)]),
        };
      }),
    } as never);
  }
  const encodeUnit = (unit: { readonly unit: unknown }) => canonicalJson(unit.unit as never);
  /** A saved program's stored module source: what the next submission starts from. */
  const canonical = (result: ProgramAssemblyResult): Readonly<Record<string, string>> =>
    Object.fromEntries(ok(result).material.modules.map((module) => [module.path, module.source]));
  const replace = (
    files: Readonly<Record<string, string>>,
    path: string,
    from: string,
    to: string,
  ) => {
    if (!files[path]!.includes(from)) throw new Error(`${path} lacks ${from}`);
    return { ...files, [path]: files[path]!.replace(from, to) };
  };

  const EDITS: readonly [
    string,
    (files: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
  ][] = [
    ["body edit", (files) => replace(files, MAIN, "label(1)", "label(2)")],
    ["helper edit", (files) => replace(files, HELPER, `"n" + value`, `"m" + value`)],
    [
      "export rename",
      (files) =>
        replace(
          replace(files, HELPER, "function label(", "function caption("),
          MAIN,
          `import { label } from "./Helper";`,
          `import { caption as label } from "./Helper";`,
        ),
    ],
    [
      "add module",
      (files) => ({ ...files, [EXTRA]: `export function Extra() { return <p>extra</p>; }\n` }),
    ],
    [
      "remove module",
      (files) =>
        Object.fromEntries(
          Object.entries(files)
            .filter(([path]) => path !== HELPER)
            .map(([path, source]) => [
              path,
              path === MAIN
                ? source
                    .replace(`import { label } from "./Helper";\n`, "")
                    .replace("label(1)", `"n1"`)
                : source,
            ]),
        ),
    ],
    [
      "client-to-server call added",
      (files) =>
        replace(
          replace(
            files,
            MAIN,
            `import { Row }`,
            `import { capped } from "../../src/server";\nimport { Row }`,
          ),
          MAIN,
          "<ul>",
          "<ul onClick={() => capped(1)}>",
        ),
    ],
  ];

  for (const [name, edit] of EDITS) {
    it(`assembles warm byte-identically to cold: ${name}`, async () => {
      const before = ok(await assembleFrom(BASE, undefined));
      const start = canonical(before);
      const after = edit(start);
      const warm = await assembleFrom(after, before);
      const cold = await assembleFrom(after, undefined);
      expect(fingerprint(warm)).toBe(fingerprint(cold));
      // And back: the warm predecessor of a warm assembly is as good as a cold one.
      expect(fingerprint(await assembleFrom(start, warm))).toBe(fingerprint(before));
    });
  }

  // A component's body is outside its public contract: the edit normalizes the component's module
  // alone and leaves its importer's NF, warm byte-identically to cold.
  it("assembles warm byte-identically to cold: imported component body edit", async () => {
    const CARD = "karst-programs/demo/Card.tsx";
    const base = {
      ...BASE,
      [CARD]: `export function Card(props: { title: string }) { return <h2>{props.title} a</h2>; }\n`,
      [MAIN]: `import { Card } from "./Card";\nimport { label } from "./Helper";\nexport function Panel() { return <ul><Card title={label(1)} /></ul>; }\n`,
    };
    const before = ok(await assembleFrom(base, undefined));
    const start = canonical(before);
    const after = replace(start, CARD, "a</h2>", "b</h2>");
    const warm = await assembleFrom(after, before);
    const cold = await assembleFrom(after, undefined);
    expect(fingerprint(warm)).toBe(fingerprint(cold));
  });

  it("prepares the same units with and without assembly records; a record-only module is a unit with no body", async () => {
    const ALONE = "karst-programs/demo/Issues.assembly.ts";
    const record = (key: string, collection = "issues") => {
      const fields = {
        id: `a:${key}`,
        blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
        params: { collection },
        parts: { main: { state: "present" as const, instance: `i:${key}` } },
        borrowed: {},
      };
      return `${assemblyMarker({ ...fields, seal: assemblyRecordSealV1(fields) })}\n`;
    };
    // Above code that imports, in the imported module, and alone in a module nothing imports.
    const recorded = {
      [MAIN]: `${record("main")}${BASE[MAIN]}`,
      [HELPER]: `${record("helper")}${BASE[HELPER]}`,
      [ALONE]: record("alone"),
    };
    const plain = ok(await assembleFrom(BASE, undefined));
    const held = ok(await assembleFrom(recorded, undefined));
    expect(canonical(held)).toEqual(recorded);
    for (const projection of ["client", "server"] as const) {
      const units = (result: typeof plain) =>
        new Map(
          [...result.prepared[projection].units].map(([path, prepared]) => {
            // The unit carries its module's NF, and so the record; everything else must not know of it.
            // Site spans are source offsets, which the record's comment shifts.
            const { moduleId: _moduleId, sites, ...unit } = prepared.unit;
            const statements = moduleStatements(prepared.node);
            return [
              path,
              {
                unit,
                sites: sites.map(({ span: _span, ...site }) => site),
                body: prepared.unit.body.map((index) => statements[index]!.id),
              },
            ] as const;
          }),
        );
      const [before, after] = [units(plain), units(held)];
      // The record changes a module's identity and nothing a unit links, owns or evaluates.
      expect(after.get(ALONE)).toMatchObject({
        body: [],
        unit: { body: [], owned: [], exports: [], bindings: [] },
      });
      after.delete(ALONE);
      expect(canonicalJson([...after] as never)).toBe(canonicalJson([...before] as never));
      expect(held.prepared[projection].units.get(MAIN)!.unit.moduleId).not.toBe(
        plain.prepared[projection].units.get(MAIN)!.unit.moduleId,
      );
    }
    // Warm assembly equals cold when only a record changes, and when code changes beside one.
    for (const next of [
      { ...recorded, [ALONE]: record("alone", "tasks") },
      replace(recorded, MAIN, "label(1)", "label(2)"),
      Object.fromEntries(Object.entries(recorded).filter(([path]) => path !== ALONE)),
    ]) {
      expect(fingerprint(await assembleFrom(next, held))).toBe(
        fingerprint(await assembleFrom(next, undefined)),
      );
    }
    // Auto-reprint stores the record in its canonical form at the top of each module, under the same ids.
    const printed = ok(await assembleFrom(recorded, undefined, { reprint: Object.keys(recorded) }));
    expect(printed.material.modules.map((module) => module.moduleId)).toEqual(
      held.material.modules.map((module) => module.moduleId),
    );
    for (const module of printed.material.modules)
      expect(
        /^\/\*\* @assembly a:[a-z0-9]+ r:[0-9a-f]{32} \*\/\n/u.test(module.source),
        module.path,
      ).toBe(true);
    expect(
      canonical(
        await assembleFrom(canonical(printed), printed, { reprint: Object.keys(recorded) }),
      ),
    ).toEqual(canonical(printed));
  });

  it("stores each module's submitted text, comments and blank lines included", async () => {
    const authored = Object.fromEntries(
      Object.entries(BASE).map(([path, source]) => [path, `// kept: ${path}\n\n\n${source}\n\n`]),
    );
    const base = ok(await assembleFrom(authored, undefined));
    expect(canonical(base)).toEqual(authored);
    // A helper edit re-derives its unchanged importer, which keeps its own text too.
    const edited = replace(authored, HELPER, `"n" + value`, `"m"   +   value`);
    expect(canonical(await assembleFrom(edited, base))).toEqual(edited);
    expect(canonical(await assembleFrom(edited, undefined))).toEqual(edited);
  });

  it("stores the canonical print of each module a save changes under auto-reprint, with the same module ids", async () => {
    const authored = Object.fromEntries(
      Object.entries(BASE).map(([path, source]) => [path, `// kept: ${path}\n\n\n${source}\n\n`]),
    );
    const all = Object.keys(authored);
    const kept = ok(await assembleFrom(authored, undefined));
    const printed = ok(await assembleFrom(authored, undefined, { reprint: all }));
    expect(printed.material.modules.map((module) => module.moduleId)).toEqual(
      kept.material.modules.map((module) => module.moduleId),
    );
    for (const path of all) expect(canonical(printed)[path], path).not.toBe(authored[path]);
    // The print is stable: submitting it again stores it unchanged.
    expect(canonical(await assembleFrom(canonical(printed), printed, { reprint: all }))).toEqual(
      canonical(printed),
    );
    expect(canonical(await assembleFrom(canonical(printed), undefined))).toEqual(
      canonical(printed),
    );
    // A save that edits one module reprints that module only, warm and cold alike.
    const edited = replace(canonical(kept), HELPER, `"n" + value`, `"m"   +   value`);
    const warm = await assembleFrom(edited, kept, { reprint: [HELPER] });
    const cold = await assembleFrom(edited, undefined, { reprint: [HELPER] });
    expect(fingerprint(warm)).toBe(fingerprint(cold));
    expect(canonical(warm)[HELPER]).not.toBe(edited[HELPER]);
    expect(canonical(warm)[HELPER]).toContain(`"m" + value`);
    expect(canonical(warm)[MAIN]).toBe(authored[MAIN]);
  });

  it("refuses with the printer's diagnostic when auto-reprint cannot print a changed module", async () => {
    // The printer cannot place a comment above a `case`.
    const commented = {
      ...BASE,
      [HELPER]: `export function label(value: number): string {
  switch (value) {
    // before case
    case 1:
      return "one";
    default:
      return "n" + value;
  }
}
`,
    };
    expect((await assembleFrom(commented, undefined)).ok).toBe(true);
    const reprinted = await assembleFrom(commented, undefined, { reprint: [HELPER] });
    expect(reprinted).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_COMMENT_PLACEMENT_UNSUPPORTED" }],
    });
  });

  it("normalizes and prepares only the edited modules across two warm edits", async () => {
    const base = ok(await assembleFrom(BASE, undefined));
    const once = replace(canonical(base), MAIN, "label(1)", "label(2)");
    const { value: first, work: firstWork } = await observed(() => assembleFrom(once, base));
    ok(first);
    // One module normalized (plus nothing of the application); one unit per projection prepared.
    expect(at(firstWork, "nf.normalize-project.modules")).toBe(1);
    expect(at(firstWork, "service.interpreted.units-prepared.client")).toBe(1);
    expect(at(firstWork, "service.interpreted.units-prepared.server")).toBe(1);
    expect(firstWork.get("nf.prepare-cold") ?? 0).toBe(0);
    const twice = replace(once, HELPER, `"n" + value`, `"m" + value`);
    const { value: second, work: secondWork } = await observed(() => assembleFrom(twice, first));
    ok(second);
    // The annotated helper's contract is unchanged: its importer is neither re-normalized nor re-prepared.
    expect(at(secondWork, "nf.normalize-project.modules")).toBe(1);
    expect(at(secondWork, "service.interpreted.units-prepared.client")).toBe(1);
    expect(at(secondWork, "service.interpreted.units-prepared.server")).toBe(1);
    expect(at(secondWork, "nf.issuer-unit.checked")).toBeLessThanOrEqual(2);
    expect(fingerprint(second)).toBe(fingerprint(await assembleFrom(twice, undefined)));
  });

  it("serves its program NF from the basis without normalizing", async () => {
    const assembled = ok(await assembleFrom(BASE, undefined));
    const { value: normalized, work } = await observed(async () => assembled.normalized);
    expect(at(work, "nf.normalize-project.modules")).toBe(0);
    expect(normalized.files.map((file) => file.path)).toEqual(
      [...Object.keys(APP), ...Object.keys(BASE)].sort(),
    );
    // The served NF resolves the program's imports to the files they name.
    const program = {
      files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    };
    expect(resolvedBindingsV1(program, MAIN, "label")).toEqual([`${HELPER}#label`]);
    expect(resolvedBindingsV1(program, MAIN, "Row")).toEqual(["src/Row.tsx#Row"]);
  });

  it("prepares zero units for an unrelated application edit at a moved selector", async () => {
    const base = ok(await assembleFrom(BASE, undefined));
    // No program module (and no application module) imports `src/state.ts`.
    const app = {
      ...APP,
      "src/state.ts": APP["src/state.ts"]!.replace("createSignal(0)", "createSignal(1)"),
    };
    const { value: moved, work } = await observed(() =>
      assembleFrom(canonical(base), base, { app, selector: MOVED }),
    );
    expect(at(work, "service.interpreted.units-prepared.client")).toBe(0);
    expect(at(work, "service.interpreted.units-prepared.server")).toBe(0);
    // Only the edited application module normalizes; no program module does.
    expect(at(work, "nf.normalize-project.modules")).toBe(1);
    expect(fingerprint(moved)).toBe(
      fingerprint(await assembleFrom(BASE, undefined, { app, selector: MOVED })),
    );
  });

  it("re-reads only the importers of an application export whose binding changed, and suspends", async () => {
    const files = {
      ...replace(
        BASE,
        MAIN,
        `import { Row }`,
        `import { LIMIT } from "../../src/limits";\nimport { Row }`,
      ),
      [EXTRA]: `export function Extra() { return <p>extra</p>; }\n`,
    };
    const withRead = replace(files, MAIN, "<ul>", "<ul title={String(LIMIT)}>");
    const base = ok(await assembleFrom(withRead, undefined));
    // `src/limits.ts` becomes a "use server" module: the client binding of `LIMIT` now names
    // server module state.
    const app = { ...APP, "src/limits.ts": `"use server";\n${APP["src/limits.ts"]!}` };
    const { value: moved, work } = await observed(() =>
      assembleFrom(canonical(base), base, { app, selector: MOVED }),
    );
    // Only the importer is a candidate; `Extra` and `Helper` are never re-prepared.
    expect(at(work, "service.interpreted.units-prepared.client")).toBeLessThanOrEqual(1);
    expect(at(work, "service.interpreted.units-prepared.server")).toBeLessThanOrEqual(1);
    const cold = await assembleFrom(canonical(base), undefined, { app, selector: MOVED });
    // The saved material no longer re-assembles: requalification suspends the head.
    if (moved.ok || cold.ok)
      throw new Error(`expected refusals: warm ${moved.ok}, cold ${cold.ok}`);
    expect(moved.diagnostics.map((row) => [row.code, row.repair.params?.reason])).toContainEqual([
      "KST_PROGRAM_LINK_REFUSED",
      "wrong-projection",
    ]);
    expect(moved.diagnostics).toEqual(cold.diagnostics);
  });

  it("re-prepares only the importer of an application export whose call ABI changed", async () => {
    const files = {
      ...replace(
        BASE,
        MAIN,
        `import { Row }`,
        `import { LIMIT } from "../../src/limits";\nimport { Row }`,
      ),
      [EXTRA]: `export function Extra() { return <p>extra</p>; }\n`,
    };
    const withRead = replace(files, MAIN, "<ul>", "<ul title={String(LIMIT)}>");
    const base = ok(await assembleFrom(withRead, undefined));
    expect(base.material.externalLinks.find((row) => row.localName === "LIMIT")?.abi).toBe(
      "live-value/1",
    );
    // A live value becomes a callable: the binding's ABI changes.
    const app = {
      ...APP,
      "src/limits.ts": `export function LIMIT() { return 3; }\nexport const THEME = "dark";\n`,
    };
    const { value: moved, work } = await observed(() =>
      assembleFrom(canonical(base), base, { app, selector: MOVED }),
    );
    expect(at(work, "service.interpreted.units-prepared.client")).toBe(1);
    const cold = await assembleFrom(canonical(base), undefined, { app, selector: MOVED });
    // Reading a function as a value is admitted with a changed roster ABI, so requalification of the
    // saved head writes a successor (program-service.test.ts "saves a qualified successor").
    expect(ok(moved).material.externalLinks.find((row) => row.localName === "LIMIT")?.abi).toBe(
      "linked-call/1",
    );
    expect(canonicalJson(ok(moved).material)).not.toBe(canonicalJson(base.material));
    expect(fingerprint(moved)).toBe(fingerprint(cold));
  });

  it("follows a re-export hop in the application", async () => {
    const app = { ...APP, "src/index.ts": `export { Row } from "./Row";\n` };
    const files = replace(BASE, MAIN, `from "../../src/Row"`, `from "../../src/index"`);
    const base = ok(await assembleFrom(files, undefined, { app }));
    expect(
      base.material.externalLinks.map((row) => [
        row.projection,
        row.localName,
        row.targetModulePath,
      ]),
    ).toContainEqual(["client", "Row", "src/Row.tsx"]);
    // Re-pointing the hop moves the binding: the importer re-prepares and matches cold.
    const moved = {
      ...app,
      "src/Other.tsx": `export function Row(props: { label: string }) { return <b>{props.label}</b>; }\n`,
      "src/Row.tsx": `export function Line(props: { label: string }) { return <li>{props.label}</li>; }\n`,
      "src/index.ts": `export { Row } from "./Other";\n`,
    };
    const { value: warm, work } = await observed(() =>
      assembleFrom(canonical(base), base, { app: moved, selector: MOVED }),
    );
    expect(at(work, "service.interpreted.units-prepared.client")).toBe(1);
    expect(fingerprint(warm)).toBe(
      fingerprint(await assembleFrom(files, undefined, { app: moved, selector: MOVED })),
    );
    expect(
      ok(warm).material.externalLinks.map((row) => [
        row.projection,
        row.localName,
        row.targetModulePath,
      ]),
    ).toContainEqual(["client", "Row", "src/Other.tsx"]);
  });

  it("judges application db placement over the program callers at a moved selector, warm as cold (#1195)", async () => {
    // Program client code calls `caption`; at the moved selector it reads `find` and a new
    // "use server" module calls it. No program source changes and `caption`'s surface is the same.
    const helper = `export function caption(value: number): string { return "n" + value; }\n`;
    const app = { ...APP, "src/helper.ts": helper };
    const files = replace(
      replace(
        BASE,
        MAIN,
        `import { Row }`,
        `import { caption } from "../../src/helper";\nimport { Row }`,
      ),
      MAIN,
      "label(1)",
      "caption(1)",
    );
    const base = ok(await assembleFrom(files, undefined, { app }));
    const moved = {
      ...app,
      "src/helper.ts": `import { find } from "karst/db";\nexport function caption(value: number): string { void find; return "n" + value; }\n`,
      "src/ops.ts": `"use server";\nimport { caption } from "./helper";\nexport async function described(value: number) { return caption(value); }\n`,
    };
    const cold = await assembleFrom(canonical(base), undefined, { app: moved, selector: MOVED });
    const warm = await assembleFrom(canonical(base), base, { app: moved, selector: MOVED });
    if (cold.ok) throw new Error("cold assembly unexpectedly admitted");
    expect(cold.diagnostics.map((row) => [row.code, row.message])).toContainEqual([
      "KST_SERVER_FUNCTION_INVALID",
      expect.stringContaining(
        "`find`, a karst/db collection operation, runs only inside a server function or inside a top-level function",
      ),
    ]);
    expect(warm.ok).toBe(false);
    if (!warm.ok) expect(warm.diagnostics).toEqual(cold.diagnostics);
  });

  describe("exports across a selector move", () => {
    // `src/model.ts` sorts (and is listed) before `src/types.ts`, so a warm update that visits paths
    // one at a time sees the destination before the source releases the names.
    const FROM = {
      ...APP,
      "src/model.ts": `export const MODEL = 1;\n`,
      "src/types.ts": `export type Props = { label: string };\nexport const SHARED = 1;\n`,
    };
    const loadedAt = (
      selector: AcceptedProjectRevisionSelectorV2,
      app: Readonly<Record<string, string>>,
    ) =>
      ({
        value: {
          ...selector,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: Object.entries(app).map(([path, source]) => ({
              path,
              kind: "module" as const,
              bytes: encoder.encode(source),
            })),
          },
        },
      }) as never;
    const appAt = async (
      selector: AcceptedProjectRevisionSelectorV2,
      app: Readonly<Record<string, string>>,
      previous?: ProgramAppBasisV1,
    ) => {
      const result = await programAppBasisAtV1(
        loadedAt(selector, app),
        { readCatalogRecords: () => new Map() },
        previous,
      );
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.app;
    };
    // `src/use.ts` imports both names. Its imports are its bindings: the value in the derived
    // manifest, the type in its import statement.
    const use = (specifier: string) =>
      `import { SHARED, type Props } from "${specifier}";\n` +
      `export function width(props: Props): number { return props.label.length + SHARED; }\n`;
    const boundBy = (app: ProgramAppBasisV1) => {
      const file = app.files.get("src/use.ts")!;
      return {
        value: file.imports.map(({ imported, specifier }) => [imported, specifier]),
        statement: file.nf.children
          .filter((node) => node.kind === "ImportDecl")
          .map((node) => node.atoms),
      };
    };
    const boundTo = (path: string) => ({
      value: [["SHARED", `./${path.slice("src/".length)}`]],
      statement: [["project", path, "type", "Props", "Props", "value", "SHARED", "SHARED"]],
    });
    const MODEL_WITH_BOTH = `export const MODEL = 1;\nexport type Props = { label: string };\nexport const SHARED = 1;\n`;
    const MOVES: readonly [string, Readonly<Record<string, string>>][] = [
      [
        "to an earlier-sorting module",
        {
          ...FROM,
          "src/model.ts": MODEL_WITH_BOTH,
          "src/types.ts": `export type Other = number;\n`,
        },
      ],
      [
        "out of a removed module",
        Object.fromEntries(
          Object.entries({ ...FROM, "src/model.ts": MODEL_WITH_BOTH }).filter(
            ([path]) => path !== "src/types.ts",
          ),
        ),
      ],
    ];
    const view = (app: ProgramAppBasisV1) =>
      app.paths.map((path) => [path, app.files.get(path)!.nf.id, app.files.get(path)!.imports]);
    for (const [name, to] of MOVES) {
      it(`binds an importer to the new file, warm as cold, when an export moves ${name}`, async () => {
        const before = await appAt(SELECTOR, { ...FROM, "src/use.ts": use("./types") });
        expect(boundBy(before)).toEqual(boundTo("src/types.ts"));
        const moved = { ...to, "src/use.ts": use("./model") };
        const warm = await appAt(MOVED, moved, before);
        const cold = await appAt(MOVED, moved);
        expect(boundBy(warm)).toEqual(boundTo("src/model.ts"));
        expect(view(warm)).toEqual(view(cold));
      });
    }

    it("keeps an unchanged importer bound to its file, warm as cold, when an earlier-sorting module gains the names", async () => {
      const from = { ...FROM, "src/use.ts": use("./types") };
      const before = await appAt(SELECTOR, from);
      const gained = { ...from, "src/model.ts": MODEL_WITH_BOTH };
      const warm = await appAt(MOVED, gained, before);
      const cold = await appAt(MOVED, gained);
      expect(boundBy(warm)).toEqual(boundTo("src/types.ts"));
      expect(warm.files.get("src/use.ts")!.nf.id).toBe(before.files.get("src/use.ts")!.nf.id);
      expect(view(warm)).toEqual(view(cold));
    });

    it("admits a program export of the moved type name warm exactly as cold; each import names its file", async () => {
      const main = (specifier: string) =>
        `import { Row } from "../../src/Row";\nimport { label } from "./Helper";\n` +
        `import type { Props } from "${specifier}";\n` +
        `export function Panel(props: { value?: Props }) { return <ul><Row label={label(1)} /></ul>; }\n`;
      const helper = BASE[HELPER]!.replace(
        "export function unused(",
        "export type Props = number;\nexport function unused(",
      );
      const to = MOVES[0]![1];
      // The program `Props` and the application `Props` (in `src/model.ts` after the move) coexist.
      for (const [specifier, target] of [
        ["./Helper", HELPER],
        ["../../src/model", "src/model.ts"],
      ] as const) {
        // Before the move the application `Props` is in `src/types.ts`; the program one does not exist yet.
        const base = ok(
          await assembleFrom(
            specifier === "./Helper" ? BASE : { ...BASE, [MAIN]: main("../../src/types") },
            undefined,
            { app: FROM },
          ),
        );
        const files = { ...canonical(base), [MAIN]: main(specifier), [HELPER]: helper };
        const warm = ok(await assembleFrom(files, base, { app: to, selector: MOVED }));
        const cold = ok(await assembleFrom(files, undefined, { app: to, selector: MOVED }));
        const typeImport = (result: typeof warm) =>
          result.normalized.files
            .find((file) => file.path === MAIN)!
            .nf.children.filter(
              (node) => node.kind === "ImportDecl" && node.atoms.includes("Props"),
            )
            .map((node) => node.atoms);
        expect(typeImport(warm)).toEqual([
          ["project", target, "type-only", "type", "Props", "Props"],
        ]);
        expect(typeImport(cold)).toEqual(typeImport(warm));
        expect(fingerprint(warm)).toBe(fingerprint(cold));
      }
    });
  });

  /** A trusted (template-fill) outcome over `result`'s program NF, as the covered fast path receives it. */
  async function coveredFill(
    result: ProgramAssemblyResult,
    operations: (
      node: Awaited<ReturnType<typeof normalizeSource>>["children"][number],
    ) => readonly NfOperationV1[],
    source: string,
    files: Readonly<Record<string, string>>,
  ) {
    const assembled = ok(result);
    const node = (
      await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 })
    ).children.at(-1)!;
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: assembled.normalized.files,
      operations: operations(node),
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    expect(outcome.verification).toBe("trusted");
    const covered = programCoveredNfV1({
      selector: SELECTOR,
      retained: assembled.normalized,
      outcome,
    });
    if (covered === undefined || "diagnostic" in covered) throw new Error("expected covered NF");
    const printed = new Map(outcome.changed.map((row) => [row.path, row.text] as const));
    return {
      covered,
      files: Object.fromEntries(
        Object.entries(files).map(([path, text]) => [path, printed.get(path) ?? text]),
      ),
    };
  }

  it("takes a covered fill warm byte-identically to cold without normalizing", async () => {
    const base = ok(await assembleFrom(BASE, undefined));
    // The fill adds a module-private declaration: the module's exports, and so its importers, are unchanged.
    const { covered, files } = await coveredFill(
      base,
      (node) => [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: HELPER },
          placement: { kind: "start" },
          source: issueTrustedNfOperandV1([node]),
        },
      ],
      `function badge(value: number): string { return "b" + value; }\n`,
      canonical(base),
    );
    const { value: warm, work } = await observed(() => assembleFrom(files, base, { covered }));
    expect(ok(warm).fastPath).toBe(true);
    // The covered module is not normalized: the fill's NF is trusted.
    expect(at(work, "nf.normalize-project.modules")).toBe(0);
    // The filled module re-prepares for its own change; its importer only for the ownership change.
    const client = ok(warm).reports.find((row) => row.projection === "client")!;
    expect(client.prepared).toContain(HELPER);
    expect(
      client.reasons.filter((row) => row.path === MAIN).map((row) => row.reason),
    ).not.toContain("own");
    const cold = await assembleFrom(files, undefined, { covered });
    expect(fingerprint(warm)).toBe(fingerprint(cold));
    // The text path agrees: the covered source re-normalizes to the same program.
    expect(canonicalJson(ok(await assembleFrom(files, undefined)).material)).toBe(
      canonicalJson(ok(warm).material),
    );
  });

  it("takes a covered fill that removes a module, dropping it and its exports", async () => {
    // A blueprint part turned off removes its import-only module in the same trusted batch.
    const base = ok(
      await assembleFrom({ ...BASE, [EXTRA]: `import { label } from "./Helper";\n` }, undefined),
    );
    const node = (
      await normalizeSource(`function badge(value: number): string { return "b" + value; }\n`, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      })
    ).children.at(-1)!;
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: base.normalized.files,
      operations: [
        {
          kind: "declaration.create",
          owner: { kind: "module", path: HELPER },
          placement: { kind: "start" },
          source: issueTrustedNfOperandV1([node]),
        },
        { kind: "module.remove", path: EXTRA },
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    expect(outcome).toMatchObject({ verification: "trusted", removed: [EXTRA] });
    const covered = programCoveredNfV1({ selector: SELECTOR, retained: base.normalized, outcome });
    if (covered === undefined || "diagnostic" in covered) throw new Error("expected covered NF");
    expect(covered.normalized.files.map((file) => file.path)).not.toContain(EXTRA);
    const printed = new Map(outcome.changed.map((row) => [row.path, row.text] as const));
    const files = Object.fromEntries(
      Object.entries(canonical(base))
        .filter(([path]) => path !== EXTRA)
        .map(([path, text]) => [path, printed.get(path) ?? text]),
    );
    const warm = await assembleFrom(files, base, { covered });
    expect(ok(warm).fastPath).toBe(true);
    expect(fingerprint(warm)).toBe(fingerprint(await assembleFrom(files, undefined)));
  });

  it("still qualifies a covered fill's new application import across modules", async () => {
    const base = ok(await assembleFrom(BASE, undefined));
    const fill = (
      node: Awaited<ReturnType<typeof normalizeSource>>["children"][number],
    ): readonly NfOperationV1[] => [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path: MAIN },
        binding: {
          kind: "project",
          declaration: {
            kind: "declaration",
            scope: "module",
            path: "src/server.ts",
            name: "capped",
          },
        },
      },
      {
        kind: "declaration.create",
        owner: { kind: "module", path: MAIN },
        placement: { kind: "start" },
        source: issueTrustedNfOperandV1([node]),
      },
    ];
    const { covered, files } = await coveredFill(
      base,
      fill,
      `import { capped } from "lowering-scope";\nexport function readCap() { "use server"; return capped(2); }\n`,
      canonical(base),
    );
    const warm = ok(await assembleFrom(files, base, { covered }));
    expect(warm.fastPath).toBe(true);
    expect(
      warm.material.externalLinks.map((row) => [
        row.projection,
        row.localName,
        row.targetModulePath,
      ]),
    ).toContainEqual(["server", "capped", "src/server.ts"]);
    // The crossing is checked against the served image even on the covered path.
    // (Cold: the served set is read once per occurrence, and the warm app basis already holds it.)
    const unserved = await assembleFrom(files, undefined, { covered, served: [] });
    expect(
      unserved.ok ? [] : unserved.diagnostics.map((row) => row.repair.params?.reason),
    ).toContain("wrong-projection");
  });

  it("refuses a strict module a covered fill reaches", async () => {
    const RUN = "karst-programs/demo/Run.ts";
    const fillInto = async (directives: string) => {
      const files = {
        [RUN]: `"use server";\n${directives}export function run(value: number) { return value + 1; }\n`,
      };
      const base = ok(await assembleFrom(files, undefined));
      const { covered, files: filled } = await coveredFill(
        base,
        (node) => [
          {
            kind: "declaration.create",
            owner: { kind: "module", path: RUN },
            placement: { kind: "start" },
            source: issueTrustedNfOperandV1([node]),
          },
        ],
        `"use server";\nexport async function later() { return await Promise.resolve(1); }\n`,
        canonical(base),
      );
      return assembleFrom(filled, base, { covered });
    };
    // Relaxed: the covered fast path saves.
    expect(ok(await fillInto("")).fastPath).toBe(true);
    // Strict: no fast path; strict qualification refuses the fill's await.
    const strict = await fillInto(`"use strict-profile";\n`);
    expect(strict.ok).toBe(false);
    if (strict.ok) return;
    expect(strict.diagnostics.map((row) => row.code)).toContain(
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
    );
  });
});
