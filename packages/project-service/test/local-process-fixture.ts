// Shared fixture for the local-process lifecycle suites (split from local-process-lifecycle.test.ts).
import { stageBOriginalApp } from "../../authoring/test/fixtures/solid-compiler-stage-b.js";
import { build as bundle } from "esbuild";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";
import { type Server } from "node:http";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { nodeProcessLauncher } from "@karst/os/node";
import {
  PROJECT_SERVICE_HOST_CHILD_CHANNELS,
  projectServiceHostChildParentChannels,
} from "@karst/app-host/project-service-child-channels";
import { testEcosystemBundleBuilder } from "../../client-compiler/test/frozen-client-library-fixture.js";
import { emitSourceOnlyRevision, type EmittedModule } from "@karst/client-compiler/source-only";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  type ProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import type { ProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
} from "@karst/authoring/project-session";
import {
  admittedNativeClientInput,
  buildAcceptedProjectArtifact,
  deriveProject,
} from "@karst/authoring/project-delivery-builders";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  issuedServerRecordOf,
  type VersionArtifact,
} from "@karst/app-host/publication";
import { encodeNfRecordWithPartsV1 } from "@karst/nf-core";
import { nfRecordIdOf } from "@karst/atlas";
import {
  resolveProjectServiceShapeActivationRefs,
  withProjectServiceManagedDatabasePort,
  type DatabasePort,
} from "@karst/app-host/project-database";
import {
  acceptedProjectCorrespondence,
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  decodeNativeSolidDataOperations,
  emptyRuntimeSignalPlanV1,
} from "@karst/atlas";
import {
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
} from "@karst/style-engine/final-style-codecs";
import { createProjectSessionAuthorities } from "../src/session-authorities.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  publicationAtReadOnly,
  prepareFinalBoundProjectPublicationV2,
  type BoundProjectPublication,
  type ProjectPublicationActivationSelector,
} from "../src/publication-store.js";
import { projectServerPieceSource } from "../src/publication-reader.js";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot, type ValidatedProjectRoot } from "../src/project-root.js";
import {
  MemoryProjectLifecycleStore,
  NodeLocalProcessAdapter,
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  createProductionHostActivationPublisher,
  createProjectLocalProcessLifecycle,
  launchProjectServiceHostChild,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
  reserveLoopbackPort,
  type LocalProcessLaunchInput,
  type LaunchedLocalProcess,
  type LocalProcessManagedPostgresBindingV1,
  type LocalProcessResourceManifestV2,
  type ProjectLocalProcessLifecycle,
} from "../src/local-process-lifecycle.js";
import { canonicalPublicationJson } from "../src/publication-receipt.js";
import { hashCanonicalId } from "@karst/crypto";
import { productionHostActivationDigest } from "@karst/app-host/production-host-boot";
import type { ProjectLifecycleRecordV2, ProjectLifecycleStore } from "../src/project-lifecycle.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import type { ProjectDependencies } from "../src/project-dependencies.js";
import {
  ManagedPostgresInfrastructure,
  createProjectManagedPostgresLifecycle,
  nodeManagedPostgresDockerPort,
} from "../src/managed-postgres.js";
import {
  PgliteInfrastructure,
  createProjectPgliteLifecycle,
  type ProjectPgliteLifecycle,
} from "../src/pglite-infrastructure.js";
import {
  createProjectSqliteLifecycle,
  type ProjectSqliteLifecycle,
} from "../src/sqlite-infrastructure.js";
import {
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  installTestDependencies,
  installTestReleasePackages,
} from "./project-dependencies-fixture.js";

const APP = `import "./App.css";
export default function App() { return <main>Hello local process</main>; }
`;
const APP_2 = `import "./App.css";
export default function App() { return <main>Candidate two</main>; }
`;
const SCHEMA_APP = `
import { collection } from "karst/db";
const Company = collection("company", {
  name: { type: "text", required: true, unique: true },
  stage: { type: "enum", values: ["lead", "won"], required: true, default: "lead" },
});
const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", required: true, default: false },
  note: { type: "text" },
  company: { type: "relationship", collection: "company", required: true },
});
export default function App() { return <main>Schema app</main>; }
`;
/** A pattern the anonymous perimeter's secret scan refuses (KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN `secret-exclusion`). */
const CLIENT_CANARY = "karst-canary-bearer-DO-NOT-USE";
const SCHEMA_APP_2 = SCHEMA_APP.replace(
  'note: { type: "text" },',
  'note: { type: "text" },\n  priority: { type: "number", default: 0 },',
);
const SCHEMA_DESTRUCTIVE = `
import { collection } from "karst/db";
const Task = collection("task", { done: { type: "boolean", required: true, default: false } });
export default function App() { return <main>Destructive successor</main>; }
`;
const NATIVE_APP = `
import { createRouter, query } from "@solidjs/router";
import { createLoadingBoundary, createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export function Left() {
  let rows: () => readonly { id: string; title: string | null }[] = () => [];
  rows = createMemo(() => tasks("left"));
  Object.defineProperty(globalThis, "__karstT11CheckedQuery", { value: rows });
  const visible = createLoadingBoundary(() => JSON.stringify(rows()), () => "loading");
  return <main>{visible()}</main>;
}
export function Right() {
  let rows: () => readonly { id: string; title: string | null }[] = () => [];
  rows = createMemo(() => tasks("right"));
  Object.defineProperty(globalThis, "__karstT11CheckedQuery", { value: rows });
  const visible = createLoadingBoundary(() => JSON.stringify(rows()), () => "loading");
  return <main>{visible()}</main>;
}
const Router = createRouter({ routes: [
  { path: "/left", preload: () => tasks("left"), component: Left },
  { path: "/right", preload: () => tasks("right"), component: Right },
] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;
const NATIVE_SCHEMA = `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true } });
`;
const NATIVE_SCHEMA_2 = `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true }, priority: { type: "number", default: 0 } });
`;
const NATIVE_QUERY_SOURCE = `
import { GET } from "@solidjs/web/server-functions";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const listTasks = GET(async (_browser: string): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title }).from(task);
});
`;
const NATIVE_WRITE_SOURCE = `
"use server";
"use esm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export function persistTask(id: string, title: string): any {
  return drizzle.insert(task).values({ id, title });
}
`;
/** A server function that writes, then holds its transaction across a `fetch` the test answers. */
const HELD_TRANSACTION_SERVER = `
"use server";
"use esm";
import { collection, create, count } from "karst/db";
const Holds = collection("holds", { title: { type: "text", required: true }, note: { type: "text" } });
export async function holdAcrossFetch(request: { url: string; title: string }): Promise<number> {
  "use transaction";
  await create({ collection: "holds", data: { title: request.title } });
  await fetch(request.url);
  return count({ collection: "holds" });
}
export async function holds(): Promise<number> { return count({ collection: "holds" }); }
`;
const RETAINED_COUNTER_SCHEMA =
  'import { collection } from "karst/db";\nexport const T7State = collection("t7_state", { value: { type: "text", required: true } });\n';
const RETAINED_COUNTER_SERVER = `
"use server";
"use esm";
let count = 0;
export function counter(): number { count += 1; return count; }
`;
/**
 * An esm server module that reports two names of its process environment (`.env`), the `.env` name
 * list the host child's relaxed-interpreted `process.env` is narrowed to, and `APP_S4_KEY` as its
 * module read it when its generation started. A generation started with `APP_S4_FAIL` set fails.
 */
const ENV_READER_SERVER = `
"use server";
"use esm";
if (process.env.APP_S4_FAIL !== undefined) throw new Error("this generation cannot start");
const atStart = process.env.APP_S4_KEY ?? null;
export function readEnv(): (string | null)[] {
  return [process.env.KARST_S1_FROM_FILE ?? null, process.env.KARST_S1_CLASH ?? null,
    process.env.KARST_PROJECT_ENVIRONMENT_NAMES ?? null, atStart];
}
`;
/** An interpreted application server module: its image names a server NF record. */
const INTERPRETED_SERVER = `
"use server";
"use interpreter";
export function readCount(): number { return 1; }
`;
/** `INTERPRETED_SERVER` with a changed body: an in-place update of it. */
const INTERPRETED_SERVER_2 = INTERPRETED_SERVER.replace("return 1;", "return 2;");
const SERVER_ONLY_OPERATION = `
"use server";
"use esm";
export async function save(value: string): Promise<string> { return "saved-" + value; }
`;
const MANAGED_ACTION_APP = `
import { action, createRouter, useAction } from "@solidjs/router";
import { save } from "./operations";
export const saveAction = action(save, "server-partition-transition");
export function App() {
  const run = useAction(saveAction);
  return <button onClick={() => run("value")}>Managed action</button>;
}
const Router = createRouter({ routes: [{ path: "/", component: App }] });
export default function Root() { return <Router>{(props) => props.children}</Router>; }
`;
const RETAINED_CLOSURE_MANAGED_OPERATIONS = `"use server";
"use esm";

export async function saveValue(value: string): Promise<string> {
  return "saved-" + value;
}
`;
const RETAINED_CLOSURE_MANAGED_APP = `
import { action, createRouter, useAction, useSubmissions } from "@solidjs/router";
import { createSignal } from "solid-js";
import { saveValue } from "./operations";
import "./App.css";
export const save = action(saveValue, "retained-closure-save");
function makeSubmit(context: {
  readonly run: (value: string) => Promise<string>;
  readonly report: (value: string) => void;
}): () => Promise<void> {
  return async () => context.report(await context.run("factory"));
}
export function App() {
  const submissions = useSubmissions(save);
  const run = useAction(save);
  const [message, setMessage] = createSignal("idle");
  const factory = makeSubmit({ run, report: setMessage });
  async function submitRetry() { setMessage(await run("retry-me")); }
  function clearLatest() { submissions.at(-1)?.clear(); }
  if (true) {
    const retryLabel = "retry";
    return <main>
      <button id="factory-submit" onClick={factory}>Factory submit</button>
      <button id="retry-candidate" onClick={submitRetry}>Submit retry candidate</button>
      <button id="retry-submit" onClick={async () => {
        await submissions.at(-1)?.retry();
        setMessage(retryLabel + ":done");
      }}>Retry</button>
      <button id="clear-submit" onClick={clearLatest}>Clear</button>
      <span id="submission-count">{submissions.length}</span>
      <span id="submission-latest">{
        submissions.at(-1)?.result ?? (submissions.length === 0 ? "none" : "error")
      }</span>
      <span id="submission-message">{message()}</span>
    </main>;
  }
  return <span />;
}
const Router = createRouter({ routes: [{ path: "/", component: App }] });
export default function Root() { return <Router>{(props) => props.children}</Router>; }
`;
function t10App(label: string): string {
  return `
