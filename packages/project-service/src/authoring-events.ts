import type { ProjectActivityEventV1 } from "./activity.js";
import type { AgentAttachmentsV1 } from "./attachment.js";
import type { AttachmentStateV1 } from "./attachment-coordinator.js";
import type { HelmProgramLinkV1 } from "./helm-session.js";
import type { InterpretedTransitionV1 } from "./interpreted-successor-issuer.js";
import type { PostedIssuedRecordV1 } from "./publication-crossing.js";
import type { ProgramChangeEvent } from "./program-activation-port.js";
import type { ProgramGenerationChange } from "./program-generation.js";
import type { ProgramNameChange, ProgramOwnersChangeV1 } from "./program-ids.js";
import type { ProgramQuestionChange } from "./program-questions.js";
import type { ServedReleaseUpdateV1 } from "./served-release.js";
import type { SessionCatalogValuesV1 } from "./session-catalog-values.js";

/**
 * Everything serving hears from authoring, on one port in one order: served-release updates,
 * issued client records, activity, history changes (accepted progress included), the attachment
 * coordinator's state, program, owner, name, generation, run, question, link and created-program
 * changes, the session's catalog values and the agent attachment registry's grants. Every event is
 * data a message port can carry.
 */
export type AuthoringEventV1 =
  | { readonly kind: "served"; readonly update: ServedReleaseUpdateV1 }
  /**
   * An issued client record authoring's builds now lease (`publication-crossing.ts`), or a new
   * transition into one serving holds (posted as its id); serving holds it until its release.
   */
  | {
      readonly kind: "issued-record";
      readonly record: PostedIssuedRecordV1;
      readonly transition?: InterpretedTransitionV1;
    }
  /** Authoring released its last lease of the record: serving drops its copy. */
  | { readonly kind: "issued-record-released"; readonly id: string }
  | { readonly kind: "activity"; readonly event: ProjectActivityEventV1 }
  /** History's status or selection may have moved: read it again. */
  | { readonly kind: "history-changed" }
  /** The attachment coordinator's whole state; null once none runs. */
  | { readonly kind: "attachments"; readonly state: AttachmentStateV1 | null }
  | { readonly kind: "program"; readonly event: ProgramChangeEvent }
  | { readonly kind: "program-generation"; readonly change: ProgramGenerationChange }
  | { readonly kind: "program-name"; readonly change: ProgramNameChange }
  /** Owners indexed since the previous one, for serving's mirror (`program-owners-mirror.ts`). */
  | { readonly kind: "program-owners"; readonly change: ProgramOwnersChangeV1 }
  | { readonly kind: "program-question"; readonly change: ProgramQuestionChange }
  /** The session's catalog values; null before the session authorities open and after they close. */
  | { readonly kind: "catalog-values"; readonly values: SessionCatalogValuesV1 | null }
  /**
   * Every program with a linked conversation, posted at startup and after each link in the task
   * its write settled, for Helm's copy (`helm-mirror.ts`). Links are never removed, and the whole
   * set travels, so the last event is the set.
   */
  | { readonly kind: "program-links"; readonly links: readonly HelmProgramLinkV1[] }
  /** A conversation was recorded as a program's creator, or a program ended: Helm re-reads its list. */
  | { readonly kind: "created-programs" }
  /** The agent attachment registry's whole state, after each change: Helm's attachment view. */
  | { readonly kind: "agent-attachments"; readonly attachments: AgentAttachmentsV1 };

/** The port as serving reads it. */
export interface AuthoringEventsV1 {
  /**
   * `listener` receives every later event, in post order, until the returned function runs. Events
   * posted before it are not replayed, except the state the `initially` reader returns, delivered
   * first; the reader may refuse a subscriber that would hold a torn copy by throwing.
   */
  subscribe(listener: (event: AuthoringEventV1) => void): () => void;
}

/** The port as authoring writes it. */
export interface AuthoringEventSinkV1 {
  /**
   * Delivered to every subscriber in post order. A post made while an event is being delivered
   * waits for it, as a message would. A listener error fails no post: it goes to `report`, as a
   * message's would never reach its sender.
   */
  post(event: AuthoringEventV1): void;
  /** True while an event is being delivered: a post now is queued behind it. */
  readonly delivering: boolean;
  /** `read` returns the state a new subscriber starts from, or throws to refuse it. One reader. */
  initially(read: () => readonly AuthoringEventV1[]): void;
}

export type AuthoringEventPortV1 = AuthoringEventsV1 & AuthoringEventSinkV1;

/**
 * `report` receives each listener error, with the event it was delivering. It must not throw.
 */
export function createAuthoringEvents(
  report: (error: unknown, event: AuthoringEventV1) => void,
): AuthoringEventPortV1 {
  // Replaced, never mutated: a delivery iterates the list it started with, without a copy per event.
  let listeners: readonly ((event: AuthoringEventV1) => void)[] = [];
  let read: (() => readonly AuthoringEventV1[]) | undefined;
  const queue: AuthoringEventV1[] = [];
  let delivering = false;
  const deliver = (event: AuthoringEventV1): unknown[] => {
    const errors: unknown[] = [];
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  };
  return Object.freeze({
    subscribe(listener: (event: AuthoringEventV1) => void) {
      const initial = read?.() ?? [];
      listeners = [...listeners, listener];
      for (const event of initial) listener(event);
      return () => {
        listeners = listeners.filter((candidate) => candidate !== listener);
      };
    },
    post(event: AuthoringEventV1) {
      if (delivering) {
        queue.push(event);
        return;
      }
      delivering = true;
      try {
        for (
          let next: AuthoringEventV1 | undefined = event;
          next !== undefined;
          next = queue.shift()
        )
          for (const error of deliver(next)) report(error, next);
      } finally {
        delivering = false;
      }
    },
    get delivering() {
      return delivering;
    },
    initially(next: () => readonly AuthoringEventV1[]) {
      if (read !== undefined)
        throw new TypeError("the authoring event port has its initial reader");
      read = next;
    },
  });
}
