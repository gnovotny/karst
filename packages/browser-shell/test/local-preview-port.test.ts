// The shell's local preview port over a scripted client library: the library keeps the runtime's
// preview slot rules (one preview, owned by `agent` or `local`; a local install replaces the local
// candidate and refuses under an agent preview; every abort tells the owner why, from a microtask;
// a release's notification follows in a later microtask, as the shell's is), so the port's
// cadence, failure, reconcile and style behavior is exercised without an interpreter. The runtime
// call itself is tested over the real interpreter in
// `client-compiler/test/application-client-runtime.test.ts`.
import { describe, expect, it, vi } from "vitest";
import type { AuthoredSiteRef, ClientRevisionBootDiagnostic } from "@karst/atlas";
import {
  LOCAL_PREVIEW_PORT_KEY,
  type LocalPreviewEventV1,
  type LocalPreviewPortV1,
} from "@karst/client-runtime/local-preview-port";
import type {
  LocalCandidateInputV1,
  LocalCandidateResultV1,
} from "@karst/client-runtime/application-client";
import type { LocalLiteralSlotV1, LocalLiteralValueV1 } from "@karst/nf-core";
import { createLocalPreviewPortV1 } from "../src/local-preview-port";
import { createLocalPreviewStylesV1 } from "../src/local-preview-styles";
import { createProgramStyleRegistry } from "../src/program-style-registry";
import { entry, index, payload, Sheet } from "./program-style-fixtures";

const MODULE = "src/App.tsx";
const SITE: AuthoredSiteRef = {
  container: {
    kind: "declaration",
    declaration: { scope: "module", modulePath: MODULE, localName: "App" },
  },
  siteId: "s1",
} as unknown as AuthoredSiteRef;
const TEXT_SLOT: LocalLiteralSlotV1 = {
  target: { kind: "text" },
  kind: "text",
  moduleId: "b3:m-saved",
  unitId: "u0",
  path: [0, 1],
};
const CLASS_SLOT: LocalLiteralSlotV1 = {
  ...TEXT_SLOT,
  target: { kind: "attribute", name: "class" },
  kind: "string",
};
const text = (value: string): LocalLiteralValueV1 => ({ kind: "text", text: value });
/** The module id a unit holding `value` has: the candidate's and an equal save's agree. */
const moduleIdOf = (value: LocalLiteralValueV1): string =>
  `b3:m-${value.kind}-${value.kind === "number" ? value.number : value.kind === "boolean" ? value.boolean : value.text}`;
const served = (versionId: string, clientImageId: string) => ({
  versionId: versionId as `b3:${string}`,
  clientImageId: clientImageId as `b3:${string}`,
  serverCursor: { epoch: "e", seq: 1 },
});

