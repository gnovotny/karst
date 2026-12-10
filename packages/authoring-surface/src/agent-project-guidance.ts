import type { AgentPromptRoleV1 } from "./agent-prompt-fragments";
import type { AppSettingsReadV1 } from "./app-settings";
import type { PatchHeadRefV1 } from "./agent-protocol-patch";
import {
  PROMPT_BLOCK_SEPARATOR,
  promptFileSectionsV1,
  renderPromptSections,
  renderStandalonePromptSectionsV1,
  type PromptInstructionsV1,
  type PromptSectionV1,
} from "./prompt-fragment";

/** Coherent accepted-source projection supplied by the attachment owner. */
export interface AgentPromptProjectFacts {
  readonly acceptedHead: PatchHeadRefV1;
  readonly client: null | {
    readonly solidVersion: string;
    readonly entryPath: string | null;
    readonly importedStylesheetPaths: readonly string[];
    /**
     * The app's settings at the accepted head as `app.update` reads them (`src/app-config.ts` and
     * the app stylesheet); `config` says `missing` when the head has no `src/app-config.ts`.
     * Absent at a held start, whose head has no recovered NF to read them from.
     */
    readonly app?: AppSettingsReadV1;
  };
  /** All accepted source, present exactly when it is small (`INLINE_SOURCE_MAX_*`). */
  readonly inlineSource: null | {
    readonly files: readonly {
      readonly path: string;
      readonly source: string;
    }[];
  };
  /**
   * Present exactly when this project serves source-authoring revision 3.
   *
   * A resumed conversation must learn that a dirty draft exists, because
   * these facts describe accepted source while the default read returns the
   * draft. There are two places to say so, and only
   * one of them is available here: the prompt is compiled once per attachment,
   * while the conversation key that selects a draft is private metadata on
   * each request, and one bridge process serves several conversations. So
   * these facts cannot name one draft's state or its pending paths without
   * naming the wrong conversation's. What they can state — and do — is that
   * the reads are draft reads, that a dirty draft means pending work from an
   * earlier turn, and that the first observation reports which.
   *
   * No observation enumerates the pending change, and the rendered text must
   * not say one does: `DraftHeadV3` is `{revision, baseAcceptedHead, state}`,
   * an observation row carries no change marker, and `pending` is a
   * mutation-result member. A dirty draft needs no
   * enumeration to be worked on, because a draft read already returns the
   * pending bytes; the complete path list arrives with the next `refused` or
   * `confirmation-required` result, both of which require it.
   */
  readonly workingDraft?: { readonly served: true };
  /**
   * Present exactly while a history-sourced start is held (KST_STARTUP_UPGRADE_HELD): the
   * accepted head does not pass under the session's dependencies, checker or admission
   * configuration (or passes and asks for a confirmation), nothing serves, and the first passing
   * draft edit or clean `accept_draft` is the upgrade. `rows` are its refusal's diagnostics as
   * status lists them.
   */
  readonly heldStart?: {
    readonly rows: readonly {
      readonly code: string;
      readonly message: string;
      readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
    }[];
  };
  /** The project's `routing` configuration, present only when configured. */
  readonly routing?: { readonly directory: string; readonly pages: "files" | "explicit" };
  /**
   * With auth enabled, the accepted collections that declare no `access`: the first names the
   * owner capped and how many more there are. Absent with auth disabled, and when every
   * collection declares `access`.
   */
  readonly noAccessCollections?: { readonly names: readonly string[]; readonly omitted: number };
}

/** The prompt inlines accepted source of at most this many files and UTF-8 bytes, whatever its origin. */
export const INLINE_SOURCE_MAX_FILES = 5;
export const INLINE_SOURCE_MAX_BYTES = 4096;

/**
 * The project-facts sections (`prompts/project.md` section facts and styling), the guidance
 * pointers (`prompts/guidance.md`) and the inline source block, each rendered from an instruction
 * set: the prose is Markdown; this module supplies the conditions and formats the values.
 */

