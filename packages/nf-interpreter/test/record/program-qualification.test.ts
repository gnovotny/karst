import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  KINDS,
  declarationLocalNames,
  isProjectSpecifier,
  makeNode,
  programInlineServerBindingNameOf,
  RELAXED_PROFILE_ID,
  METADATA_CHILD_MASK,
  type ExternalPartitionDependency,
  type NfDiagnostic,
  type NfProjectEnvelope,
  nodeOf,
  type NormKind,
  type NormNode,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";

import {
  deriveNfProjections,
  deriveNfProjectionsCold,
  nfDeclarationGraphCold,
  relaxedAmbientNames,
  programInlineServerView,
  type NfProjectionState,
  type LinkNfOptions,
  type NfProjections,
} from "../../src/record/index";
import {
  RELAXED_KIND_POSTURE,
  type NfTemplateFillCoverageV1,
} from "../../src/record/qualification";
import { coldAdmit, coldAdmitted, issuerQualify, type ColdAdmitted } from "./cold-link";
import {
  counting,
  issuerOf,
  prepareIssuerCase,
  successorCase,
} from "./issuer-qualification-fixture";
import { relaxedHarness } from "../evaluator/relaxed-harness";

/** Author-import vehicle as in the probe harness: package imports stay environment rows. */
const VEHICLE = Object.freeze({
  catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>(),
});

const APP_MODULE = `export function Row(props: { label: string }) { return <b>{props.label}</b>; }
export const store = { count: 0 };
`;

const APP_IMAGE = Object.freeze({
  kind: "external-image" as const,
  releaseImageId: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ReleaseImageId,
  partitionId: "app",
});

const PROGRAM_PATH = "program.tsx";

async function projectOf(program: string): Promise<NfProjectEnvelope> {
  const project = await normalizeProjectModules(
    [
      { path: PROGRAM_PATH, source: program },
      { path: "app.tsx", source: APP_MODULE },
    ],
    // As program assembly: the program module's JSX identifiers resolve against the v2 rows.
    {
      ...VEHICLE,
      programAmbient: { modulePaths: new Set([PROGRAM_PATH]), names: relaxedAmbientNames() },
    },
  );
  return {
    files: project.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(project.files),
  };
}

interface ManifestOptions {
  readonly projection?: "client" | "server";
  /** Imported export names bound live (non-callable exports). */
  readonly live?: readonly string[];
  readonly entries?: readonly string[];
}

/**
 * The program module is the only owned module, as in the probe harness:
 * application imports are external-image links, package imports library
 * environment rows.
 */
function programManifest(
  project: NfProjectEnvelope,
  options: ManifestOptions = {},
): PartitionManifest {
  const file = project.files.find((candidate) => candidate.path === PROGRAM_PATH)!;
  const live = new Set(options.live ?? []);
  const external = file.imports.filter((binding) => isProjectSpecifier(binding.specifier));
  return {
    partitionId: "program",
    projection: options.projection ?? "client",
    ownedModules: [{ modulePath: PROGRAM_PATH, moduleId: file.module.id }],
    owned: file.module.children.flatMap((declaration) =>
      declarationLocalNames(declaration).map((localName) => ({
        modulePath: PROGRAM_PATH,
        localName,
        nodeId: declaration.id,
        cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
      })),
    ),
    entries: (options.entries ?? []).map((name) => ({
      entryId: name,
      modulePath: PROGRAM_PATH,
      exportName: name,
      callAbi: "linked-call/1" as const,
    })),
    externalPartitions: external.map((binding): ExternalPartitionDependency => ({
      localSlot: `external:${binding.local}`,
      importingModulePath: PROGRAM_PATH,
      localName: binding.local,
      target: APP_IMAGE,
      exportName: binding.imported,
      callAbi: live.has(binding.imported) ? "live-value/1" : "linked-call/1",
    })),
    partitionDependencyEdges:
      external.length === 0
        ? []
        : [{ fromPartitionId: "program", toPartitionId: APP_IMAGE.partitionId }],
    environment: file.imports
      .filter((binding) => !isProjectSpecifier(binding.specifier))
      .map((binding) => ({
        localSlot: `environment:${binding.local}`,
        importingModulePath: PROGRAM_PATH,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: "library" as const,
      })),
  };
}

/** Program linking: component tags are references and ownership is per declaration. */
const PROGRAM_LINK: LinkNfOptions = { jsxTagReferences: true, declarationOwnership: true };
const MODULES = [PROGRAM_PATH];

/** Cold preparation as program source: every module defaults to the relaxed profile. */
const PROGRAM_SOURCE = { sourceOwner: "program" } as const;

type QualificationResult = ReturnType<typeof issuerQualify>;

/**
 * Cold preparation, then the issuer's qualification over `modules`: a preparation refusal is the
 * result. Projections derive from the whole project unless given.
 */
function qualifyPartition(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  options: {
    readonly link?: LinkNfOptions;
    readonly modules?: readonly string[];
    readonly projections?: NfProjections;
  } = {},
): QualificationResult {
  const admitted = coldAdmit(project, manifest, {
    ...PROGRAM_SOURCE,
    ...(options.link ?? PROGRAM_LINK),
  });
  if (!admitted.ok) return admitted;
  return issuerQualify(admitted, options.modules ?? MODULES, options.projections);
}

async function admitProgram(source: string, options: ManifestOptions = {}): Promise<ColdAdmitted> {
  const project = await projectOf(source);
  return coldAdmitted(project, programManifest(project, options), {
    ...PROGRAM_SOURCE,
    ...PROGRAM_LINK,
  });
}

async function qualifyProgram(
  source: string,
  options: ManifestOptions = {},
  link?: LinkNfOptions,
): Promise<QualificationResult> {
  const project = await projectOf(source);
  return qualifyPartition(
    project,
    programManifest(project, options),
    link === undefined ? {} : { link },
  );
}

function diagnosticsOf(result: {
  readonly ok: boolean;
  readonly diagnostics?: readonly NfDiagnostic[];
}): readonly NfDiagnostic[] {
  expect(result.ok).toBe(false);
  return result.diagnostics ?? [];
}

/** Probe surface: components, PropRead, JSX, spreads, refs, fragments, imports, live values. */
const PLAN_0_PANEL = `import { For, Show } from "solid-js";
import { Row, store } from "./app";
export function Panel(props: { items: { name: string }[]; title: string }) {
  const extra = { id: "panel" };
  let section;
  return (
    <section {...extra} ref={section}>
      <h1>{props.title}</h1>
      <For each={props.items}>{(item) => <Row label={item.name} />}</For>
      <Show when={store.count > 0}><span>{store.count}</span></Show>
    </section>
  );
}
export function Wrapper() { return <><Panel items={[]} title="t" /></>; }
export function Named({ label }: { label: string }) { return <i>{label}</i>; }
`;

