import { attachmentSupportFromTablesV1 } from "../../client-compiler/src/compile/attachment-support";
import { describe, expect, test, vi } from "vitest";
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import {
  AUTHORING_RESULT_LIMITS_V2,
  authoringResultMcpWrapperBytes,
  compareUtf8,
  jsonDomainMcpResultV1,
} from "@karst/authoring-surface/authoring-results-v2";
import {
  APPLICATION_NODE_KINDS_V1,
  encodeApplicationCursorV1,
  formatApplicationNodeIdV1,
  parseApplicationNodeIdV1,
  ownApplicationReadRequestV1,
  type ApplicationAreaPageV1,
  type ApplicationEdgeV1,
  type ApplicationElementSiteV1,
  type ApplicationNodeDetailV1,
  type ApplicationValueSiteV1,
  type ApplicationNodePageV1,
  type ApplicationOverviewV1,
  type ApplicationReadResultV1,
  type ApplicationReferencesV1,
  type ApplicationRowV1,
  type ApplicationAttachmentsV1,
} from "@karst/authoring-surface/application-projection-contract";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { nfSiteLineV1 } from "../../nf-transform/src/nf-operations/project-references";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import {
  applicationReadToolResultV1,
  createSourceTargetToolSurfaceV1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
} from "@karst/authoring-surface/source-target-tools";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";
import {
  deriveApplicationProjectionV1,
  type ApplicationProjectionDerivationInputV1,
  type ApplicationProjectionV1,
} from "../src/application-projection.js";
import {
  createApplicationProjectionReadV1,
  type ApplicationProjectionReadResultV1,
} from "../src/application-projection-read.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { createAttachmentAuthoringV1 } from "../src/attachment-authoring.js";
import { acceptedWithHooks } from "./attachment-accepted-fixture";
import type { SlotId } from "@karst/atlas";
import type { AttachmentSupportTableV1 } from "@karst/client-compiler";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const target = { kind: "project" } as const;
const head = {
  sessionId: "projection-read",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"c".repeat(32)}`,
} as const;

// 300 declarations with long names, so the overview cannot hold them all: 20 modules of 5 components and 10
// constants, a hub component that renders every component and reads every constant, and type declarations
// in five of the modules, whose ids sort among the constants' (`#T0` before `#k0_…`). Every component and its
// `renders` edge fit the overview; the constants' longer names and `uses` edges do not, and the hub's edges
// need more than one detail page.
const component = (module: number, index: number) => `C${module}_${index}_${"x".repeat(60)}`;
const constant = (module: number, index: number) => `k${module}_${index}_${"x".repeat(250)}`;
const MODULES = Array.from({ length: 20 }, (_, module) => module);
const TYPED = [0, 5, 10, 15, 19];
const files = [
  ...MODULES.map((module) => ({
    path: `src/m${String(module).padStart(2, "0")}.tsx`,
    source:
      Array.from(
        { length: 5 },
        (_, index) => `export function ${component(module, index)}() { return <p>${index}</p>; }\n`,
      ).join("") +
      Array.from(
        { length: 10 },
        (_, index) => `export const ${constant(module, index)} = ${index};\n`,
      ).join("") +
      (TYPED.includes(module) ? `export type T${module} = { value: number };\n` : ""),
  })),
  {
    path: "src/hub.tsx",
    source:
      MODULES.map(
        (module) =>
          `import { ${[
            ...Array.from({ length: 5 }, (_, index) => component(module, index)),
            ...Array.from({ length: 10 }, (_, index) => constant(module, index)),
          ].join(", ")} } from "./m${String(module).padStart(2, "0")}";\n`,
      ).join("") +
      `export function Hub() { return <div>{[${MODULES.flatMap((module) => Array.from({ length: 10 }, (_, index) => constant(module, index))).join(", ")}]}` +
      MODULES.flatMap((module) =>
        Array.from({ length: 5 }, (_, index) => `<${component(module, index)} />`),
      ).join("") +
      "</div>; }\n",
  },
];
const FILES = files;
const HUB = "decl:hub#Hub";
const MEMBER = "decl:m00#member";
const ROOT = `decl:m00#${component(0, 0)}` as const;
/** Hand-made instance provenance of ROOT, which only a `fills` read serves. */
const GENERATED_BY = {
  instance: "i:k3",
  item: "library:RecordList",
  version: `v:${"2".repeat(32)}`,
  fills: { collection: { kind: "literal", value: "todo" } },
  status: { integrity: "clean", item: "resolved", upgrade: "none" },
  members: [{ key: "c:x1", use: 0, path: "src/m00.tsx", name: "member" }],
} as const;

