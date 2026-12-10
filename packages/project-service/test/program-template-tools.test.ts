/**
 * Agent template tools over the real program source target.
 *
 * Real: the shipped library tables, schema specialization, the NF executor, program assembly and
 * the memory store; the standard source coordinator, the program adapter, the tool host and the
 * source-target tool surface, also behind a real MCP client. Injected: accepted history, the
 * dependency port and host binding identities, as in `program-template-fill.test.ts`. No
 * checker launch: slots the grammar checker defers stay uncovered, which these tests use as the
 * uncovered case.
 */
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { createMcpServerForSurface } from "@karst/authoring-surface/mcp-server-for-surface";
import type {
  SourceTargetResultV1,
  SourceTargetTemplateFillRequestV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  createSourceTargetToolSurfaceV1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
  sourceTargetFactsV1,
  type SourceTargetToolHostV1,
} from "@karst/authoring-surface/source-target-tools";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";

import {
  assemblyMarkerBodyV1,
  catalogRecordDigestV1,
  catalogRecordRowV1,
  instanceMarkerBodyV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { catalogAssemblyRecordV1 } from "../src/catalog-instance.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { programMaterialCodecV1, type ProgramHostAuthority } from "../src/program-assembly.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import { createProgramSourceTargetAdapterV1 } from "../src/program-source-target.js";
import { programEntryPlacementV1 } from "@karst/authoring-surface/program-entry";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
  type SourceTargetCandidateV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { sourceCandidatesV1 } from "@karst/authoring-surface/source-candidates";
import { conversationTargetScope } from "../src/agent-composition.js";
import { conversationPolicyV1 } from "../src/conversation-policy.js";
import { programSaveOf } from "@karst/chat/program-links";
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import { applyModuleDiff } from "./helpers/module-diff.js";
import { templateProgramDependencies } from "./helpers/template-program-dependencies.js";

/** RecordList passes its collection fill directly to `find` so admission sees the exact table. */
const findsCollection = (name: string) => new RegExp(`find\\(\\{ collection: "${name}",`, "u");

const UTF8 = new TextEncoder();
const SELECTOR = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;
const APP: Readonly<Record<string, string>> = {
  "src/schema.ts": `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
});
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  project: { type: "relationship", collection: "projects", required: true },
});
`,
  "src/banner-template.tsx": `import { hole } from "karst/templates";
/** A one-line banner. */
export function Banner() {
  return <p class="banner">{hole<string>("text", { doc: "The banner text." })}</p>;
}
`,
  // A string literal member spelled with `|`: its view's `literal` lists it whole.
  "src/tone-template.tsx": `import { hole } from "karst/templates";
/** A toned note. */
export function Tone() {
  const tone = hole<"a|b" | "c" | null>("tone");
  const count = hole<number | undefined>("count", { required: false });
  return <p>{tone}{count}</p>;
}
`,
  // Reads a sibling declaration of its module: preparation refuses `module-reference`.
  "src/broken-template.tsx": `import { hole } from "karst/templates";
const prefix = "Note: ";
export function Broken() {
  return <p>{prefix}{hole<string>("text")}</p>;
}
`,
};
const PROGRAM = "demo";
const MAIN = `karst-programs/${PROGRAM}/main.tsx`;
const LIST = `karst-programs/${PROGRAM}/List.tsx`;
const MAIN_SOURCE = `export default function Main() {
  return <main><h1>Projects</h1><section><p>Footer</p></section></main>;
}
`;
const HOST: ProgramHostAuthority = Object.freeze({
  clientLibraryId: `b3:${"c".repeat(32)}`,
  clientEcosystem: new Map([
    ["karst/catalog", `b3:${"d".repeat(32)}`],
    ["@solidjs/router", `b3:${"e".repeat(32)}`],
    ["karst/reactive-data", `b3:${"f".repeat(32)}`],
  ]),
  serverModules: Object.freeze({
    [serverInterpreterEnvironmentModulePath("karst/db")]:
      "export const find = 1; export const findById = 1; export const create = 1; export const createMany = 1; export const update = 1; export const updateMany = 1; export const remove = 1; export const removeMany = 1;\n",
    [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
    // Every server image publishes the catalog helpers' bridge.
    [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
      "export const filterBarWhere = 1;\n",
  }),
});
// A new project's client packages (`cli/src/create-templates.ts`): the catalog views load through Router queries.
const CLIENT_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
]);
const target = { kind: "program" as const, programId: PROGRAM };

let nextInvocation = 0;
const context = (key = "conversation") => ({
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: `ati1_b3:${(++nextInvocation).toString(16).padStart(32, "0")}` as const,
  attachment: { revision: 1 as const, client: "pi" as const, key },
});

type Wrap = (adapter: SourceTargetAdapterV1) => SourceTargetAdapterV1;

const INSTANCE_MARKER_RE = /\/\*\* @template-instance (i:[a-z0-9]+) (r:[0-9a-f]{32}) \*\//u;
async function harness(
  options: {
    readonly wrap?: Wrap;
    readonly app?: Readonly<Record<string, string>>;
    readonly main?: string;
    /** False: the program is reserved with no saved head. */
    readonly create?: boolean;
    readonly autoReprint?: boolean;
  } = {},
) {
  const store = new MemoryProgramStore({
    projectId: "local-app:template-tools" as ProjectInstanceId,
    material: programMaterialCodecV1(),
  });
  const files = Object.entries(options.app ?? APP).map(([path, source]) => ({
    path,
    kind: "module" as const,
    bytes: UTF8.encode(source),
  }));
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...SELECTOR }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
      ({
        kind: "loaded",
        value: {
          ...at,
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
  } satisfies ProgramServicePorts["history"];
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store,
    history,
    dependencies: async () => templateProgramDependencies(CLIENT_PACKAGES),
    hostAuthority: async () => HOST,
    templates: {
      library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    ...(options.autoReprint === true ? { autoReprint: true } : {}),
  });
  const created =
    options.create === false
      ? undefined
      : await service.create({
          programId: PROGRAM,
          files: [{ path: MAIN, source: options.main ?? MAIN_SOURCE }],
        });
  if (created !== undefined && created.kind !== "saved") throw new Error(JSON.stringify(created));
  const real = createProgramSourceTargetAdapterV1({ programId: PROGRAM, service, history });
  const adapter = options.wrap?.(real) ?? real;
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  const surface = createSourceTargetToolSurfaceV1({ host });
  const headSources = async () =>
    new Map(
      ((await service.open(PROGRAM))?.head.material.modules ?? []).map((module) => [
        module.path,
        module.source,
      ]),
    );
  async function call(
    name: string,
    args: Record<string, unknown>,
    invocation = context(),
  ): Promise<Record<string, any>> {
    const before = await headSources();
    const result = (await surface.call(name, { target, ...args }, invocation)) as {
      structuredContent: Record<string, any>;
    };
    const value = result.structuredContent;
    // Every saved catalog change: a module's diff (spliced, or a reprint's line diff), applied to the head it started from, is the saved module.
    if (value.status === "saved" && value.modules !== undefined) {
      validResult(name, value);
      const after = await headSources();
      for (const row of value.modules as NonNullable<SourceTargetResultV1["modules"]>) {
        // A host-altered module's diff is against the text the edit sent, not the head.
        if ("diff" in row && !(row.change === "reprinted" && row.reason === "host-altered"))
          expect(applyModuleDiff(before.get(row.path)!, row.diff), row.path).toBe(
            after.get(row.path),
          );
      }
    }
    return value;
  }
  const head = async () => (await service.open(PROGRAM))!.head;
  return {
    service,
    store,
    adapter,
    coordinator,
    host,
    surface,
    call,
    head,
    initialHead: created?.revision.revisionId as `mpr1_b3:${string}`,
  };
}

/** The JSX sites of `MAIN` in source order, as the conversation observes them: each one's address handle and tag. */
async function mainJsx(
  host: SourceTargetToolHostV1,
): Promise<readonly { readonly address: string; readonly tag?: string }[]> {
  const candidates = sourceCandidatesV1(
    sourceTargetFactsV1(await host.observe(target, "conversation", "draft"), "resolve_target"),
    "jsx-site",
  );
  return candidates.flatMap((candidate) =>
    candidate.kind !== "jsx-site" || candidate.module.path !== MAIN
      ? []
      : [
          {
            address: formatAuthoredSiteHandle(candidate.address as AuthoredSiteAddress),
            ...(candidate.tag === undefined ? {} : { tag: candidate.tag }),
          },
        ],
  );
}

const literal = (value: unknown) => ({ kind: "literal", value });
const field = (name: string) => ({ kind: "field-path", path: [name] });
const scope = (name: string) => ({ kind: "scope-binding", name });
const library = (name: string) => ({ library: name });
const LIST_FILLS = {
  collection: literal("projects"),
  titleField: field("title"),
  detailField: field("status"),
  sortDescending: literal(false),
  presentation: literal("table"),
};
const newModule = { kind: "new-module", path: LIST };

/** A created template instance's outcome; an assembly create reports `assembly` and `parts` instead. */
type TemplateFillOutcome = NonNullable<SourceTargetResultV1["template"]>;
function saved(result: Record<string, any>) {
  if (result.status !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  return result as Omit<SourceTargetResultV1, "template" | "templates"> & {
    template: TemplateFillOutcome;
    templates?: readonly TemplateFillOutcome[];
  };
}
/** A saved routed write: its one entry holds what the catalog outcome reported (ruling 9). */
function savedWrite(result: Record<string, any>) {
  if (result.status !== "saved")
    throw new Error(`expected saved, got ${JSON.stringify(result, null, 2)}`);
  expect(result.entries).toHaveLength(1);
  expect(result.entries[0]).toMatchObject({ index: 0, outcome: "changed" });
  return result as Omit<SourceTargetResultV1, "template" | "templates"> & {
    entries: [Record<string, any>];
  };
}
type Harness = Awaited<ReturnType<typeof harness>>;
/** One `application_write` entry; `metadata` and `confirmation` go in `top`, beside `operations`. */
const write = (
  h: Pick<Harness, "call">,
  entry: Record<string, unknown>,
  top: Record<string, unknown> = {},
  invocation?: ReturnType<typeof context>,
) => h.call("application_write", { operations: [entry], ...top }, invocation);
const create = (
  h: Pick<Harness, "call">,
  args: Record<string, unknown>,
  invocation?: ReturnType<typeof context>,
) => write(h, { kind: "instance.create", ...args }, {}, invocation);
const assemblyCreate = (h: Pick<Harness, "call">, args: Record<string, unknown>) =>
  write(h, { kind: "assembly.create", ...args });
const codes = (result: Record<string, any>) =>
  (result.diagnostics as { code: string }[]).map((row) => row.code);
/** The result validates against the tool's output schema. */
const validResult = (name: string, result: unknown) =>
  expect(
    new AjvJsonSchemaValidator().getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(
      result,
    ),
    name,
  ).toMatchObject({ valid: true });
/** `MAIN_SOURCE` with each JSX child on its own line. */
const MAIN_LINES = `export default function Main() {
  return (
    <main>
      <h1>Projects</h1>
      <section>
        <p>Footer</p>
      </section>
    </main>
  );
}
`;

describe("application_write instance.create through the program source target", () => {
  it("saves a covered fill as one successor and reports its declaration", async () => {
    const h = await harness();
    const result = savedWrite(
      await create(h, {
        template: library("RecordList"),
        fills: {
          ...LIST_FILLS,
          searchPlaceholder: literal("Search projects"),
          pageSize: literal(2),
          emptyText: literal("No projects."),
        },
        placement: newModule,
      }),
    );
    expect(result.entries).toEqual([
      {
        index: 0,
        outcome: "changed",
        instance: { id: expect.stringMatching(/^i:k[0-9a-f]{10}$/u) },
        name: "ProjectsRecordList",
        covered: true,
        declared: [],
      },
    ]);
    expect(result.modules).toMatchObject([{ path: LIST, change: "created" }]);
    validResult("application_write", result);
    const head = await h.head();
    expect(result.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: head.revisionId,
    });
    expect(head.baseRevisionId).toBe(h.initialHead);
    const list = head.material.modules.find((module) => module.path === LIST)!.source;
    expect(list).toContain(`export function ${result.entries[0].name}()`);
    expect(list).toMatch(findsCollection("projects"));
    expect(list).not.toContain("karst/templates");
    expect(list).toContain("<RecordListView");
    expect(list).toContain("Search projects");
    expect(list).toContain("pageSize={2}");
    expect(list).toContain("No projects.");
    // The conversation's retained basis advanced: a second fill needs no basis.
    expect(
      savedWrite(
        await create(h, {
          template: library("RecordList"),
          fills: { ...LIST_FILLS, presentation: literal("cards") },
          placement: { kind: "new-module", path: `karst-programs/${PROGRAM}/Cards.tsx` },
        }),
      ).entries[0].covered,
    ).toBe(true);
  }, 60_000);

  it("reports a fill into an existing module as its changed lines against the saved head", async () => {
    const h = await harness({ main: MAIN_LINES });
    const mainOf = async () =>
      (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    const before = await mainOf();
    // The head keeps the submitted text, not a canonical print of it.
    expect(before).toBe(MAIN_LINES);
    const result = savedWrite(
      await create(h, {
        template: BANNER,
        fills: { text: literal("Welcome") },
        placement: inMain("last"),
      }),
    );
    // Main gains the import and the use; the instance is a created module beside it.
    expect(result.modules).toMatchObject([
      { path: MAIN, change: "spliced", diff: expect.any(String) },
      { path: `karst-programs/${PROGRAM}/banner.tsx`, change: "created" },
    ]);
    validResult("application_write", result);
    const [row] = result.modules!;
    if (row?.change !== "spliced") throw new Error(JSON.stringify(result.modules));
    expect(row.diff.split("\n")).toContain(`+      <${result.entries[0].name} />`);
    expect(row.diff.split("\n")).toContain(
      `+import { ${result.entries[0].name} } from "./banner";`,
    );
    expect(applyModuleDiff(before, row.diff)).toBe(await mainOf());
  }, 60_000);

  it("stores canonical prints under the project's auto-reprint: a text save and a fill", async () => {
    const h = await harness({ main: MAIN_LINES, autoReprint: true });
    const mainOf = async () =>
      (await h.head()).material.modules.find((module) => module.path === MAIN)!;
    // The text save stored the canonical print, which writes each element's text on its own line.
    expect((await mainOf()).source).toBe(
      MAIN_LINES.replace("<h1>Projects</h1>", "<h1>\n        Projects\n      </h1>").replace(
        "<p>Footer</p>",
        "<p>\n          Footer\n        </p>",
      ),
    );
    const result = savedWrite(
      await create(h, {
        template: BANNER,
        fills: { text: literal("Welcome") },
        placement: inMain("last"),
      }),
    );
    expect(result.modules).toMatchObject([
      { path: MAIN, change: "reprinted", reason: "auto-reprint" },
      { path: `karst-programs/${PROGRAM}/banner.tsx`, change: "created" },
    ]);
    validResult("application_write", result);
    expect((await mainOf()).source).toContain(`<${result.entries[0].name} />`);
    // A text edit the host reprints on the way in returns its paths and the module as it landed:
    // the line diff from the text sent to the text saved.
    const sent = (await mainOf()).source.replace(
      "<h1>\n        Projects\n      </h1>",
      "<h1>Edited</h1>",
    );
    const edited = saved(
      await h.call("source_edit", { files: [{ kind: "write", path: MAIN, source: sent }] }),
    );
    expect(edited.paths).toEqual([MAIN]);
    expect(edited.modules).toMatchObject([
      { path: MAIN, change: "reprinted", reason: "host-altered" },
    ]);
    const landed = (await mainOf()).source;
    expect(landed).not.toBe(sent);
    const [altered] = edited.modules ?? [];
    if (altered === undefined || !("diff" in altered)) throw new Error(JSON.stringify(edited));
    expect(applyModuleDiff(sent, altered.diff)).toBe(landed);
  }, 60_000);

  it("reads, rebinds and detaches through ordinary program saves, and rejects duplicate markers", async () => {
    const h = await harness({
      app: {
        ...APP,
        "src/moved-banner.tsx": APP["src/banner-template.tsx"]!.replaceAll("Banner", "MovedBanner"),
      },
    });
    savedWrite(
      await create(h, {
        template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
        fills: { text: literal("Retained banner") },
        name: "Panel",
        placement: newModule,
      }),
    );
    const listed = await h.call("template_instance_list", {});
    expect(listed).toMatchObject({
      outcome: "listed",
      instances: [{ name: "Panel", status: { integrity: "clean", item: "resolved" } }],
    });
    const id = listed.instances[0].id;
    expect(await h.call("template_instance_read", { id })).toMatchObject({
      outcome: "read",
      instance: { record: { id }, members: [{ key: "root", use: 0 }] },
    });
    expect(
      savedWrite(
        await write(h, {
          kind: "instance.update",
          id,
          changes: {
            repair: { kind: "rebind", item: "project:src/moved-banner.tsx#MovedBanner" },
          },
        }),
      ).entries[0],
    ).toEqual({ index: 0, outcome: "changed", instance: { id } });
    expect(await h.call("template_instance_read", { id })).toMatchObject({
      instance: {
        record: { id, item: "project:src/moved-banner.tsx#MovedBanner" },
        status: { integrity: "clean" },
      },
    });
    const before = await h.head();
    const panel = before.material.modules.find((module) => module.path === LIST)!.source;
    expect(
      (
        await h.call("source_edit", {
          files: [
            {
              kind: "replace",
              path: LIST,
              replacements: [
                {
                  oldText: panel,
                  newText:
                    panel +
                    "\n" +
                    panel
                      .slice(panel.indexOf("/** @template-instance"))
                      .replaceAll("Panel", "CopiedPanel"),
                },
              ],
            },
          ],
        })
      ).status,
    ).toBe("drafted");
    expect(await h.call("accept_draft", {})).toMatchObject({
      status: "refused",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" }),
      ]),
    });
    expect((await h.head()).revisionId).toBe(before.revisionId);
    // Restore the complete working file before the next ordinary mutation.
    const observed = await h.coordinator.observe("conversation");
    const copied = observed.files.find((file) => file.path === LIST)!.source;
    expect(
      (
        await h.call("source_edit", {
          files: [
            { kind: "replace", path: LIST, replacements: [{ oldText: copied, newText: panel }] },
          ],
        })
      ).status,
    ).toBe("unchanged");
    // A copied assembly part with a fresh instance id keeps its backlink: KST_ASSEMBLY_MEMBERSHIP_CONFLICT, not KST_TEMPLATE_INSTANCE_MARKER_INVALID. The
    // assembly record names the original, so the copy is refused even when pasted above it.
    const markerAt = INSTANCE_MARKER_RE.exec(panel)!;
    const held = (await h.store.readCatalogRecords([markerAt[2]!])).get(markerAt[2]!)!;
    const version = (held as { version: string }).version;
    const assemblyRecord = catalogAssemblyRecordV1({
      id: "a:fixture",
      blueprint: { name: "Fixture", version },
      params: {},
      parts: { main: { state: "present", instance: id } },
      borrowed: {},
    }) as CatalogRecordV1;
    const inAssembly = { ...held, assembly: { id: "a:fixture", part: "main" } } as CatalogRecordV1;
    const copiedRecord = { ...inAssembly, id: "i:copy" } as CatalogRecordV1;
    await h.store.writeCatalogRecords(
      [assemblyRecord, inAssembly, copiedRecord].map((r) => catalogRecordRowV1(r)),
    );
    const markerOf = (r: CatalogRecordV1) =>
      `/** ${(r.id.startsWith("a:") ? assemblyMarkerBodyV1 : instanceMarkerBodyV1)(r.id, catalogRecordDigestV1(r))} */`;
    const record = markerOf(assemblyRecord);
    const member = panel.replace(INSTANCE_MARKER_RE, markerOf(inAssembly));
    const copy = member
      .slice(member.indexOf("/** @template-instance"))
      .replace(INSTANCE_MARKER_RE, markerOf(copiedRecord))
      .replaceAll(id, "i:copy")
      .replaceAll("Panel", "CopiedPanel");
    expect(
      (
        await h.call("source_edit", {
          files: [
            {
              kind: "replace",
              path: LIST,
              replacements: [
                {
                  oldText: panel,
                  newText: `${member.replace("/** @template-instance", `${copy}\n/** @template-instance`)}\n${record}\n`,
                },
              ],
            },
          ],
        })
      ).status,
    ).toBe("drafted");
    const group = await h.call("accept_draft", {});
    expect(group).toMatchObject({
      status: "refused",
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
          repair: {
            id: "detach-catalog-instance",
            params: { id: "i:copy", assembly: "a:fixture", part: "main" },
          },
        }),
      ]),
    });
    expect(codes(group)).not.toContain("KST_TEMPLATE_INSTANCE_MARKER_INVALID");
    expect((await h.head()).revisionId).toBe(before.revisionId);
    const regrouped = (await h.coordinator.observe("conversation")).files.find(
      (file) => file.path === LIST,
    )!.source;
    expect(
      (
        await h.call("source_edit", {
          files: [
            { kind: "replace", path: LIST, replacements: [{ oldText: regrouped, newText: panel }] },
          ],
        })
      ).status,
    ).toBe("unchanged");
    const detached = savedWrite(await write(h, { kind: "instance.detach", id }));
    // An instance outside an assembly: the entry names the instance and no assembly.
    expect(detached.entries[0]).toEqual({ index: 0, outcome: "changed", instance: { id } });
    validResult("application_write", detached);
    expect(
      (await h.head()).material.modules.find((module) => module.path === LIST)!.source,
    ).toContain("Retained banner");
    expect(
      (await h.head()).material.modules.find((module) => module.path === LIST)!.source,
    ).not.toContain("@template-instance");
    expect(await h.call("template_instance_list", {})).toMatchObject({
      outcome: "listed",
      instances: [],
    });
  }, 60_000);

  it("removes a JSX-placed template instance in one ordinary program save: its use, import and module go, the mount module stays", async () => {
    const h = await harness({ main: MAIN_LINES });
    const created = savedWrite(
      await create(h, {
        template: BANNER,
        fills: { text: literal("Welcome") },
        placement: inMain("last"),
      }),
    );
    const { name } = created.entries[0];
    const id = created.entries[0].instance.id as string;
    const own = `karst-programs/${PROGRAM}/banner.tsx`;
    const before = await h.head();
    expect(before.material.modules.map((module) => module.path)).toContain(own);
    const removed = savedWrite(await write(h, { kind: "instance.remove", id }));
    // A program target has no routes or collections, and no projection edges: nothing is dead or advisory.
    expect(removed.entries[0]).toMatchObject({
      instance: { id },
      removal: {
        instances: [id],
        declarations: [{ instance: id, path: own, name }],
        routes: [],
        collections: [],
        kept: [],
        deadLinks: [],
      },
    });
    expect(removed.entries[0].removal).not.toHaveProperty("references");
    validResult("application_write", removed);
    const head = await h.head();
    expect(head.baseRevisionId).toBe(before.revisionId);
    expect(head.material.modules.map((module) => module.path)).not.toContain(own);
    const main = head.material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toBe(MAIN_LINES);
    expect(await h.call("template_instance_list", {})).toMatchObject({
      outcome: "listed",
      instances: [],
    });
    // The same id again names no instance.
    expect(codes(await write(h, { kind: "instance.remove", id }))).toEqual([
      "KST_TEMPLATE_INSTANCE_NOT_FOUND",
    ]);
  }, 60_000);

  it("refuses a relationship picker KST_SOURCE_REQUEST_INVALID: no program check proves its props", async () => {
    const h = await harness();
    const result = await create(h, {
      template: library("RecordList"),
      placement: newModule,
      fills: {
        ...LIST_FILLS,
        collection: literal("tasks"),
        titleField: field("label"),
        detailField: field("id"),
        toolbarActions: {
          kind: "child-list",
          items: [
            {
              template: library("CreateRecordAction"),
              fills: {
                pickerField: field("projectId"),
                picker: { kind: "external-reference", module: MAIN, export: "Main" },
              },
            },
          ],
        },
      },
    });
    expect(result).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: {
              reason: "unsupported-field",
              field: "operations[0].fills.toolbarActions[0]/picker",
              expected: "project",
            },
          },
        },
      ],
    });
    expect((await h.service.history(PROGRAM))!.length).toBe(1);
  }, 60_000);

  it("refuses on a draft that does not normalize and on a stale head", async () => {
    const h = await harness();
    const drafted = await h.call("source_edit", {
      files: [
        { kind: "replace", path: MAIN, replacements: [{ oldText: "<h1>", newText: "<h1 " }] },
      ],
    });
    expect(drafted.status).toBe("drafted");
    // The dirty draft is the fill's basis; its source does not parse, so nothing is placed.
    const dirty = await create(h, {
      template: library("RecordList"),
      fills: LIST_FILLS,
      placement: newModule,
    });
    expect(dirty).toMatchObject({
      status: "refused",
      draft: { dirty: true },
      diagnostics: [{ code: "KST_PARSE_ERROR" }],
    });
    expect(
      (await h.coordinator.observe("conversation")).files.find((file) => file.path === MAIN)!
        .source,
    ).toContain("<h1 ");
    await h.call("discard_draft", {});
    const other = await h.service.update({
      programId: PROGRAM,
      expectedHead: h.initialHead,
      files: [{ path: MAIN, source: MAIN_SOURCE.replace("Projects", "All projects") }],
    });
    if (other.kind !== "saved") throw new Error(JSON.stringify(other));
    const stale = await write(
      h,
      {
        kind: "instance.create",
        template: library("RecordList"),
        fills: LIST_FILLS,
        placement: newModule,
      },
      { basis: { kind: "program", intent: "update", head: h.initialHead } },
    );
    expect(stale).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "stale-head" } } },
      ],
    });
    expect((await h.head()).revisionId).toBe(other.revision.revisionId);
  }, 60_000);
});

describe("application_write instance.update through the real program host", () => {
  const columns = { columns: literal([{ key: "priority", header: "Priority" }]) };

  async function recordId(h: Awaited<ReturnType<typeof harness>>) {
    const listed = await h.call("template_instance_list", {});
    expect(listed.instances).toHaveLength(1);
    return listed.instances[0].id as string;
  }

  it("updates a clean instance once, retaining its identity and persisting correspondence", async () => {
    let saves = 0;
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        async save(plan) {
          saves += 1;
          return adapter.save(plan);
        },
      }),
    });
    const created = savedWrite(
      await create(h, {
        template: library("RecordList"),
        name: "ProjectsPanel",
        fills: LIST_FILLS,
        placement: newModule,
      }),
    );
    const id = await recordId(h);
    const before = await h.head();
    const beforeSaves = saves;
    const beforeHistory = (await h.service.history(PROGRAM))!.length;

    const updated = savedWrite(
      await write(h, { kind: "instance.update", id, changes: { fills: columns } }),
    );
    expect(updated.entries[0]).toEqual({ index: 0, outcome: "changed", instance: { id } });
    const after = await h.head();
    // An update rewrites the declaration that carries the instance marker, which is not spliced: the module is read again.
    expect(updated.modules).toMatchObject([
      { path: LIST, change: "spliced", diff: expect.any(String) },
    ]);
    validResult("application_write", updated);
    expect(saves).toBe(beforeSaves + 1);
    expect((await h.service.history(PROGRAM))!.length).toBe(beforeHistory + 1);
    expect(updated.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: after.revisionId,
    });
    expect(after.baseRevisionId).toBe(before.revisionId);
    expect((await h.call("template_instance_list", {})).instances).toEqual([
      expect.objectContaining({
        id,
        name: "ProjectsPanel",
        status: { integrity: "clean", item: "resolved", upgrade: "none" },
      }),
    ]);
    const read = await h.call("template_instance_read", { id });
    expect(read).toMatchObject({
      outcome: "read",
      instance: {
        record: {
          id,
          fills: { columns: { kind: "literal", value: [{ key: "priority", header: "Priority" }] } },
        },
        root: { name: "ProjectsPanel" },
        status: { integrity: "clean" },
      },
    });
    const source = after.material.modules.find((module) => module.path === LIST)!.source;
    expect(source).toContain('"priority"');
    expect(source).toContain('"Priority"');
    expect(after.material.catalogEvidence).toMatchObject({
      version: 1,
      previousRevisionId: before.revisionId,
      relation: { catalogPairs: expect.any(Array), catalogResets: { previous: [], next: [] } },
    });
    expect(after.material.catalogEvidence!.relation.catalogPairs.length).toBeGreaterThan(0);
    expect(created.entries[0].name).toBe("ProjectsPanel");
  }, 60_000);

  it("upgrades identical source through the tool and commits reset-only correspondence", async () => {
    let saves = 0;
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        async save(plan) {
          saves += 1;
          return adapter.save(plan);
        },
      }),
    });
    savedWrite(
      await create(h, {
        template: library("RecordList"),
        name: "ProjectsPanel",
        fills: LIST_FILLS,
        placement: newModule,
      }),
    );
    const id = await recordId(h);
    const before = await h.head();
    const beforeModules = before.material.modules;
    const beforeSaves = saves;

    const upgraded = savedWrite(
      await write(h, {
        kind: "instance.update",
        id,
        changes: { repair: { kind: "upgrade", versions: "current" } },
      }),
    );
    const after = await h.head();
    expect(saves).toBe(beforeSaves + 1);
    expect(upgraded.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: after.revisionId,
    });
    expect(after.revisionId).not.toBe(before.revisionId);
    expect(after.baseRevisionId).toBe(before.revisionId);
    expect(after.material.modules).toEqual(beforeModules);
    expect(after.material.catalogEvidence).toMatchObject({
      version: 1,
      previousRevisionId: before.revisionId,
      relation: {
        catalogPairs: [],
        catalogResets: { previous: expect.any(Array), next: expect.any(Array) },
      },
    });
    // The list keeps no signal of its own (its filters live in the URL): its mount resets.
    expect(
      after.material.catalogEvidence!.relation.catalogResets.previous.some(
        (site) => site.kind === "component",
      ),
    ).toBe(true);
    expect(
      after.material.catalogEvidence!.relation.catalogResets.next.some(
        (site) => site.kind === "component",
      ),
    ).toBe(true);
    expect((await h.call("template_instance_read", { id })).instance.status).toEqual({
      integrity: "clean",
      item: "resolved",
      upgrade: "none",
    });
  }, 60_000);
});

describe("blueprints through the template tools", () => {
  /** A recorded child (`{key, item, version, fills}`) in the request form a tool update takes. */
  const requestChild = (child: Record<string, any>): Record<string, unknown> => ({
    key: child.key,
    template: library((child.item as string).slice("library:".length)),
    fills: requestFills(child.fills),
  });
  const requestFills = (fills: Record<string, any>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(fills).map(([slot, fill]) => [
        slot,
        fill.kind === "child-template"
          ? { kind: fill.kind, ...requestChild(fill) }
          : fill.kind === "child-list"
            ? { kind: fill.kind, items: fill.items.map(requestChild) }
            : fill,
      ]),
    );

  it("lists no recipe and refuses a recipe read: recipes are project-only", async () => {
    const h = await harness();
    const listed = await h.call("template_search", {});
    expect(listed.templates.some((row: { kind: string }) => row.kind === "recipe")).toBe(false);
    expect(await h.call("template_read", { template: { recipe: "TaskArea" } })).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: { component: "template_read", reason: "request-shape", field: "target" },
          },
        },
      ],
    });
  });

  it("searches, reads parameter candidates, creates, updates parameters with resolutions, upgrades and routes skip and recreate", async () => {
    const harnessed = await harness();
    // Every real result conforms to its tool's advertised output schema.
    const validator = new AjvJsonSchemaValidator();
    const h = {
      ...harnessed,
      async call(name: string, args: Record<string, unknown>) {
        const result = await harnessed.call(name, args);
        expect(
          validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(result),
          name,
        ).toMatchObject({ valid: true });
        return result;
      },
    };
    // Search lists the library blueprints first, beside the templates.
    const listed = await h.call("template_search", {});
    expect(listed.templates.slice(0, 4)).toEqual([
      expect.objectContaining({
        kind: "blueprint",
        blueprint: "CRUD",
        targets: ["project"],
        // A parameter with neither a default nor optional is required, as template_read's required says.
        params: expect.arrayContaining([
          { name: "titleField", kind: "field" },
          { name: "withRemove", kind: "toggle", default: true },
          { name: "pickerField", kind: "field", optional: true },
          { name: "picker", kind: "component", optional: true },
        ]),
      }),
      expect.objectContaining({
        kind: "blueprint",
        blueprint: "Dashboard",
        targets: ["project"],
      }),
      expect.objectContaining({
        kind: "blueprint",
        blueprint: "MasterDetail",
        targets: ["project", "program"],
        params: [
          { name: "collection", kind: "collection" },
          { name: "titleField", kind: "field" },
          { name: "detailField", kind: "field" },
          { name: "presentation", kind: "enum", default: "table" },
          { name: "withRemove", kind: "toggle", default: true },
        ],
      }),
      expect.objectContaining({
        kind: "blueprint",
        blueprint: "RecordPages",
        targets: ["project"],
      }),
    ]);
    expect(
      listed.templates.slice(4).every((row: { kind: string }) => row.kind === "template"),
    ).toBe(true);
    // CRUD says where its list page goes and how to list its records on / (sweep5: the seeded
    // list stayed at /<collection> in 7 of 13 failed trials).
    const home =
      'For a requested record URL of /workshops/<id>, set collection to workshops: the list page, part main, is at /workshops and each record\'s page under it. To list the records on the home page, add placements: {"main":{"kind":"route","routePath":"/"}}, or, with withReadOnlyPage, placements.readOnly for the read-only page.';
    expect(listed.templates[0].description).toContain(home);
    const crud = await h.call("template_read", { template: { blueprint: "CRUD" } });
    expect(crud.description).toContain(home);
    expect(crud.parts.map((row: { part: string }) => row.part)).toEqual(
      expect.arrayContaining(["main", "readOnly"]),
    );
    expect(crud.params.find((row: { name: string }) => row.name === "withListPage").doc).toBe(
      "Include part main, the table list page, which placements.main can put on /. Off with boardField given, the board is the only list page.",
    );

    // Read: a field parameter waits for its collection, then lists that collection's fields.
    const blueprint = { blueprint: "MasterDetail" };
    const unread = await h.call("template_read", { template: blueprint });
    expect(unread).toMatchObject({
      outcome: "read",
      blueprint: "MasterDetail",
      targets: ["project", "program"],
      parts: [{ part: "main", template: "Selection", placement: "component" }],
      diagnostics: [],
    });
    const param = (read: Record<string, any>, name: string) =>
      read.params.find((row: { name: string }) => row.name === name);
    expect(param(unread, "collection")).toMatchObject({
      kind: "collection",
      candidates: [{ value: "projects" }, { value: "tasks" }],
    });
    // A required parameter shows neither `default` nor `optional`.
    expect(Object.keys(param(unread, "collection"))).not.toContain("optional");
    expect(param(unread, "titleField")).toEqual({
      name: "titleField",
      kind: "field",
      of: "collection",
      doc: "The field shown as each record's title.",
      waitingFor: ["collection"],
    });
    const read = await h.call("template_read", {
      template: blueprint,
      params: { collection: "projects" },
    });
    expect(param(read, "titleField").candidates.map((row: { value: string }) => row.value)).toEqual(
      expect.arrayContaining(["title", "status", "priority"]),
    );
    expect(param(read, "titleField")).not.toHaveProperty("waitingFor");
    expect(param(read, "presentation")).toMatchObject({
      kind: "enum",
      default: "table",
      values: ["table", "cards"],
      candidates: [{ value: "table" }, { value: "cards" }],
    });
    expect(param(read, "withRemove")).toEqual({
      name: "withRemove",
      kind: "toggle",
      default: true,
      doc: "Include the Remove row action.",
    });
    // A refused value names its parameter; the field parameters do not wait on a collection that was given.
    const missing = await h.call("template_read", {
      template: blueprint,
      params: { collection: "missing" },
    });
    expect(missing.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        message: expect.stringMatching(/^Blueprint parameter collection: /u),
        repair: {
          id: "fix-template-fill",
          params: expect.objectContaining({ slot: "collection" }),
        },
      }),
    ]);
    expect(param(missing, "titleField")).not.toHaveProperty("waitingFor");
    expect(param(missing, "titleField")).not.toHaveProperty("candidates");
    expect(
      await h.call("template_read", { template: blueprint, params: { collection: 1 } }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_BLUEPRINT_PARAM_INVALID",
          repair: { params: { blueprint: "MasterDetail", param: "collection", reason: "kind" } },
        },
      ],
    });

    // Create: one save; the result names the assembly and every part with its instance id. The
    // assembly record is named after the blueprint while the part root keeps its template item.
    const historyLength = (await h.service.history(PROGRAM))!.length;
    const request = {
      blueprint: "MasterDetail",
      params: { collection: "projects", titleField: "title", detailField: "status" },
      placements: { main: newModule },
    };
    // A blueprint is not a template: the instance.create names the kind that creates its assembly.
    expect(
      await create(h, {
        template: blueprint,
        fills: {},
        placement: newModule,
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining("assembly.create"),
          repair: { params: { component: "application_write", field: "operations[0].template" } },
        },
      ],
    });
    const created = savedWrite(await assemblyCreate(h, request));
    validResult("application_write", created);
    expect((await h.service.history(PROGRAM))!.length).toBe(historyLength + 1);
    const ASSEMBLY = `karst-programs/${PROGRAM}/projects.assembly.ts`;
    expect(created.entries[0]).toEqual({
      index: 0,
      outcome: "changed",
      covered: expect.any(Boolean),
      assembly: {
        id: expect.stringMatching(/^a:k[0-9a-f]{10}$/u),
        path: ASSEMBLY,
        blueprint: { name: "MasterDetail", version: expect.stringMatching(/^v:/u) },
        params: {
          collection: "projects",
          titleField: "title",
          detailField: "status",
          presentation: "table",
          withRemove: true,
        },
      },
      parts: [
        {
          part: "main",
          instance: expect.stringMatching(/^i:/u),
          name: expect.any(String),
          declared: expect.any(Array),
        },
      ],
    });
    const assembly = created.entries[0].assembly.id as string;
    const id = created.entries[0].parts[0].instance as string;
    const record = (await h.call("template_instance_read", { id })).instance.record;
    expect(record).toMatchObject({
      item: "library:Selection",
      assembly: { id: assembly, part: "main" },
    });
    expect(record).not.toHaveProperty("blueprint");
    expect((await h.call("template_instance_list", {})).instances).toEqual([
      expect.objectContaining({ id, assembly: { id: assembly, part: "main" } }),
    ]);
    // The assembly tools read the record: its module, parameters and each part's state and instance.
    const readAssembly = await h.call("assembly_read", { id: assembly });
    validResult("assembly_read", readAssembly);
    expect(readAssembly).toMatchObject({
      outcome: "read",
      assembly: {
        id: assembly,
        path: ASSEMBLY,
        blueprint: { name: "MasterDetail" },
        integrity: "clean",
        upgrade: "none",
        params: created.entries[0].assembly.params,
        parts: { main: { state: "present", instance: id } },
        borrowed: {},
      },
    });
    const listedAssemblies = await h.call("assembly_list", {});
    validResult("assembly_list", listedAssemblies);
    expect(listedAssemblies).toMatchObject({
      outcome: "listed",
      assemblies: [readAssembly.assembly],
    });
    // Each read takes its own object's id; the other's refuses naming the tool that takes it, and nothing is read.
    for (const [tool, given, counterpart] of [
      ["template_instance_read", assembly, "assembly_read"],
      ["assembly_read", id, "template_instance_read"],
    ] as const) {
      expect(await h.call(tool, { id: given }), tool).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining(`which ${counterpart} takes`),
            repair: { params: { component: tool, reason: "request-shape", field: "id" } },
          },
        ],
      });
    }
    // Each write kind takes its own object's id; the other's refuses naming the kind that takes it, and nothing is saved.
    for (const [kind, given, counterpart] of [
      ["instance.update", assembly, "assembly.update"],
      ["assembly.detach", id, "instance.detach"],
    ] as const) {
      expect(
        await write(h, { kind, id: given, ...(kind.endsWith("update") ? { changes: {} } : {}) }),
        kind,
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining(`which ${counterpart} takes`),
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "operations[0].id",
              },
            },
          },
        ],
      });
    }
    expect((await h.service.history(PROGRAM))!.length).toBe(historyLength + 1);

    // A part edit records an override; a parameter change to the same slot conflicts until resolved.
    const list = record.fills.list;
    const edited = savedWrite(
      await write(h, {
        kind: "instance.update",
        id,
        changes: {
          fills: {
            list: {
              kind: "child-template",
              ...requestChild({
                ...list,
                fills: { ...list.fills, titleField: field("priority") },
              }),
            },
          },
        },
      }),
    );
    expect(edited.entries[0]).toEqual({ index: 0, outcome: "changed", instance: { id } });
    validResult("application_write", edited);
    expect((await h.call("template_instance_read", { id })).instance.record.overrides).toEqual({
      [`${list.key}/titleField`]: { base: field("title"), value: field("priority") },
    });
    // Shared parameters are not a part update's: the request is refused naming the assembly's update, not sent to another part.
    expect(
      await write(h, {
        kind: "instance.update",
        id,
        changes: { params: { titleField: "status" } },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(`belong to assembly.update of assembly ${assembly}`),
          repair: {
            params: { component: "application_write", field: "operations[0].changes.params" },
          },
        },
      ],
    });
    // A part's fills are not the assembly's: the refusal names the part's update and its instance.
    expect(
      await write(h, { kind: "assembly.update", id: assembly, changes: { fills: {} } }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(`instance.update of one part (main ${id})`),
          repair: {
            params: { component: "application_write", field: "operations[0].changes.fills" },
          },
        },
      ],
    });
    const conflict = await write(h, {
      kind: "assembly.update",
      id: assembly,
      changes: { params: { titleField: "status" } },
    });
    const key = `main:${list.key}/titleField`;
    expect(conflict).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          repair: {
            id: "resolve-assembly-override",
            params: { part: "main", address: `${list.key}/titleField`, options: ["keep", "take"] },
          },
        },
      ],
    });
    const resolved = savedWrite(
      await write(h, {
        kind: "assembly.update",
        id: assembly,
        changes: { params: { titleField: "status" }, resolutions: { [key]: "keep" } },
      }),
    );
    expect(resolved.entries[0]).toMatchObject({
      index: 0,
      outcome: "changed",
      assembly: { id: assembly },
    });
    expect(resolved.entries[0]).not.toHaveProperty("instance");
    validResult("application_write", resolved);
    const kept = (await h.call("template_instance_read", { id })).instance.record;
    expect((await h.call("assembly_read", { id: assembly })).assembly.params.titleField).toBe(
      "status",
    );
    expect(kept.overrides).toEqual({
      [`${list.key}/titleField`]: { base: field("status"), value: field("priority") },
    });
    expect(kept.fills.list.fills.titleField).toEqual(field("priority"));

    // A toggle inside the part is an ordinary change of its fills; the override survives.
    expect(list.fills.rowActions.items.map((row: { item: string }) => row.item)).toContain(
      "library:RemoveRecordAction",
    );
    savedWrite(
      await write(h, {
        kind: "assembly.update",
        id: assembly,
        changes: { params: { withRemove: false } },
      }),
    );
    expect(
      (
        await h.call("template_instance_read", { id })
      ).instance.record.fills.list.fills.rowActions.items.map((row: { item: string }) => row.item),
    ).toEqual(["library:OpenRecordAction", "library:EditRecordAction"]);

    // Assembly upgrade: one save, every pin current, the client state reset (KST_CLIENT_STATE_RESET), the override kept.
    const beforeUpgrade = await h.head();
    const upgraded = savedWrite(
      await write(h, {
        kind: "assembly.update",
        id: assembly,
        changes: { repair: { kind: "upgrade", versions: "current" } },
      }),
    );
    expect(upgraded.diagnostics.map((row) => row.code)).toEqual([]);
    const afterUpgrade = await h.head();
    expect(afterUpgrade.baseRevisionId).toBe(beforeUpgrade.revisionId);
    expect(afterUpgrade.material.catalogEvidence).toMatchObject({ relation: { catalogPairs: [] } });
    expect((await h.call("template_instance_read", { id })).instance).toMatchObject({
      status: { integrity: "clean", upgrade: "none" },
      record: { overrides: { [`${list.key}/titleField`]: { value: field("priority") } } },
    });

    // The single-part program assembly has no missing part: skip and recreate reach the core and refuse.
    for (const kind of ["skip", "recreate"]) {
      expect(
        await write(h, {
          kind: "assembly.update",
          id: assembly,
          changes: { repair: { kind, part: "main" } },
        }),
      ).toMatchObject({
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: {
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "operations[0].changes.repair.part",
              },
            },
          },
        ],
      });
    }

    // Detaching the assembly by its own id keeps the part as a template instance and removes the record-only module.
    const detached = savedWrite(await write(h, { kind: "assembly.detach", id: assembly }));
    expect(detached.entries[0]).toEqual({
      index: 0,
      outcome: "changed",
      assembly: { id: assembly },
    });
    validResult("application_write", detached);
    expect((await h.head()).material.modules.map((module) => module.path)).not.toContain(ASSEMBLY);
    const loose = (await h.call("template_instance_read", { id })).instance;
    expect(loose.record).not.toHaveProperty("assembly");
    expect(loose).not.toHaveProperty("assembly");
    expect(await h.call("assembly_list", {})).toMatchObject({
      outcome: "listed",
      assemblies: [],
    });
    // The assembly is gone: its id names nothing to read.
    expect(await h.call("assembly_read", { id: assembly })).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_ASSEMBLY_RECORD_MISSING", repair: { id: "reread-catalog-instances" } },
      ],
    });
  }, 120_000);
});

