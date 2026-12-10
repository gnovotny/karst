import { expect, test } from "vitest";

import {
  RELAXED_PROFILE_ID,
  decodeSharedNfExecutionProfile,
  encodeSharedNfExecutionProfile,
  encodeSharedNfExecutionProfileV1,
  type SharedCallGrant,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
  type SharedNfExecutionProfileEncodingV1,
} from "../src/index";

// The shared execution profile record: its bytes are execution-id material.

const RELAXED = {
  fuel: 10_000,
  allocation: 1_000,
  deadlineMs: 1_000,
  nfMetering: "deterministic" as const,
};
const STRICT = { ...RELAXED, externalMetering: "worker-ops-ceilings-only" as const };

const PROFILE: SharedNfExecutionProfile = {
  id: "unified-interpreter/v1",
  projection: "server",
  sourceOwner: "project",
  defaults: {
    defaultExecutor: { client: "interpreter", server: "interpreter" },
    interpreterProfile: "relaxed",
  },
  programProfile: null,
  modules: [
    { modulePath: "src/b.ts", profile: "strict" },
    { modulePath: "src/a.ts", profile: "relaxed" },
  ],
  relaxed: {
    id: RELAXED_PROFILE_ID,
    projection: "server",
    interpreterAbi: "interpreter/1",
    crossing: "relaxed",
    externalCallAbi: "linked-call/1",
    liveValueAbi: "live-value/1",
    activationResources: RELAXED,
    invocationResources: RELAXED,
  },
  strict: {
    id: "bounded-nf/server-v1",
    projection: "server",
    interpreterAbi: "interpreter/1",
    workerEnvironmentAbi: "worker-environment/1",
    externalCallAbi: "linked-call/1",
    interpreterAmbientAuthority: "none",
    externalTargetTrust: "permissive-server-module",
    capabilityPolicyId: "policy/default",
    activationResources: STRICT,
    invocationResources: STRICT,
  },
  hostBindings: [],
  callGrants: [],
};

const encoder = new TextEncoder();

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let at = 0; at + needle.length <= haystack.length; at++) {
    for (let index = 0; index < needle.length; index++)
      if (haystack[at + index] !== needle[index]) continue outer;
    return at;
  }
  return -1;
}

test("the shared profile round-trips frozen, with set-like rows in canonical order", () => {
  const bytes = encodeSharedNfExecutionProfile(PROFILE);
  const decoded = decodeSharedNfExecutionProfile(bytes);
  expect(decoded).toEqual({ ...PROFILE, modules: [...PROFILE.modules].reverse() });
  expect(Object.isFrozen(decoded.relaxed)).toBe(true);
  expect(encodeSharedNfExecutionProfile(decoded)).toEqual(bytes);
  expect(
    encodeSharedNfExecutionProfile({ ...PROFILE, modules: [...PROFILE.modules].reverse() }),
  ).toEqual(bytes);
});

test("the shared profile codec refuses trailing bytes, duplicate rows and unknown enums with a plain Error", () => {
  const bytes = encodeSharedNfExecutionProfile(PROFILE);
  const trailing = new Uint8Array([...bytes, 0]);
  expect(() => decodeSharedNfExecutionProfile(trailing)).toThrow(/trailing bytes/u);
  expect(() =>
    encodeSharedNfExecutionProfile({
      ...PROFILE,
      modules: [PROFILE.modules[0]!, PROFILE.modules[0]!],
    }),
  ).toThrow(/duplicate module profile key/u);
  expect(() => encodeSharedNfExecutionProfile({ ...PROFILE, projection: "edge" as never })).toThrow(
    Error,
  );
});

test("the relaxed profile id is a literal: a retired id or a singleton-enum tag refuses", () => {
  const bytes = encodeSharedNfExecutionProfile(PROFILE);
  const id = encoder.encode(RELAXED_PROFILE_ID);
  const at = indexOf(bytes, id);
  expect(at).toBeGreaterThan(0);
  expect(bytes[at - 1]).toBe(id.length);
  // The previous id, length-prefixed as the codec writes it.
  for (const old of ["relaxed/v9", "relaxed/v7"]) {
    const name = encoder.encode(old);
    const retired = new Uint8Array([
      ...bytes.slice(0, at - 1),
      name.length,
      ...name,
      ...bytes.slice(at + id.length),
    ]);
    expect(() => decodeSharedNfExecutionProfile(retired)).toThrow(
      /unknown relaxed execution profile id: relaxed\/v[79]$/u,
    );
  }
  // Before v4 the relaxed profile encoded its name as enum tag 0.
  const legacy = new Uint8Array([...bytes.slice(0, at - 1), 0, ...bytes.slice(at + id.length)]);
  expect(() => decodeSharedNfExecutionProfile(legacy)).toThrow(Error);
});

test("the shared profile codec refuses the ESM client over an interpreted server in both directions", () => {
  const reversed = {
    ...PROFILE,
    defaults: {
      ...PROFILE.defaults,
      defaultExecutor: { client: "esm", server: "interpreter" } as const,
    },
  };
  expect(() => encodeSharedNfExecutionProfile(reversed)).toThrow(
    /unsupported default executor pair/u,
  );
  const both = encodeSharedNfExecutionProfile(PROFILE);
  const split = encodeSharedNfExecutionProfile({
    ...PROFILE,
    defaults: { ...PROFILE.defaults, defaultExecutor: { client: "interpreter", server: "esm" } },
  });
  const server = both.findIndex((byte, index) => byte !== split[index]);
  expect([both[server - 1], both[server], split[server]]).toEqual([1, 1, 0]);
  const crafted = Uint8Array.from(both);
  crafted[server - 1] = 0;
  expect(() => decodeSharedNfExecutionProfile(crafted)).toThrow(
    /unsupported default executor pair/u,
  );
});

