/**
 * Type surface for the pure MACHINERY_REGISTRATION_MAP parser seam of
 * `gen-guidance.mjs` (Task-3 re-review: partial-parse must fail loudly).
 * Keep in sync with the script's exports. CLI write/`--check` path is not
 * declared — offline tests must not import it.
 */

/**
 * The authority on the authored guidance topic roster. The V0.1 decontamination gate derives its corpus from
 * `packages/authoring-surface/guidance` and verifies it against these, refusing in both directions
 * so a topic declared here and nowhere else, or present on disk
 * and declared nowhere, fails loudly instead of going unchecked.
 */
export const HAND_WRITTEN: readonly string[];

/** Generated guidance blocks by region name, beside the profile blocks: `catalog-themes`. */
export const GENERATED_BLOCKS: ReadonlyMap<string, string>;

export interface MachineryRegistrationMapRow {
  id: string;
  name: string;
  contractLeaf: string;
}

export function countMachineryMapObjectRows(body: string): number;

export function parseMachineryRegistrationMapBody(
  body: string,
  label?: string,
): MachineryRegistrationMapRow[];

export function parseMachineryRegistrationMap(
  src: string,
  label?: string,
): MachineryRegistrationMapRow[];

/**
 * The profile member-block seam. Structurally typed rather than
 * importing `@karst/authoring-surface`'s `ProfileRow`: this declaration file describes a
 * repo script, and a script that depends on a package's published types is a
 * cycle waiting to happen (the script generates into that package).
 */
export interface ProfileBlockRow {
  readonly construct: string;
  /** `full` | `partial` | `none` — decides what the block's sentence claims. */
  readonly normalizationMemberAuthority: string;
  readonly authoredMembers: readonly {
    readonly member: string;
    readonly summary: string;
    /** The pin executed against the admitted IR. */
    readonly exercises: string;
    /** The admitting modules the pin was proven against. */
    readonly witnesses: readonly string[];
  }[];
}

/** One construct's block body — the marker-delimited region's content. */
export function renderProfileBlock(row: ProfileBlockRow): string;

/** construct → block body, read from the profile registry `registry/profile.ts`. */
export function profileBlocks(): Promise<Map<string, string>>;

/**
 * Substitute every marker region across the hand-authored corpus. Throws on any
 * marker defect and on either direction of a coverage miss.
 *
 * @param files  `<topic>.md` → source text
 * @param blocks construct → block body
 */
export function applyProfileBlocks(
  files: Record<string, string>,
  blocks: Map<string, string>,
): { files: Record<string, string>; placements: Map<string, string> };
