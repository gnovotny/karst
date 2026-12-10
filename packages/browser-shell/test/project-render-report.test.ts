/**
 * The page's render report: its exact codec and bounds, and when a document sends it (only when its
 * last client-state answer said `report: true`, once per cursor, after its server calls answered or
 * at the wait bound), with the diagnostics it posted since the install began.
 */
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import type { ClientRevisionBootDiagnostic } from "@karst/atlas";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createProjectBrowserClient,
  PROJECT_RENDER_REPORT_WAIT_MS,
  type ProjectReleaseCommitResult,
  type TransactionalProjectReleaseInstaller,
} from "../src/project-browser-client";
import {
  encodeProjectRenderReportV1,
  ownProjectBrowserClientStateResponseV1,
  ownProjectBrowserSnapshotV1,
  ownProjectPageEventsV1,
  ownProjectRenderReportV1,
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PAGE_EVENTS_PATH,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_RENDER_REPORT_MAX_BYTES,
  PROJECT_RENDER_REPORT_MODULES_MAX,
  type ProjectBrowserClientStateRequestV1,
  type ProjectBrowserDiagnosticV1,
  type ProjectBrowserReleaseV1,
} from "../src/project-browser-protocol";
import type { ProjectPublicEnvironment } from "../src/project-bootstrap";
import {
  createProjectBrowserTransport,
  PROJECT_CODED_FAULT_MS,
  PROJECT_REFUSED_IMPORTS_MAX,
} from "../src/project-browser-transport";

const hex = (fill: string) => fill.repeat(CANONICAL_DIGEST_HEX_LENGTH);
const encoder = new TextEncoder();
const asset = (path: string, text: string, mediaType: "application/json" | "text/css") => {
  const bytes = encoder.encode(text);
  return Object.freeze({
    path,
    digest: hashCanonicalId("b3:", bytes) as `b3:${string}`,
    bytes: bytes.byteLength,
    mediaType,
  });
};
const stylesheet = asset(`/__karst/stylesheet/input/b3:${hex("0")}`, "body{}", "text/css");
const release = (n: string): ProjectBrowserReleaseV1 =>
  Object.freeze({
    projectId: `npr2_b3:${hex("1")}`,
    versionId: `b3:${hex(n)}`,
    publicationRef: `pp1_b3:${hex(n)}`,
    revision: asset("/assets/client-revision.json", '{"revision":1}', "application/json"),
    stylesheet,
  });
const CLIENT = `pbc1_${"a".repeat(32)}` as const;
const PREVIOUS = `pbc1_${"b".repeat(32)}` as const;
const diagnostic = (code: string, message: string): ProjectBrowserDiagnosticV1 => ({
  code,
  fault: "user",
  message,
  params: { slot: "src/board.tsx#Board" },
});
/** Two sets of eight distinct codes, for reports that keep or drop diagnostics in order. */
const DISTINCT_CODES = [
  "KST_FUEL_EXHAUSTED",
  "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
  "KST_STALE_SLOT_READ",
  "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
  "KST_INTERPRETED_FORM_UNSUPPORTED",
  "KST_SIGNAL_STATE_REINITIALIZED",
  "KST_SIGNAL_INSTALLATION_INCONSISTENT",
  "KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN",
];
const OTHER_DISTINCT_CODES = [
  "KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN",
  "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
  "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED",
  "KST_ACTION_ARGUMENTS_TOO_LARGE",
  "KST_ACTION_RESULT_TOO_LARGE",
  "KST_ACTION_OUTCOME_UNKNOWN",
  "KST_ACTION_OBSERVATION_ABORTED",
  "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
];

afterEach(() => {
  vi.useRealTimers();
});

