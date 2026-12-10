import {
  GenMapping,
  addSegment,
  toEncodedMap,
  type EncodedSourceMap,
} from "@jridgewell/gen-mapping";
import {
  TraceMap,
  decodedMappings,
  traceSegment,
  type SourceMapInput,
} from "@jridgewell/trace-mapping";
import { hashCanonicalId } from "@karst/crypto";
import {
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  authenticatedSourceMapOccurrencesOf,
  type NormFile,
} from "@karst/nf-transform";
import type { SlotId } from "@karst/atlas";
import type {
  ClientDebugArtifactV1,
  ClientSourceMapRepairParamsV1,
  ClientSourceMapWarningV1,
  ClientSourceOriginsV1,
} from "./contracts";

type Warn = (warning: ClientSourceMapWarningV1) => void;
type Point = Readonly<{
  source: string;
  line: number;
  column: number;
  name?: string;
  content?: string | null;
}>;
type Row = Readonly<{ offset: number; point: Point | null }>;
const ENC = new TextEncoder();

export function sourceMapWarningV1(
  params: ClientSourceMapRepairParamsV1,
): ClientSourceMapWarningV1 {
  return {
    code: "KST_CLIENT_SOURCE_MAP_PARTIAL",
    fault: "system",
    severity: "warning",
    message: `Authored source mapping unavailable at ${params.stage}: ${params.reason} (${params.path})`,
    params,
    repair: { id: "report-system-fault", params },
  };
}

/** Raw UTF-16 coordinates. CRLF is one line break, without normalizing source bytes. */
export function sourceMapLineStartsV1(text: string): readonly number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) starts.push(i + 1);
  }
  return starts;
}

function position(starts: readonly number[], offset: number) {
  let low = 0,
    high = starts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle;
  }
  return { line: low, column: offset - starts[low]! };
}

function offsetAt(starts: readonly number[], line: number, column: number, length: number): number {
  const start = starts[line];
  if (start === undefined || !Number.isSafeInteger(column) || column < 0)
    throw new Error("invalid map position");
  const offset = start + column;
  if (offset > length || (line + 1 < starts.length && offset >= starts[line + 1]!))
    throw new Error("invalid map column");
  return offset;
}

function readMap(map: unknown): TraceMap {
  if (map === null || map === undefined)
    return new TraceMap({ version: 3, sources: [], names: [], mappings: "" });
  const trace = new TraceMap(map as SourceMapInput);
  if (trace.version !== 3) throw new Error("invalid map version");
  return trace;
}

function pointOf(trace: TraceMap, segment: readonly number[]): Point | null {
  if (segment.length === 1) return null;
  const source = trace.resolvedSources[segment[1]!];
  const line = segment[2]!,
    column = segment[3]!;
  if (
    (segment.length !== 4 && segment.length !== 5) ||
    typeof source !== "string" ||
    !Number.isSafeInteger(line) ||
    line < 0 ||
    !Number.isSafeInteger(column) ||
    column < 0 ||
    (segment.length === 5 && typeof trace.names[segment[4]!] !== "string")
  )
    throw new Error("invalid map segment");
  return {
    source,
    line,
    column,
    name: segment.length === 5 ? trace.names[segment[4]!]! : undefined,
    content: trace.sourcesContent?.[segment[1]!],
  };
}

function rowsOf(code: string, trace: TraceMap): Row[] {
  const starts = sourceMapLineStartsV1(code);
  const rows: Row[] = [];
  for (const [line, segments] of decodedMappings(trace).entries()) {
    for (const segment of segments)
      rows.push({
        offset: offsetAt(starts, line, segment[0], code.length),
        point: pointOf(trace, segment),
      });
  }
  return rows;
}

function pointAt(trace: TraceMap, starts: readonly number[], offset: number): Point | null {
  const pos = position(starts, offset);
  const segment = traceSegment(trace, pos.line, pos.column);
  return segment === null ? null : pointOf(trace, segment);
}