describe("relaxed program qualification at the issuer", () => {
  it("classifies every closed NF kind explicitly", () => {
    expect(Object.keys(RELAXED_KIND_POSTURE).sort()).toEqual([...KINDS].sort());
  });

  it("qualifies a Plan-0-shaped client program with live-value and external-image links", async () => {
    const admitted = await admitProgram(PLAN_0_PANEL, {
      live: ["store"],
      entries: ["Panel"],
    });
    expect(issuerQualify(admitted, MODULES)).toMatchObject({
      ok: true,
      execution: {
        recordId: admitted.record.id,
        profileId: "unified-interpreter/v1",
        projection: "client",
      },
    });
    expect(admitted.profile.relaxed.id).toBe(RELAXED_PROFILE_ID);
  });

  it("refuses a component tag with no link row", async () => {
    // Row is used only as a tag; without jsxTagReferences no binding covers it.
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `import { Row } from "./app";
export function Panel() { return <div><Row label="x" /></div>; }`,
        {},
        { declarationOwnership: true },
      ),
    );
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        reason: "missing-binding",
        localName: "Row",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "component-tag" }),
        }),
      }),
    );
  });

  // A program carries no managed action rows, so its optimism would never dispatch.
  it("refuses a module-level withOptimism action with the default replacement", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `import { action } from "@solidjs/router";
import { withOptimism } from "karst/reactive-data";
export const add = withOptimism(action(async (title: string) => title, "add"), { updates: [] });`,
      ),
    );
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-server-form",
        localName: "add",
        repair: expect.objectContaining({
          params: expect.objectContaining({ replacement: "top-level-use-server-function" }),
        }),
      }),
    );
  });

  it("reads imports and component tags at module initialization (activation frame)", async () => {
    expect(
      await qualifyProgram(
        `import { Row, store } from "./app";
export const tagged = <Row label="x" />;
export const initial = store.count;
export const started = Date.now();`,
        { live: ["store"] },
      ),
    ).toMatchObject({ ok: true });
  });

  it("erases type declarations in a relaxed module", async () => {
    const source = `type Pair = { a: number; b: number };
interface Named { name: string }
export function sum(pair: Pair, named: Named): string { return named.name + (pair as Pair).a; }`;
    const project = await projectOf(source);
    const member = project.files
      .find((file) => file.path === PROGRAM_PATH)!
      .module.children.find((node) => node.kind === "InterfaceDecl");
    expect(member).toMatchObject({ kind: "InterfaceDecl", atoms: ["Named"] });
    // Fields: members, heritage list, type parameters, absent instance metadata.
    expect(member?.children.map((child) => child.kind)).toEqual([
      "InterfaceMembers",
      "Missing",
      "Missing",
      "Missing",
    ]);
    expect(await qualifyProgram(source, { entries: ["sum"] })).toMatchObject({ ok: true });
  });

  it("refuses a Fragment as an intrinsic element's child", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram("export function A() { return <div><>x</></div>; }"),
    );
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "unsupported-construct",
        repair: expect.objectContaining({
          params: expect.objectContaining({
            kind: "fragment-intrinsic-child",
            replacement: "inline-fragment-children",
          }),
        }),
      }),
    ]);
  });

  it("refuses intrinsic content attributes the browser adapter does not lower", async () => {
    const refusal = (kind: string, replacement: string) =>
      expect.objectContaining({
        reason: "unsupported-construct",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind, replacement, nodeId: expect.any(String) }),
        }),
      });
    expect(
      diagnosticsOf(
        await qualifyProgram(
          `export function A(props: { label: string }) { return <div children={props.label} />; }`,
        ),
      ),
    ).toEqual([refusal("children-attribute", "move-children-into-content")]);
    // Static and dynamic `textContent` alike: the compiled element drops it for its children.
    expect(
      diagnosticsOf(
        await qualifyProgram(
          `export function A(props: { label: string }) { return <p textContent={props.label}><b>x</b></p>; }`,
        ),
      ),
    ).toEqual([refusal("text-content-with-children", "remove-text-content")]);
    expect(
      diagnosticsOf(
        await qualifyProgram(`export function A() { return <p textContent="t">x</p>; }`),
      ),
    ).toEqual([refusal("text-content-with-children", "remove-text-content")]);
  });

  it("admits textContent without children, the children prop of a component, and spread content attributes", async () => {
    expect(
      await qualifyProgram(
        `import { Row } from "./app";
export function A(props: { label: string; rest: Record<string, unknown> }) {
  return <section>
    <p textContent={props.label} />
    <Row label="x" children={props.label} />
    <div {...props.rest} children={props.label} />
  </section>;
}`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("admits a sync top-level use-server function and input mutation on the server projection", async () => {
    const result = await qualifyProgram(
      `export function save(items: number[]) { "use server"; items.push(1); return items.length; }`,
      { projection: "server", entries: ["save"] },
    );
    expect(result).toMatchObject({ ok: true, execution: { projection: "server" } });
  });

  it("admits an async use-server function whose body has no Await", async () => {
    const result = await qualifyProgram(
      `export async function save(value: number) { "use server"; return value; }`,
      { projection: "server", entries: ["save"] },
    );
    expect(result).toMatchObject({ ok: true, execution: { projection: "server" } });
  });

  it("admits statement-level await in async functions and arrows on both projections", async () => {
    const server = await qualifyProgram(
      `export async function save(pending: Promise<{ id: number }>) {
  "use server";
  const { id } = await pending;
  let total = 0;
  total = await Promise.resolve(id);
  await pending;
  for (const step of [1, 2]) {
    try { const got = (await Promise.resolve(step)) as number; total = total + got; } catch (error) { total = -1; } finally { await pending; }
  }
  return await Promise.resolve(total);
}`,
      { projection: "server", entries: ["save"] },
    );
    expect(server).toMatchObject({ ok: true, execution: { projection: "server" } });
    // The normalizer lowers `const load = async () => ...` to an async FuncDecl.
    const client = await qualifyProgram(
      `export function View(props: { pending: Promise<number> }) {
  const load = async () => { const value = await props.pending; return value; };
  const loaders = [async function () { return await props.pending; }];
  return <b onClick={async () => { try { await load(); } catch (error) { const first = loaders[0]; await first(); } }}>x</b>;
}`,
    );
    expect(client).toMatchObject({ ok: true });
  });

  it("admits server-owned code that calls an async use-server function directly", async () => {
    const result = await qualifyProgram(
      `export async function inner(value: number) { "use server"; return value; }
export function outer(value: number) { "use server"; return inner(value); }`,
      { projection: "server", entries: ["inner", "outer"] },
    );
    expect(result).toMatchObject({ ok: true, execution: { projection: "server" } });
  });

  it("admits nested await only through resumable expression and statement edges", async () => {
    for (const statement of [
      "use(await p);",
      "const sum = 1 + await p;",
      "if (await p) use(1);",
      "total += await p;",
      "for (const item of await list) use(item);",
      "throw await p;",
      "const both = [await p];",
      "return JSON.stringify(await list);",
      "return { value: await p, [await Promise.resolve('key')]: 1 };",
      "return (await Promise.resolve(box))[await Promise.resolve('value')];",
      "return total && await p;",
      "return total ? await p : await Promise.resolve(2);",
      "for (let n = await p; n < await p; n = await p) use(n);",
      "while (await p) break;",
      "use(async () => 1 + await p, await p);",
      "box.value = await p;",
      "box[String(total)] = await p;",
      "box.value *= await p;",
      "return new Date(await p);",
      "return box?.[await p];",
      "return box?.toString(await p);",
      "return ((await Promise.resolve(box))?.toString)();",
    ]) {
      for (const projection of ["server", "client"] as const) {
        const result = await qualifyProgram(
          `
          export async function run(p: Promise<number>, list: Promise<number[]>) {
            ${projection === "server" ? '"use server";' : ""}
            const use = (...values: unknown[]) => values;
            const box = { value: 0 };
            let total = 0;
            ${statement}
            return [total, box];
          }
        `,
          { projection, entries: ["run"] },
        );
        expect(result, statement).toMatchObject({ ok: true });
      }
    }
  });

  it("refuses await through synchronous-only contexts before activation", async () => {
    for (const statement of [
      "return new (await Promise.resolve(Date))();",
      "box.value++;\n box[await p]++;",
      "(await Promise.resolve(box)).value = 1;",
      "box[String(await p)] = 1;",
      "switch (await p) { default: break; }",
      "switch (1) { case await p: break; }",
      "const { value = await p } = box;",
    ]) {
      const diagnostics = diagnosticsOf(
        await qualifyProgram(
          `
        export async function run(p: Promise<number>) {
          "use server";
          const box = { value: 0 };
          ${statement}
        }
      `,
          { projection: "server", entries: ["run"] },
        ),
      );
      expect(diagnostics, statement).toEqual([
        expect.objectContaining({
          reason: "unsupported-construct",
          repair: expect.objectContaining({
            params: expect.objectContaining({
              kind: "await-position",
              replacement: "hoist-await-into-const",
            }),
          }),
        }),
      ]);
    }
  });

  it("never sees await outside an async function: normalization refuses it first", async () => {
    // Qualification keeps an `await-outside-async` backstop for NF not produced by normalization.
    await expect(
      qualifyProgram(
        `const ready = await Promise.resolve(1);
export function View() { return <b>{ready}</b>; }`,
      ),
    ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
  });

  it("admits for await and sync generators, and still refuses async generators", async () => {
    const forAwait = await qualifyProgram(
      `export async function run(items: AsyncIterable<number>) { "use server"; for await (const item of items) { return item; } return 0; }`,
      { projection: "server", entries: ["run"] },
    );
    expect(forAwait).toMatchObject({ ok: true });
    const generator = await qualifyProgram(
      "export function View() { const make = [function* () { yield 1; }]; return <b>{make.length}</b>; }",
    );
    expect(generator.ok).toBe(true);
    const asyncGenerator = diagnosticsOf(
      await qualifyProgram(
        "export function View() { const make = [async function* () { return 1; }]; return <b>{make.length}</b>; }",
      ),
    );
    expect(asyncGenerator).toEqual([
      expect.objectContaining({
        reason: "unsupported-construct",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "FunctionExpr", flavor: "async-generator" }),
        }),
      }),
    ]);
  });

  it("admits promise continuations on both projections", async () => {
    // On the server a `.then` callback enters with its invocation frame through the Node carrier.
    const server = await qualifyProgram(
      `export function save(pending: Promise<number>) { "use server"; return pending.then((value) => value + 1); }`,
      { projection: "server", entries: ["save"] },
    );
    expect(server).toMatchObject({ ok: true });
    const client = await qualifyProgram(
      "export function Load(props: { pending: Promise<number> }) { props.pending.then(() => 1); return <b />; }",
    );
    expect(client.ok).toBe(true);
  });

  it("assigns each declaration to the projection of its tier", async () => {
    const client = diagnosticsOf(
      await qualifyProgram(
        `export function View() { return <b />; }
export function save(value: number) { "use server"; return value; }`,
      ),
    );
    expect(client).toEqual([
      expect.objectContaining({
        reason: "unsupported-projection",
        localName: "save",
        repair: expect.objectContaining({
          params: expect.objectContaining({ projection: "client", tier: "server" }),
        }),
      }),
    ]);
    const server = diagnosticsOf(
      await qualifyProgram(
        `export function View() { return <b />; }
export function save(value: number) { "use server"; return value; }`,
        { projection: "server" },
      ),
    );
    expect(server).toEqual([
      expect.objectContaining({
        reason: "unsupported-projection",
        localName: "View",
        repair: expect.objectContaining({
          params: expect.objectContaining({ projection: "server", tier: "client" }),
        }),
      }),
    ]);
  });
});

// ── Refusals only reachable through structurally valid hand-built NF ────────

let nextId = 1;
function node(
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly NormNode[] = [],
  exported?: true,
): NormNode {
  const id = `b3:${(nextId++).toString(16).padStart(CANONICAL_DIGEST_HEX_LENGTH, "0")}`;
  const metadata = METADATA_CHILD_MASK[kind];
  const fields =
    metadata !== 0 && children.length === 31 - Math.clz32(metadata)
      ? [...children, makeNode("Missing", [], [])]
      : children;
  return nodeOf({
    kind,
    id,
    atoms,
    children: fields,
    ...(exported === true ? { exported: true as const } : {}),
  });
}

function block(...statements: NormNode[]): NormNode {
  return node("Block", [], statements);
}

function component(name: string, ...statements: NormNode[]): NormNode {
  return node(
    "ComponentDecl",
    [name],
    [node("Missing"), node("Missing"), block(...statements), node("Missing"), node("Missing")],
    true,
  );
}

/** `Element` children: `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
function element(tag: string, attrs: readonly NormNode[] = []): NormNode {
  return node("Element", [tag], [node("AttrList", [], attrs), node("Missing"), node("Missing")]);
}

/** A function body's fields: `[ParamList, returnType, body, typeParams]`. */
function functionFields(body: NormNode): NormNode[] {
  return [node("ParamList"), node("Missing"), body, node("Missing")];
}

function returns(value: NormNode): NormNode {
  return node("Return", [], [value]);
}

async function qualifyHandBuilt(
  declarations: readonly NormNode[],
  projection: "client" | "server" = "client",
): Promise<QualificationResult> {
  const module = node("Module", [], declarations);
  const names = declarations.flatMap((declaration) => declarationLocalNames(declaration));
  const project: NfProjectEnvelope = {
    files: [{ path: PROGRAM_PATH, module, imports: [] }],
    exports: declarations
      .filter((declaration) => declaration.exported === true)
      .flatMap((declaration) => declarationLocalNames(declaration))
      .map((name) => ({ name, modulePath: PROGRAM_PATH })),
  };
  const partition: PartitionManifest = {
    partitionId: "program",
    projection,
    ownedModules: [{ modulePath: PROGRAM_PATH, moduleId: module.id }],
    owned: names.map((localName) => {
      const declaration = declarations.find((candidate) =>
        declarationLocalNames(candidate).includes(localName),
      )!;
      return {
        modulePath: PROGRAM_PATH,
        localName,
        nodeId: declaration.id,
        cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
      };
    }),
    entries: [],
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
  };
  return issuerQualify(
    coldAdmitted(project, partition, { ...PROGRAM_SOURCE, ...PROGRAM_LINK }),
    MODULES,
  );
}

function constructKinds(result: QualificationResult): readonly unknown[] {
  return diagnosticsOf(result).map(
    (diagnostic) => `${diagnostic.reason}:${String(diagnostic.repair.params["kind"])}`,
  );
}

describe("relaxed program position refusals", () => {
  it("admits a component declared inside a component body", async () => {
    const inner = node(
      "ComponentDecl",
      ["Inner"],
      [
        node("Missing"),
        node("Missing"),
        block(returns(element("b"))),
        node("Missing"),
        node("Missing"),
      ],
    );
    expect(
      (await qualifyHandBuilt([component("Outer", inner, returns(element("Inner")))])).ok,
    ).toBe(true);
  });

  it("refuses a ref expression the relaxed evaluator cannot apply or assign", async () => {
    const ref = node("Attr", ["ref"], [node("StrLit", ["target"])]);
    expect(
      constructKinds(await qualifyHandBuilt([component("View", returns(element("div", [ref])))])),
    ).toEqual(["unsupported-construct:ref-expression"]);
  });

  // The relaxed evaluator also refuses a stray PropRead, a component parameter
  // outside the ComponentDecl params field, and a Fragment statement. NF validation is at least
  // as strict for all three and runs inside admission, so qualification never
  // sees them; these cases pin that ordering against a qualifying control.
  it.each([
    {
      label: "a PropRead outside a component body",
      refused: () =>
        node(
          "FuncDecl",
          ["helper"],
          functionFields(block(returns(node("PropRead", ["label"])))),
          true,
        ),
      control: () =>
        node("FuncDecl", ["helper"], functionFields(block(returns(node("NumLit", ["1"])))), true),
    },
    {
      label: "ComponentPropsParam outside the ComponentDecl params field",
      refused: () =>
        component(
          "View",
          node(
            "ExprStmt",
            [],
            [
              node(
                "ComponentPropsParam",
                ["props"],
                [node("TypeAnn", [], [node("ObjectType", [])])],
              ),
            ],
          ),
          returns(element("b")),
        ),
      control: () => component("View", returns(element("b"))),
    },
    {
      label: "a Fragment statement",
      refused: () =>
        component("View", node("Fragment", [], [node("JsxText", ["x"])]), returns(element("b"))),
      control: () =>
        component(
          "View",
          node("ExprStmt", [], [node("Fragment", [], [node("JsxText", ["x"])])]),
          returns(element("b")),
        ),
    },
  ])("refuses $label at admission, before qualification", async ({ refused, control }) => {
    await expect(qualifyHandBuilt([refused()])).rejects.toThrow(/project-envelope-mismatch/);
    expect((await qualifyHandBuilt([control()])).ok).toBe(true);
  });

  it.each([
    {
      kind: "InlineServerCallableDecl",
      declarations: () => [
        node(
          "InlineServerCallableDecl",
          ["save"],
          functionFields(block(returns(node("NumLit", ["1"])))),
          true,
        ),
      ],
    },
    {
      kind: "CoreActionDecl",
      declarations: () => [
        node("FuncDecl", ["run"], functionFields(block())),
        node(
          "CoreActionDecl",
          ["save"],
          [node("Call", [], [node("Ident", ["run"]), node("Missing")])],
          true,
        ),
      ],
    },
  ])("refuses a $kind server form with the use-server repair", async ({ kind, declarations }) => {
    const diagnostics = diagnosticsOf(await qualifyHandBuilt(declarations(), "server"));
    expect(diagnostics).toContainEqual({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      fault: "user",
      reason: "unsupported-server-form",
      modulePath: PROGRAM_PATH,
      localName: "save",
      repair: {
        id: "choose-supported-execution-profile",
        params: expect.objectContaining({
          reason: "unsupported-server-form",
          kind,
          replacement: "top-level-use-server-function",
        }),
      },
    });
  });
});