const normOf = (sources: readonly { readonly path: string; readonly source: string }[]) =>
  normalizeProjectSourcesForDerive(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
const norm = normOf(files);

/** A real coordinator over an adapter that serves the fixture (or `files`) at a head the test advances. */
async function harness(sources: typeof files = files) {
  const files = sources;
  const project = await (sources === FILES ? norm : normOf(sources));
  let seq = 0;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: { ...head, seq },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const roster = authoredSiteRoster({
    revision: 1,
    head,
    rows: deriveAuthenticatedAuthoredSiteRows(project),
  });
  const comments = project.files.flatMap((file) =>
    file.sourceComments === undefined ? [] : [file.sourceComments],
  );
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => ({
      entryModule: target.kind === "project" ? "src/app.tsx" : null,
      target,
      basis: basis(),
      files,
      context: files,
      roster,
      comments,
      norm: project,
    }),
    allowsWrite: (path) => path.startsWith("src/"),
    prepare: async () => ({ kind: "prepared", plan: {} }),
    save: async () => {
      throw new Error("unused");
    },
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
  };
  const memory = createMemorySourceTargetAuthoringBackingV1();
  const backing = {
    read: () => memory.read(),
    replace: vi.fn((value: Parameters<typeof memory.replace>[0]) => memory.replace(value)),
    hold: (value: Parameters<typeof memory.hold>[0]) => memory.hold(value),
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
  // A hand-made member of the first component's instance: its detail is its root's.
  const derive = vi.fn((input: ApplicationProjectionDerivationInputV1) => {
    const projection = deriveApplicationProjectionV1(input);
    const root = projection.details[ROOT];
    return {
      ...projection,
      members: { ...projection.members, [MEMBER]: { root: ROOT, member: "member" } },
      details:
        root === undefined
          ? projection.details
          : { ...projection.details, [ROOT]: { ...root, generatedBy: GENERATED_BY } },
    } as typeof projection;
  });
  const reader = createApplicationProjectionReadV1({ derive });
  const read = async (
    request: object,
    from: "accepted" | "conversation" = "conversation",
    attachmentAnchors?: Parameters<typeof reader.read>[0]["attachmentAnchors"],
  ) =>
    reader.read({
      target,
      coordinator,
      from: from === "accepted" ? "accepted" : { attachmentKey: "conversation" },
      request: ownApplicationReadRequestV1(request),
      ...(attachmentAnchors === undefined ? {} : { attachmentAnchors }),
    });
  const draftSeqs = async () =>
    Object.values((await memory.read())?.drafts ?? {}).map((draft) =>
      draft.basis.kind === "project" ? draft.basis.snapshot.head.seq : null,
    );
  const graph = (from: "accepted" | "conversation" = "conversation") =>
    reader.graph({
      target,
      coordinator,
      from: from === "accepted" ? "accepted" : { attachmentKey: "conversation" },
    });
  return {
    read,
    graph,
    derive,
    backing,
    draftSeqs,
    basis,
    adapter,
    coordinator,
    advance: () => {
      seq += 1;
    },
  };
}

function served(read: ApplicationProjectionReadResultV1) {
  if (read.kind !== "read")
    throw new Error(`expected a read, got ${JSON.stringify(read.diagnostics)}`);
  return read;
}
/** The tool's result value, as it is measured against the result bound. */
const toolValue = (read: Extract<ApplicationProjectionReadResultV1, { kind: "read" }>) =>
  applicationReadToolResultV1(
    {
      target,
      basis: read.basis,
      draftBasis: read.basis,
      draft: read.draft ?? { generation: 0, dirty: false, invalidated: false },
    },
    read.result,
  );
function fitting<T extends ApplicationReadResultV1>(read: ApplicationProjectionReadResultV1): T {
  const value = served(read);
  expect(() => jsonDomainMcpResultV1(toolValue(value))).not.toThrow();
  return value.result as T;
}
const rowBytes = (row: ApplicationRowV1) => authoringResultMcpWrapperBytes(row);

describe("application_read overview, pages and detail", () => {
  test("served elements carry their 1-based start line, and not the occurrence it is found from", async () => {
    const h = await harness([
      {
        path: "src/app.tsx",
        source:
          "export function App(props: { open: boolean }) {\n  return (\n    <section>\n      <h2>Title</h2>\n" +
          "      {props.open && (\n        <p>\n          text\n        </p>\n      )}\n    </section>\n  );\n}\n",
      },
    ]);
    const detail = fitting<ApplicationNodeDetailV1>(
      await h.read({ node: "decl:app#App", elements: true }),
    );
    expect(detail.elements!.map((site) => site.line)).toEqual([3, 4, 6]);
    expect(Object.keys(detail.elements![0]!).sort()).toEqual(["address", "direct", "head", "line"]);
  });

  test("an element whose container is another module gets that module's line", async () => {
    const h = await harness([
      { path: "src/a.tsx", source: "export function A() {\n  return <div />;\n}\n" },
      {
        path: "src/b.tsx",
        source: "// b\n\n\n\nexport function B() {\n  return (\n    <span />\n  );\n}\n",
      },
    ]);
    // A node's elements may come from more than one module (an instance's members): A's holds B's too.
    h.derive.mockImplementation((input: ApplicationProjectionDerivationInputV1) => {
      const projection = deriveApplicationProjectionV1(input);
      const a = projection.details["decl:a#A"]!;
      const b = projection.details["decl:b#B"]!;
      return {
        ...projection,
        details: {
          ...projection.details,
          "decl:a#A": { ...a, elements: [...a.elements!, ...b.elements!] },
        },
      } as typeof projection;
    });
    const detail = fitting<ApplicationNodeDetailV1>(
      await h.read({ node: "decl:a#A", elements: true }),
    );
    expect(
      detail.elements!.map((site) => [site.address.ref.container, site.line] as const),
    ).toMatchObject([
      [{ kind: "declaration", declaration: { modulePath: "src/a.tsx" } }, 2],
      [{ kind: "declaration", declaration: { modulePath: "src/b.tsx" } }, 7],
    ]);
  });

  test("the overview fills kinds in priority until the bound, and each cut kind reports its omitted count and continuation", async () => {
    const h = await harness();
    const read = served(await h.read({}));
    const overview = fitting<ApplicationOverviewV1>(read);
    const components = overview.nodes.filter((row) => row.kind === "component");
    const code = overview.nodes.filter((row) => row.kind === "code");
    // Components come before code: all 101 fit. Code is cut, and no type declaration is in the overview.
    expect(components).toHaveLength(101);
    expect(code.length).toBeGreaterThan(0);
    expect(code.length).toBeLessThan(200);
    expect(code.some((row) => /^T\d+$/u.test(row.name))).toBe(false);
    expect(overview.truncated).toEqual([
      {
        kind: "code",
        omitted: 200 - code.length,
        continuation: { kind: "code", cursor: expect.any(String) },
      },
    ]);
    // One node list in kind order, then id order.
    const order = (row: ApplicationRowV1) => APPLICATION_NODE_KINDS_V1.indexOf(row.kind);
    expect(overview.nodes).toEqual(
      [...overview.nodes].sort(
        (left, right) => order(left) - order(right) || compareUtf8(left.id, right.id),
      ),
    );
    // Every edge between shown nodes is shown; the hub's uses of the cut constants are counted, not shown.
    const shown = new Set(overview.nodes.map((row) => row.id));
    expect(overview.edges.every((edge) => shown.has(edge.from) && shown.has(edge.to))).toBe(true);
    expect(
      overview.edges.filter((edge) => edge.kind === "renders" && edge.from === HUB),
    ).toHaveLength(100);
    expect(overview.edges.filter((edge) => edge.kind === "uses" && edge.from === HUB)).toHaveLength(
      code.length,
    );
    expect(overview.omittedEdges).toBe(200 - code.length);
    // No count cap: the overview is cut only where one more node and its edge would not fit.
    const bytes = authoringResultMcpWrapperBytes(toolValue(read));
    expect(bytes).toBeLessThanOrEqual(AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes);
    const step =
      Math.max(...code.map(rowBytes)) +
      Math.max(...overview.edges.map((edge) => authoringResultMcpWrapperBytes(edge)));
    expect(bytes).toBeGreaterThan(AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes - 2 * step);
  });

  test("a continuation pages the rest of the kind, type declarations included, with nothing lost or repeated", async () => {
    const h = await harness();
    const overview = fitting<ApplicationOverviewV1>(await h.read({}));
    const rows: ApplicationRowV1[] = overview.nodes.filter((row) => row.kind === "code");
    let continuation: object | undefined = overview.truncated[0]?.continuation;
    let pages = 0;
    while (continuation !== undefined) {
      const page: ApplicationNodePageV1 = fitting<ApplicationNodePageV1>(
        await h.read(continuation),
      );
      expect(page.kind).toBe("code");
      rows.push(...page.rows);
      continuation = page.continuation;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(0);
    const all = fitting<ApplicationNodePageV1>(await h.read({ kind: "code" }));
    const listed: ApplicationRowV1[] = [...all.rows];
    for (let next = all.continuation; next !== undefined;) {
      const page: ApplicationNodePageV1 = fitting<ApplicationNodePageV1>(await h.read(next));
      listed.push(...page.rows);
      next = page.continuation;
    }
    expect(listed).toHaveLength(205);
    expect(all.continuation).toBeDefined();
    // In plain id order a type declaration would come first; pages put them after the other code nodes.
    expect([...listed].sort((left, right) => compareUtf8(left.id, right.id))[0]!.name).toBe("T0");
    expect(listed.slice(-5).map((row) => row.name)).toEqual(["T0", "T5", "T10", "T15", "T19"]);
    expect(rows).toEqual(listed);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  test("detail serves edges in both directions and pages a long edge list, then the node's requested elements", async () => {
    const h = await harness();
    const edges: ApplicationEdgeV1[] = [];
    const elements: ApplicationElementSiteV1[] = [];
    let request: object | undefined = { node: HUB, elements: true, values: true };
    let pages = 0;
    while (request !== undefined) {
      const detail: ApplicationNodeDetailV1 = fitting<ApplicationNodeDetailV1>(
        await h.read(request),
      );
      expect(detail.node).toMatchObject({ id: HUB, kind: "component", name: "Hub" });
      expect(detail.sites).toHaveLength(1);
      expect(detail.values).toEqual([]);
      // Elements follow the edges: a page holding an element holds no edge after it.
      if (detail.elements!.length > 0 && edges.length < 300)
        expect(detail.edges.length + edges.length).toBe(300);
      expect(detail.counts).toEqual({ elements: 101, values: 0, locals: 0 });
      edges.push(...detail.edges);
      elements.push(...detail.elements!);
      request = detail.continuation;
      if (request !== undefined)
        expect(request).toEqual({
          node: HUB,
          elements: true,
          values: true,
          cursor: expect.any(String),
        });
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    expect(edges.filter((edge) => edge.kind === "renders" && edge.from === HUB)).toHaveLength(100);
    expect(edges.filter((edge) => edge.kind === "uses" && edge.from === HUB)).toHaveLength(200);
    expect(new Set(edges.map((edge) => `${edge.kind} ${edge.from} ${edge.to}`)).size).toBe(
      edges.length,
    );
    // The <div> and the 100 component elements it holds, in source order.
    expect(elements).toHaveLength(101);
    expect(elements[0]!).toMatchObject({ head: { kind: "intrinsic", tag: "div" } });
    expect(elements[0]!.parent).toBeUndefined();
    expect(elements.slice(1).map((element) => element.parent)).toEqual(
      Array.from({ length: 100 }, () => elements[0]!.address),
    );
    expect(
      elements
        .slice(1)
        .map((element) => element.head.kind === "component" && element.head.binding.localName),
    ).toEqual(
      MODULES.flatMap((module) =>
        Array.from({ length: 5 }, (_, index) => component(module, index)),
      ),
    );
    // The rendered component's detail holds the same edge, from its other end.
    const rendered = fitting<ApplicationNodeDetailV1>(await h.read({ node: ROOT }));
    expect(rendered.edges).toEqual([{ kind: "renders", from: HUB, to: ROOT }]);
    expect(rendered.signature).toMatchObject({ exported: true });
  });

  test("a plain node read counts the lists and leaves them and the fills out; each field adds its own", async () => {
    const h = await harness();
    const plain = fitting<ApplicationNodeDetailV1>(await h.read({ node: ROOT }));
    expect(plain.counts).toEqual({ elements: 1, values: 0, locals: 0 });
    for (const field of ["elements", "values", "locals", "generatedBy", "continuation"])
      expect(plain).not.toHaveProperty(field);
    const elements = fitting<ApplicationNodeDetailV1>(await h.read({ node: ROOT, elements: true }));
    expect(elements).toEqual({ ...plain, elements: [expect.objectContaining({ direct: false })] });
    const lists = fitting<ApplicationNodeDetailV1>(
      await h.read({ node: ROOT, values: true, locals: true }),
    );
    expect(lists).toEqual({ ...plain, values: [], locals: [] });
    const fills = fitting<ApplicationNodeDetailV1>(await h.read({ node: MEMBER, fills: true }));
    expect(fills).toEqual({ ...plain, member: "member", generatedBy: GENERATED_BY });
  });

  test("a member's id reads its root's detail with the member named; an unknown node refuses KST_SOURCE_TARGET_NOT_FOUND", async () => {
    const h = await harness();
    const member = fitting<ApplicationNodeDetailV1>(await h.read({ node: MEMBER }));
    expect(member).toMatchObject({ node: { id: ROOT }, member: "member" });
    expect(await h.read({ node: "decl:nope#Nope" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          message: expect.stringContaining("no module has the stem nope"),
          repair: {
            id: "reread-source-basis",
            params: {
              component: "application_read",
              reason: "missing-target",
              target: "decl:nope#Nope",
            },
          },
        },
      ],
    });
    expect(await h.read({ node: "decl:m00#Nope" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          message: expect.stringContaining("src/m00.tsx declares no node Nope"),
        },
      ],
    });
  });

  test("stems name a module outside src/, src/src/x.ts, src/foo.ts.tsx, and modules named like Object.prototype members", async () => {
    const h = await harness([
      { path: "lib/badge.tsx", source: "export function Badge() { return <b>badge</b>; }\n" },
      { path: "src/src/x.ts", source: "export const x = 1;\n" },
      { path: "src/foo.ts.tsx", source: "export const foo = 2;\n" },
      { path: "src/constructor.ts", source: "export const made = 3;\n" },
      { path: "src/toString.ts", source: "export const text = 4;\n" },
    ]);
    const paths: Readonly<Record<string, string>> = {
      "decl:/lib/badge#Badge": "lib/badge.tsx",
      "decl:src/x#x": "src/src/x.ts",
      "decl:foo.ts#foo": "src/foo.ts.tsx",
      "decl:constructor#made": "src/constructor.ts",
      "decl:toString#text": "src/toString.ts",
    };
    expect(
      fitting<ApplicationOverviewV1>(await h.read({}))
        .nodes.map((row) => row.id)
        .sort(),
    ).toEqual(Object.keys(paths).sort());
    for (const [id, path] of Object.entries(paths)) {
      expect(formatApplicationNodeIdV1(parseApplicationNodeIdV1(id)!)).toBe(id);
      const detail = fitting<ApplicationNodeDetailV1>(await h.read({ node: id }));
      expect(detail.node.id).toBe(id);
      expect(JSON.stringify(detail.sites)).toContain(`"${path}"`);
    }
    expect(await h.read({ node: "decl:constructor#Nope" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          message: expect.stringContaining("src/constructor.ts declares no node Nope"),
        },
      ],
    });
    expect(await h.read({ node: "decl:hasOwnProperty#x" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          message: expect.stringContaining("no module has the stem hasOwnProperty"),
        },
      ],
    });
  });

  test("a declaration id names its module by stem, and the detail's sites keep the exact module path", async () => {
    const h = await harness();
    const hub = fitting<ApplicationNodeDetailV1>(await h.read({ node: "decl:hub#Hub" }));
    expect(hub.node).toEqual({ id: "decl:hub#Hub", kind: "component", name: "Hub" });
    expect(JSON.stringify(hub.sites)).toContain("src/hub.tsx");
  });

  test("a cursor of this basis past its list's end refuses KST_SOURCE_REQUEST_INVALID naming the cursor", async () => {
    const h = await harness();
    const refused = {
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_read", reason: "request-shape", field: "cursor" },
          },
        },
      ],
    };
    expect(
      await h.read({
        kind: "code",
        cursor: encodeApplicationCursorV1(h.basis(), { kind: "code" }, 9_999),
      }),
    ).toMatchObject(refused);
    // Its one edge and its one requested element.
    const scope = { node: ROOT, elements: true } as const;
    expect(
      await h.read({ ...scope, cursor: encodeApplicationCursorV1(h.basis(), scope, 3) }),
    ).toMatchObject(refused);
  });
});

