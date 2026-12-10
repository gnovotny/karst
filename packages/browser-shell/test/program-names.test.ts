// @vitest-environment jsdom
import { encodeOperationResult } from "@karst/server-operation";
import type { HelmQuestion } from "../../chat/src/protocol";
import type { ProgramClientMountInput } from "@karst/client-runtime/program-client-mount";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgramController, type ProgramRuntimeModule } from "../src/program-controller";
import {
  ownProgramGenerationResolveResponseV1,
  type ProgramGatewayPort,
} from "../src/program-protocol";

const HEAD = `mpr1_b3:${"a".repeat(32)}`;
const ENDED = {
  code: "KST_PROGRAM_ENDED",
  fault: "user" as const,
  message: "ended",
  repair: { id: "generate-fresh-program" },
};
const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
});

function fixture() {
  const names = new Map<string, string>();
  const questions = new Map<string, HelmQuestion>();
  const inputs: ProgramClientMountInput[] = [];
  const submitted: unknown[] = [];
  const failures: unknown[] = [];
  const ended = new Set<string>();
  const unwritable = new Set<string>();
  let entryMissing = false;
  let resolutionFailed = false;
  let resolutions = 0;
  let sequence = 0;
  const opened: string[] = [];
  const released: string[] = [];
  const runtime: ProgramRuntimeModule = {
    async mountProgramClient(_bytes, input) {
      inputs.push(input);
      if (entryMissing)
        return {
          ok: false,
          diagnostics: [
            {
              code: "KST_PROGRAM_CLIENT_ENTRY_INVALID",
              fault: "user",
              reason: "no-default-entry",
              repair: { id: "resubmit-program", params: { reason: "no-default-entry" } },
            },
          ],
        } as never;
      return {
        ok: true,
        mount: {
          programRevisionId: HEAD,
          dispose() {},
          async update() {
            throw new Error("unused");
          },
        },
      } as never;
    },
  };
  const gateway: ProgramGatewayPort = {
    async open(programId) {
      opened.push(programId);
      return ended.has(programId)
        ? { revision: 1, kind: "refused", diagnostics: [ENDED] }
        : {
            revision: 1,
            kind: "opened",
            activationId: `activation-${++sequence}`,
            revisionId: HEAD,
            successor: {
              abi: "nf-successor/6",
              projection: "client",
              binding: { kind: "program-client" },
            },
          };
    },
    async call() {
      throw new Error("unused");
    },
    async release(ids) {
      released.push(...ids);
    },
    async status(ids) {
      return ids.map((programId) =>
        ended.has(programId)
          ? { programId, head: null, eligibility: "ended", diagnostics: [ENDED] }
          : { programId, head: HEAD, eligibility: "eligible", diagnostics: [] },
      );
    },
    async rebind() {
      throw new Error("unused");
    },
    async update() {
      throw new Error("unused");
    },
    async updated() {
      throw new Error("unused");
    },
    async stream() {
      return { revision: 1, kind: "idle" };
    },
  };
  const controller = createProgramController({
    gateway,
    questions: {
      async submit(questionId, _mountId, value) {
        const question = [...questions.values()].find((q) => q.questionId === questionId);
        if (question === undefined) throw new Error("closed");
        submitted.push(value);
        questions.clear();
        return { ok: true };
      },
      async cancel() {
        questions.clear();
      },
      async fail(_id, _mountId, diagnostic) {
        failures.push(diagnostic);
        questions.clear();
      },
      async skip() {
        throw new Error("a named mount shows no choices question");
      },
    },
    loadRuntime: async () => runtime,
    generation: {
      async resolveName(name) {
        resolutions += 1;
        if (resolutionFailed) throw new Error("offline");
        return {
          revision: 1,
          kind: "resolved",
          programId: names.get(name) ?? null,
          settledHead: names.has(name) ? HEAD : null,
          ...(questions.has(name) ? { question: questions.get(name)! } : {}),
          ...(unwritable.has(names.get(name) ?? "") ? { writable: false as const } : {}),
        };
      },
      async generation() {
        throw new Error("unused");
      },
    },
  });
  controller.bindLibrary({ installedClientImagePort: {}, installProgramHost() {} });
  const mount = (address: { name: string } | { programId: string }) => {
    const handle = controller.mount({
      ...address,
      container: document.createElement("div"),
      owner: undefined,
    });
    disposals.push(() => handle.dispose());
    return handle;
  };
  return {
    names,
    questions,
    inputs,
    submitted,
    failures,
    ended,
    unwritable,
    opened,
    released,
    controller,
    mount,
    missingEntry: () => {
      entryMissing = true;
    },
    resolved: () => resolutions,
    failResolution: (failed: boolean) => {
      resolutionFailed = failed;
    },
  };
}

const running = async (handle: ReturnType<ReturnType<typeof fixture>["mount"]>) => {
  await vi.waitFor(() => expect(handle.status().phase).toBe("running"));
};

