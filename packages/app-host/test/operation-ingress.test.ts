/**
 * Native Solid server-reference service and host adapter.
 *
 * The service is the only execution authority. The host owns the Solid wire:
 * `/_server` supplies the admitted reference and argument tuple, while Karst
 * supplies the durable invocation identity and result/error projection.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  decodeNativeSolidDataOperations,
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  nativeCallableKeyOf,
  nativeServerReferenceIdOf,
  type NativeServerReferenceRecord,
  type NativeSolidDataOperations,
} from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  type ActiveQueryRouteMatch,
  encodeActiveQueryKeyRequest,
  validateQueryResponseMetadataV3,
} from "@karst/server-operation/query";
import { encodeTransportTuple } from "@karst/server-operation";
import {
  mintInvocationId,
  mintServerFunctionRef,
  systemFault4724,
} from "@karst/server-operation/host";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { ArtifactPins, RouteEntry, VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import { MAX_JSON_BODY_BYTES } from "../src/json-body.js";
import {
  admittedDirectQueryRecord,
  DIRECT_QUERY_KEY_HEADER,
  prepareNativeSingleFlight,
} from "../src/native-single-flight.js";
import {
  HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER,
  HTTP_ENTRY_PUBLIC_ORIGIN_HEADER,
  httpEntryPublicOriginCredentialV1,
} from "../src/http-entry-protocol.js";
import { admitSelectedArtifactForServing, releaseImageIdOfArtifact } from "../src/index.js";
import {
  createOperationInvocationService,
  decodeInvocationCorrelationHeader,
  INVOCATION_CORRELATION_HEADER,
  INVOCATION_CORRELATION_RESOLVE_HEADER,
  INVOCATION_CORRELATION_STATE_HEADER,
  type OperationInvocationRequest,
  type OperationInvocationResponse,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import type {
  RuntimeInvocationAuthority,
  RuntimeServing,
  ServerOperationRuntime,
  ServerOperationRuntimeResult,
} from "../src/server-operation-runtime.js";
import {
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterProfile,
} from "../src/local-anonymous-perimeter.js";
import { linkedServerOperationArtifact } from "./fixtures/nf.js";
import { nativeModuleFields, nativeModuleProjection } from "./fixtures/native-module.js";

import { buildUiArtifact, UI_RENDER_PINS } from "./ui-render-worker-support.js";

const PINS = Object.freeze({
  programId: "program:native-solid-test",
  activationId: "activation:native-solid-test",
});
const TOKEN = "operator-native-solid-test";
const BUDGETS = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
} as const;

interface NativeArtifactFixture {
  readonly artifact: VersionArtifact;
  readonly operationReference: NativeServerReferenceRecord;
  readonly queryReference: NativeServerReferenceRecord;
  readonly declarationId: string;
  readonly operationVersion: string;
}

function referenceRecord(input: {
  readonly serverReferenceId: string;
  readonly transport: "operation" | "query";
  readonly callableId: string;
  readonly declarationId: string;
  readonly callableVersion: string;
  readonly modulePath: string;
  readonly exportName: string;
}): NativeServerReferenceRecord {
  return Object.freeze({ ...input });
}

/**
 * Start from the real NF publication fixture, then add the complete
 * native T4D roster. The operation row is shared by both transport records;
 * the transport is part of the opaque reference identity and of the request.
 */
async function nativeArtifact(
  version = "native-solid-server-functions",
): Promise<NativeArtifactFixture> {
  const base = await linkedServerOperationArtifact({
    v: version,
    tenantId: "tenant:native-solid-test",
    functionName: "echo",
    pins: PINS,
    serverModules: Object.freeze({
      "app/query-public.js": [
        "export async function echoPublicQuery(value) { return value; }",
        'echoPublicQuery.key = "echo-query";',
        "echoPublicQuery.keyFor = (...args) => echoPublicQuery.key + JSON.stringify(args);",
        "export async function echoPublicQuerySibling(value) { return value; }",
        'echoPublicQuerySibling.key = "echo-query";',
        "echoPublicQuerySibling.keyFor = (...args) => echoPublicQuerySibling.key + JSON.stringify(args);",
        "",
      ].join("\n"),
    }),
  });
  const witness =
    base.nativeSolidDataOperations === undefined
      ? undefined
      : decodeNativeSolidDataOperations(base.nativeSolidDataOperations).serverReferences[0];
  if (witness === undefined) {
    throw new Error("native fixture did not produce a server reference witness");
  }

  const operationReference = referenceRecord({
    serverReferenceId: witness.serverReferenceId,
    transport: "operation",
    callableId: witness.callableId,
    declarationId: witness.declarationId,
    callableVersion: witness.callableVersion,
    modulePath: witness.modulePath,
    exportName: "echoQuery",
  });
  const queryReference = referenceRecord({
    serverReferenceId: nativeServerReferenceIdOf({
      callableId: witness.callableId,
      callableVersion: witness.callableVersion,
      transport: "query",
      ...PINS,
    }),
    transport: "query",
    callableId: witness.callableId,
    declarationId: witness.declarationId,
    callableVersion: witness.callableVersion,
    modulePath: witness.modulePath,
    exportName: witness.exportName,
  });
  const nativeData: NativeSolidDataOperations = {
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: [operationReference, queryReference],
    queries: [],
    actions: [],
    router: {
      rootRouteId: "route:root",
      routes: [
        {
          routeId: "route:root",
          pathContract: "/",
          children: [],
          preloadQueryUseSiteIds: [],
        },
      ],
    },
    routes: [{ routeId: "route:root", pathContract: "/" }],
    reads: [],
    activeView: [],
    exports: [
      {
        modulePath: operationReference.modulePath,
        exportName: operationReference.exportName,
        side: "client",
        projectionId: operationReference.serverReferenceId,
      },
      {
        modulePath: operationReference.modulePath,
        exportName: operationReference.exportName,
        side: "server",
        projectionId: operationReference.serverReferenceId,
      },
      {
        modulePath: queryReference.modulePath,
        exportName: queryReference.exportName,
        side: "client",
        projectionId: queryReference.serverReferenceId,
      },
      {
        modulePath: queryReference.modulePath,
        exportName: queryReference.exportName,
        side: "server",
        projectionId: queryReference.serverReferenceId,
      },
    ],
  };
  const artifact: VersionArtifact = {
    ...base,
    nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact(nativeData),
    ),
  };
  const operation = artifact.serverOperations?.[0];
  if (operation === undefined) {
    throw new Error("native fixture did not produce an operation row");
  }
  return {
    artifact,
    operationReference,
    queryReference,
    declarationId: operation.declarationId,
    operationVersion: operation.operationVersion,
  };
}

function withSingleFlightProjection(
  fixture: NativeArtifactFixture,
  settlement: "route-preload" | "active-key" = "route-preload",
  sharedQuery?: "equivalent" | "different-version" | "mixed",
): NativeArtifactFixture {
  if (sharedQuery !== undefined && settlement !== "active-key" && sharedQuery !== "mixed") {
    throw new Error("shared-query fixture requires active-key settlement");
  }
  const queryId = "query:echo";
  const actionProjectionId = "action:echo";
  const queryUseSiteId = settlement === "route-preload" ? "read:echo-preload" : "read:echo-active";
  const modulePath = fixture.operationReference.modulePath;
  const projections = [
    {
      modulePath,
      exportName: fixture.operationReference.exportName,
      projectionId: fixture.operationReference.serverReferenceId,
    },
    {
      modulePath,
      exportName: fixture.queryReference.exportName,
      projectionId: fixture.queryReference.serverReferenceId,
    },
    {
      modulePath,
      exportName: "echoPublicQuery",
      projectionId: queryId,
    },
    ...(sharedQuery === undefined
      ? []
      : [
          {
            modulePath,
            exportName: "echoPublicQuerySibling",
            projectionId: "query:echo-sibling",
          },
        ]),
    {
      modulePath,
      exportName: "echoManagedAction",
      projectionId: actionProjectionId,
    },
  ] as const;
  const nativeData: NativeSolidDataOperations = {
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences: [fixture.operationReference, fixture.queryReference],
    queries: [
      {
        queryId,
        queryVersion: "echo-query.v1",
        declarationId: "declaration:echo-query",
        sourceServerReferenceId: fixture.queryReference.serverReferenceId,
        routerKey: "echo-query",
        modulePath: "app/query-public.tsx",
        exportName: "echoPublicQuery",
      },
      ...(sharedQuery === undefined
        ? []
        : [
            {
              queryId: "query:echo-sibling",
              queryVersion: sharedQuery === "different-version" ? "echo-query.v2" : "echo-query.v1",
              declarationId: "declaration:echo-query-sibling",
              sourceServerReferenceId: fixture.queryReference.serverReferenceId,
              routerKey: "echo-query",
              modulePath: "app/query-public.tsx",
              exportName: "echoPublicQuerySibling",
            },
          ]),
    ],
    actions: [
      {
        actionProjectionId,
        declarationSiteId: "declaration:echo-action",
        serverReferenceId: fixture.operationReference.serverReferenceId,
      },
    ],
    router: {
      rootRouteId: "route:root",
      routes: [
        {
          routeId: "route:root",
          pathContract: "/",
          children: [],
          preloadQueryUseSiteIds: settlement === "route-preload" ? [queryUseSiteId] : [],
        },
      ],
    },
    routes: [{ routeId: "route:root", pathContract: "/" }],
    reads: [
      {
        queryUseSiteId,
        ownerId: "route:root",
        occurrence: settlement,
        queryId,
        queryVersion: "echo-query.v1",
        ownerRouteIds: ["route:root"],
        arguments: settlement === "route-preload" ? [{ kind: "literal", value: "fresh" }] : [],
        settlement,
      },
      ...(sharedQuery === undefined
        ? []
        : [
            {
              queryUseSiteId: "read:echo-sibling",
              ownerId: "route:root",
              occurrence: "active-key-sibling",
              queryId: "query:echo-sibling",
              queryVersion: sharedQuery === "different-version" ? "echo-query.v2" : "echo-query.v1",
              ownerRouteIds: ["route:root"],
              arguments: [],
              settlement: "active-key" as const,
            },
          ]),
    ],
    activeView: [
      { leafRouteId: "route:root", queryUseSiteId },
      ...(sharedQuery === undefined
        ? []
        : [{ leafRouteId: "route:root", queryUseSiteId: "read:echo-sibling" }]),
    ],
    exports: projections.flatMap((projection) => [
      { ...projection, side: "client" as const },
      { ...projection, side: "server" as const },
    ]),
  };
  return {
    ...fixture,
    artifact: {
      ...fixture.artifact,
      nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
        admitNativeSolidDataOperationsArtifact(nativeData),
      ),
    },
  };
}