describe("application_read element and value sites", () => {
  // One component with more elements and values than one result holds.
  const many = (name: number) => `v${name}_${"x".repeat(80)}`;
  const MANY = [
    {
      path: "src/many.tsx",
      source:
        "export function Many() {\n" +
        Array.from(
          { length: 300 },
          (_, index) => `  const ${many(index)} = "${"y".repeat(40)}${index}";\n`,
        ).join("") +
        `  return <ul>${Array.from({ length: 300 }, (_, index) => `<li id="i${index}">{${many(index)}}</li>`).join("")}</ul>;\n}\n`,
    },
  ];

  test("drill-down pages elements, then values, with nothing lost or repeated, and a page fits the bound", async () => {
    const h = await harness(MANY);
    const elements: ApplicationElementSiteV1[] = [];
    const values: ApplicationValueSiteV1[] = [];
    let request: object | undefined = { node: "decl:many#Many", elements: true, values: true };
    let pages = 0;
    while (request !== undefined) {
      const detail: ApplicationNodeDetailV1 = fitting<ApplicationNodeDetailV1>(
        await h.read(request),
      );
      expect(detail.edges).toEqual([]);
      if (detail.values!.length > 0) expect(elements.length + detail.elements!.length).toBe(301);
      elements.push(...detail.elements!);
      values.push(...detail.values!);
      request = detail.continuation;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(2);
    expect(elements.map((element) => element.head)).toEqual([
      { kind: "intrinsic", tag: "ul" },
      ...Array.from({ length: 300 }, () => ({ kind: "intrinsic", tag: "li" })),
    ]);
    expect(new Set(elements.map((element) => JSON.stringify(element.address))).size).toBe(301);
    expect(values.map((value) => value.names)).toEqual(
      Array.from({ length: 300 }, (_, index) => [many(index)]),
    );
    expect(values.map((value) => value.value)).toEqual(
      Array.from({ length: 300 }, (_, index) => `${"y".repeat(40)}${index}`),
    );
    expect(values.every((value) => value.form === "const")).toBe(true);
  });

  test("a drill-down cursor holds at its basis only", async () => {
    const h = await harness(MANY);
    const first = fitting<ApplicationNodeDetailV1>(
      await h.read({ node: "decl:many#Many", elements: true }),
    );
    expect(first.continuation).toBeDefined();
    h.advance();
    expect(await h.read(first.continuation!)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_STALE",
          repair: { id: "reread-source-basis", params: { reason: "projection-cursor-stale" } },
        },
      ],
    });
  });
});

