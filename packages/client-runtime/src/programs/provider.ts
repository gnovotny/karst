import type { Component, Element as SolidElement } from "solid-js";
import type { Conversation } from "../conversations.js";

/**
 * Structural contract of the `karst/programs` provider (revision 6). The Karst
 * runtime installs one provider per page on `globalThis[Symbol.for("karst.programs.provider.v7")]`;
 * `karst/programs` (which re-exports this module) never bundles a provider, so an
 * ejected app or a server render has none.
 *
 * The request and result shapes mirror the project gateway's generation codecs
 * (`@karst/browser-shell` `program-protocol.ts`). A service refusal, a transport failure
 * and a request that got no answer within the provider's bound are data: a coded refusal
 * (`{ ok: false, code, reason, ... }`). Arguments of the wrong shape (a blank prompt, an invalid
 * Program ID or revision identity, a request over the gateway's 32 KiB body bound) reject with a
 * `TypeError`. There is no `retry`, history or restore export: an application retries by calling
 * the mount handle again.
 */
export interface ProgramsRefusal {
  readonly ok: false;
  readonly code: string;
  readonly reason: string;
  readonly [detail: string]: unknown;
}

export interface GenerateOptions {
  readonly persistence?: "ephemeral" | "durable";
  /**
   * Called once for each `chat` or `dialog` question this run asks, an agent's form program or the classifier's question (`kind`); the application places it with
   * `<Program question={ask} />`. Implies `interactive` and wins over the built-in modal
   * Not called for a `joined: true` result.
   * Delivery lasts until the run settles or the Solid owner that called `generate` is disposed,
   * whichever comes first (a call from an event handler has no owner). Disposing that owner closes
   * the delivered questions (`ask.closed()` turns true) and calls `onAsk` no more; the run goes on,
   * and the page's transcript or modal host shows its open questions instead.
   */
  readonly onAsk?: (ask: RunQuestion) => void;
  /**
   * The run may ask the user; its questions show in the program's conversation transcript, else
   * the page's modal host. Without `onAsk` or `interactive` a run cannot ask (KST_QUESTION_REQUEST_INVALID
   * `non-interactive`). `onAsk` or `interactive` without the page's conversations implementation
   * refuses KST_CONVERSATION_API_OUTSIDE_BROWSER.
   */
  readonly interactive?: boolean;
}
/**
 * One question a `generate` run asks, issued to `onAsk`. Mount it with
 * `<Program question={ask} />`; an object not issued by `onAsk` is a TypeError there.
 * `program`: an agent's `await_program` form program. `classifier`: the classifier's question, rendered by the host from
 * the classifier's saved record (always `chat`; `questionId` is the record's turn id).
 */
export type RunQuestion =
  | (RunQuestionBase & {
      readonly kind: "program";
      /** The form program that renders the question. */
      readonly programId: string;
      readonly placement: "chat" | "dialog";
    })
  | (RunQuestionBase & { readonly kind: "classifier"; readonly placement: "chat" });
interface RunQuestionBase {
  readonly questionId: string;
  readonly runId: string;
  /**
   * Reactive: true once the question was answered (here or in another tab), cancelled, or its run
   * ended, and once the owner that called `generate` was disposed: the question then shows in the
   * page's transcript or modal host, not through this object.
   */
  readonly closed: () => boolean;
}
export interface ProgramHandle {
  generate(prompt: string, options?: GenerateOptions): Promise<GenerateResult>;
  status(): Promise<StatusResult>;
  cancel(): Promise<CancelResult>;
  repair(problem?: string): Promise<RepairResult>;
  save(): Promise<SaveResult>;
  release(): Promise<ReleaseResult>;
  reset(): Promise<{ readonly ok: true; readonly programId: string | null } | ProgramsRefusal>;
  /**
   * The chat of the mount's program, created on first
   * read; it subscribes once its `state` is read. An `id` mount's chat is that program's. A named
   * mount's follows its current program and switches on `reset` or a rebind; before the first
   * program it is empty, and a `send` then runs `generate(text)` (the mount's site, default
   * persistence) while later sends wait until that program's chat exists; a create joined from
   * another caller delivers the text as a chat send instead. Sends made before the mount knows its
   * name's program wait for it, and each waiting send picks its program when it runs (after a
   * `reset` it goes to the next program). Sends and `cancel` are otherwise the chat's commands (queued while a turn or run is active; KST_PROGRAM_ENDED once the program
   * ended). Without the page's conversations implementation its state stays empty and `send`
   * refuses KST_CONVERSATION_API_OUTSIDE_BROWSER. The handle exists only in the browser.
   */
  readonly conversation: Conversation;
}
/**
 * The identity of the generation run this handle started. `joined`: the mount's name had no
 * program and another caller (another mount of the name, another tab) was already creating it;
 * this call joined that create, `programId` and `runId` are its, and this prompt was not run.
 */
