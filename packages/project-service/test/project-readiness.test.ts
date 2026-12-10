import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, test, vi } from "vitest";

import { INSTALLED_MEASUREMENT_CHANNEL_NAME } from "../src/installed-measurement.js";
import {
  createProjectReadinessV1,
  projectReadinessStatusDiagnosticsV1,
} from "../src/project-readiness.js";
import { projectWarmItemsV1, runWarmWorkV1, type WarmItemV1 } from "../src/warm-work.js";

describe("project readiness status diagnostics", () => {
  test("status carries the held milestones' diagnostics", () => {
    const readiness = createProjectReadinessV1();
    readiness.ready("accepted-ready");
    expect(projectReadinessStatusDiagnosticsV1(readiness.readiness.observe())).toEqual([]);
    readiness.held("serving-ready", {
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED", fault: "system", message: "no server" }],
    });
    expect(
      projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map((row) => row.code),
    ).toEqual(["KST_TYPE_CHECKER_FAILED"]);
  });

  test("a refusal that holds both serving and authoring lists its rows once", () => {
    // A refused startup re-check holds authoring, and serving holds on the same refusal.
    const readiness = createProjectReadinessV1();
    const refusal = {
      diagnostics: [
        {
          code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
          fault: "user",
          message: "unresolved",
          repair: { id: "replace-dependency", params: { package: "a", version: "1.0.0" } },
        },
      ],
    };
    readiness.held("authoring-ready", refusal);
    readiness.held("serving-ready", refusal);
    expect(
      projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map((row) => row.code),
    ).toEqual(["KST_DEPENDENCY_IMPORT_UNRESOLVED"]);
  });

  test("a hold that is no diagnostic is listed as a coded failure naming what it is", () => {
    const readiness = createProjectReadinessV1();
    readiness.held("authoring-ready", Object.freeze({ kind: "cancelled" }));
    const [row] = projectReadinessStatusDiagnosticsV1(readiness.readiness.observe());
    expect(row).toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED", fault: "system" });
    expect(row!.message).toContain("cancelled");
    expect(row!.message).not.toContain("[object Object]");
  });

  test("a row repeated within one held milestone is listed once", () => {
    const readiness = createProjectReadinessV1();
    const row = { code: "KST_TYPE_ERROR", fault: "user", message: "same" };
    readiness.held("authoring-ready", {
      diagnostics: [row, { ...row }, { ...row, message: "other" }],
    });
    expect(
      projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map(
        (listed) => listed.message,
      ),
    ).toEqual(["same", "other"]);
  });

  test("rows that share a code but differ in message or repair params stay apart", () => {
    const readiness = createProjectReadinessV1();
    const row = (message: string, pkg: string) => ({
      code: "KST_DEPENDENCY_IMPORT_UNRESOLVED",
      fault: "user",
      message,
      repair: { id: "replace-dependency", params: { package: pkg, version: "1.0.0" } },
    });
    readiness.held("authoring-ready", { diagnostics: [row("first", "a"), row("second", "a")] });
    readiness.held("serving-ready", { diagnostics: [row("first", "b"), row("first", "a")] });
    expect(
      projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map((listed) => [
        listed.message,
        listed.repair?.params.package,
      ]),
    ).toEqual([
      // Serving's rows come first; authoring's repeat of ["first", "a"] is listed once.
      ["first", "b"],
      ["first", "a"],
      ["second", "a"],
    ]);
  });
});

describe("project readiness hold rows", () => {
  test("tells a listener a milestone's rows when it holds, each time its hold is replaced, and nothing after", () => {
    const readiness = createProjectReadinessV1();
    const row = (message: string) => ({ code: "KST_TYPE_ERROR", fault: "user", message });
    const seen: string[][] = [];
    const listen = () =>
      readiness.readiness.onHeld("serving-ready", (rows) =>
        seen.push(rows.map((listed) => listed.message)),
      );
    const stop = listen();
    readiness.held("authoring-ready", { diagnostics: [row("authoring")] });
    readiness.held("serving-ready", { diagnostics: [row("first")] });
    readiness.replaceHold("serving-ready", { diagnostics: [row("second")] });
    expect(seen).toEqual([["first"], ["second"]]);
    // A listener that joins while the milestone holds hears its rows at once.
    const late = listen();
    expect(seen).toEqual([["first"], ["second"], ["second"]]);
    late();
    stop();
    readiness.replaceHold("serving-ready", { diagnostics: [row("third")] });
    readiness.lift("serving-ready");
    expect(seen).toHaveLength(3);
  });
});

