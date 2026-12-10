import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  SiteTableError,
  asReleaseImageId,
  assertSiteTable,
  siteOccupancyKey,
  escapeForItemKey,
  forItemLink,
  indexLink,
  clientModuleUrl,
  showLink,
  siteLink,
  validateRevisionManifest,
  type PrintedAuthoredUseRecord,
  type RevisionManifest,
  type SiteRecord,
  type SiteTable,
} from "../src";

const HEX_A = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_B = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const HEX_1 = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
const B3_A = `b3:${HEX_A}`;
const B3_B = `b3:${HEX_B}`;
const B3_1 = `b3:${HEX_1}`;

const ASSET_PATH_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/;

const DEF = "app/main.tsx#TaskList";
const CHAIN = ["callsite"] as const;

function sampleManifest(over: Partial<RevisionManifest> = {}): RevisionManifest {
  return {
    imageId: asReleaseImageId(B3_1),
    projectId: "todo",
    library: [{ url: clientModuleUrl(B3_A), hash: B3_A }],
    cold: { url: clientModuleUrl(B3_B), hash: B3_B },
    entry: DEF,
    ecosystemTouched: ["@kobalte/core"],
    ...over,
  };
}

describe("escapeForItemKey", () => {
  it("applies % ] [ / in that order so an escape is never double-escaped", () => {
    expect(escapeForItemKey("a%b]c[d/e")).toBe("a%25b%5Dc%5Bd%2Fe");
  });
});

describe("chain-link constructors compose", () => {
  it("show / keyed-for / ordinal links join under siteOccupancyKey", () => {
    expect(siteOccupancyKey(DEF, "draft", [...CHAIN, showLink("s3", true)])).toBe(
      `${DEF}#draft@callsite/show:s3:t`,
    );
    expect(siteOccupancyKey(DEF, "title", [...CHAIN, forItemLink("s4", "todo-1")])).toBe(
      `${DEF}#title@callsite/s4[todo-1]`,
    );
    expect(siteOccupancyKey(DEF, "title", [...CHAIN, indexLink("s5", 0)])).toBe(
      `${DEF}#title@callsite/s5#0`,
    );
  });

  it("inserting todo-9 before todo-1 leaves the function-keyed link and shifts the ordinal", () => {
    const before = ["todo-1", "todo-2"] as const;
    const after = ["todo-9", "todo-1", "todo-2"] as const;

    const keyedOf = (items: readonly string[], key: string): string =>
      forItemLink("s4", items[items.indexOf(key)]!);
    const ordinalOf = (items: readonly string[], key: string): string =>
      indexLink("s5", items.indexOf(key));

    expect(keyedOf(after, "todo-1")).toBe(keyedOf(before, "todo-1"));
    expect(keyedOf(after, "todo-1")).toBe("s4[todo-1]");
    expect(keyedOf(after, "todo-9")).toBe("s4[todo-9]");
    expect(keyedOf(after, "todo-9")).not.toBe(keyedOf(after, "todo-1"));

    expect(ordinalOf(before, "todo-1")).toBe("s5#0");
    expect(ordinalOf(after, "todo-1")).toBe("s5#1");
    expect(ordinalOf(after, "todo-1")).not.toBe(ordinalOf(before, "todo-1"));
    expect(ordinalOf(after, "todo-9")).toBe(ordinalOf(before, "todo-1"));
  });
});

describe("PrintedAuthoredUseRecord", () => {
  it("carries useSiteId, call/value role, and a 1-based UTF-16 span", () => {
    const call: PrintedAuthoredUseRecord = {
      useSiteId: "use:todos",
      role: "call",
      startLine: 2,
      startColumn: 10,
      endLine: 2,
      endColumn: 17,
    };
    const value: PrintedAuthoredUseRecord = {
      useSiteId: "use:getTodos",
      role: "value",
      startLine: 3,
      startColumn: 12,
      endLine: 3,
      endColumn: 20,
    };
    expect(call.role).toBe("call");
    expect(value.role).toBe("value");
  });
});

