/**
 * The host's provisional image (`docs/specs/execution.md`, In-place interpreted server update):
 * `applyPreview` admits a candidate under its own key `preview:<epoch>:<k>` beside the saved image,
 * applies its interpreted record provisionally on the running generation, and `abortPreview` or an
 * end the executor starts drops what the key built once its pins release. Candidates are built
 * from fixture release images, as the early-preparation cases of `host.e2e.test.ts` build theirs.
 * The last describe covers `applyEnvironment`, which ends an applied preview first.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessagePort, Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { buildPartitionedVersionArtifact } from "../../authoring/src/publish.js";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { projectShape } from "@karst/db/shape";
import { encodeTransportTuple } from "@karst/server-operation";

import { FsArtifactStore } from "../src/artifact-store.js";
import { PG_PREVIEW_END_SQL, type DatabasePort } from "../src/database-port.js";
import {
  createPhysicalDatabaseBinder,
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
} from "../src/physical-database.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { openSqliteDatabaseSource, SQLITE_BOOT_DDL } from "../src/sqlite-database.js";
import { localStorageConfiguration } from "../src/local-storage.js";
import { storageStatementReadClient } from "../src/storage/ledger.js";
import { successorCatalogStatement } from "../src/physical-database.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import {
  applicationPhysicalDatabaseBinderForHost,
  applicationTransactionRunnerForHost,
  applicationWriteStageForHost,
  imageTableKeysForHost,
  previewPinForHost,
  querySnapshotAttemptForHost,
  querySnapshotProducerForHost,
  ServerHost,
  type ServerHostPreviewBindingV1,
} from "../src/host.js";
import { stagedModuleDatabaseQuery } from "../src/module-database-stage.js";
import type { ModuleDatabaseQueryCall } from "../src/module-database.js";
import { makeNowPin } from "../src/serve-helpers.js";
import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import {
  encodeIssuedServerSuccessor,
  InterpretedUnitStore,
  issuedServerRecordOf,
  retainIssuedServerRecord,
} from "../src/interpreted-install.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import type { PgClient } from "../src/write-stage.js";
import { applicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import {
  interpretedRouteOf,
  issuedUnitValuesOf,
  NF_TEST_PROFILE,
  nfArtifact,
} from "./fixtures/nf.js";
import { programServerSuccessor } from "./fixtures/program-server-successor.js";

const TENANT = "acme";
const TOKEN = "shared-bearer-secret";
const NOW_MS = 1_577_836_800_000;

/** `visits` is the instance's state; `hit` and `slow` read `helper()`; `slow` settles in ESM. */
const ENTRY = `"use server";
import { helper } from "./helper";
import { settle } from "./tools";
let visits = 0;
export function hit() { visits += 1; return { visits, helper: helper() }; }
export async function slow(ms: number) { await settle(ms); visits += 1; return { visits, helper: helper() }; }
`;
const TOOLS =
  '"use esm";\nexport function settle(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }\n';
const helperOf = (tag: string) => `export function helper() { return "${tag}"; }\n`;
/** An activation deadline short enough that a 900 ms call outlasts an abort's drain. */
const SHORT_DRAIN = {
  ...NF_TEST_PROFILE,
  activationResources: { ...NF_TEST_PROFILE.activationResources, deadlineMs: 300 },
};

const SCHEMA =
  'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n';
/** `tasks` reads the `task` collection. */
const TASKS = (tag: string) => `"use server";
import { find } from "karst/db";
export function tag() { return ${JSON.stringify(tag)}; }
export async function tasks() { return JSON.stringify(await find({ collection: "task", select: { id: true, title: true }, limit: null })); }
`;

let root: string;
let store: FsArtifactStore;
const hosts: ServerHost[] = [];
let ordinal = 0;

/**
 * Built artifacts by input and its occurrence in a case: a case's nth build of an input reuses the
 * nth artifact of that input any case built, version ID included, so each compiles once per file
 * and a case that builds one input twice still gets two images. Each case publishes into its own
 * store. A reused record is retained again: the issuer keeps only its newest records.
 */
const built = new Map<
  string,
  Promise<{ readonly artifact: VersionArtifact; readonly issued?: IssuedServerRecord }>
>();
let buildsInCase = new Map<string, number>();
async function buildOnce(
  input: string,
  build: (v: string) => Promise<VersionArtifact>,
): Promise<VersionArtifact> {
  const n = (buildsInCase.get(input) ?? 0) + 1;
  buildsInCase.set(input, n);
  const key = `${input}\0${String(n)}`;
  let entry = built.get(key);
  if (entry === undefined) {
    ordinal += 1;
    entry = build(`provisional-${String(ordinal)}`).then((artifact) => {
      const issued =
        artifact.serverRecordId === undefined
          ? undefined
          : issuedServerRecordOf(artifact.serverRecordId);
      return issued === undefined ? { artifact } : { artifact, issued };
    });
    built.set(key, entry);
    entry.catch(() => built.delete(key));
  }
  const { artifact, issued } = await entry;
  if (issued !== undefined) retainIssuedServerRecord(issued);
  return artifact;
}
type IssuedServerRecord = NonNullable<ReturnType<typeof issuedServerRecordOf>>;

beforeEach(async () => {
  buildsInCase = new Map();
  root = await mkdtemp(join(tmpdir(), "host-provisional-"));
  store = new FsArtifactStore(root);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const host of hosts.splice(0)) await host.close();
  await rm(root, { recursive: true, force: true });
});

interface Harness {
  readonly host: ServerHost;
  readonly port: number;
  /** Every statement the application database saw; it answers each with no rows. */
  readonly statements: string[];
}

interface HostOptions {
  readonly storage?: true;
  /** `false` serves with no application database port. */
  readonly applicationDatabase?: false;
  /** The rows a statement answers, before the default of none. */
  readonly answer?: (sql: string) => Record<string, unknown>[] | undefined;
  /** Serve the anonymous perimeter, which HTTP entries require, on a reserved loopback port. */
  readonly perimeter?: true;
  /** Keep the spare server Worker, booted right after each settle. */
  readonly spare?: true;
  /** Serve this SQLite application database in place of the recording client. */
  readonly sqlite?: DatabasePort;
  /** Start without a database, as a project-service host does, to attach one later. */
  readonly unprovisioned?: true;
}

async function unusedLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  return port;
}

async function makeHost(options: HostOptions = {}): Promise<Harness> {
  const statements: string[] = [];
  const pgClient: PgClient = {
    async query(sql: string) {
      statements.push(sql);
      const rows = options.answer?.(sql);
      if (rows !== undefined) return { rows };
      // A preview's end checks that no temporary object outlived it.
      return { rows: sql === PG_PREVIEW_END_SQL ? [{ leftover: false }] : [] };
    },
  };
  const applicationDatabasePort = applicationDatabasePortForClient(pgClient);
  let port = 0;
  let perimeter = {};
  if (options.perimeter === true) {
    port = await unusedLoopbackPort();
    const origin = `http://127.0.0.1:${String(port)}`;
    const validated = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in validated) throw new Error(validated.refusal.message);
    perimeter = { anonymousPerimeter: validated.ok, anonymousPerimeterRecordSink() {} };
  }
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port,
    ...perimeter,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 2000 },
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    ...(options.sqlite !== undefined
      ? { applicationDatabasePort: options.sqlite, databaseEngine: "sqlite" as const }
      : options.unprovisioned === true
        ? { storageUnprovisioned: true as const }
        : options.applicationDatabase === false
          ? {}
          : { applicationDatabasePort }),
    spareWorker: options.spare === true,
    ...(options.storage === undefined
      ? {}
      : {
          storageEnabled: true,
          storageDatabase: applicationDatabasePort,
          storageQuota: QUOTA,
          nowSource: () => NOW_MS,
          storageNewJti: () => globalThis.crypto.randomUUID(),
        }),
  });
  hosts.push(host);
  await host.listen();
  return { host, port: host.port(), statements };
}

const QUOTA = {
  maxBytes: 1_000_000n,
  maxObjects: 100n,
  maxFileBytes: 4096,
  pendingFraction: 0.5,
  pendingTtlMs: 86_400_000,
  orphanGraceMs: 604_800_000,
  grantTtlMs: 60_000,
};

/** A published interpreted image and the record and units its staged server data carries. */
async function publishedImage(
  sources: Readonly<Record<string, string>>,
  profile: typeof NF_TEST_PROFILE = NF_TEST_PROFILE,
  serverPackages?: readonly string[],
) {
  const [entry, ...rest] = Object.entries(sources);
  const artifact = await buildOnce(
    JSON.stringify(["published", sources, profile, serverPackages ?? null]),
    (v) =>
      nfArtifact({
        v,
        tenantId: TENANT,
        source: entry![1],
        additionalSources: rest.map(([path, source]) => ({ path, source })),
        profile,
        ...(serverPackages === undefined ? {} : { serverPackages }),
      }),
  );
  return await published(artifact);
}

async function published(artifact: VersionArtifact) {
  await store.publish(artifact);
  const image = await store.getImage(TENANT, artifact.v);
  const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
  return {
    artifact,
    image,
    recordId: artifact.serverRecordId!,
    record: {
      id: issued.id,
      record: issued.record,
      units: issuedUnitValuesOf(issued),
    },
    route: (path: string): RouteEntry => interpretedRouteOf(artifact, path),
  };
}
type Image = Awaited<ReturnType<typeof publishedImage>>;

const HTTP_ROUTING = { directory: "app/routes", pages: "explicit" } as const;
/** A relaxed HTTP route file whose `GET` answers `tag`. */
const httpRoute = (tag: string) =>
  `"use interpreter";\nexport async function GET() { return { tag: "${tag}" }; }\n`;

/** A published image whose `app/routes/api/<name>.ts` files are interpreted HTTP entries. */
async function httpImage(
  routes: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>> = {},
) {
  return await published(
    await buildOnce(JSON.stringify(["http", routes, extra]), (v) =>
      buildHttpArtifact(v, routes, extra),
    ),
  );
}

async function buildHttpArtifact(
  v: string,
  routes: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>>,
) {
  const sources = {
    "app/main.tsx": "export function App() { return <main />; }\n",
    ...extra,
    ...Object.fromEntries(
      Object.entries(routes).map(([name, source]) => [`app/routes/api/${name}.ts`, source]),
    ),
  };
  const files = Object.entries(sources).map(([path, source]) => ({ path, source }));
  const project = await deriveProject(files, {
    artifactPins: { programId: "linked-fixture", activationId: v },
    routing: HTTP_ROUTING,
    httpRoots: Object.keys(routes).map((name) => ({
      modulePath: `app/routes/api/${name}.ts`,
      localName: "GET",
    })),
    effectsAnalysis: false,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing: HTTP_ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        HTTP_ROUTING,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      effectsAnalysis: false,
      routing: HTTP_ROUTING,
    },
    project,
    tenantId: TENANT,
    profile: NF_TEST_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      publication: { versionId: v, carrierPath: carrier.path },
    },
    http: {
      projectScope: "host-provisional-http",
      structure: inventory.http,
      serverOnly: Object.keys(routes).map((name) => `app/routes/api/${name}.ts`),
    },
  });
}

const continuity = (helper: string, profile?: typeof NF_TEST_PROFILE) =>
  publishedImage(
    { "app/linked.tsx": ENTRY, "app/helper.tsx": helperOf(helper), "app/tools.tsx": TOOLS },
    profile,
  );

/** A published client-only image: no server record, module route, HTTP entry or UI plan. */
async function clientImage() {
  const artifact = await buildOnce("client", buildClientArtifact);
  expect(artifact.serverRecordId).toBeUndefined();
  await store.publish(artifact);
  return { artifact, image: await store.getImage(TENANT, artifact.v) };
}
type ClientImage = Awaited<ReturnType<typeof clientImage>>;

async function buildClientArtifact(v: string) {
  const project = await deriveProject(
    [{ path: "app/main.tsx", source: "export function App() { return <main />; }\n" }],
    {
      artifactPins: { programId: "linked-fixture", activationId: v },
      routing: undefined,
      effectsAnalysis: false,
    },
  );
  const carrier = project.files[0]!;
  return await buildPartitionedVersionArtifact({
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, effectsAnalysis: false },
    project,
    tenantId: TENANT,
    profile: NF_TEST_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      publication: { versionId: v, carrierPath: carrier.path },
    },
  });
}

/** A host serving `saved`. */
async function serving(
  saved: { readonly artifact: VersionArtifact },
  options: HostOptions = {},
): Promise<Harness> {
  const h = await makeHost(options);
  await h.host.activate(saved.artifact.v);
  return h;
}

const binding = (epoch: string, saved: Image): ServerHostPreviewBindingV1 => ({
  epoch,
  callId: `call-${epoch}`,
  basis: { recordId: saved.recordId, releaseImageId: saved.image.releaseImageId },
});

/** An apply that applies: a candidate whose server is the saved one applies nothing. */
const apply = async (h: Harness, epoch: string, saved: Image, candidate: Image) => {
  const applied = await h.host.applyPreview(
    binding(epoch, saved),
    candidate.image,
    candidate.record,
  );
  if (applied === undefined || !("key" in applied))
    throw new Error("the candidate's server is the saved one");
  return applied;
};

/** An interpreted call of `route` admitted under `releaseImageId`, as the operation runtime makes. */
async function call(
  h: Harness,
  releaseImageId: string,
  route: RouteEntry,
  args: readonly unknown[] = [],
  database: { readonly databaseQuery?: ModuleDatabaseQueryCall; readonly query?: string } = {},
): Promise<unknown> {
  const result = await h.host.operationServingAuthority().invokeLinked!({
    ...database,
    releaseImageId: releaseImageId as never,
    version: "provisional",
    route,
    args,
    ctx: {},
    me: null,
    nowMs: NOW_MS,
    requestId: globalThis.crypto.randomUUID(),
  });
  return result.value;
}

/** Every per-image table the host drops at an image's end, with the saved image's own entries. */
function tables(h: Harness, saved: Image) {
  const keys = imageTableKeysForHost(h.host);
  const id = saved.image.releaseImageId;
  return {
    keys: Object.fromEntries(Object.entries(keys).map(([name, list]) => [name, [...list].sort()])),
    binder: applicationPhysicalDatabaseBinderForHost(h.host, id),
    writeStage: applicationWriteStageForHost(h.host, id),
    runner: applicationTransactionRunnerForHost(h.host, id),
    producer: querySnapshotProducerForHost(h.host, id),
  };
}

