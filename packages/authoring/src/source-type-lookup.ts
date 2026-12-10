/**
 * Source type lookup: the checker's type of identifiers
 * in project module text, printed with where each name it references can be imported from.
 * `component.extract` types its props with it through the NF executor's `typeOf` port, and a
 * streamed preview fills an unmounted component's props with empty values from it
 * (`emptyPropsOf`).
 *
 * One process-wide TypeScript 6 language service is shared by every project value: a query
 * installs its project's files and the service reuses the parsed and bound library and every
 * unchanged module from the previous query. The ES and DOM libraries are loaded, so installed
 * Solid JSX results retain their actual types. The first program pays their cost once per
 * process. Reference analysis (`semantic/references.ts`) installs its projects into the same
 * service.
 *
 * With {@link InstalledPackageTypesV1}, Solid imports also resolve to the project's installed
 * declarations, so a value typed by Solid (a `For` child's item accessor) has its real type
 * instead of `any`. Other packages still resolve to nothing.
 */
import { base64Of, sha256 } from "@karst/crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname } from "node:path";
import ts from "@typescript/typescript6";
import { isProjectSpecifier, resolveProjectSpecifier } from "@karst/nf-core";
import type { NfTypeAnswerV1 } from "@karst/nf-transform/nf-operations";
import type { InstalledPackageTypesV1 } from "./installed-package-types.js";

/** Where a named type in a printed type can be imported from. */
export type SourceTypeOriginV1 =
  | { readonly kind: "project"; readonly path: string; readonly exported: boolean }
  | { readonly kind: "package"; readonly specifier: string }
  | { readonly kind: "lib" }
  | { readonly kind: "unknown" };

/**
 * A checker type: its printed form, whether that form has an `any` anywhere in it (`any[]`,
 * `{ a: any }`), and each name the printed form references, with where that name can be
 * imported from.
 */
export interface SourceTypeV1 {
  readonly text: string;
  readonly any: boolean;
  readonly names: readonly { readonly name: string; readonly source: SourceTypeOriginV1 }[];
}

/** `[start, end)` of one identifier in a module's text. */
export interface SourceRangeV1 {
  readonly start: number;
  readonly end: number;
}

/**
 * A `typeOf` request in source ranges, all in the module at `path`: a capture's uses, or its
 * binder when it has none.
 */
export interface SourceTypeRequestV1 {
  readonly path: string;
  readonly ranges: readonly SourceRangeV1[];
  /** The module the type is written in, which names its own module-scope types without an export. */
  readonly destination?: string;
}

// ---- installed package declarations -------------------------------------------------------

/** The packages a project module imports types from: the public Solid entries. */
const TYPED_PACKAGES: readonly string[] = Object.freeze([
  "solid-js",
  "@solidjs/web",
  "@solidjs/router",
]);

/** One identity's installed reads; replaced when the identity changes. */
interface PackageReadsV1 {
  readonly identity: string;
  readonly texts: Map<string, string | undefined>;
  readonly directories: Map<string, boolean>;
  readonly realpaths: Map<string, string>;
}

let packageReads: PackageReadsV1 | undefined;

function readsFor(identity: string): PackageReadsV1 {
  if (packageReads?.identity !== identity) {
    packageReads = { identity, texts: new Map(), directories: new Map(), realpaths: new Map() };
  }
  return packageReads;
}

/** Only installed files are read from disk: project modules are virtual. */
const isInstalledPath = (path: string): boolean =>
  path.startsWith("/") &&
  !path.startsWith(SOURCE_TYPE_ROOT) &&
  path.includes("/node_modules/") &&
  !path.includes("/../");

