import { CANONICAL_DIGEST_HEX_LENGTH, isCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import { describe, expect, it } from "vitest";

import {
  PROJECT_BROWSER_PATHS_V1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import {
  BOOTSTRAP_RENDER_ID_V1,
  PROJECT_BOOTSTRAP_ATTEMPT_HEADER,
  grantDigest,
  mintBootstrapAttemptId,
  ownProjectBootstrapRefusalV1,
  ownProjectBrowserBootstrapV1,
  ownProjectReloadTargetCancelRequestV1,
  ownProjectReloadTargetGrantV1,
  ownProjectReloadTargetRequestV1,
  projectReloadTargetCookieName,
  ownBootstrapAttemptIdV1,
  ownBootstrapFailureV1,
  ownBootstrapRefusalRecordV1,
  ownBootstrapShellGrantV1,
  ownBootstrapTerminalWitnessV1,
  type BootstrapShellGrantV1,
} from "../src/project-bootstrap-protocol";

const HEX32 = (fill: string): string => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);

const PROJECT_ID = `npr2_b3:${HEX32("1")}` as const;
const VERSION_1 = `b3:${HEX32("2")}` as const;
const PUBLICATION_1 = `pp1_b3:${HEX32("4")}` as const;
const ATTEMPT_ID = `pba1_${HEX32("a")}` as const;
const BROWSER_CLIENT_ID = `pbc1_${HEX32("b")}` as const;
const RELEASE_IMAGE_ID = asReleaseImageId(`b3:${HEX32("c")}`);
const UI_PLAN_DIGEST = `b3:${HEX32("d")}` as const;
const CLIENT_SCOPE_EPOCH = `cse1_b3:${HEX32("e")}` as const;

const RELEASE: ProjectBrowserReleaseV1 = Object.freeze({
  projectId: PROJECT_ID,
  versionId: VERSION_1,
  publicationRef: PUBLICATION_1,
  revision: Object.freeze({
    path: "/assets/client-revision.json",
    digest: `b3:${HEX32("f")}` as const,
    bytes: 16,
    mediaType: "application/json" as const,
  }),
  stylesheet: Object.freeze({
    path: `/__karst/stylesheet/input/b3:${HEX32("0")}`,
    digest: `b3:${HEX32("0")}` as const,
    bytes: 16,
    mediaType: "text/css" as const,
  }),
});

const CURSOR = Object.freeze({ epoch: "e1", seq: 3 });

function rawGrant(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    revision: 1,
    kind: "bootstrap-shell-grant",
    attemptId: ATTEMPT_ID,
    browserClientId: BROWSER_CLIENT_ID,
    release: RELEASE,
    cursor: CURSOR,
    releaseImageId: RELEASE_IMAGE_ID,
    uiPlanDigest: UI_PLAN_DIGEST,
    clientScopeEpoch: CLIENT_SCOPE_EPOCH,
    route: { pathname: "/", search: "", routeId: null },
    hydration: { renderId: BOOTSTRAP_RENDER_ID_V1, clientOnlySlots: [], derivedRegions: [] },
    ...overrides,
  };
}

function grant(overrides: Partial<Record<string, unknown>> = {}): BootstrapShellGrantV1 {
  return ownBootstrapShellGrantV1(rawGrant(overrides));
}

function rawWitness(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    revision: 1,
    kind: "bootstrap-terminal-witness",
    attemptId: ATTEMPT_ID,
    grantDigest: grantDigest(grant()),
    outcome: "complete",
    failedBoundaries: [],
    ...overrides,
  };
}

function rawRefusal(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    revision: 1,
    kind: "bootstrap-refusal",
    attemptId: ATTEMPT_ID,
    grantDigest: grantDigest(grant()),
    diagnostic: {
      code: "KST_ACTION_DURING_RENDER",
      fault: "user",
      repairId: "report-system-fault",
      params: {},
    },
    boundary: null,
    ...overrides,
  };
}

