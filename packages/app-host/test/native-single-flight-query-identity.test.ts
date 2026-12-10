import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import { query } from "@solidjs/router";
import { SINGLE_FLIGHT_HEADER } from "@solidjs/web/server-functions/server";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_REVISION,
  encodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import {
  createTransportQuery,
  encodeTransportTuple,
  encodeTransportValue,
  revalidateSelectionMatcher,
} from "@karst/server-operation";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { beforeAll, expect, test } from "vitest";

import { buildAcceptedProjectArtifact } from "../../authoring/src/accepted-artifact.js";
import { assembleNativeSolidDataOperations } from "../../authoring/src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import { admitSelectedArtifactForServing, releaseImageIdOfArtifact } from "../src/index.js";
import {
  admittedDirectQueryRecord,
  prepareNativeSingleFlight,
} from "../src/native-single-flight.js";
import type { PinnedVersion } from "../src/serving-state.js";

let pinned: PinnedVersion;
let operations: ReturnType<typeof decodeNativeSolidDataOperations>;

beforeAll(async () => {
  const pins = { programId: "program:typed-flight", activationId: "activation:typed-flight" };
  const project = await deriveProject(
    [
      {
        path: "src/operations.tsx",
        source: `
      import { GET } from "@solidjs/web/server-functions";
      export const readKind = GET(async (value?: unknown): Promise<string> => {
        "use server";
        return value instanceof Date ? "date" : typeof value;
      });
      export async function touch(): Promise<boolean> {
        "use server";
        return true;
      }`,
      },
      {
        path: "src/App.tsx",
        source: `
      import { query, action } from "@solidjs/router";
      import { createMemo } from "solid-js";
      import { readKind, touch } from "./operations";
      export const kindQuery = query(readKind, "typed-flight");
      export const touchAction = action(touch, "typed-flight-action");
      export function App() {
        const first = createMemo(() => kindQuery(undefined));
        const second = createMemo(() => kindQuery(null));
        return <div>{first()}{second()}</div>;
      }`,
      },
    ],
    { routing: undefined, artifactPins: pins },
  );
  if (
    !project.nativeServerReferences ||
    !project.nativeRouterQueryReferences ||
    !project.nativeRouterQueries ||
    !project.nativeSolidDataCompileWitness ||
    !project.nativeRouterActions
  ) {
    throw new Error("native query fixture has no complete witness");
  }
  const router = deriveNativeRouterTreeFromWitness({
    witness: project.nativeSolidDataCompileWitness,
    generatedRootEntrySlot: "src/App.tsx#App",
  });
  const native = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences,
    queryReferences: project.nativeRouterQueryReferences.serverReferences,
    queryCensus: project.nativeRouterQueries,
    routerTree: router,
    routerActions: project.nativeRouterActions,
  });
  const artifact = await buildAcceptedProjectArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: "typed-flight",
    coordinate: {
      kind: "publication",
      versionId: "typed-flight",
      carrierPath: "src/operations.tsx",
    },
    nativeSolidDataOperations: native,
  });
  if (!artifact.nativeSolidDataOperations) throw new Error("native artifact missing");
  operations = decodeNativeSolidDataOperations(artifact.nativeSolidDataOperations);
  const releaseImageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId,
      artifactPins: pins,
      runtimePackageMaterialIdentity: `b3:${"c".repeat(32)}`,
    },
  });
  pinned = { v: artifact.v, artifact, releaseImageId, selected, release() {} };
});

type InvokeQuery = Parameters<typeof prepareNativeSingleFlight>[0]["invokeQuery"];

/**
 * Prepare one managed action flight over two simultaneous active reads of `values`. `fail` may
 * replace the read with the given call index (from 1).
 */
