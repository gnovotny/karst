/**
 * Document event the browser shell dispatches for every `event: program` record on the project
 * events stream and once per (re)connect of that stream. Helm's workspace re-reads `programs` on
 * it; a conversation's run follow settles on it. The name is the contract (the shell restates it).
 */
export const PROGRAM_WORKSPACE_CHANGED_EVENT = "host:program-changed";

export type ProgramWorkspaceChangedDetailV1 =
  | { readonly kind: "program-changed"; readonly programId: string }
  | {
      readonly kind: "program-generation-changed";
      readonly programId: string;
      readonly runId: string;
      readonly status: string;
    }
  | { readonly kind: "feed-open" };
