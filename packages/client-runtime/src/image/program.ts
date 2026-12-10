/**
 * The explicit program mount, exported from the
 * author-importable specifier.
 *
 * `<Program id={programId} />` renders `fallback` on the server and while the document
 * hydrates (`ClientOnlyAfterHydration`), then a container element, and mounts the program into
 * it through the page's installed `ProgramHost` with the Solid owner of that position, so
 * the program sees the providers around it. The host owns the lifecycle and the status; this
 * component only places the mount, forwards status and shows a coded notice when the mount
 * stopped with an error, so a failed mount is never a silent blank.
 *
 * - Remounts only when `name`, `id` or `entry` changes; the previous handle is disposed first.
 * - `props` is forwarded live, not remounted on: the program receives one props object whose
 *   reads go to the current `props` value (Solid's `merge` over a memo), so a changed prop re-runs
 *   only the program's own reads of it, as with any Solid component.
 * - `onStatus` receives every status change, including the first. It is a callback rather than
 *   an accessor so the application keeps status in its own state.
 * - With no host installed (outside a Karst project page) the mount stops with KST_PROGRAM_CLIENT_RENDER_REFUSED
 *   `host-missing`; a host whose `mount` throws stops that mount with KST_PROGRAM_CLIENT_RENDER_REFUSED `system-abort`.
 * - The handle's `conversation` is created on its first
 *   read by the page's installed conversations implementation (`karst.conversations.v1`
 *   revision 3, installed by `karst/chat`; this package never imports it). The mount tells
 *   it the current program and runs its first send through `generate` as an interactive run.
 *   Without an implementation its state stays empty and `send` refuses KST_CONVERSATION_API_OUTSIDE_BROWSER. The mount's
 *   disposal closes it.
 * - Run questions: `generate` with `onAsk` or
 *   `interactive` needs the implementation (else KST_CONVERSATION_API_OUTSIDE_BROWSER as data, before any request). After an
 *   `ok`, non-joined answer the page follows the program's conversation until the run settles,
 *   whatever owner called, so the page host shows its questions; `onAsk` receives its `chat` and
 *   `dialog` questions while the calling owner lives (an event handler has none: until
 *   settlement). `<Program question={ask} />` mounts such a question's form.
 * - Explicit Repair: when the host exposes `repair`, the
 *   mount stopped on a compatibility or program runtime stop ({@link REPAIRABLE_STOP_CODES}) and
 *   it reported a saved head, the notice offers a Repair button unless `repair={false}` (a surface
 *   with its own repair control, such as Helm workspace). One click sends one request for
 *   that saved head; the button is disabled while it is pending, and the answer (the started run,
 *   or the coded refusal) is shown. Nothing requests a repair without a click. Such a stop
 *   reopens when the host sees a new saved revision, and the notice says so.
 */
import {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  merge,
  onCleanup,
  runWithOwner,
  Show,
  untrack,
  type Element as SolidElement,
  type Owner,
} from "solid-js";

import type { AuthoredSiteRef } from "@karst/atlas";
import { installedClientImagePort } from "./program-client-image";

import type { ClientInterpreterRenderReason } from "../shared-client-adapter";

import { ClientOnlyAfterHydration } from "./client-only";
import { markClientAuthoredReactiveScope } from "./reactive-journal";
import {
  FALLBACK_BLOCK_STYLE,
  FALLBACK_BUTTON_STYLE,
  FALLBACK_NOTE_STYLE,
} from "../fallback-style";
import {
  currentProgramHost,
  REPAIRABLE_STOP_CODES,
  type ProgramHostDiagnostic,
  type ProgramHost,
  type ProgramMountHandle,
  type ProgramMountStatus,
  type ProgramRepairResult,
} from "./program-host";

export interface ProgramOperations {
  generate(request: {
    prompt: string;
    name?: string;
    programId?: string;
    persistence?: "ephemeral" | "durable";
    interactive?: true;
    site?: { address: AuthoredSiteRef; releaseImageId: string };
  }): Promise<unknown>;
  status(request: { programId: string }): Promise<unknown>;
  cancel(request: { programId: string }): Promise<unknown>;
  repair(request: { programId: string; expectedHead?: string; problem?: string }): Promise<unknown>;
  save(request: { programId: string; expectedHead: string }): Promise<unknown>;
  release(request: { programId: string }): Promise<unknown>;
  reset(request: { name?: string; programId?: string }): Promise<unknown>;
}
let operations: ProgramOperations | undefined;
export function installProgramsOperations(next: ProgramOperations): void {
  operations = next;
}