describe("application_read cache, cursors and peek", () => {
  test("an equal basis reuses the projection without building inputs; a new basis derives again and refuses an older cursor", async () => {
    const h = await harness();
    const first = fitting<ApplicationOverviewV1>(await h.read({}));
    await h.read({ node: HUB });
    // The cache is keyed by target and basis, not by conversation: an accepted peek at the same basis reuses it too.
    await h.read({ kind: "screen" }, "accepted");
    expect(h.derive).toHaveBeenCalledTimes(1);
    h.advance();
    // The stale cursor refuses once the new basis is observed, before its inputs are built or derived.
    expect(await h.read(first.truncated[0]!.continuation)).toEqual({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_STALE",
          fault: "user",
          message: expect.any(String),
          repair: { id: "reread-source-basis", params: { reason: "projection-cursor-stale" } },
        },
      ],
    });
    expect(h.derive).toHaveBeenCalledTimes(1);
    // The new basis's own cursors read.
    const current = fitting<ApplicationOverviewV1>(await h.read({}));
    expect(h.derive).toHaveBeenCalledTimes(2);
    expect(served(await h.read(current.truncated[0]!.continuation)).result).toMatchObject({
      outcome: "listed",
      kind: "code",
    });
    expect(h.derive).toHaveBeenCalledTimes(2);
  });

  test("the graph shares the read's entry: one derivation per basis, the derivation's rows and edges, and modules by stem", async () => {
    const h = await harness();
    fitting<ApplicationOverviewV1>(await h.read({}));
    const read = await h.graph();
    if (read.kind !== "read") throw new Error(JSON.stringify(read.diagnostics));
    expect(h.derive).toHaveBeenCalledTimes(1);
    const projection = h.derive.mock.results[0]!.value as ReturnType<
      typeof deriveApplicationProjectionV1
    >;
    expect(read).toMatchObject({
      basis: h.basis(),
      draft: { dirty: false },
      graph: { basis: h.basis() },
    });
    expect(read.graph.rows).toEqual(projection.rows);
    expect(read.graph.edges).toEqual(projection.edges);
    expect(read.graph.modules).toEqual(Object.fromEntries(projection.modules));
    expect(read.graph.modules).toMatchObject({ hub: "src/hub.tsx", m00: "src/m00.tsx" });
    h.advance();
    expect((await h.graph()).kind).toBe("read");
    fitting<ApplicationOverviewV1>(await h.read({}));
    expect(h.derive).toHaveBeenCalledTimes(2);
  });

  test("a peek reads the current accepted head and moves no conversation's observed basis", async () => {
    const h = await harness();
    expect(served(await h.read({ kind: "screen" })).basis).toEqual(h.basis());
    h.advance();
    const writes = h.backing.replace.mock.calls.length;
    const peek = served(await h.read({}, "accepted"));
    expect(peek.basis).toEqual(h.basis());
    expect(peek.draft).toBeUndefined();
    expect(h.backing.replace.mock.calls.length).toBe(writes);
    expect(await h.draftSeqs()).toEqual([0]);
  });
});

describe("application_read on the source-target host", () => {
  const context = (key: string) => ({
    revision: 1 as const,
    transport: "mcp" as const,
    invocationId: `ati1_b3:${"9".repeat(32)}` as const,
    attachment: { revision: 1 as const, client: "pi" as const, key },
  });
  const unwrap = (value: unknown) =>
    (value as { structuredContent: Record<string, any> }).structuredContent;

  test("conversations share one projection per basis; a dirty draft refuses KST_WORKING_DRAFT_PENDING while a peek still reads", async () => {
    const h = await harness();
    const host = createSourceTargetToolHostV1({
      owner: () => ({ adapter: h.adapter, coordinator: h.coordinator }),
    });
    const tools = createSourceTargetToolSurfaceV1({ host });
    const schema = new AjvJsonSchemaValidator().getValidator(
      SOURCE_TARGET_RESULT_SCHEMAS_V1.application_read as never,
    );
    const call = async (args: object, key: string) => {
      const result = unwrap(
        await tools.call("application_read", args as Record<string, unknown>, context(key)),
      );
      expect(schema(result), JSON.stringify(result).slice(0, 300)).toMatchObject({ valid: true });
      return result;
    };
    const first = await call({}, "first");
    expect(first).toMatchObject({
      revision: 1,
      target,
      basis: h.basis(),
      draftBasis: h.basis(),
      outcome: "overview",
    });
    const detail = await call({ node: HUB }, "second");
    expect(detail).toMatchObject({
      outcome: "read",
      node: { id: HUB },
      continuation: { node: HUB },
    });
    expect(await call(detail.continuation, "second")).toMatchObject({
      outcome: "read",
      node: { id: HUB },
    });
    // Sites are served as address handles.
    const valueNode = { node: `decl:m00#${constant(0, 3)}`, elements: true, values: true };
    expect(await call(valueNode, "second")).toMatchObject({
      outcome: "read",
      elements: [],
      values: [
        {
          address: expect.stringMatching(/^b3:[0-9a-f]{32}:src\/m00\.tsx:/u),
          names: [constant(0, 3)],
          form: "const",
          value: 3,
        },
      ],
    });
    expect(await call(first.truncated[0].continuation, "second")).toMatchObject({
      outcome: "listed",
      kind: "code",
    });
    expect(await call({ node: "decl:nope#Nope" }, "second")).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_NOT_FOUND" }],
    });
    expect(
      await h.coordinator.mutate({
        invocationId: `ati1_b3:${"8".repeat(32)}`,
        attachmentKey: "first",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: "src/m00.tsx", source: "export type T = 1;\n" }],
        },
        draftOnly: true,
      }),
    ).toMatchObject({ status: "drafted" });
    expect(await call({}, "first")).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: { id: "settle-working-draft", params: { tool: "application_read" } },
        },
      ],
    });
    expect(
      await host.applicationProjectionPeek!(target, { request: { view: "overview" } }),
    ).toMatchObject({ kind: "read", basis: h.basis(), result: { outcome: "overview" } });
    expect(await host.applicationGraph!(target, { attachmentKey: "first" })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_WORKING_DRAFT_PENDING" }],
    });
    expect(await host.applicationGraph!(target, { attachmentKey: "second" })).toMatchObject({
      kind: "read",
      basis: h.basis(),
      draftBasis: h.basis(),
      draft: { dirty: false },
      graph: { basis: h.basis() },
    });
  });

  test("a broken invariant on the read path is a system fault, not the agent's request", async () => {
    const h = await harness();
    // A project snapshot without its NF: the adapter's invariant, not a request shape.
    const adapter = {
      ...h.adapter,
      snapshot: async () => ({ ...(await h.adapter.snapshot()), norm: undefined as never }),
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    const tools = createSourceTargetToolSurfaceV1({
      host: createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) }),
    });
    expect(unwrap(await tools.call("application_read", {}, context("first")))).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "application-projection" } },
        },
      ],
    });
  });

  test("a program target refuses KST_SOURCE_REQUEST_INVALID through the tool and the host, without opening its coordinator", async () => {
    const owner = sourceTargetHostFixture();
    const tools = createSourceTargetToolSurfaceV1({ host: owner.sourceTargetHost });
    const refusal = {
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: {
        id: "fix-source-request",
        params: {
          component: "application_read",
          reason: "request-shape",
          field: "target",
          expected: "project",
        },
      },
    };
    expect(
      unwrap(await tools.call("application_read", { target: owner.target }, context("program"))),
    ).toMatchObject({ outcome: "refused", diagnostics: [refusal] });
    expect(
      await owner.sourceTargetHost.applicationProjection!(owner.target, {
        attachmentKey: "program",
        request: { view: "overview" },
      }),
    ).toMatchObject({ kind: "refused", diagnostics: [refusal] });
    expect(
      await owner.sourceTargetHost.applicationProjectionPeek!(owner.target, {
        request: { view: "overview" },
      }),
    ).toMatchObject({ kind: "refused", diagnostics: [refusal] });
    expect(
      await owner.sourceTargetHost.applicationGraph!(owner.target, { attachmentKey: "program" }),
    ).toMatchObject({ kind: "refused", diagnostics: [refusal] });
    expect(await owner.backing.read()).toBeNull();
  });
});

// A sales area holding a customers area (both recorded), a deals area, a `deal` typo next to it, a helper both
// areas render, and a tag that fails the slug grammar.
const AREA_FILES = [
  {
    path: "src/areas.ts",
    source:
      '/** @area-record {"slug": "sales", "name": "Sales"} */\n\n' +
      '/** @area-record {"slug": "customers", "parent": "sales", "description": "Customer pages"} */\n\nexport const areasVersion = 1;\n',
  },
  { path: "src/lib/badge.tsx", source: "export function Badge() { return <b>badge</b>; }\n" },
  {
    path: "src/customers/list.tsx",
    source:
      'import { Badge } from "../lib/badge";\n' +
      "/** @area customers */\nexport type CustomerId = string;\n" +
      "/** @area customers */\nexport function CustomerRow() { return <Badge />; }\n" +
      "/** @area customers */\nexport function CustomerList() { return <CustomerRow />; }\n",
  },
  {
    path: "src/sales/summary.tsx",
    source:
      'import { CustomerList } from "../customers/list";\n/** @area sales */\nexport function SalesSummary() { return <CustomerList />; }\n',
  },
  {
    path: "src/deals/board.tsx",
    source:
      'import { Badge } from "../lib/badge";\nimport { CustomerRow } from "../customers/list";\n' +
      "/** @area deals */\nexport function DealBoard() { return <div><CustomerRow /><Badge /></div>; }\n",
  },
  { path: "src/deals/label.ts", source: '/** @area deal */\nexport const dealLabel = "Deal";\n' },
  { path: "src/oops.ts", source: "/** @area Not A Slug */\nexport const oops = 1;\n" },
];
const LIST = "decl:customers/list#CustomerList";
const ROW = "decl:customers/list#CustomerRow";
const CUSTOMER_ID = "decl:customers/list#CustomerId";
const SUMMARY = "decl:sales/summary#SalesSummary";
const BOARD = "decl:deals/board#DealBoard";
const BADGE = "decl:lib/badge#Badge";
const renders = (from: string, to: string) => ({ kind: "renders", from, to });

