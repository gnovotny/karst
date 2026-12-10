import { describe, expect, it } from "vitest";

import type { AuthoredSiteRef } from "../src/authored-site-roster";
import {
  PAGE_CONTEXT_CELL_MAX_CHARS,
  PAGE_CONTEXT_MAX_BYTES,
  PAGE_CONTEXT_MAX_CAUGHT,
  PAGE_CONTEXT_REGION_MAX_ROWS,
  PAGE_CONTEXT_ROUTE_MAX_CHARS,
  PAGE_CONTEXT_TARGETS_MAX_BYTES,
  PAGE_CONTEXT_TEXT_MAX_CHARS,
  PAGE_CONTEXT_TITLE_MAX_CHARS,
  decodePageContextV1,
  decodeSourceOccurrenceV1,
  encodePageContextV1,
  pageContextOccurrenceV1,
  pageRegionRowsV1,
  pageRegionTextV1,
  revalidatePageContextV1,
  validatePageContextV1,
  type PageContextCaptureV1,
  type PageContextHostV1,
  type PageContextJudgedV1,
  type PageContextSnapshotV1,
  type PageContextValidationV1,
  type PageTargetCaptureV1,
} from "../src/page-context";
import {
  CAUGHT_ERROR_MESSAGE_MAX_CHARS,
  PageContextErrorV1,
  observationBasisKeyV1,
  writeBasisLinksV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type ObservationSourceBasisV1,
  type RenderedInstanceV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
  type UsePathV1,
} from "../src/page-observation";

const hex = (digit: string) => digit.repeat(32);
const PROJECT: ObservationBasisV1 = {
  kind: "project",
  versionId: `b3:${hex("1")}`,
  clientImageId: `b3:${hex("9")}`,
};
const PROGRAM_A: ObservationBasisV1 = {
  kind: "program-mount",
  activationId: "8d0c6c2e-1111-4a5b-9c0d-000000000001",
  programRevisionId: `mpr1_b3:${hex("a")}`,
  siteRosterId: `b3:${hex("b")}`,
};
const PROGRAM_B: ObservationBasisV1 = {
  kind: "program-mount",
  activationId: "8d0c6c2e-1111-4a5b-9c0d-000000000002",
  programRevisionId: `mpr1_b3:${hex("c")}`,
  siteRosterId: `b3:${hex("d")}`,
};

function site(modulePath: string, localName: string, siteId: string): AuthoredSiteRef {
  return {
    container: { kind: "declaration", declaration: { scope: "module", modulePath, localName } },
    siteId,
  };
}
function occurrence(
  kind: SourceOccurrenceKindV1,
  basis: ObservationBasisV1,
  modulePath: string,
  localName: string,
  siteId: string,
): SourceOccurrenceV1 {
  return { kind, basis, site: site(modulePath, localName, siteId) };
}
const instance = () => ({}) as RenderedInstanceV1;
const root: UsePathV1 = { links: [], end: null };
const path = (...links: SourceOccurrenceV1[]): UsePathV1 => ({ links, end: null });
const exact = (at: SourceOccurrenceV1, uses: UsePathV1): ObservationResolutionV1 => ({
  kind: "exact",
  occurrence: at,
  instance: null,
  uses,
});

/**
 * The baseline page at full size: the ui-demo Tasks page, 10 rows per page. Counts
 * are its jsdom census, rounded up: 338 starter component instances, 390 authored intrinsics and
 * one use row per catalog component the starter uses directly (300 of the 731 catalog calls; the
 * rest are catalog-internal and have no row). Text is the rendered cell text.
 */
function tasksPageCapture(): PageContextCaptureV1 {
  const modules = [
    "columns",
    "task-table",
    "table-row-actions",
    "table-toolbar",
    "table-column-header",
    "table-faceted-filter",
    "table-view-options",
    "task-icons",
    "user-nav",
    "index",
  ];
  const declarations = modules.flatMap((module, moduleAt) =>
    [0, 1].map((n) => ({
      modulePath: `src/tasks/${module}.tsx`,
      localName: `${module.replace(/-(\w)/gu, (_, c: string) => c.toUpperCase())}Part${n}`,
      moduleAt,
    })),
  );
  const use = (at: number, siteAt: number) => {
    const d = declarations[at % declarations.length]!;
    return occurrence("component-use", PROJECT, d.modulePath, d.localName, `s${siteAt}`);
  };
  const intrinsic = (at: number, siteAt: number) => {
    const d = declarations[at % declarations.length]!;
    return occurrence("intrinsic", PROJECT, d.modulePath, d.localName, `s${siteAt}`);
  };
  // Use paths 3–6 links deep from the page through the table to a cell.
  const paths: UsePathV1[] = Array.from({ length: 48 }, (_, at) =>
    path(
      ...Array.from({ length: 3 + (at % 4) }, (_, depth) =>
        use(at + depth, 10 + ((at * 7 + depth) % 40)),
      ),
    ),
  );
  const instances: MountedInstanceV1[] = Array.from({ length: 338 }, (_, at) => {
    const d = declarations[at % declarations.length]!;
    return {
      instance: instance(),
      parent: null,
      uses: paths[at % paths.length]!,
      mount: "use",
      component: {
        basis: PROJECT,
        declaration: { scope: "module", modulePath: d.modulePath, localName: d.localName },
      },
    };
  });
  const words = [
    "Backlog",
    "In Progress",
    "Todo",
    "Done",
    "Canceled",
    "High",
    "Medium",
    "Low",
    "Bug",
    "Feature",
    "Documentation",
    "TASK-8782",
    "You can't compress the program without quantifying the open-source SSD pixel!",
  ];
  const elements = [
    ...Array.from({ length: 390 }, (_, at) => ({
      resolution: exact(intrinsic(at, 50 + (at % 60)), paths[at % paths.length]!),
      text: words[at % words.length]!,
      inViewport: at < 240,
    })),
    ...Array.from({ length: 300 }, (_, at) => ({
      resolution: exact(use(at, 120 + (at % 40)), paths[(at + 5) % paths.length]!),
      text: `${words[(at + 3) % words.length]!} ${words[(at + 7) % words.length]!}`,
      inViewport: at < 180,
    })),
  ];
  const selections = [0, 1, 2].map((at) => ({
    resolution: { ...elements[at * 31]!.resolution } as ObservationResolutionV1,
    text: words[at]!,
    part: null,
  }));
  return {
    route: "/tasks?page=1",
    title: "Tasks",
    tracking: true,
    bases: [PROJECT],
    instances,
    elements,
    selections,
    incomplete: [],
  };
}

/** A snapshot as the host receives it: a plain JSON value parsed with its command. */
const received = (snapshot: PageContextSnapshotV1): Record<string, unknown> =>
  JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;

function snapshotWith(patch: (snapshot: Record<string, unknown>) => void): Record<string, unknown> {
  const snapshot = received(encodePageContextV1(small()).snapshot);
  patch(snapshot);
  return snapshot;
}

