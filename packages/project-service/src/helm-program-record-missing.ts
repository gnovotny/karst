/**
 * `HelmProgramConversations.conversation`'s refusal for a program without a generation record.
 * Authoring throws it and Helm reads it, so it lives outside `helm-session.ts`: authoring's closure
 * loads no Helm session and no Pi (`lint-production-import-closure.mjs`, AUTHORING_ENTRY).
 */
export class HelmProgramRecordMissingError extends Error {
  constructor(programId: string) {
    super(`Program ${programId} has no generation record`);
    this.name = "HelmProgramRecordMissingError";
  }
}
