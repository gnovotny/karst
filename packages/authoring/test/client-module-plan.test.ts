// A module's plan input record is exactly as precise as its plan: an edit elsewhere that cannot
// change a module's plan leaves its record equal, so its retained contribution is reused; and the
// interpreted client transport built per module from those records, warm or cold, equals the
// compiled lane input's.
import { isDeepStrictEqual } from "node:util";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  clientModulePlanV1,
  interpretedClientTransportDifferenceV1,
  interpretedClientTransportOfLaneInputV1,
  resolveClientEntry,
  type ClientModulePlanInputV1,
  type ClientModulePlanV1,
} from "@karst/client-compiler";
import { entityStatementFromNorm, type NormProject, type ProjectSource } from "@karst/nf-transform";
import {
  collectInlineServerFunctionSites,
  moduleStatements,
  nfQueryReadSiteV1,
  type NfQueryReadRowV1,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { interpreterModuleView } from "../../client-compiler/src/compile/application-interpreter";
import {
  InterpretedClientContributionsV1,
  interpretedClientPlanInputsV1,
  type InterpretedClientTransportInputV1,
} from "../../client-compiler/src/compile/interpreted-client-transport";
import { interpretedQueryReadRowsOfModuleV1 } from "../../client-compiler/src/compile/interpreted-query-read-rows";
import { HEAVY_APP, HEAVY_ROW } from "../../../tools/visual-editor-fixtures.mjs";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import {
  admittedNativeClientInput,
  interpretedClientTransportOfAttemptV1,
} from "../src/client-revision-core";
import {
  deriveNativeRouterTreeFromWitness,
  nativeRouterWitnessOwnerKindV1,
} from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";

/** The live-edit work-counter project: per page a server, action, island, helper and page module. */
function liveEditSources(pages: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let i = 0; i < pages; i++) {
    files[`src/ops${i}.ts`] =
      `import { GET } from "@solidjs/web/server-functions";\nexport async function save${i}(id: string): Promise<boolean> { "use server"; return id.length > ${i}; }\n` +
      `export const load${i} = GET(async (key: string): Promise<string> => { "use server"; return key + "-value ${i}"; });\n`;
    files[`src/action${i}.ts`] =
      `import { action } from "@solidjs/router";\nimport { save${i} } from "./ops${i}";\nexport const act${i} = action(save${i}, "act${i}");\n`;
    files[`src/button${i}.tsx`] =
      `import { useAction } from "@solidjs/router";\nimport { createSignal } from "solid-js";\nimport { act${i} } from "./action${i}";\n\n` +
      `export function Button${i}() {\n  const run = useAction(act${i});\n  const [n, setN] = createSignal(0);\n` +
      `  return <button id="button${i}" onClick={() => { setN(n() + 1); void run("a"); }}>{"button ${i} " + n()}</button>;\n}\n`;
    files[`src/format${i}.ts`] =
      `export function heading${i}(label: string): string { return "title " + label; }\n`;
    files[`src/page${i}.tsx`] =
      `import { query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\nimport { load${i} } from "./ops${i}";\n` +
      `import { heading${i} } from "./format${i}";\nimport { Button${i} } from "./button${i}";\n\nconst q${i} = query(load${i}, "q${i}");\n\n` +
      `export function Page${i}() {\n  const value = createMemo(() => q${i}("k"));\n  return (\n    <article id="page${i}">\n` +
      `      <h1 id="title${i}">{heading${i}("${i}")}</h1>\n      <p id="value${i}">{value()}</p>\n      <Button${i} />\n    </article>\n  );\n}\n`;
  }
  files["src/app.tsx"] =
    `import { createRouter, type RouteSectionProps } from "@solidjs/router";\n` +
    Array.from({ length: pages }, (_, i) => `import { Page${i} } from "./page${i}";\n`).join("") +
    `\nexport function Shell(props: RouteSectionProps) {\n  return <div id="shell">{props.children}</div>;\n}\n\n` +
    `const Router = createRouter({ routes: [{ component: Shell, children: [\n` +
    Array.from({ length: pages }, (_, i) => `  { path: "/p${i}", component: Page${i} },\n`).join(
      "",
    ) +
    `] }] });\n\nexport default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n`;
  return files;
}