/** A project `<h3>` rendered by a program `<InfoCard>` use, a program-only row, and a project row. */
function small(): PageContextCaptureV1 {
  const cardUse = occurrence("component-use", PROGRAM_A, "karst-programs/a/Main.tsx", "Main", "s4");
  const h3 = occurrence("intrinsic", PROJECT, "src/InfoCard.tsx", "InfoCard", "s3");
  const button = occurrence("intrinsic", PROGRAM_A, "karst-programs/a/Main.tsx", "Main", "s7");
  const heading = occurrence("intrinsic", PROJECT, "src/App.tsx", "App", "s2");
  const other = occurrence("intrinsic", PROGRAM_B, "karst-programs/b/Main.tsx", "Main", "s2");
  return {
    route: "/orders",
    title: "Orders",
    tracking: true,
    bases: [PROJECT, PROGRAM_A, PROGRAM_B],
    instances: [
      {
        instance: instance(),
        parent: null,
        uses: root,
        mount: "entry",
        component: {
          basis: PROJECT,
          declaration: { scope: "module", modulePath: "src/App.tsx", localName: "App" },
        },
      },
      {
        instance: instance(),
        parent: null,
        uses: path(cardUse),
        mount: "use",
        component: {
          basis: PROJECT,
          declaration: { scope: "module", modulePath: "src/InfoCard.tsx", localName: "InfoCard" },
        },
      },
    ],
    elements: [
      { resolution: exact(h3, path(cardUse)), text: "Customers", inViewport: true },
      { resolution: exact(button, root), text: "Save", inViewport: true },
      { resolution: exact(heading, root), text: "Orders", inViewport: false },
      { resolution: exact(other, root), text: "Other", inViewport: true },
      {
        resolution: { kind: "unavailable", reason: "unregistered-node" },
        text: "Footer",
        inViewport: false,
      },
    ],
    selections: [{ resolution: exact(h3, path(cardUse)), text: "Customers", part: null }],
    incomplete: [],
  };
}

const UNRESOLVED: ObservationResolutionV1 = { kind: "unavailable", reason: "unregistered-node" };

/** `small()` with one more element row, the first: a package table used in `App`, holding `text`. */
function tabled(text: string): PageContextCaptureV1 {
  const capture = small();
  const table = occurrence("component-use", PROJECT, "src/App.tsx", "App", "s9");
  return {
    ...capture,
    elements: [{ resolution: exact(table, root), text, inViewport: true }, ...capture.elements],
  };
}

/**
 * `small()` as an observation captures it: no picks, and the page's targets. The Save button is
 * the program's element row, the Display name field sits at the project heading's site, and the
 * rest resolved to no source.
 */
function observed(): PageContextCaptureV1 {
  const capture = small();
  return {
    ...capture,
    selections: [],
    targets: [
      {
        t: 1,
        role: "button",
        name: "Save",
        inViewport: true,
        resolution: capture.elements[1]!.resolution,
      },
      {
        t: 2,
        role: "textbox",
        name: "Display name",
        value: "Ada",
        resolution: capture.elements[2]!.resolution,
      },
      {
        t: 3,
        role: "textbox",
        name: "Password",
        type: "password",
        filled: true,
        resolution: UNRESOLVED,
      },
      { t: 4, role: "link", name: "Docs", href: "", resolution: UNRESOLVED },
      { t: 5, role: "checkbox", checked: "mixed", disabled: true, resolution: UNRESOLVED },
      {
        t: 6,
        role: "button",
        name: "Priority",
        expanded: true,
        inViewport: true,
        resolution: UNRESOLVED,
      },
      { t: 7, role: "option", name: "High", selected: true, top: true, resolution: UNRESOLVED },
    ],
  };
}

/** `count` row checkboxes at one source site, in document order; `flags` marks row `at` (from 0). */
function checkboxes(
  count: number,
  resolution: ObservationResolutionV1,
  flags: (at: number) => Pick<PageTargetCaptureV1, "inViewport" | "top"> = () => ({}),
): PageTargetCaptureV1[] {
  return Array.from({ length: count }, (_, at) => ({
    t: at + 1,
    role: "checkbox",
    name: `Select row ${at + 1}`,
    ...flags(at),
    resolution,
  }));
}

const handles = (snapshot: PageContextSnapshotV1): number[] => snapshot.targets.map((row) => row.t);
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, at) => from + at);

