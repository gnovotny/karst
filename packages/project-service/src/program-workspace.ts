/**
 * Helm workspace's program reads and restore.
 *
 * The workspace reads exactly what `read_programs` serves and restores through the
 * attached-agent ingress, with the same generation guard and expected-head check as
 * `restore_program`. Answers are re-owned with the authoring-surface contract owners. The program
 * list adds the conversations a browser can select, from the generation records the list itself
 * read: the creating conversation's attachment key is the Pi session id the attached agent
 * declared, which is the conversation id the browser selects; the program's own conversation is its
 * linked session id. The conversation file path stays in the service.
 *
 * Discard ends a listed unsaved program through its lifetime record
 * (`discarded`); it answers once the program ended, not when its teardown finished.
 *
 * A program view Helm's client opened (`view`) references the program until Helm closes it or
 * the client ends (`releaseClient`), so an application-created program stays alive while Helm
 * shows it, whatever its state.
 */
import {
  ownProgramReadResultV1,
  ownProgramSubmitResultV1,
  type ProgramRevisionIdV1,
} from "@karst/authoring-surface/program-contract";
import type {
  ProgramWorkspaceDiscardV1,
  ProgramWorkspaceHistoryV1,
  ProgramWorkspaceProgramsV1,
  ProgramWorkspaceRestoreV1,
  ProgramWorkspaceSourceV1,
  ProgramWorkspaceViewV1,
} from "@karst/helm/workspace-protocol";

import {
  readProgramList,
  type ProgramIngress,
  type ProgramIngressPorts,
} from "./program-ingress.js";
import type { ProgramLifetimes } from "./program-lifetimes.js";
import { ownProgramId } from "@karst/authoring-surface/program-id";

export interface ProgramWorkspacePort {
  programs(): Promise<ProgramWorkspaceProgramsV1>;
  history(programId: string): Promise<ProgramWorkspaceHistoryV1>;
  source(programId: string): Promise<ProgramWorkspaceSourceV1>;
  restore(request: {
    readonly programId: string;
    readonly revisionId: ProgramRevisionIdV1;
    readonly expectedHead: ProgramRevisionIdV1;
  }): Promise<ProgramWorkspaceRestoreV1>;
  discard(programId: string): Promise<ProgramWorkspaceDiscardV1>;
  /** Helm's client opened (`open`) or closed its view of the program; idempotent. */
  view(browserClientId: string, programId: string, open: boolean): ProgramWorkspaceViewV1;
  /** The browser client is gone: its views release their programs. */
  releaseClient(browserClientId: string): void;
}

export interface ProgramWorkspaceOptions {
  /** History reads and restores go through the ingress. */
  readonly ingress: ProgramIngress;
  /** The ingress's own ports: the list is the ingress's list read. */
  readonly ports: Pick<ProgramIngressPorts, "service" | "generation">;
  readonly lifetimes: Pick<ProgramLifetimes, "end" | "reference">;
}

export function createProgramWorkspace(options: ProgramWorkspaceOptions): ProgramWorkspacePort {
  /** By browser client, the release of each program reference its open views hold. */
  const views = new Map<string, Map<string, () => void>>();
  return Object.freeze({
    view(browserClientId: string, programId: string, open: boolean): ProgramWorkspaceViewV1 {
      const id = ownProgramId(programId);
      let held = views.get(browserClientId);
      if (open && held?.has(id) !== true) {
        if (held === undefined) views.set(browserClientId, (held = new Map()));
        held.set(id, options.lifetimes.reference(id));
      } else if (!open && held !== undefined) {
        const release = held.get(id);
        held.delete(id);
        if (held.size === 0) views.delete(browserClientId);
        release?.();
      }
      return Object.freeze({ kind: "view" as const, programId: id, open });
    },
    releaseClient(browserClientId: string): void {
      const held = views.get(browserClientId);
      views.delete(browserClientId);
      for (const release of held?.values() ?? []) release();
    },
    async programs(): Promise<ProgramWorkspaceProgramsV1> {
      const { result, records } = await readProgramList(options.ports);
      const list = ownProgramReadResultV1({ kind: "list" }, result);
      if (list.kind !== "list") throw new TypeError("program list answered another kind");
      return Object.freeze({
        revision: 1,
        kind: "programs",
        programs: Object.freeze(
          list.programs.map((row) => {
            const record = records.get(row.programId);
            const creating = record?.creatingConversation ?? null;
            const own = record?.conversation ?? null;
            return Object.freeze({
              ...row,
              creatingConversation:
                creating === null ? null : Object.freeze({ sessionId: creating.attachmentKey }),
              conversation: own === null ? null : Object.freeze({ sessionId: own.sessionId }),
            });
          }),
        ),
        unreadable: list.unreadable,
      });
    },
    async history(programId: string): Promise<ProgramWorkspaceHistoryV1> {
      const query = Object.freeze({ kind: "history" as const, programId });
      const answer = ownProgramReadResultV1(
        query,
        await options.ingress({ request: { kind: "read", query } }),
      );
      if (answer.kind !== "history" && answer.kind !== "refused")
        throw new TypeError("program history answered another kind");
      return answer;
    },
    async source(programId: string): Promise<ProgramWorkspaceSourceV1> {
      const query = Object.freeze({ kind: "source" as const, programId });
      const answer = ownProgramReadResultV1(
        query,
        await options.ingress({ request: { kind: "read", query } }),
      );
      if (answer.kind !== "source" && answer.kind !== "refused")
        throw new TypeError("program source answered another kind");
      return answer;
    },
    async restore(
      request: Parameters<ProgramWorkspacePort["restore"]>[0],
    ): Promise<ProgramWorkspaceRestoreV1> {
      return ownProgramSubmitResultV1(
        await options.ingress({
          request: {
            kind: "restore",
            programId: request.programId,
            revisionId: request.revisionId,
            expectedHead: request.expectedHead,
          },
        }),
      );
    },
    async discard(programId: string): Promise<ProgramWorkspaceDiscardV1> {
      const id = ownProgramId(programId);
      const ended = await options.lifetimes.end(id, "discarded");
      return ended.ok
        ? Object.freeze({
            kind: "discarded" as const,
            programId: id,
            persistence: ended.persistence,
          })
        : Object.freeze({
            kind: "refused" as const,
            programId: id,
            diagnostics: Object.freeze([ended.diagnostic]) as readonly [typeof ended.diagnostic],
          });
    },
  });
}
