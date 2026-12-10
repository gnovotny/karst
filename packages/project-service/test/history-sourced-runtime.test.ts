/**
 * A history-sourced project through the real project runtime: it
 * opens from its opening file, accepts edits, attaches
 * an agent, restarts, restores and upgrades without ever creating
 * `src/` or `public/`.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openFileAcceptedProjectHistory } from "@karst/authoring/project-session";
import { decodeProjectDeliveryIntentBundleV4 } from "@karst/authoring";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import { readmitProjectUnderInstalledRelease } from "../src/project-upgrade.js";
import { projectSessionReadinessV1 } from "../src/project-readiness.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import type { RunningProjectService } from "../src/project-service.js";
import type { AcceptedHistoryEjectReader } from "../src/source-export.js";
import type { ProjectRuntimeDependencies, ProjectRuntimeState } from "../src/runtime.js";
import {
  fileDeployRecordStore,
  projectDeployRecordsPath,
} from "../src/cloudflare/deploy-records.js";
import {
  createProjectActivityBus,
  type ProjectActivityBus,
  type ProjectActivityEventV1,
} from "../src/activity.js";
import {
  decodeProjectControlReply,
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import { createConnection } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { decodeNativeSolidDataOperations } from "@karst/atlas";
import { encodeTransportTuple } from "@karst/server-operation";
import {
  createProjectExporter,
  createProjectExportPort,
  nodeEjectDependencies,
  runEjectCli,
} from "../../cli/src/eject-command.js";
import { admitEjectFilesV5, admitEjectV5 } from "../../cli/src/admit-v5.js";
import { RUNTIME_ARCHIVE } from "../../cli/test/helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "../../cli/test/helpers/sans-font.js";
import { exportControl, inspectControlServer } from "../../cli/src/project/control-client.js";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  HISTORY_SOURCED_ROUTING,
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";
import { testRuntimeAuthority } from "./project-dependencies-fixture.js";
import { observeChildWorkCounters } from "./host-work-counters.js";
import { browserClient, releaseHeaders } from "./helpers/program-lifecycle.js";
import { encodeProjectMcpSocketFrame } from "../src/mcp-framing.js";
import { SOURCE_TARGET_PREVIEW_NOTIFICATION_V1 } from "../src/source-target-previews.js";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  toolAttachmentMetadataV1,
  toolInvocationMetadataV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import { createProjectBrowserTransport } from "../../browser-shell/src/project-browser-transport.js";
import { ownProjectBrowserBootstrapV1 } from "../../browser-shell/src/project-bootstrap-protocol.js";
import { PREVIEW_PATH_V1, ownPreviewResponseV1 } from "../../browser-shell/src/preview-protocol.js";
import { INTERPRETED_HAVE_HEADER_V1 } from "../../browser-shell/src/project-browser-protocol.js";
import { decodeNfSuccessorV1 } from "@karst/nf-core";
import { issueInterpretedSuccessorV1 } from "../src/interpreted-successor-issuer.js";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  ownProjectBrowserBootHoldV1,
} from "../../browser-shell/src/project-browser-protocol.js";

/** Each gateway the runtime builds, with which late ports were bound when its `portsWired` settled. */
const gatewayOpenings = vi.hoisted(
  () => [] as { wired?: { readonly helm: boolean; readonly program: boolean } }[],
);
vi.mock("../src/project-browser-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-browser-service.js")>();
  return {
    ...actual,
    createProjectBrowserGateway(options: Parameters<typeof actual.createProjectBrowserGateway>[0]) {
      const opening: (typeof gatewayOpenings)[number] = {};
      gatewayOpenings.push(opening);
      void options.portsWired?.then(() => {
        opening.wired = {
          helm: (typeof options.helm === "function" ? options.helm() : options.helm) !== undefined,
          program: options.programOwners?.() !== undefined,
        };
      });
      return actual.createProjectBrowserGateway(options);
    },
  };
});

/** `fail`: the next built publication's commit throws after its build. */
const publicationFault = vi.hoisted(() => ({ fail: false }));
/** Every issued record a publication build retained, in build order. */
const retainedIssued = vi.hoisted(
  () => [] as import("../src/interpreted-successor-issuer.js").IssuedRecordV1[],
);
vi.mock("../src/project-delivery-materializer.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/project-delivery-materializer.js")>();
  return {
    ...actual,
    createFinalProjectPublicationBuilderV2(
      input: Parameters<typeof actual.createFinalProjectPublicationBuilderV2>[0],
    ) {
      const retention = input.interpreted;
      const builder = actual.createFinalProjectPublicationBuilderV2(
        retention === undefined
          ? input
          : {
              ...input,
              interpreted: {
                ...retention,
                retain(issued, transition) {
                  retainedIssued.push(issued);
                  return retention.retain(issued, transition);
                },
              },
            },
      );
      return Object.freeze({
        ...builder,
        build: async (value: Parameters<typeof builder.build>[0]) => {
          const built = await builder.build(value);
          if (!publicationFault.fail) return built;
          publicationFault.fail = false;
          throw new Error("injected fault after the publication was built");
        },
      });
    },
  };
});

/** Holds a restart's recovery at its start, recording whether the late ports were already wired. */
const recoveryProbe = vi.hoisted(
  () =>
    ({ hold: undefined, wiredAtStart: [] }) as {
      hold: Promise<void> | undefined;
      wiredAtStart: boolean[];
    },
);
vi.mock("../src/session-composition.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/session-composition.js")>();
  return {
    ...actual,
    createProjectSessionStateOpening(
      dependencies: Parameters<typeof actual.createProjectSessionStateOpening>[0],
    ) {
      return actual.createProjectSessionStateOpening({
        ...dependencies,
        recoverAccepted: async (host, request, signal) => {
          recoveryProbe.wiredAtStart.push(gatewayOpenings.at(-1)?.wired !== undefined);
          await recoveryProbe.hold;
          return host.recovery.recoverAccepted(request, signal);
        },
      });
    },
  };
});

/** Calls of a dry run's impact producers (`previewFacts` in `project-authoring-host.ts`). */
const impactProducers = vi.hoisted(() => ({ effects: 0, reports: 0 }));
vi.mock("../src/project-authoring-impact-effects.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/project-authoring-impact-effects.js")>();
  return {
    ...actual,
    projectAuthoringImpactEffectsV1(
      ...args: Parameters<typeof actual.projectAuthoringImpactEffectsV1>
    ) {
      impactProducers.effects += 1;
      return actual.projectAuthoringImpactEffectsV1(...args);
    },
  };
});
vi.mock("@karst/authoring/project-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/authoring/project-session")>();
  return {
    ...actual,
    analyzeAuthoredImpact(...args: Parameters<typeof actual.analyzeAuthoredImpact>) {
      impactProducers.reports += 1;
      return actual.analyzeAuthoredImpact(...args);
    },
  };
});

let root: string | undefined;
let service: RunningProjectService | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function fixture(options: Parameters<typeof historySourcedFixture>[0]) {
  const selected = await historySourcedFixture(options);
  root = selected.root;
  return selected;
}

async function startRuntime(
  selected: HistorySourcedFixture,
  events: ProjectActivityEventV1[] = [],
  deliveryFaults?: ProjectRuntimeDependencies["deliveryFaults"],
  exporter?: ProjectRuntimeDependencies["exporter"],
  activity?: ProjectActivityBus,
): Promise<ProjectRuntimeState> {
  const started = await startHistorySourcedRuntime(
    selected,
    events,
    deliveryFaults,
    exporter,
    activity,
  );
  service = started.service;
  return started.runtime;
}

async function projectControl(path: string, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

it("retains editable project confirmation, fences exact consent and recovers real saves after restart", async () => {
  const selected = await fixture({
    opening: true,
    confirmations: { enabled: true, removals: true },
  });
  let runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const seeded = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Confirmation"),
    "confirmation-seed",
    [
      {
        path: "src/saveRecord.ts",
        text: 'export function saveRecord() { "use server"; return 1; }\n',
      },
    ],
  );
  expect(seeded.kind, JSON.stringify(seeded)).toBe("accepted");
  await waitForServed(runtime, 1);
  const before = runtime.session.acceptedSnapshot();
  const context = {
    revision: 1 as const,
    invocationId: `ati1_b3:${"4".repeat(32)}` as const,
    transport: "mcp" as const,
    attachment: { revision: 1 as const, client: "other" as const, key: "standard-confirmation" },
  };
  const response = await runtime.agentComposition.surface.call(
    "apply_patch",
    {
      target: { kind: "project" },
      basis: { kind: "project", snapshot: before },
      patch: "*** Begin Patch\n*** Delete File: src/saveRecord.ts\n*** End Patch\n",
    },
    context,
  );
  const value = (response as { structuredContent: Record<string, any> }).structuredContent;
  expect(value.status, JSON.stringify(value)).toBe("confirmation-required");
  expect(value.draft.dirty).toBe(true);
  expect(runtime.session.acceptedSnapshot()).toEqual(before);
  expect(value.confirmation.reasons.length).toBeGreaterThan(0);
  expect((await runtime.status()).confirmation).toMatchObject({
    kind: "agent-working-draft",
    operations: [{ operationId: context.invocationId }],
  });
  const confirmed = await projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "confirm",
    operationId: context.invocationId,
  });
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({
    ok: true,
    result: { kind: "confirmation", outcome: { kind: "accepted", acceptedHead: { seq: 2 } } },
  });
  await waitForServed(runtime, 2);
  const recovered = await runtime.agentComposition.surface.call(
    "recover_write",
    { target: { kind: "project" } },
    context,
  );
  expect((recovered as { structuredContent: unknown }).structuredContent).toMatchObject({
    outcome: "recovered",
    result: { status: "saved", draft: { dirty: false } },
  });

  const seededAgain = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Confirmation"),
    "confirmation-seed-again",
    [
      {
        path: "src/saveRecord.ts",
        text: 'export function saveRecord() { "use server"; return 2; }\n',
      },
    ],
  );
  expect(seededAgain.kind, JSON.stringify(seededAgain)).toBe("accepted");
  await waitForServed(runtime, 3);
  const basis = { kind: "project" as const, snapshot: runtime.session.acceptedSnapshot() };
  const target = { kind: "project" as const };
  const callContext = (digit: string) => ({
    ...context,
    invocationId: `ati1_b3:${digit.repeat(32)}` as const,
  });
  const call = async (name: string, args: Record<string, unknown>, digit: string) => {
    const reply = await runtime.agentComposition.surface.call(name, args, callContext(digit));
    return (reply as { structuredContent: Record<string, any> }).structuredContent;
  };
  const remove = {
    target,
    basis,
    patch: "*** Begin Patch\n*** Delete File: src/saveRecord.ts\n*** End Patch\n",
  };
  expect(await call("apply_patch", remove, "5")).toMatchObject({ status: "confirmation-required" });
  expect(await call("discard_draft", { target, basis }, "6")).toMatchObject({
    status: "discarded",
    draft: { dirty: false },
  });
  const staleConsent = await projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "confirm",
    operationId: callContext("5").invocationId,
  });
  expect(staleConsent).toMatchObject({
    ok: true,
    result: { kind: "confirmation", outcome: { kind: "refused" } },
  });
  expect(runtime.session.acceptedSnapshot().head.seq).toBe(3);

  const held = await call("apply_patch", remove, "7");
  expect(held).toMatchObject({ status: "confirmation-required", draft: { dirty: true } });
  const changedConsent = await call(
    "accept_draft",
    {
      target,
      basis,
      confirmation: {
        assessmentId: held.confirmation.assessmentId,
        reasons: ["authority-expansion"],
      },
    },
    "8",
  );
  expect(changedConsent).toMatchObject({ status: "confirmation-required", draft: { dirty: true } });
  expect(runtime.session.acceptedSnapshot().head.seq).toBe(3);
  const accepted = await call(
    "accept_draft",
    {
      target,
      basis,
      confirmation: {
        assessmentId: changedConsent.confirmation.assessmentId,
        reasons: changedConsent.confirmation.reasons,
      },
    },
    "9",
  );
  expect(accepted, JSON.stringify(accepted)).toMatchObject({
    status: "saved",
    draft: { dirty: false },
    savedBasis: { kind: "project", snapshot: { head: { seq: 4 } } },
  });
  await waitForServed(runtime, 4);
  await service!.close();
  service = undefined;
  runtime = await startRuntime(selected);
  await waitForServed(runtime, 4);
  expect(await call("recover_write", { target }, "9")).toMatchObject({
    outcome: "recovered",
    result: { status: "saved", savedBasis: accepted.savedBasis, draft: { dirty: false } },
  });
}, 300_000);