/** An absent path; any other failure of an installed read is a fault, not an absent file. */
function absentPath(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function packageText(files: SourceTypeFilesV1, fileName: string): string | undefined {
  if (files.packageIdentity === "" || !isInstalledPath(fileName)) return undefined;
  const reads = readsFor(files.packageIdentity);
  if (!reads.texts.has(fileName)) {
    let text: string | undefined;
    try {
      text = readFileSync(fileName, "utf8");
    } catch (error) {
      if (!absentPath(error)) throw error;
      text = undefined;
    }
    reads.texts.set(fileName, text);
  }
  return reads.texts.get(fileName);
}

function packageDirectoryExists(files: SourceTypeFilesV1, directory: string): boolean {
  const path = directory.endsWith("/") ? directory.slice(0, -1) : directory;
  if (
    files.packageIdentity === "" ||
    !path.startsWith("/") ||
    path.startsWith(SOURCE_TYPE_ROOT.slice(0, -1))
  )
    return false;
  const reads = readsFor(files.packageIdentity);
  let exists = reads.directories.get(path);
  if (exists === undefined) {
    try {
      exists = statSync(path).isDirectory();
    } catch (error) {
      if (!absentPath(error)) throw error;
      exists = false;
    }
    reads.directories.set(path, exists);
  }
  return exists;
}

function packageRealpath(files: SourceTypeFilesV1, path: string): string {
  if (files.packageIdentity === "" || !isInstalledPath(path)) return path;
  const reads = readsFor(files.packageIdentity);
  let real = reads.realpaths.get(path);
  if (real === undefined) {
    try {
      real = realpathSync(path);
    } catch (error) {
      if (!absentPath(error)) throw error;
      real = path;
    }
    reads.realpaths.set(path, real);
  }
  return real;
}

/** The package a bare specifier names, e.g. `@solidjs/web` for `@solidjs/web/jsx-runtime`. */
function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/**
 * Resolve a package specifier over the installed tree. A project module
 * reaches only the typed packages, resolved from the project root; a package
 * file resolves as Node would from its own real location.
 */
function resolvePackageModule(
  specifier: string,
  containingFile: string,
  files: SourceTypeFilesV1,
): ts.ResolvedModuleFull | undefined {
  if (files.packageRoot === undefined) return undefined;
  const packageHost: ts.ModuleResolutionHost = {
    fileExists: (fileName) => packageText(files, fileName) !== undefined,
    readFile: (fileName) => packageText(files, fileName),
    directoryExists: (directory) => packageDirectoryExists(files, directory),
    realpath: (path) => packageRealpath(files, path),
    getCurrentDirectory: () => SOURCE_TYPE_ROOT,
  };
  let from = containingFile;
  if (containingFile.startsWith(SOURCE_TYPE_ROOT)) {
    if (!TYPED_PACKAGES.includes(packageNameOf(specifier))) return undefined;
    from = `${files.packageRoot.endsWith("/") ? files.packageRoot : `${files.packageRoot}/`}__karst_semantic__.ts`;
  }
  return ts.resolveModuleName(specifier, from, compilerOptions(), packageHost).resolvedModule;
}

// ---- the shared language service --------------------------------------------------------

/** Virtual root of project modules; nothing on disk lives here. */
export const SOURCE_TYPE_ROOT = "/__karst_project__/";
// Built on first use: TypeScript loads on first property access (release deferred binding), and
// this module is in the static graph of processes that never look types up.
/** The source file a synthesized type node prints against: it owns no text and no comments. */
let emptySourceFile: ts.SourceFile | undefined;
const printedSourceFile = (): ts.SourceFile =>
  (emptySourceFile ??= ts.createSourceFile(
    "printed.ts",
    "",
    ts.ScriptTarget.ES2022,
    false,
    ts.ScriptKind.TS,
  ));
let options: ts.CompilerOptions | undefined;
const compilerOptions = (): ts.CompilerOptions =>
  (options ??= {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    allowImportingTsExtensions: true,
    jsx: ts.JsxEmit.Preserve,
    jsxImportSource: "@solidjs/web",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
  });

let libraryDirectoryPath: string | undefined;
const libraryDirectory = (): string =>
  (libraryDirectoryPath ??= `${dirname(ts.getDefaultLibFilePath(compilerOptions()))}/`);
const libraryText = new Map<string, string | undefined>();

function readLibrary(fileName: string): string | undefined {
  if (!fileName.startsWith(libraryDirectory()) || fileName.includes("/..")) return undefined;
  if (!libraryText.has(fileName)) {
    let text: string | undefined;
    try {
      text = readFileSync(fileName, "utf8");
    } catch {
      text = undefined;
    }
    libraryText.set(fileName, text);
  }
  return libraryText.get(fileName);
}

/** The project modules one program is built from; built by {@link sourceTypeFilesV1}. */
export interface SourceTypeFilesV1 {
  readonly id: number;
  /** Project-relative module paths. */
  readonly paths: ReadonlySet<string>;
  readonly fileNames: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
  readonly versions: ReadonlyMap<string, string>;
  readonly directories: ReadonlySet<string>;
  /** The directory holding `node_modules`; absent without package types. */
  readonly packageRoot: string | undefined;
  readonly packageIdentity: string;
}

let installed: SourceTypeFilesV1 | undefined;
let service: ts.LanguageService | undefined;
let nextProjectId = 0;

function current(): SourceTypeFilesV1 {
  if (installed === undefined) throw new TypeError("source type service has no installed project");
  return installed;
}

const host: ts.LanguageServiceHost = {
  getCompilationSettings: compilerOptions,
  getProjectVersion: () => String(current().id),
  getScriptFileNames: () => {
    const files = current();
    // JSX-only modules reach jsx-runtime, whose Element belongs to the JSX namespace.
    // Load its public entry too, so that namespace has a proven type-import origin.
    const jsxEntry = resolvePackageModule(
      "@solidjs/web",
      `${SOURCE_TYPE_ROOT}__karst_semantic__.ts`,
      files,
    );
    return [...files.fileNames, ...(jsxEntry === undefined ? [] : [jsxEntry.resolvedFileName])];
  },
  getScriptVersion: (fileName) =>
    current().versions.get(fileName) ??
    (readLibrary(fileName) !== undefined
      ? "lib"
      : packageText(current(), fileName) !== undefined
        ? `package\0${current().packageIdentity}`
        : ""),
  getScriptSnapshot: (fileName) => {
    const text =
      current().texts.get(fileName) ?? readLibrary(fileName) ?? packageText(current(), fileName);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  },
  getCurrentDirectory: () => SOURCE_TYPE_ROOT,
  getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
  fileExists: (fileName) =>
    current().texts.has(fileName) ||
    readLibrary(fileName) !== undefined ||
    packageText(current(), fileName) !== undefined,
  readFile: (fileName) =>
    current().texts.get(fileName) ?? readLibrary(fileName) ?? packageText(current(), fileName),
  directoryExists: (directory) => {
    const normalized = directory.endsWith("/") ? directory : `${directory}/`;
    return (
      current().directories.has(normalized) ||
      normalized === libraryDirectory() ||
      packageDirectoryExists(current(), normalized)
    );
  },
  getDirectories: () => [],
  realpath: (path) => packageRealpath(current(), path),
  useCaseSensitiveFileNames: () => true,
  resolveModuleNameLiterals: (literals, containingFile) => {
    const files = current();
    const from = containingFile.startsWith(SOURCE_TYPE_ROOT)
      ? containingFile.slice(SOURCE_TYPE_ROOT.length)
      : undefined;
    return literals.map((literal) => {
      if (from === undefined || !isProjectSpecifier(literal.text)) {
        const resolvedModule = resolvePackageModule(literal.text, containingFile, files);
        return { resolvedModule };
      }
      const resolution = resolveProjectSpecifier(from, literal.text, files.paths);
      return resolution?.kind !== "resolved"
        ? { resolvedModule: undefined }
        : {
            resolvedModule: {
              resolvedFileName: `${SOURCE_TYPE_ROOT}${resolution.path}`,
              extension: resolution.path.endsWith(".tsx") ? ts.Extension.Tsx : ts.Extension.Ts,
              isExternalLibraryImport: false,
            },
          };
    });
  },
};

/** Install a project into the shared service and return its program; unchanged files are reused. */
export function installSourceTypeFilesV1(files: SourceTypeFilesV1): {
  service: ts.LanguageService;
  program: ts.Program;
  checker: ts.TypeChecker;
} {
  installed = files;
  service ??= ts.createLanguageService(host, ts.createDocumentRegistry());
  const program = service.getProgram();
  if (program === undefined) throw new TypeError("source type service produced no program");
  return { service, program, checker: program.getTypeChecker() };
}

const PROJECT_MODULE = /\.tsx?$/u;

/**
 * The program files of the complete text of every project module (`.ts`/`.tsx`, path → text).
 * Throws `TypeError` for a path that is not a project module or is repeated.
 */
export function sourceTypeFilesV1(
  modules: Iterable<readonly [string, string]>,
  packageTypes?: InstalledPackageTypesV1,
): SourceTypeFilesV1 {
  // Module resolutions are reused for an unchanged file version, so the version covers the packages too.
  const packagesKey = packageTypes?.identity ?? "";
  const texts = new Map<string, string>();
  const versions = new Map<string, string>();
  const directories = new Set<string>([SOURCE_TYPE_ROOT]);
  for (const [path, text] of modules) {
    if (
      !PROJECT_MODULE.test(path) ||
      path.endsWith(".d.ts") ||
      path.startsWith("/") ||
      path.split("/").some((part) => part === "" || part === "." || part === "..")
    ) {
      throw new TypeError(`source type project module path ${path} is not a project module`);
    }
    const fileName = `${SOURCE_TYPE_ROOT}${path}`;
    if (texts.has(fileName)) throw new TypeError(`source type project module ${path} is repeated`);
    texts.set(fileName, text);
    versions.set(fileName, base64Of(sha256(`${text}\0${packagesKey}`), false));
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      directories.add(`${SOURCE_TYPE_ROOT}${path.slice(0, slash + 1)}`);
    }
  }
  return Object.freeze({
    id: nextProjectId++,
    fileNames: Object.freeze([...texts.keys()].sort()),
    texts,
    versions,
    directories,
    paths: new Set([...texts.keys()].map((fileName) => fileName.slice(SOURCE_TYPE_ROOT.length))),
    packageRoot: packageTypes?.root,
    packageIdentity: packagesKey,
  });
}

