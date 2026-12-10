// @vitest-environment jsdom
/** Compose question ownership with the production controller and interpreted form mount. */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { resolveResultType } from "@karst/nf-transform";
import { encodeOperationResult } from "@karst/server-operation";
import { asReleaseImageId } from "@karst/atlas";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import type { ProgramClientImagePort } from "@karst/client-runtime/program-client-binding";
import { createQuestionMount, type QuestionChannel } from "../../../chat/src/program-question";
import { createProgramController } from "../../../browser-shell/src/program-controller";
import type { ProgramGatewayPort } from "../../../browser-shell/src/program-protocol";
import type { HelmProgramQuestion } from "../../../chat/src/protocol";
import { createProgramQuestions } from "../../../project-service/src/program-questions";
import { createProgramLifetimes } from "../../../project-service/src/program-lifetimes";
import { ownProgramId } from "../../../authoring-surface/src/program-id";
import { installClientExecution } from "../../src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import {
  programClientSuccessorFor,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const ID = ownProgramId("question");
const MAIN = `karst-programs/${ID}/Main.tsx`;
const R = `mpr1_b3:${"c".repeat(32)}` as const;
const T = `mpr1_b3:${"d".repeat(32)}` as const;
const P = `mpr1_b3:${"e".repeat(32)}` as const;
const SOURCE = `import { createSignal } from "solid-js";
function label() { return "settled"; }
const [moduleCount, setModuleCount] = createSignal(0);
export default function Main(props: { submit(value: number): Promise<unknown>; cancel(): void }) {
  const [count, setCount] = createSignal(0);
  return <form onSubmit={event => { event.preventDefault(); void props.submit(count()); }}>
    <p data-label>{label()}</p><output data-count={count()}>{count() + ":" + moduleCount()}</output>
    <button type="button" data-bump onClick={() => { setCount(count() + 1); setModuleCount(moduleCount() + 1); }}>Bump</button>
    <button type="submit">Submit</button><button type="button" onClick={() => props.cancel()}>Cancel</button>
  </form>;
}`;
// Constant source preparation is shared by all cases; activations are issued per mount.
const messages = new Map<string, ReturnType<typeof programClientSuccessorFor>>();
function issued(
  revision: string,
  activationId: string,
): Promise<Readonly<Record<string, unknown>>> {
  let prepared = messages.get(revision);
  if (prepared === undefined) {
    prepared = programClientSuccessorFor({
      app: {},
      programPath: MAIN,
      image: IMAGE,
      program: SOURCE.replace(
        'return "settled"',
        `return "${revision === R ? "settled" : revision === T ? "edited" : "preview"}"`,
      ),
      programRevisionId: revision,
      ...(revision === P ? { stream: { streamId: "preview", seq: 1 } } : {}),
    });
    messages.set(revision, prepared);
  }
  return prepared.then(({ message }) => ({
    ...message,
    binding: { ...message.binding, activationId },
  }));
}
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  flush();
  document.body.replaceChildren();
});