describe("application_write instance.create placement at authenticated addresses", () => {
  async function jsxAddresses(h: Awaited<ReturnType<typeof harness>>) {
    return Object.fromEntries(
      (await mainJsx(h.host)).flatMap((row) =>
        row.tag === undefined ? [] : [[row.tag, row.address]],
      ),
    ) as Record<string, string>;
  }

  it("renders after a sibling address and inside a nested element", async () => {
    const h = await harness();
    const at = await jsxAddresses(h);
    const first = savedWrite(
      await create(h, {
        template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
        fills: { text: literal("Welcome") },
        placement: { kind: "jsx", parent: at.main, placement: { kind: "after", sibling: at.h1 } },
      }),
    );
    let main = (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toMatch(new RegExp(`</h1>\\s*<${first.entries[0].name} />\\s*<section>`, "u"));
    expect(main).toContain(`import { ${first.entries[0].name} } from "./banner";`);
    const nested = await jsxAddresses(h);
    const second = savedWrite(
      await create(h, {
        template: library("RecordList"),
        fills: LIST_FILLS,
        placement: { kind: "jsx", parent: nested.section, placement: { kind: "first" } },
      }),
    );
    main = (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toMatch(
      new RegExp(`<section>\\s*<${second.entries[0].name} />\\s*<p>\\s*Footer`, "u"),
    );
  }, 60_000);

  it("places next to one of two identical elements by its roster occurrence", async () => {
    const h = await harness({
      main: `export default function Main() {
  return <main><p>Same</p><p>Same</p></main>;
}
`,
    });
    const paragraphs = (await mainJsx(h.host)).filter((row) => row.tag === "p");
    expect(paragraphs).toHaveLength(2);
    const result = savedWrite(
      await create(h, {
        template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
        fills: { text: literal("Between") },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: MAIN, name: "Main" },
          placement: { kind: "after", sibling: paragraphs[0]!.address },
        },
      }),
    );
    expect(result.diagnostics).toEqual([]);
    const main = (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toMatch(
      new RegExp(`Same\\s*</p>\\s*<${result.entries[0].name} />\\s*<p>\\s*Same`, "u"),
    );
  }, 60_000);

  it("places a declaration in an existing module and inside a component by ComponentRef", async () => {
    const h = await harness();
    const declared = savedWrite(
      await create(h, {
        template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
        fills: { text: literal("Hi") },
        placement: {
          kind: "existing-module",
          module: { kind: "module", path: MAIN },
          placement: { kind: "after", target: { kind: "component", path: MAIN, name: "Main" } },
        },
      }),
    );
    let main = (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    expect(main.indexOf(`function ${declared.entries[0].name}()`)).toBeGreaterThan(
      main.indexOf("function Main()"),
    );
    const rendered = savedWrite(
      await create(h, {
        template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
        fills: { text: literal("Last") },
        placement: {
          kind: "jsx",
          parent: { kind: "component", path: MAIN, name: "Main" },
          placement: { kind: "last" },
        },
      }),
    );
    main = (await h.head()).material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toMatch(
      new RegExp(`</section>\\s*<${rendered.entries[0].name} />\\s*</main>`, "u"),
    );
  }, 60_000);
});

/**
 * A dirty working draft that holds valid source, as after a handoff: `prepare` refuses while
 * `held` is set, so a valid edit stays pending instead of saving. Every candidate `prepare` sees
 * is recorded.
 */
async function draftHarness(options: { readonly create?: boolean } = {}) {
  const gate = {
    held: false,
    prepared: [] as SourceTargetCandidateV1[],
    beforeSave: undefined as (() => Promise<void>) | undefined,
  };
  const h = await harness({
    ...options,
    wrap: (adapter) => ({
      ...adapter,
      async prepare(candidate) {
        gate.prepared.push(candidate);
        if (gate.held)
          return {
            kind: "refused",
            diagnostics: [
              {
                code: "KST_SOURCE_REQUEST_INVALID",
                fault: "user",
                message: "held by the test",
                repair: {
                  id: "fix-source-request",
                  params: { component: "test", reason: "request-shape" },
                },
              },
            ],
          };
        return adapter.prepare(candidate);
      },
      async save(plan) {
        await gate.beforeSave?.();
        return adapter.save(plan);
      },
    }),
  });
  /** Leave `edit` pending in the conversation's draft. */
  async function pending(edit: Record<string, unknown>) {
    gate.held = true;
    const result = await h.call("source_edit", edit);
    gate.held = false;
    expect(result).toMatchObject({ status: "drafted", draft: { dirty: true } });
  }
  const draftMain = async () =>
    (await h.coordinator.observe("conversation")).files.find((file) => file.path === MAIN)!.source;
  /** `catalog-instance-create-set` as the classifier controller calls it: the wrapped host, the session id as attachment key. */
  const fillSet = (fills: readonly unknown[], invocation = context()) =>
    h.host.mutate(target, {
      context: invocation,
      operation: "catalog-instance-create-set",
      templateFills: fills as readonly SourceTargetTemplateFillRequestV1[],
    });
  return { ...h, gate, pending, draftMain, fillSet };
}
const BANNER = { project: { path: "src/banner-template.tsx", export: "Banner" } };
const TONE = { project: { path: "src/tone-template.tsx", export: "Tone" } };
const inMain = (kind: "first" | "last") => ({
  kind: "jsx",
  parent: { kind: "component", path: MAIN, name: "Main" },
  placement: { kind },
});
const updateMain = (oldText: string, newText: string) => ({
  files: [{ kind: "replace", path: MAIN, replacements: [{ oldText, newText }] }],
});

describe("fills on a dirty working draft", () => {
  it("adds Pi's fills to the draft after a handoff, keeps its unsaved edits, and saves only on accept with normal admission", async () => {
    const h = await draftHarness();
    await h.pending(updateMain("Footer", "Pending footer"));
    const first = await create(h, {
      template: library("RecordList"),
      fills: LIST_FILLS,
      placement: inMain("last"),
    });
    expect(first).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      diagnostics: [],
      entries: [
        {
          index: 0,
          outcome: "drafted",
          instance: { id: expect.stringMatching(/^i:/u) },
          name: "ProjectsRecordList",
          covered: true,
          declared: [],
        },
      ],
    });
    expect(first.savedBasis).toBeUndefined();
    // A second fill of the same template into the same module derives a new name from the new draft.
    const second = await create(h, {
      template: library("RecordList"),
      fills: { ...LIST_FILLS, presentation: literal("cards") },
      placement: inMain("first"),
    });
    expect(second).toMatchObject({
      status: "drafted",
      entries: [{ index: 0, outcome: "drafted", covered: true }],
    });
    expect(second.entries[0].name).not.toBe(first.entries[0].name);
    const main = await h.draftMain();
    expect(main).toContain("Pending footer");
    // Each fill is in its own module beside Main, which imports and renders it.
    const drafted = (await h.coordinator.observe("conversation")).files;
    for (const name of [first.entries[0].name, second.entries[0].name]) {
      expect(main).toContain(`<${name} />`);
      const own = drafted.find((file) => file.source.includes(`export function ${name}()`));
      expect(own?.path).toMatch(new RegExp(`^karst-programs/${PROGRAM}/[a-z0-9-]+\\.tsx$`, "u"));
      expect(main).toContain(
        `import { ${name} } from "./${own!.path.split("/").at(-1)!.slice(0, -4)}";`,
      );
    }
    // Nothing saved; no fill preparation reached the adapter.
    expect((await h.service.history(PROGRAM))!.length).toBe(1);
    h.gate.prepared.length = 0;

    const accepted = saved(await h.call("accept_draft", {}));
    // Acceptance is the ordinary admission of the complete draft.
    expect(h.gate.prepared).toHaveLength(1);
    expect(h.gate.prepared[0]!.files.find((file) => file.path === MAIN)!.source).toBe(main);
    const head = await h.head();
    expect(accepted.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: head.revisionId,
    });
    expect(head.baseRevisionId).toBe(h.initialHead);
    const savedMain = head.material.modules.find((module) => module.path === MAIN)!.source;
    expect(savedMain).toContain("Pending footer");
    expect(savedMain).toContain(`<${first.entries[0].name} />`);
    expect(
      head.material.modules.find(
        (module) => module.path === `karst-programs/${PROGRAM}/projects-record-list.tsx`,
      )!.source,
    ).toMatch(findsCollection("projects"));
    expect((await h.coordinator.observe("conversation")).draft.dirty).toBe(false);
  }, 60_000);

  it("refuses a stale draft with the head refusal and keeps it", async () => {
    const h = await draftHarness();
    await h.pending(updateMain("Footer", "Pending footer"));
    const other = await h.service.update({
      programId: PROGRAM,
      expectedHead: h.initialHead,
      files: [{ path: MAIN, source: MAIN_SOURCE.replace("Projects", "All projects") }],
    });
    if (other.kind !== "saved") throw new Error(JSON.stringify(other));
    for (const result of [
      await create(h, {
        template: library("RecordList"),
        fills: LIST_FILLS,
        placement: inMain("last"),
      }),
      await h.fillSet([
        { template: library("RecordList"), fills: LIST_FILLS, placement: inMain("last") },
      ]),
    ]) {
      expect(result).toMatchObject({
        status: "refused",
        draft: { dirty: true },
        diagnostics: [
          {
            code: "KST_PROGRAM_HEAD_CONFLICT",
            repair: { params: { reason: "stale-head", currentHead: other.revision.revisionId } },
          },
        ],
      });
    }
    expect(await h.draftMain()).toContain("Pending footer");
    expect((await h.head()).revisionId).toBe(other.revision.revisionId);
  }, 60_000);

  it("leaves untouched draft modules byte-exact and reprints only the module a fill changes", async () => {
    const h = await draftHarness();
    const helper = `karst-programs/${PROGRAM}/Helper.tsx`;
    const odd = "export function Helper() {\n    return <p>  odd   spacing</p> ;\n}\n";
    await h.pending({
      files: [
        { kind: "write", path: helper, source: odd },
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Footer", newText: "Pending footer" }],
        },
      ],
    });
    const draftBefore = await h.draftMain();
    const filled = await create(h, {
      template: BANNER,
      fills: { text: literal("Hi") },
      placement: inMain("last"),
    });
    expect(filled.status).toBe("drafted");
    const files = (await h.coordinator.observe("conversation")).files;
    expect(files.find((file) => file.path === helper)!.source).toBe(odd);
    const main = files.find((file) => file.path === MAIN)!.source;
    // The changed module's lines are reported against the draft's text, which holds the pending edit.
    expect(filled.modules).toMatchObject([
      { path: MAIN, change: "spliced", diff: expect.any(String) },
      { path: `karst-programs/${PROGRAM}/banner.tsx`, change: "created" },
    ]);
    validResult("application_write", filled);
    expect(draftBefore).toContain("Pending footer");
    expect(applyModuleDiff(draftBefore, filled.modules[0].diff)).toBe(main);
    expect(main).toContain("Pending footer");
    expect(main).toContain(`<${filled.entries[0].name} />`);
  }, 60_000);

  it("refuses an address into a module the draft changed (KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT)", async () => {
    const h = await draftHarness();
    const main = (await mainJsx(h.host)).find((row) => row.tag === "main")!.address;
    await h.pending(updateMain("Footer", "Pending footer"));
    const result = await create(h, {
      template: library("RecordList"),
      fills: LIST_FILLS,
      placement: { kind: "jsx", parent: main, placement: { kind: "last" } },
    });
    expect(result).toMatchObject({
      status: "refused",
      draft: { dirty: true },
      diagnostics: [
        {
          code: "KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT",
          repair: { id: "place-in-draft-by-name", params: { path: MAIN } },
        },
      ],
    });
    expect(await h.draftMain()).not.toContain("ProjectsRecordList");
  }, 60_000);
});