// ---- one query --------------------------------------------------------------------------

/** A type with no empty value: `any`, `unknown`, a class instance, a type nested too deep. */
const UNFILLABLE = Symbol("unfillable");
/** Object and tuple levels an empty value may nest; a type that needs more has none. */
const EMPTY_VALUE_MAX_DEPTH = 4;

class TypeQueryV1 {
  readonly #program: ts.Program;
  readonly #checker: ts.TypeChecker;
  readonly #files: SourceTypeFilesV1;
  /** Each project type's sample initializers, in path then source order; built on first use. */
  #samples: Map<ts.Symbol, ts.Expression[]> | undefined;
  /** Each project type's sample value, or {@link UNFILLABLE}, once read. */
  readonly #sampleValues = new Map<ts.Symbol, unknown>();
  /** The JSON length past which a sample is not used. */
  #sampleMaxBytes = Number.POSITIVE_INFINITY;

  constructor(files: SourceTypeFilesV1) {
    this.#files = files;
    const installedService = installSourceTypeFilesV1(files);
    this.#program = installedService.program;
    this.#checker = installedService.checker;
  }

  #file(path: string): ts.SourceFile {
    const file = this.#program.getSourceFile(`${SOURCE_TYPE_ROOT}${path}`);
    if (file === undefined) throw new TypeError(`source type project has no module ${path}`);
    return file;
  }

  /** The innermost identifier covering `offset`. */
  identifierAt(path: string, offset: number): ts.Identifier {
    const file = this.#file(path);
    let name: ts.Identifier | undefined;
    const visit = (node: ts.Node): void => {
      if (node.getStart(file) > offset || node.end <= offset) return;
      if (ts.isIdentifier(node)) name = node;
      node.forEachChild(visit);
    };
    file.forEachChild(visit);
    if (name === undefined) throw new TypeError(`${path}:${offset} is not an identifier`);
    return name;
  }

  /** The checker's type of an identifier, a lone literal widened with `widen`. */
  #typeOf(name: ts.Identifier, widen: boolean): ts.Type {
    const checker = this.#checker;
    const located = checker.getTypeAtLocation(name);
    return widen &&
      located.aliasSymbol === undefined &&
      (located.flags &
        (ts.TypeFlags.StringLiteral |
          ts.TypeFlags.NumberLiteral |
          ts.TypeFlags.BigIntLiteral |
          ts.TypeFlags.BooleanLiteral)) !==
        0
      ? checker.getBaseTypeOfLiteralType(located)
      : located;
  }

  /** The checker's type of an identifier. */
  typeAt(name: ts.Identifier, widen: boolean): SourceTypeV1 {
    return this.#describe(this.#typeOf(name, widen));
  }

  /** The widest of the types of `names`: the one every other is assignable to, or `undefined` when none is. */
  covering(names: readonly ts.Identifier[], widen: boolean): SourceTypeV1 | undefined {
    const checker = this.#checker;
    const types = names.map((name) => this.#typeOf(name, widen));
    const widest = types.find((candidate) =>
      types.every((type) => checker.isTypeAssignableTo(type, candidate)),
    );
    return widest === undefined ? undefined : this.#describe(widest);
  }

  /**
   * The first parameter of the module-level function `name` of `path` (a function declaration, or
   * a `const` initialized with an arrow or function expression): null when the function takes no
   * parameter, undefined when the module declares no such function.
   */
  propsParameter(path: string, name: string): ts.ParameterDeclaration | null | undefined {
    for (const statement of this.#file(path).statements) {
      let callable: ts.SignatureDeclaration | undefined;
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
        callable = statement;
      else if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations) {
          const value = declaration.initializer;
          if (
            ts.isIdentifier(declaration.name) &&
            declaration.name.text === name &&
            value !== undefined &&
            (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
          )
            callable = value;
        }
      if (callable !== undefined) return callable.parameters[0] ?? null;
    }
    return undefined;
  }

  /**
   * The empty value of a parameter's type (`SourceTypeProjectV1.emptyPropsOf` states the rules);
   * {@link UNFILLABLE} when a required part of it has none.
   */
  emptyValue(parameter: ts.ParameterDeclaration, fn: unknown, sampleMaxBytes: number): unknown {
    this.#sampleMaxBytes = sampleMaxBytes;
    return this.#empty(this.#checker.getTypeAtLocation(parameter), parameter.type, fn, 0);
  }

  /**
   * The value of the first `const` of a non-generic project type alias or interface `type` whose
   * annotation (`const x: T`) or `satisfies T` names it and whose initializer is static
   * (`#static`) and at most `#sampleMaxBytes` as JSON; {@link UNFILLABLE} when there is none.
   */
  #sampleOf(type: ts.Type): unknown {
    const symbol = type.aliasSymbol ?? type.symbol;
    if (
      symbol === undefined ||
      (type.aliasSymbol !== undefined && type.aliasTypeArguments !== undefined) ||
      !(symbol.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface)) ||
      symbol.declarations?.every(
        (declaration) =>
          declaration.getSourceFile().fileName.startsWith(SOURCE_TYPE_ROOT) &&
          (declaration as { typeParameters?: unknown[] }).typeParameters === undefined,
      ) !== true
    )
      return UNFILLABLE;
    if (this.#sampleValues.has(symbol)) return this.#sampleValues.get(symbol);
    let value: unknown = UNFILLABLE;
    for (const initializer of this.#sampleInitializers().get(symbol) ?? []) {
      const read = this.#static(initializer, 0);
      if (
        read !== UNFILLABLE &&
        new TextEncoder().encode(JSON.stringify(read)).length <= this.#sampleMaxBytes
      ) {
        value = read;
        break;
      }
    }
    this.#sampleValues.set(symbol, value);
    return value;
  }

  #sampleInitializers(): Map<ts.Symbol, ts.Expression[]> {
    if (this.#samples !== undefined) return this.#samples;
    const checker = this.#checker;
    const samples = new Map<ts.Symbol, ts.Expression[]>();
    for (const fileName of this.#files.fileNames) {
      for (const statement of this.#program.getSourceFile(fileName)?.statements ?? []) {
        if (
          !ts.isVariableStatement(statement) ||
          !(statement.declarationList.flags & ts.NodeFlags.Const)
        )
          continue;
        for (const { type, initializer } of statement.declarationList.declarations) {
          if (initializer === undefined) continue;
          const written =
            type ?? (ts.isSatisfiesExpression(initializer) ? initializer.type : undefined);
          if (written === undefined || !ts.isTypeReferenceNode(written)) continue;
          let symbol = checker.getSymbolAtLocation(written.typeName);
          if (symbol === undefined) continue;
          if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
          const list = samples.get(symbol);
          if (list === undefined) samples.set(symbol, [initializer]);
          else list.push(initializer);
        }
      }
    }
    this.#samples = samples;
    return samples;
  }

  /**
   * The value an initializer states without running anything: a string, number, boolean or `null`
   * literal, a template literal without substitutions, a negated number, an array or object literal
   * of such values, under `as`, `satisfies` or parentheses, or a project module-level `const` with
   * one, at most {@link EMPTY_VALUE_MAX_DEPTH} references deep; {@link UNFILLABLE} for anything else.
   */
  #static(node: ts.Expression, depth: number): unknown {
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      node = node.expression;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand)
    )
      return -Number(node.operand.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node))
      return this.#constValue(this.#checker.getSymbolAtLocation(node), depth);
    if (ts.isArrayLiteralExpression(node)) {
      const items: unknown[] = [];
      for (const element of node.elements) {
        const value = this.#static(element, depth);
        if (value === UNFILLABLE) return UNFILLABLE;
        items.push(value);
      }
      return items;
    }
    if (!ts.isObjectLiteralExpression(node)) return UNFILLABLE;
    const fields: Record<string, unknown> = {};
    for (const property of node.properties) {
      let value: unknown = UNFILLABLE;
      if (
        ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) ||
          ts.isStringLiteral(property.name) ||
          ts.isNumericLiteral(property.name))
      )
        value = this.#static(property.initializer, depth);
      else if (ts.isShorthandPropertyAssignment(property))
        value = this.#constValue(this.#checker.getShorthandAssignmentValueSymbol(property), depth);
      const name = (property.name as ts.Identifier | ts.StringLiteral | undefined)?.text;
      if (value === UNFILLABLE || name === undefined || name === "__proto__") return UNFILLABLE;
      fields[name] = value;
    }
    return fields;
  }

  /** The static value of a project module-level `const` (`#static`). */
  #constValue(symbol: ts.Symbol | undefined, depth: number): unknown {
    if (depth >= EMPTY_VALUE_MAX_DEPTH || symbol === undefined) return UNFILLABLE;
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = this.#checker.getAliasedSymbol(symbol);
    const declaration = symbol.valueDeclaration;
    if (
      declaration === undefined ||
      !ts.isVariableDeclaration(declaration) ||
      declaration.initializer === undefined ||
      !(declaration.parent.flags & ts.NodeFlags.Const) ||
      !ts.isSourceFile(declaration.parent.parent.parent) ||
      !declaration.getSourceFile().fileName.startsWith(SOURCE_TYPE_ROOT)
    )
      return UNFILLABLE;
    return this.#static(declaration.initializer, depth + 1);
  }

  /** `node`: the type's written form when the caller has it, which orders a union's members. */
  #empty(type: ts.Type, node: ts.TypeNode | undefined, fn: unknown, depth: number): unknown {
    const checker = this.#checker;
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return undefined;
    if (flags & ts.TypeFlags.Null) return null;
    // `boolean` is the union `true | false`.
    if (flags & ts.TypeFlags.Boolean) return false;
    if (flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type) === "true";
    if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
    if (flags & ts.TypeFlags.String) return "";
    if (flags & ts.TypeFlags.Number) return 0;
    if (type.isUnion()) {
      const members = this.#unionMembers(type, node);
      if (members.some((member) => member.type.flags & ts.TypeFlags.Undefined)) return undefined;
      if (members.some((member) => member.type.flags & ts.TypeFlags.Null)) return null;
      for (const member of members) {
        const value = this.#empty(member.type, member.node, fn, depth);
        if (value !== UNFILLABLE) return value;
      }
      return UNFILLABLE;
    }
    if (!(flags & ts.TypeFlags.Object) && !type.isIntersection()) return UNFILLABLE;
    if (type.getCallSignatures().length > 0) return fn;
    const sample = this.#sampleOf(type);
    if (sample !== UNFILLABLE) return sample;
    if (checker.isArrayType(type)) {
      const item = this.#sampleOf(checker.getTypeArguments(type as ts.TypeReference)[0]!);
      return item === UNFILLABLE ? [] : [item];
    }
    if (checker.isTupleType(type)) {
      if (depth >= EMPTY_VALUE_MAX_DEPTH) return UNFILLABLE;
      const required = (type as ts.TupleTypeReference).target.elementFlags;
      const items: unknown[] = [];
      for (const [index, element] of checker.getTypeArguments(type as ts.TypeReference).entries()) {
        // An optional, rest or variadic element and what follows it are left out.
        if (required[index] !== ts.ElementFlags.Required) break;
        const value = this.#empty(element, undefined, fn, depth + 1);
        if (value === UNFILLABLE) return UNFILLABLE;
        items.push(value);
      }
      return items;
    }
    // A class instance (`Box<string>` is a reference whose target is the class), and an object
    // the ES or DOM library declares (`Date`, `Map`, `Element`).
    if (
      type.isClass() ||
      (type as Partial<ts.TypeReference>).target?.isClass() === true ||
      (type.isIntersection() && type.types.some((part) => !(part.flags & ts.TypeFlags.Object))) ||
      ((type.symbol?.flags ?? 0) & ts.SymbolFlags.Interface &&
        type.symbol.declarations?.some((declaration) =>
          this.#program.isSourceFileDefaultLibrary(declaration.getSourceFile()),
        ) === true)
    )
      return UNFILLABLE;
    if (depth >= EMPTY_VALUE_MAX_DEPTH) return UNFILLABLE;
    const fields: Record<string, unknown> = {};
    for (const property of checker.getPropertiesOfType(type)) {
      if (property.flags & ts.SymbolFlags.Optional) continue;
      const declaration = property.valueDeclaration;
      const written =
        declaration !== undefined &&
        (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration))
          ? declaration.type
          : undefined;
      const value = this.#empty(checker.getTypeOfSymbol(property), written, fn, depth + 1);
      if (value === UNFILLABLE) return UNFILLABLE;
      // An absent key reads `undefined`, as a JSX use without the prop does.
      if (value !== undefined) fields[property.name] = value;
    }
    return fields;
  }

  /**
   * A union's members in the order they are written, from its type node or its alias's; the
   * checker's own order (by type identity, so by first use anywhere in the program) otherwise.
   */
  #unionMembers(
    type: ts.UnionType,
    node: ts.TypeNode | undefined,
  ): readonly { readonly type: ts.Type; readonly node: ts.TypeNode | undefined }[] {
    let written = node;
    while (written !== undefined && ts.isParenthesizedTypeNode(written)) written = written.type;
    if (written === undefined || !ts.isUnionTypeNode(written))
      written = type.aliasSymbol?.declarations?.find(ts.isTypeAliasDeclaration)?.type;
    if (written !== undefined && ts.isUnionTypeNode(written))
      return written.types.map((member) => ({
        type: this.#checker.getTypeFromTypeNode(member),
        node: member,
      }));
    return type.types.map((member) => ({ type: member, node: undefined }));
  }

  #describe(type: ts.Type): SourceTypeV1 {
    const checker = this.#checker;
    // The checker's printer as a node (`typeToString` prints this node): each reference
    // identifier carries the symbol it prints. A name two symbols share is ambiguous in the
    // printed form, and maps to none.
    const node = checker.typeToTypeNode(
      type,
      undefined,
      ts.NodeBuilderFlags.NoTruncation |
        ts.NodeBuilderFlags.UseAliasDefinedOutsideCurrentScope |
        ts.NodeBuilderFlags.IgnoreErrors,
    );
    const symbols = new Map<string, ts.Symbol | null>();
    let importType = false;
    const leftmost = (entity: ts.EntityName | ts.Expression): ts.Identifier | undefined => {
      let at: ts.Node = entity;
      while (ts.isQualifiedName(at) || ts.isPropertyAccessExpression(at))
        at = ts.isQualifiedName(at) ? at.left : at.expression;
      return ts.isIdentifier(at) ? at : undefined;
    };
    // The leftmost names of type references, type queries and heritage expressions, with whether
    // the name sits in an expression (a heritage clause) rather than an entity name.
    const references = (
      root: ts.Node,
      visit: (identifier: ts.Identifier, expression: boolean) => void,
    ): void => {
      const walk = (current: ts.Node): void => {
        if (ts.isImportTypeNode(current)) importType = true;
        const entity = ts.isTypeReferenceNode(current)
          ? current.typeName
          : ts.isTypeQueryNode(current)
            ? current.exprName
            : ts.isExpressionWithTypeArguments(current)
              ? current.expression
              : undefined;
        const identifier = entity === undefined ? undefined : leftmost(entity);
        if (identifier !== undefined) visit(identifier, ts.isExpressionWithTypeArguments(current));
        ts.forEachChild(current, walk);
      };
      walk(root);
    };
    if (node !== undefined)
      references(node, (identifier) => {
        const symbol = (identifier as ts.Identifier & { readonly symbol?: ts.Symbol }).symbol;
        const prior = symbols.get(identifier.text);
        symbols.set(
          identifier.text,
          symbol === undefined || (prior !== undefined && prior !== symbol) ? null : symbol,
        );
      });
    // Without an enclosing scope the checker prints namespace members unqualified:
    // Solid's JSX.Element becomes Element. Keep the actual declaration's namespace
    // when a typed package publicly exports it, rather than importing a different Element.
    const qualified = new Map<string, { readonly name: string; readonly symbol: ts.Symbol }>();
    for (const [name, symbol] of symbols) {
      const declaration = symbol?.declarations?.[0];
      const block = declaration?.parent;
      const namespace = block !== undefined && ts.isModuleBlock(block) ? block.parent : undefined;
      if (
        namespace === undefined ||
        !ts.isModuleDeclaration(namespace) ||
        !ts.isIdentifier(namespace.name)
      )
        continue;
      const namespaceSymbol = checker.getSymbolAtLocation(namespace.name);
      if (
        namespaceSymbol !== undefined &&
        this.#typeSource(namespaceSymbol).kind === "package" &&
        checker
          .getExportsOfModule(namespaceSymbol)
          .some((member) => member.name === name && member === symbol)
      )
        qualified.set(name, { name: namespace.name.text, symbol: namespaceSymbol });
    }
    // The names the printed form references, each unqualified one replaced by its namespace member.
    const referenced = new Set<string>();
    const replacements = new Map<ts.Identifier, ts.Node>();
    if (node !== undefined)
      references(node, (identifier, expression) => {
        const qualification = qualified.get(identifier.text);
        const name = qualification?.name ?? identifier.text;
        referenced.add(name);
        if (qualification === undefined) return;
        const prior = symbols.get(name);
        symbols.set(
          name,
          prior !== undefined && prior !== qualification.symbol ? null : qualification.symbol,
        );
        replacements.set(
          identifier,
          expression
            ? ts.factory.createPropertyAccessExpression(
                ts.factory.createIdentifier(name),
                identifier.text,
              )
            : ts.factory.createQualifiedName(ts.factory.createIdentifier(name), identifier.text),
        );
      });
    const printedNode =
      node === undefined || replacements.size === 0
        ? node
        : ts.transform(node, [
            (context) => {
              const visit = (current: ts.Node): ts.Node =>
                (ts.isIdentifier(current) ? replacements.get(current) : undefined) ??
                ts.visitEachChild(current, visit, context);
              return (root) => visit(root) as ts.TypeNode;
            },
          ]).transformed[0];
    const text =
      printedNode === undefined
        ? checker.typeToString(
            type,
            undefined,
            ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope,
          )
        : ts
            .createPrinter({ removeComments: true })
            .printNode(ts.EmitHint.Unspecified, printedNode, printedSourceFile());
    const names = [...referenced].sort().map((referencedName) => {
      const symbol = symbols.get(referencedName);
      return Object.freeze({
        name: referencedName,
        source:
          importType || symbol === undefined || symbol === null
            ? Object.freeze({ kind: "unknown" as const })
            : this.#typeSource(symbol),
      });
    });
    // Only the printed node counts: a named type such as `JSX.Element` stays opaque.
    const hasAny = (current: ts.Node | undefined): boolean =>
      current !== undefined &&
      (current.kind === ts.SyntaxKind.AnyKeyword ||
        ts.forEachChild(current, (child) => hasAny(child) || undefined) === true);
    return Object.freeze({
      text,
      any: (type.flags & ts.TypeFlags.Any) !== 0 || hasAny(node),
      names: Object.freeze(names),
    });
  }

  /** Where a named type's declaration can be imported from. */
  #typeSource(symbol: ts.Symbol): SourceTypeOriginV1 {
    const checker = this.#checker;
    const declaration = symbol.declarations?.[0];
    const fileName = declaration?.getSourceFile().fileName;
    if (fileName === undefined) return Object.freeze({ kind: "unknown" });
    if (fileName.startsWith(libraryDirectory())) return Object.freeze({ kind: "lib" });
    const exportsOf = (file: ts.SourceFile | undefined): readonly ts.Symbol[] => {
      const moduleSymbol = file === undefined ? undefined : checker.getSymbolAtLocation(file);
      return moduleSymbol === undefined ? [] : checker.getExportsOfModule(moduleSymbol);
    };
    const target = (exported: ts.Symbol) =>
      (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : exported;
    if (fileName.startsWith(SOURCE_TYPE_ROOT)) {
      // A type declared inside a function or block cannot be named at module scope.
      if (!ts.isSourceFile(declaration!.parent)) return Object.freeze({ kind: "unknown" });
      const file = this.#program.getSourceFile(fileName);
      const exported = exportsOf(file).some(
        (candidate) => candidate.name === symbol.name && target(candidate) === symbol,
      );
      return Object.freeze({
        kind: "project",
        path: fileName.slice(SOURCE_TYPE_ROOT.length),
        exported,
      });
    }
    // A package type is imported from the first typed package whose public entry exports it by name.
    for (const name of TYPED_PACKAGES) {
      const entry = resolvePackageModule(
        name,
        `${SOURCE_TYPE_ROOT}__karst_semantic__.ts`,
        this.#files,
      );
      const exported = exportsOf(
        entry === undefined ? undefined : this.#program.getSourceFile(entry.resolvedFileName),
      );
      if (
        exported.some((candidate) => candidate.name === symbol.name && target(candidate) === symbol)
      )
        return Object.freeze({ kind: "package", specifier: name });
    }
    return Object.freeze({ kind: "unknown" });
  }
}

