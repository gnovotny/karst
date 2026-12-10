import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
/**
 * Gate accept → durable version artifact + activation. Publication is
 * pure: one route per export, `v` = NF merkle root. New artifacts emit
 * native ESM / interp handlers and `residue: []`. Publisher uses the same
 * optional hook seam the `activationRecorder` uses: publish artifact →
 * recordActivation → WalEntry.substrateTxn. Absent hooks = V0, byte-identical.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { describe, expect, test } from "vitest";
import { PUBLIC_ENVIRONMENT_READ } from "@karst/nf-core/public-environment";

import { explain } from "../../authoring-surface/src/explain";
import {
  decode,
  RELAXED_PROFILE_ID,
  relaxedAmbientTable,
  type AdmissionConfigurationV1,
  type EntityStatement,
  type NfExecutionProfile,
  type NfUnitV1,
  type NormNode,
} from "@karst/nf-core";
import {
  admitPreviewArtifact,
  ModuleExecutor,
  releaseImageIdOfArtifact,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  entityContentIdsFromArtifact,
  type VersionArtifact,
} from "@karst/app-host";
import {
  issuedServerRecordOf,
  serverInterpreterEnvironmentModulePath,
  type IssuedServerRecord,
} from "@karst/app-host/publication";
import { AUTHOR_IMPORTABLE_NAMED_EXPORTS } from "@karst/nf-transform/project";

import { derive } from "../src/module";
import { deriveProject } from "../src/project-derive";
import { deriveApplicationExecutionPlan, deriveServerPartitionPlan } from "../src/nf-partition";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import {
  buildPartitionedVersionArtifact,
  BOUNDED_SERVER_NF_PROFILE,
  NfPublicationError,
  publicationVersionIdOf,
  NODE_ESM_INTRINSICS,
  SERVER_MODULE_EMITTER_ABI,
  serverEmissionModuleIdV1,
  type BareImportRule,
  type BuildArtifactOptions,
} from "../src/publish";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { bareImportRuleV1 } from "../src/server-module-packages";
import { createServerAnalysisRetentionV1 } from "../src/server-analysis-retention";
import { TEST_STYLE_HEAD } from "./fixtures";

const TASKLY = `// Publish-local Taskly fixture: canonical collection operations.
"use server";
import { currentUser } from "karst/auth";
import { collection, find, update } from "karst/db";

const Task = collection("task", { owner: { type: "text" }, status: { type: "text" } });
let hits = 0;

export async function canMove(user, task) {
  return user !== null && task !== undefined && task !== null && task.owner === user.id;
}

export async function openTasks() {
  return find({ collection: "task" });
}

export async function moveTask(id, dest) {
  const rows = await find({ collection: "task" });
  const task = rows[0];
  if (!canMove(currentUser(), task)) return null;
  return update({ collection: "task", id, data: { status: dest } });
}

export async function notify(id) {
  const me = currentUser();
  return me !== null && me.id === id;
}

export function track() {
  hits = hits + 1;
  return hits;
}
`;

async function tasklyProject(effectsAnalysis?: true) {
  const project = await deriveProject([{ path: "app/main.tsx", source: TASKLY }], {
    routing: undefined,
    effectsAnalysis: effectsAnalysis === true,
  });
  return { project, carrier: project.files[0]! };
}

function nfKinds(node: NormNode): string[] {
  return [node.kind, ...node.children.flatMap(nfKinds)];
}

async function publishOne(
  source: string,
  extra: Omit<BuildArtifactOptions, "project"> = {},
  admissionConfiguration?: AdmissionConfigurationV1,
): Promise<VersionArtifact> {
  const project = await deriveProject([{ path: "app/main.tsx", source }]);
  const carrier = project.files[0]!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-a",
    profile: BOUNDED_SERVER_NF_PROFILE,
    ...(admissionConfiguration === undefined ? {} : { admissionConfiguration }),
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      ...extra,
    },
  });
}

/** Publishes `project` with `carrierPath` as its carrier, as the gate does. */
async function publishProject(
  project: Awaited<ReturnType<typeof deriveProject>>,
  extra: Omit<BuildArtifactOptions, "project"> = {},
  carrierPath = "app/main.tsx",
  admissionConfiguration?: AdmissionConfigurationV1,
): Promise<VersionArtifact> {
  const carrier = project.files.find((file) => file.path === carrierPath)!;
  return buildPartitionedVersionArtifact({
    ...(admissionConfiguration === undefined ? {} : { admissionConfiguration }),
    project,
    tenantId: "tenant-a",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: { imports: carrier.imports, modulePath: carrier.path, ...extra },
  });
}

// Effects analysis on: the derivation and publication of a case that reads analysis facts
// (derived envelopes, capability rosters, analysis refusals).
const ANALYSIS_ON = DEFAULT_ADMISSION_CONFIGURATION_V1;
const deriveAnalyzed = (
  files: Parameters<typeof deriveProject>[0],
  options?: Parameters<typeof deriveProject>[1],
) => deriveProject(files, { routing: undefined, ...options, effectsAnalysis: true });
const publishAnalyzed = (
  project: Awaited<ReturnType<typeof deriveProject>>,
  extra: Omit<BuildArtifactOptions, "project"> = {},
  carrierPath = "app/main.tsx",
) => publishProject(project, extra, carrierPath, ANALYSIS_ON);

/** Exercise the native-module publisher against TypeScript syntax outside the
 * current NF authoring slice. The semantic route graph stays normalized; only
 * the source consumed by the lower-level publisher fence/emitter is replaced. */
async function publishAtPublisherBoundary(source: string): Promise<VersionArtifact> {
  const normalized = await deriveProject([
    {
      path: "app/main.tsx",
      source: 'async function route() { "use server"; return 1; }\n',
    },
  ]);
  const original = normalized.files[0]!;
  const carrier = {
    ...original,
    module: { ...original.module, source },
  };
  return publishProject({ ...normalized, files: [carrier] });
}

async function publishLinkedAtPublisherBoundary(
  dependencySource: string,
  carrierSource: string,
): Promise<VersionArtifact> {
  const normalized = await deriveProject([
    {
      path: "app/safe.ts",
      source: "export function safelyEvaluate(source) { return source.length; }\n",
    },
    {
      path: "app/main.tsx",
      source: 'async function route() { "use server"; return 1; }\n',
    },
  ]);
  const project = {
    ...normalized,
    files: normalized.files.map((file) => ({
      ...file,
      module: {
        ...file.module,
        source: file.path === "app/safe.ts" ? dependencySource : carrierSource,
      },
    })),
  };
  return publishProject(project);
}

async function invokeOnlyModuleRoute(
  artifact: VersionArtifact,
  fixture: string,
  args: readonly unknown[] = [],
): Promise<unknown> {
  const artifactRoot = await mkdtemp(join(tmpdir(), `karst-${fixture}-`));
  const executor = new ModuleExecutor({
    artifactRoot,
    tenantId: artifact.tenantId,
    deadlineMs: 1_000,
  });
  try {
    await executor.loadVersion(
      fixture,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
    );
    const route = artifact.routes[0]!;
    if (route.handler.kind !== "module") throw new Error("expected native module route");
    return await executor.invoke(fixture, route.handler.id, args, {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
    });
  } finally {
    await executor.disposeAll();
    await rm(artifactRoot, { recursive: true, force: true });
  }
}