describe("catalog-instance-create-set", () => {
  it("saves two fills on a clean draft as one revision", async () => {
    const h = await draftHarness();
    const result = saved(
      (await h.fillSet([
        { template: library("RecordList"), fills: LIST_FILLS, placement: inMain("last") },
        { template: BANNER, fills: { text: literal("Welcome") }, placement: inMain("first") },
      ])) as Record<string, any>,
    );
    expect(result.template).toBeUndefined();
    expect(result.templates).toEqual([
      {
        instance: expect.stringMatching(/^i:/u),
        name: "ProjectsRecordList",
        covered: true,
        declared: [],
      },
      { instance: expect.stringMatching(/^i:/u), name: "Banner", covered: true, declared: [] },
    ]);
    expect(result.templates![0]!.instance).not.toBe(result.templates![1]!.instance);
    const history = (await h.service.history(PROGRAM))!;
    expect(history.length).toBe(2);
    const head = await h.head();
    expect(head.baseRevisionId).toBe(h.initialHead);
    const main = head.material.modules.find((module) => module.path === MAIN)!.source;
    for (const row of result.templates!) expect(main).toContain(`<${row.name} />`);
  }, 60_000);

  it("names catalog-instance-create-set in a one-fill set's request refusal", async () => {
    const h = await draftHarness();
    expect(
      await h.fillSet([
        {
          template: library("RecordList"),
          fills: { ...LIST_FILLS, bogus: literal(1) },
          placement: inMain("last"),
        },
      ]),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "catalog-instance-create-set" } },
        },
      ],
    });
  }, 60_000);

  it("never prepares or saves a working draft's source on a saved head", async () => {
    const h = await draftHarness();
    const fills = [
      {
        template: library("RecordList") as { library: string },
        fills: {},
        placement: { kind: "module" as const, path: LIST, export: "named" as const },
      },
    ];
    const draft = [{ path: MAIN, source: MAIN_SOURCE.replace("Footer", "Unaccepted") }];
    for (const request of [
      { programId: PROGRAM, expectedHead: h.initialHead, source: draft, fills },
      { programId: PROGRAM, expectedHead: null, fills },
    ]) {
      await expect(h.service.prepareTemplateFillSet(request as never)).rejects.toThrow(TypeError);
      await expect(h.service.fillTemplateSet(request as never)).rejects.toThrow(TypeError);
    }
    expect((await h.service.history(PROGRAM))!).toHaveLength(1);
  }, 60_000);

  it("writes a set on a dirty draft to the draft only", async () => {
    const h = await draftHarness();
    await h.pending(updateMain("Footer", "Pending footer"));
    const result = await h.fillSet([
      { template: library("RecordList"), fills: LIST_FILLS, placement: inMain("last") },
      { template: BANNER, fills: { text: literal("Welcome") }, placement: inMain("first") },
    ]);
    expect(result).toMatchObject({ status: "drafted", draft: { dirty: true }, diagnostics: [] });
    expect(result.templates).toHaveLength(2);
    expect((await h.service.history(PROGRAM))!.length).toBe(1);
    const main = await h.draftMain();
    expect(main).toContain("Pending footer");
    for (const row of result.templates as readonly TemplateFillOutcome[])
      expect(main).toContain(`<${row.name} />`);
  }, 60_000);
});