// ── Declaration-grain ownership ───────────────────────

const GRAIN_LINK = PROGRAM_LINK;

/** A default-client module with a function-scoped `"use server"` function. */
const DEFAULT_CLIENT_MODULE = `import { Row } from "./app";
function audit(value: number) { return value * 2; }
export async function save(value: number) { "use server"; return audit(value); }
export function Panel() { return <button onClick={() => save(1)}><Row label="saved" /></button>; }
`;

/**
 * Builds one projection's manifest from the derivation: owned rows of that
 * projection, the server's entries, and on the client the cross-host rows.
 */
function projectionManifest(
  project: NfProjectEnvelope,
  projections: NfProjections,
  projection: "client" | "server",
): PartitionManifest {
  const file = project.files.find((candidate) => candidate.path === PROGRAM_PATH)!;
  const owned = projections.owners.filter((owner) => owner.projection === projection);
  const external =
    projection === "client"
      ? file.imports.filter((binding) => isProjectSpecifier(binding.specifier))
      : [];
  return {
    partitionId: projection === "client" ? "program-client" : "program-server",
    projection,
    ownedModules: [{ modulePath: PROGRAM_PATH, moduleId: file.module.id }],
    owned: owned.map(({ modulePath, localName, nodeId, cellKind }) => ({
      modulePath,
      localName,
      nodeId,
      cellKind,
    })),
    entries:
      projection === "server"
        ? projections.serverEntries.map((entry) => ({
            entryId: entry.entryId,
            modulePath: entry.modulePath,
            exportName: entry.localName,
            callAbi: "linked-call/1" as const,
          }))
        : [],
    externalPartitions: external.map((binding): ExternalPartitionDependency => ({
      localSlot: `external:${binding.local}`,
      importingModulePath: PROGRAM_PATH,
      localName: binding.local,
      target: APP_IMAGE,
      exportName: binding.imported,
      callAbi: "linked-call/1",
    })),
    partitionDependencyEdges:
      external.length === 0
        ? []
        : [{ fromPartitionId: "program-client", toPartitionId: APP_IMAGE.partitionId }],
    environment: [],
    crossHostLinks: projection === "client" ? projections.crossHostLinks : [],
  };
}

/**
 * Ownership through the declaration graph: the cold graph walked by
 * `deriveNfProjections`, optionally as the successor of `previous`, checked against
 * `deriveNfProjectionsCold`.
 */
async function derive(source: string, previous?: NfProjectionState) {
  const project = await projectOf(source);
  const input = {
    project,
    interpretedModulePaths: [PROGRAM_PATH],
    serverPartitionId: "program-server",
  };
  const graph = nfDeclarationGraphCold(input);
  if (!graph.ok) throw new Error(JSON.stringify(graph.diagnostics));
  const derived = deriveNfProjections(graph.graph, {
    serverPartitionId: input.serverPartitionId,
    ...(previous === undefined ? {} : { previous }),
  });
  const cold = deriveNfProjectionsCold(input);
  expect(derived.ok ? { ok: true, projections: derived.projections } : derived).toEqual(cold);
  return { project, derived };
}