describe("durable served-project publication identity", () => {
  test("client-only edits retain the server route binding and emitted modules", async () => {
    const source = (label: string) => `export async function load(value: number): Promise<number> {
  "use server";
  return value + 1;
}
export default function App() { return <main>${label}</main>; }
`;
    const before = await publishOne(source("before"));
    const after = await publishOne(source("after"));
    expect(after.v).not.toBe(before.v);
    expect(after.serverModules).toEqual(before.serverModules);
    expect(after.routes.map((route) => route.handler)).toEqual(
      before.routes.map((route) => route.handler),
    );
    expect(before.routes[0]?.handler).toMatchObject({
      kind: "module",
      id: "nf:decl:load@app/main.tsx",
    });
  });

  test("style-bearing project identity moves artifact.v while carrier NF identity stays fixed", async () => {
    const input = await tasklyProject();
    const carrier = input.carrier.module;
    const coordinate = {
      styleAuthority: TEST_STYLE_HEAD.authority,
      carrierPath: "app/main.tsx",
      carrierModuleId: carrier.nf.id,
    } as const;
    const firstVersion = await publicationVersionIdOf({
      ...coordinate,
      projectId: `prj_${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const sameVersion = await publicationVersionIdOf({
      ...coordinate,
      projectId: `prj_${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const styleOnlyVersion = await publicationVersionIdOf({
      ...coordinate,
      projectId: `prj_${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });

    expect(firstVersion).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(sameVersion).toBe(firstVersion);
    expect(styleOnlyVersion).not.toBe(firstVersion);
    const authorityOnlyVersion = await publicationVersionIdOf({
      ...coordinate,
      projectId: `prj_${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      styleAuthority: {
        ...coordinate.styleAuthority,
        catalogStyleAuthorityId: `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      },
    });
    expect(authorityOnlyVersion).not.toBe(firstVersion);

    const artifact = await publishProject(input.project, {
      publication: {
        versionId: styleOnlyVersion,
        carrierPath: coordinate.carrierPath,
      },
    });
    expect(artifact.v).toBe(styleOnlyVersion);
    expect(artifact.v).not.toBe(carrier.nf.id);
    expect(artifact.carrier).toEqual({
      path: coordinate.carrierPath,
      moduleId: carrier.nf.id,
    });
    expect(decode(new TextDecoder().decode(artifact.nfProto)).id).toBe(carrier.nf.id);
  });
});

/**
 * Publication surface is the declared server tier.
 * `publish.ts` must not mint a `RouteEntry` for a client function — that
 * would make a button body an externally addressable endpoint. Both
 * directions: "publishes nothing" is satisfied by a module that derived
 * nothing.
 */
describe("new artifacts are module-only; KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD is a Node ESM load scan", () => {
  const ESM_859 = [
    'import { createSignal } from "solid-js";',
    "const [count, setCount] = createSignal(0);",
    "const twice = count() * window.innerWidth;",
    'async function route() { "use server"; return 1; }',
    "",
  ].join("\n");

  test("a derived-project publication emits residue: [] and no residue handlers", async () => {
    const art = await publishOne('async function fmt(n) {\n  "use server";\n  return n;\n}\n');
    expect(art.residue).toEqual([]);
    expect(JSON.stringify(art.residue)).toBe("[]");
    expect(art.emitterAbi).toBe(SERVER_MODULE_EMITTER_ABI);
    expect(art.emitterAbi).not.toBe("karst-residue-emitter/1");
    expect(art.routes.map((r) => r.handler.kind)).toEqual(["module"]);
    const emitted = art.serverModules?.["app/main.js"] ?? "";
    expect(emitted).toContain("function fmt");
    expect(emitted).toMatch(/\bexport\b/);
    expect(emitted.trimStart()).not.toMatch(/^\(function\b/);
    expect(emitted).not.toMatch(/\bgetCtx\b/);
  });

  test("an esm server module reads import.meta.env through the public environment global", async () => {
    const art = await publishOne(
      'async function docs(name) {\n  "use server";\n  return [import.meta.env.PUBLIC_DOCS_URL, import.meta.env[name]];\n}\n',
    );
    const emitted = art.serverModules?.["app/main.js"] ?? "";
    expect(emitted).not.toContain("import.meta");
    expect(emitted).toContain(`${PUBLIC_ENVIRONMENT_READ}.PUBLIC_DOCS_URL`);
    expect(emitted).toContain(`${PUBLIC_ENVIRONMENT_READ}[name]`);
  });

  test("#859 native ESM spelling refuses KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD at publication, not activation", async () => {
    let caught: unknown;
    try {
      await publishOne(ESM_859);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD",
      fault: "user",
      message: expect.stringContaining('"window"'),
    });
    expect((caught as Error).message).toContain("no module declaration binds");
  });

  test("explain() keeps the KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD/KST_CAPABILITY_READ_AT_MODULE_LOAD rows", () => {
    expect(explain("KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD")).toHaveProperty("meaning");
    expect(explain("KST_CAPABILITY_READ_AT_MODULE_LOAD")).toHaveProperty(
      "repairId",
      "move-capability-read-into-function",
    );
  });

  test.each([
    [
      "direct eval",
      'async function route() { "use server"; return eval("1"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "direct Function",
      'async function route() { "use server"; return Function("return 1")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "immutable eval alias",
      'const execute = eval;\nasync function route() { "use server"; return execute("1"); }\n',
      "eval",
      "immutable-alias",
    ],
    [
      "immutable Function alias",
      'const Construct = Function;\nasync function route() { "use server"; return Construct("return 1")(); }\n',
      "Function",
      "immutable-alias",
    ],
    [
      "globalThis eval property",
      'async function route() { "use server"; return globalThis.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "computed globalThis eval property",
      'async function route() { "use server"; return globalThis["eval"]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "globalThis Function property",
      'async function route() { "use server"; return globalThis.Function("return 1")(); }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "computed globalThis Function property",
      'async function route() { "use server"; return globalThis["Function"]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
  ] as const)("refuses source-text execution through %s", async (_label, source, callee, form) => {
    await expect(publishOne(source)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
      repair: {
        id: "remove-source-text-execution",
        params: { callee, form, path: "app/main.tsx" },
      },
    });
  });

  test.each([
    [
      "bound Function shorthand with an ambient eval default",
      'let Function = 0;\nasync function route() { "use server"; ({ Function = eval("1") } = {}); return Function; }\n',
      "eval",
      "direct-reference",
    ],
    [
      "bound eval shorthand with an ambient globalThis.Function default",
      'let eval = 0;\nasync function route() { "use server"; ({ eval = globalThis.Function("return 1")() } = {}); return eval; }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "ordinary shorthand with an ambient computed Function default",
      'let result = 0;\nasync function route() { "use server"; ({ result = globalThis["Function"]("return 1")() } = {}); return result; }\n',
      "Function",
      "globalThis-computed",
    ],
  ] as const)("round 3 refuses %s", async (_label, source, callee, form) => {
    await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
      repair: {
        id: "remove-source-text-execution",
        params: { callee, form, path: "app/main.tsx" },
      },
    });
  });

  test.each([
    [
      "eval import-equals",
      'import eval = require("./safe");\nasync function route() { "use server"; return eval("1"); }\n',
    ],
    [
      "Function import-equals",
      'import Function = require("./safe");\nasync function route() { "use server"; return Function("return 1")(); }\n',
    ],
  ])("round 3 refuses unsupported %s before TypeScript can erase it", async (_label, source) => {
    await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      fault: "user",
      repair: { id: "use-named" },
    });
  });

  test.each([
    [
      "eval",
      'import type eval = require("./safe");\nasync function route() { "use server"; return 1; }\n',
    ],
    [
      "Function",
      'import type Function = require("./safe");\nasync function route() { "use server"; return 1; }\n',
    ],
  ])("round 3 permits erased type-only import-equals named %s", async (_name, source) => {
    const art = await publishAtPublisherBoundary(source);
    expect(art.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
    expect(art.serverModules!["app/main.js"]).not.toContain("require(");
  });

  test.each([
    [
      "type-only import-equals eval",
      'import type eval = require("./safe");\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "type-only import-equals Function",
      'import type Function = require("./safe");\nasync function route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "type-only named import eval",
      'import type { safeEval as eval } from "./safe";\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "type-only named import Function through an immutable alias",
      'import type { safeFunction as Function } from "./safe";\nconst Construct = Function;\nasync function route() { "use server"; return Construct("return 9")(); }\n',
      "Function",
      "immutable-alias",
    ],
    [
      "declared eval variable",
      'declare const eval: any;\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "declared Function variable through an immutable alias",
      'declare const Function: any;\nconst Construct = Function;\nasync function route() { "use server"; return Construct("return 9")(); }\n',
      "Function",
      "immutable-alias",
    ],
    [
      "declared eval function",
      'declare function eval(source: string): unknown;\nfunction route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "bodyless Function overload",
      'function Function(source: string): unknown;\nfunction route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "declared Function class",
      'declare class Function { constructor(source: string); }\nasync function route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "declared eval namespace",
      'declare namespace eval { const value: number; }\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "declared Function module",
      'declare module Function { const value: number; }\nasync function route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "declared eval enum",
      'declare enum eval { value }\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "global-augmentation eval variable",
      'export {};\ndeclare global { const eval: any; }\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "global-augmentation Function class",
      'export {};\ndeclare global { class Function { constructor(source: string); } }\nasync function route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "global-augmentation eval namespace",
      'export {};\ndeclare global { namespace eval { const value: number; } }\nasync function route() { "use server"; return eval("9"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "global-augmentation Function enum",
      'export {};\ndeclare global { enum Function { value } }\nasync function route() { "use server"; return Function("return 9")(); }\n',
      "Function",
      "direct-reference",
    ],
  ] as const)(
    "round 4 refuses value use through erased %s",
    async (_label, source, callee, form) => {
      await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
        code: "KST_SOURCE_TEXT_EXECUTION",
        fault: "user",
        repair: {
          id: "remove-source-text-execution",
          params: { callee, form, path: "app/main.tsx" },
        },
      });
    },
  );

  test.each([
    [
      "type-only import-equals eval",
      'import type eval = require("./safe");\ntype EvalType = typeof eval;\nasync function route() { "use server"; return 9; }\n',
    ],
    [
      "type-only named Function import",
      'import type { safeFunction as Function } from "./safe";\ntype FunctionType = typeof Function;\nasync function route() { "use server"; return 9; }\n',
    ],
    [
      "declared eval variable",
      'declare const eval: (source: string) => unknown;\ntype EvalType = typeof eval;\nasync function route() { "use server"; return 9; }\n',
    ],
    [
      "declared Function function",
      'declare function Function(source: string): unknown;\ntype FunctionType = typeof Function;\nfunction route() { "use server"; return 9; }\n',
    ],
    [
      "declared eval class",
      'declare class eval {}\ntype EvalType = eval;\nasync function route() { "use server"; return 9; }\n',
    ],
    [
      "declared Function namespace",
      'declare namespace Function { type Result = number; }\ntype FunctionResult = Function.Result;\nasync function route() { "use server"; return 9; }\n',
    ],
    [
      "eval type alias and Function interface",
      'type eval = string;\ninterface Function { value: number; }\ntype Pair = [eval, Function];\nasync function route() { "use server"; return 9; }\n',
    ],
  ])("round 4 permits erased %s in type positions", async (_label, source) => {
    const art = await publishAtPublisherBoundary(source);
    await expect(invokeOnlyModuleRoute(art, "erased-type-control")).resolves.toBe(9);
  });

  test.each([
    [
      "direct eval template expression",
      'async function route() { "use server"; return globalThis[`ev${"al"}`]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "direct Function template expression",
      'async function route() { "use server"; return globalThis[`Fun${"ction"}`]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "wrapped eval template expression",
      'async function route() { "use server"; return globalThis[(`ev${"al"}` as const)]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "immutable interpolated key and root aliases",
      'const suffix = "ction";\nconst key = `Fun${suffix}`;\nconst root = globalThis!;\nasync function route() { "use server"; return root[key]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "immutable eval extraction through a template expression",
      'const { [`ev${"al"}`]: execute } = globalThis;\nasync function route() { "use server"; return execute("1"); }\n',
      "eval",
      "immutable-alias",
    ],
    [
      "immutable Function extraction through wrapped aliases",
      'const suffix = "ction";\nconst key = (`Fun${suffix}` as const);\nconst root = (globalThis satisfies object);\nconst { [key]: execute } = root;\nasync function route() { "use server"; return execute("return 1")(); }\n',
      "Function",
      "immutable-alias",
    ],
  ] as const)("round 3 refuses %s", async (_label, source, callee, form) => {
    await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
      repair: {
        id: "remove-source-text-execution",
        params: { callee, form, path: "app/main.tsx" },
      },
    });
  });

  test.each([
    [
      "dynamic template property key",
      'async function route(suffix) { "use server"; return globalThis[`ev${suffix}`]; }\n',
      "globalThis-dynamic",
    ],
    [
      "dynamic template extraction key",
      'async function route(suffix) { "use server"; const { [`ev${suffix}`]: execute } = globalThis; return execute; }\n',
      "globalThis-dynamic",
    ],
    [
      "ambient realm object-rest extraction",
      'const { ...realm } = globalThis;\nasync function route() { "use server"; return realm.eval("1"); }\n',
      "globalThis-rest",
    ],
    [
      "mutable ambient realm alias",
      'let realm = globalThis;\nasync function route() { "use server"; return realm.eval("1"); }\n',
      "ambient-realm-value",
    ],
    [
      "ambient realm returned through a helper",
      'function realm() { return globalThis; }\nfunction route() { "use server"; return realm().eval("1"); }\n',
      "ambient-realm-value",
    ],
  ] as const)(
    "round 3 refuses %s when the ambient realm key is not statically safe",
    async (_label, source, form) => {
      await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
        code: "KST_SOURCE_TEXT_EXECUTION",
        fault: "user",
        repair: {
          id: "remove-source-text-execution",
          params: { callee: "unknown", form, path: "app/main.tsx" },
        },
      });
    },
  );

  test.each([
    [
      "Node global eval property",
      'async function route() { "use server"; return global.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "Node global Function element",
      'async function route() { "use server"; return global["Function"]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "nested globalThis realm",
      'async function route() { "use server"; return globalThis.globalThis.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "nested Node global realm",
      'async function route() { "use server"; return globalThis.global.Function("return 1")(); }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "destructured ambient realm alias",
      'const { globalThis: realm } = globalThis;\nasync function route() { "use server"; return realm.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
  ] as const)("round 3 refuses %s", async (_label, source, callee, form) => {
    await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
      repair: {
        id: "remove-source-text-execution",
        params: { callee, form, path: "app/main.tsx" },
      },
    });
  });

  test.each([
    [
      "eval shorthand value",
      'const box = { eval };\nasync function route() { "use server"; return box.eval("1"); }\n',
      "eval",
      "direct-reference",
    ],
    [
      "Function shorthand value",
      'const box = { Function };\nasync function route() { "use server"; return box.Function("return 1")(); }\n',
      "Function",
      "direct-reference",
    ],
    [
      "template globalThis eval key",
      'async function route() { "use server"; return globalThis[`eval`]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "template globalThis Function key",
      'async function route() { "use server"; return globalThis[`Function`]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "string-key Function extraction",
      'const { "Function": execute } = globalThis;\nasync function route() { "use server"; return execute("return 1")(); }\n',
      "Function",
      "immutable-alias",
    ],
    [
      "identifier-key eval extraction",
      'const { eval: execute } = globalThis;\nasync function route() { "use server"; return execute("1"); }\n',
      "eval",
      "immutable-alias",
    ],
    [
      "immutable globalThis root alias",
      'const root = globalThis;\nasync function route() { "use server"; return root.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "chained immutable globalThis root alias",
      'const first = globalThis;\nconst root = first;\nasync function route() { "use server"; return root.Function("return 1")(); }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "immutable computed key alias",
      'const key = "eval";\nasync function route() { "use server"; return globalThis[key]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "chained immutable computed key alias",
      'const first = `Function`;\nconst key = first;\nasync function route() { "use server"; return globalThis[key]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "immutable root and computed destructuring-key aliases",
      'const root = globalThis;\nconst key = "eval";\nconst { [key]: execute } = root;\nasync function route() { "use server"; return execute("1"); }\n',
      "eval",
      "immutable-alias",
    ],
    [
      "assertion-wrapped immutable root alias",
      'const root = globalThis as typeof globalThis;\nasync function route() { "use server"; return root.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "non-null immutable root alias",
      'const root = globalThis!;\nasync function route() { "use server"; return root.Function("return 1")(); }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "satisfies-wrapped immutable root alias",
      'const root = globalThis satisfies object;\nasync function route() { "use server"; return root.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "parenthesized immutable root alias",
      'const root = (((globalThis)));\nasync function route() { "use server"; return root.Function("return 1")(); }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "direct concatenated computed key",
      'async function route() { "use server"; return globalThis["e" + "val"]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "concatenated immutable key alias",
      'const key = "Fun" + "ction";\nasync function route() { "use server"; return globalThis[key]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "assertion-wrapped immutable key alias",
      'const key = ("eval" as const);\nasync function route() { "use server"; return globalThis[key]("1"); }\n',
      "eval",
      "globalThis-computed",
    ],
    [
      "satisfies non-null parenthesized immutable key alias",
      'const key = (("Function" satisfies string)!);\nasync function route() { "use server"; return globalThis[((key))]("return 1")(); }\n',
      "Function",
      "globalThis-computed",
    ],
    [
      "assertion-wrapped immutable direct alias",
      'const execute = (eval as any);\nasync function route() { "use server"; return execute("1"); }\n',
      "eval",
      "immutable-alias",
    ],
    [
      "satisfies non-null parenthesized immutable direct alias",
      'const execute = ((Function!) satisfies typeof Function);\nasync function route() { "use server"; return execute("return 1")(); }\n',
      "Function",
      "immutable-alias",
    ],
    [
      "eval in runtime class heritage",
      'class Generated extends eval("class {}") {}\nasync function route() { "use server"; return Generated; }\n',
      "eval",
      "direct-reference",
    ],
    [
      "globalThis Function in runtime class heritage",
      'class Generated extends globalThis.Function("return class {}")() {}\nasync function route() { "use server"; return Generated; }\n',
      "Function",
      "globalThis-property",
    ],
    [
      "method name does not shadow ambient globalThis",
      'const box = { globalThis() { return globalThis.eval("1"); } };\nasync function route() { "use server"; return box.globalThis(); }\n',
      "eval",
      "globalThis-property",
    ],
    [
      "sibling parameter does not shadow ambient globalThis",
      'function safe(globalThis) { return globalThis.eval; }\nfunction route() { "use server"; return globalThis.eval("1"); }\n',
      "eval",
      "globalThis-property",
    ],
  ] as const)("refuses source-text execution through %s", async (_label, source, callee, form) => {
    await expect(publishAtPublisherBoundary(source)).rejects.toMatchObject({
      code: "KST_SOURCE_TEXT_EXECUTION",
      fault: "user",
      repair: {
        id: "remove-source-text-execution",
        params: { callee, form, path: "app/main.tsx" },
      },
    });
  });

  test.each([
    [
      "nested parameter",
      'async function route() { "use server"; function read(globalThis) { return globalThis.eval; } return read({ eval: 1 }); }\n',
    ],
    [
      "nested local",
      'async function route() { "use server"; const globalThis = { eval: 1 }; return globalThis.eval; }\n',
    ],
    [
      "function-scoped var hoist",
      'async function route() { "use server"; const value = globalThis.eval; var globalThis = { eval: 1 }; return value; }\n',
    ],
    [
      "catch binder",
      'async function route() { "use server"; try { throw { eval: 1 }; } catch (globalThis) { return globalThis.eval; } }\n',
    ],
    [
      "loop binder",
      'async function route() { "use server"; for (const globalThis of [{ eval: 1 }]) return globalThis.eval; }\n',
    ],
    [
      "enclosing lexical binding",
      'async function route() { "use server"; const globalThis = { eval: 1 }; function read() { return globalThis.eval; } return read(); }\n',
    ],
    [
      "lexical TDZ binding",
      'async function route() { "use server"; const value = globalThis.eval; const globalThis = { eval: 1 }; return value; }\n',
    ],
    [
      "hoisted function binding",
      'async function route() { "use server"; return globalThis.eval; function globalThis() {} }\n',
    ],
    [
      "named class-expression binding",
      'async function route() { "use server"; const C = class globalThis { read() { return globalThis.eval; } }; return C; }\n',
    ],
    [
      "named function-expression binding",
      'async function route() { "use server"; const read = function globalThis() { return globalThis.eval; }; return read; }\n',
    ],
    [
      "switch-wide lexical binding",
      'async function route(which) { "use server"; switch (which) { case 0: return globalThis.eval; case 1: const globalThis = { eval: 1 }; return globalThis.eval; } }\n',
    ],
    [
      "ordinary destructuring property names",
      'async function route(source) { "use server"; const { eval: local, Function: Factory } = source; return local + Factory; }\n',
    ],
    [
      "destructured globalThis local",
      'async function route(source) { "use server"; const { globalThis } = source; return globalThis.eval; }\n',
    ],
    [
      "ordinary root with immutable same-spelled key",
      'async function route() { "use server"; const source = { eval: 1 }; const key = "eval"; return source[key]; }\n',
    ],
    [
      "lexical globalThis through immutable root alias",
      'async function route() { "use server"; const globalThis = { eval: 1 }; const root = globalThis; return root.eval; }\n',
    ],
    [
      "lexical Node global binding",
      'async function route() { "use server"; const global = { eval: 1 }; return global.eval; }\n',
    ],
    [
      "statically safe ambient computed member",
      'async function route() { "use server"; return globalThis["JSON"].stringify(1); }\n',
    ],
    [
      "erased type queries",
      'type EvalType = typeof eval;\ntype FunctionType = typeof globalThis.Function;\nasync function route() { "use server"; return 1; }\n',
    ],
  ] as const)("permits same-spelled %s control", async (_label, source) => {
    const art = await publishAtPublisherBoundary(source);
    expect(art.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
  });

  test("valid ESM eval export/import aliases and an imported Function binding still publish", async () => {
    const normalized = await deriveProject([
      {
        path: "app/safe.tsx",
        source: [
          "export function safelyEvaluate(source) { return source.length; }",
          "export function safeFunction(source) { return source.length; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { safelyEvaluate as safeEval, safeFunction as Function } from "./safe";',
          'async function route() { "use server"; return safeEval("one") + Function("two"); }',
          "",
        ].join("\n"),
      },
    ]);
    // NF v0.1 does not author ExportDeclaration, so derive the equivalent
    // callable graph first, then exercise this lower-level publisher boundary
    // with the valid native-ESM export/import alias spelling it must preserve.
    const project = {
      ...normalized,
      files: normalized.files.map((file) => ({
        ...file,
        module: {
          ...file.module,
          source:
            file.path === "app/safe.tsx"
              ? [
                  "function safelyEvaluate(source) { return source.length; }",
                  "export { safelyEvaluate as eval };",
                  "export function safeFunction(source) { return source.length; }",
                  "",
                ].join("\n")
              : [
                  'import { eval as safeEval, safeFunction as Function } from "./safe";',
                  'async function route() { "use server"; return safeEval("one") + Function("two"); }',
                  "",
                ].join("\n"),
        },
      })),
    };
    const art = await publishProject(project);
    expect(art.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
    expect(art.serverModules!["app/safe.js"]).toContain("export { safelyEvaluate as eval }");
    expect(art.serverModules!["app/main.js"]).toContain("eval as safeEval");

    await expect(invokeOnlyModuleRoute(art, "safe-eval-alias")).resolves.toBe(6);
  });

  test.each([
    [
      "named eval function",
      "export async function eval(source) { return source.length; }\n",
      'import { eval as linked } from "./safe";\nconst linkedValue = linked("one");\nasync function route() { "use server"; return linkedValue; }\n',
      3,
    ],
    [
      "named eval variable",
      "export const eval = (source) => source.length;\n",
      'import { eval as linked } from "./safe";\nconst linkedValue = linked("four");\nasync function route() { "use server"; return linkedValue; }\n',
      4,
    ],
    [
      "named eval class",
      "export class eval { static value = 5; }\n",
      'import { eval as linked } from "./safe";\nconst linkedValue = linked.value;\nasync function route() { "use server"; return linkedValue; }\n',
      5,
    ],
    [
      "named eval namespace",
      "export namespace eval { export const value = 6; }\n",
      'import { eval as linked } from "./safe";\nconst linkedValue = linked.value;\nasync function route() { "use server"; return linkedValue; }\n',
      6,
    ],
    [
      "named eval enum",
      "export enum eval { value = 7 }\n",
      'import { eval as linked } from "./safe";\nconst linkedValue = linked.value;\nasync function route() { "use server"; return linkedValue; }\n',
      7,
    ],
    [
      "named Function declaration",
      "export async function Function(source) { return source.length; }\n",
      'import { Function as linked } from "./safe";\nconst linkedValue = linked("ordinary");\nasync function route() { "use server"; return linkedValue; }\n',
      8,
    ],
    [
      "default eval function",
      "export default async function eval(source) { return source.length; }\n",
      'import linked from "./safe";\nconst linkedValue = linked("default");\nasync function route() { "use server"; return linkedValue; }\n',
      7,
    ],
    [
      "default eval class",
      "export default class eval { static value = 9; }\n",
      'import linked from "./safe";\nconst linkedValue = linked.value;\nasync function route() { "use server"; return linkedValue; }\n',
      9,
    ],
  ])(
    "round 4 preserves the public linkage of a direct %s export",
    async (label, dependencySource, carrierSource, expected) => {
      const art = await publishLinkedAtPublisherBoundary(dependencySource, carrierSource);
      expect(await invokeOnlyModuleRoute(art, `direct-export-${label.replaceAll(" ", "-")}`)).toBe(
        expected,
      );
    },
  );

  test("server emission registers no class for a class-free module: its bytes are unchanged", async () => {
    const art = await publishOne(
      'export async function fail(n: number) {\n  "use server";\n  if (n > 0) throw new Error("bad");\n  return n;\n}\n',
    );
    expect(art.serverModules?.["app/main.js"]).toBe(
      [
        'import { markAuthoredThrow as __karstAuthoredThrow$0 } from "../__karst/runtime.js";',
        "export async function fail(n) {",
        "    if (n > 0)",
        '        throw __karstAuthoredThrow$0(new Error("bad"));',
        "    return n;",
        "}",
        "",
      ].join("\n"),
    );
  });

  test("server emission registers each top-level class after its declaration, never a declare class", async () => {
    const art = await publishAtPublisherBoundary(
      [
        "declare class Ambient {}",
        "type AmbientType = Ambient;",
        "class Local extends Error {}",
        'async function route() { "use server"; throw new Local("x"); }',
        "",
      ].join("\n"),
    );
    const emitted = art.serverModules?.["app/main.js"] ?? "";
    expect(emitted).toMatch(
      /^import \{ registerAuthoredClass as __karstAuthoredClass\$0 \} from "\.\.\/__karst\/runtime\.js";$/mu,
    );
    expect(emitted).toMatch(
      /class Local extends Error \{\s*\}\n__karstAuthoredClass\$0\(Local\);/u,
    );
    expect(emitted.match(/__karstAuthoredClass\$0\(/gu)).toHaveLength(1);
    expect(emitted).not.toContain("Ambient");
  });

  test("server emission defines class fields: a base setter is not invoked by a same-named derived field", async () => {
    const art = await publishLinkedAtPublisherBoundary(
      "export const unused = 0;\n",
      [
        "const calls: string[] = [];",
        "class Base { set value(next: number) { calls.push(`set ${next}`); } }",
        "class Derived extends Base { value = 7; typeOnly: number; }",
        'async function route() { "use server"; const d = new Derived(); return { calls, own: Object.keys(d), value: d.value }; }',
        "",
      ].join("\n"),
    );
    expect(await invokeOnlyModuleRoute(art, "class-field-define")).toEqual({
      calls: [],
      own: ["value", "typeOnly"],
      value: 7,
    });
  });

  test("a local import binding named eval is emitted hygienically and executes", async () => {
    const project = await deriveProject([
      {
        path: "app/safe.tsx",
        source: [
          "export function safeEval(source) { return source.length; }",
          "export function safeFunction(source) { return source.length; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { safeEval as eval, safeFunction as Function } from "./safe";',
          'async function route() { "use server"; return eval("one") + Function("two"); }',
          "",
        ].join("\n"),
      },
    ]);
    const art = await publishProject(project);
    expect(art.serverModules!["app/main.js"]).not.toContain(" as eval");

    await expect(invokeOnlyModuleRoute(art, "local-eval-binding")).resolves.toBe(6);
  });

  test.each([
    [
      "namespace eval",
      'namespace eval { export const value = 3; }\nasync function route() { "use server"; return eval.value; }\n',
      3,
    ],
    [
      "module eval",
      'module eval { export const value = 4; }\nasync function route() { "use server"; return eval.value; }\n',
      4,
    ],
    [
      "namespace Function",
      'namespace Function { export const value = 5; }\nasync function route() { "use server"; return Function.value; }\n',
      5,
    ],
    [
      "enum eval",
      'enum eval { value = 6 }\nasync function route() { "use server"; return eval.value; }\n',
      6,
    ],
    [
      "shorthand assignment default for lexical eval",
      'let eval = 0;\nasync function route() { "use server"; ({ eval = 7 } = {}); return eval; }\n',
      7,
    ],
  ])(
    "round 3 emits a valid strict ESM runtime binding for %s",
    async (_label, source, expected) => {
      const art = await publishAtPublisherBoundary(source);
      const emitted = art.serverModules!["app/main.js"]!;
      expect(emitted).not.toMatch(/\b(?:var|let|const|function|class)\s+eval\b/);

      await expect(invokeOnlyModuleRoute(art, "runtime-binding-hygiene")).resolves.toBe(expected);
    },
  );

  test("object-rest binding eval is hygienic control, not globalThis extraction", async () => {
    const art = await publishAtPublisherBoundary(
      [
        'async function route() { "use server";',
        "  const { ...eval } = { answer: 6 };",
        "  return eval.answer;",
        "}",
        "",
      ].join("\n"),
    );
    expect(art.serverModules!["app/main.js"]).not.toContain("...eval");

    await expect(invokeOnlyModuleRoute(art, "rest-eval-binding")).resolves.toBe(6);
  });

  test("a lexical Function binding still publishes", async () => {
    const art = await publishOne(
      ["const Function = 3;", 'async function route() { "use server"; return Function; }', ""].join(
        "\n",
      ),
    );
    expect(art.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
  });

  test("a lexical globalThis binding with same-spelled members still publishes", async () => {
    const art = await publishOne(
      [
        "const globalThis = { eval: 1, Function: 2 };",
        'async function route() { "use server"; return globalThis.eval + globalThis["Function"]; }',
        "",
      ].join("\n"),
    );
    expect(art.routes.map((route) => route.path)).toEqual(["app/main.tsx/route"]);
  });

  test("Node ESM host globals still publish", async () => {
    const art = await publishOne(
      [
        "const RATE = Math.max(1, 2);",
        "const LABEL = JSON.stringify({ rate: RATE });",
        "console.log(LABEL);",
        'async function route() { "use server"; return RATE; }',
        "",
      ].join("\n"),
    );
    expect(art.residue).toEqual([]);
    expect(art.routes.map((r) => r.path)).toEqual(["app/main.tsx/route"]);
    expect(art.routes[0]!.handler.kind).toBe("module");
  });
});

describe("the route surface is the declared server tier", () => {
  const MIXED = [
    'import { createSignal } from "solid-js";',
    "const [c, setC] = createSignal(0);",
    "function save() { setC(1); }",
    "async function fmt(n) {",
    '  "use server";',
    "  return n;",
    "}",
    "const root = <Text onTap={save}>x</Text>;",
    "",
  ].join("\n");

  test("a marked producer is addressable; an unmarked client handler is NOT", async () => {
    const m = await derive(MIXED);
    // Population before verdict: both declarations exist and are partitioned.
    expect([...m.fnNodes.keys()].sort()).toEqual(["fmt", "save"]);
    expect([...m.serverTierFnNodes.keys()]).toEqual(["fmt"]);
    expect([...m.clientHandlerNodes.keys()]).toEqual(["save"]);

    const art = await publishOne(MIXED);
    expect(art.routes.map((r) => r.path)).toEqual(["app/main.tsx/fmt"]);
    expect(art.residue).toEqual([]);
    expect(art.routes[0]!.handler.kind).toBe("module");
  });

  test("the SAME body unmarked publishes NOTHING — the marker is what decided it", async () => {
    const unmarked = MIXED.replace('  "use server";\n', "");
    expect(unmarked).not.toBe(MIXED);
    const m = await derive(unmarked);
    expect([...m.fnNodes.keys()].sort()).toEqual(["fmt", "save"]);
    const art = await publishOne(unmarked);
    expect(art.routes).toEqual([]);
  });

  test("a pure helper in a server module is NOT a route — the capability assertion", async () => {
    // A module `"use server"` marks EXPORTS only. This assertion is
    // specific to a directive module — `fmt` is unmarked, so it is not a route.
    // `String(n)` is the plan's nf fixture; derive refuses `String` as an
    // unresolved capture. The assertion is exportedness, not the helper body.
    const m = await derive(
      '"use server";\nexport function a(t: string) {\n  return t;\n}\nfunction fmt(n: number) {\n  return n;\n}\n',
    );
    expect([...m.serverTierFnNodes.keys()]).toEqual(["a"]);
    expect([...m.clientHandlerNodes.keys()]).toEqual(["fmt"]);
    const art = await publishOne(
      '"use server";\nexport function a(t: string) {\n  return t;\n}\nfunction fmt(n: number) {\n  return n;\n}\n',
    );
    expect(art.routes.map((r) => r.path)).toEqual(["app/main.tsx/a"]);
    expect(art.residue).toEqual([]);
    expect(art.routes[0]!.handler.kind).toBe("module");
  });

  test.each([
    ["arrow", 'export const fmt = async (value: string): Promise<string> => value + "!";'],
    [
      "function expression",
      'export const fmt = async function (value: string): Promise<string> { return value + "!"; };',
    ],
  ])("a module directive registers an evaluated exported %s", async (_form, declaration) => {
    const source = ['"use server";', declaration, ""].join("\n");
    const module = await derive(source);

    expect([...module.serverTierFnNodes.keys()]).toEqual(["fmt"]);
    const artifact = await publishOne(source);
    expect(artifact.routes.map((route) => route.path)).toEqual(["app/main.tsx/fmt"]);
    expect(Object.values(artifact.serverModules ?? {}).join("\n")).toContain("export const fmt");
  });

  test("a module directive registers the evaluated decorated export without unwrapping", async () => {
    const source = [
      '"use server";',
      "let initialized = 0;",
      "function decorate(fn: (value: string) => Promise<string>) {",
      "  initialized += 1;",
      "  return async (value: string): Promise<string> => String(initialized) + ':' + await fn(value);",
      "}",
      "export const fmt = decorate(async function (value: string): Promise<string> {",
      '  return value + "!";',
      "});",
      "",
    ].join("\n");

    const module = await derive(source);
    expect([...module.serverTierFnNodes.keys()]).toEqual(["fmt"]);
    const artifact = await publishOne(source);
    expect(artifact.routes.map((route) => route.path)).toEqual(["app/main.tsx/fmt"]);
    const serverSource = Object.values(artifact.serverModules ?? {}).join("\n");
    expect(serverSource).toContain("export const fmt = decorate(async function");
    expect(serverSource).toContain("initialized += 1");
    await expect(invokeOnlyModuleRoute(artifact, "module-decorated-export", ["x"])).resolves.toBe(
      "1:x!",
    );
  });
});

describe("project publication — DerivedProject → VersionArtifact", () => {
  test("project publication closes and rewrites native ESM with a canonical capability namespace", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/lib.tsx",
        source: [
          'import { suffix } from "./nested/suffix";',
          "export function decorate(value) { return value + suffix; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/nested/suffix.tsx",
        source: 'export const suffix = "!";\n',
      },
      {
        path: "app/main.tsx",
        source: [
          'import { decorate } from "./lib";',
          'import * as Store from "karst/db";',
          'async function loadTask(id) { "use server"; return decorate(Store.drizzle); }',
          "",
        ].join("\n"),
      },
    ]);

    const artifact = await publishAnalyzed(project);

    expect(artifact.emitterAbi).toBe(SERVER_MODULE_EMITTER_ABI);
    expect(artifact.residue).toEqual([]);
    expect(artifact.serverPackages).toEqual(["drizzle-orm", "karst"]);
    expect(artifact.serverTableEntities).toEqual({});
    expect(Object.keys(artifact.serverModules!)).toEqual([
      "__karst/capabilities/auth.js",
      "__karst/capabilities/db.js",
      "__karst/capabilities/storage.js",
      "__karst/db-schema.js",
      serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
      "app/lib.js",
      "app/main.js",
      "app/nested/suffix.js",
    ]);
    expect(artifact.serverModules!["app/main.js"]).toContain('from "./lib.js"');
    expect(artifact.serverModules!["app/lib.js"]).toContain('from "./nested/suffix.js"');
    expect(artifact.serverModules!["app/main.js"]).toContain(
      'from "../__karst/capabilities/db.js"',
    );
    expect(artifact.serverModules!["__karst/capabilities/db.js"]).toContain(
      "collectionDrizzle as drizzle",
    );
    expect(artifact.serverModules!["__karst/capabilities/db.js"]).toContain(
      'from "../runtime.js";',
    );
    expect(artifact.routes).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/loadTask",
        handler: {
          kind: "module",
          module: "app/main.js",
          export: "loadTask",
          id: "nf:decl:loadTask@app/main.tsx",
        },
        capabilityImports: [
          {
            local: "Store",
            path: ["db"],
            namespaceExport: "drizzle",
          },
        ],
      }),
    ]);
  });

  test("a route carries and executes currentUser reached through a direct cross-file helper", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/auth-helper.tsx",
        source: [
          'import { currentUser } from "karst/auth";',
          'export async function identity() { "use server"; return currentUser(); }',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { identity as requestIdentity } from "./auth-helper";',
          'async function who() { "use server"; return requestIdentity(); }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishAnalyzed(project);
    const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/who")!;
    expect(route.capabilityImports).toEqual([{ local: "currentUser", path: ["me"] }]);
    expect(route.envelope.effects).toContainEqual({
      kind: "calls",
      subject: "me",
      tier: "exact",
    });

    const artifactRoot = await mkdtemp(join(tmpdir(), "karst-cross-file-auth-"));
    const executor = new ModuleExecutor({
      artifactRoot,
      tenantId: artifact.tenantId,
      deadlineMs: 1_000,
    });
    try {
      await executor.loadVersion(
        "cross-file-auth",
        artifact.serverModules,
        artifact.routes,
        artifact.serverPackages,
        artifact.v,
      );
      if (route.handler.kind !== "module") throw new Error("expected native module route");
      await expect(
        executor.invoke("cross-file-auth", route.handler.id, [], {
          event: {
            url: "http://karst.test/_server",
            method: "POST",
            headers: [],
          },
          currentUser: { id: "user-cross-file", name: "User", email: "user@example.test" },
        }),
      ).resolves.toEqual({ id: "user-cross-file", name: "User", email: "user@example.test" });
    } finally {
      await executor.disposeAll();
      await rm(artifactRoot, { recursive: true, force: true });
    }
  });

  test('a route reads an `import "server-only"` module: its server module links no marker and runs', async () => {
    const project = await deriveProject([
      {
        path: "app/server/db.ts",
        source: [
          'import "server-only";',
          'const users: string[] = ["DB-ROW-SECRET"];',
          "export function listUsers(): string[] { return users; }",
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { listUsers } from "./server/db";',
          'export async function users() { "use server"; return listUsers(); }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishProject(project);
    const db = Object.entries(artifact.serverModules ?? {}).find(([path]) =>
      path.startsWith("app/server/db."),
    );
    expect(db).toBeDefined();
    expect(String(db![1])).not.toContain("server-only");
    await expect(invokeOnlyModuleRoute(artifact, "server-only-marker")).resolves.toEqual([
      "DB-ROW-SECRET",
    ]);
  });

  test("a direct cross-file collection helper carries its operation identity and effect", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/schema.tsx",
        source:
          'import { collection } from "karst/db";\nexport const Task = collection("task", { status: { type: "text" } });\n',
      },
      {
        path: "app/db-helper.tsx",
        source: [
          'import { update as change } from "karst/db";',
          'export async function closeTask(id) { "use server"; return change({ collection: "task", id, data: { status: "closed" } }); }',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { closeTask as applyClose } from "./db-helper";',
          'async function close(args) { "use server"; return applyClose(args.id); }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishAnalyzed(project);
    const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/close")!;

    expect(route.capabilityImports).toEqual([{ local: "change", path: ["db"] }]);
    expect(route.tableImports).toBeUndefined();
    expect(route.drizzleOperatorImports).toBeUndefined();
    expect(route.envelope.effects).toContainEqual({
      kind: "writes",
      subject: "task.status",
      tier: "exact",
    });
  });

  test("an unrelated capability helper in a reached module grants nothing to the route", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/helpers.tsx",
        source: [
          'import { currentUser } from "karst/auth";',
          'export async function plain() { "use server"; return "plain"; }',
          'export async function identity() { "use server"; return currentUser(); }',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { plain } from "./helpers";',
          'async function run() { "use server"; return plain(); }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishAnalyzed(project);
    const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/run")!;

    expect(route.capabilityImports).toBeUndefined();
    expect(route.envelope.effects).toEqual([
      { kind: "calls", subject: "app/helpers.tsx#plain", tier: "exact" },
    ]);
  });

  test("native server projection omits an inert client route owner and retains ordinary initialization", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes as makeRoutes } from "@solidjs/router";',
          "const initialized = Date.now();",
          'function helper() { return "ok"; }',
          'export async function load() { "use server"; return helper(); }',
          "export function App() { return <main />; }",
          'export const routes = makeRoutes([{ path: "/", component: App }]);',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishProject(project);
    const emitted = artifact.serverModules?.["app/main.js"];

    expect(emitted).toContain("Date.now()");
    expect(emitted).toContain("function helper()");
    expect(emitted).toContain("function load()");
    expect(emitted).not.toContain("function App()");
    expect(emitted).not.toContain("makeRoutes");
    expect(emitted).not.toContain("const routes");
  });

  test("native server projection refuses a retained callable dependency on the client route owner", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: [
          'import { defineRoutes } from "@solidjs/router";',
          "export function App() { return <main />; }",
          'export const routes = defineRoutes([{ path: "/", component: App }]);',
          'export async function inspect() { "use server"; return routes; }',
          "",
        ].join("\n"),
      },
    ]);

    await expect(publishProject(project)).rejects.toThrow(
      expect.objectContaining({ code: "KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD" }),
    );
  });

  test("different cross-file authority meanings cannot share one route-local name", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/schema.tsx",
        source:
          'import { collection } from "karst/db";\nexport const Task = collection("task", { status: { type: "text" } });\n',
      },
      {
        path: "app/auth-helper.tsx",
        source: [
          'import { currentUser as authority } from "karst/auth";',
          'export async function identity() { "use server"; return authority(); }',
          "",
        ].join("\n"),
      },
      {
        path: "app/db-helper.tsx",
        source: [
          'import { find as authority } from "karst/db";',
          'export async function readTasks() { "use server"; return authority({ collection: "task" }); }',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { identity } from "./auth-helper";',
          'import { readTasks } from "./db-helper";',
          'async function load() { "use server"; return [identity(), readTasks()]; }',
          "",
        ].join("\n"),
      },
    ]);

    await expect(publishAnalyzed(project)).rejects.toThrow(
      expect.objectContaining({
        code: "KST_HELPER_CALL_TARGET_UNRESOLVED",
        fault: "user",
        repair: {
          id: "call-project-helper-directly",
          params: { route: "load", helper: "identity" },
        },
      }),
    );
  });

  test("native ESM publisher admits a declared package, refuses an undeclared one, keeps the drizzle entry rule and admits Node builtins", async () => {
    const admitted = await deriveProject([
      {
        path: "app/main.tsx",
        source: [
          'import { Octokit } from "octokit";',
          'async function client() { "use server"; return typeof Octokit; }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishProject(admitted, { bareImports: declaredPackages("octokit") });
    expect(artifact.serverPackages).toEqual(["drizzle-orm", "karst", "octokit"]);
    expect(artifact.serverModules!["app/main.js"]).toContain('from "octokit"');

    // The project's rule decides; a package present only as another package's dependency is refused.
    await expect(publishProject(admitted, { bareImports: declaredPackages() })).rejects.toThrow(
      expect.objectContaining({
        code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
        fault: "user",
        message: expect.stringContaining(
          '"octokit" is installed only as a dependency of another package',
        ),
        repair: {
          id: "add-direct-dependency",
          params: { package: "octokit", specifier: "octokit" },
        },
      }),
    );
    // Without dependency state, only release packages are admitted.
    await expect(publishProject(admitted)).rejects.toThrow(
      expect.objectContaining({
        code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
        repair: expect.objectContaining({ id: "add-direct-dependency" }),
      }),
    );

    // One drizzle instance per Worker: an entry the executor does not share is refused here.
    const drizzleEntry = await deriveProject([
      {
        path: "app/main.tsx",
        source: [
          'import { sql } from "drizzle-orm/sql";',
          'async function raw() { "use server"; return String(sql); }',
          "",
        ].join("\n"),
      },
    ]);
    await expect(publishProject(drizzleEntry)).rejects.toThrow(
      expect.objectContaining({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        message: expect.stringContaining('drizzle-orm entry "drizzle-orm/sql" is not admitted'),
        repair: {
          id: "republish-version",
          params: expect.objectContaining({
            reason: "package-unavailable",
            specifier: "drizzle-orm/sql",
          }),
        },
      }),
    );

    const ambient = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { readFile } from "node:fs/promises";',
            'async function load(path) { "use server"; return readFile(path); }',
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, nodeBuiltinImports: "admitted" },
    );
    const builtinArtifact = await publishProject(ambient, { nodeBuiltinImports: true });
    expect(builtinArtifact.serverPackages).toEqual(["drizzle-orm", "karst"]);
    expect(builtinArtifact.serverModules!["app/main.js"]).toContain('from "node:fs/promises"');
  });

  test.each([
    [
      'import { connect } from "karst/db/postgres";\nasync function route() { "use server"; return connect(); }\n',
      "KST_UNRESOLVED_IMPORT",
    ],
    [
      'import "karst/db/postgres";\nasync function route() { "use server"; return 1; }\n',
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
    ],
  ])("refuses a standalone collection connector in project source (%#)", async (source, code) => {
    // karst/db/postgres is the export bootstrap's connector; derivation admits no import of it.
    await expect(publishOne(source)).rejects.toMatchObject({ code });
  });

  test.each([
    [
      'import { emitStandaloneSchemaFiles } from "karst/db/schema-emit";\nasync function route() { "use server"; return emitStandaloneSchemaFiles([]); }\n',
      "KST_UNRESOLVED_IMPORT",
    ],
    [
      'import "karst/db/schema-emit";\nasync function route() { "use server"; return 1; }\n',
      "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
    ],
  ])("refuses the export's schema emitter in project source (%#)", async (source, code) => {
    // karst/db/schema-emit is the export's db:schema tool; derivation admits no import of it.
    await expect(publishOne(source)).rejects.toMatchObject({ code });
  });

  test("server emission canonicalizes an admitted bare builtin and refuses one without the opt-in", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { readFile } from "fs/promises";',
            'async function load(path) { "use server"; return readFile(path); }',
            "",
          ].join("\n"),
        },
      ],
      { routing: undefined, nodeBuiltinImports: "admitted" },
    );
    const artifact = await publishProject(project, { nodeBuiltinImports: true });
    expect(artifact.serverModules!["app/main.js"]).toContain('from "node:fs/promises"');
    expect(artifact.serverPackages ?? []).not.toContain("fs");
    await expect(publishProject(project)).rejects.toThrowError(
      expect.objectContaining({
        code: "KST_NODE_BUILTIN_IMPORT",
        repair: {
          id: "replace-node-builtin-import",
          params: { specifier: "fs/promises", setting: "execution.nodeBuiltinImports" },
        },
      }),
    );
  });

  test("project-owned table and Drizzle operator aliases ride the route and preserve exact effects", async () => {
    const project = await deriveAnalyzed([
      {
        path: "app/schema.tsx",
        source:
          'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" }, status: { type: "text" } });\n',
      },
      {
        path: "app/main.tsx",
        source: [
          'import { drizzle as database } from "karst/db";',
          'import { task as tasks } from "karst/db/schema";',
          'import { eq as equals } from "drizzle-orm";',
          'async function moveTask(args) { "use server"; database.update(tasks).set({ status: args.to }).where(equals(tasks.id, args.id)); }',
          "",
        ].join("\n"),
      },
    ]);
    const artifact = await publishAnalyzed(project);
    const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/moveTask")!;

    expect(route.tableImports).toEqual([{ local: "tasks", entity: "task" }]);
    expect(route.drizzleOperatorImports).toEqual([{ local: "equals", operator: "eq" }]);
    expect(route.envelope.effects).toContainEqual({
      kind: "writes",
      subject: "task.status",
      tier: "exact",
    });
    expect(artifact.serverPackages).toEqual(["drizzle-orm", "karst"]);
  });

  test("emits deterministic owning-module pg tables and exact physical entity identity", async () => {
    const schemaSource = [
      'import { collection } from "karst/db";',
      'export const User = collection("user", { email: { type: "text", unique: true } });',
      'export const Task = collection("task", { title: { type: "text", unique: true }, score: { type: "number" }, complete: { type: "boolean" }, due: { type: "date" }, data: { type: "blob" }, status: { type: "enum", values: ["open", "closed"] }, owner: { type: "relationship", collection: "user" } });',
      "",
    ].join("\n");
    const sources = [
      { path: "app/schema.tsx", source: schemaSource },
      {
        path: "app/main.tsx",
        source: [
          'import { drizzle as database } from "karst/db";',
          'import { task as tasks } from "karst/db/schema";',
          'async function listTasks() { "use server"; return database.select().from(tasks); }',
          "",
        ].join("\n"),
      },
    ] as const;
    const project = await deriveProject(sources);
    const first = await publishProject(project);
    const second = await publishProject(project);
    expect(first.serverModules).toEqual(second.serverModules);
    expect(first.serverTableEntities).toEqual({
      "public.task": "task",
      "public.user": "user",
    });
    expect(first.entities?.map((entity) => entity.name)).toEqual(["task", "user"]);
    expect(first.serverPackages).toEqual(["drizzle-orm", "karst"]);
    expect(first.serverModules!["app/main.js"]).toContain(
      'import { task as tasks } from "../__karst/db-schema.js";',
    );

    const emittedSchema = first.serverModules!["__karst/db-schema.js"]!;
    expect(emittedSchema).toContain('pgTable("task"');
    expect(emittedSchema).toContain('pgTable("user"');
    expect(emittedSchema).not.toContain("entity(");
    expect(emittedSchema).toContain('uuid("id").notNull()');
    expect(emittedSchema).not.toContain("smallint(");
    expect(emittedSchema).toContain('text("title")');
    expect(emittedSchema).toContain('doublePrecision("score")');
    expect(emittedSchema).toContain('boolean("complete")');
    expect(emittedSchema).toContain('timestamp("due", { withTimezone: true })');
    expect(emittedSchema).toContain('jsonb("data")');
    expect(emittedSchema).toContain('text("status", { enum: ["open", "closed"] })');
    expect(emittedSchema).toContain('uuid("ownerId")');
  });

  test("same-module collection declarations use exact generated Drizzle bindings", async () => {
    const source = [
      'import { collection, drizzle as database } from "karst/db";',
      'import { company } from "karst/db/schema";',
      'export const Company = collection("company", { name: { type: "text" } });',
      'async function createCompany(row) { "use server"; return database.insert(company).values(row); }',
      "",
    ].join("\n");
    const project = await deriveAnalyzed([{ path: "app/main.tsx", source }]);
    const artifact = await publishAnalyzed(project);
    const route = artifact.routes.find(
      (candidate) => candidate.path === "app/main.tsx/createCompany",
    )!;

    expect(route.tableImports).toEqual([{ local: "company", entity: "company" }]);
    expect(route.envelope.effects).toContainEqual({
      kind: "writes",
      subject: "company",
      tier: "exact",
    });
    expect(artifact.serverTableEntities).toEqual({ "public.company": "company" });
  });

  test("the native publisher refuses the Solid endpoint route name", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: 'async function _server() { "use server"; return 1; }\n',
      },
    ]);
    await expect(publishProject(project)).rejects.toThrow(
      expect.objectContaining({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: {
          id: "republish-version",
          params: expect.objectContaining({ reason: "invalid-layout" }),
        },
      }),
    );
  });

  test("deriveProject refuses a namespace karst/auth currentUser read during module evaluation", async () => {
    // NF KST_SERVER_FUNCTION_INVALID owns this placement: `Auth.currentUser()` at module scope never
    // reaches publication. KST_CAPABILITY_READ_AT_MODULE_LOAD remains the native capability-at-load emitter.
    await expect(
      deriveProject([
        {
          path: "app/main.tsx",
          source: [
            'import * as Auth from "karst/auth";',
            "const cached = Auth.currentUser();",
            'async function load() { "use server"; return cached; }',
            "",
          ].join("\n"),
        },
      ]),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      fault: "user",
      repair: {
        id: "fix-server-operation",
        params: {
          reason: "imported currentUser is not an admitted server-operation placement",
          callSite: "Auth",
        },
      },
    });
  });

  test("one route per exported function; identity = NF merkle root; nfProto round-trips", async () => {
    const input = await tasklyProject();
    const m = input.carrier.module;
    const art = await publishProject(input.project);

    expect(art.v).toBe(m.nf.id);
    expect(art.tenantId).toBe("tenant-a");

    // Route count = the DECLARED SERVER function count, path =
    // FunctionRef vocabulary. Asserted against `serverTierFnNodes`, not
    // `fnNodes`: TASKLY is now entirely server-marked, so a row phrased against
    // the whole namespace is equally true under the server-tier rule and under a regression to
    // "publish everything" — it would pin nothing. The population is stated so
    // the row cannot go vacuous silently if the fixture ever gains a client
    // declaration.
    expect(m.clientHandlerNodes.size).toBe(0);
    expect(m.serverTierFnNodes.size).toBe(m.fnNodes.size);
    expect(art.routes).toHaveLength(m.serverTierFnNodes.size);
    expect(art.routes.map((r) => r.path).sort()).toEqual(
      [...m.serverTierFnNodes.keys()].map((name) => `app/main.tsx/${name}`).sort(),
    );

    // Every handler points at the one native carrier module, keyed by export name.
    expect(art.residue).toEqual([]);
    for (const r of art.routes) {
      // The route path is the declaration's `module#name`; the handler export stays the name.
      expect(r.path.startsWith("app/main.tsx/")).toBe(true);
      const name = r.path.slice("app/main.tsx/".length);
      expect(r.handler).toEqual({
        kind: "module",
        module: "app/main.js",
        export: name,
        id: `nf:decl:${name}@app/main.tsx`,
      });
    }

    // nfProto is the daemon's NF wire encoding, byte-preserved, and decodes to the
    // same content id — one normalization.
    expect(art.nfProto.byteLength).toBeGreaterThan(0);
    expect(decode(new TextDecoder().decode(art.nfProto)).id).toBe(m.nf.id);
  });

  // `openPanel` is a residue-lane function so the module HAS a residue to
  // inspect (#863: a module with no server-tier function ships none).
  const ELEMENT_CHECKPOINT_SRC = [
    'async function openPanel() { "use server"; return 1; }',
    'const panel = <Panel label="Ready" />;',
    "",
  ].join("\n");

  test("publication parses TSX and leaves module-scope JSX out of the server module", async () => {
    for (const src of [
      ELEMENT_CHECKPOINT_SRC,
      ELEMENT_CHECKPOINT_SRC.replace("<Panel", "{ main: <Panel").replace("/>;", "/> };"),
    ]) {
      const art = await publishOne(src);
      const source = art.serverModules!["app/main.js"]!;
      expect(art.residue).toEqual([]);
      expect(source).toContain("function openPanel()");
      expect(source.includes("<Panel") || source.includes('"Ready"')).toBe(false);
    }
  });

  test("a catch-all route module (`[...rest].tsx`) publishes its server module", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/[...rest].tsx",
          source: 'export async function title() { "use server"; return "x"; }\n',
        },
      ],
      { routing: undefined },
    );
    const art = await publishProject(project, {}, "app/[...rest].tsx");
    expect(Object.keys(art.serverModules!)).toContain("app/%5B...rest%5D.js");
  });

  test("a server function that depends on module-scope JSX the server omits refuses", async () => {
    const refused = [
      'export const config = { title: "Hi", icon: <b>x</b> };\nexport async function getTitle() { "use server"; return config.title; }\n',
      'const items = [{ id: 1, label: "A", icon: <b>A</b> }];\nfunction labelOf(id: number) { return items.find((i) => i.id === id)?.label; }\nexport async function getLabel(id: number) { "use server"; return labelOf(id); }\n',
      'const header = <h1>Hi</h1>;\nexport async function title() { "use server"; return String(header); }\n',
      'const registry: string[] = [];\nfunction reg(el: unknown) { registry.push("x"); return el; }\nconst k = reg(<b>x</b>);\nexport async function count() { "use server"; return registry.length; }\n',
      '"use server";\nconst header = <h1>Hi</h1>;\nexport const title = async () => String(header);\n',
      // A declaration derived from the omitted one is omitted too, so its server reader refuses.
      'const items = [{ id: 1, icon: <b>A</b> }];\nconst ids = items.map((i) => i.id);\nexport async function getIds() { "use server"; return ids; }\n',
    ];
    for (const source of refused) {
      for (const effectsAnalysis of [false, true]) {
        const project = await deriveProject([{ path: "app/main.tsx", source }], {
          routing: undefined,
          effectsAnalysis,
        });
        await expect(
          effectsAnalysis ? publishAnalyzed(project) : publishProject(project),
          source,
        ).rejects.toMatchObject({
          code: "KST_SERVER_READS_CLIENT_ONLY_CODE",
          message: expect.stringContaining("is client code the server does not load"),
          repair: { id: "move-server-data-out-of-client-code" },
        });
      }
    }
    // Client code alone reads the omitted declaration: it publishes without it.
    const art = await publishOne(
      'const header = <h1>Hi</h1>;\nexport function App() { return <main>{header}</main>; }\nexport async function title() { "use server"; return "Hi"; }\n',
    );
    expect(art.serverModules!["app/main.js"]).not.toContain("<h1");
  });

  test("a declaration derived from module-scope JSX that only client code reads publishes without it", async () => {
    const art = await publishOne(
      [
        "const items = [{ id: 1, icon: <b>A</b> }];",
        "const ids = items.map((i) => i.id);",
        "const first = ids[0];",
        "export function App() { return <main>{first}{items[0].icon}</main>; }",
        'export async function title() { "use server"; return "Hi"; }',
        "",
      ].join("\n"),
    );
    const source = art.serverModules!["app/main.js"]!;
    expect(source).toContain("function title()");
    expect(source).not.toMatch(/\b(items|ids|first)\b/);
    // A server reader of the derived value refuses naming it.
    await expect(
      publishOne(
        'const items = [{ id: 1, icon: <b>A</b> }];\nconst ids = items.map((i) => i.id);\nconst first = ids[0];\nexport async function getFirst() { "use server"; return first; }\n',
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_READS_CLIENT_ONLY_CODE",
      message: expect.stringContaining('reads "first"'),
    });
  });

  test("publication drops component declarations while keeping server functions", async () => {
    const source = `
export async function recordInvocation(value: string): Promise<string> {
  "use server";
  return value;
}
async function fmt(n) {
  "use server";
  return n;
}
export function InvocationSubject(props: {}) {
  return <Text>Invocation subject</Text>;
}
const root = <InvocationSubject />;`;
    const m = await derive(source);
    expect(m.componentNodes.has("InvocationSubject")).toBe(true);

    const art = await publishOne(source);
    const emitted = art.serverModules!["app/main.js"]!;
    expect(art.residue).toEqual([]);
    expect(art.routes.map((route) => [route.path, route.handler.kind]).sort()).toEqual([
      ["app/main.tsx/fmt", "module"],
      ["app/main.tsx/recordInvocation", "module"],
    ]);
    expect(emitted).toContain("function fmt(n)");
    expect(emitted).not.toContain("InvocationSubject");
  });

  test.each([
    'const executable = 2, panel = <Panel label="Ready" />;',
    'const panel = <Panel label="Ready" />, executable = 2;',
  ])("publishes executable siblings of lowered declarators: %s", async (declarations) => {
    const artifact = await publishOne(`
async function openPanel() { "use server"; return executable; }
${declarations}`);
    const emitted = artifact.serverModules!["app/main.js"]!;
    expect(emitted).not.toContain("panel");
    expect(emitted).not.toContain("Ready");
    await expect(invokeOnlyModuleRoute(artifact, "grouped-declarations")).resolves.toBe(2);
  });

  test("omits a sibling declarator derived from an omitted element declarator", async () => {
    const art = await publishOne(`
const panel = <Panel label="Ready" />, executable = panel;
async function openPanel() { "use server"; return 1; }
`);
    const source = art.serverModules!["app/main.js"]!;
    expect(source).toContain("function openPanel()");
    expect(source).not.toMatch(/\b(panel|executable)\b/);
  });

  test("publishes grouped exported arrows and preserves initialization order", async () => {
    const artifact = await publishOne(`
"use server";
let initialized = 0;
function next() { initialized += 1; return initialized; }
const first = next(), second = next();
export const read = () => [first, second], readAgain = () => [first, second];
`);
    expect(artifact.routes.map((route) => route.path)).toEqual([
      "app/main.tsx/read",
      "app/main.tsx/readAgain",
    ]);
    await expect(invokeOnlyModuleRoute(artifact, "grouped-initializers")).resolves.toEqual([1, 2]);
  });

  test("envelopes carry the fixture's known effects", async () => {
    const input = await tasklyProject(true);
    const art = await publishAnalyzed(input.project);
    const route = (name: string) => art.routes.find((r) => r.path === `app/main.tsx/${name}`)!;
    const writes = (path: string) =>
      route(path)
        .envelope.effects.filter((e) => e.kind === "writes")
        .map((e) => e.subject)
        .sort();
    const reads = (path: string) =>
      route(path)
        .envelope.effects.filter((e) => e.kind === "reads")
        .map((e) => e.subject)
        .sort();

    // Canonical collection literals, rather than source binders, own effects.
    expect(writes("moveTask")).toEqual(["task.status"]);
    expect(reads("openTasks")).toContain("task");
    // track: hits = hits + 1 → implicit module entity write.
    expect(writes("track")).toContain("module:hits");
    // notify: currentUser() → request identity call, no writes.
    expect(route("notify").envelope.effects).toContainEqual({
      kind: "calls",
      subject: "me",
      tier: "exact",
    });
    // canMove: a pure helper — no effects, but still a route/export.
    expect(route("canMove").envelope.effects).toHaveLength(0);
  });
});

describe("entity decls ride the artifact as EntityStatements", () => {
  // Full collection schema coverage (enum / relationship / optional / default / unique).
  // Order of decls is Company then User so the sort-by-name pin is non-trivial.
  const ENTITIES_SRC =
    `import { collection } from "karst/db";
const Company = collection("company", {
  name: { type: "text", required: true },
  stage: { type: "enum", values: ["lead", "won"], required: true, default: "lead" },
  owner: { type: "relationship", collection: "user" },
  notes: { type: "text", default: "" },
});
const User = collection("user", {
  email: { type: "text", required: true, unique: true },
  name: { type: "text", required: true },
});
` + "\nfunction noop() { return 1; }\n";
  const EXPECTED_COLLECTION_ENTITIES: readonly EntityStatement[] = [
    {
      stmt: "entity",
      name: "company",
      fields: {
        name: { type: { kind: "string" } },
        stage: { type: { kind: "enum", values: ["lead", "won"] }, default: "lead" },
        ownerId: { type: { kind: "reference", entity: "user" }, optional: true },
        notes: { type: { kind: "string" }, optional: true, default: "" },
      },
      relations: {
        owner: {
          kind: "relationship",
          target: "user",
          sourceField: "ownerId",
          targetField: "id",
          required: false,
          unique: false,
        },
      },
    },
    {
      stmt: "entity",
      name: "user",
      fields: {
        email: { type: { kind: "string" }, unique: true },
        name: { type: { kind: "string" } },
      },
      relations: {},
    },
  ];

  test("a decl-free module yields no entities key (absence preserved)", async () => {
    const m = await derive('async function fmt(n) { "use server"; return n; }\n');
    expect(m.entityNodes.size).toBe(0);
    const art = await publishOne('async function fmt(n) { "use server"; return n; }\n');
    expect(art.entities).toBeUndefined();
    expect("entities" in art).toBe(false);
  });

  test("the partitioned artifact carries an unimported project schema exactly once", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: "export default function App() { return <main>ok</main>; }\n",
      },
      { path: "app/schema.ts", source: ENTITIES_SRC },
    ]);
    const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-a",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: carrier.imports, modulePath: carrier.path },
    });
    expect(artifact.entities).toEqual(EXPECTED_COLLECTION_ENTITIES);
    expect(artifact.entities?.map((entity) => entity.name)).toEqual(["company", "user"]);
    const roundTripped = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(artifact));
    const companyNode = project.files
      .find((file) => file.path === "app/schema.ts")!
      .module.nf.children.find((node) => node.children[0]?.atoms[0] === "Company")!;
    expect(entityContentIdsFromArtifact(roundTripped).get("company")).toBe(companyNode.id);
  });

  test("mixed .ts schema and server modules retain the route and complete schema NF", async () => {
    const project = await projectFrom({
      "app/App.tsx":
        'import "./App.css";\nexport default function App() { return <main>ok</main>; }\n',
      "app/schema.ts":
        'import { collection } from "karst/db";\nexport const Todo = collection("todo", { title: { type: "text" } });\n',
      "app/helper.ts": "export function decorate(value: string): string { return value; }\n",
      "app/ops.ts":
        '"use server";\nimport { decorate } from "./helper";\nexport function greeting(name: string): string { return decorate(name); }\n',
    });
    const publication = await publishPartitioned(project, {
      publication: {
        versionId: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        carrierPath: "app/App.tsx",
      },
    });
    expect(publication.diagnostics).toEqual([]);
    expect(publication.artifact?.routes).toContainEqual(
      expect.objectContaining({
        path: "app/ops.ts/greeting",
        handler: expect.objectContaining({ kind: "module" }),
      }),
    );
    expect(
      Object.keys(publication.artifact?.serverModules ?? {})
        .filter((path) => !path.startsWith("__karst/"))
        .sort(),
    ).toEqual(["app/helper.js", "app/ops.js"]);
    expect(publication.artifact?.entities?.map((entity) => entity.name)).toEqual(["todo"]);
    expect(entityContentIdsFromArtifact(publication.artifact!).has("todo")).toBe(true);
    const artifact = publication.artifact!;
    expect(admitPreviewArtifact(artifact)).toEqual([]);
    const roundTripped = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(artifact));
    expect(roundTripped.routes).toEqual(artifact.routes);
    expect(entityContentIdsFromArtifact(roundTripped).has("todo")).toBe(true);
    expect(admitPreviewArtifact({ ...artifact, serverTableEntities: {} })).toContainEqual(
      expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE" }),
    );
  });
});

