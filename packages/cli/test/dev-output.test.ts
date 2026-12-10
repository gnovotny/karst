import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  nodeProjectRootFileSystem,
  PROJECT_FOUNDATION_STATUS,
  type ProjectActivityBus,
  type ProjectActivityEventV1,
  type ProjectControlStatus,
} from "@karst/project-service";
import { runStartCli } from "../src/project/commands.js";
import {
  activityLogMarker,
  createColors,
  durationToString,
  formatActivity,
  renderStartupFacts,
  summarizeProjectStatus,
  type ActivityTimer,
} from "../src/project/dev-output.js";
import { nodeDuplexChannel } from "@karst/os/node";

const head = { sessionId: "session-1", walEpoch: "wal-1", seq: 8, projectId: "npr2_b3:project" };

function status(overrides: Partial<ProjectControlStatus>): ProjectControlStatus {
  return { ...PROJECT_FOUNDATION_STATUS, ...overrides } as ProjectControlStatus;
}

/** Revision `n`'s id: its first hex digits are `n` then `a49aeaf`, so seven read `8a49aea`. */
const revisionIdOf = (revision: number): string =>
  `apr2_b3:${`${revision.toString(16)}a49aeaf`.padEnd(32, "0")}`;

function started(revision: number, recordId: string, shortLength = 7): ProjectActivityEventV1 {
  return {
    kind: "delivery-started",
    revision,
    acceptedRecordId: recordId,
    acceptedRevisionId: revisionIdOf(revision),
    shortLength,
  };
}

function servingEvent(revision: number, recordId: string): ProjectActivityEventV1 {
  return {
    kind: "serving",
    revision,
    acceptedRecordId: recordId,
    acceptedRevisionId: `apr_${revision}`,
    acceptedHead: { ...head, seq: revision },
    publicationRef: `publication-${revision}`,
    versionId: `version-${revision}`,
    promotionCursor: { epoch: "wal-1", seq: revision },
  };
}

interface PendingTimer {
  readonly delayMs: number;
  readonly callback: () => void;
  cancelled: boolean;
  fired: boolean;
}

interface DevRun {
  readonly code: number;
  readonly output: readonly string[];
  readonly errors: readonly string[];
  readonly root: string;
  readonly logLines: readonly string[];
}

/**
 * Runs `karst start` against a fake service that emits on the bus `runStartCli` passes in, with an
 * injected clock and timers. `during` emits while the service starts (before the startup block);
 * `after` emits once the block has printed, then the command shuts down.
 */
async function runDev(options: {
  readonly root: string;
  readonly during?: (bus: ProjectActivityBus) => void;
  readonly after?: (context: {
    readonly bus: ProjectActivityBus;
    readonly advance: (ms: number) => void;
    readonly fireTimers: () => void;
  }) => void;
  readonly appendLog?: (path: string, text: string) => Promise<void>;
}): Promise<DevRun> {
  const output: string[] = [];
  const errors: string[] = [];
  const timers: PendingTimer[] = [];
  // 700ms into the second, so a sub-second delivery still crosses the printed clock second.
  let clockMs = new Date(2026, 8, 21, 12, 4, 31).getTime() + 700;
  let bus: ProjectActivityBus | undefined;
  let shutdown: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  const advance = (ms: number): void => {
    clockMs += ms;
  };
  const fireTimers = (): void => {
    for (const timer of [...timers]) {
      if (timer.cancelled || timer.fired) continue;
      timer.fired = true;
      timer.callback();
    }
  };
  const code = await runStartCli([], {
    cwd: options.root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait, cancel: () => undefined }),
    startProjectService: async (project, input) => {
      bus = input.activity;
      if (bus !== undefined) options.during?.(bus);
      return {
        project,
        mutationSocketPath: "/sockets/mutation.sock",
        controlSocketPath: "/sockets/control.sock",
        agentSocketPath: "/sockets/agent.sock",
        browserUrl: "http://127.0.0.1:3000/",
        status: async () => status({}),
        swapInstalledLibraries: async () => ({
          outcome: "unchanged" as const,
          servingOverlayRoot: null,
        }),
        close: async () => undefined,
      };
    },
    io: {
      out: (line) => {
        output.push(line);
        if (!line.startsWith("control: ")) return;
        queueMicrotask(() => {
          if (bus !== undefined) options.after?.({ bus, advance, fireTimers });
          shutdown();
        });
      },
      error: (line) => errors.push(line),
    },
    activityOutput: {
      now: () => clockMs,
      startTimer: (callback, delayMs): ActivityTimer => {
        const timer: PendingTimer = { callback, delayMs, cancelled: false, fired: false };
        timers.push(timer);
        return {
          cancel: () => {
            timer.cancelled = true;
          },
        };
      },
      colors: createColors(false),
      ...(options.appendLog === undefined ? {} : { appendLog: options.appendLog }),
    },
  });
  const logPath = join(options.root, ".karst/logs/activity.log");
  const logText = await readFile(logPath, "utf8").catch(() => "");
  return {
    code,
    output,
    errors,
    root: options.root,
    logLines: logText === "" ? [] : logText.slice(0, -1).split("\n"),
  };
}