describe("Relaxed ambient table", () => {
  it("admits the projection's table names and lexical shadows of other names", async () => {
    expect(
      await qualifyProgram(
        `export function Title() {
  const process = "local";
  console.log(process, globalThis.location);
  const text = document.title + String.fromCharCode(33) + parseInt("1") + window.innerWidth;
  return <b>{text}</b>;
}`,
        { entries: ["Title"] },
      ),
    ).toMatchObject({ ok: true });
    expect(
      await qualifyProgram(
        `export function save(id: string) { "use server"; console.log(id); return crypto.randomUUID(); }`,
        { projection: "server", entries: ["save"] },
      ),
    ).toMatchObject({ ok: true });
  });

  // Normalization refuses a free read no global table holds (KST_UNRESOLVED_IDENTIFIER, #1243), and a browser
  // global in a server body; qualification judges the rest against the projection's own table.
  it.each([
    ["a name no table holds", "client", "export function Env() { leaked = 1; return <b>x</b>; }"],
    [
      "a name no table holds",
      "client",
      "export function View() { const value = notAGlobal; return <b>{value}</b>; }",
    ],
    ["a catalog class helper", "client", 'export function label() { return cn("p-4"); }'],
    [
      "a catalog class helper",
      "server",
      'export function label() { "use server"; return cn("p-4"); }',
    ],
    [
      "a browser global",
      "server",
      'export function save() { "use server"; return document.title; }',
    ],
  ] as const)("normalization refuses %s before qualification (%s)", async (_label, _p, source) => {
    await expect(qualifyProgram(source)).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: { id: "declare-element-reference" },
    });
  });

  it("refuses a free reference outside the table before saving", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        "export function Env() { const home = process.env.HOME; return <b>{home}</b>; }",
      ),
    );
    expect(diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        fault: "user",
        reason: "unknown-global",
        modulePath: PROGRAM_PATH,
        localName: "process",
        repair: {
          id: "choose-supported-execution-profile",
          params: {
            reason: "unknown-global",
            binding: "process",
            projection: "client",
            replacement: "declare-or-import-binding",
          },
        },
      }),
    ]);
  });

  it("uses the projection's own table: a Node global outside it refuses on the server", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(`export function save() { "use server"; return performance.now(); }`, {
        projection: "server",
        entries: ["save"],
      }),
    );
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "unknown-global",
        localName: "performance",
        repair: expect.objectContaining({
          params: expect.objectContaining({ projection: "server" }),
        }),
      }),
    ]);
  });

  it("admits the browser's value globals on the client and refuses its other rows on the server", async () => {
    const body = `const form = document.querySelector("form");
  if (!(form instanceof HTMLFormElement)) return null;
  const data = new FormData(form);
  form.dispatchEvent(new SubmitEvent("submit", { submitter: null }));
  form.dispatchEvent(new Event("x"));
  return [data.get("email"), new TextEncoder().encode("a"), structuredClone({ a: 1 }), innerWidth];`;
    expect(await qualifyProgram(`export function submit() {\n  ${body}\n}`)).toMatchObject({
      ok: true,
    });
    // The browser-only names refuse in normalization; the names Node also defines reach the
    // server projection's table, which holds the encoding, cloning and Fetch body rows and not
    // the DOM ones.
    const shared = `const data = new FormData();
  return [new Event("x"), data.get("email"), new TextEncoder().encode("a"), structuredClone({ a: 1 })];`;
    const diagnostics = diagnosticsOf(
      await qualifyProgram(`export function submit() {\n  "use server";\n  ${shared}\n}`, {
        projection: "server",
        entries: ["submit"],
      }),
    );
    expect(diagnostics.map((d) => [d.reason, d.localName, d.repair?.params.projection])).toEqual([
      ["unknown-global", "Event", "server"],
    ]);
  });

  it("refuses assignment to a table row", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram("export function reset() { console = null; }"),
    );
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "unsupported-construct",
        localName: "console",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "ambient-assignment", binding: "console" }),
        }),
      }),
    ]);
  });

  it("refuses member writes on the server globalThis; host rows stay writable", async () => {
    expect(
      await qualifyProgram(
        `export function patch() {
  globalThis.x = 1;
  globalThis["y"] += 1;
  document.title = "ok";
  window.name = "ok";
}`,
      ),
    ).toMatchObject({ ok: true });
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `export function patch() {
  "use server";
  globalThis.x = 1;
  globalThis["y"] += 1;
  (globalThis as any).z = 1;
  Math.pi = 3;
  return (globalThis as any).w;
}`,
        { projection: "server", entries: ["patch"] },
      ),
    );
    // Diagnostics are sorted. `x`, `y`, `z` and `w` are also not rows of the table; a TypeScript
    // assertion around `globalThis` names it as the bare name does.
    expect(diagnostics.map((d) => [d.reason, d.localName, d.repair?.params.kind])).toEqual([
      ["unsupported-construct", "globalThis", "ambient-assignment"],
      ["unsupported-construct", "globalThis", "ambient-assignment"],
      ["unsupported-construct", "globalThis", "ambient-assignment"],
      ["unknown-global", "w", undefined],
      ["unknown-global", "x", undefined],
      ["unknown-global", "y", undefined],
      ["unknown-global", "z", undefined],
    ]);
  });

  it("admits new and calls on host rows, including through globalThis", async () => {
    expect(
      await qualifyProgram(
        `export function make(x: unknown) {
  const built = [new Error("e"), new Date(0), new Set([1]), new Map(), new Promise(() => {}), new TypeError("t")];
  const web = [new URL("https://a.test"), new URLSearchParams("a=1"), new AbortController(), new Intl.NumberFormat("en")];
  const called = [parseInt("1"), Boolean(x), String(x), Error("e"), Symbol("s"), encodeURIComponent("a b")];
  const viaGlobal = [new globalThis.Promise(() => {}), new globalThis["URL"]("https://a.test"), globalThis.String(x)];
  return [built, web, called, viaGlobal, navigator.language, sessionStorage.length];
}`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses new and calls where no native constructor or function is bound", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `export function make() {
  "use server";
  const g = globalThis();
  const c = new Infinity();
  const n = NaN();
  const u = new globalThis.Unknown();
  return [g, c, n, u];
}`,
        { projection: "server", entries: ["make"] },
      ),
    );
    expect(diagnostics.map((d) => [d.reason, d.localName, d.repair?.params.kind])).toEqual([
      ["unsupported-construct", "Infinity", "ambient-constructor"],
      ["unsupported-construct", "NaN", "uncallable-ambient"],
      ["unknown-global", "Unknown", undefined],
      ["unsupported-construct", "globalThis", "uncallable-ambient"],
    ]);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-construct",
        localName: "Infinity",
        repair: {
          id: "choose-supported-execution-profile",
          params: expect.objectContaining({ binding: "Infinity" }),
        },
      }),
    );
  });

  it("admits reads of the server process and import.meta.env; refuses calls, new and writes on process", async () => {
    expect(
      await qualifyProgram(
        `export function read() {
  "use server";
  const { PUBLIC_DOCS_URL } = import.meta.env;
  return [process.env.HOOK_SECRET?.trim(), globalThis.process.env["X"], process.env.hasOwnProperty("X"),
    import.meta.env.PUBLIC_DOCS_URL, PUBLIC_DOCS_URL];
}`,
        { projection: "server", entries: ["read"] },
      ),
    ).toMatchObject({ ok: true });
    expect(
      await qualifyProgram(
        "export function Docs() { return <a href={import.meta.env.PUBLIC_DOCS_URL}>Docs</a>; }",
        { entries: ["Docs"] },
      ),
    ).toMatchObject({ ok: true });
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `export function misuse() {
  "use server";
  process.getBuiltinModule("node:fs");
  globalThis.process.getBuiltinModule("node:fs");
  process();
  new process.env();
  process.env.HOOK_SECRET = "x";
  globalThis.process.env.X = "y";
  process.env = {};
  process = null;
}`,
        { projection: "server", entries: ["misuse"] },
      ),
    );
    expect(diagnostics.map((d) => [d.reason, d.localName, d.repair?.params.kind])).toEqual([
      ["unsupported-construct", "process", "ambient-assignment"],
      ["unsupported-construct", "process", "ambient-assignment"],
      ["unsupported-construct", "process", "ambient-assignment"],
      ["unsupported-construct", "process", "ambient-assignment"],
      ["unsupported-construct", "process", "ambient-constructor"],
      ["unsupported-construct", "process", "uncallable-ambient"],
      ["unsupported-construct", "process", "uncallable-ambient"],
      ["unsupported-construct", "process", "uncallable-ambient"],
    ]);
  });

  it("refuses server timers, microtasks, FinalizationRegistry and Proxy as unknown globals; the client keeps them", async () => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `export function save() {
  "use server";
  setTimeout(() => 1, 0);
  setInterval(() => 1, 0);
  clearTimeout(0);
  clearInterval(0);
  queueMicrotask(() => {});
  new FinalizationRegistry(() => {});
  new Proxy({}, {});
  return 1;
}`,
        { projection: "server", entries: ["save"] },
      ),
    );
    expect(
      diagnostics.map((d) => [
        d.reason,
        d.localName,
        d.repair?.params.projection,
        d.repair?.params.replacement,
      ]),
    ).toEqual(
      [
        "FinalizationRegistry",
        "Proxy",
        "clearInterval",
        "clearTimeout",
        "queueMicrotask",
        "setInterval",
        "setTimeout",
      ].map((name) => ["unknown-global", name, "server", "declare-or-import-binding"]),
    );
    expect(
      await qualifyProgram(
        `export function View() {
  setTimeout(() => 1, 0);
  const id = setInterval(() => 1, 0);
  clearTimeout(0);
  clearInterval(id);
  queueMicrotask(() => {});
  new FinalizationRegistry(() => {});
  new Proxy({}, {});
  return <b />;
}`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("admits the server's authority-free intrinsics and Fetch body types", async () => {
    expect(
      await qualifyProgram(
        `export async function save(request: Request) {
  "use server";
  const form = await request.formData();
  const seen = new WeakMap<object, number>();
  const marks = new WeakSet<object>();
  const key = {};
  seen.set(key, 1);
  marks.add(key);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, 1.5);
  return [
    form.get("a"), seen.get(key), marks.has(key), new WeakRef(key).deref() === key,
    Reflect.ownKeys({ a: 1 }), Reflect.apply(Math.max, undefined, [1, 2]),
    new Float64Array(4).length, new Int8Array(1), new Uint8ClampedArray(1), new Int16Array(1),
    new Uint16Array(1), new Int32Array(1), new Uint32Array(1), new Float32Array(1),
    new BigInt64Array(1), new BigUint64Array(1), view.getFloat64(0), String(BigInt(1)),
    new Blob(["x"]).size, new File(["x"], "x.txt").name, new FormData(),
    new AggregateError([]).name, new DOMException("x", "AbortError").name,
  ];
}`,
        { projection: "server", entries: ["save"] },
      ),
    ).toMatchObject({ ok: true });
  });

  it("a lexical shadow of a row is an ordinary binding", async () => {
    expect(
      await qualifyProgram(
        `export function shadow() {
  const String = (x: unknown) => x;
  let Math = { pi: 3 };
  Math.pi = 4;
  return [String(1), Math.pi];
}`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("leaves ordinary linking unchanged: an unknown global is a missing binding", async () => {
    const project = await projectOf("export function Env() { return document.title; }");
    const admitted = coldAdmit(project, programManifest(project), {
      ...PROGRAM_SOURCE,
      jsxTagReferences: true,
    });
    expect(admitted).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ reason: "missing-binding", localName: "document" })],
    });
  });
});

/** The projection's issuer qualification against the derivation it was built from. */
function qualifyProjection(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  projections: NfProjections,
): QualificationResult {
  return qualifyPartition(project, manifest, { projections });
}

/** The admitted view of one projection's manifest. */
function linkedViewOf(project: NfProjectEnvelope, manifest: PartitionManifest) {
  const admitted = coldAdmit(project, manifest, { ...PROGRAM_SOURCE, ...GRAIN_LINK });
  return admitted.ok ? { ok: true as const, view: admitted.view } : admitted;
}

describe("Program declaration-grain ownership", () => {
  it("splits a default-client module into client and server projections", async () => {
    const { project, derived } = await derive(DEFAULT_CLIENT_MODULE);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(
      derived.projections.owners.map(({ localName, projection }) => [localName, projection]),
    ).toEqual([
      ["Panel", "client"],
      ["audit", "server"],
      ["save", "server"],
    ]);
    const saveEntry = derived.projections.serverEntries[0]!.entryId;
    expect(saveEntry).toMatch(new RegExp(`^server:${PROGRAM_PATH}#save@b3:[0-9a-f]+$`));
    expect(derived.projections.serverEntries).toEqual([
      {
        entryId: saveEntry,
        modulePath: PROGRAM_PATH,
        localName: "save",
      },
    ]);
    expect(derived.projections.crossHostLinks).toEqual([
      {
        localSlot: `cross-host:${PROGRAM_PATH}#save`,
        importingModulePath: PROGRAM_PATH,
        localName: "save",
        serverPartitionId: "program-server",
        serverModulePath: PROGRAM_PATH,
        serverLocalName: "save",
        entryId: saveEntry,
      },
    ]);

    const clientManifest = projectionManifest(project, derived.projections, "client");
    const serverManifest = projectionManifest(project, derived.projections, "server");

    expect(qualifyProjection(project, clientManifest, derived.projections)).toMatchObject({
      ok: true,
      execution: { projection: "client" },
    });
    expect(qualifyProjection(project, serverManifest, derived.projections)).toMatchObject({
      ok: true,
      execution: { projection: "server" },
    });

    // Each projection's module body keeps only its own statements; imports are link rows.
    const bodyNames = (manifest: PartitionManifest): readonly string[] => {
      const linked = linkedViewOf(project, manifest);
      if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics));
      expect(linked.view.abi).toBe("nf-declaration-grain/2");
      return linked.view.modules[0]!.body.flatMap((node) =>
        node.kind === "ImportDecl" ? ["import"] : declarationLocalNames(node),
      );
    };
    expect(bodyNames(clientManifest)).toEqual(["Panel"]);
    expect(bodyNames(serverManifest)).toEqual(["audit", "save"]);
  });

  it("keys each server entry by the server code it reaches, so changed reachable code is a new entry", async () => {
    const revision = (options: {
      readonly save?: string;
      readonly helper?: string;
      readonly other?: string;
    }) =>
      `function scale(value: number) { return ${options.helper ?? "value * 2"}; }
function unrelated(value: number) { return ${options.other ?? "value"}; }
export function load() { "use server"; return 1; }
export function save(value: number) { "use server"; return ${options.save ?? "scale(value)"}; }
export function audit(value: number) { "use server"; return unrelated(value); }
export function Panel() { return <b onClick={() => save(load()) + audit(1)}>x</b>; }
`;
    let base: NfProjectionState | undefined;
    // Each revision is also derived as the successor of the first: the same module, so no walk
    // runs and only the entries reaching a changed declaration are digested again.
    const digests: Record<string, readonly string[]> = {};
    const entriesOf = async (source: string) => {
      const { derived } = await derive(source, base);
      if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
      if (base === undefined) base = derived.state;
      else digests[source] = derived.changes.digested;
      const ids = new Map(
        derived.projections.serverEntries.map((entry) => [entry.localName, entry.entryId]),
      );
      // The client's cross-host rows carry the very ids the server publishes.
      for (const link of derived.projections.crossHostLinks) {
        expect(link.entryId).toBe(ids.get(link.serverLocalName));
      }
      return ids;
    };
    const r = await entriesOf(revision({}));
    expect(r.get("save")).toMatch(new RegExp(`^server:${PROGRAM_PATH}#save@b3:[0-9a-f]+$`));
    // Identical reachable code: identical ids.
    expect(await entriesOf(revision({}))).toEqual(r);
    // A changed root body: only that entry changes.
    const body = await entriesOf(revision({ save: "scale(value) + 1" }));
    expect(body.get("save")).not.toBe(r.get("save"));
    expect(body.get("load")).toBe(r.get("load"));
    expect(body.get("audit")).toBe(r.get("audit"));
    // A changed helper: every entry reaching it changes, the others keep their ids.
    const helper = await entriesOf(revision({ helper: "value * 3" }));
    expect(helper.get("save")).not.toBe(r.get("save"));
    expect(helper.get("load")).toBe(r.get("load"));
    expect(helper.get("audit")).toBe(r.get("audit"));
    const other = await entriesOf(revision({ other: "value + 1" }));
    expect(other.get("audit")).not.toBe(r.get("audit"));
    expect(other.get("save")).toBe(r.get("save"));
    expect(Object.values(digests)).toEqual([
      [],
      [`${PROGRAM_PATH}#save`],
      [`${PROGRAM_PATH}#save`],
      [`${PROGRAM_PATH}#audit`],
    ]);
  });

  it("derives separate host ownership for a helper shared by server and client code", async () => {
    const { derived } = await derive(`function label(value: number) { return "#" + value; }
export function save(value: number) { "use server"; return label(value); }
export function Panel() { return <b onClick={() => save(1)}>{label(2)}</b>; }
`);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(
      derived.projections.owners
        .filter((row) => row.localName === "label")
        .map((row) => row.projection),
    ).toEqual(["client", "server"]);
  });

  it("keeps a use-server module's unexported helpers on the server", async () => {
    const source = `"use server";
function helper(value: number) { return value + 1; }
export function run(value: number) { return helper(value); }
`;
    const { project, derived } = await derive(source);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(
      derived.projections.owners.map(({ localName, projection }) => [localName, projection]),
    ).toEqual([
      ["helper", "server"],
      ["run", "server"],
    ]);
    const manifest = projectionManifest(project, derived.projections, "server");
    expect(qualifyProjection(project, manifest, derived.projections)).toMatchObject({ ok: true });
    // Whole-module ownership reaches the same answer.
    const whole = await qualifyProgram(source, { projection: "server", entries: ["run"] });
    expect(whole.ok).toBe(true);
  });

  it("refuses a client reference to a server declaration without a cross-host row", async () => {
    const { project, derived } = await derive(DEFAULT_CLIENT_MODULE);
    if (!derived.ok) throw new Error("derivation refused");
    const manifest = {
      ...projectionManifest(project, derived.projections, "client"),
      crossHostLinks: [],
    };
    const linked = linkedViewOf(project, manifest);
    expect(linked).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ reason: "missing-binding", localName: "save" })],
    });
  });

  it("refuses cross-host rows on the server projection", async () => {
    const { project, derived } = await derive(DEFAULT_CLIENT_MODULE);
    if (!derived.ok) throw new Error("derivation refused");
    const serverManifest = projectionManifest(project, derived.projections, "server");
    const withLink: PartitionManifest = {
      ...serverManifest,
      crossHostLinks: [
        {
          localSlot: "cross-host:panel",
          importingModulePath: PROGRAM_PATH,
          localName: "Panel",
          serverPartitionId: "program-client",
          serverModulePath: PROGRAM_PATH,
          serverLocalName: "Panel",
          entryId: "client:Panel",
        },
      ],
    };
    // A server unit has no cross-host rows, so cold preparation refuses them before admission.
    const admitted = coldAdmit(project, withLink, { ...PROGRAM_SOURCE, ...PROGRAM_LINK });
    expect(admitted.ok).toBe(false);
    const diagnostics = admitted.ok ? [] : admitted.diagnostics;
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        reason: "unsupported-external-binding",
        localName: "Panel",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "cross-host", projection: "server" }),
        }),
      }),
    );
  });

  it("refuses a cross-host call during client module initialization", async () => {
    const source = `export function save(value: number) { "use server"; return value; }
export const initial = save(1);
`;
    const { project, derived } = await derive(source);
    if (!derived.ok) throw new Error("derivation refused");
    const manifest = projectionManifest(project, derived.projections, "client");
    const diagnostics = diagnosticsOf(qualifyProjection(project, manifest, derived.projections));
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        reason: "unsupported-external-binding",
        localName: "save",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "cross-host", phase: "module-initialization" }),
        }),
      }),
    );
  });

  it("admits a method call on a host call result during client module initialization", async () => {
    const { project, derived } =
      await derive(`const programId = new URLSearchParams(location.search).get("program") ?? "tool";
const keys = Object.entries({ a: 1 }).map(([key]) => key).join(",");
export function Panel() { return <b>{programId + keys}</b>; }
`);
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    expect(
      qualifyProjection(
        project,
        projectionManifest(project, derived.projections, "client"),
        derived.projections,
      ),
    ).toMatchObject({ ok: true });
  });

  describe("module-initialization cross-host reads follow initializer control flow", () => {
    /**
     * The client projection of a module whose initializer calls `selected`, which the body sets to
     * `risky` (calls the server function `save`) or `inert`. A refusal means the evaluator reached
     * `save` during initialization; an admission means it proved `risky` unreached.
     */
    async function qualifyInitializer(body: string) {
      const { project, derived } =
        await derive(`export function save(value: number) { "use server"; return value; }
function risky() { return save(1); }
function inert() { return 1; }
${body}
export function Panel() { return <b>{String(initialized)}</b>; }
`);
      if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
      return qualifyProjection(
        project,
        projectionManifest(project, derived.projections, "client"),
        derived.projections,
      );
    }
    const reachedSave = expect.objectContaining({
      reason: "unsupported-external-binding",
      localName: "save",
      repair: expect.objectContaining({
        params: expect.objectContaining({ kind: "cross-host", phase: "module-initialization" }),
      }),
    });

    it.each([
      [
        "a finally block after a completed try",
        "let selected = inert;\ntry { selected = inert; } finally { selected = risky; }\nconst initialized = selected();",
      ],
      [
        "a catch block reached by a throw",
        "let selected = inert;\ntry { throw 1; } catch { selected = risky; }\nconst initialized = selected();",
      ],
      [
        "a later for-of iteration",
        "let selected = inert;\nlet later = false;\nfor (const value of [1, 2]) { if (later) selected = risky; later = true; }\nconst initialized = selected();",
      ],
      [
        "a loop body stopped at break",
        "let selected = inert;\nwhile (true) { selected = risky; break; selected = inert; }\nconst initialized = selected();",
      ],
      [
        "a loop iteration stopped at continue",
        "let selected = inert;\nfor (const value of [1]) { selected = risky; continue; selected = inert; }\nconst initialized = selected();",
      ],
      [
        "the taken side of a short-circuit",
        "let selected = inert;\nconst taken = true && (selected = risky);\nconst initialized = selected();",
      ],
      [
        "an internal call cycle",
        "function first() { return second(); }\nfunction second() { save(1); return first(); }\nconst initialized = first();",
      ],
      [
        "a callable alias chain",
        "const alias = risky;\nconst selected = alias;\nconst initialized = selected();",
      ],
      [
        "a catch block of a try whose call may throw",
        "let selected = inert;\ntry { inert(); } catch { selected = risky; }\nconst initialized = selected();",
      ],
      [
        "an early return's value",
        "function pick(flag) { if (flag) return risky; return inert; }\nconst selected = pick(1 < 2);\nconst initialized = selected();",
      ],
      [
        "the state an early return leaves",
        "let selected = inert;\nfunction pick(flag) { if (flag) { selected = risky; return 1; } return 2; }\npick(1 < 2);\nconst initialized = selected();",
      ],
      [
        "a return inside a loop",
        "function find(xs) { for (const x of xs) { if (x) return risky; } return inert; }\nconst initialized = find(String(1))();",
      ],
      [
        "a switch whose clauses return",
        "function pick(k) { switch (k) { case 1: return risky; default: return inert; } }\nconst initialized = pick(1 < 2 ? 1 : 2)();",
      ],
      [
        "the state at a conditional break",
        "let selected = inert;\nfor (let i = 0; i < 3; i++) { selected = risky; if (i > 0) break; selected = inert; }\nconst initialized = selected();",
      ],
    ])("refuses a server call reached through %s", async (_label, body) => {
      expect(diagnosticsOf(await qualifyInitializer(body))).toContainEqual(reachedSave);
    });

    it.each([
      [
        "a catch block of a try that cannot throw",
        "let selected = inert;\ntry { selected = inert; } catch { selected = risky; }\nconst initialized = selected();",
      ],
      [
        "a for-of loop with no iterations",
        "let selected = inert;\nfor (const value of []) { selected = risky; }\nconst initialized = selected();",
      ],
      [
        "code after break",
        "let selected = inert;\nwhile (true) { break; selected = risky; }\nconst initialized = selected();",
      ],
      [
        "code after continue",
        "let selected = inert;\nfor (const value of [1]) { continue; selected = risky; }\nconst initialized = selected();",
      ],
      [
        "the skipped side of a short-circuit",
        "let selected = inert;\nconst skipped = false && (selected = risky);\nconst kept = true || (selected = risky);\nconst initialized = selected();",
      ],
      [
        "a callable alias chain that ends at an inert function",
        "const alias = inert;\nconst selected = alias;\nconst initialized = selected();\nconst unused = risky;",
      ],
      [
        "a branch a helper's early return guards against",
        "function pick(flag) { if (!flag) return 1; return 2; }\nconst picked = pick(1 < 2);\nconst initialized = inert();\nconst unused = risky;",
      ],
      [
        "a guard that throws",
        'function check(v) { if (!v) throw new Error("no"); return v; }\nconst checked = check(1 < 2);\nconst initialized = inert();\nconst unused = risky;',
      ],
      [
        "a loop a helper returns from",
        "function first(xs) { for (const x of xs) { if (x) return inert; } return inert; }\nconst initialized = first(String(1))();\nconst unused = risky;",
      ],
      [
        "a loop left by a conditional break",
        "let selected = inert;\nfor (let i = 0; i < 3; i++) { if (i > 1) break; selected = inert; }\nconst initialized = selected();\nconst unused = risky;",
      ],
    ])("admits a server call only in %s", async (_label, body) => {
      expect(await qualifyInitializer(body)).toMatchObject({ ok: true });
    });
  });

  it("refuses a partition that omits a declaration derived for its projection", async () => {
    const { project, derived } = await derive(`const state = { n: 0 };
const boot = (state.n = 5);
export function Panel() { return <b>{state.n}</b>; }
`);
    if (!derived.ok) throw new Error("derivation refused");
    const complete = projectionManifest(project, derived.projections, "client");
    const manifest = {
      ...complete,
      owned: complete.owned.filter((row) => row.localName !== "boot"),
    };
    const diagnostics = diagnosticsOf(qualifyProjection(project, manifest, derived.projections));
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "ownership-gap",
        localName: "boot",
        repair: expect.objectContaining({
          params: expect.objectContaining({ binding: "boot", projection: "client" }),
        }),
      }),
    ]);
  });

  it("derives both projections over one module set, so a cell has one owner", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "a.tsx",
          source: `import { conn } from "./b";
export function save() { "use server"; return conn.n; }`,
        },
        { path: "b.tsx", source: "export const conn = { n: 1 };" },
      ],
      VEHICLE,
    );
    const project: NfProjectEnvelope = {
      files: normalized.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(normalized.files),
    };
    const modules = ["a.tsx", "b.tsx"];
    const manifestFor = (
      projection: "client" | "server",
      ownedModules: readonly string[],
      names: readonly (readonly [string, string])[],
    ): PartitionManifest => ({
      partitionId: `program-${projection}`,
      projection,
      ownedModules: ownedModules.map((modulePath) => ({
        modulePath,
        moduleId: project.files.find((file) => file.path === modulePath)!.module.id,
      })),
      owned: names.map(([modulePath, localName]) => {
        const declaration = project.files
          .find((file) => file.path === modulePath)!
          .module.children.find((node) => declarationLocalNames(node).includes(localName))!;
        return {
          modulePath,
          localName,
          nodeId: declaration.id,
          cellKind: declaration.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
        };
      }),
      entries: [],
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: [],
      crossHostLinks: [],
    });
    const derived = deriveNfProjectionsCold({
      project,
      interpretedModulePaths: modules,
      serverPartitionId: "program-server",
    });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    const qualify = async (manifest: PartitionManifest) =>
      qualifyPartition(project, manifest, { modules, projections: derived.projections });

    const server = await qualify(
      manifestFor("server", modules, [
        ["a.tsx", "save"],
        ["b.tsx", "conn"],
      ]),
    );
    expect(server.ok).toBe(true);
    // A client partition over only b.tsx would derive `conn` as client; over the
    // program's module set it is server-owned, and the narrowed module set refuses. The admitted
    // view holds its own modules only, so the refusal is the module gap itself.
    const client = diagnosticsOf(
      await qualify(manifestFor("client", ["b.tsx"], [["b.tsx", "conn"]])),
    );
    expect(client).toEqual([
      expect.objectContaining({ reason: "ownership-gap", modulePath: "a.tsx" }),
    ]);
  });

  it("refuses a cross-host row whose entry id is not the canonical server entry", async () => {
    const { project, derived } = await derive(DEFAULT_CLIENT_MODULE);
    if (!derived.ok) throw new Error("derivation refused");
    const complete = projectionManifest(project, derived.projections, "client");
    const manifest: PartitionManifest = {
      ...complete,
      crossHostLinks: complete.crossHostLinks!.map((link) => ({
        ...link,
        entryId: "server:other",
      })),
    };
    const diagnostics = diagnosticsOf(qualifyProjection(project, manifest, derived.projections));
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "unsupported-external-binding",
        localName: "save",
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "cross-host", projection: "client" }),
        }),
      }),
    ]);
  });
});

