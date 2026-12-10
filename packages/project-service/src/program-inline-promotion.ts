/** Application-source projection of the program inline-server linked view. */
import { programInlineServerView } from "@karst/nf-interpreter";
import { printProject, type NormFile, type NormProject } from "@karst/nf-transform";
import {
  forEachRuntimeChild,
  programInlineServerBindingName,
  projectPathSet,
  type NfDiagnostic,
  type NormNode,
} from "@karst/nf-core";
import { InlineServerFunction } from "@karst/nf-core/nodes";

type Hoisted =
  | {
      readonly ok: true;
      readonly expected: readonly NormFile[];
      /** Each file's source by its retained path, and where its directive prologue ends. */
      readonly sources: ReadonlyMap<
        string,
        { readonly source: string; readonly prologueEnd: number }
      >;
    }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] }
  | { readonly ok: false; readonly modulePath: string };

/** What the canonical print writes between an inline function's parameters and its body. */
const ARROW = " => ";
const ASYNC = "async ";

/**
 * The linked view supplies the exact names and server declarations, and is the
 * expected normalization of the promoted source. Each file is printed at its path in `moved`,
 * its imports spelled against `knownPaths`. Source edits use the canonical print's
 * occurrence spans (each site and its body), so comments and type syntax survive moving bodies;
 * they follow the directive prologue, whose end the print reports.
 * Retained files are never changed.
 */
export function hoistProgramInlineFunctions(
  project: NormProject,
  files: readonly NormFile[],
  moved: ReadonlyMap<string, string> = new Map(),
  knownPaths = projectPathSet(project.files),
): Hoisted {
  const paths = new Set(files.map((file) => file.path));
  const view = programInlineServerView(
    files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
    paths,
  );
  if (!view.ok) return view;
  const namesByPath = new Map<string, Map<string, string>>();
  const asyncSites = new Set<string>();
  for (const file of files) {
    const names = new Map<string, string>();
    const visit = (node: NormNode): void => {
      if (InlineServerFunction.is(node)) {
        names.set(node.id, programInlineServerBindingName(node.id));
        if (InlineServerFunction.async(node)) asyncSites.add(node.id);
      }
      forEachRuntimeChild(node, visit);
    };
    visit(file.nf);
    if (names.size > 0) namesByPath.set(file.path, names);
  }
  const viewed = new Map(view.files.map((file) => [file.path, file.module]));
  const expected = files.map((file) =>
    namesByPath.has(file.path) ? { ...file, nf: viewed.get(file.path)! } : file,
  );
  const sources = new Map<string, { source: string; prologueEnd: number }>();
  let mismatch: string | undefined;
  printProject(
    { ...project, files },
    knownPaths,
    (file, text, spans, metadata) => {
      const { prologueEnd } = metadata;
      const names = namesByPath.get(file.path);
      if (names === undefined) {
        sources.set(file.path, { source: text, prologueEnd });
        return;
      }
      const byPath = new Map(spans.map((span) => [span.occurrencePath, span]));
      const occurrences = spans
        .filter((span) => names.has(span.id))
        .sort(
          (left, right) => left.startOffset - right.startOffset || right.endOffset - left.endOffset,
        );
      const first = new Map<string, (typeof occurrences)[number]>();
      for (const span of occurrences) if (!first.has(span.id)) first.set(span.id, span);
      if (first.size !== names.size) {
        mismatch = file.path;
        return;
      }
      const replacement = (span: (typeof occurrences)[number]): string => {
        // Identical sites share one declaration. Keep every duplicate site's
        // own notes at its reference rather than dropping them with its body.
        const comments =
          first.get(span.id) === span
            ? []
            : (metadata.comments?.rows ?? [])
                .filter((row) => row.start >= span.startOffset && row.end <= span.endOffset)
                .map((row) => row.text);
        return `${comments.length === 0 ? "" : `${comments.join("\n")}\n`}${names.get(span.id)!}`;
      };
      const range = (start: number, end: number): string => {
        let cursor = start;
        let out = "";
        for (const span of occurrences) {
          if (span.startOffset < cursor || span.endOffset > end) continue;
          out += text.slice(cursor, span.startOffset) + replacement(span);
          cursor = span.endOffset;
        }
        return out + text.slice(cursor, end);
      };
      const functions: string[] = [];
      for (const [id, span] of [...first].sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      )) {
        // The print writes `[async ]<signature> => {body}`, the body's span starting at `{`.
        const body = byPath.get(`${span.occurrencePath}.${InlineServerFunction.slots.body}`);
        const isAsync = asyncSites.has(id);
        const start = span.startOffset + (isAsync ? ASYNC.length : 0);
        const arrow = body === undefined ? -1 : body.startOffset - ARROW.length;
        if (
          body === undefined ||
          arrow < start ||
          text.slice(arrow, body.startOffset) !== ARROW ||
          (isAsync && !text.startsWith(ASYNC, span.startOffset))
        ) {
          mismatch = file.path;
          return;
        }
        functions.push(
          `${isAsync ? ASYNC : ""}function ${names.get(id)!}${range(start, arrow).trim()}${range(body.startOffset - 1, span.endOffset)}`,
        );
      }
      sources.set(file.path, {
        source: `${range(0, text.length)}\n${functions.join("\n\n")}\n`,
        prologueEnd,
      });
    },
    moved,
  );
  return mismatch === undefined
    ? { ok: true, expected, sources }
    : { ok: false, modulePath: mismatch };
}