import { createRouter, query } from "@solidjs/router";
import { createLoadingBoundary, createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export function Board() {
  let rows: () => readonly { id: string; title: string | null }[] = () => [];
  rows = createMemo(() => tasks("t10"));
  Object.defineProperty(globalThis, "__karstT10CheckedQuery", { value: rows });
  const visible = createLoadingBoundary(() => JSON.stringify(rows()), () => "loading");
  return <main data-shape=${JSON.stringify(label)}>{visible()}</main>;
}
const Router = createRouter({ routes: [
  { path: "/", preload: () => tasks("t10"), component: Board },
] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`;
}
const T10_SCHEMA = `
import { collection } from "karst/db";
export const Company = collection("company", { name: { type: "text", required: true } });
export const Task = collection("task", {
  title: { type: "text", required: true },
  status: { type: "text", required: true },
  amount: { type: "number", required: true },
  company: { type: "relationship", collection: "company", required: true },
});
`;
const T10_SCHEMA_ADDITIVE = `
import { collection } from "karst/db";
export const Company = collection("company", { name: { type: "text", required: true } });
export const Task = collection("task", {
  title: { type: "text", required: true },
  status: { type: "text", required: true },
  amount: { type: "number", required: true },
  note: { type: "text" },
  archivedAt: { type: "number" },
  company: { type: "relationship", collection: "company", required: true },
});
`;
const T10_SCHEMA_DESTRUCTIVE = `
import { collection } from "karst/db";
export const Company = collection("company", { name: { type: "text", required: true } });
export const Task = collection("task", {
  title: { type: "text", required: true },
  status: { type: "text", required: true },
  amount: { type: "number", required: true },
  archivedAt: { type: "number" },
  company: { type: "relationship", collection: "company", required: true },
});
`;
const T10_QUERY_SOURCE = `
import { GET } from "@solidjs/web/server-functions";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const listTasks = GET(async (_browser: string): Promise<readonly {
  id: string;
  title: string | null;
  status: string | null;
  amount: number | null;
  company: string | null;
}[]> => {
  "use server";
  return drizzle.select({
    id: task.id,
    title: task.title,
    status: task.status,
    amount: task.amount,
    company: task.companyId,
  }).from(task);
});
`;
const T10_WRITE_SOURCE = `
"use server";
"use esm";
import { count, eq, sql, sum } from "drizzle-orm";
import { drizzle } from "karst/db";
import { company, task } from "karst/db/schema";
export function insertCompany(id: string, name: string): any {
  return drizzle.insert(company).values({ id, name });
}
export function insertTask(
  id: string,
  title: string,
  status: string,
  amount: number,
  company: string,
): any {
  return drizzle.insert(task).values({ id, title, status, amount, companyId: company });
}
export function updateTask(id: string, title: string): any {
  return drizzle.update(task).set({ title }).where(eq(task.id, id));
}
export function deleteTask(row: { id: string }): any {
  return drizzle.delete(task).where(eq(task.id, row.id));
}
export function deleteCompany(row: { id: string }): any {
  return drizzle.delete(company).where(eq(company.id, row.id));
}
export function taskTotals(): any {
  return drizzle.select({
    status: task.status,
    total: sum(task.amount),
    n: count(),
  }).from(task).groupBy(task.status).orderBy(task.status);
}
export function tasksWithCompany(): any {
  return drizzle.select({
    id: task.id,
    title: task.title,
    company: company.name,
  }).from(task).innerJoin(company, eq(task.companyId, company.id)).orderBy(task.id);
}
export function rawBump(): any {
  return drizzle.execute(sql\`update public.task set title = title || '-raw'\`);
}
`;
export const T10_COMPANY_ID = "00000000-0000-8000-8000-0000000000a1";
export const T10_TASK_ID = "00000000-0000-8000-8000-0000000000a2";
const T10_TASK_ID_2 = "00000000-0000-8000-8000-0000000000a3";
const T10_MISSING_COMPANY_ID = "00000000-0000-8000-8000-0000000000ae";
const T10_GHOST_TASK_ID = "00000000-0000-8000-8000-0000000000af";
export const DOCKER_PROOFS = process.env["DOCKER_PROOFS"] === "1";
export const CSS = "main { color: navy; }\n";

export const roots: string[] = [];
const suiteRoots: string[] = [];
export const leases: ProjectMutationLease[] = [];
/** A lifecycle the suite stops after each test. */
export type TrackedLifecycle = Pick<ProjectLocalProcessLifecycle, "stop">;
export const lifecycles: TrackedLifecycle[] = [];
export const productionServices: RunningNodeProjectService[] = [];
/** The fixture's activated publications by accepted record id: history's role in the service. */
const activatedPublications = new Map<string, BoundProjectPublication>();
export let first: BoundProjectPublication;
export let second: BoundProjectPublication;
export let sameVersionSecondReceipt: BoundProjectPublication;
export let heldTransactionFirst: BoundProjectPublication;
export let heldTransactionSecond: BoundProjectPublication;
export let heldTransactionNoteRemoved: BoundProjectPublication;
export let retainedCounterFirst: BoundProjectPublication;
export let retainedCounterSuccessor: BoundProjectPublication;
export let retainedCounterNext: BoundProjectPublication;
export let retainedClosureServerSuccessor: BoundProjectPublication;
export let envReader: BoundProjectPublication;
export let invalidServerSuccessor: BoundProjectPublication;
export let interpretedFirst: BoundProjectPublication;
/** `interpretedFirst` with `readCount`'s body changed: an in-place interpreted update of it. */
export let interpretedSecond: BoundProjectPublication;
/** `interpretedFirst` with `readCount`'s body changed again: a second in-place update of it. */
export let interpretedThird: BoundProjectPublication;
/** `interpretedFirst` whose server module throws when it initializes: its provisional apply reverts. */
export let interpretedThrowing: BoundProjectPublication;
/** `interpretedFirst` whose page calls `readCount`: its image carries an operation row. */
export let interpretedCalled: BoundProjectPublication;
/** `interpretedFirst` and `interpretedSecond` with a collection: their host opens the database. */
export let interpretedStoredFirst: BoundProjectPublication;
export let interpretedStoredSecond: BoundProjectPublication;
/**
 * `interpretedFirst`'s server units under a record no issuer in this process holds: only the
 * durable publication's server data carries it, as after a project-service restart.
 */
export let storedInterpreted: BoundProjectPublication;
/** Server data the fixture publishes for records it minted itself (not issued by publish). */
const FIXTURE_SERVER_DATA = new Map<
  string,
  readonly { readonly id: string; readonly bytes: Uint8Array }[]
>();
export let schemaFirst: BoundProjectPublication;
/** `schemaFirst` and `first` with a secret pattern in their client module's text. */
export let schemaCanaryClient: BoundProjectPublication;
/** `schemaFirst` with other page text: the same shapes. */
export let schemaFirstText: BoundProjectPublication;
export let canaryClient: BoundProjectPublication;
export let schemaSecond: BoundProjectPublication;
export let schemaDestructive: BoundProjectPublication;
export let nativeFirst: BoundProjectPublication;
export let nativeSecond: BoundProjectPublication;
export let publishStageBFixture: (source: string, seq: number) => Promise<BoundProjectPublication>;
export let t10First: BoundProjectPublication;
export let t10Additive: BoundProjectPublication;
export let t10Destructive: BoundProjectPublication;
/** The additive source accepted again after the destructive one, as a restore records it. */
export let t10AdditiveRestored: BoundProjectPublication;
export let t10OverlapFirst: BoundProjectPublication;
export let t10OverlapSecond: BoundProjectPublication;
export let t10OverlapAdditive: BoundProjectPublication;
export const t10Snapshots = new Map<string, unknown>();
let closeAuthorities: (() => Promise<void>) | undefined;
export let unsafeStoreSequence = 0;
export let serverHostChildEntryPath: string;
let routerEcosystem: EmittedModule;
const installedDependencies = new Map<string, Promise<ProjectDependencies>>();

export function acquireFixtureDependencies(root: string): Promise<ProjectDependencies> {
  const retained = installedDependencies.get(root);
  if (retained !== undefined) return retained;
  const acquired = installTestDependencies(root);
  installedDependencies.set(root, acquired);
  return acquired;
}
export const TEST_PUBLISHER = createProductionHostActivationPublisher();
export const TEST_LAUNCH = Object.freeze({
  token: "1".repeat(32),
  generation: 1,
  manifestDigest: `b3:${"1".repeat(32)}`,
});
const STAGE_B_ROUTE_IMPORT = "import { query }";
const STAGE_B_ROUTE_IMPORT_COUNT = stageBOriginalApp.split(STAGE_B_ROUTE_IMPORT).length - 1;
if (STAGE_B_ROUTE_IMPORT_COUNT !== 1) {
  throw new Error(
    `Stage B route source replacement expected one import, found ${STAGE_B_ROUTE_IMPORT_COUNT}`,
  );
}
// The App becomes a route component of a `createRouter` table the source appends.
const STAGE_B_ROUTED_APP = stageBOriginalApp
  .replace(STAGE_B_ROUTE_IMPORT, "import { createRouter, query }")
  .replace("export default function App()", "export function App()");
if (
  STAGE_B_ROUTED_APP === stageBOriginalApp ||
  !STAGE_B_ROUTED_APP.includes("import { createRouter, query }") ||
  !STAGE_B_ROUTED_APP.includes("export function App()")
) {
  throw new Error("Stage B route source replacement did not change the archived source exactly");
}
const STAGE_B_SHARED_RETURN = "  return <main>{visible()}</main>;";
const STAGE_B_SHARED_RETURN_COUNT = stageBOriginalApp.split(STAGE_B_SHARED_RETURN).length - 1;
if (STAGE_B_SHARED_RETURN_COUNT !== 1) {
  throw new Error(
    `Stage B shared source replacement expected one return, found ${STAGE_B_SHARED_RETURN_COUNT}`,
  );
}
// The shared App reads its argument from the Router's location, which a navigation changes before
// the new route renders. The archived read of the global `location.search` is not reactive: a
// route mounted by a navigation reads the search the window still shows, the departed route's.
const STAGE_B_SHARED_READ = "  const rows = createMemo(() => tasks(location.search));";
export const STAGE_B_SHARED_APP = STAGE_B_ROUTED_APP.replace(
  "import { createRouter, query }",
  "import { createRouter, query, useLocation }",
)
  .replace(
    STAGE_B_SHARED_READ,
    "  const routeLocation = useLocation();\n  const rows = createMemo(() => tasks(routeLocation.search));",
  )
  .replace(
    STAGE_B_SHARED_RETURN,
    `  return <>
    <a href="/right?side=right">right</a>
    <a href="/other">other</a>
    <main>{visible()}</main>
  </>;`,
  );
if (
  STAGE_B_SHARED_APP === stageBOriginalApp ||
  !STAGE_B_SHARED_APP.includes("tasks(routeLocation.search)") ||
  !STAGE_B_SHARED_APP.includes('href="/right?side=right"')
) {
  throw new Error("Stage B shared source replacement did not change the archived source exactly");
}
const clientCompilerRequire = createRequire(
  join(import.meta.dirname, "..", "..", "client-compiler", "package.json"),
);
const serverHostRequire = createRequire(import.meta.resolve("@karst/app-host"));
export const { chromium } = clientCompilerRequire("playwright") as {
  chromium: {
    launch(options: { channel: "chrome"; headless: true; args: readonly string[] }): Promise<{
      newContext(): Promise<{
        newPage(): Promise<{
          route(
            url: string,
            callback: (route: {
              request(): { url(): string };
              fulfill(options: {
                status?: number;
                contentType?: string;
                body: string | Buffer;
              }): Promise<void>;
              continue(): Promise<void>;
            }) => void | Promise<void>,
          ): Promise<void>;
          on(
            event: "response",
            callback: (response: {
              url(): string;
              headers(): Record<string, string>;
              status(): number;
              text(): Promise<string>;
            }) => void,
          ): void;
          on(event: "pageerror", callback: (error: Error) => void): void;
          goto(url: string): Promise<unknown>;
          waitForFunction(fn: () => boolean, options?: { timeout?: number }): Promise<unknown>;
          locator(selector: string): {
            textContent(): Promise<string | null>;
            fill(value: string): Promise<void>;
            click(): Promise<void>;
            inputValue(): Promise<string>;
            isDisabled(): Promise<boolean>;
            count(): Promise<number>;
          };
          evaluate<T, A>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
        }>;
        close(): Promise<void>;
      }>;
      close(): Promise<void>;
    }>;
  };
};
type FixturePage = Awaited<
  ReturnType<
    Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>["newContext"]>>["newPage"]
  >
>;

function acceptedRevisionIdFor(seq: number): `apr2_b3:${string}` {
  return `apr2_b3:${seq.toString(16).padStart(32, "0")}`;
}

function acceptedRecordIdFor(seq: number): `aprr3_b3:${string}` {
  return `aprr3_b3:${seq.toString(16).padStart(32, "0")}`;
}

export function selectorFor(
  publication: BoundProjectPublication,
): ProjectPublicationActivationSelector {
  return Object.freeze({
    head: publication.receipt.acceptedHead,
    acceptedRevisionId: publication.receipt.acceptedRevisionId!,
    acceptedRecordId: acceptedRecordIdFor(publication.receipt.acceptedHead.seq),
  });
}

export function bindingFor(publication: BoundProjectPublication) {
  const selector = selectorFor(publication);
  return Object.freeze({
    publicationRef: publication.receipt.publicationRef,
    acceptedVersionId: publication.receipt.versionId,
    acceptedHead: selector.head,
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
  });
}

export async function expectedActivationInput(publication: BoundProjectPublication) {
  const binding = bindingFor(publication);
  return (
    await bindProductionHostActivationInput({
      activation: activationFor(publication),
      candidateManifest: binding,
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      omitClientFiles: false,
      processModuleId: publication.receipt.versionId,
      canonicalShapes: canonicalShapesForPublishedProject(publication),
      publisher: TEST_PUBLISHER,
      launch: TEST_LAUNCH,
    })
  ).activationInput;
}

/** The activation binding the host is handed: `publication` under `selector`. */
export function activationFor(
  publication: BoundProjectPublication,
  selector: ProjectPublicationActivationSelector = selectorFor(publication),
) {
  return Object.freeze({ publication, selector });
}

/** A lifecycle's publication resolver over the fixture's activated publications. */
export async function storedPublicationAt(selector: ProjectPublicationActivationSelector) {
  const activated = activatedPublications.get(selector.acceptedRecordId);
  if (activated === undefined) throw new TypeError("fixture has no activated publication");
  return activated;
}

export function untrack<T>(values: T[], value: T): void {
  const index = values.indexOf(value);
  if (index >= 0) values.splice(index, 1);
}

export class UnsafeProjectLifecycleStore implements ProjectLifecycleStore {
  readonly serializationKey = `unsafe-local-process-test:${++unsafeStoreSequence}`;
  #record: ProjectLifecycleRecordV2 | null = null;

  read(): Promise<ProjectLifecycleRecordV2 | null> {
    return Promise.resolve(this.#record);
  }

  write(record: ProjectLifecycleRecordV2, expectedGeneration: number | null) {
    if ((this.#record?.generation ?? null) !== expectedGeneration) {
      return Promise.resolve("generation-mismatch" as const);
    }
    this.#record = record;
    return Promise.resolve("written" as const);
  }

  remove(expectedGeneration: number) {
    if (this.#record?.generation !== expectedGeneration) {
      return Promise.resolve("generation-mismatch" as const);
    }
    this.#record = null;
    return Promise.resolve("removed" as const);
  }

  force(record: ProjectLifecycleRecordV2): void {
    this.#record = record;
  }
}

let suiteSetup: Promise<void> | undefined;
let publishFixture: (
  source: string,
  seq: number,
  extraModules?: readonly { readonly path: string; readonly source: string }[],
  activate?: boolean,
  versionIdOverride?: BoundProjectPublication["receipt"]["versionId"],
  transformArtifact?: (artifact: VersionArtifact) => VersionArtifact,
) => Promise<BoundProjectPublication>;

function setupSuite(): Promise<void> {
  suiteSetup ??= setupSuiteOnce();
  return suiteSetup;
}

async function setupSuiteOnce(): Promise<void> {
  // The prepared project-service runtime fixture already holds the source-tree host child
  // (and the PGlite worker below); rebundling it per file cost more CPU at every launch.
  serverHostChildEntryPath = TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath;
  const authorityRoot = await mkdtemp(join(tmpdir(), "karst-local-process-authority-"));
  suiteRoots.push(authorityRoot);
  await installTestReleasePackages(authorityRoot);
  const projectDependencies = await acquireFixtureDependencies(authorityRoot);
  const authorities = await createProjectSessionAuthorities(
    authorityRoot,
    TEST_INSTALLED_RUNTIME_AUTHORITY,
    createProjectCatalogServing().servingProjection,
    undefined,
    undefined,
    projectDependencies,
  );
  closeAuthorities = authorities.close;
  const encodedLibrary = JSON.parse(
    await readFile(
      join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen", "client-library.json"),
      "utf8",
    ),
  ) as { hash: string; url: string; bytesBase64: string; mapBase64: string; exports: string[] };
  const library = Object.freeze({
    hash: encodedLibrary.hash,
    url: encodedLibrary.url,
    exports: encodedLibrary.exports,
    bytes: Uint8Array.from(Buffer.from(encodedLibrary.bytesBase64, "base64")),
    map: Uint8Array.from(Buffer.from(encodedLibrary.mapBase64, "base64")),
  });
  const compilerInputs = Object.freeze({
    installedGraphIdentity: `b3:${"0".repeat(32)}` as const,
    library,
    browserShell: Object.freeze({
      indexHtml: await readFile(
        join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen", "index.html"),
        "utf8",
      ),
      shellJs: await readFile(
        join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen", "shell.js"),
        "utf8",
      ),
      bootGuardJs: await readFile(
        join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen", "boot-guard.js"),
        "utf8",
      ),
      shellCss: await readFile(
        join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "frozen", "shell.css"),
        "utf8",
      ),
    }),
  });
  const ecosystemRoot = await mkdtemp(join(tmpdir(), "karst-local-process-browser-ecosystem-"));
  suiteRoots.push(ecosystemRoot);
  const ecosystemNodeModules = join(ecosystemRoot, "node_modules");
  const karstPackage = join(ecosystemNodeModules, "karst");
  const reactiveDataPackage = join(karstPackage, "reactive-data");
  const reactiveDataSource = join(
    import.meta.dirname,
    "..",
    "..",
    "karst",
    "src",
    "exports",
    "reactive-data",
  );
  await mkdir(reactiveDataPackage, { recursive: true });
  await Promise.all([
    writeFile(
      join(karstPackage, "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: { "./reactive-data": "./reactive-data/index.ts" },
      }),
    ),
    ...["index.ts", "live-refresh.ts", "optimism.ts", "managed-optimism.ts", "provider.ts"].map(
      async (name) =>
        writeFile(
          join(reactiveDataPackage, name),
          await readFile(join(reactiveDataSource, name), "utf8"),
        ),
    ),
    symlink(
      join(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "node_modules",
        ".pnpm",
        "node_modules",
        "@solidjs",
      ),
      join(ecosystemNodeModules, "@solidjs"),
      "dir",
    ),
    symlink(
      join(
        import.meta.dirname,
        "..",
        "..",
        "..",
        "node_modules",
        ".pnpm",
        "node_modules",
        "solid-js",
      ),
      join(ecosystemNodeModules, "solid-js"),
      "dir",
    ),
  ]);
  routerEcosystem = await testEcosystemBundleBuilder(
    ecosystemRoot,
    compilerInputs.installedGraphIdentity,
  )({
    specifiers: ["@solidjs/router", "karst/reactive-data"],
    dev: false,
    libraryUrl: library.url,
    libraryHash: library.hash,
  });
  const publishFinalFixture = async (
    source: string,
    seq: number,
    extraModules: readonly { readonly path: string; readonly source: string }[] = [],
    activate = true,
    versionIdOverride?: BoundProjectPublication["receipt"]["versionId"],
    transformArtifact?: (artifact: VersionArtifact) => VersionArtifact,
  ) => {
    const modules = [{ path: "src/app.tsx", source }, ...extraModules];
    const serializedModules = canonicalPublicationJson(modules);
    const projectId = hashCanonicalId(
      "npr2_b3:",
      new TextEncoder().encode(serializedModules),
    ) as `npr2_b3:${string}`;
    const sourceManifestId = hashCanonicalId(
      "sm1_b3:",
      new TextEncoder().encode(`local-process-source-v2\0${serializedModules}`),
    ) as `sm1_b3:${string}`;
    const projectAssetManifestId = hashCanonicalId(
      "pam1_b3:",
      new TextEncoder().encode("local-process-empty-assets-v1"),
    ) as `pam1_b3:${string}`;
    const versionId =
      versionIdOverride ??
      hashCanonicalId(
        "b3:",
        new TextEncoder().encode(`local-process-server-v2\0${serializedModules}`),
      );
    const artifactPins = {
      programId: "local-process-operation-program",
      activationId: "local-process-operation-activation",
    };
    const project = await deriveProject(modules, { routing: undefined, artifactPins });
    const normalized = {
      files: project.files.map((file) => ({
        path: file.path,
        nf: file.module.nf,
        imports: file.imports,
      })),
      autofixCount: project.autofixCount,
      rewrites: Object.freeze([]),
      classDegrades: [],
    };
    const hasNativeProjection =
      (project.nativeServerReferences?.references.length ?? 0) > 0 ||
      (project.nativeRouterQueries?.queries.length ?? 0) > 0 ||
      (project.nativeRouterActions?.actions.length ?? 0) > 0;
    const nativeClient = await admittedNativeClientInput({
      project: normalized,
      // Component sites require the authenticated roster; publication identity below stays fixture-owned.
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
        project,
        Object.freeze({
          sessionId: "local-process-test",
          walEpoch: "local-process-final-v2",
          seq,
          projectId,
        }),
      ),
      projectId,
      preferredModule: "src/app.tsx",
      ...(hasNativeProjection
        ? {
            admittedServerReferences: project.nativeServerReferences,
            nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
            nativeRouterActions: project.nativeRouterActions,
          }
        : {}),
      admittedEntityNames: project.files.flatMap((file) =>
        file.module.nf.children
          .filter((node) => node.kind === "VarDecl")
          .map((node) => node.children[0]?.atoms[0])
          .filter((name): name is string => name !== undefined),
      ),
    });
    const builtArtifact = await buildAcceptedProjectArtifact({
      project,
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      coordinate: { kind: "publication", versionId, carrierPath: "src/app.tsx" },
      ...(nativeClient.nativeSolidDataOperations === undefined
        ? {}
        : { nativeSolidDataOperations: nativeClient.nativeSolidDataOperations }),
    });
    const artifact = transformArtifact?.(builtArtifact) ?? builtArtifact;
    const head = Object.freeze({
      sessionId: "local-process-test",
      walEpoch: "local-process-final-v2",
      seq,
      projectId,
    });
    const ecosystem = modules.some((module) => module.source.includes('"@solidjs/router"'))
      ? await (async () => {
          const root = await mkdtemp(join(tmpdir(), "karst-local-process-ecosystem-"));
          suiteRoots.push(root);
          const materials = createFsEcosystemMaterialStore(root);
          const candidate = await materials.putCandidate({
            installedGraphIdentity: compilerInputs.installedGraphIdentity,
            sortedRequestedSpecifiers: ["@solidjs/router", "karst/reactive-data"],
            baseClientLibraryHash: library.hash as `b3:${string}`,
            module: routerEcosystem,
          });
          return candidate;
        })()
      : undefined;
    const emitted = await emitSourceOnlyRevision({
      installedGraphIdentity: compilerInputs.installedGraphIdentity,
      revision: nativeClient.revision,
      library,
      ...(ecosystem === undefined
        ? {}
        : {
            ecosystem: {
              module: ecosystem.module,
              coveredSpecifiers: ecosystem.sortedRequestedSpecifiers,
            },
          }),
    });
    const serverBytes = encodeAcceptedServerArtifact(artifact);
    const serverRecordId = artifact.serverRecordId;
    const issuedServer =
      serverRecordId === undefined ? undefined : issuedServerRecordOf(serverRecordId);
    const serverData =
      serverRecordId === undefined
        ? undefined
        : (FIXTURE_SERVER_DATA.get(serverRecordId) ??
          (issuedServer === undefined
            ? undefined
            : [
                { id: issuedServer.id, bytes: issuedServer.recordBytes },
                ...[...issuedServer.recordParts].map(([id, bytes]) => ({ id, bytes })),
                ...[...issuedServer.units].map(([id, bytes]) => ({ id, bytes })),
              ]));
    const selectedCssEntries = source.includes('"./App.css"')
      ? Object.freeze(["src/App.css"])
      : Object.freeze([]);
    // This lifecycle fixture owns the publication builder's consumed fields only;
    // final-host tests cover provenance for the complete prepared facts/style handoff.
    const finalStyle =
      selectedCssEntries.length === 0
        ? null
        : (() => {
            const css = finalStyleCssV1({ revision: 1, bytes: new TextEncoder().encode(CSS) });
            const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
            const styleArtifact = finalStyleArtifactV1({
              revision: 1,
              cssContentId: css.cssContentId,
              emittedAssetManifestId: emittedAssets.manifestId,
              urlRewritePolicyId: hashCanonicalId(
                "b3:",
                new TextEncoder().encode("local-process-style-url-policy-v1"),
              ) as `b3:${string}`,
              css,
              emittedAssets,
            });
            const compileInputId = hashCanonicalId(
              "sci2_b3:",
              new TextEncoder().encode(`local-process-style-v2\0${projectId}`),
            ) as `sci2_b3:${string}`;
            const selectedCssGraphId = hashCanonicalId(
              "b3:",
              new TextEncoder().encode(`local-process-style-graph-v1\0${projectId}`),
            );
            return {
              binding: {
                artifactId: styleArtifact.artifactId,
                compileInputId,
                acceptedStyleStateId: hashCanonicalId(
                  "ass1_b3:",
                  new TextEncoder().encode(`local-process-accepted-style-v1\0${projectId}`),
                ),
              },
              material: {
                acceptedStyleState: { artifactId: styleArtifact.artifactId },
                compileInput: { compileInputId },
                projection: { selectedCssGraphId, selectedAssets: [] },
                epoch: { selectedCssGraphId },
                artifact: styleArtifact,
              },
            } as never;
          })();
    const rosterFor = (rosterSeq: number) =>
      hashCanonicalId(
        "b3:",
        new TextEncoder().encode(`local-process-roster-v1\0${rosterSeq}`),
      ) as `b3:${string}`;
    // A successor publication carries the accepted A->B certificate its source target names.
    // No fixture suite exercises site correspondence, so the direct certificate has no rows.
    const correspondence =
      seq === 0
        ? undefined
        : acceptedProjectCorrespondence({
            fromHead: Object.freeze({
              ...head,
              seq: seq - 1,
              projectId: hashCanonicalId(
                "npr2_b3:",
                new TextEncoder().encode(`local-process-predecessor-v1\0${seq - 1}`),
              ) as `npr2_b3:${string}`,
            }),
            toHead: head,
            previousRosterId: rosterFor(seq - 1),
            nextRosterId: rosterFor(seq),
            declarations: [],
            authoredSites: [],
          });
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head,
      acceptedRevisionId: acceptedRevisionIdFor(seq),
      acceptedTransitionId: hashCanonicalId(
        "apt3_b3:",
        new TextEncoder().encode(`local-process-transition-v3\0${seq}`),
      ) as `apt3_b3:${string}`,
      rosterId: rosterFor(seq),
      ...(correspondence === undefined
        ? {}
        : { correspondenceId: correspondence.correspondenceId }),
    });
    const applicationPlan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: asReleaseImageId(emitted.cold.hash),
      predecessorImageId: seq === 0 ? null : asReleaseImageId(emitted.cold.hash),
      bindings: [],
      renames: [],
      disposals: [],
    });
    const signalPlan = emptyRuntimeSignalPlanV1(
      sourceTarget,
      asReleaseImageId(emitted.cold.hash),
      seq === 0 ? null : asReleaseImageId(emitted.cold.hash),
    );
    const publication = await prepareFinalBoundProjectPublicationV2({
      sourceTarget,
      ...(correspondence === undefined ? {} : { correspondence }),
      applicationPlan,
      signalPlan,
      removedSlots: [],
      occurrence: {
        head,
        acceptedRevisionId: acceptedRevisionIdFor(seq),
        acceptedTransitionId: hashCanonicalId(
          "apt3_b3:",
          new TextEncoder().encode(`local-process-transition-v3\0${seq}`),
        ) as `apt3_b3:${string}`,
        rosterId: rosterFor(seq),
        sourceManifestId,
        projectAssetManifestId,
        normalizedProjectRevisionId: projectId,
      },
      client: {
        compilerExecutionId: emitted.cold.hash as `b3:${string}`,
        claimManifest: clientRevisionClaimManifestV2({
          preaccept: clientRevisionClaimManifestV1({
            artifactAuthorityId: emitted.cold.hash as `b3:${string}`,
            entry: "src/app.tsx#default",
            entryPath: "src/app.tsx",
            metadataRoot: null,
          }),
          sourceTarget,
          applicationPlan,
        }),
        cold: emitted.cold,
        deltas: new Map(),
        registeredSlots: new Set(),
        environmentNames: [],
        library: emitted.library,
        ...(ecosystem === undefined
          ? {}
          : {
              ecosystem: ecosystem.module,
              ecosystemIdentity: {
                revision: 1,
                ecosystemCandidateDigest: ecosystem.ecosystemCandidateDigest,
                installedGraphIdentity: ecosystem.installedGraphIdentity,
                sortedRequestedSpecifiers: ecosystem.sortedRequestedSpecifiers,
                baseClientLibraryHash: ecosystem.baseClientLibraryHash,
                ecosystemModuleHash: ecosystem.ecosystemModuleHash,
                ecosystemModuleUrl: ecosystem.ecosystemModuleUrl,
              },
            }),
        dynamicModules: emitted.dynamicModules,
        ecosystemTouched: emitted.ecosystemTouched,
        authoredImportTables: emitted.authoredImportTables,
        projectNamespaces: emitted.projectNamespaces,
        classScopes: [],
        environmentFollowsInPlace: false,
        entry: nativeClient.revision.entry,
        entryPath: "src/app.tsx",
        sourceModules: project.files.map((file) => ({
          path: file.path,
          moduleId: file.module.nf.id,
        })),
        authoredSiteBindings: [],
        authoredSiteAttributes: [],
        signalFacts: { origins: [], links: [], untagged: [] },
        receiverFacts: new Map(),
      },
      serverArtifact: {
        id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
        bytes: serverBytes,
      },
      ...(serverRecordId === undefined || serverData === undefined
        ? {}
        : {
            serverInterpreted: { recordId: serverRecordId, artifacts: serverData },
          }),
      facts: {
        source: { manifest: { manifestId: sourceManifestId } },
        assets: { manifest: { manifestId: projectAssetManifestId }, saved: [] },
        normalized: { revision: { normalizedProjectRevisionId: projectId } },
      } as never,
      style: finalStyle,
      selectedCssEntries,
      styleAuthority: authorities.styleAuthority,
      runtimeInputs: compilerInputs,
    });
    if (activate) activatedPublications.set(selectorFor(publication).acceptedRecordId, publication);
    return publication;
  };
  publishFixture = publishFinalFixture;
  const publishSchema = (
    source: string,
    seq: number,
    extraModules: readonly { readonly path: string; readonly source: string }[] = [],
  ) => publishFinalFixture(source, seq, extraModules);
  publishStageBFixture = (source, seq) =>
    publishSchema(source, seq, [
      { path: "src/schema.ts", source: NATIVE_SCHEMA },
      { path: "src/query-source.ts", source: NATIVE_QUERY_SOURCE },
      { path: "src/write-source.ts", source: NATIVE_WRITE_SOURCE },
    ]);
}