function encodeRows(code: string, rows: readonly Row[]): EncodedSourceMap {
  const out = new GenMapping();
  const starts = sourceMapLineStartsV1(code);
  for (const row of rows) {
    const p = position(starts, row.offset);
    const origin = row.point;
    if (origin === null) addSegment(out, p.line, p.column);
    else if (origin.name === undefined)
      addSegment(
        out,
        p.line,
        p.column,
        origin.source,
        origin.line,
        origin.column,
        null,
        origin.content,
      );
    else
      addSegment(
        out,
        p.line,
        p.column,
        origin.source,
        origin.line,
        origin.column,
        origin.name,
        origin.content,
      );
  }
  return toEncodedMap(out);
}

export function canonicalSourceKeyV1(slot: string): string {
  return `host-input:${encodeURIComponent(slot)}`;
}

export interface SourceMapPlacementV1 {
  readonly isolatedStart: number;
  readonly isolatedEnd: number;
  readonly finalStart: number;
}

export interface SourceMapFragmentV1 {
  readonly code: string;
  readonly map: unknown;
  readonly placements: readonly SourceMapPlacementV1[];
}

function mergeSourceMapRowsV1(
  finalCode: string,
  fragments: readonly SourceMapFragmentV1[],
  warn?: Warn,
): Row[] {
  const entries = new Map<number, { point: Point | null; priority: number }>();
  const set = (offset: number, point: Point | null, priority: number) => {
    const previous = entries.get(offset);
    if (previous !== undefined && previous.priority > priority) return;
    if (
      previous !== undefined &&
      previous.priority === priority &&
      JSON.stringify(previous.point) !== JSON.stringify(point)
    ) {
      warn?.(
        sourceMapWarningV1({ stage: "merge", path: "<module>", reason: "conflicting-origin" }),
      );
      entries.set(offset, { point: null, priority });
    } else entries.set(offset, { point, priority });
  };
  for (const fragment of fragments) {
    if (fragment.placements.length === 0) continue;
    try {
      const trace = readMap(fragment.map);
      const rows = rowsOf(fragment.code, trace);
      const starts = sourceMapLineStartsV1(fragment.code);
      for (const p of fragment.placements) {
        if (
          p.isolatedStart < 0 ||
          p.isolatedEnd < p.isolatedStart ||
          p.isolatedEnd > fragment.code.length ||
          p.finalStart < 0 ||
          p.finalStart + p.isolatedEnd - p.isolatedStart > finalCode.length
        )
          throw new Error("invalid placement");
        if (p.isolatedStart === p.isolatedEnd) continue;
        set(p.finalStart, pointAt(trace, starts, p.isolatedStart), 1);
        // Search each sorted row range independently; retained placements may overlap.
        let low = 0,
          high = rows.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (rows[middle]!.offset < p.isolatedStart) low = middle + 1;
          else high = middle;
        }
        for (let index = low; index < rows.length && rows[index]!.offset < p.isolatedEnd; index++) {
          const row = rows[index]!;
          set(p.finalStart + row.offset - p.isolatedStart, row.point, 2);
        }
        set(p.finalStart + p.isolatedEnd - p.isolatedStart, null, 0);
      }
    } catch {
      warn?.(sourceMapWarningV1({ stage: "merge", path: "<module>", reason: "invalid-map" }));
      for (const p of fragment.placements) {
        if (p.finalStart >= 0 && p.finalStart < finalCode.length) set(p.finalStart, null, 3);
      }
    }
  }
  return [...entries]
    .sort(([a], [b]) => a - b)
    .map(([offset, value]) => ({ offset, point: value.point }));
}

/** Move only retained half-open fragments. Boundaries explicitly stop inherited mappings. */
export function mergeSourceMapFragmentsV1(
  finalCode: string,
  fragments: readonly SourceMapFragmentV1[],
  warn?: Warn,
): EncodedSourceMap {
  return encodeRows(finalCode, mergeSourceMapRowsV1(finalCode, fragments, warn));
}

export interface SourceMapEditV1 {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly origin?: "start" | "unmapped";
  readonly fragments?: readonly Readonly<{ start: number; end: number; offset: number }>[];
}

