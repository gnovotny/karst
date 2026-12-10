// A publication crossing from the authoring side to serving (design: authoring off the service
// thread, §4.2). Serving holds data, never a candidate, so the authoring side posts each built
// publication as plain data and serving re-owns it on arrival.
//
// What crosses, per publication:
//  - the receipt without `artifactDigests`: serving derives the rows from the merged files;
//  - the archive checkpoint (serving reads its asset MIME rows); the expanded checkpoint never
//    crosses;
//  - the owned entry's serving fields: `environmentNames` and the UI handoff;
//  - the file list as a delta against the last list posted on the same port: the removed storage
//    keys and the added or changed rows. A row whose digest the last list holds crosses without
//    its text, which serving takes from that list.
//
// Serving merges the delta into the list it holds and checks the merged list before it owns the
// publication: the removed keys and the texts of contentless rows held, no key posted twice, the
// posted count, and the material digest over the merged list's descriptor blocks equal to the
// posted one. Serving holds the last list's blocks, so it encodes again only the blocks the delta
// touched. Any mismatch refuses the publication with KST_PUBLICATION_HELD `crossing-mismatch` and
// clears what serving holds; serving keeps its old release and posts `servedRefused`, and the
// authoring side posts the next publication whole after `reset()`. A merge fault never serves wrong
// files. A delivery stages its publication while its host activates (`stage`): serving merges and
// checks it then and serves nothing of it; the promotion names it (`StagedPublicationRefV1`).
// Issued client records cross the same way, once per id (`issued-record` events), and a
// preview's candidate record with only the units and parts its saved record lacks.

import type { NfRecordId, NfUnitId } from "@karst/atlas";

import type { AuthoringEventV1 } from "./authoring-events.js";
import { projectPublicationHeld } from "./diagnostics.js";
import {
  createIssuedRecordRetentionV1,
  type IssuedRecordRetentionV1,
  type IssuedRecordV1,
  type IssuedRosterV1,
} from "./interpreted-successor-issuer.js";
import type {
  BoundProjectPublication,
  ProjectPublishedFile,
  PublicationUiHandoffV1,
} from "./publication-store.js";
import {
  descriptorBlocksOf,
  publicationMaterialDigestOf,
  type PublicationDescriptorBlock,
  ownPostedPublicationV1,
  ownPostedPublishedFileV1,
  projectPublicationServingV1,
} from "./publication-reader.js";

/** A published file row; `content` is absent when the last posted list holds its digest. */
export type PostedPublishedFileV1 = Omit<ProjectPublishedFile, "content"> & {
  readonly content?: string;
};

/** One publication as the authoring side posts it to serving. */
export interface PostedPublicationV1 {
  readonly receipt: Readonly<Record<string, unknown>>;
  readonly checkpoint: Readonly<Record<string, unknown>>;
  readonly material: {
    readonly versionId: string;
    readonly checkpointId: string;
    readonly publicationDigest: string;
    readonly removed: readonly string[];
    readonly put: readonly PostedPublishedFileV1[];
    readonly total: number;
  };
  readonly environmentNames: readonly string[];
  readonly uiHandoff?: PublicationUiHandoffV1;
}

/** A promotion's publication that crossed earlier as the last staged one, named by its identity. */
export interface StagedPublicationRefV1 {
  readonly staged: { readonly publicationRef: string; readonly publicationDigest: string };
}

const sameRow = (a: ProjectPublishedFile, b: ProjectPublishedFile): boolean =>
  a === b ||
  (a.digest === b.digest &&
    a.servedPath === b.servedPath &&
    a.role === b.role &&
    a.encoding === b.encoding);

const byStorageKey = (left: ProjectPublishedFile, right: ProjectPublishedFile): number =>
  left.storageKey < right.storageKey ? -1 : left.storageKey > right.storageKey ? 1 : 0;

