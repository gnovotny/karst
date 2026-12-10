import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManagedResourceRegistry } from "@karst/client-runtime";
import {
  InvocationRuntime,
  createHttpInvocationTransport,
  type InvocationFetch,
  type InvocationHandle,
  type InvocationTransportPort,
} from "@karst/client-runtime";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { renderKarstMetadataDdl } from "@karst/db/shape";
import {
  mintInvocationId,
  mintServerFunctionRef,
  type InvocationId,
  type ServerFunctionRef,
} from "@karst/server-operation/host";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { createOperationInvocationService } from "../src/operation-ingress.js";
import {
  createServerOperationRuntime,
  type RuntimeInvocationHandle,
  type ServerOperationRuntime,
} from "../src/server-operation-runtime.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";

import {
  openPostgresTestDatabaseLease,
  type PostgresTestDatabaseLease,
} from "./fixtures/postgres-test-database.js";

const BUDGETS = {
  allocPerRequest: 100_000_000,
  residueDeadlineMs: 2_000,
} as const;

const RAW_ERROR = "password=hunter2 provider payload";
const RAW_STACK = "Error: provider failed\n    at private-provider.ts:1:1";

interface BuiltArtifact {
  readonly artifact: VersionArtifact;
  readonly callables: {
    readonly echo: string;
    readonly find: string;
    readonly fail: string;
    readonly unknown: string;
  };
  readonly occurrences: {
    readonly echo: { readonly ownerId: string; readonly declaration: string };
    readonly find: { readonly ownerId: string; readonly declaration: string };
    readonly fail: { readonly ownerId: string; readonly declaration: string };
  };
  readonly refs: {
    readonly echo: ServerFunctionRef<readonly [string], string>;
    readonly find: ServerFunctionRef<
      readonly [string],
      { readonly ok: false; readonly reason: "not-found" }
    >;
    readonly fail: ServerFunctionRef<readonly [string], string>;
    readonly unknown: ServerFunctionRef<readonly [string], unknown>;
  };
  readonly serverReferenceIds: {
    readonly echo: string;
    readonly find: string;
    readonly fail: string;
  };
}

interface WireObservation {
  readonly request: unknown;
  readonly status: number;
  readonly responseText: string;
}

async function buildFixture(suffix: string): Promise<BuiltArtifact> {
  const pins = {
    programId: `program:v01-live:${suffix}`,
    activationId: `activation:v01-live:${suffix}`,
  };
  const project = await deriveProject(
    [
      {
        path: "app/operations.tsx",
        source: `"use server";
"use esm";
export async function echo(value: string): Promise<string> { return value; }
export async function find(value: string): Promise<
  { ok: true; value: string } | { ok: false; reason: "not-found" }
> { return { ok: false, reason: "not-found" }; }
export async function fail(value: string): Promise<string> { JSON.parse("broken"); return value; }
`,
      },
      {
        path: "app/client.tsx",
        source: `import { action } from "@solidjs/router";
import { echo, find, fail } from "./operations";
export const echoInvocation = action(echo);
export const findInvocation = action(find);
export const failInvocation = action(fail);
export function TodoApp() { return <div>Todo invocation subject</div>; }
`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  const operations = project.files.find((file) => file.path === "app/operations.tsx");
  if (
    operations === undefined ||
    project.nativeServerReferences === undefined ||
    project.nativeRouterQueryReferences === undefined ||
    project.nativeRouterQueries === undefined ||
    project.nativeSolidDataCompileWitness === undefined ||
    project.nativeRouterActions === undefined
  ) {
    throw new Error("native invocation fixture derivation incomplete");
  }
  const nativeSolidDataOperations = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences,
    queryReferences: project.nativeRouterQueryReferences.serverReferences,
    queryCensus: project.nativeRouterQueries,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness,
      generatedRootEntrySlot: "app/client.tsx#TodoApp",
    }),
    routerActions: project.nativeRouterActions,
  });
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: `tenant:v01-live:${suffix}`,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: operations.path,
      imports: operations.imports,
      serverOperations: project.serverOperations,
      nativeSolidDataOperations,
      publication: { versionId: `v01-live-${suffix}`, carrierPath: operations.path },
    },
  });
  const native = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
  const reference = (name: string) => {
    const row = native.serverReferences.find((candidate) => candidate.exportName === name);
    if (row === undefined) throw new Error(`fixture has no server reference ${name}`);
    return row;
  };
  const echo = reference("echo");
  const find = reference("find");
  const fail = reference("fail");
  const unknown = `unknown:${suffix}`;
  return {
    artifact,
    callables: {
      echo: echo.callableId,
      find: find.callableId,
      fail: fail.callableId,
      unknown,
    },
    occurrences: {
      echo: { ownerId: "TodoApp", declaration: "echoInvocation" },
      find: { ownerId: "TodoApp", declaration: "findInvocation" },
      fail: { ownerId: "TodoApp", declaration: "failInvocation" },
    },
    serverReferenceIds: {
      echo: echo.serverReferenceId,
      find: find.serverReferenceId,
      fail: fail.serverReferenceId,
    },
    refs: {
      echo: mintServerFunctionRef({ callableId: echo.callableId, version: echo.callableVersion }),
      find: mintServerFunctionRef({ callableId: find.callableId, version: find.callableVersion }),
      fail: mintServerFunctionRef({ callableId: fail.callableId, version: fail.callableVersion }),
      unknown: mintServerFunctionRef({ callableId: unknown, version: artifact.v }),
    },
  };
}