const AWAIT_STORAGE = [
  'import { Storage } from "karst/storage";',
  "async function readTypeSync(ref: string) {",
  '  "use server";',
  "  return Storage.metadata(ref).contentType;",
  "}",
  "",
  "async function readTypeAwaited(ref: string) {",
  '  "use server";',
  "  const meta = await Storage.metadata(ref);",
  "  return meta.contentType;",
  "}",
  "",
].join("\n");

const SERVER_FN = [
  "export async function saveTodo(title: string): Promise<string> {",
  '  "use server";',
  "  return title;",
  "}",
  "async function fmt(n) {",
  '  "use server";',
  "  return n;",
  "}",
].join("\n");

describe("native module publication strips lowered graph data (#859)", () => {
  test("module-scope native Solid calls survive as ordinary imported calls", async () => {
    const art = await publishOne(
      [
        SERVER_FN,
        'import { createMemo, createSignal } from "solid-js";',
        "const [count, setCount] = createSignal(0);",
        "const label = createMemo(() => count() + 1);",
        "function bump() { setCount(count() + 1); }",
        "const root = <Text onTap={bump}>x</Text>;",
        "",
      ].join("\n"),
    );
    const source = art.serverModules!["app/main.js"]!;
    expect(art.residue).toEqual([]);
    expect(source).toContain("createSignal(0)");
    expect(source).toContain("createMemo(");
  });
});

