/** Per-module working state of one batch. */
import type { ImportBinding } from "../normalize";
import type { NormFile } from "../project";
import type { SourceCommentRowV1, SourceCommentTableV1 } from "../source-comments";
import { applyTransform, type Path, type Plain, type Tracker, type Transform } from "./tree";

export interface TrackedRow {
  row: SourceCommentRowV1;
  readonly owner: Tracker;
  readonly anchor: Tracker | undefined;
}

export type CommentBasis =
  | { readonly kind: "none" }
  /** The file carries comments whose source binding cannot be authenticated. */
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "table";
      readonly source: string;
      readonly table: SourceCommentTableV1;
      rows: TrackedRow[];
    };

export interface WorkingModule {
  readonly path: string;
  /** The observed file; undefined for a module created by this batch. */
  readonly observed: NormFile | undefined;
  root: Plain;
  /** The routed value manifest, derived from the current import nodes across the working modules. */
  imports: ImportBinding[];
  comments: CommentBasis;
  /** Every live position of this module: aliases, result units and comment owners/anchors. */
  readonly trackers: Tracker[];
  /** Subtrees this batch inserted; unbound reads inside them may bind to later declarations. */
  readonly inserted: Tracker[];
  /** Every edit of this module, in order, for following observed node handles. */
  readonly log: Transform[];
  changed: boolean;
  readonly created: boolean;
  /** Requested import local → the module's existing equivalent local. */
  readonly renames: Map<string, string>;
  /** `targetKind\0target\0imported\0mode` → local, for imports this batch ensured or reused. */
  readonly ensured: Map<string, string>;
  /** Locals this batch bound by `module.import.ensure`. */
  readonly ensuredLocals: Set<string>;
}

/** An observed module before any edit; the batch sets its comment basis. */
export function observedWorkingModule(file: NormFile): WorkingModule {
  return {
    path: file.path,
    observed: file,
    root: file.nf,
    imports: [...file.imports],
    comments: { kind: "none" },
    trackers: [],
    inserted: [],
    log: [],
    changed: false,
    created: false,
    renames: new Map(),
    ensured: new Map(),
    ensuredLocals: new Set(),
  };
}

export function track(module: WorkingModule, path: Path, role: Tracker["role"] = "ref"): Tracker {
  const tracker: Tracker = { path: [...path], role };
  module.trackers.push(tracker);
  return tracker;
}

export function markInserted(module: WorkingModule, path: Path): void {
  module.inserted.push({ path: [...path], role: "ref" });
}

export function transform(module: WorkingModule, change: Transform): void {
  for (const tracker of module.trackers) applyTransform(tracker, change);
  for (const tracker of module.inserted) applyTransform(tracker, change);
}

/** Whether `path` lies in a subtree this batch inserted. */
export function isInserted(module: WorkingModule, path: Path): boolean {
  return module.inserted.some(
    (tracker) =>
      tracker.path !== null &&
      tracker.path.length <= path.length &&
      tracker.path.every((index, at) => path[at] === index),
  );
}