describe("page-context snapshot encoding", () => {
  it("writes an observation's targets after the picks, each joined to its element row's source", () => {
    const capture = observed();
    const { snapshot, bytes } = encodePageContextV1(capture);
    expect(snapshot.revision).toBe(6);
    expect(bytes).toBe(new TextEncoder().encode(JSON.stringify(snapshot)).length);
    const save = snapshot.elements.find((row) => row.text === "Save")!.resolution;
    const heading = snapshot.elements.find((row) => row.text === "Orders")!.resolution;
    if (save.kind !== "exact" || heading.kind !== "exact") throw new Error("expected exact rows");
    // A row writes only what holds; an unresolved element has no `source`.
    expect(snapshot.targets).toEqual([
      {
        t: 1,
        role: "button",
        name: "Save",
        inViewport: true,
        source: [save.occurrence, save.path],
      },
      {
        t: 2,
        role: "textbox",
        name: "Display name",
        value: "Ada",
        source: [heading.occurrence, heading.path],
      },
      { t: 3, role: "textbox", name: "Password", type: "password", filled: true },
      { t: 4, role: "link", name: "Docs", href: "" },
      { t: 5, role: "checkbox", checked: "mixed", disabled: true },
      { t: 6, role: "button", name: "Priority", expanded: true, inViewport: true },
      { t: 7, role: "option", name: "High", selected: true, top: true },
    ]);
    expect(snapshot.incomplete).toEqual([]);
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
    // A send-time capture names no targets: its table is empty.
    expect(encodePageContextV1(small()).snapshot.targets).toEqual([]);
    // The walk's text cuts arrive as a marker and join the encoder's own count.
    const long = "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 1);
    expect(
      encodePageContextV1({
        ...capture,
        elements: [{ ...capture.elements[0]!, text: long }],
        incomplete: [{ reason: "text-bound", count: 2 }],
      }).snapshot.incomplete,
    ).toEqual([{ reason: "text-bound", count: 3 }]);
  });

  it("cuts targets at their own share, the topmost layer and the viewport first, and leaves the later tiers whole", () => {
    const capture = tasksPageCapture();
    // 900 row checkboxes: rows 301-400 are on screen, and the last ten are an open menu's.
    const targets = checkboxes(900, capture.elements[0]!.resolution, (at) =>
      at >= 890 ? { top: true } : at >= 300 && at < 400 ? { inViewport: true } : {},
    );
    const { snapshot } = encodePageContextV1({ ...capture, targets });
    const kept = handles(snapshot);
    // By ascending handle, whatever order the cut kept them in.
    expect(kept).toEqual([...kept].sort((a, b) => a - b));
    expect(kept).toEqual(expect.arrayContaining([...range(891, 900), ...range(301, 400)]));
    // What room is left goes to the other rows in document order, up to the first that does not fit.
    const others = targets.flatMap((row) =>
      row.top === true || row.inViewport === true ? [] : [row.t],
    );
    const rest = kept.filter((t) => others.includes(t));
    expect(rest.length).toBeGreaterThan(0);
    expect(rest).toEqual(others.slice(0, rest.length));
    // The share is what the tier adds: its rows, not the table's two brackets.
    const tableBytes = new TextEncoder().encode(JSON.stringify(snapshot.targets)).length;
    // The share is 16 KiB, half of a page-context tool result.
    expect(PAGE_CONTEXT_TARGETS_MAX_BYTES).toBe(16 * 1024);
    expect(tableBytes).toBeLessThanOrEqual(16 * 1024 + 2);
    expect(tableBytes).toBeGreaterThan(16 * 1024 - 256);
    expect(snapshot.incomplete).toEqual([{ reason: "targets-bound", count: 900 - kept.length }]);
    // The share is the targets' own: every instance and element row is still there.
    expect(snapshot.selections).toHaveLength(3);
    expect(snapshot.instances).toHaveLength(338);
    expect(snapshot.elements).toHaveLength(690);
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
  });

  it("closes the later tiers when the targets are cut at the whole bound", () => {
    const capture = small();
    // All 200 on screen; the last five in the topmost layer.
    const targets = checkboxes(200, capture.elements[1]!.resolution, (at) =>
      at >= 195 ? { inViewport: true, top: true } : { inViewport: true },
    );
    const { snapshot, bytes } = encodePageContextV1({ ...capture, targets }, 4096);
    expect(bytes).toBeLessThanOrEqual(4096);
    expect(snapshot.selections).toHaveLength(1);
    const kept = handles(snapshot);
    const rest = kept.filter((t) => t <= 195);
    expect(rest.length).toBeGreaterThan(0);
    // The topmost layer before the rest of the viewport.
    expect(kept).toEqual([...range(1, rest.length), ...range(196, 200)]);
    expect(snapshot.instances).toEqual([]);
    expect(snapshot.elements).toEqual([]);
    expect(snapshot.incomplete).toEqual([
      { reason: "instances-bound", count: 2 },
      { reason: "elements-bound", count: 5 },
      { reason: "targets-bound", count: 200 - kept.length },
    ]);
  });

  it("takes targets only from an automatic capture of a page with tracking on", () => {
    const targets = observed().targets!.slice(2);
    expect(() =>
      encodePageContextV1({
        route: "/",
        title: "Home",
        tracking: false,
        bases: [PROJECT],
        instances: [],
        elements: [],
        selections: [],
        targets,
        incomplete: [],
      }),
    ).toThrow(TypeError);
    expect(() =>
      encodePageContextV1({ ...small(), automatic: false, instances: [], elements: [], targets }),
    ).toThrow(TypeError);
  });

  it("encodes the baseline Tasks page with shared rows once and room to spare under the bound", () => {
    const capture = tasksPageCapture();
    const { snapshot, bytes } = encodePageContextV1(capture);
    expect(bytes).toBe(new TextEncoder().encode(JSON.stringify(snapshot)).length);
    // The bound keeps at least twice the baseline page's full capture.
    expect(bytes).toBeLessThanOrEqual(PAGE_CONTEXT_MAX_BYTES / 2);
    expect(snapshot.incomplete).toEqual([]);
    expect(snapshot.instances).toHaveLength(338);
    expect(snapshot.elements).toHaveLength(690);
    // Shared definition rows appear once: one occurrence per distinct site, one path per distinct chain.
    const sites = new Set(
      [...capture.elements, ...capture.selections]
        .flatMap((row) =>
          row.resolution.kind === "exact"
            ? [row.resolution.occurrence, ...row.resolution.uses.links]
            : [],
        )
        .concat(capture.instances.flatMap((row) => row.uses.links))
        .map((at) => JSON.stringify(at.site) + at.kind),
    );
    expect(snapshot.occurrences).toHaveLength(sites.size);
    expect(snapshot.containers).toHaveLength(20);
    expect(snapshot.paths).toHaveLength(
      new Set(capture.instances.map((row) => JSON.stringify(row.uses))).size,
    );
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
  });

  it("keeps selections, mounted instances, in-viewport rows, then other rows, and counts every drop", () => {
    const capture = tasksPageCapture();
    const full = encodePageContextV1(capture).bytes;
    const { snapshot, bytes } = encodePageContextV1(capture, Math.floor(full / 2));
    expect(bytes).toBeLessThanOrEqual(Math.floor(full / 2));
    expect(snapshot.selections).toHaveLength(3);
    expect(snapshot.instances).toHaveLength(338);
    const inViewport = capture.elements.filter((row) => row.inViewport).length;
    const kept = snapshot.elements.length;
    expect(kept).toBeLessThan(inViewport);
    expect(snapshot.elements.every((row) => row.inViewport)).toBe(true);
    expect(snapshot.incomplete).toEqual([
      { reason: "elements-bound", count: capture.elements.length - kept },
    ]);

    const tight = encodePageContextV1(capture, 12 * 1024).snapshot;
    expect(tight.selections).toHaveLength(3);
    expect(tight.elements).toEqual([]);
    expect(tight.incomplete).toEqual([
      { reason: "instances-bound", count: 338 - tight.instances.length },
      { reason: "elements-bound", count: 690 },
    ]);
    expect(() => encodePageContextV1(capture, 1024)).toThrow(RangeError);
  });

  it("cuts long text, route and title to their bounds and counts each cut", () => {
    const capture = small();
    const long = "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 10);
    const { snapshot } = encodePageContextV1({
      ...capture,
      elements: [{ ...capture.elements[0]!, text: long }],
      incomplete: [{ reason: "unregistered-node", count: 2 }],
    });
    expect(snapshot.elements[0]!.text).toHaveLength(PAGE_CONTEXT_TEXT_MAX_CHARS);
    expect(snapshot.incomplete).toEqual([
      { reason: "text-bound", count: 1 },
      { reason: "unregistered-node", count: 2 },
    ]);
    const titled = encodePageContextV1({
      ...capture,
      route: `/${"r".repeat(PAGE_CONTEXT_ROUTE_MAX_CHARS)}`,
      title: "t".repeat(PAGE_CONTEXT_TITLE_MAX_CHARS + 1),
    }).snapshot;
    expect([titled.route.length, titled.title.length]).toEqual([
      PAGE_CONTEXT_ROUTE_MAX_CHARS,
      PAGE_CONTEXT_TITLE_MAX_CHARS,
    ]);
    expect(titled.incomplete).toEqual([{ reason: "text-bound", count: 2 }]);
  });

  it("joins a region's text, rows and cut-row count into one string and reads them back", () => {
    const parts = { text: "2 plants", rows: ["Name\tStock\t", "Fern\t8\t"], cut: 0 };
    expect(pageRegionTextV1(parts)).toBe("2 plants\nName\tStock\t\nFern\t8\t");
    expect(pageRegionRowsV1(pageRegionTextV1(parts))).toEqual({
      text: "2 plants",
      rows: [
        ["Name", "Stock", ""],
        ["Fern", "8", ""],
      ],
      cut: 0,
    });
    // The count of rows past the bound follows an empty line: no row is one, a row holds text.
    const cut = pageRegionTextV1({ text: "", rows: ["Fern"], cut: 12 });
    expect(cut).toBe("\nFern\n\n12");
    expect(pageRegionRowsV1(cut)).toEqual({ text: "", rows: [["Fern"]], cut: 12 });
    // Text without rows is the string itself.
    expect(pageRegionTextV1({ text: "Plants", rows: [], cut: 0 })).toBe("Plants");
    expect(pageRegionRowsV1("Plants")).toEqual({ text: "Plants", rows: [], cut: 0 });
  });

  it("cuts a region's own text to the row bound and keeps its rows whole", () => {
    const rows = ["Name\tStock", "Fern\t8"];
    const long = "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 10);
    const { snapshot } = encodePageContextV1(
      tabled(pageRegionTextV1({ text: long, rows, cut: 0 })),
    );
    expect(snapshot.revision).toBe(6);
    expect(pageRegionRowsV1(snapshot.elements[0]!.text)).toEqual({
      text: "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS),
      rows: [
        ["Name", "Stock"],
        ["Fern", "8"],
      ],
      cut: 0,
    });
    expect(snapshot.incomplete).toEqual([{ reason: "text-bound", count: 1 }]);
    // The walk's counts of cut rows arrive with the capture.
    const counted = encodePageContextV1({
      ...tabled(pageRegionTextV1({ text: "", rows, cut: 0 })),
      incomplete: [{ reason: "rows-bound", count: 12 }],
    }).snapshot;
    expect(counted.incomplete).toEqual([{ reason: "rows-bound", count: 12 }]);
    expect(decodePageContextV1(received(counted)).incomplete).toEqual(counted.incomplete);
  });

  it("carries no source rows when tracking is off", () => {
    const { snapshot } = encodePageContextV1({
      route: "/",
      title: "Home",
      tracking: false,
      bases: [PROJECT],
      instances: [],
      elements: [],
      selections: [
        { resolution: { kind: "unavailable", reason: "tracking-off" }, text: "Save", part: null },
      ],
      incomplete: [],
    });
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
    expect(() => encodePageContextV1({ ...small(), tracking: false })).toThrow(TypeError);
  });

  it("marks a capture with automatic context off, which carries picks but no instance or element rows", () => {
    expect(encodePageContextV1(small()).snapshot.automatic).toBe(true);
    const { snapshot } = encodePageContextV1({
      ...small(),
      automatic: false,
      instances: [],
      elements: [],
    });
    expect(snapshot).toMatchObject({ automatic: false, instances: [], elements: [] });
    expect(snapshot.selections.length).toBeGreaterThan(0);
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
    expect(() => encodePageContextV1({ ...small(), automatic: false })).toThrow(TypeError);
  });
});