/** The scripted client library and the page it runs. */
function runtime() {
  const store = {};
  let preview:
    | {
        readonly owner: "agent" | "local";
        readonly value?: LocalLiteralValueV1;
        readonly onAbort?: (reason: never) => void;
      }
    | undefined;
  const page = {
    versionId: "b3:v0" as `b3:${string}`,
    imageId: "b3:i0",
    /** No image is exactly installed (a live patch in flight). */
    imageGone: false,
    record: "rec-0" as string | null,
    unit: { unitId: "u0", moduleId: "b3:m-saved" } as
      | { readonly unitId: string; readonly moduleId: string }
      | undefined,
  };
  const installs: LocalLiteralValueV1[] = [];
  const abort = (reason: string): void => {
    const open = preview;
    preview = undefined;
    const listener = open?.onAbort;
    if (listener !== undefined) queueMicrotask(() => listener(reason as never));
  };
  const library = {
    installedClientImagePort: {
      current: () =>
        page.imageGone
          ? undefined
          : { releaseImageId: page.imageId, installation: { _$clientStore: store } },
    },
    interpretedRecordOf: () => page.record,
    previewLocalCandidateV1(_store: unknown, input: LocalCandidateInputV1): LocalCandidateResultV1 {
      if (preview?.owner === "agent")
        return { kind: "refused", reason: "agent-preview", detail: "an agent preview is open" };
      abort("replaced");
      if (page.unit?.unitId !== input.slot.unitId)
        return { kind: "refused", reason: "stale-unit", detail: "another unit runs" };
      const value = input.value;
      if (value.kind === "text" && value.text === "")
        return { kind: "refused", reason: "builder", detail: "empty text" };
      if (value.kind === "text" && value.text === "unsupported")
        return {
          kind: "unsupported",
          diagnostic: {
            code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
            fault: "system",
            reason: "module-statement-changed",
            repair: {
              id: "readmit-program",
              params: { reason: "module-statement-changed", detail: "a statement changed" },
            },
          },
        };
      if (value.kind === "text" && value.text === "throws")
        throw Object.assign(new Error("App re-run threw"), {
          code: "KST_APP_CLIENT_UPDATE_FAILED",
          fault: "user",
          repairId: "fix-client-update",
          params: { reason: "component-failed", detail: "App re-run threw" },
        });
      installs.push(value);
      preview = { owner: "local", value, onAbort: input.onAbort };
      return { kind: "installed", moduleId: moduleIdOf(value) };
    },
    endLocalCandidateV1: () => {
      if (preview?.owner === "local") abort("ended");
    },
    runningUnitV1: (_store: unknown, modulePath: string) =>
      modulePath === MODULE ? page.unit : undefined,
  };
  let releases = 0;
  return {
    library,
    page,
    installs,
    /** What the page shows: the local candidate's value, or the saved record. */
    shown: (): LocalLiteralValueV1 | "saved" | "agent" =>
      preview === undefined ? "saved" : preview.owner === "agent" ? "agent" : preview.value!,
    agentPreview() {
      abort(preview?.owner === "local" ? "agent-preview" : "replaced");
      preview = { owner: "agent" };
    },
    /** A release installs: it aborts any preview and runs `moduleId` at `MODULE` (none: no unit). */
    release(versionId: string, imageId: string, moduleId: string | undefined) {
      abort("release");
      releases += 1;
      page.versionId = versionId as `b3:${string}`;
      page.imageId = imageId;
      page.unit = moduleId === undefined ? undefined : { unitId: `u${releases}`, moduleId };
    },
  };
}