async function prepareTypedFlight(
  values: readonly unknown[],
  fail?: (call: number) => ReturnType<InvokeQuery> | undefined,
) {
  const readReference = operations.serverReferences.find(
    (row) => row.exportName === "readKind" && row.transport === "query",
  );
  const actionReference = operations.serverReferences.find(
    (row) => row.exportName === "touch" && row.transport === "operation",
  );
  const queryRecord = operations.queries.find(
    (row) => row.sourceServerReferenceId === readReference?.serverReferenceId,
  );
  const reads = operations.reads.filter(
    (row) => row.queryId === queryRecord?.queryId && row.settlement === "active-key",
  );
  const leaf = operations.router.routes.find((row) => row.children.length === 0);
  if (!readReference || !actionReference || !queryRecord || !leaf || reads.length !== 2)
    throw new Error("query fixture roster incomplete");
  const publicQuery = createTransportQuery(
    query,
    (_value: unknown) => undefined,
    queryRecord.routerKey,
  );
  const keys = values.map((value) => publicQuery.keyFor(value));
  const activeKeys = encodeActiveQueryKeyRequest({
    revision: ACTIVE_QUERY_KEYS_REVISION,
    leafRouteId: leaf.routeId,
    matches: [{ routeId: leaf.routeId, params: {} }],
    keys: reads.map((read, index) => {
      const encoded = encodeTransportTuple([values[index]]);
      if (!encoded.ok) throw new Error("fixture arguments cannot encode");
      return {
        queryUseSiteId: read.queryUseSiteId,
        queryVersion: read.queryVersion,
        encodedArguments: encoded.encoded,
      };
    }),
  });
  if (!activeKeys) throw new Error("active query header cannot encode");
  const calls: { readonly key: string | undefined; readonly kind: string }[] = [];
  const prepared = await prepareNativeSingleFlight({
    pinned,
    serverReferenceId: actionReference.serverReferenceId,
    request: new Request("http://karst.invalid/_server", {
      method: "POST",
      headers: {
        referer: "http://karst.invalid/",
        [SINGLE_FLIGHT_HEADER]: "true",
        [ACTIVE_QUERY_KEYS_HEADER]: activeKeys,
      },
    }),
    invokeQuery: (reference, args, _coverage, key) => {
      expect(reference).toBe(readReference.serverReferenceId);
      const value = args[0];
      const kind = value instanceof Date ? "date" : typeof value;
      calls.push({ key, kind });
      return fail?.(calls.length) ?? succeed(value, kind, calls.length);
    },
  });
  expect(prepared).toMatchObject({ ok: true });
  if (!prepared?.ok) throw new Error("single-flight preparation refused");
  return { prepared, calls, keys, reads, publicQuery, readReference };

  async function succeed(value: unknown, kind: string, call: number): ReturnType<InvokeQuery> {
    const invocationId = `inv:typed-flight:${call}`;
    // Let both request-local cache entries exist before their promises settle.
    await Promise.resolve();
    const encodedResult = encodeTransportValue(kind);
    const encodedArguments = encodeTransportTuple([value]);
    if (!encodedResult.ok || !encodedArguments.ok) throw new Error("fixture result cannot encode");
    return {
      ok: true,
      value: {
        invocationId,
        outcome: { kind: "succeeded", result: kind, encodedResult: encodedResult.encoded },
        querySnapshot: {
          binding: `binding-${call}`,
          head: { streamId: "stream:typed", position: "1" },
          encodedArguments: encodedArguments.encoded,
          coverage: null,
        },
      },
    };
  }
}

test.each([
  {
    name: "optional undefined and null",
    values: [undefined, null],
    kinds: ["undefined", "object"],
  },
  {
    name: "native Date and ISO text",
    values: [new Date(123), new Date(123).toISOString()],
    kinds: ["date", "string"],
  },
])(
  "single-flight preserves simultaneous $name reads and direct query key agreement",
  async ({ values, kinds }) => {
    const { prepared, calls, keys, reads, readReference } = await prepareTypedFlight(values);
    expect(new Set(keys).size).toBe(2);
    values.forEach((value, index) =>
      expect(
        admittedDirectQueryRecord(pinned, readReference.serverReferenceId, [value], keys[index]),
      ).toMatchObject({ ok: true, key: keys[index] }),
    );
    const collected = await prepared.collect();
    expect(collected).toMatchObject({
      ok: true,
      data: Object.fromEntries(keys.map((key, index) => [key, kinds[index]])),
    });
    expect(Object.keys(collected.ok ? collected.metadata : {}).sort()).toEqual([...keys].sort());
    // The active-key request is canonical in use-site id order, and the queries run in request order.
    const runOrder = reads
      .map((read, index) => ({ site: read.queryUseSiteId, index }))
      .sort((left, right) => (left.site < right.site ? -1 : left.site > right.site ? 1 : 0));
    expect(calls).toEqual(runOrder.map(({ index }) => ({ key: keys[index], kind: kinds[index] })));
  },
);

// Collection runs after the action committed, so it reports a failed read instead of throwing, and
// only once every read it started has settled: none is left to reject unobserved.
test.each([
  { name: "throws synchronously while another read is out", syncThrow: true },
  { name: "rejects", syncThrow: false },
])("a read that $name yields no flight data and leaves no read running", async ({ syncThrow }) => {
  let pendingSettled = false;
  const later = new Promise<never>((_resolve, reject) =>
    setTimeout(() => {
      pendingSettled = true;
      reject(new Error("read rejected"));
    }, 20),
  );
  const { prepared, calls } = await prepareTypedFlight([undefined, null], (call) => {
    if (call === 1) return later;
    if (syncThrow) throw new Error("read threw");
    return undefined;
  });
  const collected = await prepared.collect();
  expect(collected).toEqual({
    ok: false,
    reason: expect.stringMatching(/^query \S+ produced no value$/u),
  });
  expect(pendingSettled).toBe(true);
  expect(calls).toHaveLength(2);
});

test("a read that answers a coded failure yields no flight data", async () => {
  const { prepared } = await prepareTypedFlight([undefined, null], (call) =>
    call === 2
      ? Promise.resolve({
          ok: false as const,
          code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
          fault: "system" as const,
          message: "handler failed",
          repair: { id: "report-system-fault", params: { phase: "handler" } },
        })
      : undefined,
  );
  expect(await prepared.collect()).toEqual({
    ok: false,
    reason: expect.stringMatching(/^query \S+ produced no value$/u),
  });
});