describe("creating a program from templates", () => {
  it("lists templates on a fresh reservation and creates the program from two fills in one revision", async () => {
    const h = await draftHarness({ create: false });
    expect(await h.service.open(PROGRAM)).toBeNull();
    const listed = await h.call("template_search", {});
    expect(listed).toMatchObject({
      outcome: "listed",
      basis: { kind: "program", intent: "create", head: null },
    });
    expect(listed.templates.map((row: { template: unknown }) => row.template)).toContainEqual(
      BANNER,
    );
    const read = await h.call("template_read", {
      template: library("RecordList"),
      fills: { collection: literal("projects") },
    });
    expect(
      read.slots
        .find((row: { id: string }) => row.id === "titleField")
        .candidates.map((row: { value: string }) => row.value),
    ).toContain("title");
    const result = saved(
      (await h.fillSet([
        {
          template: library("RecordList"),
          fills: LIST_FILLS,
          placement: programEntryPlacementV1(PROGRAM),
        },
        {
          template: BANNER,
          fills: { text: literal("Welcome") },
          placement: programEntryPlacementV1(PROGRAM),
        },
      ])) as Record<string, any>,
    );
    // The program had no source: its entry module, synthesized for the fills, is reported as
    // created, and so is each fill's own module beside it.
    const listPath = `karst-programs/${PROGRAM}/projects-record-list.tsx`;
    const bannerPath = `karst-programs/${PROGRAM}/banner.tsx`;
    expect(result.modules).toMatchObject([
      { path: MAIN, change: "created" },
      { path: listPath, change: "created" },
      { path: bannerPath, change: "created" },
    ]);
    const history = (await h.service.history(PROGRAM))!;
    expect(history).toHaveLength(1);
    const head = await h.head();
    expect(head.baseRevisionId).toBeNull();
    expect(result.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: head.revisionId,
    });
    expect(head.material.modules.map((module) => module.path).sort()).toEqual(
      [MAIN, listPath, bannerPath].sort(),
    );
    const main = head.material.modules.find((module) => module.path === MAIN)!.source;
    expect(main).toContain("export default function Main()");
    const [list, banner] = result.templates!;
    expect(main).toMatch(
      new RegExp(`<main>\\s*<${list!.name} />\\s*<${banner!.name} />\\s*</main>`, "u"),
    );
    expect(head.material.modules.find((module) => module.path === listPath)!.source).toMatch(
      findsCollection("projects"),
    );
    expect((await h.coordinator.observe("conversation")).draft).toMatchObject({ dirty: false });
  }, 60_000);

  it("fills a pending draft without a saved head; the catalog reads the same draft; accept_draft creates the program", async () => {
    const h = await draftHarness({ create: false });
    await h.pending({
      files: [
        {
          kind: "write",
          path: MAIN,
          source: "export default function Main() {\n  return <main><h1 </main>;\n}\n",
        },
      ],
    });
    // Catalog and fill share the draft basis: a draft that does not parse refuses both.
    expect(await h.call("template_search", {})).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_PARSE_ERROR" }],
    });
    expect(
      await create(h, {
        template: BANNER,
        fills: { text: literal("Hi") },
        placement: inMain("last"),
      }),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_PARSE_ERROR" }] });
    await h.call("discard_draft", {});
    await h.pending({ files: [{ kind: "write", path: MAIN, source: MAIN_SOURCE }] });
    const listed = await h.call("template_search", {});
    expect(listed).toMatchObject({ outcome: "listed", draft: { dirty: true } });
    expect(listed.templates.map((row: { template: unknown }) => row.template)).toContainEqual(
      BANNER,
    );
    expect(await h.call("template_read", { template: BANNER, fills: {} })).toMatchObject({
      outcome: "read",
    });
    const filled = await create(h, {
      template: BANNER,
      fills: { text: literal("Hi") },
      placement: inMain("last"),
    });
    expect(filled).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      entries: [{ index: 0, outcome: "drafted", covered: true }],
    });
    expect(await h.service.open(PROGRAM)).toBeNull();
    const accepted = saved(await h.call("accept_draft", {}));
    const head = await h.head();
    expect(accepted.savedBasis).toEqual({
      kind: "program",
      intent: "update",
      head: head.revisionId,
    });
    expect(head.baseRevisionId).toBeNull();
    expect((await h.service.history(PROGRAM))!).toHaveLength(1);
    expect(head.material.modules.find((module) => module.path === MAIN)!.source).toContain(
      `<${filled.entries[0].name} />`,
    );
  }, 60_000);

  it("does not overwrite a program created while the set was prepared", async () => {
    const h = await draftHarness({ create: false });
    let other: Awaited<ReturnType<typeof h.service.create>> | undefined;
    h.gate.beforeSave = async () => {
      h.gate.beforeSave = undefined;
      other = await h.service.create({
        programId: PROGRAM,
        files: [{ path: MAIN, source: MAIN_SOURCE }],
      });
    };
    const result = await h.fillSet([
      {
        template: BANNER,
        fills: { text: literal("Welcome") },
        placement: programEntryPlacementV1(PROGRAM),
      },
    ]);
    if (other?.kind !== "saved") throw new Error(JSON.stringify(other));
    expect(result).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    const head = await h.head();
    expect(head.revisionId).toBe(other.revision.revisionId);
    expect(head.material.modules[0]!.source).not.toContain("function Banner(");
    expect((await h.service.history(PROGRAM))!).toHaveLength(1);
  }, 60_000);

  it("creates nothing when the set refuses on a fresh reservation", async () => {
    const h = await draftHarness({ create: false });
    const { presentation: _presentation, ...withoutPresentation } = LIST_FILLS;
    const result = await h.fillSet([
      {
        template: BANNER,
        fills: { text: literal("Welcome") },
        placement: programEntryPlacementV1(PROGRAM),
      },
      {
        template: library("RecordList"),
        fills: withoutPresentation,
        placement: programEntryPlacementV1(PROGRAM),
      },
    ]);
    expect(result).toMatchObject({
      status: "refused",
      draft: { dirty: false },
      diagnostics: [
        {
          code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
          repair: { params: { slot: "presentation" } },
        },
      ],
    });
    expect(await h.service.open(PROGRAM)).toBeNull();
    expect(h.gate.prepared).toHaveLength(0);
  }, 60_000);
});