function rawFailure(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    revision: 1,
    kind: "bootstrap-failure",
    attemptId: ATTEMPT_ID,
    cursor: CURSOR,
    release: RELEASE,
    diagnostic: {
      code: "KST_UI_PLAN_INVALID",
      fault: "system",
      repairId: "report-system-fault",
      params: {},
    },
    ...overrides,
  };
}

describe("PROJECT_BOOTSTRAP_ATTEMPT_HEADER", () => {
  it("is the fixed lowercase attempt header name", () => {
    expect(PROJECT_BOOTSTRAP_ATTEMPT_HEADER).toBe("x-karst-bootstrap-attempt");
  });
});

describe("mintBootstrapAttemptId", () => {
  it("mints a canonical pba1_ id from a 16-byte random source", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, index) => index);
    const id = mintBootstrapAttemptId(() => bytes);
    expect(id).toBe(`pba1_${"000102030405060708090a0b0c0d0e0f"}`);
    expect(ownBootstrapAttemptIdV1(id)).toBe(id);
  });

  it("refuses a random source that returns the wrong byte length", () => {
    expect(() => mintBootstrapAttemptId(() => new Uint8Array(8))).toThrow(RangeError);
  });

  it("refuses a random source that does not return a Uint8Array", () => {
    expect(() => mintBootstrapAttemptId(() => [1, 2, 3] as unknown as Uint8Array)).toThrow(
      RangeError,
    );
  });
});

describe("ownBootstrapAttemptIdV1", () => {
  it.each([
    ["wrong prefix", `pbc1_${HEX32("a")}`],
    ["short hex", "pba1_ab"],
    ["uppercase hex", `pba1_${HEX32("A")}`],
    ["not a string", 1234],
  ])("rejects %s", (_label, value) => {
    expect(() => ownBootstrapAttemptIdV1(value)).toThrow(TypeError);
  });
});

describe("ownBootstrapShellGrantV1", () => {
  it("round-trips a well-formed grant and freezes it deeply", () => {
    const parsed = grant();
    expect(parsed).toEqual(rawGrant());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.route)).toBe(true);
    expect(Object.isFrozen(parsed.hydration)).toBe(true);
    expect(Object.isFrozen(parsed.hydration.clientOnlySlots)).toBe(true);
    expect(Object.isFrozen(parsed.hydration.derivedRegions)).toBe(true);
  });

  it("round-trips non-trivial hydration slots and derived regions", () => {
    const parsed = grant({
      route: { pathname: "/todos/42", search: "?tab=done", routeId: "todos.detail" },
      hydration: {
        renderId: BOOTSTRAP_RENDER_ID_V1,
        clientOnlySlots: ["slot-a", "slot-b"],
        derivedRegions: [{ declarationSlot: "slot-a", siteId: "site-1" }],
      },
    });
    expect(parsed.route).toEqual({
      pathname: "/todos/42",
      search: "?tab=done",
      routeId: "todos.detail",
    });
    expect(parsed.hydration.clientOnlySlots).toEqual(["slot-a", "slot-b"]);
    expect(parsed.hydration.derivedRegions).toEqual([
      { declarationSlot: "slot-a", siteId: "site-1" },
    ]);
  });

  it.each([
    ["extra top-level key", rawGrant({ bogus: 1 })],
    ["wrong revision", rawGrant({ revision: 2 })],
    ["wrong kind", rawGrant({ kind: "bootstrap-terminal-witness" })],
    ["malformed attemptId", rawGrant({ attemptId: "not-an-attempt-id" })],
    ["malformed browserClientId", rawGrant({ browserClientId: "pbc1_short" })],
    ["foreign browserClientId prefix", rawGrant({ browserClientId: ATTEMPT_ID })],
    ["malformed releaseImageId", rawGrant({ releaseImageId: "not-an-image-id" })],
    ["malformed uiPlanDigest", rawGrant({ uiPlanDigest: "b3:short" })],
    ["clientScopeEpoch missing prefix", rawGrant({ clientScopeEpoch: UI_PLAN_DIGEST })],
    ["clientScopeEpoch wrong domain tag", rawGrant({ clientScopeEpoch: `cse2_b3:${HEX32("e")}` })],
    [
      "route pathname without leading slash",
      rawGrant({ route: { pathname: "todos", search: "", routeId: null } }),
    ],
    [
      "route pathname with query string",
      rawGrant({ route: { pathname: "/todos?x=1", search: "", routeId: null } }),
    ],
    [
      "route search without leading ?",
      rawGrant({ route: { pathname: "/", search: "x=1", routeId: null } }),
    ],
    ["route routeId empty string", rawGrant({ route: { pathname: "/", search: "", routeId: "" } })],
    [
      "hydration missing renderId",
      rawGrant({ hydration: { clientOnlySlots: [], derivedRegions: [] } }),
    ],
    [
      'hydration renderId is not the closed "t" value',
      rawGrant({ hydration: { renderId: "s2", clientOnlySlots: [], derivedRegions: [] } }),
    ],
    [
      "hydration derivedRegions with malformed boundary",
      rawGrant({
        hydration: {
          renderId: BOOTSTRAP_RENDER_ID_V1,
          clientOnlySlots: [],
          derivedRegions: [{ declarationSlot: "s" }],
        },
      }),
    ],
    [
      "hydration clientOnlySlots contains a duplicate slot",
      rawGrant({
        hydration: {
          renderId: BOOTSTRAP_RENDER_ID_V1,
          clientOnlySlots: ["slot-a", "slot-a"],
          derivedRegions: [],
        },
      }),
    ],
    [
      "hydration derivedRegions contains a duplicate boundary",
      rawGrant({
        hydration: {
          renderId: BOOTSTRAP_RENDER_ID_V1,
          clientOnlySlots: [],
          derivedRegions: [
            { declarationSlot: "slot-a", siteId: "site-1" },
            { declarationSlot: "slot-a", siteId: "site-1" },
          ],
        },
      }),
    ],
    ["release is not a valid release", rawGrant({ release: { ...RELEASE, projectId: "nope" } })],
    ["cursor is not a valid cursor", rawGrant({ cursor: { epoch: "", seq: 0 } })],
    ["grant is not an object", "grant"],
    ["grant is null", null],
  ])("rejects %s", (_label, value) => {
    expect(() => ownBootstrapShellGrantV1(value)).toThrow();
  });
});