it("reconstructs a project save with its first captured milestone assignment after the default changes", async () => {
  const selected = await fixture({ opening: true });
  const runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const session = runtime.session;
  const history = session.acceptedHistory;
  expect(history.accepted()?.acceptedRecordId).toBe(
    session.acceptedSnapshot().accepted.acceptedRecordId,
  );
  const created = await history.mutateHistory("captured-source-milestone", {
    kind: "create-milestone",
    title: "Original assignment",
  });
  const milestone = created.value as { id: string };
  await history.mutateHistory("captured-source-default", {
    kind: "set-default-milestone",
    milestoneId: milestone.id,
  });
  await session.useAuthoring(async (final) => {
    const ports = {
      entryModule: "src/app.tsx",
      host: final.host,
      history,
      derivationContext: final.derivationContext,
      deliver: async () => {},
    };
    const original = createProjectSourceTargetAdapterV1(ports);
    const observed = await original.snapshot();
    const prepared = await original.prepare({
      target: { kind: "project" },
      basis: observed.basis,
      files: observed.files.map((file) => ({
        ...file,
        source:
          file.path === HOME_PAGE_PATH
            ? file.source.replace("return ", "return /* captured milestone */ ")
            : file.source,
      })),
    });
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    expect(prepared.plan).not.toHaveProperty("metadata");
    // The save's turn captures the default milestone; its invocation record keeps it beside the plan.
    const metadata = await original.captureMetadata!(undefined);
    expect(metadata).toEqual({ milestoneId: milestone.id });
    // Retire the live preparation and re-create the adapter: only the exact serialized plan survives.
    const retainedPlan = JSON.parse(JSON.stringify(prepared.plan));
    await original.releasePrepared(prepared.plan);
    await history.mutateHistory("captured-source-clear-default", {
      kind: "set-default-milestone",
      milestoneId: null,
    });
    const reconstructed = createProjectSourceTargetAdapterV1(ports);
    const invocation = {
      invocationId: `ati1_b3:${"9".repeat(32)}` as const,
      attachment: "captured",
      fingerprint: "b3:captured",
    };
    const saved = await reconstructed.save(retainedPlan, { metadata, invocation });
    expect(saved, JSON.stringify(saved)).toMatchObject({ kind: "saved" });
    if (saved.kind !== "saved" || saved.basis.kind !== "project")
      throw new Error("expected real project save");
    expect(
      await history.readInitialRevisionAnnotation(saved.basis.snapshot.accepted),
    ).toMatchObject({ milestoneId: milestone.id });
    expect(await history.readDefaultMilestoneId()).toBeNull();
    // The commit recorded the save's invocation key beside its annotation.
    expect(await reconstructed.lookupInvocation(invocation.invocationId)).toEqual({
      ...saved,
      key: invocation,
    });
  });
}, 300_000);

function expectNoFolder(projectRoot: string): void {
  expect(existsSync(join(projectRoot, "src"))).toBe(false);
  expect(existsSync(join(projectRoot, "public"))).toBe(false);
  expect(existsSync(join(projectRoot, "karst-env.d.ts"))).toBe(false);
}

/**
 * Run `body` with the host child's early-preparation counters (through the measurement preload it
 * inherits) and the service's `project-service.early-candidate.*` and
 * `project-service.publication.content.*` counters (in this process).
 */
async function withEarlyCounters(
  body: (counters: {
    readonly host: () => Promise<Record<string, number>>;
    readonly service: Readonly<Record<string, number>>;
  }) => Promise<void>,
  hostPrefix = "server-host.early.",
): Promise<void> {
  const child = await observeChildWorkCounters(hostPrefix);
  const serviceCounts: Record<string, number> = {};
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      if (name.startsWith("project-service.early-candidate."))
        serviceCounts[name] = (serviceCounts[name] ?? 0) + amount;
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await body({ host: child.counts, service: serviceCounts });
  } finally {
    delete global.__karstWorkSinkV1;
    // The host child stops before its counter folder goes.
    await service?.close();
    service = undefined;
    await child.close();
  }
}

it.each(["sqlite", "pglite"] as const)(
  "prepares an accepted save's server execution early on the live %s host, and nothing for a commit that fails after the build",
  async (kind) => {
    const savedKind = process.env.KARST_TEST_DATABASE_KIND;
    process.env.KARST_TEST_DATABASE_KIND = kind;
    try {
      await withEarlyCounters(async (counters) => {
        const selected = await fixture({ opening: true });
        const started = await startHistorySourcedRuntime(selected);
        service = started.service;
        const runtime = started.runtime;
        await waitForServed(runtime, 0);
        const accepted = await submitSource(
          runtime,
          HOME_PAGE_PATH,
          HOME_PAGE("Early"),
          "early-accepted",
          [{ path: "src/early.ts", text: 'export function early() { "use server"; return 1; }\n' }],
        );
        expect(accepted.kind, JSON.stringify(accepted)).toBe("accepted");
        await waitForServed(runtime, 1);
        // Its new Worker booted at its delivery's start, and its activation adopts it. The
        // project's first server function attaches the database to the starter's host: SQLite's
        // before the Worker boots, so it boots on SQLite's dialect.
        const prepared = {
          "server-host.early.prepared": 1,
          "server-host.early.adopted": 1,
          "server-host.early.slot.prepared": 1,
          "server-host.early.slot.adopted": 1,
        };
        await expect.poll(counters.host, { timeout: 10_000 }).toEqual(prepared);
        publicationFault.fail = true;
        const held = await submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("Held"), "early-held", [
          { path: "src/held.ts", text: 'export function held() { "use server"; return 2; }\n' },
        ]);
        expect(held.kind, JSON.stringify(held)).not.toBe("accepted");
        if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
        expect(runtime.session.acceptedSnapshot().head.seq).toBe(1);
        // An unaccepted commit starts no delivery, so the host prepares nothing for it.
        expect(await counters.host()).toEqual(prepared);
        // The opening's delivery started before any host was live; only the accepted save sent.
        expect(
          Object.fromEntries(
            Object.entries(counters.service).filter(([name]) =>
              name.startsWith("project-service.early-candidate."),
            ),
          ),
        ).toEqual({
          "project-service.early-candidate.skipped.host": 1,
          "project-service.early-candidate.sent": 1,
        });
      });
    } finally {
      publicationFault.fail = false;
      if (savedKind === undefined) delete process.env.KARST_TEST_DATABASE_KIND;
      else process.env.KARST_TEST_DATABASE_KIND = savedKind;
    }
  },
  300_000,
);

/** A home page that queries `early` in `src/early.ts`. */
const EARLY_PAGE = `import { query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { early } from "../early";

export default function Home() {
  const rows = query(early, "early");
  const list = createMemo(() => rows());
  return <main>{(list() ?? []).length}</main>;
}
`;

it("prepares an interpreted save's candidate early from its line and adopts it; a save that adds a module updates in place", async () => {
  await withEarlyCounters(async (counters) => {
    const early = async () =>
      Object.fromEntries(
        Object.entries(await counters.host()).filter(
          ([name]) =>
            name.startsWith("server-host.early.") ||
            name === "server-host.interpreted-update" ||
            name === "server-host.interpreted-update.fallback",
        ),
      );
    const selected = await fixture({ opening: true, defaultExecutor: "interpreter" });
    const runtime = await startRuntime(selected);
    await waitForServed(runtime, 0);
    const accepted = await submitSource(runtime, HOME_PAGE_PATH, EARLY_PAGE, "early-interpreted", [
      {
        path: "src/db/tasks.ts",
        text: 'import { collection } from "karst/db";\n\nexport const Task = collection("tasks", {\n  title: { type: "text", required: true },\n});\n',
      },
      // The page's query of a collection gives the candidate operation pins the running starter
      // lacks.
      {
        path: "src/early.ts",
        text:
          'import { GET } from "@solidjs/web/server-functions";\nimport { find } from "karst/db";\n\n' +
          'export const early = GET(async () => {\n  "use server";\n  return find({ collection: "tasks", select: { id: true, title: true }, sort: [{ title: "asc" }], limit: null });\n});\n',
      },
    ]);
    expect(accepted.kind, JSON.stringify(accepted)).toBe("accepted");
    await waitForServed(runtime, 1);
    // Its record is new to the host, so its new Worker booted before the activation, after the
    // first server function's SQLite attach and admitted with the candidate's own operation pins,
    // and the activation adopts it.
    await expect.poll(early, { timeout: 10_000 }).toEqual({
      "server-host.early.prepared": 1,
      "server-host.early.adopted": 1,
      "server-host.early.slot.prepared": 1,
      "server-host.early.slot.adopted": 1,
    });
    expect(counters.service).toMatchObject({ "project-service.early-candidate.sent": 1 });
    // Another server module leaves the server execution image unchanged: the running instance
    // prepares the update early and applies it in place (stage 0's E2 shape).
    const added = await submitSource(
      runtime,
      HOME_PAGE_PATH,
      EARLY_PAGE,
      "early-interpreted-added",
      [{ path: "src/later.ts", text: 'export function later() { "use server"; return 2; }\n' }],
    );
    expect(added.kind, JSON.stringify(added)).toBe("accepted");
    await waitForServed(runtime, 2);
    await expect.poll(early, { timeout: 10_000 }).toEqual({
      "server-host.early.prepared": 2,
      "server-host.early.adopted": 2,
      "server-host.early.slot.prepared": 2,
      "server-host.early.slot.adopted": 2,
      "server-host.interpreted-update": 1,
    });
  }, "server-host.");
}, 300_000);

// The client image is content-addressed: a head whose client content equals an earlier head's
// names that head's NF record, cold module and image, so history shares them and a host already
// holding them (the previous release) receives none of them. An interpreted page edit keeps the
// cold module.
it("keeps the client record, cold module and image of equal client content at a new head, and the cold module across a page edit; the gateway serves client files the host never receives", async () => {
  await withEarlyCounters(async (counters) => {
    const selected = await fixture({ opening: true, defaultExecutor: "interpreter" });
    const runtime = await startRuntime(selected);
    await waitForServed(runtime, 0);
    let latest: Awaited<ReturnType<typeof retainedProjectPublicationFromAcceptedRevision>>;
    const client = async () => {
      if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
      const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(
        runtime.session.acceptedSnapshot().accepted,
      );
      if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
        throw new Error(JSON.stringify(loaded));
      const publication = await retainedProjectPublicationFromAcceptedRevision({
        loaded,
        intent: loaded.material.deliveryIntent,
      });
      latest = publication;
      return {
        recordId: loaded.material.deliveryIntent.interpreted?.clientRecordId,
        imageId: publication.receipt.clientImageId,
        cold: publication.receipt.coldModule,
        files: publication.material.files
          .filter((file) => file.role === "client-module" || file.role === "client-data")
          .map((file) => `${file.servedPath} ${file.digest}`)
          .sort(),
      };
    };
    /** The content ids the host received inline, once its counter snapshot (100 ms) settles. */
    const inline = async () => {
      const read = async () => (await counters.host())["server-host.inline-content.ids"] ?? 0;
      let last = await read();
      for (let round = 0; round < 50; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        const now = await read();
        if (now === last) return now;
        last = now;
      }
      throw new Error("host inline-content counter did not settle");
    };
    const save = async (seq: number, text: string) => {
      const saved = await submitSource(runtime, HOME_PAGE_PATH, text, `content-only-${seq}`);
      expect(saved.kind, JSON.stringify(saved)).toBe("accepted");
      await waitForServed(runtime, seq);
      return client();
    };
    const one = await save(1, HOME_PAGE("One"));
    const before = await inline();
    const two = await save(2, HOME_PAGE("Two"));
    expect(two.recordId).toEqual(expect.stringMatching(/^b3:/u));
    expect(two.recordId).not.toBe(one.recordId);
    // The build computed the page unit's delta against the record the previous build retained,
    // and a page on that record receives it.
    const newest = [...retainedIssued].reverse();
    const issuedOne = newest.find((issued) => issued.id === one.recordId)!;
    const issuedTwo = newest.find((issued) => issued.id === two.recordId)!;
    expect(issuedTwo.unitDeltas?.basis).toBe(one.recordId);
    expect(issuedTwo.recordDelta?.basis).toBe(one.recordId);
    expect(issuedTwo.unitDeltas!.units.size).toBeGreaterThan(0);
    const deltaCounts = new Map<string, number>();
    const sinkHolder = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = sinkHolder.__karstWorkSinkV1;
    sinkHolder.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) =>
        deltaCounts.set(name, (deltaCounts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      issueInterpretedSuccessorV1({
        target: issuedTwo,
        basis: { id: issuedOne.id, roster: issuedOne.roster },
        binding: Object.freeze({
          kind: "release" as const,
          revision: Object.freeze({ projectId: "p", versionId: "v" }),
        }) as never,
      });
    } finally {
      sinkHolder.__karstWorkSinkV1 = previousSink;
    }
    expect(deltaCounts.get("project-service.interpreted-successor.unit-deltas")).toBe(
      issuedTwo.unitDeltas!.units.size,
    );
    expect(two.imageId).not.toBe(one.imageId);
    // The page is an interpreted unit, so its edit leaves the cold module's bytes: the image id
    // names the record, the module does not.
    expect(two.cold).toEqual(one.cold);
    // The page edit's new record and unit, and `client-revision.json`, are client files: the host
    // receives none of them, and the gateway serves each from the publication.
    expect(await inline()).toBe(before);
    const served = latest!.material.files.filter(
      (file) =>
        file.role === "client-data" ||
        file.role === "client-manifest" ||
        file.servedPath === two.cold?.url,
    );
    expect(new Set(served.map((file) => file.role))).toEqual(
      new Set(["client-module", "client-data", "client-manifest"]),
    );
    for (const file of served.filter((candidate) => candidate.role !== "client-manifest")) {
      const response = await fetch(new URL(file.servedPath, runtime.browserUrl));
      expect(response.status, file.servedPath).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        Buffer.from(file.content, file.encoding),
      );
    }
    // A comment changes no NF: the head's client is the previous head's.
    expect(await save(3, `${HOME_PAGE("Two")}// a comment\n`)).toEqual(two);
    expect(await inline()).toBe(before);
    // A revert to the first page names the first head's client again.
    expect(await save(4, HOME_PAGE("One"))).toEqual(one);
    expect(await inline()).toBe(before);
  }, "server-host.inline-content.");
}, 300_000);