/** The `karst/chat` `Conversation` surface this package builds or forwards. */
export interface ProgramConversation {
  readonly id: string | undefined;
  readonly state: unknown;
  send(text: string): Promise<unknown>;
  cancel(): Promise<unknown>;
  close(): void;
}

/** `karst/programs` `GenerateOptions`. */
export interface ProgramGenerateOptions {
  persistence?: "ephemeral" | "durable";
  /** Receives the run's `chat` and `dialog` questions, form programs and the classifier's; implies `interactive`. */
  onAsk?: (ask: unknown) => void;
  interactive?: boolean;
}

export interface ProgramHandle {
  generate(prompt: string, options?: ProgramGenerateOptions): Promise<unknown>;
  status(): Promise<unknown>;
  cancel(): Promise<unknown>;
  repair(problem?: string): Promise<unknown>;
  save(): Promise<unknown>;
  release(): Promise<unknown>;
  reset(): Promise<unknown>;
  readonly conversation: ProgramConversation;
}

/** `karst/chat` `ProgramConversationSource`: what the mount tells the implementation. */
interface ProgramConversationSource {
  programId(): string | null | undefined;
  onProgramChange(listener: () => void): () => void;
  generate(text: string): Promise<unknown>;
}

/** `karst/chat` `RunQuestionMount`: a form program, or the classifier's form rendered by the implementation. */
type RunQuestionMount =
  | {
      readonly kind: "program";
      readonly programId: string;
      readonly props: Readonly<Record<string, unknown>>;
      readonly status: (status: ProgramMountStatus) => void;
      readonly closed: () => boolean;
      readonly error: () => string | null;
    }
  | {
      readonly kind: "classifier";
      readonly render: () => SolidElement;
      readonly closed: () => boolean;
    };

/** The parts of `ConversationsImplementationV1` (revision 3) this package calls. */
interface ProgramConversations {
  programConversation(source: ProgramConversationSource): ProgramConversation;
  followRun(request: {
    programId: string;
    runId: string;
    onAsk?: (ask: unknown) => void;
  }): () => void;
  questionMount(ask: unknown): RunQuestionMount;
}

const CONVERSATIONS_IMPLEMENTATION = Symbol.for("karst.conversations.v1");

/** The page's conversations implementation (`ConversationsImplementationV1` revision 3), looked up at call time. */
function installedProgramConversations(): ProgramConversations | null {
  const candidate = (globalThis as Record<PropertyKey, unknown>)[CONVERSATIONS_IMPLEMENTATION] as
    | Partial<Record<keyof ProgramConversations | "revision", unknown>>
    | null
    | undefined;
  return candidate !== null &&
    typeof candidate === "object" &&
    candidate.revision === 3 &&
    typeof candidate.programConversation === "function" &&
    typeof candidate.followRun === "function" &&
    typeof candidate.questionMount === "function"
    ? (candidate as unknown as ProgramConversations)
    : null;
}

const CLIENT_ONLY_MESSAGE =
  "KST_CONVERSATION_API_OUTSIDE_BROWSER: conversations are available only in the browser with the Karst runtime's conversations implementation";
const CLIENT_ONLY_DIAGNOSTIC = Object.freeze({
  code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
  fault: "user" as const,
  message: CLIENT_ONLY_MESSAGE,
  repair: Object.freeze({ id: "open-conversation-on-client", params: Object.freeze({}) }),
});

/** KST_CONVERSATION_API_OUTSIDE_BROWSER, as `karst/chat` refuses `conversations.open` on a page without the implementation. */
function clientOnlyRefusal() {
  return Object.freeze({
    ok: false as const,
    code: "KST_CONVERSATION_API_OUTSIDE_BROWSER",
    reason: "open-conversation-on-client",
    message: CLIENT_ONLY_MESSAGE,
    diagnostic: CLIENT_ONLY_DIAGNOSTIC,
  });
}