/** The authoring side: posts each publication against the last list it posted. */
export function createPublicationSenderV1() {
  // The last list posted, by storage key, and how many of its files hold each digest. Both follow
  // each post in place, so a post visits each file once and allocates only for what changed.
  let last: Map<string, ProjectPublishedFile> | undefined;
  let digests: Map<string, number> | undefined;
  const hold = (file: ProjectPublishedFile, by: number) => {
    const count = (digests!.get(file.digest) ?? 0) + by;
    if (count === 0) digests!.delete(file.digest);
    else digests!.set(file.digest, count);
  };
  return {
    post(publication: BoundProjectPublication): PostedPublicationV1 {
      const files = publication.material.files;
      if (last === undefined) {
        last = new Map();
        digests = new Map();
      }
      const removed: string[] = [];
      const put: PostedPublishedFileV1[] = [];
      const changed: ProjectPublishedFile[] = [];
      let found = 0;
      for (const file of files) {
        const held = last.get(file.storageKey);
        if (held !== undefined) found += 1;
        if (held !== undefined && sameRow(held, file)) continue;
        changed.push(file);
        if (digests!.has(file.digest)) {
          const { content: _content, ...row } = file;
          put.push(row);
        } else put.push(file);
      }
      // Every file whose key the last list held was found, so any other held key is gone.
      if (found < last.size) {
        const keys = new Set(files.map((file) => file.storageKey));
        for (const [key, file] of last) {
          if (keys.has(key)) continue;
          removed.push(key);
          last.delete(key);
          hold(file, -1);
        }
      }
      for (const file of changed) {
        const held = last.get(file.storageKey);
        if (held !== undefined) hold(held, -1);
        last.set(file.storageKey, file);
        hold(file, 1);
      }
      const { artifactDigests: _artifactDigests, ...receipt } = publication.receipt;
      const serving = projectPublicationServingV1(publication);
      return {
        receipt,
        checkpoint: publication.checkpoint,
        material: {
          versionId: publication.material.versionId,
          checkpointId: publication.material.checkpointId,
          publicationDigest: publication.material.publicationDigest,
          removed,
          put,
          total: files.length,
        },
        environmentNames: serving.environmentNames,
        ...(serving.uiHandoff === undefined ? {} : { uiHandoff: serving.uiHandoff }),
      };
    },
    /** Serving refused a publication and holds no list: post the next one whole. */
    reset(): void {
      last = undefined;
      digests = undefined;
    },
  };
}

/** The list serving holds: sorted by storage key, by key, and its descriptor blocks. */
interface HeldPublicationFilesV1 {
  readonly files: readonly ProjectPublishedFile[];
  readonly byKey: Map<string, ProjectPublishedFile>;
  readonly blocks: readonly PublicationDescriptorBlock[];
}

/**
 * The serving side: merges each posted publication into the last list and owns the result. A
 * staged publication is merged the same way and held until a promotion names it; any later post,
 * staged or not, replaces it.
 */