/** Every page of an area or unassigned read, from its first request on, each checked to fit. */
async function areaPages(
  h: Awaited<ReturnType<typeof harness>>,
  request: object,
): Promise<ApplicationAreaPageV1[]> {
  const pages: ApplicationAreaPageV1[] = [];
  for (let next: object | undefined = request; next !== undefined;) {
    const page: ApplicationAreaPageV1 = fitting<ApplicationAreaPageV1>(await h.read(next));
    pages.push(page);
    next = page.continuation;
  }
  return pages;
}

describe("application_read areas", () => {
  test("an area page lists its members, internal and crossing edges once each, and the far ends as stubs", async () => {
    const h = await harness(AREA_FILES);
    const page = fitting<ApplicationAreaPageV1>(await h.read({ area: "customers" }));
    // Id order with type declarations last; area nodes are no area's members.
    expect(page).toEqual({
      outcome: "listed",
      area: "customers",
      rows: [
        expect.objectContaining({ id: LIST, area: "customers" }),
        expect.objectContaining({ id: ROW }),
        expect.objectContaining({ id: CUSTOMER_ID }),
      ],
      // Each member's edges in projection edge order: the one between members once, on its source's page.
      edges: [renders(LIST, ROW), renders(SUMMARY, LIST), renders(ROW, BADGE), renders(BOARD, ROW)],
      external: [
        { id: BOARD, kind: "component", area: "deals" },
        { id: BADGE, kind: "component" },
        { id: SUMMARY, kind: "component", area: "sales" },
      ],
      omittedEdges: 0,
    });
  });

  test("a parent area's page holds its descendants' members, so an edge between them is internal", async () => {
    const h = await harness(AREA_FILES);
    const page = fitting<ApplicationAreaPageV1>(await h.read({ area: "sales" }));
    expect(page.rows.map((row) => row.id)).toEqual([LIST, ROW, SUMMARY, CUSTOMER_ID]);
    expect(page.edges).toEqual([
      renders(LIST, ROW),
      renders(ROW, BADGE),
      renders(BOARD, ROW),
      renders(SUMMARY, LIST),
    ]);
    expect(page.external.map((stub) => stub.id)).toEqual([BOARD, BADGE]);
  });

  test("an unassigned page lists the nodes of no area with the edges into them", async () => {
    const h = await harness(AREA_FILES);
    const page = fitting<ApplicationAreaPageV1>(await h.read({ unassigned: true }));
    expect(page).toMatchObject({ outcome: "listed", unassigned: true, omittedEdges: 0 });
    expect(page.rows.map((row) => row.id)).toEqual([
      "decl:areas#areasVersion",
      BADGE,
      "decl:oops#oops",
    ]);
    expect(page.rows[1]).toMatchObject({ areaCandidates: ["customers", "deals"] });
    expect(page.edges).toEqual([renders(ROW, BADGE), renders(BOARD, BADGE)]);
    expect(page.external).toEqual([
      { id: ROW, kind: "component", area: "customers" },
      { id: BOARD, kind: "component", area: "deals" },
    ]);
  });

  test("an unknown area refuses KST_SOURCE_TARGET_NOT_FOUND missing-target, a slug named like an Object.prototype member included", async () => {
    const h = await harness(AREA_FILES);
    for (const area of ["nope", "constructor"]) {
      expect(await h.read({ area })).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_TARGET_NOT_FOUND",
            repair: {
              id: "reread-source-basis",
              params: {
                component: "application_read",
                reason: "missing-target",
                target: `area:${area}`,
              },
            },
          },
        ],
      });
    }
  });

  test("the overview lists area nodes, then the area diagnostics; detail repeats those naming the node", async () => {
    const h = await harness(AREA_FILES);
    const overview = fitting<ApplicationOverviewV1>(await h.read({}));
    expect(overview.nodes.slice(0, 4).map((row) => row.id)).toEqual([
      "area:customers",
      "area:deal",
      "area:deals",
      "area:sales",
    ]);
    expect(overview.nodes.slice(4).some((row) => row.kind === "area")).toBe(false);
    expect(overview.edges).toContainEqual({
      kind: "contains",
      from: "area:sales",
      to: "area:customers",
    });
    expect(overview.areaDiagnostics).toMatchObject([
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "near-duplicate-slug",
        nodes: ["area:deal", "area:deals"],
      },
      { code: "KST_AREA_INCONSISTENT", reason: "invalid-slug", nodes: ["decl:oops#oops"] },
    ]);
    expect(overview.omittedAreaDiagnostics).toBe(0);

    const customers = fitting<ApplicationNodeDetailV1>(await h.read({ node: "area:customers" }));
    expect(customers).toMatchObject({
      node: {
        id: "area:customers",
        kind: "area",
        name: "Customers",
        description: "Customer pages",
        memberCount: 3,
      },
      record: "src/areas.ts",
      edges: [{ kind: "contains", from: "area:sales", to: "area:customers" }],
    });
    expect(customers.areaDiagnostics).toBeUndefined();
    // An area holds no elements, values or locals, so it has no counts.
    expect(customers).not.toHaveProperty("counts");
    const sales = fitting<ApplicationNodeDetailV1>(await h.read({ node: "area:sales" }));
    expect(sales).toMatchObject({
      node: { name: "Sales", memberCount: 4 },
      record: "src/areas.ts",
      edges: [{ kind: "contains", from: "area:sales", to: "area:customers" }],
    });
    // An implied area has no record; the typo names both areas.
    const deals = fitting<ApplicationNodeDetailV1>(await h.read({ node: "area:deals" }));
    expect(deals.record).toBeUndefined();
    expect(deals.areaDiagnostics).toEqual([overview.areaDiagnostics[0]]);
    expect(
      fitting<ApplicationNodeDetailV1>(await h.read({ node: "decl:oops#oops" })).areaDiagnostics,
    ).toEqual([overview.areaDiagnostics[1]]);
  });

  test("an area's detail lists the problems of the records naming its slug", async () => {
    const h = await harness([
      ...AREA_FILES,
      {
        path: "src/more-areas.ts",
        source:
          '/** @area-record {"slug": "sales", "name": "Sales again"} */\n\n' +
          "export const moreAreas = 1;\n",
      },
    ]);
    const overview = fitting<ApplicationOverviewV1>(await h.read({}));
    const duplicate = overview.areaDiagnostics.find(
      (diagnostic) => diagnostic.reason === "duplicate-record",
    )!;
    expect(duplicate).toMatchObject({ nodes: [], paths: ["src/areas.ts", "src/more-areas.ts"] });
    expect(
      fitting<ApplicationNodeDetailV1>(await h.read({ node: "area:sales" })).areaDiagnostics,
    ).toEqual([duplicate]);
    // The customers record shares a module with a duplicate sales record, not its problem.
    expect(
      fitting<ApplicationNodeDetailV1>(await h.read({ node: "area:customers" })).areaDiagnostics,
    ).toBeUndefined();
  });

  test("diagnostics that do not fit are cut after the area nodes and counted", async () => {
    // 300 invalid tags on long names: their diagnostics cannot all fit one result.
    const h = await harness([
      {
        path: "src/bad.ts",
        source: Array.from(
          { length: 300 },
          (_, index) =>
            `/** @area Bad */\nexport const bad${index}_${"x".repeat(200)} = ${index};\n`,
        ).join(""),
      },
      {
        path: "src/sales.tsx",
        source: "/** @area sales */\nexport function Sales() { return <p>sales</p>; }\n",
      },
    ]);
    const overview = fitting<ApplicationOverviewV1>(await h.read({}));
    const derived = h.derive.mock.results[0]!.value.areas.diagnostics;
    expect(derived).toHaveLength(300);
    expect(overview.nodes[0]).toMatchObject({ id: "area:sales", memberCount: 1 });
    expect(overview.areaDiagnostics.length).toBeGreaterThan(0);
    expect(overview.areaDiagnostics).toEqual(derived.slice(0, overview.areaDiagnostics.length));
    expect(overview.omittedAreaDiagnostics).toBe(300 - overview.areaDiagnostics.length);
    expect(overview.omittedAreaDiagnostics).toBeGreaterThan(0);
    // The graph read from the accepted head gives every one, uncut, from the same derivation.
    const graph = await h.graph("accepted");
    if (graph.kind !== "read") throw new Error(JSON.stringify(graph.diagnostics));
    expect(graph.draft).toBeUndefined();
    expect(graph.areaDiagnostics).toEqual(derived);
    expect(h.derive).toHaveBeenCalledTimes(1);
  });
});

