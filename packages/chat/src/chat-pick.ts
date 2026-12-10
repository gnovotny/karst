// One explicit pick as a draft holds it, one per chip in the composer: an element pick (the picked
// element's source as resolved when it was picked, and its preview); a node pick (an application
// node Helm's Projection tab or the `@` picker put in the composer; a route is a node of kind
// `route`); a file pick (a project-relative source path); or a catalog pick (a `karst/catalog`
// export name). The composer store keeps a draft's picks typed (`ChatDraft.picks`), paired by
// order with the chip marks of its text (`composer-draft.ts`), and validates each one when it
// reads storage: a malformed pick is dropped alone with its mark. Plain TS without JSX; capture
// and labels are `page-picks.ts`'s.

import {
  HELM_REFERENCE_NAME_MAX_CHARS,
  HELM_REFERENCE_PATH_MAX_CHARS,
  isCatalogExportName,
  isProjectRelativePath,
} from "./chat-references";

import type { PageCaptureSelectionV1, PageLinkOwnerV1 } from "@karst/client-runtime/page-capture";

/** One link of a pick's source chain as labelled when picked: role, label and the owner of its basis. */
export interface ChatPickLink {
  readonly role: "element" | "use";
  readonly label: string;
  readonly owner: PageLinkOwnerV1;
}

/** One explicitly picked element: its source as resolved when it was picked, and a preview. */
export interface ChatElementPick {
  readonly kind: "element";
  readonly route: string;
  readonly versionId: string;
  readonly description: string;
  readonly truncated: boolean;
  /**
   * What its chip shows and its spelling slugs: the component whose root it is (`Button`),
   * else a lowercase word for the element (`heading`).
   */
  readonly label: string;
  /** Sent as an explicit selection; never resolved again, so a retry keeps the picked source. */
  readonly selection: PageCaptureSelectionV1;
  /** The picked element's source chain: its occurrence(s), then its uses innermost first; empty without source. */
  readonly links: readonly ChatPickLink[];
}

/**
 * One application node picked in Helm's Projection tab. `id` is an `application_read` node id,
 * `nodeKind` the node's kind and `name` its display name; a message sends them as
 * `applicationNodes` entries `{id, kind, name}`.
 */
export interface ChatNodePick {
  readonly kind: "node";
  readonly id: string;
  readonly nodeKind: string;
  readonly name: string;
}

/** One project source file the `@` picker put in the composer: its project-relative path. */
export interface ChatFilePick {
  readonly kind: "file";
  readonly path: string;
}

/** One `karst/catalog` component the `@` picker put in the composer, by export name. */
export interface ChatCatalogPick {
  readonly kind: "catalog";
  readonly name: string;
}

export type ChatPick = ChatElementPick | ChatNodePick | ChatFilePick | ChatCatalogPick;

/** A message carries at most this many node picks. */
export const NODE_PICKS_MAX = 16;
/** String bounds of a node pick (characters); `protocol.ts` bounds the sent entries by them. */
export const NODE_PICK_ID_MAX_CHARS = 512;
export const NODE_PICK_KIND_MAX_CHARS = 64;
export const NODE_PICK_NAME_MAX_CHARS = 256;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pickLink(value: unknown): boolean {
  return (
    isObject(value) &&
    (value.role === "element" || value.role === "use") &&
    typeof value.label === "string" &&
    isObject(value.owner) &&
    (value.owner.kind === "project" ||
      (value.owner.kind === "program" &&
        (value.owner.programId === null || typeof value.owner.programId === "string")))
  );
}

const boundedText = (value: unknown, min: number, max: number): boolean =>
  typeof value === "string" && value.length >= min && value.length <= max;

/** `application_read` refuses this id: it is the application itself, which `application_read` with no arguments reads. */
const APPLICATION_ROOT_ID = "app";

export const isElementPick = (pick: ChatPick): pick is ChatElementPick => pick.kind === "element";
/** An element pick's number on its chip and its page box: its place among the draft's element picks. */
export const elementPickNumber = (picks: readonly ChatPick[], pick: ChatElementPick): number =>
  picks.filter(isElementPick).indexOf(pick) + 1;
export const isNodePick = (pick: ChatPick): pick is ChatNodePick => pick.kind === "node";

export const filePick = (path: string): ChatFilePick => Object.freeze({ kind: "file", path });
export const catalogPick = (name: string): ChatCatalogPick =>
  Object.freeze({ kind: "catalog", name });

/** A node pick as `nodes` display names it: the name cut to its bound. */
export function nodePick(node: {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
}): ChatNodePick {
  return Object.freeze({
    kind: "node",
    id: node.id,
    nodeKind: node.kind,
    name: node.name.slice(0, NODE_PICK_NAME_MAX_CHARS),
  });
}

/** Whether a stored value is a pick. The host decodes an element pick's selection exactly at Send. */
export function isChatPick(value: unknown): value is ChatPick {
  if (isObject(value) && value.kind === "file")
    return (
      Object.keys(value).length === 2 &&
      typeof value.path === "string" &&
      value.path.length <= HELM_REFERENCE_PATH_MAX_CHARS &&
      isProjectRelativePath(value.path)
    );
  if (isObject(value) && value.kind === "catalog")
    return (
      Object.keys(value).length === 2 &&
      typeof value.name === "string" &&
      value.name.length <= HELM_REFERENCE_NAME_MAX_CHARS &&
      isCatalogExportName(value.name)
    );
  if (isObject(value) && value.kind === "node") {
    return (
      boundedText(value.id, 1, NODE_PICK_ID_MAX_CHARS) &&
      value.id !== APPLICATION_ROOT_ID &&
      boundedText(value.nodeKind, 1, NODE_PICK_KIND_MAX_CHARS) &&
      boundedText(value.name, 0, NODE_PICK_NAME_MAX_CHARS)
    );
  }
  return (
    isObject(value) &&
    value.kind === "element" &&
    typeof value.route === "string" &&
    typeof value.versionId === "string" &&
    typeof value.description === "string" &&
    typeof value.truncated === "boolean" &&
    typeof value.label === "string" &&
    isObject(value.selection) &&
    isObject(value.selection.resolution) &&
    typeof value.selection.text === "string" &&
    (value.selection.part === null || typeof value.selection.part === "string") &&
    Array.isArray(value.links) &&
    value.links.every(pickLink)
  );
}

/**
 * The picks of a stored list: each malformed one dropped alone. The same array when all are picks,
 * so a pick read back keeps its identity (`page-picks.ts` remembers the picked node by it).
 */
export function ownChatPicks(value: unknown): readonly ChatPick[] {
  if (!Array.isArray(value)) return [];
  return value.every(isChatPick) ? (value as ChatPick[]) : Object.freeze(value.filter(isChatPick));
}