describe("SiteRecord and _$at", () => {
  it("assertSiteTable accepts a table whose ids equal their keys and refuses a mismatch", () => {
    const matching: SiteTable = {
      s3: {
        id: "s3",
        nfId: "n1",
        decl: DEF,
        span: [1, 1, 1, 12],
      },
      s4: {
        id: "s4",
        nfId: "n2",
        decl: DEF,
        span: [2, 3, 2, 20],
      },
    };
    expect(() => assertSiteTable(matching)).not.toThrow();

    const mismatched: SiteTable = {
      s3: {
        id: "s4",
        nfId: "n1",
        decl: DEF,
        span: [1, 1, 1, 12],
      },
    };
    expect(() => assertSiteTable(mismatched)).toThrow(SiteTableError);
    try {
      assertSiteTable(mismatched);
    } catch (e) {
      expect(e).toBeInstanceOf(SiteTableError);
      expect((e as SiteTableError).key).toBe("s3");
      expect((e as SiteTableError).id).toBe("s4");
      expect((e as SiteTableError).kind).toBe("id-mismatch");
    }
  });

  it("a hand-built record can disagree with its table key — that is what assertSiteTable exists for", () => {
    const record: SiteRecord = {
      id: "s7",
      nfId: "n1",
      decl: DEF,
      span: [1, 1, 1, 12],
    };
    const table = { s3: record };
    expect(table.s3.id).not.toBe("s3");
    expect(() => assertSiteTable(table)).toThrow(/SiteRecord.id s7 !== table key s3/);
  });

  it("builds every chain link from the record alone, with no table lookup", () => {
    const record = {
      id: "s3" as const,
      nfId: "n1",
      decl: DEF,
      span: [1, 1, 1, 12] as const,
    };
    expect(siteLink(record.id)).toBe("s3");
    expect(showLink(record.id, true)).toBe("show:s3:t");
    expect(showLink(record.id, false)).toBe("show:s3:f");
    expect(forItemLink(record.id, "todo-1")).toBe("s3[todo-1]");
    expect(indexLink(record.id, 0)).toBe("s3#0");
  });
});

describe("opaque row links", () => {
  it('keeps the number 1 and the string "1" in different occupancy keys, as Solid\'s === does', () => {
    // THE DEFECT. `String(keyed)` made both `s3[1]`, so two live `<For>` rows shared one occupancy
    // key, and one row's occupancy overwrote the other's. A selector returning a number for
    // some rows and a string for others is ordinary Solid, so the collapse was Karst losing
    // information the client had - and the collision was then reported as `fault: "user"`, blaming
    // the author for it.
    const numeric = forItemLink("s3", { numeric: 1 });
    const textual = forItemLink("s3", "1");
    expect(numeric).not.toBe(textual);
    expect(textual).toBe("s3[1]");
    expect(numeric).toBe("s3[%n1]");
    expect(siteOccupancyKey(DEF, "draft", [numeric])).not.toBe(
      siteOccupancyKey(DEF, "draft", [textual]),
    );
  });

  it("keeps the three row tails in namespaces no authored string can reach", () => {
    // `escapeForItemKey` maps `%` to `%25` FIRST, so every `%` surviving in an escaped authored
    // key is followed by `2` or `5`. `%n` and `%o` are therefore unforgeable from a string, and
    // they differ from each other in their second character.
    const forged = ["%n1", "%o1", "%25n1", "%", "%%", "%2", "%5"];
    const links = new Set(forged.map((key) => forItemLink("s3", key)));
    expect(links.size).toBe(forged.length);
    expect(links.has("s3[%n1]")).toBe(false);
    expect(links.has("s3[%o1]")).toBe(false);
    expect(forItemLink("s3", "%o1")).toBe("s3[%25o1]");
    expect(forItemLink("s3", "%n1")).toBe("s3[%25n1]");

    // A `<For>` mixing string rows, number rows and object rows keys all three apart.
    expect(
      new Set([
        forItemLink("s3", "7"),
        forItemLink("s3", { numeric: 7 }),
        forItemLink("s3", { identity: 7 }),
      ]).size,
    ).toBe(3);

    // All three are the same LINK KIND, which is why no fifth `SiteLinkPattern` is needed: each
    // opens with `s3[` and closes with `]`, and the tail travels through untouched.
    for (const key of ["7", { numeric: 7 }, { identity: 7 }]) {
      const link = forItemLink("s3", key);
      expect(link.startsWith("s3[")).toBe(true);
      expect(link.endsWith("]")).toBe(true);
    }
  });

  it("refuses a NaN row number and a negative or fractional row identity", () => {
    expect(() => forItemLink("s3", { numeric: Number.NaN })).toThrow(RangeError);
    expect(() => forItemLink("s3", { identity: -1 })).toThrow(RangeError);
    expect(() => forItemLink("s3", { identity: 1.5 })).toThrow(RangeError);
    // Non-finite numbers are keyable - they are `===`-comparable values Solid can diff.
    expect(forItemLink("s3", { numeric: Number.POSITIVE_INFINITY })).toBe("s3[%nInfinity]");
  });
});

describe("siteOccupancyKey", () => {
  it("refuses an @ in the head, because every reader splits at the FIRST one", () => {
    // Runtime occupancy readers split at the first `@`, and `escapeForItemKey` does NOT escape
    // `@`, so a row tail may contain one. That is sound only
    // while the head cannot. `child-owner.ts` puts a CHAIN LINK in the binder position; it holds
    // today only because production always appends a bare site link there.
    expect(() => siteOccupancyKey(DEF, "s4[ada@example.com]", ["s0"])).toThrow(RangeError);
    expect(() => siteOccupancyKey("app/main@tsx#App", "draft", ["s0"])).toThrow(RangeError);
    expect(() => siteOccupancyKey(DEF, "draft", ["s4[ada@example.com]"])).not.toThrow();

    // The tail keeps its `@` and the key still splits where it should.
    const key = siteOccupancyKey(DEF, "draft", ["s0", forItemLink("s4", "ada@example.com")]);
    expect(key).toBe(`${DEF}#draft@s0/s4[ada@example.com]`);
    expect(key.indexOf("@")).toBe(`${DEF}#draft`.length);
  });
});

