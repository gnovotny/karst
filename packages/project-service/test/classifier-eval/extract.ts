// Case extraction from Pi session files. A Pi session is JSONL:
// a `session` header, then entries linked by `parentId` (Pi's SessionManager format, version 3).
// One case per user message on the session's current branch whose turn called `application_write` with an
// `instance.create` entry: the request (the user's words, without the classifier context block), the basis,
// and each such entry's template, fills and placement with its call's status. A batch and a routed write
// (a dirty draft, a draft-only turn or a program) take the same request, and both report `status` at the
// top of the result, so one read serves both.
//
// Basis and its limits. A replay rebuilds the program in memory, so the case needs source, not a
// head id:
// - The program's modules are read from the project's program store at the head the turn
//   started from (the `basis` of the turn's first source-mutating result). They are exact.
// - The accepted project source (schema, project templates) is read from `<project>/src` at
//   extraction time, not at the session's time. A schema changed since then rebuilds a different
//   basis; the provenance notes say so.
// - A dirty working draft at the turn's start is not recovered: its unsaved edits are not in any
//   stored revision. Neither are edits other source tools made earlier in the same turn; the case
//   lists those tools (`otherMutations`) so the evaluator can drop or relabel it.
// - Without a project, or when the revision is missing, the basis has `app: null` and the replay
//   skips the case.
// Labels (`label: "pi-fill"`): only a turn whose only source mutations are `application_write` `instance.create`
// entries whose calls all saved (so each ran on a clean draft) accepts Pi's fills as the build. Every other turn
// is extracted unlabelled (`acceptable: []`) with the reason, until a human labels it. Pi-fill
// labels are unreviewed and say nothing about agreement between the classifier and Pi.
// Skipped: classifier handoff packets (a prompt the controller wrote, not the user). Classifier records
// (`karst-classifier` custom messages) are left out of the conversation; the case notes how many.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { stripClassifierContextBlock } from "@karst/classifier/context-selection";
import {
  CLASSIFIER_EVAL_CORPUS_FORMAT,
  ownClassifierEvalCorpus,
  type ClassifierEvalBasis,
  type ClassifierEvalCase,
  type ClassifierEvalCorpus,
  type ClassifierEvalFile,
  type ClassifierEvalPiCall,
} from "./corpus.js";

/** Read access to the project the sessions authored. */
export interface ClassifierEvalProjectReader {
  /** The program's modules at `head`, or null when the revision is not in the store. */
  programAt(head: string): Promise<ClassifierEvalFile[] | null>;
  /** The accepted project source (read now) and the client packages it depends on. */
  app(): Promise<{ readonly files: ClassifierEvalFile[]; readonly clientPackages: string[] }>;
}

export interface ClassifierEvalSkippedTurn {
  readonly session: string;
  readonly entryId: string;
  readonly reason: string;
}

// The catalog views load through Router queries (`@solidjs/router`, `karst/reactive-data`).
const DEFAULT_CLIENT_PACKAGES = [
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
];
const SOURCE_MUTATIONS = new Set([
  "apply_patch",
  "source_edit",
  "accept_draft",
  "discard_draft",
  "set_program_profile",
  "application_write",
]);
/** The fixed first line of the controller's handoff packet (`handoffPacket`). */
const HANDOFF_HEADER = "The classifier controller started this request and hands the rest to you.";

async function sourceFiles(
  root: string,
  directory: string,
  out: ClassifierEvalFile[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await sourceFiles(root, path, out);
    else if (/\.(?:ts|tsx)$/u.test(entry.name))
      out.push({ path: relative(root, path), source: await readFile(path, "utf8") });
  }
}

/** A reader over a native project root: `.karst/state/programs/revisions` and `src/`. */
export function nodeClassifierEvalProjectReader(root: string): ClassifierEvalProjectReader {
  return {
    async programAt(head) {
      let text: string;
      try {
        text = await readFile(
          join(root, ".karst/state/programs/revisions", `${encodeURIComponent(head)}.json`),
          "utf8",
        );
      } catch {
        return null;
      }
      const modules = (
        JSON.parse(text) as {
          payload?: { material?: { modules?: { path: string; source: string }[] } };
        }
      ).payload?.material?.modules;
      return modules === undefined ? null : modules.map(({ path, source }) => ({ path, source }));
    },
    async app() {
      const files: ClassifierEvalFile[] = [];
      await sourceFiles(root, join(root, "src"), files);
      let dependencies: string[] = [];
      try {
        const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
          dependencies?: Record<string, string>;
        };
        dependencies = Object.keys(manifest.dependencies ?? {});
      } catch {
        /* no manifest: defaults only */
      }
      return {
        files,
        clientPackages: [...new Set([...DEFAULT_CLIENT_PACKAGES, ...dependencies])].sort(),
      };
    },
  };
}