async function devProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-dev-output-"));
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
    })}\n`,
    "utf8",
  );
  return root;
}

describe("karst start startup summary", () => {
  it("summarizes only the facts a watching person acts on", () => {
    const facts = summarizeProjectStatus(
      status({
        session: { kind: "accepted", head },
        agent: {
          kind: "attached",
          count: 1,
          presets: { standard: 1 },
          attachmentIds: [`paa1_${"a".repeat(32)}`],
        },
        confirmation: { kind: "database-cleanup", operationId: "cleanup-1" },
        diagnostics: [
          { code: "KST_PROMOTION_STATE_FAILED", fault: "system", message: "promotion is held" },
        ],
      } as Partial<ProjectControlStatus>),
    );
    expect(renderStartupFacts(facts)).toEqual([
      "revision: 8",
      "application: unavailable (not-composed)",
      "database: pglite configured-not-started",
      "agent: attached (standard)",
      "confirmation: database-cleanup waiting; run: karst confirm cleanup-1",
      "diagnostic: KST_PROMOTION_STATE_FAILED promotion is held",
    ]);
  });

  it("shows the project-wide attachment count by preset", () => {
    const facts = summarizeProjectStatus(
      status({
        agent: {
          kind: "attached",
          count: 3,
          presets: { standard: 2, program: 1 },
          attachmentIds: [`paa1_${"a".repeat(32)}`, `paa1_${"b".repeat(32)}`],
        },
      }),
    );
    expect(facts.get("agent")).toBe("3 attached (standard 2, program 1)");
  });
});

describe("activity formatting", () => {
  it.each([
    { preset: "standard", conversation: undefined, shown: "terminal", instructionSet: [] },
    {
      preset: "reduced",
      conversation: "chat-app",
      shown: "chat-app",
      instructionSet: ["fixture-terse"],
    },
  ] as const)(
    "the agent attached line names the conversation $shown, its $preset preset, its $instructionSet instruction set and its prompt",
    ({ preset, conversation, shown, instructionSet }) => {
      expect(
        formatActivity({
          kind: "agent-attached",
          attachmentId: "attachment-1",
          ...(conversation === undefined ? {} : { conversation }),
          preset,
          instructionSet,
          promptDigest: "sha256:5e1f",
        }),
      ).toEqual({
        text: "agent attached",
        tone: "event",
        terminal: true,
        detail: {
          attachment: "attachment-1",
          conversation: shown,
          preset,
          instructionSet,
          prompt: "sha256:5e1f",
        },
      });
    },
  );

  it("formats each kind once for both outputs", () => {
    expect(formatActivity(started(8, "aprr3_b3:eight"))).toEqual({
      text: "revision 8 accepted (8a49aea)",
      tone: "wait",
      terminal: true,
      detail: { record: "aprr3_b3:eight", revisionId: revisionIdOf(8) },
    });
    // A longer project short length, raised when two ids shared their first seven hex digits.
    expect(formatActivity(started(8, "aprr3_b3:eight", 9)).text).toBe(
      "revision 8 accepted (8a49aeaf0)",
    );
    expect(formatActivity(servingEvent(8, "aprr3_b3:eight"))).toMatchObject({
      text: "revision 8 serving",
      terminal: true,
      detail: {
        record: "aprr3_b3:eight",
        revisionId: "apr_8",
        publication: "publication-8",
        version: "version-8",
      },
    });
    expect(
      formatActivity({
        kind: "delivery-held",
        revision: 9,
        acceptedRecordId: "aprr3_b3:nine",
        stage: "publication-pending",
        diagnostic: {
          code: "KST_DELIVERY_INTEGRITY_FAILED",
          message: "publication failed",
          repair: { id: "report-system-fault", params: { code: "KST_DELIVERY_INTEGRITY_FAILED" } },
        },
      }),
    ).toEqual({
      text: "revision 9 held at publication-pending: KST_DELIVERY_INTEGRITY_FAILED publication failed",
      tone: "error",
      terminal: true,
      detail: {
        record: "aprr3_b3:nine",
        repair: { id: "report-system-fault", params: { code: "KST_DELIVERY_INTEGRITY_FAILED" } },
      },
    });
    expect(
      formatActivity({
        kind: "confirmation-required",
        source: "agent-working-draft",
        operationId: "operation-1",
      }),
    ).toEqual({
      text: "confirmation needed (agent-working-draft): karst confirm operation-1",
      tone: "warn",
      terminal: true,
      detail: { operation: "operation-1" },
    });
    // A save held for misfit rows says the person answers each with --choices.
    expect(
      formatActivity({
        kind: "confirmation-required",
        source: "agent-working-draft",
        operationId: "operation-2",
        reasons: [],
        misfits: 2,
      }),
    ).toEqual({
      text: "confirmation needed (agent-working-draft): karst confirm operation-2 (lists 2 misfit(s) to answer with --choices)",
      tone: "warn",
      terminal: true,
      detail: { operation: "operation-2", reasons: [], misfits: 2 },
    });
    expect(
      formatActivity({
        kind: "history-metadata-settled",
        operationId: "rename-1",
        operation: "edit-milestone",
        observationVersion: 4,
      }),
    ).toEqual({
      text: "history edit milestone settled",
      tone: "event",
      terminal: true,
      detail: { operation: "rename-1", observationVersion: 4 },
    });
    // SSR on with no bound UI plan: the pending-activation observation (KST_SSR_ACTIVATION_PENDING).
    expect(
      formatActivity({
        kind: "ssr-pending-activation",
        diagnostic: {
          code: "KST_SSR_ACTIVATION_PENDING",
          message:
            "delivery.ssr is enabled but the active image has no bound UI plan; serving CSR until the next accepted revision binds one (a revision with UI declarations)",
          repair: { id: "await-ssr-activation-revision", params: {} },
        },
      }),
    ).toEqual({
      text: "ssr pending activation: KST_SSR_ACTIVATION_PENDING delivery.ssr is enabled but the active image has no bound UI plan; serving CSR until the next accepted revision binds one (a revision with UI declarations)",
      tone: "warn",
      terminal: true,
      detail: { repair: { id: "await-ssr-activation-revision", params: {} } },
    });
  });

  it("formats dependency changes", () => {
    const base = { kind: "dependency-change", changeId: "dep1_b3:00", origin: "add" } as const;
    expect(formatActivity({ ...base, outcome: "started" })).toEqual({
      text: "dependency change (add): installing",
      tone: "wait",
      terminal: false,
      detail: { changeId: "dep1_b3:00" },
    });
    expect(
      formatActivity({
        ...base,
        outcome: "accepted",
        dependencyIdentity: "b3:next",
        warnings: [
          {
            code: "KST_INSTALL_SCRIPT_SKIPPED",
            fault: "user",
            message: "core-js@3.38.1 install script skipped",
          },
        ],
      }),
    ).toEqual({
      text: "dependency change accepted (add); warnings KST_INSTALL_SCRIPT_SKIPPED",
      tone: "event",
      terminal: true,
      detail: { changeId: "dep1_b3:00", dependencyIdentity: "b3:next" },
    });
    expect(formatActivity({ ...base, origin: "observed", outcome: "unchanged" })).toEqual({
      text: "dependency change (observed): unchanged",
      tone: "event",
      terminal: true,
      detail: { changeId: "dep1_b3:00" },
    });
    expect(formatActivity({ ...base, outcome: "declined" })).toEqual({
      text: "dependency change declined (add)",
      tone: "warn",
      terminal: true,
      detail: { changeId: "dep1_b3:00" },
    });
    const repair = {
      id: "reinstall-dependencies",
      params: { manager: "pnpm", reason: "install-failed", command: "pnpm add left-pad" },
    };
    expect(
      formatActivity({
        ...base,
        outcome: "refused",
        diagnostic: {
          code: "KST_DEPENDENCY_NOT_INSTALLED",
          message: "Dependency change not installed (install-failed): exited 1",
          repair,
        },
      }),
    ).toEqual({
      text: "dependency change refused (add): KST_DEPENDENCY_NOT_INSTALLED Dependency change not installed (install-failed): exited 1",
      tone: "error",
      terminal: true,
      detail: { changeId: "dep1_b3:00", repair },
    });
  });

  it("a browser diagnostic cannot start a terminal line or send a control sequence", () => {
    const { text } = formatActivity({
      kind: "browser-diagnostic",
      browserClientId: "pbc1_a",
      projectId: "project-a",
      versionId: "version-b",
      publicationRef: "publication-b",
      fault: "user",
      params: {},
      diagnostic: {
        code: "KST_FAULT_SITE_UNJOINABLE",
        message: "boom\n12:00:00 ok\u001b[2J\u009b",
      },
    });
    expect(text).toBe(
      "browser diagnostic: KST_FAULT_SITE_UNJOINABLE boom\\x0a12:00:00 ok\\x1b[2J\\x9b",
    );
  });

  it("formats SSR failure, handled-error and recovery observations", () => {
    const diagnostic = {
      code: "KST_SSR_RENDER_FAILED",
      message: "reason=uncaught",
      repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
    };
    const boundary = { declarationSlot: "app.tsx#Page", siteId: "s3" };
    expect(
      formatActivity({
        kind: "ui-bootstrap-fragment-failed",
        attemptId: "pba1_a",
        boundary,
        fragmentId: "t0-1",
        diagnostic,
      }),
    ).toEqual({
      text: "ssr fragment app.tsx#Page@s3 failed on the server: KST_SSR_RENDER_FAILED reason=uncaught",
      tone: "warn",
      terminal: true,
      detail: { attempt: "pba1_a", fragment: "t0-1", repair: diagnostic.repair },
    });
    expect(
      formatActivity({
        kind: "ui-bootstrap-recovery",
        attemptId: "pba1_a",
        boundary,
        fragmentId: "t0-1",
        outcome: "recovered",
      }),
    ).toEqual({
      text: "ssr fragment app.tsx#Page@s3 recovered in the browser",
      tone: "event",
      terminal: true,
      detail: { attempt: "pba1_a", fragment: "t0-1" },
    });
    expect(
      formatActivity({
        kind: "ui-bootstrap-recovery",
        attemptId: "pba1_a",
        boundary,
        fragmentId: "t0-1",
        outcome: "unconfirmed",
      }),
    ).toEqual({
      text: "ssr fragment app.tsx#Page@s3 recovery unconfirmed by the browser",
      tone: "warn",
      terminal: true,
      detail: { attempt: "pba1_a", fragment: "t0-1" },
    });
    expect(
      formatActivity({
        kind: "browser-diagnostic",
        browserClientId: "pbc1_a",
        projectId: "project-a",
        versionId: "version-b",
        publicationRef: "publication-b",
        fault: "user",
        attemptId: "pba1_a",
        page: "/stories",
        params: { reason: "unclaimed-server-nodes", renderId: "t" },
        diagnostic: {
          code: "KST_HYDRATION_FAILED",
          message: "native hydration left 1 server-rendered node(s) unclaimed",
        },
      }),
    ).toEqual({
      text: "browser diagnostic: KST_HYDRATION_FAILED native hydration left 1 server-rendered node(s) unclaimed",
      tone: "error",
      terminal: true,
      detail: {
        attempt: "pba1_a",
        browser: "pbc1_a",
        project: "project-a",
        version: "version-b",
        publication: "publication-b",
        page: "/stories",
        params: { reason: "unclaimed-server-nodes", renderId: "t" },
      },
    });
    expect(
      formatActivity({
        kind: "browser-diagnostic",
        browserClientId: "pbc1_a",
        projectId: "project-a",
        versionId: "version-b",
        publicationRef: "publication-b",
        fault: "user",
        params: {},
        diagnostic: { code: "KST_CLIENT_REVISION_DELIVERY_REFUSED", message: "boot refused" },
      }),
    ).toEqual({
      text: "browser diagnostic: KST_CLIENT_REVISION_DELIVERY_REFUSED boot refused",
      tone: "error",
      terminal: true,
      detail: {
        browser: "pbc1_a",
        project: "project-a",
        version: "version-b",
        publication: "publication-b",
      },
    });
    expect(
      formatActivity({
        kind: "browser-client-state",
        browserClientId: "pbc1_a",
        projectId: "project-a",
        candidateVersionId: "version-b",
        cursor: { epoch: "host", seq: 2 },
        outcome: "held",
        runningVersionId: "version-a",
      }),
    ).toEqual({
      text: "client held the new version",
      tone: "warn",
      terminal: true,
      detail: {
        browser: "pbc1_a",
        version: "version-b",
        running: "version-a",
        project: "project-a",
        cursor: { epoch: "host", seq: 2 },
      },
    });
    // A transient reload is not a warning, and the replacement's install names its predecessor.
    expect(
      formatActivity({
        kind: "browser-client-state",
        browserClientId: "pbc1_a",
        projectId: "project-a",
        candidateVersionId: "version-b",
        cursor: { epoch: "host", seq: 2 },
        outcome: "reloading",
        reason: "library-changed",
      }),
    ).toEqual({
      text: "client reloading (library-changed)",
      tone: "event",
      terminal: true,
      detail: {
        browser: "pbc1_a",
        version: "version-b",
        project: "project-a",
        cursor: { epoch: "host", seq: 2 },
      },
    });
    expect(
      formatActivity({
        kind: "browser-client-state",
        browserClientId: "pbc1_b",
        projectId: "project-a",
        candidateVersionId: "version-b",
        cursor: { epoch: "host", seq: 2 },
        outcome: "installed",
        runningVersionId: "version-b",
        reloadedFrom: "pbc1_a",
        attached: true,
      }),
    ).toMatchObject({
      text: "client reloaded",
      tone: "event",
      terminal: true,
      detail: { browser: "pbc1_b", reloadedFrom: "pbc1_a", version: "version-b" },
    });
    // A browser's first install attaches it; later installs update it in place.
    const installed = {
      kind: "browser-client-state",
      browserClientId: "pbc1_a",
      projectId: "project-a",
      candidateVersionId: "version-b",
      cursor: { epoch: "host", seq: 2 },
      outcome: "installed",
      runningVersionId: "version-b",
    } as const;
    expect(formatActivity({ ...installed, attached: true })).toEqual({
      text: "client attached",
      tone: "event",
      terminal: true,
      detail: {
        browser: "pbc1_a",
        version: "version-b",
        project: "project-a",
        cursor: { epoch: "host", seq: 2 },
      },
    });
    expect(formatActivity(installed).text).toBe("client updated");
    // The log says which side took the time: the service's issue-to-installed, the page's apply.
    expect(
      formatActivity({
        ...installed,
        issuedToInstalledMs: 3_520,
        receivedToAppliedMs: 110,
        visibility: "visible",
        blockedBeforeReceivedMs: 3_490,
      }),
    ).toEqual({
      text: "client updated",
      tone: "event",
      terminal: true,
      detail: {
        browser: "pbc1_a",
        version: "version-b",
        project: "project-a",
        cursor: { epoch: "host", seq: 2 },
        issuedToInstalledMs: 3_520,
        receivedToAppliedMs: 110,
        visibility: "visible",
        blockedBeforeReceivedMs: 3_490,
      },
    });
    expect(
      formatActivity({
        kind: "ui-bootstrap-handled-error",
        attemptId: "pba1_a",
        boundary: null,
        diagnostic,
      }).text,
    ).toBe("ssr error handled by an authored error owner: KST_SSR_RENDER_FAILED reason=uncaught");
    const refusal = {
      code: "KST_ACTION_DURING_RENDER",
      message: "referenceId=r1",
      repair: { id: "move-managed-operation-out-of-render", params: { referenceId: "r1" } },
    };
    expect(
      formatActivity({
        kind: "ui-bootstrap-failed",
        attemptId: "pba1_a",
        outcome: "failure-document",
        boundary,
        diagnostic: refusal,
      }),
    ).toEqual({
      text: "ssr failed; served the failure document at app.tsx#Page@s3: KST_ACTION_DURING_RENDER referenceId=r1",
      tone: "error",
      terminal: true,
      detail: { attempt: "pba1_a", repair: refusal.repair },
    });
    expect(
      formatActivity({
        kind: "ui-bootstrap-failed",
        attemptId: "pba1_a",
        outcome: "csr-fallback",
        boundary: null,
        diagnostic,
      }),
    ).toMatchObject({
      text: "ssr failed; served the client render: KST_SSR_RENDER_FAILED reason=uncaught",
      tone: "warn",
      terminal: true,
    });
    // The refusal after the shell carries KST_SSR_REFUSED_AFTER_SHELL with the refusing code as its cause.
    const afterShell = {
      code: "KST_SSR_REFUSED_AFTER_SHELL",
      message:
        "referenceId=r1 cause=KST_ACTION_DURING_RENDER causeRepairId=move-managed-operation-out-of-render",
      repair: {
        id: "fix-ssr-render",
        params: {
          referenceId: "r1",
          cause: "KST_ACTION_DURING_RENDER",
          causeRepairId: "move-managed-operation-out-of-render",
        },
      },
    };
    expect(
      formatActivity({
        kind: "ui-bootstrap-failed",
        attemptId: "pba1_a",
        outcome: "refused-after-shell",
        boundary,
        diagnostic: afterShell,
      }),
    ).toEqual({
      text:
        "ssr bootstrap refused after the shell at app.tsx#Page@s3: KST_SSR_REFUSED_AFTER_SHELL referenceId=r1 cause=KST_ACTION_DURING_RENDER " +
        "causeRepairId=move-managed-operation-out-of-render",
      tone: "error",
      terminal: true,
      detail: { attempt: "pba1_a", repair: afterShell.repair },
    });
    const deadline = {
      code: "KST_SSR_RENDER_TIMEOUT",
      message: "deadlineMs=30000",
      repair: { id: "shorten-ssr-render", params: { deadlineMs: 30_000 } },
    };
    expect(
      formatActivity({
        kind: "ui-bootstrap-failed",
        attemptId: "pba1_a",
        outcome: "incomplete",
        boundary: null,
        diagnostic: deadline,
      }),
    ).toMatchObject({
      text: "ssr document ended before its terminal record: KST_SSR_RENDER_TIMEOUT deadlineMs=30000",
      tone: "error",
      terminal: true,
    });
  });

  it("keeps log-only kinds and info notes off the terminal", () => {
    expect(formatActivity({ kind: "browser-release-broadcast", browsers: 2 })).toEqual({
      text: "browser release broadcast (2 connected)",
      tone: "event",
      terminal: false,
    });
    expect(
      formatActivity({ kind: "host-process", disposition: "created", processId: 4242 }),
    ).toEqual({
      text: "server process created",
      tone: "event",
      terminal: false,
      detail: { pid: 4242 },
    });
    expect(
      formatActivity({
        kind: "delivery-step",
        revision: 8,
        acceptedRecordId: "aprr3_b3:eight",
        step: "published",
        elapsedMs: 412,
      }).terminal,
    ).toBe(false);
    expect(
      formatActivity({ kind: "note", component: "delivery", level: "info", message: "warm" })
        .terminal,
    ).toBe(false);
    expect(
      formatActivity({ kind: "note", component: "delivery", level: "warn", message: "slow" }),
    ).toEqual({ text: "delivery: slow", tone: "warn", terminal: true });
  });

  it("formats durations the way the startup and serving lines need", () => {
    expect(durationToString(0)).toBe("0ms");
    expect(durationToString(603)).toBe("603ms");
    expect(durationToString(2400)).toBe("2.4s");
    expect(durationToString(41_000)).toBe("41s");
    expect(durationToString(150_000)).toBe("2.5min");
  });

  it("colours only when colour is enabled", () => {
    expect(createColors(false).symbol("event")).toBe("✓");
    expect(createColors(false).time("12:04:31")).toBe("12:04:31");
    expect(createColors(true).symbol("event")).not.toBe("✓");
    expect(createColors(true).symbol("event")).toContain("✓");
  });
});

describe("karst start activity output", () => {
  it("prints continuity metadata as an event and retains real browser errors and log details", async () => {
    const root = await devProject();
    const continuity: ProjectActivityEventV1 = {
      kind: "browser-diagnostic",
      browserClientId: "pbc1_a",
      projectId: "project-a",
      versionId: "version-b",
      publicationRef: "publication-b",
      fault: "user",
      params: {
        transferred: "0",
        totalResets: "4",
        listed: "3",
        truncated: "true",
        contradictions: "0",
        resets: [
          "src/Recipes.tsx#Page/s39|unmatched-source",
          "src/Recipes.tsx#Page/s41|unmatched-source",
          "src/App.tsx#Tracker/s8|unmatched-target",
        ],
      },
      diagnostic: {
        code: "KST_SIGNAL_STATE_REINITIALIZED",
        message: "KST_SIGNAL_STATE_REINITIALIZED: state values reset instead of carried over",
      },
    };
    const continuityLine =
      "browser pbc1_a: 4 state values reset instead of carried over (KST_SIGNAL_STATE_REINITIALIZED) — " +
      "unmatched-source (no live value at this place before the update (not mounted, or now under a different parent)): " +
      "src/Recipes.tsx#Page/s39, src/Recipes.tsx#Page/s41; " +
      "unmatched-target (the value has no counterpart after the update): src/App.tsx#Tracker/s8; 1 not listed";
    try {
      const run = await runDev({
        root,
        after: ({ bus }) => {
          bus.emit(continuity);
          for (const kind of ["origin-inventory", "single-shot-contradicted"]) {
            bus.emit({
              ...continuity,
              params: { kind },
              diagnostic: {
                code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
                message: kind,
                repair: { id: "report-system-fault", params: { kind } },
              },
            });
          }
          bus.emit({
            ...continuity,
            params: { restored: "0", totalResets: "1" },
            diagnostic: { code: "KST_ROLLBACK_STATE_REINITIALIZED", message: "rollback reset" },
          });
          bus.emit({
            ...continuity,
            params: {
              restored: "0",
              totalResets: "4",
              listed: "4",
              truncated: "false",
              resets: [1, 2, 3, 4].map(
                (site) => `src/App.tsx#Tracker/s${String(site)}|unmatched-source`,
              ),
            },
            diagnostic: {
              code: "KST_ROLLBACK_STATE_REINITIALIZED",
              message:
                "KST_ROLLBACK_STATE_REINITIALIZED: state values restored from their initializers after a failed update",
            },
          });
          bus.emit({
            ...continuity,
            params: {},
            diagnostic: {
              code: "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
              message: "reactive error",
              repair: {
                id: "report-system-fault",
                params: { url: "<unknown>", line: "0", column: "0" },
              },
            },
          });
        },
      });
      expect(run.code).toBe(0);
      expect(run.output.slice(-6)).toEqual([
        `12:04:31 ✓ ${continuityLine}`,
        "12:04:31 ⨯ browser diagnostic: KST_SIGNAL_INSTALLATION_INCONSISTENT origin-inventory",
        "12:04:31 ⨯ browser diagnostic: KST_SIGNAL_INSTALLATION_INCONSISTENT single-shot-contradicted",
        "12:04:31 ✓ browser state continuity: KST_ROLLBACK_STATE_REINITIALIZED rollback reset",
        "12:04:31 ✓ browser pbc1_a: 4 state values restored from their initializers after a failed update (KST_ROLLBACK_STATE_REINITIALIZED) — " +
          "unmatched-source (nothing was captured under that identity): src/App.tsx#Tracker/s1, src/App.tsx#Tracker/s2, " +
          "src/App.tsx#Tracker/s3 and 1 more",
        "12:04:31 ⨯ browser diagnostic: KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER reactive error",
      ]);
      expect(run.logLines.at(-6)).toBe(
        `2026-09-21 12:04:31 ✓ ${continuityLine} ` +
          JSON.stringify({
            browser: "pbc1_a",
            project: "project-a",
            version: "version-b",
            publication: "publication-b",
            params: continuity.params,
          }),
      );
      expect(run.logLines.at(-1)).toContain('"repair":{"id":"report-system-fault"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prints the startup block, then one line per terminal event, and logs every event", async () => {
    const root = await devProject();
    try {
      const run = await runDev({
        root,
        during: (bus) => {
          bus.emit({ kind: "host-process", disposition: "created", processId: 4242 });
        },
        after: ({ bus, advance }) => {
          bus.emit(started(8, "aprr3_b3:eight"));
          advance(412);
          bus.emit({
            kind: "delivery-step",
            revision: 8,
            acceptedRecordId: "aprr3_b3:eight",
            step: "published",
            elapsedMs: 412,
          });
          advance(191);
          bus.emit(servingEvent(8, "aprr3_b3:eight"));
          bus.emit({
            kind: "workspace-status",
            phase: "held",
            diagnostics: [
              { code: "KST_TEST_WORKSPACE_INVALID", message: "src/app.tsx: expected a component" },
            ],
          });
          bus.emit({
            kind: "agent-attached",
            attachmentId: "attachment-1",
            preset: "standard",
            instructionSet: [],
            promptDigest: "sha256:5e1f",
          });
          bus.emit({ kind: "browser-release-broadcast", browsers: 2 });
          bus.emit({
            kind: "note",
            component: "delivery",
            level: "info",
            message: "observation skipped",
          });
          bus.emit({ kind: "note", component: "delivery", level: "warn", message: "retrying" });
          bus.emit({
            kind: "confirmation-required",
            source: "agent-working-draft",
            operationId: "operation-1",
          });
        },
      });
      expect(run.code).toBe(0);
      expect(run.errors).toEqual([]);
      expect(run.output).toEqual([
        "service: running",
        "browser: http://127.0.0.1:3000/",
        "revision: none",
        "application: unavailable (not-composed)",
        "database: pglite configured-not-started",
        "agent: none",
        "details: karst inspect",
        "log: .karst/logs/activity.log",
        "Ready in 0ms",
        "control: /sockets/control.sock",
        // The startup event was observed before the block printed and is flushed after it.
        "12:04:31 ○ revision 8 accepted (8a49aea)",
        "12:04:32 ✓ revision 8 serving (603ms)",
        "12:04:32 ⨯ workspace save held: KST_TEST_WORKSPACE_INVALID src/app.tsx: expected a component",
        "12:04:32 ✓ agent attached",
        "12:04:32 ⚠ delivery: retrying",
        "12:04:32 ⚠ confirmation needed (agent-working-draft): karst confirm operation-1",
      ]);
      expect(run.logLines).toEqual([
        activityLogMarker(process.pid),
        '2026-09-21 12:04:31 ✓ server process created {"pid":4242}',
        `2026-09-21 12:04:31 ○ revision 8 accepted (8a49aea) {"record":"aprr3_b3:eight","revisionId":"${revisionIdOf(8)}"}`,
        '2026-09-21 12:04:32 ✓ revision 8 published (412ms) {"record":"aprr3_b3:eight"}',
        "2026-09-21 12:04:32 ✓ revision 8 serving (603ms) " +
          '{"record":"aprr3_b3:eight","revisionId":"apr_8","publication":"publication-8","version":"version-8"}',
        "2026-09-21 12:04:32 ⨯ workspace save held: KST_TEST_WORKSPACE_INVALID src/app.tsx: expected a component",
        '2026-09-21 12:04:32 ✓ agent attached {"attachment":"attachment-1","conversation":"terminal","preset":"standard","instructionSet":[],"prompt":"sha256:5e1f"}',
        "2026-09-21 12:04:32 ✓ browser release broadcast (2 connected)",
        "2026-09-21 12:04:32 ✓ delivery: observation skipped",
        "2026-09-21 12:04:32 ⚠ delivery: retrying",
        "2026-09-21 12:04:32 ⚠ confirmation needed (agent-working-draft): karst confirm operation-1 " +
          '{"operation":"operation-1"}',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shows the original SSR fragment failure and its browser recovery as separate lines in terminal and log", async () => {
    const root = await devProject();
    try {
      const boundary = { declarationSlot: "app.tsx#Page", siteId: "s3" };
      const run = await runDev({
        root,
        after: ({ bus }) => {
          bus.emit({
            kind: "ui-bootstrap-fragment-failed",
            attemptId: "pba1_a",
            boundary,
            fragmentId: "t0-1",
            diagnostic: {
              code: "KST_SSR_RENDER_FAILED",
              message: "reason=uncaught",
              repair: { id: "fix-ssr-render", params: { reason: "uncaught" } },
            },
          });
          bus.emit({
            kind: "ui-bootstrap-recovery",
            attemptId: "pba1_a",
            boundary,
            fragmentId: "t0-1",
            outcome: "recovered",
          });
        },
      });
      expect(run.code).toBe(0);
      expect(run.output.slice(-2)).toEqual([
        "12:04:31 ⚠ ssr fragment app.tsx#Page@s3 failed on the server: KST_SSR_RENDER_FAILED reason=uncaught",
        "12:04:31 ✓ ssr fragment app.tsx#Page@s3 recovered in the browser",
      ]);
      expect(run.logLines.slice(-2)).toEqual([
        "2026-09-21 12:04:31 ⚠ ssr fragment app.tsx#Page@s3 failed on the server: KST_SSR_RENDER_FAILED reason=uncaught " +
          '{"attempt":"pba1_a","fragment":"t0-1","repair":{"id":"fix-ssr-render","params":{"reason":"uncaught"}}}',
        '2026-09-21 12:04:31 ✓ ssr fragment app.tsx#Page@s3 recovered in the browser {"attempt":"pba1_a","fragment":"t0-1"}',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prints no source-synchronization or workspace-save line for a history-sourced delivery", async () => {
    // The exact stream the delivery adapter emits for a
    // history-sourced project, whose source step is not-applicable, followed by
    // a pre-publication hold, which it reports at publication-pending.
    const root = await devProject();
    try {
      const run = await runDev({
        root,
        after: ({ bus, advance }) => {
          bus.emit(started(8, "aprr3_b3:eight"));
          advance(300);
          bus.emit({
            kind: "delivery-step",
            revision: 8,
            acceptedRecordId: "aprr3_b3:eight",
            step: "published",
            elapsedMs: 300,
          });
          bus.emit({
            kind: "delivery-step",
            revision: 8,
            acceptedRecordId: "aprr3_b3:eight",
            step: "application-active",
            elapsedMs: 10,
          });
          bus.emit(servingEvent(8, "aprr3_b3:eight"));
          bus.emit(started(9, "aprr3_b3:nine"));
          bus.emit({
            kind: "delivery-held",
            revision: 9,
            acceptedRecordId: "aprr3_b3:nine",
            stage: "publication-pending",
            diagnostic: { code: "KST_DELIVERY_INTEGRITY_FAILED", message: "receipt mismatch" },
          });
        },
      });
      expect(run.code).toBe(0);
      expect(run.output.slice(10)).toEqual([
        "12:04:31 ○ revision 8 accepted (8a49aea)",
        "12:04:32 ✓ revision 8 serving (300ms)",
        "12:04:32 ○ revision 9 accepted (9a49aea)",
        "12:04:32 ⨯ revision 9 held at publication-pending: KST_DELIVERY_INTEGRITY_FAILED receipt mismatch",
      ]);
      for (const line of [...run.output, ...run.logLines]) {
        expect(line).not.toMatch(/source-synchroni|workspace save/u);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prints one still-preparing line for a delivery that is neither served nor held", async () => {
    const root = await devProject();
    try {
      const run = await runDev({
        root,
        after: ({ bus, advance, fireTimers }) => {
          bus.emit(started(8, "aprr3_b3:eight"));
          bus.emit(started(9, "aprr3_b3:nine"));
          advance(1000);
          bus.emit(servingEvent(9, "aprr3_b3:nine"));
          advance(2000);
          fireTimers();
          fireTimers();
        },
      });
      expect(run.output.slice(10)).toEqual([
        "12:04:31 ○ revision 8 accepted (8a49aea)",
        "12:04:31 ○ revision 9 accepted (9a49aea)",
        "12:04:32 ✓ revision 9 serving (1000ms)",
        "12:04:34 ○ revision 8 still preparing",
      ]);
      // The renderer-only line is in the log too; the log is a superset of the terminal.
      expect(run.logLines.at(-1)).toBe("2026-09-21 12:04:34 ○ revision 8 still preparing");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts a repeated identical line on a new line and reports a re-served revision once", async () => {
    const root = await devProject();
    try {
      const held: ProjectActivityEventV1 = {
        kind: "delivery-held",
        revision: 9,
        acceptedRecordId: "aprr3_b3:nine",
        stage: "publication-pending",
        diagnostic: { code: "KST_DELIVERY_INTEGRITY_FAILED", message: "publication failed" },
      };
      const run = await runDev({
        root,
        after: ({ bus }) => {
          bus.emit(held);
          bus.emit(held);
          bus.emit(held);
          bus.emit(servingEvent(8, "aprr3_b3:eight"));
          bus.emit(servingEvent(8, "aprr3_b3:eight"));
        },
      });
      expect(run.output.slice(10)).toEqual([
        "12:04:31 ⨯ revision 9 held at publication-pending: KST_DELIVERY_INTEGRITY_FAILED publication failed",
        "12:04:31 ⨯ revision 9 held at publication-pending: KST_DELIVERY_INTEGRITY_FAILED publication failed (x2)",
        "12:04:31 ⨯ revision 9 held at publication-pending: KST_DELIVERY_INTEGRITY_FAILED publication failed (x3)",
        "12:04:31 ✓ revision 8 serving",
      ]);
      expect(run.logLines.filter((line) => line.includes("serving"))).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes a newline in a message as two characters and keeps one line per event", async () => {
    const root = await devProject();
    try {
      const run = await runDev({
        root,
        after: ({ bus }) => {
          bus.emit({
            kind: "note",
            component: "delivery",
            level: "error",
            message: "first line\nsecond line\r",
            detail: { attempt: 2 },
          });
        },
      });
      expect(run.logLines.at(-1)).toBe(
        '2026-09-21 12:04:31 ⨯ delivery: first line\\nsecond line\\r {"detail":{"attempt":2}}',
      );
      expect(run.output.at(-1)).toBe("12:04:31 ⨯ delivery: first line\nsecond line\r");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("appends a marker for a second run and keeps the earlier lines", async () => {
    const root = await devProject();
    try {
      await runDev({
        root,
        after: ({ bus }) =>
          bus.emit({
            kind: "agent-attached",
            attachmentId: "attachment-1",
            preset: "standard",
            instructionSet: [],
            promptDigest: "sha256:5e1f",
          }),
      });
      const second = await runDev({
        root,
        after: ({ bus }) =>
          bus.emit({
            kind: "agent-detached",
            attachmentId: "attachment-1",
            preset: "standard",
            reason: "disconnected",
          }),
      });
      expect(second.logLines).toEqual([
        activityLogMarker(process.pid),
        '2026-09-21 12:04:31 ✓ agent attached {"attachment":"attachment-1","conversation":"terminal","preset":"standard","instructionSet":[],"prompt":"sha256:5e1f"}',
        activityLogMarker(process.pid),
        '2026-09-21 12:04:31 ✓ agent disconnected {"attachment":"attachment-1","conversation":"terminal","preset":"standard"}',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a failed append once on the terminal and keeps dev running", async () => {
    const root = await devProject();
    try {
      const run = await runDev({
        root,
        appendLog: async () => {
          throw new Error("disk full");
        },
        after: ({ bus }) => {
          bus.emit({
            kind: "agent-attached",
            attachmentId: "attachment-1",
            preset: "standard",
            instructionSet: [],
            promptDigest: "sha256:5e1f",
          });
          bus.emit({ kind: "browser-release-broadcast", browsers: 1 });
        },
      });
      expect(run.code).toBe(0);
      expect(run.errors).toEqual([]);
      expect(run.logLines).toEqual([]);
      expect(run.output.filter((line) => line.includes("activity-log"))).toEqual([
        `12:04:31 ⨯ activity-log: activity log append failed: disk full`,
      ]);
      expect(run.output).toContain("12:04:31 ✓ agent attached");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