describe("named program mounts", () => {
  it("a reconnect recovers a failed name read even when its binding is unchanged", async () => {
    const f = fixture();
    f.names.set("dashboard", "dashboard-one");
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    f.failResolution(true);
    f.controller.feedOpened();
    await vi.waitFor(() => expect(mount.status().phase).toBe("stopped"));
    f.failResolution(false);
    f.controller.feedOpened();
    await running(mount);
    expect(f.opened).toEqual(["dashboard-one"]);
  });

  it("reports no program id until the name resolved: undefined, then null or the program, kept while re-resolving", async () => {
    const f = fixture();
    f.failResolution(true);
    const mount = f.mount({ name: "dashboard" });
    expect(mount.programId!()).toBeUndefined();
    await vi.waitFor(() => expect(mount.status().phase).toBe("stopped"));
    // A failed first resolution leaves it unresolved, not empty.
    expect(mount.programId!()).toBeUndefined();
    f.failResolution(false);
    f.controller.feedOpened();
    await vi.waitFor(() => expect(mount.programId!()).toBeNull());
    f.names.set("dashboard", "dashboard-one");
    f.controller.nameChanged("dashboard");
    // Until the new answer the last one stands.
    expect(mount.programId!()).toBeNull();
    await running(mount);
    expect(mount.programId!()).toBe("dashboard-one");
    f.failResolution(true);
    f.controller.feedOpened();
    await vi.waitFor(() => expect(mount.status().phase).toBe("stopped"));
    expect(mount.programId!()).toBe("dashboard-one");
  });

  it("an empty name waits, then renders a program bound by another caller; two mounts share the binding", async () => {
    const f = fixture();
    const a = f.mount({ name: "dashboard" });
    const b = f.mount({ name: "dashboard" });
    await Promise.resolve();
    expect(f.opened).toEqual([]);
    expect(a.status()).toMatchObject({ phase: "starting", runningRevision: null, error: null });
    f.names.set("dashboard", "dashboard-one");
    f.controller.nameChanged("dashboard");
    await running(a);
    await running(b);
    expect(f.opened).toEqual(["dashboard-one", "dashboard-one"]);
    expect(a.programId!()).toBe("dashboard-one");
    expect(a.shownSettledHead!()).toBe(HEAD);
    // Reloaded mounts resolve the same name through the gateway again.
    a.dispose();
    const reloaded = f.mount({ name: "dashboard" });
    await running(reloaded);
    expect(reloaded.programId!()).toBe("dashboard-one");
  });

  it("a name event for someone else's program does not rebind: the mount trusts its own re-resolve", async () => {
    const f = fixture();
    f.names.set("dashboard", "project-program");
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    const asked = f.resolved();
    // A member's bind reaches an author's page; for that page the name still answers the project's.
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(f.resolved()).toBe(asked + 1));
    await running(mount);
    expect(mount.programId!()).toBe("project-program");
    expect(f.opened).toEqual(["project-program"]);
  });

  it("a binding answer of the caller's own program replaces the shown one, and freeing it brings the first back without a reload", async () => {
    const f = fixture();
    f.names.set("dashboard", "project-program");
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    f.names.set("dashboard", "own-program");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(mount.programId!()).toBe("own-program"));
    await running(mount);
    // The own program ended: the name answers the program it now falls back to.
    f.ended.add("own-program");
    f.names.set("dashboard", "project-program");
    f.controller.programChanged("own-program");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(mount.programId!()).toBe("project-program"));
    await running(mount);
    expect(f.opened).toEqual(["project-program", "own-program", "project-program"]);
    expect(mount.status().error).toBeNull();
  });

  it("takes only the mark `writable: false` on a name's answer", () => {
    const answer = { revision: 1, kind: "resolved", programId: "project-program" };
    expect(ownProgramGenerationResolveResponseV1(answer)).not.toHaveProperty("writable");
    expect(ownProgramGenerationResolveResponseV1({ ...answer, writable: false })).toMatchObject({
      writable: false,
    });
    expect(() => ownProgramGenerationResolveResponseV1({ ...answer, writable: true })).toThrow(
      TypeError,
    );
  });

  it("says whether this caller writes the program shown, and renders it either way", async () => {
    const f = fixture();
    f.names.set("dashboard", "project-program");
    f.unwritable.add("project-program");
    const statuses: boolean[] = [];
    const mount = f.mount({ name: "dashboard" });
    mount.subscribe(() => statuses.push(mount.writable!()));
    await running(mount);
    expect(mount.programId!()).toBe("project-program");
    expect(mount.writable!()).toBe(false);
    f.names.set("dashboard", "own-program");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(mount.programId!()).toBe("own-program"));
    expect(mount.writable!()).toBe(true);
    // A status follows each binding, so a reader of the handle hears the change.
    expect(statuses.at(-1)).toBe(true);
    expect(f.opened).toEqual(["project-program", "own-program"]);
  });

  it("freed names return to fallback and reconnect recovers a missed binding to the successor", async () => {
    const f = fixture();
    f.names.set("dashboard", "dashboard-one");
    const named = f.mount({ name: "dashboard" });
    const id = f.mount({ programId: "dashboard-one" });
    await running(named);
    await running(id);
    f.ended.add("dashboard-one");
    f.names.delete("dashboard");
    f.controller.programChanged("dashboard-one");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => {
      expect(named.status()).toMatchObject({
        phase: "starting",
        runningRevision: null,
        error: null,
      });
      expect(named.programId!()).toBeNull();
      expect(id.status()).toMatchObject({
        phase: "stopped",
        error: [expect.objectContaining({ code: "KST_PROGRAM_ENDED" })],
      });
    });
    f.names.set("dashboard", "dashboard-two");
    f.controller.feedOpened();
    await running(named);
    expect(named.programId!()).toBe("dashboard-two");
    expect(id.programId!()).toBe("dashboard-one");
    expect(id.status().phase).toBe("stopped");
  });

  it("reset detachment and a new binding switch an existing mount to a new program", async () => {
    const f = fixture();
    f.names.set("dashboard", "dashboard-one");
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    f.names.delete("dashboard");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(mount.programId!()).toBeNull());
    f.names.set("dashboard", "dashboard-two");
    f.controller.nameChanged("dashboard");
    await running(mount);
    expect(mount.programId!()).toBe("dashboard-two");
    expect(f.released).toContain("activation-1");
  });

  it("a named program without a mount entry returns to fallback; an id mount reports KST_PROGRAM_CLIENT_ENTRY_INVALID", async () => {
    const f = fixture();
    f.missingEntry();
    f.names.set("attachment", "attached-program");
    const name = f.mount({ name: "attachment" });
    const id = f.mount({ programId: "attached-program" });
    await vi.waitFor(() => expect(id.status().phase).toBe("stopped"));
    expect(id.status().error?.[0]?.code).toBe("KST_PROGRAM_CLIENT_ENTRY_INVALID");
    expect(name.status()).toMatchObject({ phase: "starting", runningRevision: null, error: null });
  });
});