function setup(
  options: {
    readonly styles?: Parameters<typeof createLocalPreviewPortV1>[0]["styles"];
    readonly pending?: readonly Node[];
  } = {},
) {
  const rt = runtime();
  const frames: (() => void)[] = [];
  const changes: unknown[] = [];
  const reports: ClientRevisionBootDiagnostic[] = [];
  const target: Record<symbol, unknown> = {};
  const observed: AuthoredSiteRef[] = [];
  const controller = createLocalPreviewPortV1({
    frame: (callback) => {
      frames.push(callback);
      return () => {
        const at = frames.indexOf(callback);
        if (at >= 0) frames.splice(at, 1);
      };
    },
    versionId: () => rt.page.versionId,
    change: (change) => changes.push(change),
    ...(options.styles === undefined ? {} : { styles: options.styles }),
    observation: () => ({
      pendingNodes: (site) => {
        observed.push(site);
        return options.pending ?? [];
      },
    }),
    report: (diagnostic) => reports.push(diagnostic),
    stopped: (error) => {
      throw error;
    },
    target,
  });
  const unbind = controller.bindLibrary(rt.library);
  const port = target[LOCAL_PREVIEW_PORT_KEY] as LocalPreviewPortV1;
  const events: LocalPreviewEventV1[] = [];
  port.subscribe((event) => events.push(event));
  const frame = (): void => {
    for (const run of frames.splice(0)) run();
  };
  /** A release installs: its abort reaches the port from a microtask, its notification from a later one. */
  const released = async (versionId: string, imageId: string, moduleId: string | undefined) => {
    rt.release(versionId, imageId, moduleId);
    queueMicrotask(() => controller.releaseInstalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    rt,
    controller,
    unbind,
    port,
    target,
    frames,
    frame,
    changes,
    reports,
    events,
    observed,
    released,
  };
}
const kinds = (events: readonly LocalPreviewEventV1[]) =>
  events.map((event) => (event.kind === "ended" ? `ended:${event.reason}` : event.kind));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("local preview port: presence", () => {
  it("is installed only while the page runs an application NF record", () => {
    const rt = runtime();
    rt.page.record = null;
    const target: Record<symbol, unknown> = {};
    const controller = createLocalPreviewPortV1({
      frame: () => () => undefined,
      versionId: () => rt.page.versionId,
      observation: () => undefined,
      stopped: () => undefined,
      target,
    });
    // A library without the local candidate entry points binds nothing.
    const { previewLocalCandidateV1: _omitted, ...older } = rt.library;
    controller.bindLibrary(older);
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
    // A compiled page (no interpreted record) has no port; its first interpreted release adds it.
    const unbind = controller.bindLibrary(rt.library);
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
    rt.page.record = "rec-1";
    controller.releaseInstalled();
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBe(controller.port);
    rt.page.record = null;
    controller.releaseInstalled();
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
    rt.page.record = "rec-2";
    controller.releaseInstalled();
    unbind();
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
  });
});

describe("local preview port: install", () => {
  it("installs the values of one frame once, with the last, bracketed as a DOM change", () => {
    const { rt, port, frame, changes, events } = setup();
    expect(port.open(TEXT_SLOT, MODULE)).toEqual({ opened: true });
    port.value(text("Q"));
    port.value(text("Qu"));
    port.value(text("Qua"));
    expect(rt.installs).toEqual([]);
    frame();
    expect(rt.installs).toEqual([text("Qua")]);
    expect(rt.shown()).toEqual(text("Qua"));
    expect(changes).toEqual([{ phase: "begin" }, { phase: "end", committed: true }]);
    expect(events).toEqual([{ kind: "installed", moduleId: moduleIdOf(text("Qua")) }]);
    // A frame whose latest value is the one shown installs nothing.
    port.value(text("Quar"));
    port.value(text("Qua"));
    frame();
    expect(rt.installs).toHaveLength(1);
  });

  it("ends the candidate for no value and for a refused value, then opens a new one", () => {
    const { rt, port, frame, events } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    port.value(null);
    frame();
    expect(rt.shown()).toBe("saved");
    port.value(text("B"));
    frame();
    port.value(text(""));
    frame();
    expect(rt.shown()).toBe("saved");
    port.value(text("C"));
    frame();
    expect(rt.shown()).toEqual(text("C"));
    expect(events).toEqual([
      { kind: "installed", moduleId: moduleIdOf(text("A")) },
      { kind: "ended", reason: "no-value" },
      { kind: "installed", moduleId: moduleIdOf(text("B")) },
      { kind: "ended", reason: "refused", refusal: { reason: "builder", detail: "empty text" } },
      { kind: "installed", moduleId: moduleIdOf(text("C")) },
    ]);
  });

  it("an install that throws and one refused KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE fail, show the saved page and keep the session", () => {
    const { rt, port, frame, events, changes } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    port.value(text("unsupported"));
    frame();
    expect(rt.shown()).toBe("saved");
    port.value(text("throws"));
    frame();
    expect(rt.shown()).toBe("saved");
    port.value(text("B"));
    frame();
    expect(rt.shown()).toEqual(text("B"));
    expect(events.map((event) => event.kind)).toEqual([
      "installed",
      "failed",
      "failed",
      "installed",
    ]);
    expect(events[1]).toEqual({
      kind: "failed",
      diagnostic: {
        code: "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE",
        fault: "system",
        repairId: "readmit-program",
        message:
          "KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE module-statement-changed: a statement changed",
        params: { reason: "module-statement-changed", detail: "a statement changed" },
      },
    });
    expect(events[2]).toMatchObject({
      kind: "failed",
      diagnostic: {
        code: "KST_APP_CLIENT_UPDATE_FAILED",
        fault: "user",
        repairId: "fix-client-update",
      },
    });
    // The throwing install still closed its bracket, uncommitted.
    expect(changes.slice(4, 6)).toEqual([{ phase: "begin" }, { phase: "end", committed: false }]);
  });

  it("an agent preview ends the candidate, and a value under it is refused", async () => {
    const { rt, port, frame, events } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    rt.agentPreview();
    await Promise.resolve();
    expect(events.at(-1)).toEqual({ kind: "ended", reason: "agent-preview" });
    port.value(text("B"));
    frame();
    expect(rt.shown()).toBe("agent");
    expect(events.at(-1)).toEqual({
      kind: "ended",
      reason: "refused",
      refusal: { reason: "agent-preview", detail: "an agent preview is open" },
    });
  });

  it("nodes() reads the candidate's pending output for the site, and nothing without one", () => {
    const nodes = [{} as Node];
    const { port, frame, observed } = setup({ pending: nodes });
    port.open(TEXT_SLOT, MODULE);
    expect(port.nodes(SITE)).toEqual([]);
    port.value(text("A"));
    frame();
    expect(port.nodes(SITE)).toBe(nodes);
    expect(observed).toEqual([SITE]);
    port.end();
    expect(port.nodes(SITE)).toEqual([]);
  });
});

describe("local preview port: reconcile", () => {
  const Q = text("Quarterly");
  const QR = text("Quarterly results");

  it("ends the candidate for the release, then reconciles, when the reply follows the release", async () => {
    const { rt, port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    expect(rt.shown()).toEqual(Q);
    await released("b3:v1", "b3:i1", moduleIdOf(Q));
    expect(rt.shown()).toBe("saved");
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    expect(events).toEqual([
      { kind: "installed", moduleId: moduleIdOf(Q) },
      { kind: "ended", reason: "release" },
      { kind: "reconciled", moduleId: moduleIdOf(Q) },
    ]);
  });

  it("orders ended before the comparison when the reply precedes the release", async () => {
    const { port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    await released("b3:v1", "b3:i1", moduleIdOf(Q));
    expect(kinds(events)).toEqual(["installed", "ended:release", "reconciled"]);
  });

  it("compares only with the release the reply names, before or after the reply", async () => {
    const { port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    // Another writer's release installs first: kept, then dropped uncompared by the reply.
    await released("b3:v1", "b3:i1", "b3:m-other");
    port.outcome({ outcome: "saved", release: served("b3:v2", "b3:i2") });
    // A later release at another basis is not compared either.
    await released("b3:v1", "b3:i3", "b3:m-other");
    expect(kinds(events)).toEqual(["installed", "ended:release"]);
    await released("b3:v2", "b3:i2", moduleIdOf(Q));
    expect(kinds(events)).toEqual(["installed", "ended:release", "reconciled"]);
  });

  it("keeps a comparison waiting for its release across a later commit, open and end", async () => {
    const { rt, port, frame, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    // The person edits again before Q's release installs.
    port.end();
    port.open(TEXT_SLOT, MODULE);
    port.value(QR);
    frame();
    port.commit(QR);
    // Q's release runs another unit: the waiting comparison catches it.
    await released("b3:v1", "b3:i1", "b3:m-host");
    expect(kinds(events)).toEqual([
      "installed",
      "ended:ended",
      "installed",
      "ended:release",
      "mismatch",
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: "mismatch",
      diagnostic: { params: { candidateModuleId: moduleIdOf(Q), savedModuleId: "b3:m-host" } },
    });
    expect(rt.installs).toEqual([Q, QR]);
  });

  it("pairs each outcome with its own commit, the later one compared with its own release", async () => {
    const { port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    port.open(TEXT_SLOT, MODULE);
    port.commit(QR);
    port.outcome({ outcome: "saved", release: served("b3:v2", "b3:i2") });
    await released("b3:v1", "b3:i1", moduleIdOf(Q));
    await released("b3:v2", "b3:i2", moduleIdOf(QR));
    expect(events.filter((event) => event.kind === "reconciled")).toEqual([
      { kind: "reconciled", moduleId: moduleIdOf(Q) },
      { kind: "reconciled", moduleId: moduleIdOf(QR) },
    ]);
  });

  it("a commit whose install failed still takes its outcome, so the next pairs correctly", async () => {
    const { port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(text("unsupported"));
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    await released("b3:v1", "b3:i1", "b3:m-host");
    port.open({ ...TEXT_SLOT, unitId: "u1" }, MODULE);
    port.commit(Q);
    port.outcome({ outcome: "saved", release: served("b3:v2", "b3:i2") });
    await released("b3:v2", "b3:i2", moduleIdOf(Q));
    expect(kinds(events)).toEqual(["failed", "installed", "ended:release", "reconciled"]);
  });

  it("unequal ids emit a coded mismatch and turn the port off", async () => {
    const { rt, port, frame, events, reports, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    await released("b3:v1", "b3:i1", "b3:m-host");
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    const diagnostic = {
      code: "KST_LOCAL_PREVIEW_MISMATCH",
      fault: "system",
      repairId: "report-system-fault",
      message: `local preview of ${MODULE} built module ${moduleIdOf(Q)}; the saved release runs b3:m-host`,
      params: {
        modulePath: MODULE,
        candidateModuleId: moduleIdOf(Q),
        savedModuleId: "b3:m-host",
      },
    };
    expect(events.at(-1)).toEqual({ kind: "mismatch", diagnostic });
    expect(kinds(events)).toEqual(["installed", "ended:release", "mismatch"]);
    expect(reports).toEqual([diagnostic]);
    // Off for the session: open refuses, values do nothing.
    expect(port.open({ ...TEXT_SLOT, unitId: "u1" }, MODULE)).toEqual({
      opened: false,
      diagnostic,
    });
    port.value(text("again"));
    frame();
    expect(rt.installs).toEqual([Q]);
  });

  it("reports a saved release with no unit at the path as a mismatch", async () => {
    const { port, events, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.commit(Q);
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    await released("b3:v1", "b3:i1", undefined);
    expect(events.at(-1)).toMatchObject({
      kind: "mismatch",
      diagnostic: {
        code: "KST_LOCAL_PREVIEW_MISMATCH",
        message: `local preview of ${MODULE} built module ${moduleIdOf(Q)}; the saved release runs no unit there`,
        params: { savedModuleId: "absent" },
      },
    });
  });

  it.each(["unchanged", "refused", "uncertain", "confirmation-required"] as const)(
    "%s ends the candidate at once and compares nothing",
    async (outcome) => {
      const { rt, port, events, released } = setup();
      port.open(TEXT_SLOT, MODULE);
      port.commit(Q);
      port.outcome({ outcome });
      expect(rt.shown()).toBe("saved");
      expect(events.at(-1)).toEqual({ kind: "ended", reason: "outcome" });
      await released("b3:v1", "b3:i1", "b3:m-host");
      port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
      expect(kinds(events)).toEqual(["installed", "ended:outcome"]);
    },
  );
});

describe("local preview port: lifetime", () => {
  it("a commit takes the committed value at once, dropping the frame's pending one", () => {
    const { rt, port, frame, frames } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("Qu"));
    port.commit(text("Quarterly"));
    expect(frames).toEqual([]);
    frame();
    expect(rt.installs).toEqual([text("Quarterly")]);
    expect(rt.shown()).toEqual(text("Quarterly"));
  });

  it("ends the candidate in its store when the page stops running an NF record", () => {
    const { rt, port, frame, events } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    rt.page.imageGone = true;
    port.value(text("B"));
    frame();
    expect(rt.shown()).toBe("saved");
    expect(events.at(-1)).toEqual({
      kind: "ended",
      reason: "refused",
      refusal: { reason: "not-running", detail: "the page runs no saved NF record" },
    });
  });

  it("unbinding the library ends its candidate and removes the port", () => {
    const { rt, port, frame, events, target, unbind } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    unbind();
    expect(rt.shown()).toBe("saved");
    expect(events.at(-1)).toEqual({ kind: "ended", reason: "ended" });
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
  });

  it("dispose ends the candidate, drops pending work and removes the port", async () => {
    const { rt, controller, port, frame, frames, events, target, released } = setup();
    port.open(TEXT_SLOT, MODULE);
    port.value(text("A"));
    frame();
    port.commit(text("A"));
    port.value(text("B"));
    controller.dispose();
    expect(rt.shown()).toBe("saved");
    expect(frames).toEqual([]);
    expect(target[LOCAL_PREVIEW_PORT_KEY]).toBeUndefined();
    port.outcome({ outcome: "saved", release: served("b3:v1", "b3:i1") });
    await released("b3:v1", "b3:i1", "b3:m-host");
    await settle();
    expect(kinds(events)).toEqual(["installed", "ended:disposed"]);
  });
});

describe("local preview port: styles", () => {
  it("styles a class candidate's tokens through VE22 and releases them when it ends", async () => {
    const amber = entry("bg-amber-200", 2);
    const covered = entry("text-xl", 5);
    const registry = createProgramStyleRegistry();
    const sheet = new Sheet([covered.css]);
    (await registry.prepareRelease(sheet, index("epoch-1", [covered]), vi.fn())).commit();
    expect(registry.adoptedEpochId()).toBe("epoch-1");
    const send = vi.fn(async (epochId: string, classes: readonly string[]) => ({
      ok: true as const,
      styles: { ...payload([amber]), candidates: classes, epochId },
    }));
    const styles = createLocalPreviewStylesV1({ registry, report: () => undefined });
    const style = vi.spyOn(styles, "style");
    const { port, frame } = setup({
      styles: { styles, release: () => ({ epochId: registry.adoptedEpochId()!, send }) },
    });
    port.open(CLASS_SLOT, MODULE);
    port.value({ kind: "string", text: "text-xl  bg-amber-200" });
    frame();
    await style.mock.results[0]!.value;
    expect(send).toHaveBeenCalledExactlyOnceWith("epoch-1", ["bg-amber-200"]);
    expect(sheet.text()).toEqual([amber.css, covered.css]);
    port.end();
    expect(sheet.text()).toEqual([covered.css]);
  });
});