/**
 * `CONFIG_CHILDREN_FORBIDDEN` (bit 4 of an owner's `_config` in the vendored kernel, which does not
 * export it): tracked effects and `onSettled` forbid `onCleanup`. The same rule as
 * `@karst/chat`'s `onCallerCleanup` (`chat/src/conversations.tsx`), which this
 * package cannot import: a kernel change to owner disposal changes both copies together.
 */
const CHILDREN_FORBIDDEN = 1 << 4;

/** Runs `fn` when `owner` re-runs or is disposed, also for an owner that forbids `onCleanup`. */
function onOwnerCleanup(owner: Owner, fn: () => void): void {
  if ((owner._config & CHILDREN_FORBIDDEN) === 0) {
    runWithOwner(owner, () => onCleanup(fn));
    return;
  }
  const disposal = owner._disposal;
  if (disposal === null) owner._disposal = fn;
  else if (Array.isArray(disposal)) disposal.push(fn);
  else owner._disposal = [disposal, fn];
}

const EMPTY_CONVERSATION_STATE = Object.freeze({
  id: undefined,
  messages: Object.freeze([]),
  running: false,
  queue: Object.freeze({
    steering: Object.freeze([]),
    followUp: Object.freeze([]),
    host: Object.freeze([]),
  }),
  questions: Object.freeze([]),
  notices: Object.freeze([]),
  programs: Object.freeze([]),
  route: Object.freeze({ requested: null, effective: null }),
});

/** A page without the conversations implementation (an ejected app): empty, and `send` refuses KST_CONVERSATION_API_OUTSIDE_BROWSER. */
const UNAVAILABLE_CONVERSATION: ProgramConversation = Object.freeze({
  id: undefined,
  state: EMPTY_CONVERSATION_STATE,
  send(text: string) {
    if (typeof text !== "string" || text.trim().length === 0)
      throw new TypeError("send needs non-empty text");
    return Promise.resolve(clientOnlyRefusal());
  },
  cancel: () => Promise.resolve(clientOnlyRefusal()),
  close() {},
});

export interface ProgramProps {
  /** A `RunQuestion` issued by `generate`'s `onAsk`; excludes name, id, entry, props, repair and ref. */
  readonly question?: unknown;
  readonly id?: string;
  readonly name?: string;
  readonly ref?: (handle: ProgramHandle) => void;
  /** Compiler-issued site address, absent in program source and host-owned mounts. */
  readonly __karstProgramSite?: AuthoredSiteRef;
  /** The client entry to render; the program's default entry when absent. */
  readonly entry?: string;
  /** Forwarded live to the program's entry component. */
  readonly props?: Readonly<Record<string, unknown>>;
  /** Rendered on the server and while the document hydrates; identical on both sides. */
  readonly fallback?: SolidElement;
  /** Every status change of the mount, starting with its first status. */
  readonly onStatus?: (status: ProgramMountStatus) => void;
  /** Whether a stopped notice offers Repair (default true when the host can repair). */
  readonly repair?: boolean;
}