export type GenerateResult =
  | {
      readonly ok: true;
      readonly programId: string;
      readonly runId: string;
      readonly joined?: true;
    }
  | ProgramsRefusal;

/** A generation run as a page sees it (never the requesting browser client). */
export interface GenerationRun {
  readonly runId: string;
  readonly origin: "application" | "helm-repair";
  /** `settled`: the run's turn ended after it settled `settledRevisionId` (saved or, while ephemeral, in memory). */
  readonly status: "running" | "settled" | "exhausted" | "cancelled" | "interrupted" | "failed";
  /** Source mutation calls made by the run's conversation. */
  readonly submissions: number;
  readonly expectedHead: string | null;
  readonly startedAt: string;
  readonly settledAt: string | null;
  /** The run's latest own settled revision, or null. */
  readonly settledRevisionId: string | null;
  /** Coded reasons the run stopped. */
  readonly diagnostics: readonly {
    readonly code: string;
    readonly reason?: string;
    readonly detail?: string;
  }[];
}

export type StatusResult =
  | {
      readonly ok: true;
      readonly programId: string;
      /** The settled head (equal to `settledHead`): the latest admitted revision, or null before the first admission. */
      readonly head: string | null;
      /**
       * `ephemeral` until saved; an ephemeral program ends on `release`, Discard or a restart, and
       * an application-generated one also 10 minutes after no page had it open (`closed`).
       */
      readonly persistence: "ephemeral" | "durable";
      /** The latest complete admitted revision, saved or not; null before the first. */
      readonly settledHead: string | null;
      /** The durably saved head; null while ephemeral. */
      readonly savedHead: string | null;
      /** `pending` while the reserving run runs, `fulfilled` once a head exists, else `unfulfilled`. */
      readonly reservation: "pending" | "fulfilled" | "unfulfilled" | null;
      /** The current or latest run. */
      readonly run: GenerationRun | null;
      /** The running run waits for the user: one of its questions is open (always false after a restart). */
      readonly asking: boolean;
      /** KST_PROGRAM_GENERATION_RECORD_UNREADABLE when the generation record could not be read or written. */
      readonly generationUnavailable?: { readonly code: string; readonly message: string };
    }
  | ProgramsRefusal;

export type CancelResult =
  /**
   * The cancel is accepted and pending: `run` is the run as it was, usually still `running`. It
   * settles `cancelled` (or `settled`, when a settlement won the race) later; read it with `status`.
   */
  | {
      readonly ok: true;
      readonly programId: string;
      readonly runId: string;
      readonly run: GenerationRun | null;
    }
  | ProgramsRefusal;

export type RepairResult =
  | { readonly ok: true; readonly programId: string; readonly runId: string }
  | ProgramsRefusal;

/**
 * Saved under the same Program ID and head: nothing remounts, and it no longer ends on `release`
 * or a restart. A retry of a completed save answers the same. Refusals: KST_PROGRAM_HEAD_CONFLICT (another settled
 * head; its `currentHead` is in `diagnostic.repair.params`), KST_PROGRAM_ENDED (ended), KST_PROGRAM_SAVE_REFUSED
 * (`already-durable`, `incompatible`; the unsaved program is intact), KST_PROGRAM_SAVE_UNSETTLED (the
 * write failed or its outcome is unknown: call `save` again, which resolves it).
 */
