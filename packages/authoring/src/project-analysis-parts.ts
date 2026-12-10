/** Disposable restart analysis: immutable module/owner rows and tree pages, plus a small root. */
import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });
const FIELDS = [
  "nativeActionCensus",
  "queries",
  "routerActions",
  "diagnostics",
  "diagnosticOwners",
  "impact",
  "roots",
  "resolution",
  "invalidations",
  "inventories",
  "readSet",
  "incoming",
  "outgoing",
  "correspondence",
] as const;
type Mode = "opaque" | "record" | "list" | "inventories" | "read-set";
type Ref = string | number | boolean | null | Readonly<{ part: string }>;

/** One content-addressed analysis part. */
export interface ProjectAnalysisPartV1 {
  readonly objectId: `b3:${string}`;
  readonly byteLength: number;
  readonly bytes: Uint8Array;
}

/** The JSON of `value` encoded as `mode`; `ref` names each nested value. */
function partJson(value: object, mode: Mode, ref: (value: unknown, next: Mode) => Ref): unknown {
  const fields = value as Record<string, unknown>;
  return mode === "read-set"
    ? {
        kind: "read-set",
        id: fields.id,
        value: fields.value,
        children: (fields.children as readonly (readonly [string, object])[]).map(
          ([key, child]) => [key, ref(child, "read-set")],
        ),
      }
    : mode === "list"
      ? {
          kind: "array",
          items: (value as readonly unknown[]).map((row) => ref(row, "opaque")),
        }
      : mode === "record" || mode === "inventories"
        ? {
            kind: "record",
            entries: Object.entries(fields)
              .filter(([, row]) => row !== undefined)
              .map(([key, row]) => [
                key,
                ref(
                  row,
                  mode === "inventories" || key === "analysis" || key === "bound" || key === "root"
                    ? "record"
                    : "opaque",
                ),
              ]),
          }
        : { kind: "value", value };
}

/**
 * A part retained across flushes for its source value. It keeps the value, not the bytes: a flush
 * reads `bytes` only for a part its store lacks, which encodes the value again and checks the id.
 */
class Piece implements ProjectAnalysisPartV1 {
  constructor(
    readonly objectId: `b3:${string}`,
    readonly byteLength: number,
    readonly children: readonly Piece[],
    private readonly value: object,
    private readonly mode: Mode,
  ) {
    Object.freeze(this);
  }

  get bytes(): Uint8Array {
    let at = 0;
    const json = partJson(this.value, this.mode, (value) => {
      if (value === undefined || value === null) return null;
      if (typeof value !== "object") return value as string | number | boolean;
      const child = this.children[at++];
      if (child === undefined) throw new TypeError("project analysis part changed after encoding");
      return { part: child.objectId };
    });
    const bytes = ENC.encode(JSON.stringify(json));
    if (at !== this.children.length || hashCanonicalId("b3:", bytes) !== this.objectId) {
      throw new TypeError("project analysis part changed after encoding");
    }
    return bytes;
  }
}
const PIECES = new WeakMap<object, Partial<Record<Mode, Piece>>>();