interface Entry {
  readonly type: string;
  readonly customType?: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly message?: {
    readonly role: string;
    readonly content:
      | string
      | readonly {
          readonly type: string;
          readonly text?: string;
          readonly id?: string;
          readonly name?: string;
          readonly arguments?: unknown;
        }[];
    readonly toolCallId?: string;
    readonly isError?: boolean;
  };
}

function textOf(content: NonNullable<Entry["message"]>["content"]): string {
  return typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text ?? "")
        .join("");
}

/** A source-target result from a tool result's text; MCP envelopes are unwrapped once. */
function resultOf(message: NonNullable<Entry["message"]>): Record<string, unknown> | null {
  try {
    let value = JSON.parse(textOf(message.content)) as Record<string, unknown>;
    const inner = (value.content as { text?: string }[] | undefined)?.[0]?.text;
    if (value.status === undefined && typeof inner === "string")
      value = JSON.parse(inner) as Record<string, unknown>;
    return value;
  } catch {
    return null;
  }
}

/** The entries from the root to the last entry (Pi's current leaf). */
function currentBranch(entries: readonly Entry[]): Entry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: Entry[] = [];
  for (
    let at = entries.at(-1);
    at !== undefined;
    at = at.parentId === null ? undefined : byId.get(at.parentId)
  )
    branch.unshift(at);
  return branch;
}

interface Turn {
  readonly user: Entry;
  readonly request: string;
  readonly handoff: boolean;
  /** Classifier records before this turn, left out of `conversation`. */
  readonly classifierRecords: number;
  readonly conversation: { role: "user" | "assistant"; text: string }[];
  readonly calls: {
    name: string;
    args: Record<string, unknown>;
    result: Record<string, unknown> | null;
    isError: boolean;
  }[];
}

function turnsOf(branch: readonly Entry[]): Turn[] {
  const turns: Turn[] = [];
  const conversation: { role: "user" | "assistant"; text: string }[] = [];
  const pending = new Map<string, Turn["calls"][number]>();
  let current: Turn | undefined;
  let classifierRecords = 0;
  for (const entry of branch) {
    if (entry.type === "custom_message" && entry.customType === "karst-classifier") {
      classifierRecords += 1;
      continue;
    }
    const message = entry.type === "message" ? entry.message : undefined;
    if (message === undefined) continue;
    if (message.role === "user") {
      const request = stripClassifierContextBlock(textOf(message.content)).trim();
      const handoff = request.startsWith(HANDOFF_HEADER);
      current = {
        user: entry,
        request,
        handoff,
        classifierRecords,
        conversation: [...conversation],
        calls: [],
      };
      turns.push(current);
      if (request !== "" && !handoff) conversation.push({ role: "user", text: request });
    } else if (message.role === "assistant") {
      const text = textOf(message.content);
      if (text.trim() !== "") conversation.push({ role: "assistant", text });
      if (current === undefined || typeof message.content === "string") continue;
      for (const part of message.content) {
        if (part.type !== "toolCall" || part.id === undefined || part.name === undefined) continue;
        const call = {
          name: part.name,
          args: (part.arguments ?? {}) as Record<string, unknown>,
          result: null,
          isError: false,
        };
        current.calls.push(call);
        pending.set(part.id, call);
      }
    } else if (message.role === "toolResult" && message.toolCallId !== undefined) {
      const call = pending.get(message.toolCallId);
      if (call === undefined) continue;
      call.result = resultOf(message);
      call.isError = message.isError === true;
    }
  }
  return turns;
}

/** The entries of an `application_write` call's request; a malformed request holds none. */
function operationsOf(call: Turn["calls"][number]): Record<string, unknown>[] {
  const operations = call.name === "application_write" ? call.args.operations : undefined;
  return Array.isArray(operations)
    ? operations.filter(
        (row): row is Record<string, unknown> => typeof row === "object" && row !== null,
      )
    : [];
}

/** The source mutations a call stands for: an `application_write` is one per entry kind other than a create. */
function mutationNames(call: Turn["calls"][number]): string[] {
  if (call.name !== "application_write") return [call.name];
  return operationsOf(call)
    .filter((entry) => entry.kind !== "instance.create")
    .map((entry) => `application_write ${String(entry.kind)}`);
}

function programIdOf(call: Turn["calls"][number]): string | null {
  const target = (call.result?.target ?? call.args.target) as
    | { kind?: string; programId?: string }
    | undefined;
  return target?.kind === "program" && typeof target.programId === "string"
    ? target.programId
    : null;
}

/**
 * Cases from Pi session files. `sessions` are `{ name, text }` (the file name is provenance);
 * `project` reads the basis source, or every basis is unavailable.
 */
