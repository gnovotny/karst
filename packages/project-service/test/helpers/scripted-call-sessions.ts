/**
 * Call sessions over a scripted target coordinator's `withPreparedCandidate`, as the authoring
 * coordinator opens them (`session`): one per invocation id, steps on one FIFO, the step's request
 * at the session's basis. A prepared or refused candidate pins the session's basis
 * and draft generation before its view reads it, as the coordinator's does.
 */
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  applicationCallInputKeyV1,
  createSourceTargetCallSessionV1,
  sourceCallInputKeyV1,
} from "../../src/source-target-call-session.js";
import type { SourceTargetCallSessionV1 } from "../../src/source-target-call-session.js";
import type {
  SourceTargetAuthoringCoordinatorV1,
  SourceTargetCallApplicationStepV1,
  SourceTargetCallSourceStepV1,
  SourceTargetCallStepV1,
} from "../../src/source-target-authoring.js";

type Prepared = {
  readonly kind: string;
  readonly basis?: unknown;
  readonly candidate?: { readonly basis?: unknown };
  readonly draft?: { readonly generation: number };
  readonly result?: { readonly basis?: unknown; readonly draft?: { readonly generation: number } };
};
export function scriptedCallSessions(
  // oxlint-disable-next-line typescript/no-explicit-any -- any scripted coordinator's form
  withPreparedCandidate: (
    request: any,
    consume: (preview: any) => Promise<unknown>,
    step: { readonly key?: unknown },
  ) => Promise<unknown>,
) {
  /** Every session opened, by invocation id, closed ones included. */
  const opened = new Map<string, SourceTargetCallSessionV1>();
  const live = new Map<string, SourceTargetCallSessionV1>();
  /** The invocations whose session's close released what it kept, in order. */
  const released: string[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const turn = (action: () => Promise<void>) => {
    const next = tail.then(action);
    tail = next.catch(() => undefined);
    return next.catch(() => undefined);
  };
  function session(
    attachmentKey: string,
    invocationId: string,
    view?: Parameters<SourceTargetCallSessionV1["attach"]>[0],
  ): SourceTargetCallSessionV1 {
    let open = live.get(invocationId);
    if (open === undefined) {
      open = createSourceTargetCallSessionV1({
        invocationId,
        attachmentKey,
        turn,
        async step(current, step, answers) {
          try {
            const basis = current.basis ?? step.request.basis;
            return (await withPreparedCandidate(
              { ...step.request, ...(basis === undefined ? {} : { basis }) } as never,
              (async (prepared: Prepared) => {
                const read = prepared.kind === "result" ? prepared.result : prepared;
                const pinned = read?.basis ?? prepared.candidate?.basis;
                if (pinned !== undefined && read?.draft !== undefined)
                  current.pin(pinned as never, read.draft.generation);
                return (step.consume as (preview: unknown, read: unknown) => Promise<unknown>)(
                  prepared,
                  answers,
                );
              }) as never,
              step,
            )) as string | undefined;
          } catch (error) {
            return step.fault(error);
          }
        },
        async closed(closing, release) {
          if (live.get(invocationId) === closing) live.delete(invocationId);
          if (release) await turn(async () => void released.push(invocationId));
        },
      });
      live.set(invocationId, open);
      opened.set(invocationId, open);
    }
    if (view !== undefined) open.attach(view);
    return open;
  }
  return { session, opened, released };
}

/**
 * Offers `request` as one step of call `invocationId`'s session on a real coordinator, as a
 * streamed preview does with a complete candidate (keyed, so its preparation stays live for the
 * call's later steps and its save; `keyed: false` keeps nothing, as a projection); resolves with
 * what `consume` returned once the step ran.
 */
export async function offerCallStep<T, R extends SourceTargetCallStepV1["request"]>(
  coordinator: Pick<SourceTargetAuthoringCoordinatorV1, "session">,
  invocationId: string,
  request: R,
  consume: (preview: PreviewOf<R>) => Promise<T>,
  options: { readonly keyed?: boolean } = {},
): Promise<T> {
  const session = coordinator.session(request.attachmentKey, invocationId as never);
  let outcome: { value: T } | { error: unknown } | undefined;
  const key = () =>
    "applicationWrite" in request
      ? applicationCallInputKeyV1(
          ownApplicationWriteRequestV1(request.applicationWrite, { host: true, routable: true })
            .operations,
        )
      : sourceCallInputKeyV1({
          adapter: request.adapter,
          request: request.adapter.ownRequest(request.request),
        });
  await session.offer({
    ...(options.keyed === false ? {} : { key: key() }),
    request,
    consume: async (preview: SourceTargetCallPreviewV1) => {
      try {
        outcome = { value: await consume(preview as PreviewOf<R>) };
      } catch (error) {
        outcome = { error };
        throw error;
      }
      return undefined;
    },
    fault: (error: unknown) => {
      outcome ??= { error };
      return undefined;
    },
  } as SourceTargetCallStepV1);
  if (outcome === undefined) throw new Error("the step did not run: its session is not open");
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}
type SourceTargetCallPreviewV1 = Parameters<SourceTargetCallStepV1["consume"]>[0];
/** What a step of `R` hands its view: a source candidate or an `application_write` prefix. */
type PreviewOf<R> = Parameters<
  (R extends { readonly applicationWrite: unknown }
    ? SourceTargetCallApplicationStepV1
    : SourceTargetCallSourceStepV1)["consume"]
>[0];