describe("ownBootstrapTerminalWitnessV1", () => {
  it("round-trips a well-formed witness and freezes it", () => {
    const parsed = ownBootstrapTerminalWitnessV1(rawWitness());
    expect(parsed).toEqual(rawWitness());
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it("round-trips a deadline witness: its failed boundaries include the sections still pending", () => {
    const value = rawWitness({
      outcome: "deadline",
      failedBoundaries: [{ declarationSlot: "slot-a", siteId: "site-2" }],
    });
    expect(ownBootstrapTerminalWitnessV1(value)).toEqual(value);
  });

  it("round-trips failed boundaries", () => {
    const parsed = ownBootstrapTerminalWitnessV1(
      rawWitness({ failedBoundaries: [{ declarationSlot: "slot-a", siteId: "site-1" }] }),
    );
    expect(parsed.failedBoundaries).toEqual([{ declarationSlot: "slot-a", siteId: "site-1" }]);
    expect(Object.isFrozen(parsed.failedBoundaries)).toBe(true);
  });

  it.each([
    ["extra key", rawWitness({ bogus: 1 })],
    ["wrong revision", rawWitness({ revision: 2 })],
    ["wrong kind", rawWitness({ kind: "bootstrap-shell-grant" })],
    ["wrong outcome", rawWitness({ outcome: "incomplete" })],
    ["malformed attemptId", rawWitness({ attemptId: "bad" })],
    ["malformed grantDigest", rawWitness({ grantDigest: "b3:short" })],
    [
      "malformed failedBoundaries entry",
      rawWitness({ failedBoundaries: [{ declarationSlot: "s" }] }),
    ],
    [
      "duplicate failedBoundaries entry",
      rawWitness({
        failedBoundaries: [
          { declarationSlot: "slot-a", siteId: "site-1" },
          { declarationSlot: "slot-a", siteId: "site-1" },
        ],
      }),
    ],
  ])("rejects %s", (_label, value) => {
    expect(() => ownBootstrapTerminalWitnessV1(value)).toThrow();
  });
});

describe("ownBootstrapRefusalRecordV1", () => {
  it("round-trips a well-formed refusal with a null boundary", () => {
    const parsed = ownBootstrapRefusalRecordV1(rawRefusal());
    expect(parsed).toEqual(rawRefusal());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.diagnostic)).toBe(true);
  });

  it("round-trips a refusal with a boundary", () => {
    const parsed = ownBootstrapRefusalRecordV1(
      rawRefusal({ boundary: { declarationSlot: "slot-a", siteId: "site-1" } }),
    );
    expect(parsed.boundary).toEqual({ declarationSlot: "slot-a", siteId: "site-1" });
  });

  it.each([
    ["extra key", rawRefusal({ bogus: 1 })],
    ["wrong revision", rawRefusal({ revision: 2 })],
    ["wrong kind", rawRefusal({ kind: "bootstrap-failure" })],
    [
      "malformed diagnostic code",
      rawRefusal({ diagnostic: { code: "nope", fault: "user", repairId: "r", params: {} } }),
    ],
    [
      "malformed diagnostic fault",
      rawRefusal({
        diagnostic: { code: "KST_ACTION_DURING_RENDER", fault: "maybe", repairId: "r", params: {} },
      }),
    ],
    [
      "missing diagnostic repairId",
      rawRefusal({ diagnostic: { code: "KST_ACTION_DURING_RENDER", fault: "user", params: {} } }),
    ],
    ["malformed boundary", rawRefusal({ boundary: { declarationSlot: "s" } })],
  ])("rejects %s", (_label, value) => {
    expect(() => ownBootstrapRefusalRecordV1(value)).toThrow();
  });
});