const heldTransactionModules = Object.freeze([
  { path: "src/held.server.ts", source: HELD_TRANSACTION_SERVER },
]);
const retainedCounterModules = Object.freeze([
  { path: "src/schema.ts", source: RETAINED_COUNTER_SCHEMA },
  { path: "src/counter.server.ts", source: RETAINED_COUNTER_SERVER },
]);
const nativeModules = (schema: string) => [
  { path: "src/schema.ts", source: schema },
  { path: "src/query-source.ts", source: NATIVE_QUERY_SOURCE },
  { path: "src/write-source.ts", source: NATIVE_WRITE_SOURCE },
];
const t10Modules = (schema: string) => [
  { path: "src/schema.ts", source: schema },
  { path: "src/query-source.ts", source: T10_QUERY_SOURCE },
  { path: "src/write-source.ts", source: T10_WRITE_SOURCE },
];

/** Each publication is built only by suites that name it, in one fixed order. */
const PUBLICATION_BUILDERS = {
  heldTransactionFirst: async () => {
    heldTransactionFirst = await publishFixture(APP, 121, heldTransactionModules);
  },
  heldTransactionSecond: async () => {
    heldTransactionSecond = await publishFixture(APP_2, 122, heldTransactionModules);
  },
  heldTransactionNoteRemoved: async () => {
    heldTransactionNoteRemoved = await publishFixture(APP, 123, [
      {
        path: "src/held.server.ts",
        source: HELD_TRANSACTION_SERVER.replace(', note: { type: "text" }', ""),
      },
    ]);
  },
  first: async () => {
    first = await publishFixture(APP, 1);
  },
  second: async () => {
    second = await publishFixture(APP_2, 2);
  },
  sameVersionSecondReceipt: async () => {
    sameVersionSecondReceipt = await publishFixture(APP, 3);
  },
  retainedCounterFirst: async () => {
    retainedCounterFirst = await publishFixture(APP, 111, retainedCounterModules);
  },
  retainedCounterSuccessor: async () => {
    await preparePublication("retainedCounterFirst");
    retainedCounterSuccessor = await publishFixture(
      APP_2,
      112,
      retainedCounterModules,
      true,
      retainedCounterFirst.receipt.versionId,
    );
  },
  retainedCounterNext: async () => {
    await preparePublication("retainedCounterFirst");
    retainedCounterNext = await publishFixture(
      APP_2.replace("Candidate two", "Candidate three"),
      113,
      retainedCounterModules,
      true,
      retainedCounterFirst.receipt.versionId,
    );
  },
  retainedClosureServerSuccessor: async () => {
    retainedClosureServerSuccessor = await publishFixture(RETAINED_CLOSURE_MANAGED_APP, 115, [
      { path: "src/operations.tsx", source: RETAINED_CLOSURE_MANAGED_OPERATIONS },
    ]);
  },
  envReader: async () => {
    // The schema gives the host an application database, which a server function call needs.
    envReader = await publishFixture(APP, 116, [
      { path: "src/schema.ts", source: RETAINED_COUNTER_SCHEMA },
      { path: "src/env.server.ts", source: ENV_READER_SERVER },
    ]);
  },
  invalidServerSuccessor: async () => {
    invalidServerSuccessor = await publishFixture(
      MANAGED_ACTION_APP.replace("Managed action", "Invalid managed action"),
      114,
      [{ path: "src/operations.ts", source: SERVER_ONLY_OPERATION }],
      true,
      undefined,
      (artifact) => Object.freeze({ ...artifact, routes: Object.freeze([]) }),
    );
  },
  interpretedFirst: async () => {
    interpretedFirst = await publishFixture(APP, 30, [
      { path: "src/count.server.ts", source: INTERPRETED_SERVER },
    ]);
  },
  interpretedSecond: async () => {
    interpretedSecond = await publishFixture(APP, 32, [
      { path: "src/count.server.ts", source: INTERPRETED_SERVER_2 },
    ]);
  },
  interpretedThird: async () => {
    interpretedThird = await publishFixture(APP, 36, [
      {
        path: "src/count.server.ts",
        source: INTERPRETED_SERVER.replace("return 1;", "return 3;"),
      },
    ]);
  },
  interpretedThrowing: async () => {
    interpretedThrowing = await publishFixture(APP, 37, [
      {
        path: "src/count.server.ts",
        source: INTERPRETED_SERVER.replace(
          "export function readCount(): number { return 1; }",
          'const boom: string = JSON.parse("not json");\nexport function readCount(): number { return boom.length; }',
        ),
      },
    ]);
  },
  interpretedCalled: async () => {
    interpretedCalled = await publishFixture(
      `import "./App.css";
import { action, useAction } from "@solidjs/router";
import { readCount } from "./count.server";
const count = action(readCount, "read-count");
export default function App() {
  const run = useAction(count);
  return <button onClick={() => run()}>Count</button>;
}
`,
      35,
      [{ path: "src/count.server.ts", source: INTERPRETED_SERVER }],
    );
  },
  interpretedStoredFirst: async () => {
    interpretedStoredFirst = await publishFixture(APP, 33, [
      { path: "src/schema.ts", source: RETAINED_COUNTER_SCHEMA },
      { path: "src/count.server.ts", source: INTERPRETED_SERVER },
    ]);
  },
  interpretedStoredSecond: async () => {
    interpretedStoredSecond = await publishFixture(APP, 34, [
      { path: "src/schema.ts", source: RETAINED_COUNTER_SCHEMA },
      { path: "src/count.server.ts", source: INTERPRETED_SERVER_2 },
    ]);
  },
  storedInterpreted: async () => {
    storedInterpreted = await publishFixture(
      APP_2,
      31,
      [{ path: "src/count.server.ts", source: INTERPRETED_SERVER }],
      true,
      undefined,
      (artifact) => {
        // The same units under a record the issuer never prepared: `siteRosterId` is not read by
        // server install, so the interpreted code is unchanged while its record id is new.
        const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
        const { bytes: recordBytes, parts } = encodeNfRecordWithPartsV1({
          ...issued.record,
          siteRosterId: `b3:${"e".repeat(32)}`,
        });
        const recordId = nfRecordIdOf(recordBytes);
        FIXTURE_SERVER_DATA.set(recordId, [
          { id: recordId, bytes: recordBytes },
          ...[...parts].map(([id, bytes]) => ({ id, bytes })),
          ...[...issued.units].map(([id, bytes]) => ({ id, bytes })),
        ]);
        return Object.freeze({ ...artifact, serverRecordId: recordId });
      },
    );
  },
  schemaFirst: async () => {
    schemaFirst = await publishFixture(SCHEMA_APP, 4);
  },
  schemaSecond: async () => {
    schemaSecond = await publishFixture(SCHEMA_APP_2, 5);
  },
  schemaCanaryClient: async () => {
    schemaCanaryClient = await publishFixture(SCHEMA_APP.replace("Schema app", CLIENT_CANARY), 131);
  },
  schemaFirstText: async () => {
    schemaFirstText = await publishFixture(
      SCHEMA_APP.replace("Schema app", "Schema app, edited"),
      133,
    );
  },
  canaryClient: async () => {
    canaryClient = await publishFixture(APP.replace("Hello local process", CLIENT_CANARY), 132);
  },
  nativeFirst: async () => {
    nativeFirst = await publishFixture(NATIVE_APP, 6, nativeModules(NATIVE_SCHEMA));
  },
  schemaDestructive: async () => {
    schemaDestructive = await publishFixture(SCHEMA_DESTRUCTIVE, 7);
  },
  nativeSecond: async () => {
    nativeSecond = await publishFixture(NATIVE_APP, 8, nativeModules(NATIVE_SCHEMA_2));
  },
  t10First: async () => {
    t10First = await publishFixture(t10App("base"), 20, t10Modules(T10_SCHEMA));
  },
  t10Additive: async () => {
    t10Additive = await publishFixture(t10App("additive"), 21, t10Modules(T10_SCHEMA_ADDITIVE));
  },
  t10Destructive: async () => {
    t10Destructive = await publishFixture(
      t10App("destructive"),
      22,
      t10Modules(T10_SCHEMA_DESTRUCTIVE),
    );
  },
  t10AdditiveRestored: async () => {
    t10AdditiveRestored = await publishFixture(
      t10App("additive"),
      26,
      t10Modules(T10_SCHEMA_ADDITIVE),
    );
  },
  t10OverlapFirst: async () => {
    t10OverlapFirst = await publishFixture(t10App("overlap-target"), 23, t10Modules(T10_SCHEMA));
  },
  t10OverlapSecond: async () => {
    t10OverlapSecond = await publishFixture(t10App("overlap-target"), 24, t10Modules(T10_SCHEMA));
  },
  t10OverlapAdditive: async () => {
    await preparePublication("t10OverlapFirst");
    t10OverlapAdditive = await publishFixture(
      t10App("overlap-target"),
      25,
      t10Modules(T10_SCHEMA_ADDITIVE),
      true,
      t10OverlapFirst.receipt.versionId,
    );
  },
} satisfies Record<string, () => Promise<void>>;