/** Text edits preserve untouched segments; rewritten tokens map to their start, never interpolate. */
export function applySourceMapEditsV1(
  code: string,
  map: unknown,
  edits: readonly SourceMapEditV1[],
  warn?: Warn,
): { code: string; map: unknown } {
  if (edits.length === 0) return { code, map };
  const ordered = [...edits].sort((a, b) => a.start - b.start);
  let next = "",
    cursor = 0;
  const placements: SourceMapPlacementV1[] = [];
  const replacements: { start: number; end: number; old: number; origin: boolean }[] = [];
  for (const edit of ordered) {
    if (edit.start < cursor || edit.end < edit.start || edit.end > code.length)
      throw new Error("overlapping source map edits");
    placements.push({ isolatedStart: cursor, isolatedEnd: edit.start, finalStart: next.length });
    next += code.slice(cursor, edit.start);
    const start = next.length;
    next += edit.text;
    replacements.push({
      start,
      end: next.length,
      old: edit.start,
      origin: edit.origin !== "unmapped",
    });
    for (const fragment of edit.fragments ?? []) {
      if (
        fragment.start < edit.start ||
        fragment.end > edit.end ||
        fragment.offset < 0 ||
        fragment.offset + fragment.end - fragment.start > edit.text.length
      )
        throw new Error("invalid edit fragment");
      placements.push({
        isolatedStart: fragment.start,
        isolatedEnd: fragment.end,
        finalStart: start + fragment.offset,
      });
    }
    cursor = edit.end;
  }
  placements.push({ isolatedStart: cursor, isolatedEnd: code.length, finalStart: next.length });
  next += code.slice(cursor);
  const rows = new Map(
    mergeSourceMapRowsV1(next, [{ code, map, placements }], warn).map((row) => [
      row.offset,
      row.point,
    ]),
  );
  try {
    const trace = readMap(map),
      starts = sourceMapLineStartsV1(code);
    for (const replacement of replacements) {
      if (replacement.start === replacement.end) continue;
      if (
        !rows.has(replacement.start) ||
        !placements.some(
          (p) => p.finalStart === replacement.start && p.isolatedStart < p.isolatedEnd,
        )
      ) {
        rows.set(
          replacement.start,
          replacement.origin ? pointAt(trace, starts, replacement.old) : null,
        );
      }
    }
  } catch {
    warn?.(sourceMapWarningV1({ stage: "transform", path: "<module>", reason: "invalid-map" }));
  }
  return {
    code: next,
    map: encodeRows(
      next,
      [...rows].sort(([a], [b]) => a - b).map(([offset, point]) => ({ offset, point })),
    ),
  };
}

const ORIGIN_MAPS = new WeakMap<
  ClientSourceOriginsV1,
  { map: EncodedSourceMap; warnings: readonly ClientSourceMapWarningV1[] }
>();

/** Nested occurrence ranges select the narrowest active origin; generated ranges always win. */
export function canonicalInputSourceMapV1(
  origins: ClientSourceOriginsV1,
  warn?: Warn,
): EncodedSourceMap {
  const cached = ORIGIN_MAPS.get(origins);
  if (cached !== undefined) {
    cached.warnings.forEach((warning) => warn?.(warning));
    return cached.map;
  }
  const warnings: ClientSourceMapWarningV1[] = [];
  const report: Warn = (warning) => {
    warnings.push(warning);
    warn?.(warning);
  };
  type Span = ClientSourceOriginsV1["spans"][number];
  const starts = new Map<number, Span[]>(),
    ends = new Map<number, Span[]>();
  const boundaries = new Set(sourceMapLineStartsV1(origins.canonicalSource));
  const validSpans = origins.spans.filter((span) => {
    const valid =
      [span.generatedStart, span.generatedEnd, span.authoredStart, span.authoredEnd].every(
        Number.isSafeInteger,
      ) &&
      span.generatedStart >= 0 &&
      span.generatedEnd > span.generatedStart &&
      span.generatedEnd <= origins.canonicalSource.length &&
      span.authoredStart >= 0 &&
      span.authoredEnd >= span.authoredStart &&
      span.authoredEnd <= origins.source.text.length;
    if (!valid)
      report(
        sourceMapWarningV1({ stage: "origins", path: origins.source.path, reason: "invalid-span" }),
      );
    return valid;
  });
  for (const span of validSpans) {
    starts.set(span.generatedStart, [...(starts.get(span.generatedStart) ?? []), span]);
    ends.set(span.generatedEnd, [...(ends.get(span.generatedEnd) ?? []), span]);
    boundaries.add(span.generatedStart);
    boundaries.add(span.generatedEnd);
  }
  for (const range of origins.generatedRanges) {
    boundaries.add(range.start);
    boundaries.add(range.end);
  }
  const sourceLines = sourceMapLineStartsV1(origins.source.text);
  const active = new Set<Span>();
  const rows: Row[] = [];
  for (const offset of [...boundaries].sort((a, b) => a - b)) {
    if (offset < 0 || offset > origins.canonicalSource.length) continue;
    for (const span of ends.get(offset) ?? []) active.delete(span);
    for (const span of starts.get(offset) ?? []) active.add(span);
    const ranked = [...active].sort(
      (a, b) => a.generatedEnd - a.generatedStart - (b.generatedEnd - b.generatedStart),
    );
    const span = ranked[0];
    if (
      span === undefined ||
      origins.generatedRanges.some((range) => range.start <= offset && offset < range.end)
    ) {
      rows.push({ offset, point: null });
      continue;
    }
    const ambiguous = ranked.some(
      (other) =>
        other !== span &&
        other.generatedEnd - other.generatedStart === span.generatedEnd - span.generatedStart &&
        other.authoredStart !== span.authoredStart,
    );
    if (ambiguous) {
      report(
        sourceMapWarningV1({
          stage: "origins",
          path: origins.source.path,
          reason: "conflicting-origin",
        }),
      );
      rows.push({ offset, point: null });
      continue;
    }
    const pos = position(sourceLines, span.authoredStart);
    rows.push({ offset, point: { source: origins.source.path, ...pos } });
  }
  const map = encodeRows(origins.canonicalSource, rows);
  ORIGIN_MAPS.set(origins, { map, warnings });
  return map;
}