// Globals Node 26 adds over Node 24. The table holds only names every supported Node defines.
const NODE_26_ADDED_GLOBALS = [
  "ErrorEvent",
  "QuotaExceededError",
  "Storage",
  "Temporal",
  "localStorage",
  "sessionStorage",
];

describe("NODE_ESM_INTRINSICS pin", () => {
  test("#859 · NODE_ESM_INTRINSICS is what a fresh worker globalThis of every supported Node defines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "karst-node-esm-intrinsics-"));
    const file = join(dir, "keys.mjs");
    try {
      await writeFile(
        file,
        [
          'import { parentPort } from "node:worker_threads";',
          "parentPort.postMessage(",
          "  Object.getOwnPropertyNames(globalThis)",
          '    .filter((key) => typeof key === "string")',
          "    .sort(),",
          ");",
          "",
        ].join("\n"),
      );
      const actual = await new Promise<string[]>((resolve, reject) => {
        const worker = new Worker(file);
        worker.once("message", (names: string[]) => {
          void worker.terminate().then(() => resolve(names), reject);
        });
        worker.once("error", reject);
      });
      const added = process.versions.node.split(".")[0] === "26" ? NODE_26_ADDED_GLOBALS : [];
      expect([...NODE_ESM_INTRINSICS, ...added].sort()).toEqual(actual);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("native module storage publication", () => {
  test("an awaited Storage read survives native publication; non-awaited property access returns undefined", async () => {
    const storageProject = await deriveAnalyzed([
      {
        path: "app/main.tsx",
        source: AWAIT_STORAGE,
      },
    ]);
    const storage = await publishAnalyzed(storageProject);
    expect(storage.residue).toEqual([]);
    const source = storage.serverModules!["app/main.js"]!;

    expect(storage.routes.map((r) => r.path).sort()).toEqual([
      "app/main.tsx/readTypeAwaited",
      "app/main.tsx/readTypeSync",
    ]);
    expect(source).toMatch(/async function readTypeAwaited/);
    expect(source).toContain("await ");
    expect(source).not.toMatch(/__awaiter|__generator/);
    const awaited = storage.routes.find((r) => r.path === "app/main.tsx/readTypeAwaited")!;
    expect(awaited.envelope.effects).toContainEqual({
      kind: "reads",
      subject: "storage",
      tier: "exact",
    });

    const artifactRoot = await mkdtemp(join(tmpdir(), "karst-native-storage-"));
    const executor = new ModuleExecutor({
      artifactRoot,
      tenantId: storage.tenantId,
      deadlineMs: 1_000,
    });
    try {
      await executor.loadVersion(
        "native-storage",
        storage.serverModules,
        storage.routes,
        storage.serverPackages,
        storage.v,
      );
      const invoke = async (name: string) => {
        const route = storage.routes.find(
          (candidate) => candidate.path === `app/main.tsx/${name}`,
        )!;
        if (route.handler.kind !== "module") throw new Error("expected native storage route");
        return executor.invoke("native-storage", route.handler.id, ["r1"], {
          event: {
            url: "http://karst.test/_server",
            method: "POST",
            headers: [],
          },
          capabilityCall: (capabilityPath, args) => {
            expect(capabilityPath).toEqual(["storage", "metadata"]);
            return Promise.resolve({ contentType: `image/png:${String(args[0])}` });
          },
        });
      };

      expect(await invoke("readTypeAwaited")).toBe("image/png:r1");
      expect(await invoke("readTypeSync")).toBeUndefined();
    } finally {
      await executor.disposeAll();
      await rm(artifactRoot, { recursive: true, force: true });
    }
  });
});

const NF_PROFILE: NfExecutionProfile = {
  id: "bounded-nf/server-v1",
  interpreterAbi: "interpreter/1",
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  projection: "server",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: {
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  },
  invocationResources: {
    fuel: 100_000,
    allocation: 100_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  },
};

async function projectFrom(
  files: Readonly<Record<string, string>>,
  options?: Parameters<typeof deriveProject>[1],
): Promise<Awaited<ReturnType<typeof deriveProject>>> {
  return deriveProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    options,
  );
}

/**
 * A project rule declaring exactly `names`; release packages are admitted
 * and every other package is refused as installed only transitively.
 */
function declaredPackages(...names: string[]): BareImportRule {
  return bareImportRuleV1(`declared:${names.join(",")}`, (specifier) => {
    const name = specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : specifier.split("/")[0]!;
    return names.includes(name) ||
      name === "drizzle-orm" ||
      name === "solid-js" ||
      name === "karst" ||
      name.startsWith("@solidjs/")
      ? null
      : {
          code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
          fault: "user",
          params: { specifier, package: name, reason: "transitive-only" },
          repair: { id: "add-direct-dependency", params: { package: name, specifier } },
        };
  });
}

/** The prepared server NF record the producer registered for `artifact`, with its units in roster order. */
function issuedRecordOf(artifact: VersionArtifact | undefined): IssuedServerRecord | undefined {
  const id = artifact?.serverRecordId;
  return id === undefined ? undefined : issuedServerRecordOf(id);
}

function unitsOf(issued: IssuedServerRecord | undefined): NfUnitV1[] {
  return (
    issued?.record.units.map(
      (row) => JSON.parse(new TextDecoder().decode(issued.units.get(row.unitId)!)) as NfUnitV1,
    ) ?? []
  );
}

/**
 * The interpreted unit's own effect row of `name` in `path` (its summary's exported signature),
 * which the unit's linked analysis derives apart from the route's callable closure.
 */
function unitRowEffectsOf(
  issued: IssuedServerRecord | undefined,
  path: string,
  name: string,
): readonly string[] {
  const row = unitsOf(issued)
    .find((unit) => unit.path === path)!
    .summary.effects.find((candidate) => candidate.name === name)!;
  return (
    row.signature as {
      readonly effects: readonly { readonly kind: string; readonly subject: string }[];
    }
  ).effects.map((effect) => `${effect.kind} ${effect.subject}`);
}

/** The envelope effects of the route at `path`, as `kind subject` text. */
function routeEffectsOf(
  routes: readonly {
    readonly path: string;
    readonly envelope: { readonly effects: readonly unknown[] };
  }[],
  path: string,
): readonly string[] {
  return (
    routes.find((route) => route.path === path)!.envelope.effects as readonly {
      readonly kind: string;
      readonly subject: string;
    }[]
  ).map((effect) => `${effect.kind} ${effect.subject}`);
}

/** The interpreted routes: the record units' `server.routes` rows. */
function unitRoutesOf(issued: IssuedServerRecord | undefined) {
  return unitsOf(issued).flatMap((unit) => unit.server?.routes ?? []);
}

/**
 * Publishes through the shared-profile path (`DEFAULT_ADMISSION_CONFIGURATION_V1`: ESM by default,
 * `"use interpreter"` selects relaxed interpretation). Without an admission configuration a linked
 * partition refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-profile`.
 */
async function publishPartitioned(
  project: Awaited<ReturnType<typeof deriveProject>>,
  extra: Omit<BuildArtifactOptions, "project"> = {},
  admissionConfiguration: AdmissionConfigurationV1 | null = DEFAULT_ADMISSION_CONFIGURATION_V1,
): Promise<{
  readonly artifact?: VersionArtifact;
  readonly issued?: IssuedServerRecord;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly reason: string;
    readonly modulePath?: string;
    readonly localName?: string;
    readonly repair: { readonly id: string };
  }[];
}> {
  try {
    const carrierPath = extra.modulePath ?? project.files[0]!.path;
    const carrier = project.files.find((file) => file.path === carrierPath) ?? project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-a",
      profile: NF_PROFILE,
      ...(admissionConfiguration === null ? {} : { admissionConfiguration }),
      base: {
        imports: extra.imports ?? carrier.imports,
        modulePath: carrierPath,
        ...extra,
      },
    });
    const issued = issuedRecordOf(artifact);
    return { artifact, ...(issued === undefined ? {} : { issued }), diagnostics: [] };
  } catch (error) {
    if (error instanceof NfPublicationError) {
      return { diagnostics: error.diagnostics };
    }
    throw error;
  }
}

const analyzedProjectFrom = (files: Readonly<Record<string, string>>) =>
  projectFrom(files, { routing: undefined, effectsAnalysis: true });
const publishPartitionedAnalyzed = (
  project: Awaited<ReturnType<typeof deriveProject>>,
  extra: Omit<BuildArtifactOptions, "project"> = {},
) => publishPartitioned(project, extra, ANALYSIS_ON);

function projectWithCompiledOnlyMarker(
  project: Awaited<ReturnType<typeof deriveProject>>,
  marker: { readonly kind: NormNode["kind"]; readonly atoms: readonly string[] },
): Awaited<ReturnType<typeof deriveProject>> {
  const file = project.files[0]!;
  const declaration = file.module.nf.children.find((node) => node.kind === "FuncDecl")!;
  const body = declaration.children[2]!;
  const template = body.children[0]!;
  const nextDeclaration: NormNode =
    marker.kind === "FuncDecl"
      ? Object.freeze({
          ...declaration,
          atoms: Object.freeze([declaration.atoms[0]!, ...marker.atoms]),
        })
      : Object.freeze({
          ...declaration,
          children: Object.freeze([
            declaration.children[0]!,
            declaration.children[1]!,
            Object.freeze({
              ...body,
              children: Object.freeze([
                ...body.children,
                Object.freeze({
                  ...template,
                  kind: marker.kind,
                  atoms: Object.freeze([...marker.atoms]),
                  children: Object.freeze([]),
                }) as NormNode,
              ]),
            }),
          ]),
        });
  const nf: NormNode = Object.freeze({
    ...file.module.nf,
    children: Object.freeze(
      file.module.nf.children.map((node) => (node === declaration ? nextDeclaration : node)),
    ),
  });
  return {
    ...project,
    files: Object.freeze([
      {
        ...file,
        module: Object.freeze({ ...file.module, nf }),
      },
    ]),
  };
}

function serverModuleSourcePaths(artifact: VersionArtifact | undefined): string[] {
  return Object.keys(artifact?.serverModules ?? {})
    .filter((path) => !path.startsWith("__karst/"))
    .map((path) => path.replace(/\.js$/u, ".tsx"))
    .sort();
}