export type SaveResult =
  | { readonly ok: true; readonly programId: string; readonly savedHead: string }
  | ProgramsRefusal;

/**
 * `ephemeral`: this call ended the program; named mounts show fallback, ID mounts stop with
 * KST_PROGRAM_ENDED and later references to the ID report KST_PROGRAM_ENDED. The answer comes once it ended, before in-flight server calls finished
 * draining; a failed teardown step is reported on the project's status (KST_RUNTIME_OPERATION_FAILED), not here.
 * Committed application data stays. `durable`: it is saved, so release changed nothing. An
 * already ended program refuses KST_PROGRAM_ENDED; an unknown one KST_PROGRAM_HEAD_CONFLICT `missing`.
 */
export type ReleaseResult =
  | { readonly ok: true; readonly programId: string; readonly persistence: "ephemeral" | "durable" }
  | ProgramsRefusal;

/** Props of `<Program>`; mirrors the runtime mount component. */
export type ProgramProps =
  | ((Readonly<{ name: string; id?: never }> | Readonly<{ id: string; name?: never }>) & {
      readonly question?: never;
      readonly ref?: (handle: ProgramHandle) => void;
      /** The client entry to render; the program's default entry when absent. */
      readonly entry?: string;
      /** Forwarded live to the program's entry component. */
      readonly props?: Readonly<Record<string, unknown>>;
      /** Rendered on the server, while the document hydrates, and when no provider is installed. */
      readonly fallback?: SolidElement;
      /** Every mount status change; the status shape is the provider's. */
      readonly onStatus?: (status: any) => void;
      /**
       * Whether a stopped mount's notice offers an explicit Repair (default true). Pass false where the
       * surrounding surface has its own repair control.
       */
      readonly repair?: boolean;
    })
  /**
   * Mounts the form of a question that `generate`'s `onAsk` issued. A `program` question mounts the
   * form program with its decoded props plus host-wired `submit` and `cancel`; a stopped form is
   * reported as `form-failed`. A `classifier` question renders the classifier's form, which answers the classifier directly (no
   * program, so `fallback` and `onStatus` are unused). The mount renders nothing once the question
   * closes, and nothing while another `question` mount of the same question is live on the page
   * (the older one shows the form). It excludes `name`, `id`, `entry`, `props`, `repair` and `ref`
   * (TypeError at mount).
   */
  | Readonly<{
      question: RunQuestion;
      name?: never;
      id?: never;
      entry?: never;
      props?: never;
      repair?: never;
      ref?: never;
      fallback?: SolidElement;
      onStatus?: (status: any) => void;
    }>;

/**
 * Provider contract (revision 6: classifier run questions; revision 5 added `onAsk` and `interactive`).
 * The provider is read once, when `<Program>` renders, so the browser shell must install it
 * before the app boots. The server render has no provider and renders `fallback` inside the one
 * component owner `index.ts` always creates, so while hydrating the provider's `Program`
 * must render `props.fallback` itself and create no owner of its own before it (a wrapper
 * component, `createRoot` or memo would shift every later sibling's hydration id). It mounts the
 * program only after hydration ended.
 */
export interface ProgramsProviderV7 {
  readonly revision: 7;
  readonly Program: Component<ProgramProps>;
}

const PROVIDER = Symbol.for("karst.programs.provider.v7");

/** The installed provider, looked up at call time, or null. */
export function selectedProvider(): ProgramsProviderV7 | null {
  const candidate = (globalThis as Record<PropertyKey, unknown>)[PROVIDER];
  return candidate !== null &&
    typeof candidate === "object" &&
    (candidate as { revision?: unknown }).revision === 7
    ? (candidate as ProgramsProviderV7)
    : null;
}