describe("page-context strict decoding", () => {
  const refused = (value: unknown, field: string) => {
    let error: unknown;
    try {
      decodePageContextV1(value);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PageContextErrorV1);
    expect(error).toMatchObject({
      code: "KST_PAGE_CONTEXT_MALFORMED",
      fault: "system",
      diagnostic: { repair: { id: "report-system-fault" } },
    });
    expect((error as PageContextErrorV1).field).toContain(field);
  };

  it("refuses a non-JSON, open-keyed, unknown-revision or over-bound value", () => {
    const value = received(encodePageContextV1(small()).snapshot);
    refused({ ...value, revision: 1n }, "JSON");
    refused(undefined, "page context");
    refused({ ...value, extra: 1 }, "extra");
    refused({ ...value, revision: 1 }, "revision");
    // The bound is measured on the value's JSON encoding, before any field is read.
    refused({ ...value, route: "\u00e9".repeat(PAGE_CONTEXT_MAX_BYTES / 2) }, "size");
  });

  it("admits revision 6 only: a revision 4 record, which has no caught errors, is refused", () => {
    const value = received(encodePageContextV1(small()).snapshot);
    expect(value.revision).toBe(6);
    refused({ ...value, revision: 5 }, "revision");
    const { caught: _, ...four } = value;
    refused({ ...four, revision: 4 }, "caught");
    refused({ ...value, revision: 4 }, "revision");
    refused({ ...value, revision: 3 }, "revision");
    // The record as revision 3 wrote it: instance rows without a mount kind.
    const older = snapshotWith((s) => {
      for (const row of s.instances as Record<string, unknown>[]) delete row.mount;
    });
    refused({ ...older, revision: 3 }, "revision");
    refused(older, "instances[0]");
  });

  it("carries caught errors as declaration containers and a bounded message, and refuses any other", () => {
    const board = {
      scope: "module",
      modulePath: "src/routes/index.tsx",
      localName: "Home",
    } as const;
    const row = { scope: "module", modulePath: "src/Row.tsx", localName: "Row" } as const;
    const long = "m".repeat(CAUGHT_ERROR_MESSAGE_MAX_CHARS + 10);
    const { snapshot } = encodePageContextV1({
      ...small(),
      caught: [
        { component: row, boundary: board, message: long },
        { component: board, boundary: board, message: "The board data is missing" },
      ],
    });
    expect(snapshot.caught.map((caught) => snapshot.containers[caught.component])).toEqual([
      { kind: "declaration", declaration: row },
      { kind: "declaration", declaration: board },
    ]);
    expect(snapshot.caught[0]!.boundary).toBe(snapshot.caught[1]!.component);
    expect(snapshot.caught[0]!.message).toBe("m".repeat(CAUGHT_ERROR_MESSAGE_MAX_CHARS));
    expect(decodePageContextV1(received(snapshot))).toEqual(snapshot);
    const value = received(snapshot);
    const moduleContainer = (value.containers as { kind: string }[]).length;
    refused(
      {
        ...value,
        containers: [
          ...(value.containers as unknown[]),
          { kind: "module", modulePath: "src/x.ts" },
        ],
        caught: [{ component: moduleContainer, boundary: 0, message: "x" }],
      },
      "caught[0].component",
    );
    refused(
      { ...value, caught: [{ component: 0, boundary: 0, message: long }] },
      "caught[0].message",
    );
    refused({ ...value, caught: [{ component: 0, boundary: 0 }] }, "caught[0]");
    refused(
      {
        ...value,
        caught: Array.from({ length: PAGE_CONTEXT_MAX_CAUGHT + 1 }, () => snapshot.caught[0]),
      },
      "caught",
    );
    refused({ ...value, automatic: false, instances: [], elements: [] }, "caught");
    // Only an automatic capture of a tracked page lists them.
    expect(() =>
      encodePageContextV1({
        ...small(),
        automatic: false,
        instances: [],
        elements: [],
        caught: [{ component: board, boundary: board, message: "x" }],
      }),
    ).toThrow(TypeError);
  });

  it("carries each instance's mount kind and refuses one outside the set", () => {
    const { snapshot } = encodePageContextV1(small());
    expect(snapshot.instances.map((row) => row.mount)).toEqual(["entry", "use"]);
    expect(decodePageContextV1(received(snapshot)).instances).toEqual(snapshot.instances);
    refused(
      snapshotWith((s) => {
        (s.instances as { mount: string }[])[1]!.mount = "dynamic";
      }),
      "instances[1].mount",
    );
  });

  it("validates each target row exactly", () => {
    const row = (
      at: number,
      patch: (target: Record<string, unknown>) => void,
    ): Record<string, unknown> => {
      const snapshot = received(encodePageContextV1(observed()).snapshot);
      patch((snapshot.targets as Record<string, unknown>[])[at]!);
      return snapshot;
    };
    const long = "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 1);
    // Closed keys and a closed role.
    refused(
      row(0, (t) => (t.extra = 1)),
      "targets[0].extra",
    );
    refused(
      row(0, (t) => delete t.role),
      "targets[0].role is required",
    );
    refused(
      row(0, (t) => (t.role = "dialog")),
      "targets[0].role",
    );
    // Handles are positive integers that ascend, so each is unique.
    for (const t of [0, 1.5, "1"])
      refused(
        row(0, (target) => (target.t = t)),
        "targets[0].t",
      );
    refused(
      row(1, (t) => (t.t = 1)),
      "targets[1].t",
    );
    refused(
      row(1, (t) => (t.t = 9)),
      "targets[2].t",
    );
    // Bounded text: a name and a value hold 1 to 200 characters, an href up to 200.
    for (const [at, key, value] of [
      [0, "name", long],
      [0, "name", ""],
      [1, "value", long],
      [1, "value", ""],
      [3, "href", long],
      [3, "href", 7],
      [2, "type", "Password"],
      [2, "type", ""],
    ] as const)
      refused(
        row(at, (t) => (t[key] = value)),
        `targets[${at}].${key}`,
      );
    expect(decodePageContextV1(row(3, (t) => (t.href = "/docs"))).targets[3]!.href).toBe("/docs");
    // A secret-like field reports only that it is filled: never a value beside it.
    refused(
      row(2, (t) => (t.value = "hunter2")),
      "targets[2].filled",
    );
    // A member is written only when it holds.
    for (const [at, key, value] of [
      [2, "filled", false],
      [4, "disabled", false],
      [6, "selected", 1],
      [0, "inViewport", false],
      [6, "top", "yes"],
      [4, "checked", false],
      [4, "checked", "yes"],
      [5, "expanded", "true"],
      [0, "name", undefined],
    ] as const)
      refused(
        row(at, (t) => (t[key] = value)),
        `targets[${at}].${key}`,
      );
    expect(decodePageContextV1(row(5, (t) => (t.expanded = false))).targets[5]!.expanded).toBe(
      false,
    );
    // `source` is one occurrence and one path of the snapshot.
    for (const source of [[0], [0, 0, 0], "0,0", [99, 0], [0, 99], [-1, 0]])
      refused(
        row(0, (t) => (t.source = source)),
        "targets[0].source",
      );
  });

  it("refuses targets from a page with tracking off or a capture with automatic context off", () => {
    const off = received(
      encodePageContextV1({
        route: "/",
        title: "Home",
        tracking: false,
        bases: [PROJECT],
        instances: [],
        elements: [],
        selections: [],
        incomplete: [],
      }).snapshot,
    );
    refused({ ...off, targets: [{ t: 1, role: "button" }] }, "tracking");
    const picks = received(
      encodePageContextV1({ ...small(), automatic: false, instances: [], elements: [] }).snapshot,
    );
    refused({ ...picks, targets: [{ t: 1, role: "button" }] }, "automatic");
  });

  it("refuses rows naming a basis, occurrence or path the snapshot does not hold", () => {
    refused(
      snapshotWith((s) => {
        (s.occurrences as { basis: number }[])[0]!.basis = 3;
      }),
      "occurrences[0].basis",
    );
    refused(
      snapshotWith((s) => {
        (s.elements as { resolution: { occurrence: number } }[])[0]!.resolution.occurrence = 99;
      }),
      "elements[0].resolution.occurrence",
    );
    refused(
      snapshotWith((s) => {
        (s.instances as { path: number }[])[0]!.path = -1;
      }),
      "instances[0].path",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[])[1] = {
          kind: "program-mount",
          activationId: "x",
          programRevisionId: `mpr1_b3:${hex("a")}`,
          siteRosterId: "b3:short",
        };
      }),
      "siteRosterId",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[])[0] = { kind: "program", versionId: `b3:${hex("1")}` };
      }),
      "bases[0].kind",
    );
  });

  it("carries a selection's part only on package output inside its use", () => {
    const capture = small();
    const cardUse = occurrence(
      "component-use",
      PROGRAM_A,
      "karst-programs/a/Main.tsx",
      "Main",
      "s4",
    );
    const part = { resolution: exact(cardUse, root), text: "Create", part: "button" };
    const { snapshot } = encodePageContextV1({ ...capture, selections: [part] });
    expect(snapshot.selections[0]).toMatchObject({ text: "Create", part: "button" });
    expect(decodePageContextV1(received(snapshot)).selections[0]!.part).toBe("button");
    // An intrinsic resolution is the element itself: it has no part.
    expect(() =>
      encodePageContextV1({
        ...capture,
        selections: [{ ...capture.selections[0]!, part: "button" }],
      }),
    ).toThrow(TypeError);
    refused(
      snapshotWith((s) => {
        (s.selections as { part: unknown }[])[0]!.part = "button";
      }),
      "selections[0].part",
    );
    refused(
      snapshotWith((s) => {
        delete (s.selections as { part?: unknown }[])[0]!.part;
      }),
      "selections[0]",
    );
  });

  it("carries a server row's promotion cursor as part of its project basis, distinct from the release alone", () => {
    const value = snapshotWith((s) => {
      (s.bases as unknown[]).push({
        kind: "project",
        versionId: `b3:${hex("1")}`,
        serverCursor: { epoch: "e1", seq: 4 },
      });
    });
    const decoded = decodePageContextV1(value);
    expect(decoded.bases.at(-1)).toEqual({
      kind: "project",
      versionId: `b3:${hex("1")}`,
      serverCursor: { epoch: "e1", seq: 4 },
    });
    expect(observationBasisKeyV1(decoded.bases.at(-1)!)).not.toBe(observationBasisKeyV1(PROJECT));
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push({
          kind: "project",
          versionId: `b3:${hex("1")}`,
          serverCursor: { epoch: "e1", seq: -1 },
        });
      }),
      "serverCursor.seq",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push({
          kind: "project",
          versionId: `b3:${hex("1")}`,
          serverCursor: { epoch: "e1" },
        });
      }),
      "serverCursor",
    );
  });

  it("carries a client registration's client image as part of its project basis, distinct per image", () => {
    const other = snapshotWith((s) => {
      (s.bases as unknown[]).push({
        kind: "project",
        versionId: `b3:${hex("1")}`,
        clientImageId: `b3:${hex("8")}`,
      });
    });
    expect(observationBasisKeyV1(decodePageContextV1(other).bases.at(-1)!)).not.toBe(
      observationBasisKeyV1(PROJECT),
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push({ kind: "project", versionId: `b3:${hex("1")}` });
      }),
      "clientImageId",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push({
          kind: "project",
          versionId: `b3:${hex("1")}`,
          clientImageId: "b3:short",
        });
      }),
      "clientImageId",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push({
          kind: "project",
          versionId: `b3:${hex("1")}`,
          clientImageId: `b3:${hex("8")}`,
          serverCursor: { epoch: "e1", seq: 4 },
        });
      }),
      "clientImageId",
    );
  });

  it("refuses duplicated shared rows, non-use path links and one-candidate ambiguity", () => {
    refused(
      snapshotWith((s) => {
        (s.occurrences as unknown[]).push((s.occurrences as unknown[])[0]);
      }),
      "occurrences[",
    );
    refused(
      snapshotWith((s) => {
        (s.bases as unknown[]).push((s.bases as unknown[])[0]);
      }),
      "bases[3]",
    );
    refused(
      snapshotWith((s) => {
        const intrinsic = (s.occurrences as { kind: string }[]).findIndex(
          (row) => row.kind === "intrinsic",
        );
        (s.paths as { links: number[] }[])[0]!.links = [intrinsic];
      }),
      "paths[0].links[0]",
    );
    refused(
      snapshotWith((s) => {
        (s.elements as unknown[])[0] = {
          resolution: {
            kind: "ambiguous",
            reason: "equal-occurrences",
            candidates: [0, 1],
            path: 0,
          },
          text: "",
          inViewport: true,
        };
      }),
      "kind",
    );
    refused(
      snapshotWith((s) => {
        (s.containers as unknown[])[0] = { kind: "module", modulePath: "/abs.tsx" };
      }),
      "containers[0]",
    );
    refused(
      snapshotWith((s) => {
        (s.containers as unknown[]).push((s.containers as unknown[])[0]);
      }),
      "containers[",
    );
    refused(
      snapshotWith((s) => {
        (s.occurrences as { siteId: string }[])[0]!.siteId = "s01";
      }),
      "occurrences[0].siteId",
    );
  });

  it("refuses source rows from a page with tracking off, and over-long text", () => {
    refused(
      snapshotWith((s) => {
        s.tracking = false;
      }),
      "tracking",
    );
    // Automatic context off: rows would read as a captured page.
    refused(
      snapshotWith((s) => {
        s.automatic = false;
      }),
      "automatic",
    );
    refused(
      snapshotWith((s) => {
        s.automatic = "no";
      }),
      "automatic",
    );
    refused(
      snapshotWith((s) => {
        delete s.automatic;
      }),
      "automatic",
    );
    refused(
      snapshotWith((s) => {
        (s.elements as { text: string }[])[0]!.text = "x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 1);
      }),
      "elements[0].text",
    );
  });

  it("admits a tab and a line feed only as the rows of package output, each within its bound", () => {
    const row = (at: number) => `Plant ${String(at)}\t${String(at)}\t`;
    const full = Array.from({ length: PAGE_CONTEXT_REGION_MAX_ROWS }, (_, at) => row(at));
    const cell = "c".repeat(PAGE_CONTEXT_CELL_MAX_CHARS);
    const region = (text: string) => {
      const snapshot = received(encodePageContextV1(tabled("Plants")).snapshot);
      (snapshot.elements as { text: string }[])[0]!.text = text;
      return snapshot;
    };
    const admitted = [
      pageRegionTextV1({ text: "2 plants", rows: ["Name\tStock\t", row(1)], cut: 0 }),
      pageRegionTextV1({ text: "", rows: full, cut: 12 }),
      // A line of 200 characters whose cells are each at their bound.
      pageRegionTextV1({
        text: "",
        rows: [`${cell}\t${cell}\t${cell}\t${"c".repeat(17)}`],
        cut: 0,
      }),
      // A row of one empty cell and one cell with text.
      "\n\tFern",
      // A row of one cell (a list item's text) keeps the line bound.
      `\n${"c".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS)}`,
    ];
    for (const text of admitted) {
      const decoded = decodePageContextV1(region(text));
      expect(decoded.elements[0]!.text).toBe(text);
    }
    const refusedText = (text: string) => refused(region(text), "elements[0].text");
    // A row holds text, and an empty line only precedes the count of rows past a full region.
    refusedText("Plants\n");
    refusedText("Plants\n\t\t");
    refusedText("Plants\n\nFern");
    refusedText(pageRegionTextV1({ text: "", rows: full.slice(1), cut: 12 }));
    for (const count of ["0", "-1", "1.5", "012", "1e3", "12 ", "9".repeat(17)])
      refusedText(`${pageRegionTextV1({ text: "", rows: full, cut: 0 })}\n\n${count}`);
    refusedText(`${pageRegionTextV1({ text: "", rows: full, cut: 12 })}\nFern`);
    // The bounds: rows a region, characters a cell, a line and the region's own text.
    refusedText(pageRegionTextV1({ text: "", rows: [...full, row(31)], cut: 0 }));
    refusedText(`\n${cell}c\tFern`);
    refusedText(`\n${cell}c\t`);
    refusedText(`\n${"c".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 1)}`);
    refusedText(`\n${[cell, cell, cell, "c".repeat(18)].join("\t")}`);
    refusedText(`${"x".repeat(PAGE_CONTEXT_TEXT_MAX_CHARS + 1)}\nFern`);
    // A tab is a cell boundary inside a row only.
    refusedText("Name\tStock");
    refusedText("Name\tStock\nFern");
    // Rows are package output's: an authored element, an unresolved one and a pick hold none.
    const elsewhere = (at: number, text: string) =>
      refused(
        snapshotWith((s) => {
          (s.elements as { text: string }[])[at]!.text = text;
        }),
        `elements[${String(at)}].text`,
      );
    elsewhere(1, "Save\nNow");
    elsewhere(1, "Save\tNow");
    elsewhere(4, "Footer\nLinks");
    for (const text of ["Customers\nAda", "Customers\tAda"])
      refused(
        snapshotWith((s) => {
          (s.selections as { text: string }[])[0]!.text = text;
        }),
        "selections[0].text",
      );
  });

  it("decodes one occurrence received on its own exactly", () => {
    const heading = occurrence("intrinsic", PROGRAM_A, "src/info-card.tsx", "InfoCard", "s3");
    expect(decodeSourceOccurrenceV1(JSON.parse(JSON.stringify(heading)))).toEqual(heading);
    const field = (value: unknown): string | undefined => {
      try {
        decodeSourceOccurrenceV1(value, "target");
        return undefined;
      } catch (error) {
        return (error as PageContextErrorV1).field;
      }
    };
    expect(field({ ...heading, extra: 1 })).toBe("target.extra is an extra key");
    expect(field({ ...heading, kind: "region" })).toBe("target.kind");
    expect(
      field({
        ...heading,
        basis: { kind: "project", versionId: "b3:x", clientImageId: `b3:${hex("9")}` },
      }),
    ).toBe("target.basis.versionId");
    expect(field({ ...heading, site: { container: heading.site.container, siteId: "" } })).toBe(
      "target.site",
    );
  });
});

