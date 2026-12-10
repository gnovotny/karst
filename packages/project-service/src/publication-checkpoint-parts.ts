import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { clientRevisionClaimManifestV2 } from "@karst/authoring/project-session";
import {
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type RuntimeSignalPlanV1,
} from "@karst/atlas";
import { canonicalPublicationJson, isRetainedPublicationJson } from "./publication-receipt.js";
import type { ProjectPublishedFile } from "./publication-store.js";

type Row = Readonly<Record<string, unknown>>;
type PartRef = Readonly<{ partId: `b3:${string}` }>;
type Part = Readonly<{ value: unknown; file: ProjectPublishedFile }>;
const encoder = new TextEncoder();
/**
 * Per head session and WAL epoch, the newest checkpoint's parts by name: each part's parsed value
 * and its file, whose content is the canonical JSON of that value. A split and an expansion of a
 * checkpoint read from accepted history record them; the next split takes a part whose value is
 * equal instead of encoding and hashing it again.
 */
const retained = new Map<string, ReadonlyMap<string, Part>>();
const headKey = (target: CertifiedSourceTargetV1) =>
  `${target.head.sessionId}\0${target.head.walEpoch}`;

function retain(target: CertifiedSourceTargetV1, parts: ReadonlyMap<string, Part>): void {
  retained.delete(headKey(target));
  retained.set(headKey(target), parts);
  if (retained.size > 4) retained.delete(retained.keys().next().value!);
}

const ownerOf = (row: Row | undefined): string =>
  typeof row?.declarationSlot === "string" ? row.declarationSlot.split("#")[0]! : "project";

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal(Reflect.get(a, key), Reflect.get(b, key)))
  );
}

// Addresses in plan rows inherit the plan's roster. Keeping that binding in the index lets
// an unchanged module part survive the next accepted head without changing its bytes.
function localRow(row: Row): Row {
  const local = { ...row };
  for (const key of ["address", "declaration", "site"]) {
    const value = local[key];
    if (value !== null && typeof value === "object" && "rosterId" in value && "ref" in value) {
      local[key] = { ref: value.ref };
    }
  }
  return local;
}
function boundRow(row: Row, rosterId: string): Row {
  const bound = { ...row };
  for (const key of ["address", "declaration", "site"]) {
    const value = bound[key];
    if (value !== null && typeof value === "object" && "ref" in value) {
      bound[key] = { rosterId, ref: value.ref };
    }
  }
  return bound;
}

/** Split owned checkpoint facts; compare retained module values before encoding or hashing. */
export function splitPublicationCheckpoint(
  input: Row,
  preaccept: {
    readonly bytes: Uint8Array;
    readonly authorityId: `b3:${string}`;
  },
): { readonly checkpoint: Row; readonly files: readonly ProjectPublishedFile[] } {
  const target = input.sourceTarget as CertifiedSourceTargetV1;
  const previous = retained.get(headKey(target));
  const next = new Map<string, Part>();
  const files = new Map<string, ProjectPublishedFile>();
  const part = (name: string, value: unknown): PartRef => {
    let entry = previous?.get(name);
    if (entry !== undefined && equal(entry.value, value)) {
      // An expanded part holds a parsed copy: keep the retained snapshot to match by identity.
      if (entry.value !== value && isRetainedPublicationJson(value))
        entry = { value, file: entry.file };
    } else {
      const content = canonicalPublicationJson(value);
      const digest = hashCanonicalId("b3:", encoder.encode(content));
      // A retained snapshot is already detached and frozen; the next split then matches it by identity.
      entry = {
        value: isRetainedPublicationJson(value) ? value : JSON.parse(content),
        file: Object.freeze({
          storageKey: `checkpoint/${digest.slice(3)}.json`,
          servedPath: `/__karst/checkpoint/${digest.slice(3)}.json`,
          role: "checkpoint-part",
          encoding: "utf8",
          content,
          digest,
        }),
      };
    }
    next.set(name, entry);
    files.set(entry.file.digest, entry.file);
    return Object.freeze({ partId: entry.file.digest });
  };
  const plan = (name: string, value: Row, fields: readonly string[]) => {
    const index: Record<string, unknown> = { ...value };
    for (const field of fields) {
      const groups = new Map<string, Row[]>();
      for (const row of value[field] as readonly Row[]) {
        const owner = ownerOf(row);
        const group = groups.get(owner) ?? [];
        group.push(localRow(row));
        groups.set(owner, group);
      }
      index[field] = [...groups]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([owner, rows]) => part(`${name}/${field}/${owner}`, rows));
    }
    return part(name, index);
  };
  const { clientClaimManifestBytesBase64: _claim, ...rest } = input;
  const checkpoint = Object.freeze({
    ...rest,
    applicationPlan: plan("application", input.applicationPlan as Row, [
      "bindings",
      "renames",
      "disposals",
    ]),
    signalPlan: plan("signal", input.signalPlan as Row, ["origins", "links", "untagged", "moves"]),
    clientClaimManifest: part("client-claim", {
      preacceptAuthorityId: preaccept.authorityId,
      preacceptBytesBase64: Buffer.from(preaccept.bytes).toString("base64"),
    }),
    styleAuthority: part("style-authority", input.styleAuthority),
    style: {
      ...(input.style as Row),
      artifactBytesBase64: part("style-artifact", (input.style as Row).artifactBytesBase64),
    },
  });
  retain(target, next);
  return { checkpoint, files: Object.freeze([...files.values()]) };
}