export async function extractClassifierEvalCases(
  sessions: readonly { readonly name: string; readonly text: string }[],
  project?: ClassifierEvalProjectReader,
): Promise<{
  readonly corpus: ClassifierEvalCorpus;
  readonly skipped: readonly ClassifierEvalSkippedTurn[];
}> {
  const bases: Record<string, ClassifierEvalBasis> = {};
  const cases: ClassifierEvalCase[] = [];
  const skipped: ClassifierEvalSkippedTurn[] = [];
  const app = project === undefined ? undefined : await project.app();
  for (const session of sessions) {
    const lines = session.text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Entry & { cwd?: string });
    const header = lines[0];
    if (header?.type !== "session")
      throw new Error(`${session.name}: not a Pi session file (no session header)`);
    for (const turn of turnsOf(currentBranch(lines.slice(1)))) {
      const fills = turn.calls.flatMap((call) =>
        operationsOf(call)
          .filter((entry) => entry.kind === "instance.create")
          .map((entry) => ({ call, entry })),
      );
      if (fills.length === 0 || turn.request === "") continue;
      if (turn.handoff) {
        skipped.push({
          session: session.name,
          entryId: turn.user.id,
          reason: "a classifier handoff packet, not a user request",
        });
        continue;
      }
      const mutations = turn.calls.filter((call) => SOURCE_MUTATIONS.has(call.name));
      const first = mutations.find((call) => call.result?.basis !== undefined) ?? fills[0]!.call;
      const programId =
        programIdOf(first) ??
        fills.map(({ call }) => programIdOf(call)).find((id) => id !== null) ??
        null;
      if (programId === null) continue; // not a program target: the classifier routes do not run there
      const basisValue = first.result?.basis as
        | { intent?: string; head?: string | null }
        | undefined;
      const head =
        basisValue?.intent === "update" && typeof basisValue.head === "string"
          ? basisValue.head
          : null;
      const key = `${programId}@${head ?? "new"}`;
      if (!Object.hasOwn(bases, key)) {
        const notes: string[] = [];
        let program: ClassifierEvalFile[] | null = null;
        let rebuildable = app !== undefined;
        if (app === undefined) notes.push("no project given: the basis source was not read");
        else
          notes.push(
            "app files read from the project's src/ at extraction time, not at the session's time",
          );
        if (head !== null && project !== undefined) {
          program = await project.programAt(head);
          if (program === null) {
            rebuildable = false;
            notes.push(`revision ${head} is not in the project's program store`);
          }
        }
        if (basisValue === undefined)
          notes.push("no mutating result carried a basis; assumed a fresh reservation");
        bases[key] = {
          programId,
          app: rebuildable ? app!.files : null,
          program,
          clientPackages: app?.clientPackages ?? DEFAULT_CLIENT_PACKAGES,
          provenance: { head, notes },
        };
      }
      const calls: ClassifierEvalPiCall[] = fills.map(({ call, entry }) => ({
        template: entry.template as ClassifierEvalPiCall["template"],
        fills: (entry.fills ?? {}) as ClassifierEvalPiCall["fills"],
        placement: (entry.placement ?? null) as ClassifierEvalPiCall["placement"],
        status: typeof call.result?.status === "string" ? call.result.status : "error",
        diagnostics: ((call.result?.diagnostics ?? []) as { code?: string }[]).map((row) =>
          String(row.code ?? ""),
        ),
      }));
      const otherMutations = [...new Set(mutations.flatMap(mutationNames))];
      const unsaved = calls.filter((call) => call.status !== "saved").map((call) => call.status);
      const unlabelled =
        otherMutations.length > 0
          ? `other source mutations in the turn: ${otherMutations.join(", ")}`
          : unsaved.length > 0
            ? `application_write instance.create did not save on a clean draft (${[...new Set(unsaved)].join(", ")})`
            : undefined;
      const row: ClassifierEvalCase = {
        id: `${header.id}-${turn.user.id}`,
        category: "extracted",
        request: turn.request,
        route: "classifier-only",
        mode: "chat",
        conversation: turn.conversation,
        basis: key,
        acceptable:
          unlabelled === undefined
            ? [
                {
                  kind: "build",
                  fills: calls.map(({ template, fills: values }) => ({ template, fills: values })),
                },
              ]
            : [],
        source: {
          kind: "pi-session",
          session: session.name,
          entryId: turn.user.id,
          calls,
          otherMutations,
          label: unlabelled === undefined ? "pi-fill" : null,
          ...(unlabelled === undefined ? {} : { unlabelled }),
          notes:
            turn.classifierRecords === 0
              ? []
              : [
                  `${turn.classifierRecords} earlier classifier record(s) left out of the conversation`,
                ],
        },
      };
      // Validated like any corpus row: a call Pi wrote with malformed arguments is reported, not kept.
      try {
        ownClassifierEvalCorpus({
          format: CLASSIFIER_EVAL_CORPUS_FORMAT,
          bases: { [key]: bases[key] },
          cases: [row],
        });
        cases.push(row);
      } catch (error) {
        skipped.push({
          session: session.name,
          entryId: turn.user.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const used = new Set(cases.map((row) => row.basis));
  return {
    corpus: ownClassifierEvalCorpus({
      format: CLASSIFIER_EVAL_CORPUS_FORMAT,
      bases: Object.fromEntries(Object.entries(bases).filter(([key]) => used.has(key))),
      cases,
    }),
    skipped,
  };
}
