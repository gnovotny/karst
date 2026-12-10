// What a sent user message's `@` spellings named, read back from the blocks the host appended to
// it (`classifier-context-block.ts`): a `reference` entry names a file, catalog component or
// application node; an element's spelling starts its page block's `Selected` line. A spelling is
// kept only when it stands once as a whole token in the typed text, as the decoder required; an
// older message (nodes as `application-node` entries, no spellings) names none.
//
// The transcript draws the kept spellings as chips.
//
// Example: "make @Header use @brand.css" with `- reference @brand.css file src/styles/brand.css`
// and `Selected @Header "Shop": intrinsic ...` reads as two references: an element (`@Header`, its
// line's rest as detail) and a file pick of `src/styles/brand.css`.
import { catalogPick, filePick, isChatPick, nodePick, type ChatPick } from "./chat-pick";
import {
  isCatalogExportName,
  isProjectRelativePath,
  isReferenceSpelling,
  spellingCount,
} from "./chat-references";
import { readClassifierContextBlock, withoutHostBlocks } from "./classifier-context-block";

export type SentReference =
  | {
      readonly kind: "element";
      readonly spelling: string;
      /** Its `Selected` line after the spelling: the picked text and its source. */
      readonly detail: string;
    }
  | { readonly kind: "pick"; readonly spelling: string; readonly pick: ChatPick };

export interface SentMessage {
  /** The text as typed, without the host blocks. */
  readonly message: string;
  /** The spellings the blocks name, each standing once in `message`, in block order. */
  readonly references: readonly SentReference[];
}

/** A `reference` entry's heading: `<spelling> file <path>`, `<spelling> catalog <name>` or `<spelling> node <kind> <id> <name>`. */
function entryReference(heading: string): SentReference | null {
  const [spelling = "", kind, ...rest] = heading.split(" ");
  if (!isReferenceSpelling(spelling)) return null;
  const pick =
    kind === "file" && isProjectRelativePath(rest.join(" "))
      ? filePick(rest.join(" "))
      : kind === "catalog" && rest.length === 1 && isCatalogExportName(rest[0]!)
        ? catalogPick(rest[0]!)
        : kind === "node" && rest.length >= 2
          ? nodePick({ kind: rest[0]!, id: rest[1]!, name: rest.slice(2).join(" ") })
          : null;
  return pick !== null && isChatPick(pick) ? { kind: "pick", spelling, pick } : null;
}

const SELECTED = /^Selected (@[^\s:]+)(?::? )?(.*)$/u;

/** A sent user message's typed text and the references its blocks name. */
export function sentMessage(text: string): SentMessage {
  const read = readClassifierContextBlock(text);
  if (read === undefined) return { message: withoutHostBlocks(text), references: [] };
  const found: SentReference[] = [];
  for (const entry of read.entries) {
    if (entry.kind !== "reference") continue;
    const reference = entryReference(entry.heading);
    if (reference !== null) found.push(reference);
  }
  for (const line of read.page ?? []) {
    const match = SELECTED.exec(line);
    if (match === null || !isReferenceSpelling(match[1]!)) continue;
    found.push({ kind: "element", spelling: match[1]!, detail: match[2]! });
  }
  const seen = new Set<string>();
  const references = found.filter((reference) => {
    if (seen.has(reference.spelling)) return false;
    seen.add(reference.spelling);
    return spellingCount(read.message, reference.spelling) === 1;
  });
  return { message: read.message, references };
}