describe("project readiness lift", () => {
  test("lifts a held milestone to ready once", async () => {
    const events: Record<string, unknown>[] = [];
    const receive = (value: unknown): void => {
      const event = value as Record<string, unknown>;
      if (event.kind === "project-readiness") events.push(event);
    };
    subscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    try {
      const readiness = createProjectReadinessV1();
      const hold = {
        diagnostics: [
          {
            code: "KST_STARTUP_UPGRADE_HELD",
            fault: "user",
            message: "held",
            repair: {
              id: "repair-held-source",
              params: { reason: "installed-dependencies", sourceMode: "folder" },
            },
          },
          { code: "KST_TYPE_ERROR", fault: "user", message: "first" },
        ],
      };
      readiness.held("serving-ready", hold);
      readiness.held("authoring-ready", hold);
      await expect(readiness.readiness.authoringReady).rejects.toBe(hold);
      // A still-refused repair replaces the rows; the milestone stays held.
      const refused = {
        diagnostics: [
          hold.diagnostics[0],
          { code: "KST_TYPE_ERROR", fault: "user", message: "second" },
        ],
      };
      readiness.replaceHold("authoring-ready", refused);
      await expect(readiness.readiness.authoringReady).rejects.toBe(refused);
      expect(
        projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map(
          (row) => row.message,
        ),
      ).toEqual(["held", "first", "second"]);

      readiness.lift("authoring-ready");
      // A reader that awaits after the lift sees the resolved milestone.
      await expect(readiness.readiness.authoringReady).resolves.toBeUndefined();
      expect(readiness.readiness.observe().milestones["authoring-ready"]).toMatchObject({
        state: "ready",
        diagnostics: [],
      });
      expect(
        projectReadinessStatusDiagnosticsV1(readiness.readiness.observe()).map(
          (row) => row.message,
        ),
      ).toEqual(["held", "first"]);
      // A second lift, a hold after ready and a replaced hold of a ready milestone change nothing.
      readiness.lift("authoring-ready");
      readiness.held("authoring-ready", hold);
      readiness.replaceHold("authoring-ready", hold);
      await expect(readiness.readiness.authoringReady).resolves.toBeUndefined();
      // A pending milestone is not lifted.
      readiness.lift("accepted-ready");
      expect(readiness.readiness.observe().milestones["accepted-ready"].state).toBe("pending");
      readiness.lift("serving-ready");
      await expect(readiness.readiness.servingReady).resolves.toBeUndefined();
      expect(projectReadinessStatusDiagnosticsV1(readiness.readiness.observe())).toEqual([]);
      // One event per transition: two holds, two lifts.
      expect(events.map((event) => [event.milestone, event.state])).toEqual([
        ["serving-ready", "held"],
        ["authoring-ready", "held"],
        ["authoring-ready", "ready"],
        ["serving-ready", "ready"],
      ]);
    } finally {
      unsubscribe(INSTALLED_MEASUREMENT_CHANNEL_NAME, receive);
    }
  });
});