it("prepares a historical view, a delivery retry and a restore early on the live host and adopts each", async () => {
  // `injected` fails the next delivery's publication step once; its retry delivers.
  const fault = { injected: false };
  await withEarlyCounters(async (counters) => {
    const selected = await fixture({ opening: true });
    const started = await startHistorySourcedRuntime(
      selected,
      [],
      {
        afterPublicationActivation: async () => {
          if (!fault.injected) return;
          fault.injected = false;
          throw new Error("injected delivery fault after publication");
        },
      },
      undefined,
      undefined,
      { deliveryRetryBaseMs: 50 },
    );
    service = started.service;
    const runtime = started.runtime;
    await waitForServed(runtime, 0);
    if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
    const session = runtime.session;
    // Each revision adds a server module with a load effect, so moving between any two of them
    // cannot re-import and needs a new Worker.
    const save = async (seq: number) => {
      const saved = await submitSource(
        runtime,
        HOME_PAGE_PATH,
        HOME_PAGE(`Rev ${String(seq)}`),
        `early-b-${seq}`,
        [
          {
            path: `src/e${String(seq)}.ts`,
            text: `const startedAt = Date.now();\nexport function e${String(seq)}() { "use server"; return startedAt > 0 ? ${String(seq)} : 0; }\n`,
          },
        ],
      );
      expect(saved.kind, JSON.stringify(saved)).toBe("accepted");
      await waitForServed(runtime, seq);
      return session.acceptedSnapshot().accepted;
    };
    /**
     * The host's counters once every activation so far has flushed them (the preload writes
     * within 100 ms): two reads 300 ms apart agree.
     */
    const settled = async () => {
      for (;;) {
        const before = JSON.stringify(await counters.host());
        await new Promise((resolve) => setTimeout(resolve, 300));
        const after = await counters.host();
        if (JSON.stringify(after) === before) return after;
      }
    };
    /** Counter changes since `base`. */
    const delta = async (base: Record<string, number>) =>
      Object.fromEntries(
        Object.entries(await counters.host())
          .map(([name, value]) => [name, value - (base[name] ?? 0)] as const)
          .filter(([, value]) => value !== 0),
      );
    let views = 0;
    const view = async (target: unknown, mode: "historical" | "latest") => {
      const viewed = await projectControl(service!.controlSocketPath, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "history",
        request: { kind: "view_revision", operationId: `early-view-${String(++views)}`, target },
      } as ProjectControlRequest);
      expect(viewed.ok, JSON.stringify(viewed)).toBe(true);
      await expect
        .poll(async () => (await runtime.status()).viewing, { timeout: 60_000, interval: 100 })
        .toMatchObject({ selection: { mode }, activation: { kind: "active" } });
    };
    const first = await save(1);
    await save(2);

    // A historical view of revision 1 needs a new Worker: prepared at its start, then adopted.
    let base = await settled();
    await view(
      {
        kind: "revision",
        selector: {
          acceptedRevisionId: first.acceptedRevisionId,
          acceptedRecordId: first.acceptedRecordId,
        },
      },
      "historical",
    );
    await expect
      .poll(() => delta(base), { timeout: 10_000 })
      .toEqual({
        "server-host.early.prepared": 1,
        "server-host.early.adopted": 1,
        "server-host.early.slot.prepared": 1,
        "server-host.early.slot.adopted": 1,
      });
    await view({ kind: "latest" }, "latest");

    // A save whose delivery holds after its publication: the held delivery discards the save's
    // slot, and the retry prepares again at its start and adopts.
    base = await settled();
    fault.injected = true;
    await save(3);
    await expect
      .poll(() => delta(base), { timeout: 10_000 })
      .toEqual({
        "server-host.early.prepared": 2,
        "server-host.early.discarded.refused": 1,
        "server-host.early.adopted": 1,
        "server-host.early.slot.prepared": 2,
        "server-host.early.slot.discarded.refused": 1,
        "server-host.early.slot.adopted": 1,
      });

    // A restore commits through the gate as a save does: its delivery prepares, its activation adopts.
    base = await settled();
    const restored = await projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history",
      request: {
        kind: "restore_revision",
        operationId: "early-restore",
        target: {
          kind: "revision",
          selector: {
            acceptedRevisionId: first.acceptedRevisionId,
            acceptedRecordId: first.acceptedRecordId,
          },
        },
      },
    });
    expect(restored, JSON.stringify(restored)).toMatchObject({
      ok: true,
      result: { kind: "history", result: { outcome: "served", value: { outcome: "accepted" } } },
    });
    await waitForServed(runtime, 4);
    await expect
      .poll(() => delta(base), { timeout: 10_000 })
      .toEqual({
        "server-host.early.prepared": 1,
        "server-host.early.adopted": 1,
        "server-host.early.slot.prepared": 1,
        "server-host.early.slot.adopted": 1,
      });
  });
}, 300_000);

it("opens, edits, attaches an agent and restarts a history-sourced project with no folder", async () => {
  const selected = await fixture({ opening: true });
  const projectRoot = selected.project.root;
  const events: ProjectActivityEventV1[] = [];
  let holdDelivery = false;
  let releaseDelivery!: () => void;
  const deliveryBarrier = new Promise<void>((resolve) => {
    releaseDelivery = resolve;
  });
  let deliveryReached!: () => void;
  const deliveryStarted = new Promise<void>((resolve) => {
    deliveryReached = resolve;
  });
  let observerSubscribed!: () => void;
  const observingDelivery = new Promise<void>((resolve) => {
    observerSubscribed = resolve;
  });
  const activity = createProjectActivityBus();
  let runtime = await startRuntime(
    selected,
    events,
    {
      async afterPublicationActivation() {
        if (!holdDelivery) return;
        deliveryReached();
        await deliveryBarrier;
      },
    },
    undefined,
    {
      emit: activity.emit,
      subscribe(listener) {
        const unsubscribe = activity.subscribe(listener);
        if (holdDelivery) observerSubscribed();
        return unsubscribe;
      },
    },
  );
  await waitForServed(runtime, 0);
  const opened = await runtime.status();
  expect(opened).toMatchObject({
    sourceSynchronization: { kind: "not-applicable" },
    saved: { kind: "absent" },
    correspondence: "unattached",
    bindingMode: "idle-hold",
    bindingPhase: "detached",
  });
  expect(opened.diagnostics).toEqual([]);
  if (runtime.session.kind !== "ready") throw new Error("opened runtime has no accepted session");
  const starter = runtime.session.acceptedSnapshot().accepted;
  const starterLoaded = await runtime.session.acceptedHistory.loadAcceptedRevision(starter);
  if (starterLoaded.kind !== "loaded") throw new Error(JSON.stringify(starterLoaded));
  const starterApp = new TextDecoder().decode(
    starterLoaded.material.source.files.find((file) => file.path === HOME_PAGE_PATH)?.bytes,
  );
  await expect
    .poll(() => existsSync(join(selected.project.karstDirectory, "opening.json")), {
      timeout: 30_000,
      interval: 100,
    })
    .toBe(false);
  expectNoFolder(projectRoot);

  holdDelivery = true;
  // The edit answers after its delivery, so it is still running while the delivery is held.
  const editing = submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Edited"),
    "history-runtime-edit",
  );
  await Promise.race([
    deliveryStarted,
    editing.then((settled) => {
      throw new Error(`edit settled before its delivery started: ${JSON.stringify(settled)}`);
    }),
  ]);
  expect((await runtime.status()).delivery).toMatchObject({ kind: "pending" });
  try {
    // One real control request observes the pending record and wakes on durable completion.
    const observing = projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history",
      request: { kind: "read_history", query: { kind: "status", waitForDeliveryMs: 30_000 } },
    });
    await observingDelivery;
    const released = performance.now();
    releaseDelivery();
    const observed = await observing;
    // Woken by completion, not by the 30 s deadline, at which the status reads served as well.
    expect(performance.now() - released).toBeLessThan(15_000);
    expect(observed).toMatchObject({
      ok: true,
      result: {
        kind: "history",
        result: {
          outcome: "served",
          value: {
            project: { delivery: { kind: "served", acceptedHead: { seq: 1 } } },
          },
        },
      },
    });
  } finally {
    releaseDelivery();
  }
  const edited = await editing;
  if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
  expect(edited.delivery.sourceSynchronization).toEqual({ kind: "not-applicable" });
  expect((await runtime.status()).sourceSynchronization).toEqual({ kind: "not-applicable" });

  const controlPath = service!.controlSocketPath;
  const attached = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment") {
    throw new Error(`agent attachment failed: ${JSON.stringify(attached)}`);
  }
  expect((await runtime.status()).bindingMode).toBe("agent-writer");
  const detached = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "detach-agent",
    attachmentId: attached.result.attachment.attachmentId,
    credential: attached.result.attachment.credential,
  });
  expect(detached.ok).toBe(true);
  expect((await runtime.status()).bindingMode).toBe("idle-hold");

  // No folder step, so no source-synchronized step or source hold and no workspace line.
  expect(events.some((event) => event.kind === "workspace-status")).toBe(false);
  expect(
    events.some((event) => event.kind === "delivery-step" && event.step === "source-synchronized"),
  ).toBe(false);
  expect(events.some((event) => event.kind === "delivery-held")).toBe(false);
  // Each revision serves once: startup recovery does not reopen the opening's promotion again.
  expect(events.filter((event) => event.kind === "serving").map((event) => event.revision)).toEqual(
    [0, 1],
  );
  expect(events.filter((event) => event.kind === "browser-release-broadcast")).toHaveLength(2);

  await service!.close();
  service = undefined;
  runtime = await startRuntime(selected);
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready")
    throw new Error("restarted runtime has no accepted session");
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(
    runtime.session.acceptedSnapshot().accepted,
  );
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  expect(
    new TextDecoder().decode(
      loaded.material.source.files.find((file) => file.path === HOME_PAGE_PATH)?.bytes,
    ),
  ).toBe(HOME_PAGE("Edited"));
  expect((await runtime.status()).sourceSynchronization).toEqual({ kind: "not-applicable" });
  expectNoFolder(projectRoot);

  // Restore re-accepts the starter revision without a folder check.
  const restored = await projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: {
      kind: "restore_revision",
      operationId: "restore-starter",
      target: {
        kind: "revision",
        selector: {
          acceptedRevisionId: starter.acceptedRevisionId,
          acceptedRecordId: starter.acceptedRecordId,
        },
      },
    },
  });
  expect(restored, JSON.stringify(restored)).toMatchObject({
    ok: true,
    result: { kind: "history", result: { outcome: "served", value: { outcome: "accepted" } } },
  });
  await waitForServed(runtime, 2);
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 2 } });
  const after = await runtime.session.acceptedHistory.loadAcceptedRevision(
    runtime.session.acceptedSnapshot().accepted,
  );
  if (after.kind !== "loaded") throw new Error(JSON.stringify(after));
  expect(
    new TextDecoder().decode(
      after.material.source.files.find((file) => file.path === HOME_PAGE_PATH)?.bytes,
    ),
  ).toBe(starterApp);
  const restoredStatus = await runtime.status();
  expect(restoredStatus.sourceSynchronization).toEqual({ kind: "not-applicable" });
  expect(restoredStatus.diagnostics).toEqual([]);
  expectNoFolder(projectRoot);
}, 300_000);