export function Program(props: ProgramProps): SolidElement {
  if (props.question !== undefined) return QuestionProgram(props);
  if (
    (props.name === undefined) === (props.id === undefined) ||
    (props.name !== undefined &&
      (typeof props.name !== "string" ||
        props.name.length === 0 ||
        new TextEncoder().encode(props.name).byteLength > 128)) ||
    (props.id !== undefined && (typeof props.id !== "string" || props.id.trim().length === 0))
  ) {
    throw new TypeError("Program needs exactly one name (1..128 UTF-8 bytes) or id");
  }
  // Null: no host on this page, so the mount never shows a program.
  let mounted: ProgramMountHandle | null | undefined;
  const missing = () =>
    Object.freeze({
      ok: false,
      code: "KST_PROGRAM_HEAD_CONFLICT",
      reason: "missing",
      message: "the mount has no settled program",
      programId: mounted?.programId?.() ?? props.id ?? null,
      runId: null,
      run: null,
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        fault: "user",
        message: "the mount has no settled program",
        repair: {
          id: "refresh-program-head",
          params: {
            reason: "missing",
            programId: target() ?? "",
            currentHead: mounted?.status().settledHead ?? null,
          },
        },
      },
    });
  const target = () => mounted?.programId?.() ?? props.id ?? null;
  const fault = (reason: "gateway-unavailable" | "no-installed-release") =>
    Object.freeze({
      ok: false,
      code: "KST_PROGRAM_MOUNT_HOST_FAILED",
      reason,
      message: "the program mount provider is unavailable",
      programId: target(),
      runId: null,
      run: null,
      diagnostic: {
        code: "KST_PROGRAM_MOUNT_HOST_FAILED",
        fault: "system",
        message: "the program mount provider is unavailable",
        repair: { id: "report-system-fault", params: { reason, programId: target() ?? "" } },
      },
    });
  const withProgram = (call: (port: ProgramOperations, programId: string) => Promise<unknown>) => {
    const id = target();
    return operations === undefined
      ? Promise.resolve(fault("gateway-unavailable"))
      : id === null
        ? Promise.resolve(missing())
        : call(operations, id);
  };
  // The program the conversation follows, observed on every mount change and status change (a
  // named mount reports a status after each binding change). Unlike `target()`, a named mount is
  // undefined while it does not know its program yet: before hydration ended, between a remount
  // and the host's first name resolution, and while that resolution failed. A program this caller
  // cannot write reads as no program: their first send generates their own and leaves it untouched.
  const shown = (): string | null | undefined => {
    if (props.name === undefined) return props.id ?? null;
    if (mounted === undefined) return undefined;
    if (mounted === null || mounted.programId === undefined || mounted.writable?.() === false)
      return null;
    return mounted.programId();
  };
  let program = shown();
  const programListeners = new Set<() => void>();
  const observeProgram = (): void => {
    const next = shown();
    if (next === program) return;
    program = next;
    for (const listener of [...programListeners]) listener();
  };
  let unwatchMount: (() => void) | undefined;
  const mountedChanged = (next: ProgramMountHandle | null | undefined): void => {
    unwatchMount?.();
    mounted = next;
    unwatchMount = next?.subscribe(observeProgram);
    observeProgram();
  };
  let conversation: ProgramConversation | undefined;
  let disposed = false;
  // Created on first read, never during render: a handle read while hydrating adds no owner.
  const conversationOf = (): ProgramConversation => {
    if (conversation !== undefined && conversation !== UNAVAILABLE_CONVERSATION)
      return conversation;
    const implementation = installedProgramConversations();
    if (implementation === null) return (conversation = UNAVAILABLE_CONVERSATION);
    conversation = implementation.programConversation(
      Object.freeze({
        programId: () => program,
        onProgramChange(listener: () => void) {
          programListeners.add(listener);
          return () => {
            programListeners.delete(listener);
          };
        },
        // The first send's run is interactive and its questions show in this conversation, which
        // already follows its program: no `followRun`.
        generate: (text: string) => start(text, undefined, false),
      }),
    );
    if (disposed) conversation.close();
    return conversation;
  };
  onCleanup(() => {
    disposed = true;
    unwatchMount?.();
    conversation?.close();
  });
  /**
   * One generate request. `follow`: an interactive run is followed until it settles, its
   * `onAsk` delivery ending early with `owner`; false for the first send, whose conversation already
   * follows the program. Every run started through `start` without `follow` is interactive.
   */
  const start = (
    prompt: string,
    options: ProgramGenerateOptions | undefined,
    follow: boolean,
    owner: Owner | null = null,
  ): Promise<unknown> => {
    const interactive = !follow || options?.onAsk !== undefined || options?.interactive === true;
    // Without the implementation nothing could show the run's questions.
    const conversations = interactive ? installedProgramConversations() : null;
    if (interactive && conversations === null) {
      return Promise.resolve(
        Object.freeze({ ...clientOnlyRefusal(), programId: target(), runId: null, run: null }),
      );
    }
    if (operations === undefined) return Promise.resolve(fault("gateway-unavailable"));
    const image = installedClientImagePort.current();
    if (props.__karstProgramSite !== undefined && image === undefined)
      return Promise.resolve(fault("no-installed-release"));
    // Registered at the call, while the owner is current; the answer arrives without one.
    let ownerGone = false;
    let releaseAsk: (() => void) | undefined;
    if (follow && options?.onAsk !== undefined && owner !== null) {
      onOwnerCleanup(owner, () => {
        ownerGone = true;
        releaseAsk?.();
      });
    }
    const started = operations.generate({
      prompt,
      ...(options?.persistence === undefined ? {} : { persistence: options.persistence }),
      // Either option makes the run interactive.
      ...(interactive ? { interactive: true as const } : {}),
      ...(props.name === undefined ? { programId: props.id! } : { name: props.name }),
      ...(props.__karstProgramSite === undefined
        ? {}
        : { site: { address: props.__karstProgramSite, releaseImageId: image!.releaseImageId } }),
    });
    if (!follow || !interactive) return started;
    return started.then((answer) => {
      const result = answer as {
        readonly ok?: unknown;
        readonly joined?: unknown;
        readonly programId?: unknown;
        readonly runId?: unknown;
      } | null;
      // A joined create started nothing: no follow, no `onAsk`.
      if (
        result?.ok !== true ||
        result.joined === true ||
        typeof result.programId !== "string" ||
        typeof result.runId !== "string"
      )
        return answer;
      const run = { programId: result.programId, runId: result.runId };
      const onAsk = options?.onAsk;
      if (onAsk === undefined || owner === null) {
        conversations!.followRun({ ...run, ...(onAsk === undefined ? {} : { onAsk }) });
      } else {
        // The follow outlives the owner; the `onAsk` delivery and its claim end with it.
        conversations!.followRun(run);
        if (!ownerGone) releaseAsk = conversations!.followRun({ ...run, onAsk });
      }
      return answer;
    });
  };
  const handle: ProgramHandle = Object.freeze({
    get conversation() {
      return conversationOf();
    },
    generate(prompt: string, options?: ProgramGenerateOptions) {
      // The site and expected head come from the mount and host, never from the caller: any other
      // option key is an argument-shape error, as the provider's other wrong shapes are.
      if (
        options !== undefined &&
        (options === null ||
          typeof options !== "object" ||
          Object.keys(options).some(
            (key) => key !== "persistence" && key !== "onAsk" && key !== "interactive",
          ) ||
          (options.persistence !== undefined &&
            options.persistence !== "ephemeral" &&
            options.persistence !== "durable") ||
          (options.onAsk !== undefined && typeof options.onAsk !== "function") ||
          (options.interactive !== undefined && typeof options.interactive !== "boolean"))
      ) {
        return Promise.reject(
          new TypeError(
            'ProgramHandle.generate options accept only persistence: "ephemeral" | "durable", onAsk: function and interactive: boolean',
          ),
        );
      }
      return start(prompt, options, true, getOwner());
    },
    status: () => withProgram((port, programId) => port.status({ programId })),
    cancel: () => withProgram((port, programId) => port.cancel({ programId })),
    repair: (problem: string | undefined) =>
      withProgram((port, programId) =>
        port.repair({
          programId,
          ...(mounted?.shownSettledHead?.() == null
            ? {}
            : { expectedHead: mounted.shownSettledHead()! }),
          ...(problem === undefined ? {} : { problem }),
        }),
      ),
    save: () =>
      withProgram((port, programId) => {
        const expectedHead = mounted?.shownSettledHead?.();
        return expectedHead == null
          ? Promise.resolve(missing())
          : port.save({ programId, expectedHead });
      }),
    release: () => withProgram((port, programId) => port.release({ programId })),
    reset: () =>
      operations === undefined
        ? Promise.resolve(fault("gateway-unavailable"))
        : operations.reset(
            props.name === undefined ? { programId: props.id! } : { name: props.name },
          ),
  });
  // Untracked and unowned, as Solid runs an element's `ref`: `ref={setHandle}` writes a signal,
  // which Solid refuses inside the component's owned scope.
  runWithOwner(null, () => props.ref?.(handle));
  // Claim the fallback under the same owner as the server's public specifier wrapper.
  // ClientOnlyAfterHydration creates owners of its own before reading its fallback.
  const fallback = props.fallback;
  return createComponent(ClientOnlyAfterHydration, {
    fallback,
    get children() {
      return createComponent(MountedProgram, merge(props, { mounted: mountedChanged }));
    },
  });
}