describe("indexLink", () => {
  it("refuses a non-integer, NaN, or negative ordinal", () => {
    expect(() => indexLink("s5", 1.5)).toThrow(RangeError);
    expect(() => indexLink("s5", Number.NaN)).toThrow(RangeError);
    expect(() => indexLink("s5", -1)).toThrow(RangeError);
    expect(() => indexLink("s5", Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(indexLink("s5", 0)).toBe("s5#0");
    expect(indexLink("s5", 2)).toBe("s5#2");
  });
});

describe("clientModuleUrl", () => {
  it("rewrites b3:<64 hex> to /m/b3-<64 hex>.js and matches the preview asset grammar", () => {
    const url = clientModuleUrl(B3_A);
    expect(url).toBe(`/m/b3-${HEX_A}.js`);
    expect(ASSET_PATH_RE.test(url.slice(1))).toBe(true);
  });

  it("replaces every colon, not only the first", () => {
    expect(clientModuleUrl("b3:dead:beef")).toBe("/m/b3-dead-beef.js");
  });
});

describe("revision manifest", () => {
  it("validateRevisionManifest reports a bad cold.hash, an empty library, and a clean cold", () => {
    expect(
      validateRevisionManifest(sampleManifest({ cold: { url: "/m/x.js", hash: "not-a-hash" } })),
    ).toContain("cold.hash is not b3:<64 hex>");
    expect(validateRevisionManifest(sampleManifest({ library: [] }))).toContain("library is empty");
    // The old third arm here asserted "interpreter revision has a non-empty cold".
    // With the executor discriminator gone a non-empty cold is what every revision carries, so the
    // rule it tested has no subject; what survives is that a well-formed cold raises no cold issue.
    expect(
      validateRevisionManifest(
        sampleManifest({ cold: { url: clientModuleUrl(B3_B), hash: B3_B } }),
      ),
    ).toEqual([]);
  });

  it("validateRevisionManifest refuses a library entry whose hash or url is garbage", () => {
    const evil = validateRevisionManifest(
      sampleManifest({
        library: [{ url: "https://evil.example/x.js", hash: "not-a-hash" }],
      }),
    );
    expect(evil).toContain("library[0].hash is not b3:<64 hex>");
    expect(evil).toContain(
      "library[0].url is not a same-origin /m/b3-<hex>.js or /m/r/b3-<hex>.js path",
    );

    const javascriptUrl = validateRevisionManifest(
      sampleManifest({
        library: [
          { url: "javascript:alert(1)", hash: `B3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` },
        ],
      }),
    );
    expect(javascriptUrl).toContain("library[0].hash is not b3:<64 hex>");
    expect(javascriptUrl).toContain(
      "library[0].url is not a same-origin /m/b3-<hex>.js or /m/r/b3-<hex>.js path",
    );

    const empty = validateRevisionManifest(
      sampleManifest({
        library: [{ url: "", hash: "" }],
      }),
    );
    expect(empty).toContain("library[0].hash is not b3:<64 hex>");
    expect(empty).toContain(
      "library[0].url is not a same-origin /m/b3-<hex>.js or /m/r/b3-<hex>.js path",
    );
  });

  it("uppercase hex is refused on library.hash the same way as on cold.hash", () => {
    const upper = `B3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    expect(
      validateRevisionManifest(sampleManifest({ cold: { url: "/m/x.js", hash: upper } })),
    ).toContain("cold.hash is not b3:<64 hex>");
    expect(
      validateRevisionManifest(
        sampleManifest({
          library: [{ url: `/m/b3-${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`, hash: upper }],
        }),
      ),
    ).toContain("library[0].hash is not b3:<64 hex>");
  });

  it("a well-formed library url that does not match its hash is an issue", () => {
    expect(
      validateRevisionManifest(
        sampleManifest({
          library: [{ url: clientModuleUrl(B3_A), hash: B3_B }],
        }),
      ),
    ).toContain("library[0].url does not match library[0].hash");
  });

  it("a structurally empty cold is unconditionally an issue", () => {
    // The empty-cold rule was biconditional on the executor - an empty cold was
    // REQUIRED of an interpreter revision and forbidden of a solid one. Both arms collapse here:
    // there is one client backend, every revision is compiled, so an empty cold is always wrong.
    expect(validateRevisionManifest(sampleManifest({ cold: { url: "", hash: "" } }))).toEqual([
      "revision has an empty cold",
    ]);
  });

  it("an empty cold is reported once, not as two grammar failures about a missing ref", () => {
    const issues = validateRevisionManifest(sampleManifest({ cold: { url: "", hash: "" } }));
    expect(issues).toContain("revision has an empty cold");
    expect(issues).not.toContain("cold.hash is not b3:<64 hex>");
    expect(issues).not.toContain("cold.url is not a same-origin /m/b3-<hex>.js path");
  });
});
