import { describe, expect, it } from "vitest";

import type { AuthoredSiteContainer } from "../src/authored-site-roster";
import {
  SSR_EVIDENCE_BOUNDS_V1,
  SsrEvidenceAttemptV1,
  SsrEvidenceErrorV1,
  encodeSsrEvidenceBlockV1,
  isSsrEvidenceBlockV1,
  ownSsrEvidenceCarriedV1,
  parseSsrEvidenceKeyV1,
  SsrEvidenceCarriageErrorV1,
  ssrEvidenceReservedAttributeDiagnosticV1,
  ssrEvidenceReservedAttributeV1,
  ssrEvidenceKeyV1,
  ssrHydrationClaimV1,
  type SsrEvidenceInstanceV1,
  type SsrEvidenceRowV1,
  type SsrEvidenceSiteV1,
  type SsrEvidenceTableV1,
} from "../src/ssr-observation-evidence";

const ATTEMPT = `pba1_${"a".repeat(32)}`;
const decl = (modulePath: string, localName: string): AuthoredSiteContainer => ({
  kind: "declaration",
  declaration: { scope: "module", modulePath, localName },
});

/**
 * The baseline SSR fixture: `App` renders two `InfoCard` uses, a `<table>` holding
 * `Stray` and `Rows`, a `Loading` section around `Detail` (its `Badge` resolves after the shell) and
 * the `Editor` island. Shell table, then the chunk table of the deferred section.
 */
const SHELL: SsrEvidenceTableV1 = {
  attempt: ATTEMPT,
  offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
  containers: [
    decl("app/main.tsx", "App"),
    decl("app/card.tsx", "InfoCard"),
    decl("app/card.tsx", "Rows"),
    decl("app/card.tsx", "Stray"),
    decl("app/editor.tsx", "Editor"),
  ],
  sites: [
    ["intrinsic", 0, "s1"],
    ["intrinsic", 0, "s7"],
    ["intrinsic", 0, "s10"], // 0–2 main, table, i
    ["component-use", 0, "s4"],
    ["component-use", 0, "s5"],
    ["component-use", 0, "s8"], // 3–5 InfoCard ×2, Stray
    ["component-use", 0, "s9"],
    ["component-use", 0, "s11"],
    ["component-use", 0, "s12"], // 6–8 Rows, Detail, Editor
    ["intrinsic", 1, "s1"],
    ["intrinsic", 1, "s2"], // 9–10 section, h3
    ["intrinsic", 3, "s1"],
    ["intrinsic", 2, "s1"],
    ["intrinsic", 2, "s2"],
    ["intrinsic", 4, "s1"], // 11–14 p, tr, td, button
  ],
  instances: [
    [0, "entry", null],
    [1, 3, 0],
    [1, 4, 0],
    [3, 5, 0],
    [2, 6, 0],
    [4, 8, 0],
  ],
  rows: [
    [0, 0],
    [1, 0],
    [2, 0],
    [9, 1],
    [10, 1],
    [9, 2],
    [10, 2],
    [11, 3],
    [12, 4],
    [13, 4],
    [14, 5],
  ],
};
/** `Detail` resolved after the shell names its captured parent `App`, from the shell table. */
const CHUNK: SsrEvidenceTableV1 = {
  attempt: ATTEMPT,
  offset: { rows: 11, instances: 6, sites: 15, containers: 5 },
  containers: [decl("app/card.tsx", "Detail"), decl("app/card.tsx", "Badge")],
  sites: [
    ["intrinsic", 5, "s1"],
    ["component-use", 5, "s3"],
    ["intrinsic", 6, "s1"],
  ],
  instances: [
    [5, 7, 0],
    [6, 16, 6],
  ],
  rows: [
    [15, 6],
    [17, 7],
  ],
};

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SsrEvidenceErrorV1);
    expect(error).toMatchObject({
      code: "KST_SSR_EVIDENCE_MALFORMED",
      fault: "system",
      diagnostic: { repair: { id: "report-system-fault" } },
    });
    return (error as SsrEvidenceErrorV1).field;
  }
  throw new Error("expected a KST_SSR_EVIDENCE_MALFORMED refusal");
};