const QUESTION_EXCLUDES = ["name", "id", "entry", "props", "repair", "ref"] as const;

/** The live `question` mounts of each question id on this page, oldest first: only the oldest shows its form. */
const questionPlacements = new Map<
  string,
  {
    holders: readonly object[];
    readonly read: () => readonly object[];
    readonly write: (holders: readonly object[]) => void;
  }
>();

/**
 * Places one `question` mount of `questionId` until the calling owner is disposed. The accessor is
 * reactive: true while no older mount of the question is live, so a second mount of one question
 * renders nothing until the first is gone (one form per question per page).
 */
function placeQuestion(questionId: string): () => boolean {
  let entry = questionPlacements.get(questionId);
  if (entry === undefined) {
    const [read, write] = createSignal<readonly object[]>([], { ownedWrite: true });
    entry = { holders: [], read, write: (holders) => write(() => holders) };
    questionPlacements.set(questionId, entry);
  }
  const held = entry;
  const token = {};
  held.holders = [...held.holders, token];
  held.write(held.holders);
  onCleanup(() => {
    held.holders = held.holders.filter((holder) => holder !== token);
    held.write(held.holders);
    if (held.holders.length === 0 && questionPlacements.get(questionId) === held)
      questionPlacements.delete(questionId);
  });
  return () => held.read()[0] === token;
}

