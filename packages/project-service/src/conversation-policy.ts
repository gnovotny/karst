// Conversation policies. Every Karst conversation
// runs one implementation; what differs between a Helm, an application and a program chat
// is the policy data below plus a program binding. The presets sit side by side in one table so
// every difference between them is visible here.
import type { HelmRefusableCommandV1 } from "@karst/chat/protocol";
import type { Route } from "@karst/classifier/route-settings";

export const CONVERSATION_PRESETS = ["standard", "reduced", "program"] as const;
export type ConversationPresetId = (typeof CONVERSATION_PRESETS)[number];

/** Browser commands a policy can refuse with KST_CONVERSATION_COMMAND_REFUSED. */
type ConversationRefusableCommand = HelmRefusableCommandV1;

export interface ConversationPolicyV1 {
  readonly preset: ConversationPresetId;
  /** Standard roster tools the grant omits; calling one refuses KST_TOOL_OUTSIDE_CONVERSATION_GRANT. */
  readonly excludedTools: ReadonlySet<string>;
  /** Browser commands the conversation refuses with KST_CONVERSATION_COMMAND_REFUSED. */
  readonly refusedCommands: ReadonlySet<ConversationRefusableCommand>;
  readonly prompt: {
    /** `program`: the program role, targets and working rules replace the project role and work routing. */
    readonly role: "project" | "program";
    readonly projectFacts: boolean;
    readonly inlineSource: boolean;
  };
  /** Project activity notices reach the conversation. */
  readonly activityNotices: boolean;
  /**
   * The grant carries await_program, ask_questions, read_page_context, app_observe and app_act:
   * false for a terminal attachment (no question host).
   */
  readonly questions: boolean;
  /**
   * The project is a target the conversation may use. Only a program chat can lack it
   * (`agent.programChatProjectSource` off); its grant then omits the project-only
   * application_read.
   */
  readonly projectTarget: boolean;
  /**
   * `bash`'s `curl` also refuses private and loopback addresses, whatever `agent.network` admits.
   * Only a program chat can carry it: a program conversation binds its surface per attachment, with
   * this denial ({@link conversationPolicyV1}).
   */
  readonly privateNetworkDenied: boolean;
  /** The application's "Application instructions" section, at most 8 KiB. */
  readonly instructions?: string;
  /** The route the application fixed (`conversations.open({ route })`); `classifier_route` then refuses. */
  readonly routeLocked?: Route;
}

/**
 * Who opened the conversation. Row data: it scopes `conversations.open({ id })`, and it gates
 * behavior: only a `helm` conversation asks for next-step ideas, and the owner decides
 * `discardUnsaved` and whether a fork is allowed.
 */
export type ConversationOwner = "helm" | "application" | "program";

export interface ConversationBindingV1 {
  readonly conversationId: string;
  readonly owner: ConversationOwner;
  /**
   * The program this conversation belongs to: its default target, generation run handling
   * and the fork refusal. An input, not a permission.
   */
  readonly boundProgram?: string;
  /**
   * A user's program chat: the user it reaches programs as (`conversationProgramCaller`) and who owns
   * its unnamed ephemeral creates. Helm writes it from the bound program's owner, which the row
   * records at creation; authoring reads it from the grant, never from the index.
   */
  readonly ownerUserId?: string;
  /**
   * The instruction options the conversation's prompt composes with: its row's, or the project's
   * for a conversation with no row. Authoring refuses an attach whose selection this build cannot
   * compose (KST_CONVERSATION_INSTRUCTION_SET_GONE).
   */
  readonly instructionSet: readonly string[];
  readonly policy: ConversationPolicyV1;
}

/** The history tools: an application or program chat does not rewrite project history. */
const HISTORY_TOOLS = [
  "read_history",
  "restore_revision",
  "update_history",
  "view_revision",
] as const;
const DEPENDENCY_TOOLS = ["dependency_add", "dependency_remove", "dependency_update"] as const;
/** The application row tools: only the full authoring role reads and writes rows outside code. */
const DATA_TOOLS = [
  "data_aggregate",
  "data_count",
  "data_create",
  "data_distinct",
  "data_find",
  "data_remove",
  "data_schema",
  "data_update",
] as const;
/** The tools that serve only the project target. */
const PROJECT_ONLY_TOOLS = ["application_read"] as const;
/** The tools that change the one project attachment selection, which reaches every page. */
const PROJECT_SELECTION_TOOLS = ["attach_program", "set_program_attachment"] as const;
const NO_COMMANDS: ReadonlySet<ConversationRefusableCommand> = Object.freeze(
  new Set<ConversationRefusableCommand>(),
);

type PresetMaterial = Omit<ConversationPolicyV1, "instructions" | "routeLocked">;

