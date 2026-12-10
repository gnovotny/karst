import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeTransportTuple } from "@karst/server-operation";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ModuleExecutor, type ModuleActionResponse } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf } from "./fixtures/nf.js";

let executor: ModuleExecutor | undefined;
let root: string | undefined;

afterEach(async () => {
  await executor?.disposeAll();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

const OPS = {
  path: "src/ops.tsx",
  source: `import { GET } from "@solidjs/web/server-functions";
export const getOrders = GET(async (day: Date | string): Promise<string> => {
  "use server";
  throw new Error("query source ran: " + String(day));
});`,
};
const TOUCH = `export async function touch(day: Date | string) {
  "use server";
  return reload({ revalidate: [orders.keyFor(day), orders.key] });
}`;
/** The query and `touch` in the client module, with `read`'s body and module-level helpers as given. */
const sameModule = (read = "return orders.key;", helpers = "") => [
  OPS,
  {
    path: "src/App.tsx",
    source: `import { action, query, createAsync, useAction } from "@solidjs/router";
import { reload } from "@solidjs/web";
import { getOrders } from "./ops";
export const orders = query(getOrders, "orders");
${TOUCH}
${helpers}
export async function read(day: Date | string) {
  "use server";
  ${read}
}
const touchAction = action(touch, "touch");
const readAction = action(read, "read");
export function App() {
  const value = createAsync(() => orders(new Date(0)));
  const run = useAction(touchAction);
  const runRead = useAction(readAction);
  return <main><button onClick={() => run(new Date(0))}>{value()}</button><button onClick={() => runRead("x")}>read</button></main>;
}`,
  },
];
const SAME_MODULE = sameModule();
/** The query in `queries.ts`, imported by the action module `actions.ts`. */
const CROSS_MODULE = [
  OPS,
  {
    path: "src/queries.ts",
    source: `import { query } from "@solidjs/router";
import { getOrders } from "./ops";
export const orders = query(getOrders, "orders");`,
  },
  {
    path: "src/actions.ts",
    source: `import { reload } from "@solidjs/web";
import { orders } from "./queries";
${TOUCH}`,
  },
  {
    path: "src/App.tsx",
    source: `import { action, createAsync, useAction } from "@solidjs/router";
import { orders } from "./queries";
import { touch } from "./actions";
const touchAction = action(touch, "touch");
export function App() {
  const value = createAsync(() => orders(new Date(0)));
  const run = useAction(touchAction);
  return <main><button onClick={() => run(new Date(0))}>{value()}</button></main>;
}`,
  },
];

/** Server actions over a retained query whose source throws if it ever runs. */
async function openProject(
  executorKind: "esm" | "interpreter",
  files: typeof SAME_MODULE = SAME_MODULE,
) {
  const tenantId = `server-query-key-${executorKind}`;
  const artifactPins = { programId: `program:${tenantId}`, activationId: `activation:${tenantId}` };
  const project = await deriveProject(files, { routing: undefined, artifactPins });
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const built = await buildAcceptedProjectArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      defaultExecutor: { client: executorKind, server: executorKind },
    },
    project,
    tenantId,
    nativeSolidDataOperations,
    coordinate: { kind: "publication", versionId: tenantId, carrierPath: "src/App.tsx" },
  });
  root = await mkdtemp(join(tmpdir(), "karst-server-query-key-"));
  executor = new ModuleExecutor({ artifactRoot: root, tenantId, deadlineMs: 4000 });
  let version: string;
  let artifact = built;
  if (executorKind === "esm") {
    version = tenantId;
    await executor.loadVersion(
      version,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
    );
  } else {
    const store = new FsArtifactStore(root);
    const imageId = await store.publish(built);
    version = imageId;
    artifact = (await store.getImage(built.tenantId, built.v)).artifact;
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: imageId,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
        artifactPins,
      },
    });
    await executor.loadVersion(
      version,
      artifact.serverModules,
      artifact.routes,
      artifact.serverPackages,
      artifact.v,
      interpretedRecordOf(artifact),
      selected,
    );
  }
  const routeId = (name: string): string => {
    if (executorKind === "interpreter") return interpretedRouteOf(artifact, name).handler.id;
    const route = artifact.routes.find(
      (entry) => entry.handler.kind === "module" && entry.handler.export === name,
    );
    if (route?.handler.kind !== "module") throw new Error(`${name} route is absent`);
    return route.handler.id;
  };
  const responses: ModuleActionResponse[] = [];
  const invoke = (name: string, args: readonly unknown[]) =>
    executor!.invoke(version, routeId(name), args, {
      event: { url: "http://karst.test/_server", method: "POST", headers: [] },
      nowMs: 1234,
      onResponse: (response) => {
        responses.push(response);
      },
    });
  return { responses, invoke };
}