/** The live-edit project under file routes: a page config, a match filter and a mixed route file. */
function liveEditFileRouteSources(pages: number): Record<string, string> {
  const base = liveEditSources(pages);
  const files: Record<string, string> = {};
  for (let i = 0; i < pages; i++) {
    for (const kind of ["ops", "action", "button", "format"]) {
      const path = `src/${kind}${i}.${kind === "button" ? "tsx" : "ts"}`;
      files[path] = base[path]!;
    }
    const page = base[`src/page${i}.tsx`]!.replaceAll('from "./', 'from "../../').replace(
      `export function Page${i}`,
      `export default function Page${i}`,
    );
    files[`src/routes/s0/p${i}.tsx`] =
      i === 0 ? `${page}\nexport const route = { info: { rev: "route0" } };\n` : page;
  }
  files["src/routes/s0.tsx"] =
    `export default function Section0(props: { children?: unknown }) {\n  return <section>{props.children}</section>;\n}\n`;
  files["src/shell.tsx"] =
    `export function Shell(props: { children?: unknown }) {\n  return <div id="shell">{props.children}</div>;\n}\n`;
  files["src/filters.ts"] =
    `const allowed: string[] = ["1", "2"];\nexport function accepted(value: string): boolean { return allowed.includes(value); }\n`;
  files["src/routes/s0/item/[id].tsx"] =
    `import { useParams } from "@solidjs/router";\nimport { accepted } from "../../../filters";\n\nexport const route = { matchFilters: { id: accepted } };\n\n` +
    `export default function Item() {\n  const params = useParams();\n  return <h1>{"item " + params.id}</h1>;\n}\n`;
  files["src/routes/s0/m0.tsx"] =
    `import { create } from "karst/db";\nexport async function POST(event: { request: Request }) {\n  const body = await event.request.json() as { name: string };\n` +
    `  await create({ collection: "hits", data: { name: body.name } });\n  return { saved: body.name };\n}\n` +
    `export default function Mixed0() { return <section>{"mixed 0"}</section>; }\n`;
  files["src/router.ts"] =
    `import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\n` +
    `export const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n`;
  files["src/app.tsx"] =
    `import { Router } from "./router";\nimport { Shell } from "./shell";\n\n` +
    `export default function App() {\n  return <Router>{(props) => <Shell>{props.children}</Shell>}</Router>;\n}\n`;
  return files;
}

/** The write-ops project: `tools/visual-editor-fixtures.mjs`, with a directive server function beside module state. */
function writeOpsSources(): Record<string, string> {
  return {
    "src/app.tsx": HEAVY_APP,
    "src/row.tsx": HEAVY_ROW,
    "src/server-op.ts": `const startedAt = Date.now();\nexport async function serverOp() {\n  "use server";\n  return startedAt + 0;\n}\n`,
  };
}

/**
 * Every form of a component read: two identical reads (one hash-consed node, two census uses), a
 * value-role read and an optional call. `extra` adds top-level statements after the component.
 */
function readFormsSources(extra = ""): Record<string, string> {
  return {
    "src/ops.ts":
      `import { GET } from "@solidjs/web/server-functions";\nexport const load = GET(async (key: string): Promise<string> => { "use server"; return key; });\n` +
      `export const total = GET(async (): Promise<string> => { "use server"; return "3"; });\n`,
    "src/app.tsx":
      `import { createRouter, query } from "@solidjs/router";\nimport { createMemo } from "solid-js";\n` +
      `import { load, total } from "./ops";\n\nconst tasks = query(load, "tasks");\nconst count = query(total, "count");\n\n` +
      `export function Board() {\n  const first = createMemo(() => tasks("k"));\n  const second = createMemo(() => tasks("k"));\n` +
      `  const sum = createMemo(count);\n  const optional = createMemo(() => tasks?.("k"));\n` +
      `  return <p>{first()}{second()}{sum()}{optional()}</p>;\n}\n${extra}\n` +
      `const Router = createRouter({ routes: [{ path: "/", component: Board }] });\n` +
      `export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n`,
  };
}

const pathOf = (slot: string): string => slot.slice(0, slot.lastIndexOf("#"));

