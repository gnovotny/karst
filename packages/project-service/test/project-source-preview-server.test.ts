import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectSourcePreviewServerSessionsV1 } from "../src/project-source-preview-server.js";
import type {
  ProjectLocalProcessPreviewEndReasonV1,
  ProjectLocalProcessPreviewOutcomeV1,
} from "../src/local-process-lifecycle.js";
import type { BoundProjectPublication } from "../src/publication-store.js";
import {
  NO_PREVIEW_SHAPE,
  type ProjectServiceHostChildPreviewShape,
} from "@karst/app-host/project-service-child-channels";

/** A child failure as the lifecycle answers a refused preview apply (the stopped host's fault). */
const refusal = (code: string) => ({ code, fault: "system" as const, message: `${code}: stopped` });

/** A session over stub ports that records every port call in order. */
function stubSession(
  options: {
    readonly apply?: () => Promise<ProjectLocalProcessPreviewOutcomeV1>;
    readonly abort?: () => Promise<void>;
    readonly basis?: { readonly recordId: string | null; readonly releaseImageId: string };
    /** The saved record the candidate was prepared against (null: none; default `saved-record`). */
    readonly savedRecordId?: string | null;
    /** Whether the gateway still shows a preview its save ended (default true). */
    readonly awaiting?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const shapes: ProjectServiceHostChildPreviewShape[] = [];
  let ended: ((epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => void) | undefined;
  const diagnostics: unknown[] = [];
  const material = {
    receipt: { publicationRef: "candidate" },
  } as unknown as BoundProjectPublication;
  const saved = { receipt: { publicationRef: "saved" } } as unknown as BoundProjectPublication;
  const sessions = createProjectSourcePreviewServerSessionsV1({
    server: {
      basis: (release) => {
        // The basis is the record and image the host activated for the material's saved release.
        expect(release).toBe(saved);
        return options.basis ?? { recordId: "saved-record", releaseImageId: "saved-image" };
      },
      apply: async (epoch, _callId, basis, applied, shape) => {
        calls.push(`apply ${epoch} ${basis.recordId}@${basis.releaseImageId}`);
        shapes.push(shape);
        expect(applied).toBe(material);
        return options.apply?.() ?? { kind: "applied" };
      },
      abort: async (epoch) => {
        calls.push(`abort ${epoch}`);
        await options.abort?.();
      },
      onEnded: (listener) => {
        ended = listener;
      },
    },
    revertClient: (epoch, untilRelease) => {
      calls.push(`revert ${epoch}${untilRelease ? " until-release" : ""}`);
      return untilRelease && options.awaiting !== false;
    },
    endPreview: async (epoch) => {
      calls.push(`end ${epoch}`);
    },
    diagnostic: (error) => diagnostics.push(error),
  });
  const deliver = (
    epoch: string,
    published: boolean | "throws" = true,
    server = true,
    shape: ProjectServiceHostChildPreviewShape = NO_PREVIEW_SHAPE,
  ) =>
    sessions.deliver({
      epoch,
      callId: `call-${epoch}`,
      publish: () => {
        calls.push(`publish ${epoch}`);
        if (published === "throws")
          throw new TypeError("preview successor exceeds its delivery bound");
        return published;
      },
      ...(server
        ? {
            server: {
              savedRecordId:
                options.savedRecordId === undefined
                  ? "saved-record"
                  : (options.savedRecordId ?? undefined),
              recordId: `record-${epoch}`,
              shape,
              saved: () => saved,
              material: async (release) => {
                expect(release).toBe(saved);
                return material;
              },
            },
          }
        : {}),
    });
  return {
    sessions,
    calls,
    shapes,
    diagnostics,
    deliver,
    end: (epoch: string, reason: ProjectLocalProcessPreviewEndReasonV1) => ended!(epoch, reason),
  };
}

describe("a project preview's server session", () => {
  const work: Record<string, number> = {};
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  const previousSink = holder.__karstWorkSinkV1;
  afterEach(() => {
    if (previousSink === undefined) delete holder.__karstWorkSinkV1;
    else holder.__karstWorkSinkV1 = previousSink;
    for (const name of Object.keys(work)) delete work[name];
  });
  /** Counts `project-service.preview.*` into `work` until the case ends. */
  const observeWork = () => {
    holder.__karstWorkSinkV1 = {
      count(name: string, amount: number) {
        if (name.startsWith("project-service.preview")) work[name] = (work[name] ?? 0) + amount;
      },
      span: () => undefined,
      mark: () => undefined,
    };
  };

  it("server applies before the client publishes", async () => {
    const { calls, deliver } = stubSession();
    await expect(deliver("e1")).resolves.toBe("delivered");
    expect(calls).toEqual(["apply e1 saved-record@saved-image", "publish e1"]);
  });

  it("on a saved image with no record, the null basis reaches the host, which boots the candidate's server; then the client publishes", async () => {
    const { calls, deliver } = stubSession({
      basis: { recordId: null, releaseImageId: "saved-image" },
      savedRecordId: null,
    });
    await expect(deliver("e1")).resolves.toBe("delivered");
    expect(calls).toEqual(["apply e1 null@saved-image", "publish e1"]);
  });

  it("a host that has no database for a first server holds database-unprovisioned, counted, and publishes nothing", async () => {
    observeWork();
    const { calls, deliver } = stubSession({
      basis: { recordId: null, releaseImageId: "saved-image" },
      savedRecordId: null,
      apply: async () => ({ kind: "held", reason: "database-unprovisioned" }),
    });
    await expect(deliver("e1")).resolves.toBe("held");
    expect(calls).toEqual(["apply e1 null@saved-image"]);
    expect(work).toEqual({ "project-service.preview.held.database-unprovisioned": 1 });
  });

  it("the candidate's renames and row rules reach the apply", async () => {
    const { shapes, deliver } = stubSession();
    const shape: ProjectServiceHostChildPreviewShape = {
      renames: [{ kind: "field", entity: "Task", from: "title", to: "name" }],
      rowRules: [{ misfit: "not-null/Task/owner", action: "set-value", value: "ann" }],
    };
    await expect(deliver("e1", true, true, shape)).resolves.toBe("delivered");
    expect(shapes).toEqual([shape]);
  });

  it("a failed apply publishes nothing", async () => {
    observeWork();
    const held = stubSession({ apply: async () => ({ kind: "held", reason: "drain-timeout" }) });
    await expect(held.deliver("e1")).resolves.toBe("held");
    expect(held.calls).toEqual(["apply e1 saved-record@saved-image"]);
    expect(held.diagnostics).toEqual([]);
    expect(work).toEqual({ "project-service.preview.held.drain-timeout": 1 });
    // Any other refusal is no hold: logged, held, nothing published.
    const refused = stubSession({
      apply: async () => ({
        kind: "refused",
        diagnostic: refusal("KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN"),
      }),
    });
    await expect(refused.deliver("e1")).resolves.toBe("held");
    expect(refused.calls).toEqual(["apply e1 saved-record@saved-image"]);
    expect(refused.diagnostics.map(String)).toEqual([
      "Error: KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: stopped",
    ]);
    // Staging failed or the host was lost: logged, held, nothing published.
    const staging = stubSession({ apply: () => Promise.reject(new Error("staging failed")) });
    await expect(staging.deliver("e1")).resolves.toBe("held");
    expect(staging.calls).toEqual(["apply e1 saved-record@saved-image"]);
    expect(staging.diagnostics.map(String)).toEqual(["Error: staging failed"]);
    // A host that no longer runs the candidate's saved record is not asked.
    const moved = stubSession({ basis: { recordId: "other", releaseImageId: "saved-image" } });
    await expect(moved.deliver("e1")).resolves.toBe("held");
    expect(moved.calls).toEqual([]);
  });

  it("a publish refused after an apply aborts the server and ends the call", async () => {
    const { calls, deliver } = stubSession();
    await expect(deliver("e1", false)).resolves.toBe("ended");
    expect(calls).toEqual(["apply e1 saved-record@saved-image", "publish e1", "abort e1"]);
  });

  it("a publish that throws after an apply aborts the server, logs and ends the call", async () => {
    const { calls, deliver, diagnostics } = stubSession();
    await expect(deliver("e1", "throws")).resolves.toBe("ended");
    expect(calls).toEqual(["apply e1 saved-record@saved-image", "publish e1", "abort e1"]);
    expect(diagnostics.map(String)).toEqual([
      "TypeError: preview successor exceeds its delivery bound",
    ]);
  });

  it("a held prefix after an applied one publishes nothing and keeps the server", async () => {
    let next: ProjectLocalProcessPreviewOutcomeV1 = { kind: "applied" };
    const { sessions, calls, deliver } = stubSession({ apply: async () => next });
    await deliver("e1");
    // Held by the check, or refused by the executor after the host applied the first again.
    next = { kind: "held", reason: "initialization-threw" };
    await expect(deliver("e1")).resolves.toBe("held");
    expect(calls.slice(2)).toEqual(["apply e1 saved-record@saved-image"]);
    // Still applied: the call's end aborts it.
    sessions.revert("e1", false);
    await sessions.settled();
    expect(calls.slice(3)).toEqual(["revert e1", "abort e1"]);
  });

  it("a next prefix the host applies replaces the applied one; one equal to it publishes the client only", async () => {
    let next: ProjectLocalProcessPreviewOutcomeV1 = { kind: "applied" };
    const { sessions, calls, deliver } = stubSession({ apply: async () => next });
    await deliver("e1");
    // The host aborted the first and applied this one: no abort from the session.
    await expect(deliver("e1")).resolves.toBe("delivered");
    next = { kind: "unchanged" };
    await expect(deliver("e1")).resolves.toBe("delivered");
    expect(calls.slice(2)).toEqual([
      "apply e1 saved-record@saved-image",
      "publish e1",
      "apply e1 saved-record@saved-image",
      "publish e1",
    ]);
    // Still applied: the call's end aborts it.
    sessions.revert("e1", false);
    await sessions.settled();
    expect(calls.slice(6)).toEqual(["revert e1", "abort e1"]);
  });

  it("an equal prefix whose publish is refused aborts the applied server and ends the call", async () => {
    let next: ProjectLocalProcessPreviewOutcomeV1 = { kind: "applied" };
    const { calls, deliver } = stubSession({ apply: async () => next });
    await deliver("e1");
    next = { kind: "unchanged" };
    await expect(deliver("e1", false)).resolves.toBe("ended");
    expect(calls.slice(2)).toEqual(["apply e1 saved-record@saved-image", "publish e1", "abort e1"]);
  });

  it("`reverted` reverts the page and ends the call", async () => {
    let next: ProjectLocalProcessPreviewOutcomeV1 = { kind: "applied" };
    const { sessions, calls, deliver } = stubSession({ apply: async () => next });
    await deliver("e1");
    next = { kind: "reverted" };
    await expect(deliver("e1")).resolves.toBe("ended");
    expect(calls.slice(2)).toEqual(["apply e1 saved-record@saved-image", "revert e1"]);
    // The coordinator's end: the server already runs the saved record, so nothing is aborted.
    sessions.revert("e1", false);
    await sessions.settled();
    expect(calls.slice(4)).toEqual(["revert e1"]);
  });

  it("a host that last activated another publication than the saved release holds basis-moved", async () => {
    const { calls, deliver } = stubSession({
      basis: { recordId: "another-record", releaseImageId: "another-image" },
    });
    await expect(deliver("e1")).resolves.toBe("held");
    expect(calls).toEqual([]);
  });

  it("cancel reverts the client before aborting the server, and returns without awaiting the abort", async () => {
    let answer!: () => void;
    const { sessions, calls, deliver } = stubSession({
      abort: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await deliver("e1");
    sessions.revert("e1", false);
    expect(calls.slice(2)).toEqual(["revert e1", "abort e1"]);
    let settled = false;
    void sessions.settled().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    answer();
    await sessions.settled();
    expect(settled).toBe(true);
  });

  it("a candidate whose server is the saved one aborts an applied preview first, then publishes", async () => {
    const { calls, deliver } = stubSession();
    await deliver("e1");
    await expect(deliver("e1", true, false)).resolves.toBe("delivered");
    expect(calls.slice(2)).toEqual(["abort e1", "publish e1"]);
    // Nothing is applied any more: a client-only candidate reaches no server.
    await deliver("e1", true, false);
    expect(calls.slice(4)).toEqual(["publish e1"]);
  });

  it("a saved call does not abort; a later delivery hold does", async () => {
    const { sessions, calls, deliver } = stubSession();
    await deliver("e1");
    sessions.revert("e1", true);
    expect(calls.slice(2)).toEqual(["revert e1 until-release"]);
    sessions.awaitingReverted("e1");
    await sessions.settled();
    expect(calls.slice(3)).toEqual(["abort e1"]);
    // Once only.
    sessions.awaitingReverted("e1");
    expect(calls.slice(4)).toEqual([]);
  });

  it("a saved call whose preview the gateway no longer shows aborts at once", async () => {
    // Admissions closed or reset mid-call: no release replaces the preview, and no backstop fires.
    const { sessions, calls, deliver } = stubSession({ awaiting: false });
    await deliver("e1");
    sessions.revert("e1", true);
    await sessions.settled();
    expect(calls.slice(2)).toEqual(["revert e1 until-release", "abort e1"]);
  });

  it.each(["worker-lost", "host-lost"] as const)(
    "a `%s` end reverts the client and ends the call",
    async (reason) => {
      const { sessions, calls, deliver, end } = stubSession();
      await deliver("e1");
      end("e1", reason);
      expect(calls.slice(2)).toEqual(["end e1"]);
      // The coordinator's close reverts; the server is gone, so nothing is aborted.
      sessions.revert("e1", false);
      await sessions.settled();
      expect(calls.slice(3)).toEqual(["revert e1"]);
    },
  );

  it("an `activation` end from the call's own save does not revert the page", async () => {
    const { sessions, calls, deliver, end } = stubSession();
    await deliver("e1");
    sessions.revert("e1", true);
    end("e1", "activation");
    // The release replaces the page's preview; a later delivery hold aborts nothing.
    sessions.awaitingReverted("e1");
    await sessions.settled();
    expect(calls.slice(2)).toEqual(["revert e1 until-release"]);
    // Another conversation's save during an open call: the call goes on, its next prefix applies afresh.
    await deliver("e2");
    end("e2", "activation");
    await deliver("e2");
    expect(calls.slice(3)).toEqual([
      "apply e2 saved-record@saved-image",
      "publish e2",
      "apply e2 saved-record@saved-image",
      "publish e2",
    ]);
  });

  it("an `applied` answer for an ended epoch is aborted", async () => {
    let answer!: (outcome: ProjectLocalProcessPreviewOutcomeV1) => void;
    const { sessions, calls, deliver } = stubSession({
      apply: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const delivered = deliver("e1");
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    sessions.revert("e1", false);
    answer({ kind: "applied" });
    await expect(delivered).resolves.toBe("ended");
    await sessions.settled();
    expect(calls).toEqual(["apply e1 saved-record@saved-image", "revert e1", "abort e1"]);
  });
});