describe("ownBootstrapFailureV1", () => {
  it("round-trips a well-formed failure and freezes it", () => {
    const parsed = ownBootstrapFailureV1(rawFailure());
    expect(parsed).toEqual(rawFailure());
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.diagnostic)).toBe(true);
  });

  it.each([
    ["extra key", rawFailure({ bogus: 1 })],
    ["wrong kind", rawFailure({ kind: "bootstrap-refusal" })],
    ["malformed cursor", rawFailure({ cursor: { epoch: "", seq: 0 } })],
    ["malformed release", rawFailure({ release: { ...RELEASE, versionId: "nope" } })],
    [
      "malformed diagnostic",
      rawFailure({
        diagnostic: { code: "KST_UI_PLAN_INVALID", fault: "system", repairId: "", params: {} },
      }),
    ],
  ])("rejects %s", (_label, value) => {
    expect(() => ownBootstrapFailureV1(value)).toThrow();
  });
});

describe("grantDigest", () => {
  it("produces a canonical b3: digest", () => {
    const digest = grantDigest(grant());
    expect(isCanonicalId("b3:", digest)).toBe(true);
  });

  it("is stable across repeated calls and independent of source key insertion order", () => {
    const first = grantDigest(grant());
    // Same values, reversed insertion order at both the top level and inside nested records —
    // `canonicalize`'s recursive key sort must make this immaterial.
    const reordered: Record<string, unknown> = {};
    for (const key of Object.keys(rawGrant()).reverse()) reordered[key] = rawGrant()[key];
    reordered.route = { routeId: null, search: "", pathname: "/" };
    reordered.hydration = {
      derivedRegions: [],
      clientOnlySlots: [],
      renderId: BOOTSTRAP_RENDER_ID_V1,
    };
    const second = grantDigest(ownBootstrapShellGrantV1(reordered));
    expect(second).toBe(first);
    expect(grantDigest(grant())).toBe(first);
  });

  it("matches a golden digest for the fixed base grant — catches an unintended canonicalization change", () => {
    // Recomputed directly from `grantDigest`/`ownBootstrapShellGrantV1` over the exact `rawGrant()`
    // fixture above; not an independently-sourced oracle. A change here must be a deliberate,
    // reviewed re-golden, not a side effect of an unrelated edit.
    expect(grantDigest(grant())).toBe("b3:e8e024247ecfadeeeceeb462258d2f65");
  });

  it("re-validates its argument through ownBootstrapShellGrantV1 before canonicalizing", () => {
    // A caller can construct (not just parse) a `BootstrapShellGrantV1`-shaped value; grantDigest
    // must not trust that shape and hash whatever extra bytes ride along with it.
    const smuggled = {
      ...grant(),
      extra: "not part of the closed record",
    } as unknown as BootstrapShellGrantV1;
    expect(() => grantDigest(smuggled)).toThrow();
  });

  describe("sensitivity — every grant field changes the digest, including nested release/cursor/derivedRegions", () => {
    const base = grant();
    const baseDigest = grantDigest(base);

    const variants: readonly (readonly [string, BootstrapShellGrantV1])[] = [
      ["attemptId", grant({ attemptId: `pba1_${HEX32("9")}` })],
      ["browserClientId", grant({ browserClientId: `pbc1_${HEX32("9")}` })],
      ["releaseImageId", grant({ releaseImageId: asReleaseImageId(`b3:${HEX32("9")}`) })],
      ["uiPlanDigest", grant({ uiPlanDigest: `b3:${HEX32("9")}` })],
      ["clientScopeEpoch", grant({ clientScopeEpoch: `cse1_b3:${HEX32("9")}` })],
      ["cursor.epoch", grant({ cursor: { epoch: "other-epoch", seq: CURSOR.seq } })],
      ["cursor.seq", grant({ cursor: { epoch: CURSOR.epoch, seq: CURSOR.seq + 1 } })],
      ["release.projectId", grant({ release: { ...RELEASE, projectId: `npr2_b3:${HEX32("9")}` } })],
      ["release.versionId", grant({ release: { ...RELEASE, versionId: `b3:${HEX32("9")}` } })],
      [
        "release.publicationRef",
        grant({ release: { ...RELEASE, publicationRef: `pp1_b3:${HEX32("9")}` } }),
      ],
      [
        "release.revision.digest",
        grant({
          release: { ...RELEASE, revision: { ...RELEASE.revision, digest: `b3:${HEX32("9")}` } },
        }),
      ],
      [
        "release.stylesheet.digest",
        grant({
          release: {
            ...RELEASE,
            stylesheet: {
              ...RELEASE.stylesheet,
              digest: `b3:${HEX32("9")}`,
              path: `/__karst/stylesheet/input/b3:${HEX32("9")}`,
            },
          },
        }),
      ],
      ["route.pathname", grant({ route: { pathname: "/other", search: "", routeId: null } })],
      ["route.search", grant({ route: { pathname: "/", search: "?a=1", routeId: null } })],
      ["route.routeId", grant({ route: { pathname: "/", search: "", routeId: "r1" } })],
      [
        "hydration.clientOnlySlots",
        grant({
          hydration: {
            renderId: BOOTSTRAP_RENDER_ID_V1,
            clientOnlySlots: ["a"],
            derivedRegions: [],
          },
        }),
      ],
      [
        "hydration.derivedRegions",
        grant({
          hydration: {
            renderId: BOOTSTRAP_RENDER_ID_V1,
            clientOnlySlots: [],
            derivedRegions: [{ declarationSlot: "d1", siteId: "s1" }],
          },
        }),
      ],
      // hydration.renderId is intentionally absent: it is a closed single-value field
      // (BOOTSTRAP_RENDER_ID_V1), so there is no other legal value to vary it to.
    ];

    it.each(variants)("changing %s changes the digest", (_label, variant) => {
      expect(grantDigest(variant)).not.toBe(baseDigest);
    });
  });
});

