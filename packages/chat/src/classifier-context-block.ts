// The `<karst-context>` block that classifier context selection appends to a user prompt bound
// for Pi. The host writes it; the host strips it before the classifier
// reads user messages; the panel splits it off the user's bubble into the turn's activity view. One
// format serves all three, so it lives here (the panel cannot import project-service).
//
//     <message as typed>
//
//     <karst-context>
//     <note>
//     - <kind> <title> (<location>)
//       <excerpt line>
//     </karst-context>
//
// Excerpt lines are indented by two spaces (at most 12 kept), so an entry starts only at a line
// beginning with "- ". A page-context block (`page-context-block.ts`) and an attachments block
// (`attachments-block.ts`) may follow it, in that order; the readers here split all three off,
// after the image hint lines Pi appends when it drops an image.
//
// `application-node` and `reference` entries are not selected by the classifier: they are what the
// person put in the composer, appended by the host as the message goes to Pi. A reference entry
// says what an `@` spelling in the message names (`chat-references.ts`); a node no spelling names
// keeps its `application-node` entry. The note says which of them the block holds, so a block's
// first line is the classifier's note, the host's note, or the classifier's note followed by the
// host's facts (entries added to a block the classifier selection wrote).
//
//     - application-node <node kind> <node id> <name>
//     - reference <spelling> node <node kind> <node id> <name>
//     - reference <spelling> file <project-relative path>
//     - reference <spelling> catalog <export name>
//
// The identity comes before the name, so a name holding spaces or parentheses cannot change which
// words are the id. An element reference has no entry: its spelling goes on its page block
// `Selected` line.

import {
  peelAttachmentsBlock,
  peelImageHints,
  readAttachmentLines,
  type AttachmentListingV1,
} from "./attachments-block";
import type { HelmReferenceV1 } from "./chat-references";
import { neutralHostTags, peelPageContextBlock } from "./page-context-block";

export type ClassifierContextEntryKind =
  | "guidance"
  | "component"
  | "declaration"
  | "application-node"
  | "reference";

/** One attached selection. */
export interface ClassifierContextEntry {
  readonly kind: ClassifierContextEntryKind;
  /** Guidance: `topic / section`. Program: the component or bound names. Application node: its display name. */
  readonly title: string;
  /** Guidance: the `get_guidance` arguments. Program: the module path (and owning component). Application node: its kind and id. */
  readonly location: string;
  readonly excerpt: string;
}

/** An entry as the panel reads it back: the header after the kind, unsplit, and the excerpt. */
export interface ClassifierContextEntryView {
  readonly kind: ClassifierContextEntryKind;
  /** `<title> (<location>)` as written; titles may hold parentheses, so it is not split. */
  readonly heading: string;
  readonly excerpt: string;
}

const BLOCK_OPEN = "<karst-context>";
const BLOCK_CLOSE = "</karst-context>";
const BLOCK_NOTE =
  "Auto-selected context (classifier helper), not written by the user. It may be incomplete or irrelevant; " +
  "read the full guidance with get_guidance and the current source before relying on it.";
const NODE_FACT =
  "An application-node entry is a node the user selected in Studio, written as its kind, its id and its display name; " +
  "the id is an application_read node id.";
const REFERENCE_FACT = "A reference entry says what an @-spelling in the message names.";
const HOST_NOTE = "Context attached by Karst when this message was sent, not written by the user.";
/** The facts a block states for the host entries it holds, in this order. */
const FACTS: readonly (readonly [ClassifierContextEntryKind, string])[] = [
  ["application-node", NODE_FACT],
  ["reference", REFERENCE_FACT],
];
const FACT_SETS: readonly string[] = [NODE_FACT, REFERENCE_FACT, `${NODE_FACT} ${REFERENCE_FACT}`];
const NOTES: readonly string[] = [
  BLOCK_NOTE,
  ...FACT_SETS.map((facts) => `${HOST_NOTE} ${facts}`),
  ...FACT_SETS.map((facts) => `${BLOCK_NOTE} ${facts}`),
];
const KINDS: readonly ClassifierContextEntryKind[] = [
  "guidance",
  "component",
  "declaration",
  "application-node",
  "reference",
];
const EXCERPT_INDENT = "  ";
/** Excerpt lines kept per entry; with the caller's character bound this keeps the block bounded by construction. */
const EXCERPT_MAX_LINES = 12;

function indented(excerpt: string): string {
  const lines = excerpt.split("\n");
  const kept =
    lines.length > EXCERPT_MAX_LINES ? [...lines.slice(0, EXCERPT_MAX_LINES), "…"] : lines;
  return kept.map((line) => `${EXCERPT_INDENT}${line}`).join("\n");
}

