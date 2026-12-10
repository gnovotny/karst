/**
 * The text of a failure of the project's own server code: an uncoded failure in a server function
 * (the caller gets a bare KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `handler`) or an HTTP
 * entry (KST_UNCODED_INTERNAL_ERROR), or an interpreted function's or entry's
 * KST_INTERPRETED_FORM_UNSUPPORTED, which answers by that code. An uncoded failure's answer never
 * holds the text, so this is where the error itself goes. Each one is a project activity note (terminal and
 * `activity.log`, an external agent's route) and stays in a ring read_server_failures serves, since
 * a Helm conversation's agent reads neither. The ring lasts as long as this service.
 */
import {
  escapeHandlerFailureText,
  type HandlerFailureRow,
} from "@karst/app-host/project-service-child-channels";
import type { ProjectActivityEmit } from "./activity.js";

/** The most failures read_server_failures returns. */
const SERVER_FUNCTION_FAILURES_MAX = 20;
/** A row is the child's: bound it again where it enters this process. */
const FAILURE_TEXT_MAX = 2000;

interface ServerFunctionFailureV1 extends HandlerFailureRow {
  readonly at: string;
}

export interface ServerFunctionFailures {
  record(failure: HandlerFailureRow): void;
  /** Oldest first. */
  read(): readonly ServerFunctionFailureV1[];
  /** How many failures were recorded so far: a mark for {@link ServerFunctionFailures.since}. */
  mark(): number;
  /** The failures recorded after `mark` that the ring still holds, oldest first. */
  since(mark: number): readonly ServerFunctionFailureV1[];
}

export function createServerFunctionFailures(
  emit: ProjectActivityEmit,
  now: () => Date = () => new Date(),
): ServerFunctionFailures {
  const failures: ServerFunctionFailureV1[] = [];
  let recorded = 0;
  return Object.freeze({
    record(failure: HandlerFailureRow) {
      recorded += 1;
      const kept = Object.freeze({
        at: now().toISOString(),
        entry: failure.entry.slice(0, 256),
        ...(failure.invocationId === undefined
          ? {}
          : { invocationId: failure.invocationId.slice(0, 256) }),
        text: failure.text.slice(0, FAILURE_TEXT_MAX),
      });
      failures.push(kept);
      if (failures.length > SERVER_FUNCTION_FAILURES_MAX) failures.shift();
      emit({
        kind: "note",
        component: "server",
        level: "error",
        message: escapeHandlerFailureText(`${kept.entry} failed: ${kept.text}`),
        ...(kept.invocationId === undefined ? {} : { detail: { invocationId: kept.invocationId } }),
      });
    },
    read: () => Object.freeze([...failures]),
    mark: () => recorded,
    since: (mark: number) =>
      Object.freeze(failures.slice(Math.max(0, failures.length - (recorded - mark)))),
  });
}

/** The read_server_failures handler; it takes no arguments, so any it is given are ignored. */
export function readServerFailuresToolV1(failures: ServerFunctionFailures): () => Promise<unknown> {
  return async () => Object.freeze({ revision: 1, outcome: "ok", failures: failures.read() });
}