const PRESETS: Readonly<Record<ConversationPresetId, PresetMaterial>> = Object.freeze({
  standard: Object.freeze({
    preset: "standard",
    excludedTools: Object.freeze(new Set<string>()),
    refusedCommands: NO_COMMANDS,
    prompt: Object.freeze({
      role: "project",
      projectFacts: true,
      inlineSource: true,
    }),
    activityNotices: true,
    questions: true,
    projectTarget: true,
    privateNetworkDenied: false,
  }),
  reduced: Object.freeze({
    preset: "reduced",
    excludedTools: Object.freeze(
      new Set<string>([
        ...HISTORY_TOOLS,
        "cleanup_database",
        ...DATA_TOOLS,
        ...DEPENDENCY_TOOLS,
        "restore_program",
        "set_program_profile",
      ]),
    ),
    refusedCommands: Object.freeze(
      new Set<ConversationRefusableCommand>([
        "fork",
        "set_session_name",
        "navigate_tree",
        "confirm_operation",
        "answer_preview",
      ]),
    ),
    prompt: Object.freeze({
      role: "project",
      projectFacts: true,
      inlineSource: true,
    }),
    activityNotices: false,
    questions: true,
    projectTarget: true,
    privateNetworkDenied: false,
  }),
  program: Object.freeze({
    preset: "program",
    excludedTools: Object.freeze(
      new Set<string>([
        ...HISTORY_TOOLS,
        "cleanup_database",
        ...DATA_TOOLS,
        ...DEPENDENCY_TOOLS,
        "restore_program",
        "save_program",
        "reprint",
      ]),
    ),
    refusedCommands: NO_COMMANDS,
    prompt: Object.freeze({
      role: "program",
      projectFacts: false,
      inlineSource: false,
    }),
    activityNotices: true,
    questions: true,
    projectTarget: true,
    privateNetworkDenied: false,
  }),
});

/**
 * One conversation's policy: its preset plus the overrides its row stores. A fixed route adds the
 * `classifier_route` refusal. `projectTarget: false` and `privateNetworkDenied` apply to the program
 * preset only.
 */
export function conversationPolicyV1(
  preset: ConversationPresetId,
  overrides: {
    readonly instructions?: string;
    readonly routeLocked?: Route;
    readonly questions?: false;
    readonly projectTarget?: false;
    readonly privateNetworkDenied?: true;
  } = {},
): ConversationPolicyV1 {
  const base = PRESETS[preset];
  if (overrides.projectTarget === false && preset !== "program")
    throw new TypeError(`The ${preset} policy admits the project target`);
  if (overrides.privateNetworkDenied === true && preset !== "program")
    throw new TypeError(`The ${preset} policy cannot deny the private network`);
  return Object.freeze({
    ...base,
    ...(overrides.projectTarget === false
      ? {
          excludedTools: Object.freeze(
            new Set<string>([...base.excludedTools, ...PROJECT_ONLY_TOOLS]),
          ),
          projectTarget: false,
        }
      : {}),
    ...(overrides.routeLocked === undefined
      ? {}
      : {
          refusedCommands: Object.freeze(
            new Set<ConversationRefusableCommand>([...base.refusedCommands, "classifier_route"]),
          ),
          routeLocked: overrides.routeLocked,
        }),
    ...(overrides.instructions === undefined || overrides.instructions.length === 0
      ? {}
      : { instructions: overrides.instructions }),
    ...(overrides.questions === false ? { questions: false } : {}),
    ...(overrides.privateNetworkDenied === true ? { privateNetworkDenied: true } : {}),
  });
}

/** A terminal attachment carries the standard policy; it has no question host. */
export const TERMINAL_CONVERSATION_POLICY_V1: ConversationPolicyV1 = conversationPolicyV1(
  "standard",
  { questions: false },
);

const NON_AUTHOR_PROGRAM_BASE = conversationPolicyV1("program", {
  projectTarget: false,
  privateNetworkDenied: true,
});
/**
 * A signed-in user's program chat: it reaches its own program only, leaves the project's attachment
 * selection alone, hears no project activity, and its `curl` refuses private and loopback addresses.
 */
export const NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1: ConversationPolicyV1 = Object.freeze({
  ...NON_AUTHOR_PROGRAM_BASE,
  activityNotices: false,
  excludedTools: Object.freeze(
    new Set<string>([...NON_AUTHOR_PROGRAM_BASE.excludedTools, ...PROJECT_SELECTION_TOOLS]),
  ),
  // A held confirmation is the project's: answering it commits an author's change to application
  // source, as an answer to a preview question does when the call saves.
  refusedCommands: Object.freeze(
    new Set<ConversationRefusableCommand>([
      ...NON_AUTHOR_PROGRAM_BASE.refusedCommands,
      "confirm_operation",
      "answer_preview",
    ]),
  ),
});

/**
 * Whether a child launched under `launched` still runs `current`'s grant and prompt: they follow the
 * preset, the instructions and the network denial. A fixed route applies per turn and needs no
 * restart.
 */
export function policyLaunchesAlike(
  launched: ConversationPolicyV1,
  current: ConversationPolicyV1,
): boolean {
  return (
    launched.preset === current.preset &&
    launched.instructions === current.instructions &&
    launched.privateNetworkDenied === current.privateNetworkDenied
  );
}

/** Whether `policy` refuses the browser command `type` (KST_CONVERSATION_COMMAND_REFUSED). */
export function policyRefusesCommand(policy: ConversationPolicyV1, type: string): boolean {
  return (policy.refusedCommands as ReadonlySet<string>).has(type);
}

/**
 * A Helm or application chat's policy from its index row: an application row's stored
 * preset (default: standard), instructions and fixed route; a Helm row, which stores none,
 * and no row are the standard policy. The one reading of a row for its grant and its refusals.
 */
export function conversationRowPolicy(
  row:
    | { readonly policy?: "reduced"; readonly route?: Route; readonly instructions?: string }
    | undefined,
): ConversationPolicyV1 {
  return conversationPolicyV1(row?.policy ?? "standard", {
    ...(row?.instructions === undefined ? {} : { instructions: row.instructions }),
    ...(row?.route === undefined ? {} : { routeLocked: row.route }),
  });
}