it("starts a restart's recovery after the late ports are wired, and an agent attached at the frame waits for authoring-ready and then works", async () => {
  const selected = await fixture({ opening: true });
  await waitForServed(await startRuntime(selected), 0);
  await service!.close();
  service = undefined;

  recoveryProbe.wiredAtStart = [];
  let releaseRecovery!: () => void;
  recoveryProbe.hold = new Promise<void>((resolve) => {
    releaseRecovery = resolve;
  });
  try {
    const runtime = await startRuntime(selected);
    await waitForServed(runtime, 0);
    await expect.poll(() => recoveryProbe.wiredAtStart).toEqual([true]);
    if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
    const { readiness } = projectSessionReadinessV1(runtime.session);
    expect(readiness.observe().milestones).toMatchObject({
      "serving-ready": { state: "ready" },
      "authoring-ready": { state: "pending" },
    });

    let attachReplied = false;
    const attaching = projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    }).finally(() => {
      attachReplied = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    expect(attachReplied).toBe(false);

    releaseRecovery();
    const attached = await attaching;
    expect(attached).toMatchObject({ ok: true, result: { kind: "attachment" } });
    expect(readiness.observe().milestones["authoring-ready"].state).toBe("ready");
    expect(recoveryProbe.wiredAtStart).toEqual([true]);
    const edited = await submitSource(
      runtime,
      HOME_PAGE_PATH,
      HOME_PAGE("After attach"),
      "attached-at-frame-edit",
    );
    expect(edited.kind).toBe("accepted");
    await waitForServed(runtime, 1);
  } finally {
    releaseRecovery();
    recoveryProbe.hold = undefined;
  }
}, 300_000);

// BACKLOG #1135: closing the agent socket retires the grant but keeps its writer hold until the
// caller's detach, since a provider can outlive its socket. A caller that dies before detaching
// leaves the hold; status and the dev terminal then name it with the restart repair.
it("reports a terminal grant whose socket closed without a detach until a detach releases it", async () => {
  // Long enough for a control detach round trip under load; the production grace is 10 s.
  const GRACE_MS = 1_000;
  const selected = await fixture({ opening: true });
  const events: ProjectActivityEventV1[] = [];
  const started = await startHistorySourcedRuntime(
    selected,
    events,
    undefined,
    undefined,
    undefined,
    { undetachedAgentGraceMs: GRACE_MS },
  );
  service = started.service;
  const runtime = started.runtime;
  const controlPath = service.controlSocketPath;
  const agentPath = service.agentSocketPath;
  await waitForServed(runtime, 0);
  /** Attach over control, connect the agent socket, then close it as a dying caller does. */
  const attachAndClose = async () => {
    const attached = await projectControl(controlPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    });
    if (!attached.ok || attached.result.kind !== "attachment")
      throw new Error(JSON.stringify(attached));
    const socket = createConnection(agentPath);
    const handshake = new Promise<Buffer>((resolve, reject) => {
      socket.once("data", resolve);
      socket.once("error", reject);
    });
    socket.write(encodeProjectAgentHandshake(attached.result.attachment.credential));
    expect(decodeProjectAgentHandshakeReply(await handshake)).toMatchObject({ ok: true });
    socket.destroy();
    return attached.result.attachment;
  };
  const detach = (grant: { readonly attachmentId: string; readonly credential: string }) =>
    projectControl(controlPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "detach-agent",
      attachmentId: grant.attachmentId,
      credential: grant.credential,
    });
  const notes = () =>
    events.filter(
      (event) =>
        event.kind === "note" && event.message.startsWith("KST_AGENT_ATTACHMENT_NOT_DETACHED"),
    );
  // The caller dies: its socket closes and no detach follows.
  const { attachmentId, credential } = await attachAndClose();

  const row = {
    code: "KST_AGENT_ATTACHMENT_NOT_DETACHED",
    fault: "system",
    message: expect.stringContaining(attachmentId),
    repair: { id: "restart-service", params: { attachmentId } },
  };
  await expect
    .poll(async () => (await runtime.status()).diagnostics, { timeout: 30_000, interval: 50 })
    .toContainEqual(row);
  expect(await runtime.status()).toMatchObject({
    bindingMode: "agent-writer",
    agent: { kind: "attached", attachmentIds: [attachmentId] },
  });
  // The dev terminal prints it once, as a warning.
  expect(notes()).toEqual([
    expect.objectContaining({ component: "agent", level: "warn", detail: row }),
  ]);

  // The caller's own detach, late, still releases the hold and the row.
  expect((await detach({ attachmentId, credential })).ok).toBe(true);
  const released = await runtime.status();
  expect(released).toMatchObject({ bindingMode: "idle-hold", agent: { kind: "none" } });
  expect(released.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
    "KST_AGENT_ATTACHMENT_NOT_DETACHED",
  );

  // A caller that detaches within the grace, as `karst agent` does on exit, is never reported.
  const prompt = await attachAndClose();
  expect((await detach(prompt)).ok).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 2 * GRACE_MS));
  expect(notes()).toHaveLength(1);
  const settled = await runtime.status();
  expect(settled).toMatchObject({ bindingMode: "idle-hold", agent: { kind: "none" } });
  expect(settled.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
    "KST_AGENT_ATTACHMENT_NOT_DETACHED",
  );
}, 300_000);

/**
 * The release's export port as `karst start` injects it, with a manager stand-in that leaves the
 * staged lockfile as it is: the fixture's stand-in packages are not on a registry.
 */
function recordingExportPort(
  releasePolicy: Parameters<typeof createProjectExportPort>[0],
): ReturnType<typeof createProjectExportPort> {
  return {
    export: createProjectExporter(releasePolicy, { run: async () => ({ exitCode: 0 }) }),
    availability: createProjectExportPort(releasePolicy).availability,
  };
}

