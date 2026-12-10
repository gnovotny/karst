/**
 * The host side of `component.extract`'s `typeOf` port: NF paths in the basis map to identifier
 * ranges in the basis text, and the source type lookup types them. The executor holds no language
 * service; the host builds one port per batch from the batch's basis files, the text the operation
 * reads. Ranges are spans normalization issued: a name row for a binder, a member or a prop read's
 * root, else the read's own span where the text there spells the identifier it reads.
 */
import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";
import { SourceTypeProjectV1, type SourceRangeV1 } from "@karst/authoring/source-type-lookup";
import { nodeAtPath, type NormNode } from "@karst/nf-core";
import {
  ClassDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  EnumDecl,
  FuncDecl,
  Ident,
  Member,
  Param,
  PropRead,
} from "@karst/nf-core/nodes";
import {
  authenticatedAuthoredSourceTextOf,
  authenticatedNameRowsOf,
  nfOccurrenceV1,
  type NormFile,
} from "@karst/nf-transform";
import type { NfTypeAnswerV1, NfTypeRequestV1 } from "@karst/nf-transform/nf-operations";

/**
 * A request this port cannot locate in the basis text: a module without text or spans, or a
 * binder or read form it does not map. The port answers it `untyped` `unmapped`, which the
 * executor refuses as `prop-type` naming the prop, so the agent can give the type in `types`.
 */
class UnmappedTypeRequestError extends Error {
  override readonly name = "UnmappedTypeRequestError";
}

const key = (path: readonly number[]): string => path.join(".");

function sourceTextOf(file: NormFile): string {
  const text = authenticatedAuthoredSourceTextOf(file);
  if (text === null)
    throw new UnmappedTypeRequestError(
      `basis module ${file.path} has no authenticated source text`,
    );
  return text;
}

function nodeAt(file: NormFile, path: readonly number[]): NormNode {
  const node = nodeAtPath(file.nf, path);
  if (node === undefined) throw new TypeError(`${file.path} has no node at ${key(path)}`);
  return node;
}

/** The token that spells atom `atom` of the node at `path` (its first token), if one has a row. */
function nameRange(
  file: NormFile,
  path: readonly number[],
  atom: number,
): SourceRangeV1 | undefined {
  const at = key(path);
  const row = authenticatedNameRowsOf(file)?.find(
    (entry) => entry.atom === atom && entry.role === undefined && key(entry.occurrencePath) === at,
  );
  return row === undefined ? undefined : Object.freeze({ start: row.start, end: row.end });
}

const IDENTIFIER_PART = /[\p{ID_Continue}$‌‍]/u;

/** `name` at the start of the node at `path`, when the text there spells it as one identifier. */
function leadingIdentifier(
  file: NormFile,
  path: readonly number[],
  name: string,
): SourceRangeV1 | undefined {
  const span = nfOccurrenceV1(file, path)?.span;
  if (span === undefined) return undefined;
  const text = sourceTextOf(file);
  const end = span.start + name.length;
  return text.startsWith(name, span.start) &&
    end <= span.end &&
    !IDENTIFIER_PART.test(text[end] ?? "")
    ? Object.freeze({ start: span.start, end })
    : undefined;
}

/** The local a read of the binder's prop `root` starts with: a destructured local, a `<For>` item. */
function binderLocal(binder: NormNode, root: string): string | undefined {
  if (ComponentParams.is(binder)) {
    for (let index = 0; index < ComponentParams.bindingCount(binder); index += 1) {
      if (ComponentParams.bindingProp(binder, index) === root)
        return ComponentParams.bindingLocal(binder, index);
    }
    return undefined;
  }
  if (Param.is(binder)) return Param.name(binder);
  if (Ident.is(binder)) return Ident.name(binder);
  return undefined;
}

/**
 * The identifier a use reads. An `Ident` is its own identifier. A `Member` (`props.x`) reads its
 * name. A `PropRead` reads the prop's identifier: after the props local (`props.user.name`), the
 * read's root; when the read starts at a destructured local or a `<For>` item (`user.name`,
 * `item`), that local.
 */