function entryLines(selected: readonly ClassifierContextEntry[]): readonly string[] {
  return selected.map((entry) => {
    if (entry.kind === "application-node" || entry.kind === "reference")
      return neutralHostTags(
        `- ${entry.kind} ${entry.location.replace(/\n/gu, " ")} ${entry.title.replace(/\n/gu, " ")}`.trimEnd(),
      );
    const excerpt = entry.excerpt.length === 0 ? "" : `\n${indented(entry.excerpt)}`;
    // Source or guidance text never forms a tag, so the block's own tags are the only ones.
    return neutralHostTags(
      `- ${entry.kind} ${entry.title.replace(/\n/gu, " ")} (${entry.location.replace(/\n/gu, " ")})${excerpt}`,
    );
  });
}

const isHostEntry = (entry: ClassifierContextEntry): boolean =>
  entry.kind === "application-node" || entry.kind === "reference";

/** The facts `entries` need stated, or null when they are all the classifier's. */
function hostFacts(entries: readonly ClassifierContextEntry[]): string | null {
  const facts = FACTS.filter(([kind]) => entries.some((entry) => entry.kind === kind));
  return facts.length === 0 ? null : facts.map(([, fact]) => fact).join(" ");
}

/** The delimited block: the note, then one entry per selection, most likely first. */
export function classifierContextBlock(selected: readonly ClassifierContextEntry[]): string {
  const facts = hostFacts(selected);
  const note =
    facts === null
      ? BLOCK_NOTE
      : selected.every(isHostEntry)
        ? `${HOST_NOTE} ${facts}`
        : `${BLOCK_NOTE} ${facts}`;
  return [BLOCK_OPEN, note, ...entryLines(selected), BLOCK_CLOSE].join("\n");
}

/** An application node as the composer holds it: `id` an `application_read` node id. */
export interface ApplicationNodeRef {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
}

/** What a reference other than an element's names, as its entry writes it after the spelling. */
function referenceIdentity(
  reference: Exclude<HelmReferenceV1, { readonly kind: "element" }>,
  nodes: readonly ApplicationNodeRef[],
): { readonly location: string; readonly title: string } {
  switch (reference.kind) {
    case "node": {
      const node = nodes[reference.node]!;
      return { location: `${reference.spelling} node ${node.kind} ${node.id}`, title: node.name };
    }
    case "file":
      return { location: `${reference.spelling} file ${reference.path}`, title: "" };
    case "catalog":
      return { location: `${reference.spelling} catalog ${reference.name}`, title: "" };
  }
}

/**
 * The message Pi receives with `nodes` and `references` attached: one `reference` entry per
 * reference other than an element's, then an `application-node` entry per node no reference names,
 * in a block after the text or added to the classifier-selection block the text already ends with
 * (a message has one `<karst-context>` block). The text as it stands when there are none. Each
 * node index of `references` names one of `nodes` (the decoder checks it).
 */
export function appendAttachedContext(
  message: string,
  nodes: readonly ApplicationNodeRef[],
  references: readonly HelmReferenceV1[] = [],
): string {
  const named = new Set<number>();
  const entries: ClassifierContextEntry[] = [];
  for (const reference of references) {
    if (reference.kind === "element") continue;
    if (reference.kind === "node") named.add(reference.node);
    entries.push({ kind: "reference", ...referenceIdentity(reference, nodes), excerpt: "" });
  }
  nodes.forEach((node, index) => {
    if (named.has(index)) return;
    entries.push({
      kind: "application-node",
      title: node.name,
      location: `${node.kind} ${node.id}`,
      excerpt: "",
    });
  });
  if (entries.length === 0) return message;
  const existing = peelContext(message);
  if (existing?.note !== BLOCK_NOTE)
    return augmentClassifierPrompt(message, classifierContextBlock(entries));
  const block = [
    BLOCK_OPEN,
    `${BLOCK_NOTE} ${hostFacts(entries)!}`,
    ...existing.entries,
    ...entryLines(entries),
    BLOCK_CLOSE,
  ].join("\n");
  return augmentClassifierPrompt(existing.message, block);
}

/** The prompt Pi receives: the verbatim message first, then the block. */
export function augmentClassifierPrompt(message: string, block: string): string {
  return `${message}\n\n${block}`;
}

/**
 * The message and the block's entry lines, when `text` ends with a block `augmentClassifierPrompt`
 * appended: the open tag, the host's note as the first line, and the close tag. A block the user
 * typed (without the note) is not the host's and stays part of the message.
 */