it("exports --native through the live service process's streamed control method, then by a read-only open once it stops, and ejects the head and an earlier revision without creating src/", async () => {
  // Native export preserves compiled execution; other journeys retain the project default.
  const selected = await fixture({ opening: true, defaultExecutor: "esm" });
  const projectRoot = selected.project.root;
  const releasePolicy = async () => ({
    allowBuilds: ["bufferutil", "esbuild", "utf-8-validate"],
    packages: { packages: {}, pins: [], patches: [] },
    sansFont: () => SANS_FONT_FIXTURE,
    runtimeArchive: async () => RUNTIME_ARCHIVE,
  });
  const port = recordingExportPort(releasePolicy);
  // `--karst-compatible` keeps the accepted `karst`, which must be one `karst create` writes; the
  // fixture's stand-in release is not. Both paths read the same replacement.
  const createdKarst = `0.0.0-dev.g${"0".repeat(40)}`;
  const withCreatedKarst = (history: AcceptedHistoryEjectReader): AcceptedHistoryEjectReader => ({
    currentSelector: () => history.currentSelector(),
    readCatalogRecords: (digests) => history.readCatalogRecords(digests),
    loadAcceptedRevisionMaterial: async (selector) => {
      const loaded = await history.loadAcceptedRevisionMaterial(selector);
      const source = loaded.material.source;
      return {
        ...loaded,
        material: {
          ...loaded.material,
          source: {
            ...source,
            dependencies: source.dependencies?.map((file) => {
              if (file.path !== "package.json") return file;
              const manifest = JSON.parse(new TextDecoder().decode(file.bytes));
              manifest.dependencies.karst = createdKarst;
              return { ...file, bytes: new TextEncoder().encode(JSON.stringify(manifest)) };
            }),
          },
        },
      } as typeof loaded;
    },
  });
  const runtime = await startRuntime(selected, [], undefined, {
    availability: () => port.availability(),
    export: (input) =>
      port.export(
        input.request.karstConfig === true
          ? { ...input, history: withCreatedKarst(input.history) }
          : input,
      ),
  });
  await waitForServed(runtime, 0);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const openingRevision = runtime.session.acceptedSnapshot().accepted;
  const schema =
    'import { collection } from "karst/db";\n\n' +
    'export const Tasks = collection("work-items", {\n  title: { type: "text", required: true },\n});\n';
  const edited = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Native"),
    "history-native-export",
    [{ path: "src/schema.ts", text: schema }],
  );
  if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const history = runtime.session.acceptedHistory;
  const acceptedHead = history.accepted()!;
  expect(acceptedHead.head.seq).toBe(1);
  // The accepted head is stored when the edit returns, so the export ships seq 1.

  // Deploy's list in the project's host state, holding an account's token, is not source.
  const deployToken = "cf-temporary-token-never-exported";
  await fileDeployRecordStore(projectDeployRecordsPath(projectRoot)).write([
    {
      deployId: "0b7f2d1c-0000-4000-8000-000000000000",
      deployedAt: 0,
      updatedAt: null,
      acceptedRevisionId: acceptedHead.acceptedRevisionId,
      url: "https://my-app.brisk-otter.workers.dev",
      expiresAt: 3_600_000,
      standing: "available",
      claimUrl: "https://dash.cloudflare.com/claim/abc",
      removal: { accountId: "acc", token: deployToken, workerName: "my-app", databaseIds: [] },
      migrationTag: "v1",
    },
  ]);

  const out = await mkdtemp(join(tmpdir(), "karst-history-native-"));
  try {
    const errors: string[] = [];
    const base = nodeEjectDependencies();
    const cli = (opened: () => void, ...args: string[]) =>
      runEjectCli(args, {
        ...base,
        cwd: projectRoot,
        releasePolicy,
        processRunner: { run: async () => ({ exitCode: 0 }) },
        openHistory: async (project) => {
          opened();
          const history = await base.openHistory(project);
          return args.includes("--karst-compatible")
            ? ({ ...withCreatedKarst(history), close: () => history.close() } as typeof history)
            : history;
        },
        io: { out: () => {}, error: (message) => errors.push(message) },
      });
    const live = join(out, "live");
    expect(
      await cli(
        () => {
          throw new Error("a live service process answers; history must not be opened");
        },
        live,
        "--native",
      ),
      errors.join("\n"),
    ).toBe(0);
    expect(await readFile(join(live, HOME_PAGE_PATH), "utf8")).toBe(HOME_PAGE("Native"));
    for (const entry of await readdir(live, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      expect(relative(live, path)).not.toMatch(/(?:^|\/)(?:\.karst\/state\/|deploys\.json$)/u);
      expect(await readFile(path, "latin1"), path).not.toContain(deployToken);
    }
    expect(history.accepted()?.acceptedRecordId).toBe(acceptedHead.acceptedRecordId);
    // The native tree's file contents are cli/test/eject-native.test.ts's.
    const admitted = await admitEjectV5(live);
    if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
    const accepted = await history.loadAcceptedRevision(history.accepted()!);
    if (accepted.kind !== "loaded") throw new Error(JSON.stringify(accepted));
    // The native tree derives its dependency files; it re-admits the authored source.
    expect(admitted.source.files).toEqual(accepted.material.source.files);
    expect(accepted.material.source.dependencies?.map((file) => file.path)).toContain(
      "package.json",
    );
    expect(admitted.manifest.accepted.acceptedRecordId).toBe(accepted.value.acceptedRecordId);
    expect(accepted.value.acceptedRecordId).toBe(acceptedHead.acceptedRecordId);
    const headFiles = accepted.material.source.files;
    const openingLoaded = await history.loadAcceptedRevision(openingRevision);
    if (openingLoaded.kind !== "loaded") throw new Error(JSON.stringify(openingLoaded));
    const openingFiles = openingLoaded.material.source.files;
    const compatibleLive = join(out, "compatible-live");
    expect(
      await cli(
        () => {
          throw new Error("a live service process answers; history must not be opened");
        },
        compatibleLive,
        "--native",
        "--karst-compatible",
      ),
      errors.join("\n"),
    ).toBe(0);
    expect(new Uint8Array(await readFile(join(compatibleLive, "karst.config.json")))).toEqual(
      new Uint8Array(await readFile(join(projectRoot, "karst.config.json"))),
    );
    await service!.close();
    service = undefined;

    let opened = 0;
    const stopped = join(out, "stopped");
    expect(
      await cli(
        () => {
          opened += 1;
        },
        stopped,
        "--native",
      ),
      errors.join("\n"),
    ).toBe(0);
    expect(opened).toBe(1);
    for (const path of [
      "eject.json",
      "package.json",
      ".npmrc",
      "patches/apply.mjs",
      "README.md",
      "src/app.tsx",
      "src/app.css",
      "src/router.ts",
      "src/routes/index.tsx",
      "src/schema.ts",
      "vite.config.ts",
      "tsconfig.json",
      "db/schema.ts",
      "karst-env.d.ts",
      "karst/collections.ts",
      "karst/db-schema.ts",
      "karst/db.server.ts",
      "drizzle.config.ts",
      "drizzle/20000101000000_initial/migration.sql",
      "drizzle/20000101000000_initial/snapshot.json",
    ]) {
      expect(await readFile(join(stopped, path), "utf8"), path).toBe(
        await readFile(join(live, path), "utf8"),
      );
    }

    // A `--karst-compatible` export writes the same tree whichever path answers.
    const compatibleStopped = join(out, "compatible-stopped");
    expect(
      await cli(
        () => {
          opened += 1;
        },
        compatibleStopped,
        "--native",
        "--karst-compatible",
      ),
      errors.join("\n"),
    ).toBe(0);
    expect(opened).toBe(2);
    const treeOf = async (dir: string) =>
      Object.fromEntries(
        await Promise.all(
          (await readdir(dir, { recursive: true, withFileTypes: true }))
            .filter((entry) => !entry.isDirectory())
            .map(async (entry) => {
              const path = join(entry.parentPath, entry.name);
              return [relative(dir, path), (await readFile(path)).toString("base64")] as const;
            }),
        ),
      );
    const compatibleTree = await treeOf(compatibleLive);
    expect(compatibleTree).toHaveProperty(["karst.config.json"]);
    expect(compatibleTree).toEqual(await treeOf(compatibleStopped));

    // A plain eject of the stopped project writes the accepted head's bytes, and `--revision`
    // the earlier opening revision's.
    const expectEjected = async (dir: string, files: typeof headFiles) => {
      for (const file of files) {
        expect(new Uint8Array(await readFile(join(dir, file.path)))).toEqual(file.bytes);
      }
    };
    const atHead = join(out, "head");
    expect(await cli(() => {}, atHead), errors.join("\n")).toBe(0);
    await expectEjected(atHead, headFiles);
    expect(await readFile(join(atHead, HOME_PAGE_PATH), "utf8")).toBe(HOME_PAGE("Native"));
    const atOpening = join(out, "opening");
    expect(
      await cli(
        () => {},
        atOpening,
        "--revision",
        openingRevision.acceptedRevisionId,
        "--record",
        openingRevision.acceptedRecordId,
      ),
      errors.join("\n"),
    ).toBe(0);
    await expectEjected(atOpening, openingFiles);
    expect(await readFile(join(atOpening, HOME_PAGE_PATH), "utf8")).not.toBe(HOME_PAGE("Native"));
    expectNoFolder(projectRoot);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 300_000);

it("answers export once history is recovered, before serving", async () => {
  const selected = await fixture({ opening: true, defaultExecutor: "esm" });
  const releasePolicy = async () => ({
    allowBuilds: ["bufferutil", "esbuild", "utf-8-validate"],
    packages: { packages: {}, pins: [], patches: [] },
    sansFont: () => SANS_FONT_FIXTURE,
    runtimeArchive: async () => RUNTIME_ARCHIVE,
  });
  const first = await startRuntime(selected);
  await waitForServed(first, 0);
  const head = first.session.kind === "ready" ? first.session.acceptedHistory.accepted() : null;
  if (head === null) throw new Error("the first start accepted nothing");
  await service!.close();
  service = undefined;

  // A host child that never reports readiness holds serving on restart.
  const hanging = join(selected.root, "hanging-host-child.mjs");
  await writeFile(hanging, "setInterval(() => {}, 2 ** 30);\n");
  const events: ProjectActivityEventV1[] = [];
  const boot = { opened: "pending" as "pending" | "opened" | "failed" };
  const opening = startHistorySourcedRuntime(
    selected,
    events,
    undefined,
    recordingExportPort(releasePolicy),
    undefined,
    { serverHostChildEntryPath: hanging, localProcessReadinessTimeoutMs: 3_000 },
  );
  const settledOpening = opening.then(
    (started) => {
      boot.opened = "opened";
      service = started.service;
      return started;
    },
    (error: unknown) => {
      boot.opened = "failed";
      return error;
    },
  );
  let exported: Awaited<ReturnType<typeof exportControl>> = "stopped";
  for (
    let attempt = 0;
    exported === "stopped" && boot.opened === "pending" && attempt < 2_000;
    attempt += 1
  ) {
    exported = await exportControl(selected.project, nodeDuplexChannel, { name: "app" });
    if (exported === "stopped") await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (exported === "stopped" || exported.outcome !== "exported")
    throw new Error(JSON.stringify(exported));
  expect(exported.acceptedRecordId).toBe(head.acceptedRecordId);
  expect((await admitEjectFilesV5(exported.files)).ok).toBe(true);
  // Answered before serving, while the service was still opening.
  expect(boot.opened).toBe("pending");
  expect(events.some((event) => event.kind === "serving")).toBe(false);

  const outcome = await settledOpening;
  if (boot.opened === "opened") {
    // Serving stays held (its host child never became ready), and the service answers.
    expect(await inspectControlServer(selected.project, nodeDuplexChannel)).toMatchObject({
      service: "running",
    });
  } else {
    expect(outcome).toBeInstanceOf(Error);
  }
}, 300_000);

/**
 * Accepts `app` on a history-sourced project, upgrades it under a changed admission configuration,
 * checks the upgraded head and starts it again. Returns whether the stored snapshot holds the
 * normalization and the first start's readiness work.
 */
async function upgradeHistorySourcedAndRestart(app: string) {
  const selected = await fixture({ opening: true, defaultExecutor: "esm" });
  const projectRoot = selected.project.root;
  const runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  const edited = await submitSource(runtime, HOME_PAGE_PATH, app, "history-upgrade-edit");
  if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  const predecessor = runtime.session.acceptedHistory.accepted()!;
  const previousContext = predecessor.derivationAuthority.derivationContextId;
  await service!.close();
  service = undefined;

  // A changed saved admission configuration requires readmission. Authoring settings do not
  // enter this execution identity, so vary the actual interpreter default under ESM selection.
  await writeFile(
    join(projectRoot, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
      execution: { defaultExecutor: "esm", interpreterProfile: "strict" },
    }),
  );
  const project = await validateProjectRoot(projectRoot, nodeProjectRootFileSystem);
  const lease = await acquireProjectMutationLease(project);
  try {
    await readmitProjectUnderInstalledRelease(project, lease, {
      dependencies: selected.installed,
      runtime: testRuntimeAuthority(selected.installed),
    });
  } finally {
    await lease.close();
  }
  expectNoFolder(projectRoot);

  let normalizationStored = false;
  const history = openFileAcceptedProjectHistory(
    join(project.karstDirectory, "state", "accepted-history"),
  ).history;
  try {
    expect(await history.recover()).toMatchObject({ kind: "recovered" });
    const upgraded = history.accepted()!;
    expect(upgraded.head.seq).toBe(2);
    expect(upgraded.derivationAuthority.derivationContextId).not.toBe(previousContext);
    // Identity: the upgrade prepared the head's own sources and assets, not a new tree.
    expect(upgraded.sourceManifestId).toBe(predecessor.sourceManifestId);
    expect(upgraded.projectAssetManifestId).toBe(predecessor.projectAssetManifestId);
    // A karst.config.json edit is the folder's change, though `karst upgrade` admitted it.
    expect((await history.readHistoryPage({ limit: 1 })).entries[0]?.annotation).toMatchObject({
      sequence: 2,
      origin: "folder",
      title: "Update project revision",
    });
    const loaded = await history.loadAcceptedRevision(upgraded);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(loaded.value.admissionConfiguration.interpreterProfile).toBe("strict");
    // As a start's admission, the upgrade's publication carries the generated Helm root.
    expect(loaded.material.deliveryIntent?.ecosystem?.sortedRequestedSpecifiers).toContain(
      "karst/helm",
    );
    expect(
      new TextDecoder().decode(
        loaded.material.source.files.find((file) => file.path === HOME_PAGE_PATH)?.bytes,
      ),
    ).toBe(app);
    const stored = await history.loadAnalysisSnapshot({
      acceptedRevisionId: upgraded.acceptedRevisionId,
      acceptedRecordId: upgraded.acceptedRecordId,
    });
    if (stored.kind !== "loaded") throw new Error(JSON.stringify(stored));
    normalizationStored = stored.snapshot.normalization !== undefined;
  } finally {
    await history.close();
  }

  const restarted = await startRuntime({ ...selected, project });
  await waitForServed(restarted, 2);
  if (restarted.session.kind !== "ready") throw new Error("restart has no accepted session");
  const { readiness } = projectSessionReadinessV1(restarted.session);
  await readiness.authoringReady;
  return { normalizationStored, work: readiness.observe().work };
}

it("upgrades a history-sourced project from its accepted head without a folder", async () => {
  // `className` is rewritten to `class` before parsing, so the derived project carries a rewrite.
  const { normalizationStored, work } = await upgradeHistorySourcedAndRestart(
    `export default function Home() {\n  return <main className="kept">Kept</main>;\n}\n`,
  );
  // The first start after the upgrade restores the upgraded revision's analysis snapshot,
  // normalization and its rewrite journal included.
  expect(normalizationStored).toBe(true);
  expect(work.analysisPagesRead).toBeGreaterThan(0);
  expect(work.analysisSnapshotsRejected).toBe(0);
}, 300_000);

it("a restart serves the newest acknowledged record while the head is pending, then the head; attach and accepted entities read the held head", async () => {
  // Auth is on so the startup auth statement reports the accepted entities the head gives (null:
  // "collections could not be read").
  const selected = await fixture({ opening: true, auth: { enabled: true, signup: "open" } });
  let interrupt = false;
  const faults = {
    async afterPublicationActivation() {
      if (interrupt) throw new Error("injected history-sourced delivery interruption");
    },
  };
  const start = async () => {
    const started = await startHistorySourcedRuntime(selected, [], faults, undefined, undefined, {
      deliveryRetryBaseMs: 50,
    });
    service = started.service;
    return started.runtime;
  };
  const attach = () =>
    projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    });
  const statementOf = (runtime: ProjectRuntimeState) => runtime.auth?.statement.join("\n");
  let runtime = await start();
  await waitForServed(runtime, 0);
  const prior = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Previously served"),
    "history-prior-served-edit",
  );
  if (prior.kind !== "accepted") throw new Error(JSON.stringify(prior));
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
  interrupt = true;
  // Revision 2 is accepted and its publication activated, but the interrupted delivery never
  // serves it: the edit answers after that delivery holds, with history's delivery record pending.
  const edited = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Pending"),
    "history-pending-edit",
  );
  if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
  expect(edited.delivery.sourceSynchronization).toEqual({ kind: "not-applicable" });
  const pendingSnapshot = runtime.session.acceptedSnapshot();
  const pending = await runtime.status();
  expect(pending, JSON.stringify(pending)).toMatchObject({
    sourceSynchronization: { kind: "not-applicable" },
    delivery: { kind: "held", stage: "publication-pending" },
  });
  expect(pending.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "KST_DELIVERY_PENDING",
      repair: expect.objectContaining({ id: "retry-pending-delivery" }),
    }),
  );
  await service!.close();
  service = undefined;

  // The restart's delivery of the pending head keeps failing, so promotion recovery serves
  // history's newest acknowledged record (1). The held head still counts as activated for attach
  // and accepted entities, which build its publication from history (A15).
  runtime = await start();
  await expect
    .poll(async () => (await runtime.status()).promotion, { timeout: 60_000, interval: 100 })
    .toMatchObject({ kind: "served", availability: "active", acceptedHead: { seq: 1 } });
  expect((await runtime.status()).delivery.kind).not.toBe("served");
  const held = await attach();
  if (!held.ok || held.result.kind !== "attachment") throw new Error(JSON.stringify(held));
  expect(statementOf(runtime)).toContain("no collections");
  // An attached agent writer pauses redelivery; detached, the head is served.
  expect(
    await projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "detach-agent",
      attachmentId: held.result.attachment.attachmentId,
      credential: held.result.attachment.credential,
    }),
  ).toMatchObject({ ok: true });
  interrupt = false;
  await waitForServed(runtime, 2);
  if (runtime.session.kind !== "ready")
    throw new Error("restarted runtime has no accepted session");
  expect(runtime.session.acceptedHistory.deliveryStatus()).toMatchObject({ kind: "complete" });
  const served = await runtime.status();
  expect(served.sourceSynchronization).toEqual({ kind: "not-applicable" });
  expect(runtime.session.acceptedSnapshot()).toEqual(pendingSnapshot);
  await service!.close();
  service = undefined;

  // A restart builds its record from history, and attach and accepted entities read the
  // recovered release.
  runtime = await start();
  await waitForServed(runtime, 2);
  expect(statementOf(runtime)).toContain("no collections");
  expect(await attach()).toMatchObject({ ok: true, result: { kind: "attachment" } });
  expectNoFolder(selected.project.root);
}, 300_000);

