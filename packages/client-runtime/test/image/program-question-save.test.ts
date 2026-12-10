// @vitest-environment jsdom
import { createComponent, flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, vi } from "vitest";
import { encodeOperationResult } from "@karst/server-operation";
import type { HelmProgramQuestion } from "../../../chat/src/protocol";
import {
  createProgramController,
  type ProgramRuntimeModule,
} from "../../../browser-shell/src/program-controller";
import { createProgramsProvider } from "../../../browser-shell/src/programs-provider";
import type {
  ProgramGenerationGatewayPort,
  ProgramGatewayPort,
} from "../../../browser-shell/src/program-protocol";
import { Program, installProgramsOperations, type ProgramHandle } from "../../src/image/program";
import { installProgramHost } from "../../src/image/program-host";

vi.mock("../../src/image/program-client-image", () => ({
  installedClientImagePort: { current: () => undefined },
}));

const BOUND_HEAD = `mpr1_b3:${"a".repeat(32)}`;
const FORM_HEAD = `mpr1_b3:${"b".repeat(32)}`;

it("the real named ref saves its bound program while preserving the question's mount and draft", async () => {
  const names = new Map([["dashboard", "bound"]]);
  let question: HelmProgramQuestion | undefined;
  const mounts: Parameters<ProgramRuntimeModule["mountProgramClient"]>[1][] = [];
  const opened: string[] = [];
  const unused = async () => {
    throw new Error("unused");
  };
  const save = vi.fn<ProgramGenerationGatewayPort["save"]>(async (request) => ({
    revision: 1,
    kind: "saved",
    programId: request.programId,
    savedHead: request.expectedHead,
  }));
  const generation: ProgramGenerationGatewayPort = {
    async resolveName(name) {
      return {
        revision: 1,
        kind: "resolved",
        programId: names.get(name) ?? null,
        settledHead: BOUND_HEAD,
        ...(question === undefined ? {} : { question }),
      };
    },
    reset: unused,
    generate: unused,
    generation: unused,
    cancel: unused,
    repair: unused,
    retry: unused,
    release: unused,
    save,
  };
  const gateway: ProgramGatewayPort = {
    async open(programId) {
      opened.push(programId);
      return {
        revision: 1,
        kind: "opened",
        activationId: `activation-${opened.length}`,
        revisionId: programId === "form" ? FORM_HEAD : BOUND_HEAD,
        successor: {
          abi: "nf-successor/6",
          projection: "client",
          binding: { kind: "program-client", programId },
        },
      };
    },
    async release() {},
    async status(ids) {
      return ids.map((programId) => ({
        programId,
        head: programId === "form" ? FORM_HEAD : BOUND_HEAD,
        eligibility: "eligible",
        diagnostics: [],
      }));
    },
    async stream() {
      return { revision: 1, kind: "idle" };
    },
    call: unused,
    rebind: unused,
    update: unused,
    updated: unused,
  };
  const runtime: ProgramRuntimeModule = {
    async mountProgramClient(message, input) {
      mounts.push(input);
      const form =
        (message as { readonly binding: { readonly programId: string } }).binding.programId ===
        "form";
      return {
        ok: true,
        mount: {
          programRevisionId: form ? FORM_HEAD : BOUND_HEAD,
          dispose() {
            input.container.replaceChildren();
          },
          update: unused,
        },
      } as never;
    },
  };
  const controller = createProgramController({
    gateway,
    generation,
    loadRuntime: async () => runtime,
  });
  const provider = createProgramsProvider({ target: {}, gateway: generation });
  const library = {
    Program,
    installProgramsOperations,
    installProgramHost,
    installedClientImagePort: {},
  };
  const undoController = controller.bindLibrary(library);
  const undoProvider = provider.bindLibrary(library);
  let ref: ProgramHandle | undefined;
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(Program, {
        name: "dashboard",
        entry: "client:src/dashboard.tsx#Dashboard",
        ref: (value) => {
          ref = value;
        },
      }),
    container,
  );
  try {
    await vi.waitFor(() => {
      flush();
      expect(mounts).toHaveLength(1);
    });
    const props = encodeOperationResult({});
    if (!props.ok) throw new Error(props.failure.reason);
    question = {
      kind: "program",
      questionId: "q1",
      toolCallId: "call1",
      sessionId: "s1",
      programId: "form",
      propsEncoded: props.encoded,
      placement: { name: "dashboard" },
    };
    controller.nameChanged("dashboard");
    await vi.waitFor(() => {
      flush();
      expect(mounts).toHaveLength(2);
    });
    const form = mounts[1]!;
    expect(form.entryId).toBeUndefined();
    const draft = document.createElement("input");
    draft.value = "draft answer";
    form.container.append(draft);
    await expect(ref!.save()).resolves.toEqual({
      ok: true,
      programId: "bound",
      savedHead: BOUND_HEAD,
    });
    expect(save).toHaveBeenCalledExactlyOnceWith(
      { programId: "bound", expectedHead: BOUND_HEAD },
      expect.any(AbortSignal),
    );
    controller.nameChanged("dashboard");
    await Promise.resolve();
    flush();
    expect(opened).toEqual(["bound", "form"]);
    expect(mounts).toHaveLength(2);
    expect(mounts[1]).toBe(form);
    expect(draft.isConnected).toBe(true);
    expect(draft.value).toBe("draft answer");
    expect(names.get("dashboard")).toBe("bound");
    expect(question.questionId).toBe("q1");
  } finally {
    dispose();
    undoProvider();
    undoController();
    container.remove();
  }
});
