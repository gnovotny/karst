/**
 * Server module re-import fixtures: compiled (native ESM) images built by the real producer, a
 * control-port tap for Worker faults during prepare and apply, and a host whose operation
 * ingress runs a real server-operation runtime.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "@karst/nf-transform";
import type { ControlPort, WorkerFactory, WorkerHandle } from "@karst/os";
import { nodeWorkerFactory } from "@karst/os/node";
import { mintInvocationId } from "@karst/server-operation/host";

import { assembleNativeSolidDataOperations } from "../../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../../authoring/src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../../authoring/src/project-revision-codecs.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../../authoring/src/publish.js";
import type { VersionArtifact } from "../../src/artifact.js";
import { releaseImageIdOfArtifact } from "../../src/artifact-image.js";
import { FsArtifactStore } from "../../src/artifact-store.js";
import { createPgDatabasePort } from "../../src/database-port.js";
import { ServerHost } from "../../src/host.js";
import {
  createInvocationJournalPg,
  INVOCATION_JOURNAL_DDL,
} from "../../src/invocation-journal-pg.js";
import { validateAnonymousPerimeterConfig } from "../../src/local-anonymous-perimeter.js";
import {
  createOperationInvocationService,
  type OperationInvocationResponse,
} from "../../src/operation-ingress.js";
import {
  admitSelectedArtifactForServing,
  selectedArtifactExecutionSlotOf,
  type AdmittedSelectedArtifact,
} from "../../src/selected-artifact-admission.js";
import { createServerOperationRuntime } from "../../src/server-operation-runtime.js";
import { openPostgresTestDatabase } from "./postgres-test-database.js";

export const REIMPORT_TENANT = "tenant-reimport";
const PINS = Object.freeze({
  programId: "program:reimport",
  activationId: "activation:reimport",
});
const ROUTING = { directory: "app/routes", pages: "explicit" } as const;
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
/** The carrier every image names: the client root that declares its queries and actions. */
const CARRIER = "src/App.tsx";

/** One compiled server image, admitted for serving the way the host admits it. */
export interface NativeImage {
  readonly artifact: VersionArtifact;
  readonly imageId: string;
  readonly selected: AdmittedSelectedArtifact;
  /** The image's server execution identity (`sei1`). */
  readonly sei: string;
  /** Invoke id of the compiled route of export `name`. */
  routeId(name: string): string;
  /** The HTTP entry `method path`. */
  httpEntry(method: string, path: string): NonNullable<VersionArtifact["httpEntries"]>["entries"][number];
  /** The operation server reference of export `name`. */
  operationReference(name: string): string;
}

/**
 * One emitted server module's bytes edited after publication: `[path, search, replacement]`. A
 * case uses it where the producer refuses a form at derivation (a dynamic import, a link to a
 * missing export); facts stay as published, so an edit adds neither imports nor load effects.
 */
export type EmittedEdit = readonly [path: string, search: string | RegExp, replacement: string];

const images = new Map<string, Promise<NativeImage>>();

/**
 * The image of `files` (project path to source), published as version `v`, with effects analysis
 * when `effectsAnalysis` is true and with it off otherwise, and with the interpreter as the default
 * executor when `interpreted` is true (a `"use esm"` module stays compiled).
 * Memoized: one `v` names one input, so a case may rebuild its predecessor's image for free.
 */
export function nativeImage(
  v: string,
  files: Readonly<Record<string, string>>,
  edits: readonly EmittedEdit[] = [],
  effectsAnalysis?: true,
  interpreted?: true,
): Promise<NativeImage> {
  const key = JSON.stringify([
    v,
    files,
    edits.map(([path, search, to]) => [path, String(search), to]),
    effectsAnalysis === true,
    interpreted === true,
  ]);
  let image = images.get(key);
  if (image === undefined) {
    image = buildNativeImage(v, files, edits, effectsAnalysis, interpreted);
    images.set(key, image);
  }
  return image;
}