/**
 * `<Program question={ask} />`: the form program of a
 * question `onAsk` issued, as `<Program id props onStatus repair={false}>` with the
 * implementation's props (decoded props plus host-wired `submit` and `cancel`) and status report (a
 * stopped form answers `form-failed`). A classifier question renders the
 * implementation's form instead; it has no program, so `fallback` and `onStatus` are unused. It
 * renders nothing once the question closed, and nothing while an older `question` mount of the same
 * question is live on the page. A `RunQuestion` exists only in the browser after a `generate`
 * answer, so no hydration claims this subtree.
 */
function QuestionProgram(props: ProgramProps): SolidElement {
  if (QUESTION_EXCLUDES.some((key) => props[key] !== undefined)) {
    throw new TypeError("Program question excludes name, id, entry, props, repair and ref");
  }
  const implementation = installedProgramConversations();
  if (implementation === null)
    throw new TypeError("Program question needs the page's conversations implementation");
  const first = props.question;
  // A foreign object throws here, at mount, as wrong addressing does.
  const initial = implementation.questionMount(first);
  return createComponent(Show, {
    get when() {
      return props.question;
    },
    keyed: true,
    children: (question: unknown) => {
      const mount = question === first ? initial : implementation.questionMount(question);
      const placed = placeQuestion((question as { readonly questionId: string }).questionId);
      return createComponent(Show, {
        get when() {
          return placed() && !mount.closed();
        },
        get children() {
          if (mount.kind === "classifier") return mount.render();
          return [
            createComponent(Program, {
              id: mount.programId,
              props: mount.props,
              repair: false,
              get fallback() {
                return props.fallback;
              },
              onStatus: (status: ProgramMountStatus) => {
                mount.status(status);
                props.onStatus?.(status);
              },
            }),
            createComponent(Show, {
              get when() {
                return mount.error();
              },
              children: (message: () => string) => {
                const alert = document.createElement("p");
                alert.setAttribute("role", "alert");
                alert.setAttribute("data-program-question-error", "");
                createEffect(message, (text) => {
                  alert.textContent = text;
                });
                return alert;
              },
            } as never),
          ] as unknown as SolidElement;
        },
      } as never);
    },
  } as never);
}

/** A mount that stopped before it ran: KST_PROGRAM_CLIENT_RENDER_REFUSED with `reason`. */
function stoppedStatus(
  reason: ClientInterpreterRenderReason,
  message: string,
  detail: string,
): ProgramMountStatus {
  return Object.freeze({
    phase: "stopped",
    settledHead: null,
    compatibility: null,
    runningRevision: null,
    streaming: false,
    error: Object.freeze([
      Object.freeze({
        code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
        fault: "system",
        message: `KST_PROGRAM_CLIENT_RENDER_REFUSED: ${message}`,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({ reason, detail }),
        }),
      }),
    ]),
    resetSignals: Object.freeze([]),
  } satisfies ProgramMountStatus);
}

