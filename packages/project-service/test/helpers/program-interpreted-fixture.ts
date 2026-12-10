// Stand-in admitted NF records for program store tests: opaque unit bytes and a minimal
// valid NF record per projection. The store treats units as bytes named by their id and reads
// only a record's roster, so no linking is needed to build them.
import { encodeNfRecordWithPartsV1, type NfRecordV1 } from "@karst/nf-core";
import { nfRecordIdOf, nfUnitIdOf, type NfUnitId } from "@karst/atlas";

import type { ProgramIssuedRecordV1, ProgramInterpretedV1 } from "../../src/program-store.js";

const encoder = new TextEncoder();

const STRICT = {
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
    nfMetering: "disabled",
    externalMetering: "worker-ops-ceilings-only",
  },
} as const;

/** One projection's program over units with the given opaque texts, keyed by module path. */
export function interpretedRecordFixture(
  projection: "client" | "server",
  modules: Readonly<Record<string, string>>,
): ProgramIssuedRecordV1 {
  const units = new Map<NfUnitId, Uint8Array>();
  const rows = Object.entries(modules)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([path, text]) => {
      const bytes = encoder.encode(JSON.stringify({ abi: "nf-unit/7", projection, path, text }));
      const unitId = nfUnitIdOf(bytes);
      units.set(unitId, bytes);
      return { path, unitId };
    });
  const record = {
    abi: "nf-record/6",
    projection,
    partitionId: `program-${projection}`,
    linkingAbi: "nf-declaration-grain/2",
    linkerAbi: "nf-linker/2",
    profile: {
      id: "unified-interpreter/v1",
      projection,
      sourceOwner: "program",
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      programProfile: null,
      relaxed: {
        id: "relaxed/v10",
        projection,
        interpreterAbi: "interpreter/1",
        crossing: "relaxed",
        externalCallAbi: "linked-call/1",
        liveValueAbi: "live-value/1",
        activationResources: {
          fuel: 10_000,
          allocation: 10_000,
          deadlineMs: 1_000,
          nfMetering: "deterministic",
        },
        invocationResources: {
          fuel: 100_000,
          allocation: 100_000,
          deadlineMs: 5_000,
          nfMetering: "deterministic",
        },
      },
      strict: STRICT,
    },
    units: rows,
    entries: [],
    externalTargets: [],
    partitionDependencyEdges: [],
    hostBindings: [],
    callGrants: [],
    initialization: rows.map((row) => row.path),
    siteRosterId: null,
  } as unknown as NfRecordV1;
  const { bytes: recordBytes, parts: recordParts } = encodeNfRecordWithPartsV1(record);
  return Object.freeze({
    id: nfRecordIdOf(recordBytes),
    record,
    recordBytes,
    recordParts,
    units,
  });
}

/** A revision's client and server NF records: one unit each, its text derived from `text`. */
export function interpretedFixture(
  text: string,
  path = "karst-programs/widget/Main.tsx",
): ProgramInterpretedV1 {
  return Object.freeze({
    client: interpretedRecordFixture("client", { [path]: `client:${text}` }),
    server: interpretedRecordFixture("server", { [path]: `server:${text}` }),
  });
}