function useRange(file: NormFile, path: readonly number[], binder: NormNode): SourceRangeV1 {
  const node = nodeAt(file, path);
  let range: SourceRangeV1 | undefined;
  if (Ident.is(node)) range = leadingIdentifier(file, path, Ident.name(node));
  else if (Member.is(node)) range = nameRange(file, path, Member.nameAtom(node));
  else if (PropRead.is(node)) {
    range = nameRange(file, path, PropRead.rootAtom(node));
    const local = range === undefined ? binderLocal(binder, PropRead.root(node)) : undefined;
    if (local !== undefined) range = leadingIdentifier(file, path, local);
  }
  if (range === undefined)
    throw new UnmappedTypeRequestError(
      `${file.path}: the ${node.kind} at ${key(path)} reads no identifier the type lookup can type`,
    );
  return range;
}

/** The atom a binder node's name is, for a binder that names one binding. */
function binderNameAtom(node: NormNode): number | undefined {
  if (Ident.is(node)) return Ident.nameAtom(node);
  if (Param.is(node)) return Param.nameAtom(node);
  if (FuncDecl.is(node)) return FuncDecl.nameAtom(node);
  if (ComponentDecl.is(node)) return ComponentDecl.nameAtom(node);
  if (ClassDecl.is(node)) return ClassDecl.nameAtom(node);
  if (EnumDecl.is(node)) return EnumDecl.nameAtom(node);
  if (ComponentPropsParam.is(node)) return ComponentPropsParam.localAtom(node);
  return undefined;
}

/**
 * The ranges whose types decide a `typeOf` request in `file`'s basis text: each use's identifier,
 * or, for a binder without uses, its declaring identifier. Throws `UnmappedTypeRequestError` when
 * the spans do not locate them.
 */
export function nfTypeRangesV1(
  file: NormFile,
  binding: readonly number[],
  uses: readonly (readonly number[])[],
): readonly SourceRangeV1[] {
  const binder = nodeAt(file, binding);
  if (uses.length > 0) return Object.freeze(uses.map((use) => useRange(file, use, binder)));
  const atom = binderNameAtom(binder);
  const range = atom === undefined ? undefined : nameRange(file, binding, atom);
  if (range === undefined)
    throw new UnmappedTypeRequestError(
      `${file.path}: the ${binder.kind} binder at ${key(binding)} names no single binding`,
    );
  return Object.freeze([range]);
}

const TYPE_MODULE = /\.tsx?$/u;

/**
 * The `typeOf` port for one NF batch over its basis `files`. The lookup's project is every
 * basis `.ts`/`.tsx` module's text, built on the first request. A request it cannot map answers
 * `untyped` `unmapped`.
 */
export function sourceTypePortV1(
  files: readonly NormFile[],
  packageTypes: InstalledPackageTypesV1 | undefined,
): (request: NfTypeRequestV1) => NfTypeAnswerV1 {
  const byPath = new Map(files.map((file) => [file.path, file]));
  let project: SourceTypeProjectV1 | undefined;
  return (request) => {
    const file = byPath.get(request.path);
    if (file === undefined)
      throw new TypeError(`type request names ${request.path}, which is not a basis module`);
    let ranges: readonly SourceRangeV1[];
    try {
      ranges = nfTypeRangesV1(file, request.binding, request.uses);
      // Every basis module's text, read once; a module without text maps no request.
      project ??= new SourceTypeProjectV1(
        files
          .filter((module) => TYPE_MODULE.test(module.path) && !module.path.endsWith(".d.ts"))
          .map((module) => [module.path, sourceTextOf(module)] as const),
        packageTypes,
      );
    } catch (error) {
      if (error instanceof UnmappedTypeRequestError) return { kind: "untyped", reason: "unmapped" };
      throw error;
    }
    return project.typeOf({
      path: request.path,
      ranges,
      ...(request.destination === undefined ? {} : { destination: request.destination }),
    });
  };
}