async function waitForTerminal(
  handle: InvocationHandle,
): Promise<Exclude<typeof handle.state, { readonly status: "idle" | "pending" }>> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const state = handle.state;
    if (state.status === "succeeded" || state.status === "failed") {
      return state;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`v01 live invocation did not settle: ${handle.state.status}`);
}

async function closeLiveResources(input: {
  readonly closeHost: () => Promise<void>;
  readonly closeWriter: () => Promise<void>;
  readonly closeTruth: () => Promise<void>;
  readonly removeRoot: () => Promise<void>;
}): Promise<void> {
  try {
    await input.closeHost();
  } finally {
    try {
      await input.closeWriter();
    } finally {
      try {
        await input.closeTruth();
      } finally {
        await input.removeRoot();
      }
    }
  }
}

describe("V0.1 invocation live fixture contract", () => {
  it("keeps each native server reference aligned with its operation row", async () => {
    const built = await buildFixture("fixture-contract");
    const native = decodeNativeSolidDataOperations(built.artifact.nativeSolidDataOperations);

    for (const key of ["echo", "find", "fail"] as const) {
      const row = built.artifact.serverOperations!.find(
        (candidate) => candidate.callableId === built.callables[key],
      );
      const witness = native.serverReferences.find(
        (candidate) => candidate.callableId === built.callables[key],
      );
      expect(witness).toMatchObject({
        serverReferenceId: built.serverReferenceIds[key],
        declarationId: row?.declarationId,
        callableId: built.callables[key],
      });
    }
  });
});