/** Relay explicit Babel projection origins. Synthetic source identities cannot borrow locations. */
export function projectSourceOrigins(
  origins: ClientSourceOriginsV1,
  projectionMap: unknown,
  projectedSource: string,
  warn?: Warn,
): ClientSourceOriginsV1 {
  const warnings = [...(origins.warnings ?? [])];
  const report: Warn = (warning) => {
    warnings.push(warning);
    warn?.(warning);
  };
  const spans: ClientSourceOriginsV1["spans"][number][] = [],
    generatedRanges: { start: number; end: number }[] = [];
  try {
    const trace = readMap(projectionMap),
      canonical = readMap(canonicalInputSourceMapV1(origins, report));
    const rows = rowsOf(projectedSource, trace);
    const canonicalLines = sourceMapLineStartsV1(origins.canonicalSource),
      authoredLines = sourceMapLineStartsV1(origins.source.text);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!,
        end = rows[i + 1]?.offset ?? projectedSource.length;
      if (end <= row.offset) continue;
      const point = row.point;
      if (
        point === null ||
        point.source === "host-generated" ||
        point.content !== origins.canonicalSource
      ) {
        generatedRanges.push({ start: row.offset, end });
        continue;
      }
      const oldOffset = offsetAt(
        canonicalLines,
        point.line,
        point.column,
        origins.canonicalSource.length,
      );
      const authored = pointAt(canonical, canonicalLines, oldOffset);
      if (authored === null) {
        generatedRanges.push({ start: row.offset, end });
        continue;
      }
      const authoredStart = offsetAt(
        authoredLines,
        authored.line,
        authored.column,
        origins.source.text.length,
      );
      const occurrence = origins.spans
        .filter(
          (span) =>
            span.generatedStart <= oldOffset &&
            oldOffset < span.generatedEnd &&
            span.authoredStart === authoredStart,
        )
        .sort((a, b) => a.generatedEnd - a.generatedStart - (b.generatedEnd - b.generatedStart))[0];
      if (occurrence === undefined) {
        report(
          sourceMapWarningV1({
            stage: "projection",
            path: origins.source.path,
            reason: "missing-origin",
          }),
        );
        generatedRanges.push({ start: row.offset, end });
        continue;
      }
      spans.push({
        generatedStart: row.offset,
        generatedEnd: end,
        authoredStart,
        authoredEnd: occurrence.authoredEnd,
        occurrencePath: occurrence.occurrencePath,
      });
    }
  } catch {
    report(
      sourceMapWarningV1({ stage: "projection", path: origins.source.path, reason: "invalid-map" }),
    );
    spans.length = 0;
    generatedRanges.length = 0;
  }
  return Object.freeze({
    canonicalSource: projectedSource,
    source: origins.source,
    warnings: Object.freeze(warnings),
    spans: Object.freeze(spans.map((row) => Object.freeze(row))),
    generatedRanges: Object.freeze(generatedRanges.map((row) => Object.freeze(row))),
  });
}