describe("ProjectBrowserBootstrapV1 revision 2 and reload-target records", () => {
  const base = {
    revision: 2,
    browserOrigin: "http://127.0.0.1:4411",
    browserClientId: BROWSER_CLIENT_ID,
    paths: PROJECT_BROWSER_PATHS_V1,
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
  };

  it("owns an optional closed selection and refuses revision 1", () => {
    expect(ownProjectBrowserBootstrapV1(base)).toEqual(base);
    expect(() => ownProjectBrowserBootstrapV1({ ...base, revision: 1 })).toThrow(/identity/u);
    const ssr = { ...base, selection: { kind: "ssr", grant: rawGrant() } };
    expect(ownProjectBrowserBootstrapV1(ssr).selection).toEqual({ kind: "ssr", grant: grant() });
    const csr = {
      ...base,
      selection: { kind: "csr-exact", attemptId: ATTEMPT_ID, cursor: CURSOR, release: RELEASE },
    };
    expect(ownProjectBrowserBootstrapV1(csr).selection).toEqual(csr.selection);
    const failure = { ...base, selection: { kind: "failure", failure: rawFailure() } };
    expect(ownProjectBrowserBootstrapV1(failure).selection).toEqual({
      kind: "failure",
      failure: ownBootstrapFailureV1(rawFailure()),
    });
    expect(() =>
      ownProjectBrowserBootstrapV1({ ...base, selection: { ...csr.selection, extra: true } }),
    ).toThrow(/extra key/u);
    expect(() =>
      ownProjectBrowserBootstrapV1({ ...base, selection: { kind: "snapshot" } }),
    ).toThrow(/kind/u);
  });

  it("round-trips userTag; absent states nothing and only a non-empty string is valid", () => {
    expect(ownProjectBrowserBootstrapV1(base)).not.toHaveProperty("userTag");
    expect(ownProjectBrowserBootstrapV1({ ...base, userTag: "u:1" }).userTag).toBe("u:1");
    for (const value of ["", 1, null]) {
      expect(() => ownProjectBrowserBootstrapV1({ ...base, userTag: value })).toThrow(/userTag/u);
    }
  });

  it.each(["helmWithheld", "partialPreviewFence"])(
    "round-trips %s; absent states nothing and only true is valid",
    (flag) => {
      expect(ownProjectBrowserBootstrapV1(base)).not.toHaveProperty(flag);
      const stated = { ...base, [flag]: true };
      expect(ownProjectBrowserBootstrapV1(stated)).toEqual(stated);
      expect(JSON.parse(JSON.stringify(ownProjectBrowserBootstrapV1(stated)))).toEqual(stated);
      for (const value of [false, "true", 1, null, undefined]) {
        expect(() => ownProjectBrowserBootstrapV1({ ...base, [flag]: value })).toThrow(
          new RegExp(flag, "u"),
        );
      }
    },
  );

  it("round-trips the karstbox page origin; absent means a local project and only an exact origin is valid", () => {
    expect(ownProjectBrowserBootstrapV1(base)).not.toHaveProperty("karstbox");
    const karstbox = {
      ...base,
      karstbox: { pageOrigin: "https://page.example.test", browserClientId: BROWSER_CLIENT_ID },
    };
    expect(ownProjectBrowserBootstrapV1(karstbox)).toEqual(karstbox);
    expect(() =>
      ownProjectBrowserBootstrapV1({
        ...karstbox,
        karstbox: { ...karstbox.karstbox, browserClientId: `pbc1_${HEX32("c")}` },
      }),
    ).toThrow(/another browser client/u);
    expect(
      ownProjectBrowserBootstrapV1(
        JSON.parse(JSON.stringify(ownProjectBrowserBootstrapV1(karstbox))),
      ),
    ).toEqual(karstbox);
    expect(() => ownProjectBrowserBootstrapV1({ ...base, karstbox: false })).toThrow(/karstbox/u);
    expect(() => ownProjectBrowserBootstrapV1({ ...base, karstbox: true })).toThrow(/karstbox/u);
    expect(() => ownProjectBrowserBootstrapV1({ ...base, karstbox: {} })).toThrow(/karstbox/u);
    expect(() =>
      ownProjectBrowserBootstrapV1({
        ...base,
        karstbox: { pageOrigin: "https://page.example.test/x" },
      }),
    ).toThrow(/karstbox/u);
    expect(() =>
      ownProjectBrowserBootstrapV1({
        ...base,
        karstbox: { pageOrigin: "https://page.example.test", extra: 1 },
      }),
    ).toThrow(/karstbox/u);
  });

  it("owns an optional public environment of PUBLIC_ string values, frozen; empty stays distinct from absent", () => {
    // Absent: unknown. `{}`: known, none; it survives a round trip as a present field.
    expect(ownProjectBrowserBootstrapV1(base)).not.toHaveProperty("publicEnvironment");
    expect(
      ownProjectBrowserBootstrapV1(JSON.parse(JSON.stringify({ ...base, publicEnvironment: {} })))
        .publicEnvironment,
    ).toEqual({});
    const carried = { ...base, publicEnvironment: { PUBLIC_DOCS_URL: "https://docs.example" } };
    const owned = ownProjectBrowserBootstrapV1(JSON.parse(JSON.stringify(carried)));
    expect(owned).toEqual(carried);
    expect(Object.isFrozen(owned.publicEnvironment)).toBe(true);
    expect(() =>
      ownProjectBrowserBootstrapV1({ ...base, publicEnvironment: { SECRET: "s" } }),
    ).toThrow(/not a public name/u);
    expect(() =>
      ownProjectBrowserBootstrapV1(
        JSON.parse(
          `{"revision":2,"browserOrigin":"http://127.0.0.1:4411",` +
            `"browserClientId":"${BROWSER_CLIENT_ID}","paths":${JSON.stringify(base.paths)},"bounds":${JSON.stringify(base.bounds)},` +
            `"publicEnvironment":{"__proto__":{"PUBLIC_X":"x"}}}`,
        ),
      ),
    ).toThrow(/not a public name/u);
    expect(() =>
      ownProjectBrowserBootstrapV1({ ...base, publicEnvironment: { PUBLIC_N: 1 } }),
    ).toThrow(/must be a string/u);
    expect(() =>
      ownProjectBrowserBootstrapV1({ ...base, publicEnvironment: ["PUBLIC_X"] }),
    ).toThrow(/must be an object/u);
  });

  it("refuses an SSR grant issued to another browser client", () => {
    const foreign = {
      ...base,
      selection: { kind: "ssr", grant: rawGrant({ browserClientId: `pbc1_${HEX32("c")}` }) },
    };
    expect(() => ownProjectBrowserBootstrapV1(foreign)).toThrow(/another browser client/u);
  });

  it("owns the reload-target request, grant, cancel and refusal records", () => {
    const request = { revision: 1, kind: "reload-target", cursor: CURSOR, versionId: VERSION_1 };
    expect(ownProjectReloadTargetRequestV1(request)).toEqual(request);
    expect(() =>
      ownProjectReloadTargetRequestV1({ ...request, releaseImageId: RELEASE_IMAGE_ID }),
    ).toThrow(/extra key/u);
    const reserved = {
      revision: 1,
      kind: "reload-target-reserved",
      reloadTargetId: ATTEMPT_ID,
      cursor: CURSOR,
      release: RELEASE,
    };
    expect(ownProjectReloadTargetGrantV1(reserved)).toEqual(reserved);
    expect(
      ownProjectReloadTargetCancelRequestV1({
        revision: 1,
        kind: "reload-target-cancel",
        reloadTargetId: ATTEMPT_ID,
      }),
    ).toEqual({ revision: 1, kind: "reload-target-cancel", reloadTargetId: ATTEMPT_ID });
    const refusal = {
      revision: 1,
      kind: "bootstrap-refused",
      diagnostic: {
        code: "KST_BOOTSTRAP_EXCHANGE_REFUSED",
        fault: "system",
        repairId: "reload-current-release",
        params: { reason: "not-issued" },
      },
    };
    expect(ownProjectBootstrapRefusalV1(refusal)).toEqual(refusal);
    expect(projectReloadTargetCookieName(3000)).toBe("host-reload-3000");
    expect(() => projectReloadTargetCookieName(0)).toThrow(RangeError);
  });
});