function expectSameTables(actual: ReturnType<typeof tables>, expected: ReturnType<typeof tables>) {
  expect(actual.keys).toEqual(expected.keys);
  expect(actual.binder).toBe(expected.binder);
  expect(actual.writeStage).toBe(expected.writeStage);
  expect(actual.runner).toBe(expected.runner);
  expect(actual.producer).toBe(expected.producer);
}

/** The executor and interpreted unit store the host uses, captured from their first preview calls. */
function spies() {
  const prepare = vi.spyOn(ModuleExecutor.prototype, "prepareProvisional");
  const hold = vi.spyOn(InterpretedUnitStore.prototype, "hold");
  return {
    prepare,
    hold,
    executor: () => prepare.mock.contexts[0] as ModuleExecutor,
    units: () => hold.mock.contexts[0] as InterpretedUnitStore,
  };
}

describe("ServerHost provisional image", () => {
  it("apply and abort leave every per-image table as before", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const h = await serving(saved);
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({
      visits: 1,
      helper: "a",
    });
    const before = tables(h, saved);
    expect(before.keys.writeStages).toEqual([saved.image.releaseImageId]);
    const spied = spies();

    const { key } = await apply(h, "e1", saved, candidate);
    expect(key).toBe("preview:e1:1");
    const during = imageTableKeysForHost(h.host);
    expect(during.provisionalImages).toEqual([key]);
    expect(during.entityMaps).toContain(key);
    // The key's data tables are its preview binding's, beside the saved image's.
    expect(during.writeStages).toContain(key);
    expect(during.transactionRunners).toContain(key);
    expect(during.querySnapshots).toContain(key);
    expect(applicationPhysicalDatabaseBinderForHost(h.host, key as never)).toBeDefined();
    expect(
      h.host.operationServingAuthority().applicationTransactionFor!(key as never),
    ).toMatchObject({ preview: true });
    expect(
      h.host.operationServingAuthority().applicationTransactionFor!(saved.image.releaseImageId),
    ).not.toHaveProperty("preview");
    expect(spied.units().recordOfImage(key as never)).toBe(candidate.recordId);
    expect(spied.units().latest()).toBe(saved.recordId);
    expect(spied.executor().dispositionFor(key)).toMatchObject({ kind: "updated" });
    // The pin carries the candidate's admitted artifact and selection; ServingState never sees it.
    const pin = previewPinForHost(h.host, key);
    expect(pin).toMatchObject({ v: candidate.artifact.v, releaseImageId: key });
    expect(pin.artifact.serverRecordId).toBe(candidate.recordId);
    expect(pin.artifact.routes).toContainEqual(candidate.route("hit"));
    expect(pin.selected?.releaseImageId).toBe(candidate.image.releaseImageId);
    pin.release();
    expect(h.host.livePinSet()).toEqual({ current: saved.artifact.v, draining: [], policy: [] });

    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expectSameTables(tables(h, saved), before);
    expect(applicationPhysicalDatabaseBinderForHost(h.host, key as never)).toBeUndefined();
    expect(spied.units().recordOfImage(key as never)).toBeUndefined();
    expect(spied.units().record(candidate.recordId)).toBeUndefined();
    expect(spied.executor().dispositionFor(key)).toBeUndefined();
    expect(() => previewPinForHost(h.host, key)).toThrow(/not applied/u);
    // The saved record runs again, with the state the preview's calls left.
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({
      visits: 2,
      helper: "a",
    });
    // Idempotent: the epoch is unknown now.
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("a preview successor whose basis moved is held basis-moved; nothing is held", async () => {
    const saved = await continuity("a");
    const other = await continuity("c");
    const candidate = await continuity("b");
    const h = await serving(saved);
    const before = tables(h, saved);
    const spied = spies();
    for (const basis of [
      { recordId: other.recordId, releaseImageId: saved.image.releaseImageId },
      { recordId: saved.recordId, releaseImageId: other.image.releaseImageId },
    ]) {
      await expect(
        h.host.applyPreview({ epoch: "e1", callId: "c", basis }, candidate.image, candidate.record),
      ).rejects.toMatchObject({
        name: "ServerPreviewHeld",
        reason: "basis-moved",
      });
    }
    expect(spied.hold).not.toHaveBeenCalled();
    expect(spied.prepare).not.toHaveBeenCalled();
    expectSameTables(tables(h, saved), before);
    // The right basis then applies, under the epoch's first key.
    await expect(apply(h, "e1", saved, candidate)).resolves.toEqual({ key: "preview:e1:1" });
  });

  it("a save during a preview is admitted; the executor's abort first reports previewEnded", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const save = await continuity("d");
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    // The save's successor names the saved record as its basis, not the provisional one.
    const successor = encodeIssuedServerSuccessor({
      recordId: save.recordId,
      basis: saved.recordId,
      binding: {
        kind: "server",
        sourceReleaseImageId: save.image.releaseImageId,
        acceptedSelector: {
          acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        },
      },
    });
    const receipt = await h.host.activate(save.artifact.v, save.image, successor);
    expect(receipt).toMatchObject({
      releaseImageId: save.image.releaseImageId,
      execution: { kind: "updated" },
    });
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(imageTableKeysForHost(h.host).entityMaps).not.toContain(key);
    expect(await call(h, save.image.releaseImageId, save.route("hit"))).toEqual({
      visits: 1,
      helper: "d",
    });
    // The epoch ended: its abort is a no-op.
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("a client-only save during a preview aborts it first and reports previewEnded activation", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const save = await clientImage();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const spied = spies();
    const { key } = await apply(h, "e1", saved, candidate);
    const receipt = await h.host.activate(save.artifact.v);
    expect(receipt).toMatchObject({ execution: { kind: "none" } });
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    expect(spied.executor().provisionalApplied(key)).toBe(false);
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("a preview is held activation-pending while an activation is pending", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const next = await continuity("d");
    const h = await serving(saved);
    const spied = spies();
    // Admitted, not yet activated: the activation is pending until `activateAdmitted` settles.
    const admitted = await h.host.admit(next.artifact.v, next.image);
    await expect(apply(h, "e1", saved, candidate)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "activation-pending",
    });
    expect(spied.hold).not.toHaveBeenCalled();
    await h.host.activateAdmitted(admitted);
    const current = binding("e1", next);
    await expect(
      h.host.applyPreview(current, candidate.image, candidate.record),
    ).resolves.toMatchObject({ key: "preview:e1:1" });
  });

  it("under a pin of the key a query reads through the preview's views, and an action's data use refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement", async () => {
    const saved = await publishedImage({ "app/linked.tsx": TASKS("a"), "app/schema.ts": SCHEMA });
    const candidate = await publishedImage({
      "app/linked.tsx": TASKS("b"),
      "app/schema.ts": SCHEMA,
    });
    const h = await serving(saved);
    // Control: under the saved image the same call passes the generation and authority checks and
    // stops only at the query adapter, which this direct call does not supply.
    await expect(call(h, saved.image.releaseImageId, saved.route("tasks"))).rejects.toMatchObject({
      code: "KST_DATABASE_ADAPTER_MISSING",
    });
    const { key } = await apply(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    try {
      const authority = h.host.operationServingAuthority();
      expect(authority.querySnapshotFor!(pin.releaseImageId)).toBeDefined();
      expect(await call(h, key, candidate.route("tag"))).toBe("b");

      // A query: one preview transaction, read-only, its views created before the read.
      let count = h.statements.length;
      const attempt = querySnapshotAttemptForHost(h.host, pin.releaseImageId)!;
      const read = await attempt.transactQuerySnapshotAttempt((ops) =>
        call(h, key, candidate.route("tasks"), [], {
          databaseQuery: ops.executeAuthorized as ModuleDatabaseQueryCall,
          query: "tasks",
        }),
      );
      expect(read.value).toBe("[]");
      const queried = h.statements.slice(count).map((sql) => sql.trim().toLowerCase());
      const view = queried.findIndex((sql) => sql.startsWith("create temp view"));
      const select = queried.findIndex((sql) => sql.startsWith("select") && /\btask\b/u.test(sql));
      expect(queried.some((sql) => sql.includes("read only"))).toBe(true);
      expect(view).toBeGreaterThan(-1);
      expect(select).toBeGreaterThan(view);
      expect(queried.slice(select)).toContain("rollback");

      // The same function as an action: its collection read refuses before any statement.
      const application = authority.applicationTransactionFor!(pin.releaseImageId)!;
      count = h.statements.length;
      await application.runner.transaction(async (transaction) => {
        const databaseQuery = stagedModuleDatabaseQuery({
          transaction,
          authority: application.runner.moduleAuthority!,
          projection: application.projection!,
          writeStage: { writeRowsIn: application.writeStage.writeRowsIn! },
        });
        await expect(
          call(h, key, candidate.route("tasks"), [], { databaseQuery }),
        ).rejects.toMatchObject({
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
        });
      });
      expect(h.statements.slice(count).filter((sql) => /\b(task|savepoint)\b/iu.test(sql))).toEqual(
        [],
      );
    } finally {
      pin.release();
    }
  });

  it.each([
    ["with", undefined],
    ["without", false],
  ] as const)(
    "under a pin of the key an upload grant refuses KST_PREVIEW_BLOCKS_UPLOAD_GRANT, after a query's KST_STORAGE_REQUEST_INVALID, and a metadata read with no transaction refuses KST_PREVIEW_BLOCKS_DATA_ACCESS (%s an application database)",
    async (_, applicationDatabase) => {
      const saved = await continuity("a");
      const candidate = await continuity("b");
      const h = await serving(saved, {
        storage: true,
        ...(applicationDatabase === undefined ? {} : { applicationDatabase }),
      });
      // Taken before the apply: from then on the authority's pin maps to the key.
      const savedPin = h.host.operationServingAuthority().pin();
      const { key } = await apply(h, "e1", saved, candidate);
      const pin = previewPinForHost(h.host, key);
      const route: RouteEntry = {
        ...candidate.route("hit"),
        capabilityImports: [{ local: "storage", path: ["storage"] }],
        envelope: {
          name: "grant",
          effects: [
            { kind: "reads", subject: "ctx.*", tier: "envelope" },
            { kind: "reads", subject: "db.*", tier: "envelope" },
            { kind: "writes", subject: "db.*", tier: "envelope" },
          ],
        },
      };
      const storage = (image: typeof pin, query: boolean) =>
        h.host.operationServingAuthority().storageFor!({
          route,
          nowPin: makeNowPin(() => NOW_MS),
          query,
          image,
          me: null,
        })!.capability as {
          grantUpload(policy: unknown): Promise<string>;
          metadata(ref: unknown, system: boolean): Promise<unknown>;
        };
      try {
        await expect(
          storage(pin, false).grantUpload({ accept: "image/png" }),
        ).rejects.toMatchObject({
          code: "KST_PREVIEW_BLOCKS_UPLOAD_GRANT",
          fault: "user",
          message: expect.stringContaining("no upload was granted"),
        });
        await expect(storage(pin, true).grantUpload({ accept: "image/png" })).rejects.toMatchObject(
          {
            code: "KST_STORAGE_REQUEST_INVALID",
            repair: { params: { reason: "query" } },
          },
        );
        // Control: the saved image's grant gets past the preview check (this host signs nothing).
        await expect(
          storage(savedPin, false).grantUpload({ accept: "image/png" }),
        ).rejects.toMatchObject({ code: "KST_STORAGE_PROVIDER_INCONSISTENT" });
        const count = h.statements.length;
        await expect(
          storage(pin, false).metadata({ ref: `sha256-${"a".repeat(64)}` }, false),
        ).rejects.toMatchObject({
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          repair: { params: { use: "read" } },
        });
        expect(h.statements.length).toBe(count);
      } finally {
        savedPin.release();
        pin.release();
      }
    },
  );

  it("a save landed after the basis: the apply refuses KST_SHAPE_CHANGED_DURING_WRITE and leaves no table under the key", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const hex = (digit: string) => digit.repeat(32);
    const catalog = successorCatalogStatement("pg", TENANT, "aprr3_b3:none").sql;
    const h = await serving(saved, {
      answer: (sql) =>
        sql.includes("to_regclass('karst.version_activations')")
          ? [{ present: true }]
          : sql === catalog
            ? [
                {
                  catalog: JSON.stringify({
                    latest: [
                      {
                        moduleId: "v-other",
                        acceptedHead: {
                          sessionId: "session",
                          walEpoch: "epoch",
                          seq: 2,
                          projectId: `npr2_b3:${hex("3")}`,
                        },
                        acceptedRevisionId: `apr2_b3:${hex("4")}`,
                        acceptedRecordId: `aprr3_b3:${hex("5")}`,
                      },
                    ],
                    exact: [],
                    roster: [],
                    retainedFields: [],
                    retainedEntities: [],
                  }),
                },
              ]
            : undefined,
    });
    const before = imageTableKeysForHost(h.host);
    await expect(apply(h, "e1", saved, candidate)).rejects.toMatchObject({
      code: "KST_SHAPE_CHANGED_DURING_WRITE",
    });
    expect(h.statements).toContain(catalog);
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host)).toEqual(before));
    expect(
      applicationPhysicalDatabaseBinderForHost(h.host, "preview:e1:1" as never),
    ).toBeUndefined();
    expect(() => previewPinForHost(h.host, "preview:e1:1")).toThrow(/not applied/u);
  });

  it("a call under a pin of the key runs the candidate's body; one under the saved image's pin refuses KST_SERVER_OPERATION_IDENTITY_REFUSED", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const h = await serving(saved);
    // A request that pinned the saved image before the apply.
    const savedPin = h.host.operationServingAuthority().pin();
    const { key } = await apply(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    try {
      // The candidate catalog's id, under the key.
      expect(await call(h, pin.releaseImageId, candidate.route("hit"))).toEqual({
        visits: 1,
        helper: "b",
      });
      expect(savedPin.releaseImageId).toBe(saved.image.releaseImageId);
      await expect(call(h, savedPin.releaseImageId, saved.route("hit"))).rejects.toMatchObject({
        code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      });
    } finally {
      savedPin.release();
      pin.release();
    }
    await h.host.abortPreview("e1");
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({
      visits: 2,
      helper: "a",
    });
  });

  it("another epoch's apply is held preview-applied; its own epoch's equal candidate changes nothing", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const equal = await continuity("b");
    const h = await serving(saved);
    const { key } = await apply(h, "e1", saved, candidate);
    const prepare = vi.spyOn(ModuleExecutor.prototype, "prepareProvisional");
    await expect(apply(h, "e2", saved, candidate)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "preview-applied",
    });
    // The same record and server execution as the applied preview: nothing is aborted or applied.
    expect(equal.recordId).toBe(candidate.recordId);
    await expect(
      h.host.applyPreview(binding("e1", saved), equal.image, equal.record),
    ).resolves.toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    const pin = previewPinForHost(h.host, key);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1, helper: "b" });
    pin.release();
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
  });

  it("its own epoch's next candidate replaces the applied preview under the next key; the previous key's pinned calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED", async () => {
    const saved = await continuity("a");
    const first = await continuity("b");
    const second = await continuity("c");
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const previous = (await apply(h, "e1", saved, first)).key;
    const pin = previewPinForHost(h.host, previous);
    const { key } = await apply(h, "e1", saved, second);
    expect(key).toBe("preview:e1:2");
    expect(ended).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await expect(call(h, previous, first.route("hit"))).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
    });
    pin.release();
    const next = previewPinForHost(h.host, key);
    try {
      expect(await call(h, key, second.route("hit"))).toMatchObject({ helper: "c" });
    } finally {
      next.release();
    }
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]));
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toMatchObject({
      helper: "a",
    });
  });

  it("a second prefix the executor refuses applies the first again under the next key and answers its hold", async () => {
    const saved = await continuity("a");
    const first = await continuity("b");
    const throwing = await publishedImage({
      "app/linked.tsx": ENTRY,
      "app/helper.tsx":
        'const boom = JSON.parse("not json");\nexport function helper() { return String(boom); }\n',
      "app/tools.tsx": TOOLS,
    });
    const h = await serving(saved);
    await apply(h, "e1", saved, first);
    await expect(apply(h, "e1", saved, throwing)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "initialization-threw",
    });
    // Key 2 was the refused candidate's; the first applies again under key 3.
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await vi.waitFor(() =>
      expect(imageTableKeysForHost(h.host).provisionalImages).toEqual(["preview:e1:3"]),
    );
    const pin = previewPinForHost(h.host, "preview:e1:3");
    try {
      expect(await call(h, "preview:e1:3", first.route("hit"))).toMatchObject({ helper: "b" });
    } finally {
      pin.release();
    }
  });

  it("a refused second prefix whose first cannot apply again answers reverted; the saved record runs", async () => {
    const saved = await continuity("a");
    const first = await continuity("b");
    const throwing = await publishedImage({
      "app/linked.tsx": ENTRY,
      "app/helper.tsx":
        'const boom = JSON.parse("not json");\nexport function helper() { return String(boom); }\n',
      "app/tools.tsx": TOOLS,
    });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    await apply(h, "e1", saved, first);
    const prepare = ModuleExecutor.prototype.prepareProvisional;
    let prepares = 0;
    vi.spyOn(ModuleExecutor.prototype, "prepareProvisional").mockImplementation(async function (
      this: ModuleExecutor,
      input,
    ) {
      prepares += 1;
      // The first candidate's second prepare.
      if (prepares === 2)
        return Object.freeze({
          refused: true as const,
          reason: "predecessor-busy",
          detail: "test",
        });
      return await prepare.call(this, input);
    });
    await expect(
      h.host.applyPreview(binding("e1", saved), throwing.image, throwing.record),
    ).resolves.toEqual({ reverted: true });
    expect(prepares).toBe(2);
    expect(ended).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toMatchObject({
      helper: "a",
    });
    // Nothing is applied: the epoch's abort is a no-op.
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("the second apply of an epoch after an abort takes key preview:<epoch>:2 while the first, still pinned, keeps its tables; they drop when the pin releases", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const h = await serving(saved);
    const spied = spies();
    const first = (await apply(h, "e1", saved, candidate)).key;
    const pin = previewPinForHost(h.host, first);
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    // Pinned: the aborted key's tables stay, and its calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED.
    expect(imageTableKeysForHost(h.host).entityMaps).toContain(first);
    await expect(call(h, first, candidate.route("hit"))).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
    });
    const second = (await apply(h, "e1", saved, candidate)).key;
    expect(second).toBe("preview:e1:2");
    expect([...imageTableKeysForHost(h.host).provisionalImages].sort()).toEqual([first, second]);
    await h.host.abortPreview("e1");
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([first]);
    expect(spied.units().recordOfImage(first as never)).toBe(candidate.recordId);
    pin.release();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(imageTableKeysForHost(h.host).entityMaps).not.toContain(first);
    expect(spied.units().recordOfImage(first as never)).toBeUndefined();
    expect(spied.executor().dispositionFor(first)).toBeUndefined();
  });

  it("a candidate whose changed declaration throws is held initialization-threw; the saved record serves", async () => {
    const saved = await continuity("a");
    const candidate = await publishedImage({
      "app/linked.tsx": ENTRY,
      "app/helper.tsx":
        'const boom = JSON.parse("not json");\nexport function helper() { return String(boom); }\n',
      "app/tools.tsx": TOOLS,
    });
    const h = await serving(saved);
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      await expect(apply(h, "e1", saved, candidate)).rejects.toMatchObject({
        name: "ServerPreviewHeld",
        reason: "initialization-threw",
        detail: "KST_SERVER_MODULE_INIT_FAILED",
        cause: { code: "KST_SERVER_MODULE_INIT_FAILED" },
      });
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(counted).toContain("server-host.preview.refused.initialization-threw");
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]);
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({
      visits: 1,
      helper: "a",
    });
  });

  it("a replace whose abort falls back applies the next candidate on the new generation and raises no previewEnded", async () => {
    const saved = await continuity("a", SHORT_DRAIN);
    const first = await continuity("b", SHORT_DRAIN);
    const second = await continuity("c", SHORT_DRAIN);
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const previous = (await apply(h, "e1", saved, first)).key;
    const pin = previewPinForHost(h.host, previous);
    // A call outlasting the abort's drain bound: the generation cannot abort in place.
    const suspended = call(h, previous, first.route("slow"), [900]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    let key: string;
    try {
      ({ key } = await apply(h, "e1", saved, second));
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect(counted).toContain("server-host.preview.abort.fallback.drain-timeout");
    expect(key).toBe("preview:e1:2");
    expect(ended).not.toHaveBeenCalled();
    await expect(suspended).resolves.toEqual({ visits: 1, helper: "b" });
    pin.release();
    const next = previewPinForHost(h.host, key);
    try {
      // The new generation's instance: its state starts fresh.
      expect(await call(h, key, second.route("hit"))).toEqual({ visits: 1, helper: "c" });
    } finally {
      next.release();
    }
  });

  it("an abortPreview whose abort falls back answers the fallback and raises no previewEnded", async () => {
    const saved = await continuity("a", SHORT_DRAIN);
    const candidate = await continuity("b", SHORT_DRAIN);
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    // A call outlasting the abort's drain bound: the generation cannot abort in place.
    const suspended = call(h, key, candidate.route("slow"), [900]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const outcome = await h.host.abortPreview("e1");
    expect(outcome).toMatchObject({
      kind: "fallback",
      reason: "drain-timeout",
      disposition: {
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "drain-timeout" },
      },
    });
    expect(ended).not.toHaveBeenCalled();
    await expect(suspended).resolves.toEqual({ visits: 1, helper: "b" });
    pin.release();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    // The saved image serves on its new generation, its state fresh.
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({
      visits: 1,
      helper: "a",
    });
  });
});