describe("render report codec", () => {
  const report = {
    cursor: { epoch: "host1", seq: 3 },
    state: "installed" as const,
    reloadedFrom: PREVIOUS,
    page: "/tasks/all",
    modules: ["src/app.tsx", "src/board.tsx"],
    loading: 0,
    diagnostics: [diagnostic("KST_AUTHORED_CODE_FAILED", "Board threw")],
  };

  it("encodes a record its exact decoder admits unchanged", () => {
    expect(ownProjectRenderReportV1(JSON.parse(encodeProjectRenderReportV1(report)))).toEqual(
      report,
    );
    const { modules: _modules, ...untracked } = report;
    expect(JSON.parse(encodeProjectRenderReportV1(untracked))).not.toHaveProperty("modules");
  });

  it("refuses an unknown member, a wrong type and a list over its bound", () => {
    const refused = (value: unknown) => expect(() => ownProjectRenderReportV1(value)).toThrow();
    refused({ ...report, extra: 1 });
    refused({ ...report, loading: "0" });
    refused({ ...report, loading: -1 });
    refused({ ...report, state: "reloading" });
    refused({ ...report, state: "held" }); // `reloadedFrom` is an installed report's only
    refused({ ...report, cursor: { epoch: "host1", seq: 3, at: 0 } });
    refused({ ...report, page: "/".repeat(201) });
    refused({ ...report, modules: ["src/app.tsx", "src/app.tsx"] });
    refused({
      ...report,
      modules: Array.from({ length: PROJECT_RENDER_REPORT_MODULES_MAX + 1 }, (_, i) => `m${i}.ts`),
    });
    refused({ ...report, diagnostics: Array.from({ length: 9 }, () => report.diagnostics[0]) });
    refused({ ...report, diagnostics: [{ ...report.diagnostics[0], extra: true }] });
    expect(() =>
      ownProjectRenderReportV1({
        ...report,
        diagnostics: Array.from({ length: 8 }, () =>
          diagnostic("KST_AUTHORED_CODE_FAILED", "x".repeat(600)),
        ),
      }),
    ).toThrow(RangeError);
  });

  it("cuts modules to fit before it drops a diagnostic", () => {
    const long = DISTINCT_CODES.map((code, i) => diagnostic(code, `${"x".repeat(500)}${i}`));
    const body = encodeProjectRenderReportV1({
      ...report,
      modules: Array.from({ length: 100 }, (_, i) => `src/${"m".repeat(40)}${i}.tsx`),
      diagnostics: [diagnostic("KST_AUTHORED_CODE_FAILED", "older"), ...long],
    });
    expect(encoder.encode(body).byteLength).toBeLessThanOrEqual(PROJECT_RENDER_REPORT_MAX_BYTES);
    const owned = ownProjectRenderReportV1(JSON.parse(body));
    // The newest eight, their text cut; the modules that no longer fit are left out (not shown).
    expect(owned.diagnostics.map((row) => row.code)).toEqual(long.map((row) => row.code));
    expect(owned.diagnostics[0]!.message).toHaveLength(240);
    expect(owned.modules!.length).toBeLessThan(PROJECT_RENDER_REPORT_MODULES_MAX);
    expect(owned.modules![0]).toBe(`src/${"m".repeat(40)}0.tsx`);
    // Multi-byte text that does not fit whole: modules go first, then the oldest diagnostics.
    const wide = OTHER_DISTINCT_CODES.map((code, i) => diagnostic(code, `${"é".repeat(500)}${i}`));
    const widened = encodeProjectRenderReportV1({
      ...report,
      modules: Array.from({ length: 100 }, (_, i) => `src/${"m".repeat(40)}${i}.tsx`),
      diagnostics: wide,
    });
    expect(encoder.encode(widened).byteLength).toBeLessThanOrEqual(PROJECT_RENDER_REPORT_MAX_BYTES);
    const narrowed = ownProjectRenderReportV1(JSON.parse(widened));
    // Modules fill only the room the kept diagnostics leave.
    expect(narrowed.modules!.length).toBeLessThan(PROJECT_RENDER_REPORT_MODULES_MAX);
    expect(narrowed.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(narrowed.diagnostics.length).toBeLessThan(8);
    expect(narrowed.diagnostics.map((row) => row.code)).toEqual(
      wide.slice(-narrowed.diagnostics.length).map((row) => row.code),
    );
    expect(narrowed.diagnostics[0]!.message).toBe("é".repeat(240));
    // Few diagnostics: the module list stops at its count bound.
    const many = ownProjectRenderReportV1(
      JSON.parse(
        encodeProjectRenderReportV1({
          ...report,
          modules: Array.from({ length: 100 }, (_, i) => `m${i}.ts`),
        }),
      ),
    );
    expect(many.modules).toHaveLength(PROJECT_RENDER_REPORT_MODULES_MAX);
  });

  it("cuts only free text: identifiers, the repair id and other params stay whole", () => {
    const slot = `src/${"s".repeat(60)}.tsx#Board`;
    const declaration = `src/${"d".repeat(40)}.tsx#Board`;
    const long = DISTINCT_CODES.slice(0, 4).map((code) => ({
      code,
      fault: "user" as const,
      message: "m".repeat(600),
      params: {
        slot,
        declaration,
        causeCode: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
        causeMessage: "c".repeat(600),
      },
      repair: { id: "fix-node-body" },
      // Each diagnostic's own page is dropped: the report names one.
      page: `/${"p".repeat(199)}`,
    }));
    const owned = ownProjectRenderReportV1(
      JSON.parse(encodeProjectRenderReportV1({ ...report, diagnostics: long })),
    );
    expect(owned.diagnostics).toHaveLength(4);
    for (const row of owned.diagnostics) {
      expect(row.params).toEqual({
        slot,
        declaration,
        causeCode: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
        causeMessage: "c".repeat(240),
      });
      expect(row.message).toHaveLength(240);
      expect(row.repair).toEqual({ id: "fix-node-body" });
      expect(row).not.toHaveProperty("page");
    }
    // An identifier that cannot fit whole even alone is refused, never cut.
    expect(() =>
      encodeProjectRenderReportV1({
        ...report,
        diagnostics: [{ ...long[0]!, params: { ...long[0]!.params, slot: "s".repeat(4_096) } }],
      }),
    ).toThrow(RangeError);
  });

  it("drops the oldest diagnostics until the newest fit, keeping at least one", () => {
    // Eight list rows fail alike: about 900 bytes each with all three texts at 240.
    const rows = Array.from({ length: 8 }, (_, i) => ({
      code: "KST_AUTHORED_CODE_FAILED",
      fault: "user" as const,
      message: "m".repeat(600),
      params: {
        slot: `src/task-row.tsx#TaskRow`,
        declaration: `src/task-row.tsx#TaskRow`,
        causeMessage: "c".repeat(600),
        detail: `${i}${"d".repeat(600)}`,
      },
    }));
    const body = encodeProjectRenderReportV1({ ...report, diagnostics: rows });
    expect(encoder.encode(body).byteLength).toBeLessThanOrEqual(PROJECT_RENDER_REPORT_MAX_BYTES);
    const owned = ownProjectRenderReportV1(JSON.parse(body));
    expect(owned.diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(owned.diagnostics.length).toBeLessThan(8);
    // The newest ones, in order, identifiers whole.
    expect(owned.diagnostics.map((row) => String(row.params.detail)[0])).toEqual(
      rows.slice(-owned.diagnostics.length).map((row) => row.params.detail[0]),
    );
    for (const row of owned.diagnostics) {
      expect(row.params.slot).toBe("src/task-row.tsx#TaskRow");
      expect(row.params.declaration).toBe("src/task-row.tsx#TaskRow");
      expect(row.params.detail).toHaveLength(240);
    }
  });

  it("keeps only the judged params of a last diagnostic that does not fit alone", () => {
    const oversized = {
      code: "KST_AUTHORED_CODE_FAILED",
      fault: "user" as const,
      message: "Board threw",
      params: {
        slot: "src/board.tsx#Board",
        causeCode: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
        causeMessage: "c".repeat(600),
        names: Array.from({ length: 64 }, (_, i) => `${"n".repeat(60)}${i}`),
      },
      repair: { id: "fix-node-body" },
    };
    const owned = ownProjectRenderReportV1(
      JSON.parse(encodeProjectRenderReportV1({ ...report, diagnostics: [oversized] })),
    );
    expect(owned.diagnostics).toEqual([
      {
        code: "KST_AUTHORED_CODE_FAILED",
        fault: "user",
        message: "Board threw",
        params: {
          slot: "src/board.tsx#Board",
          causeCode: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
          causeMessage: "c".repeat(240),
        },
        repair: { id: "fix-node-body" },
      },
    ]);
  });

  it("is a closed member of the client-state answer", () => {
    const answer = {
      revision: 1,
      kind: "installed-eligible",
      cursor: report.cursor,
      projectId: release("2").projectId,
      versionId: release("2").versionId,
    };
    expect(ownProjectBrowserClientStateResponseV1({ ...answer, report: true }).report).toBe(true);
    expect(ownProjectBrowserClientStateResponseV1(answer)).not.toHaveProperty("report");
    expect(() => ownProjectBrowserClientStateResponseV1({ ...answer, report: false })).toThrow();
  });
});

/** A document client on the real transport, over a fake `fetch` that answers the gateway's routes. */
function page(options: {
  readonly report: boolean;
  readonly commit?: () => ProjectReleaseCommitResult;
  /** Runs in each preparation, numbered from 1; a throw fails that preparation. */
  readonly whilePreparing?: (attempt: number) => Promise<void>;
  readonly reloadedFrom?: typeof PREVIOUS;
  /** How long a document that reported `reloading` waits for its unload before it reports held. */
  readonly reloadSettleMs?: number;
}) {
  let wanted = options.report;
  /** The kinds of the client-state posts, in order, and what the reload carry was told. */
  const states: string[] = [];
  const carry: string[] = [];
  let admission: "admitted" | "unknown" = "admitted";
  let attempts = 0;
  /** The snapshot route's answer: the release `n` at cursor `seq`. */
  let served: { seq: number; n: string } | undefined;
  const reports: unknown[] = [];
  /** The diagnostics posts' bodies, in order. */
  const diagnosticsPosted: ProjectBrowserDiagnosticV1[] = [];
  /** The page events posts, with what the request carried beside the record. */
  const pageEvents: { record: unknown; clientId: string | null; keepalive: boolean }[] = [];
  let pageEventsStatus = 204;
  const reads: ((response: Response) => void)[] = [];
  const modulePasses = vi.fn(() => ["src/app.tsx", "src/board.tsx"]);
  // The transport sends a `URL` and a string body.
  const fetch = vi.fn(async (url: URL, init?: RequestInit) => {
    const sent = new Headers(init?.headers);
    // Echo the request's release headers: the transport checks the answer names them.
    const headers = new Headers({ "content-type": "application/json" });
    for (const [name, value] of sent)
      if (name.startsWith("x-karst-project-")) headers.set(name, value);
    if (url.pathname === PROJECT_BROWSER_PATHS_V1.clientState) {
      const request = JSON.parse(init?.body as string) as ProjectBrowserClientStateRequestV1;
      states.push(request.kind);
      return new Response(
        JSON.stringify({
          revision: 1,
          kind: request.kind === "held" ? "client-held" : "installed-eligible",
          cursor: request.cursor,
          projectId: request.projectId,
          versionId: request.versionId,
          ...(wanted ? { report: true } : {}),
        }),
        { status: 200, headers },
      );
    }
    if (url.pathname === PROJECT_BROWSER_PATHS_V1.renderReport) {
      reports.push(ownProjectRenderReportV1(JSON.parse(init?.body as string)));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === PROJECT_BROWSER_PATHS_V1.snapshot && served !== undefined) {
      const snapshot = release(served.n);
      return new Response(
        JSON.stringify({
          revision: 1,
          kind: "snapshot",
          cursor: { epoch: "host1", seq: served.seq },
          release: snapshot,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            [PROJECT_BROWSER_PROJECT_HEADER]: snapshot.projectId,
            [PROJECT_BROWSER_VERSION_HEADER]: snapshot.versionId,
            [PROJECT_BROWSER_PUBLICATION_HEADER]: snapshot.publicationRef,
            [PROJECT_BROWSER_REVISION_HEADER]: snapshot.revision.digest,
            [PROJECT_BROWSER_STYLESHEET_HEADER]: snapshot.stylesheet.digest,
          },
        },
      );
    }
    if (url.pathname === PROJECT_BROWSER_PAGE_EVENTS_PATH) {
      pageEvents.push({
        record: ownProjectPageEventsV1(JSON.parse(init?.body as string)),
        clientId: sent.get(PROJECT_BROWSER_CLIENT_HEADER),
        keepalive: init?.keepalive === true,
      });
      return new Response(null, { status: pageEventsStatus });
    }
    if (url.pathname === "/__karst/project/diagnostics") {
      diagnosticsPosted.push(JSON.parse(init?.body as string) as ProjectBrowserDiagnosticV1);
      return new Response('{"revision":1,"kind":"recorded"}', { status: 200, headers });
    }
    // A server read: answered when the case says so.
    return new Promise<Response>((resolve) => reads.push(resolve));
  }) as unknown as typeof globalThis.fetch;
  const transport = createProjectBrowserTransport({
    bootstrap: {
      revision: 2,
      browserOrigin: "http://127.0.0.1:4987",
      browserClientId: CLIENT,
      paths: PROJECT_BROWSER_PATHS_V1,
      bounds: {
        sseMaxEventBytes: 32_768,
        sseMaxFieldBytes: 32_768,
        immutableCacheEntries: 2,
        immutableCacheBytes: 1_024,
        immutableAssetBytes: 512,
      },
    },
    fetch,
    streamFetch: fetch,
    pagePath: () => "/tasks/all",
  });
  const installer = {
    async prepare() {
      await options.whilePreparing?.(++attempts);
      return {
        commit: options.commit ?? (() => ({ outcome: "committed" as const })),
        abort() {
          /* candidate-only cleanup */
        },
      };
    },
    discardPoisoned() {
      /* nothing poisoned */
    },
  } as unknown as TransactionalProjectReleaseInstaller;
  const client = createProjectBrowserClient({
    transport,
    installer,
    fence: { setFenced() {} },
    bounds: {
      sseMaxEventBytes: 32_768,
      sseMaxFieldBytes: 32_768,
      immutableCacheEntries: 2,
      immutableCacheBytes: 1_024,
      immutableAssetBytes: 512,
    },
    renderedModules: modulePasses,
    publicEnvironment: { admit: () => admission } as unknown as ProjectPublicEnvironment,
    browserClientId: CLIENT,
    reloadCarry: {
      mark(value) {
        carry.push(`mark ${value.clientId}`);
      },
      clear() {
        carry.push("clear");
      },
    },
    ...(options.reloadSettleMs === undefined ? {} : { reloadSettleMs: options.reloadSettleMs }),
    ...(options.reloadedFrom === undefined
      ? {}
      : {
          reloadedFrom: {
            clientId: options.reloadedFrom,
            projectId: release("2").projectId,
            versionId: release("2").versionId,
          },
        }),
  });
  const install = (seq: number, n = "2") =>
    client.installSnapshot(
      ownProjectBrowserSnapshotV1({
        revision: 1,
        kind: "snapshot",
        cursor: { epoch: "host1", seq },
        release: release(n),
      }),
    );
  /** One server read through the page's invocation transport, left in flight. */
  const read = () =>
    transport.invocationFor(release("2")).acceptServerReference!({
      serverReferenceId: "query",
      transport: "query",
      args: [],
      signal: new AbortController().signal,
    });
  /** One action (a POST) through the page's invocation transport, left in flight. */
  const act = () =>
    transport.invocationFor(release("2")).acceptServerReference!({
      serverReferenceId: "action",
      transport: "operation",
      args: [],
      signal: new AbortController().signal,
    });
  const answerReads = (status = 200) => {
    for (const answer of reads.splice(0)) answer(new Response("null", { status }));
  };
  const postDiagnostic = (code: string, message: string) =>
    transport.postDiagnostic!(
      release("2"),
      Object.freeze({
        code,
        fault: "user",
        message,
        params: Object.freeze({ slot: "src/board.tsx#Board" }),
        repairId: "fix-client-update",
      }) satisfies ClientRevisionBootDiagnostic,
    );
  return {
    setReport: (next: boolean) => {
      wanted = next;
    },
    setAdmission: (next: "admitted" | "unknown") => {
      admission = next;
    },
    serve: (seq: number, n = "2") => {
      served = { seq, n };
    },
    client,
    transport,
    reports,
    states,
    carry,
    pageEvents,
    diagnosticsPosted,
    refusePageEvents: (status: number) => {
      pageEventsStatus = status;
    },
    reads,
    modulePasses,
    install,
    read,
    act,
    answerReads,
    postDiagnostic,
  };
}

/** Every pending microtask and I/O callback, with only `setTimeout` faked. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Settled, then the task the idle wait takes before it looks again. */
const idle = async () => {
  await settle();
  await vi.advanceTimersByTimeAsync(0);
  await settle();
};

describe("when the document sends it", () => {
  it("sends an installed report one task after the install when no server call is in flight", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true, reloadedFrom: PREVIOUS });
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toEqual([
      {
        cursor: { epoch: "host1", seq: 1 },
        state: "installed",
        reloadedFrom: PREVIOUS,
        page: "/tasks/all",
        modules: ["src/app.tsx", "src/board.tsx"],
        loading: 0,
        diagnostics: [],
      },
    ]);
  });

  it("waits for a read in flight and sends once it answered", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser.read();
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toEqual([]);
    expect(browser.modulePasses).not.toHaveBeenCalled();
    browser.answerReads();
    await idle();
    expect(browser.reports).toMatchObject([{ state: "installed", loading: 0 }]);
    await vi.advanceTimersByTimeAsync(PROJECT_RENDER_REPORT_WAIT_MS);
    expect(browser.reports).toHaveLength(1);
  });

  it("carries the diagnostic the page posts from a failed read's answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    // The page's use of the answer runs in later microtasks (the query rejects, the scheduler
    // flushes, the component boundary reports), as in the runtime.
    void browser.read().then(async (answer) => {
      for (let hop = 0; hop < 5; hop++) await Promise.resolve();
      if (!answer.ok) void browser.postDiagnostic("KST_AUTHORED_CODE_FAILED", "Board read failed");
    });
    expect(await browser.install(1)).toBe("installed");
    await idle();
    browser.answerReads(500);
    await idle();
    expect(browser.reports).toMatchObject([
      { state: "installed", loading: 0, diagnostics: [{ code: "KST_AUTHORED_CODE_FAILED" }] },
    ]);
  });

  it("counts a call until its answer's body is read, not when its headers arrive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser
      .act()
      .then(() => void browser.postDiagnostic("KST_AUTHORED_CODE_FAILED", "Board action failed"));
    expect(await browser.install(1)).toBe("installed");
    let close!: () => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        close = () => {
          controller.enqueue(encoder.encode("null"));
          controller.close();
        };
      },
    });
    expect(browser.reads).toHaveLength(1);
    // A JSON-format answer, so the decoder reads its body.
    const headers = { "x-server-function-format": "8" };
    for (const answer of browser.reads.splice(0)) answer(new Response(body, { headers }));
    await idle();
    expect(browser.reports).toEqual([]);
    close();
    await idle();
    expect(browser.reports).toMatchObject([
      { state: "installed", loading: 0, diagnostics: [{ code: "KST_AUTHORED_CODE_FAILED" }] },
    ]);
  });

  it("waits again when a call starts in the task before it sends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser.read().then(() => void browser.read());
    expect(await browser.install(1)).toBe("installed");
    await idle();
    browser.answerReads();
    await idle();
    expect(browser.reports).toEqual([]);
    browser.answerReads();
    await idle();
    expect(browser.reports).toMatchObject([{ state: "installed", loading: 0 }]);
  });

  it("sends at the wait bound with the read still in flight", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser.read();
    expect(await browser.install(1)).toBe("installed");
    await settle();
    await vi.advanceTimersByTimeAsync(PROJECT_RENDER_REPORT_WAIT_MS - 1);
    expect(browser.reports).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(browser.reports).toMatchObject([{ state: "installed", loading: 1 }]);
    browser.answerReads();
    await idle();
    expect(browser.reports).toHaveLength(1);
  });

  it("sends a held report at once, reads in flight or not", async () => {
    const browser = page({ report: true, commit: () => ({ outcome: "patch-stopped" }) });
    void browser.read();
    expect(await browser.install(1)).toBe("held");
    await settle();
    expect(browser.reports).toMatchObject([
      { cursor: { epoch: "host1", seq: 1 }, state: "held", loading: 1 },
    ]);
    expect(browser.reports[0]).not.toHaveProperty("reloadedFrom");
  });

  it("sends no held report for a stopped patch that replaces the document, until the document outlives the reload", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // The update guard stopped the reveal (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) and the loader queued the exact reload: the
    // replacement reports for this document (`reloadedFrom`, the first case above).
    const browser = page({
      report: true,
      reloadSettleMs: 50,
      commit: () => ({
        outcome: "patch-stopped",
        replacingDocument: { reason: "exact-reload" },
      }),
    });
    expect(await browser.install(1)).toBe("stale");
    await idle();
    expect(browser.states).toEqual(["reloading"]);
    expect(browser.carry).toEqual([`mark ${CLIENT}`]);
    expect(browser.reports).toEqual([]);
    // The navigation never unloaded this document: the release is held, and its report says so.
    await vi.advanceTimersByTimeAsync(50);
    await settle();
    expect(browser.states).toEqual(["reloading", "held"]);
    expect(browser.carry).toEqual([`mark ${CLIENT}`, "clear"]);
    expect(browser.reports).toMatchObject([{ cursor: { epoch: "host1", seq: 1 }, state: "held" }]);
  });

  it("holds nothing for a stopped patch whose reload a newer install displaced", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let commits = 0;
    const browser = page({
      report: true,
      reloadSettleMs: 50,
      commit: () =>
        ++commits === 1
          ? { outcome: "patch-stopped", replacingDocument: { reason: "exact-reload" } }
          : { outcome: "committed" },
    });
    expect(await browser.install(1)).toBe("stale");
    // The queued reload was dropped: the next release installs in place, its report waiting.
    void browser.read();
    expect(await browser.install(2)).toBe("installed");
    await vi.advanceTimersByTimeAsync(50);
    await settle();
    expect(browser.states).toEqual(["reloading", "installed"]);
    browser.answerReads();
    await idle();
    expect(browser.reports).toMatchObject([
      { cursor: { epoch: "host1", seq: 2 }, state: "installed" },
    ]);
  });

  it("sends nothing and reads no modules while the gateway did not ask", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: false });
    void browser.read();
    expect(await browser.install(1)).toBe("installed");
    await vi.advanceTimersByTimeAsync(PROJECT_RENDER_REPORT_WAIT_MS);
    browser.answerReads();
    await idle();
    expect(browser.reports).toEqual([]);
    expect(browser.modulePasses).not.toHaveBeenCalled();
  });

  it("sends one report per cursor, also when the cursor is confirmed again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toHaveLength(1);
    // Another release at the running cursor holds the document; the running one then confirms
    // that cursor again. Both reach the report, and neither sends a second one.
    expect(await browser.install(1, "3")).toBe("held");
    expect(browser.client.phase).toBe("held");
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toHaveLength(1);
    expect(await browser.install(2, "3")).toBe("installed");
    await idle();
    expect(browser.reports).toMatchObject([
      { cursor: { seq: 1 }, state: "installed" },
      { cursor: { seq: 2 }, state: "installed" },
    ]);
  });

  it("drops a waiting report when a newer cursor installs, wanted or not", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser.read();
    expect(await browser.install(1)).toBe("installed");
    await idle();
    browser.setReport(false);
    expect(await browser.install(2, "3")).toBe("installed");
    browser.answerReads();
    await idle();
    await vi.advanceTimersByTimeAsync(PROJECT_RENDER_REPORT_WAIT_MS);
    expect(browser.reports).toEqual([]);
  });

  it("drops a waiting report when the document stops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    void browser.read();
    expect(await browser.install(1)).toBe("installed");
    await idle();
    void browser.client.stop();
    browser.answerReads();
    await idle();
    await vi.advanceTimersByTimeAsync(PROJECT_RENDER_REPORT_WAIT_MS);
    expect(browser.reports).toEqual([]);
  });

  it("carries the diagnostics posted since the install began, and none from before", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser: ReturnType<typeof page> = page({
      report: true,
      whilePreparing: () => browser.postDiagnostic("KST_AUTHORED_CODE_FAILED", "Board threw"),
    });
    await browser.postDiagnostic("KST_UNCAUGHT_REACTIVE_ERROR", "before the install");
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toMatchObject([
      {
        diagnostics: [
          {
            code: "KST_AUTHORED_CODE_FAILED",
            message: "Board threw",
            params: { slot: "src/board.tsx#Board" },
            repair: { id: "fix-client-update" },
          },
        ],
      },
    ]);
    expect((browser.reports[0] as { diagnostics: object[] }).diagnostics[0]).not.toHaveProperty(
      "page",
    );
  });

  it("carries no diagnostic from the earlier release into a held report", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser = page({ report: true });
    expect(await browser.install(5)).toBe("installed");
    await idle();
    // A click on the running release fails after its report; then a save serves cursor 6, held.
    await browser.postDiagnostic("KST_AUTHORED_CODE_FAILED", "A click failed");
    browser.setAdmission("unknown");
    expect(await browser.install(6, "3")).toBe("held");
    await idle();
    expect(browser.reports).toMatchObject([
      { cursor: { seq: 5 }, state: "installed", diagnostics: [] },
      { cursor: { seq: 6 }, state: "held", diagnostics: [] },
    ]);
  });

  it("keeps a failed attempt's diagnostics through its same-cursor retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const browser: ReturnType<typeof page> = page({
      report: true,
      whilePreparing: async (attempt) => {
        if (attempt > 1) return;
        await browser.postDiagnostic("KST_AUTHORED_CODE_FAILED", "first attempt failed");
        throw new Error("prepare failed");
      },
    });
    browser.serve(1);
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toMatchObject([
      {
        cursor: { seq: 1 },
        state: "installed",
        diagnostics: [{ message: "first attempt failed" }],
      },
    ]);
  });

  it("sends installed once after held for the same cursor", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // The first install and its retry fail; the re-delivered cursor then installs.
    const browser = page({
      report: true,
      whilePreparing: async (attempt) => {
        if (attempt <= 2) throw new Error("prepare failed");
      },
    });
    browser.serve(1);
    expect(await browser.install(1)).toBe("held");
    await idle();
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(await browser.install(1)).toBe("installed");
    await idle();
    expect(browser.reports).toMatchObject([
      { cursor: { seq: 1 }, state: "held" },
      { cursor: { seq: 1 }, state: "installed" },
    ]);
    expect(browser.reports).toHaveLength(2);
  });
});