/** A collection module: its entity statement leaves the client. */
const SCHEMA_MODULE =
  'import { collection } from "karst/db";\nexport const Note = collection("note", { body: { type: "text" } });\n';

/**
 * One revision's derivation and its complete lane input (`admittedNativeClientInput`). `name`
 * scopes the project; `activation` pins its references, so two activations of one source give
 * every server reference a different id.
 */
async function laneOf(
  name: string,
  files: Record<string, string>,
  routing: RoutingConfigurationV1 | undefined,
  activation = name,
) {
  const sources: ProjectSource = Object.entries(files).map(([path, source]) => ({ path, source }));
  const derived = await deriveProject(sources, {
    routing,
    artifactPins: { programId: `program:${name}`, activationId: `activation:${activation}` },
    projectScope: `project:${name}`,
  });
  const project: NormProject = {
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
  };
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(derived, {
    sessionId: name,
    walEpoch: "client-module-plan-v1",
    seq: 0,
    projectId: `npr2_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  // Every entity statement of the project, as the provider admits them.
  const admittedEntityNames = project.files
    .flatMap((file) =>
      moduleStatements(file.nf).flatMap((node) => {
        const entity = entityStatementFromNorm(node);
        return entity === null ? [] : [entity.name];
      }),
    )
    .sort();
  const admitted = await admittedNativeClientInput({
    project,
    projectId: `project:${name}`,
    authoredSiteRoster,
    preferredModule: "src/app.tsx",
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    ...(derived.nativeRouterActions === undefined
      ? {}
      : { nativeRouterActions: derived.nativeRouterActions }),
    admittedEntityNames,
  });
  return { derived, project, authoredSiteRoster, routing, admittedEntityNames, admitted };
}

type Lane = Awaited<ReturnType<typeof laneOf>>;

/**
 * The edit's transport input from one revision's rows, as the server attempt supplies them: its
 * witness, references and actions, the Router tree derived from that witness and the assembled
 * data operations. `override` forges one of them.
 */
function attemptInputOf(
  lane: Lane,
  override: Partial<Parameters<typeof interpretedClientTransportOfAttemptV1>[0]> = {},
): Parameters<typeof interpretedClientTransportOfAttemptV1>[0] {
  const witness = lane.derived.nativeSolidDataCompileWitness!;
  return {
    project: lane.project,
    serverOnlyPaths: [],
    routing: lane.routing,
    authoredSiteRoster: lane.authoredSiteRoster,
    witness,
    admittedServerReferences: lane.derived.nativeServerReferences!,
    nativeRouterActions: lane.derived.nativeRouterActions!,
    nativeRouterTree: deriveNativeRouterTreeFromWitness({
      witness,
      ...(nativeRouterWitnessOwnerKindV1(witness) === "generated-root"
        ? {
            generatedRootEntrySlot: resolveClientEntry(lane.project, "src/app.tsx", lane.routing)
              .slot,
          }
        : {}),
    }),
    nativeSolidDataOperations: lane.admitted.nativeSolidDataOperations!,
    admittedEntityNames: lane.admittedEntityNames,
    ...override,
  };
}

function attemptTransportOf(
  lane: Lane,
  override: Partial<Parameters<typeof interpretedClientTransportOfAttemptV1>[0]> = {},
) {
  return interpretedClientTransportOfAttemptV1(attemptInputOf(lane, override));
}

/** Each client module's plan input record of one revision, as the edit's transport builds them. */
function recordsOf(lane: Lane): ReadonlyMap<string, ClientModulePlanInputV1> {
  const input = attemptInputOf(lane);
  return interpretedClientPlanInputsV1({
    ...input,
    census: input.witness.census,
  } satisfies InterpretedClientTransportInputV1);
}

/** A record with its module entered by path, NF id and import manifest: what retention compares. */
function recordKey(record: ClientModulePlanInputV1) {
  return { ...record, file: [record.file.path, record.file.nf.id, record.file.imports] };
}

/** A plan without its NF nodes: every field the transport and the compiled lane read of it. */
function planView(plan: ClientModulePlanV1) {
  return {
    ...plan,
    declarations: plan.declarations.map(({ node: _node, ...row }) => row),
  };
}

/** Runs `run` with the work sink counting the contribution counters. */
async function countingContributions<T>(
  run: () => Promise<T>,
): Promise<{ value: T; derived: number; reused: number }> {
  const slot = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = slot.__karstWorkSinkV1;
  const counts = { derived: 0, reused: 0 };
  slot.__karstWorkSinkV1 = {
    span: () => undefined,
    mark: () => undefined,
    count: (name: string, amount = 1) => {
      if (name === "client-revision.interpreted-transport.contribution.derived")
        counts.derived += amount;
      if (name === "client-revision.interpreted-transport.contribution.reused")
        counts.reused += amount;
    },
  };
  try {
    return { value: await run(), ...counts };
  } finally {
    slot.__karstWorkSinkV1 = previous;
  }
}

const replace =
  (path: string, from: string, to: string) =>
  (files: Record<string, string>): Record<string, string> => {
    if (!files[path]!.includes(from)) throw new Error(`edit misses ${path}: ${from}`);
    return { ...files, [path]: files[path]!.replace(from, to) };
  };

describe("a module's plan input record is exactly as precise as its plan", () => {
  // Two revisions of one project with an edit of one module, under different activations: every
  // server reference id differs. Every other module's record is equal, and equal records plan
  // equally.
  test.each([
    ["helper body", "src/format0.ts", '"title " + label', '"heading " + label'],
    ["server function body", "src/ops0.ts", "id.length > 0", "id.length > 10"],
  ] as const)("%s", async (_name, path, from, to) => {
    const files = liveEditSources(2);
    const before = await laneOf("precision", files, undefined, "before");
    const after = await laneOf("precision", replace(path, from, to)(files), undefined, "after");
    expect(after.derived.nativeServerReferences!.references[0]!.serverReferenceId).not.toBe(
      before.derived.nativeServerReferences!.references[0]!.serverReferenceId,
    );
    const left = recordsOf(before);
    const right = recordsOf(after);
    expect([...right.keys()]).toEqual([...left.keys()]);
    let equal = 0;
    for (const [module, record] of left) {
      const other = right.get(module)!;
      const same = isDeepStrictEqual(recordKey(record), recordKey(other));
      if (module !== path) expect(same, module).toBe(true);
      if (!same) continue;
      equal += 1;
      expect(planView(clientModulePlanV1(other)), module).toEqual(
        planView(clientModulePlanV1(record)),
      );
    }
    expect(equal).toBe(left.size - 1);
  });

  test("a module whose import target changes placement gets a different record and plan", async () => {
    const files = liveEditSources(1);
    const before = recordsOf(await laneOf("placement", files, undefined));
    // A function holding a dynamic import is a slot body: its importers bind it in the wrap.
    const after = recordsOf(
      await laneOf(
        "placement",
        replace(
          "src/format0.ts",
          'return "title " + label;',
          'void import("./button0");\n  return "title " + label;',
        )(files),
        undefined,
      ),
    );
    const page = "src/page0.tsx";
    expect(after.get(page)!.file.nf.id).toBe(before.get(page)!.file.nf.id);
    expect(isDeepStrictEqual(recordKey(after.get(page)!), recordKey(before.get(page)!))).toBe(
      false,
    );
    const placementOf = (records: ReadonlyMap<string, ClientModulePlanInputV1>) =>
      records
        .get(page)!
        .resolvedImports.flatMap((row) => row.exports)
        .find((row) => row.authored === "heading0")?.targetPlacement;
    expect([placementOf(before), placementOf(after)]).toEqual(["scope", "call"]);
    const remapOf = (records: ReadonlyMap<string, ClientModulePlanInputV1>) => {
      const plan = clientModulePlanV1(records.get(page)!);
      return [plan.fileRemap.has("heading0"), plan.wrapRemap.has("heading0")];
    };
    expect([remapOf(before), remapOf(after)]).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});

/** The live-edit project after each edit of a walk: every edit kind an interpreted edit takes. */
function liveEditWalk(): readonly (readonly [string, Record<string, string>])[] {
  const base: Record<string, string> = { ...liveEditSources(2), "src/schema.ts": SCHEMA_MODULE };
  const steps: [string, Record<string, string>][] = [];
  let current = base;
  const step = (name: string, edit: (files: Record<string, string>) => Record<string, string>) => {
    current = edit({ ...current });
    steps.push([name, current]);
  };
  steps.push(["opening", current]);
  step("body", replace("src/page0.tsx", "<article", '<article data-edit="1"'));
  step(
    "new declaration",
    replace(
      "src/page0.tsx",
      "\nexport function Page0",
      '\nconst extra0 = "extra";\nexport function Page0',
    ),
  );
  step(
    "new server call",
    replace(
      "src/button0.tsx",
      'import { act0 } from "./action0";',
      'import { act0 } from "./action0";\nimport { load0 } from "./ops0";',
    ),
  );
  step(
    "server call use",
    replace("src/button0.tsx", 'void run("a");', 'void run("a"); void load0("b");'),
  );
  step("helper body", replace("src/format0.ts", '"title " + label', '"heading " + label'));
  step("server function", replace("src/ops0.ts", "id.length > 0", "id.length > 10"));
  step("query", replace("src/page0.tsx", '"q0"', '"q0-renamed"'));
  step("action", replace("src/action0.ts", '"act0"', '"act0-renamed"'));
  step("inline server function", (files) => ({
    ...files,
    "src/format1.ts":
      files["src/format1.ts"]! +
      'export async function stamp1(): Promise<string> { "use server"; return "now"; }\n',
  }));
  step("inline server call", (files) =>
    replace(
      "src/page1.tsx",
      'import { heading1 } from "./format1";',
      'import { heading1, stamp1 } from "./format1";',
    )(
      replace(
        "src/page1.tsx",
        '<h1 id="title1">',
        '<h1 id="title1" onClick={() => void stamp1()}>',
      )(files),
    ),
  );
  // The caller is unchanged; the reference it called is retired, so its record changes.
  step("retired reference", replace("src/format1.ts", '{ "use server"; return', "{ return"));
  // The census row of page0's query moves from ops0's load0 to ops1's load1: ops0 is unchanged.
  step("census source", (files) =>
    replace(
      "src/page0.tsx",
      'import { load0 } from "./ops0";',
      'import { load1 } from "./ops1";',
    )(replace("src/page0.tsx", "query(load0,", "query(load1,")(files)),
  );
  step("component query", (files) => ({
    ...files,
    "src/page1.tsx": files["src/page1.tsx"]!.replace(
      'const value = createMemo(() => q1("k"));',
      'const local = query(load1, "local1");\n  const value = createMemo(() => q1("k") + local("k"));',
    ),
  }));
  step("entity", replace("src/schema.ts", '"note"', '"memo"'));
  step("page", (files) => ({
    ...files,
    "src/page2.tsx":
      'export function Page2() {\n  return <article id="page2">{"page 2"}</article>;\n}\n',
    "src/app.tsx": files["src/app.tsx"]!.replace(
      'import { Page0 } from "./page0";',
      'import { Page0 } from "./page0";\nimport { Page2 } from "./page2";',
    ).replace(
      '  { path: "/p0", component: Page0 },',
      '  { path: "/p0", component: Page0 },\n  { path: "/p2", component: Page2 },',
    ),
  }));
  step("route", replace("src/app.tsx", '"/p1"', '"/renamed"'));
  return steps;
}

/** The file-routes project after each edit of a short walk. */
function fileRouteWalk(): readonly (readonly [string, Record<string, string>])[] {
  let current = liveEditFileRouteSources(2);
  const steps: [string, Record<string, string>][] = [["opening", current]];
  for (const [name, edit] of [
    ["page body", replace("src/routes/s0/p1.tsx", "<article", '<article data-edit="1"')],
    ["route config", replace("src/routes/s0/p0.tsx", '"route0"', '"route0-2"')],
    ["mixed route handler", replace("src/routes/s0/m0.tsx", "saved: body.name", "saved: 1")],
    ["helper body", replace("src/filters.ts", '"2"]', '"2", "3"]')],
  ] as const) {
    current = edit(current);
    steps.push([name, current]);
  }
  return steps;
}

describe("the interpreted client transport without the lane input equals the lane input's", () => {
  test.each([
    ["live-edit", liveEditSources(2), undefined],
    [
      "live-edit-file-routes",
      liveEditFileRouteSources(2),
      { directory: "src/routes", pages: "files" } as const,
    ],
    ["write-ops", writeOpsSources(), undefined],
  ] as const)("%s", async (name, files, routing) => {
    const lane = await laneOf(name, files, routing);
    const projected = interpretedClientTransportOfLaneInputV1(lane.admitted.revision);
    const built = await attemptTransportOf(lane);
    expect(interpretedClientTransportDifferenceV1(built, projected)).toBeUndefined();
    expect(built.declarations).toEqual(projected.declarations);
  });

  // Each step's transport, from the contributions retained over the walk, equals the lane's
  // transport of that step's revision, derived cold.
  async function walkRetained(
    name: string,
    walk: readonly (readonly [string, Record<string, string>])[],
    routing: RoutingConfigurationV1 | undefined,
  ) {
    const contributions = new InterpretedClientContributionsV1();
    const derived = new Map<string, number>();
    const transports: Awaited<ReturnType<typeof attemptTransportOf>>[] = [];
    for (const [step, files] of walk) {
      const lane = await laneOf(name, files, routing, `${name}-${step}`);
      const projected = interpretedClientTransportOfLaneInputV1(lane.admitted.revision);
      const counted = await countingContributions(() =>
        attemptTransportOf(lane, { contributions }),
      );
      expect(
        interpretedClientTransportDifferenceV1(counted.value, projected),
        step,
      ).toBeUndefined();
      expect(counted.derived + counted.reused, step).toBe(recordsOf(lane).size);
      derived.set(step, counted.derived);
      transports.push(counted.value);
    }
    return { derived, transports };
  }

  test("over an edit walk, with retained contributions", async () => {
    const walk = liveEditWalk();
    const { derived, transports } = await walkRetained("walk", walk, undefined);
    const kinds = new Set<string>();
    for (const built of transports) {
      for (const row of built.declarations) {
        if (row.admittedServerUses?.length) kinds.add("operation use");
        if (row.nativeRouterQueryUses?.length) kinds.add("query use");
        if (row.nativeRouterQueryStub !== undefined) kinds.add("query stub");
        if (row.admittedServerStub !== undefined)
          kinds.add(
            "actionProjectionId" in row.admittedServerStub.binding ? "action" : "operation",
          );
      }
      if (built.recordNames.size > 0) kinds.add("record names");
    }
    // The walk compares every kind of transport row.
    expect([...kinds].sort()).toEqual([
      "action",
      "operation",
      "operation use",
      "query stub",
      "query use",
      "record names",
    ]);
    // An edit derives the edited module's contribution and those whose records it changes.
    expect(Object.fromEntries(derived)).toMatchObject({
      body: 1,
      "helper body": 1,
      "server function": 1,
      // format1 and its unchanged caller page1.
      "retired reference": 2,
      // page0 and ops0, whose census source left.
      "census source": 2,
    });
  });

  test("over a file-routes edit walk, with retained contributions", async () => {
    const { derived } = await walkRetained("file-walk", fileRouteWalk(), {
      directory: "src/routes",
      pages: "files",
    });
    expect(derived.get("page body")).toBe(1);
    expect(derived.get("helper body")).toBe(1);
  });

  // The kept checks of the edit's transport, each reached by a forged row no source produces.
  test("refuses a witness of another project, an unplanned preload owner and a lost action vehicle", async () => {
    const lane = await laneOf("forged", liveEditSources(2), undefined);
    const other = await laneOf("forged-other", liveEditWalk()[1]![1], undefined);
    // P1/P2: the witness's compile project is not the current project (KST_COMPILE_WITNESS_INVALID).
    await expect(
      attemptTransportOf(lane, { witness: other.derived.nativeSolidDataCompileWitness! }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "identity-mismatch" },
    });
    await expect(
      attemptTransportOf(lane, { witness: { ...lane.derived.nativeSolidDataCompileWitness! } }),
    ).rejects.toMatchObject({
      code: "KST_COMPILE_WITNESS_INVALID",
      params: { reason: "malformed-admission" },
    });
    // L23: a Router preload owner its module does not plan.
    const witness = lane.derived.nativeSolidDataCompileWitness!;
    const tree = deriveNativeRouterTreeFromWitness({ witness });
    const preload = tree.emission.preloadCalls[0];
    const forgedTree = {
      ...tree,
      emission: {
        ...tree.emission,
        preloadCalls: [
          {
            ...(preload ?? {
              queryUseSiteId: "use:forged",
              queryId: "query:forged",
              queryVersion: "v",
              queryModulePath: "src/page0.tsx",
              queryExportName: "q0",
              sourceUse: {
                path: "src/app.tsx",
                start: 0,
                end: 0,
                role: "call" as const,
                occurrencePath: "root",
              },
              arguments: [],
            }),
            ownerSlot: "src/app.tsx#Unplanned" as const,
          },
        ],
      },
    };
    await expect(attemptTransportOf(lane, { nativeRouterTree: forgedTree })).rejects.toThrow(
      "has no emitted declaration",
    );
    // L16a: a managed action root whose occurrence names no action declaration.
    const actions = lane.derived.nativeRouterActions!;
    expect(actions.roots.length).toBeGreaterThan(0);
    await expect(
      attemptTransportOf(lane, {
        nativeRouterActions: {
          ...actions,
          roots: actions.roots.map((root, index) =>
            index === 0 ? { ...root, declarationOccurrencePath: "root.999" } : root,
          ),
        },
      }),
    ).rejects.toThrow("lost its exact declaration vehicle");
  });

  // L16b: two equal inline action sources in one module share one NF declaration id, so a join by
  // it cannot tell their references apart; the planner checks that each root names the reference
  // of its own literal source.
  test("refuses an action root that names the other equal literal source's reference", async () => {
    const lane = await laneOf(
      "literal-sources",
      {
        ...liveEditSources(1),
        "src/inline0.ts":
          'import { action } from "@solidjs/router";\n' +
          'export const a1 = action(async (id: string) => { "use server"; return id; }, "a1");\n' +
          'export const a2 = action(async (id: string) => { "use server"; return id; }, "a2");\n',
      },
      undefined,
    );
    const actions = lane.derived.nativeRouterActions!;
    const roots = actions.roots.filter((root) => root.modulePath === "src/inline0.ts");
    expect(roots.map((root) => root.sourceKind)).toEqual(["inline", "inline"]);
    expect(roots[0]!.sourceDeclarationId).toBe(roots[1]!.sourceDeclarationId);
    await expect(attemptTransportOf(lane)).resolves.toBeDefined();
    const swapped = new Map([
      [roots[0]!.serverReferenceId, roots[1]!.serverReferenceId],
      [roots[1]!.serverReferenceId, roots[0]!.serverReferenceId],
    ]);
    await expect(
      attemptTransportOf(lane, {
        nativeRouterActions: {
          ...actions,
          roots: actions.roots.map((root) =>
            swapped.has(root.serverReferenceId)
              ? { ...root, serverReferenceId: swapped.get(root.serverReferenceId)! }
              : root,
          ),
        },
      }),
    ).rejects.toThrow("does not name its literal source's reference");
  });
});

describe("the interpreted client's query read rows", () => {
  /** Each read row of a transport with its owner module, by use-site id. */
  const rowsOf = (transport: { readonly reads?: ReadonlyMap<string, readonly unknown[]> }) =>
    [...(transport.reads ?? [])]
      .flatMap(([path, rows]) => rows.map((row) => ({ path, row })))
      .sort((left, right) =>
        (left.row as { queryUseSiteId: string }).queryUseSiteId <
        (right.row as { queryUseSiteId: string }).queryUseSiteId
          ? -1
          : 1,
      );

  test.each([
    ["live-edit", liveEditSources(2)],
    ["read forms", readFormsSources()],
  ] as const)(
    "%s: equal the compiled lane's active-key delivery, at its read plans' occurrences",
    async (name, files) => {
      const lane = await laneOf(`rows-${name}`, files, undefined);
      const revision = lane.admitted.revision;
      const plans = new Map(
        revision.managedQueryReads!.map((plan) => [plan.queryUseSiteId, plan] as const),
      );
      // The compiled lane's rows: `deriveNativeActiveKeyDelivery` joined to its read plans.
      const expected = revision.nativeActiveKeyDelivery!.reads.map((read) => {
        const plan = plans.get(read.queryUseSiteId)!;
        return {
          path: pathOf(plan.ownerSlot),
          row: {
            queryUseSiteId: read.queryUseSiteId,
            occurrencePath: plan.sourceUse.occurrencePath,
            queryId: read.queryId,
            contract: JSON.parse(JSON.stringify(plan.contract)),
            delivery: {
              settlement: read.settlement,
              activeLeafRouteIds: read.activeLeafRouteIds,
            },
          },
        };
      });
      expect(expected.length).toBe(name === "read forms" ? 4 : 2);
      expect(rowsOf(await attemptTransportOf(lane))).toEqual(
        expected.sort((left, right) =>
          left.row.queryUseSiteId < right.row.queryUseSiteId ? -1 : 1,
        ),
      );
      // The read forms' rows: two identical reads at two positions, a value role, an optional call.
      if (name === "read forms") {
        const nf = lane.project.files.find((file) => file.path === "src/app.tsx")!.nf;
        expect(
          expected.map(({ row }) => nfQueryReadSiteV1(nf, row.occurrencePath)?.argument ?? "call"),
        ).toContain(0);
        expect(new Set(expected.map(({ row }) => row.occurrencePath)).size).toBe(4);
      }
    },
  );

  test("a route edit in another module changes a page's rows, its module unchanged; the edit's rows equal the lane's", async () => {
    const steps = new Map(liveEditWalk());
    const before = steps.get("page")!;
    const after = steps.get("route")!;
    expect(after["src/page1.tsx"]).toBe(before["src/page1.tsx"]);
    const rows: (readonly NfQueryReadRowV1[])[] = [];
    for (const [name, files] of [
      ["before", before],
      ["after", after],
    ] as const) {
      const lane = await laneOf(`route-rows-${name}`, files, undefined);
      const built = await attemptTransportOf(lane);
      expect(
        interpretedClientTransportDifferenceV1(
          built,
          interpretedClientTransportOfLaneInputV1(lane.admitted.revision),
        ),
      ).toBeUndefined();
      rows.push(built.reads!.get("src/page1.tsx")!);
    }
    const [was, now] = [rows[0]!, rows[1]!];
    expect(now.map((row) => row.queryUseSiteId)).toEqual(was.map((row) => row.queryUseSiteId));
    expect(now[0]!.delivery.activeLeafRouteIds).not.toEqual(was[0]!.delivery.activeLeafRouteIds);
  });

  test("a row names its read in the client view at its census path; one through a lowered inline server site is dropped", async () => {
    // The compiled lane refuses an optional-call read in a component that also holds an inline
    // server site (KST_MALFORMED_WIRE_INPUT), so the site sits in a sibling component.
    const files = readFormsSources(
      'export function Stamp() {\n  const stamp = async () => { "use server"; return String(Math.max(1, 2)); };\n  return <button onClick={() => void stamp()}>stamp</button>;\n}\n',
    );
    const lane = await laneOf("rows-inline-view", files, undefined);
    const rows = (await attemptTransportOf(lane)).reads!.get("src/app.tsx")!;
    expect(rows).toHaveLength(4);
    const file = lane.project.files.find((row) => row.path === "src/app.tsx")!;
    const view = interpreterModuleView(
      { path: file.path, module: file.nf, imports: file.imports },
      { client: "interpreter", interpreterProfile: "relaxed" },
    );
    // The view lowered the inline site and appended its function.
    expect(view).not.toBe(file.nf);
    expect(interpretedQueryReadRowsOfModuleV1(rows, view)).toBe(rows);
    // A row naming the `Math.max(1, 2)` call inside the lowered body: a call in a component in the
    // authored module, but the view replaced the body with a reference.
    const site = collectInlineServerFunctionSites(file.nf, file.path)[0]!;
    const inside = (path: readonly number[]): readonly number[] | undefined => {
      let node = file.nf;
      for (const index of path) node = node.children[index]!;
      if (node.kind === "Call" && path.length > site.nodePath.length) return path;
      for (let index = 0; index < node.children.length; index += 1) {
        const found = inside([...path, index]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const forged = { ...rows[0]!, occurrencePath: `root.${inside(site.nodePath)!.join(".")}` };
    expect(nfQueryReadSiteV1(file.nf, forged.occurrencePath)).toBeDefined();
    expect(interpretedQueryReadRowsOfModuleV1([...rows, forged], view)).toEqual(rows);
  });
});