describe("ServerHost provisional image: application requests", () => {
  /** A POST of `path` with `arg` as an operator client sends it. */
  const post = async (h: Harness, path: string, arg: unknown) => {
    const response = await fetch(`http://127.0.0.1:${String(h.port)}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(arg),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text) as unknown };
  };

  it("a request arriving during an apply waits for it and runs on the provisional key", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const h = await serving(saved);
    let applying!: () => void;
    const applyStarted = new Promise<void>((resolve) => {
      applying = resolve;
    });
    const prepare = ModuleExecutor.prototype.prepareProvisional;
    vi.spyOn(ModuleExecutor.prototype, "prepareProvisional").mockImplementation(async function (
      this: ModuleExecutor,
      input,
    ) {
      const prepared = await prepare.call(this, input);
      if ("refused" in prepared) return prepared;
      return Object.freeze({
        ...prepared,
        apply: () => {
          applying();
          return prepared.apply();
        },
      });
    });
    // Admitted before the apply: its hold drains it, so the apply answers only after it.
    const slow = call(h, saved.image.releaseImageId, saved.route("slow"), [400]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    let answered = false;
    const applied = apply(h, "e1", saved, candidate).then((result) => {
      answered = true;
      return result;
    });
    await applyStarted;
    // Under the saved image it would wait in the hold and then refuse KST_SERVER_OPERATION_IDENTITY_REFUSED.
    const during = post(h, "/app/linked.tsx/hit", null).then((result) => ({ answered, result }));
    await expect(slow).resolves.toEqual({ visits: 1, helper: "a" });
    const { key } = await applied;
    await expect(during).resolves.toEqual({
      answered: true,
      result: { status: 200, body: { ok: true, value: { visits: 2, helper: "b" } } },
    });
    expect(key).toBe("preview:e1:1");
    await h.host.abortPreview("e1");
    // After the abort the saved image serves again.
    expect(await post(h, "/app/linked.tsx/hit", null)).toEqual({
      status: 200,
      body: { ok: true, value: { visits: 3, helper: "a" } },
    });
  });

  it("a request arriving during a replace waits for it and runs on the next candidate's key", async () => {
    const saved = await continuity("a");
    const first = await continuity("b");
    const second = await continuity("c");
    const h = await serving(saved);
    await apply(h, "e1", saved, first);
    let preparing!: () => void;
    const prepareStarted = new Promise<void>((resolve) => {
      preparing = resolve;
    });
    const prepare = ModuleExecutor.prototype.prepareProvisional;
    vi.spyOn(ModuleExecutor.prototype, "prepareProvisional").mockImplementation(async function (
      this: ModuleExecutor,
      input,
    ) {
      // The first candidate is aborted: between it and the next apply, nothing is applied.
      preparing();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return await prepare.call(this, input);
    });
    let answered = false;
    const replaced = apply(h, "e1", saved, second).then((result) => {
      answered = true;
      return result;
    });
    await prepareStarted;
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    const during = post(h, "/app/linked.tsx/hit", null).then((result) => ({ answered, result }));
    expect((await replaced).key).toBe("preview:e1:2");
    await expect(during).resolves.toMatchObject({
      answered: true,
      result: { status: 200, body: { ok: true, value: { helper: "c" } } },
    });
  });

  /** Reads the `task` collection in an HTTP handler and in a module route. */
  const DATA_SOURCES = {
    "app/schema.ts": SCHEMA,
    "app/count.tsx": `"use server";
"use esm";
import { find } from "karst/db";
export async function count() { return (await find({ collection: "task", select: { id: true }, limit: null })).length; }
`,
  };
  const dataRoute = (tag: string) => `"use interpreter";
import { find } from "karst/db";
export async function GET() {
  const rows = await find({ collection: "task", select: { id: true }, limit: null });
  return { tag: "${tag}", count: rows.length };
}
`;

  it("under the provisional key an HTTP handler's data use refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any project statement", async () => {
    const saved = await httpImage({ tasks: dataRoute("a") }, { "app/schema.ts": SCHEMA });
    const candidate = await httpImage({ tasks: dataRoute("b") }, { "app/schema.ts": SCHEMA });
    const h = await serving(saved, { perimeter: true });
    const get = async () => {
      const response = await fetch(`http://127.0.0.1:${String(h.port)}/api/tasks`);
      return { status: response.status, body: await response.text() };
    };
    await apply(h, "e1", saved, candidate);
    const count = h.statements.length;
    const refused = await get();
    // The wire answer carries no repair; the binding's refusing runner is its only KST_PREVIEW_BLOCKS_DATA_ACCESS path.
    expect(refused.status).toBe(400);
    expect(JSON.parse(refused.body)).toMatchObject({
      ok: false,
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user",
    });
    // No `BEGIN` and no project statement.
    expect(h.statements.slice(count).filter((sql) => /\b(begin|task)\b/iu.test(sql))).toEqual([]);
    await h.host.abortPreview("e1");
  });

  it("under the provisional key a module route's data use refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any project statement", async () => {
    const saved = await publishedImage({ "app/linked.tsx": TASKS("a"), ...DATA_SOURCES });
    const candidate = await publishedImage({ "app/linked.tsx": TASKS("b"), ...DATA_SOURCES });
    const h = await serving(saved);
    await apply(h, "e1", saved, candidate);
    const count = h.statements.length;
    expect(await post(h, "/app/count.tsx/count", null)).toMatchObject({
      status: 400,
      body: { ok: false, code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", fault: "user" },
    });
    // No project statement: the one transaction writes the request record the binding allows.
    const after = h.statements.slice(count);
    expect(after.filter((sql) => /\btask\b/iu.test(sql))).toEqual([]);
    expect(after.filter((sql) => /^insert/iu.test(sql))).toEqual([
      expect.stringContaining('"karst"."request_records"'),
    ]);
    await h.host.abortPreview("e1");
  });
});