describe("Program inline server functions", () => {
  const INLINE_MODULE = `import { remove } from "karst/db";
export function Panel(props: { rowId: string }) {
  return <button onClick={() => (async (id: string) => { "use server"; await remove({ collection: "projects", id }); return id; })(props.rowId)}>x</button>;
}
`;

  async function viewOf(source: string) {
    const authored = await projectOf(source);
    const view = programInlineServerView(authored.files, MODULES);
    if (!view.ok) throw new Error(JSON.stringify(view.diagnostics));
    const project: NfProjectEnvelope = { ...authored, files: view.files };
    const graph = nfDeclarationGraphCold({
      project,
      interpretedModulePaths: MODULES,
      serverPartitionId: "program-server",
    });
    if (!graph.ok) throw new Error(JSON.stringify(graph.diagnostics));
    const derived = deriveNfProjections(graph.graph, { serverPartitionId: "program-server" });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    expect(
      deriveNfProjectionsCold({
        project,
        interpretedModulePaths: MODULES,
        serverPartitionId: "program-server",
      }),
    ).toEqual({ ok: true, projections: derived.projections });
    return { authored, project, projections: derived.projections };
  }

  /** The projection's manifest with every import of the module offered as an environment row. */
  function withEnvironment(
    project: NfProjectEnvelope,
    manifest: PartitionManifest,
  ): PartitionManifest {
    const file = project.files.find((candidate) => candidate.path === PROGRAM_PATH)!;
    return {
      ...manifest,
      environment: file.imports
        .filter((binding) => !isProjectSpecifier(binding.specifier))
        .map((binding) => ({
          localSlot: `environment:${binding.local}`,
          importingModulePath: PROGRAM_PATH,
          localName: binding.local,
          specifier: binding.specifier,
          importedName: binding.imported,
          bindingClass: "capability" as const,
        })),
    };
  }

  it("leaves a module without inline sites as the identical object", async () => {
    const authored = await projectOf(DEFAULT_CLIENT_MODULE);
    const view = programInlineServerView(authored.files, MODULES);
    expect(view.ok && view.files[0]).toBe(authored.files[0]);
  });

  /** The kinds in `node`'s subtree, an Ident with its name. */
  const spelled = (node: NormNode): string[] => [
    node.kind === "Ident" ? `Ident:${node.atoms[0]}` : node.kind,
    ...node.children.flatMap(spelled),
  ];

  it("replaces each site with a reference to one appended reserved server function", async () => {
    const { authored, project, projections } = await viewOf(INLINE_MODULE);
    const before = authored.files.find((file) => file.path === PROGRAM_PATH)!.module;
    const after = project.files.find((file) => file.path === PROGRAM_PATH)!.module;
    const appended = after.children.at(-1)!;
    expect(appended.kind).toBe("FuncDecl");
    expect(appended.atoms).toEqual([
      expect.stringMatching(/^\$karstInline_[0-9a-f]{32}$/u),
      "server",
      "async",
    ]);
    expect(after.children).toHaveLength(before.children.length + 1);
    // The import is untouched; the component holds the reference, not the body.
    expect(after.children[0]).toBe(before.children[0]);
    expect(spelled(after.children[1]!)).toContain(`Ident:${appended.atoms[0]}`);
    expect(spelled(after.children[1]!)).not.toContain("InlineServerFunction");
    expect(spelled(after.children[1]!)).not.toContain("Ident:remove");
    expect(after.children[1]!.id).not.toBe(before.children[1]!.id);
    expect(projections.owners.map(({ localName, projection }) => [localName, projection])).toEqual([
      [appended.atoms[0], "server"],
      ["Panel", "client"],
    ]);
    expect(projections.crossHostLinks).toEqual([
      expect.objectContaining({
        localName: appended.atoms[0],
        entryId: projections.serverEntries[0]!.entryId,
      }),
    ]);
  });

  it("binds the site's capability import on the server projection only", async () => {
    const { project, projections } = await viewOf(INLINE_MODULE);
    const environmentOf = (projection: "client" | "server") => {
      const linked = linkedViewOf(
        project,
        withEnvironment(project, projectionManifest(project, projections, projection)),
      );
      if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics));
      return linked.view.bindings
        .filter((binding) => binding.kind === "environment")
        .map((binding) => binding.from.localName);
    };
    expect(environmentOf("client")).toEqual([]);
    expect(environmentOf("server")).toEqual(["remove"]);
  });

  it("qualifies both projections, including an awaiting async site body", async () => {
    const { project, projections } = await viewOf(INLINE_MODULE);
    for (const projection of ["client", "server"] as const) {
      const linked = linkedViewOf(
        project,
        withEnvironment(project, projectionManifest(project, projections, projection)),
      );
      if (!linked.ok) throw new Error(JSON.stringify(linked.diagnostics));
      const manifest = {
        ...projectionManifest(project, projections, projection),
        environment: withEnvironment(
          project,
          projectionManifest(project, projections, projection),
        ).environment.filter((row) =>
          linked.view.bindings.some(
            (binding) => binding.kind === "environment" && binding.slot === row.localSlot,
          ),
        ),
      };
      expect(qualifyProjection(project, manifest, projections)).toMatchObject({
        ok: true,
        execution: { projection },
      });
    }
  });

  it("refuses an authored binding that spells a site's reserved name, not other spellings", async () => {
    // A site inside a Router declaration refuses too (program-assembly.test.ts).
    const { project } = await viewOf(INLINE_MODULE);
    const name = project.files.find((file) => file.path === PROGRAM_PATH)!.module.children.at(-1)!
      .atoms[0]!;
    const viewed = async (extra: string) =>
      programInlineServerView((await projectOf(`${INLINE_MODULE}${extra}`)).files, MODULES);
    const refused = [
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "duplicate-binding",
        localName: name,
        repair: expect.objectContaining({
          params: expect.objectContaining({ replacement: "rename-binding" }),
        }),
      }),
    ];
    for (const binding of [
      `export const ${name} = 1;\n`,
      `export function shadow(${name}: number) { return ${name}; }\n`,
      `export function local() { const ${name} = 2; return ${name}; }\n`,
    ]) {
      const result = await viewed(binding);
      expect(result.ok ? [] : result.diagnostics).toEqual(refused);
    }
    const imported = programInlineServerView(
      (
        await projectOf(
          `import { store as ${name} } from "./app";\n${INLINE_MODULE}export function read() { return ${name}.count; }\n`,
        )
      ).files,
      MODULES,
    );
    expect(imported.ok ? [] : imported.diagnostics).toEqual(refused);
    // Object keys, strings and attribute names bind nothing.
    for (const spelling of [
      `export const keys = { ${name}: 1 };\n`,
      `export const text = "${name}";\n`,
      `export function Tagged() { return <b data-${name}="x" title="${name}" />; }\n`,
    ]) {
      expect((await viewed(spelling)).ok).toBe(true);
    }
  });

  it("gives identical sites in one module one function", async () => {
    const site = '(async (id: string) => { "use server"; return id; })';
    const { project } = await viewOf(`export function Panel(props: { rowId: string }) {
  return <p><button onClick={() => ${site}(props.rowId)}>a</button><button onClick={() => ${site}(props.rowId)}>b</button></p>;
}
`);
    const module = project.files.find((file) => file.path === PROGRAM_PATH)!.module;
    const appended = module.children.filter((child) => child.atoms[0]?.startsWith("$karstInline_"));
    expect(appended).toHaveLength(1);
    expect(
      spelled(module.children[0]!).filter((entry) => entry === `Ident:${appended[0]!.atoms[0]}`),
    ).toHaveLength(2);
  });

  it.each([
    ["async", ["async"]],
    ["synchronous", []],
  ] as const)(
    "names the function of a content-addressed %s site by the site's id",
    (_label, atoms) => {
      // `makeNode` assigns the content id normalize and the codec assign.
      const body = makeNode("Block", [], [makeNode("Return", [], [makeNode("NumLit", ["1"], [])])]);
      const site = makeNode("InlineServerFunction", atoms, [
        makeNode("ParamList", [], []),
        makeNode("Missing", [], []),
        body,
        makeNode("Missing", [], []),
      ]);
      const module = makeNode("Module", [], [makeNode("ExprStmt", [], [site])]);
      const result = programInlineServerView(
        [{ path: PROGRAM_PATH, module, imports: [] }],
        MODULES,
      );
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const viewed = result.files[0]!.module;
      const appended = viewed.children.at(-1)!;
      const name = programInlineServerBindingNameOf(site.id)!;
      expect(appended).toMatchObject({ kind: "FuncDecl", atoms: [name, "server", ...atoms] });
      expect(appended.children).toEqual([...site.children, makeNode("Missing", [], [])]);
      expect(viewed.children[0]).toEqual(makeNode("ExprStmt", [], [makeNode("Ident", [name], [])]));

      // Types are part of the site's identity even though declaration metadata is excluded.
      const missing = makeNode("Missing", [], []);
      const typedSite = makeNode("InlineServerFunction", atoms, [
        makeNode("ParamList", [], []),
        makeNode("TypeAnn", [], [makeNode("TypeKeyword", ["number"], [])]),
        body,
        makeNode("TypeParams", [], [makeNode("TypeParam", ["T"], [missing, missing])]),
      ]);
      const typedResult = programInlineServerView(
        [
          {
            path: PROGRAM_PATH,
            imports: [],
            module: makeNode("Module", [], [makeNode("ExprStmt", [], [typedSite])]),
          },
        ],
        MODULES,
      );
      if (!typedResult.ok) throw new Error(JSON.stringify(typedResult.diagnostics));
      expect(typedResult.files[0]!.module.children.at(-1)!.atoms[0]).toBe(
        programInlineServerBindingNameOf(typedSite.id),
      );
      expect(programInlineServerBindingNameOf(typedSite.id)).not.toBe(name);
    },
  );

  it("refuses a site under a core action declaration with the site's id", async () => {
    const site = node("InlineServerFunction", ["async"], functionFields(block()));
    const declaration = node(
      "CoreActionDecl",
      ["save"],
      [node("Call", [], [node("Ident", ["action"]), node("Missing"), site])],
      true,
    );
    const module = node("Module", [], [declaration]);
    const result = programInlineServerView([{ path: PROGRAM_PATH, module, imports: [] }], MODULES);
    expect(result.ok ? [] : result.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-server-form",
        modulePath: PROGRAM_PATH,
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "InlineServerFunction", nodeId: site.id }),
        }),
      }),
    ]);
  });

  it.each([
    [
      "in a component body",
      'export function Panel() { const rows = query(async (id: string) => { "use server"; return id; }, "rows"); return <p>{String(rows.key)}</p>; }',
    ],
    [
      "at module level",
      'const rows = query(async (id: string) => { "use server"; return id; }, "rows"); export function Panel() { return <p>{String(rows.key)}</p>; }',
    ],
  ])(
    "makes a Router query's inline source %s a site the query reads by reference",
    async (_label, body) => {
      const { project, projections } = await viewOf(
        `import { query } from "@solidjs/router"; ${body}\n`,
      );
      const appended = project.files
        .find((file) => file.path === PROGRAM_PATH)!
        .module.children.filter((child) => child.atoms[0]?.startsWith("$karstInline_"));
      expect(appended).toHaveLength(1);
      // The client reaches the source through one cross-host link; the server owns the function.
      expect(projections.crossHostLinks).toHaveLength(1);
      expect(projections.owners.filter((row) => row.projection === "server")).toHaveLength(1);
    },
  );

  it("gives a nested site its own reserved function, reached from the outer one on the server", async () => {
    const { project, projections } = await viewOf(`export function Panel(props: { rowId: string }) {
  return <button onClick={() => (async (id: string) => { "use server"; const inner = async (n: string) => { "use server"; return n.length; }; return await inner(id); })(props.rowId)}>x</button>;
}
`);
    const appended = project.files
      .find((file) => file.path === PROGRAM_PATH)!
      .module.children.filter((child) => child.atoms[0]?.startsWith("$karstInline_"));
    expect(appended).toHaveLength(2);
    // Only the outer site is a client reference; the inner one is server-to-server.
    expect(projections.crossHostLinks).toHaveLength(1);
    expect(projections.owners.filter((row) => row.projection === "server")).toHaveLength(2);
    for (const projection of ["client", "server"] as const) {
      const manifest = projectionManifest(project, projections, projection);
      expect(qualifyProjection(project, manifest, projections)).toMatchObject({ ok: true });
    }
  });
});