export type LocalProcessPublication = keyof typeof PUBLICATION_BUILDERS;
const publicationBuilds = new Map<LocalProcessPublication, Promise<void>>();

function preparePublication(name: LocalProcessPublication): Promise<void> {
  let pending = publicationBuilds.get(name);
  if (pending === undefined) {
    pending = PUBLICATION_BUILDERS[name]();
    publicationBuilds.set(name, pending);
  }
  return pending;
}

/**
 * Stops a tracked lifecycle for cleanup and returns the last failure, if any. A stop that does
 * not prove its children exited leaves them running, and a running PGlite worker keeps its socket
 * directory read-only. Under load a host can exit just after the stop's exit window, so a failed
 * stop is retried twice.
 */
async function stopForCleanup(lifecycle: TrackedLifecycle): Promise<unknown> {
  let failure: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await delay(1_000);
    try {
      const stopped = await lifecycle.stop();
      if (stopped.ok) return undefined;
      failure = new Error(`lifecycle stop failed: ${JSON.stringify(stopped)}`);
    } catch (error) {
      failure = error;
    }
  }
  return failure;
}

/**
 * Registers the shared suite hooks. Session authorities and the router ecosystem are built once
 * per file; only the named publications are published.
 */
export function useLocalProcessSuite(publications: readonly LocalProcessPublication[]): void {
  beforeAll(async () => {
    await setupSuite();
    const order = Object.keys(PUBLICATION_BUILDERS) as LocalProcessPublication[];
    for (const name of order) {
      if (publications.includes(name)) await preparePublication(name);
    }
  }, 180_000);
  afterEach(async () => {
    await Promise.allSettled(productionServices.splice(0).map((service) => service.close()));
    const stopFailures = (await Promise.all(lifecycles.splice(0).map(stopForCleanup))).filter(
      (failure) => failure !== undefined,
    );
    await Promise.allSettled(leases.splice(0).map((lease) => lease.close()));
    const removals = await Promise.allSettled(
      roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    );
    const removalFailures = removals.flatMap((removal) =>
      removal.status === "rejected" ? [removal.reason as unknown] : [],
    );
    if (removalFailures.length === 0) return;
    // A child a failed stop left running keeps its directories read-only: name the stop.
    throw new AggregateError(
      [...stopFailures, ...removalFailures],
      stopFailures.length === 0
        ? "a test project root could not be removed"
        : "a test project root could not be removed after its lifecycle stop failed",
    );
  }, 60_000); // Three stop attempts of up to about 4 s each, and the pauses between them.
  afterAll(async () => {
    await closeAuthorities?.();
    await Promise.all(
      suiteRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
    );
  });
}