export function renderProjectFacts(
  instructions: PromptInstructionsV1,
  facts: AgentPromptProjectFacts,
): readonly PromptSectionV1[] {
  const { client, routing, noAccessCollections: open, heldStart } = facts;
  return renderStandalonePromptSectionsV1(
    instructions,
    "project:facts",
    {
      flags: {
        client: client !== null,
        clientEntry: client !== null && client.entryPath !== null,
        appConfig:
          client?.app !== undefined &&
          !("uneditable" in client.app.config && client.app.config.uneditable === "missing"),
        filePages: routing?.pages === "files",
        explicitPages: routing?.pages === "explicit",
        openCollections: open !== undefined,
        workingDraft: facts.workingDraft !== undefined,
        heldStart: heldStart !== undefined,
      },
    },
    {
      ...(heldStart === undefined
        ? {}
        : {
            // One line per row; a multi-line message collapses to one line.
            heldRows: heldStart.rows
              .map(
                (row) =>
                  `- ${row.code}: ${row.message.replace(/\s+/gu, " ").trim()}${row.repair === undefined ? "" : ` (repair ${row.repair.id} ${JSON.stringify(row.repair.params)})`}`,
              )
              .join("\n"),
          }),
      ...(client === null
        ? {}
        : {
            solidVersion: client.solidVersion,
            ...(client.app === undefined ? {} : { appSettings: JSON.stringify(client.app) }),
            ...(client.entryPath === null ? {} : { clientEntry: JSON.stringify(client.entryPath) }),
          }),
      ...(routing === undefined ? {} : { routingDirectory: JSON.stringify(routing.directory) }),
      ...(open === undefined
        ? {}
        : {
            openCollections: `${open.names.join(", ")}${open.omitted > 0 ? `, and ${String(open.omitted)} more` : ""}`,
          }),
    },
  );
}

export function renderProjectStyling(
  instructions: PromptInstructionsV1,
  facts: AgentPromptProjectFacts,
): readonly PromptSectionV1[] {
  if (facts.client === null) return Object.freeze([]);
  const paths = facts.client.importedStylesheetPaths;
  return renderStandalonePromptSectionsV1(
    instructions,
    "project:styling",
    { flags: { client: true, stylesheets: paths.length > 0 } },
    { stylesheets: paths.map((path) => JSON.stringify(path)).join(", ") },
  );
}

/** The Solid section a client edit requires (`prompts/guidance.md` names it). */
export const REQUIRED_SOLID_SECTION = "What changed from 1.x (the AI footgun list)";

export interface GuidanceRetrievalInput {
  readonly topics: readonly string[];
  /** The composition enables client authoring, so the client guidance list applies. */
  readonly clientAuthoring: boolean;
  readonly role: AgentPromptRoleV1;
}

/** The topics a client edit may need, any of which opens that list. */
const REQUIRED_CLIENT_TOPICS = ["solid", "gaps-and-restrictions", "catalog"];

/** When to retrieve which guidance: the prompt carries these pointers instead of the guidance. */
export function renderGuidanceRetrieval(
  instructions: PromptInstructionsV1,
  input: GuidanceRetrievalInput,
): readonly PromptSectionV1[] {
  const { topics, clientAuthoring, role } = input;
  return renderPromptSections(
    instructions.fragments,
    promptFileSectionsV1(instructions, "guidance"),
    {
      role,
      flags: {
        clientAuthoring,
        clientGuidance:
          clientAuthoring && REQUIRED_CLIENT_TOPICS.some((topic) => topics.includes(topic)),
      },
      topics: new Set(topics),
    },
  );
}

/**
 * The usage sentence is revision-scoped. Under revision 2 these bytes are the
 * edit basis outright. Under revision 3 they are the draft's base occurrence,
 * which equals the draft only while it is clean: this block renders whenever
 * accepted source is small, and a refused edit from an earlier turn leaves the
 * draft dirty against exactly that accepted source. A patch built from these
 * bytes then matches the draft's changed lines, which is BUG-006. The
 * drafts-off sentence stays byte-identical.
 */
export function renderInlineSource(
  instructions: PromptInstructionsV1,
  facts: AgentPromptProjectFacts,
): readonly PromptSectionV1[] {
  const inline = facts.inlineSource;
  if (inline === null) return Object.freeze([]);
  const files = inline.files.map((file) => {
    // Longer than any backtick run in the source, so no source line closes the fence.
    const fence = "`".repeat(
      Math.max(4, ...[...file.source.matchAll(/`+/gu)].map((run) => run[0].length + 1)),
    );
    return [
      `File: ${JSON.stringify(file.path)}`,
      fence + (file.path.endsWith(".css") ? "css" : "tsx"),
      file.source,
      fence,
    ].join("\n");
  });
  return renderStandalonePromptSectionsV1(
    instructions,
    "project:inline-source",
    { flags: { workingDraft: facts.workingDraft !== undefined } },
    { inlineSourceFiles: files.join(PROMPT_BLOCK_SEPARATOR) },
  );
}