describe("ServerHost provisional image: commit when equal", () => {
  /** A save's successor of `save`, whose basis is the saved record `saved`, as the service sends it. */
  const successorOf = (save: Image, saved: Image) =>
    encodeIssuedServerSuccessor({
      recordId: save.recordId,
      basis: saved.recordId,
      binding: {
        kind: "server",
        sourceReleaseImageId: save.image.releaseImageId,
        acceptedSelector: {
          acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        },
      },
    });

  it("a save equal to its preview commits: the instance keeps the preview's state, the key stops being applied with no previewEnded and its tables drop at its last pin", async () => {
    const saved = await continuity("a");
    const candidate = await continuity("b");
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const spied = spies();
    const { key } = await apply(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1, helper: "b" });

    // The save is the candidate itself: its image is the one the key admitted, under its own id.
    const receipt = await h.host.activate(
      candidate.artifact.v,
      candidate.image,
      successorOf(candidate, saved),
    );
    expect(receipt).toMatchObject({
      releaseImageId: candidate.image.releaseImageId,
      execution: { kind: "updated" },
    });
    expect(ended).not.toHaveBeenCalled();
    expect(spied.executor().provisionalApplied(key)).toBe(false);
    expect(() => previewPinForHost(h.host, key)).toThrow(/not applied/u);
    // Q27: the same instance, with the state the preview's call wrote.
    expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
      visits: 2,
      helper: "b",
    });
    // Its pin holds the key's tables; they drop when it releases. The save's image keeps its own.
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
    pin.release();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    const after = imageTableKeysForHost(h.host);
    expect(after.entityMaps).not.toContain(key);
    expect(after.writeStages).toContain(candidate.image.releaseImageId);
    expect(spied.units().recordOfImage(key as never)).toBeUndefined();
    expect(spied.units().recordOfImage(candidate.image.releaseImageId)).toBe(candidate.recordId);
    expect(spied.executor().dispositionFor(key)).toBeUndefined();
    // The epoch ended with the commit: its abort is a no-op.
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
      visits: 3,
      helper: "b",
    });
  });
});

describe("ServerHost provisional image: the candidate's own decision", () => {
  const SOURCES = {
    "app/linked.tsx": ENTRY,
    "app/helper.tsx": helperOf("a"),
    "app/tools.tsx": TOOLS,
  };
  const PING = '"use esm";\nexport async function ping() { "use server"; return "pong"; }\n';

  const heldBy = (reason: string) => ({
    name: "ServerPreviewHeld",
    reason,
  });

  it("a candidate that changes a server package, a module route, an ESM module or a bridge is held with its reason, nothing built, and an applied preview stays applied", async () => {
    const saved = await continuity("a");
    const applied = await continuity("b");
    const held = {
      package: await publishedImage(SOURCES, NF_TEST_PROFILE, ["zod"]),
      route: await publishedImage({ ...SOURCES, "app/ping.tsx": PING }),
      "esm-module": await publishedImage({
        ...SOURCES,
        "app/tools.tsx": `${TOOLS}export const more = 1;\n`,
      }),
      // A first `karst/db` import adds `__karst/capabilities/db.js` beside the schema.
      bridge: await publishedImage({
        ...SOURCES,
        "app/tasks.tsx": TASKS("x"),
        "app/schema.ts": SCHEMA,
      }),
    };
    const h = await serving(saved);
    const before = tables(h, saved);
    // The server runs an ESM module (`tools`), so no provisional generation takes the package or
    // bridge difference either.
    for (const [reason, candidate] of Object.entries(held))
      await expect(apply(h, "e1", saved, candidate)).rejects.toMatchObject(heldBy(reason));
    expectSameTables(tables(h, saved), before);

    const { key } = await apply(h, "e1", saved, applied);
    const prepare = vi.spyOn(ModuleExecutor.prototype, "prepareProvisional");
    // Its own epoch's next prefix, or another epoch's candidate.
    for (const epoch of ["e1", "e2"])
      for (const [reason, candidate] of Object.entries(held))
        await expect(apply(h, epoch, saved, candidate)).rejects.toMatchObject(heldBy(reason));
    // Decided without the executor's prepare; the applied preview's key alone is held.
    expect(prepare).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
    const pin = previewPinForHost(h.host, key);
    try {
      expect(await call(h, key, applied.route("hit"))).toEqual({ visits: 1, helper: "b" });
    } finally {
      pin.release();
    }
  });

  it("a candidate that adds an HTTP entry is held http-entry and leaves an applied preview applied", async () => {
    const saved = await httpImage({ count: httpRoute("a") });
    const applied = await httpImage({ count: httpRoute("b") });
    const added = await httpImage({ count: httpRoute("a"), other: httpRoute("o") });
    const h = await serving(saved);
    await expect(apply(h, "e1", saved, added)).rejects.toMatchObject(heldBy("http-entry"));
    const { key } = await apply(h, "e1", saved, applied);
    await expect(apply(h, "e2", saved, added)).rejects.toMatchObject(heldBy("http-entry"));
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
  });

  it("a candidate with the saved record and server execution applies nothing; with a preview applied, of any epoch, it refuses preview-applied", async () => {
    const saved = await continuity("a");
    const same = await continuity("a");
    expect(same.recordId).toBe(saved.recordId);
    const h = await serving(saved);
    const before = tables(h, saved);
    await expect(
      h.host.applyPreview(binding("e1", saved), same.image, same.record),
    ).resolves.toBeUndefined();
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    expectSameTables(tables(h, saved), before);
    const { key } = await apply(h, "e1", saved, await continuity("b"));
    for (const epoch of ["e1", "e2"])
      await expect(
        h.host.applyPreview(binding(epoch, saved), same.image, same.record),
      ).rejects.toMatchObject(heldBy("preview-applied"));
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
  });
});