export async function projectFixture(
  databaseKind: "pglite" | "postgres-managed" | "sqlite" = "pglite",
): Promise<{ project: ValidatedProjectRoot; lease: ProjectMutationLease }> {
  const root = await mkdtemp(join(tmpdir(), "karst-local-process-"));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: databaseKind } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    })}\n`,
  );
  // Lifecycle cases never read the installed catalog; the production-service paths install it
  // on demand (installProjectCatalog), which saves a ~30 MB package copy per project root.
  // Every server image links `karst` for its `karst/catalog/logic` bridge, and the test runtime
  // is not inside an installed `karst` package, so the host resolves it from the project's copy.
  const karstPackage = join(root, "node_modules", "karst");
  await mkdir(join(karstPackage, "dist", "catalog"), { recursive: true });
  await Promise.all([
    writeFile(
      join(karstPackage, "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: { "./catalog/logic": "./dist/catalog/logic.js" },
      }),
    ),
    copyFile(
      join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "dist", "catalog", "logic.js"),
      join(karstPackage, "dist", "catalog", "logic.js"),
    ),
  ]);
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const lease = await acquireProjectMutationLease(project);
  leases.push(lease);
  return { project, lease };
}

export async function ports(count: number): Promise<readonly number[]> {
  return Promise.all(Array.from({ length: count }, () => reserveLoopbackPort()));
}

export function lifecycle(
  project: ValidatedProjectRoot,
  lease: ProjectMutationLease,
  state: ProjectLifecycleStore,
  portForGeneration: (generation: number) => number,
  extra: Partial<Parameters<typeof createProjectLocalProcessLifecycle>[0]> = {},
): ProjectLocalProcessLifecycle {
  const created = createProjectLocalProcessLifecycle({
    project,
    lease,
    publicationAt: storedPublicationAt,
    lifecycleStore: state,
    portForGeneration,
    serverHostChildEntryPath,
    installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
    readinessTimeoutMs: 60_000,
    ...extra,
  });
  lifecycles.push(created);
  return created;
}

export function pgliteLifecycle(
  project: ValidatedProjectRoot,
  lease: ProjectMutationLease,
  state: ProjectLifecycleStore,
  portForGeneration: (generation: number) => number,
  extra: Partial<Parameters<typeof createProjectPgliteLifecycle>[0]> = {},
): ProjectPgliteLifecycle {
  const created = createProjectPgliteLifecycle({
    project,
    lease,
    publicationAt: storedPublicationAt,
    lifecycleStore: state,
    portForGeneration,
    serverHostChildEntryPath,
    installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
    workerEntryPath: join(TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot, "dist/pglite-worker.js"),
    readinessTimeoutMs: 60_000,
    ...extra,
  });
  lifecycles.push(created);
  return created;
}

export const SQLITE_TEST_INSTANCE = "local-app:local-process-sqlite";
export const TEST_INSTALLED_EPOCH = TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity;

export function sqliteLifecycle(
  project: ValidatedProjectRoot,
  lease: ProjectMutationLease,
  state: ProjectLifecycleStore,
  portForGeneration: (generation: number) => number,
  extra: Partial<Parameters<typeof createProjectSqliteLifecycle>[0]> = {},
): ProjectSqliteLifecycle {
  const created = createProjectSqliteLifecycle({
    projectInstanceId: SQLITE_TEST_INSTANCE,
    project,
    lease,
    publicationAt: storedPublicationAt,
    lifecycleStore: state,
    portForGeneration,
    serverHostChildEntryPath,
    installationEpochIdentity: TEST_INSTALLED_EPOCH,
    readinessTimeoutMs: 60_000,
    ...extra,
  });
  lifecycles.push(created);
  return created;
}

export function customProcess(
  program: string,
  input: LocalProcessLaunchInput,
): LaunchedLocalProcess {
  // The lifecycle writes the payload before it launches; the child echoes this digest on readiness.
  const activationDigest = productionHostActivationDigest(
    (
      JSON.parse(readFileSync(input.payloadPath, "utf8")) as {
        productionHostBootEnvelope: {
          payload: {
            projectShapeActivationInput: Parameters<typeof productionHostActivationDigest>[0];
          };
        };
      }
    ).productionHostBootEnvelope.payload.projectShapeActivationInput,
  );
  const source = String.raw`
    import { dirname } from "node:path"; import { link, open, readFile as readPayloadFile, unlink } from "node:fs/promises";
    import { constants, createReadStream, readFileSync, realpathSync, statSync, writeSync } from "node:fs";
    import { createPublicKey, randomUUID, verify } from "node:crypto";
    const [payloadPath, pidPath, token, manifestDigest, versionId, generationText] = process.argv.slice(1);
    const writeRecord = async (path, value) => {
      const temporary = path + "." + process.pid + "." + randomUUID() + ".tmp";
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(JSON.stringify(value) + "\n"); await file.sync(); }
      finally { await file.close(); }
      try { await link(temporary, path); }
      finally { await unlink(temporary); }
      const directory = await open(dirname(path), "r");
      try { await directory.sync(); } finally { await directory.close(); }
    };
    const processStat = readFileSync("/proc/self/stat", "utf8");
    const startTime = processStat.slice(processStat.lastIndexOf(")") + 2).trim().split(/\s+/)[19];
    const executable = statSync("/proc/self/exe");
    await writeRecord(dirname(pidPath) + "/launch-owner.json", { revision: 1, token, manifestDigest, versionId,
      generation: Number(generationText), processId: process.pid, startTime,
      executable: { path: realpathSync("/proc/self/exe"), identity: { dev: executable.dev, ino: executable.ino,
        mode: executable.mode & constants.S_IFMT } } });
    const lifeline = createReadStream("", { fd: 6, autoClose: false });
    lifeline.resume();
    lifeline.once("end", () => process.kill(process.pid, "SIGTERM"));
    if (readFileSync(5, "utf8") !== token + "\n") throw new Error("launch gate failed");
    await writeRecord(pidPath, { revision: 1, token, processId: process.pid });
    const bootPayload = JSON.parse(await readPayloadFile(payloadPath, "utf8"));
    const verificationKey = readFileSync(4, "utf8").trimEnd();
    const canonical = (value) => value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number"
      ? JSON.stringify(value) : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
      : "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
    const signed = bootPayload.productionHostBootEnvelope;
    if (!verify(null, Buffer.from(canonical(signed.payload)), createPublicKey({
      key: Buffer.from(verificationKey.slice("ed25519:".length), "base64url"), format: "raw-public", asymmetricKeyType: "ed25519",
    }), Buffer.from(signed.seal.slice("ed25519:".length), "base64url"))) throw new Error("boot authentication failed");
    const activationDigest = ${JSON.stringify(activationDigest)};
    const sendReadiness = async (overrides = {}) => {
      const readiness = { revision: 1, token, processId: process.pid, generation: Number(generationText),
        manifestDigest, versionId, activationDigest, ...overrides };
      await writeRecord(dirname(pidPath) + "/readiness.json", readiness);
      writeSync(3, JSON.stringify(readiness) + "\n");
    };
    ${program}
  `;
  // The evaluated code reads the Node descriptors of PROJECT_SERVICE_HOST_CHILD_CHANNELS:
  // readiness 3, credential 4, gate 5, lifeline 6.
  const child = nodeProcessLauncher.launch({
    program: { kind: "executable", path: process.execPath },
    args: [
      "--input-type=module",
      "--eval",
      source,
      input.payloadPath,
      input.pidPath,
      input.token,
      input.manifestDigest,
      input.versionId,
      String(input.generation),
    ],
    layout: PROJECT_SERVICE_HOST_CHILD_CHANNELS,
    // A PGlite launch keeps the database admission channel the lifecycle writes to.
    omit: input.pglite === true ? [] : ["database-credential"],
    stderr: "pipe",
    cwd: input.projectRoot,
  });
  const { readiness, credential, gate, lifeline, databaseCredential } =
    projectServiceHostChildParentChannels(child, input.pglite === true);
  return {
    child,
    readiness,
    credential,
    gate,
    lifeline,
    ...(databaseCredential === undefined ? {} : { databaseCredential }),
  };
}

export function realHostProcess(input: LocalProcessLaunchInput): LaunchedLocalProcess {
  // No managed-database channel and the ambient environment, whatever the input selects.
  const { database: _database, ...unmanaged } = input;
  const launched = launchProjectServiceHostChild(nodeProcessLauncher, unmanaged);
  // Tests destroy this reply stream to sever the channel without closing the child's descriptor.
  const activationReply = new PassThrough();
  launched.activationReply!.pipe(activationReply);
  return Object.freeze({ ...launched, activationReply });
}

export function isolatedRealHostProcess(input: LocalProcessLaunchInput): LaunchedLocalProcess {
  const launched = realHostProcess(input);
  return Object.freeze({
    child: launched.child,
    readiness: launched.readiness,
    credential: launched.credential,
    gate: launched.gate,
    lifeline: launched.lifeline,
    progress: launched.progress!,
    progressAcknowledgement: launched.progressAcknowledgement!,
    ...(launched.databaseCredential === undefined
      ? {}
      : { databaseCredential: launched.databaseCredential }),
  });
}

export async function listen(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
}

export async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

export async function endpointOf(
  result: Awaited<ReturnType<ProjectLocalProcessLifecycle["reconcileAccepted"]>>,
): Promise<string> {
  if (!result.ok) throw new Error(result.detail);
  const evidence = result.active.readiness.evidence as { endpoint: string };
  return evidence.endpoint;
}

export async function waitForFile(path: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await readFile(path);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error(`timed out waiting for ${path}`);
}

export type RefreshFrame =
  | { readonly type: "ready" | "refresh" | "disconnect" | "close"; readonly generation: number }
  | { readonly type: "failure"; readonly generation: number; readonly failure: unknown };

export async function waitUntil(check: () => boolean, timeoutMs = 8_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function waitUntilAsync(
  check: () => Promise<boolean>,
  timeoutMs = 8_000,
): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for async condition");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export async function openRefreshStream(
  origin: string,
  binding: string,
  token?: string,
): Promise<{
  readonly frames: RefreshFrame[];
  readonly close: () => Promise<void>;
}> {
  const controller = new AbortController();
  const frames: RefreshFrame[] = [];
  let failure: unknown;
  const reading = (async () => {
    const response = await fetch(`${origin}/_server/query-refresh`, {
      method: "POST",
      headers: {
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        "content-type": "application/json",
      },
      body: JSON.stringify({ bindings: [binding] }),
      signal: controller.signal,
    });
    if (response.status !== 200 || response.body === null) {
      throw new Error(`refresh attach failed (${response.status}): ${await response.text()}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        if (line.length > 0)
          frames.push((JSON.parse(line) as { readonly event: RefreshFrame }).event);
      }
    }
  })().catch((error: unknown) => {
    if (!controller.signal.aborted) failure = error;
  });
  await waitUntil(() => failure !== undefined || frames.some((frame) => frame.type === "ready"));
  if (failure !== undefined) throw failure;
  return Object.freeze({
    frames,
    async close() {
      controller.abort();
      await reading;
    },
  });
}

export function nativeArtifactOf(publication: BoundProjectPublication): VersionArtifact {
  const retained = publication.material.files.find(
    (file) =>
      file.servedPath === ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH && file.role === "server-artifact",
  );
  if (retained === undefined) throw new Error("accepted server artifact is missing");
  return decodeAcceptedServerArtifact(
    Uint8Array.from(Buffer.from(retained.content, retained.encoding)),
    projectServerPieceSource(publication.material.files),
  );
}

/**
 * Serves `publication`'s content-addressed client files (`/m/`) to `page` at `origin`, as the local
 * gateway does: the host child serves none.
 */