it("reopens an interpreted checkpoint from the records and units its accepted record carries", async () => {
  const selected = await fixture({ opening: true });
  let runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  const server =
    '"use server";\n"use interpreter";\nexport function readCount(): number { return 1; }\n';
  const edited = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    '"use interpreter";\n' + HOME_PAGE("Recorded units"),
    "interpreted-checkpoint",
    [{ path: "src/count.server.ts", text: server }],
  );
  expect(edited.kind, JSON.stringify(edited)).toBe("accepted");
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const accepted = runtime.session.acceptedSnapshot().accepted;
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const interpreted = loaded.material.deliveryIntent?.interpreted;
  expect(interpreted?.clientRecordId).toEqual(expect.stringMatching(/^b3:/));
  expect(interpreted?.serverRecordId).toEqual(expect.stringMatching(/^b3:/));
  const artifactIds = new Set(
    loaded.material.sidecars
      .filter((sidecar) => sidecar.kind === "artifact")
      .map((sidecar) => sidecar.id),
  );
  for (const id of [
    interpreted!.clientRecordId!,
    interpreted!.serverRecordId!,
    ...interpreted!.unitIds,
  ]) {
    expect(artifactIds.has(id), id).toBe(true);
  }
  await service!.close();
  service = undefined;

  // Serving restores from accepted history alone (no publication archive exists), and the
  // restarted service is not the process that prepared the NF records.
  expect(existsSync(join(selected.project.karstDirectory, "runtime", "artifacts"))).toBe(false);
  const counts = new Map<string, number>();
  const sink = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1),
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  const releasePolicy = async () => ({
    allowBuilds: ["bufferutil", "esbuild", "utf-8-validate"],
    packages: { packages: {}, pins: [], patches: [] },
    sansFont: () => SANS_FONT_FIXTURE,
    runtimeArchive: async () => RUNTIME_ARCHIVE,
  });
  try {
    runtime = await startRuntime(selected);
    await waitForServed(runtime, 1);
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
  // Nothing links. (The preparer's own cold recovery still re-prepares the accepted head for its
  // gate state; serving restores the publication, including server data, from the artifacts.)
  expect([...counts.keys()].filter((name) => name.startsWith("nf.link"))).toEqual([]);
  const served = await runtime.status();
  expect(served.diagnostics).toEqual([]);

  // Export (a read-only open once the service stops) reads the checkpoint's recorded material and
  // neither links nor prepares.
  await service!.close();
  service = undefined;
  const out = await mkdtemp(join(tmpdir(), "karst-interpreted-export-"));
  try {
    const exportCounts = new Map<string, number>();
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string, amount: number) =>
        exportCounts.set(name, (exportCounts.get(name) ?? 0) + amount),
      span: (name: string) => exportCounts.set(name, (exportCounts.get(name) ?? 0) + 1),
      mark: () => {},
    };
    const errors: string[] = [];
    try {
      expect(
        await runEjectCli([join(out, "app")], {
          ...nodeEjectDependencies(),
          cwd: selected.project.root,
          releasePolicy,
          io: { out: () => {}, error: (message) => errors.push(message) },
        }),
        errors.join("\n"),
      ).toBe(0);
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
    expect([...exportCounts.keys()].filter((name) => name.startsWith("nf."))).toEqual([]);
    const manifest = JSON.parse(await readFile(join(out, "app", "eject.json"), "utf8")) as {
      executionContract: { deliveryIntentBase64: string };
    };
    const exported = decodeProjectDeliveryIntentBundleV4(
      Buffer.from(manifest.executionContract.deliveryIntentBase64, "base64"),
    );
    expect(exported.interpreted).toEqual(interpreted);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
  expectNoFolder(selected.project.root);
}, 300_000);

it("prepares a streamed client preview through the real source gate without saving or publishing a revision", async () => {
  const selected = await fixture({ opening: true });
  const runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  const edited = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    '"use interpreter";\n' + HOME_PAGE("Saved preview basis"),
    "preview-basis",
  );
  expect(edited.kind, JSON.stringify(edited)).toBe("accepted");
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const before = runtime.session.acceptedSnapshot();
  const origin = new URL(runtime.browserUrl).origin;
  const carrier = ((path: string | URL | Request, init?: RequestInit) =>
    fetch(new URL(path instanceof Request ? path.url : path, origin), {
      ...init,
      headers: { ...Object.fromEntries(new Headers(init?.headers)), origin },
    })) as typeof fetch;
  const page = await carrier("/");
  const bootstrap = ownProjectBrowserBootstrapV1(
    JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())![1]!),
  );
  const browser = createProjectBrowserTransport({ bootstrap, fetch: carrier });
  const snapshot = await browser.requestSnapshot();
  await browser.postClientState(
    {
      revision: 1,
      kind: "installed",
      cursor: snapshot.cursor,
      projectId: snapshot.release.projectId,
      versionId: snapshot.release.versionId,
    },
    snapshot.release,
  );
  const headers = {
    [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
    [PROJECT_BROWSER_PROJECT_HEADER]: snapshot.release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: snapshot.release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: snapshot.release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: snapshot.release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: snapshot.release.stylesheet.digest,
  };
  const currentPreview = async () => {
    const response = await carrier(PREVIEW_PATH_V1, {
      headers: { ...headers, [INTERPRETED_HAVE_HEADER_V1]: "none" },
    });
    expect(response.status).toBe(200);
    return ownPreviewResponseV1(await response.json());
  };
  const attached = await projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  const socket = createConnection(service!.agentSocketPath);
  const handshake = new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>(
    (resolve, reject) => {
      let bytes = Buffer.alloc(0);
      socket.on("data", function read(chunk: Buffer) {
        bytes = Buffer.concat([bytes, chunk]);
        const newline = bytes.indexOf(10);
        if (newline >= 0) {
          socket.off("data", read);
          resolve(decodeProjectAgentHandshakeReply(bytes.subarray(0, newline + 1)));
        }
      });
      socket.once("error", reject);
    },
  );
  socket.write(encodeProjectAgentHandshake(attached.result.attachment.credential));
  expect(await handshake).toMatchObject({ ok: true });
  const invocationId = `ati1_b3:${"8".repeat(32)}` as const;
  const metadata = {
    ...toolInvocationMetadataV1(invocationId),
    ...toolAttachmentMetadataV1("other", "preview-private-conversation"),
  };
  const notify = (event: unknown) =>
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: {
          jsonrpc: "2.0",
          method: SOURCE_TARGET_PREVIEW_NOTIFICATION_V1,
          params: { event, _meta: metadata },
        },
      }),
    );
  try {
    expect(await currentPreview()).toEqual({ revision: 1, kind: "saved" });
    notify({ phase: "start", toolName: "apply_patch" });
    notify({
      phase: "delta",
      delta: JSON.stringify({
        target: { kind: "project" },
        basis: { kind: "project", snapshot: before },
        patch:
          "*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n-  return <main>Saved preview basis</main>;\n+  return <main>Live preview</main>;\n*** End Patch\n",
      }),
    });
    await expect
      .poll(async () => (await currentPreview()).kind, { timeout: 60_000, interval: 100 })
      .toBe("preview");
    const preview = await currentPreview();
    if (preview.kind !== "preview")
      throw new Error("runtime did not deliver its retained candidate");
    // One form, the successor message, from each side's one retained preparation.
    const successor = decodeNfSuccessorV1(preview.successor, { verify: "stored" });
    expect(successor).toMatchObject({
      projection: "client",
      basis: null,
      correspondence: null,
      binding: { kind: "preview", callId: invocationId, release: snapshot.release },
    });
    const app = successor.units.find((unit) => unit.unit.path === HOME_PAGE_PATH);
    expect(JSON.stringify(app?.node)).toContain("Live preview");
    // Prepared with the compiler-issued transport: the unit carries its authored sites.
    expect(app!.unit.sites.length).toBeGreaterThan(0);
    expect(runtime.session.acceptedSnapshot()).toEqual(before);
    expect((await browser.requestSnapshot()).release).toEqual(snapshot.release);
    notify({ phase: "cancel" });
    await expect
      .poll(async () => (await currentPreview()).kind, { timeout: 30_000, interval: 100 })
      .toBe("saved");
    expect(runtime.session.acceptedSnapshot()).toEqual(before);
    const pure = await runtime.agentComposition.surface.call(
      "apply_patch",
      {
        dryRun: true,
        target: { kind: "project" },
        basis: { kind: "project", snapshot: before },
        patch:
          "*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n-  return <main>Saved preview basis</main>;\n+  return <main>Pure proposed source</main>;\n*** End Patch\n",
      },
      {
        revision: 1,
        invocationId: `ati1_b3:${"7".repeat(32)}`,
        transport: "mcp",
        attachment: { revision: 1, client: "other", key: "preview-private-conversation" },
      },
    );
    const assessed = (pure as { structuredContent: Record<string, any> }).structuredContent;
    expect(assessed.outcome, JSON.stringify(assessed)).toBe("previewed");
    expect(assessed.assessment).toMatchObject({ revision: 2, outcome: "allow" });
    // Default configuration: a dry run computes no project impact (`authoring.previewImpact`).
    expect(assessed).not.toHaveProperty("impact");
    expect(assessed.confirmation).toEqual({ required: false });
    expect(assessed.sourcePreview.items[0].after).toContain("Pure proposed source");
    expect(runtime.session.acceptedSnapshot()).toEqual(before);
    expect(await currentPreview()).toEqual({ revision: 1, kind: "saved" });
    const readySession = runtime.session;
    await readySession.useAuthoring(async (final) => {
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: readySession.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {
          throw new Error("pure preparation must not deliver");
        },
      });
      const basis = { kind: "project" as const, snapshot: before };
      const saved = await adapter.snapshot(basis);
      const candidate = {
        target: { kind: "project" as const },
        basis,
        files: saved.files.map((file) => ({
          ...file,
          source:
            file.path === HOME_PAGE_PATH
              ? file.source.replace("Saved preview basis", "Isolated preparation lease")
              : file.source,
        })),
      };
      const first = await adapter.prepare(candidate);
      if (first.kind !== "prepared")
        throw new Error(`actual first project preparation failed: ${JSON.stringify(first)}`);
      await adapter.releasePrepared(first.plan);
      const second = await adapter.prepare(candidate);
      if (second.kind !== "prepared")
        throw new Error(`actual successor project preparation failed: ${JSON.stringify(second)}`);
      try {
        expect(first.plan).not.toEqual(second.plan);
        await adapter.releasePrepared(first.plan);
        expect(adapter.preparedCandidate(first.plan)).toBeUndefined();
        expect(adapter.preparedCandidate(second.plan)).toBeDefined();
        expect((await adapter.describePrepared!(second.plan)).assessment).toMatchObject({
          outcome: "allow",
        });
      } finally {
        await adapter.releasePrepared(first.plan);
        await adapter.releasePrepared(second.plan);
      }
    });
    expect(runtime.session.acceptedSnapshot()).toEqual(before);
  } finally {
    socket.destroy();
  }
}, 300_000);