// ---- public project value ---------------------------------------------------------------

/**
 * The complete text of every project module (`.ts`/`.tsx`, path → text) and the installed package
 * types they read. A value is immutable; build a new one for changed text. Every query is
 * synchronous and runs against exactly these modules.
 */
export class SourceTypeProjectV1 {
  /** The program files; reference analysis installs them into the shared service. */
  readonly files: SourceTypeFilesV1;

  constructor(
    modules: Iterable<readonly [string, string]>,
    packageTypes?: InstalledPackageTypesV1,
  ) {
    this.files = sourceTypeFilesV1(modules, packageTypes);
  }

  /**
   * The checker's type of the identifier covering `offset` in `path`. With `widen`, a single
   * literal type (a `const` of `"a"` or `1`) reads as its base type.
   */
  typeAt(path: string, offset: number, widen = false): SourceTypeV1 {
    const query = new TypeQueryV1(this.files);
    return query.typeAt(query.identifierAt(path, offset), widen);
  }

  /**
   * The type of a captured value as `component.extract` writes it on a prop. The uses
   * decide it: the widest type covering every use, a lone literal widened (`"a"` reads as
   * `string`). Narrowing outside the element holds at every use, and narrowing inside it still
   * applies to the prop read, so the binder's declared type would be needlessly wide; it is read
   * only when there are no uses. Each range must be exactly one identifier.
   *
   * - `untyped mixed`: no one use's type covers the others;
   * - `untyped any`: the type is `any`, or its printed text has the `any` keyword (`any[]`,
   *   `Accessor<any>`); a named type is not inspected;
   * - `untyped unexported`: a name it references cannot be imported: a project type without
   *   export outside the destination, a type declared inside a function, or a type with no
   *   single importable origin;
   * - otherwise the printed text and the imports its names need, each with its origin. A name
   *   of the ES or DOM library is global and needs none.
   */
  typeOf(request: SourceTypeRequestV1): NfTypeAnswerV1 {
    const query = new TypeQueryV1(this.files);
    const names = request.ranges.map((range) => {
      const name = query.identifierAt(request.path, range.start);
      if (name.getStart() !== range.start || name.end !== range.end) {
        throw new TypeError(
          `${request.path}:${range.start}-${range.end} is not exactly one identifier`,
        );
      }
      return name;
    });
    const type = query.covering(names, true);
    if (type === undefined) return Object.freeze({ kind: "untyped", reason: "mixed" });
    if (type.any) return Object.freeze({ kind: "untyped", reason: "any" });
    const imports: {
      readonly name: string;
      readonly from: { readonly project: string } | { readonly package: string };
    }[] = [];
    for (const { name, source } of type.names) {
      if (source.kind === "lib") continue;
      if (source.kind === "package")
        imports.push(Object.freeze({ name, from: Object.freeze({ package: source.specifier }) }));
      else if (
        source.kind === "project" &&
        (source.exported || source.path === request.destination)
      ) {
        imports.push(Object.freeze({ name, from: Object.freeze({ project: source.path }) }));
      } else return Object.freeze({ kind: "untyped", reason: "unexported" });
    }
    return Object.freeze({ kind: "type", text: type.text, imports: Object.freeze(imports) });
  }