describe("a program call running when a server preview applies", () => {
  /** A program whose server entry writes one row and then waits `ms`. */
  const PROGRAM = `import { createMany } from "karst/db";
import { settle } from "../../app/tools";
export async function writeThenWait(ms: number) { "use server"; await createMany({ collection: "task", data: [{ title: "partial" }] }); await settle(ms); return "done"; }
`;
  const post = async (h: Harness, path: string, body: Uint8Array | string) => {
    const response = await fetch(`http://127.0.0.1:${String(h.port)}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : Buffer.from(body),
    });
    return (await response.json()) as Record<string, unknown>;
  };

  it("is cancelled at the apply's bound and its transaction rolls back: no row of it is committed", async () => {
    const sources = (tag: string) => ({
      "app/linked.tsx": ENTRY,
      "app/helper.tsx": helperOf(tag),
      "app/tools.tsx": TOOLS,
      "app/schema.ts": SCHEMA,
    });
    const saved = await publishedImage(sources("a"), SHORT_DRAIN);
    const candidate = await publishedImage(sources("b"), SHORT_DRAIN);
    const h = await serving(saved);
    const selected = await admitSelectedArtifactForServing({
      artifact: saved.artifact,
      authority: {
        releaseImageId: saved.image.releaseImageId,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    const program = await programServerSuccessor({
      selected,
      appFiles: Object.entries(sources("a")).map(([path, source]) => ({ path, source })),
      programPath: "karst-programs/tasks/Main.tsx",
      programSource: PROGRAM,
      live: [],
      programRevisionId: `mpr1_b3:${"a".repeat(32)}`,
    });
    expect(await post(h, "/__karst/program-server/activate", program.bytes)).toMatchObject({
      ok: true,
    });
    const running = post(
      h,
      "/__karst/program-server/invoke",
      JSON.stringify({
        activationId: program.binding.activationId,
        entryId: program.entries.get("writeThenWait")!,
        encodedArgs: (encodeTransportTuple([10_000]) as { encoded: string }).encoded,
      }),
    );
    await vi.waitFor(
      () => expect(h.statements.some((sql) => /^insert into "task"/iu.test(sql))).toBe(true),
      { timeout: 10_000, interval: 20 },
    );
    const written = h.statements.length;
    await apply(h, "e1", saved, candidate);
    expect(await running).toMatchObject({
      ok: false,
      error: {
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        repair: { params: { reason: "preview-in-progress", use: "program" } },
      },
    });
    // The call's transaction ends after its insert; the apply's own reads run in read-only
    // transactions of their own, which commit.
    let readOnly = false;
    const ends: string[] = [];
    for (const sql of h.statements.slice(written)) {
      if (/^begin\b.*\bread only\b/iu.test(sql)) readOnly = true;
      else if (/^(commit|rollback)\b/iu.test(sql)) {
        if (readOnly) readOnly = false;
        else ends.push(sql);
      }
    }
    expect(ends).toEqual(["rollback"]);
    await h.host.abortPreview("e1");
  }, 60_000);
});

describe("provisional generation on a saved image with no record", () => {
  /** `visits` is the generation's module state. */
  const COUNTER = `"use server";
let visits = 0;
export function hit() { visits += 1; return { visits }; }
`;

  const firstBinding = (epoch: string, saved: ClientImage): ServerHostPreviewBindingV1 => ({
    epoch,
    callId: `call-${epoch}`,
    basis: { recordId: null, releaseImageId: saved.image.releaseImageId },
  });

  const applyFirst = async (h: Harness, epoch: string, saved: ClientImage, candidate: Image) => {
    const applied = await h.host.applyPreview(
      firstBinding(epoch, saved),
      candidate.image,
      candidate.record,
    );
    if (applied === undefined || !("key" in applied)) throw new Error("nothing was applied");
    return applied;
  };

  const post = async (h: Harness, path: string, arg: unknown) => {
    const response = await fetch(`http://127.0.0.1:${String(h.port)}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(arg),
    });
    return { status: response.status, body: JSON.parse(await response.text()) as unknown };
  };

  /** Every work count from now until the case ends. */
  const countWork = (): string[] => {
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    return counted;
  };
  afterEach(() => {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  });

  /** A candidate whose record's initializer throws at its boot (KST_SERVER_MODULE_INIT_FAILED). */
  const THROWING = `"use server";
const boom = JSON.parse("not json");
export function hit() { return String(boom); }
`;

  it("an application request pinned while it is applied runs on the key", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved);
    const { key } = await applyFirst(h, "e1", saved, candidate);
    expect(key).toBe("preview:e1:1");
    expect(await post(h, "/app/linked.tsx/hit", null)).toEqual({
      status: 200,
      body: { ok: true, value: { visits: 1 } },
    });
    expect(await post(h, "/app/linked.tsx/hit", null)).toEqual({
      status: 200,
      body: { ok: true, value: { visits: 2 } },
    });
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("apply boots one generation on the ready spare, under the key alone", async () => {
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const saved = await clientImage();
      const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
      const h = await serving(saved, { spare: true });
      await vi.waitFor(() => expect(counted).toContain("server-host.spare.ready"), {
        timeout: 10_000,
      });
      const spied = spies();
      const { key } = await applyFirst(h, "e1", saved, candidate);
      expect(counted.filter((name) => name.startsWith("server-host.spare.taken."))).toEqual([
        "server-host.spare.taken.ready",
      ]);
      expect(counted).toContain("server-host.preview.generation.applied");
      expect(spied.executor().dispositionFor(key)).toMatchObject({ kind: "created" });
      // No release image, serving entry or record staging names it.
      expect(spied.units().latest()).toBeNull();
      expect(spied.units().recordOfImage(saved.image.releaseImageId)).toBeNull();
      expect(spied.units().recordOfImage(key as never)).toBe(candidate.recordId);
      expect(h.host.livePinSet()).toEqual({ current: saved.artifact.v, draining: [], policy: [] });
      expect(spied.executor().dispositionFor(candidate.image.releaseImageId)).toBeUndefined();
      expect(spied.executor().dispositionFor(saved.image.releaseImageId)).toBeUndefined();
      await h.host.abortPreview("e1");
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
  });

  it("under a pin of the key a query of the new collection reads [], and an action's data use refuses KST_PREVIEW_BLOCKS_DATA_ACCESS before any statement", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({
      "app/linked.tsx": TASKS("b"),
      "app/schema.ts": SCHEMA,
    });
    const h = await serving(saved);
    const { key } = await applyFirst(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    try {
      expect(await call(h, key, candidate.route("tag"))).toBe("b");
      let count = h.statements.length;
      const attempt = querySnapshotAttemptForHost(h.host, pin.releaseImageId)!;
      const read = await attempt.transactQuerySnapshotAttempt((ops) =>
        call(h, key, candidate.route("tasks"), [], {
          databaseQuery: ops.executeAuthorized as ModuleDatabaseQueryCall,
          query: "tasks",
        }),
      );
      expect(read.value).toBe("[]");
      const queried = h.statements.slice(count).map((sql) => sql.trim().toLowerCase());
      const view = queried.findIndex((sql) => sql.startsWith("create temp view"));
      expect(view).toBeGreaterThan(-1);
      expect(
        queried.findIndex((sql) => sql.startsWith("select") && /\btask\b/u.test(sql)),
      ).toBeGreaterThan(view);

      const application = h.host.operationServingAuthority().applicationTransactionFor!(
        pin.releaseImageId,
      )!;
      count = h.statements.length;
      await application.runner.transaction(async (transaction) => {
        const databaseQuery = stagedModuleDatabaseQuery({
          transaction,
          authority: application.runner.moduleAuthority!,
          projection: application.projection!,
          writeStage: { writeRowsIn: application.writeStage.writeRowsIn! },
        });
        await expect(
          call(h, key, candidate.route("tasks"), [], { databaseQuery }),
        ).rejects.toMatchObject({
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        });
      });
      expect(h.statements.slice(count).filter((sql) => /\b(task|savepoint)\b/iu.test(sql))).toEqual(
        [],
      );
    } finally {
      pin.release();
    }
    await h.host.abortPreview("e1");
  });

  it("abort disposes the generation: no version for the key, no generation directory", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved);
    const spied = spies();
    const counted = countWork();
    const { key } = await applyFirst(h, "e1", saved, candidate);
    // Booted without a spare: its directory is no image's, beside the spare's.
    const generations = join(root, TENANT, "module-executor-spare");
    expect(await readdir(generations)).toHaveLength(1);
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(spied.executor().dispositionFor(key)).toBeUndefined();
    expect(spied.executor().provisionalApplied(key)).toBe(false);
    expect(await readdir(generations)).toEqual([]);
    expect(await readdir(join(root, TENANT))).not.toContain(key);
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    // The saved image is untouched; the epoch's next apply boots again under the next key.
    expect(h.host.livePinSet()).toEqual({ current: saved.artifact.v, draining: [], policy: [] });
    const again = await applyFirst(h, "e1", saved, candidate);
    expect(again.key).toBe("preview:e1:2");
    expect(await call(h, again.key, candidate.route("hit"))).toEqual({ visits: 1 });
    await h.host.abortPreview("e1");
  });

  it("its epoch's next candidate the generation takes in place advances it under the next key; the previous key's pinned call refuses KST_SERVER_OPERATION_IDENTITY_REFUSED", async () => {
    const counted = countWork();
    const saved = await clientImage();
    const first = await publishedImage({ "app/linked.tsx": COUNTER });
    const second = await publishedImage({
      "app/linked.tsx": `${COUNTER}export function tag() { return "second"; }\n`,
    });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const spied = spies();
    const previous = (await applyFirst(h, "e1", saved, first)).key;
    expect(await call(h, previous, first.route("hit"))).toEqual({ visits: 1 });
    const pin = previewPinForHost(h.host, previous);
    const { key } = await applyFirst(h, "e1", saved, second);
    expect(key).toBe("preview:e1:2");
    expect(ended).not.toHaveBeenCalled();
    expect(counted).toContain("server-host.preview.generation.advanced");
    expect(counted).not.toContain("server-host.preview.generation.disposed");
    await expect(call(h, previous, first.route("hit"))).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
    });
    const instance = (image: string) =>
      (spied.executor().dispositionFor(image) as { instanceId?: string } | undefined)?.instanceId;
    expect(instance(key)).toBe(instance(previous));
    expect(spied.executor().provisionalApplied(previous)).toBe(false);
    expect(spied.executor().provisionalApplied(key)).toBe(true);
    pin.release();
    // The same instance: its module state is kept.
    expect(await call(h, key, second.route("hit"))).toEqual({ visits: 2 });
    expect(await call(h, key, second.route("tag"))).toBe("second");
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]));
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(instance(key)).toBeUndefined();
  });

  it("an ESM module, a module route, a strict record or no record holds with its reason and boots nothing", async () => {
    const saved = await clientImage();
    const held = {
      "esm-module": await continuity("b"),
      route: await publishedImage({
        "app/linked.tsx": COUNTER,
        "app/ping.tsx":
          '"use esm";\nexport async function ping() { "use server"; return "pong"; }\n',
      }),
      "strict-record": await publishedImage({
        "app/linked.tsx": `"use server";\nimport { helper } from "./helper";\nexport function hit() { return helper(); }\n`,
        "app/helper.tsx": '"use strict-profile";\nexport function helper() { return "s"; }\n',
      }),
    };
    const h = await serving(saved);
    const spied = spies();
    for (const [reason, candidate] of Object.entries(held))
      await expect(applyFirst(h, "e1", saved, candidate)).rejects.toMatchObject({
        name: "ServerPreviewHeld",
        reason,
      });
    // A candidate with no record holds before anything is admitted.
    const client = await clientImage();
    await expect(
      h.host.applyPreview(firstBinding("e1", saved), client.image, held.route.record),
    ).rejects.toMatchObject({ name: "ServerPreviewHeld", reason: "executor" });
    expect(spied.prepare).not.toHaveBeenCalled();
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]);
    expect(
      (await readdir(join(root, TENANT))).filter((name) => name.startsWith("preview:")),
    ).toEqual([]);
  });

  it("a host with no application database holds database-unprovisioned", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved, { applicationDatabase: false });
    const spied = spies();
    await expect(applyFirst(h, "e1", saved, candidate)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "database-unprovisioned",
    });
    // Nothing prepared, and the key's record hold released.
    expect(spied.prepare).not.toHaveBeenCalled();
    expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]);
  });

  it("a live query on it before any activation reads journal head 0 and scans by reads alone", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({
      "app/linked.tsx": TASKS("b"),
      "app/schema.ts": SCHEMA,
    });
    // A database no shape activation has run on: the boot DDL's tables only.
    const source = await openSqliteDatabaseSource({
      path: join(root, "app.sqlite"),
      projectInstanceId: "project-1",
      bootDdl: SQLITE_BOOT_DDL,
    });
    try {
      const journalTables = () =>
        source.port.readSnapshot(async (session) => {
          const { rows } = await session.execute({
            sql: "select name from sqlite_schema where name like 'karst_change%' order by name",
            params: [],
            result: "rows",
            rowMode: "object",
          });
          return rows;
        });
      expect(await journalTables()).toEqual([]);
      const h = await serving(saved, { sqlite: source.port });
      const { key } = await applyFirst(h, "e1", saved, candidate);
      const pin = previewPinForHost(h.host, key);
      try {
        const producer = querySnapshotProducerForHost(h.host, pin.releaseImageId)!;
        const head = await producer.initialize();
        expect(head.head).toEqual({
          streamId: PROJECT_CHANGE_JOURNAL_INCARNATION,
          position: "0",
        });
        const read = await querySnapshotAttemptForHost(
          h.host,
          pin.releaseImageId,
        )!.transactQuerySnapshotAttempt(async (ops) => {
          await ops.readHead();
          return await call(h, key, candidate.route("tasks"), [], {
            databaseQuery: ops.executeAuthorized as ModuleDatabaseQueryCall,
            query: "tasks",
          });
        });
        expect(read).toMatchObject({ value: "[]", head: head.head });
        const minted = producer.mint(
          {
            sessionId: "session",
            sessionIncarnation: 1,
            userId: null,
            userSessionId: null,
            callerRoles: null,
            releaseImageId: key,
            activationId: "activation",
            query: { versionId: "query", encodedArguments: "[]", scope: "scope" },
            generation: producer.nextGeneration(),
          } as unknown as Parameters<typeof producer.mint>[0],
          head.head,
          "tasks",
        );
        await expect(producer.scanBinding(minted.handle)).resolves.toMatchObject({
          outcome: "current",
        });
        // Nothing was written: the journal tables still do not exist.
        expect(await journalTables()).toEqual([]);
        // The save's activation creates the tables and initializes the journal; a later write's
        // fact takes the position after 0, where the binding's scan finds it.
        const projection = projectShape(candidate.artifact.entities ?? []);
        await createShapeDatabaseTransactionBinding(source.port, projection).bootstrap();
        await source.port.transaction(async (session) => {
          const physical = await createPhysicalDatabaseBinder(projection).bind(session);
          await physical.initializeChangeJournal(
            PROJECT_CHANGE_JOURNAL_ID,
            PROJECT_CHANGE_JOURNAL_INCARNATION,
          );
          await physical.appendChangeFacts(PROJECT_CHANGE_JOURNAL_ID, [{ kind: "scope-unknown" }]);
        });
        await expect(producer.scanBinding(minted.handle)).resolves.toMatchObject({
          outcome: "refresh",
        });
      } finally {
        pin.release();
      }
      await h.host.abortPreview("e1");
    } finally {
      for (const host of hosts.splice(0)) await host.close();
      source.close();
    }
  });

  it("a killed Worker raises previewEnded worker-lost and drops the key", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const created = vi.spyOn(Worker.prototype, "once");
    const { key } = await applyFirst(h, "e1", saved, candidate);
    const workers = created.mock.contexts.filter((context) => context instanceof Worker);
    expect(workers).toHaveLength(1);
    await (workers[0] as Worker).terminate();
    await vi.waitFor(() => expect(ended.mock.calls).toEqual([["e1", "worker-lost"]]));
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(() => previewPinForHost(h.host, key)).toThrow(/not applied/u);
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("a refused prepare disposes the generation it booted on the spare and asks for a spare again", async () => {
    const counted = countWork();
    const ready = () => counted.filter((name) => name === "server-host.spare.ready").length;
    const saved = await clientImage();
    const throwing = await publishedImage({ "app/linked.tsx": THROWING });
    const h = await serving(saved, { spare: true });
    await vi.waitFor(() => expect(ready()).toBe(1), { timeout: 10_000 });
    await expect(applyFirst(h, "e1", saved, throwing)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "initialization-threw",
    });
    expect(counted.filter((name) => name.startsWith("server-host.spare.taken."))).toEqual([
      "server-host.spare.taken.ready",
    ]);
    expect(counted).toContain("server-host.preview.generation.disposed");
    // Nothing else asks for one: no apply, activation or end ran after the discard.
    await vi.waitFor(() => expect(ready()).toBe(2), { timeout: 10_000 });
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
  });

  it("a later candidate whose in-place apply throws refuses initialization-threw; the generation stays applied under its key with its state", async () => {
    const saved = await clientImage();
    const first = await publishedImage({ "app/linked.tsx": COUNTER });
    const throwing = await publishedImage({ "app/linked.tsx": THROWING });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const previous = (await applyFirst(h, "e1", saved, first)).key;
    expect(await call(h, previous, first.route("hit"))).toEqual({ visits: 1 });
    await expect(applyFirst(h, "e1", saved, throwing)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "initialization-threw",
    });
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await vi.waitFor(() =>
      expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([previous]),
    );
    expect(await call(h, previous, first.route("hit"))).toEqual({ visits: 2 });
    expect(ended).not.toHaveBeenCalled();
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  it("a replace whose candidate is refused boots the previous candidate again under the next key", async () => {
    const saved = await clientImage();
    // A changed class the instance cannot take in place: the replace boots it, and its
    // initializer throws.
    const first = await publishedImage({
      "app/linked.tsx": `${COUNTER}class Box { n = 0; }\nexport function box() { return new Box().n; }\n`,
    });
    const throwing = await publishedImage({
      "app/linked.tsx": `${THROWING}class Box { n = 1; }\nexport function box() { return new Box().n; }\n`,
    });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const spied = spies();
    const previous = (await applyFirst(h, "e1", saved, first)).key;
    expect(await call(h, previous, first.route("hit"))).toEqual({ visits: 1 });
    const instance = (image: string) =>
      (spied.executor().dispositionFor(image) as { instanceId?: string } | undefined)?.instanceId;
    const previousInstance = instance(previous);
    await expect(applyFirst(h, "e1", saved, throwing)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "initialization-threw",
    });
    // Key 2 was the refused candidate's; the first boots again under key 3, its state fresh.
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await vi.waitFor(() =>
      expect(imageTableKeysForHost(h.host).provisionalImages).toEqual(["preview:e1:3"]),
    );
    expect(spied.executor().provisionalApplied("preview:e1:3")).toBe(true);
    expect(instance("preview:e1:3")).toBeDefined();
    expect(instance("preview:e1:3")).not.toBe(previousInstance);
    expect(await call(h, "preview:e1:3", first.route("hit"))).toEqual({ visits: 1 });
    expect(ended).not.toHaveBeenCalled();
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
  });

  /**
   * Holds each provisional prepare's answer until `release()`: `prepared` resolves once one has
   * prepared, so an activation or a Worker's death falls between its prepare and its apply.
   */
  const holdPrepared = () => {
    const prepare = ModuleExecutor.prototype.prepareProvisional;
    let resolvePrepared!: () => void;
    const prepared = new Promise<void>((resolve) => {
      resolvePrepared = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(ModuleExecutor.prototype, "prepareProvisional").mockImplementation(async function (
      this: ModuleExecutor,
      input,
    ) {
      const answer = await prepare.call(this, input);
      resolvePrepared();
      await gate;
      return answer;
    });
    return { prepared, release };
  };

  it("an activation supersedes a prepared generation: its apply refuses predecessor-busy and the save boots its own", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const held = holdPrepared();
    const applying = applyFirst(h, "e1", saved, candidate).then(
      () => undefined,
      (error: unknown) => error,
    );
    await held.prepared;
    const counted = countWork();
    // Equal to the candidate: a generation is adopted only once applied.
    const receipt = await h.host.activate(candidate.artifact.v);
    expect(receipt).toMatchObject({ execution: { kind: "created" } });
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(counted).not.toContain("server-host.preview.generation.adopted");
    held.release();
    expect(await applying).toMatchObject({
      name: "ServerPreviewHeld",
      reason: "not-in-place",
      detail: "predecessor-busy",
    });
    expect(ended).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(await readdir(join(root, TENANT, "module-executor-spare"))).toEqual([]);
    expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
      visits: 1,
    });
  });

  it("an activation supersedes a prepared advance: its apply refuses predecessor-busy and the save updates the generation under its key", async () => {
    const saved = await clientImage();
    const first = await publishedImage({ "app/linked.tsx": COUNTER });
    const second = await publishedImage({
      "app/linked.tsx": `${COUNTER}export function tag() { return "second"; }\n`,
    });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await applyFirst(h, "e1", saved, first);
    expect(await call(h, key, first.route("hit"))).toEqual({ visits: 1 });
    const held = holdPrepared();
    const applying = applyFirst(h, "e1", saved, second).then(
      () => undefined,
      (error: unknown) => error,
    );
    await held.prepared;
    const counted = countWork();
    const receipt = await h.host.activate(second.artifact.v);
    expect(receipt).toMatchObject({ execution: { kind: "updated" } });
    expect(counted).toContain("server-host.preview.generation.updated");
    expect(counted).not.toContain("server-host.preview.generation.advanced");
    held.release();
    expect(await applying).toMatchObject({ name: "ServerPreviewHeld" });
    expect(JSON.stringify(await applying)).toContain("predecessor-busy");
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    // The preview's instance, with its state.
    expect(await call(h, second.image.releaseImageId, second.route("hit"))).toEqual({
      visits: 2,
    });
  });

  it("a Worker that dies between prepare and apply refuses the apply generation-lost", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const created = vi.spyOn(Worker.prototype, "once");
    const held = holdPrepared();
    const applying = applyFirst(h, "e1", saved, candidate).then(
      () => undefined,
      (error: unknown) => error,
    );
    await held.prepared;
    const workers = created.mock.contexts.filter((context) => context instanceof Worker);
    expect(workers).toHaveLength(1);
    const counted = countWork();
    await (workers[0] as Worker).terminate();
    // Its crash retirement removes its directory.
    await vi.waitFor(async () =>
      expect(await readdir(join(root, TENANT, "module-executor-spare"))).toEqual([]),
    );
    held.release();
    expect(await applying).toMatchObject({
      name: "ServerPreviewHeld",
      reason: "not-in-place",
      detail: "generation-lost",
    });
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(ended).not.toHaveBeenCalled();
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    vi.mocked(ModuleExecutor.prototype.prepareProvisional).mockRestore();
    // The epoch's next apply boots again.
    const { key } = await applyFirst(h, "e1", saved, candidate);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
    await h.host.abortPreview("e1");
  });

  describe("commit when equal", () => {
    it("an equal save adopts the generation: nothing booted, its module state kept, the key drops at its last pin, no previewEnded", async () => {
      const counted = countWork();
      const ready = () => counted.filter((name) => name === "server-host.spare.ready").length;
      const saved = await clientImage();
      const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
      const h = await serving(saved, { spare: true });
      await vi.waitFor(() => expect(ready()).toBe(1), { timeout: 10_000 });
      const ended = vi.fn();
      h.host.onPreviewEnded(ended);
      const spied = spies();
      const { key } = await applyFirst(h, "e1", saved, candidate);
      // The spare it took boots again: a save that booted would take it.
      await vi.waitFor(() => expect(ready()).toBe(2), { timeout: 10_000 });
      expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
      const pin = previewPinForHost(h.host, key);
      const instance = (image: string) =>
        (spied.executor().dispositionFor(image) as { instanceId?: string } | undefined)?.instanceId;
      const previewInstance = instance(key);
      const before = counted.length;

      const receipt = await h.host.activate(candidate.artifact.v);
      const during = counted.slice(before);
      expect(receipt).toMatchObject({
        releaseImageId: candidate.image.releaseImageId,
        execution: { kind: "reused", instanceId: previewInstance },
      });
      expect(during.filter((name) => name.startsWith("server-host.spare.taken."))).toEqual([]);
      expect(during).toContain("server-host.preview.generation.adopted");
      expect(during).not.toContain("server-host.preview.generation.disposed");
      expect(instance(candidate.image.releaseImageId)).toBe(previewInstance);
      expect(spied.units().recordOfImage(candidate.image.releaseImageId)).toBe(candidate.recordId);
      expect(h.host.livePinSet().current).toBe(candidate.artifact.v);
      expect(ended).not.toHaveBeenCalled();
      expect(h.host.appliedPreviewEpoch()).toBeUndefined();
      expect(spied.executor().provisionalApplied(key)).toBe(false);
      expect(() => previewPinForHost(h.host, key)).toThrow(/not applied/u);
      // The module cell the preview's call wrote keeps its value.
      expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
        visits: 2,
      });
      // The key's calls run on the same instance until its last pin releases; then it drops.
      expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 3 });
      expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([key]);
      pin.release();
      await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
      expect(spied.executor().dispositionFor(key)).toBeUndefined();
      expect(spied.units().recordOfImage(key as never)).toBeUndefined();
      expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
        visits: 4,
      });
      // The epoch ended with the commit: its abort is a no-op.
      await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
      expect(instance(candidate.image.releaseImageId)).toBe(previewInstance);
    });

    it("on a host that attached its database, an equal save's image reads through its own binding, not the key's preview views", async () => {
      const saved = await clientImage();
      const candidate = await publishedImage({
        "app/linked.tsx": TASKS("b"),
        "app/schema.ts": SCHEMA,
      });
      const h = await serving(saved, { unprovisioned: true });
      const source = await openSqliteDatabaseSource({
        path: join(root, "app.sqlite"),
        projectInstanceId: "project-1",
        bootDdl: SQLITE_BOOT_DDL,
        lazy: true,
      });
      try {
        h.host.attachDatabase({
          applicationDatabasePort: source.port,
          storageDatabase: source.hostPort,
          storageReadClient: storageStatementReadClient(source.hostPort),
          ...(await localStorageConfiguration(root)),
          databaseEngine: "sqlite",
        });
        const spied = spies();
        const { key } = await applyFirst(h, "e1", saved, candidate);
        const readTasks = async (releaseImageId: string) =>
          (
            await querySnapshotAttemptForHost(
              h.host,
              releaseImageId as never,
            )!.transactQuerySnapshotAttempt(async (ops) => {
              await ops.readHead();
              return await call(h, releaseImageId, candidate.route("tasks"), [], {
                databaseQuery: ops.executeAuthorized as ModuleDatabaseQueryCall,
                query: "tasks",
              });
            })
          ).value;
        const pin = previewPinForHost(h.host, key);
        try {
          // The preview reads its collection through temporary views: no table exists yet.
          expect(await readTasks(pin.releaseImageId)).toBe("[]");
          const receipt = await h.host.activate(candidate.artifact.v);
          expect(receipt).toMatchObject({ execution: { kind: "reused" } });
          expect(spied.executor().provisionalApplied(key)).toBe(false);
          // The save's shape activation creates the table; a row written there is the saved
          // image's to read, while the key's pin still holds its preview binding.
          const projection = projectShape(candidate.artifact.entities ?? []);
          await createShapeDatabaseTransactionBinding(source.port, projection).bootstrap();
          await source.port.transaction(async (session) => {
            const physical = await createPhysicalDatabaseBinder(projection).bind(session);
            await physical.initializeChangeJournal(
              PROJECT_CHANGE_JOURNAL_ID,
              PROJECT_CHANGE_JOURNAL_INCARNATION,
            );
          });
          await source.port.transaction((session) =>
            session.execute({
              sql: "insert into task (id, title) values (?, ?)",
              params: ["00000000-0000-8000-8000-000000000001", "saved"],
              result: "affected-rows",
            }),
          );
          const image = candidate.image.releaseImageId;
          expect(querySnapshotProducerForHost(h.host, image)).toBeDefined();
          expect(querySnapshotProducerForHost(h.host, image)).not.toBe(
            querySnapshotProducerForHost(h.host, pin.releaseImageId),
          );
          expect(JSON.parse((await readTasks(image)) as string)).toEqual([
            { id: "00000000-0000-8000-8000-000000000001", title: "saved" },
          ]);
        } finally {
          pin.release();
        }
        await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
        expect(JSON.parse((await readTasks(candidate.image.releaseImageId)) as string)).toEqual([
          { id: "00000000-0000-8000-8000-000000000001", title: "saved" },
        ]);
      } finally {
        for (const host of hosts.splice(0)) await host.close();
        source.close();
      }
    });

    it("a save the generation cannot take in place disposes it first (previewEnded activation, commit-refused.record) and serves its own generation", async () => {
      const counted = countWork();
      const saved = await clientImage();
      const boxed = (n: number) =>
        `${COUNTER}class Box { n = ${String(n)}; }\nexport function box() { return new Box().n; }\n`;
      const candidate = await publishedImage({ "app/linked.tsx": boxed(0) });
      // A changed class never updates in place (`class-changed`).
      const save = await publishedImage({
        "app/linked.tsx": `${boxed(1)}export function tag() { return "save"; }\n`,
      });
      const h = await serving(saved);
      const ended = vi.fn();
      h.host.onPreviewEnded(ended);
      const spied = spies();
      const { key } = await applyFirst(h, "e1", saved, candidate);
      expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
      const instance = (image: string) =>
        (spied.executor().dispositionFor(image) as { instanceId?: string } | undefined)?.instanceId;
      const previewInstance = instance(key);

      const receipt = await h.host.activate(save.artifact.v);
      expect(receipt).toMatchObject({ execution: { kind: "created" } });
      expect(ended.mock.calls).toEqual([["e1", "activation"]]);
      expect(counted).toContain("server-host.preview.commit-refused.record");
      expect(counted).toContain("server-host.preview.generation.disposed");
      expect(counted).not.toContain("server-host.preview.generation.adopted");
      expect(h.host.appliedPreviewEpoch()).toBeUndefined();
      await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
      expect(instance(save.image.releaseImageId)).not.toBe(previewInstance);
      expect(await readdir(join(root, TENANT, "module-executor-spare"))).toEqual([]);
      // Its own generation: its module state starts fresh.
      expect(await call(h, save.image.releaseImageId, save.route("hit"))).toEqual({ visits: 1 });
      expect(await call(h, save.image.releaseImageId, save.route("tag"))).toBe("save");
    });

    it("a client-only save disposes it first, and the next apply over the new image applies", async () => {
      const counted = countWork();
      const saved = await clientImage();
      const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
      const save = await clientImage();
      const h = await serving(saved);
      const ended = vi.fn();
      h.host.onPreviewEnded(ended);
      const spied = spies();
      const { key } = await applyFirst(h, "e1", saved, candidate);
      const receipt = await h.host.activate(save.artifact.v);
      expect(receipt).toMatchObject({ execution: { kind: "none" } });
      expect(ended.mock.calls).toEqual([["e1", "activation"]]);
      expect(counted).toContain("server-host.preview.commit-refused.record");
      expect(h.host.appliedPreviewEpoch()).toBeUndefined();
      expect(spied.executor().provisionalApplied(key)).toBe(false);
      await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
      const next = await applyFirst(h, "e2", save, candidate);
      expect(await call(h, next.key, candidate.route("hit"))).toEqual({ visits: 1 });
      await h.host.abortPreview("e2");
    });

    it("early preparation while it is applied boots nothing", async () => {
      const counted = countWork();
      const saved = await clientImage();
      const candidate = await publishedImage({ "app/linked.tsx": COUNTER });
      const other = await publishedImage({
        "app/linked.tsx": `${COUNTER}export function tag() { return "other"; }\n`,
      });
      const h = await serving(saved);
      await applyFirst(h, "e1", saved, candidate);
      const workers = vi.spyOn(Worker.prototype, "once");
      const equal = await h.host.prepareEarly(candidate.image, undefined, candidate.record);
      const unequal = await h.host.prepareEarly(other.image, undefined, other.record);
      expect(equal.execution).toBeUndefined();
      expect(unequal.execution).toBeUndefined();
      expect(counted).toContain("server-host.early.commit-pending");
      expect(counted).toContain("server-host.early.skipped.provisional");
      expect(workers.mock.contexts.filter((context) => context instanceof Worker)).toEqual([]);
      await equal.discard("test");
      await unequal.discard("test");
      expect(h.host.appliedPreviewEpoch()).toBe("e1");
      await h.host.abortPreview("e1");
    });
  });
});