export function createPublicationReceiverV1() {
  let last: HeldPublicationFilesV1 | undefined;
  let staged: BoundProjectPublication | undefined;
  const refuse = (detail: string, cause?: unknown): never => {
    last = undefined;
    throw projectPublicationHeld(detail, cause, "crossing-mismatch");
  };
  const merge = (posted: PostedPublicationV1): BoundProjectPublication => {
    const { material } = posted;
    const held = last;
    last = undefined;
    const byKey = held?.byKey ?? new Map<string, ProjectPublishedFile>();
    const dropped = new Set<ProjectPublishedFile>();
    for (const key of material.removed) {
      const file = byKey.get(key);
      if (file === undefined || dropped.has(file)) refuse(`removed file ${key} is not held`);
      dropped.add(file!);
    }
    let contentByDigest: Map<string, string> | undefined;
    const contentOf = (digest: string): string => {
      if (contentByDigest === undefined) {
        contentByDigest = new Map();
        for (const file of held?.files ?? []) contentByDigest.set(file.digest, file.content);
      }
      const content = contentByDigest.get(digest);
      return content ?? refuse(`file text ${digest} is not held`);
    };
    const added: ProjectPublishedFile[] = [];
    const addedKeys = new Set<string>();
    material.put.forEach((row, index) => {
      const value = row.content === undefined ? { ...row, content: contentOf(row.digest) } : row;
      let file: ProjectPublishedFile;
      try {
        file = ownPostedPublishedFileV1(Object.freeze(value), index);
      } catch (error) {
        refuse("a posted file row is malformed", error);
      }
      if (addedKeys.has(file!.storageKey)) refuse(`file ${file!.storageKey} is posted twice`);
      addedKeys.add(file!.storageKey);
      const replaced = byKey.get(file!.storageKey);
      if (replaced !== undefined) dropped.add(replaced);
      added.push(file!);
    });
    added.sort(byStorageKey);
    // Both lists are sorted by storage key: merge them.
    const files: ProjectPublishedFile[] = [];
    let next = 0;
    for (const file of held?.files ?? []) {
      if (dropped.has(file)) continue;
      while (next < added.length && added[next]!.storageKey < file.storageKey)
        files.push(added[next++]!);
      files.push(file);
    }
    while (next < added.length) files.push(added[next++]!);
    if (files.length !== material.total)
      refuse(`merged ${files.length} files, posted ${material.total}`);
    // The descriptor blocks the delta touched are encoded again, the rest are held: the
    // posted digest must name exactly the merged list.
    const blocks = descriptorBlocksOf(held?.blocks ?? [], added, [...dropped]);
    const digest = publicationMaterialDigestOf(
      { versionId: material.versionId as never, checkpointId: material.checkpointId },
      blocks,
    );
    if (digest !== material.publicationDigest)
      refuse(`merged material digest ${digest} is not the posted ${material.publicationDigest}`);
    let publication: BoundProjectPublication;
    try {
      publication = ownPostedPublicationV1({
        receipt: posted.receipt,
        checkpoint: posted.checkpoint,
        material: Object.freeze({
          versionId: material.versionId as never,
          checkpointId: material.checkpointId,
          files: Object.freeze(files),
          publicationDigest: material.publicationDigest as never,
        }),
        environmentNames: posted.environmentNames,
        ...(posted.uiHandoff === undefined ? {} : { uiHandoff: posted.uiHandoff }),
      });
    } catch (error) {
      refuse("the posted receipt is malformed", error);
    }
    for (const file of dropped) byKey.delete(file.storageKey);
    for (const file of added) byKey.set(file.storageKey, file);
    last = { files, byKey, blocks };
    return publication!;
  };
  return {
    /** Serve `posted` now, or the staged publication `posted` names; either ends the stage. */
    receive(posted: PostedPublicationV1 | StagedPublicationRefV1): BoundProjectPublication {
      const held = staged;
      staged = undefined;
      if (!("staged" in posted)) return merge(posted);
      const { publicationRef, publicationDigest } = posted.staged;
      if (
        held === undefined ||
        held.receipt.publicationRef !== publicationRef ||
        held.material.publicationDigest !== publicationDigest
      )
        refuse(`staged publication ${publicationRef} is not held`);
      return held!;
    },
    /** Merge and check `posted` now; it serves only once a promotion names it. */
    stage(posted: PostedPublicationV1): void {
      staged = undefined;
      staged = merge(posted);
    },
    /** The staged publication, until a post ends the stage. */
    staged(): BoundProjectPublication | undefined {
      return staged;
    },
    /** Hold nothing: the next post must be whole, and no promotion can name a stage. */
    reset(): void {
      last = undefined;
      staged = undefined;
    },
  };
}

/**
 * An issued record as it crosses: its id alone when it is the last record posted on the port,
 * else its fields with only the units and record parts the last record lacks. Units are posted
 * from the roster, so a published record's verifying reader never crosses.
 */
export type PostedIssuedRecordV1 =
  | { readonly id: NfRecordId }
  | (Omit<IssuedRecordV1, "units" | "recordParts"> & {
      readonly units: ReadonlyMap<NfUnitId, Uint8Array>;
      readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
      readonly recordPartIds: readonly `b3:${string}`[];
    });

/** The authoring side: posts each issued record against the last one it posted. */
export function createIssuedRecordSenderV1() {
  let last: IssuedRecordV1 | undefined;
  return {
    post(issued: IssuedRecordV1): PostedIssuedRecordV1 {
      if (last?.id === issued.id) return { id: issued.id };
      const held = last;
      const units = new Map<NfUnitId, Uint8Array>();
      for (const { unitId } of issued.roster.units) {
        if (units.has(unitId) || held?.units.get(unitId) !== undefined) continue;
        const bytes = issued.units.get(unitId);
        if (bytes === undefined) throw new TypeError(`issued record lacks unit ${unitId}`);
        units.set(unitId, bytes);
      }
      const recordParts = new Map(
        [...issued.recordParts].filter(([id]) => held?.recordParts.has(id) !== true),
      );
      last = issued;
      const { units: _units, recordParts: _parts, ...fields } = issued;
      return { ...fields, units, recordParts, recordPartIds: [...issued.recordParts.keys()] };
    },
    /** Serving refused a record and holds none: post the next one whole. */
    reset(): void {
      last = undefined;
    },
  };
}