/** The repair runner's `problem` bound. */
const REPAIR_PROBLEM_MAX_CHARS = 8 * 1024;

type RepairState =
  | { readonly kind: "idle" }
  | { readonly kind: "pending" }
  | { readonly kind: "settled"; readonly result: ProgramRepairResult };

function diagnosticText(row: ProgramHostDiagnostic): string {
  return row.message ?? `${row.code}: ${row.repair.id}`;
}

function stoppedNotice(
  error: readonly ProgramHostDiagnostic[],
  reopens: boolean,
  repair: { readonly state: RepairState; readonly request: () => void } | undefined,
): HTMLElement {
  const notice = document.createElement("div");
  notice.setAttribute("role", "alert");
  notice.setAttribute("data-program-stopped", error.map((row) => row.code).join(" "));
  notice.style.cssText = FALLBACK_BLOCK_STYLE;
  notice.textContent = error.map(diagnosticText).join("\n");
  if (reopens) {
    const hint = document.createElement("p");
    hint.style.cssText = FALLBACK_NOTE_STYLE;
    hint.setAttribute("data-program-reopens", "");
    hint.textContent = "This mount reopens when a new revision is saved.";
    notice.append(hint);
  }
  if (repair === undefined) return notice;
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("data-program-repair", "");
  button.style.cssText = FALLBACK_BUTTON_STYLE;
  button.textContent = "Repair";
  button.disabled = repair.state.kind === "pending";
  if (button.disabled) button.style.opacity = "0.5";
  button.addEventListener("click", repair.request);
  notice.append(button);
  if (repair.state.kind !== "idle") {
    const outcome = document.createElement("p");
    outcome.style.cssText = FALLBACK_NOTE_STYLE;
    const state = repair.state;
    outcome.setAttribute(
      "data-program-repair-outcome",
      state.kind === "pending"
        ? "pending"
        : state.result.ok
          ? "started"
          : state.result.diagnostic.code,
    );
    outcome.textContent =
      state.kind === "pending"
        ? "Repair requested…"
        : state.result.ok
          ? `Repair run ${state.result.runId} started.`
          : diagnosticText(state.result.diagnostic);
    notice.append(outcome);
  }
  return notice;
}

/** Whether the stop is a compatibility or program fault that a new saved revision can clear. */
function programStop(status: ProgramMountStatus): boolean {
  return status.error !== null && status.error.some((row) => REPAIRABLE_STOP_CODES.has(row.code));
}

/** Whether the host reopens the stop on a new saved revision: a program stop, or a program with no saved head yet. */
function reopensOnSave(status: ProgramMountStatus): boolean {
  return (
    programStop(status) ||
    (status.error ?? []).some(
      (row) => row.code === "KST_PROGRAM_HEAD_CONFLICT" && row.repair.params?.reason === "missing",
    )
  );
}

/** The Repair offer of a stopped status, or undefined when the host or the stop offers none. */
function repairable(host: ProgramHost | undefined, status: ProgramMountStatus): string | undefined {
  if (typeof host?.repair !== "function" || status.settledHead === null) return undefined;
  return programStop(status) ? status.settledHead : undefined;
}