describe("V0.1 ordinary invocation — live browser binding to host journal", () => {
  let database: PostgresTestDatabaseLease;
  let writer: Pool;
  let truth: Pool;
  let host: ServerHost;
  let root: string;
  let built: BuiltArtifact;
  let transport: ReturnType<typeof createHttpInvocationTransport>;
  let runtimeTransport: InvocationTransportPort;
  let runtime: ServerOperationRuntime;
  let sequence = 0;
  let ambientOwnerId = "";
  let ambientOccurrenceId = "";
  const hostMints: InvocationId[] = [];
  const journalFaults: unknown[] = [];
  const wire: WireObservation[] = [];
  const explicitHandles: RuntimeInvocationHandle[] = [];
  let injectedProviderFaults = 0;
  const currentHandle = vi.fn(async () => ({
    owner: { ownerId: ambientOwnerId },
    occurrence: {
      occurrenceId: ambientOccurrenceId,
      sequence: ++sequence,
    },
  }));

  beforeAll(async () => {
    const suffix = globalThis.crypto.randomUUID();
    database = await openPostgresTestDatabaseLease();
    const config = database.config;
    writer = new Pool({ ...config, max: 6 });
    truth = new Pool({ ...config, max: 2 });
    await writer.query(renderKarstMetadataDdl());
    await writer.query(INVOCATION_JOURNAL_DDL);

    built = await buildFixture(suffix);
    ambientOwnerId = `host-owner:${suffix}`;
    ambientOccurrenceId = `host-occurrence:${suffix}`;
    root = await mkdtemp(join(tmpdir(), "v01-invocation-live-"));
    const store = new FsArtifactStore(root);
    await store.publish(built.artifact);
    let invocation: ReturnType<typeof createOperationInvocationService>;
    host = new ServerHost({
      tenantId: built.artifact.tenantId,
      artifactRoot: root,
      port: 0,
      pg: config,
      authToken: "operator-secret",
      budgets: BUDGETS,
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      artifactPins: built.artifact.operationPins,
      applicationDatabasePort: createPgDatabasePort(writer),
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns: (...args) => invocation.owns(...args),
        // This fixture supplies its session through the runtime's host store.
        invoke: (request, pinned, queryRefresh) => invocation.invoke(request, pinned, queryRefresh),
      },
    });
    const serving = host.operationServingAuthority();

    const journal = createInvocationJournalPg({
      database: createPgDatabasePort(writer),
      reportSystemFault: (fault) => journalFaults.push(fault),
    });
    runtime = createServerOperationRuntime({
      tenantId: built.artifact.tenantId,
      serving,
      sessionStore: {
        currentSession: async () => ({
          sessionId: `session:v01-live:${suffix}`,
          incarnation: 1,
        }),
      },
      invocationStore: { currentHandle },
      journal,
      budgets: BUDGETS,
      mintInvocationId: () => {
        const id = mintInvocationId(`inv:v01-live:${globalThis.crypto.randomUUID()}`);
        hostMints.push(id);
        return id;
      },
      nowSource: () => 1_234,
    });
    const runtimeWithRawDetail: ServerOperationRuntime = {
      terminalOf: () => Promise.resolve(undefined),
      async invoke(body, authority) {
        explicitHandles.push(authority.handle);
        const result = await runtime.invoke(body, authority);
        if (
          result.ok &&
          result.outcome.kind === "failed" &&
          result.outcome.fault.code === "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN"
        ) {
          injectedProviderFaults += 1;
          return {
            ...result,
            outcome: {
              ...result.outcome,
              fault: {
                ...result.outcome.fault,
                message: RAW_ERROR,
                stack: RAW_STACK,
                providerPayload: { credential: "provider-secret" },
              },
            },
            systemReason: "provider-failed",
          } as unknown as typeof result;
        }
        if (
          !result.ok &&
          "fault" in result &&
          result.invocationId !== undefined &&
          result.fault.code === "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN"
        ) {
          injectedProviderFaults += 1;
          return {
            ...result,
            fault: {
              ...result.fault,
              message: RAW_ERROR,
              stack: RAW_STACK,
              providerPayload: {
                credential: "provider-secret",
              },
            },
            systemReason: "provider-failed",
          } as unknown as typeof result;
        }
        return result;
      },
    };
    invocation = createOperationInvocationService({
      serving,
      runtime: runtimeWithRawDetail,
    });
    await host.listen();
    await host.activate(built.artifact.v);

    const endpointBoundFetch: InvocationFetch = async (input, init) => {
      const body = typeof init.body === "string" ? init.body : undefined;
      const request = Object.freeze({
        url: input,
        method: init.method ?? "GET",
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        ...(body === undefined ? {} : { args: JSON.parse(body) }),
      });
      const response = await fetch(`http://127.0.0.1:${host.port()}${input}`, {
        ...init,
      });
      wire.push({
        request,
        status: response.status,
        responseText: await response.clone().text(),
      });
      return response;
    };
    transport = createHttpInvocationTransport({
      fetch: endpointBoundFetch,
    });
    runtimeTransport = {
      ...transport,
      accept(input) {
        const name = (["echo", "find", "fail"] as const).find(
          (candidate) => built.callables[candidate] === input.callableId,
        );
        const serverReferenceId = name === undefined ? undefined : built.serverReferenceIds[name];
        if (serverReferenceId === undefined) return transport.accept(input);
        return transport.acceptServerReference!({
          serverReferenceId,
          transport: "operation",
          args: input.args,
          signal: input.signal,
        });
      },
    };
  }, 60_000);

  afterAll(async () => {
    await closeLiveResources({
      closeHost: async () => {
        await host?.close();
      },
      closeWriter: async () => {
        await writer?.end();
      },
      closeTruth: async () => {
        try {
          await truth?.end();
        } finally {
          await database?.close();
        }
      },
      removeRoot: async () => {
        if (root !== undefined) {
          await rm(root, { recursive: true, force: true });
        }
      },
    });
  });

  async function runOccurrence<Result>(
    callableId: string,
    ref: ServerFunctionRef<readonly [string], Result>,
    arg: string,
  ) {
    const occurrence = occurrenceFor(callableId);
    const diagnostics: unknown[] = [];
    const resources = new ManagedResourceRegistry();
    const ownerId = `browser-owner:${globalThis.crypto.randomUUID()}`;
    const invocation = new InvocationRuntime({
      transport: runtimeTransport,
      resources,
      executionDoor: {
        enqueueAction(action) {
          queueMicrotask(action);
          return true;
        },
      },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const handle = invocation.projectInvocation({
      ownerId,
      definition: occurrence.ownerId,
      declaration: occurrence.declaration,
      key: { chain: ["root"] },
      callableId,
      ref,
    });
    handle.run(arg);
    const state = await waitForTerminal(handle);
    expect(diagnostics).toEqual([]);
    expect(invocation.disposeOwner(ownerId)).toEqual([]);
    expect(resources.live()).toEqual([]);
    return state;
  }

  const occurrenceFor = (callableId: string) =>
    callableId === built.callables.find
      ? built.occurrences.find
      : callableId === built.callables.fail
        ? built.occurrences.fail
        : built.occurrences.echo;

  it("settles success with the host-minted id durably recorded by the live journal", async () => {
    const beforeMintCount = hostMints.length;
    const beforeWireCount = wire.length;
    const beforeHandleCount = explicitHandles.length;

    const state = await runOccurrence(built.callables.echo, built.refs.echo, "hello");

    expect(state).toMatchObject({
      status: "succeeded",
      input: ["hello"],
      result: "hello",
    });
    if (state.status !== "succeeded") {
      throw new Error("expected succeeded occurrence");
    }
    expect(hostMints).toHaveLength(beforeMintCount + 1);
    expect(state.invocationId).toBe(hostMints.at(-1));
    expect(wire.slice(beforeWireCount).map(({ request }) => request)).toEqual([
      expect.objectContaining({
        url: `/_server/data/${encodeURIComponent(built.serverReferenceIds.echo)}`,
        method: "POST",
        headers: expect.objectContaining({
          "x-server-function-format": "8",
        }),
        args: ["hello"],
      }),
    ]);
    expect(explicitHandles.slice(beforeHandleCount)).toEqual([
      {
        owner: { ownerId: built.serverReferenceIds.echo },
        occurrence: {
          occurrenceId: built.artifact.serverOperations!.find(
            (row) => row.callableId === built.callables.echo,
          )!.declarationId,
          sequence: expect.any(Number),
        },
      },
    ]);
    expect(currentHandle).not.toHaveBeenCalled();
    expect(explicitHandles.at(-1)?.owner.ownerId).not.toBe(ambientOwnerId);
    expect(explicitHandles.at(-1)?.occurrence.occurrenceId).not.toBe(ambientOccurrenceId);
    for (const key of ["tenant", "principal", "invocationId", "version", "program", "credential"]) {
      expect(wire.at(-1)!.request).not.toHaveProperty(key);
    }
    const journal = await truth.query(
      `select "invocationId", "callableId", "phase", "terminalKind"
         from karst.invocation_journal
        where "invocationId" = $1`,
      [state.invocationId],
    );
    expect(journal.rows).toEqual([
      {
        invocationId: state.invocationId,
        callableId: built.callables.echo,
        phase: "settled",
        terminalKind: "succeeded",
      },
    ]);
  });

  it("keeps the retired callable/occurrence transport fail-closed before minting or journaling any identity", async () => {
    const beforeMintCount = hostMints.length;

    const refused = await transport.accept({
      callableId: built.callables.unknown,
      occurrence: occurrenceFor(built.callables.unknown),
      ref: built.refs.unknown,
      args: ["missing"],
      signal: new AbortController().signal,
    });

    expect(refused).toMatchObject({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      repair: { id: "retry-after", params: { phase: "pre-accept" } },
    });
    expect(refused).not.toHaveProperty("invocationId");
    expect(hostMints).toHaveLength(beforeMintCount);
    const journal = await truth.query(
      `select count(*)::int as n
         from karst.invocation_journal
        where "callableId" = $1`,
      [built.callables.unknown],
    );
    expect(journal.rows).toEqual([{ n: 0 }]);
  });

  it("settles an authored not-found result-union arm as succeeded with no diagnostic", async () => {
    const beforeWireCount = wire.length;

    const state = await runOccurrence(built.callables.find, built.refs.find, "missing");

    expect(state).toMatchObject({
      status: "succeeded",
      result: { ok: false, reason: "not-found" },
    });
    expect(wire.slice(beforeWireCount).map(({ responseText }) => responseText)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/KST_[A-Z0-9_]+/u)]),
    );
    if (state.status !== "succeeded") {
      throw new Error("expected domain alternative success");
    }
    const journal = await truth.query(
      `select "terminalKind"
         from karst.invocation_journal
        where "invocationId" = $1`,
      [state.invocationId],
    );
    expect(journal.rows).toEqual([{ terminalKind: "succeeded" }]);
  });

  it("settles an accepted runtime failure with its journal identity and sanitized KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN fault", async () => {
    const accepted = await runtimeTransport.accept({
      callableId: built.callables.fail,
      occurrence: occurrenceFor(built.callables.fail),
      ref: built.refs.fail,
      args: ["private-input"],
      signal: new AbortController().signal,
    });

    expect(accepted).toMatchObject({
      ok: true,
      invocationId: expect.any(String),
    });
    if (!accepted.ok) {
      throw new Error("expected accepted failed invocation");
    }
    const settlement = await accepted.settlement;
    expect(settlement).toMatchObject({
      status: "failed",
      invocationId: accepted.invocationId,
      fault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
        message: "server function threw an uncoded error",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "handler",
            invocationId: expect.any(String),
          },
        },
      },
    });
    if (settlement.status !== "failed") {
      throw new Error("expected failed occurrence");
    }
    expect(settlement.fault.repair?.params).toMatchObject({
      invocationId: settlement.invocationId,
    });
    const journal = await truth.query(
      `select "invocationId", "phase", "terminalKind", "terminalFault"
         from karst.invocation_journal
        where "invocationId" = $1`,
      [settlement.invocationId],
    );
    expect(journal.rows).toHaveLength(1);
    expect(journal.rows[0]).toMatchObject({
      invocationId: settlement.invocationId,
      phase: "settled",
      terminalKind: "failed",
      terminalFault: {
        code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
        fault: "system",
      },
    });
  });

  it("never lets systemReason, raw error text, stacks, or provider payloads cross the HTTP response", async () => {
    const beforeWireCount = wire.length;
    const beforeInjectionCount = injectedProviderFaults;

    const accepted = await runtimeTransport.accept({
      callableId: built.callables.fail,
      occurrence: occurrenceFor(built.callables.fail),
      ref: built.refs.fail,
      args: ["private-input-for-wire-proof"],
      signal: new AbortController().signal,
    });

    const observations = wire.slice(beforeWireCount);
    expect(observations).toHaveLength(1);
    expect(observations[0]!.status).toBe(500);
    expect(observations[0]!.responseText).not.toMatch(
      /systemReason|providerPayload|provider-secret|password=hunter2|private-provider|private-input-for-wire-proof/,
    );
    expect(observations[0]!.responseText).not.toContain(RAW_ERROR);
    expect(observations[0]!.responseText).not.toContain(RAW_STACK);
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) {
      throw new Error("expected accepted failure for wire proof");
    }
    await expect(accepted.settlement).resolves.toMatchObject({
      status: "failed",
      invocationId: accepted.invocationId,
    });
    expect(JSON.parse(observations[0]!.responseText)).toMatchObject({
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
      message: "server function threw an uncoded error",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "handler",
          invocationId: accepted.invocationId,
        },
      },
    });
    expect(injectedProviderFaults).toBe(beforeInjectionCount + 1);
    expect(journalFaults).toEqual([]);
  });
});