test("a committed selection narrows the Date and ISO-text collection to the reads it names", async () => {
  const date = new Date(123);
  const keyed = createTransportQuery(query, (_value: unknown) => undefined, "typed-flight");
  const [dateKey, textKey] = [keyed.keyFor(date), keyed.keyFor(date.toISOString())];
  // The Date key takes the typed branch and the text key the ordinary JSON branch.
  expect(dateKey.startsWith("typed-flight~karst~")).toBe(true);
  expect(textKey).toBe(`typed-flight[${JSON.stringify(date.toISOString())}]`);
  const cases: ReadonlyArray<readonly [string | undefined, readonly string[]]> = [
    [undefined, [dateKey, textKey]],
    ["*", [dateKey, textKey]],
    [keyed.key, [dateKey, textKey]],
    [dateKey, [dateKey]],
    [textKey, [textKey]],
    [`${dateKey},${textKey}`, [dateKey, textKey]],
    ["", []],
    ["invoices", []],
  ];
  for (const [selection, selected] of cases) {
    const { prepared, calls, keys } = await prepareTypedFlight([date, date.toISOString()]);
    expect(keys).toEqual([dateKey, textKey]);
    const collected = await prepared.collect(selection);
    if (!collected.ok) throw new Error(`selection ${String(selection)} refused collection`);
    const expected = Object.fromEntries(
      selected.map((key) => [key, key === dateKey ? "date" : "string"]),
    );
    expect(collected.data, String(selection)).toEqual(expected);
    expect(Object.keys(collected.metadata).sort(), String(selection)).toEqual([...selected].sort());
    // Only selected reads execute; empty and unmatched selections run no query.
    expect(calls.map((call) => call.key).sort(), String(selection)).toEqual([...selected].sort());
    // Server collection is exactly the client's revalidation of the same captured keys.
    const clientSelects = revalidateSelectionMatcher(selection);
    expect(keys.filter((key) => clientSelects(key)).sort(), String(selection)).toEqual(
      [...selected].sort(),
    );
  }
});

/**
 * The installed pinned Router's own selection rules (not exported by its package):
 * client `readRevalidateKeys`/`matchKey`, and the stock server collector, which
 * digests the header with `split(",")` and filters with `matchKey`.
 */
async function stockRevalidation() {
  const entry = pathToFileURL(createRequire(import.meta.url).resolve("@solidjs/router"));
  const stock = (await import(new URL("data/query.js", entry).href)) as {
    readonly readRevalidateKeys: (value: string) => string[] | undefined;
    readonly matchKey: (key: string, keys: string[]) => boolean;
  };
  return {
    client: (header: string | null, key: string): boolean => {
      if (header === null) return true;
      const keys = stock.readRevalidateKeys(header);
      return keys === undefined || stock.matchKey(key, keys);
    },
    server: (header: string | null, key: string): boolean =>
      header === null || stock.matchKey(key, header.split(",")),
  };
}

test("the shared selection matcher follows the installed Router's revalidation rules", async () => {
  const stock = await stockRevalidation();
  const orders = query(async (..._args: unknown[]) => undefined, "orders");
  const ordersByCustomer = query(async (..._args: unknown[]) => undefined, "ordersByCustomer");
  const customers = query(async (..._args: unknown[]) => undefined, "customers");
  const typed = createTransportQuery(query, (..._args: unknown[]) => undefined, "orders");
  const roster = [
    orders.keyFor(),
    orders.keyFor(1),
    orders.keyFor(10),
    orders.keyFor(1, 2),
    orders.keyFor(1, 3),
    orders.keyFor("a,b"),
    orders.keyFor("a"),
    ordersByCustomer.keyFor(5),
    customers.keyFor(),
    typed.keyFor(new Date(0)),
    typed.keyFor(new Date(0).toISOString()),
    typed.keyFor(undefined),
  ];
  const selections: readonly (string | null)[] = [
    null,
    orders.key,
    `${orders.keyFor(1)},${customers.key}`,
    "",
    "*",
    "ord",
    orders.keyFor(1),
    orders.keyFor(1, 2),
    orders.keyFor("a,b"),
    "invoices",
    `${orders.key},*`,
    ",",
    typed.keyFor(new Date(0)),
  ];
  for (const header of selections) {
    const karst = revalidateSelectionMatcher(header ?? undefined);
    const ours = roster.filter((key) => karst(key));
    expect(ours, String(header)).toEqual(roster.filter((key) => stock.client(header, key)));
    // Stock server collection agrees except `*`, where it collects nothing.
    const server = roster.filter((key) => stock.server(header, key));
    expect(ours, String(header)).toEqual(header?.split(",").includes("*") ? roster : server);
  }
  // Comma-bearing keys over-select identically on both sides; their own instance stays selected.
  expect(roster.filter(revalidateSelectionMatcher(orders.keyFor(1, 2)))).toEqual([
    orders.keyFor(1),
    orders.keyFor(10),
    orders.keyFor(1, 2),
    orders.keyFor(1, 3),
  ]);
  expect(roster.filter(revalidateSelectionMatcher(typed.keyFor(new Date(0))))).toEqual([
    typed.keyFor(new Date(0)),
  ]);
});