/** Rendered only in the browser, after hydration. */
function MountedProgram(
  props: ProgramProps & {
    mounted: (handle: ProgramMountHandle | null | undefined) => void;
  },
): SolidElement {
  const host = currentProgramHost();
  let activeHandle: ProgramMountHandle | undefined;
  const [reported, setReported] = createSignal<ProgramMountStatus | undefined>(undefined);
  const status =
    host === undefined
      ? createMemo(() =>
          stoppedStatus(
            "host-missing",
            "this page installs no program host",
            props.id ?? props.name ?? "",
          ),
        )
      : reported;
  const [repairState, setRepairState] = createSignal<RepairState>({ kind: "idle" });
  // A signal write is read back only after the next flush; this flag closes a same-task double click.
  let repairPending = false;
  // Counts the mount's stops: a repair answer belongs to the stop it was asked from.
  let stopEpoch = 0;
  const leaveStop = (): void => {
    stopEpoch += 1;
    repairPending = false;
    if (untrack(repairState).kind !== "idle") setRepairState({ kind: "idle" });
  };
  createEffect(status, (current) => {
    if (current === undefined) return;
    // A mount that left its stop (it reopened on a new revision) starts its next stop afresh.
    if (current.phase !== "stopped") leaveStop();
    props.onStatus?.(current);
  });
  // One request per click, never while one is pending; the answer is shown, never acted on.
  const requestRepair = (
    programId: string,
    expectedHead: string,
    error: readonly ProgramHostDiagnostic[],
  ) => {
    if (repairPending || host?.repair === undefined) return;
    repairPending = true;
    const epoch = stopEpoch;
    setRepairState({ kind: "pending" });
    const problem = error.map(diagnosticText).join("\n").slice(0, REPAIR_PROBLEM_MAX_CHARS);
    void host
      .repair({ programId, expectedHead, ...(problem.trim().length === 0 ? {} : { problem }) })
      .then(
        (result) => {
          if (epoch !== stopEpoch) return;
          repairPending = false;
          setRepairState({ kind: "settled", result });
        },
        (error: unknown) => {
          if (epoch !== stopEpoch) return;
          repairPending = false;
          setRepairState({
            kind: "settled",
            result: Object.freeze({
              ok: false as const,
              diagnostic: stoppedStatus(
                "system-abort",
                "the program host threw at repair",
                error instanceof Error ? `${error.name}: ${error.message}` : String(error),
              ).error![0]!,
            }),
          });
        },
      );
  };
  const notice = createMemo(() => {
    const current = status();
    if (current?.phase !== "stopped" || current.error === null || current.error.length === 0)
      return current?.phase === "running" ? undefined : props.fallback;
    const error = current.error;
    const expectedHead = props.repair === false ? undefined : repairable(host, current);
    const programId = activeHandle?.programId?.() ?? props.id;
    return stoppedNotice(
      error,
      host !== undefined && reopensOnSave(current),
      expectedHead === undefined
        ? undefined
        : {
            state: repairState(),
            request: () => {
              if (programId !== undefined) requestRepair(programId, expectedHead, error);
            },
          },
    );
  });
  // A memo accessor is a reactive child for Solid's `insert`, as a compiled `{notice()}` is.
  const view = notice as unknown as SolidElement;
  if (host === undefined) {
    props.mounted(null);
    return view;
  }

  // Program source is authored code. Its own root keeps a program mounted inside a host scope
  // (Helm workspace) in the authored reactive journal.
  const owner = createRoot(
    () => {
      const root = getOwner()!;
      markClientAuthoredReactiveScope(root);
      return root;
    },
    { transparent: true },
  );
  const container = document.createElement("div");
  container.setAttribute("data-program-mount", "");
  const live = merge(() => props.props ?? {}) as Readonly<Record<string, unknown>>;
  // Memos compare by value: a getter that re-runs for another reason (`id={program().id}` while
  // `program().label` changes) must not remount.
  const programId = createMemo(() => props.id);
  const programName = createMemo(() => props.name);
  const entryId = createMemo(() => props.entry);
  createEffect(
    () => [programId(), programName(), entryId()] as const,
    ([programId, name, entryId]) => {
      let handle: ProgramMountHandle;
      try {
        handle = host.mount({
          ...(name === undefined ? { programId: programId! } : { name }),
          ...(entryId === undefined ? {} : { entryId }),
          props: live,
          container,
          owner,
        });
      } catch (error) {
        // A host that throws instead of reporting stops this mount only.
        const cause = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        setReported(stoppedStatus("system-abort", "the program host threw at mount", cause));
        return undefined;
      }
      activeHandle = handle;
      props.mounted(handle);
      leaveStop();
      setReported(handle.status());
      const unsubscribe = handle.subscribe((next) => {
        setReported(next);
      });
      return () => {
        unsubscribe();
        activeHandle = undefined;
        props.mounted(undefined);
        handle.dispose();
        // A remount starts from an empty container whatever the released instance left.
        container.replaceChildren();
      };
    },
  );
  return [container, view];
}