describe("page-context host validation", () => {
  const SOURCES = new Map<string, ObservationSourceBasisV1>([
    [observationBasisKeyV1(PROJECT), PROJECT],
    [
      observationBasisKeyV1(PROGRAM_A),
      {
        kind: "program",
        programId: "a",
        revisionId: `mpr1_b3:${hex("a")}`,
        sourceId: `b3:${hex("e")}`,
      },
    ],
    [
      observationBasisKeyV1(PROGRAM_B),
      {
        kind: "program",
        programId: "b",
        revisionId: `mpr1_b3:${hex("c")}`,
        sourceId: `b3:${hex("f")}`,
      },
    ],
  ]);
  function host(
    changed: readonly string[] = [],
    tracking = true,
    unknown: readonly ObservationBasisV1[] = [],
  ): PageContextHostV1 {
    return {
      tracking,
      resolve: (basis) =>
        unknown.some((known) => observationBasisKeyV1(known) === observationBasisKeyV1(basis))
          ? undefined
          : SOURCES.get(observationBasisKeyV1(basis)),
      current: (basis) => !changed.includes(basis.kind === "project" ? "project" : basis.programId),
    };
  }
  const decoded = (capture: PageContextCaptureV1): PageContextSnapshotV1 =>
    decodePageContextV1(received(encodePageContextV1(capture).snapshot));
  const snapshot = (): PageContextSnapshotV1 => decoded(small());
  const page = (result: PageContextValidationV1): PageContextJudgedV1 => {
    if (result.kind !== "page") throw new Error("expected page");
    return result;
  };

  it("raises one KST_ERROR_BOUNDARY_CAUGHT notice per caught error on receipt, whatever basis changed, and none on a later check", () => {
    const board = {
      scope: "module",
      modulePath: "src/routes/index.tsx",
      localName: "Home",
    } as const;
    const row = { scope: "module", modulePath: "src/Row.tsx", localName: "Row" } as const;
    const caught = decoded({
      ...small(),
      caught: [
        { component: board, boundary: board, message: "The board data is missing" },
        { component: row, boundary: board, message: "row.title is undefined" },
      ],
    });
    const received = page(validatePageContextV1(caught, host(["project"])));
    const notices = received.notices.filter(
      (notice) => notice.code === "KST_ERROR_BOUNDARY_CAUGHT",
    );
    expect(notices).toMatchObject([
      {
        fault: "user",
        params: {
          route: "/orders",
          component: "src/routes/index.tsx#Home",
          boundary: "src/routes/index.tsx#Home",
          message: "The board data is missing",
        },
        repair: { id: "fix-caught-error" },
      },
      { params: { component: "src/Row.tsx#Row", boundary: "src/routes/index.tsx#Home" } },
    ]);
    expect(notices[0]!.message).toBe(
      'KST_ERROR_BOUNDARY_CAUGHT: On /orders, Home (src/routes/index.tsx) threw "The board data is missing", and its own error boundary shows its fallback instead of its content. That part of the page is broken although no save or tool call failed. Read Home (src/routes/index.tsx), fix the code that throws, save, and call app_observe on /orders again: this notice is gone when the content renders. If the fallback is intended (empty, not found), render that state without throwing.',
    );
    expect(notices[1]!.message).toContain(
      'On /orders, Row (src/Row.tsx) threw "row.title is undefined", and the error boundary in Home (src/routes/index.tsx) shows its fallback instead of its content.',
    );
    expect(revalidatePageContextV1(received, () => true).notices).toEqual([]);
    // A page with tracking off has none to judge.
    expect(page(validatePageContextV1(caught, host([], false))).notices).toMatchObject([
      { code: "KST_RUNTIME_TRACKING_MISMATCH" },
    ]);
  });

  it("distinguishes absent, tracking off and a tracking value the page does not run", () => {
    expect(validatePageContextV1(null, host())).toEqual({ kind: "absent" });
    const off = decoded({
      route: "/",
      title: "Home",
      tracking: false,
      bases: [PROJECT],
      instances: [],
      elements: [],
      selections: [
        { resolution: { kind: "unavailable", reason: "tracking-off" }, text: "Save", part: null },
      ],
      incomplete: [],
    });
    expect(validatePageContextV1(off, host([], false))).toMatchObject({
      kind: "page",
      status: "tracking-off",
      evidence: false,
      reselect: [],
      notices: [
        {
          code: "KST_RUNTIME_TRACKING_OFF",
          fault: "user",
          repair: { id: "enable-runtime-tracking" },
        },
      ],
      context: { snapshot: { route: "/" } },
    });
  });

  it("asks to pick again every pick that carried source when the page runs another tracking value", () => {
    const mismatch = page(validatePageContextV1(snapshot(), host([], false)));
    expect(mismatch).toMatchObject({
      status: "reload",
      evidence: false,
      reselect: [0],
      notices: [
        {
          code: "KST_RUNTIME_TRACKING_MISMATCH",
          params: { page: true, running: false },
          repair: { id: "reload-current-release" },
        },
      ],
      context: { snapshot: { elements: [], instances: [], selections: [] } },
    });
    // Nothing on a reload result is checked again.
    expect(revalidatePageContextV1(mismatch, () => false)).toBe(mismatch);
  });

  it("keeps every row while each basis is current, and reports incompleteness", () => {
    const valid = validatePageContextV1(snapshot(), host());
    expect(valid).toMatchObject({
      kind: "page",
      status: "valid",
      evidence: true,
      notices: [],
      reselect: [],
    });
    if (valid.kind !== "page") throw new Error("expected page");
    expect(valid.context.snapshot).toEqual(snapshot());
    expect(valid.context.sources).toEqual([...SOURCES.values()]);
    const cut = decoded({ ...small(), incomplete: [{ reason: "unregistered-node", count: 1 }] });
    expect(validatePageContextV1(cut, host())).toMatchObject({
      status: "incomplete",
      notices: [{ code: "KST_PAGE_CONTEXT_TRUNCATED", params: { reasons: ["unregistered-node"] } }],
    });
    // A cut text keeps every row: the context is valid and its marker stays for read_page_context.
    const long = { ...small(), elements: [{ ...small().elements[0]!, text: "x".repeat(450) }] };
    const textCut = validatePageContextV1(decoded(long), host());
    expect(textCut).toMatchObject({ status: "valid", notices: [] });
    if (textCut.kind !== "page") throw new Error("expected page");
    expect(textCut.context.snapshot.incomplete).toEqual([{ reason: "text-bound", count: 1 }]);
    // With a row cut as well, KST_PAGE_CONTEXT_TRUNCATED names only the row cut.
    const both = decoded({ ...long, incomplete: [{ reason: "unregistered-node", count: 1 }] });
    expect(validatePageContextV1(both, host())).toMatchObject({
      status: "incomplete",
      notices: [{ code: "KST_PAGE_CONTEXT_TRUNCATED", params: { reasons: ["unregistered-node"] } }],
    });
  });

  it("drops rows referencing any changed basis, keeps rows of unchanged bases, and asks to reselect a stale pick", () => {
    // The project changed: both project component instances, the project <h3> under the program use,
    // the project heading and the pick naming that <h3> are stale; the program-only button, program
    // b's row and the untracked row stay.
    const result = validatePageContextV1(snapshot(), host(["project"]));
    if (result.kind !== "page") throw new Error("expected page");
    expect(result.status).toBe("stale");
    expect(result.context.snapshot.elements.map((row) => row.text)).toEqual(
      ["Customers", "Save", "Other", "Orders", "Footer"].filter(
        (text) => text !== "Customers" && text !== "Orders",
      ),
    );
    expect(result.context.snapshot.instances).toEqual([]);
    expect(result.context.snapshot.selections).toEqual([]);
    expect(result.notices).toMatchObject([
      { code: "KST_PAGE_CONTEXT_ROWS_STALE", params: { bases: 1, instances: 2, elements: 2 } },
      {
        code: "KST_PAGE_SELECTION_STALE",
        fault: "user",
        params: { selections: [0] },
        repair: { id: "reselect-page-element" },
      },
    ]);
    expect(result.context.sources[0]).toBeNull();
    expect(result.reselect).toEqual([0]);
    expect(result.evidence).toBe(true);

    // Program a changed: its use is a link of the <h3> row's chain and of the InfoCard instance.
    const program = validatePageContextV1(snapshot(), host(["a"]));
    if (program.kind !== "page") throw new Error("expected page");
    expect(program.context.snapshot.elements.map((row) => row.text)).toEqual([
      "Other",
      "Orders",
      "Footer",
    ]);
    expect(program.context.snapshot.instances).toHaveLength(1);
  });

  it("drops a target whose source basis changed with its element row, and keeps one that names no source", () => {
    const current = page(validatePageContextV1(decoded(observed()), host()));
    expect(current.status).toBe("valid");
    expect(current.context.snapshot.targets).toHaveLength(7);
    // Program a changed: the Save button's site is stale; the project field and the unresolved
    // controls stay.
    const stale = page(validatePageContextV1(decoded(observed()), host(["a"])));
    expect(stale.status).toBe("stale");
    expect(stale.context.snapshot.targets.map((row) => row.t)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(stale.notices).toMatchObject([{ code: "KST_PAGE_CONTEXT_ROWS_STALE" }]);
    // Nothing else of the snapshot changed, and the targets alone make it stale.
    const only = page(
      validatePageContextV1(decoded({ ...observed(), instances: [], elements: [] }), host(["a"])),
    );
    expect(only).toMatchObject({
      status: "stale",
      notices: [{ code: "KST_PAGE_CONTEXT_ROWS_STALE" }],
    });
    expect(only.context.snapshot.targets.map((row) => row.t)).toEqual([2, 3, 4, 5, 6, 7]);
    // A page that runs another tracking value keeps route and title: no row, no target.
    const reload = page(validatePageContextV1(decoded(observed()), host([], false)));
    expect(reload).toMatchObject({ status: "reload", context: { snapshot: { targets: [] } } });
  });

  it("treats a basis the host cannot resolve as changed, and continues without evidence when nothing is left", () => {
    const unknown = validatePageContextV1(snapshot(), host([], true, [PROGRAM_B]));
    if (unknown.kind !== "page") throw new Error("expected page");
    expect(unknown.context.snapshot.elements.map((row) => row.text)).not.toContain("Other");
    expect(unknown.context.sources[2]).toBeNull();
    const none = validatePageContextV1(snapshot(), host(["project", "a", "b"]));
    expect(none).toMatchObject({ status: "stale", evidence: false, reselect: [0] });
  });

  it("blocks on a stale pick even when no automatic row is affected", () => {
    const capture = small();
    const pickOnly = decoded({
      ...capture,
      instances: [],
      elements: [capture.elements[1]!],
      selections: [
        { resolution: capture.elements[1]!.resolution, text: "Save", part: null },
        capture.selections[0]!,
      ],
    });
    const result = page(validatePageContextV1(pickOnly, host(["project"])));
    // The program button pick stays; the project <h3> pick must be picked again, not replaced.
    expect(result).toMatchObject({
      status: "stale",
      reselect: [1],
      evidence: true,
      notices: [{ code: "KST_PAGE_SELECTION_STALE", params: { selections: [1] } }],
    });
    expect(result.context.snapshot.selections.map((row) => row.text)).toEqual(["Save"]);
    expect(result.context.selections).toEqual([0]);
    const alone = page(
      validatePageContextV1(
        decoded({ ...capture, instances: [], elements: [] }),
        host(["project"]),
      ),
    );
    expect(alone).toMatchObject({ status: "stale", reselect: [0], evidence: false });
  });

  it("keeps a chosen link sent alone as the selection's root, and offers exactly that link", () => {
    // The host path (classifier page-context-host.ts): validate, convert each kept selection's
    // occurrences to source bases (`sourcePick`), then `writeBasisLinksV1`; the join maps each link to one key.
    const capture = small();
    const h3 = (
      capture.selections[0]!.resolution as Extract<ObservationResolutionV1, { kind: "exact" }>
    ).occurrence;
    const cardUse = (
      capture.selections[0]!.resolution as Extract<ObservationResolutionV1, { kind: "exact" }>
    ).uses.links[0]!;
    const chosen = decoded({
      ...capture,
      selections: [
        { resolution: exact(h3, root), text: "Customers", part: null },
        { resolution: exact(cardUse, root), text: "Customers", part: null },
      ],
    });
    const result = page(validatePageContextV1(chosen, host()));
    expect(result).toMatchObject({ status: "valid", reselect: [], notices: [] });
    const links = result.context.snapshot.selections.map((row) => {
      if (row.resolution.kind !== "exact") throw new Error("expected exact");
      const source = (index: number) => ({
        ...pageContextOccurrenceV1(result.context.snapshot, index),
        basis: result.context.sources[result.context.snapshot.occurrences[index]!.basis]!,
      });
      const path = result.context.snapshot.paths[row.resolution.path]!;
      return {
        pick: {
          kind: "exact" as const,
          occurrence: source(row.resolution.occurrence),
          uses: { links: path.links.map(source), end: path.end },
        },
      };
    });
    expect(links.map(({ pick }) => pick.uses.links)).toEqual([[], []]);
    // The project chat is offered the <h3> alone; the program chat the <InfoCard> use alone.
    const project = writeBasisLinksV1({ kind: "project" }, links[0]!.pick);
    expect(
      project.kind === "candidates" &&
        project.links.map((link) => [link.role, link.occurrence.site.siteId]),
    ).toEqual([["element", "s3"]]);
    const program = writeBasisLinksV1({ kind: "program", programId: "a" }, links[1]!.pick);
    expect(
      program.kind === "candidates" &&
        program.links.map((link) => [link.role, link.occurrence.kind, link.occurrence.site.siteId]),
    ).toEqual([["element", "component-use", "s4"]]);
    // Without the choice, the whole chain is offered link by link.
    const whole = writeBasisLinksV1(
      { kind: "program", programId: "a" },
      { ...links[0]!.pick, uses: { links: [links[1]!.pick.occurrence], end: null } },
    );
    expect(whole.kind === "candidates" && whole.links.map((link) => link.role)).toEqual(["use"]);
  });

  it("revalidates a held result against bases that changed after receipt, carrying its status forward", () => {
    const first = page(validatePageContextV1(snapshot(), host()));
    expect(revalidatePageContextV1(first, () => true)).toMatchObject({
      status: "valid",
      notices: [],
      reselect: [],
    });
    const later = revalidatePageContextV1(
      first,
      (basis) => !(basis.kind === "program" && basis.programId === "b"),
    );
    expect(later.context.snapshot.elements.map((row) => row.text)).toEqual([
      "Customers",
      "Save",
      "Orders",
      "Footer",
    ]);
    expect(later.notices).toMatchObject([
      { code: "KST_PAGE_CONTEXT_ROWS_STALE", params: { bases: 1, elements: 1 } },
    ]);

    // An incomplete receipt stays incomplete without repeating its KST_PAGE_CONTEXT_TRUNCATED notice.
    const cut = page(
      validatePageContextV1(
        decoded({ ...small(), incomplete: [{ reason: "unregistered-node", count: 1 }] }),
        host(),
      ),
    );
    expect(revalidatePageContextV1(cut, () => true)).toMatchObject({
      status: "incomplete",
      notices: [],
    });
    // The project changes after receipt: the pick at its received position must be picked again,
    // and a later check keeps that and the stale status without new notices.
    const moved = revalidatePageContextV1(cut, (basis) => basis.kind !== "project");
    expect(moved).toMatchObject({
      status: "stale",
      reselect: [0],
      notices: [
        { code: "KST_PAGE_CONTEXT_ROWS_STALE" },
        { code: "KST_PAGE_SELECTION_STALE", params: { selections: [0] } },
      ],
    });
    expect(revalidatePageContextV1(moved, (basis) => basis.kind !== "project")).toMatchObject({
      status: "stale",
      reselect: [0],
      notices: [],
    });
  });

  it("judges a use path once, however many rows share it (HRD-446)", () => {
    // A forged snapshot inside the 256 KiB bound: 3,000 targets, 300 element rows and 500
    // instances on one path of 20,000 links. Judging each row's path again reads 76 million
    // links; the path's links are counted here and may be read twice over.
    const links = 20_000;
    const rows = { targets: 3_000, elements: 300, instances: 500 };
    const container = (name: string) => ({
      kind: "declaration",
      declaration: { scope: "module", modulePath: `src/${name}.tsx`, localName: name },
    });
    const forged = decodePageContextV1({
      revision: 6,
      route: "/",
      title: "",
      tracking: true,
      automatic: true,
      bases: [PROJECT],
      containers: [container("App"), container("Card")],
      occurrences: [
        { kind: "intrinsic", basis: 0, container: 1, siteId: "s1" },
        { kind: "component-use", basis: 0, container: 0, siteId: "s2" },
        { kind: "component-use", basis: 0, container: 1, siteId: "s3" },
      ],
      paths: [{ links: Array.from({ length: links }, (_, at) => 1 + (at % 2)), end: null }],
      instances: Array.from({ length: rows.instances }, () => ({
        basis: 0,
        component: 1,
        path: 0,
        mount: "use",
      })),
      elements: Array.from({ length: rows.elements }, () => ({
        resolution: { kind: "exact", occurrence: 0, path: 0 },
        text: "",
        inViewport: true,
      })),
      selections: [],
      targets: Array.from({ length: rows.targets }, (_, at) => ({
        t: at + 1,
        role: "button",
        source: [0, 0],
      })),
      caught: [],
      incomplete: [],
    });
    let reads = 0;
    const counted = <T extends object>(list: T): T =>
      new Proxy(list, {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/u.test(key) && (reads += 1) > 2 * links)
            throw new Error(`a path's links were read more than ${String(2 * links)} times`);
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
    const shared: PageContextSnapshotV1 = {
      ...forged,
      paths: forged.paths.map((row) => ({ ...row, links: counted(row.links) })),
    };
    const current = page(validatePageContextV1(shared, host()));
    expect(current.status).toBe("valid");
    expect(current.context.snapshot.targets).toHaveLength(rows.targets);
    expect(current.context.snapshot.elements).toHaveLength(rows.elements);
    expect(current.context.snapshot.instances).toHaveLength(rows.instances);
    expect(reads).toBeLessThanOrEqual(links);
    // The same holds for a later check, and a changed basis still drops every row on the path.
    reads = 0;
    const stale = revalidatePageContextV1(current, () => false);
    expect(reads).toBeLessThanOrEqual(links);
    expect(stale.status).toBe("stale");
    expect(stale.context.snapshot).toMatchObject({ targets: [], elements: [], instances: [] });
  });
});
