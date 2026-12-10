import type { QueryScopeId } from "@karst/server-operation/query";
import type { ChangeCursor, ChangeRead } from "@karst/server-operation/query";

import type { ArtifactPins, VersionArtifact } from "../src/artifact.js";
import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryReadDependency,
  type QueryRefreshBindingIdentity,
  type QueryRefreshBindingRecord,
} from "../src/query-refresh-binding.js";
import type { QueryRefreshWirePort } from "../src/query-wire.js";

export const QUERY_WIRE_PINS = Object.freeze({
  programId: "program:query-wire",
  activationId: "activation:query-wire",
});
const QUERY_WIRE_SOURCE = [
  'import { query } from "@solidjs/router";',
  'import { withLiveRefresh } from "karst/reactive-data";',
  'import { createMemo } from "solid-js";',
  'export async function listOpenTodos(done: boolean): Promise<readonly string[]> { "use server"; return []; }',
  'export const openTodos = withLiveRefresh(query(listOpenTodos, "open-todos"));',
  "export function QueryWireSubject() { const todos = createMemo(() => openTodos(false)); return <div>{todos()}</div>; }",
  "",
].join("\n");
export const QUERY_WIRE_HEAD: ChangeCursor = Object.freeze({
  streamId: "stream:query-wire",
  position: "0",
});

export async function queryWireArtifact(
  tenantId: string,
  pins: ArtifactPins = QUERY_WIRE_PINS,
): Promise<VersionArtifact> {
  const project = await deriveProject(
    [
      {
        path: "app/linked.tsx",
        source: QUERY_WIRE_SOURCE,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  if (
    project.nativeServerReferences === undefined ||
    project.nativeRouterQueryReferences === undefined ||
    project.nativeRouterQueries === undefined ||
    project.nativeSolidDataCompileWitness === undefined ||
    project.nativeRouterActions === undefined
  ) {
    throw new Error("query-wire fixture derivation was incomplete");
  }
  const queries = project.nativeRouterQueries.queries;
  if (queries.length !== 1) {
    throw new Error(`query-wire fixture derived ${queries.length} queries, expected 1`);
  }
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences,
    queryReferences: project.nativeRouterQueryReferences.serverReferences,
    queryCensus: project.nativeRouterQueries,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "app/linked.tsx#QueryWireSubject",
    }),
    routerActions: project.nativeRouterActions,
  });
  return buildAcceptedProjectArtifact({
    project,
    tenantId,
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    coordinate: {
      kind: "publication",
      versionId: "artifact:query-wire",
      carrierPath: "app/linked.tsx",
    },
    nativeSolidDataOperations,
  });
}

export function queryWireBody(
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    bindings: ["query-wire-binding-handle"],
    ...extra,
  });
}

export function queryRefreshBody(
  ...bindings: readonly string[]
): Readonly<{ readonly bindings: readonly string[] }> {
  return Object.freeze({ bindings });
}

/** A binding whose dependency could not be proven: every change is relevant. */
export const UNKNOWN_READS: QueryReadDependency = Object.freeze({ kind: "unknown" });

export function emptyAfterHeadRead(head: ChangeCursor = QUERY_WIRE_HEAD): ChangeRead {
  return Object.freeze({
    type: "incremental",
    head,
    floor: Object.freeze({ streamId: head.streamId, position: "0" }),
    groups: Object.freeze([]),
  });
}

export function factAfterHeadRead(
  secretTable = "task",
  head: ChangeCursor = Object.freeze({
    streamId: QUERY_WIRE_HEAD.streamId,
    position: "1",
  }),
): ChangeRead {
  return Object.freeze({
    type: "incremental",
    head,
    floor: Object.freeze({ streamId: head.streamId, position: "0" }),
    groups: Object.freeze([
      Object.freeze({
        cursor: head,
        facts: Object.freeze([Object.freeze({ kind: "row" as const, table: secretTable })]),
      }),
    ]),
  });
}

/** The producer scan step over one scripted journal read per scan. */
export function scriptedScan(
  registry: ReturnType<typeof createQueryRefreshBindingRegistry>,
  read: (handle: string) => ChangeRead | Promise<ChangeRead>,
): QueryRefreshWirePort["scanBinding"] {
  return async (handle: string) => {
    if (registry.lookup(handle) === undefined) return undefined;
    return registry.applyScan(handle, await read(handle));
  };
}

export function scriptedRefreshPort(options: {
  readonly identity: QueryRefreshBindingIdentity;
  readonly head?: ChangeCursor;
  readonly read?: ChangeRead;
}): {
  readonly port: QueryRefreshWirePort;
  readonly record: QueryRefreshBindingRecord;
  readonly registry: ReturnType<typeof createQueryRefreshBindingRegistry>;
} {
  const registry = createQueryRefreshBindingRegistry();
  const binding = registry.mint(options.identity, options.head ?? QUERY_WIRE_HEAD, UNKNOWN_READS);
  const record = registry.lookup(binding.handle)!;
  const read = options.read ?? emptyAfterHeadRead(options.head ?? QUERY_WIRE_HEAD);
  const port: QueryRefreshWirePort = Object.freeze({
    lookup: (handle: string) => registry.lookup(handle),
    scanBinding: scriptedScan(registry, () => read),
  });
  return { port, record, registry };
}

export function mintQueryWireIdentity(
  overrides: Partial<QueryRefreshBindingIdentity> & {
    readonly versionId?: string;
    readonly encodedArguments?: string;
    readonly scope?: QueryScopeId;
    readonly sessionIncarnation?: number;
    readonly callerRoles?: string;
  } = {},
): QueryRefreshBindingIdentity {
  return Object.freeze({
    sessionId: overrides.sessionId ?? "session:query-wire",
    sessionIncarnation: overrides.sessionIncarnation ?? 1,
    userId: overrides.userId ?? null,
    userSessionId: null,
    callerRoles: overrides.callerRoles ?? null,
    releaseImageId:
      overrides.releaseImageId ??
      ("b3:query-wire-image" as QueryRefreshBindingIdentity["releaseImageId"]),
    activationId: overrides.activationId ?? QUERY_WIRE_PINS.activationId,
    query: Object.freeze({
      versionId: (overrides.query?.versionId ??
        overrides.versionId ??
        "b3:query-wire-version") as QueryRefreshBindingIdentity["query"]["versionId"],
      encodedArguments:
        overrides.query?.encodedArguments ?? overrides.encodedArguments ?? "[false]",
      scope:
        overrides.query?.scope ??
        overrides.scope ??
        (Object.freeze(Object.create(null)) as QueryScopeId),
    }),
    generation: overrides.generation ?? 1,
  });
}