describe("warm work", () => {
  const live = new AbortController().signal;
  const item = (name: string, run: WarmItemV1["run"]): WarmItemV1 => ({ name, run });

  test("runs the items in order, and a failure stops nothing", async () => {
    const ran: string[] = [];
    const outcomes = await runWarmWorkV1(
      "background",
      [
        item("first", async () => {
          ran.push("first");
          throw new Error("injected");
        }),
        item("second", async () => {
          ran.push("second");
          return { kind: "completed" };
        }),
      ],
      live,
    );
    expect(ran).toEqual(["first", "second"]);
    expect(outcomes).toMatchObject([
      { item: "first", outcome: "failed", diagnostics: [new Error("injected")] },
      { item: "second", outcome: "completed" },
    ]);
  });

  test("first-use runs nothing and reports every item deferred", async () => {
    const run = async () => {
      throw new Error("a first-use item ran");
    };
    expect(await runWarmWorkV1("first-use", [item("a", run), item("b", run)], live)).toEqual([
      { item: "a", outcome: "deferred" },
      { item: "b", outcome: "deferred" },
    ]);
  });

  test("an abort cancels the running item and skips the rest", async () => {
    const controller = new AbortController();
    const ran: string[] = [];
    const outcomes = await runWarmWorkV1(
      "background",
      [
        item("running", (signal) => {
          ran.push("running");
          controller.abort(new Error("closing"));
          return Promise.reject(signal.reason as Error);
        }),
        item("later", async () => {
          ran.push("later");
          return { kind: "completed" };
        }),
      ],
      controller.signal,
    );
    expect(ran).toEqual(["running"]);
    expect(outcomes).toMatchObject([
      { item: "running", outcome: "cancelled" },
      { item: "later", outcome: "cancelled" },
    ]);
  });

  test("each item after the first waits for a quiet gate, and an abort ends that wait", async () => {
    const ran: string[] = [];
    let quietCalls = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => (releaseGate = resolve));
    const run = (name: string) =>
      item(name, async () => {
        ran.push(name);
        return { kind: "completed" };
      });
    const pending = runWarmWorkV1("background", [run("first"), run("second")], live, () => {
      quietCalls += 1;
      return gate;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // A gate mutation is in flight: the second item has not started.
    expect(ran).toEqual(["first"]);
    expect(quietCalls).toBe(1);
    releaseGate();
    expect((await pending).map((row) => row.outcome)).toEqual(["completed", "completed"]);
    expect(ran).toEqual(["first", "second"]);

    const controller = new AbortController();
    const never = () => new Promise<void>(() => undefined);
    const closing = runWarmWorkV1(
      "background",
      [run("third"), run("fourth")],
      controller.signal,
      never,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort(new Error("closing"));
    expect((await closing).map((row) => row.outcome)).toEqual(["completed", "cancelled"]);
    expect(ran).toEqual(["first", "second", "third"]);
  });

  test("the program style compiler item completes when it created a served release's compiler", async () => {
    const host = {
      openAcceptedChecker: async () =>
        Object.freeze({ kind: "none" as const, work: Object.freeze({ startups: [] }) as never }),
      materializeServerAnalysisParts: async () => Object.freeze({ kind: "none" as const }),
    };
    const styleItem = (programStyleCompiler?: () => Promise<boolean>) =>
      projectWarmItemsV1({
        host,
        ...(programStyleCompiler === undefined ? {} : { programStyleCompiler }),
        addWork: () => undefined,
      }).find((entry) => entry.name === "program-style-compiler")!;
    let created = 0;
    const served = styleItem(async () => {
      created += 1;
      return true;
    });
    expect(await runWarmWorkV1("background", [served], live)).toEqual([
      { item: "program-style-compiler", outcome: "completed" },
    ]);
    expect(created).toBe(1);
    expect(await runWarmWorkV1("background", [styleItem(async () => false)], live)).toEqual([
      { item: "program-style-compiler", outcome: "none" },
    ]);
    expect(await runWarmWorkV1("background", [styleItem()], live)).toEqual([
      { item: "program-style-compiler", outcome: "none" },
    ]);
    // The start never pre-builds: under first-use the item does not run.
    expect(await runWarmWorkV1("first-use", [served], live)).toEqual([
      { item: "program-style-compiler", outcome: "deferred" },
    ]);
    expect(created).toBe(1);
  });

  test("the catalog style pre-build's pace waits a turn and for quiet, and stops at close", async () => {
    const host = {
      openAcceptedChecker: async () =>
        Object.freeze({ kind: "none" as const, work: Object.freeze({ startups: [] }) as never }),
      materializeServerAnalysisParts: async () => Object.freeze({ kind: "none" as const }),
    };
    let quietCalls = 0;
    let endMutation!: () => void;
    const mutation = new Promise<void>((resolve) => (endMutation = resolve));
    const steps: string[] = [];
    const controller = new AbortController();
    const [styleItem] = projectWarmItemsV1({
      host,
      programStyleCompiler: async (pace) => {
        const first = pace().then(() => steps.push("first"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        // A gate mutation is in flight: the step waits for quiet.
        expect(steps).toEqual([]);
        expect(quietCalls).toBe(1);
        endMutation();
        await first;
        expect(steps).toEqual(["first"]);
        const second = pace();
        controller.abort(new Error("closing"));
        await second;
        return true;
      },
      addWork: () => undefined,
    }).filter((entry) => entry.name === "program-style-compiler");
    const outcomes = await runWarmWorkV1("background", [styleItem!], controller.signal, () => {
      quietCalls += 1;
      return quietCalls === 1 ? mutation : Promise.resolve();
    });
    expect(outcomes).toMatchObject([{ item: "program-style-compiler", outcome: "cancelled" }]);
  });

  test("the checker item reports its open and counts its backend starts", async () => {
    const readiness = createProjectReadinessV1();
    const held = Object.freeze({
      code: "KST_TYPE_CHECKER_FAILED",
      fault: "system" as const,
      message: "held",
    }) as never;
    const [checker] = projectWarmItemsV1({
      host: {
        openAcceptedChecker: async () =>
          Object.freeze({
            kind: "held" as const,
            diagnostics: [held],
            work: Object.freeze({ startups: [{}] }) as never,
          }),
        materializeServerAnalysisParts: async () => Object.freeze({ kind: "none" as const }),
      },
      addWork: readiness.add,
    });
    readiness.warmReady(await runWarmWorkV1("background", [checker!], live));
    const observed = readiness.readiness.observe();
    expect(observed.work.checkerStartups).toBe(1);
    expect(observed.warmReady?.items).toMatchObject([
      {
        item: "accepted-checker",
        outcome: "held",
        diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED" }],
      },
    ]);
  });

  test("first-use loads none of the module items, background loads each once, and a later use repeats none", async () => {
    // Fresh module instances, so the owners' first-load counters start at zero in this case.
    vi.resetModules();
    const counts = new Map<string, number>();
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const warm = await import("../src/warm-work.js");
      const mcp = await import("../src/mcp-server-module.js");
      const templates = await import("@karst/catalog/template-tables");
      const library = await import("../src/library-templates.js");
      let promptReads = 0;
      const items = () =>
        warm.projectWarmItemsV1({
          host: {
            openAcceptedChecker: async () =>
              Object.freeze({
                kind: "none" as const,
                work: Object.freeze({ startups: [] }) as never,
              }),
            materializeServerAnalysisParts: async () => Object.freeze({ kind: "none" as const }),
          },
          agentComposition: {
            get composedPrompt() {
              promptReads += 1;
              return {} as never;
            },
          },
          addWork: () => undefined,
        });
      const loads = () => [
        counts.get("project-service.mcp-server-module.loaded") ?? 0,
        counts.get("catalog.template-records.parsed") ?? 0,
        promptReads,
        counts.get("project-service.library-template-admissions") ?? 0,
      ];

      const deferred = await warm.runWarmWorkV1("first-use", items(), live);
      expect(deferred.map((row) => [row.item, row.outcome])).toEqual([
        ["accepted-checker", "deferred"],
        ["server-analysis-parts", "deferred"],
        ["babel", "deferred"],
        ["mcp-server-module", "deferred"],
        ["template-records", "deferred"],
        ["agent-prompt", "deferred"],
        ["program-style-compiler", "deferred"],
      ]);
      expect(loads()).toEqual([0, 0, 0, 0]);

      const settled = await warm.runWarmWorkV1("background", items(), live);
      expect(settled.map((row) => [row.item, row.outcome])).toEqual([
        ["accepted-checker", "none"],
        ["server-analysis-parts", "none"],
        ["babel", "completed"],
        ["mcp-server-module", "completed"],
        ["template-records", "completed"],
        ["agent-prompt", "completed"],
        ["program-style-compiler", "none"],
      ]);
      const records = templates.libraryTemplateRecords();
      expect(loads()).toEqual([1, 1, 1, records.length]);

      // The first attachment's handshake and the first template fill use the same results; the
      // fill's served records are a filtered array of their own.
      expect(typeof (await mcp.loadMcpServerModule()).createMcpServerForSurface).toBe("function");
      expect(
        library.loadLibraryTemplatesV1(
          records.filter(() => true) as Parameters<typeof library.loadLibraryTemplatesV1>[0],
        ).diagnostics,
      ).toEqual([]);
      expect(loads()).toEqual([1, 1, 1, records.length]);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });

  test("a cancelled run between items skips the module items", async () => {
    vi.resetModules();
    const warm = await import("../src/warm-work.js");
    const controller = new AbortController();
    const outcomes = await warm.runWarmWorkV1(
      "background",
      warm.projectWarmItemsV1({
        host: {
          openAcceptedChecker: async () => {
            controller.abort(new Error("closing"));
            return Object.freeze({
              kind: "none" as const,
              work: Object.freeze({ startups: [] }) as never,
            });
          },
          materializeServerAnalysisParts: async () => Object.freeze({ kind: "none" as const }),
        },
        addWork: () => undefined,
      }),
      controller.signal,
    );
    expect(outcomes.map((row) => [row.item, row.outcome])).toEqual([
      ["accepted-checker", "none"],
      ["server-analysis-parts", "cancelled"],
      ["babel", "cancelled"],
      ["mcp-server-module", "cancelled"],
      ["template-records", "cancelled"],
      ["agent-prompt", "cancelled"],
      ["program-style-compiler", "cancelled"],
    ]);
  });

  test("warm-ready stays outside the milestones and status, and publishes once", () => {
    const readiness = createProjectReadinessV1();
    expect(readiness.readiness.observe().warmReady).toBeNull();
    readiness.warmReady([
      { item: "first", outcome: "failed", diagnostics: [new Error("injected")] },
    ]);
    const published = readiness.readiness.observe();
    expect(published.warmReady?.items).toMatchObject([
      { item: "first", outcome: "failed", diagnostics: [{ fault: "system" }] },
    ]);
    expect(Object.keys(published.milestones)).not.toContain("warm-ready");
    expect(projectReadinessStatusDiagnosticsV1(published)).toEqual([]);
    readiness.warmReady([{ item: "second", outcome: "completed" }]);
    expect(readiness.readiness.observe().warmReady).toBe(published.warmReady);
  });
});