export async function routePublicationClientFiles(
  page: Pick<FixturePage, "route">,
  origin: string,
  publication: BoundProjectPublication,
): Promise<void> {
  await page.route(`${origin}/m/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = publication.material.files.find(
      (candidate) =>
        candidate.servedPath === path &&
        (candidate.role === "client-module" ||
          candidate.role === "client-data" ||
          candidate.role === "browser-asset"),
    );
    return file === undefined
      ? route.fulfill({ status: 404, body: "" })
      : route.fulfill({
          status: 200,
          contentType: path.endsWith(".json") ? "application/json" : "text/javascript",
          body: Buffer.from(file.content, file.encoding),
        });
  });
}

export async function buildNativeBrowserBootstrap(
  publication: BoundProjectPublication,
  authToken?: string,
): Promise<Uint8Array> {
  const revisionFile = publication.material.files.find(
    (file) => file.storageKey === "assets/client-revision.json" && file.role === "client-manifest",
  );
  if (revisionFile === undefined) throw new Error("publication has no client revision");
  const revision = JSON.parse(revisionFile.content) as {
    readonly versionId: string;
    readonly projectId: string;
    readonly entry: string;
    readonly library: readonly { readonly url: string; readonly hash: string }[];
    readonly cold: { readonly url: string; readonly hash: string };
    readonly ecosystemTouched: readonly string[];
    readonly authoredImportTables?: readonly unknown[];
    readonly projectNamespaces?: readonly unknown[];
    readonly serverIdentities?: { readonly url: string; readonly hash: string };
  };
  // The manifest names the server identity table's data file, which the local gateway serves (the
  // host child does not); boot installs the table it holds.
  const identitiesRef = revision.serverIdentities;
  const identitiesFile =
    identitiesRef === undefined
      ? undefined
      : publication.material.files.find(
          (file) => file.servedPath === identitiesRef.url && file.digest === identitiesRef.hash,
        );
  if (identitiesRef !== undefined && identitiesFile === undefined)
    throw new Error("native client revision names server identities its publication lacks");
  const serverIdentities =
    identitiesFile === undefined ? undefined : (JSON.parse(identitiesFile.content) as unknown);
  const manifest = Object.freeze({
    imageId: revision.versionId,
    projectId: revision.projectId,
    entry: revision.entry,
    library: revision.library,
    cold: revision.cold,
    ecosystemTouched: revision.ecosystemTouched,
    ...(revision.authoredImportTables === undefined
      ? {}
      : { authoredImportTables: revision.authoredImportTables }),
    ...(revision.projectNamespaces === undefined
      ? {}
      : { projectNamespaces: revision.projectNamespaces }),
    // Boot installs the whole root's single-flight roster from the release's server identities.
    ...(serverIdentities === undefined ? {} : { serverIdentities }),
  });
  const libraryUrl = manifest.library[0]?.url;
  if (libraryUrl === undefined) throw new Error("native client revision has no library");
  const invocationTransport = join(
    import.meta.dirname,
    "..",
    "..",
    "client-runtime",
    "src",
    "invocation-transport.ts",
  );
  const source = `
import { createHttpInvocationTransport } from ${JSON.stringify(invocationTransport)};
import { createHttpQueryRefreshTransport } from ${JSON.stringify(
    join(import.meta.dirname, "..", "..", "client-runtime", "src", "query-transport.ts"),
  )};
import { bootClientRevision } from ${JSON.stringify(libraryUrl)};
const events = [];
const connections = [];
const evidence = globalThis.__karstNativeBrowser = { booted: false, diagnostics: [], events, connections };
const invocation = createHttpInvocationTransport({
  fetch: async (url, init) => {
    const response = await fetch(new URL(url, location.origin), {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), ...${JSON.stringify(
        authToken === undefined ? {} : { authorization: `Bearer ${authToken}` },
      )} },
    });
    if (new URL(url, location.origin).pathname.startsWith("/_server/data/")) {
      events.push({ type: "data", status: response.status, body: await response.clone().text() });
    }
    return response;
  },
});
const refreshTransport = createHttpQueryRefreshTransport({
  fetch: async (body, signal) => {
    const request = JSON.parse(body);
    const response = await fetch("/_server/query-refresh", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body,
      signal,
    });
    events.push({ type: "response", binding: request.binding, status: response.status });
    return response;
  },
});
const query = { open(request, sink) {
  const evidenceConnection = { binding: request.binding, disposed: false, events: [] };
  connections.push(evidenceConnection);
  events.push({ type: "open", binding: request.binding });
  const connection = refreshTransport.open(request, { publish(frame) {
    evidenceConnection.events.push(frame);
    events.push({ ...frame, binding: request.binding });
    sink.publish(frame);
  } });
  return { dispose() {
    evidenceConnection.disposed = true;
    events.push({ type: "dispose", binding: request.binding });
    connection.dispose();
  } };
} };
evidence.handle = await bootClientRevision(${JSON.stringify(manifest)}, {
  mount: document.querySelector("#root"),
  moduleBroker: {
    importServed: (reference) => import(reference.url),
    importAuthored: () => Promise.reject(new Error("unexpected authored import")),
  },
  invocation,
  query,
  report: (diagnostic) => evidence.diagnostics.push(diagnostic),
});
evidence.booted = true;
`;
  const result = await bundle({
    stdin: {
      contents: source,
      resolveDir: join(import.meta.dirname, "..", "..", "client-compiler"),
      sourcefile: "t8-2-native-browser-bootstrap.js",
      loader: "js",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    conditions: ["browser", "import"],
    nodePaths: [
      join(import.meta.dirname, "..", "..", "..", "node_modules", ".pnpm", "node_modules"),
    ],
    external: ["/m/*"],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    plugins: [solidBuildTokensPlugin(false)],
    logLevel: "silent",
    write: false,
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error("native browser bootstrap emitted no module");
  return output.contents;
}

export async function cleanupT10WithoutMasking(
  primaryFailure: unknown,
  tasks: readonly (() => Promise<unknown>)[],
): Promise<void> {
  let cleanupFailure: unknown;
  for (const task of tasks) {
    try {
      await task();
    } catch (error) {
      cleanupFailure ??= error;
    }
  }
  if (primaryFailure === undefined && cleanupFailure !== undefined) throw cleanupFailure;
}

export async function queryNative(
  origin: string,
  serverReferenceId: string,
  args: readonly unknown[] = [],
  token?: string,
): Promise<{ readonly binding: string; readonly body: unknown }> {
  const response = await fetch(
    `${origin}/_server/data/${encodeURIComponent(serverReferenceId)}?args=${encodeURIComponent(JSON.stringify(args))}`,
    token === undefined ? undefined : { headers: { authorization: `Bearer ${token}` } },
  );
  const payload = JSON.parse(await response.text()) as unknown;
  expect(response.status, JSON.stringify(payload)).toBe(200);
  expect(payload).toHaveProperty("karstQuery");
  const body = (payload as { readonly value: unknown }).value;
  const binding = response.headers.get("x-karst-query-binding");
  if (binding === null) throw new Error("query response has no refresh binding");
  return Object.freeze({ binding, body });
}

/** The value of one checked query response body; the server pairs it with `karstQuery`. */
export function queryEnvelopeValue(body: string): unknown {
  const payload = JSON.parse(body) as unknown;
  expect(payload).toHaveProperty("karstQuery");
  return (payload as { readonly value: unknown }).value;
}

/** A recorded `/_server/data/` event with a successful body decoded to its query value. */
export function queryDataEvent(
  event: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (event["status"] !== 200) return event;
  return { type: event["type"], status: 200, value: queryEnvelopeValue(event["body"] as string) };
}

export async function writeNativeTask(
  origin: string,
  manifest: LocalProcessResourceManifestV2,
  path: string,
  row: Readonly<{ readonly id: string; readonly title: string }>,
): Promise<void> {
  const response = await fetch(`${origin}/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${manifest.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(row),
  });
  expect(response.status, await response.text()).toBe(200);
}

export function generationPorts(count: number): Promise<(generation: number) => number> {
  return ports(count).then((allocated) => {
    const assigned = new Map<number, number>();
    let next = 0;
    return (generation: number): number => {
      const existing = assigned.get(generation);
      if (existing !== undefined) return existing;
      const port = allocated[next++];
      if (port === undefined) throw new Error("test port allocation exhausted");
      assigned.set(generation, port);
      return port;
    };
  });
}

function activationPayload(
  projectRoot: string,
  manifest: LocalProcessResourceManifestV2,
): Promise<{
  readonly tenantId: string;
  readonly moduleId: string;
  readonly acceptedSelector: ProjectPublicationActivationSelector;
  readonly shapes: readonly {
    readonly entity: string;
    readonly ordinal: number;
    readonly contentId: string;
  }[];
}> {
  return readFile(join(projectRoot, manifest.payloadPath), "utf8").then((text) => {
    const payload = JSON.parse(text) as {
      readonly productionHostBootEnvelope: {
        readonly payload: {
          readonly projectShapeActivationInput: {
            readonly tenantId: string;
            readonly moduleId: string;
            readonly acceptedSelector: ProjectPublicationActivationSelector;
            readonly shapes: readonly {
              readonly entity: string;
              readonly ordinal: number;
              readonly contentId: string;
            }[];
          };
        };
      };
    };
    return payload.productionHostBootEnvelope.payload.projectShapeActivationInput;
  });
}

