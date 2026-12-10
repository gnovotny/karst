import type { HelmQuestion } from "@karst/chat/protocol";
import { NO_AGENT_ATTACHMENTS, type AgentAttachmentsV1 } from "./attachment.js";
import type { AuthoringEventsV1 } from "./authoring-events.js";
import type { HelmProgramLinkV1 } from "./helm-session.js";
import type { SessionCatalogValuesV1 } from "./session-catalog-values.js";

/**
 * Serving's copies of the authoring state Helm and its classifier controller read synchronously,
 * kept from the authoring event port: each conversation's open questions, the session's catalog
 * values, the agent attachment registry's grants and the program conversation links. A copy is only a view: a reply to a question
 * is a request authoring decides (`ProgramQuestions.reply`), and so is a grant's release
 * (`releaseAgentGrant`), never this copy. Generation runs have no copy: authoring decides Stop,
 * busy checks and restarts from the runner's own table (`ProgramGeneration.beginTurn`).
 *
 * On one thread the port delivers within each post, so a copy changes in the same task as its
 * source. Across threads a copy lags its source by the port; whatever reads it must accept that the
 * source moved since (`chatQuestionOpen`, the attachment view, the classifier controller).
 * The links are the exception that needs no such care: only Helm links a conversation, through a
 * request whose reply follows the event (R1, R3), so Helm reads every link it made.
 */
export interface HelmMirrorV1 {
  /** The conversation's open questions, in opening order. */
  openQuestions(conversationId: string): readonly HelmQuestion[];
  /** The session's catalog values; throws before they are posted. */
  catalogValues(): SessionCatalogValuesV1;
  /** The named live grant's id, or with no id the first; null when none. */
  liveAttachment(attachmentId?: string): string | null;
  /** Every held grant id, live then socket-retired. */
  heldAttachmentIds(): readonly string[];
  /** Every program with a linked conversation; undefined before authoring posts the set. */
  programLinks(): readonly HelmProgramLinkV1[] | undefined;
}

/** Subscribes once; join before authoring posts a question, catalog value, grant or link. */
export function createHelmMirror(events: AuthoringEventsV1): HelmMirrorV1 {
  /** Open questions by conversation, then by question id. */
  const questions = new Map<string, Map<string, HelmQuestion>>();
  let catalogValues: SessionCatalogValuesV1 | null = null;
  let attachments: AgentAttachmentsV1 = NO_AGENT_ATTACHMENTS;
  let programLinks: readonly HelmProgramLinkV1[] | undefined;
  events.subscribe((event) => {
    if (event.kind === "program-links") {
      programLinks = event.links;
      return;
    }
    if (event.kind === "catalog-values") {
      catalogValues = event.values;
      return;
    }
    if (event.kind === "agent-attachments") {
      attachments = event.attachments;
      return;
    }
    if (event.kind !== "program-question") return;
    const { question, action } = event.change;
    if (action.type === "question-opened") {
      const open = questions.get(question.sessionId) ?? new Map<string, HelmQuestion>();
      open.set(question.questionId, question);
      questions.set(question.sessionId, open);
      return;
    }
    const open = questions.get(question.sessionId);
    if (open?.delete(action.questionId) === true && open.size === 0)
      questions.delete(question.sessionId);
  });
  return Object.freeze({
    openQuestions: (conversationId: string) => [...(questions.get(conversationId)?.values() ?? [])],
    catalogValues() {
      if (catalogValues === null)
        throw new TypeError("catalog values are read before the session authorities open");
      return catalogValues;
    },
    liveAttachment: (attachmentId?: string) =>
      (attachmentId === undefined
        ? attachments.live[0]
        : attachments.live.find((id) => id === attachmentId)) ?? null,
    heldAttachmentIds: () => attachments.held,
    programLinks: () => programLinks,
  });
}