describe("Program JSX compiler-confidence refusals", () => {
  const refusals = async (source: string) =>
    diagnosticsOf(await qualifyProgram(source)).map((d) => [
      d.repair.params["kind"],
      d.repair.params["binding"],
      d.repair.params["replacement"],
    ]);

  it("refuses a never-reassigned let the compiler bakes and the evaluator does not", async () => {
    expect(
      await refusals(
        `export function View() { let label = "a"; return <b class={label}>{label}</b>; }`,
      ),
    ).toEqual([
      // Both positions are the same content-addressed Ident: one diagnostic.
      ["jsx-let-confidence", "label", "declare-with-const"],
    ]);
    // Reassigned, it is dynamic to both; `const` is baked by both.
    expect(
      await qualifyProgram(
        `export function View() { let label = "a"; label = label + "b"; return <b class={label}>{label}</b>; }`,
      ),
    ).toMatchObject({ ok: true });
    expect(
      await qualifyProgram(
        `export function View() { const label = "a"; return <b class={label}>{label}</b>; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("judges each member of a split class object as the compiler does", async () => {
    // The object is dynamic to both models as a whole, but it splits per key:
    // the compiler bakes the confident truthy `on` into the static class, so a
    // never-reassigned let refuses at that member.
    expect(
      await refusals(
        `export function View(props: { y: string }) { let flag = true; return <b class={{ on: flag, live: props.y }} />; }`,
      ),
    ).toEqual([["jsx-let-confidence", "flag", "declare-with-const"]]);
    expect(
      await refusals(
        `export function View(props: { y: string }) { let flag = true; return <b class={["x", { on: flag, live: props.y }]} />; }`,
      ),
    ).toEqual([["jsx-let-confidence", "flag", "declare-with-const"]]);
    expect(
      await qualifyProgram(
        `export function View(props: { y: string }) { const flag = true; return <b class={{ on: flag, live: props.y }} />; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  // rc.9 mis-splices a style object whose split members precede a computed
  // one: `{color: c(), [k]: "x", width: w()}` compiles to `style(el, {color: c()})`.
  it.each([
    [`{ color: c(), [k]: "x", width: c() }`],
    [`{ a: c(), b: c(), [k]: "x", d: c() }`],
    [`{ a: c(), [k]: "x", [j]: "y" }`],
  ])("refuses the style member order %s the compiler mis-splices", async (style) => {
    expect(
      await refusals(
        `export function View(props: { c: () => string; k: string; j: string }) {
  const { c, k, j } = props;
  return <p style={${style}} />;
}`,
      ),
    ).toEqual([["jsx-style-computed-order", "", "move-computed-style-keys-first"]]);
  });

  it.each([
    [`{ [k]: "x", a: c(), b: c() }`],
    [`{ a: c(), [k]: "x" }`],
    // Inlined members leave the split first: `a` is template text here.
    [`{ a: "1", [k]: "x", b: c() }`],
    [`{ a: c(), b: c() }`],
  ])("qualifies the style member order %s the compiler splits exactly", async (style) => {
    expect(
      await qualifyProgram(
        `export function View(props: { c: () => string; k: string }) {
  const { c, k } = props;
  return <p style={${style}} />;
}`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("qualifies a style object with a spread member, which the compiler never splits", async () => {
    const source = `export function View(props: { c: () => string; w: () => string; base: object }) {
  const { c, w, base } = props;
  return <p style={{ color: c(), ...base, width: w() }} />;
}`;
    expect(await qualifyProgram(source)).toMatchObject({ ok: true });
  });

  it("refuses an empty key in a split class object", async () => {
    expect(
      await refusals(
        `export function View(props: { on: () => boolean }) { return <p class={{ "": props.on() }} />; }`,
      ),
    ).toEqual([["jsx-class-empty-key", "", "name-class-key"]]);
    // A whole class value (a key with a space) is not split.
    expect(
      await qualifyProgram(
        `export function View(props: { on: () => boolean }) { return <p class={{ "a b": props.on(), "": true }} />; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses a const read before its declaration, which the compiler deopts", async () => {
    expect(
      await refusals(
        `export function View() { return <b title={TITLE}>{TITLE}</b>; }
const TITLE = "t";`,
      ),
    ).toEqual([["jsx-source-order-confidence", "TITLE", "declare-before-use"]]);
    expect(
      await qualifyProgram(
        `const TITLE = "t";
export function View() { return <b title={TITLE}>{TITLE}</b>; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("admits a whole-expression namespace member read, which the compiler and the evaluator keep static", async () => {
    expect(
      await qualifyProgram(
        `import * as labels from "label-kit";
export function View() { return <b title={labels.title} class={labels.cls} style={labels.style}>{labels["body"]}</b>; }`,
      ),
    ).toMatchObject({ ok: true });
    // Inside a larger expression both the compiler and the evaluator read it dynamically.
    expect(
      await qualifyProgram(
        `import * as labels from "label-kit";
export function View() { return <b title={labels.title + "!"}>{labels.count + 1}</b>; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  // Forms `@solidjs/babel-plugin` bakes through `evaluate()` that the evaluator
  // renders dynamically: each refuses with the form it starts at.
  it.each([
    ["an unshadowed String() call in an attribute", `<input value={String(MAX)} />`, "String"],
    ["an unshadowed String() call in a child", `<p>a{String(MAX)}b</p>`, "String"],
    ["a listed global function", `<p title={encodeURIComponent("a b")} />`, "encodeURIComponent"],
    ["a Math member call", `<p title={Math.max(1, MAX)} />`, "Math.max"],
    ["a method call on a number literal", `<p>{(1234.5).toLocaleString()}</p>`, "toLocaleString"],
    ["a member read on a string literal", `<p>{"abc".length + MAX}</p>`, "length"],
    ["an || decided by its left side", `<p>{"x" || props.y}</p>`, "||"],
    ["an && decided by its left side", `<p title={0 && props.y} />`, "&&"],
    ["a conditional decided by its test", `<p title={true ? "x" : props.y} />`, "?:"],
    // Babel evaluates a destructured binding to its whole initializer object.
    ["a destructured const in class", `<p class={PAIR} />`, "PAIR"],
  ])("refuses %s as a compiler fold", async (_label, jsx, binding) => {
    expect(
      await refusals(
        `const MAX = 5;
const { PAIR } = { PAIR: "p" };
export function View(props: { y: string }) { return ${jsx}; }`,
      ),
    ).toEqual([["jsx-compiler-fold", binding, "inline-literal"]]);
  });

  it("refuses an object constant referenced twice, which the compiler deopts", async () => {
    expect(
      await refusals(
        `const LOOK = { color: "red" };
export function View() { return <p style={LOOK}><b style={LOOK} /></p>; }`,
      ),
    ).toEqual([["jsx-compiler-deopt", "LOOK", "inline-literal"]]);
    expect(
      await qualifyProgram(
        `const LOOK = { color: "red" };
export function View() { return <p style={LOOK} />; }`,
      ),
    ).toMatchObject({ ok: true });
  });

  it("counts a parameter default as a read, as the compiler does", async () => {
    // Babel counts `LOOK` in `look = LOOK` among the binding's references, so the object deopts.
    expect(
      await refusals(
        `const LOOK = { color: "red" };
function pick(look = LOOK) { return look; }
export function View() { return <p style={LOOK}>{pick().color}</p>; }`,
      ),
    ).toEqual([["jsx-compiler-deopt", "LOOK", "inline-literal"]]);
  });

  it("admits the forms both models agree on", async () => {
    // Math.random is excluded from folding; a shadowed String is a local call;
    // `void` and a non-string result are not baked; a falsy child is inserted.
    expect(
      await qualifyProgram(
        `const MAX = 5;
export function View(props: { y: string }) {
  const String = (value: number) => "n" + value;
  return <p title={Math.random() > 1 ? "a" : "b"} data-x={void props.y}>{String(MAX)}{0}{MAX}{"x" || MAX}</p>;
}`,
      ),
    ).toMatchObject({ ok: true });
  });
});

describe("Program JSX condition refusals", () => {
  it.each([
    {
      label: "a memoized condition nested in a conditional branch",
      body: "{store.count ? store.count > 1 && <b /> : null}",
      kind: "jsx-condition-in-conditional-branch",
    },
    {
      label: "a memoized && condition under ||",
      body: `{(store.count && <b />) || "none"}`,
      kind: "jsx-and-condition-under-or",
    },
  ])("refuses $label", async ({ body, kind }) => {
    const diagnostics = diagnosticsOf(
      await qualifyProgram(
        `import { store } from "./app";
export function View() { return <div>${body}</div>; }`,
        { live: ["store"] },
      ),
    );
    expect(diagnostics).toEqual([
      expect.objectContaining({
        reason: "unsupported-construct",
        repair: expect.objectContaining({ params: expect.objectContaining({ kind }) }),
      }),
    ]);
  });

  it("admits the forms the refusal message names", async () => {
    // KST_EXECUTION_PROFILE_UNSUPPORTED names these rewrites (coded-diagnostic-rows.ts): an inner
    // condition as `<Show>`, a `? :` chain as `<Switch>`/`<Match>`, `a && <X /> || c` as `a ? <X /> : c`.
    for (const body of [
      "{store.count ? <Show when={store.count > 1}><b /></Show> : null}",
      "<Switch fallback={<p />}><Match when={store.count > 1}><b /></Match><Match when={store.count}><i /></Match></Switch>",
      `{store.count ? <b /> : "none"}`,
    ]) {
      expect(
        await qualifyProgram(
          `import { Match, Show, Switch } from "solid-js";
import { store } from "./app";
export function View() { return <div>${body}</div>; }`,
          { live: ["store"] },
        ),
      ).toMatchObject({ ok: true });
    }
    for (const body of [
      "{store.count ? (store.count > 1 && <b />) : null}",
      "{store.count > 1 ? <b /> : store.count ? <i /> : null}",
    ]) {
      expect(
        diagnosticsOf(
          await qualifyProgram(
            `import { store } from "./app";
export function View() { return <div>${body}</div>; }`,
            { live: ["store"] },
          ),
        ),
      ).toEqual([
        expect.objectContaining({
          repair: expect.objectContaining({
            params: expect.objectContaining({ kind: "jsx-condition-in-conditional-branch" }),
          }),
        }),
      ]);
    }
  });

  it("admits a namespace-member condition the compiler does not memoize; a shadowing local refuses", async () => {
    // `@solidjs/babel-plugin` rc.21: a whole `ns.flag` on `import * as ns` is not dynamic, so
    // `ns.flag && <i /> || <b />` and the inner `ns.flag ? … : …` take no memo. A local `ns`
    // is dynamic: the inner condition memoizes (`_$memo(() => !!ns.flag)`), which refuses.
    const imports = `import * as ns from "kit";\nimport { c } from "kit2";\n`;
    const andUnderOr = "{ns.flag && <i /> || <b />}";
    const inBranch = "{c() ? (ns.flag ? <i /> : <b />) : null}";
    for (const body of [andUnderOr, inBranch]) {
      expect(
        await qualifyProgram(`${imports}export function View() { return <div>${body}</div>; }`),
      ).toMatchObject({ ok: true });
    }
    for (const [body, kind] of [
      [andUnderOr, "jsx-and-condition-under-or"],
      [inBranch, "jsx-condition-in-conditional-branch"],
    ] as const) {
      for (const view of [
        `export function View() { const ns = { flag: c() }; return <div>${body}</div>; }`,
        `export function view(ns: { flag: boolean }) { return <div>${body}</div>; }`,
      ]) {
        expect(diagnosticsOf(await qualifyProgram(`${imports}${view}`))).toEqual([
          expect.objectContaining({
            repair: expect.objectContaining({ params: expect.objectContaining({ kind }) }),
          }),
        ]);
      }
    }
  });

  it("classifies a root PropRead by the component's props form", async () => {
    // `props.n` is a member read (dynamic), so the nested memo refuses; a
    // destructured `n` is a bare local (static), so there is no memo at all.
    const annotated = diagnosticsOf(
      await qualifyProgram(
        "export function View(props: { n: number }) { return <div>{props.n ? props.n > 1 && <b /> : null}</div>; }",
      ),
    );
    expect(annotated).toEqual([
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({ kind: "jsx-condition-in-conditional-branch" }),
        }),
      }),
    ]);
    const destructured = await qualifyProgram(
      "export function View({ n }: { n: number }) { return <div>{n ? n > 1 && <b /> : null}</div>; }",
    );
    expect(destructured.ok).toBe(true);
  });
});

// ── Covered-fill coverage exemption scope ───────────────────────────────────

describe("issuer coverage exemption", () => {
  const covered = async (
    source: string,
    options: {
      readonly projection?: "client" | "server";
      readonly sourceOwner?: "project" | "program";
    } = {},
  ) => {
    const c = await prepareIssuerCase([{ path: PROGRAM_PATH, source }], {
      projection: options.projection ?? "client",
      sourceOwner: options.sourceOwner ?? "program",
    });
    if (!c.ok) throw new Error(JSON.stringify(c.diagnostics));
    const moduleId = c.prepared.units.get(PROGRAM_PATH)!.unit.moduleId;
    return { c, moduleId };
  };
  const coverageOf = (
    moduleId: string,
    freeExpressions: readonly string[] = [],
  ): NfTemplateFillCoverageV1 => ({
    kind: "covered-template-fill",
    moduleId,
    freeExpressions,
  });
  const kindsOf = (result: {
    readonly ok: boolean;
    readonly diagnostics?: readonly NfDiagnostic[];
  }) =>
    result.ok
      ? []
      : (result.diagnostics ?? []).map((row) => row.repair.params["kind"] ?? row.reason);

  // A relaxed syntax refusal (JSX confidence) the covered fill's preparation already discharged.
  const BAKED_LET =
    'export function View() { let label = "a"; return <b class={label}>{label}</b>; }';

  it("skips only the relaxed syntax checks of exactly the covered program module NF", async () => {
    const { c, moduleId } = await covered(BAKED_LET);
    expect(kindsOf(issuerOf(c))).toEqual(["jsx-let-confidence"]);
    const exempt = issuerOf(c, undefined, () => coverageOf(moduleId));
    expect(exempt.ok).toBe(true);
  });

  it("keeps cross-module checks for a covered module", async () => {
    const { c, moduleId } = await covered(
      `${BAKED_LET}\nexport const initial = (() => { while (true) {} })();`,
    );
    expect(kindsOf(issuerOf(c, undefined, () => coverageOf(moduleId)))).toEqual([
      "unbounded-initializer-loop",
    ]);
  });

  it("does not exempt a strict module", async () => {
    const { c, moduleId } = await covered(
      '"use server"; "use strict-profile"; export function f(x: { a: number }) { x.a = 1; return x.a; }',
      { projection: "server" },
    );
    const refused = kindsOf(issuerOf(c));
    expect(refused).toEqual(["frozen-input-mutation"]);
    expect(kindsOf(issuerOf(c, undefined, () => coverageOf(moduleId)))).toEqual(refused);
  });

  it("does not exempt a fill with a free expression or other module NF", async () => {
    const { c, moduleId } = await covered(BAKED_LET);
    // `Buffer`: a Node global normalization admits that the client table lacks.
    const free = await covered(`${BAKED_LET}\nexport function Free() { return Buffer; }`);
    // A free expression voids the fill's coverage.
    expect(kindsOf(issuerOf(c, undefined, () => coverageOf(moduleId, [moduleId])))).toEqual([
      "jsx-let-confidence",
    ]);
    // Evidence for the covered output does not cover a module whose NF also holds a free expression.
    expect(kindsOf(issuerOf(free.c, undefined, () => coverageOf(moduleId)))).toEqual([
      "jsx-let-confidence",
      "unknown-global",
    ]);
  });

  it("gives an application module no exemption", async () => {
    const { c, moduleId } = await covered(BAKED_LET, { sourceOwner: "project" });
    expect(kindsOf(issuerOf(c, undefined, () => coverageOf(moduleId)))).toEqual([
      "jsx-let-confidence",
    ]);
  });

  // By change, carried facts were qualified without an exemption: a request whose coverage exempts
  // a carried unit, or whose predecessor state holds an exempt unit, is declined; an exemption of a
  // changed unit goes by change. Each step equals cold.
  it("declines by-change qualification only when a carried unit or the predecessor is exempt", async () => {
    const caseOf = async (helper: number, program = BAKED_LET) => {
      const c = await prepareIssuerCase(
        [
          { path: PROGRAM_PATH, source: program },
          { path: "helper.ts", source: `export const helper = ${helper};` },
        ],
        { projection: "client", sourceOwner: "program" },
      );
      if (!c.ok) throw new Error(JSON.stringify(c.diagnostics));
      return c;
    };
    const first = await caseOf(1);
    const moduleId = first.prepared.units.get(PROGRAM_PATH)!.unit.moduleId;
    const covering = (path: string) => (path === PROGRAM_PATH ? coverageOf(moduleId) : undefined);
    const outcome = (result: ReturnType<typeof issuerOf>) =>
      result.ok ? result.execution.executionId : kindsOf(result);
    // The program module is carried and exempt under this request: declined.
    const plain = issuerOf(first);
    expect(plain.ok).toBe(false);
    const second = successorCase(first, await caseOf(2));
    const carried = counting(() => issuerOf(second, plain.state, covering));
    expect(carried.calls("nf.issuer-qualification.by-change-declined")).toBe(1);
    expect(carried.value.ok).toBe(true);
    expect(outcome(carried.value)).toEqual(outcome(issuerOf(second, undefined, covering)));
    // The predecessor state holds the exempt unit: declined again.
    const third = successorCase(second, await caseOf(3));
    const afterExempt = counting(() => issuerOf(third, carried.value.state, covering));
    expect(afterExempt.calls("nf.issuer-qualification.by-change-declined")).toBe(1);
    expect(outcome(afterExempt.value)).toEqual(outcome(issuerOf(third, undefined, covering)));
    // Coverage that exempts no carried unit: by change.
    const fourth = successorCase(third, await caseOf(4));
    const thirdState = issuerOf(third).state;
    const byChange = counting(() => issuerOf(fourth, thirdState, () => undefined));
    expect(byChange.calls("nf.issuer-qualification.by-change-declined")).toBe(0);
    expect(byChange.calls("nf.issuer-compose.units")).toBe(1);
    expect(outcome(byChange.value)).toEqual(outcome(issuerOf(fourth)));
    // The changed program module is exempt: by change, and its state is exempt.
    const fifth = successorCase(fourth, await caseOf(4, BAKED_LET.replace('"a"', '"b"')));
    const fifthId = fifth.prepared.units.get(PROGRAM_PATH)!.unit.moduleId;
    const coveringFifth = (path: string) =>
      path === PROGRAM_PATH ? coverageOf(fifthId) : undefined;
    const changedExempt = counting(() => issuerOf(fifth, byChange.value.state, coveringFifth));
    expect(changedExempt.calls("nf.issuer-qualification.by-change-declined")).toBe(0);
    expect(changedExempt.value.ok).toBe(true);
    expect(outcome(changedExempt.value)).toEqual(
      outcome(issuerOf(fifth, undefined, coveringFifth)),
    );
    const sixth = successorCase(fifth, await caseOf(5, BAKED_LET.replace('"a"', '"b"')));
    const afterChangedExempt = counting(() => issuerOf(sixth, changedExempt.value.state));
    expect(afterChangedExempt.calls("nf.issuer-qualification.by-change-declined")).toBe(1);
    expect(outcome(afterChangedExempt.value)).toEqual(outcome(issuerOf(sixth)));
  });
});

describe("application compiled-server modules (client interpreted, server ESM)", () => {
  it("gives the server NF record none of a compiled-server module's code; a client call links to the ESM image", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "page.tsx",
          source: `import { fmt } from "./lib";
const only = (value: string) => value + "!";
const both = (value: string) => "<" + value + ">";
async function save(value: string): Promise<string> { "use server"; return fmt(only(both(value))); }
export function App() { return <button onClick={() => save(both("a"))}>s</button>; }
`,
        },
        {
          path: "lib.ts",
          source: `export function fmt(value: string): string { return value; }\n`,
        },
      ],
      VEHICLE,
    );
    const project = {
      files: normalized.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(normalized.files),
    };
    const input = {
      project,
      interpretedModulePaths: ["lib.ts", "page.tsx"],
      serverPartitionId: "nf",
      compiledServerLinks: true,
    };
    const owners = (projections: NfProjections) =>
      projections.owners.map((row) => `${row.projection}:${row.modulePath}#${row.localName}`);

    const split = deriveNfProjectionsCold({
      ...input,
      compiledServerModules: new Set(["page.tsx"]),
    });
    if (!split.ok) throw new Error(JSON.stringify(split.diagnostics));
    // `save`, `only` and `fmt` run in the ESM image: no owner and no client cell. `both` is also a
    // client cell, since client code reaches it.
    expect(owners(split.projections)).toEqual(["client:page.tsx#App", "client:page.tsx#both"]);
    expect(split.projections.serverEntries).toEqual([]);
    expect(split.projections.crossHostLinks).toEqual([
      expect.objectContaining({
        importingModulePath: "page.tsx",
        localName: "save",
        serverModulePath: "page.tsx",
        entryId: "esm:page.tsx#save",
      }),
    ]);

    // Interpreted on both hosts, the same code is the server NF record's.
    const interpreted = deriveNfProjectionsCold(input);
    if (!interpreted.ok) throw new Error(JSON.stringify(interpreted.diagnostics));
    expect(owners(interpreted.projections)).toEqual(
      expect.arrayContaining(["server:lib.ts#fmt", "server:page.tsx#only", "server:page.tsx#save"]),
    );
    expect(interpreted.projections.crossHostLinks[0]!.entryId).toMatch(/^server:page\.tsx#save@/u);
  });

  it("never makes compiled code an interpreted server function calls a client seed", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "tools.ts",
          source: `export function secret(): string { return "S3CRET-" + String(42); }\n`,
        },
        {
          path: "audit.ts",
          source: `import { secret } from "./tools";\nexport async function audit(): Promise<string> { "use server"; return secret(); }\n`,
        },
        {
          path: "page.tsx",
          source: `import { audit } from "./audit";\nexport function App() { return <button onClick={() => audit()}>a</button>; }\n`,
        },
      ],
      VEHICLE,
    );
    const project = {
      files: normalized.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: projectExportRowsV1(normalized.files),
    };
    const derived = deriveNfProjectionsCold({
      project,
      interpretedModulePaths: ["audit.ts", "page.tsx", "tools.ts"],
      serverPartitionId: "nf",
      compiledServerLinks: true,
      compiledServerModules: new Set(["page.tsx", "tools.ts"]),
    });
    if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
    // `audit` runs interpreted and binds `secret` externally (the ESM image's `tools.js`).
    expect(
      derived.projections.owners.map(
        (row) => `${row.projection}:${row.modulePath}#${row.localName}`,
      ),
    ).toEqual(["server:audit.ts#audit", "client:page.tsx#App"]);
  });
});

/**
 * Melty Karts' array destructuring assignments, reduced: `CharacterSelectionSystem.tsx` writes a
 * signal pair into module `let`s inside module-scope `createMemo`s, and `Track.ts` swaps two
 * array elements in a class constructor that module initialization runs.
 */
describe("Melty Karts destructuring assignment sites", () => {
  const PERLIN = `class PerlinNoise2D {
  perm = [];
  constructor(seed = 0) {
    const p = [];
    for (let i = 0; i < 256; i++) p[i] = i;
    let n = seed;
    for (let i = 255; i > 0; i--) {
      n = (n * 1103515245 + 12345) & 0x7fffffff;
      const j = n % (i + 1);
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }
}`;
  const signalSite = (name: string, value: string) => `  createMemo(() => {
    let set${name}: (value: string) => void;
    [${name}Ref, set${name}] = createSignal<string | undefined>(undefined);
    Promise.resolve("${value}").then(set${name});
  });`;
  const SOURCE = `import { createMemo, createSignal } from "solid-js";
let meltyRef: (() => string | undefined) | undefined;
let cubeyRef: (() => string | undefined) | undefined;
let solidLogoRef: (() => string | undefined) | undefined;
if (typeof window !== "undefined") {
${signalSite("melty", "melty")}
${signalSite("cubey", "cubey")}
${signalSite("solidLogo", "solid-logo")}
}
${PERLIN}
export const groundNoise = new PerlinNoise2D(54321);
export function models() { return [meltyRef?.(), cubeyRef?.(), solidLogoRef?.()]; }
export function perm() { return groundNoise.perm; }
`;

  it("admits and runs as natively", async () => {
    expect(await qualifyProgram(SOURCE)).toMatchObject({ ok: true });
    const createSignal = (initial: unknown) => {
      let current = initial;
      return [() => current, (next: unknown) => void (current = next)];
    };
    const harness = await relaxedHarness(SOURCE, {
      createMemo: (run: () => unknown) => run(),
      createSignal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.invoke("models")).toEqual(["melty", "cubey", "solid-logo"]);
    // oxlint-disable-next-line no-new-func -- the reference side of a differential test
    const native = new Function(`"use strict"; ${PERLIN} return new PerlinNoise2D(54321).perm;`)();
    expect(harness.invoke("perm")).toEqual(native);
  });
});