/** The caller has proved unchanged executable NF; only current parser-issued coordinates move. */
export function rebindClientSourceOriginsV1(
  file: NormFile,
  origins: ReadonlyMap<SlotId, ClientSourceOriginsV1>,
): ReadonlyMap<SlotId, ClientSourceOriginsV1> {
  const text = authenticatedAuthoredSourceTextOf(file);
  const comments = authenticatedSourceCommentsOf(file);
  const occurrences = authenticatedSourceMapOccurrencesOf(file);
  const byPath = new Map(
    (occurrences ?? []).map((row) => [
      `root${row.occurrencePath.map((part) => `.${part}`).join("")}`,
      row,
    ]),
  );
  const source =
    text === null || comments === null
      ? undefined
      : Object.freeze({
          path: file.path,
          text,
          fingerprint: comments.sourceFingerprint,
        });
  const result = new Map(origins);
  for (const [slot, origin] of origins) {
    if (origin.source.path !== file.path) continue;
    const warnings = [...(origin.warnings ?? [])];
    const spans: ClientSourceOriginsV1["spans"][number][] = [];
    for (const span of origin.spans) {
      const current = source === undefined ? undefined : byPath.get(span.occurrencePath);
      if (current === undefined) {
        warnings.push(
          sourceMapWarningV1({ stage: "origins", path: file.path, reason: "missing-origin" }),
        );
      } else
        spans.push(
          Object.freeze({ ...span, authoredStart: current.start, authoredEnd: current.end }),
        );
    }
    result.set(
      slot,
      Object.freeze({
        ...origin,
        source: source ?? origin.source,
        spans: Object.freeze(spans),
        warnings: Object.freeze(warnings),
      }),
    );
  }
  return result;
}

const SOURCE_ARTIFACTS = new WeakMap<
  ClientSourceOriginsV1["source"],
  {
    hash: string;
    bytes: Uint8Array;
    descriptors: Map<string, ClientDebugArtifactV1>;
  }
>();

function sourceArtifact(source: ClientSourceOriginsV1["source"]) {
  let result = SOURCE_ARTIFACTS.get(source);
  if (result === undefined) {
    const bytes = ENC.encode(source.text);
    result = { hash: hashCanonicalId("b3:", bytes), bytes, descriptors: new Map() };
    SOURCE_ARTIFACTS.set(source, result);
  }
  return result;
}

// Keep the descriptor getter outside the binding invocation. A getter created in its loop
// shares the context captured by the row mapper and retains every decoded origin map.
function sourceDescriptor(url: string, hash: string, bytes: Uint8Array): ClientDebugArtifactV1 {
  return Object.freeze({
    kind: "source",
    url,
    hash,
    get bytes() {
      return Uint8Array.from(bytes);
    },
  });
}

export interface BoundSourceMapV1 {
  readonly map: EncodedSourceMap;
  readonly sources: readonly ClientDebugArtifactV1[];
  readonly warnings: readonly ClientSourceMapWarningV1[];
}