/**
 * The serving side: rebuilds each posted issued record from the last one it received. A record
 * posted as its id is the last one or one `held` still has.
 */
export function createIssuedRecordReceiverV1(
  held: (id: NfRecordId) => IssuedRecordV1 | undefined = () => undefined,
) {
  let last: IssuedRecordV1 | undefined;
  const refuse = (detail: string): never => {
    last = undefined;
    throw projectPublicationHeld(detail, undefined, "crossing-mismatch");
  };
  return {
    receive(posted: PostedIssuedRecordV1): IssuedRecordV1 {
      if (!("roster" in posted)) {
        const known = last?.id === posted.id ? last : held(posted.id);
        return known ?? refuse(`issued record ${posted.id} is not held`);
      }
      const { recordPartIds, units: postedUnits, recordParts: postedParts, ...fields } = posted;
      const units = new Map<NfUnitId, Uint8Array>();
      for (const { unitId } of fields.roster.units) {
        const bytes = postedUnits.get(unitId) ?? last?.units.get(unitId);
        units.set(unitId, bytes ?? refuse(`unit ${unitId} is not held`));
      }
      const recordParts = new Map<`b3:${string}`, Uint8Array>();
      for (const id of recordPartIds) {
        const bytes = postedParts.get(id) ?? last?.recordParts.get(id);
        recordParts.set(id, bytes ?? refuse(`record part ${id} is not held`));
      }
      const issued: IssuedRecordV1 = Object.freeze({ ...fields, units, recordParts });
      last = issued;
      return issued;
    },
  };
}

/**
 * A preview's candidate record as it crosses: the units and host-binding parts its saved record
 * (`basis`) lacks, and the fields serving issues the record from. Units and parts are keyed by
 * content id, so a unit the saved record lists is the same bytes there.
 */
export interface PostedPreviewRecordV1 {
  readonly basis: NfRecordId;
  readonly id: NfRecordId;
  readonly roster: IssuedRosterV1;
  readonly recordBytes: Uint8Array;
  readonly recordPartIds: readonly `b3:${string}`[];
  readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  readonly units: ReadonlyMap<NfUnitId, Uint8Array>;
}

/**
 * `next` as a preview posts it against its saved record: `missing` names the units the saved
 * roster lacks (the ones the preview's own successor message carries), so this compares only the
 * record parts.
 */
export function postPreviewRecordV1(
  next: IssuedRecordV1,
  saved: Pick<IssuedRecordV1, "id" | "recordParts">,
  missing: readonly NfUnitId[],
): PostedPreviewRecordV1 {
  const units = new Map<NfUnitId, Uint8Array>();
  for (const id of missing) {
    const bytes = next.units.get(id);
    if (bytes === undefined) throw new TypeError(`issued record lacks unit ${id}`);
    units.set(id, bytes);
  }
  return Object.freeze({
    basis: saved.id,
    id: next.id,
    roster: next.roster,
    recordBytes: next.recordBytes,
    recordPartIds: [...next.recordParts.keys()],
    recordParts: new Map([...next.recordParts].filter(([id]) => !saved.recordParts.has(id))),
    units,
  });
}

/**
 * Serving's copy of a posted preview record over `saved`, the record the post names, which serving
 * holds: each unit its own bytes, else the bytes of a unit the saved record lists (read only when
 * issued, so a published record's reader verifies only what is sent). A saved record of another id,
 * or a roster unit or record part in neither, refuses KST_PUBLICATION_HELD `crossing-mismatch`.
 */