function peelContext(
  text: string,
):
  | { readonly message: string; readonly note: string; readonly entries: readonly string[] }
  | undefined {
  const at = text.lastIndexOf(`\n\n${BLOCK_OPEN}\n`);
  if (at < 0 || !text.endsWith(`\n${BLOCK_CLOSE}`)) return undefined;
  const lines = text
    .slice(at + BLOCK_OPEN.length + 3, text.length - BLOCK_CLOSE.length - 1)
    .split("\n");
  if (!NOTES.includes(lines[0]!)) return undefined;
  return { message: text.slice(0, at), note: lines[0]!, entries: lines.slice(1) };
}

interface HostBlocks {
  readonly message: string;
  readonly entries?: readonly string[];
  readonly page?: readonly string[];
  readonly attachments?: readonly string[];
}

/**
 * The message with the trailing host blocks split off: at most one of each kind, in any order,
 * after Pi's image hint lines when an attachments block precedes them (Pi appends a hint after
 * the whole message when it drops an image it cannot decode).
 */
function split(text: string): HostBlocks {
  const hinted = peelImageHints(text);
  let parts: {
    message: string;
    entries?: readonly string[];
    page?: readonly string[];
    attachments?: readonly string[];
  } = {
    message:
      hinted.hints.length > 0 && peelAttachmentsBlock(hinted.message) !== undefined
        ? hinted.message
        : text,
  };
  for (let round = 0; round < 3; round += 1) {
    const attachments =
      parts.attachments === undefined ? peelAttachmentsBlock(parts.message) : undefined;
    if (attachments !== undefined) {
      parts = { ...parts, message: attachments.message, attachments: attachments.lines };
      continue;
    }
    const context = parts.entries === undefined ? peelContext(parts.message) : undefined;
    if (context !== undefined) {
      parts = { ...parts, message: context.message, entries: context.entries };
      continue;
    }
    const page = parts.page === undefined ? peelPageContextBlock(parts.message) : undefined;
    if (page === undefined) break;
    parts = { ...parts, message: page.message, page: page.lines };
  }
  return parts;
}

/**
 * The text before the host blocks appended at its end (`<karst-context>`, `<karst-page-context>`,
 * `<karst-attachments>`), unchanged otherwise: what an editor restores or a queue shows of a sent
 * message.
 */
export function withoutHostBlocks(text: string): string {
  return split(text).message;
}

/**
 * A user message as the user wrote it: the blocks the host appended (`augmentClassifierPrompt` and the
 * page-context block, each opening with the host's note) removed and any remaining open or close
 * tag neutralised, so attached context never reaches the classifier as the user's words. Text without a block
 * is returned with its tags neutralised.
 */
export function stripClassifierContextBlock(text: string): string {
  return neutralHostTags(split(text).message);
}

/**
 * The panel's reading of a user message: the message as typed, the attached context entries, the
 * page-context summary lines and the attachments listed, or undefined when the text carries no
 * host block (or a block that does not parse: the panel then shows the text unchanged).
 */
export function readClassifierContextBlock(text: string):
  | {
      readonly message: string;
      readonly entries: readonly ClassifierContextEntryView[];
      readonly page: readonly string[] | null;
      readonly attachments: AttachmentListingV1 | null;
    }
  | undefined {
  const parts = split(text);
  if (parts.entries === undefined && parts.page === undefined && parts.attachments === undefined)
    return undefined;
  const page = parts.page ?? null;
  let attachments: AttachmentListingV1 | null = null;
  if (parts.attachments !== undefined) {
    const listing = readAttachmentLines(parts.attachments);
    if (listing === undefined) return undefined;
    attachments = listing;
  }
  if (parts.entries === undefined)
    return { message: parts.message, entries: [], page, attachments };
  const entries: { kind: ClassifierContextEntryKind; heading: string; excerpt: string[] }[] = [];
  for (const line of parts.entries) {
    if (line.startsWith("- ")) {
      const space = line.indexOf(" ", 2);
      const kind = KINDS.find((candidate) => candidate === line.slice(2, space));
      if (space < 0 || kind === undefined) return undefined;
      entries.push({ kind, heading: line.slice(space + 1), excerpt: [] });
    } else if (line.startsWith(EXCERPT_INDENT) && entries.length > 0) {
      entries.at(-1)!.excerpt.push(line.slice(EXCERPT_INDENT.length));
    } else {
      return undefined;
    }
  }
  if (entries.length === 0) return undefined;
  return {
    message: parts.message,
    page,
    attachments,
    entries: entries.map((entry) => ({
      kind: entry.kind,
      heading: entry.heading,
      excerpt: entry.excerpt.join("\n"),
    })),
  };
}