describe("NF publication", () => {
  test.each([
    ["async declaration", { kind: "FuncDecl", atoms: ["async"] }],
    ["generator declaration", { kind: "FuncDecl", atoms: ["generator"] }],
    ["async-generator declaration", { kind: "FuncDecl", atoms: ["async-generator"] }],
    ["async arrow", { kind: "Arrow", atoms: ["async"] }],
    ["generator function expression", { kind: "FunctionExpr", atoms: ["generator"] }],
    ["for-await loop", { kind: "ForOf", atoms: ["const", "await"] }],
  ] as const)("forced NF refuses a compiled-only %s before activation", async (_label, marker) => {
    const base = await projectFrom({
      "app/main.tsx": `"use server";\n"use interpreter";\nexport function read() { return 1; }\n`,
    });
    const result = deriveServerPartitionPlan({
      project: projectWithCompiledOnlyMarker(base, marker),
      routes: [],
      profile: NF_PROFILE,
    });
    expect(result).toEqual({
      ok: false,
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "unsupported-construct",
          modulePath: "app/main.tsx",
          localName: "read",
          repair: {
            id: "choose-supported-execution-profile",
            params: { reason: "unsupported-construct", binding: "read" },
          },
        },
      ],
    });
  });

  test("compiled-only markers remain admitted in a forced ESM module", async () => {
    const base = await projectFrom({
      "app/main.tsx": `"use server";\n"use esm";\nexport function read() { return 1; }\n`,
    });
    const result = deriveServerPartitionPlan({
      project: projectWithCompiledOnlyMarker(base, { kind: "FuncDecl", atoms: ["async"] }),
      routes: [],
      profile: NF_PROFILE,
    });
    expect(result).toEqual({ ok: true });
  });

  test("accepted artifact authority refuses absent or duplicate carriers before building", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";\nexport function add(x) { return x + 1; }\n`,
    });
    const missingCarrier = buildAcceptedProjectArtifact({
      project,
      tenantId: "tenant-fixture",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "b3:accepted-version",
        carrierPath: "app/missing.tsx",
      },
    });
    await expect(missingCarrier).rejects.toMatchObject({
      code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED",
      fault: "system",
      reason: "publication-carrier-path-unreadable",
      repair: {
        id: "report-system-fault",
        params: { component: "correspondence-certificate" },
      },
    });
    await expect(missingCarrier).rejects.toHaveProperty("repair.params", {
      component: "correspondence-certificate",
      path: "app/missing.tsx",
    });
    const duplicateCarrier = buildAcceptedProjectArtifact({
      project: { ...project, files: [...project.files, project.files[0]!] },
      tenantId: "tenant-fixture",
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: {
        kind: "publication",
        versionId: "b3:accepted-version",
        carrierPath: "app/main.tsx",
      },
    });
    await expect(duplicateCarrier).rejects.toMatchObject({
      code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED",
      fault: "system",
      reason: "publication-carrier-path-ambiguous",
      repair: {
        id: "report-system-fault",
        params: { component: "correspondence-certificate" },
      },
    });
    await expect(duplicateCarrier).rejects.toHaveProperty("repair.params", {
      component: "correspondence-certificate",
      path: "app/main.tsx",
    });
  });

  test("use server plus use interpreter owns the route module as NF", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
export function add(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.issued).toBeDefined();
    // The image carries no interpreted route rows; the record's server unit carries the route.
    expect(
      publication.artifact?.routes.filter((route) => route.path === "app/main.tsx/add"),
    ).toEqual([]);
    expect(unitRoutesOf(publication.issued)).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/add",
        handler: expect.objectContaining({ partitionId: "nf", entryId: "app/main.tsx#add" }),
      }),
    ]);
    expect(publication.issued!.record.entries).toEqual([
      expect.objectContaining({
        entryId: "app/main.tsx#add",
        modulePath: "app/main.tsx",
        exportName: "add",
      }),
    ]);
    expect(publication.issued!.record.units.map((row) => row.path)).toEqual(["app/main.tsx"]);
    expect(serverModuleSourcePaths(publication.artifact)).not.toContain("app/main.tsx");
  });

  test("an unconstrained authored route module remains ESM-owned", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
export function add(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.artifact?.serverRecordId).toBeUndefined();
    expect(publication.artifact?.routes).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/add",
        handler: expect.objectContaining({ kind: "module", export: "add" }),
      }),
    ]);
    expect(serverModuleSourcePaths(publication.artifact)).toContain("app/main.tsx");
  });

  test("ordinary session publication names the interpreted route handler in the server unit", async () => {
    const artifact = await publishOne(
      `"use server";
"use interpreter";
export function add(x) { return x + 1; }
`,
      {},
      DEFAULT_ADMISSION_CONFIGURATION_V1,
    );
    const issued = issuedRecordOf(artifact);
    expect(issued).toBeDefined();
    expect(artifact.routes).toEqual([]);
    expect(unitRoutesOf(issued)).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/add",
        handler: {
          partitionId: "nf",
          entryId: "app/main.tsx#add",
          id: `nf:decl:add@${artifact.canonicalProject!.files[0]!.module.id}`,
        },
      }),
    ]);
  });

  test("ordinary publication without an admission configuration refuses a linked partition", async () => {
    await expect(
      publishOne(`"use server";
"use interpreter";
export function add(x) { return x + 1; }
`),
    ).rejects.toMatchObject({
      diagnostics: [
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-profile",
          modulePath: "app/main.tsx",
          repair: expect.objectContaining({ id: "choose-supported-execution-profile" }),
        }),
      ],
    });
  });

  test("ordinary session publication keeps use esm as an exact module route", async () => {
    const artifact = await publishOne(`"use server";
"use esm";
export function add(x) { return x + 1; }
`);
    expect(artifact.serverRecordId).toBeUndefined();
    expect(artifact.routes.find((route) => route.path === "app/main.tsx/add")?.handler).toEqual({
      kind: "module",
      module: "app/main.js",
      export: "add",
      id: "nf:decl:add@app/main.tsx",
    });
  });

  test("use interpreter publishes a typed named server FuncDecl as an NF route", async () => {
    const artifact = await publishOne(
      `"use server";
"use interpreter";
export async function add(x: number): Promise<number> { return x + 1; }
    `,
      {},
      DEFAULT_ADMISSION_CONFIGURATION_V1,
    );
    const issued = issuedRecordOf(artifact);
    const declaration = artifact.canonicalProject!.files[0]!.module.children.find(
      (node) => node.kind === "FuncDecl" && node.atoms[1] === "server",
    )!;
    expect(unitsOf(issued).map((unit) => unit.owned)).toEqual([
      [
        expect.objectContaining({
          localName: "add",
          nodeId: declaration.id,
          cellKind: "definition",
        }),
      ],
    ]);
    expect(issued!.record.entries).toEqual([
      expect.objectContaining({ entryId: "app/main.tsx#add", exportName: "add" }),
    ]);
    expect(artifact.routes).toEqual([]);
    expect(unitRoutesOf(issued)).toEqual([
      expect.objectContaining({
        path: "app/main.tsx/add",
        handler: expect.objectContaining({ entryId: "app/main.tsx#add" }),
      }),
    ]);
    expect(serverModuleSourcePaths(artifact)).toEqual([]);
    expect(nfKinds(artifact.canonicalProject!.files[0]!.module)).toContain("FuncDecl");
  });

  test("a use interpreter helper reachable only from NF joins the NF partition", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `"use server";
"use interpreter";
export function helper(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.issued?.record.units.map((row) => row.path)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
    expect(serverModuleSourcePaths(publication.artifact)).toEqual([]);
    // The complete multi-file envelope is published in canonical path order.
    expect(publication.artifact?.canonicalProject?.files.map((file) => file.path)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
    expect(publication.artifact?.canonicalProject?.exports.map((row) => row.name).sort()).toEqual([
      "helper",
      "run",
    ]);
  });

  // An escaped record's methods run with the record as `this` (#1372 cause 2).
  const RECORD_THIS_FORMS: readonly (readonly [string, string, boolean])[] = [
    ["a returned record", `const n = 1; return { n, get() { return this.n; } };`, false],
    [
      "String",
      `const o = { n: 1, toString() { return String(this.n); } }; return String(o);`,
      false,
    ],
    [
      "join",
      `const o = { n: 1, toString() { return String(this.n); } }; return [o].join();`,
      false,
    ],
    ["toJSON", `const o = { n: 1, toJSON() { return this.n; } }; return JSON.stringify(o);`, false],
    ["Object.keys", `const o = { n: 1, get() { return this.n; } }; return Object.keys(o);`, false],
    [
      "a computed-key method",
      `const k = "g"; const o = { n: 1, [k]() { return this.n + 1; } }; return o;`,
      false,
    ],
    [
      "a method reading a capability from this",
      `const o = { run: act, m() { return this.run(); } }; return o;`,
      true,
    ],
    [
      "a method calling a capability it wrote to this",
      `const q = { a: act }; return { k: () => 1, arm() { this.k = q.a; }, fire() { return this.k(); } };`,
      true,
    ],
    [
      "a method passing its own capability to a function on this",
      `const q = { a: act }; return { k: (f) => 1, m() { return this.k(q.a); } };`,
      true,
    ],
  ];

  test.each(
    RECORD_THIS_FORMS.flatMap(([name, body, charged]) => [
      ["ESM", name, "", body, charged] as const,
      ["interpreted", name, '"use interpreter";\n', body, charged] as const,
    ]),
  )(
    "%s: %s publishes with the record as this",
    async (_executor, _name, directive, body, charged) => {
      const publication = await publishPartitionedAnalyzed(
        await analyzedProjectFrom({
          "app/main.tsx": `"use server";
${directive}import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
export async function run() { ${body} }
`,
        }),
      );
      expect(publication.diagnostics).toEqual([]);
      const routes =
        directive === "" ? publication.artifact!.routes : unitRoutesOf(publication.issued);
      const run = routes.find((route) => route.envelope.name === "run")!;
      const grant = expect.objectContaining({ kind: "calls", subject: "storage.grantUpload" });
      if (charged) expect(run.envelope.effects).toContainEqual(grant);
      else expect(run.envelope.effects).not.toContainEqual(grant);
    },
  );

  test.each([
    ["ESM", ""],
    ["interpreted", '"use interpreter";\n'],
  ])(
    "%s: a record whose method reads this, handed to a package function, publishes charged",
    async (_executor, directive) => {
      const publication = await publishPartitionedAnalyzed(
        await analyzedProjectFrom({
          "app/main.tsx": `"use server";
${directive}import { Octokit } from "octokit";
import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
export async function run() { return Octokit({ run: act, m() { return this.run(); } }); }
`,
        }),
        { bareImports: declaredPackages("octokit") },
      );
      expect(publication.diagnostics).toEqual([]);
      const routes =
        directive === "" ? publication.artifact!.routes : unitRoutesOf(publication.issued);
      expect(
        routes.find((route) => route.envelope.name === "run")!.envelope.effects,
      ).toContainEqual(expect.objectContaining({ kind: "calls", subject: "storage.grantUpload" }));
    },
  );

  // A record method escaping alone may be called with any receiver, and a stream source's members
  // may change after the stream holds it: each refuses on both executors.
  test.each(
    [
      [
        "read after a stream ran its start",
        "const src = { k: (f) => 1, start(c) { this.n = 1; }, pull(c) { return this.k(q.a); } }; new ReadableStream(src); return Octokit(src.pull);",
      ],
      [
        "read from where its start stored this",
        "const box = { x: null }; const src = { k: (f) => 1, start(c) { box.x = this; }, pull(c) { return this.k(q.a); } }; new ReadableStream(src); return Octokit(box.x.pull);",
      ],
      [
        "of a stream source a package callback rewrites",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } }; const s = new ReadableStream(src); Octokit(() => { src.k = Octokit; }); return new Response(s);",
      ],
      [
        "of a stream source a returned closure rewrites",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } }; const s = new ReadableStream(src); return [s, () => { src.k = (f) => f(); }];",
      ],
      [
        "of a stream source a returned closure rewrites with its argument",
        "const src = { k: (f) => 1, pull(c) { return this.k(q.a); } }; const s = new ReadableStream(src); return [s, (g) => { src.k = g; }];",
      ],
    ].flatMap(([name, body]) => [
      ["ESM", name!, "", body!] as const,
      ["interpreted", name!, '"use interpreter";\n', body!] as const,
    ]),
  )("%s: a record method %s refuses", async (_executor, _name, directive, body) => {
    // ESM throws the analysis refusal; the interpreter reports it as a publication diagnostic.
    const codes = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use server";
${directive}import { Octokit } from "octokit";
import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
const q = { a: act };
export async function run() { ${body} }
`,
      }),
      { bareImports: declaredPackages("octokit") },
    ).then(
      (publication) => publication.diagnostics.map((row) => row.code),
      (error: { readonly code: string }) => [error.code],
    );
    expect(codes).toContainEqual(
      expect.stringMatching(/^(?:KST_UNSUPPORTED_SOURCE_FORM|KST_EXECUTION_PROFILE_UNSUPPORTED)$/),
    );
  });

  // Another module's top-level const (effects admission plan T3, T4): each form publishes with the
  // envelope of the `export function` form, the grant included, on both executors.
  const DECLARED = "export function h() { return act(); }";
  const IMPORTED_VALUE_FORMS: readonly (readonly [
    name: string,
    value: readonly [exports: string, body: string],
    declared: readonly [exports: string, body: string],
    charged: boolean,
  ])[] = [
    [
      "a const arrow",
      ["export const h = () => act();", "return h();"],
      [DECLARED, "return h();"],
      true,
    ],
    [
      "a record method reading this",
      [
        "export const h = { m() { return this.g(); }, async g() { return act(); } };",
        "return h.m();",
      ],
      [DECLARED, "return h();"],
      true,
    ],
    [
      "a function passed to another imported helper",
      ["export const h = () => act();", "return consume(h);"],
      [DECLARED, "return consume(h);"],
      true,
    ],
    [
      "a frozen record of a capability closure",
      ["export const h = Object.freeze({ k: () => act() });", "return h.k();"],
      [DECLARED, "return h();"],
      true,
    ],
    [
      "a record method calling an imported function field",
      ["export const h = { run: act, m() { return this.run(); } };", "return h.m();"],
      [DECLARED, "return h();"],
      true,
    ],
    [
      "a primitive",
      ["export const h = 1;", "return h + 1;"],
      ["export function h() { return 1; }", "return h() + 1;"],
      false,
    ],
    [
      "a frozen array",
      ["export const h = Object.freeze([1, 2]);", "return h.length;"],
      ["export function h() { return Object.freeze([1, 2]); }", "return h().length;"],
      false,
    ],
    [
      "a spread of plain data",
      ["const BASE = { a: 1 };\nexport const h = { ...BASE };", "return h.a;"],
      ["const BASE = { a: 1 };\nexport function h() { return { ...BASE }; }", "return h().a;"],
      false,
    ],
    [
      "a record of another plain const",
      ["const A = 1;\nexport const h = { a: A };", "return h.a;"],
      ["const A = 1;\nexport function h() { return { a: A }; }", "return h().a;"],
      false,
    ],
  ];

  test.each(
    IMPORTED_VALUE_FORMS.flatMap(([name, value, declared, charged]) => [
      ["ESM", name, "", value, declared, charged] as const,
      ["interpreted", name, '"use interpreter";\n', value, declared, charged] as const,
    ]),
  )(
    "%s: reading %s of another module publishes as the export function form",
    async (_executor, _name, directive, value, declared, charged) => {
      const envelopeOf = async ([exports, body]: readonly [string, string]) => {
        const publication = await publishPartitionedAnalyzed(
          await analyzedProjectFrom({
            "app/act.tsx": `"use server";
${directive}import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
`,
            "app/u.ts": `${directive}import { act } from "./act";
${exports}
export function consume(f) { return f(); }
`,
            "app/main.tsx": `"use server";
${directive}import { h, consume } from "./u";
export async function run() { ${body} }
`,
          }),
          { modulePath: "app/main.tsx" },
        );
        expect(publication.diagnostics).toEqual([]);
        if (directive !== "" && charged) {
          expect(unitRowEffectsOf(publication.issued, "app/main.tsx", "run")).toContain(
            "calls storage.grantUpload",
          );
        }
        const routes =
          directive === "" ? publication.artifact!.routes : unitRoutesOf(publication.issued);
        const effects: readonly unknown[] = routes.find(
          (route) => route.path === "app/main.tsx/run",
        )!.envelope.effects;
        return (effects as readonly { readonly kind: string; readonly subject: string }[])
          .map((effect) => `${effect.kind} ${effect.subject}`)
          .filter((effect) => !effect.endsWith("app/u.ts#h"));
      };
      const effects = await envelopeOf(value);
      expect(effects).toEqual(await envelopeOf(declared));
      if (charged) expect(effects).toContain("calls storage.grantUpload");
      else expect(effects).toEqual([]);
    },
  );

  // The forms of another module's value that still refuse on both executors: a function some
  // module stores in module state, which a route's effects cannot follow.
  const STORED_VALUE_FORMS: readonly (readonly [
    name: string,
    files: Readonly<Record<string, string>>,
    main: string,
  ])[] = [
    [
      "a list its module stores a function in (#1376)",
      {
        "app/u.ts":
          'import { act } from "./act";\nexport const list = [];\nlist.push(() => act());',
      },
      'import { list } from "./u";\nexport async function run() { return list[0](); }',
    ],
    [
      "an imported function given to a helper that stores it",
      {
        "app/u.ts": 'import { act } from "./act";\nexport function h() { return act(); }',
        "app/reg.ts": "const stored = [];\nexport function reg(f) { stored.push(f); }",
      },
      'import { h } from "./u";\nimport { reg } from "./reg";\nexport async function run() { reg(h); return 1; }',
    ],
    [
      "an imported const arrow given to a helper that stores it",
      {
        "app/u.ts": 'import { act } from "./act";\nexport const h = () => act();',
        "app/reg.ts": "const stored = [];\nexport function reg(f) { stored.push(f); }",
      },
      'import { h } from "./u";\nimport { reg } from "./reg";\nexport async function run() { reg(h); return 1; }',
    ],
    [
      "plain data its module's function writes a function into",
      {
        "app/u.ts":
          'import { act } from "./act";\nexport const h = { a: 1 };\nexport function set() { h.a = act; }',
      },
      'import { h } from "./u";\nexport async function run() { return h.a(); }',
    ],
    [
      "plain data built on a list its module stores a function in",
      {
        "app/v.ts":
          'import { act } from "./act";\nexport const list = [];\nlist.push(() => act());',
        "app/u.ts": 'import { list } from "./v";\nexport const h = { list };',
      },
      'import { h } from "./u";\nexport async function run() { return h.list[0](); }',
    ],
    [
      "a computed value the reader pushes into its own list",
      {
        "app/u.ts":
          'import { act } from "./act";\nexport const h = Object.freeze({ k: () => act() });',
      },
      'import { h } from "./u";\nconst box = [];\nbox.push(h);\nexport async function run() { return box[0].k(); }',
    ],
    [
      "a computed value a reader's let is reassigned to",
      {
        "app/u.ts":
          'import { act } from "./act";\nexport const h = Object.freeze({ k: () => 1 });\nexport const g = Object.freeze({ k: () => act() });',
      },
      'import { h, g } from "./u";\nlet cur = h;\nexport async function set() { cur = g; }\nexport async function run() { return cur.k(); }',
    ],
  ];

  test.each(
    STORED_VALUE_FORMS.flatMap(([name, files, main]) => [
      ["ESM", name, "", files, main] as const,
      ["interpreted", name, '"use interpreter";\n', files, main] as const,
    ]),
  )("%s: %s refuses at publish", async (_executor, _name, directive, files, main) => {
    const codes = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/act.tsx": `"use server";
${directive}import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
`,
        ...Object.fromEntries(
          Object.entries(files).map(([path, text]) => [path, directive + text]),
        ),
        "app/main.tsx": `"use server";\n${directive}${main}\n`,
      }),
      { modulePath: "app/main.tsx" },
    ).then(
      (publication) => publication.diagnostics.map((row) => row.code),
      (error: { readonly code: string }) => [error.code],
    );
    expect(codes).toEqual(["KST_VALUE_HELD_IN_MODULE_STATE"]);
  });
  // A "use server" function held by module code is KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE's, at project derivation
  // (capability-through-closure.test.ts); a server body's `consume(act)` admits there.

  // A route that reaches another module's value by other paths than a direct read (effects
  // admission plan T4): the interpreted envelope equals the ESM one, and both carry the grant.
  const ACT_RECORD =
    'import { act } from "./act";\nexport const h = Object.freeze({ k: () => act() });';
  test.each([
    [
      "through the reader's own const",
      { "app/u.ts": ACT_RECORD },
      'import { h } from "./u";\nconst x = h;\nexport async function run() { return x.k(); }',
    ],
    [
      "nested in the reader's own record",
      { "app/u.ts": ACT_RECORD },
      'import { h } from "./u";\nconst x = { inner: h };\nexport async function run() { return x.inner.k(); }',
    ],
    [
      "in the reader's own arrow",
      { "app/u.ts": ACT_RECORD },
      'import { h } from "./u";\nconst f = () => h.k();\nexport async function run() { return f(); }',
    ],
    [
      "in a callback",
      { "app/u.ts": ACT_RECORD },
      'import { h } from "./u";\nexport async function run() { return [1].map(() => h.k())[0]; }',
    ],
    [
      "converted by JSON.stringify",
      {
        "app/u.ts":
          'import { act } from "./act";\nexport const h = { toJSON() { return act(); } };',
      },
      'import { h } from "./u";\nexport async function run() { return JSON.stringify(h); }',
    ],
    [
      "read without a call",
      { "app/u.ts": ACT_RECORD },
      'import { h } from "./u";\nexport async function run() { return typeof h; }',
    ],
    [
      "an imported const arrow held by the reader's record",
      { "app/u.ts": 'import { act } from "./act";\nexport const h = () => act();' },
      'import { h } from "./u";\nconst handlers = { go: h };\nexport async function run() { return handlers.go(); }',
    ],
    [
      "an array of a capability closure",
      {
        "app/u.ts": 'import { act } from "./act";\nexport const h = Object.freeze([() => act()]);',
      },
      'import { h } from "./u";\nexport async function run() { return h[0](); }',
    ],
    [
      "a class held in a record",
      {
        "app/u.ts":
          'import { act } from "./act";\nclass C { static go() { return act(); } }\nexport const h = { C };',
      },
      'import { h } from "./u";\nexport async function run() { return h.C.go(); }',
    ],
    [
      "a class alias",
      {
        "app/u.ts":
          'import { act } from "./act";\nclass C { static go() { return act(); } }\nexport const h = C;',
      },
      'import { h } from "./u";\nexport async function run() { return h.go(); }',
    ],
    [
      "an alias of another module's const arrow",
      {
        "app/v.ts": 'import { act } from "./act";\nexport const g = () => act();',
        "app/u.ts": 'import { g } from "./v";\nexport const h = g;',
      },
      'import { h } from "./u";\nexport async function run() { return h(); }',
    ],
    [
      "a re-export",
      { "app/v.ts": ACT_RECORD, "app/u.ts": 'export { h } from "./v";' },
      'import { h } from "./u";\nexport async function run() { return h.k(); }',
    ],
    [
      "a spread of another module's value",
      {
        "app/v.ts": ACT_RECORD.replace("const h", "const g"),
        "app/u.ts": 'import { g } from "./v";\nexport const h = { ...g };',
      },
      'import { h } from "./u";\nexport async function run() { return h.k(); }',
    ],
    [
      "a value holding another module's value",
      {
        "app/v.ts": ACT_RECORD.replace("const h", "const g"),
        // `Object.freeze({ g })` refuses: `Object.freeze` is not shown to only call `g`.
        "app/u.ts": 'import { g } from "./v";\nexport const h = { g };',
      },
      'import { h } from "./u";\nexport async function run() { return h.g.k(); }',
    ],
    [
      "a class alias's static getter",
      {
        "app/u.ts":
          'import { act } from "./act";\nclass C { static get v() { return act(); } }\nexport const h = C;',
      },
      'import { h } from "./u";\nexport async function run() { return h.v; }',
    ],
    [
      "in a closure a load-time call of the reader holds",
      { "app/u.ts": 'import { act } from "./act";\nexport const h = () => act();' },
      'import { h } from "./u";\nconst x = Object.freeze({ go: () => h() });\nexport async function run() { return x.go(); }',
    ],
  ] as const)(
    "interpreted: a value reached %s is charged as on ESM",
    async (_name, files, main) => {
      const effectsOf = async (directive: string) => {
        const publication = await publishPartitionedAnalyzed(
          await analyzedProjectFrom({
            "app/act.tsx": `"use server";
${directive}import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
`,
            ...Object.fromEntries(
              Object.entries(files).map(([path, text]) => [path, directive + text]),
            ),
            "app/main.tsx": `"use server";\n${directive}${main}\n`,
          }),
          { modulePath: "app/main.tsx" },
        );
        expect(publication.diagnostics).toEqual([]);
        // The unit's own row charges the grant too (its linked analysis, apart from the route's).
        if (directive !== "") {
          expect(unitRowEffectsOf(publication.issued, "app/main.tsx", "run")).toContain(
            "calls storage.grantUpload",
          );
        }
        return routeEffectsOf(
          directive === "" ? publication.artifact!.routes : unitRoutesOf(publication.issued),
          "app/main.tsx/run",
        );
      };
      const interpreted = await effectsOf('"use interpreter";\n');
      expect(interpreted).toEqual(await effectsOf(""));
      expect(interpreted).toContain("calls storage.grantUpload");
    },
  );

  test("interpreted: a value of a compiled module's function in another unit's record is charged", async () => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/act.tsx": `"use server";
import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
`,
        "app/v.ts": 'import { act } from "./act";\nexport function helper() { return act(); }',
        "app/u.ts":
          '"use interpreter";\nimport { helper } from "./v";\nexport const h = { a: helper };',
        "app/main.tsx":
          '"use server";\n"use interpreter";\nimport { h } from "./u";\nexport async function run() { return h.a(); }\n',
      }),
      { modulePath: "app/main.tsx" },
    );
    expect(publication.diagnostics).toEqual([]);
    expect(routeEffectsOf(unitRoutesOf(publication.issued), "app/main.tsx/run")).toContain(
      "calls storage.grantUpload",
    );
    expect(unitRowEffectsOf(publication.issued, "app/main.tsx", "run")).toContain(
      "calls storage.grantUpload",
    );
  });

  // A callable-less "use server" export is a route the host holds: ESM publishes it with no effects.
  test.each([
    ["ESM", ""],
    ["interpreted", '"use interpreter";\n'],
  ])(
    "%s: a use server module's exported const publishes, and another module reads it",
    async (_executor, directive) => {
      const publication = await publishPartitionedAnalyzed(
        await analyzedProjectFrom({
          "app/u.ts": `"use server";\n${directive}export const K = 1;\nexport async function one() { return K; }\n`,
          "app/main.tsx": `"use server";\n${directive}import { K } from "./u";\nexport async function run() { return K + 1; }\n`,
        }),
        { modulePath: "app/main.tsx" },
      );
      expect(publication.diagnostics).toEqual([]);
      const routes =
        directive === "" ? publication.artifact!.routes : unitRoutesOf(publication.issued);
      expect(routes.map((route) => [route.path, route.envelope.effects]).sort()).toEqual([
        ["app/main.tsx/run", []],
        ["app/u.ts/K", []],
        ["app/u.ts/one", []],
      ]);
    },
  );

  test.each([
    ["a replace callback", `return "a".replace("a", () => { currentUser(); return "b"; });`],
    ["a toSorted comparator", `return [1, 2].toSorted(() => { currentUser(); return 0; });`],
    ["a reduceRight callback", `return [1, 2].reduceRight(() => { currentUser(); return 0; });`],
    [
      "a member read as a value",
      `const f = "a".replace; return f("a", () => { currentUser(); return "b"; });`,
    ],
  ])("a relaxed route's envelope keeps %s", async (_name, body) => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use interpreter";
import { currentUser } from "karst/auth";
async function helper() { "use server"; ${body} }
export async function run() { "use server"; return helper(); }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    expect(unitRoutesOf(publication.issued)[0]!.envelope.effects).toContainEqual({
      kind: "calls",
      subject: "me",
      tier: "exact",
    });
  });

  test("a relaxed unit's summary keeps a declared helper's replace callback", async () => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use interpreter";
import { Storage } from "karst/storage";
export async function act() { "use server"; return Storage.grantUpload("x"); }
function helper() { return "a".replace("a", () => { act(); return "b"; }); }
export async function run() { "use server"; return helper(); }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    expect(unitsOf(publication.issued!)[0]!.summary.effects).toContainEqual(
      expect.objectContaining({
        name: "run",
        signature: expect.objectContaining({
          effects: [{ kind: "calls", subject: "storage.grantUpload", tier: "exact" }],
        }),
      }),
    );
  });

  test.each([
    [
      "a declaration",
      (name: string, params: string, body: string) =>
        `function ${name}(${params}) { return ${body}; }`,
    ],
    [
      "a const arrow",
      (name: string, params: string, body: string) => `const ${name} = (${params}) => ${body};`,
    ],
  ])(
    "a relaxed server module's helper as %s runs array callbacks on its parameter",
    async (_form, helper) => {
      const publication = await publishPartitionedAnalyzed(
        await analyzedProjectFrom({
          "app/main.tsx": `"use server";
"use interpreter";
import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
${helper("names", "rows", "rows.map((r) => r.name)")}
${helper("granted", "rows", "rows.map((r) => { act(); return r.name; })")}
${helper("held", "items", 'items.map((s) => s.grantUpload("x"))')}
export async function plain(rows) { return names(rows); }
export async function grants(rows) { return granted(rows); }
export async function holds() { return held([Storage]); }
`,
        }),
      );
      expect(publication.diagnostics).toEqual([]);
      const effectsOf = (name: string) =>
        unitRoutesOf(publication.issued).find((route) => route.path === `app/main.tsx/${name}`)!
          .envelope.effects;
      const storage = (effects: readonly unknown[]) =>
        (effects as readonly { readonly subject: string }[]).filter((effect) =>
          effect.subject.startsWith("storage."),
        );
      expect(storage(effectsOf("plain"))).toEqual([]);
      expect(effectsOf("grants")).toContainEqual({
        kind: "calls",
        subject: "storage.grantUpload",
        tier: "exact",
      });
      expect(storage(effectsOf("holds"))).toEqual([
        { kind: "reads", subject: "storage.*", tier: "envelope" },
        { kind: "writes", subject: "storage.*", tier: "envelope" },
      ]);
      expect(unitsOf(publication.issued!)[0]!.summary.effects).toContainEqual(
        expect.objectContaining({
          name: "grants",
          signature: expect.objectContaining({
            effects: [{ kind: "calls", subject: "storage.grantUpload", tier: "exact" }],
          }),
        }),
      );
    },
  );

  // #1372: code the analysis cannot read (a package, a Promise of an imported call, another
  // module's callee) calls a callback with what it holds, so the callback reads unmodelled
  // data. Authority reaching the argument is charged where it comes from.
  const opaqueCallbackProject = (directives: string) =>
    analyzedProjectFrom({
      "app/users.ts": `"use server";
${directives}import { Storage } from "karst/storage";
export async function act() { return Storage.grantUpload("x"); }
const user = () => ({ name: "a", save() { return act(); } });
export async function getUser() { return user(); }
export async function getProfile() { return { name: "a" }; }
export async function each(f) { return [user()].map(f); }
export async function fail() { throw new Error("x"); }
`,
      "app/main.tsx": `"use server";
${directives}import { Octokit } from "octokit";
import { act, each, fail, getProfile, getUser } from "./users";
export async function name() { return getProfile().then((u) => u.name); }
export async function message() { return fail().catch((e) => e.message); }
export async function plugin() { return Octokit.plugin((o) => o.name); }
export async function saveOne() { return getUser().then((u) => u.save()); }
export async function saveEach() { return each((u) => u.save()); }
export async function closure() { return Octokit.plugin(() => act()); }
`,
    });

  test.each([
    ["ESM", ""],
    ["the interpreter", '"use interpreter";\n'],
  ])(
    "a callback handed to opaque code reads unmodelled data on %s",
    async (executor, directives) => {
      const project = await opaqueCallbackProject(directives);
      const extra = { modulePath: "app/main.tsx", bareImports: declaredPackages("octokit") };
      const routes =
        executor === "ESM"
          ? (await publishAnalyzed(project, extra)).routes
          : unitRoutesOf((await publishPartitionedAnalyzed(project, extra)).issued);
      const effects = (name: string) =>
        routes.find((route) => route.path === `app/main.tsx/${name}`)!.envelope.effects;
      const storage = expect.objectContaining({ subject: expect.stringMatching(/^storage\./) });
      for (const name of ["name", "message", "plugin"]) {
        expect(effects(name)).not.toContainEqual(storage);
      }
      for (const name of ["saveOne", "saveEach", "closure"]) {
        expect(effects(name)).toContainEqual({
          kind: "calls",
          subject: "storage.grantUpload",
          tier: "exact",
        });
      }
    },
  );

  // HUMAN ruling 2026-11-06: what a package hands a callback stays out of module state.
  const moduleStateProject = (directives: string, setup: string, write: string) =>
    analyzedProjectFrom({
      "app/main.tsx": `"use server";
${directives}import { Octokit } from "octokit";
${setup}
Octokit.plugin((x) => { ${write}; });
export async function run() { return box; }
`,
    });

  describe.each([
    ["ESM", ""],
    ["the interpreter", '"use interpreter";\n'],
  ])("callback data written to module state on %s", (executor, directives) => {
    const publish = async (setup: string, write: string) => {
      const project = await moduleStateProject(directives, setup, write);
      const extra = { modulePath: "app/main.tsx", bareImports: declaredPackages("octokit") };
      return executor === "ESM"
        ? (await publishAnalyzed(project, extra)).routes
        : unitRoutesOf((await publishPartitionedAnalyzed(project, extra)).issued);
    };

    test.each([
      ["a Map", "const box = new Map();", "box.set(1, x)"],
      ["a Set", "const box = new Set();", "box.add(x)"],
      ["Object.assign of an object", "const box = {};", "Object.assign(box, { v: x })"],
      ["Object.assign of an array", "const box = {};", "Object.assign(box, [x])"],
      ["splice", "const box = [];", "box.splice(0, 0, x)"],
      ["unshift", "const box = [];", "box.unshift(x)"],
      ["Object.values", "const box = [];", "box.push(Object.values({ x })[0])"],
      ["Object.fromEntries", "const box = [];", 'box.push(Object.fromEntries([["a", x]]).a)'],
      ["new", "const box = [];", "box.push(new x())"],
      ["a settled Promise", "const box = [];", "Promise.resolve(x).then((v) => box.push(v))"],
      ["a storing helper", "const box = [];\nfunction put(v) { box.push(v); }", "put(x)"],
      ["a let-storing helper", "let box;\nfunction put(v) { box = v; }", "put(x)"],
    ])("refuses %s", async (_form, setup, write) => {
      await expect(publish(setup, write)).rejects.toThrow(
        expect.objectContaining({
          code: "KST_VALUE_HELD_IN_MODULE_STATE",
          repair: expect.objectContaining({ id: "keep-value-out-of-module-state" }),
        }),
      );
    });

    test("publishes a callback that only reads its argument", async () => {
      await expect(publish("const box = [];", "box.push(String(x.name))")).resolves.toBeDefined();
    });
  });

  const CALLBACKS = `const f = () => { act(); return 0; }; const o = { toString: () => { act(); return "a"; } };`;

  /** One use of each relaxed server table row an identifier spells: a call where the row is callable. */
  const SERVER_TABLE_USES: Readonly<Record<string, string>> = {
    AbortController: `new AbortController().signal.aborted`,
    AggregateError: `new AggregateError([]).name`,
    Array: `Array.of(1)`,
    ArrayBuffer: `new ArrayBuffer(2).byteLength`,
    BigInt: `String(BigInt(1))`,
    BigInt64Array: `new BigInt64Array(1).length`,
    BigUint64Array: `new BigUint64Array(1).length`,
    Blob: `new Blob(["x"]).size`,
    Boolean: `Boolean(1)`,
    DOMException: `new DOMException("x", "AbortError").name`,
    DataView: `new DataView(new ArrayBuffer(2)).getUint8(0)`,
    Date: `Date.now()`,
    Error: `new Error("x").message`,
    EvalError: `new EvalError("x").name`,
    File: `new File(["x"], "x.txt").name`,
    Float32Array: `new Float32Array(1).length`,
    Float64Array: `new Float64Array(1).length`,
    FormData: `new FormData().has("a")`,
    Headers: `new Headers({ a: "1" }).get("a")`,
    Infinity: `Infinity`,
    Int16Array: `new Int16Array(1).length`,
    Int32Array: `new Int32Array(1).length`,
    Int8Array: `new Int8Array(1).length`,
    Intl: `new Intl.NumberFormat("en-US").format(1)`,
    JSON: `JSON.stringify({ a: 1 })`,
    Map: `new Map([[1, 2]]).get(1)`,
    Math: `Math.max(1, 2)`,
    NaN: `NaN`,
    Number: `Number("1")`,
    Object: `Object.keys({ a: 1 })`,
    Promise: `Promise.resolve(1)`,
    RangeError: `new RangeError("x").name`,
    ReadableStream: `new ReadableStream()`,
    ReferenceError: `new ReferenceError("x").name`,
    Reflect: `Reflect.ownKeys({ a: 1 })`,
    RegExp: `new RegExp("a").test("a")`,
    Request: `new Request("http://x/").url`,
    Response: `new Response("x").status`,
    Set: `new Set([1]).has(1)`,
    String: `String(1)`,
    Symbol: `Symbol("x").description`,
    SyntaxError: `new SyntaxError("x").name`,
    TextDecoder: `new TextDecoder().decode(new Uint8Array([104]))`,
    TextEncoder: `new TextEncoder().encode("h")`,
    TypeError: `new TypeError("x").name`,
    URIError: `new URIError("x").name`,
    URL: `new URL("http://x/").host`,
    URLSearchParams: `new URLSearchParams("a=1").get("a")`,
    Uint16Array: `new Uint16Array(1).length`,
    Uint32Array: `new Uint32Array(1).length`,
    Uint8Array: `Uint8Array.from([1, 2])`,
    Uint8ClampedArray: `new Uint8ClampedArray(1).length`,
    WeakMap: `new WeakMap().has({})`,
    WeakRef: `new WeakRef({}).deref()`,
    WeakSet: `new WeakSet().has({})`,
    atob: `atob("aGk=")`,
    btoa: `btoa("hi")`,
    console: `console.log("x")`,
    crypto: `crypto.randomUUID()`,
    decodeURI: `decodeURI("a%20b")`,
    decodeURIComponent: `decodeURIComponent("a%20b")`,
    encodeURI: `encodeURI("a b")`,
    encodeURIComponent: `encodeURIComponent("a b")`,
    fetch: `fetch("http://127.0.0.1:9/")`,
    globalThis: `globalThis.parseInt("1")`,
    isFinite: `isFinite(1)`,
    isNaN: `isNaN(1)`,
    parseFloat: `parseFloat("1.5")`,
    parseInt: `parseInt("1")`,
    process: `process.env.KEY`,
    structuredClone: `structuredClone({ a: [1] })`,
    undefined: `undefined`,
  };

  test("every relaxed server table row has a use", () => {
    expect(Object.keys(SERVER_TABLE_USES).sort()).toEqual(
      relaxedAmbientTable(RELAXED_PROFILE_ID, "server")!
        .rows.map((row) => row.name)
        .filter((name) => name !== "import.meta.env")
        .sort(),
    );
  });

  // Normalization refuses `process` outside a server function on every executor (KST_UNRESOLVED_IDENTIFIER), so the
  // helper reads every other row.
  test("a relaxed server function calls every row of the server table", async () => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
export async function run() { return [
  ${Object.values(SERVER_TABLE_USES).join(",\n  ")},
]; }
function helper() { return [${Object.entries(SERVER_TABLE_USES)
          .filter(([name]) => name !== "process")
          .map(([, use]) => use)
          .join(", ")}]; }
export async function viaHelper() { return helper(); }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    expect(
      unitRoutesOf(publication.issued)
        .map((route) => route.envelope.name)
        .sort(),
    ).toEqual(["run", "viaHelper"]);
  });

  /**
   * Every way a table row runs authored code it receives: a callback argument, a callback in an
   * options object, or a conversion method of an argument. `f` is a callback that calls a server
   * function reaching `currentUser`; `o` an object whose `toString` does.
   */
  const SERVER_TABLE_CALLBACKS: readonly (readonly [string, string])[] = [
    ["Array.from", `Array.from([1], f)`],
    ["Uint8Array.from", `Uint8Array.from([1], f)`],
    ["Float64Array.from", `Float64Array.from([1], f)`],
    ["Reflect.apply", `Reflect.apply(f, undefined, [])`],
    ["Reflect.get", `Reflect.get(Object.defineProperty({}, "x", { get: f }), "x")`],
    ["JSON.stringify", `JSON.stringify({ a: 1 }, f)`],
    ["JSON.parse", `JSON.parse("1", f)`],
    ["new Promise", `new Promise(f)`],
    ["Promise then", `Promise.resolve(1).then(f)`],
    ["Object.defineProperty", `Object.defineProperty({}, "x", { get: f }).x`],
    ["Object.groupBy", `Object.groupBy([1], f)`],
    ["Map.groupBy", `Map.groupBy([1], f)`],
    ["Map forEach", `new Map([[1, 1]]).forEach(f)`],
    ["Set forEach", `new Set([1]).forEach(f)`],
    ["a host array's sort", `Object.keys({ a: 1, b: 2 }).sort(f)`],
    ["Headers forEach", `new Headers({ a: "1" }).forEach(f)`],
    ["URLSearchParams forEach", `new URLSearchParams("a=1").forEach(f)`],
    ["an AbortSignal listener", `new AbortController().signal.addEventListener("abort", f)`],
    ["ReadableStream start", `new ReadableStream({ start: f })`],
    ["structuredClone", `structuredClone(o)`],
    ["new RegExp", `new RegExp(o)`],
    ["atob", `atob(o)`],
    ["btoa", `btoa(o)`],
    ["encodeURI", `encodeURI(o)`],
    ["decodeURI", `decodeURI(o)`],
    ["TextEncoder encode", `new TextEncoder().encode(o)`],
    ["new TextDecoder", `new TextDecoder(o)`],
    ["new Uint8Array", `new Uint8Array(o)`],
    ["new Blob", `new Blob([o])`],
    ["FormData append", `new FormData().append("a", o)`],
    ["new ArrayBuffer", `new ArrayBuffer(o)`],
    ["parseInt", `parseInt(o)`],
    ["String", `String(o)`],
    ["console.log", `console.log(o)`],
    ["fetch", `fetch(o)`],
    ["globalThis.encodeURIComponent", `globalThis.encodeURIComponent(o)`],
  ];

  test.each(
    SERVER_TABLE_CALLBACKS.flatMap(([name, use]) => [
      [name, "a route", use, `export async function run() { ${CALLBACKS} ${use}; return 1; }`],
      [
        name,
        "a helper",
        use,
        `function helper() { ${CALLBACKS} ${use}; return 1; }\nexport async function run() { return helper(); }`,
      ],
    ]),
  )("a callback %s receives in %s keeps its capability", async (_name, _position, _use, body) => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
export async function act() { return currentUser(); }
${body}
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    const run = unitRoutesOf(publication.issued).find((route) => route.envelope.name === "run")!;
    expect(run.envelope.effects).toContainEqual(
      expect.objectContaining({ kind: "calls", subject: "me" }),
    );
  });

  test.each([
    ["a route", `export async function run() { ${CALLBACKS} parseInt("1"); return 1; }`],
    [
      "a helper",
      `function helper() { ${CALLBACKS} parseInt("1"); return 1; }\nexport async function run() { return helper(); }`,
    ],
  ])("a callback no row receives adds no capability in %s", async (_position, body) => {
    const publication = await publishPartitionedAnalyzed(
      await analyzedProjectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
export async function act() { return currentUser(); }
${body}
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    const run = unitRoutesOf(publication.issued).find((route) => route.envelope.name === "run")!;
    expect(run.envelope.effects).not.toContainEqual(expect.objectContaining({ subject: "me" }));
  });

  test.each(Object.entries(SERVER_TABLE_USES))(
    "a relaxed module initializer uses %s",
    async (name, use) => {
      const publication = await publishPartitionedAnalyzed(
        await analyzedProjectFrom({
          "app/main.tsx": `"use server";
"use interpreter";
const value = ${use};
export async function run() { return value; }
`,
        }),
      );
      expect([name, publication.diagnostics.map((d) => `${d.code} ${d.reason}`)]).toEqual([
        name,
        [],
      ]);
    },
  );
  test("a module an NF route side-effect imports joins the NF partition and evaluates first", async () => {
    const publication = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import "./setup";
export function run(x) { return x; }
`,
        "app/setup.ts": `"use interpreter";
let ready = 0;
ready = ready + 1;
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    const record = publication.issued!.record;
    expect(record.units.map((row) => row.path)).toEqual(["app/main.tsx", "app/setup.ts"]);
    expect(record.initialization).toEqual(["app/setup.ts", "app/main.tsx"]);
  });

  test("an unconstrained helper reachable only from NF remains ESM-owned", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `export function helper(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.issued?.record.units.map((row) => row.path)).toEqual(["app/main.tsx"]);
    expect(publication.issued?.record.externalTargets).toEqual([
      expect.objectContaining({
        exportName: "helper",
        target: expect.objectContaining({ kind: "same-image", partitionId: "esm" }),
      }),
    ]);
    expect(serverModuleSourcePaths(publication.artifact)).toEqual(["app/tools.tsx"]);
    expect(publication.artifact?.canonicalProject?.files.map((file) => file.path)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
  });

  test("a helper reachable from ESM remains ESM-owned", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `"use server";
export function helper(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.artifact?.serverRecordId).toBeUndefined();
    expect(serverModuleSourcePaths(publication.artifact)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
  });

  test("NF slot ESM export becomes an ESM graph root the carrier cannot reach", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `"use esm";
export function helper(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.issued?.record.units.map((row) => row.path)).toEqual(["app/main.tsx"]);
    expect(serverModuleSourcePaths(publication.artifact)).toEqual(["app/tools.tsx"]);
    expect(
      publication.artifact?.routes.find((route) => route.path === "app/main.tsx/run"),
    ).toBeUndefined();
    expect(unitRoutesOf(publication.issued)).toContainEqual(
      expect.objectContaining({
        path: "app/main.tsx/run",
        handler: expect.objectContaining({ entryId: "app/main.tsx#run" }),
      }),
    );
    expect(publication.issued?.record.externalTargets).toEqual([
      expect.objectContaining({
        exportName: "helper",
        callAbi: "linked-call/1",
        target: expect.objectContaining({ kind: "same-image", partitionId: "esm" }),
      }),
    ]);
    expect(publication.artifact?.canonicalProject?.files.map((file) => file.path)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
    expect(publication.artifact?.canonicalProject?.exports.map((row) => row.name).sort()).toEqual([
      "helper",
      "run",
    ]);
  });

  test("an NF default import of an ESM function crosses as a named import does", async () => {
    const files = (esm: string, importLine: string) => ({
      "app/main.tsx": `"use server";
"use interpreter";
${importLine}
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `"use esm";
${esm}
`,
    });
    const named = await publishPartitioned(
      await projectFrom(
        files("export function helper(x) { return x + 1; }", 'import { helper } from "./tools";'),
      ),
    );
    const byDefault = await publishPartitioned(
      await projectFrom(
        files(
          "export default function helper(x) { return x + 1; }",
          'import helper from "./tools";',
        ),
      ),
    );
    expect(byDefault.diagnostics).toEqual([]);
    const targetOf = (publication: typeof named) =>
      publication.issued!.record.externalTargets.map(
        (row) => `${row.targetModulePath}#${row.exportName} ${row.callAbi}`,
      );
    expect(targetOf(named)).toEqual(["app/tools.tsx#helper linked-call/1"]);
    expect(targetOf(byDefault)).toEqual(["app/tools.tsx#default linked-call/1"]);
    expect(serverModuleSourcePaths(byDefault.artifact)).toEqual(["app/tools.tsx"]);
  });

  test("two NF imports of one ESM export target the same export", async () => {
    const publication = await publishPartitioned(
      await projectFrom({
        "app/a.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function runA(x) { return helper(x); }
`,
        "app/b.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function runB(x) { return helper(x); }
`,
        "app/tools.tsx": `"use esm";
export function helper(x) { return x + 1; }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    const externalBindings = unitsOf(publication.issued).flatMap((unit) =>
      unit.bindings.filter((binding) => binding.kind === "external-export"),
    );
    expect(externalBindings).toHaveLength(2);
    const targets = publication.issued!.record.externalTargets;
    expect(new Set(externalBindings.map((binding) => binding.slot))).toEqual(
      new Set(targets.map((row) => row.slot)),
    );
    expect(
      new Set(
        targets.map((row) => `${row.target.partitionId}:${row.targetModulePath}#${row.exportName}`),
      ),
    ).toEqual(new Set(["esm:app/tools.tsx#helper"]));
  });

  test("import and export roster changes change the server NF record", async () => {
    const base = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
        "app/tools.tsx": `"use server";
"use interpreter";
export function helper(x) { return x + 1; }
`,
      }),
    );
    const rebound = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { other } from "./tools";
export function run(x) { return other(x); }
`,
        "app/tools.tsx": `"use server";
"use interpreter";
export function other(x) { return x + 1; }
`,
      }),
    );
    expect(base.artifact?.serverRecordId).toBeDefined();
    expect(rebound.artifact?.serverRecordId).toBeDefined();
    expect(rebound.artifact?.serverRecordId).not.toBe(base.artifact?.serverRecordId);
  });

  test("an analyzer limit in an interpreted server module refuses as this executor's unsupported construct", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
export function run() { return String.raw\`a\`; }
`,
    });
    await expect(publishPartitioned(project)).resolves.toMatchObject({
      diagnostics: [
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-construct",
          modulePath: "app/main.tsx",
        },
      ],
    });
  });

  test("an interpreted server module's arguments object keeps its own refusal", async () => {
    const project = await analyzedProjectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
let cell;
export function run(value) { cell = value; return arguments.length; }
`,
    });
    await expect(publishPartitionedAnalyzed(project)).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      fault: "user",
      repair: { id: "declare-element-reference", params: { name: "arguments" } },
    });
  });

  const interpretedStateProject = (body: string, effectsAnalysis?: true) =>
    projectFrom(
      {
        "app/state.ts": `"use interpreter";
export let hook: any;
export let count = 0;
export function setHook(f: any) { hook = f; count += 1; }
`,
        "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
import { hook, count, setHook } from "./state";
export function write(value: any) { setHook(value); return 1; }
export function later() { ${body} }
`,
      },
      { routing: undefined, effectsAnalysis: effectsAnalysis === true },
    );

  test.each([
    ["a call", "return hook();"],
    ["a return", "return hook;"],
    ["arithmetic", "return hook + 1;"],
    ["a template", "return `${hook}`;"],
    ["a comparison", "return hook < 1;"],
    ["the right operand of instanceof", "return 1 instanceof hook;"],
    ["a conversion method", "return `${{ toString: hook }}`;"],
    ["for...of", "for (const v of hook) {} return 1;"],
    ["array spread", "const all = [...hook]; return all.length;"],
    ["array destructuring", "const [a] = hook; return typeof a;"],
    ["an array callback", "[1].map(hook); return 1;"],
    ["a member read", "return hook.x === 1;"],
    ["object destructuring", "const { a } = hook; return a === 1;"],
    ["a throw", "throw hook;"],
  ])(
    "an interpreted unit refuses %s of another unit's let that may hold a function",
    async (_form, body) => {
      await expect(
        publishPartitionedAnalyzed(await interpretedStateProject(body, true), {
          modulePath: "app/main.tsx",
        }),
      ).rejects.toMatchObject({
        code: "KST_VALUE_HELD_IN_MODULE_STATE",
        fault: "user",
        repair: { id: "keep-value-out-of-module-state", params: { cell: "hook" } },
      });
    },
  );

  test("an interpreted unit refuses a call of a let written through a parameter named undefined", async () => {
    const project = await analyzedProjectFrom({
      "app/state.ts": `"use interpreter";
export let hook: any = 0;
export function setHook(undefined: any) { hook = undefined; }
`,
      "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
import { hook, setHook } from "./state";
export function write(value: any) { setHook(value); return 1; }
export function later() { return hook(); }
`,
    });
    await expect(
      publishPartitionedAnalyzed(project, { modulePath: "app/main.tsx" }),
    ).rejects.toMatchObject({
      code: "KST_VALUE_HELD_IN_MODULE_STATE",
      fault: "user",
      repair: { id: "keep-value-out-of-module-state", params: { cell: "hook" } },
    });
  });

  test.each([
    ["a strict comparison", "return hook === undefined;"],
    ["typeof", "return typeof hook;"],
    ["negation", "return !hook;"],
    ["void", "return void hook;"],
    ["arithmetic on a let that holds only primitives", "return count + 1;"],
  ])("an interpreted unit admits %s of another unit's let", async (_form, body) => {
    const publication = await publishPartitioned(await interpretedStateProject(body), {
      modulePath: "app/main.tsx",
    });
    expect(publication.diagnostics).toEqual([]);
    expect(unitRoutesOf(publication.issued).map((route) => route.path)).toContain(
      "app/main.tsx/later",
    );
  });

  test("an NF capability call stays a direct effect instead of an environment call edge", async () => {
    const publication = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
export function identity() { return currentUser(); }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    expect(unitsOf(publication.issued).map((unit) => [unit.path, unit.environment])).toEqual([
      [
        "app/main.tsx",
        [
          expect.objectContaining({
            localName: "currentUser",
            specifier: "karst/auth",
            importedName: "currentUser",
            bindingClass: "capability",
          }),
        ],
      ],
    ]);
  });

  test("the closed linked Worker roster still admits auth, db, and storage capability slots", async () => {
    const publication = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use interpreter";
import { currentUser } from "karst/auth";
import { drizzle } from "karst/db";
import { Storage } from "karst/storage";
export function read() { return [typeof currentUser, typeof drizzle, typeof Storage]; }
`,
      }),
    );
    expect(publication.diagnostics).toEqual([]);
    expect(unitsOf(publication.issued).map((unit) => unit.environment)).toEqual([
      [
        {
          localSlot: "app/main.tsx#Storage",
          localName: "Storage",
          specifier: "karst/storage",
          importedName: "Storage",
          bindingClass: "capability",
        },
        {
          localSlot: "app/main.tsx#currentUser",
          localName: "currentUser",
          specifier: "karst/auth",
          importedName: "currentUser",
          bindingClass: "capability",
        },
        {
          localSlot: "app/main.tsx#drizzle",
          localName: "drizzle",
          specifier: "karst/db",
          importedName: "drizzle",
          bindingClass: "capability",
        },
      ],
    ]);
  });

  test.each([
    ["package library", 'import { z as live } from "zod";'],
    ["Node live binding", 'import { randomUUID as live } from "node:crypto";'],
  ])(
    "a forced linked module refuses an unsupported %s before publication",
    async (_label, importSource) => {
      // The bounded planner (publication without an admission configuration) refuses before
      // execution-profile selection; relaxed interpretation admits these bindings.
      const publication = await publishPartitioned(
        await projectFrom(
          {
            "app/main.tsx": `"use server";
"use interpreter";
${importSource}
export function read() { return typeof live; }
`,
          },
          { routing: undefined, nodeBuiltinImports: "admitted" },
        ),
        { nodeBuiltinImports: true },
        null,
      );
      expect(publication.diagnostics).toEqual([
        {
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          fault: "user",
          reason: "unsupported-external-binding",
          modulePath: "app/main.tsx",
          localName: "live",
          repair: {
            id: "choose-supported-execution-profile",
            params: { reason: "unsupported-external-binding", binding: "live" },
          },
        },
      ]);
      expect(publication.artifact).toBeUndefined();
    },
  );

  test("a dependency identity keys the server image and the retained server-module emission", async () => {
    // octokit@1 -> @2 changes no module and no package name, only the dependency identity: the
    // image is another image, and the retained emission is re-emitted under the new rule.
    const project = await projectFrom({
      "app/main.tsx": `"use server";
import { Octokit } from "octokit";
export function read() { return typeof Octokit; }
`,
    });
    const carrier = project.files[0]!;
    const retention = createServerAnalysisRetentionV1("server-emission");
    const build = async (bareImports: BareImportRule) => {
      const emission = retention.frame({
        modules: new Map(project.files.map((file) => [file.path, file.module.nf.id] as const)),
        affected: new Set(),
        context: "context",
      });
      const artifact = await buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant-a",
        profile: NF_PROFILE,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        base: { imports: carrier.imports, modulePath: carrier.path, bareImports },
        emission,
      });
      emission.finish(project.files.map((file) => file.path));
      return artifact;
    };
    const rule = (identity: string, ...names: string[]) => {
      const declared = declaredPackages(...names);
      return bareImportRuleV1(identity, (specifier) => declared(specifier));
    };
    const first = await build(rule("b3:one", "octokit"));
    expect(first.serverPackages).toContain("octokit");
    expect(first.serverPackageIdentity).toBe("b3:one");
    const same = await build(rule("b3:one", "octokit"));
    expect(await releaseImageIdOfArtifact(same)).toBe(await releaseImageIdOfArtifact(first));
    const next = await build(rule("b3:two", "octokit"));
    expect(next.serverModules).toEqual(first.serverModules);
    expect(next.serverPackageIdentity).toBe("b3:two");
    expect(await releaseImageIdOfArtifact(next)).not.toBe(await releaseImageIdOfArtifact(first));
    // A dependency state that no longer declares octokit refuses it, though the module and its
    // imports are unchanged and an emission of them is retained.
    await expect(build(rule("b3:three"))).rejects.toMatchObject({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      repair: { id: "add-direct-dependency", params: { package: "octokit" } },
    });
  });

  describe("retained server-module emission across edits", () => {
    /** One build of `files` through `retention`'s emission frame, and the modules it emitted. */
    const build = async (
      retention: ReturnType<typeof createServerAnalysisRetentionV1>,
      files: Readonly<Record<string, string>>,
    ) => {
      const project = await projectFrom(files);
      const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
      const emission = retention.frame({
        modules: new Map(
          project.files.map((file) => [file.path, serverEmissionModuleIdV1(file)] as const),
        ),
        affected: new Set(),
        context: "context",
      });
      const artifact = await buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant-a",
        profile: NF_PROFILE,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        base: { imports: carrier.imports, modulePath: carrier.path },
        emission,
      });
      const emitted: string[] = [];
      emission.finish(
        project.files.map((file) => file.path),
        (path) => emitted.push(path),
      );
      return { modules: artifact.serverModules, emitted };
    };
    /** A build's modules, or its refusal's code and repair. */
    const outcome = (built: ReturnType<typeof build>) =>
      built.then(
        (result) => ({ modules: result.modules }),
        (error: { code?: string; repair?: unknown }) => ({
          code: error.code,
          repair: error.repair,
        }),
      );
    const panel = (body: string) => ({
      "app/main.tsx":
        'export async function read(): Promise<number> { "use server"; return 1; }\n' +
        `export function Panel() { ${body}return <p>panel</p>; }\n`,
    });

    test("a component-only edit reuses the emission", async () => {
      const retention = createServerAnalysisRetentionV1("server-emission");
      const first = await build(retention, panel(""));
      expect(first.emitted).toEqual(["app/main.tsx"]);
      expect(await build(retention, panel('const label = "panel"; '))).toEqual({
        modules: first.modules,
        emitted: [],
      });
    });

    // Whole-module passes (KST_IMPORT_EXPORT_FORM_UNSUPPORTED, KST_SOURCE_TEXT_EXECUTION, the hygienic `eval` renaming) read component bodies.
    // A component edit introducing a token they read re-emits, and the warm build refuses or emits
    // exactly as a cold one.
    test.each([
      ["eval", 'eval("1"); ', "KST_SOURCE_TEXT_EXECUTION"],
      ["Function", 'Function("return 1"); ', "KST_SOURCE_TEXT_EXECUTION"],
      ["globalThis", "const n = globalThis.Number(1); ", undefined],
      ["global", "const n = global.Number(1); ", undefined],
      ["a unicode escape", 'const label = "\\u0041"; ', undefined],
      // Normalization refuses an import-equals declaration in a component body (KST_UNSUPPORTED_SOURCE_FORM) before
      // publication, so the token alone shows the component keeps its text.
      ["a static import", 'const label = "import"; ', undefined],
      ["the renamed-eval prefix", "const __karstEval$0 = 1; ", undefined],
    ] as const)("a component edit naming %s is not reused", async (_label, body, code) => {
      const retention = createServerAnalysisRetentionV1("server-emission");
      await build(retention, panel(""));
      const warm = build(retention, panel(body));
      const warmOutcome = await outcome(warm);
      expect(warmOutcome).toEqual(
        await outcome(build(createServerAnalysisRetentionV1("server-emission"), panel(body))),
      );
      if (code !== undefined) expect(warmOutcome).toMatchObject({ code });
      else expect((await warm).emitted).toEqual(["app/main.tsx"]);
    });

    test("retargeting a re-export in an imported module re-emits the importer", async () => {
      // Only the routing changes: the importer's source and reference rows stay equal (`run`
      // reaches neither `app/b.ts` nor `app/b2.ts`). Its routed import binding and its emission's
      // read of `app/reexport.ts` (`serverEmissionModuleIdV1`) both change.
      const files = (target: string) => ({
        "app/main.tsx":
          'import { LIMIT } from "./reexport";\nexport const limit = LIMIT;\n' +
          'export async function run(): Promise<number> { "use server"; return 1; }\n',
        "app/reexport.ts": `export { LIMIT } from "./${target}";\n`,
        "app/b.ts": "export const LIMIT = 1;\n",
        "app/b2.ts": "export const LIMIT = 1;\n",
      });
      const retention = createServerAnalysisRetentionV1("server-emission");
      const first = await build(retention, files("b"));
      const main = Object.keys(first.modules!).find((path) => path.startsWith("app/main"))!;
      expect(first.modules![main]).toContain("./b.js");
      const retargeted = await build(retention, files("b2"));
      expect(retargeted.emitted).toContain("app/main.tsx");
      expect(retargeted.modules![main]).toContain("./b2.js");
      expect(retargeted.modules).toEqual(
        (await build(createServerAnalysisRetentionV1("server-emission"), files("b2"))).modules,
      );
    });
  });

  test("relaxed interpreted bindings admit a declared package; strict bindings keep the strict roster", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
import { Octokit } from "octokit";
export function read() { return typeof Octokit; }
`,
    });
    const relaxed = await publishPartitioned(project, { bareImports: declaredPackages("octokit") });
    expect(relaxed.diagnostics).toEqual([]);
    expect(relaxed.artifact?.serverPackages).toContain("octokit");
    await expect(
      publishPartitioned(project, { bareImports: declaredPackages() }),
    ).rejects.toMatchObject({
      code: "KST_IMPORT_NOT_DIRECT_DEPENDENCY",
      repair: { id: "add-direct-dependency", params: { package: "octokit", specifier: "octokit" } },
    });
    await expect(
      publishPartitioned(
        project,
        { bareImports: declaredPackages("octokit") },
        { ...DEFAULT_ADMISSION_CONFIGURATION_V1, interpreterProfile: "strict" },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringContaining("interpreter package is unavailable"),
      repair: { params: { reason: "package-unavailable", specifier: "octokit" } },
    });
  });

  test("interpreted server code refuses a URL import with a user fault in either profile", async () => {
    const url = "https://mods.test/a.js";
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
import { greet } from "${url}";
export function read() { return typeof greet; }
`,
    });
    const refusal = {
      code: "KST_URL_IMPORT_UNSUPPORTED",
      fault: "user",
      repair: { id: "replace-url-import", params: { url, reason: "interpreted-server" } },
    };
    await expect(
      publishPartitioned(project, { bareImports: declaredPackages() }),
    ).rejects.toMatchObject(refusal);
    await expect(
      publishPartitioned(
        project,
        { bareImports: declaredPackages() },
        { ...DEFAULT_ADMISSION_CONFIGURATION_V1, interpreterProfile: "strict" },
      ),
    ).rejects.toMatchObject(refusal);
  });

  test("strict code binds no project package: a strict zod binding refuses beside a relaxed one and alone", async () => {
    const relaxed = `"use server";
"use interpreter";
import { Root } from "zod";
export function loose() { return typeof Root; }
`;
    const strict = `"use server";
"use interpreter";
"use strict-profile";
import { Root } from "zod";
export function strict() { return typeof Root; }
`;
    const refusal = {
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
      reason: "unsupported-external-binding",
      modulePath: "app/strict.ts",
      localName: "Root",
      repair: expect.objectContaining({ id: "choose-supported-execution-profile" }),
    };
    // The project declares zod. Relaxed code takes the project's copy; a strict binding of a
    // package is a live read, which strict qualification refuses, so strict code never links one.
    const loose = await publishPartitioned(await projectFrom({ "app/main.tsx": relaxed }), {
      bareImports: declaredPackages("zod"),
    });
    expect(loose.diagnostics).toEqual([]);
    expect(loose.artifact?.serverPackages).toContain("zod");
    const mixed = await publishPartitioned(
      await projectFrom({ "app/main.tsx": relaxed, "app/strict.ts": strict }),
      { bareImports: declaredPackages("zod") },
    );
    expect(mixed.diagnostics).toContainEqual(expect.objectContaining(refusal));
    expect(mixed.artifact).toBeUndefined();
    const alone = await publishPartitioned(await projectFrom({ "app/strict.ts": strict }), {
      bareImports: declaredPackages("zod"),
    });
    expect(alone.diagnostics).toContainEqual(expect.objectContaining(refusal));
  });

  // Normalization already refuses a non-reserved `karst/*` import in a server-tier file (KST_UNRESOLVED_IMPORT).
  test.each(["", '"use interpreter";\n'])(
    "server code cannot import @solidjs/signals, which has no server copy (%j)",
    async (directive) => {
      const specifier = "@solidjs/signals";
      const project = await projectFrom({
        "app/main.tsx": `"use server";
${directive}import { createSignal } from "${specifier}";
export function read() { return typeof createSignal; }
`,
      });
      await expect(
        publishPartitioned(project, { bareImports: declaredPackages() }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
        fault: "user",
        message: expect.stringContaining("has no server copy"),
        repair: {
          id: "move-client-import-out-of-server-code",
          params: {
            module: "app/main.tsx",
            specifier,
            package: "@solidjs/signals",
            bindings: ["createSignal"],
          },
        },
      });
    },
  );

  // The catalog's helpers are the one `karst` entry a server loads: one build, no JSX.
  // A program binds the application image's bridge, so every server image publishes it whole.
  describe("karst/catalog/logic's bridge on every server image", () => {
    const LOGIC = "karst/catalog/logic";
    const BRIDGE = `export { ${[...AUTHOR_IMPORTABLE_NAMED_EXPORTS.get(LOGIC)!].sort().join(", ")} } from "${LOGIC}";\n`;
    const SOURCES = {
      "no server module": "export default function App() { return <p>list</p>; }\n",
      "a server module without the helper": `export async function load() { "use server"; return 1; }
export default function App() { return <p>list</p>; }
`,
      "a template-shaped server body calling the helper": `import { filterBarWhere } from "${LOGIC}";
export async function load(filters: Readonly<Record<string, unknown>>) { "use server"; return filterBarWhere(filters); }
export default function App() { return <p>list</p>; }
`,
    };
    const publish = async (
      source: string,
      server: "esm" | "interpreter",
      interpreterProfile: "relaxed" | "strict" = "relaxed",
    ) =>
      publishPartitioned(
        await projectFrom({ "app/main.tsx": source }),
        { modulePath: "app/main.tsx", bareImports: declaredPackages() },
        {
          ...DEFAULT_ADMISSION_CONFIGURATION_V1,
          defaultExecutor: { client: "interpreter", server },
          interpreterProfile,
        },
      );

    test.each(
      (["esm", "interpreter"] as const).flatMap((server) =>
        Object.entries(SOURCES).map(([label, source]) => [server, label, source] as const),
      ),
    )(
      "a %s server with %s publishes the same bridge and links karst",
      async (server, _label, source) => {
        const publication = await publish(source, server);
        expect(publication.diagnostics).toEqual([]);
        const artifact = publication.artifact!;
        expect(artifact.serverModules![serverInterpreterEnvironmentModulePath(LOGIC)]).toBe(BRIDGE);
        expect(artifact.serverPackages).toContain("karst");
      },
    );

    test("server ESM imports the package entry itself", async () => {
      const publication = await publish(
        SOURCES["a template-shaped server body calling the helper"],
        "esm",
      );
      expect(publication.artifact!.serverModules!["app/main.js"]).toContain(`from "${LOGIC}"`);
    });

    test("strict interpretation keeps its roster and refuses the package", async () => {
      await expect(
        publish(
          SOURCES["a template-shaped server body calling the helper"],
          "interpreter",
          "strict",
        ),
      ).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "package-unavailable", specifier: LOGIC } },
      });
    });
  });

  test("profile and resource posture change ReleaseImageId", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
export function add(x) { return x + 1; }
`,
    });
    const first = await publishPartitioned(project);
    const second = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-a",
      profile: {
        ...NF_PROFILE,
        activationResources: { ...NF_PROFILE.activationResources, fuel: 9_000 },
      },
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      base: {
        imports: project.files[0]!.imports,
        modulePath: project.files[0]!.path,
      },
    });
    expect(await releaseImageIdOfArtifact(first.artifact!)).not.toBe(
      await releaseImageIdOfArtifact(second),
    );
  });

  test("use esm keeps a helper and a route module in the ESM projection", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use esm";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
      "app/tools.tsx": `"use esm";
export function helper(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.artifact?.serverRecordId).toBeUndefined();
    expect(serverModuleSourcePaths(publication.artifact)).toEqual([
      "app/main.tsx",
      "app/tools.tsx",
    ]);
    expect(publication.artifact?.routes.map((route) => route.handler.kind)).toEqual(["module"]);
  });

  // #1181: under the product default `{ client: "interpreter", server: "esm" }` a page's server
  // module keeps only what its server half reaches. `app/audit.ts` holds a server function, so the
  // server NF record owns it. `onAudit` is read only by JSX, so neither it nor its import
  // of `audit` reaches the ESM image (no `ownership-overlap`); `triple`, which `save` calls, does.
  test("a page helper only components use leaves the server module; one a server function calls stays", async () => {
    const project = await projectFrom({
      "app/audit.ts": `"use interpreter";
export function audit(n: number): number { return n; }
export async function record(): Promise<number> { "use server"; return 1; }
`,
      "app/main.tsx": `import { audit } from "./audit";
const triple = (n: number) => n * 3;
function onAudit() { return audit(2); }
const onAuditArrow = () => audit(2);
export async function save(): Promise<number> { "use server"; return triple(7); }
export function Page() { return <button onClick={onAudit} onDblClick={onAuditArrow}>audit</button>; }
`,
    });
    const publication = await publishPartitioned(
      project,
      { modulePath: "app/main.tsx" },
      {
        ...DEFAULT_ADMISSION_CONFIGURATION_V1,
        defaultExecutor: { client: "interpreter", server: "esm" },
      },
    );
    expect(publication.diagnostics).toEqual([]);
    const artifact = publication.artifact!;
    const emitted = artifact.serverModules!["app/main.js"]!;
    expect(emitted).not.toContain("onAudit");
    expect(emitted).not.toContain("audit");
    expect(emitted).toContain("triple");
    expect(artifact.routes.map((route) => [route.path, route.handler.kind])).toEqual([
      ["app/main.tsx/save", "module"],
    ]);
    await expect(invokeOnlyModuleRoute(artifact, "page-helper-pruned")).resolves.toBe(21);
  });

  // A client-only declaration (one that reads a package with no server copy) could never load on
  // the server, so its server form drops it when nothing kept depends on it; all other load-time
  // code keeps the ordinary rule.
  describe("server emission drops client-only declarations the server never reaches", () => {
    const catalogProject = (files: Readonly<Record<string, string>>) =>
      projectFrom(files, {
        routing: undefined,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      });
    const SCHEMA =
      'const TaskForm = v.object({ title: v.pipe(v.string(), v.nonEmpty("Enter a task.")) });';
    const REGISTRY = `const table = new Map<string, () => number>();
export function register(key: string, handler: () => number) { table.set(key, handler); return true; }
export function lookup(key: string) { return table.get(key)?.() ?? -1; }
`;
    const STAGES = 'export const stages: string[] = ["lead", "won"];\n';

    test("a schema only components read leaves with its catalog import; other load-time code stays", async () => {
      const project = await catalogProject({
        "app/main.tsx": `import { Button, v } from "karst/catalog";
${SCHEMA}
type TaskInput = v.InferOutput<typeof TaskForm>;
const stamp = Date.now();
export async function save(title: string): Promise<string> { "use server"; return title; }
export default function App() {
  const input: TaskInput = { title: String(stamp) };
  return <Button onClick={() => save(String(TaskForm) + input.title)}>add</Button>;
}
`,
      });
      const publication = await publishPartitioned(project);
      expect(publication.diagnostics).toEqual([]);
      const emitted = publication.artifact!.serverModules!["app/main.js"]!;
      expect(emitted).toContain("export async function save");
      expect(emitted).toContain("const stamp = Date.now();");
      expect(emitted).not.toContain("karst/catalog");
      expect(emitted).not.toContain("TaskForm");
      // The `karst` link serves only the always-published helper bridge.
      expect(
        Object.entries(publication.artifact!.serverModules!)
          .filter(([, source]) => source.includes('"karst/catalog'))
          .map(([path]) => path),
      ).toEqual([serverInterpreterEnvironmentModulePath("karst/catalog/logic")]);
    });

    test.each([
      [
        "a call through an import whose state a sibling import reads",
        {
          "app/main.tsx": `import { register, lookup } from "./registry";
function handler() { return 1; }
const registered = register("a", handler);
export async function read(): Promise<number> { "use server"; return lookup("a"); }
`,
          "app/registry.ts": REGISTRY,
        },
      ],
      [
        "a module function that a load-time call runs",
        {
          "app/main.tsx": `const registry = new Map<string, number>();
function boot() { registry.set("x", 1); return true; }
const ready = boot();
export async function read(): Promise<number> { "use server"; return registry.size; }
`,
        },
      ],
    ])("keeps load-time code with no client-only read: %s", async (_label, files) => {
      const publication = await publishPartitioned(await projectFrom(files));
      expect(publication.diagnostics).toEqual([]);
      await expect(invokeOnlyModuleRoute(publication.artifact!, "load-time-kept")).resolves.toBe(1);
    });

    test.each([
      [
        "a number",
        "const LIMIT = 10;",
        "v.maxLength(Number(LIMIT))",
        "title.slice(0, LIMIT)",
        "x".repeat(10),
      ],
      [
        "a template with no substitutions",
        "const LIMIT = `x:`;",
        "v.startsWith(String(LIMIT))",
        "LIMIT + title.slice(0, 2)",
        "x:xx",
      ],
    ])(
      "a schema that passes a literal constant a server function reads is dropped (%s)",
      async (_label, constant, check, result, expected) => {
        const project = await catalogProject({
          "app/main.tsx": `import { Button, v } from "karst/catalog";
${constant}
const Form = v.object({ title: v.pipe(v.string(), ${check}) });
export async function save(title: string): Promise<string> { "use server"; return ${result}; }
export default function App() { return <Button onClick={() => save(String(Form))}>a</Button>; }
`,
        });
        const publication = await publishPartitioned(project);
        expect(publication.diagnostics).toEqual([]);
        expect(publication.artifact!.serverModules!["app/main.js"]).not.toContain("Form");
        await expect(
          invokeOnlyModuleRoute(publication.artifact!, "literal-constant", ["x".repeat(20)]),
        ).resolves.toBe(expected);
      },
    );

    // BUGS #1575: a catalog `v` builder only reads its arguments and stores a callback unrun, so
    // passing it an import or a module binding a server function reads changes nothing the server
    // observes.
    test("a schema that passes an import to catalog builders is dropped beside a server action", async () => {
      const project = await catalogProject({
        "app/main.tsx": `import { action } from "@solidjs/router";
import { Button, v } from "karst/catalog";
import { stages } from "./stages";
const labels = ["Title"];
const schema = v.object({
  title: v.pipe(v.string(), v.nonEmpty(labels[0])),
  status: v.picklist(stages),
  note: v.pipe(v.string(), v.check((note) => stages.includes(note), "Pick a stage.")),
});
async function saveRecord(status: string): Promise<string> { "use server"; return labels[0] + stages.indexOf(status); }
const commit = action(saveRecord, "save-record");
export default function App() { return <Button onClick={() => commit(String(schema))}>save</Button>; }
`,
        "app/stages.ts": STAGES,
      });
      const publication = await publishPartitioned(project);
      expect(publication.diagnostics).toEqual([]);
      const emitted = publication.artifact!.serverModules!["app/main.js"]!;
      expect(emitted).toContain("async function saveRecord");
      expect(emitted).not.toContain("schema");
      expect(emitted).not.toContain("karst/catalog");
      await expect(
        invokeOnlyModuleRoute(publication.artifact!, "catalog-builders", ["won"]),
      ).resolves.toBe("Title1");
    });

    test.each([
      [
        "a server function reads it",
        `${SCHEMA}
export async function save(title: string): Promise<string> { "use server"; return String(TaskForm) + title; }`,
        "TaskForm",
      ],
      [
        "it calls through another import at load",
        `import { register } from "./registry";
const registered = register("a", () => (v.object({}) === undefined ? 0 : 1));
export async function save(title: string): Promise<string> { "use server"; return title; }`,
        "registered",
      ],
      [
        "a module function it calls writes state a server function reads",
        `const registry = new Map<string, unknown>();
function boot() { registry.set("x", 1); return registry; }
const ready = v.parse(v.any(), boot());
export async function save(title: string): Promise<number> { "use server"; return registry.size + title.length; }`,
        "ready",
      ],
      [
        "it passes an import to a load-time call",
        `import { config, getConfig } from "./config";
const patched = Object.assign(config, { form: v.object({}) });
export async function save(title: string): Promise<string> { "use server"; return getConfig().form ? title : ""; }`,
        "patched",
      ],
      [
        "it spreads an iterator a server function reads",
        `const registry = new Map<string, number>([["x", 1]]);
const keys = registry.keys();
const Form = [...keys, v.object({})];
export async function save(title: string): Promise<number> { "use server"; return [...keys].length + title.length; }`,
        "Form",
      ],
      [
        "it array-destructures an iterator a server function reads",
        `const registry = new Map<string, number>([["x", 1]]);
const keys = registry.keys();
const [Form = v.string()] = keys;
export async function save(title: string): Promise<number> { "use server"; return [...keys].length + title.length; }`,
        "Form",
      ],
      [
        "it passes an import to a catalog member that is not a builder",
        `import { stages } from "./stages";
const Checked = v.parse(v.array(v.string()), stages);
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }`,
        "Checked",
      ],
      [
        "a builder argument passes an import to another call",
        `import { stages } from "./stages";
const Form = v.object({ status: v.picklist(Object.freeze(stages)) });
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }`,
        "Form",
      ],
      [
        "a builder argument names a module object whose method the builder may call",
        `import { stages } from "./stages";
const options = { map: () => stages.push("x") };
const Form = v.picklist(options as unknown as string[]);
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }`,
        "Form",
      ],
      [
        "a builder argument names a module object holding a module function",
        `import { stages } from "./stages";
function bump() { return stages.push("x"); }
const options = { map: bump };
const Form = v.picklist(options as unknown as string[]);
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }`,
        "Form",
      ],
      [
        "a builder argument holds a method the builder may call",
        `import { stages } from "./stages";
const Form = v.picklist({ map: () => stages.push("x") } as unknown as string[]);
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }`,
        "Form",
      ],
      [
        "it reaches the catalog only through another declaration and calls shared state",
        `const registry = new Map<string, unknown>();
const Title = v.string();
const Form = { title: Title, seeded: registry.set("x", 1) };
export async function save(title: string): Promise<number> { "use server"; return registry.size + title.length; }`,
        "Form",
      ],
    ])(
      "refuses KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE naming the declaration when %s",
      async (_label, body, declaration) => {
        const project = await catalogProject({
          "app/main.tsx": `import { Button, v } from "karst/catalog";
${body}
export default function App() { return <Button onClick={() => save("a")}>add</Button>; }
`,
          "app/registry.ts": REGISTRY,
          "app/config.ts":
            "export const config: Record<string, unknown> = {};\nexport function getConfig() { return config; }\n",
          "app/stages.ts": STAGES,
        });
        await expect(publishPartitioned(project)).rejects.toMatchObject({
          code: "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
          fault: "user",
          message: expect.stringContaining(JSON.stringify(declaration)),
          repair: {
            id: "move-client-import-out-of-server-code",
            params: {
              module: "app/main.tsx",
              specifier: "karst/catalog",
              package: "karst",
              bindings: ["v"],
              declaration,
            },
          },
        });
      },
    );

    test("a v from another module is not the catalog's: passing it an import refuses", async () => {
      const project = await catalogProject({
        "app/main.tsx": `import { Button } from "karst/catalog";
import { v } from "./mine";
import { stages } from "./stages";
const Form = [Button, v.picklist(stages)];
export async function save(title: string): Promise<string> { "use server"; return stages.join() + title; }
export default function App() { return <Button onClick={() => save(String(Form))}>add</Button>; }
`,
        "app/mine.ts":
          'export const v = { picklist(options: string[]) { options.push("y"); return options; } };\n',
        "app/stages.ts": STAGES,
      });
      await expect(publishPartitioned(project)).rejects.toMatchObject({
        code: "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
        message: expect.stringContaining("at load"),
        repair: { params: { bindings: ["Button"], declaration: "Form" } },
      });
    });

    test.each([
      [
        "an exported declaration",
        `export ${SCHEMA}\nexport async function save(title: string): Promise<string> { "use server"; return title; }`,
      ],
      [
        "a top-level statement",
        `v.object({});\nexport async function save(title: string): Promise<string> { "use server"; return title; }`,
      ],
    ])(
      "a catalog import that %s reads stays and refuses KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
      async (_label, body) => {
        const project = await catalogProject({
          "app/main.tsx": `import { Button, v } from "karst/catalog";
${body}
export default function App() { return <Button onClick={() => save("a")}>add</Button>; }
`,
        });
        await expect(publishPartitioned(project)).rejects.toMatchObject({
          code: "KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE",
          fault: "user",
          repair: {
            id: "move-client-import-out-of-server-code",
            params: {
              module: "app/main.tsx",
              specifier: "karst/catalog",
              package: "karst",
              bindings: ["v"],
            },
          },
        });
      },
    );
  });

  test("Promise annotations do not select the executor", async () => {
    const project = await projectFrom({
      "app/main.tsx": `export async function typed(x: number): Promise<number> {
  "use server";
  return x + 1;
}
export async function untyped(x) {
  "use server";
  return x + 1;
}
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.artifact?.serverRecordId).toBeUndefined();
    expect(publication.artifact?.routes.map((route) => [route.path, route.handler.kind])).toEqual([
      ["app/main.tsx/typed", "module"],
      ["app/main.tsx/untyped", "module"],
    ]);
  });

  test("use interpreter selects the same linked executor with or without annotations", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use server";
"use interpreter";
export async function typed(x: number): Promise<number> { return x + 1; }
export async function untyped(x) { return x + 1; }
`,
    });
    const publication = await publishPartitioned(project);
    expect(publication.diagnostics).toEqual([]);
    expect(publication.artifact?.routes).toEqual([]);
    expect(
      unitRoutesOf(publication.issued).map((route) => [route.path, route.handler.partitionId]),
    ).toEqual([
      ["app/main.tsx/typed", "nf"],
      ["app/main.tsx/untyped", "nf"],
    ]);
    expect(serverModuleSourcePaths(publication.artifact)).toEqual([]);
  });

  test("both execution directives refuse with conflicting-execution-directives", async () => {
    const mixed = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
"use esm";
"use interpreter";
export function add(x) { return x + 1; }
`,
      }),
    );
    expect(mixed.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "conflicting-execution-directives",
        modulePath: "app/main.tsx",
        repair: expect.objectContaining({ id: "choose-supported-execution-profile" }),
      }),
    );
    expect(mixed.artifact).toBeUndefined();
  });

  test("use client plus use interpreter selects relaxed project interpretation without server authority", async () => {
    const project = await projectFrom({
      "app/main.tsx": `"use client";
"use interpreter";
export function Hello() { return <div>Hi</div>; }
`,
    });
    const selection = deriveApplicationExecutionPlan({
      project,
      defaults: DEFAULT_ADMISSION_CONFIGURATION_V1,
      ssr: false,
      renderingRoots: [],
    });
    expect(selection).toMatchObject({
      ok: true,
      plan: {
        modules: [
          {
            modulePath: "app/main.tsx",
            client: "interpreter",
            server: "interpreter",
            interpreterProfile: "relaxed",
          },
        ],
      },
    });
    const mixed = await publishPartitioned(project, {}, DEFAULT_ADMISSION_CONFIGURATION_V1);
    expect(mixed.diagnostics).toEqual([]);
    expect(mixed.artifact).toBeDefined();
    expect(mixed.artifact?.serverRecordId).toBeUndefined();
  });

  test("preserves the existing diagnostic when use server is not first", async () => {
    await expect(
      projectFrom({
        "app/main.tsx": `"use interpreter";
"use server";
export function add(x) { return x + 1; }
`,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      message: expect.stringContaining(
        'a module "use server" directive must be the first statement of the module',
      ),
    });
  });

  test("forced-interpreter mixed ownership with an ESM importer refuses without fallback", async () => {
    // The bounded planner (publication without an admission configuration) refuses before
    // execution-profile selection.
    const mixed = await publishPartitioned(
      await projectFrom({
        "app/main.tsx": `"use server";
import { helper } from "./tools";
export function run(x) { return helper(x); }
`,
        "app/tools.tsx": `"use server";
"use interpreter";
export function helper(x) { return x + 1; }
`,
      }),
      {},
      null,
    );
    expect(mixed.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "mixed-module-ownership",
      }),
    );
    expect(mixed.artifact).toBeUndefined();
  });

  test("a remaining ESM route preserves its ordinary admitted metadata", async () => {
    const project = await analyzedProjectFrom({
      "app/esm.tsx": `"use server";
"use esm";
import { currentUser } from "karst/auth";
export function identity() { return currentUser(); }
`,
      "app/nf.tsx": `"use server";
"use interpreter";
export function add(x) { return x + 1; }
`,
    });
    const publication = await publishPartitionedAnalyzed(project, { modulePath: "app/nf.tsx" });
    expect(publication.diagnostics).toEqual([]);
    const identityRoute = publication.artifact?.routes.find(
      (route) => route.path === "app/esm.tsx/identity",
    );
    expect(identityRoute?.capabilityImports).toEqual([{ local: "currentUser", path: ["me"] }]);
    expect(identityRoute?.envelope.effects).toEqual([
      { kind: "calls", subject: "me", tier: "exact" },
    ]);
  });
});