it("refuses a dry run in a historical view as the write refuses it, and previews it back at latest", async () => {
  const selected = await fixture({ opening: true });
  // Armed for the last writes only: holds a delivery's tail after `serving`.
  let tailHeld: Promise<void> | undefined;
  const events: ProjectActivityEventV1[] = [];
  const runtime = await startRuntime(selected, events, {
    afterPromotion: () => tailHeld ?? Promise.resolve(),
  });
  await waitForServed(runtime, 0);
  const earlierEdit = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Earlier"),
    "dry-run-earlier",
  );
  expect(earlierEdit.kind, JSON.stringify(earlierEdit)).toBe("accepted");
  await waitForServed(runtime, 1);
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const earlier = runtime.session.acceptedHistory.accepted()!;
  const laterEdit = await submitSource(
    runtime,
    HOME_PAGE_PATH,
    HOME_PAGE("Later"),
    "dry-run-later",
  );
  expect(laterEdit.kind, JSON.stringify(laterEdit)).toBe("accepted");
  await waitForServed(runtime, 2);
  const head = runtime.session.acceptedSnapshot();
  let digit = 0;
  const call = async (name: string, args: Record<string, unknown>) => {
    digit += 1;
    const reply = await runtime.agentComposition.surface.call(name, args, {
      revision: 1,
      invocationId: `ati1_b3:${digit.toString(16).padStart(32, "d")}`,
      transport: "mcp",
      attachment: { revision: 1, client: "other", key: "dry-run-history" },
    });
    return (reply as { structuredContent: Record<string, any> }).structuredContent;
  };
  const patch =
    "*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n-  return <main>Later</main>;\n+  return <main>Dry run</main>;\n*** End Patch\n";
  const view = async (target: unknown) => {
    const viewed = await projectControl(service!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "history",
      request: { kind: "view_revision", operationId: `dry-run-view-${digit}`, target },
    } as ProjectControlRequest);
    expect(viewed, JSON.stringify(viewed)).toMatchObject({
      ok: true,
      result: { result: { outcome: "served" } },
    });
  };
  const historical = {
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_HISTORY_STATE_CONFLICT",
        repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
      },
    ],
  };
  await view({
    kind: "revision",
    selector: {
      acceptedRevisionId: earlier.acceptedRevisionId,
      acceptedRecordId: earlier.acceptedRecordId,
    },
  });
  expect(await call("apply_patch", { dryRun: true, patch })).toMatchObject(historical);
  expect(await call("apply_patch", { patch })).toMatchObject(historical);
  await view({ kind: "latest" });
  expect(await call("apply_patch", { dryRun: true, patch })).toMatchObject({
    outcome: "previewed",
    assessment: { outcome: "allow" },
  });
  expect(runtime.session.acceptedSnapshot()).toEqual(head);
  const holdTail = () => {
    let release!: () => void;
    tailHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      tailHeld = undefined;
      release();
    };
  };
  const settledWithin = async (pending: Promise<unknown>, ms: number) => {
    let settled = false;
    void pending.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
    return settled;
  };
  let releaseTail = holdTail();
  // The write answers at `serving`, before its tail completes the delivery.
  expect(await call("apply_patch", { patch })).toMatchObject({ status: "saved" });
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const answered = runtime.session.acceptedHistory.accepted()!;
  expect(answered.head.seq).toBe(3);
  expect(runtime.session.acceptedHistory.deliveryStatus()).toMatchObject({
    kind: "pending",
    accepted: { head: { seq: 3 } },
  });
  // The tail is no stalled delivery: status reports no KST_DELIVERY_PENDING.
  expect((await runtime.status()).diagnostics.map(({ code }) => code)).not.toContain(
    "KST_DELIVERY_PENDING",
  );
  // A restore commits only after that tail: it never supersedes the served revision mid-delivery.
  const restore = projectControl(service!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: {
      kind: "restore_revision",
      operationId: "restore-during-tail",
      target: {
        kind: "revision",
        selector: {
          acceptedRevisionId: earlier.acceptedRevisionId,
          acceptedRecordId: earlier.acceptedRecordId,
        },
      },
    },
  } as ProjectControlRequest);
  expect(await settledWithin(restore, 200)).toBe(false);
  expect(runtime.session.acceptedHistory.accepted()).toEqual(answered);
  releaseTail();
  expect(await restore, JSON.stringify(await restore)).toMatchObject({
    ok: true,
    result: { result: { value: { outcome: "accepted" } } },
  });
  expect(runtime.session.acceptedHistory.accepted()!.head.seq).toBe(4);
  expect(
    events.filter(
      (event) =>
        event.kind === "delivery-held" && event.acceptedRecordId === answered.acceptedRecordId,
    ),
  ).toEqual([]);
  await waitForServed(runtime, 4);
  // Close drains an answered tail before accepted history closes: the delivery is acknowledged.
  releaseTail = holdTail();
  const closingPatch =
    "*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n-  return <main>Earlier</main>;\n+  return <main>Closing</main>;\n*** End Patch\n";
  const closingWrite = await call("apply_patch", {
    target: { kind: "project" },
    basis: { kind: "project", snapshot: runtime.session.acceptedSnapshot() },
    patch: closingPatch,
  });
  expect(closingWrite, JSON.stringify(closingWrite)).toMatchObject({ status: "saved" });
  const closing = service!.close();
  service = undefined;
  expect(await settledWithin(closing, 200)).toBe(false);
  releaseTail();
  await closing;
  // Promotion records live in the running service only.
  expect(await inspectStoppedProject(selected.project)).toMatchObject({
    delivery: { kind: "served", acceptedHead: { seq: 5 } },
    promotion: { kind: "unavailable", reason: "not-composed" },
  });
}, 300_000);

it("starts with one warning when confirmations are on and effects analysis is off", async () => {
  const warns = (events: readonly ProjectActivityEventV1[]) =>
    events.filter(
      (event) =>
        event.kind === "note" &&
        event.component === "verification" &&
        event.message.includes("external-auth-effect-widening"),
    );
  const off = await fixture({ opening: true, confirmations: true, effectsAnalysis: false });
  const events: ProjectActivityEventV1[] = [];
  await startRuntime(off, events);
  expect(warns(events)).toHaveLength(1);
  await service!.close();
  service = undefined;
  await rm(off.root, { recursive: true, force: true });

  const on = await fixture({ opening: true, confirmations: true });
  const onEvents: ProjectActivityEventV1[] = [];
  await startRuntime(on, onEvents);
  expect(warns(onEvents)).toHaveLength(0);
});