  /**
   * The props a use of the module-level component `component` of `path` could pass that hold
   * nothing: each required prop's empty value from its declared type. `{}` for a component that
   * takes no parameter; null when the module declares no such function or a required prop has no
   * empty value, so the component cannot be shown without real props.
   *
   * - `string` is `""`, `number` `0`, `boolean` `false`, a literal its value, `null` `null`;
   * - an array is `[]`; a tuple holds its required elements' empty values;
   * - a function is `fn`, the caller's stand-in for one that does nothing;
   * - an optional prop, and one whose type admits `undefined`, is left out;
   * - a union is `undefined` or `null` when it admits one, else its first member, as written,
   *   that has an empty value;
   * - an object is filled field by field, at most 4 levels deep;
   * - `any`, `unknown`, `never`, `bigint`, `symbol`, a template literal, a type parameter, a class
   *   instance and an object of the ES or DOM library (`Date`, `Map`, `Element`) have none;
   * - a non-generic project type alias or interface `T` is its first sample instead, when it has
   *   one: by path then source order, the first module-level `const` annotated `: T` or initialized
   *   `… satisfies T` whose initializer is a literal value (references to such consts included) at
   *   most `sampleMaxBytes` as JSON; an array of `T` is `[sample]`.
   */
  emptyPropsOf(
    path: string,
    component: string,
    fn: unknown,
    sampleMaxBytes = Number.POSITIVE_INFINITY,
  ): Record<string, unknown> | null {
    const query = new TypeQueryV1(this.files);
    const parameter = query.propsParameter(path, component);
    if (parameter === undefined) return null;
    if (parameter === null) return {};
    const value = query.emptyValue(parameter, fn, sampleMaxBytes);
    return typeof value === "object" && value !== null && !Array.isArray(value) && value !== fn
      ? (value as Record<string, unknown>)
      : null;
  }
}