describe("template_search and template_read", () => {
  it("a library name read as another kind refuses naming its kind and the form to read it by; a program is offered no recipe", async () => {
    const h = await harness();
    const message = async (args: Record<string, unknown>) =>
      (await h.call("template_read", args)).diagnostics[0].message as string;
    expect(await message({ template: library("CRUD"), fills: {} })).toBe(
      'karst/templates has no template CRUD. CRUD is a blueprint: in template_read name it {"blueprint":"CRUD"}; in application_write send an assembly.create with blueprint "CRUD" and its params',
    );
    expect(await message({ template: { blueprint: "RecordList" } })).toBe(
      'The catalog has no blueprint RecordList. RecordList is a template: send template_read with {"template":{"library":"RecordList"}}',
    );
    expect(await message({ template: { blueprint: "ManyToMany" } })).toBe(
      "The catalog has no blueprint ManyToMany; choose one template_search lists",
    );
  }, 60_000);

  it("reports a literal slot's literal from its type, keeping a member spelled with `|` whole", async () => {
    const h = await harness();
    const read = await h.call("template_read", { template: TONE, fills: {} });
    expect(read.diagnostics).toEqual([]);
    expect(read.slots).toMatchObject([
      { id: "tone", kind: "literal", literal: { kind: "union", values: ["a|b", "c"] } },
      { id: "count", kind: "literal", literal: { kind: "number" } },
    ]);
  }, 60_000);

  it("lists a `() => unknown` slot's value accessors and a filter-fields slot's inputs", async () => {
    const h = await harness();
    const slot = (result: Record<string, any>, id: string) =>
      result.slots.find((row: { id: string }) => row.id === id);
    const state = await h.call("template_read", {
      template: library("StateBoolean"),
      fills: {
        content: { kind: "child-list", items: [{ template: library("Conditional"), fills: {} }] },
      },
    });
    expect(state.diagnostics).toEqual([]);
    // setValue takes an argument; show, hide and toggle are actions.
    expect(slot(state, "content[0]/when")).toMatchObject({
      kind: "scope-binding",
      required: true,
      type: "() => unknown",
      anyAccessor: true,
      candidates: [{ value: "value", type: "() => boolean", typeChecked: false }],
    });
    expect(slot(state, "content[0]/negate").anyAccessor).toBeUndefined();
    // A ValueCondition subject types its operator and value: only accessors of a literal's type,
    // never setValue or StateBoolean's actions.
    const condition = (fills: Record<string, unknown>) =>
      h.call("template_read", {
        template: library("StateNumber"),
        fills: {
          content: { kind: "child-list", items: [{ template: library("ValueCondition"), fills }] },
        },
      });
    const open = await condition({});
    expect(open.diagnostics).toEqual([]);
    expect(slot(open, "content[0]/subject").candidates).toEqual([
      { value: "value", type: "() => number", typeChecked: false },
    ]);
    expect(slot(open, "content[0]/operator")).toMatchObject({
      type: null,
      waitingFor: ["content[0]/subject"],
    });
    const bound = await condition({ subject: scope("value") });
    expect(slot(bound, "content[0]/operator")).toMatchObject({
      from: "comparison-operators",
      candidates: [
        { value: "equals" },
        { value: "not-equals" },
        { value: "greater-than" },
        { value: "less-than" },
      ],
    });
    expect(slot(bound, "content[0]/value")).toMatchObject({
      type: "number",
      literal: { kind: "number" },
    });
    const toggles = await h.call("template_read", {
      template: library("StateBoolean"),
      fills: {
        content: {
          kind: "child-list",
          items: [{ template: library("ValueCondition"), fills: {} }],
        },
      },
    });
    expect(slot(toggles, "content[0]/subject").candidates).toEqual([
      { value: "value", type: "() => boolean", typeChecked: false },
    ]);
    // A subject that types no literal is refused at the subject, as the filler refuses it.
    const wrong = await condition({ subject: scope("setValue") });
    expect(wrong.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        repair: { id: "fix-template-fill", params: { slot: "content[0]/subject" } },
      },
    ]);
    expect(slot(wrong, "content[0]/operator")).toMatchObject({
      type: null,
      waitingFor: ["content[0]/subject"],
    });
    const action = await h.call("template_read", {
      template: library("StateBoolean"),
      fills: {
        content: {
          kind: "child-list",
          items: [{ template: library("ValueCondition"), fills: { subject: scope("toggle") } }],
        },
      },
    });
    expect(action.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        repair: { params: { slot: "content[0]/subject" } },
      },
    ]);
    expect((await condition({ subject: scope("missing") })).diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        repair: { params: { slot: "content[0]/subject", binding: "missing" } },
      },
    ]);
    const filter = await h.call("template_read", {
      template: library("FieldFilter"),
      fills: { collection: literal("projects") },
    });
    expect(slot(filter, "fields")).toMatchObject({
      from: "filter-fields",
      whereFields: [
        { name: "priority", kind: "number", required: false },
        { name: "status", kind: "enum", required: true, values: ["active", "archived"] },
      ],
    });
  }, 60_000);

  it("reads shared DataSource views and saves a fractional RowCount expression without another loader", async () => {
    const h = await harness();
    const fills = {
      collection: literal("projects"),
      views: {
        kind: "child-list",
        items: [
          {
            template: library("RowsTable"),
            fills: {
              rows: scope("rows"),
              titleField: field("title"),
              detailField: field("status"),
            },
          },
          {
            template: library("RowCount"),
            fills: {
              rows: scope("rows"),
              label: literal("Average priority"),
              value: { kind: "expression", source: "(rows) => 2.5" },
            },
          },
        ],
      },
    };
    const read = await h.call("template_read", { template: library("DataSource"), fills });
    expect(read.diagnostics).toEqual([]);
    const rows = read.slots.find((row: { id: string }) => row.id === "views[0]/rows");
    expect(rows).toMatchObject({
      kind: "scope-binding",
      candidates: expect.arrayContaining([
        {
          value: "rows",
          type: "() => readonly Readonly<Record<string, unknown>>[] | undefined",
          typeChecked: false,
        },
      ]),
    });
    expect(read.slots.map((row: { id: string }) => row.id)).not.toContain("views[0]/collection");
    const result = savedWrite(
      await create(h, {
        template: library("DataSource"),
        fills,
        placement: newModule,
      }),
    );
    expect(result.entries[0].covered).toBe(false);
    const source = (await h.head()).material.modules.find((module) => module.path === LIST)!.source;
    expect(source.match(/find\(/gu)).toHaveLength(1);
    expect(source).toContain("=> 2.5");
    expect(source).toContain("maximumFractionDigits: 20");
  }, 60_000);

  it("discovers Selection's scoped children", async () => {
    const h = await harness();
    const fills = {
      collection: literal("projects"),
      list: {
        kind: "child-template",
        template: library("RecordList"),
        fills: {
          titleField: field("title"),
          detailField: field("status"),
          sortDescending: literal(false),
          presentation: literal("table"),
          rowActions: {
            kind: "child-list",
            items: [
              {
                template: library("OpenRecordAction"),
                fills: { rowId: scope("rowId"), select: scope("select") },
              },
              { template: library("EditRecordAction"), fills: { rowId: scope("rowId") } },
            ],
          },
        },
      },
      detail: {
        kind: "child-template",
        template: library("RecordDetail"),
        fills: { id: scope("selectedId") },
      },
    };
    const read = await h.call("template_read", { template: library("Selection"), fills });
    expect(read.diagnostics).toEqual([]);
    expect(read.slots.find((row: { id: string }) => row.id === "detail/id")).toMatchObject({
      kind: "scope-binding",
      candidates: expect.arrayContaining([
        { value: "selectedId", type: "() => string | undefined", typeChecked: false },
      ]),
    });
    expect(
      read.slots.find((row: { id: string }) => row.id === "list/rowActions[0]/select").candidates,
    ).toEqual(
      expect.arrayContaining([
        { value: "select", type: "(id: string) => void", typeChecked: false },
      ]),
    );
    expect(read.slots.map((row: { id: string }) => row.id)).not.toContain("detail/collection");
  }, 60_000);

  it("refuses malformed child-list items, bracket slot keys and the superseded singular action", async () => {
    const h = await harness();
    for (const extras of [
      {
        rowActions: {
          kind: "child-list",
          items: [{ kind: "child-template", template: library("OpenRecordAction"), fills: {} }],
        },
      },
      {
        "rowActions[0]": {
          kind: "child-template",
          template: library("OpenRecordAction"),
          fills: {},
        },
      },
      { rowAction: { kind: "child-template", template: library("OpenRecordAction"), fills: {} } },
    ]) {
      expect(
        await create(h, {
          template: library("RecordList"),
          fills: { ...LIST_FILLS, ...extras },
          placement: newModule,
        }),
      ).toMatchObject({ diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    }
    expect((await h.service.history(PROGRAM))!.length).toBe(1);
  }, 60_000);

  it("lists library and application templates, leaving their slots to template_read", async () => {
    const h = await harness();
    const listed = await h.call("template_search", {});
    expect(listed.outcome).toBe("listed");
    const names = listed.templates
      .filter((row: { kind: string }) => row.kind === "template")
      .map((row: { template: Record<string, unknown> }) => row.template);
    expect(names).toEqual([
      ...libraryTemplateRecords()
        .filter((record) => record.stub !== true)
        .map((record) => record.export)
        .sort()
        .map(library),
      { project: { path: "src/banner-template.tsx", export: "Banner" } },
      TONE,
    ]);
    expect(names).toContainEqual(library("Selection"));
    expect(names).toContainEqual(library("OpenRecordAction"));
    const set = listed.templates.find(
      (row: { template: { library?: string } }) => row.template?.library === "SetFieldAction",
    );
    expect(set.description).toMatch(/^A row action button/u);
    expect(set).not.toHaveProperty("slots");
    const setRead = await h.call("template_read", { template: { library: "SetFieldAction" } });
    expect(setRead.slots.map((slot: { id: string }) => slot.id)).toEqual([
      "label",
      "confirm",
      "collection",
      "field",
      "value",
      "rowId",
    ]);
    const list = await h.call("template_read", { template: { library: "RecordList" } });
    expect(list.slots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "collection", required: true }),
        expect.objectContaining({ id: "presentation", required: true }),
        expect.objectContaining({ id: "columns", required: false }),
        expect.objectContaining({ id: "where", required: false }),
      ]),
    );
    const banner = listed.templates.at(-2);
    expect(banner).toEqual({
      kind: "template",
      template: { project: { path: "src/banner-template.tsx", export: "Banner" } },
      description: "A one-line banner.",
    });
    expect(listed.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "module-reference" }),
        }),
      }),
    ]);
  }, 60_000);

  it("waits on an absent provided parent value instead of using a hidden child override", async () => {
    const h = await harness();
    const read = await h.call("template_read", {
      template: library("RecordList"),
      fills: {
        rowActions: {
          kind: "child-list",
          items: [{ template: library("SetFieldAction"), fills: { collection: literal("tasks") } }],
        },
      },
    });
    expect(
      read.slots.find((row: { id: string }) => row.id === "rowActions[0]/field"),
    ).toMatchObject({ type: null, dependsOn: ["collection"], waitingFor: ["collection"] });
    expect(read.slots.some((row: { id: string }) => row.id === "rowActions[0]/collection")).toBe(
      false,
    );
  }, 60_000);

  it("refuses authored create tables outside their schema source in read", async () => {
    const h = await harness();
    for (const fields of [
      [],
      [{ name: "title", label: "Title", input: "number", required: true }],
      [
        { name: "title", label: "Title", input: "text", required: true },
        { name: "status", label: "Status", input: "enum", required: true },
      ],
    ]) {
      const fills = {
        ...LIST_FILLS,
        toolbarActions: {
          kind: "child-list",
          items: [{ template: library("CreateRecordAction"), fills: { fields: literal(fields) } }],
        },
      };
      const read = await h.call("template_read", { template: library("RecordList"), fills });
      expect(read.diagnostics).toMatchObject([{ code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" }]);
    }
  }, 60_000);

  it("offers optional create steps and refuses a partition that leaves an input out at read", async () => {
    const h = await harness();
    const fills = (steps?: unknown) => ({
      ...LIST_FILLS,
      toolbarActions: {
        kind: "child-list",
        items: [
          {
            template: library("CreateRecordAction"),
            fills: { ...(steps === undefined ? {} : { steps: literal(steps) }) },
          },
        ],
      },
    });
    const read = await h.call("template_read", { template: library("RecordList"), fills: fills() });
    expect(read.diagnostics).toEqual([]);
    expect(
      read.slots.find((row: { id: string }) => row.id === "toolbarActions[0]/steps"),
    ).toMatchObject({ kind: "literal", required: false, from: "form-steps" });
    for (const id of ["toolbarActions", "rowActions", "bulkAction"]) {
      const slot = read.slots.find((row: { id: string }) => row.id === id);
      expect(slot).toMatchObject({ anyTemplate: true });
      expect(slot).not.toHaveProperty("candidates");
    }
    const partial = fills([
      { label: "Title", fields: ["title"] },
      { label: "Status", fields: ["status"] },
    ]);
    const refusal = {
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      repair: {
        params: { slot: "toolbarActions[0]/steps.priority", upstream: { collection: "projects" } },
      },
    };
    expect(
      (await h.call("template_read", { template: library("RecordList"), fills: partial }))
        .diagnostics,
    ).toMatchObject([refusal]);
  }, 60_000);

  it("advertises a scoped record-detail id and a count with a schema-typed optional where", async () => {
    const h = await harness();
    const detail = await h.call("template_read", { template: library("RecordDetail") });
    expect(detail.outcome).toBe("read");
    expect(detail.slots.find((row: { id: string }) => row.id === "id")).toMatchObject({
      kind: "scope-binding",
      required: true,
      type: "() => string | undefined",
    });
    const count = await h.call("template_read", {
      template: library("CountCard"),
      fills: { collection: literal("projects") },
    });
    expect(count.outcome).toBe("read");
    expect(count.slots.find((row: { id: string }) => row.id === "where")).toMatchObject({
      kind: "literal",
      required: false,
      type: expect.stringContaining('"status"?: { equals?: "active" | "archived" | null'),
    });
    expect(count.slots.map((row: { id: string }) => row.id)).not.toContain("filter");
  }, 60_000);

  it("reads candidates step by step under partial fills, nesting child slots", async () => {
    const h = await harness();
    const read = (template: unknown, fills: unknown = {}) =>
      h.call("template_read", { template, fills });
    const first = await read(library("SetFieldAction"));
    const slot = (result: Record<string, any>, id: string) =>
      result.slots.find((row: { id: string }) => row.id === id);
    expect(slot(first, "collection")).toMatchObject({
      kind: "literal",
      required: true,
      // Not the candidates' union: an earlier entry of the same write can create another name.
      type: "string",
      candidates: [{ value: "projects" }, { value: "tasks" }],
      doc: expect.stringContaining("collection"),
    });
    // A fill that cannot name a collection is reported, not left as an unfilled upstream.
    const external = await read(library("RecordList"), {
      collection: { kind: "external-reference", module: "src/x.ts", export: "X" },
    });
    expect(external.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        repair: expect.objectContaining({
          params: { slot: "collection", checker: "grammar" },
        }),
      }),
    ]);
    // A row action directly in rowActions shows its host-filled rowId as optional; in the toolbar, required.
    const remove = {
      kind: "child-list",
      items: [{ template: library("RemoveRecordAction"), fills: {} }],
    };
    const actions = await read(library("RecordList"), {
      collection: { kind: "literal", value: "projects" },
      rowActions: remove,
      toolbarActions: remove,
    });
    expect(slot(actions, "rowActions[0]/rowId")).toMatchObject({
      required: false,
      default: "rowId",
    });
    expect(slot(actions, "toolbarActions[0]/rowId")).toMatchObject({ required: true });
    expect(slot(actions, "toolbarActions[0]/rowId")).not.toHaveProperty("default");
    // A RecordPage's RecordDetail shows its host-bound listPath the same way; under a Selection it has none.
    const page = await read(library("RecordPage"), {
      collection: literal("projects"),
      detail: {
        kind: "child-template",
        template: library("RecordDetail"),
        fills: { id: scope("id") },
      },
    });
    expect(slot(page, "detail/listPath")).toMatchObject({ required: false, default: "listPath" });
    expect(slot(first, "field")).toMatchObject({
      type: null,
      waitingFor: ["collection"],
      dependsOn: ["collection"],
    });
    expect(slot(first, "value")).toMatchObject({ type: null, waitingFor: ["field"] });
    // The button text and the confirmation are optional: a press sets the field as "Set <field> to <value>".
    expect(slot(first, "label")).toMatchObject({ required: false });
    expect(slot(first, "confirm")).toMatchObject({ required: false });
    const second = await read(library("SetFieldAction"), { collection: literal("projects") });
    expect(slot(second, "field").candidates.map((row: { value: string }) => row.value)).toEqual([
      "priority",
      "status",
      "title",
    ]);
    const third = await read(library("SetFieldAction"), {
      collection: literal("projects"),
      field: field("status"),
    });
    expect(slot(third, "value")).toMatchObject({
      type: '"active" | "archived"',
      candidates: [{ value: "active" }, { value: "archived" }],
    });
    const bad = await read(library("SetFieldAction"), {
      collection: literal("projects"),
      field: field("nope"),
    });
    expect(bad.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        repair: expect.objectContaining({ params: expect.objectContaining({ slot: "field" }) }),
      }),
    ]);
    expect(slot(bad, "value")).toMatchObject({ type: null, waitingFor: ["field"] });

    const nested = await read(library("RecordList"), {
      collection: literal("projects"),
      rowActions: {
        kind: "child-list",
        items: [{ template: library("SetFieldAction"), fills: { field: field("status") } }],
      },
    });
    const ids = nested.slots.map((row: { id: string }) => row.id);
    expect(ids).toContain("rowActions[0]/field");
    expect(ids).not.toContain("rowActions[0]/collection");
    expect(slot(nested, "rowActions[0]/field")).toMatchObject({ dependsOn: ["collection"] });
    expect(slot(nested, "rowActions[0]/value")).toMatchObject({
      candidates: [{ value: "active" }, { value: "archived" }],
    });
    // Bindings the grammar checker refuses are not offered, nor an accessor for a plain slot. The
    // row action sits in RecordListView's rowActions render prop, whose scope holds rowId and row;
    // row's record type defers to the checker, so it follows the checked rowId.
    expect(slot(nested, "rowActions[0]/rowId").candidates).toEqual([
      { value: "rowId", type: "string" },
      { value: "row", type: "Readonly<Record<string, unknown>>", typeChecked: false },
    ]);
    expect(slot(nested, "where")).toMatchObject({
      kind: "literal",
      required: false,
      type: expect.stringContaining('"status"?: { equals?: "active" | "archived" | null'),
    });
    expect(await read(library("SetFieldAction"), { confirmation: literal("x") })).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
  }, 60_000);
});