// Row-by-row encoding (`encodeSharedNfExecutionProfileV1`): warm (from a previous encoding) = cold.

const DIGEST_A = `b3:${"a".repeat(32)}`;
const DIGEST_B = `b3:${"b".repeat(32)}`;

const binding = (n: number, library = "kit@1"): SharedHostBinding => ({
  slot: `src/m${n}.ts#read`,
  installedLibraryId: library,
  specifier: "kit",
  exportName: "read",
  profile: "relaxed",
  operation: "call",
  adapter: "relaxed-live/v1",
});
const grant = (n: number, target = DIGEST_A): SharedCallGrant => ({
  from: { modulePath: "src/b.ts", localName: `f${n}` },
  to: { modulePath: "src/a.ts", localName: `g${n}` },
  targetNodeId: target,
  operation: "call",
  adapter: "strict-data/v1",
});
const ROWS: SharedNfExecutionProfile = {
  ...PROFILE,
  modules: [1, 3, 2].map((n) => ({ modulePath: `src/m${n}.ts`, profile: "relaxed" as const })),
  hostBindings: [binding(2), binding(1), binding(3)],
  callGrants: [grant(1), grant(2)],
};

/** The encoding's bytes and profile against the cold codec's. */
function expectCold(
  encoding: SharedNfExecutionProfileEncodingV1,
  input: SharedNfExecutionProfile,
): void {
  const cold = encodeSharedNfExecutionProfile(input);
  expect(encoding.bytes).toEqual(cold);
  expect(encoding.profile).toEqual(decodeSharedNfExecutionProfile(cold));
  for (const row of [
    encoding.profile,
    encoding.profile.relaxed,
    ...encoding.profile.hostBindings,
    ...encoding.profile.callGrants.map((row) => row.from),
  ])
    expect(Object.isFrozen(row)).toBe(true);
}

const thrown = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return "no error";
};

test("a profile encoded from a previous encoding's rows equals its cold encoding", () => {
  const base = encodeSharedNfExecutionProfileV1(ROWS);
  expectCold(base, ROWS);
  const variants: readonly (readonly [string, SharedNfExecutionProfile])[] = [
    ["unchanged", { ...ROWS }],
    [
      "module added",
      { ...ROWS, modules: [...ROWS.modules, { modulePath: "src/m0.ts", profile: "relaxed" }] },
    ],
    ["module removed", { ...ROWS, modules: ROWS.modules.slice(1) }],
    [
      "module profile changed",
      { ...ROWS, modules: ROWS.modules.map((row) => ({ ...row, profile: "strict" as const })) },
    ],
    ["bindings added", { ...ROWS, hostBindings: [...ROWS.hostBindings, binding(0), binding(9)] }],
    ["binding removed", { ...ROWS, hostBindings: [binding(1), binding(3)] }],
    ["binding changed", { ...ROWS, hostBindings: [binding(2, "kit@2"), binding(1), binding(3)] }],
    ["grant changed", { ...ROWS, callGrants: [grant(1, DIGEST_B), grant(2)] }],
    ["grants removed", { ...ROWS, callGrants: [] }],
    [
      "grant target name changed",
      {
        ...ROWS,
        callGrants: [{ ...grant(1), to: { ...grant(1).to, localName: "other" } }, grant(2)],
      },
    ],
    [
      "grant added before one with equal fields but its key",
      {
        ...ROWS,
        callGrants: [
          { ...grant(1), from: { ...grant(1).from, localName: "f0" } },
          ...ROWS.callGrants,
        ],
      },
    ],
    [
      "header changed",
      { ...ROWS, projection: "client", relaxed: { ...ROWS.relaxed, projection: "client" } },
    ],
  ];
  for (const [name, input] of variants) {
    const warm = encodeSharedNfExecutionProfileV1(input, base);
    expectCold(warm, input);
    // An equal row keeps the previous decoded row; a changed or new one is read from its bytes.
    for (const row of warm.profile.hostBindings) {
      const before = base.profile.hostBindings.find((other) => other.slot === row.slot);
      expect(row === before, `${name}: ${row.slot}`).toBe(
        before?.installedLibraryId === row.installedLibraryId,
      );
    }
    // A chain of warm encodings stays equal to cold.
    expectCold(encodeSharedNfExecutionProfileV1(ROWS, warm), ROWS);
  }
});

test("a profile encoded from a previous encoding refuses whenever the cold codec refuses", () => {
  const base = encodeSharedNfExecutionProfileV1(ROWS);
  const refusing: readonly SharedNfExecutionProfile[] = [
    { ...ROWS, hostBindings: [binding(1), binding(1)] },
    { ...ROWS, hostBindings: [...ROWS.hostBindings, { ...binding(4), specifier: "" }] },
    { ...ROWS, modules: [...ROWS.modules, { modulePath: "../out.ts", profile: "relaxed" }] },
    { ...ROWS, callGrants: [grant(1, "not-a-digest")] },
    { ...ROWS, projection: "edge" as never },
  ];
  for (const input of refusing) {
    const cold = thrown(() => encodeSharedNfExecutionProfile(input));
    expect(cold).not.toBe("no error");
    expect(thrown(() => encodeSharedNfExecutionProfileV1(input, base))).toBe(cold);
    expect(thrown(() => encodeSharedNfExecutionProfileV1(input))).toBe(cold);
  }
});