function question(): HelmQuestion {
  const encoded = encodeOperationResult({ start: new Date("2026-10-08T14:30:00Z") });
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  return {
    kind: "program",
    questionId: "q1",
    toolCallId: "call1",
    sessionId: "s1",
    programId: "form",
    propsEncoded: encoded.encoded,
    placement: { name: "dashboard" },
  };
}

describe("named question placement", () => {
  it("overrides every mount and reload, keeps handle identity/head, and restores the binding current at resolution", async () => {
    const f = fixture();
    f.names.set("dashboard", "bound");
    const a = f.mount({ name: "dashboard" });
    await running(a);
    f.questions.set("dashboard", question());
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(f.opened).toEqual(["bound", "form"]));
    const b = f.mount({ name: "dashboard" });
    await running(b);
    expect(f.opened).toEqual(["bound", "form", "form"]);
    expect(a.programId!()).toBe("bound");
    expect(a.shownSettledHead!()).toBe(HEAD);
    const input = f.inputs.at(-1)!;
    const props = input.props as Record<string, unknown>;
    expect(props.start).toEqual(new Date("2026-10-08T14:30:00Z"));
    expect(typeof props.submit).toBe("function");
    f.names.set("dashboard", "replacement");
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(a.programId!()).toBe("replacement"));
    expect(f.opened).toEqual(["bound", "form", "form"]);
    const submit = props.submit as (value: unknown) => Promise<unknown>;
    expect(await submit({ answer: 42 })).toEqual({ ok: true });
    f.controller.nameChanged("dashboard");
    await vi.waitFor(() => expect(f.opened.slice(-2)).toEqual(["replacement", "replacement"]));
    expect(f.submitted).toEqual([{ answer: 42 }]);
    expect(f.names.get("dashboard")).toBe("replacement");
  });

  it("shows a waiting question without a bound program, then returns to fallback and leaves the name free", async () => {
    const f = fixture();
    f.questions.set("dashboard", question());
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    expect(mount.programId!()).toBeNull();
    expect(mount.shownSettledHead!()).toBeNull();
    (f.inputs[0]!.props as { cancel(): void }).cancel();
    await vi.waitFor(() => expect(mount.status().phase).toBe("starting"));
    expect(f.names.has("dashboard")).toBe(false);
    expect(f.released).toHaveLength(1);
  });

  it("reports an actual form stop once, while ordinary disposal leaves the question open", async () => {
    const f = fixture();
    f.questions.set("dashboard", question());
    const mount = f.mount({ name: "dashboard" });
    await running(mount);
    mount.dispose();
    expect(f.questions.size).toBe(1);
    expect(f.failures).toEqual([]);
    f.missingEntry();
    const failed = f.mount({ name: "dashboard" });
    await vi.waitFor(() => expect(f.failures).toHaveLength(1));
    expect(f.failures[0]).toMatchObject({ code: "KST_PROGRAM_CLIENT_ENTRY_INVALID" });
    await vi.waitFor(() => expect(failed.status().phase).toBe("starting"));
  });
});