describe("SSR evidence tables (compiled/SSR part)", () => {
  it("maps both InfoCard headings to one h3 site through their own uses, and a deferred use to its captured parent", () => {
    const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
    expect(attempt.accept(json(SHELL))).toEqual(SHELL);
    expect(attempt.accept(json(CHUNK))).toEqual(CHUNK);
    const h3 = (row: number) => attempt.row(ssrEvidenceKeyV1(ATTEMPT, row))!;
    expect(h3(4).occurrence).toEqual(h3(6).occurrence);
    expect(h3(4).occurrence).toEqual({
      kind: "intrinsic",
      site: { container: decl("app/card.tsx", "InfoCard"), siteId: "s2" },
    });
    expect(attempt.usePath(h3(4).instance).links.map((link) => link.site.siteId)).toEqual(["s4"]);
    expect(attempt.usePath(h3(6).instance)).toEqual({
      links: [
        { kind: "component-use", site: { container: decl("app/main.tsx", "App"), siteId: "s5" } },
      ],
      end: null,
    });
    // Badge's <b>: Badge use in Detail, then Detail's use in App (both instances from the chunk table).
    const badge = attempt.row(`${ATTEMPT}.12`)!;
    expect(attempt.usePath(badge.instance).links.map((link) => link.site.siteId)).toEqual([
      "s3",
      "s11",
    ]);
    expect(attempt.instance(7)).toEqual({
      component: { scope: "module", modulePath: "app/card.tsx", localName: "Badge" },
      use: {
        kind: "component-use",
        site: { container: decl("app/card.tsx", "Detail"), siteId: "s3" },
      },
      parent: 6,
      mount: "use",
    });
    // The root instance has no use: App's own <main> has an empty, complete path.
    expect(attempt.usePath(attempt.row(`${ATTEMPT}.0`)!.instance)).toEqual({
      links: [],
      end: null,
    });
    expect(attempt.rowCount).toBe(13);
  });

  it("expresses module scope (no instance) and an unknown deferred parent as use-unavailable", () => {
    const attempt = new SsrEvidenceAttemptV1("udd1_0123");
    attempt.accept({
      attempt: "udd1_0123",
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [{ kind: "module", modulePath: "app/shell.tsx" }, decl("app/card.tsx", "Detail")],
      sites: [
        ["intrinsic", 0, "s1"],
        ["component-use", 1, "s2"],
        ["intrinsic", 1, "s1"],
      ],
      instances: [[1, "other", "unavailable"]],
      rows: [
        [0, null],
        [2, 0],
        [2, "unavailable"],
      ],
    });
    expect(attempt.usePath(attempt.row("udd1_0123.0")!.instance)).toEqual({ links: [], end: null });
    expect(attempt.usePath(attempt.row("udd1_0123.1")!.instance)).toEqual({
      links: [],
      end: "use-unavailable",
    });
    expect(attempt.usePath(attempt.row("udd1_0123.2")!.instance)).toEqual({
      links: [],
      end: "use-unavailable",
    });
  });

  it("names each instance's mount kind, and ends a path at an own use whose row is not proven", () => {
    const attempt = new SsrEvidenceAttemptV1("udd1_0124");
    attempt.accept({
      attempt: "udd1_0124",
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [
        decl("app/main.tsx", "App"),
        decl("app/main.tsx", "Home"),
        decl("app/main.tsx", "Icon"),
        decl("app/main.tsx", "Badge"),
        decl("app/main.tsx", "Dot"),
      ],
      sites: [
        ["component-use", 3, "s2"],
        ["intrinsic", 4, "s1"],
      ],
      // App the entry; Home a route level under it; Icon mounted by `<Dynamic>`; Badge a use
      // whose row is not proven (a module-scope helper's `<Badge/>`), and Dot a use inside Badge.
      instances: [
        [0, "entry", null],
        [1, "route", 0],
        [2, "other", 0],
        [3, "use", 0],
        [4, 0, 3],
      ],
      rows: [[1, 4]],
    });
    expect([0, 1, 2, 3, 4].map((at) => attempt.instance(at)!.mount)).toEqual([
      "entry",
      "route",
      "other",
      "use",
      "use",
    ]);
    expect(attempt.instance(3)!.use).toBeNull();
    expect(attempt.usePath(1)).toEqual({ links: [], end: null });
    expect(attempt.usePath(3)).toEqual({ links: [], end: "use-unavailable" });
    expect(attempt.usePath(attempt.row("udd1_0124.0")!.instance)).toEqual({
      links: [
        { kind: "component-use", site: { container: decl("app/main.tsx", "Badge"), siteId: "s2" } },
      ],
      end: "use-unavailable",
    });
  });

  it("names rows only by canonical keys of its own attempt", () => {
    const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
    attempt.accept(json(SHELL));
    expect(parseSsrEvidenceKeyV1(`${ATTEMPT}.10`)).toEqual({ attempt: ATTEMPT, row: 10 });
    for (const key of [
      `${ATTEMPT}.010`,
      `${ATTEMPT}.`,
      `${ATTEMPT}.-1`,
      "10",
      `${ATTEMPT}.1.2`,
      `a b.1`,
    ]) {
      expect(parseSsrEvidenceKeyV1(key)).toBeUndefined();
    }
    expect(attempt.row(`${ATTEMPT}.10`)).toBeDefined();
    expect(attempt.row(`${ATTEMPT}.11`)).toBeUndefined(); // not delivered (yet)
    expect(attempt.row(`pba1_${"b".repeat(32)}.1`)).toBeUndefined(); // a predecessor's row
    expect(() => new SsrEvidenceAttemptV1("a.b")).toThrow(TypeError);
  });

  it("refuses a malformed table whole, keeps the rows accepted before it and accepts nothing after", () => {
    const fields = (
      mutate: (table: { -readonly [K in keyof SsrEvidenceTableV1]: unknown }) => void,
      base = SHELL,
    ): string => {
      const table = json(base) as { -readonly [K in keyof SsrEvidenceTableV1]: unknown };
      mutate(table);
      const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
      if (base === CHUNK) attempt.accept(json(SHELL));
      return refusal(() => attempt.accept(table));
    };
    const rows = (table: { rows: unknown }) => table.rows as SsrEvidenceRowV1[];
    const sites = (table: { sites: unknown }) => table.sites as SsrEvidenceSiteV1[];
    const instances = (table: { instances: unknown }) => table.instances as SsrEvidenceInstanceV1[];
    expect(
      fields((table) => {
        table.attempt = `pba1_${"b".repeat(32)}`;
      }),
    ).toBe("table.attempt");
    // `{field}` is the structural path, never the walker's message.
    expect(
      fields((table) => {
        (table as Record<string, unknown>).extra = 1;
      }),
    ).toBe("table");
    expect(
      fields((table) => {
        table.offset = { rows: 0, instances: 0, sites: 0 };
      }),
    ).toBe("table.offset");
    expect(
      fields((table) => {
        table.rows = {};
      }),
    ).toBe("table.rows");
    expect(
      fields((table) => {
        rows(table).push({ 0: 0, 1: 0 } as unknown as SsrEvidenceRowV1);
      }),
    ).toBe("table.rows[11]");
    expect(
      fields((table) => {
        table.offset = { rows: 1, instances: 0, sites: 0, containers: 0 };
      }),
    ).toBe("table.offset.rows");
    // A lost table: the chunk's offsets name counts the attempt has not reached.
    expect(refusal(() => new SsrEvidenceAttemptV1(ATTEMPT).accept(json(CHUNK)))).toBe(
      "table.offset.rows",
    );
    expect(
      fields((table) => {
        rows(table).push([99, 0]);
      }),
    ).toBe("table.rows[11][0]");
    expect(
      fields((table) => {
        rows(table).push([0, 6]);
      }),
    ).toBe("table.rows[11][1]"); // dangling instance
    expect(
      fields((table) => {
        rows(table).push([0, 0, 0] as unknown as SsrEvidenceRowV1);
      }),
    ).toBe("table.rows[11]");
    expect(
      fields((table) => {
        instances(table)[1] = [1, 3, 1];
      }),
    ).toBe("table.instances[1][2]"); // parent not earlier
    expect(
      fields((table) => {
        instances(table)[1] = [1, 9, 0];
      }),
    ).toBe("table.instances[1][1]"); // use is an intrinsic
    expect(
      fields((table) => {
        instances(table)[0] = [5, "entry", null];
      }),
    ).toBe("table.instances[0][0]");
    expect(
      fields((table) => {
        instances(table)[0] = [0, "entry", "unknown" as "unavailable"];
      }),
    ).toBe("table.instances[0][2]");
    // The mount is a use site or a mount kind; `null` (no kind) and any other word are refused.
    expect(
      fields((table) => {
        instances(table)[0] = [0, null as unknown as "entry", null];
      }),
    ).toBe("table.instances[0][1]");
    expect(
      fields((table) => {
        instances(table)[0] = [0, "layout" as "entry", null];
      }),
    ).toBe("table.instances[0][1]");
    expect(
      fields((table) => {
        instances(table)[0] = [0, "entry", null, "entry"] as unknown as SsrEvidenceInstanceV1;
      }),
    ).toBe("table.instances[0]");
    expect(
      fields((table) => {
        sites(table).push(["intrinsic", 0, "s1"]);
      }),
    ).toBe("table.sites[15]"); // duplicate site
    expect(
      fields((table) => {
        sites(table).push(["component-use", 0, "s1"]);
      }),
    ).toBe("table.sites[15]"); // same site, other kind
    expect(
      fields((table) => {
        sites(table).push(["intrinsic", 0, "x1"]);
      }),
    ).toBe("table.sites[15][2]"); // non-canonical
    expect(
      fields((table) => {
        sites(table).push(["element" as "intrinsic", 0, "s99"]);
      }),
    ).toBe("table.sites[15][0]");
    expect(
      fields((table) => {
        (table.containers as unknown[]).push(decl("app/main.tsx", "App"));
      }),
    ).toBe("table.containers[5]");
    // A chunk naming a site or container the shell already delivered duplicates it across tables.
    expect(
      fields((table) => {
        (table.containers as unknown[]).push(decl("app/main.tsx", "App"));
      }, CHUNK),
    ).toBe("table.containers[2]");
    expect(
      fields((table) => {
        sites(table).push(["intrinsic", 1, "s1"]);
      }, CHUNK),
    ).toBe("table.sites[3]");
    expect(
      fields((table) => {
        rows(table).push(["0" as unknown as number, 0]);
      }),
    ).toBe("table.rows[11][0]");

    const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
    attempt.accept(json(SHELL));
    const broken = { ...json(CHUNK), rows: [[15, 99]] };
    expect(refusal(() => attempt.accept(broken))).toBe("table.rows[0][1]");
    expect(attempt.refusal?.field).toBe("table.rows[0][1]");
    expect(attempt.rowCount).toBe(11); // nothing of the refused table was kept
    expect(attempt.row(`${ATTEMPT}.4`)).toBeDefined(); // earlier rows stay
    expect(refusal(() => attempt.accept(json(CHUNK)))).toBe("attempt (refused earlier)");
  });

  it("rethrows a non-structural error without ending the attempt", () => {
    const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
    const hostile = new Proxy(json(SHELL), {
      getPrototypeOf() {
        throw new RangeError("trap");
      },
    });
    expect(() => attempt.accept(hostile)).toThrowError(RangeError);
    expect(attempt.refusal).toBeUndefined();
    expect(attempt.accept(json(SHELL))).toEqual(SHELL);
  });

  it("bounds a table by its bytes and the attempt by its counts", () => {
    const big = {
      ...json(SHELL),
      rows: [...SHELL.rows, ...Array.from({ length: 200_000 }, () => [0, 0])],
    };
    expect(bytes(big)).toBeGreaterThan(SSR_EVIDENCE_BOUNDS_V1.tableBytes);
    expect(refusal(() => new SsrEvidenceAttemptV1(ATTEMPT).accept(big))).toBe("table (size)");
    const attempt = new SsrEvidenceAttemptV1(ATTEMPT);
    attempt.accept(json(SHELL));
    let offset = 11;
    const step = 60_000;
    for (;;) {
      const table = {
        attempt: ATTEMPT,
        offset: { rows: offset, instances: 6, sites: 15, containers: 5 },
        containers: [],
        sites: [],
        instances: [],
        rows: Array.from({ length: step }, () => [0, 0]),
      };
      if (offset + step > SSR_EVIDENCE_BOUNDS_V1.rows) {
        expect(refusal(() => attempt.accept(table))).toBe("table.rows (bound)");
        break;
      }
      attempt.accept(table);
      offset += step;
    }
  });

  it("fails carriage of a non-object, over-deep or over-bound value at its path", () => {
    const field = (value: unknown): string => {
      try {
        ownSsrEvidenceCarriedV1(value, "observation");
      } catch (error) {
        expect(error).toBeInstanceOf(SsrEvidenceCarriageErrorV1);
        return (error as SsrEvidenceCarriageErrorV1).field;
      }
      throw new Error("expected a carriage refusal");
    };
    expect(field([])).toBe("observation");
    expect(field({ a: [[[[[[[[1]]]]]]]] })).toBe("observation.a[0][0][0][0][0][0][0] (depth)");
    expect(field({ a: Number.NaN })).toBe("observation.a");
    expect(field({ rows: Array.from({ length: 200_000 }, () => [0, 0]) })).toBe(
      "observation (size)",
    );
    expect(ownSsrEvidenceCarriedV1({ attempt: "x" }, "observation")).toEqual({ attempt: "x" });
  });

  it("decodes the document block of the granted attempt only", () => {
    const withMarkup: SsrEvidenceTableV1 = {
      ...SHELL,
      containers: [{ kind: "module", modulePath: "app/</script><!--x.tsx" }],
      sites: [["intrinsic", 0, "s1"]],
      instances: [],
      rows: [[0, null]],
    };
    const text = encodeSsrEvidenceBlockV1(withMarkup);
    expect(text).not.toContain("<");
    expect(new SsrEvidenceAttemptV1(ATTEMPT).acceptBlock(text)).toEqual(withMarkup);
    expect(
      refusal(() => new SsrEvidenceAttemptV1(`pba1_${"b".repeat(32)}`).acceptBlock(text)),
    ).toBe("table.attempt");
    const truncated = new SsrEvidenceAttemptV1(ATTEMPT);
    expect(refusal(() => truncated.acceptBlock(text.slice(0, -1)))).toBe("table (JSON)");
    expect(refusal(() => truncated.acceptBlock(text))).toBe("attempt (refused earlier)");
  });

  it("reads only gateway-written blocks, so an authored lookalike cannot end the attempt", () => {
    const body = {};
    const mount = { parentNode: body };
    const block = (
      parentNode: unknown,
      attributes: Record<string, string>,
      localName = "script",
    ) => ({ localName, parentNode, getAttribute: (name: string) => attributes[name] ?? null });
    const written = { type: "application/json", "data-tro-table": "" };
    expect(isSsrEvidenceBlockV1(block(body, written), body)).toBe(true);
    expect(isSsrEvidenceBlockV1(block(mount, written), body)).toBe(false); // authored, inside the mount
    expect(isSsrEvidenceBlockV1(block({ parentNode: body }, written), body)).toBe(false); // a portal's wrapper
    expect(isSsrEvidenceBlockV1(block(body, { ...written, "data-tro-table": "x" }), body)).toBe(
      false,
    );
    expect(
      isSsrEvidenceBlockV1(block(body, { ...written, type: "application/json;x" }), body),
    ).toBe(false);
    expect(isSsrEvidenceBlockV1(block(body, written, "template"), body)).toBe(false);
    // Reserved for authored source in any letter case (KST_RESERVED_ATTRIBUTE, raised by compiled emission).
    expect(
      ["data-tro", "DATA-TRO-TABLE", "Data-Tro", "data-trox", "data-t"].map(
        ssrEvidenceReservedAttributeV1,
      ),
    ).toEqual(["data-tro", "data-tro-table", "data-tro", undefined, undefined]);
    expect(ssrEvidenceReservedAttributeDiagnosticV1("data-tro-table")).toMatchObject({
      code: "KST_RESERVED_ATTRIBUTE",
      fault: "user",
      params: { name: "data-tro-table" },
      repair: { id: "rename-reserved-attribute", params: { name: "data-tro-table" } },
    });
  });

  it("claims a server node only for the client occurrence its row names", () => {
    const h3 = {
      kind: "intrinsic" as const,
      site: { container: decl("app/card.tsx", "InfoCard"), siteId: "s2" },
    };
    expect(
      ssrHydrationClaimV1(h3, {
        kind: "intrinsic",
        site: { container: decl("app/card.tsx", "InfoCard"), siteId: "s2" },
      }),
    ).toBe("claimed");
    expect(ssrHydrationClaimV1(h3, { ...h3, site: { ...h3.site, siteId: "s1" } })).toBe(
      "claim-mismatch",
    );
    expect(ssrHydrationClaimV1(h3, { ...h3, kind: "component-use" })).toBe("claim-mismatch");
    expect(
      ssrHydrationClaimV1(h3, {
        ...h3,
        site: { ...h3.site, container: decl("app/card.tsx", "Rows") },
      }),
    ).toBe("claim-mismatch");
  });

  it("measures the compact form against the original experiment's table shape", () => {
    // Original shape: `{attempt, rows: [{key, site: {declarationSlot, siteId}, instance}], instances: [{id, use, parent}]}`.
    const p00 = (
      table: SsrEvidenceTableV1,
      containers: readonly AuthoredSiteContainer[],
      sites: readonly SsrEvidenceSiteV1[],
    ) => {
      const slot = (container: number) => {
        const owner = containers[container]!;
        return owner.kind === "module"
          ? owner.modulePath
          : `${owner.declaration.modulePath}#${owner.declaration.localName}`;
      };
      const site = (index: number) => ({
        declarationSlot: slot(sites[index]![1]),
        siteId: sites[index]![2],
      });
      const ref = (value: number | null | "unavailable") =>
        typeof value === "number" ? `i${value}` : value;
      return {
        attempt: table.attempt,
        rows: table.rows.map(([at, instance], index) => ({
          key: `${table.attempt}.${table.offset.rows + index}`,
          site: site(at),
          instance: ref(instance),
        })),
        instances: table.instances.map(([, use, parent], index) => ({
          id: `i${table.offset.instances + index}`,
          use: typeof use === "number" ? site(use) : null,
          parent: ref(parent),
        })),
      };
    };
    const containers = [...SHELL.containers, ...CHUNK.containers];
    const sites = [...SHELL.sites, ...CHUNK.sites];
    const fixtureBefore =
      bytes(p00(SHELL, containers, sites)) + bytes(p00(CHUNK, containers, sites));
    const fixtureAfter = bytes(SHELL) + bytes(CHUNK);
    // Measured 2,461 → 1,616 B (13 rows): the dictionaries hold full `AuthoredSiteRef` containers,
    // where the original wrote a declaration-slot string, and still come out smaller.
    expect(fixtureAfter).toBeLessThan(fixtureBefore * 0.7);

    // Scaled: a Tasks-like page, one table of 100 cards, each a section, h3, p and badge use.
    const cards = 100;
    const scaled: SsrEvidenceTableV1 = {
      attempt: ATTEMPT,
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [
        decl("src/tasks/index.tsx", "TasksPage"),
        decl("src/tasks/task-card.tsx", "TaskCard"),
      ],
      sites: [
        ["intrinsic", 0, "s1"],
        ["component-use", 0, "s4"],
        ["intrinsic", 1, "s1"],
        ["intrinsic", 1, "s2"],
        ["intrinsic", 1, "s3"],
        ["component-use", 1, "s5"],
      ],
      instances: [
        [0, "entry", null],
        ...Array.from({ length: cards }, (): SsrEvidenceInstanceV1 => [1, 1, 0]),
      ],
      rows: [
        [0, 0],
        ...Array.from({ length: cards }, (_, card): SsrEvidenceRowV1[] => [
          [2, card + 1],
          [3, card + 1],
          [4, card + 1],
          [5, card + 1],
        ]).flat(),
      ],
    };
    expect(new SsrEvidenceAttemptV1(ATTEMPT).accept(json(scaled))).toEqual(scaled);
    const scaledBefore = bytes(p00(scaled, scaled.containers, scaled.sites));
    const scaledAfter = bytes(scaled);
    // Measured 68,002 → 4,113 B for 401 rows: about 170 B per row (the original reported about 160) → about 10.
    expect(scaled.rows.length).toBe(401);
    expect(scaledBefore / scaled.rows.length).toBeGreaterThan(150);
    expect(scaledAfter / scaled.rows.length).toBeLessThan(11);
  });
});