// The 300-declaration fixture with every m module's declarations in area `big` by module default, and one
// render between members of each module; the hub stays unassigned (nothing uses it), so its 300 edges cross in.
const BIG_FILES = files.map((file) =>
  file.path === "src/hub.tsx"
    ? file
    : {
        path: file.path,
        source:
          "/** @area big */\n\n" +
          file.source.replace(
            /(export function (C(\d+)_1_x+)\(\) \{ return )<p>1<\/p>/u,
            (_, head: string, _name: string, module: string) =>
              `${head}<${component(Number(module), 2)} />`,
          ),
      },
);

describe("application_read area continuations", () => {
  test("an area's pages together hold every member once and every edge once", async () => {
    const h = await harness(BIG_FILES);
    const pages = await areaPages(h, { area: "big" });
    const derived: ApplicationProjectionV1 = h.derive.mock.results[0]!.value;
    expect(pages.length).toBeGreaterThan(1);
    const rows = pages.flatMap((page) => page.rows.map((row) => row.id));
    const members = derived.rows
      .filter((row) => row.kind !== "area" && row.area === "big")
      .map((row) => row.id);
    expect(members).toHaveLength(305);
    expect(new Set(rows).size).toBe(rows.length);
    expect([...rows].sort()).toEqual([...members].sort());
    // Type declarations come last.
    expect(rows.slice(-5).map((id) => id.split("#")[1])).toEqual(["T0", "T5", "T10", "T15", "T19"]);
    const key = (edge: ApplicationEdgeV1) => `${edge.kind} ${edge.from} ${edge.to}`;
    const edges = pages.flatMap((page) => page.edges.map(key));
    expect(pages.every((page) => page.omittedEdges === 0)).toBe(true);
    expect(new Set(edges).size).toBe(edges.length);
    expect([...edges].sort()).toEqual(
      derived.edges
        .filter((edge) => members.includes(edge.from) || members.includes(edge.to))
        .map(key)
        .sort(),
    );
    expect(edges.filter((edge) => edge.startsWith("renders decl:m"))).toHaveLength(20);
    // A page lists the hub as a stub exactly when it holds one of the hub's edges.
    for (const page of pages) {
      expect(page.external).toEqual(
        page.edges.some((edge) => edge.from === HUB) ? [{ id: HUB, kind: "component" }] : [],
      );
    }
  });

  test("a node whose edges do not fit alone keeps a prefix of them and counts the rest, which its detail pages", async () => {
    const h = await harness(BIG_FILES);
    const pages = await areaPages(h, { unassigned: true });
    expect(pages).toHaveLength(1);
    const [page] = pages as [ApplicationAreaPageV1];
    expect(page.rows.map((row) => row.id)).toEqual([HUB]);
    expect(page.omittedEdges).toBeGreaterThan(0);
    expect(page.edges.length + page.omittedEdges).toBe(300);
    const detail: ApplicationEdgeV1[] = [];
    for (let next: object | undefined = { node: HUB }; next !== undefined;) {
      const read: ApplicationNodeDetailV1 = fitting<ApplicationNodeDetailV1>(await h.read(next));
      detail.push(...read.edges);
      next = read.continuation;
    }
    expect(detail.slice(0, page.edges.length)).toEqual(page.edges);
    expect(detail).toHaveLength(300);
  });
});

describe("application_read references", () => {
  const CARD_FILES = [
    {
      path: "src/ui/card.tsx",
      source:
        "export function Card(props: { title: string }) {\n  return <h1>{props.title}</h1>;\n}\n",
    },
    {
      path: "src/pages/home.tsx",
      source:
        'import { Card } from "../ui/card";\n\nexport function Home() {\n  return (\n    <main>\n      <Card title="New" />\n' +
        '      <Card title="Old" />\n    </main>\n  );\n}\n',
    },
    {
      path: "src/pages/list.tsx",
      source:
        'import { Card as Tile } from "../ui/card";\n\nexport function List() {\n  return <Tile title="A" />;\n}\n',
    },
    {
      path: "src/registry.ts",
      source: 'import { Card } from "./ui/card";\n\nexport const registry = { card: Card };\n',
    },
    {
      path: "src/area.ts",
      source:
        "export function area(width: number, height: number) {\n  const doubled = width + width;\n  return doubled * height;\n}\n",
    },
  ];
  const LAZY = {
    path: "src/lazy.ts",
    source: 'export const load = () => import("./ui/card").then(module => module.Card);\n',
  };

  const referencesOf = async (h: Awaited<ReturnType<typeof harness>>, request: object) =>
    fitting<ApplicationReferencesV1>(await h.read({ references: true, ...request }));
  const provenLines = (result: ApplicationReferencesV1) =>
    result.proven.modules.flatMap((module) =>
      module.sites.map(
        (site) => `${module.path}:${site.line}:${site.kind}${site.renamed ? "" : " (kept)"}`,
      ),
    );

  /** The sites `rename` of the declaration `name` of `path` changes, as `path:line`, and its outcome. */
  async function renamed(
    sources: typeof CARD_FILES,
    path: string,
    name: string,
    extra: { parameter?: string } = {},
  ) {
    const project = await normOf(sources);
    const file = project.files.find((candidate) => candidate.path === path)!;
    const at = file.nf.children.findIndex((statement) => statement.atoms[0] === name);
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: project.files,
      operations: [
        {
          kind: "rename",
          name: "Renamed",
          target: { kind: "node", path, id: file.nf.children[at]!.id, occurrence: [at] },
          ...extra,
        },
      ],
    });
    const line = (site: { path: string; occurrence: readonly number[] }) =>
      `${site.path}:${nfSiteLineV1(
        project.files.find((candidate) => candidate.path === site.path),
        site.occurrence,
      )}`;
    return {
      outcome,
      line,
      sites: outcome.kind === "applied" ? outcome.operations[0]!.sites!.map(line).sort() : [],
    };
  }
  const renamedLines = (result: ApplicationReferencesV1) =>
    result.proven.modules
      .flatMap((module) =>
        module.sites.filter((site) => site.renamed).map((site) => `${module.path}:${site.line}`),
      )
      .sort();

  test("lists, by module, exactly the sites a rename of the same binding changes, with kind, line text and owner", async () => {
    const h = await harness(CARD_FILES);
    const result = await referencesOf(h, { node: "decl:ui/card#Card" });
    expect(result).toMatchObject({
      outcome: "references",
      node: "decl:ui/card#Card",
      name: "Card",
      unproven: { count: 0, omitted: 0, modules: [] },
    });
    expect(result.proven.count).toBe(8);
    expect(result.proven.omitted).toBe(0);
    expect(result.proven.modules).toEqual(
      [
        {
          path: "src/pages/home.tsx",
          sites: [
            { line: 1, text: 'import { Card } from "../ui/card";', kind: "import", renamed: true },
            { line: 6, text: '<Card title="New" />', kind: "jsx", renamed: true, owner: "Home" },
            { line: 7, text: '<Card title="Old" />', kind: "jsx", renamed: true, owner: "Home" },
          ],
        },
        {
          path: "src/pages/list.tsx",
          sites: [
            {
              line: 1,
              text: 'import { Card as Tile } from "../ui/card";',
              kind: "import",
              renamed: true,
            },
            // Through the aliased import's local: a use, but its spelling stays.
            {
              line: 4,
              text: 'return <Tile title="A" />;',
              kind: "jsx",
              renamed: false,
              owner: "List",
            },
          ],
        },
        {
          path: "src/registry.ts",
          sites: [
            { line: 1, text: 'import { Card } from "./ui/card";', kind: "import", renamed: true },
            {
              line: 3,
              text: "export const registry = { card: Card };",
              kind: "value",
              renamed: true,
              owner: "registry",
            },
          ],
        },
        {
          path: "src/ui/card.tsx",
          sites: [
            {
              line: 1,
              text: "export function Card(props: { title: string }) {",
              kind: "declaration",
              renamed: true,
            },
          ],
        },
      ].map((module) => ({
        ...module,
        sites: module.sites.map((site) => expect.objectContaining(site)),
      })),
    );
    // The same sites as the rename's own, which changes every proven site marked renamed.
    const rename = await renamed(CARD_FILES, "src/ui/card.tsx", "Card");
    expect(rename.outcome.kind).toBe("applied");
    expect(renamedLines(result)).toEqual(rename.sites);
    expect(rename.sites).toHaveLength(7);
  });

  test("a parameter's references, read as the rename of that parameter changes them", async () => {
    const h = await harness(CARD_FILES);
    const result = await referencesOf(h, { node: "decl:area#area", parameter: "width" });
    expect(result).toMatchObject({ name: "width", parameter: "width", unproven: { count: 0 } });
    expect(provenLines(result)).toEqual([
      "src/area.ts:1:declaration",
      "src/area.ts:2:value",
      "src/area.ts:2:value",
    ]);
    expect(result.proven.modules[0]!.sites.map((site) => site.owner)).toEqual([
      "area",
      "doubled",
      "doubled",
    ]);
    const rename = await renamed(CARD_FILES, "src/area.ts", "area", { parameter: "width" });
    expect(renamedLines(result)).toEqual(rename.sites);
    expect(
      await h.read({ references: true, node: "decl:area#area", parameter: "depth" }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_read", reason: "request-shape", field: "parameter" },
          },
        },
      ],
    });
  });

  test("an unproven site is listed with its reason, and is the site that refuses the rename", async () => {
    const sources = [...CARD_FILES, LAZY];
    const h = await harness(sources);
    const result = await referencesOf(h, { node: "decl:ui/card#Card" });
    expect(result.unproven).toEqual({
      count: 1,
      omitted: 0,
      modules: [
        {
          path: "src/lazy.ts",
          sites: [
            {
              line: 1,
              text: 'export const load = () => import("./ui/card").then(module => module.Card);',
              reason: "dynamic-import",
              owner: "load",
            },
          ],
        },
      ],
    });
    // The proven sites are the ones the rename would change; the rename refuses on the unproven one.
    const rename = await renamed(sources, "src/ui/card.tsx", "Card");
    expect(rename.outcome).toMatchObject({
      kind: "refused",
      diagnostic: {
        repair: {
          params: {
            reason: "unproven-reference",
            sites: ["src/lazy.ts:1:dynamic-import"],
            siteCount: 1,
          },
        },
      },
    });
    expect(result.proven.count).toBe(8);
  });

  test("value uses are listed with their kind, a call and a type use among them", async () => {
    const sources = [
      {
        path: "src/format.ts",
        source:
          "export type Row = { id: number };\nexport function format(row: Row) {\n  return String(row.id);\n}\n",
      },
      {
        path: "src/use.ts",
        source:
          'import { format, type Row } from "./format";\n\nexport const rows: Row[] = [];\nexport const labels = rows.map(format);\n' +
          "export const first = () => format(rows[0]!);\nexport let hook = format;\nhook = format;\n",
      },
    ];
    const h = await harness(sources);
    expect(provenLines(await referencesOf(h, { node: "decl:format#format" }))).toEqual([
      "src/format.ts:2:declaration",
      "src/use.ts:1:import",
      "src/use.ts:4:value",
      "src/use.ts:5:call",
      "src/use.ts:6:value",
      "src/use.ts:7:value",
    ]);
    expect(provenLines(await referencesOf(h, { node: "decl:format#Row" }))).toEqual([
      "src/format.ts:1:declaration",
      "src/format.ts:2:type",
      "src/use.ts:1:import",
      "src/use.ts:3:type",
    ]);
  });

  test("a collection node reads its binding's references; counts stay complete and lines stop at the caps", async () => {
    const sources = [
      {
        path: "src/schema.ts",
        source:
          'import { collection } from "karst/db";\nexport const Tasks = collection("tasks", { title: { type: "text", required: true } });\n',
      },
      { path: "src/base.ts", source: "export const base = 1;\n" },
      // 130 reads of base: 100 listed. 60 `import()` uses of its module that are not awaited and read: 50 listed.
      {
        path: "src/uses.ts",
        source:
          'import { base } from "./base";\n' +
          Array.from({ length: 130 }, (_, index) => `export const u${index} = base;\n`).join(""),
      },
      {
        path: "src/lazy.ts",
        source: Array.from(
          { length: 60 },
          (_, index) =>
            `export const l${index} = () => import("./base").then(module => module.base);\n`,
        ).join(""),
      },
      {
        path: "src/tasks.ts",
        source: 'import { Tasks } from "./schema";\nexport const T = Tasks;\n',
      },
    ];
    const h = await harness(sources);
    const tasks = await referencesOf(h, { node: "collection:tasks" });
    expect(tasks).toMatchObject({ node: "collection:tasks", name: "Tasks" });
    expect(provenLines(tasks)).toEqual([
      "src/schema.ts:2:declaration",
      "src/tasks.ts:1:import",
      "src/tasks.ts:2:value",
    ]);
    const base = await referencesOf(h, { node: "decl:base#base" });
    expect(base.proven).toMatchObject({ count: 132, omitted: 32 });
    expect(base.proven.modules.flatMap((module) => module.sites)).toHaveLength(100);
    expect(base.proven.modules.map((module) => module.path)).toEqual([
      "src/base.ts",
      "src/uses.ts",
    ]);
    expect(base.unproven).toMatchObject({ count: 60, omitted: 10 });
    expect(base.unproven.modules.flatMap((module) => module.sites)).toHaveLength(50);
    expect(base.unproven.modules.map((module) => module.path)).toEqual(["src/lazy.ts"]);
  });

  test("a result over the bound lists fewer lines and still counts every site", async () => {
    // 100 long lines of one module and 100 modules with long paths: a full listing cannot fit.
    const long = "x".repeat(150);
    const sources = [
      { path: "src/base.ts", source: "export const base = 1;\n" },
      ...Array.from({ length: 100 }, (_, index) => ({
        path: `src/${"m".repeat(100)}${index}.ts`,
        source: `import { base } from "./base";\nexport const ${long}${index} = base;\n`,
      })),
    ];
    const h = await harness(sources);
    const result = await referencesOf(h, { node: "decl:base#base" });
    expect(result.proven.count).toBe(201);
    expect(result.proven.omitted).toBeGreaterThan(0);
    expect(
      result.proven.modules.flatMap((module) => module.sites).length + result.proven.omitted,
    ).toBe(201);
  });

  test("an unknown node and a collection without a binding refuse; the accepted basis is read", async () => {
    const sources = [
      ...CARD_FILES,
      {
        path: "src/seed.ts",
        source:
          'import { collection } from "karst/db";\ncollection("notes", { body: { type: "text", required: true } });\n',
      },
    ];
    const h = await harness(sources);
    expect(await h.read({ references: true, node: "decl:nope#Nope" })).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_NOT_FOUND" }],
    });
    expect(await h.read({ references: true, node: "collection:notes" })).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "request-shape", field: "node" } },
        },
      ],
    });
    // The accepted basis, like the rest of application_read; the result is that basis's.
    const read = served(await h.read({ references: true, node: "decl:ui/card#Card" }, "accepted"));
    expect(read.draft).toBeUndefined();
    expect(h.derive).toHaveBeenCalledTimes(1);
  });

  test("a name declared as a value and a type is one node, its value; an import of it is unproven", async () => {
    // #1199. The type is written first, so the value is not merely the first declaration.
    const h = await harness([
      {
        path: "src/status.ts",
        source:
          "export type Status = (typeof Status)[keyof typeof Status];\n" +
          'export const Status = { open: "open" } as const;\n',
      },
      {
        path: "src/use.ts",
        source:
          'import { Status } from "./status";\n\nexport const current: Status = Status.open;\n',
      },
    ]);
    const node = fitting<ApplicationNodeDetailV1>(await h.read({ node: "decl:status#Status" }));
    expect(node.node).toEqual({
      id: "decl:status#Status",
      kind: "code",
      name: "Status",
      declaration: "value",
    });
    // The node's site is the `const` row (s1); the type alias (s0) has no node of its own.
    expect(node.sites).toEqual([
      expect.objectContaining({
        ref: { container: { kind: "module", modulePath: "src/status.ts" }, siteId: "s1" },
      }),
    ]);
    const result = await referencesOf(h, { node: "decl:status#Status" });
    // The value's declaration and its own-module type query; the import carries both namespaces.
    expect(provenLines(result)).toEqual([
      "src/status.ts:1:type",
      "src/status.ts:1:type",
      "src/status.ts:2:declaration",
    ]);
    expect(result.unproven.modules).toEqual([
      { path: "src/use.ts", sites: [expect.objectContaining({ line: 1, reason: "merged-name" })] },
    ]);
  });
});

