import type { HelmQuestion } from "@karst/chat/protocol";
import type { ProgramQuestions } from "../../src/program-questions";

/**
 * The registry with `open(sessionId)`: the conversation's open questions in opening order, kept
 * from its change stream as Helm's copy keeps them. Wrap the registry before it opens a question.
 */
export function withOpenQuestions(
  questions: ProgramQuestions,
): ProgramQuestions & { open(sessionId: string): readonly HelmQuestion[] } {
  const open = new Map<string, HelmQuestion>();
  questions.subscribe(({ question, action }) => {
    if (action.type === "question-opened") open.set(question.questionId, question);
    else open.delete(action.questionId);
  });
  return Object.freeze({
    ...questions,
    open: (sessionId: string) =>
      Object.freeze([...open.values()].filter((question) => question.sessionId === sessionId)),
  });
}