export function receivePreviewRecordV1(
  posted: PostedPreviewRecordV1,
  saved: IssuedRecordV1,
): IssuedRecordV1 {
  const refuse = (detail: string): never => {
    throw projectPublicationHeld(detail, undefined, "crossing-mismatch");
  };
  if (saved.id !== posted.basis)
    refuse(`preview record ${posted.id} was posted against ${posted.basis}, not ${saved.id}`);
  const listed = new Set<string>(saved.roster.units.map((row) => row.unitId));
  for (const { unitId } of posted.roster.units) {
    if (!posted.units.has(unitId) && !listed.has(unitId))
      refuse(`preview unit ${unitId} is in neither the preview nor its saved record ${saved.id}`);
  }
  const recordParts = new Map<`b3:${string}`, Uint8Array>();
  for (const id of posted.recordPartIds) {
    const bytes = posted.recordParts.get(id) ?? saved.recordParts.get(id);
    recordParts.set(
      id,
      bytes ?? refuse(`preview record part ${id} is in neither the preview nor ${saved.id}`),
    );
  }
  const units = posted.units;
  return Object.freeze({
    id: posted.id,
    roster: posted.roster,
    recordBytes: posted.recordBytes,
    recordParts,
    units: Object.freeze({
      get: (id: NfUnitId) => units.get(id) ?? (listed.has(id) ? saved.units.get(id) : undefined),
    }),
  });
}

/** The issued-record events: a record's first lease (or a new transition into it) and its last release. */
export type IssuedRecordEventV1 = Extract<
  AuthoringEventV1,
  { readonly kind: "issued-record" | "issued-record-released" }
>;

/**
 * Authoring's retention, posting what serving's copy needs: at a record's first lease since it was
 * last posted the record (`issued-record`, through the codec), at a later lease with a transition
 * its id and that transition, and at its last release its id (`issued-record-released`). `reset`,
 * after serving refused a record, forgets what was posted: the next lease of each record crosses
 * whole.
 */
export function createPostedIssuedRecordRetentionV1(
  post: (event: IssuedRecordEventV1) => void,
): IssuedRecordRetentionV1 & { reset(): void } {
  const held = createIssuedRecordRetentionV1();
  const sender = createIssuedRecordSenderV1();
  /** The ids serving's copy holds from this side's posts. */
  const posted = new Set<string>();
  return Object.freeze({
    retain(issued: IssuedRecordV1, transition?: Parameters<IssuedRecordRetentionV1["retain"]>[1]) {
      const whole = !posted.has(issued.id);
      // Post before the lease is taken: a post that throws leaves no lease behind. The id is
      // marked posted first, so a refusal answered inside the post (its `reset`) clears it.
      if (whole || transition !== undefined) {
        const kept = transition ?? held.transition(issued.id);
        const record = whole
          ? sender.post(held.record(issued.id) ?? issued)
          : Object.freeze({ id: issued.id });
        posted.add(issued.id);
        try {
          post(
            Object.freeze({
              kind: "issued-record" as const,
              record,
              ...(kept === undefined ? {} : { transition: kept }),
            }),
          );
        } catch (error) {
          posted.delete(issued.id);
          throw error;
        }
      }
      const release = held.retain(issued, transition);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release();
        if (held.record(issued.id) !== undefined) return;
        posted.delete(issued.id);
        post(Object.freeze({ kind: "issued-record-released" as const, id: issued.id }));
      };
    },
    record: held.record,
    transition: held.transition,
    resolveBasis: held.resolveBasis,
    get size() {
      return held.size;
    },
    reset() {
      sender.reset();
      posted.clear();
    },
  });
}

/**
 * Serving's copy of authoring's retention, fed by its issued-record events in post order: one
 * lease per record authoring holds. `apply` refuses a record it cannot rebuild with KST_PUBLICATION_HELD
 * `crossing-mismatch` and holds nothing for it.
 */
export function createIssuedRecordMirrorV1() {
  const retention = createIssuedRecordRetentionV1();
  const leases = new Map<string, () => void>();
  const receiver = createIssuedRecordReceiverV1((id) => retention.record(id));
  return Object.freeze({
    retention,
    apply(event: IssuedRecordEventV1): void {
      if (event.kind === "issued-record-released") {
        leases.get(event.id)?.();
        leases.delete(event.id);
        return;
      }
      const issued = receiver.receive(event.record);
      const prior = leases.get(issued.id);
      leases.set(issued.id, retention.retain(issued, event.transition));
      prior?.();
    },
  });
}