describe("application_read attachments", () => {
  const ORDERS = [
    {
      path: "src/orders.tsx",
      source:
        "function OrdersRow(props: { id: string }) {\n" +
        "  return <tr><td><button onClick={() => props.id}>Edit</button></td></tr>;\n}\n" +
        'export function Orders() { return <table><OrdersRow id="1" /></table>; }\n',
    },
    { path: "src/page.tsx", source: "export function Page() { return <main>none</main>; }\n" },
  ];
  const SLOT = "src/orders.tsx#OrdersRow" as SlotId;
  const ROW = "decl:orders#OrdersRow";

  /** The node's real element sites, a support table with a row for its button, and attachment authoring over them. */
  async function setup(attachmentHooks: boolean) {
    const h = await harness(ORDERS);
    const elements = fitting<ApplicationNodeDetailV1>(
      await h.read({ node: ROW, elements: true }),
    ).elements!;
    const button = elements.find(
      (element) => element.head.kind === "intrinsic" && element.head.tag === "button",
    )!;
    const table: AttachmentSupportTableV1 = {
      revision: 2,
      anchors: [
        {
          ref: button.address.ref,
          host: 0,
          element: 1,
          before: { refused: "fragment-sibling" },
          after: { placement: "parent-tail" },
          handlers: [{ event: "onClick", handler: 0 }],
        },
      ],
      hosts: [
        {
          host: 0,
          site: elements[0]!.address.ref,
          bindings: [
            {
              name: "props",
              site: null,
              kind: "parameter",
              assignable: false,
              position: ["p0"],
            } as never,
          ],
        },
      ],
    };
    const authoring = createAttachmentAuthoringV1({
      coordinator: () => undefined,
      accepted: () => acceptedWithHooks(attachmentHooks, button.address.rosterId),
      support: () => attachmentSupportFromTablesV1(new Map([[SLOT, table]])),
      configuredHooks: async () => attachmentHooks,
      programs: { open: async () => null },
    });
    return { h, elements, button, authoring };
  }

  test("reads the anchors of the node's elements, counting the elements that are not anchors", async () => {
    const { h, elements, button, authoring } = await setup(true);
    expect(elements).toHaveLength(3);
    const result = fitting<ApplicationAttachmentsV1>(
      await h.read({ node: ROW, attachments: true }, "conversation", authoring.attachmentAnchors),
    );
    expect(result).toMatchObject({
      outcome: "attachments",
      node: ROW,
      base: { rosterId: button.address.rosterId },
      unavailable: [{ reason: "unknown-anchor", count: 2 }],
    });
    expect(result.declarations).toEqual([
      {
        declaration: SLOT,
        anchors: [
          {
            address: button.address,
            host: { rosterId: button.address.rosterId, ref: elements[0]!.address.ref },
            bindings: [
              {
                name: "props",
                kind: "parameter",
                assignable: false,
                position: ["p0"],
                targetable: false,
              },
            ],
            operations: [
              {
                kind: "insert-before",
                supported: false,
                refusal: {
                  code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
                  reason: "fragment-sibling",
                },
              },
              { kind: "insert-after", supported: true, placement: "parent-tail" },
              { kind: "replace-handler", event: "onClick", supported: true },
            ],
          },
        ],
      },
    ]);
  });

  test("an instance member reads its root's elements; a node with no elements has no anchors; an unknown node refuses", async () => {
    const h = await harness();
    const asked: number[] = [];
    const anchors = async (elements: readonly unknown[]) => {
      asked.push(elements.length);
      return {
        base: { acceptedRevisionId: "r", acceptedRecordId: "c", rosterId: "b3:x" },
        declarations: [],
      };
    };
    expect(
      served(await h.read({ node: MEMBER, attachments: true }, "conversation", anchors)).result,
    ).toMatchObject({ outcome: "attachments", node: MEMBER });
    expect(
      served(
        await h.read(
          { node: `decl:m00#${constant(0, 0)}`, attachments: true },
          "conversation",
          anchors,
        ),
      ).result,
    ).toMatchObject({ outcome: "attachments" });
    expect(asked).toEqual([1, 0]);
    expect(
      await h.read({ node: "decl:nope#Nope", attachments: true }, "conversation", anchors),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_NOT_FOUND" }] });
  });

  test("through the tool: hooks off answers the node read with KST_ATTACHMENT_HOOKS_OFF naming the setting, and a host without the port is a system fault", async () => {
    const off = await setup(false);
    const context = {
      revision: 1 as const,
      transport: "mcp" as const,
      invocationId: `ati1_b3:${"9".repeat(32)}` as const,
      attachment: { revision: 1 as const, client: "pi" as const, key: "conversation" },
    };
    const unwrap = (value: unknown) =>
      (value as { structuredContent: Record<string, any> }).structuredContent;
    const surface = (attachmentAnchors?: typeof off.authoring.attachmentAnchors) =>
      createSourceTargetToolSurfaceV1({
        host: createSourceTargetToolHostV1({
          owner: () => ({ adapter: off.h.adapter, coordinator: off.h.coordinator }),
          ...(attachmentAnchors === undefined ? {} : { attachmentAnchors }),
        }),
      });
    const schema = new AjvJsonSchemaValidator().getValidator(
      SOURCE_TARGET_RESULT_SCHEMAS_V1.application_read as never,
    );
    // The answer is the plain node read, its edges and counts, with the one diagnostic.
    const hooksOff = surface(off.authoring.attachmentAnchors);
    const plain = unwrap(await hooksOff.call("application_read", { node: ROW }, context));
    const answered = unwrap(
      await hooksOff.call("application_read", { node: ROW, attachments: true }, context),
    );
    expect(schema(answered), JSON.stringify(answered).slice(0, 300)).toMatchObject({
      valid: true,
    });
    expect(plain).toMatchObject({ outcome: "read", diagnostics: [] });
    expect(plain.counts).toEqual({ elements: 3, values: 0, locals: 0 });
    expect(plain).not.toHaveProperty("elements");
    expect(answered).toEqual({
      ...plain,
      diagnostics: [
        {
          code: "KST_ATTACHMENT_HOOKS_OFF",
          fault: "user",
          message: expect.stringContaining(
            "Attachment anchors were left out: execution.attachmentHooks is off",
          ),
          repair: {
            id: "enable-attachment-hooks",
            params: { setting: "execution.attachmentHooks", programs: [] },
          },
        },
      ],
    });
    expect(
      unwrap(await surface().call("application_read", { node: ROW, attachments: true }, context)),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system" }],
    });

    const on = await setup(true);
    const served = unwrap(
      await createSourceTargetToolSurfaceV1({
        host: createSourceTargetToolHostV1({
          owner: () => ({ adapter: on.h.adapter, coordinator: on.h.coordinator }),
          attachmentAnchors: on.authoring.attachmentAnchors,
        }),
      }).call("application_read", { node: ROW, attachments: true }, context),
    );
    expect(schema(served), JSON.stringify(served).slice(0, 300)).toMatchObject({ valid: true });
    expect(served).toMatchObject({
      outcome: "attachments",
      node: ROW,
      declarations: [
        {
          declaration: SLOT,
          anchors: [
            {
              address: expect.stringMatching(/^b3:[0-9a-f]{32}:src\/orders\.tsx#OrdersRow:s\d+$/u),
              host: expect.stringMatching(/^b3:[0-9a-f]{32}:src\/orders\.tsx/u),
            },
          ],
        },
      ],
    });
  });
});