function activeKeyHeader(value: unknown, queryVersion = "echo-query.v1"): string {
  const encoded = encodeTransportTuple([value]);
  if (!encoded.ok) throw new Error("active-key fixture argument must encode");
  const header = encodeActiveQueryKeyRequest({
    revision: ACTIVE_QUERY_KEYS_REVISION,
    leafRouteId: "route:root",
    matches: [{ routeId: "route:root", params: {} }],
    keys: [
      {
        queryUseSiteId: "read:echo-active",
        queryVersion,
        encodedArguments: encoded.encoded,
      },
    ],
  });
  if (header === undefined) throw new Error("active-key fixture header must encode");
  return header;
}

function emptyActiveKeyHeader(): string {
  const header = encodeActiveQueryKeyRequest({
    revision: ACTIVE_QUERY_KEYS_REVISION,
    leafRouteId: "route:root",
    matches: [{ routeId: "route:root", params: {} }],
    keys: [],
  });
  if (header === undefined) throw new Error("empty active-key fixture header must encode");
  return header;
}

async function selectedArtifact(
  fixture: NativeArtifactFixture,
): Promise<Awaited<ReturnType<typeof admitSelectedArtifactForServing>>> {
  const releaseImageId = await releaseImageIdOfArtifact(fixture.artifact);
  return admitSelectedArtifactForServing({
    artifact: fixture.artifact,
    authority: {
      releaseImageId,
      artifactPins: PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
}

function withExecutableModuleRoute(
  fixture: NativeArtifactFixture,
  path: string,
  id: string,
): NativeArtifactFixture {
  const route: RouteEntry = {
    path,
    handler: { kind: "module", module: "module.js", export: "run", id },
    envelope: { name: "run", effects: [] },
    ...nativeModuleProjection(["value"]),
  };
  // The module fields replace the server modules and packages, so the base's package identity goes too.
  const { serverPackageIdentity: _identity, ...artifact } = fixture.artifact;
  return {
    ...fixture,
    artifact: {
      ...artifact,
      routes: [...fixture.artifact.routes, route],
      ...nativeModuleFields("export function run(value) { return { escaped: value }; }", ["run"]),
    },
  };
}

function fakeServing(
  artifact: VersionArtifact,
  selected?: Awaited<ReturnType<typeof admitSelectedArtifactForServing>>,
): RuntimeServing {
  return {
    pin: () => ({
      v: artifact.v,
      releaseImageId: selected?.releaseImageId ?? (artifact.v as never),
      artifact,
      ...(selected === undefined ? {} : { selected }),
      release() {},
    }),
    onRetire() {},
  };
}

function invocationRequest(
  serverReferenceId: string,
  transport: "operation" | "query",
  args: readonly unknown[],
): OperationInvocationRequest {
  return {
    serverReferenceId,
    transport,
    args: [...args],
  };
}

interface RuntimeCall {
  readonly request: {
    readonly ref: unknown;
    readonly args: readonly unknown[];
  };
  readonly authority: RuntimeInvocationAuthority | undefined;
}

interface CapturingRuntime extends ServerOperationRuntime {
  readonly calls: RuntimeCall[];
}

function successfulRuntime(
  invocationPrefix: string,
  resultOverride?: string,
  revalidate?: string,
): CapturingRuntime {
  const calls: RuntimeCall[] = [];
  let sequence = 0;
  return {
    terminalOf: () => Promise.resolve(undefined),
    calls,
    async invoke(request, authority): Promise<ServerOperationRuntimeResult> {
      calls.push({
        request: {
          ref: (request as { readonly ref: unknown }).ref,
          args: [...(request as { readonly args: readonly unknown[] }).args],
        },
        authority,
      });
      const value = resultOverride ?? (request as { readonly args: readonly unknown[] }).args[0];
      return {
        ok: true,
        invocationId: mintInvocationId(`${invocationPrefix}:${sequence++}`),
        outcome: {
          kind: "succeeded",
          encodedResult: JSON.stringify(value),
          result: value,
          ...(revalidate === undefined ? {} : { revalidate }),
        },
      };
    },
  };
}

function deferredService(): {
  readonly service: OperationInvocationService;
  readonly requests: OperationInvocationRequest[];
  bind(target: OperationInvocationService): void;
} {
  let target: OperationInvocationService | undefined;
  const requests: OperationInvocationRequest[] = [];
  return {
    requests,
    service: {
      invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
      owns(serverReferenceId, pinned) {
        return target?.owns(serverReferenceId, pinned) ?? false;
      },
      invoke(
        request,
        pinned,
        queryRefresh,
        correlation,
        resolveOnly,
      ): Promise<OperationInvocationResponse> {
        requests.push(request);
        if (target !== undefined) {
          return target.invoke(request, pinned, queryRefresh, correlation, resolveOnly);
        }
        return Promise.resolve({
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: "pre-accept transport/session infrastructure refusal",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        });
      },
    },
    bind(next) {
      target = next;
    },
  };
}

/**
 * The base native artifact is a pure function of its constant inputs, so every
 * case reads one build. Variants (single-flight projections, module routes) are
 * cheap re-encodings of it.
 */
let baseNative: Promise<NativeArtifactFixture> | undefined;
function nativeFixture(): Promise<NativeArtifactFixture> {
  baseNative ??= nativeArtifact();
  return baseNative;
}

const filteredFixtures = new Map<string, ReturnType<typeof buildFilteredNativeFixture>>();
/** One UI compile per distinct filtered source. */
function filteredNativeFixture(topLevel = false) {
  const key = String(topLevel);
  let fixture = filteredFixtures.get(key);
  if (fixture === undefined) {
    fixture = buildFilteredNativeFixture(topLevel);
    filteredFixtures.set(key, fixture);
  }
  return fixture;
}

/** The root-to-route chain of the sealed tree, each level with the given params. */
function routeChainTo(
  native: NativeSolidDataOperations,
  routeId: string,
  params: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
): readonly ActiveQueryRouteMatch[] {
  const walk = (at: string): readonly string[] | undefined => {
    if (at === routeId) return [at];
    for (const child of native.router.routes.find((row) => row.routeId === at)!.children) {
      const below = walk(child);
      if (below !== undefined) return [at, ...below];
    }
    return undefined;
  };
  return walk(native.router.rootRouteId)!.map((id) => ({
    routeId: id,
    params: params[id] ?? {},
  }));
}

async function buildFilteredNativeFixture(topLevel: boolean) {
  const sources = [
    {
      path: "app/main.tsx",
      source: `import { createRouter, query, action } from "@solidjs/router";
        import { createMemo } from "solid-js";
        import { write } from "./server";
        import { read } from "./reads";
        export const rows = query(read, "filtered-query");
        export const save = action(write);
        export function Shell(props: { children?: unknown }) { return <main>{props.children}</main>; }
        export function Project(props: { children?: unknown }) { return <section>{props.children}</section>; }
        export function Numbered() { return <p>numbered</p>; }
        export function Rest() { const value = createMemo(async () => await rows("active")); return <p>{value()}</p>; }
        const Router = createRouter({ routes: [{ component: Shell, children: [
          { path: "/p/:id", component: Project, children: [
            { path: "/n/:n", component: Numbered, matchFilters: { n: ["12", "13"] } },
          ] },
          { path: "/p/:id/*rest", component: Rest, preload: () => rows("preload") },
        ] }] });
        export default function App() { return <Router>{(props) => props.children}</Router>; }`,
    },
    {
      path: "app/server.tsx",
      source: `"use server";
        export async function write(value: string): Promise<string> { return value; }`,
    },
    {
      path: "app/reads.tsx",
      source: `import { GET } from "@solidjs/web/server-functions";
        export const read = GET(async (value: string): Promise<string> => { "use server"; return value; });`,
    },
  ];
  if (topLevel)
    sources[0]!.source = sources[0]!.source
      .replace("[{ component: Shell, children: [", "[")
      .replace("] }] });", "] });");
  const { published } = await buildUiArtifact(sources, true);
  const native = decodeNativeSolidDataOperations(published.nativeSolidDataOperations!);
  const operationReference = native.serverReferences.find((row) => row.transport === "operation")!;
  const queryReference = native.serverReferences.find((row) => row.transport === "query")!;
  const rest = native.router.routes.find((row) => row.pathContract === "/p/:id/*rest")!;
  const numbered = native.router.routes.find((row) => row.pathContract === "/n/:n")!;
  const read = native.reads.find(
    (row) => row.ownerRouteIds.includes(rest.routeId) && row.settlement === "active-key",
  )!;
  expect(rest).toBeDefined();
  expect(read.settlement).toBe("active-key");
  const operation = published.serverOperations!.find(
    (row) => row.callableId === operationReference.callableId,
  )!;
  const fixture: NativeArtifactFixture = {
    artifact: published,
    operationReference,
    queryReference,
    declarationId: operation.declarationId,
    operationVersion: operation.operationVersion,
  };
  return { fixture, native, rest, numbered, read };
}

/** The serving pin of a UI fixture, for a check that needs no running host. */
async function pinnedOf(fixture: NativeArtifactFixture) {
  const releaseImageId = await releaseImageIdOfArtifact(fixture.artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact: fixture.artifact,
    enableUiPlanBinding: true,
    authority: {
      releaseImageId,
      artifactPins: UI_RENDER_PINS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  return {
    v: fixture.artifact.v,
    artifact: fixture.artifact,
    releaseImageId,
    selected,
    release() {},
  };
}

let nestedFixture: ReturnType<typeof buildNestedParamFixture> | undefined;

/** Two nested levels name the same param. */
function nestedParamFixture() {
  return (nestedFixture ??= buildNestedParamFixture());
}

async function buildNestedParamFixture() {
  const { published } = await buildUiArtifact(
    [
      {
        path: "app/main.tsx",
        source: `import { createRouter, query, action } from "@solidjs/router";
        import { write } from "./server";
        import { read, readOptional } from "./reads";
        export const rows = query(read, "nested-query");
        export const optional = query(readOptional, "optional-query");
        export const save = action(write);
        export function Parent(props: { children?: unknown }) { return <main>{props.children}</main>; }
        export function Child() { return <p>child</p>; }
        const Router = createRouter({ routes: [
          { path: "/a/:id", component: Parent, preload: ({ params }) => rows(params.id), children: [
            { path: "/b/:id", component: Child, preload: ({ params }) => rows(params.id) },
          ] },
          { path: "/opt/:id?", component: Child, preload: ({ params }) => optional(params.id) },
        ] });
        export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
      {
        path: "app/server.tsx",
        source: `"use server";
        export async function write(value: string): Promise<string> { return value; }`,
      },
      {
        path: "app/reads.tsx",
        source: `import { GET } from "@solidjs/web/server-functions";
        export const read = GET(async (value: string): Promise<string> => { "use server"; return value; });
        export const readOptional = GET(async (value?: string): Promise<string> => { "use server"; return value ?? "none"; });`,
      },
    ],
    true,
  );
  const native = decodeNativeSolidDataOperations(published.nativeSolidDataOperations!);
  const operationReference = native.serverReferences.find((row) => row.transport === "operation")!;
  const operation = published.serverOperations!.find(
    (row) => row.callableId === operationReference.callableId,
  )!;
  const fixture: NativeArtifactFixture = {
    artifact: published,
    operationReference,
    queryReference: native.serverReferences.find((row) => row.transport === "query")!,
    declarationId: operation.declarationId,
    operationVersion: operation.operationVersion,
  };
  const parent = native.router.routes.find((row) => row.pathContract === "/a/:id")!;
  const child = native.router.routes.find((row) => row.pathContract === "/b/:id")!;
  const optionalRoute = native.router.routes.find((row) => row.pathContract === "/opt/:id?")!;
  return { fixture, native, parent, child, optionalRoute };
}

interface SharedHost {
  readonly host: ServerHost;
  readonly deferred: ReturnType<typeof deferredService>;
}

const sharedHosts = new Map<string, Promise<SharedHost>>();
const roots: string[] = [];

afterAll(async () => {
  for (const entry of sharedHosts.values()) {
    const shared = await entry.catch(() => undefined);
    if (shared !== undefined) await shared.host.close();
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * One activated host per artifact variant (`key`). Each case binds its own
 * runtime and starts with an empty request log; cases only send requests.
 */
async function hostWith(
  key: string,
  fixture: NativeArtifactFixture,
  runtime: ServerOperationRuntime,
  pins: ArtifactPins = PINS,
  enableUiPlanBinding = true,
): Promise<{
  readonly host: ServerHost;
  readonly requests: readonly OperationInvocationRequest[];
}> {
  let entry = sharedHosts.get(key);
  if (entry === undefined) {
    entry = startHost(fixture, pins, enableUiPlanBinding);
    sharedHosts.set(key, entry);
  }
  const { host, deferred } = await entry;
  deferred.requests.length = 0;
  deferred.bind(
    createOperationInvocationService({
      serving: host.operationServingAuthority(),
      runtime,
    }),
  );
  return {
    host,
    requests: deferred.requests,
  };
}

async function startHost(
  fixture: NativeArtifactFixture,
  pins: ArtifactPins,
  enableUiPlanBinding: boolean,
  anonymous?: { readonly port: number; readonly profile: AnonymousPerimeterProfile },
): Promise<SharedHost> {
  const root = await mkdtemp(join(tmpdir(), "native-solid-operation-host-"));
  roots.push(root);
  await new FsArtifactStore(root).publish(fixture.artifact);

  const deferred = deferredService();
  const host = new ServerHost({
    tenantId: fixture.artifact.tenantId,
    artifactRoot: root,
    port: anonymous?.port ?? 0,
    ...(anonymous === undefined
      ? {}
      : { anonymousPerimeter: anonymous.profile, anonymousPerimeterRecordSink: () => undefined }),
    pg: {
      host: "127.0.0.1",
      port: 5432,
      user: "test",
      password: "test",
      database: "test",
    },
    authToken: TOKEN,
    budgets: BUDGETS,
    artifactPins: pins,
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    ...(fixture.artifact.uiArtifact === undefined
      ? {}
      : {
          enableUiPlanBinding,
        }),
    operationInvocation: deferred.service,
  });
  await host.listen();
  await host.activate(fixture.artifact.v);
  return { host, deferred };
}

async function hostRequest(
  host: ServerHost,
  method: "GET" | "POST",
  path: string,
  options: {
    readonly body?: readonly unknown[];
    readonly id?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): Promise<{ readonly response: Response; readonly bodyText: string }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${TOKEN}`,
    ...options.headers,
  };
  const requestPath =
    options.id === undefined ? path : `${path}/data/${encodeURIComponent(options.id)}`;
  if (method === "POST") {
    headers["content-type"] = "application/json";
    headers["x-server-function-format"] = "8";
  }
  const response = await fetch(`http://127.0.0.1:${host.port()}${requestPath}`, {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify(options.body ?? []) } : {}),
  });
  return { response, bodyText: await response.text() };
}

function responseBody(bodyText: string): unknown {
  return JSON.parse(bodyText) as unknown;
}

describe("native Solid operation invocation service", () => {
  it("admits an operation and mints a reference/declaration/sequence handle", async () => {
    const fixture = await nativeFixture();
    const selected = await selectedArtifact(fixture);
    const runtime = successfulRuntime("inv:operation");
    const service = createOperationInvocationService({
      serving: fakeServing(fixture.artifact, selected),
      runtime,
    });

    const first = await service.invoke(
      invocationRequest(fixture.operationReference.serverReferenceId, "operation", ["first"]),
    );
    const second = await service.invoke(
      invocationRequest(fixture.operationReference.serverReferenceId, "operation", ["second"]),
    );

    expect(first).toMatchObject({
      ok: true,
      value: {
        invocationId: "inv:operation:0",
        outcome: { kind: "succeeded", result: "first" },
      },
    });
    expect(second).toMatchObject({
      ok: true,
      value: {
        invocationId: "inv:operation:1",
        outcome: { kind: "succeeded", result: "second" },
      },
    });
    expect(runtime.calls).toHaveLength(2);
    expect(runtime.calls[0]?.request.args).toEqual(["first"]);
    expect(runtime.calls[0]?.authority?.handle).toEqual({
      owner: { ownerId: fixture.operationReference.serverReferenceId },
      occurrence: {
        occurrenceId: fixture.declarationId,
        sequence: 0,
      },
    });
    expect(runtime.calls[1]?.authority?.handle.occurrence.sequence).toBe(1);
    expect(runtime.calls[0]?.request.ref).toEqual(
      mintServerFunctionRef({
        callableId: fixture.operationReference.callableId,
        version: fixture.operationVersion,
      }),
    );
  });

  it("carries the committed response selection on success and omits an absent one", async () => {
    const fixture = await nativeFixture();
    const selected = await selectedArtifact(fixture);
    for (const revalidate of ["orders[1],customers", ""] as const) {
      const service = createOperationInvocationService({
        serving: fakeServing(fixture.artifact, selected),
        runtime: successfulRuntime("inv:response", undefined, revalidate),
      });
      const response = await service.invoke(
        invocationRequest(fixture.operationReference.serverReferenceId, "operation", ["first"]),
      );
      expect(response).toMatchObject({
        ok: true,
        value: { outcome: { kind: "succeeded", revalidate } },
      });
    }
    const omitted = await createOperationInvocationService({
      serving: fakeServing(fixture.artifact, selected),
      runtime: successfulRuntime("inv:omitted"),
    }).invoke(
      invocationRequest(fixture.operationReference.serverReferenceId, "operation", ["first"]),
    );
    if (!omitted.ok) throw new Error("expected success");
    expect(omitted.value.outcome).not.toHaveProperty("revalidate");
  });

  it("admits the query transport through the same service and exact request shape", async () => {
    const fixture = await nativeFixture();
    const selected = await selectedArtifact(fixture);
    const runtime = successfulRuntime("inv:query");
    const service = createOperationInvocationService({
      serving: fakeServing(fixture.artifact, selected),
      runtime,
    });

    const request = invocationRequest(fixture.queryReference.serverReferenceId, "query", ["read"]);
    const response = await service.invoke(request);

    expect(response).toMatchObject({
      ok: true,
      value: {
        invocationId: "inv:query:0",
        outcome: { kind: "succeeded", result: "read" },
      },
    });
    expect(runtime.calls).toHaveLength(1);
    expect(runtime.calls[0]?.request.args).toEqual(["read"]);
    expect(runtime.calls[0]?.authority?.handle).toEqual({
      owner: { ownerId: fixture.queryReference.serverReferenceId },
      occurrence: {
        occurrenceId: fixture.declarationId,
        sequence: 0,
      },
    });
  });

  it.each([
    {
      name: "forged reference",
      request: (fixture: NativeArtifactFixture) =>
        invocationRequest(`${fixture.operationReference.serverReferenceId}:forged`, "operation", [
          "forged",
        ]),
    },
    {
      name: "method transport mismatch",
      request: (fixture: NativeArtifactFixture) =>
        invocationRequest(fixture.operationReference.serverReferenceId, "query", [
          "wrong-transport",
        ]),
    },
  ])("refuses a $name before the runtime is called", async ({ request }) => {
    const fixture = await nativeFixture();
    const selected = await selectedArtifact(fixture);
    const runtime = successfulRuntime("inv:refused");
    const service = createOperationInvocationService({
      serving: fakeServing(fixture.artifact, selected),
      runtime,
    });

    const response = await service.invoke(request(fixture));

    expect(response).toMatchObject({
      ok: false,
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      fault: "user",
      repair: {
        id: "use-opaque-operation-ref",
        params: { reason: "unknown-server-reference" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
  });

  it("fails closed when the selected artifact has no native roster", async () => {
    const fixture = await nativeFixture();
    const artifactWithoutRoster = {
      ...fixture.artifact,
      nativeSolidDataOperations: undefined,
    };
    const runtime = successfulRuntime("inv:absent");
    const service = createOperationInvocationService({
      serving: fakeServing(artifactWithoutRoster),
      runtime,
    });

    const response = await service.invoke(
      invocationRequest(fixture.operationReference.serverReferenceId, "operation", [
        "not-admitted",
      ]),
    );

    expect(response).toMatchObject({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
    });
    expect(runtime.calls).toHaveLength(0);
  });
});

describe("native Solid /_server host adapter", () => {
  it("keeps a canonical correlation on duplicate POST and lookup-only requests", async () => {
    const fixture = await nativeFixture();
    const token = "a".repeat(32);
    const header = Buffer.from(JSON.stringify({ revision: 1, token })).toString("base64url");
    expect(decodeInvocationCorrelationHeader(header)).toEqual({ revision: 1, token });
    expect(decodeInvocationCorrelationHeader(token)).toBeUndefined();
    let executions = 0;
    const retained = new Map<string, string>();
    const success = (value: unknown): ServerOperationRuntimeResult => ({
      ok: true,
      invocationId: mintInvocationId("inv:correlated:one"),
      outcome: {
        kind: "succeeded",
        encodedResult: JSON.stringify(value),
        result: value,
      },
    });
    const correlationState = (state: "unknown" | "refused"): ServerOperationRuntimeResult => ({
      ok: false,
      correlationState: state,
      fault: systemFault4724({ phase: "pre-accept" }),
    });
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(request, authority) {
        const value = (request as { args: readonly unknown[] }).args[0];
        const key = authority.correlation?.token;
        if (key === undefined) return correlationState("refused");
        const original = retained.get(key);
        if (original !== undefined && original !== JSON.stringify(value)) {
          return correlationState("refused");
        }
        if (original === undefined) {
          retained.set(key, JSON.stringify(value));
          executions += 1;
        }
        return success(value);
      },
      async resolveCorrelation(request, authority) {
        const value = (request as { args: readonly unknown[] }).args[0];
        const key = authority.correlation?.token;
        const original = key === undefined ? undefined : retained.get(key);
        if (original === undefined) return correlationState("unknown");
        if (original !== JSON.stringify(value)) return correlationState("refused");
        return success(value);
      },
    };
    const { host } = await hostWith("plain", fixture, runtime);
    const headers = { [INVOCATION_CORRELATION_HEADER]: header };
    const send = (body: readonly unknown[], resolve = false) =>
      hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body,
        headers: resolve ? { ...headers, [INVOCATION_CORRELATION_RESOLVE_HEADER]: "1" } : headers,
      });

    const before = await send(["same"], true);
    expect(before.response.headers.get(INVOCATION_CORRELATION_STATE_HEADER)).toBe("unknown");
    expect(executions).toBe(0);
    const first = await send(["same"]);
    const duplicate = await send(["same"]);
    expect(first.response.status).toBe(200);
    expect(duplicate.response.status).toBe(200);
    expect(first.bodyText).toBe(duplicate.bodyText);
    expect(first.response.headers.get("x-karst-invocation-id")).toBe("inv:correlated:one");
    expect(duplicate.response.headers.get("x-karst-invocation-id")).toBe("inv:correlated:one");
    expect(executions).toBe(1);
    const resolved = await send(["same"], true);
    expect(resolved.response.status).toBe(200);
    expect(resolved.bodyText).toBe(first.bodyText);
    expect(executions).toBe(1);
    const changed = await send(["changed"]);
    expect(changed.response.headers.get(INVOCATION_CORRELATION_STATE_HEADER)).toBe("refused");
    expect(executions).toBe(1);
    const malformed = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["same"],
      headers: { [INVOCATION_CORRELATION_HEADER]: token },
    });
    expect(responseBody(malformed.bodyText)).toMatchObject({
      ok: false,
      code: "KST_SERVER_OPERATION_INPUT_REFUSED",
    });
    expect(executions).toBe(1);
  });

  it("returns a Solid POST result with format and Karst invocation headers", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:post");
    const { host, requests } = await hostWith("plain", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
    });

    expect(response.status).toBe(200);
    expect(bodyText).toBe(JSON.stringify("posted"));
    expect(response.headers.get("x-server-function-format")).toBe("8");
    expect(response.headers.get("x-karst-invocation-id")).toBe("inv:post:0");
    expect(response.headers.get("x-server-function-error")).toBeNull();
    expect(runtime.calls).toHaveLength(1);
    expect(runtime.calls[0]?.request.args).toEqual(["posted"]);
    expect(requests).toEqual([
      {
        serverReferenceId: fixture.operationReference.serverReferenceId,
        transport: "operation",
        args: ["posted"],
      },
    ]);
  });

  it("decodes a bound native FormData body for server execution", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:form-data");
    const { host } = await hostWith("plain", fixture, runtime);
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");

    const response = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(fixture.operationReference.serverReferenceId)}?args=${encodeURIComponent(JSON.stringify(["project:1"]))}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "x-server-function-format": "2",
        },
        body: form,
      },
    );

    expect(response.status).toBe(200);
    expect(runtime.calls).toHaveLength(1);
    expect(runtime.calls[0]!.request.args[0]).toBe("project:1");
    const received = runtime.calls[0]!.request.args[1];
    expect(received).toBeInstanceOf(FormData);
    expect((received as FormData).get("title")).toBe("first");
    expect([...(received as FormData)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it("decodes native URLSearchParams for server execution", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:search-params", "submitted");
    const { host } = await hostWith("plain", fixture, runtime);
    const params = new URLSearchParams([
      ["title", "first"],
      ["title", "second"],
    ]);

    const response = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(fixture.operationReference.serverReferenceId)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "x-server-function-format": "3",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: params,
      },
    );

    expect(response.status).toBe(200);
    expect(runtime.calls).toHaveLength(1);
    const received = runtime.calls[0]!.request.args[0];
    expect(received).toBeInstanceOf(URLSearchParams);
    expect((received as URLSearchParams).get("title")).toBe("first");
    expect([...(received as URLSearchParams)]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
  });

  it.each([
    ["8", "application/json"],
    ["3", "application/x-www-form-urlencoded"],
  ])(
    "refuses a format-%s body one byte past the transport ceiling as 413 KST_REQUEST_BODY_TOO_LARGE",
    async (format, contentType) => {
      const fixture = await nativeFixture();
      const runtime = successfulRuntime(`inv:oversize-${format}`);
      const { host } = await hostWith("plain", fixture, runtime);
      // The gateway forwards a server-function body cut to exactly this many bytes.
      const response = await fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(fixture.operationReference.serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKEN}`,
            "x-server-function-format": format,
            "content-type": contentType,
          },
          body: new Uint8Array(MAX_JSON_BODY_BYTES + 1).fill(0x61),
        },
      );

      expect(response.status).toBe(413);
      expect(response.headers.get("x-server-function-error")).toBe("true");
      expect(await response.json()).toMatchObject({
        ok: false,
        code: "KST_REQUEST_BODY_TOO_LARGE",
        fault: "user",
        repair: { id: "reduce-request-size" },
      });
      expect(runtime.calls).toHaveLength(0);
    },
  );

  it("refuses a native body format on a non-POST request", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:form-method");
    const { host } = await hostWith("plain", fixture, runtime);
    const response = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(fixture.operationReference.serverReferenceId)}`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "x-server-function-format": "3",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "title=wrong-method",
      },
    );

    expect(response.status).toBe(405);
    expect(runtime.calls).toHaveLength(0);
  });

  it("publishes one Router flight frame after one durable managed action", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime = successfulRuntime("inv:managed");
    const { host, requests } = await hostWith("preload", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:1",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-single-flight")).toBe("true");
    expect(response.headers.get("x-karst-invocation-id")).toBe("inv:managed:0");
    expect(responseBody(bodyText)).toEqual({
      value: "posted",
      data: { 'echo-query["fresh"]': "fresh" },
    });
    expect(runtime.calls.map((call) => call.request.args)).toEqual([["posted"], ["fresh"]]);
    expect(requests).toEqual([
      {
        serverReferenceId: fixture.operationReference.serverReferenceId,
        transport: "operation",
        args: ["posted"],
      },
      {
        serverReferenceId: fixture.queryReference.serverReferenceId,
        transport: "query",
        args: ["fresh"],
      },
    ]);
  });

  // The gateway forwards the page's Referer under the host's own origin and proves the public one;
  // the request URL names the public origin, so the Referer must too, or the target is refused
  // as single-flight-target-invalid (KST_LIVE_QUERY_ATTACHMENT_REFUSED).
  it("publishes the Router flight frame behind the gateway's proven public origin", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime = successfulRuntime("inv:managed");
    const { host } = await hostWith("preload", fixture, runtime);
    const publicOrigin = "http://127.0.0.1:3000";
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        [HTTP_ENTRY_PUBLIC_ORIGIN_HEADER]: publicOrigin,
        [HTTP_ENTRY_PUBLIC_ORIGIN_CREDENTIAL_HEADER]: httpEntryPublicOriginCredentialV1(
          TOKEN,
          publicOrigin,
        ),
        origin: `http://127.0.0.1:${host.port()}`,
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:1",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
      },
    });

    expect(response.status, bodyText).toBe(200);
    expect(response.headers.get("x-single-flight")).toBe("true");
    expect(responseBody(bodyText)).toEqual({
      value: "posted",
      data: { 'echo-query["fresh"]': "fresh" },
    });
  });

  it.each([
    [false, true],
    [true, true],
    [false, false],
  ])(
    "settles the claimed filtered fallback and prepared reads (top-level=%s, UI binding=%s)",
    async (topLevel, uiBinding) => {
      const { fixture, native, rest, read } = await filteredNativeFixture(topLevel);
      const encoded = encodeTransportTuple(["active"]);
      if (!encoded.ok) throw new Error("fixture arguments cannot encode");
      const header = encodeActiveQueryKeyRequest({
        revision: ACTIVE_QUERY_KEYS_REVISION,
        leafRouteId: rest.routeId,
        matches: routeChainTo(native, rest.routeId, {
          [rest.routeId]: { id: "7", rest: "n/abc" },
        }),
        keys: [
          {
            queryUseSiteId: read.queryUseSiteId,
            queryVersion: read.queryVersion,
            encodedArguments: encoded.encoded,
          },
        ],
      });
      if (header === undefined) throw new Error("fixture header cannot encode");
      const runtime = successfulRuntime("inv:filtered");
      const { uiArtifact: _uiArtifact, ...csrArtifact } = fixture.artifact;
      const selectedFixture: NativeArtifactFixture = uiBinding
        ? fixture
        : { ...fixture, artifact: csrArtifact };
      if (!uiBinding) expect(selectedFixture.artifact.uiArtifact).toBeUndefined();
      const { host } = await hostWith(
        `filtered:${topLevel}:${uiBinding}`,
        selectedFixture,
        runtime,
        UI_RENDER_PINS,
        uiBinding,
      );
      const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["posted"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/p/7/n/abc`,
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: header,
        },
      });
      expect(response.status, bodyText).toBe(200);
      expect(responseBody(bodyText)).toEqual({
        value: "posted",
        data: { 'filtered-query["preload"]': "preload", 'filtered-query["active"]': "active" },
      });
      expect(runtime.calls.map((call) => call.request.args)).toEqual([
        ["posted"],
        ["preload"],
        ["active"],
      ]);
    },
    120_000,
  );

  it("refuses forged route material before the action runs", async () => {
    const { fixture, native, rest, numbered, read } = await filteredNativeFixture();
    const runtime = successfulRuntime("inv:filtered-refusal");
    const { host } = await hostWith("filtered:false:true", fixture, runtime, UI_RENDER_PINS);
    const encoded = encodeTransportTuple(["active"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const key = {
      queryUseSiteId: read.queryUseSiteId,
      queryVersion: read.queryVersion,
      encodedArguments: encoded.encoded,
    };
    const restChain = routeChainTo(native, rest.routeId);
    const cases = [
      {
        name: "an unknown route",
        leaf: "route:foreign",
        matches: [{ routeId: "route:foreign", params: {} }],
        keys: [],
        reason: "single-flight-route-unmatched",
      },
      {
        name: "a chain that skips the root",
        leaf: rest.routeId,
        matches: [{ routeId: rest.routeId, params: {} }],
        keys: [],
        reason: "single-flight-route-unmatched",
      },
      {
        name: "a chain that crosses to another branch",
        leaf: rest.routeId,
        matches: [...routeChainTo(native, numbered.routeId), restChain.at(-1)!],
        keys: [],
        reason: "single-flight-route-unmatched",
      },
      {
        name: "a chain that stops above a leaf",
        leaf: restChain[0]!.routeId,
        matches: restChain.slice(0, 1),
        keys: [],
        reason: "single-flight-route-unmatched",
      },
      {
        name: "a leaf other than the chain's",
        leaf: numbered.routeId,
        matches: restChain,
        keys: [key],
        reason: "active-key-route-mismatch",
      },
      {
        name: "a key that does not belong to the claimed leaf",
        leaf: numbered.routeId,
        matches: routeChainTo(native, numbered.routeId),
        keys: [key],
        reason: "active-key-read-not-admitted",
      },
      {
        name: "a read the image does not have",
        leaf: rest.routeId,
        matches: restChain,
        keys: [{ ...key, queryUseSiteId: "read:foreign" }],
        reason: "active-key-read-not-admitted",
      },
    ];
    for (const row of cases) {
      const header = encodeActiveQueryKeyRequest({
        revision: ACTIVE_QUERY_KEYS_REVISION,
        leafRouteId: row.leaf,
        matches: row.matches,
        keys: row.keys,
      });
      if (header === undefined) throw new Error("fixture header cannot encode");
      const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["posted"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/p/7/n/abc`,
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: header,
        },
      });
      expect(response.status, `${row.name}: ${bodyText}`).toBe(400);
      expect(responseBody(bodyText), row.name).toMatchObject({
        code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
        repair: { params: { reason: row.reason } },
      });
      expect(runtime.calls, row.name).toHaveLength(0);
    }
    const missing = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/p/7/n/abc`,
        "x-single-flight": "true",
      },
    });
    expect(responseBody(missing.bodyText)).toMatchObject({
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: { params: { reason: "active-key-request-missing" } },
    });
    expect(runtime.calls).toHaveLength(0);
  }, 120_000);

  describe("route params", () => {
    const postWith = async (
      matches: readonly ActiveQueryRouteMatch[],
      leafRouteId: string,
      runtime: ServerOperationRuntime,
    ) => {
      const { fixture } = await nestedParamFixture();
      const header = encodeActiveQueryKeyRequest({
        revision: ACTIVE_QUERY_KEYS_REVISION,
        leafRouteId,
        matches,
        keys: [],
      });
      if (header === undefined) throw new Error("fixture header cannot encode");
      const { host } = await hostWith("nested-params", fixture, runtime, UI_RENDER_PINS);
      return hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["posted"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/a/a/b/b`,
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: header,
        },
      });
    };

    // Router hands every level's preload the params of the whole match merged, leaf last
    // (\`createRouteContext\` with \`mergeParams\`), so at /a/a/b/b both levels read "b".
    it("reads every level with Router's merged params, leaf last", async () => {
      const { native, parent, child } = await nestedParamFixture();
      const runtime = successfulRuntime("inv:nested");
      const { response, bodyText } = await postWith(
        routeChainTo(native, child.routeId, {
          [parent.routeId]: { id: "a" },
          [child.routeId]: { id: "b" },
        }),
        child.routeId,
        runtime,
      );
      expect(response.status, bodyText).toBe(200);
      expect(responseBody(bodyText)).toMatchObject({
        value: "posted",
        data: { 'nested-query["b"]': "b" },
      });
      expect(Object.keys((responseBody(bodyText) as { data: object }).data)).toEqual([
        'nested-query["b"]',
      ]);
      expect(runtime.calls.map((call) => call.request.args)).toEqual([["posted"], ["b"]]);
    }, 120_000);

    it("reads a level with no params of its own with the leaf's", async () => {
      const { native, parent, child } = await nestedParamFixture();
      const runtime = successfulRuntime("inv:nested-inherit");
      const { response, bodyText } = await postWith(
        routeChainTo(native, child.routeId, { [parent.routeId]: {}, [child.routeId]: { id: "b" } }),
        child.routeId,
        runtime,
      );
      expect(response.status, bodyText).toBe(200);
      expect(Object.keys((responseBody(bodyText) as { data: object }).data)).toEqual([
        'nested-query["b"]',
      ]);
    }, 120_000);

    it("reads an absent optional param as undefined, as the browser's preload does", async () => {
      const { fixture, native, optionalRoute } = await nestedParamFixture();
      const runtime = successfulRuntime("inv:optional-absent", "none");
      const { response, bodyText } = await postWith(
        routeChainTo(native, optionalRoute.routeId, { [optionalRoute.routeId]: {} }),
        optionalRoute.routeId,
        runtime,
      );
      expect(response.status, bodyText).toBe(200);
      // The key a direct GET of the same read with no argument names.
      const reference = native.serverReferences.find(
        (row) =>
          row.transport === "query" &&
          row.serverReferenceId !== fixture.queryReference.serverReferenceId,
      )!.serverReferenceId;
      expect(Object.keys((responseBody(bodyText) as { data: object }).data)).toEqual([
        (
          admittedDirectQueryRecord(await pinnedOf(fixture), reference, [undefined]) as {
            key: string;
          }
        ).key,
      ]);
      expect(runtime.calls.map((call) => call.request.args)).toEqual([["posted"], [undefined]]);
    }, 120_000);

    it.each<{ readonly name: string; readonly params: Readonly<Record<string, string>> }>([
      { name: "a required param no level names", params: {} },
      { name: "a param named only through Object.prototype", params: { toString: "a" } },
    ])(
      "refuses $name before the action runs",
      async ({ params }) => {
        const { native, parent, child } = await nestedParamFixture();
        const runtime = successfulRuntime("inv:nested-forged");
        const { response, bodyText } = await postWith(
          routeChainTo(native, child.routeId, {
            [parent.routeId]: params,
            [child.routeId]: params,
          }),
          child.routeId,
          runtime,
        );
        expect(response.status, bodyText).toBe(400);
        expect(responseBody(bodyText)).toMatchObject({
          code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
          repair: { params: { reason: "active-key-arguments-invalid" } },
        });
        expect(runtime.calls).toHaveLength(0);
      },
      120_000,
    );

    it("refuses a param the read's contract refuses before the action runs", async () => {
      // A Router query's server function has a canonical contract, which admits any string, so
      // this image's contract is narrowed by hand to reach the check.
      const { fixture, native, parent, child } = await nestedParamFixture();
      const pinned = await pinnedOf(fixture);
      const queryCallable = fixture.queryReference.callableId;
      const row = pinned.selected.operationCatalog.get(queryCallable)!;
      const narrowed = {
        ...pinned,
        selected: {
          ...pinned.selected,
          operationCatalog: new Map([
            ...pinned.selected.operationCatalog,
            [
              queryCallable,
              {
                ...row,
                contract: { ...row.contract!, args: { elements: [{ kind: "number" as const }] } },
              },
            ],
          ]),
        },
      };
      const header = encodeActiveQueryKeyRequest({
        revision: ACTIVE_QUERY_KEYS_REVISION,
        leafRouteId: child.routeId,
        matches: routeChainTo(native, child.routeId, {
          [parent.routeId]: { id: "a" },
          [child.routeId]: { id: "b" },
        }),
        keys: [],
      })!;
      let reads = 0;
      const prepared = await prepareNativeSingleFlight({
        pinned: narrowed,
        serverReferenceId: fixture.operationReference.serverReferenceId,
        request: new Request("http://karst.invalid/_server", {
          method: "POST",
          headers: {
            referer: "http://karst.invalid/a/a/b/b",
            "x-single-flight": "true",
            [ACTIVE_QUERY_KEYS_HEADER]: header,
          },
        }),
        invokeQuery: async () => {
          reads += 1;
          throw new Error("unexpected read");
        },
      });
      expect(prepared).toMatchObject({
        ok: false,
        response: {
          code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
          repair: { params: { reason: "active-key-arguments-invalid" } },
        },
      });
      expect(reads).toBe(0);
    }, 120_000);

    it("reads a forged but valid route as the request's own session, as a direct query could", async () => {
      // The Referer says /a/a/b/b; the chain says /a/b/b/b.
      const { fixture, native, parent, child } = await nestedParamFixture();
      const runtime = successfulRuntime("inv:nested-claim");
      const { response, bodyText } = await postWith(
        routeChainTo(native, child.routeId, {
          [parent.routeId]: { id: "b" },
          [child.routeId]: { id: "b" },
        }),
        child.routeId,
        runtime,
      );
      expect(response.status, bodyText).toBe(200);
      expect(responseBody(bodyText)).toMatchObject({ data: { 'nested-query["b"]': "b" } });
      const [action, read] = runtime.calls;
      expect(read!.authority?.transport).toBe("query");
      expect(read!.authority?.session).toEqual(action!.authority?.session);
      expect(read!.authority?.me).toEqual(action!.authority?.me);
      const reference = fixture.queryReference.serverReferenceId;
      expect(read!.request.args).toEqual(["b"]);
      // The direct GET admission of the same reference and args names the same public key.
      expect(admittedDirectQueryRecord(await pinnedOf(fixture), reference, ["b"])).toMatchObject({
        ok: true,
        key: 'nested-query["b"]',
      });
    }, 120_000);
  });

  it("pairs route-preload coverage with its actual collected query value", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const token = "b".repeat(32);
    const coverage = { revision: 1 as const, rosterRevision: 1, tokens: [token] };
    const encoded = encodeTransportTuple(["fresh"]);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const activeHeader = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-preload",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage,
        },
      ],
    });
    expect(activeHeader).toBeDefined();
    let actionCalls = 0;
    let queryCalls = 0;
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(request, authority): Promise<ServerOperationRuntimeResult> {
        const args = (request as { args: readonly unknown[] }).args;
        if (authority.transport === "query") {
          queryCalls += 1;
          return {
            ok: true,
            invocationId: mintInvocationId("inv:paired:query"),
            outcome: { kind: "succeeded", encodedResult: JSON.stringify("fresh"), result: "fresh" },
            querySnapshot: {
              binding: "paired_binding_1",
              head: { streamId: "project-changes-incarnation-2", position: "7" },
              encodedArguments: encoded.encoded,
              coverage: { revision: 1, rosterRevision: 1, rows: [{ token, status: "uncovered" }] },
            },
          };
        }
        actionCalls += 1;
        return {
          ok: true,
          invocationId: mintInvocationId("inv:paired:action"),
          outcome: { kind: "succeeded", encodedResult: JSON.stringify(args[0]), result: args[0] },
        };
      },
    };
    const { host } = await hostWith("preload", fixture, runtime);
    const send = (header: string) =>
      hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["posted"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/`,
          "x-server-function-instance": "managed-action:paired",
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: header,
        },
      });
    const result = await send(activeHeader!);
    expect(result.response.status).toBe(200);
    const body = responseBody(result.bodyText) as {
      value: unknown;
      data: Record<string, unknown>;
      karstQueries: Record<string, unknown>;
    };
    const key = 'echo-query["fresh"]';
    expect(body.value).toBe("posted");
    expect(body.data).toEqual({ [key]: "fresh" });
    expect(
      validateQueryResponseMetadataV3(body.karstQueries[key], {
        queryKey: key,
        sourceServerReferenceId: fixture.queryReference.serverReferenceId,
        encodedArguments: encoded.encoded,
        payload: body.data[key],
        coverageRequest: coverage,
      }),
    ).toMatchObject({
      binding: "paired_binding_1",
      head: { position: "7" },
      coverage: { rows: [{ token, status: "uncovered" }] },
    });
    expect(actionCalls).toBe(1);
    expect(queryCalls).toBe(1);

    const wrongArgs = encodeTransportTuple(["other"]);
    expect(wrongArgs.ok).toBe(true);
    if (!wrongArgs.ok) return;
    const forged = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-preload",
          queryVersion: "echo-query.v1",
          encodedArguments: wrongArgs.encoded,
          coverage,
        },
      ],
    });
    const refused = await send(forged!);
    expect(refused.response.status).toBe(400);
    expect(responseBody(refused.bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: { params: { reason: "active-key-preload-mismatch" } },
    });
    expect(actionCalls).toBe(1);
    expect(queryCalls).toBe(1);
  });

  it.each([
    { selection: undefined, collected: true },
    { selection: "echo-query", collected: true },
    { selection: 'echo-query["fresh"]', collected: true },
    { selection: "*", collected: true },
    { selection: "", collected: false },
    { selection: "invoices", collected: false },
  ])(
    "collects and forwards the committed selection $selection in the managed response",
    async ({ selection, collected }) => {
      const fixture = withSingleFlightProjection(await nativeFixture());
      const runtime = successfulRuntime("inv:selected", undefined, selection);
      const { host, requests } = await hostWith("preload", fixture, runtime);
      const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["posted"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/`,
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
        },
      });
      expect(response.status, bodyText).toBe(200);
      expect(response.headers.get("x-single-flight")).toBe("true");
      expect(response.headers.get("x-revalidate")).toBe(selection ?? null);
      expect(responseBody(bodyText)).toEqual({
        value: "posted",
        data: collected ? { 'echo-query["fresh"]': "fresh" } : {},
      });
      // An excluded read never executes: the action is the only server call.
      expect(runtime.calls.map((call) => call.request.args)).toEqual(
        collected ? [["posted"], ["fresh"]] : [["posted"]],
      );
      expect(requests.map((request) => request.transport)).toEqual(
        collected ? ["operation", "query"] : ["operation"],
      );
    },
  );

  it("forwards a committed selection on a direct action response without collecting", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime = successfulRuntime("inv:direct-selected", undefined, "echo-query");
    const { host } = await hostWith("preload", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["direct"],
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-single-flight")).toBeNull();
    expect(response.headers.get("x-revalidate")).toBe("echo-query");
    expect(responseBody(bodyText)).toBe("direct");
    expect(runtime.calls).toHaveLength(1);
  });

  it("keeps a direct call to an action source on the plain Solid response", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime = successfulRuntime("inv:direct");
    const { host, requests } = await hostWith("preload", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["direct"],
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-single-flight")).toBeNull();
    expect(response.headers.get("x-revalidate")).toBeNull();
    expect(responseBody(bodyText)).toBe("direct");
    expect(runtime.calls).toHaveLength(1);
    expect(requests).toEqual([
      {
        serverReferenceId: fixture.operationReference.serverReferenceId,
        transport: "operation",
        args: ["direct"],
      },
    ]);
  });

  it("refuses an incomplete managed-action request before mutation", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime = successfulRuntime("inv:missing-active-view");
    const { host, requests } = await hostWith("preload", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["must-not-run"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:missing-active-view",
        "x-single-flight": "true",
      },
    });

    expect(response.status).toBe(400);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: {
        id: "use-opaque-query-ref",
        params: { reason: "active-key-request-missing" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("refuses a single-flight claim for a non-action reference", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:forged-managed-action");
    const { host, requests } = await hostWith("plain", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["must-not-run"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:forged",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
      },
    });

    expect(response.status).toBe(400);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: {
        id: "use-opaque-query-ref",
        params: { reason: "single-flight-action-not-admitted" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("publishes an admitted active-key argument in the same managed response", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture(), "active-key");
    const runtime = successfulRuntime("inv:active");
    const { host, requests } = await hostWith("active-key", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:active",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: activeKeyHeader("active"),
      },
    });

    expect(response.status).toBe(200);
    expect(responseBody(bodyText)).toEqual({
      value: "posted",
      data: { 'echo-query["active"]': "active" },
    });
    expect(runtime.calls.map((call) => call.request.args)).toEqual([["posted"], ["active"]]);
    expect(requests[1]).toEqual({
      serverReferenceId: fixture.queryReference.serverReferenceId,
      transport: "query",
      args: ["active"],
    });
  });

  it("shares one direct query projection when two admitted sites have one producer and key, and tells no match from two", async () => {
    const equivalent = withSingleFlightProjection(
      await nativeFixture(),
      "active-key",
      "equivalent",
    );
    const selected = await selectedArtifact(equivalent);
    const pinned = fakeServing(equivalent.artifact, selected).pin();
    const key = 'echo-query["fresh"]';
    expect(
      admittedDirectQueryRecord(
        pinned,
        equivalent.queryReference.serverReferenceId,
        ["fresh"],
        key,
      ),
    ).toMatchObject({ ok: true, key, record: { queryVersion: "echo-query.v1" } });
    // No producer derives the key from these arguments: a client keyed by another rule, or a forged
    // key. That is no ambiguity.
    for (const requested of ["forged", 'echo-query["other"]'])
      expect(
        admittedDirectQueryRecord(
          pinned,
          equivalent.queryReference.serverReferenceId,
          ["fresh"],
          requested,
        ),
      ).toEqual({ ok: false, reason: "query-producer-missing" });
    // Arguments outside the transport contract (a function) are the caller's.
    expect(
      admittedDirectQueryRecord(
        pinned,
        equivalent.queryReference.serverReferenceId,
        [() => 1],
        key,
      ),
    ).toEqual({ ok: false, reason: "active-key-arguments-invalid" });

    const different = withSingleFlightProjection(
      await nativeFixture(),
      "active-key",
      "different-version",
    );
    const differentSelected = await selectedArtifact(different);
    expect(
      admittedDirectQueryRecord(
        fakeServing(different.artifact, differentSelected).pin(),
        different.queryReference.serverReferenceId,
        ["fresh"],
        key,
      ),
    ).toEqual({ ok: false, reason: "query-producer-ambiguous" });
  });

  it("collects equivalent same-key active sites in one action flight", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture(), "active-key", "equivalent");
    const encoded = encodeTransportTuple(["active"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const firstToken = "a".repeat(32);
    const secondToken = "b".repeat(32);
    const coverage = { revision: 1 as const, rosterRevision: 7, tokens: [firstToken, secondToken] };
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-active",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage,
        },
        {
          queryUseSiteId: "read:echo-sibling",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage,
        },
      ],
    });
    if (header === undefined) throw new Error("fixture header cannot encode");
    let actionCalls = 0;
    let queryCalls = 0;
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(request, authority): Promise<ServerOperationRuntimeResult> {
        const value = (request as { args: readonly unknown[] }).args[0];
        if (authority.transport === "query") {
          queryCalls += 1;
          return {
            ok: true,
            invocationId: mintInvocationId("inv:equivalent:query"),
            outcome: { kind: "succeeded", encodedResult: JSON.stringify(value), result: value },
            querySnapshot: {
              binding: "binding_equivalent",
              encodedArguments: encoded.encoded,
              head: { streamId: "stream:equivalent", position: "4" },
              coverage: {
                revision: 1,
                rosterRevision: coverage.rosterRevision,
                rows: [
                  { token: firstToken, status: "uncovered" },
                  { token: secondToken, status: "uncovered" },
                ],
              },
            },
          };
        }
        actionCalls += 1;
        return {
          ok: true,
          invocationId: mintInvocationId("inv:equivalent:action"),
          outcome: { kind: "succeeded", encodedResult: JSON.stringify(value), result: value },
        };
      },
    };
    const { host, requests } = await hostWith("active-key:equivalent", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:equivalent-active",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: header,
      },
    });
    expect(response.status, bodyText).toBe(200);
    const body = responseBody(bodyText) as {
      value: unknown;
      data: Record<string, unknown>;
      karstQueries: Record<string, unknown>;
    };
    const key = 'echo-query["active"]';
    expect(body).toMatchObject({ value: "posted", data: { [key]: "active" } });
    expect(
      validateQueryResponseMetadataV3(body.karstQueries[key], {
        queryKey: key,
        sourceServerReferenceId: fixture.queryReference.serverReferenceId,
        encodedArguments: encoded.encoded,
        payload: body.data[key],
        coverageRequest: coverage,
      }),
    ).toMatchObject({
      coverage: {
        rosterRevision: 7,
        rows: [
          { token: firstToken, status: "uncovered" },
          { token: secondToken, status: "uncovered" },
        ],
      },
    });
    expect(requests.filter((request) => request.transport === "query")).toHaveLength(1);
    expect(actionCalls).toBe(1);
    expect(queryCalls).toBe(1);
  });

  it("uses active sibling coverage when the shared preload has no managed roster", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture(), "route-preload", "mixed");
    const encoded = encodeTransportTuple(["fresh"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const token = "c".repeat(32);
    const coverage = { revision: 1 as const, rosterRevision: 3, tokens: [token] };
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-sibling",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage,
        },
      ],
    });
    if (header === undefined) throw new Error("fixture header cannot encode");
    let actionCalls = 0;
    let queryCalls = 0;
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(request, authority): Promise<ServerOperationRuntimeResult> {
        const value = (request as { args: readonly unknown[] }).args[0];
        if (authority.transport === "query") {
          queryCalls += 1;
          return {
            ok: true,
            invocationId: mintInvocationId("inv:mixed:query"),
            outcome: { kind: "succeeded", encodedResult: JSON.stringify(value), result: value },
            querySnapshot: {
              binding: "binding_mixed",
              encodedArguments: encoded.encoded,
              head: { streamId: "stream:mixed", position: "4" },
              coverage: {
                revision: 1,
                rosterRevision: coverage.rosterRevision,
                rows: [{ token, status: "uncovered" }],
              },
            },
          };
        }
        actionCalls += 1;
        return {
          ok: true,
          invocationId: mintInvocationId("inv:mixed:action"),
          outcome: { kind: "succeeded", encodedResult: JSON.stringify(value), result: value },
        };
      },
    };
    const { host, requests } = await hostWith("preload:mixed", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["posted"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:mixed-shared",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: header,
      },
    });
    expect(response.status, bodyText).toBe(200);
    const body = responseBody(bodyText) as {
      data: Record<string, unknown>;
      karstQueries: Record<string, unknown>;
    };
    const key = 'echo-query["fresh"]';
    expect(body.data).toEqual({ [key]: "fresh" });
    expect(
      validateQueryResponseMetadataV3(body.karstQueries[key], {
        queryKey: key,
        sourceServerReferenceId: fixture.queryReference.serverReferenceId,
        encodedArguments: encoded.encoded,
        payload: body.data[key],
        coverageRequest: coverage,
      }),
    ).toMatchObject({ coverage: { rosterRevision: 3, rows: [{ token, status: "uncovered" }] } });
    expect(requests.filter((request) => request.transport === "query")).toHaveLength(1);
    expect(actionCalls).toBe(1);
    expect(queryCalls).toBe(1);
  });

  it("refuses differing complete rosters for one shared query before the action runs", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture(), "active-key", "equivalent");
    const encoded = encodeTransportTuple(["active"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-active",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage: { revision: 1, rosterRevision: 1, tokens: ["a".repeat(32)] },
        },
        {
          queryUseSiteId: "read:echo-sibling",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
          coverage: { revision: 1, rosterRevision: 2, tokens: ["b".repeat(32)] },
        },
      ],
    });
    if (header === undefined) throw new Error("fixture header cannot encode");
    const runtime = successfulRuntime("inv:conflicting-rosters");
    const { host, requests } = await hostWith("active-key:equivalent", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["must-not-run"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:conflicting-rosters",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: header,
      },
    });
    expect(response.status).toBe(400);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: {
        id: "use-opaque-query-ref",
        params: { reason: "single-flight-shared-key-ambiguous" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("refuses conflicting same-key query versions before the action runs", async () => {
    const fixture = withSingleFlightProjection(
      await nativeFixture(),
      "active-key",
      "different-version",
    );
    const encoded = encodeTransportTuple(["active"]);
    if (!encoded.ok) throw new Error("fixture arguments cannot encode");
    const header = encodeActiveQueryKeyRequest({
      revision: ACTIVE_QUERY_KEYS_REVISION,
      leafRouteId: "route:root",
      matches: [{ routeId: "route:root", params: {} }],
      keys: [
        {
          queryUseSiteId: "read:echo-active",
          queryVersion: "echo-query.v1",
          encodedArguments: encoded.encoded,
        },
        {
          queryUseSiteId: "read:echo-sibling",
          queryVersion: "echo-query.v2",
          encodedArguments: encoded.encoded,
        },
      ],
    });
    if (header === undefined) throw new Error("fixture header cannot encode");
    const runtime = successfulRuntime("inv:conflicting-active");
    const { host, requests } = await hostWith("active-key:different-version", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["must-not-run"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:conflicting-active",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: header,
      },
    });
    expect(response.status).toBe(400);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: {
        id: "use-opaque-query-ref",
        params: { reason: "single-flight-shared-key-ambiguous" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("refuses a direct GET whose key two query versions derive, and one no producer derives", async () => {
    const fixture = withSingleFlightProjection(
      await nativeFixture(),
      "active-key",
      "different-version",
    );
    const runtime = successfulRuntime("inv:direct-ambiguous");
    const { host, requests } = await hostWith("active-key:different-version", fixture, runtime);
    const path =
      `/_server/data/${encodeURIComponent(fixture.queryReference.serverReferenceId)}` +
      `?args=${encodeURIComponent(JSON.stringify(["fresh"]))}`;
    const read = (key: string) =>
      hostRequest(host, "GET", path, { headers: { [DIRECT_QUERY_KEY_HEADER]: key } });
    const two = await read('echo-query["fresh"]');
    expect(two.response.status).toBe(400);
    expect(JSON.parse(two.bodyText)).toMatchObject({
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      fault: "user",
      repair: { id: "use-opaque-query-ref", params: { reason: "query-producer-ambiguous" } },
    });
    const none = await read('echo-query["other"]');
    expect(none.response.status).toBe(500);
    expect(JSON.parse(none.bodyText)).toMatchObject({
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "query-producer-missing" } },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("refuses a forged active-key version before the durable action runs", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture(), "active-key");
    const runtime = successfulRuntime("inv:forged-active");
    const { host, requests } = await hostWith("active-key", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["must-not-run"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:forged",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: activeKeyHeader("active", "echo-query.forged"),
      },
    });

    expect(response.status).toBe(400);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_LIVE_QUERY_ATTACHMENT_REFUSED",
      repair: {
        id: "use-opaque-query-ref",
        params: { reason: "active-key-version-mismatch" },
      },
    });
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  // The write has committed, so a read that fails after it answers the action's result without
  // flight data: the client then reads again, and the failed read fails on its own read.
  it.each([
    {
      name: "answers a coded failure",
      read: (): Promise<ServerOperationRuntimeResult> =>
        Promise.resolve({
          ok: false,
          invocationId: mintInvocationId("inv:query-failure:read"),
          handlerReject: { code: "QUERY_FAILED", fault: "user" },
        }),
    },
    {
      name: "throws synchronously",
      read: (): Promise<ServerOperationRuntimeResult> => {
        throw new Error("read threw");
      },
    },
    {
      name: "rejects",
      read: (): Promise<ServerOperationRuntimeResult> => Promise.reject(new Error("read rejected")),
    },
  ])("answers the committed action's result when a collected read $name", async ({ read }) => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    let calls = 0;
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      invoke(request): Promise<ServerOperationRuntimeResult> {
        calls += 1;
        if (calls > 1) return read();
        const args = (request as { readonly args: readonly unknown[] }).args;
        return Promise.resolve({
          ok: true,
          invocationId: mintInvocationId("inv:query-failure:action"),
          outcome: {
            kind: "succeeded",
            encodedResult: JSON.stringify(args[0]),
            result: args[0],
            revalidate: "echo-query",
          },
        });
      },
    };
    const { host, requests } = await hostWith("preload", fixture, runtime);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let exchange: Awaited<ReturnType<typeof hostRequest>>;
    let lines: string[];
    try {
      exchange = await hostRequest(host, "POST", "/_server", {
        id: fixture.operationReference.serverReferenceId,
        body: ["committed"],
        headers: {
          referer: `http://127.0.0.1:${host.port()}/`,
          "x-server-function-instance": "managed-action:query-failure",
          "x-single-flight": "true",
          [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
        },
      });
    } finally {
      lines = logged.mock.calls.map((call) => String(call[0]));
      logged.mockRestore();
    }
    const { response, bodyText } = exchange;

    expect(response.status, bodyText).toBe(200);
    expect(response.headers.get("x-single-flight")).toBeNull();
    expect(response.headers.get("x-server-function-error")).toBeNull();
    expect(response.headers.get("x-karst-invocation-id")).toBe("inv:query-failure:action");
    // The committed selection still reaches Router, which then reads what it names again.
    expect(response.headers.get("x-revalidate")).toBe("echo-query");
    expect(responseBody(bodyText)).toBe("committed");
    expect(requests.map((request) => request.transport)).toEqual(["operation", "query"]);
    // The host log names the action and the failed query, never the read's arguments.
    const line = lines.find((text) => text.includes("single-flight-collection-failed"));
    expect(line, lines.join("\n")).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({
      event: "single-flight-collection-failed",
      invocationId: "inv:query-failure:action",
      reason: expect.stringMatching(/^query \S+ produced no value$/u),
    });
    expect(line).not.toContain("fresh");
  });

  it("refuses an action that fails before commit, and runs no read", async () => {
    const fixture = withSingleFlightProjection(await nativeFixture());
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      invoke: async (): Promise<ServerOperationRuntimeResult> => ({
        ok: false,
        invocationId: mintInvocationId("inv:action-failure"),
        handlerReject: { code: "ACTION_FAILED", fault: "user" },
      }),
    };
    const { host, requests } = await hostWith("preload", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["refused"],
      headers: {
        referer: `http://127.0.0.1:${host.port()}/`,
        "x-server-function-instance": "managed-action:action-failure",
        "x-single-flight": "true",
        [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
      },
    });

    expect(response.status, bodyText).not.toBe(200);
    expect(response.headers.get("x-server-function-error")).toBe("true");
    expect(response.headers.get("x-single-flight")).toBeNull();
    expect(response.headers.get("x-karst-invocation-id")).toBe("inv:action-failure");
    expect(responseBody(bodyText)).toMatchObject({ ok: false, code: "ACTION_FAILED" });
    expect(requests.map((request) => request.transport)).toEqual(["operation"]);
  });

  // A read's value the anonymous surface refuses must not refuse the committed action with it.
  it("answers the committed action's result when the anonymous surface refuses its flight data", async () => {
    // The anonymous profile's app id grammar admits no `:` in the tenant.
    const shared = withSingleFlightProjection(await nativeFixture());
    const fixture = { ...shared, artifact: { ...shared.artifact, tenantId: "native-solid-test" } };
    const reservation = createServer();
    await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
    const port = (reservation.address() as AddressInfo).port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`;
    const profile = validateAnonymousPerimeterConfig({
      localAppId: `local-app:${fixture.artifact.tenantId}`,
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: origin,
      origin,
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    if ("refusal" in profile) throw new Error(profile.refusal.message);
    const secret = "sk-planted0123456789";
    let calls = 0;
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      invoke: async (request): Promise<ServerOperationRuntimeResult> => {
        calls += 1;
        const value = calls === 1 ? (request as { args: readonly unknown[] }).args[0] : secret;
        return {
          ok: true,
          invocationId: mintInvocationId(`inv:anonymous-flight:${calls}`),
          outcome: { kind: "succeeded", encodedResult: JSON.stringify(value), result: value },
        };
      },
    };
    const { host, deferred } = await startHost(fixture, PINS, true, { port, profile: profile.ok });
    try {
      deferred.bind(
        createOperationInvocationService({ serving: host.operationServingAuthority(), runtime }),
      );
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      let lines: string[];
      let response: Response;
      let bodyText: string;
      try {
        response = await fetch(
          `${origin}/_server/data/${encodeURIComponent(fixture.operationReference.serverReferenceId)}`,
          {
            method: "POST",
            headers: {
              origin,
              referer: `${origin}/`,
              "content-type": "application/json",
              "x-server-function-format": "8",
              "x-server-function-instance": "managed-action:anonymous",
              "x-single-flight": "true",
              [ACTIVE_QUERY_KEYS_HEADER]: emptyActiveKeyHeader(),
            },
            body: JSON.stringify(["committed"]),
          },
        );
        bodyText = await response.text();
      } finally {
        lines = logged.mock.calls.map((call) => String(call[0]));
        logged.mockRestore();
      }
      expect(response.status, bodyText).toBe(200);
      expect(response.headers.get("x-single-flight")).toBeNull();
      expect(responseBody(bodyText)).toBe("committed");
      expect(deferred.requests.map((request) => request.transport)).toEqual(["operation", "query"]);
      const line = lines.find((text) => text.includes("single-flight-collection-failed"));
      expect(line, lines.join("\n")).toBeDefined();
      expect(JSON.parse(line!)).toMatchObject({
        invocationId: "inv:anonymous-flight:1",
        reason: "flight data refused on the anonymous surface",
      });
    } finally {
      await host.close();
    }
  });

  it("refuses GET when the admitted query reference has no query projection", async () => {
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:get");
    const { host, requests } = await hostWith("plain", fixture, runtime);
    const path =
      `/_server/data/${encodeURIComponent(fixture.queryReference.serverReferenceId)}` +
      `?args=${encodeURIComponent(JSON.stringify(["queried"]))}`;
    const { response, bodyText } = await hostRequest(host, "GET", path);

    expect(response.status).toBe(500);
    expect(JSON.parse(bodyText)).toMatchObject({
      ok: false,
      code: "KST_QUERY_HOST_AUTHORITY_FAILED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "query-projection-missing" },
      },
    });
    expect(response.headers.get("x-server-function-format")).toBe("8");
    expect(response.headers.get("x-karst-invocation-id")).toBeNull();
    expect(runtime.calls).toHaveLength(0);
    expect(requests).toEqual([]);
  });

  it("projects an invocation error to Solid headers without putting its id in the body", async () => {
    const fixture = await nativeFixture();
    const invocationId = mintInvocationId("inv:error:0");
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(): Promise<ServerOperationRuntimeResult> {
        return {
          ok: false,
          invocationId,
          handlerReject: {
            code: "APP_HANDLER_FAILURE",
            fault: "user",
          },
        };
      },
    };
    const { host, requests } = await hostWith("plain", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["fails"],
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("x-server-function-format")).toBe("8");
    expect(response.headers.get("x-server-function-error")).toBe("true");
    expect(response.headers.get("x-karst-invocation-id")).toBe(invocationId);
    expect(bodyText).not.toContain(invocationId);
    expect(responseBody(bodyText)).toEqual({
      ok: false,
      code: "APP_HANDLER_FAILURE",
      fault: "user",
      message: "APP_HANDLER_FAILURE",
    });
    expect(requests).toEqual([
      {
        serverReferenceId: fixture.operationReference.serverReferenceId,
        transport: "operation",
        args: ["fails"],
      },
    ]);
  });

  it.each([
    ["before acceptance", undefined],
    ["after acceptance", "inv:quota:0"],
  ] as const)("projects a quota refusal %s with its fixed message and repair", async (_, id) => {
    const fixture = await nativeFixture();
    const repair = { id: "free-browser-storage", params: { component: "browser-sqlite" } };
    const runtime: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(): Promise<ServerOperationRuntimeResult> {
        return {
          ok: false,
          ...(id === undefined ? {} : { invocationId: mintInvocationId(id) }),
          handlerReject: { code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED", fault: "user", repair },
        };
      },
    };
    const { host } = await hostWith(`quota-${id ?? "pre"}`, fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: fixture.operationReference.serverReferenceId,
      body: ["refused"],
    });

    expect(response.status).toBe(400);
    expect(response.headers.get("x-server-function-error")).toBe("true");
    expect(response.headers.get("x-karst-invocation-id")).toBe(id ?? null);
    expect(responseBody(bodyText)).toEqual({
      ok: false,
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      message:
        "KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (browser-sqlite): storage is full",
      repair,
    });
  });

  it("refuses a callable key, which compiled client code names, as an unknown reference", async () => {
    // A native form posted before hydration reaches `fn.url`, the callable key; the host resolves
    // only the release's reference ids (pre-hydration native form posts are unsupported).
    const fixture = await nativeFixture();
    const runtime = successfulRuntime("inv:callable-key");
    const { host } = await hostWith("callable-key", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: nativeCallableKeyOf(fixture.operationReference),
      body: ["must-not-run"],
    });

    expect(response.status).toBe(404);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
    });
    expect(runtime.calls).toHaveLength(0);
  });

  it("does not fall back from an unadmitted Solid id to an executable module route", async () => {
    const fixture = withExecutableModuleRoute(
      await nativeFixture(),
      "module-fallback",
      "module-fallback-handler",
    );
    const runtime = successfulRuntime("inv:no-module-fallback");
    const { host } = await hostWith("module-fallback", fixture, runtime);
    const { response, bodyText } = await hostRequest(host, "POST", "/_server", {
      id: "module-fallback-handler",
      body: ["must-not-run"],
    });

    expect(response.status).toBe(404);
    expect(responseBody(bodyText)).toMatchObject({
      ok: false,
      code: "KST_SERVER_OPERATION_ROUTE_NOT_FOUND",
    });
    expect(runtime.calls).toHaveLength(0);
  });
});