const day = new Date(0);
const encoded = encodeTransportTuple([day]);
if (!encoded.ok) throw new Error("Date tuple is not encodable");
/** `keyFor(new Date(0))`, then `keyFor(<its ISO string>)`, each followed by `key`. */
const EXPECTED_SELECTIONS = [
  { revalidate: `orders~karst~${encodeURIComponent(encoded.encoded)}[],orders` },
  { revalidate: `orders${JSON.stringify([day.toISOString()])},orders` },
];

it.each([
  ["esm", "same-module"],
  ["interpreter", "same-module"],
  ["esm", "cross-module"],
  ["interpreter", "cross-module"],
] as const)(
  "a %s %s server action keys a retained query by the transport rule (Date differs from its ISO string)",
  async (executorKind, layout) => {
    const { responses, invoke } = await openProject(
      executorKind,
      layout === "same-module" ? SAME_MODULE : CROSS_MODULE,
    );
    await expect(invoke("touch", [day])).resolves.toBeUndefined();
    await expect(invoke("touch", [day.toISOString()])).resolves.toBeUndefined();
    // Both calls resolved, so reading the keys never ran the throwing source.
    expect(responses).toEqual(EXPECTED_SELECTIONS);
  },
);

// Server code reads a query only for `key`/`keyFor(...)`. A compiled server module retains the
// callable query, so any other reference refuses at derivation (`deriveProject`), before the
// executor kind is read: one executor row per form suffices.
const READ_THROUGH =
  "function readThrough(read: (day: Date | string) => Promise<string>, day: Date | string) { return read(day); }";
const ALL = "const all = [orders];\nfunction readFirst(day: Date | string) { return all[0](day); }";
it.each([
  ["esm", "a helper argument", "return readThrough(orders, day);", READ_THROUGH],
  ["esm", "`.call`", "return orders.call(undefined, day);", ""],
  ["esm", "an array element", "return [orders][0](day);", ""],
  ["esm", "a reached module declaration", "return readFirst(day);", ALL],
] as const)(
  "a %s server action that reads a query through %s refuses KST_ROUTER_QUERY_SOURCE_INVALID lost-reference",
  async (executorKind, _form, read, helpers) => {
    const files = sameModule(read, helpers);
    const refusal = await openProject(executorKind, files).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toMatchObject({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      fault: "user",
      reason: "lost-reference",
      repair: {
        id: "bind-admitted-query-callable",
        params: { reason: "lost-reference", path: "src/App.tsx" },
      },
    });
    const { start, end } = (refusal as { params: { start: number; end: number } }).params;
    // The span is the `orders` reference inside server code, not the query declaration.
    expect(files[1]!.source.slice(start, end)).toBe("orders");
    expect(start).toBeGreaterThan(
      files[1]!.source.indexOf("\n", files[1]!.source.indexOf("export const orders")),
    );
  },
);

it("an interpreted server module that imports the Router as a namespace refuses KST_IMPORT_EXPORT_FORM_UNSUPPORTED use-named", async () => {
  const files = [
    OPS,
    {
      path: "src/queries.ts",
      source: `import * as R from "@solidjs/router";
import { getOrders } from "./ops";
export const orders = R.query(getOrders, "orders");`,
    },
    CROSS_MODULE[2]!,
    CROSS_MODULE[3]!,
  ];
  await expect(openProject("interpreter", files)).rejects.toMatchObject({
    code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    fault: "user",
    repair: { id: "use-named" },
  });
});