/** Relationships of both kinds: `notes` has a required `project` and an optional `task`. */
const PROPERTY_APP: Readonly<Record<string, string>> = {
  "src/schema.ts": `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
  starred: { type: "boolean" },
});
export const Tasks = collection("tasks", {
  label: { type: "text", required: true },
  project: { type: "relationship", collection: "projects", required: true },
});
export const Notes = collection("notes", {
  body: { type: "text", required: true },
  project: { type: "relationship", collection: "projects", required: true },
  task: { type: "relationship", collection: "tasks" },
});
`,
};

describe("a child slot that reports anyTemplate", () => {
  const fill = async (slot: string, name: string, fills: Record<string, unknown> = {}) => {
    const child = { template: library(name), fills };
    return create(await harness(), {
      template: library("RecordList"),
      fills: {
        ...LIST_FILLS,
        [slot]:
          slot === "bulkAction"
            ? { kind: "child-template", ...child }
            : { kind: "child-list", items: [child] },
      },
      placement: newModule,
    });
  };

  it.each([
    ["rowActions", "CardTitleElement", {}, "KST_TEMPLATE_FILL_COMBINATION_UNLISTED"],
    ["rowActions", "Nope", {}, "KST_TEMPLATE_NOT_FOUND"],
    [
      "bulkAction",
      "Collection",
      { name: literal("x"), fields: literal({ t: { type: "text" } }) },
      "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    ],
    ["bulkAction", "SetFieldAction", {}, "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED"],
    [
      "toolbarActions",
      "RemoveRecordAction",
      { rowId: scope("rowId") },
      "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
    ],
  ])(
    "refuses %s %s, saving nothing",
    async (slot, name, fills, code) => {
      const result = await fill(slot, name, fills);
      expect(result.status).toBe("refused");
      expect(codes(result)).toContain(code);
    },
    60_000,
  );

  it("saves a template that fits", async () => {
    savedWrite(await fill("bulkAction", "BulkRemoveAction", { selectedIds: scope("selectedIds") }));
  }, 60_000);

  // Its create runs in a core action; a program refuses an inline server site inside one.
  it("saves CreateLinkedRecordAction as a row action", async () => {
    savedWrite(
      await fill("rowActions", "CreateLinkedRecordAction", {
        relatedCollection: literal("tasks"),
        parentField: field("project"),
        totalField: field("priority"),
      }),
    );
  }, 60_000);
});

describe("template_read candidates are instance.create's accepted values", () => {
  type Fills = Record<string, any>;
  type Slot = {
    id: string;
    kind: string;
    required: boolean;
    type: string | null;
    dependsOn: string[];
    waitingFor?: string[];
    from?: string;
    candidates?: { value: string | number; typeChecked?: false }[];
  };
  const ACTIONS = [
    ["rowActions", "SetFieldAction"],
    ["rowActions", "RemoveRecordAction"],
    ["rowActions", "EditRecordAction"],
    ["toolbarActions", "CreateRecordAction"],
  ] as const;

  /** Fills nest by `/`: `rowActions[0]/field` is the `field` fill of the `rowActions` child. */
  function at(fills: Fills, id: string): { owner: Fills; leaf: string } {
    const parts = id.split("/");
    let owner = fills;
    for (const part of parts.slice(0, -1)) {
      const indexed = /^(.*)\[(\d+)\]$/u.exec(part);
      owner =
        indexed === null ? owner[part].fills : owner[indexed[1]!].items[Number(indexed[2])].fills;
    }
    return { owner, leaf: parts.at(-1)! };
  }
  const has = (fills: Fills, id: string) => Object.hasOwn(at(fills, id).owner, at(fills, id).leaf);
  const fillOf = (slot: Slot, value: string | number) =>
    slot.from === "row-keys"
      ? { kind: "literal", value: [{ key: String(value), header: String(value) }] }
      : slot.kind === "field-path"
        ? { kind: "field-path", path: String(value).split(".") }
        : slot.kind === "scope-binding"
          ? { kind: "scope-binding", name: value }
          : { kind: "literal", value };
  /** A value for a required slot that lists no candidates, from its printed type. */
  const typed = (type: string | null) =>
    type === null
      ? undefined
      : type.includes("boolean")
        ? true
        : type.includes("number")
          ? 1
          : type.includes("string")
            ? "x"
            : undefined;

  it("accepts every listed candidate of every library template over the fixture schema", async () => {
    const h = await harness({ app: PROPERTY_APP });
    const base = { programId: PROGRAM, expectedHead: h.initialHead };
    const read = async (fills: Fills) => {
      const result = await h.service.readTemplate({
        ...base,
        template: library("RecordList"),
        fills,
      });
      if (result.kind !== "read") throw new Error(JSON.stringify(result));
      return result as unknown as { slots: Slot[]; diagnostics: { code: string }[] };
    };
    /** Fill each unfilled required slot with its first candidate (its own name for a scope slot), reading after each. */
    async function complete(start: Fills): Promise<{
      fills: Fills;
      slots: Slot[];
      diagnostics: { code: string }[];
      unfillable?: string;
    }> {
      const fills = structuredClone(start);
      for (;;) {
        const view = await read(fills);
        const next = view.slots.find(
          (slot) =>
            slot.required &&
            slot.kind !== "child-template" &&
            slot.kind !== "child-list" &&
            slot.waitingFor === undefined &&
            !has(fills, slot.id),
        );
        if (next === undefined) {
          // A required field slot still needs a schema candidate; optional grouping does not.
          const unfillable = view.slots.find(
            (slot) =>
              slot.required &&
              slot.kind === "field-path" &&
              slot.waitingFor === undefined &&
              slot.candidates?.length === 0 &&
              !has(fills, slot.id),
          )?.id;
          return { fills, ...view, ...(unfillable === undefined ? {} : { unfillable }) };
        }
        const checked = (next.candidates ?? []).filter((row) => row.typeChecked !== false);
        // An opaque slot (a function type) has only unchecked candidates; its own name is the binding meant.
        const own = (next.candidates ?? []).find((row) => row.value === next.id.split("/").at(-1));
        const value = (own ?? checked[0])?.value ?? typed(next.type);
        // A required slot with no candidate.
        if (value === undefined) return { fills, ...view, unfillable: next.id };
        const { owner, leaf } = at(fills, next.id);
        owner[leaf] = fillOf(next, value);
      }
    }
    const failures: string[] = [];
    let accepted = 0;
    for (const [slotName, action] of [[undefined, undefined], ...ACTIONS] as const) {
      const start: Fills =
        slotName === undefined
          ? {}
          : {
              [slotName]: {
                kind: "child-list",
                items: [{ template: library(action!), fills: {} }],
              },
            };
      const first = await complete(start);
      // Every listed candidate of the completed fills, one change at a time; dependents are refilled.
      const tried = new Set<string>();
      for (const slot of first.slots) {
        for (const candidate of slot.candidates ?? []) {
          if (
            candidate.typeChecked === false ||
            slot.kind === "child-template" ||
            slot.kind === "child-list"
          )
            continue;
          // A picker field is accepted only with its picker, which a program target refuses.
          if (slot.id.split("/").at(-1) === "pickerField") continue;
          const changed = structuredClone(first.fills);
          const { owner, leaf } = at(changed, slot.id);
          owner[leaf] = fillOf(slot, candidate.value);
          const downstream = new Set([slot.id]);
          for (let grew = true; grew;) {
            grew = false;
            for (const row of first.slots) {
              if (!downstream.has(row.id) && row.dependsOn.some((id) => downstream.has(id))) {
                downstream.add(row.id);
                grew = true;
              }
            }
          }
          for (const id of downstream)
            if (id !== slot.id && has(changed, id))
              delete at(changed, id).owner[at(changed, id).leaf];
          const done = await complete(changed);
          const key = JSON.stringify(done.fills);
          if (tried.has(key)) continue;
          tried.add(key);
          const label = `${action ?? "RecordList"} ${slot.id}=${candidate.value}`;
          const prepared = await h.service.prepareTemplateFill({
            ...base,
            template: library("RecordList"),
            fills: done.fills,
            placement: { kind: "module", path: LIST, export: "named" },
          });
          const codes =
            prepared.kind === "refused" ? prepared.diagnostics.map((row) => row.code) : [];
          if (done.unfillable !== undefined) {
            if (prepared.kind !== "held" || !prepared.missing.includes(done.unfillable))
              failures.push(
                `${label}: ${done.unfillable} has no candidate but fill ${prepared.kind}`,
              );
            continue;
          }
          if (done.diagnostics.length > 0) {
            // Only a create the schema cannot build may be reported (KST_CREATE_ACTION_FIELD_UNFILLED), and the fill refuses the same.
            // Any other read diagnostic means a listed candidate was not accepted.
            if (
              done.diagnostics.some((row) => row.code !== "KST_CREATE_ACTION_FIELD_UNFILLED") ||
              JSON.stringify(codes) !== JSON.stringify(done.diagnostics.map((row) => row.code))
            ) {
              failures.push(
                `${label}: read ${JSON.stringify(done.diagnostics)} but fill ${prepared.kind} ${JSON.stringify(codes)}`,
              );
            }
            continue;
          }
          if (prepared.kind !== "prepared")
            failures.push(`${label}: ${prepared.kind} ${JSON.stringify(prepared)}`);
          else accepted += 1;
        }
      }
    }
    expect(failures).toEqual([]);
    expect(accepted).toBeGreaterThan(40);
  }, 240_000);

  it("reads a create or edit form over a collection with two links without a diagnostic; a fixed entry stands in for a picker", async () => {
    const h = await harness({ app: PROPERTY_APP });
    const read = (
      slotName: "toolbarActions" | "rowActions",
      template: string,
      collection: string,
      fills: Fills = {},
    ) =>
      h.call("template_read", {
        template: library("RecordList"),
        fills: {
          collection: literal(collection),
          [slotName]: { kind: "child-list", items: [{ template: library(template), fills }] },
        },
      });
    const body = { name: "body", label: "Body", input: "text", required: true };
    const project = {
      name: "projectId",
      label: "Project",
      input: "relationship",
      required: true,
      collection: "projects",
    };
    const task = {
      name: "taskId",
      label: "Task",
      input: "relationship",
      required: false,
      collection: "tasks",
    };
    for (const [slotName, template] of [
      ["toolbarActions", "CreateRecordAction"],
      ["rowActions", "EditRecordAction"],
    ] as const) {
      for (const fields of [undefined, [body, project, task], [body, project]]) {
        const view = await read(
          slotName,
          template,
          "notes",
          fields === undefined ? {} : { fields: literal(fields) },
        );
        expect(view.diagnostics, `${template} ${JSON.stringify(fields)}`).toEqual([]);
        // A link is an entry of fields: the form asks no relationship slot of its own. Its
        // relationshipInputs is derived from fields and never asked, as RecordList's
        // relationshipFilters is.
        expect(
          view.slots.filter(
            (row: { id: string }) =>
              row.id.startsWith(`${slotName}[0]/`) && row.id.includes("relationship"),
          ),
        ).toEqual([
          expect.objectContaining({
            id: `${slotName}[0]/relationshipInputs`,
            from: "relationship-filters",
            required: false,
          }),
        ]);
      }
      const wrong = await read(slotName, template, "notes", {
        fields: literal([body, project, { ...task, collection: "projects" }]),
      });
      expect(wrong.diagnostics).toEqual([
        expect.objectContaining({
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: expect.objectContaining({
            params: expect.objectContaining({ actual: "projects", expected: "tasks" }),
          }),
        }),
      ]);
    }
    const fixed = await read("toolbarActions", "CreateRecordAction", "notes", {
      fields: literal([body, { name: "projectId", label: "Project", fixed: "p-1" }]),
    });
    expect(fixed.diagnostics).toEqual([]);
    // A required link the supplied list leaves out is refused at the list.
    const missing = await read("toolbarActions", "CreateRecordAction", "notes", {
      fields: literal([body, task]),
    });
    expect(missing.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" }),
    ]);
  }, 60_000);
});