export function projectAnalysisPartsV1(value: object): Readonly<{
  projectUnit: Uint8Array;
  projectParts: readonly ProjectAnalysisPartV1[];
}> {
  const parts = new Map<string, Piece>();
  // Bytes encoded by this call; a retained part's bytes are not kept.
  const encoded = new Map<Piece, Uint8Array>();
  let family = "";
  const include = (piece: Piece): void => {
    if (parts.has(piece.objectId)) return;
    parts.set(piece.objectId, piece);
    // Indexed: a recursive for-of allocates an iterator per piece on every flush.
    const children = piece.children;
    for (let index = 0; index < children.length; index += 1) include(children[index]!);
  };
  const part = (value: unknown, requested: Mode = "opaque"): Ref => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "object") return value as string | number | boolean;
    const fields = value as Record<string, unknown>;
    const mode: Mode =
      requested === "read-set"
        ? "read-set"
        : Array.isArray(value)
          ? "list"
          : fields.kind === "branch" || (fields.id !== undefined && Array.isArray(fields.children))
            ? "record"
            : requested;
    let retained = PIECES.get(value);
    if (retained === undefined) PIECES.set(value, (retained = {}));
    let piece = retained[mode];
    if (piece === undefined) {
      const children: Piece[] = [];
      const json = partJson(value, mode, (row, next) => {
        const result = part(row, next);
        if (typeof result === "object" && result !== null) children.push(parts.get(result.part)!);
        return result;
      });
      const bytes = ENC.encode(JSON.stringify(json));
      piece = new Piece(
        hashCanonicalId("b3:", bytes),
        bytes.length,
        Object.freeze(children),
        value,
        mode,
      );
      encoded.set(piece, bytes);
      retained[mode] = piece;
      workCount("service.analysis-snapshot.parts.encoded");
      workCount("service.analysis-snapshot.parts.bytes", bytes.length);
      workCount(`service.analysis-snapshot.parts.${family}.encoded`);
      workCount(`service.analysis-snapshot.parts.${family}.bytes`, bytes.length);
    } else workCount("service.analysis-snapshot.parts.reused");
    include(piece);
    return { part: piece.objectId };
  };
  const root = { ...value } as Record<string, unknown>;
  const partFields: Record<string, Ref> = {};
  for (const field of FIELDS) {
    family = field;
    partFields[field] = part(
      root[field],
      field === "readSet"
        ? "read-set"
        : field === "inventories"
          ? "inventories"
          : field === "resolution" || field === "nativeActionCensus"
            ? "record"
            : "opaque",
    );
    delete root[field];
  }
  // Presized and filled by forEach: Array.from with a map function grows its result as it goes.
  const projectParts = new Array<ProjectAnalysisPartV1>(parts.size);
  let at = 0;
  parts.forEach((piece) => {
    const bytes = encoded.get(piece);
    projectParts[at++] =
      bytes === undefined
        ? piece
        : Object.freeze({ objectId: piece.objectId, byteLength: piece.byteLength, bytes });
  });
  return Object.freeze({
    projectUnit: ENC.encode(JSON.stringify({ ...root, partFields })),
    projectParts: Object.freeze(projectParts),
  });
}

/**
 * Restore from parts. Each part names its id: the snapshot decode verified it, or this process
 * hashed it when encoding, so parts are paired without hashing. Every value returned is freshly
 * parsed here and has no other holder, so the caller may freeze it in place.
 */
export function restoredProjectAnalysisPartsV1(
  projectUnit: Uint8Array,
  projectParts: readonly ProjectAnalysisPartV1[],
): unknown {
  const root = JSON.parse(DEC.decode(projectUnit)) as Record<string, unknown>;
  if (root.partFields === undefined) throw new TypeError("project analysis part index is missing");
  const pieces = new Map<string, ProjectAnalysisPartV1>(
    projectParts.map((part) => [part.objectId, part]),
  );
  const values = new Map<string, unknown>();
  const pending = new Set<string>();
  const read = (ref: Ref): unknown => {
    if (typeof ref !== "object" || ref === null) return ref;
    if (values.has(ref.part)) return values.get(ref.part);
    const bytes = pieces.get(ref.part)?.bytes;
    if (bytes === undefined) throw new TypeError("project analysis part is missing");
    if (pending.has(ref.part)) throw new TypeError("project analysis parts contain a cycle");
    pending.add(ref.part);
    const piece = JSON.parse(DEC.decode(bytes)) as {
      kind: string;
      id: string;
      value: unknown;
      items: Ref[];
      entries: Array<[string, Ref]>;
      children: Array<[string, Ref]>;
    };
    const value =
      piece.kind === "value"
        ? piece.value
        : piece.kind === "array"
          ? piece.items.map(read)
          : piece.kind === "record"
            ? Object.fromEntries(piece.entries.map(([key, ref]) => [key, read(ref)]))
            : piece.kind === "read-set"
              ? {
                  id: piece.id,
                  value: piece.value,
                  children: piece.children.map(([key, ref]) => [key, read(ref)]),
                }
              : (() => {
                  throw new TypeError("project analysis part has an unknown kind");
                })();
    pending.delete(ref.part);
    values.set(ref.part, value);
    return value;
  };
  const { partFields, ...inline } = root;
  return {
    ...inline,
    ...Object.fromEntries(
      FIELDS.map((field) => [field, read((partFields as Record<string, Ref>)[field]!)]),
    ),
  };
}
