/**
 * A call session: one tool call's state on its target's authoring coordinator, keyed by invocation
 * id, from the first of its stream binding the target or its save arriving, to its preview's end or
 * the end of its save's turn. Every step is a turn on the target's FIFO. Memory only: a session
 * writes nothing durable and changes no fingerprint, record or order of record and commit.
 */
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import type { SourceMutationAdapterV1 } from "@karst/authoring-surface/source-authoring-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import { workMark } from "@karst/crypto/work";
import { canonicalDigest, type JsonValue } from "./atomic-store.js";
import type { ApplicationBatchChainV1 } from "./program-template-fill.js";
import type {
  SourceTargetCallStepV1,
  SourceTargetCandidateV1,
  SourceTargetPreviewConfirmationV1,
  SourceTargetPreviewShapeReadV1,
} from "./source-target-authoring.js";
import {
  recordPreviewAnswerV1,
  type SourceTargetPreviewAnswerV1,
  type SourceTargetPreviewAnswersV1,
} from "./source-target-preview-answers.js";

/**
 * A call's preparation input, shared by its stream's decoder, its session and its save: `head`
 * digests what is not an entry (the adapter, request fields other than `files` and `metadata`),
 * `entries` one digest per `files[]` or `operations[]` entry (an `apply_patch` is one entry).
 * Revision metadata is no input: the save commits its own. Declared renames and rename answers are
 * none either: preparation never reads them, and a step or the save declares its own on the
 * prepared plan. Only equality reads it now (`sameCallInputKeyV1`).
 */
export interface SourceTargetCallInputKeyV1 {
  readonly head: string;
  readonly entries: readonly string[];
}

/** A source request's key: the adapter's owned request. */
export function sourceCallInputKeyV1(input: {
  readonly adapter: SourceMutationAdapterV1;
  readonly request: Readonly<Record<string, unknown>>;
}): SourceTargetCallInputKeyV1 {
  const { metadata: _metadata, ...request } = input.request;
  const { files, ...rest } = request;
  const listed = Array.isArray(files);
  return Object.freeze({
    head: canonicalDigest({
      adapter: input.adapter.id,
      request: listed ? rest : null,
    }),
    entries: Object.freeze(
      listed ? (files as readonly unknown[]).map(canonicalDigest) : [canonicalDigest(request)],
    ),
  });
}

/** An `application_write` batch's key: one entry per owned operation. */
export function applicationCallInputKeyV1(
  operations: readonly ApplicationOperationV1[],
): SourceTargetCallInputKeyV1 {
  return Object.freeze({
    head: "application_write",
    entries: Object.freeze(operations.map(canonicalDigest)),
  });
}

export function sameCallInputKeyV1(
  left: SourceTargetCallInputKeyV1 | undefined,
  right: SourceTargetCallInputKeyV1 | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.head === right.head &&
    left.entries.length === right.entries.length &&
    left.entries.every((entry, index) => entry === right.entries[index])
  );
}

/**
 * `open`: steps prepare. `quiet`: a hold no question can settle; no later step prepares and what
 * painted stays. `saving`: the call's save arrived; nothing runs but the save's turn. `closed`.
 */
export type SourceTargetCallSessionStateV1 = "open" | "quiet" | "saving" | "closed";

/** The plan a save holds before its pending record and commit, as its view may paint it. */
interface SavePlan {
  readonly candidate: Omit<SourceTargetCandidateV1, "replacements">;
  readonly plan: JsonValue;
  confirmation(): SourceTargetPreviewConfirmationV1;
  readonly shape: SourceTargetPreviewShapeReadV1;
}

/** The session's view: the streamed preview that drives it. */
export interface SourceTargetCallSessionViewV1 {
  /** The call's save arrived: the call's question closes. */
  arrived(): void;
  /**
   * A `source_edit` or `apply_patch` call's view only: paints its save's plan under the call's
   * epoch and answers what became of it (`painted`, or why not). Never rejects.
   */
  save?(plan: SavePlan): Promise<string>;
}

export interface SourceTargetCallSessionV1 {
  readonly invocationId: string;
  readonly attachmentKey: string;
  readonly state: SourceTargetCallSessionStateV1;
  /**
   * The call's operations chain: the fold its last planned `application_write` batch left. Another
   * writer's preparation on the target closes it (`tip` cleared).
   */
  readonly chain: ApplicationBatchChainV1;
  /** The person's answers so far, at the session's basis; undefined until one is recorded. */
  readonly answers: SourceTargetPreviewAnswersV1 | undefined;
  /** The basis its first candidate read. */
  readonly basis: SourceTargetBasisV1 | undefined;
  /**
   * Pins the basis and stored draft generation a candidate read, on its first; false (nothing
   * pinned) when the stored draft's generation moved since.
   */
  pin(basis: SourceTargetBasisV1, generation: number): boolean;
  attach(view: SourceTargetCallSessionViewV1): void;
  /** The newest input: one step is queued unless one is; it takes the newest when it runs. */
  offer(input: SourceTargetCallStepV1): Promise<void>;
  /** Replaces the answers and queues one step of the newest input. */
  record(answer: SourceTargetPreviewAnswerV1): "recorded" | "closed" | "invalid-answer";
  /** A hold no question can settle: no later step prepares. */
  quiet(): void;
  /**
   * The call's save arrived, before it waits for its turn: the question closes and answers close.
   * A running step finishes; the save then adopts it or derives from it. A second arrival does
   * nothing.
   */
  arrive(): void;
  /**
   * The save holds its plan, before its pending record and commit: the view paints `plan` (none
   * when the save adopted a candidate that painted it, or relays a confirmation). `kind`: the save
   * path, an `application_write` batch's or a source save's; `adopted`: the save took the live
   * candidate. Never rejects.
   */
  saved(
    kind: "application" | "source",
    adopted: boolean,
    plan: SavePlan | undefined,
  ): Promise<void>;
  /**
   * The preview ended: no step runs; settles once the steps queued so far ran. A saving session
   * stays the save's until its turn ends.
   */
  close(): Promise<void>;
  /** The save's turn ended. */
  end(): void;
  /** Settles once every turn queued so far has run. */
  idle(): Promise<void>;
}