/** Resolve only checkpoint parts already owned and hash-checked at the publication boundary. */
export function expandPublicationCheckpoint(
  checkpoint: Row,
  files: readonly ProjectPublishedFile[],
): Row {
  const parts = files.filter((file) => file.role === "checkpoint-part");
  const byId = new Map(parts.map((file) => [file.digest, file]));
  if (byId.size !== parts.length) throw new TypeError("publication has duplicate checkpoint parts");
  const used = new Set<string>();
  // Each part under the name a split gives it, for the next split. History hashed its file against
  // the id; that the content is the canonical JSON of the value parsed here is assumed (the builder
  // writes it so), not checked, so a writer bug would be carried forward rather than re-encoded.
  const named = new Map<string, Part>();
  const part = (ref: unknown, name: string | ((value: unknown) => string)): unknown => {
    if (
      ref === null ||
      typeof ref !== "object" ||
      Object.keys(ref).length !== 1 ||
      !("partId" in ref) ||
      !isCanonicalId("b3:", ref.partId)
    ) {
      throw new TypeError("invalid publication checkpoint part reference");
    }
    const file = byId.get(ref.partId as `b3:${string}`);
    if (file === undefined)
      throw new TypeError(`publication checkpoint part ${ref.partId} is missing`);
    used.add(file.digest);
    const value: unknown = JSON.parse(file.content);
    named.set(typeof name === "string" ? name : name(value), { value, file });
    return value;
  };
  const target = checkpoint.sourceTarget as CertifiedSourceTargetV1;
  const plan = (name: string, ref: unknown, fields: readonly string[]): Row => {
    // A copy: the parsed index stays the part's value.
    const index = { ...(part(ref, name) as Record<string, unknown>) };
    for (const field of fields) {
      if (!Array.isArray(index[field])) throw new TypeError("invalid publication plan part index");
      index[field] = index[field].flatMap((ref: unknown) => {
        const rows = part(ref, (rows) =>
          Array.isArray(rows) ? `${name}/${field}/${ownerOf(rows[0] as Row | undefined)}` : "",
        );
        if (!Array.isArray(rows)) throw new TypeError("invalid publication plan module part");
        return rows.map((row: Row) => boundRow(row, target.rosterId));
      });
    }
    return index;
  };
  const applicationPlan = currentClientApplicationPlanV1(
    plan("application", checkpoint.applicationPlan, [
      "bindings",
      "renames",
      "disposals",
    ]) as unknown as CurrentClientApplicationPlanV1,
  );
  const signalPlan = runtimeSignalPlanV1(
    plan("signal", checkpoint.signalPlan, [
      "origins",
      "links",
      "untagged",
      "moves",
    ]) as unknown as RuntimeSignalPlanV1,
  );
  const claim = part(checkpoint.clientClaimManifest, "client-claim") as {
    preacceptAuthorityId: `b3:${string}`;
    preacceptBytesBase64: string;
  };
  const clientClaimManifest = clientRevisionClaimManifestV2({
    preaccept: {
      revision: 1,
      authorityId: claim.preacceptAuthorityId,
      bytes: Buffer.from(claim.preacceptBytesBase64, "base64"),
    },
    sourceTarget: target,
    applicationPlan,
  });
  const { clientClaimManifest: _claim, ...rest } = checkpoint;
  const expanded = {
    ...rest,
    applicationPlan,
    signalPlan,
    clientClaimManifestBytesBase64: Buffer.from(clientClaimManifest.bytes).toString("base64"),
    styleAuthority: part(checkpoint.styleAuthority, "style-authority"),
    style: {
      ...(checkpoint.style as Row),
      artifactBytesBase64: part((checkpoint.style as Row).artifactBytesBase64, "style-artifact"),
    },
  };
  if (used.size !== byId.size) throw new TypeError("publication has unreferenced checkpoint parts");
  // Only a head no split ran for in this process (a restart): a split's parts are the newest.
  if (!retained.has(headKey(target))) retain(target, named);
  return Object.freeze(expanded);
}