export async function postNative(
  origin: string,
  manifest: LocalProcessResourceManifestV2,
  path: string,
  body: unknown,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const response = await fetch(`${origin}/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${manifest.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return Object.freeze({
    status: response.status,
    body: JSON.parse(await response.text()) as unknown,
  });
}

export function t10Routes(publication: BoundProjectPublication): Readonly<{
  listTasks: string;
  totals: string;
  joined: string;
  insertCompany: string;
  insertTask: string;
  updateTask: string;
  deleteTask: string;
  deleteCompany: string;
  rawBump: string;
}> {
  const artifact = nativeArtifactOf(publication);
  if (artifact.nativeSolidDataOperations === undefined) {
    throw new Error("T10 native operations artifact is missing");
  }
  const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
  const query = native.queries.find((row) => row.exportName === "tasks");
  const reference = native.serverReferences.find(
    (row) => row.transport === "query" && row.serverReferenceId === query?.sourceServerReferenceId,
  );
  if (query === undefined || reference === undefined) {
    throw new Error("T10 query tasks is missing");
  }
  const writePath = (exportName: string): string => {
    const route = artifact.routes.find(
      (row) => row.handler.kind === "module" && row.handler.export === exportName,
    );
    if (route === undefined) throw new Error(`T10 write ${exportName} is missing`);
    return route.path;
  };
  return Object.freeze({
    listTasks: reference.serverReferenceId,
    totals: writePath("taskTotals"),
    joined: writePath("tasksWithCompany"),
    insertCompany: writePath("insertCompany"),
    insertTask: writePath("insertTask"),
    updateTask: writePath("updateTask"),
    deleteTask: writePath("deleteTask"),
    deleteCompany: writePath("deleteCompany"),
    rawBump: writePath("rawBump"),
  });
}

export interface T10Catalog {
  readonly namespaces: readonly string[];
  readonly publicTables: readonly string[];
  readonly taskColumns: readonly string[];
  readonly activations: readonly Readonly<{
    moduleId: string;
    acceptedRevisionId: string;
    acceptedRecordId: string;
  }>[];
  readonly facts: readonly Readonly<{ kind: string; scope: string | null }>[];
  readonly retained: readonly Readonly<{ entity: string; field: string }>[];
  readonly shapes: readonly Readonly<{
    entity: string;
    ordinal: number;
    contentId: string;
  }>[];
  readonly companies: readonly Readonly<{ id: string; name: string }>[];
  readonly tasks: readonly Readonly<{
    id: string;
    title: string;
    status: string;
    amount: number;
    company: string;
  }>[];
}

const T10_CATALOG_SQL = Object.freeze({
  namespaces: `select nspname as name from pg_catalog.pg_namespace
    where nspname in ('public', 'karst', 'app', 'platform') order by nspname`,
  publicTables: `select relname as name from pg_catalog.pg_class
    join pg_catalog.pg_namespace on pg_namespace.oid = relnamespace
    where nspname = 'public' and relkind = 'r' order by relname`,
  taskColumns: `select column_name as name from information_schema.columns
    where table_schema = 'public' and table_name = 'task' order by column_name`,
  activations: `select "moduleId", "acceptedRevisionId", "acceptedRecordId"
    from karst.version_activations order by "activatedSeq"`,
  facts: `select kind, scope from karst.change_facts order by position, ordinal`,
  retained: `select entity, field from karst.retained_storage order by entity, field`,
  shapes: `select entity, ordinal, "contentId"
    from karst.shape_registry order by entity, ordinal, "contentId"`,
  companies: `select id, name from public.company order by id`,
  tasks: `select id, title, status, amount, "companyId" as company from public.task order by id`,
});

function t10CatalogFrom(rows: {
  readonly namespaces: readonly Readonly<Record<string, unknown>>[];
  readonly publicTables: readonly Readonly<Record<string, unknown>>[];
  readonly taskColumns: readonly Readonly<Record<string, unknown>>[];
  readonly activations: readonly Readonly<Record<string, unknown>>[];
  readonly facts: readonly Readonly<Record<string, unknown>>[];
  readonly retained: readonly Readonly<Record<string, unknown>>[];
  readonly shapes: readonly Readonly<Record<string, unknown>>[];
  readonly companies: readonly Readonly<Record<string, unknown>>[];
  readonly tasks: readonly Readonly<Record<string, unknown>>[];
}): T10Catalog {
  return Object.freeze({
    namespaces: rows.namespaces.map((row) => String(row["name"])),
    publicTables: rows.publicTables.map((row) => String(row["name"])),
    taskColumns: rows.taskColumns.map((row) => String(row["name"])),
    activations: rows.activations.map((row) =>
      Object.freeze({
        moduleId: String(row["moduleId"]),
        acceptedRevisionId: String(row["acceptedRevisionId"]),
        acceptedRecordId: String(row["acceptedRecordId"]),
      }),
    ),
    facts: rows.facts.map((row) =>
      Object.freeze({
        kind: String(row["kind"]),
        scope:
          row["scope"] === null || row["scope"] === undefined ? null : (row["scope"] as string),
      }),
    ),
    retained: rows.retained.map((row) =>
      Object.freeze({
        entity: String(row["entity"]),
        field: String(row["field"]),
      }),
    ),
    shapes: rows.shapes.map((row) =>
      Object.freeze({
        entity: String(row["entity"]),
        ordinal: Number(row["ordinal"]),
        contentId: String(row["contentId"]),
      }),
    ),
    companies: rows.companies.map((row) =>
      Object.freeze({
        id: String(row["id"]),
        name: String(row["name"]),
      }),
    ),
    tasks: rows.tasks.map((row) =>
      Object.freeze({
        id: String(row["id"]),
        title: String(row["title"]),
        status: String(row["status"]),
        amount: Number(row["amount"]),
        company: String(row["company"]),
      }),
    ),
  });
}

export async function readDatabasePortCatalog(port: DatabasePort): Promise<T10Catalog> {
  return port.transaction(async (session) => {
    const query = async (sql: string): Promise<readonly Record<string, unknown>[]> => {
      const result = await session.execute({ sql, params: [], result: "rows" });
      return result.rows as readonly Record<string, unknown>[];
    };
    const namespaces = await query(T10_CATALOG_SQL.namespaces);
    const publicTables = await query(T10_CATALOG_SQL.publicTables);
    const taskColumns = await query(T10_CATALOG_SQL.taskColumns);
    const activations = await query(T10_CATALOG_SQL.activations);
    const facts = await query(T10_CATALOG_SQL.facts);
    const retained = await query(T10_CATALOG_SQL.retained);
    const shapes = await query(T10_CATALOG_SQL.shapes);
    const companies = await query(T10_CATALOG_SQL.companies);
    const tasks = await query(T10_CATALOG_SQL.tasks);
    return t10CatalogFrom({
      namespaces,
      publicTables,
      taskColumns,
      activations,
      facts,
      retained,
      shapes,
      companies,
      tasks,
    });
  });
}

export async function readManagedPostgresCatalog(
  connection: LocalProcessManagedPostgresBindingV1,
): Promise<T10Catalog> {
  const { Client } = serverHostRequire("pg") as {
    Client: new (config: {
      host: string;
      port: number;
      user: string;
      password: string;
      database: string;
    }) => {
      connect(): Promise<void>;
      end(): Promise<void>;
      query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
    };
  };
  const client = new Client({
    host: connection.host,
    port: connection.port,
    user: connection.user,
    password: connection.password,
    database: connection.database,
  });
  await client.connect();
  try {
    const namespaces = await client.query(T10_CATALOG_SQL.namespaces);
    const publicTables = await client.query(T10_CATALOG_SQL.publicTables);
    const taskColumns = await client.query(T10_CATALOG_SQL.taskColumns);
    const activations = await client.query(T10_CATALOG_SQL.activations);
    const facts = await client.query(T10_CATALOG_SQL.facts);
    const retained = await client.query(T10_CATALOG_SQL.retained);
    const shapes = await client.query(T10_CATALOG_SQL.shapes);
    const companies = await client.query(T10_CATALOG_SQL.companies);
    const tasks = await client.query(T10_CATALOG_SQL.tasks);
    return t10CatalogFrom({
      namespaces: namespaces.rows,
      publicTables: publicTables.rows,
      taskColumns: taskColumns.rows,
      activations: activations.rows,
      facts: facts.rows,
      retained: retained.rows,
      shapes: shapes.rows,
      companies: companies.rows,
      tasks: tasks.rows,
    });
  } finally {
    await client.end();
  }
}

export async function expectCommittedWrite(
  origin: string,
  manifest: LocalProcessResourceManifestV2,
  path: string,
  body: unknown,
): Promise<void> {
  const result = await postNative(origin, manifest, path, body);
  expect(result, JSON.stringify(result)).toMatchObject({ status: 200, body: { ok: true } });
}

export async function runT10PhysicalJourney(vehicle: "pglite" | "postgres-managed"): Promise<
  Readonly<{
    emptyActivations: T10Catalog["activations"];
    final: T10Catalog;
    diagnostics: readonly unknown[];
    queries: readonly unknown[];
  }>
> {
  expect(
    new Set([
      t10First.receipt.versionId,
      t10Additive.receipt.versionId,
      t10Destructive.receipt.versionId,
    ]).size,
  ).toBe(3);

  const { project, lease } = await projectFixture(vehicle);
  const portForGeneration = await generationPorts(8);
  const managedInfrastructure =
    vehicle === "postgres-managed"
      ? new ManagedPostgresInfrastructure({
          project,
          environment: "production",
          mintProjectInstanceId: () => `local-app:t10-${vehicle}-${String(process.pid)}`,
        })
      : undefined;
  const pgliteInfrastructure =
    vehicle === "pglite"
      ? new PgliteInfrastructure({
          project,
          lease,
          workerEntryPath: join(
            TEST_INSTALLED_RUNTIME_AUTHORITY.packageRoot,
            "dist/pglite-worker.js",
          ),
          readinessTimeoutMs: 60_000,
          mintProjectInstanceId: () => `local-app:t10-${vehicle}-${String(process.pid)}`,
        })
      : undefined;
  const lifecycleStore = new MemoryProjectLifecycleStore();
  const applicationLifecycle = lifecycle(project, lease, lifecycleStore, portForGeneration, {
    // Launch ownership and readiness bound hangs, not latency: under full-lane contention a
    // restart exceeded 15s ("local process launch ownership timed out").
    readinessTimeoutMs: 60_000,
    ...(managedInfrastructure === undefined
      ? {
          borrowedPglite: () => pgliteInfrastructure!.binding(),
          validateBorrowedPgliteManifest: (
            binding: Parameters<PgliteInfrastructure["validateRetainedBinding"]>[0],
          ) => pgliteInfrastructure!.validateRetainedBinding(binding),
          resolveShapeActivationRefs: (entities, refs) =>
            pgliteInfrastructure!.withDatabasePort((database) =>
              resolveProjectServiceShapeActivationRefs(database, entities, refs),
            ),
        }
      : {
          managedDatabase: () => managedInfrastructure.connection(),
          resolveShapeActivationRefs: async (entities, refs) => {
            const connection = await managedInfrastructure.connection();
            return withProjectServiceManagedDatabasePort(connection, (database) =>
              resolveProjectServiceShapeActivationRefs(database, entities, refs),
            );
          },
        }),
  });
  const service =
    vehicle === "pglite"
      ? createProjectPgliteLifecycle({
          project,
          lease,
          publicationAt: storedPublicationAt,
          lifecycleStore,
          portForGeneration,
          serverHostChildEntryPath,
          infrastructure: pgliteInfrastructure!,
          processLifecycle: applicationLifecycle,
        })
      : createProjectManagedPostgresLifecycle({
          project,
          environment: "production",
          lease,
          publicationAt: storedPublicationAt,
          lifecycleStore,
          portForGeneration,
          serverHostChildEntryPath,
          infrastructure: managedInfrastructure!,
          processLifecycle: applicationLifecycle,
        });
  let primaryFailure: unknown;

  const readCatalog = async (): Promise<T10Catalog> => {
    if (managedInfrastructure === undefined) {
      return pgliteInfrastructure!.withDatabasePort(readDatabasePortCatalog);
    }
    return readManagedPostgresCatalog(await managedInfrastructure.connection());
  };

  const launch = async (publication: BoundProjectPublication) => {
    const launched = await service.reconcileAccepted(publication, selectorFor(publication));
    expect(launched.ok, JSON.stringify(launched)).toBe(true);
    if (!launched.ok) throw new Error(launched.detail);
    const evidence = launched.active.readiness.evidence as {
      readonly basis?: "activation-reply";
      readonly responder: { readonly processId: number };
    };
    return Object.freeze({
      origin: await endpointOf(launched),
      manifest: launched.active.manifest as LocalProcessResourceManifestV2,
      basis: evidence.basis,
      processId: evidence.responder.processId,
    });
  };
  // Live successors use the activation channel, so only fresh launches
  // have a boot payload. Read their exact committed selector and shapes from the
  // database instead of assuming a per-generation publication.json exists.
  const committedShapes = async (publication: BoundProjectPublication) => {
    const catalog = await readCatalog();
    const selector = selectorFor(publication);
    expect(
      catalog.activations.filter((row) => row.moduleId === publication.receipt.versionId),
    ).toEqual([
      {
        moduleId: publication.receipt.versionId,
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      },
    ]);
    return canonicalShapesForPublishedProject(publication).map((expected) => {
      const rows = catalog.shapes.filter(
        (row) => row.entity === expected.entity && row.contentId === expected.contentId,
      );
      expect(rows).toHaveLength(1);
      const { entity, ordinal, contentId } = rows[0]!;
      return { entity, ordinal, contentId };
    });
  };

  try {
    const active = await launch(t10First);
    const firstActivation = await activationPayload(project.root, active.manifest);
    expect(firstActivation).toMatchObject({
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      moduleId: t10First.receipt.versionId,
      acceptedSelector: selectorFor(t10First),
    });
    expect(firstActivation.shapes.map((shape) => shape.entity).sort()).toEqual(["company", "task"]);
    await expect(
      fetch(`${active.origin}/health`, {
        headers: { authorization: `Bearer ${active.manifest.token}` },
      }).then((response) => response.json()),
    ).resolves.toMatchObject({
      ok: true,
      tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      serving: t10First.receipt.versionId,
    });

    const empty = await readCatalog();
    expect(empty.namespaces).toEqual(["public", "karst"].sort());
    expect(empty.publicTables).toEqual(expect.arrayContaining(["company", "task"]));
    expect(empty.publicTables).not.toEqual(expect.arrayContaining(["app", "platform"]));
    expect(empty.activations).toEqual([
      {
        moduleId: t10First.receipt.versionId,
        acceptedRevisionId: selectorFor(t10First).acceptedRevisionId,
        acceptedRecordId: selectorFor(t10First).acceptedRecordId,
      },
    ]);
    expect(empty.facts).toEqual([]);
    expect(empty.retained).toEqual([]);
    expect(empty.companies).toEqual([]);
    expect(empty.tasks).toEqual([]);
    const routes = t10Routes(t10First);
    const emptyQuery = await queryNative(
      active.origin,
      routes.listTasks,
      ["t10"],
      active.manifest.token,
    );
    expect(emptyQuery.body).toEqual([]);
    expect(typeof emptyQuery.binding).toBe("string");

    await expectCommittedWrite(active.origin, active.manifest, routes.insertCompany, {
      id: T10_COMPANY_ID,
      name: "ops",
    });
    await expectCommittedWrite(active.origin, active.manifest, routes.insertTask, {
      id: T10_TASK_ID,
      title: "alpha",
      status: "open",
      amount: 10,
      company: T10_COMPANY_ID,
    });
    await expectCommittedWrite(active.origin, active.manifest, routes.updateTask, {
      id: T10_TASK_ID,
      title: "alpha-updated",
    });
    await expectCommittedWrite(active.origin, active.manifest, routes.insertTask, {
      id: T10_TASK_ID_2,
      title: "beta",
      status: "open",
      amount: 5,
      company: T10_COMPANY_ID,
    });
    await expectCommittedWrite(active.origin, active.manifest, routes.deleteTask, {
      id: T10_TASK_ID_2,
    });

    const listed = await queryNative(
      active.origin,
      routes.listTasks,
      ["t10"],
      active.manifest.token,
    );
    expect(listed.body).toEqual([
      {
        id: T10_TASK_ID,
        title: "alpha-updated",
        status: "open",
        amount: 10,
        company: T10_COMPANY_ID,
      },
    ]);
    const totals = await postNative(active.origin, active.manifest, routes.totals, {});
    expect(totals).toMatchObject({
      status: 200,
      body: { ok: true, value: [{ status: "open", total: "10", n: 1 }] },
    });
    const joined = await postNative(active.origin, active.manifest, routes.joined, {});
    expect(joined).toMatchObject({
      status: 200,
      body: { ok: true, value: [{ id: T10_TASK_ID, title: "alpha-updated", company: "ops" }] },
    });

    const rollbackStream = await openRefreshStream(active.origin, listed.binding);
    let missingTarget: Awaited<ReturnType<typeof postNative>>;
    let restrictDelete: Awaited<ReturnType<typeof postNative>>;
    try {
      missingTarget = await postNative(active.origin, active.manifest, routes.insertTask, {
        id: T10_GHOST_TASK_ID,
        title: "ghost",
        status: "open",
        amount: 1,
        company: T10_MISSING_COMPANY_ID,
      });
      // Exact reference constraints retain their user code through the native worker.
      // Durable state and refresh silence below prove both refused writes roll back.
      expect(missingTarget).toMatchObject({
        status: 409,
        body: {
          ok: false,
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
        },
      });
      restrictDelete = await postNative(active.origin, active.manifest, routes.deleteCompany, {
        id: T10_COMPANY_ID,
      });
      expect(restrictDelete).toMatchObject({
        status: 409,
        body: {
          ok: false,
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          fault: "user",
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 1_250));
    } finally {
      await rollbackStream.close();
    }
    expect(rollbackStream.frames).toEqual([{ type: "ready", generation: expect.any(Number) }]);
    await expect(
      queryNative(active.origin, routes.listTasks, ["t10"], active.manifest.token),
    ).resolves.toMatchObject({
      body: listed.body,
    });
    const additive = await launch(t10Additive);
    expect(additive.basis).toBe("activation-reply");
    expect(additive.processId).toBe(active.processId);
    const additiveShapes = await committedShapes(t10Additive);
    await expect(
      queryNative(
        additive.origin,
        t10Routes(t10Additive).listTasks,
        ["t10"],
        additive.manifest.token,
      ),
    ).resolves.toMatchObject({ body: listed.body });

    const destructive = await launch(t10Destructive);
    expect(destructive.basis).toBe("activation-reply");
    expect(destructive.processId).toBe(active.processId);
    const destructiveShapes = await committedShapes(t10Destructive);
    const destructiveRoutes = t10Routes(t10Destructive);
    await expectCommittedWrite(
      destructive.origin,
      destructive.manifest,
      destructiveRoutes.rawBump,
      {},
    );
    const afterRaw = await queryNative(
      destructive.origin,
      destructiveRoutes.listTasks,
      ["t10"],
      destructive.manifest.token,
    );
    expect(afterRaw.body).toEqual([
      {
        id: T10_TASK_ID,
        title: "alpha-updated-raw",
        status: "open",
        amount: 10,
        company: T10_COMPANY_ID,
      },
    ]);

    await expect(applicationLifecycle.stop()).resolves.toMatchObject({ ok: true });
    const committed = await readCatalog();
    expect(committed.namespaces).toEqual(["public", "karst"].sort());
    expect(committed.activations.map((row) => row.moduleId)).toEqual([
      t10First.receipt.versionId,
      t10Additive.receipt.versionId,
      t10Destructive.receipt.versionId,
    ]);
    expect(committed.activations.map((row) => row.acceptedRevisionId)).toEqual([
      selectorFor(t10First).acceptedRevisionId,
      selectorFor(t10Additive).acceptedRevisionId,
      selectorFor(t10Destructive).acceptedRevisionId,
    ]);
    expect(committed.companies).toEqual([{ id: T10_COMPANY_ID, name: "ops" }]);
    expect(committed.tasks).toEqual([
      {
        id: T10_TASK_ID,
        title: "alpha-updated-raw",
        status: "open",
        amount: 10,
        company: T10_COMPANY_ID,
      },
    ]);
    expect(committed.tasks.some((row) => row.id === T10_GHOST_TASK_ID)).toBe(false);
    expect(
      committed.facts.some((fact) => fact.kind === "scope-unknown" && fact.scope === null),
    ).toBe(true);
    expect(committed.facts.some((fact) => fact.kind === "row")).toBe(true);
    expect(committed.retained).toEqual([{ entity: "task", field: "note" }]);
    const shapeOf = (
      shapes: Awaited<ReturnType<typeof activationPayload>>["shapes"],
      entity: string,
    ) => {
      const matches = shapes.filter((shape) => shape.entity === entity);
      expect(matches).toHaveLength(1);
      return matches[0]!;
    };
    const companyShape = shapeOf(firstActivation.shapes, "company");
    expect(shapeOf(additiveShapes, "company")).toEqual(companyShape);
    expect(shapeOf(destructiveShapes, "company")).toEqual(companyShape);
    const expectedShapes = [
      companyShape,
      shapeOf(firstActivation.shapes, "task"),
      shapeOf(additiveShapes, "task"),
      shapeOf(destructiveShapes, "task"),
    ].sort(
      (left, right) =>
        left.entity.localeCompare(right.entity) ||
        left.ordinal - right.ordinal ||
        left.contentId.localeCompare(right.contentId),
    );
    expect(committed.shapes).toEqual(expectedShapes);
    const finalLaunch = await launch(t10Destructive);
    expect(finalLaunch.basis).toBeUndefined();
    expect(finalLaunch.processId).not.toBe(active.processId);
    const finalActivation = await activationPayload(project.root, finalLaunch.manifest);
    expect(finalActivation.acceptedSelector).toEqual(selectorFor(t10Destructive));
    await expect(
      queryNative(
        finalLaunch.origin,
        destructiveRoutes.listTasks,
        ["t10"],
        finalLaunch.manifest.token,
      ),
    ).resolves.toMatchObject({ body: afterRaw.body });
    await expect(applicationLifecycle.stop()).resolves.toMatchObject({ ok: true });
    const afterFinalRestart = await readCatalog();
    expect(afterFinalRestart.activations).toEqual(committed.activations);
    expect(afterFinalRestart.facts).toEqual(committed.facts);
    expect(afterFinalRestart.retained).toEqual(committed.retained);
    expect(afterFinalRestart.shapes).toEqual(committed.shapes);
    expect(afterFinalRestart.tasks).toEqual(committed.tasks);

    return Object.freeze({
      emptyActivations: empty.activations,
      final: afterFinalRestart,
      diagnostics: Object.freeze([missingTarget.body, restrictDelete.body]),
      queries: Object.freeze([listed.body, totals.body, joined.body, afterRaw.body]),
    });
  } catch (error) {
    primaryFailure = error;
    throw error;
  } finally {
    await cleanupT10WithoutMasking(primaryFailure, [
      async () => {
        const stopped = await service.stop();
        if (!stopped.ok)
          throw new Error(`T10 application teardown refused: ${JSON.stringify(stopped)}`);
      },
      () => discardProjectDatabase(managedInfrastructure ?? pgliteInfrastructure!),
    ]);
  }
}

export async function browserSnapshot(browserUrl: string): Promise<ProjectBrowserSnapshotV1> {
  const response = await browserSnapshotResponse(browserUrl);
  expect(response.status).toBe(200);
  return response.json() as Promise<ProjectBrowserSnapshotV1>;
}

export async function browserSnapshotResponse(browserUrl: string): Promise<Response> {
  const bootstrapResponse = await fetch(browserUrl);
  const html = await bootstrapResponse.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("project browser bootstrap payload is missing");
  const bootstrap = JSON.parse(payload) as ProjectBrowserBootstrapV1;
  return fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId },
  });
}

const catalogInstalls = new Map<string, Promise<void>>();

/** Installs the test catalog authority once per project root, for production-service starts. */
function installProjectCatalog(root: string): Promise<void> {
  let pending = catalogInstalls.get(root);
  if (pending === undefined) {
    pending = installTestReleasePackages(root);
    catalogInstalls.set(root, pending);
  }
  return pending;
}

export async function bootstrapAcceptedHistoryDelivery(
  project: ValidatedProjectRoot,
  browserPort: number,
): Promise<{
  readonly publication: BoundProjectPublication;
  readonly selector: ProjectPublicationActivationSelector;
}> {
  await installProjectCatalog(project.root);
  const projectDependencies = await acquireFixtureDependencies(project.root);
  await mkdir(join(project.root, "src"), { recursive: true });
  await Promise.all([
    writeFile(join(project.root, "src", "app.tsx"), APP),
    writeFile(join(project.root, "src", "App.css"), CSS),
  ]);
  const initializing = await startNodeProjectService(
    project,
    { browserPort },
    {
      projectDependencies,
      installedRuntimePackageRoot:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
      installedLibraryPartitionStore:
        TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedLibraryPartitionStore,
      serverHostChildEntryPath,
      pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    },
  );
  productionServices.push(initializing);
  try {
    const status = await initializing.status();
    if (status.session.kind !== "accepted")
      throw new Error("production bootstrap did not admit a Session head");
    if (status.delivery.kind !== "served" || status.delivery.acceptedRevisionId === undefined) {
      throw new Error(
        `production bootstrap did not complete accepted-history delivery: ${JSON.stringify(status)}`,
      );
    }
    if (status.promotion.kind !== "served") {
      throw new Error("production bootstrap did not promote its opening publication");
    }
    if (
      status.promotion.acceptedRevisionId !== status.delivery.acceptedRevisionId ||
      status.promotion.acceptedRecordId !== status.delivery.acceptedRecordId ||
      status.promotion.acceptedHead.sessionId !== status.delivery.acceptedHead.sessionId ||
      status.promotion.acceptedHead.walEpoch !== status.delivery.acceptedHead.walEpoch ||
      status.promotion.acceptedHead.seq !== status.delivery.acceptedHead.seq ||
      status.promotion.acceptedHead.projectId !== status.delivery.acceptedHead.projectId
    ) {
      throw new Error(
        "production bootstrap promotion does not bind the delivered accepted revision",
      );
    }
    if (!/^npr2_b3:[0-9a-f]{32}$/u.test(status.promotion.acceptedHead.projectId)) {
      throw new Error("production bootstrap promotion has a non-final project identity");
    }
    const selector = Object.freeze({
      head: Object.freeze({
        ...status.promotion.acceptedHead,
        projectId: status.promotion.acceptedHead.projectId as `npr2_b3:${string}`,
      }),
      acceptedRevisionId: status.promotion.acceptedRevisionId,
      acceptedRecordId: status.promotion.acceptedRecordId,
    });
    await initializing.close();
    untrack(productionServices, initializing);
    const history = await openProjectAcceptedHistoryReadOnly(project);
    let publication: BoundProjectPublication;
    try {
      const accepted = history.currentSelector();
      if (accepted === null) throw new Error("production bootstrap accepted history is empty");
      const revision = await history.loadAcceptedRevision({
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      });
      if (revision.deliveryIntentId === undefined) {
        throw new Error("production bootstrap did not retain its final delivery intent");
      }
      publication = await publicationAtReadOnly(history, selector);
    } finally {
      await history.close();
    }
    if (
      publication.receipt.acceptedRevisionId !== status.delivery.acceptedRevisionId ||
      publication.receipt.acceptedHead.sessionId !== status.delivery.acceptedHead.sessionId ||
      publication.receipt.acceptedHead.walEpoch !== status.delivery.acceptedHead.walEpoch ||
      publication.receipt.acceptedHead.seq !== status.delivery.acceptedHead.seq ||
      publication.receipt.acceptedHead.projectId !== status.delivery.acceptedHead.projectId
    ) {
      throw new Error(
        "production bootstrap publication does not bind the delivered accepted revision",
      );
    }
    return Object.freeze({ publication, selector });
  } finally {
    await initializing.close();
    untrack(productionServices, initializing);
  }
}

/**
 * Test teardown of a project database. Karst never removes a managed Postgres volume, so the
 * test removes it after the stop; PGlite data goes with the temporary project root.
 */
export async function discardProjectDatabase(
  infrastructure: ManagedPostgresInfrastructure | PgliteInfrastructure,
): Promise<void> {
  if (infrastructure instanceof PgliteInfrastructure) {
    await infrastructure.stop();
    return;
  }
  const volume = (await infrastructure.manifest()).resources[1].name;
  await infrastructure.stop();
  if ((await nodeManagedPostgresDockerPort.observe("volume", volume)) !== null) {
    await promisify(execFile)("docker", ["volume", "rm", volume]);
  }
}

export async function startAfterManualCrash(input: {
  readonly project: ValidatedProjectRoot;
  readonly browserPort: number;
  readonly crashedLease: ProjectMutationLease;
  readonly crashedLifecycle: TrackedLifecycle;
  readonly activeManifest: LocalProcessResourceManifestV2;
}): Promise<RunningNodeProjectService> {
  await input.crashedLease.close();
  try {
    await installProjectCatalog(input.project.root);
    const projectDependencies = await acquireFixtureDependencies(input.project.root);
    const recovered = await startNodeProjectService(
      input.project,
      { browserPort: input.browserPort },
      {
        projectDependencies,
        installedRuntimePackageRoot:
          TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
        installedLibraryPartitionStore:
          TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedLibraryPartitionStore,
        serverHostChildEntryPath,
        pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      },
    );
    productionServices.push(recovered);
    untrack(leases, input.crashedLease);
    untrack(lifecycles, input.crashedLifecycle);
    return recovered;
  } catch (error) {
    const emergency = new NodeLocalProcessAdapter({
      project: input.project,
      lease: input.crashedLease,
      publicationAt: storedPublicationAt,
      installationEpochIdentity: TEST_INSTALLED_RUNTIME_AUTHORITY.installedGraphIdentity,
      serverHostChildEntryPath,
      portForGeneration: () => input.activeManifest.endpoint.port,
    });
    try {
      await emergency.cleanupCandidate(input.activeManifest);
      untrack(leases, input.crashedLease);
      untrack(lifecycles, input.crashedLifecycle);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "production recovery failed and exact crashed-child cleanup was not proved",
        { cause: error },
      );
    }
    throw error;
  }
}

/** A revision-4 deploy line's referenced ids and the ids it carries inline. */
export function lineIdsOf(artifact: unknown): {
  readonly ids: ReadonlySet<string>;
  readonly inline: ReadonlySet<string>;
} {
  const wire = artifact as {
    readonly revision: number;
    readonly pieces: readonly { readonly id: string; readonly bytesBase64?: string }[];
    readonly assets: readonly { readonly id: string; readonly bytesBase64?: string }[];
  };
  expect(wire.revision).toBe(4);
  const entries = [...wire.pieces, ...wire.assets];
  return {
    ids: new Set(entries.map((entry) => entry.id)),
    inline: new Set(
      entries.filter((entry) => entry.bytesBase64 !== undefined).map((entry) => entry.id),
    ),
  };
}

/** The ids of `ids` outside `base`. */
export const outsideOf = (ids: ReadonlySet<string>, base: ReadonlySet<string>): Set<string> =>
  new Set([...ids].filter((id) => !base.has(id)));

/** The deploy line ids of the boot payload `manifest`'s child read. */
export async function bootLineIds(root: string, manifest: LocalProcessResourceManifestV2) {
  const payload = JSON.parse(await readFile(join(root, manifest.payloadPath), "utf8")) as {
    readonly revision: number;
    readonly artifactBase64: string;
  };
  expect(payload.revision).toBe(3);
  return lineIdsOf(JSON.parse(Buffer.from(payload.artifactBase64, "base64").toString("utf8")));
}