describe("provisional generation over a saved record", () => {
  /** The saved server: one interpreted module whose `visits` is the instance's state. */
  const COUNTER = `"use server";
let visits = 0;
export function hit() { visits += 1; return { visits }; }
`;
  /** A first collection beside it: a first `karst/db` import adds the bridge and schema modules. */
  const FIRST_COLLECTION = { "app/tasks.tsx": TASKS("b"), "app/schema.ts": SCHEMA };
  const firstCollection = (linked = COUNTER) =>
    publishedImage({ "app/linked.tsx": linked, ...FIRST_COLLECTION });
  const TAGGED = `${COUNTER}export function tag2() { return "save"; }\n`;
  /** A class whose change never updates in place (`class-changed`). */
  const BOXED = (n: number) =>
    `${COUNTER}class Box { n = ${String(n)}; }\nexport function box() { return new Box().n; }\n`;

  const countWork = (): string[] => {
    const counted: string[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string) => counted.push(name),
      span: () => undefined,
      mark: () => undefined,
    };
    return counted;
  };
  afterEach(() => {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  });

  /** The executor and unit store of the next host, captured from its first activation. */
  const capture = () => {
    const prepare = vi.spyOn(ModuleExecutor.prototype, "prepareVersion");
    const record = vi.spyOn(InterpretedUnitStore.prototype, "bind");
    return {
      executor: () => prepare.mock.contexts[0] as ModuleExecutor,
      units: () => record.mock.contexts[0] as InterpretedUnitStore,
      restore: () => {
        prepare.mockRestore();
        record.mockRestore();
      },
    };
  };
  const instanceOf = (spied: ReturnType<typeof capture>, image: string) =>
    (spied.executor().dispositionFor(image) as { instanceId?: string } | undefined)?.instanceId;

  /** The reset the cold save of `save` over `saved` reports. */
  const resetOf = (saved: Image, save: Image) => ({
    code: "KST_SERVER_STATE_RESET",
    reason: "execution-image-changed",
    repair: {
      params: {
        reason: "execution-image-changed",
        previousRecordId: saved.recordId,
        nextRecordId: save.recordId,
      },
    },
  });

  /** Reads the `task` collection under `releaseImageId` through a query snapshot attempt. */
  const readTasks = async (h: Harness, releaseImageId: string, image: Image) =>
    (
      await querySnapshotAttemptForHost(
        h.host,
        releaseImageId as never,
      )!.transactQuerySnapshotAttempt((ops) =>
        call(h, releaseImageId, image.route("tasks"), [], {
          databaseQuery: ops.executeAuthorized as ModuleDatabaseQueryCall,
          query: "tasks",
        }),
      )
    ).value;

  it("a first collection previews on a generation booted under the key; an abort leaves the saved generation's cell and pins unchanged", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const candidate = await firstCollection();
    const spied = capture();
    const h = await serving(saved);
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({ visits: 1 });
    const savedInstance = instanceOf(spied, saved.image.releaseImageId);
    const pins = h.host.livePinSet();
    const before = tables(h, saved);

    const { key } = await apply(h, "e1", saved, candidate);
    expect(counted).toContain("server-host.preview.generation.applied");
    expect(counted).not.toContain("server-host.preview.refused.bridge");
    expect(spied.executor().dispositionFor(key)).toMatchObject({ kind: "created" });
    expect(instanceOf(spied, key)).not.toBe(savedInstance);
    // Its own cell, and the new collection through the key's preview views.
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
    const pin = previewPinForHost(h.host, key);
    try {
      expect(await readTasks(h, pin.releaseImageId, candidate)).toBe("[]");
    } finally {
      pin.release();
    }

    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(spied.executor().dispositionFor(key)).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expectSameTables(tables(h, saved), before);
    expect(h.host.livePinSet()).toEqual(pins);
    expect(instanceOf(spied, saved.image.releaseImageId)).toBe(savedInstance);
    expect(await call(h, saved.image.releaseImageId, saved.route("hit"))).toEqual({ visits: 2 });
  });

  it("an equal save adopts it (reused) with the saved record's KST_SERVER_STATE_RESET reset, and the saved generation retires", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const candidate = await firstCollection();
    const spied = capture();
    const h = await serving(saved);
    const savedInstance = instanceOf(spied, saved.image.releaseImageId);
    const { key } = await apply(h, "e1", saved, candidate);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
    const previewInstance = instanceOf(spied, key);

    const receipt = await h.host.activate(candidate.artifact.v);
    expect(receipt).toMatchObject({
      execution: {
        kind: "reused",
        instanceId: previewInstance,
        stateReset: resetOf(saved, candidate),
      },
    });
    expect(counted).toContain("server-host.preview.committed");
    expect(counted).toContain("server-host.preview.generation.adopted");
    expect(counted).toContain("server-host.interpreted-update.state-reset");
    // What the preview's call wrote is kept (ruling 8).
    expect(await call(h, candidate.image.releaseImageId, candidate.route("hit"))).toEqual({
      visits: 2,
    });
    await vi.waitFor(() =>
      expect(spied.executor().dispositionFor(saved.image.releaseImageId)).toBeUndefined(),
    );
    expect(instanceOf(spied, candidate.image.releaseImageId)).not.toBe(savedInstance);
  });

  it("a save with another record of the same sei1 updates it in place (updated): no spare taken, the key's calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED, the reset reported, the saved generation retires", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const candidate = await firstCollection();
    const save = await firstCollection(TAGGED);
    const spied = capture();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1 });
    const previewInstance = instanceOf(spied, key);
    const pin = previewPinForHost(h.host, key);
    const before = counted.length;

    const receipt = await h.host.activate(save.artifact.v);
    const during = counted.slice(before);
    expect(receipt).toMatchObject({
      execution: { kind: "updated", instanceId: previewInstance, stateReset: resetOf(saved, save) },
    });
    expect(during.filter((name) => name.startsWith("server-host.spare.taken."))).toEqual([]);
    expect(during).toContain("server-host.preview.committed");
    expect(during).toContain("server-host.preview.generation.updated");
    expect(during).not.toContain("server-host.preview.generation.disposed");
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    expect(spied.executor().provisionalApplied(key)).toBe(false);
    await expect(call(h, key, candidate.route("hit"))).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
    });
    pin.release();
    expect(await call(h, save.image.releaseImageId, save.route("hit"))).toEqual({ visits: 2 });
    expect(await call(h, save.image.releaseImageId, save.route("tag2"))).toBe("save");
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    await vi.waitFor(() =>
      expect(spied.executor().dispositionFor(saved.image.releaseImageId)).toBeUndefined(),
    );
    expect(instanceOf(spied, save.image.releaseImageId)).toBe(previewInstance);
  });

  it("a save its instance cannot take in place disposes it first and boots, reporting the saved record's reset", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const candidate = await firstCollection(BOXED(0));
    const save = await firstCollection(`${COUNTER}export class Marker {}\n`);
    const spied = capture();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    const previewInstance = instanceOf(spied, key);

    const receipt = await h.host.activate(save.artifact.v);
    expect(receipt).toMatchObject({
      execution: { kind: "created", stateReset: resetOf(saved, save) },
    });
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    expect(counted).toContain("server-host.preview.commit-refused.record");
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(counted).not.toContain("server-host.preview.committed");
    expect(instanceOf(spied, save.image.releaseImageId)).not.toBe(previewInstance);
    expect(await call(h, save.image.releaseImageId, save.route("hit"))).toEqual({ visits: 1 });
  });

  /** A call that settles after `ms`, outlasting a SHORT_DRAIN drain. */
  const SLOW = `${COUNTER}export function slow(ms: number) { const end = Date.now() + ms; while (Date.now() < end) {} visits += 1; return { visits }; }\n`;
  /** SHORT_DRAIN, with fuel for a call that spins until its time is up. */
  const SPINNING = {
    ...SHORT_DRAIN,
    invocationResources: { ...SHORT_DRAIN.invocationResources, fuel: 1_000_000_000 },
  };
  const slowImages = async () => {
    const saved = await publishedImage({ "app/linked.tsx": SLOW }, SPINNING);
    const candidate = await publishedImage(
      { "app/linked.tsx": SLOW, ...FIRST_COLLECTION },
      SPINNING,
    );
    const next = await publishedImage(
      {
        "app/linked.tsx": `${SLOW}export function tag2() { return "save"; }\n`,
        ...FIRST_COLLECTION,
      },
      SPINNING,
    );
    return { saved, candidate, next };
  };
  /**
   * A call of `slow` on `key` that starts once the executor's next `method` has prepared, so its
   * apply or publish (not the prepare, which the busy Worker would wait for) meets it running.
   */
  const slowBetween = (
    method: "prepareProvisional" | "prepareVersion",
    h: Harness,
    key: string,
    image: Image,
  ) => {
    let started!: (call: Promise<unknown>) => void;
    const suspended = new Promise<Promise<unknown>>((resolve) => {
      started = resolve;
    });
    const original = ModuleExecutor.prototype[method] as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(ModuleExecutor.prototype, method).mockImplementationOnce(async function (
      this: ModuleExecutor,
      ...args: unknown[]
    ) {
      const answer = await original.apply(this, args);
      started(call(h, key, image.route("slow"), [900]).catch((error: unknown) => error));
      await new Promise((resolve) => setTimeout(resolve, 50));
      return answer;
    } as never);
    return suspended.then((running) => running);
  };

  it("an advance whose drain times out refuses drain-timeout; the generation stays applied under its key with its state", async () => {
    const counted = countWork();
    const { saved, candidate, next } = await slowImages();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    const pin = previewPinForHost(h.host, key);
    const suspended = slowBetween("prepareProvisional", h, key, candidate);
    await expect(apply(h, "e1", saved, next)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "drain-timeout",
    });
    expect(counted).toContain("server-host.interpreted-update.drain-timeout");
    expect(counted).not.toContain("server-host.preview.generation.advanced");
    await expect(suspended).resolves.toEqual({ visits: 1 });
    pin.release();
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 2 });
    expect(ended).not.toHaveBeenCalled();
  });

  it("a save whose in-place update of the generation times out disposes it and boots, reporting the saved record's reset", async () => {
    const counted = countWork();
    const { saved, candidate, next } = await slowImages();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    const suspended = slowBetween("prepareVersion", h, key, candidate);
    const receipt = await h.host.activate(next.artifact.v);
    expect(receipt).toMatchObject({
      execution: { kind: "created", stateReset: resetOf(saved, next) },
    });
    expect(counted).toContain("server-host.interpreted-update.drain-timeout");
    expect(counted).toContain("server-host.preview.commit.fallback");
    expect(counted).toContain("server-host.preview.generation.disposed");
    expect(counted).not.toContain("server-host.preview.committed");
    expect(ended.mock.calls).toEqual([["e1", "activation"]]);
    await suspended;
    expect(await call(h, next.image.releaseImageId, next.route("hit"))).toEqual({ visits: 1 });
  });

  it("a save whose in-place prepare on the generation throws disposes it and boots", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const candidate = await firstCollection();
    const save = await firstCollection(TAGGED);
    // Installed before any Worker starts: a control port may bind its post at adoption.
    const post = MessagePort.prototype.postMessage;
    let fail = false;
    const failing = vi.spyOn(MessagePort.prototype, "postMessage").mockImplementation(function (
      this: MessagePort,
      message: unknown,
      transferList?: Parameters<MessagePort["postMessage"]>[1],
    ) {
      const posted = message as { type?: unknown; mode?: unknown } | null;
      if (fail && posted?.type === "interpreted-install" && posted.mode === "update")
        throw new Error("the generation's Worker failed the prepare");
      post.call(this, message, transferList);
    });
    let receipt;
    try {
      const h = await serving(saved);
      await apply(h, "e1", saved, candidate);
      fail = true;
      receipt = await h.host.activate(save.artifact.v);
      fail = false;
      expect(await call(h, save.image.releaseImageId, save.route("tag2"))).toBe("save");
    } finally {
      failing.mockRestore();
    }
    expect(receipt).toMatchObject({
      execution: { kind: "created", stateReset: resetOf(saved, save) },
    });
    expect(counted).toContain("server-host.preview.commit.prepare-threw");
    expect(counted).toContain("server-host.preview.commit-refused.record");
    expect(counted).toContain("server-host.preview.generation.disposed");
  });

  it.each([
    ["reused", false],
    ["updated", true],
  ] as const)(
    "warm = cold (%s): the save runs the sei1, record, routes, query rows, unwritten cell and reset of its cold save",
    async (kind, tagged) => {
      const saved = await publishedImage({ "app/linked.tsx": COUNTER });
      const candidate = await firstCollection();
      const save = tagged ? await firstCollection(TAGGED) : candidate;
      const observe = async (warm: boolean) => {
        const spied = capture();
        const h = await serving(saved);
        if (warm) await apply(h, "e1", saved, candidate);
        const receipt = await h.host.activate(save.artifact.v);
        const image = save.image.releaseImageId;
        const execution = receipt.execution as {
          kind: string;
          serverExecutionImageId: string;
          stateReset?: { reason: string; repair: { params: Record<string, string> } };
        };
        const reset = execution.stateReset;
        const observed = {
          kind: execution.kind,
          serverExecutionImageId: execution.serverExecutionImageId,
          stateReset: reset && [
            reset.reason,
            reset.repair.params.previousRecordId,
            reset.repair.params.nextRecordId,
            // The cold detail adds why its save took no schema revision.
            reset.repair.params.detail!.split(";")[0],
          ],
          record: spied.units().recordOfImage(image),
          tag: await call(h, image, save.route("tag")),
          rows: await readTasks(h, image, save),
          cell: await call(h, image, save.route("hit")),
        };
        spied.restore();
        return observed;
      };
      const cold = await observe(false);
      const warm = await observe(true);
      expect(cold.kind).toBe("created");
      expect(warm.kind).toBe(kind);
      expect({ ...warm, kind: undefined }).toEqual({ ...cold, kind: undefined });
      expect(cold.stateReset).toEqual([
        "execution-image-changed",
        saved.recordId,
        save.recordId,
        expect.stringMatching(/^server execution /),
      ]);
      expect(cold.cell).toEqual({ visits: 1 });
      expect(cold.record).toBe(save.recordId);
    },
  );

  it("S2b: later server-changing prefixes advance the generation in place (update, then schema), and the save adopts it", async () => {
    const counted = countWork();
    const saved = await publishedImage({ "app/linked.tsx": COUNTER });
    const first = await firstCollection();
    const second = await firstCollection(TAGGED);
    const third = await publishedImage({
      "app/linked.tsx": TAGGED,
      "app/tasks.tsx": TASKS("b"),
      "app/schema.ts":
        'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" }, done: { type: "boolean" } });\n',
    });
    const spied = capture();
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const one = (await apply(h, "e1", saved, first)).key;
    expect(await call(h, one, first.route("hit"))).toEqual({ visits: 1 });
    const instance = instanceOf(spied, one);
    const two = (await apply(h, "e1", saved, second)).key;
    expect(two).toBe("preview:e1:2");
    expect(instanceOf(spied, two)).toBe(instance);
    expect(await call(h, two, second.route("hit"))).toEqual({ visits: 2 });
    expect(third.artifact.serverRecordId).not.toBe(second.recordId);
    const three = (await apply(h, "e1", saved, third)).key;
    expect(instanceOf(spied, three)).toBe(instance);
    expect(await call(h, three, third.route("hit"))).toEqual({ visits: 3 });
    expect(counted.filter((name) => name === "server-host.preview.generation.advanced")).toEqual([
      "server-host.preview.generation.advanced",
      "server-host.preview.generation.advanced",
    ]);
    expect(counted).toContain("server-host.schema-update.applied");
    expect(counted).not.toContain("server-host.preview.generation.disposed");
    expect(ended).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([three]),
    );

    const receipt = await h.host.activate(third.artifact.v);
    expect(receipt).toMatchObject({
      execution: { kind: "reused", instanceId: instance, stateReset: resetOf(saved, third) },
    });
    expect(await call(h, third.image.releaseImageId, third.route("hit"))).toEqual({ visits: 4 });
  });
});