it("answers the browser feed with the coded boot hold and serves normally after a restart", async () => {
  const selected = await fixture({ opening: true });
  const held = Object.assign(new Error("injected lifecycle hold"), {
    code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    fault: "system" as const,
    repair: { id: "report-system-fault", params: { component: "boot-hold-test" } },
  });
  let runtime = await startRuntime(selected, [], {
    async afterLifecycleActivation() {
      throw held;
    },
  });
  const feed = async (current: ProjectRuntimeState) => {
    const origin = new URL(current.browserUrl).origin;
    const carrier = ((path: string | URL | Request, init?: RequestInit) =>
      fetch(new URL(path instanceof Request ? path.url : path, origin), {
        ...init,
        headers: { ...Object.fromEntries(new Headers(init?.headers)), origin },
      })) as typeof fetch;
    const bootstrap = ownProjectBrowserBootstrapV1(
      JSON.parse(
        /data-project-bootstrap>([^<]+)<\/script>/.exec(await (await carrier("/")).text())![1]!,
      ),
    );
    return carrier(bootstrap.paths.events, {
      headers: {
        accept: "text/event-stream",
        [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId,
      },
    });
  };
  await expect
    .poll(
      async () => {
        const response = await feed(runtime);
        return response.status === 503 &&
          response.headers.get("content-type")?.startsWith("application/json") === true
          ? ownProjectBrowserBootHoldV1(await response.json())
          : await response.text();
      },
      { timeout: 120_000, interval: 250 },
    )
    .toEqual({
      revision: 2,
      kind: "boot-held",
      stage: "promotion-pending",
      diagnostic: {
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message: "injected lifecycle hold",
        repair: { id: "report-system-fault", params: { component: "boot-hold-test" } },
      },
    });
  await service!.close();
  service = undefined;

  // The fault ends with this process; the next start serves, so the page's feed opens.
  runtime = await startRuntime(selected);
  await waitForServed(runtime, 0);
  const served = await feed(runtime);
  expect(served.status).toBe(200);
  await served.body?.cancel();
}, 300_000);

it("tells the browser gateway its late ports are bound at the control binding, and when the open fails", async () => {
  const selected = await fixture({ opening: true });
  // The open fails after the gateway serves and before Helm and the control handler bind: Helm's
  // launch throws when the runtime reads it.
  const failingOpen = () =>
    startHistorySourcedRuntime(selected, [], undefined, undefined, undefined, {
      helmLaunch: {
        get stopGraceMs(): number {
          throw new Error("injected helm launch failure");
        },
      },
    });
  // Rejects with the injected failure as its cause. An open whose rollback fails too also rejects,
  // but keeps the mutation lease and leaves .karst/claims read-only; it must not pass as this one.
  const expectInjectedFailure = async (): Promise<void> => {
    const error: unknown = await failingOpen().then(
      () => undefined,
      (rejected: unknown) => rejected,
    );
    const cause = error instanceof Error ? error.cause : undefined;
    expect(cause instanceof Error ? cause.message : cause, inspect(error, { depth: 8 })).toBe(
      "injected helm launch failure",
    );
  };
  const failing = gatewayOpenings.length;
  await expectInjectedFailure();
  expect(gatewayOpenings.length).toBe(failing + 1);
  expect(gatewayOpenings[failing]!.wired).toMatchObject({ helm: false });

  const opening = gatewayOpenings.length;
  await startRuntime(selected);
  expect(gatewayOpenings.length).toBe(opening + 1);
  // Settled once the open bound its ports, not before.
  expect(gatewayOpenings[opening]!.wired).toEqual({ helm: true, program: true });

  // A restart failing the same way has recovery waiting on those ports: the open still rejects.
  await service!.close();
  service = undefined;
  const failingRestart = gatewayOpenings.length;
  await expectInjectedFailure();
  expect(gatewayOpenings[failingRestart]!.wired).toMatchObject({ helm: false });
}, 300_000);

// ---------------------------------------------------------------------------------------------
// Schema revisions on the interpreted server (docs/specs/execution.md#in-place-interpreted-server-update).

/** A collection and server functions over it; the component's direct calls give each a reference. */
function collectionProbe(collection: string, label: string, field: string) {
  const name = label[0]!.toUpperCase() + label.slice(1);
  return [
    {
      path: `src/${label}-schema.ts`,
      text: `import { collection } from "karst/db";\nexport const ${name} = collection("${collection}", { ${field}: { type: "text", required: true } });\n`,
    },
    {
      path: `src/${name}Probe.tsx`,
      text: `import { create, find } from "karst/db";
export async function add${name}(value: string): Promise<string> {
  "use server";
  await create({ collection: "${collection}", data: { ${field}: value }, select: { id: true } });
  return value;
}
export async function list${name}(): Promise<string> {
  "use server";
  const rows = await find({ collection: "${collection}", select: { ${field}: true }, limit: null });
  return JSON.stringify(rows.map((row) => row.${field}));
}
export default function ${name}Probe() {
  return <button onClick={async () => { await add${name}("probe"); await list${name}(); }}>${label}</button>;
}
`,
    },
  ];
}

/** Calls server function `name` of the served release through the browser gateway, as a page does. */
async function callServer(
  runtime: ProjectRuntimeState,
  name: string,
  args: readonly unknown[] = [],
): Promise<unknown> {
  const session = runtime.session;
  if (session.kind !== "ready") throw new Error("No project session");
  const loaded = await session.acceptedHistory.loadAcceptedRevision(
    session.acceptedSnapshot().accepted,
  );
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const file = publication.material.files.find((row) => row.role === "server-artifact");
  if (file === undefined) throw new Error("No server artifact");
  const artifact = acceptedServerArtifactOfPublishedFile(file, publication.material.files);
  const reference = decodeNativeSolidDataOperations(
    artifact.nativeSolidDataOperations!,
  ).serverReferences.find((row) => row.transport === "operation" && row.exportName === name);
  if (reference === undefined) throw new Error(`No server reference ${name}`);
  // A newly served release forgets the gateway's clients, so each call bootstraps one.
  const client = await browserClient(runtime.browserUrl);
  const encoded = encodeTransportTuple(args);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const response = await fetch(
    new URL(`/_server/data/${encodeURIComponent(reference.serverReferenceId)}`, runtime.browserUrl),
    {
      method: "POST",
      headers: {
        origin: new URL(runtime.browserUrl).origin,
        [PROJECT_BROWSER_CLIENT_HEADER]: client.clientId,
        ...releaseHeaders(client.current),
        "content-type": "application/json",
        "x-server-function-format": "8",
        "x-server-function-instance": "server-function:1",
      },
      body: encoded.encoded.slice(encoded.encoded.indexOf("\n") + 1),
    },
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  return JSON.parse(body);
}

describe("schema revisions on the interpreted server", () => {
  it("a save adding a collection and its module swaps the running Worker's schema in place; a failed shape commit, a cold restart and a restore of the revision before it serve the same rows", async () => {
    const child = await observeChildWorkCounters("server-host.");
    try {
      const selected = await fixture({
        opening: true,
        defaultExecutor: { client: "interpreter", server: "interpreter" },
      });
      const start = () =>
        startHistorySourcedRuntime(selected, [], undefined, undefined, undefined, {
          deliveryRetryBaseMs: 50,
        }).then((started) => {
          service = started.service;
          return started.runtime;
        });
      let runtime = await start();
      await waitForServed(runtime, 0);
      const settled = async () => {
        for (;;) {
          const before = JSON.stringify(await child.counts());
          await new Promise((resolve) => setTimeout(resolve, 300));
          const after = await child.counts();
          if (JSON.stringify(after) === before) return after;
        }
      };
      const delta = async (base: Record<string, number>) =>
        Object.fromEntries(
          Object.entries(await settled())
            .map(([name, value]) => [name, value - (base[name] ?? 0)] as const)
            .filter(
              ([name, value]) =>
                value !== 0 &&
                (name.startsWith("server-host.schema-update.") ||
                  name.startsWith("server-host.early.") ||
                  name === "server-host.interpreted-update" ||
                  name === "server-host.interpreted-update.state-reset"),
            ),
        );
      const installs = async () =>
        (await child.marks("server-host.worker-install")).map(
          (mark) => `${String(mark["process"])}:${String(mark["disposition"])}`,
        );
      const save = async (
        seq: number,
        files: { readonly path: string; readonly text: string }[],
      ) => {
        const saved = await submitSource(
          runtime,
          HOME_PAGE_PATH,
          HOME_PAGE(`Rev ${String(seq)}`),
          `schema-revision-${seq}`,
          files,
        );
        expect(saved.kind, JSON.stringify(saved)).toBe("accepted");
        return saved;
      };

      // An interpreted server with no collection, then the project's first collection: the
      // starter's host attaches the database at the first save and serves both.
      const starter = await installs();
      await save(1, [
        {
          path: "src/hello.ts",
          text: 'export async function hello() { "use server"; return 1; }\n',
        },
      ]);
      await waitForServed(runtime, 1);
      await save(2, collectionProbe("tasks", "tasks", "title"));
      await waitForServed(runtime, 2);
      const saved = await installs();
      const [first, second] = saved.slice(-2);
      const host = second!.split(":")[0]!;
      expect(new Set([...starter, ...saved].map((install) => install.split(":")[0]))).toEqual(
        new Set([host]),
      );
      expect(first!.split(":")[0]).toBe(host);
      expect(await callServer(runtime, "addTasks", ["first"])).toBe("first");
      if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted session");
      const beforeE1 = runtime.session.acceptedSnapshot().accepted;

      // Stage 0's E1: a second collection and the module that uses it. The early update and the
      // schema revision apply in place in the running Worker: no new Worker, no KST_SERVER_STATE_RESET.
      let base = await settled();
      await save(3, collectionProbe("notes", "notes", "body"));
      await waitForServed(runtime, 3);
      expect(await delta(base)).toEqual({
        "server-host.early.prepared": 1,
        "server-host.early.adopted": 1,
        "server-host.early.slot.prepared": 1,
        "server-host.early.slot.adopted": 1,
        "server-host.interpreted-update": 1,
        "server-host.schema-update.prepared": 1,
        "server-host.schema-update.applied": 1,
      });
      expect((await installs()).at(-1)).toBe(`${host}:updated`);
      expect(await callServer(runtime, "addNotes", ["n1"])).toBe("n1");
      expect(await callServer(runtime, "listNotes")).toBe(JSON.stringify(["n1"]));
      expect(await callServer(runtime, "listTasks")).toBe(JSON.stringify(["first"]));

      // A save whose shape commit fails leaves the running Worker serving its schema: the trigger
      // refuses the activation row the commit writes in its DDL transaction.
      // The busy timeout waits out a retry's DDL transaction, which holds the write lock.
      const sqlite = new DatabaseSync(join(selected.root, ".karst/runtime/sqlite"), {
        timeout: 10_000,
      });
      try {
        sqlite.exec(
          "CREATE TRIGGER test_refuse_activation BEFORE INSERT ON karst_version_activations BEGIN SELECT RAISE(ABORT, 'test refusal'); END",
        );
        base = await settled();
        await save(4, collectionProbe("tags", "tags", "name"));
        // The host discards the prepared revision when the commit fails; each retry prepares anew.
        await expect
          .poll(async () => (await delta(base))["server-host.schema-update.discarded"] ?? 0, {
            timeout: 30_000,
          })
          .toBeGreaterThan(0);
        expect((await runtime.status()).delivery).not.toMatchObject({
          kind: "served",
          acceptedHead: { seq: 4 },
        });
        expect(await callServer(runtime, "listNotes")).toBe(JSON.stringify(["n1"]));
        const tables = (
          sqlite.prepare("select name from sqlite_master where type = 'table'").all() as {
            name: string;
          }[]
        ).map((row) => row.name);
        expect(tables).toEqual(expect.arrayContaining(["tasks", "notes"]));
        expect(tables).not.toContain("tags");
        expect((await delta(base))["server-host.schema-update.applied"] ?? 0).toBe(0);
        sqlite.exec("DROP TRIGGER test_refuse_activation");
      } finally {
        sqlite.close();
      }
      // The retried delivery swaps it in as the Worker's next schema revision.
      await waitForServed(runtime, 4);
      expect((await delta(base))["server-host.schema-update.applied"]).toBe(1);
      expect((await installs()).at(-1)).toBe(`${host}:updated`);
      expect(await callServer(runtime, "addTags", ["t1"])).toBe("t1");
      expect(await callServer(runtime, "listNotes")).toBe(JSON.stringify(["n1"]));

      // A cold restart boots the head from history in a new Worker: the same rows and entries.
      await service!.close();
      service = undefined;
      runtime = await start();
      await waitForServed(runtime, 4);
      expect(await callServer(runtime, "listTasks")).toBe(JSON.stringify(["first"]));
      expect(await callServer(runtime, "listNotes")).toBe(JSON.stringify(["n1"]));
      expect(await callServer(runtime, "listTags")).toBe(JSON.stringify(["t1"]));

      // A restore of the revision before E1 is a successor whose schema drops two collections.
      base = await settled();
      const before = (await installs()).length;
      const restored = await projectControl(service!.controlSocketPath, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "history",
        request: {
          kind: "restore_revision",
          operationId: "restore-before-e1",
          target: {
            kind: "revision",
            selector: {
              acceptedRevisionId: beforeE1.acceptedRevisionId,
              acceptedRecordId: beforeE1.acceptedRecordId,
            },
          },
        },
      });
      expect(restored, JSON.stringify(restored)).toMatchObject({
        ok: true,
        result: { kind: "history", result: { outcome: "served", value: { outcome: "accepted" } } },
      });
      await waitForServed(runtime, 5);
      // Recorded: the restore applies in place as a schema revision.
      expect(await delta(base)).toMatchObject({ "server-host.schema-update.applied": 1 });
      expect((await installs()).slice(before)).toEqual([expect.stringMatching(/:updated$/u)]);
      expect(await callServer(runtime, "listTasks")).toBe(JSON.stringify(["first"]));
    } finally {
      await service?.close();
      service = undefined;
      await child.close();
    }
  }, 300_000);
});

/** A dry run of a one-line page change against the accepted head, as the agent sends it. */
async function dryRunPageChange(runtime: ProjectRuntimeState, from: string, to: string) {
  if (runtime.session.kind !== "ready") throw new Error("runtime has no accepted source owner");
  const reply = await runtime.agentComposition.surface.call(
    "apply_patch",
    {
      dryRun: true,
      target: { kind: "project" },
      basis: { kind: "project", snapshot: runtime.session.acceptedSnapshot() },
      patch: `*** Begin Patch\n*** Update File: ${HOME_PAGE_PATH}\n@@\n-  return <main>${from}</main>;\n+  return <main>${to}</main>;\n*** End Patch\n`,
    },
    {
      revision: 1,
      invocationId: `ati1_b3:${"9".repeat(32)}`,
      transport: "mcp",
      attachment: { revision: 1, client: "other", key: "dry-run-impact" },
    },
  );
  return (reply as { structuredContent: Record<string, any> }).structuredContent;
}

describe("a dry run's project impact (authoring.previewImpact)", () => {
  it("is off by default: a dry run runs no impact producer, past a module whose impact analysis refuses", async () => {
    const selected = await fixture({ opening: true });
    const runtime = await startRuntime(selected);
    await waitForServed(runtime, 0);
    // The gate admits this board; preview impact's ordinary analysis of it refuses its top-level
    // loop pushing into a module array (unsupported-member-write).
    const saved = await submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("Board"), "board", [
      {
        path: "src/chess/logic.ts",
        text: 'export const FILES = ["A", "B", "C", "D", "E", "F", "G", "H"];\nexport const fileIdx = (sq: string) => FILES.indexOf(sq[0]!);\n',
      },
      {
        path: "src/chess/board.tsx",
        text: [
          'import { For } from "solid-js";',
          'import { FILES } from "./logic";',
          "const SQUARES: string[] = [];",
          "for (let r = 8; r >= 1; r--) for (const f of FILES) SQUARES.push(`${f}${r}`);",
          "export function Board() {",
          "  return <ol><For each={SQUARES}>{(square) => <li>{square}</li>}</For></ol>;",
          "}",
          "",
        ].join("\n"),
      },
    ]);
    expect(saved.kind, JSON.stringify(saved)).toBe("accepted");
    await waitForServed(runtime, 1);
    impactProducers.effects = 0;
    impactProducers.reports = 0;
    const previewed = await dryRunPageChange(runtime, "Board", "Unrelated change");
    expect(previewed.outcome, JSON.stringify(previewed)).toBe("previewed");
    expect(previewed).not.toHaveProperty("impact");
    expect(impactProducers).toEqual({ effects: 0, reports: 0 });
  }, 300_000);

  it("on, a dry run serves the impact of both sides", async () => {
    const selected = await fixture({ opening: true, previewImpact: true });
    const runtime = await startRuntime(selected);
    await waitForServed(runtime, 0);
    const saved = await submitSource(runtime, HOME_PAGE_PATH, HOME_PAGE("Impact"), "impact");
    expect(saved.kind, JSON.stringify(saved)).toBe("accepted");
    await waitForServed(runtime, 1);
    impactProducers.effects = 0;
    impactProducers.reports = 0;
    const previewed = await dryRunPageChange(runtime, "Impact", "Impact changed");
    expect(previewed.outcome, JSON.stringify(previewed)).toBe("previewed");
    expect(previewed.impact).toBeDefined();
    expect(impactProducers).toEqual({ effects: 2, reports: 2 });
  }, 300_000);
});