async function buildNativeImage(
  v: string,
  files: Readonly<Record<string, string>>,
  edits: readonly EmittedEdit[],
  effectsAnalysis: true | undefined,
  interpreted: true | undefined,
): Promise<NativeImage> {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  const httpRoots = sources
    .filter(({ path }) => path.startsWith(`${ROUTING.directory}/`))
    .flatMap(({ path, source }) =>
      [...source.matchAll(/export (?:async )?function ([A-Z]+)\(/gu)].map((match) => ({
        modulePath: path,
        localName: match[1]!,
      })),
    );
  const project = await deriveProject(sources, {
    artifactPins: PINS,
    routing: ROUTING,
    httpRoots,
    effectsAnalysis: effectsAnalysis === true,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing: ROUTING,
    modules: project.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        ROUTING,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  if (inventory.diagnostics.length > 0)
    throw new Error(`fixture routes refused: ${JSON.stringify(inventory.diagnostics)}`);
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: `${CARRIER}#App`,
    }),
    routerActions: project.nativeRouterActions!,
  });
  const carrier = project.files.find((file) => file.path === CARRIER)!;
  const published = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      routing: ROUTING,
      ...(effectsAnalysis === true ? {} : { effectsAnalysis: false as const }),
      ...(interpreted === true
        ? { defaultExecutor: { client: "interpreter" as const, server: "interpreter" as const } }
        : {}),
    },
    project,
    tenantId: REIMPORT_TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      publication: { versionId: v, carrierPath: CARRIER },
      modulePath: carrier.path,
      imports: carrier.imports,
      nativeSolidDataOperations,
      ...(project.serverOperations === undefined
        ? {}
        : { serverOperations: project.serverOperations }),
    },
    // A routed project publishes its HTTP method table, empty or not.
    http: {
      projectScope: "project-reimport",
      structure: inventory.http,
      serverOnly: [...new Set(inventory.http.entries.map((entry) => entry.file))],
    },
  });
  const artifact = edits.length === 0 ? published : withEmittedEdits(published, edits);
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      artifactPins: PINS,
    },
  });
  const references = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences;
  return {
    artifact,
    imageId,
    selected,
    sei: selectedArtifactExecutionSlotOf(selected)!.serverExecutionImageId,
    routeId: (name) => {
      const route = artifact.routes.find(
        (row) => row.handler.kind === "module" && row.handler.export === name,
      );
      if (route?.handler.kind !== "module") throw new Error(`no compiled route ${name}`);
      return route.handler.id;
    },
    httpEntry: (method, path) => {
      const entry = artifact.httpEntries?.entries.find(
        (row) => row.method === method && row.path === path,
      );
      if (entry === undefined) throw new Error(`no HTTP entry ${method} ${path}`);
      return entry;
    },
    operationReference: (name) => {
      const row = references.find(
        (reference) => reference.exportName === name && reference.transport === "operation",
      );
      if (row === undefined) throw new Error(`no operation reference ${name}`);
      return row.serverReferenceId;
    },
  };
}

function withEmittedEdits(
  artifact: VersionArtifact,
  edits: readonly EmittedEdit[],
): VersionArtifact {
  const serverModules = { ...artifact.serverModules };
  for (const [path, search, replacement] of edits) {
    const before = serverModules[path];
    const after = before?.replace(search, replacement);
    if (before === undefined || after === before)
      throw new Error(`emitted edit of ${path} matched nothing`);
    serverModules[path] = after!;
  }
  return { ...artifact, serverModules };
}

/** What a tap does with one parent-to-Worker control message. */
export type ControlTapVerdict = "pass" | "drop" | Readonly<{ delayMs: number }>;

/**
 * A Worker factory whose control port reports each parent-to-Worker message to `tap` first.
 * `workerIndex` counts Workers in creation order from 0; `terminate` stops that Worker the way
 * a crash would, after the message was posted.
 */