describe("template tools through a real MCP client", () => {
  /** A scripted model: each call's arguments come from the previous result, as a model would read them. */
  it("drives template_search, template_read and application_write instance.create to a saved revision in a program conversation", async () => {
    const h = await harness();
    // An omitted target is the conversation's program, at its retained basis.
    const surface = createSourceTargetToolSurfaceV1({
      host: h.host,
      protocols: ["source-edit"],
      scope: { defaultTarget: target, projectTarget: true, admit: async () => undefined },
    });
    const server = createMcpServerForSurface(surface);
    const client = new Client({ name: "scripted-template-model", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    let id = 0;
    const call = async (name: string, args: Record<string, unknown>) => {
      const meta = {
        "io.karst/invocation": {
          revision: 1,
          id: `ati1_b3:${(0xf000 + ++id).toString(16).padStart(32, "0")}`,
        },
        "io.karst/attachment": { revision: 1, client: "pi", key: "scripted" },
      };
      const result = await client.callTool({ name, arguments: args, _meta: meta });
      expect(result.isError).toBeFalsy();
      return result.structuredContent as Record<string, any>;
    };
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      expect(tools).toEqual(
        expect.arrayContaining(["template_search", "template_read", "application_write"]),
      );

      const listed = await call("template_search", {});
      const recordList = listed.templates.find(
        (row: { template: { library?: string } }) => row.template?.library === "RecordList",
      ).template;
      // Collection first.
      let read = await call("template_read", { template: recordList });
      const collection = read.slots.find((row: { id: string }) => row.id === "collection")
        .candidates[0].value as string;
      // Then fields of that collection, and the row action's field and value.
      read = await call("template_read", {
        template: recordList,
        fills: {
          collection: literal(collection),
          rowActions: {
            kind: "child-list",
            items: [{ template: library("SetFieldAction"), fills: { field: field("status") } }],
          },
        },
      });
      const fields = read.slots
        .find((row: { id: string }) => row.id === "titleField")
        .candidates.map((row: { value: string }) => row.value);
      expect(fields).toContain("title");
      const archived = read.slots
        .find((row: { id: string }) => row.id === "rowActions[0]/value")
        .candidates.find((row: { value: string }) => row.value === "archived").value;
      const fills = {
        collection: literal(collection),
        titleField: field("title"),
        detailField: field("status"),
        sortDescending: literal(false),
        presentation: literal("table"),
        rowActions: {
          kind: "child-list",
          items: [
            {
              template: library("SetFieldAction"),
              fills: { field: field("status"), value: literal(archived), rowId: scope("rowId") },
            },
          ],
        },
        toolbarActions: {
          kind: "child-list",
          items: [{ template: library("CreateRecordAction"), fills: {} }],
        },
      };
      const filled = await call("application_write", {
        operations: [
          {
            kind: "instance.create",
            template: recordList,
            fills,
            placement: {
              kind: "jsx",
              parent: { kind: "component", path: MAIN, name: "Main" },
              placement: { kind: "last" },
            },
          },
        ],
      });
      expect(filled).toMatchObject({
        status: "saved",
        target,
        entries: [{ index: 0, outcome: "changed", name: "ProjectsRecordList" }],
      });
      const head = await h.head();
      expect(filled.savedBasis).toEqual({
        kind: "program",
        intent: "update",
        head: head.revisionId,
      });
      const main = head.material.modules.find((module) => module.path === MAIN)!.source;
      expect(main).toContain(`<${filled.entries[0].name} />`);
      const own = head.material.modules.find(
        (module) => module.path === `karst-programs/${PROGRAM}/projects-record-list.tsx`,
      )!.source;
      expect(own).toContain('update({ collection: "projects"');
      expect(own).toContain('create({ collection: "projects"');
      expect(own).toContain('label="Set status to &quot;archived&quot;"');
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  }, 90_000);
});

describe("a program chat without the project target", () => {
  const binding = {
    boundProgram: PROGRAM,
    policy: conversationPolicyV1("program", { projectTarget: false }),
  };
  /** The conversation's grant, scope and link parsing over a program with no saved head; nothing names its target. */
  async function chat() {
    const h = await harness({ create: false });
    const scope = conversationTargetScope(binding, async () => undefined)!;
    const surface = createSourceTargetToolSurfaceV1({
      host: h.host,
      protocols: ["source-edit"],
      scope,
    });
    const excluded = binding.policy.excludedTools;
    let invocation = 0;
    const send = async (name: string, args: Record<string, unknown>) => {
      expect(excluded.has(name), name).toBe(false);
      invocation += 1;
      return (await surface.call(name, args as never, {
        ...context("program-chat"),
        invocationId: `ati1_b3:${(0xa000 + invocation).toString(16).padStart(32, "0")}`,
      })) as { content: unknown; structuredContent: Record<string, any> };
    };
    return { h, send };
  }

  it("writes its first module through source_edit, fills a form through application_write, and its link opens", async () => {
    const { h, send } = await chat();
    expect(binding.policy.excludedTools.has("application_read")).toBe(true);
    const FORM = `karst-programs/${PROGRAM}/Answer.tsx`;
    const form = {
      kind: "instance.create",
      template: library("Form"),
      fills: {
        result: literal("{ amount: number }"),
        labels: literal([{ path: "amount", label: "Amount" }]),
      },
      placement: { kind: "new-module", path: FORM },
    };
    // A program with no saved head has nothing to fill: its first module is source.
    const early = (await send("application_write", { operations: [form] })).structuredContent;
    expect(early, JSON.stringify(early)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    const first = (
      await send("source_edit", {
        files: [{ kind: "write", path: MAIN, source: MAIN_SOURCE }],
      })
    ).structuredContent;
    expect(first, JSON.stringify(first)).toMatchObject({ status: "saved", target });

    const filled = await send("application_write", { operations: [form] });
    const value = filled.structuredContent;
    expect(value, JSON.stringify(value)).toMatchObject({
      status: "saved",
      target,
      entries: [{ index: 0, outcome: "changed", instance: { id: expect.any(String) } }],
    });
    validResult("application_write", value);
    const head = await h.head();
    expect(value.savedBasis).toEqual({ kind: "program", intent: "update", head: head.revisionId });
    expect(head.material.modules.map((module) => module.path)).toEqual(
      expect.arrayContaining([MAIN, FORM]),
    );
    // The tool card's link reads this very result: Pi's bridge keeps the MCP result under details.
    expect(
      programSaveOf({
        toolCallId: "fill",
        toolName: "application_write",
        status: "completed",
        argsText: "{}",
        result: { details: { mcpTool: "application_write", result: filled } } as never,
      }),
    ).toEqual({ programId: PROGRAM, revisionId: head.revisionId });

    // Without the project target, a refusal has nothing else to point at.
    const area = (
      await send("application_write", { operations: [{ kind: "area.create", slug: "billing" }] })
    ).structuredContent;
    expect(area, JSON.stringify(area)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "unsupported-operation", index: 0 } },
        },
      ],
    });
    expect(area.diagnostics[0].message).not.toContain('kind: "project"');
    const missing = (
      await send("application_write", {
        operations: [{ kind: "instance.update", id: "i:knotfound", changes: { fills: {} } }],
      })
    ).structuredContent;
    expect(missing).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
    });
    expect(missing.diagnostics[0].message).not.toContain('kind: "project"');
    // The project itself is not this conversation's to name.
    const project = (
      await send("application_write", {
        target: { kind: "project" },
        operations: [{ kind: "area.create", slug: "billing" }],
      })
    ).structuredContent;
    expect(project).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
          repair: { params: { reason: "target-not-granted" } },
        },
      ],
    });
  }, 90_000);
});

it("discovers aggregate as host-defaulted", async () => {
  const h = await harness();
  const read = await h.call("template_read", { template: { library: "CollectionChart" } });
  expect(read.slots).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "aggregate", kind: "literal", required: false }),
    ]),
  );
  await h.service.close();
}, 120_000);