describe("ServerHost environment apply", () => {
  const NAME = "KARST_HOST_ENV_APPLY";
  /** `env` reads the name through the interpreted `process.env` row and from an ESM module. */
  const ENV = {
    "app/env.tsx": `"use server";
import { esmEnv } from "./envtools";
export function env() { return { row: process.env.${NAME} ?? null, esm: esmEnv() }; }
`,
    "app/envtools.tsx": `"use esm";
export function esmEnv() { return process.env.${NAME} ?? null; }
`,
  };
  const envImage = (helper: string, extra: Readonly<Record<string, string>> = {}) =>
    publishedImage({
      "app/linked.tsx": ENTRY,
      "app/helper.tsx": helperOf(helper),
      "app/tools.tsx": TOOLS,
      ...ENV,
      ...extra,
    });
  const instanceOf = (h: Harness) => {
    const execution = h.host.currentActivationReceipt()?.execution;
    if (execution === undefined || execution.kind === "none") throw new Error("no generation");
    return execution.instanceId;
  };
  /** A module whose ESM top level writes {@link BOOT_LINE} to the Worker's stderr at each boot. */
  const BOOT_LINE = "host-env-apply-boot";
  const BOOT = {
    "app/boot.tsx": `"use server";
import { booted } from "./boottools";
export function boot() { return booted; }
`,
    "app/boottools.tsx": `"use esm";
console.error("${BOOT_LINE}");
export const booted = true;
`,
  };
  /** The line an interpreted function writes to its Worker's stderr at each call. */
  const SERVED_LINE = "host-env-apply-served";
  /**
   * Everything written to the console or this process's output streams while `run` executes, by
   * this thread and by the Worker `run` boots or keeps. A Worker's output reaches this process's
   * streams asynchronously, in order: the capture ends once that Worker's `last` line has arrived
   * (its {@link BOOT_LINE} when `run` boots one), so with everything a Worker wrote before it.
   */
  const logged = async <T>(run: () => Promise<T>, last = BOOT_LINE) => {
    const text: string[] = [];
    const note = (...values: unknown[]) => {
      text.push(
        values
          .map((value) => (value instanceof Error ? `${value.stack}` : String(value)))
          .join(" "),
      );
    };
    const spied = [
      ...(["error", "warn", "log", "info"] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(note),
      ),
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (note(chunk), true)),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (note(chunk), true)),
    ];
    try {
      const value = await run();
      await vi.waitFor(() => expect(text.join("\n")).toContain(last));
      return { value, text: () => text.join("\n") };
    } finally {
      for (const spy of spied) spy.mockRestore();
    }
  };

  beforeEach(() => {
    process.env[NAME] = "sk_test_value_0";
  });
  afterEach(() => {
    delete process.env[NAME];
  });

  it("answers generation: the next request runs on a new generation with the new value and name list, and the receipt names it", async () => {
    const saved = await envImage("a", BOOT);
    const h = await serving(saved);
    const id = saved.image.releaseImageId;
    // The host started with no project names: the row is empty; the Worker copied the value.
    expect(await call(h, id, saved.route("env"))).toEqual({ row: null, esm: "sk_test_value_0" });
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 1, helper: "a" });
    const before = instanceOf(h);
    const { value: applied, text } = await logged(() =>
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    );
    expect(applied).toEqual({ outcome: "generation", serverSide: expect.any(String) });
    expect(text()).not.toContain("sk_test_value");
    expect(h.host.currentActivationReceipt()).toMatchObject({
      releaseImageId: id,
      // The answer's server-side value is the receipt's renewed one.
      serverSide: "serverSide" in applied ? applied.serverSide : undefined,
      execution: {
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "environment-changed" },
      },
    });
    expect(instanceOf(h)).not.toBe(before);
    expect(await call(h, id, saved.route("env"))).toEqual({
      row: "sk_test_value_1",
      esm: "sk_test_value_1",
    });
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 1, helper: "a" });
    expect(h.host.livePinSet()).toEqual({ current: saved.artifact.v, draining: [], policy: [] });
  });

  it("answers in-place for an interpreted image: the same generation, with its module state, reads the new value at the next request", async () => {
    // No authored ESM server module: the image is its interpreted record alone.
    const saved = await publishedImage({
      "app/linked.tsx": `"use server";
import { helper } from "./helper";
let visits = 0;
const atLoad = process.env.${NAME} ?? null;
export function hit() { visits += 1; return { visits, helper: helper() }; }
export function env() { return { row: process.env.${NAME} ?? null, atLoad }; }
export function served() { console.error("${SERVED_LINE}"); return true; }
`,
      "app/helper.tsx": helperOf("a"),
    });
    const h = await serving(saved);
    const id = saved.image.releaseImageId;
    // The host started with no project names: the row is empty.
    expect(await call(h, id, saved.route("env"))).toEqual({ row: null, atLoad: null });
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 1, helper: "a" });
    const before = instanceOf(h);
    const receipt = h.host.currentActivationReceipt();
    // No Worker boots: the kept Worker writes its line after the apply, so the capture holds
    // everything it wrote while it applied.
    const { value: applied, text } = await logged(async () => {
      const outcome = await h.host.applyEnvironment({
        changes: [[NAME, "sk_test_value_1"]],
        names: [NAME],
      });
      expect(await call(h, id, saved.route("served"))).toBe(true);
      return outcome;
    }, SERVED_LINE);
    expect(applied).toEqual({ outcome: "in-place", serverSide: expect.any(String) });
    expect(text()).not.toContain("sk_test_value");
    // The same generation serves: the receipt is the activation's with the renewed server-side value.
    expect(h.host.currentActivationReceipt()).toEqual({
      ...receipt,
      serverSide: "serverSide" in applied ? applied.serverSide : undefined,
    });
    expect("serverSide" in applied ? applied.serverSide : undefined).not.toBe(receipt!.serverSide);
    expect(instanceOf(h)).toBe(before);
    expect(await call(h, id, saved.route("env"))).toEqual({
      row: "sk_test_value_1",
      atLoad: "sk_test_value_1",
    });
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 2, helper: "a" });
    expect(h.host.livePinSet()).toEqual({ current: saved.artifact.v, draining: [], policy: [] });
  });

  it("ends an applied preview first (previewEnded environment); the saved image then runs on the new generation", async () => {
    const saved = await envImage("a");
    const candidate = await envImage("b");
    const h = await serving(saved);
    const id = saved.image.releaseImageId;
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const { key } = await apply(h, "e1", saved, candidate);
    expect(await call(h, key, candidate.route("hit"))).toEqual({ visits: 1, helper: "b" });
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await expect(
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    ).resolves.toEqual({ outcome: "generation", serverSide: expect.any(String) });
    expect(ended.mock.calls).toEqual([["e1", "environment"]]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 1, helper: "a" });
    expect(await call(h, id, saved.route("env"))).toMatchObject({ row: "sk_test_value_1" });
    // The epoch ended: its abort is a no-op, and a later apply over the new generation applies.
    await expect(h.host.abortPreview("e1")).resolves.toEqual({ kind: "aborted" });
    await expect(apply(h, "e2", saved, candidate)).resolves.toEqual({ key: "preview:e2:1" });
    await h.host.abortPreview("e2");
  });

  it("ends an applied provisional generation first (previewEnded environment) and answers no-server-code; a later preview boots on the new values", async () => {
    const saved = await clientImage();
    const candidate = await publishedImage({
      "app/linked.tsx": `"use server";
export function env() { return process.env.${NAME} ?? null; }
`,
    });
    const h = await serving(saved);
    const ended = vi.fn();
    h.host.onPreviewEnded(ended);
    const applyOver = async (epoch: string) => {
      const applied = await h.host.applyPreview(
        {
          epoch,
          callId: `call-${epoch}`,
          basis: { recordId: null, releaseImageId: saved.image.releaseImageId },
        },
        candidate.image,
        candidate.record,
      );
      if (applied === undefined || !("key" in applied)) throw new Error("nothing was applied");
      return applied.key;
    };
    const key = await applyOver("e1");
    // The host started with no project names: the row is empty.
    expect(await call(h, key, candidate.route("env"))).toBeNull();
    expect(h.host.appliedPreviewEpoch()).toBe("e1");
    await expect(
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    ).resolves.toEqual({ outcome: "no-server-code" });
    expect(ended.mock.calls).toEqual([["e1", "environment"]]);
    expect(h.host.appliedPreviewEpoch()).toBeUndefined();
    await vi.waitFor(() => expect(imageTableKeysForHost(h.host).provisionalImages).toEqual([]));
    await expect(call(h, key, candidate.route("env"))).rejects.toMatchObject({
      code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u),
    });
    const next = await applyOver("e2");
    expect(await call(h, next, candidate.route("env"))).toBe("sk_test_value_1");
    await h.host.abortPreview("e2");
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("answers no-server-code for an image with no server code, and a Worker booted later reads the new value", async () => {
    const client = await clientImage();
    const next = await envImage("a");
    const h = await serving(client);
    await expect(
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    ).resolves.toEqual({ outcome: "no-server-code" });
    expect(process.env[NAME]).toBe("sk_test_value_1");
    await h.host.activate(next.artifact.v);
    expect(await call(h, next.image.releaseImageId, next.route("env"))).toEqual({
      row: "sk_test_value_1",
      esm: "sk_test_value_1",
    });
  });

  it("runs in the activation order, one apply at a time, and a preview refuses activation-pending meanwhile", async () => {
    const a = await envImage("a");
    const b = await envImage("b");
    const c = await envImage("c");
    const candidate = await envImage("d");
    const h = await serving(a);
    const applies = vi.spyOn(ModuleExecutor.prototype, "applyEnvironment");
    const order: string[] = [];
    const noted = <T>(name: string, work: Promise<T>) =>
      work.then((value) => {
        order.push(name);
        return value;
      });
    const settled = await Promise.all([
      noted("activate b", h.host.activate(b.artifact.v)),
      noted(
        "apply 1",
        h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
      ),
      noted(
        "apply 2",
        h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_2"]], names: [NAME] }),
      ),
      noted("activate c", h.host.activate(c.artifact.v)),
    ]);
    expect(order).toEqual(["activate b", "apply 1", "apply 2", "activate c"]);
    expect(settled.slice(1, 3)).toEqual([
      { outcome: "generation", serverSide: expect.any(String) },
      { outcome: "generation", serverSide: expect.any(String) },
    ]);
    // Each apply replaced the generation of the image serving in its turn: B, after its activation
    // and before C's.
    expect(applies.mock.calls.map(([input]) => input.active?.imageKey)).toEqual([
      b.image.releaseImageId,
      b.image.releaseImageId,
    ]);
    expect(await call(h, c.image.releaseImageId, c.route("env"))).toEqual({
      row: "sk_test_value_2",
      esm: "sk_test_value_2",
    });
    expect(await call(h, c.image.releaseImageId, c.route("hit"))).toMatchObject({ helper: "c" });
    // An apply in progress is a pending activation to a preview.
    const applying = h.host.applyEnvironment({ changes: [], names: [NAME] });
    await expect(apply(h, "e1", c, candidate)).rejects.toMatchObject({
      name: "ServerPreviewHeld",
      reason: "activation-pending",
    });
    await expect(applying).resolves.toEqual({
      outcome: "generation",
      serverSide: expect.any(String),
    });
    await expect(apply(h, "e1", c, candidate)).resolves.toEqual({ key: "preview:e1:1" });
    await h.host.abortPreview("e1");
  });

  it("answers failed with the code and reason alone when the successor's initializer throws its input; the old generation keeps serving, the host's environment is the previous one again, and the same change applied again takes effect", async () => {
    const saved = await envImage("a", {
      ...BOOT,
      "app/origin.tsx": `"use server";
function required(value: string | undefined): string {
  if (value !== undefined && value.startsWith("sk_")) throw new Error("bad origin " + value);
  return value ?? "none";
}
const origin = required(process.env.${NAME});
export function originOf() { return origin; }
`,
    });
    const h = await serving(saved);
    const id = saved.image.releaseImageId;
    // With no project names the row is empty, so the first start read nothing.
    expect(await call(h, id, saved.route("originOf"))).toBe("none");
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 1, helper: "a" });
    const receipt = h.host.currentActivationReceipt();
    const { value: failed, text } = await logged(() =>
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    );
    expect(failed).toEqual({
      outcome: "failed",
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "initialization-threw",
    });
    expect(text()).not.toContain("sk_test_value");
    expect(h.host.currentActivationReceipt()).toBe(receipt);
    expect(await call(h, id, saved.route("originOf"))).toBe("none");
    expect(await call(h, id, saved.route("hit"))).toEqual({ visits: 2, helper: "a" });
    // The host's environment and name list are the previous ones again: an image activated next
    // reads what the old generation reads (no project names, so an empty row).
    expect(process.env[NAME]).toBe("sk_test_value_0");
    const fixed = await envImage("b");
    await h.host.activate(fixed.artifact.v);
    const fixedId = fixed.image.releaseImageId;
    expect(await call(h, fixedId, fixed.route("env"))).toEqual({
      row: null,
      esm: "sk_test_value_0",
    });
    // The same change applied again, over an image that starts with it, reaches everything.
    await expect(
      h.host.applyEnvironment({ changes: [[NAME, "sk_test_value_1"]], names: [NAME] }),
    ).resolves.toEqual({ outcome: "generation", serverSide: expect.any(String) });
    expect(process.env[NAME]).toBe("sk_test_value_1");
    expect(await call(h, fixedId, fixed.route("env"))).toEqual({
      row: "sk_test_value_1",
      esm: "sk_test_value_1",
    });
  });

  const valueOf = (value: string) => ({ row: value, esm: value });
  const applyValue = (h: Harness, value: string) =>
    h.host.applyEnvironment({ changes: [[NAME, value]], names: [NAME] });

  it("a policy-held image the apply retired refuses disposing, then is installed again by its policy and by its activation and serves on the new values", async () => {
    const a = await envImage("a");
    const b = await envImage("b");
    const h = await serving(a);
    const id = a.image.releaseImageId;
    // The hold keeps A live beside B.
    await h.host.applyPinPolicy([a.artifact.v]);
    await h.host.activate(b.artifact.v);
    const held = { current: b.artifact.v, draining: [], policy: [a.artifact.v] };
    expect(h.host.livePinSet()).toEqual(held);
    await expect(applyValue(h, "sk_test_value_1")).resolves.toEqual({
      outcome: "generation",
      serverSide: expect.any(String),
    });
    expect(await call(h, b.image.releaseImageId, b.route("env"))).toEqual(
      valueOf("sk_test_value_1"),
    );
    await expect(call(h, id, a.route("env"))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    // The policy applied again installs A again; its slot and hold stay.
    await h.host.applyPinPolicy([a.artifact.v]);
    expect(h.host.livePinSet()).toEqual(held);
    expect(await call(h, id, a.route("env"))).toEqual(valueOf("sk_test_value_1"));
    expect(await call(h, id, a.route("hit"))).toMatchObject({ helper: "a" });
    // Retired again, A's activation installs it again and its receipt names a generation that
    // serves.
    await expect(applyValue(h, "sk_test_value_2")).resolves.toEqual({
      outcome: "generation",
      serverSide: expect.any(String),
    });
    await expect(call(h, id, a.route("env"))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    const receipt = await h.host.activate(a.artifact.v);
    expect(receipt).toMatchObject({ releaseImageId: id });
    expect(receipt.execution).toEqual(h.host.currentActivationReceipt()?.execution);
    expect(receipt.execution.kind).not.toBe("none");
    expect(await call(h, id, a.route("env"))).toEqual(valueOf("sk_test_value_2"));
    expect(await call(h, id, a.route("hit"))).toMatchObject({ helper: "a" });
  });

  it("a warmed image the apply retired, with and without a serving image, is installed again by its activation and serves on the new values", async () => {
    const a = await envImage("a");
    const b = await envImage("b");
    const h = await makeHost();
    // No image serves: the apply retires the warmed generation.
    await h.host.warmVersion(a.artifact.v);
    await expect(applyValue(h, "sk_test_value_1")).resolves.toEqual({
      outcome: "no-server-code",
    });
    await h.host.activate(a.artifact.v);
    expect(await call(h, a.image.releaseImageId, a.route("env"))).toEqual(
      valueOf("sk_test_value_1"),
    );
    // A serves: the apply replaces its generation and retires the one B was warmed on.
    await h.host.warmVersion(b.artifact.v);
    await expect(applyValue(h, "sk_test_value_2")).resolves.toEqual({
      outcome: "generation",
      serverSide: expect.any(String),
    });
    await expect(call(h, b.image.releaseImageId, b.route("env"))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    // A second warm installs it again without the activation.
    await h.host.warmVersion(b.artifact.v);
    expect(await call(h, b.image.releaseImageId, b.route("env"))).toEqual(
      valueOf("sk_test_value_2"),
    );
    await expect(applyValue(h, "sk_test_value_3")).resolves.toEqual({
      outcome: "generation",
      serverSide: expect.any(String),
    });
    await h.host.activate(b.artifact.v);
    expect(await call(h, b.image.releaseImageId, b.route("env"))).toEqual(
      valueOf("sk_test_value_3"),
    );
    expect(await call(h, b.image.releaseImageId, b.route("hit"))).toEqual({
      visits: 1,
      helper: "b",
    });
  });
});