describe("page events, on the path beside it", () => {
  it("posts the exact record with the document's client id, keepalive only when asked, a count alone, and nothing for neither", async () => {
    const browser = page({ report: false });
    const post = browser.transport.postPageEvents!;
    await post([{ kind: "error", text: "x".repeat(600) }], 0);
    await post([{ kind: "route", address: "/orders?page=2#totals" }], 4, true);
    await post([], 0);
    await post([], 9);
    expect(browser.pageEvents).toEqual([
      {
        record: { revision: 1, entries: [{ kind: "error", text: "x".repeat(500) }] },
        clientId: CLIENT,
        keepalive: false,
      },
      {
        record: {
          revision: 1,
          entries: [{ kind: "route", address: "/orders?page=2#totals" }],
          dropped: 4,
        },
        clientId: CLIENT,
        keepalive: true,
      },
      { record: { revision: 1, entries: [], dropped: 9 }, clientId: CLIENT, keepalive: false },
    ]);
    // A refused post rejects: the reporter counts its entries as left out.
    browser.refusePageEvents(403);
    await expect(post([{ kind: "error", text: "refused" }], 0)).rejects.toThrow("HTTP 403");
  });

  it("knows the refused authored imports it posted for their release, by the import a message names", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = page({ report: false });
    const coded = browser.transport.reportedCoded!;
    const refused = (specifier: string) => ({
      code: "KST_DYNAMIC_IMPORT_NOT_ADMITTED",
      message: `KST_DYNAMIC_IMPORT_NOT_ADMITTED: authored dynamic import target was not admitted: import(${JSON.stringify(specifier)}) in src/App.tsx`,
    });
    const post = (versionDigit: string, specifier: string) =>
      browser.transport.postDiagnostic!(
        release(versionDigit),
        Object.freeze({
          ...refused(specifier),
          fault: "user",
          params: Object.freeze({
            importer: "src/App.tsx",
            authoredSpecifier: specifier,
            tableId: "t",
            detail: `import(${JSON.stringify(specifier)}) in src/App.tsx`,
          }),
          repairId: "choose-admitted-import-target",
        }) satisfies ClientRevisionBootDiagnostic,
      );
    await post("2", "./a");
    // The installer posts a refused import once per release, so a later uncaught refusal of it,
    // in an event handler's task or a rejection's, is still the posted one.
    vi.advanceTimersByTime(PROJECT_CODED_FAULT_MS + 1);
    expect(coded(refused("./a"))).toBe(true);
    expect(coded({ message: `rethrown: ${refused("./a").message}` })).toBe(true);
    expect(coded(refused("./b"))).toBe(false);
    // A refusal posted for another release starts that release's set; the set holds the latest
    // PROJECT_REFUSED_IMPORTS_MAX. (Within PROJECT_CODED_FAULT_MS any fault of the code matches.)
    await post("3", "./b");
    vi.advanceTimersByTime(PROJECT_CODED_FAULT_MS + 1);
    expect(coded(refused("./a"))).toBe(false);
    expect(coded(refused("./b"))).toBe(true);
    for (let n = 0; n < PROJECT_REFUSED_IMPORTS_MAX; n++) await post("3", `./many-${n}`);
    vi.advanceTimersByTime(PROJECT_CODED_FAULT_MS + 1);
    expect(coded(refused("./b"))).toBe(false);
    expect(coded(refused("./many-0"))).toBe(true);
  });

  it("knows a fault it posted as a coded diagnostic for a moment: by its code, its cause's code or its cause's message", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const browser = page({ report: false });
    const coded = browser.transport.reportedCoded!;
    expect(coded({ code: "KST_AUTHORED_CODE_FAILED", message: "Board threw" })).toBe(false);
    await browser.transport.postDiagnostic!(
      release("2"),
      Object.freeze({
        code: "KST_AUTHORED_CODE_FAILED",
        fault: "user",
        message: "KST_AUTHORED_CODE_FAILED: client diagnostic",
        params: Object.freeze({
          slot: "src/board.tsx#Board",
          causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
          causeMessage: "board query failed",
        }),
        repairId: "fix-client-update",
      }) satisfies ClientRevisionBootDiagnostic,
    );
    expect(coded({ code: "KST_AUTHORED_CODE_FAILED" })).toBe(true);
    expect(coded({ code: "KST_INTERPRETED_FORM_UNSUPPORTED", message: "anything" })).toBe(true);
    expect(coded({ message: "board query failed" })).toBe(true);
    // Another fault, and one with nothing to match by.
    expect(coded({ code: "KST_TEST_UNKNOWN", message: "another failure" })).toBe(false);
    expect(coded({})).toBe(false);
    expect(coded({ message: "" })).toBe(false);
    // Later the same text is another event.
    vi.advanceTimersByTime(PROJECT_CODED_FAULT_MS + 1);
    expect(coded({ code: "KST_AUTHORED_CODE_FAILED", message: "board query failed" })).toBe(false);
  });
});

// An agent preview step sits on the release the page runs: what the page posts for that release
// while it shows is the step's, and a saved release's preparation meanwhile is not.
describe("while an agent preview step is shown", () => {
  const failed = Object.freeze({
    code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
    fault: "system",
    message: "module evaluation failed",
    params: Object.freeze({ kind: "evaluate", fault: "user" }),
    repairId: "report-system-fault",
  }) satisfies ClientRevisionBootDiagnostic;

  it("marks a diagnostic posted for the release it sits on, and none for another release or after it", async () => {
    const browser = page({ report: false });
    const post = (n: string, preview?: boolean) =>
      browser.transport.postDiagnostic!(release(n), failed, preview);
    expect(browser.transport.previewShown!()).toBe(false);
    browser.transport.previewing!(release("2"));
    expect(browser.transport.previewShown!()).toBe(true);
    await post("2");
    // A saved release preparing while the step still shows.
    await post("3");
    browser.transport.previewing!(undefined);
    expect(browser.transport.previewShown!()).toBe(false);
    await post("2");
    // The preview controller's own refusal or stop.
    await post("3", true);
    expect(browser.diagnosticsPosted.map((posted) => posted.preview ?? null)).toEqual([
      true,
      null,
      null,
      true,
    ]);
  });
});