/** Bind reusable canonical maps to this revision's exact source snapshots, by input identity. */
export async function bindSourceMapOriginsV1(
  code: string,
  map: unknown,
  origins: ReadonlyMap<SlotId, ClientSourceOriginsV1>,
  projectId: string,
  warn?: Warn,
  generatedSourceSlots?: ReadonlySet<SlotId>,
): Promise<BoundSourceMapV1> {
  const warnings: ClientSourceMapWarningV1[] = [];
  const report: Warn = (warning) => {
    if (warnings.some((old) => JSON.stringify(old.params) === JSON.stringify(warning.params)))
      return;
    warnings.push(warning);
    warn?.(warning);
  };
  const generatedKeys = new Set([...(generatedSourceSlots ?? [])].map(canonicalSourceKeyV1));
  const sources = new Map<string, ClientDebugArtifactV1>();
  const byKey = new Map([...origins].map(([slot, value]) => [canonicalSourceKeyV1(slot), value]));
  const bindings = new Map<
    string,
    { origins: ClientSourceOriginsV1; map: TraceMap; lines: readonly number[]; relative: string }
  >();
  try {
    const trace = readMap(map),
      rows = rowsOf(code, trace);
    const usedKeys = new Set(rows.flatMap((row) => (row.point === null ? [] : [row.point.source])));
    const snapshots = new Map<string, ClientSourceOriginsV1["source"]>();
    const conflicts = new Set<string>();
    for (const key of usedKeys) {
      const source = byKey.get(key)?.source;
      if (source === undefined) continue;
      const previous = snapshots.get(source.path);
      if (
        previous !== undefined &&
        (previous.fingerprint !== source.fingerprint || previous.text !== source.text)
      )
        conflicts.add(source.path);
      snapshots.set(source.path, source);
    }
    for (const source of usedKeys) {
      const origin = byKey.get(source);
      for (const warning of origin?.warnings ?? []) report(warning);
      if (origin === undefined) {
        if (source !== "host-generated" && !generatedKeys.has(source))
          report(sourceMapWarningV1({ stage: "binding", path: source, reason: "missing-origin" }));
        continue;
      }
      if (conflicts.has(origin.source.path)) {
        report(
          sourceMapWarningV1({
            stage: "binding",
            path: origin.source.path,
            reason: "conflicting-origin",
          }),
        );
        continue;
      }
      const canonicalText = trace.sourcesContent?.[trace.resolvedSources.indexOf(source)];
      if (canonicalText !== origin.canonicalSource) {
        report(
          sourceMapWarningV1({
            stage: "binding",
            path: origin.source.path,
            reason: "canonical-mismatch",
          }),
        );
        continue;
      }
      const artifact = sourceArtifact(origin.source);
      const relative = `./sources/${artifact.hash.replace(":", "-")}/${origin.source.path.split("/").map(encodeURIComponent).join("/")}`;
      const url = `/m/debug/p-${encodeURIComponent(projectId)}/${relative.slice(2)}`;
      let descriptor = artifact.descriptors.get(url);
      if (descriptor === undefined) {
        descriptor = sourceDescriptor(url, artifact.hash, artifact.bytes);
        artifact.descriptors.set(url, descriptor);
      }
      sources.set(url, descriptor);
      bindings.set(source, {
        origins: origin,
        map: readMap(canonicalInputSourceMapV1(origin, report)),
        lines: sourceMapLineStartsV1(origin.canonicalSource),
        relative,
      });
    }
    const bound = rows.map((row) => {
      const p = row.point,
        binding = p === null ? undefined : bindings.get(p.source);
      if (p === null || binding === undefined) return { offset: row.offset, point: null };
      const offset = offsetAt(
        binding.lines,
        p.line,
        p.column,
        binding.origins.canonicalSource.length,
      );
      const authored = pointAt(binding.map, binding.lines, offset);
      return {
        offset: row.offset,
        point: authored === null ? null : { ...authored, source: binding.relative, name: p.name },
      };
    });
    return { map: encodeRows(code, bound), sources: [...sources.values()], warnings };
  } catch {
    report(sourceMapWarningV1({ stage: "binding", path: "<module>", reason: "invalid-map" }));
    return { map: toEncodedMap(new GenMapping()), sources: [], warnings };
  }
}

/** Map hash has no dependency on the JavaScript hash; caller hashes the completed code once. */
export async function materializeSourceMapDebugArtifactsV1(
  projectId: string,
  code: string,
  bound: BoundSourceMapV1,
) {
  const { sourcesContent: _content, file: _file, sourceRoot: _root, ...external } = bound.map;
  const map = ENC.encode(JSON.stringify(external));
  const hash = hashCanonicalId("b3:", map);
  const relative = `./debug/p-${encodeURIComponent(projectId)}/${hash.replace(":", "-")}.map`;
  const artifact: ClientDebugArtifactV1 = Object.freeze({
    kind: "source-map",
    url: `/m/${relative.slice(2)}`,
    hash,
    get bytes() {
      return Uint8Array.from(map);
    },
  });
  return {
    code: `${code}\n//# sourceMappingURL=${relative}\n`,
    get map() {
      return Uint8Array.from(map);
    },
    debugArtifacts: Object.freeze([...bound.sources, artifact]),
    sourceMapWarnings: bound.warnings,
  };
}