function fixture(durable = false) {
  const store = installClientExecution();
  cleanup.push(() => store.dispose());
  const image: ProgramClientImagePort = {
    current: () => ({
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: { ...solid, ...solidWeb },
    }),
    resolveExport: (_installation, modulePath, exportName) =>
      resolveClientImageExport(store, modulePath, exportName),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
  const lifetimes = createProgramLifetimes({ durable: { open: async () => null } });
  if (!durable) lifetimes.start(ID);
  const questions = createProgramQuestions({
    ownerOf: () => null,
    programExists: async () => durable || lifetimes.has(ID),
    lower: resolveResultType,
    isEphemeral: () => !durable,
    endEphemeral: () => lifetimes.end(ID, "released"),
    creatingConversation: async () => "conversation",
  });
  cleanup.push(() => questions.close());
  cleanup.push(lifetimes.subscribe((change) => questions.programEnded(change.programId)));
  const channel: QuestionChannel = {
    async submit(id, _mountId, value) {
      const encoded = encodeOperationResult(value);
      if (!encoded.ok) throw new Error(encoded.failure.reason);
      const answer = questions.submit(id, encoded.encoded);
      if (answer.ok) return answer;
      if (answer.issues !== undefined) return { ok: false, issues: answer.issues };
      throw new Error("Question unexpectedly closed");
    },
    async cancel(id) {
      questions.cancel(id);
    },
    async fail(id, _mountId, diagnostic) {
      questions.fail(id, { ...diagnostic, message: diagnostic.message ?? diagnostic.code });
    },
    async skip(id) {
      questions.skip(id);
    },
  };
  let head: string = R;
  let preview = false;
  let opens = 0;
  const reports: string[] = [];
  const unused = async (): Promise<never> => {
    throw new Error("Unused gateway operation");
  };
  const gateway: ProgramGatewayPort = {
    async open() {
      const activationId = `00000000-0000-4000-8000-${String(++opens).padStart(12, "0")}`;
      return {
        revision: 1,
        kind: "opened",
        activationId,
        revisionId: head,
        successor: await issued(head, activationId),
      };
    },
    async release() {},
    async status(ids) {
      return ids.map((programId) => ({
        programId,
        head,
        eligibility: "eligible",
        diagnostics: [],
      }));
    },
    async update(activationId) {
      return {
        revision: 1,
        kind: "issued",
        revisionId: head,
        successor: await issued(head, activationId),
      };
    },
    async updated(_activationId, revisionId) {
      reports.push(revisionId);
      return { revision: 1, kind: "recorded" };
    },
    async stream(activationId) {
      return preview
        ? {
            revision: 1,
            kind: "streamed",
            streamId: "preview",
            seq: 1,
            revisionId: P,
            successor: await issued(P, activationId),
          }
        : { revision: 1, kind: "idle" };
    },
    call: unused,
    rebind: unused,
  };
  const controller = createProgramController({
    gateway,
    loadRuntime: async () => ({ mountProgramClient }),
  });
  cleanup.push(
    controller.bindLibrary({ installedClientImagePort: image, installProgramHost() {} }),
  );
  async function ask(toolCallId: string) {
    // The conversation's open question, read from the registry's change stream as Helm's copy is.
    const opened = new Promise<HelmProgramQuestion>((resolve) => {
      const stop = questions.subscribe(({ action, question }) => {
        if (
          action.type === "question-opened" &&
          question.kind === "program" &&
          question.sessionId === "conversation" &&
          question.toolCallId === toolCallId
        ) {
          stop();
          resolve(question);
        }
      });
    });
    // Dialog: a conversation shows one chat question at a time, and these hold two at once.
    const held = questions.ask(
      { programId: ID, result: "number", placement: "dialog" },
      { sessionId: "conversation", toolCallId },
    );
    // Teardown after an earlier assertion failure must not leave an unhandled held-call abort.
    void held.catch(() => undefined);
    const question = await opened;
    const host = document.body.appendChild(document.createElement("section"));
    const adapter = createQuestionMount(question, channel, {
      closed: () => mount.dispose(),
      failed: (message) => {
        throw new Error(message);
      },
    });
    const mount = controller.mount({
      programId: ID,
      container: host,
      owner: undefined,
      props: adapter.props,
    });
    cleanup.push(mount.subscribe(adapter.status), () => mount.dispose());
    await vi.waitFor(() => {
      flush();
      expect(mount.status().phase).toBe("running");
    });
    return { held, host, mount };
  }
  return {
    ask,
    questions,
    lifetimes,
    reports,
    opens: () => opens,
    edit() {
      head = T;
      controller.programChanged(ID);
    },
    preview() {
      preview = true;
      controller.programStreamed(ID);
    },
  };
}
function bump(host: HTMLElement) {
  host.querySelector<HTMLButtonElement>("[data-bump]")!.click();
  flush();
}
function submit(host: HTMLElement) {
  host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  flush();
}

it.each([false, true])(
  "two questions of one form keep fresh component/module state and a surviving mount (durable=%s)",
  async (durable) => {
    const f = fixture(durable);
    const first = await f.ask("first");
    const second = await f.ask("second");
    bump(first.host);
    bump(first.host);
    expect(first.host.querySelector("output")!.textContent).toBe("2:2");
    expect(second.host.querySelector("output")!.textContent).toBe("0:0");
    const survivor = second.host.querySelector("form");
    submit(first.host);
    expect(await first.held).toEqual({ status: "answered", value: 2 });
    expect(f.questions.count(ID)).toBe(1);
    expect(f.lifetimes.has(ID)).toBe(!durable);
    expect(second.host.querySelector("form")).toBe(survivor);
    expect(second.mount.status().phase).toBe("running");
    bump(second.host);
    submit(second.host);
    expect(await second.held).toEqual({ status: "answered", value: 1 });
    expect(f.questions.count(ID)).toBe(0);
    if (!durable) await vi.waitFor(() => expect(f.lifetimes.has(ID)).toBe(false));
    else
      await expect(
        f.ask("reuse").then(async (third) => {
          submit(third.host);
          return await third.held;
        }),
      ).resolves.toEqual({ status: "answered", value: 0 });
  },
);

it("an edited form keeps its open question, activation and corresponding state, then submits through its new handler", async () => {
  const f = fixture(true);
  const question = await f.ask("edit");
  bump(question.host);
  f.edit();
  await vi.waitFor(() => {
    flush();
    expect(question.mount.status().runningRevision).toBe(T);
  });
  expect(question.host.querySelector("[data-label]")!.textContent).toBe("edited");
  expect(question.host.querySelector("output")!.getAttribute("data-count")).toBe("1");
  expect(f.opens()).toBe(1);
  expect(f.questions.count(ID)).toBe(1);
  expect(f.reports).toContain(T);
  bump(question.host);
  submit(question.host);
  expect(await question.held).toEqual({ status: "answered", value: 2 });
});

it("a question submits a validated answer from its streamed preview before authoring settles", async () => {
  const f = fixture();
  const question = await f.ask("preview");
  f.preview();
  await vi.waitFor(() => {
    flush();
    expect(question.mount.status().streaming).toBe(true);
  });
  expect(question.mount.status()).toMatchObject({ settledHead: R, runningRevision: P });
  expect(question.host.querySelector("[data-label]")!.textContent).toBe("preview");
  expect(f.questions.count(ID)).toBe(1);
  expect(f.reports).toContain(P);
  bump(question.host);
  submit(question.host);
  expect(await question.held).toEqual({ status: "answered", value: 1 });
  await vi.waitFor(() => expect(f.lifetimes.has(ID)).toBe(false));
});