export function tappedWorkerFactory(
  tap: (
    message: { readonly type?: unknown },
    worker: { readonly workerIndex: number; readonly terminate: () => void },
  ) => ControlTapVerdict,
): WorkerFactory {
  let created = 0;
  return (url, options) => {
    const handle = nodeWorkerFactory(url, options);
    const workerIndex = created++;
    const terminate = () => {
      void handle.terminate();
    };
    const tapped: WorkerHandle = {
      postMessage: (value, transfer) => handle.postMessage(value, transfer),
      terminate: () => handle.terminate(),
      subscribe: (handlers) => handle.subscribe(handlers),
      exit: handle.exit,
      adoptControlPort: (value) => {
        const port = handle.adoptControlPort(value);
        if (port === undefined) return undefined;
        const control: ControlPort = {
          postMessage: (message, transfer) => {
            const verdict =
              typeof message === "object" && message !== null
                ? tap(message as { readonly type?: unknown }, { workerIndex, terminate })
                : "pass";
            if (verdict === "drop") return;
            if (verdict === "pass") port.postMessage(message, transfer);
            else setTimeout(() => port.postMessage(message, transfer), verdict.delayMs);
          },
          close: () => port.close(),
          subscribe: (handler) => port.subscribe(handler),
        };
        return control;
      },
    };
    return tapped;
  };
}

/**
 * A listening host serving `images` from its own store, with a real server-operation runtime and
 * Postgres invocation journal behind its operation ingress. `invoke` sends one operation through
 * the ingress pinned to the image a page loaded.
 */
export async function openReimportHost(images: readonly NativeImage[]) {
  const root = await mkdtemp(join(tmpdir(), "karst-reimport-host-"));
  const database = await openPostgresTestDatabase();
  let host: ServerHost | undefined;
  try {
    await database.exec(renderKarstMetadataDdl());
    await database.exec(INVOCATION_JOURNAL_DDL);
    const store = new FsArtifactStore(root);
    for (const image of images) await store.publish(image.artifact);
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const port = (reservation.address() as AddressInfo).port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const perimeter = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${REIMPORT_TENANT}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in perimeter) throw new Error(perimeter.refusal.message);
    const budgets = { allocPerRequest: 100_000_000, residueDeadlineMs: 2_000 };
    const serving = (): ServerHost => host!;
    host = new ServerHost({
      tenantId: REIMPORT_TENANT,
      artifactRoot: root,
      port,
      pg: database.config,
      authToken: "reimport-host",
      budgets,
      artifactPins: PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      applicationDatabasePort: database.port(),
      anonymousPerimeter: perimeter.ok,
      anonymousPerimeterRecordSink() {},
    });
    let ordinal = 0;
    const service = createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime: createServerOperationRuntime({
        tenantId: REIMPORT_TENANT,
        serving: host.operationServingAuthority(),
        sessionStore: { currentSession: () => serving().anonymousSessionIncarnation() },
        invocationStore: { currentHandle: () => undefined },
        journal: createInvocationJournalPg({
          database: createPgDatabasePort(database.pool),
          reportSystemFault() {},
        }),
        budgets,
        mintInvocationId: () => mintInvocationId(`inv:reimport:${++ordinal}`),
      }),
    });
    await host.listen();
    const opened = host;
    return {
      activate: (image: NativeImage) => opened.activate(image.artifact.v),
      /** A pin on the image the host serves now, as a page loaded under it holds. */
      pin: () => opened.operationServingAuthority().pin(),
      invoke: (
        image: NativeImage,
        pinned: ReturnType<ReturnType<ServerHost["operationServingAuthority"]>["pin"]>,
        name: string,
        args: readonly unknown[],
      ): Promise<OperationInvocationResponse> =>
        service.invoke(
          { serverReferenceId: image.operationReference(name), transport: "operation", args },
          pinned,
        ),
      close: async () => {
        await opened.close();
        await database.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await host?.close();
    await database.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