/**
 * A session with a view marks what became of its call: `project-service.call-session.arrived`
 * (`running`: none, waited), `.step` for each step with an outcome (`kind`: application,
 * source, partial; `outcome`) and `.saved` (`kind`, `adopted`, `paint`: none or the view's
 * answer). A step's mark reads the view the step started with: an outcome that ends the call's
 * preview clears the view before the step returns.
 */
export function createSourceTargetCallSessionV1(ports: {
  readonly invocationId: string;
  readonly attachmentKey: string;
  /** Runs `action` on the target's FIFO; never rejects. */
  readonly turn: (action: () => Promise<void>) => Promise<void>;
  /**
   * One step on its turn: prepares `input` and hands the result to its view, with the answers the
   * step read; answers the step's outcome, undefined when it has none. Never rejects: a fault is
   * the view's.
   */
  readonly step: (
    session: SourceTargetCallSessionV1,
    input: SourceTargetCallStepV1,
    answers: SourceTargetPreviewAnswersV1 | undefined,
  ) => Promise<string | undefined>;
  /** The session closed or ended: it leaves its coordinator. `release`: release what it keeps. */
  readonly closed: (session: SourceTargetCallSessionV1, release: boolean) => Promise<void>;
}): SourceTargetCallSessionV1 {
  let state: SourceTargetCallSessionStateV1 = "open";
  let view: SourceTargetCallSessionViewV1 | undefined;
  let answers: SourceTargetPreviewAnswersV1 | undefined;
  let basis: SourceTargetBasisV1 | undefined;
  let generation: number | undefined;
  let newest: SourceTargetCallStepV1 | undefined;
  /** The newest input, or the answers, changed since a step last took them. */
  let pending = false;
  let queued: Promise<void> | undefined;
  let running = false;
  let tail: Promise<void> = Promise.resolve();
  function schedule(): Promise<void> {
    if (queued !== undefined) return queued;
    const turn = ports.turn(async () => {
      queued = undefined;
      if (state !== "open" || !pending || newest === undefined) return;
      pending = false;
      const input = newest;
      running = true;
      const marked = view !== undefined;
      try {
        const stepped = await ports.step(session, input, answers);
        // A step the save's arrival overtook ends without an outcome of its own; it still counts
        // as a decoded candidate.
        const outcome = stepped ?? (session.state === "saving" ? "saving" : undefined);
        if (outcome !== undefined && marked)
          workMark("project-service.call-session.step", {
            kind:
              "applicationWrite" in input.request
                ? "application"
                : input.key === undefined
                  ? "partial"
                  : "source",
            outcome,
          });
      } finally {
        running = false;
      }
    });
    queued = turn;
    tail = turn;
    return turn;
  }
  const session: SourceTargetCallSessionV1 = {
    invocationId: ports.invocationId,
    attachmentKey: ports.attachmentKey,
    chain: {},
    get state() {
      return state;
    },
    get answers() {
      return answers;
    },
    get basis() {
      return basis;
    },
    pin(read, readGeneration) {
      if (generation !== undefined && generation !== readGeneration) return false;
      basis ??= read;
      generation ??= readGeneration;
      return true;
    },
    attach(attached) {
      if (state !== "closed") view = attached;
    },
    offer(input) {
      if (state !== "open") return tail;
      newest = input;
      pending = true;
      return schedule();
    },
    record(answer) {
      if (state !== "open") return "closed";
      const recorded = recordPreviewAnswerV1(answers, answer);
      if (recorded === "invalid-answer") return recorded;
      answers = recorded;
      if (newest !== undefined) {
        pending = true;
        void schedule();
      }
      return "recorded";
    },
    quiet() {
      if (state === "open") state = "quiet";
    },
    arrive() {
      if (state !== "open" && state !== "quiet") return;
      state = "saving";
      newest = undefined;
      if (view === undefined) return;
      workMark("project-service.call-session.arrived", { running: running ? "waited" : "none" });
      view.arrived();
    },
    async saved(kind, adopted, plan) {
      const painting = view;
      if (painting === undefined) return;
      const paint =
        plan === undefined || painting.save === undefined ? "none" : await painting.save(plan);
      workMark("project-service.call-session.saved", { kind, adopted, paint });
    },
    close() {
      if (state === "closed") return tail;
      view = undefined;
      // The save's turn ends the session it arrived on.
      if (state === "saving") return tail;
      state = "closed";
      newest = undefined;
      // The release queues behind the steps; the caller waits for the steps only.
      const steps = tail;
      tail = ports.closed(session, true);
      return steps;
    },
    end() {
      if (state === "closed") return;
      state = "closed";
      view = undefined;
      newest = undefined;
      void ports.closed(session, false);
    },
    idle: () => tail,
  };
  return session;
}
