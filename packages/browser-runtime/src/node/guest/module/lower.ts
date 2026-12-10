// One module's lowering to native browser ESM: its
// lexed imports are rewritten in place, and nothing else of the source changes. The image build
// (`src/lowering.ts`) lowers the release with it (`imageRules`); browser-node's native loader
// (`native.ts`) lowers runtime-written modules with it (`runtimeRules`). It has no dependencies, so
// both can load it: the caller lexes the source (es-module-lexer for imports, cjs-module-lexer for
// CommonJS export names), resolves specifiers and chooses the rules.
//
// A rule set decides what each lexed occurrence becomes, as one edit of the source:
// - a static import or re-export with a literal specifier (`staticImport`);
// - a dynamic `import(...)`, literal or computed (`dynamicImport`);
// - `import.meta` (`meta`).
// `imageRules` is the image build's set; `lowerRuntimeModule` lowers with browser-node's. Edits must
// not overlap and come in source order. An occurrence inside a computed dynamic import's specifier
// (`import(new URL(x, import.meta.url).href)`) is lowered within that import's edit, through the
// `lower` its rule receives.

/** The fields of an es-module-lexer import record this module reads. */
export interface LexedImport {
  /** The specifier's value; undefined for a computed dynamic import. */
  readonly n: string | undefined;
  /** Specifier start and end: inside the quotes for a static import, the whole argument for a dynamic one. */
  readonly s: number;
  readonly e: number;
  /** Statement start and end; for a dynamic import, `import` through its closing parenthesis. */
  readonly ss: number;
  readonly se: number;
  /** Dynamic import: its start; -1 for a static import; -2 for `import.meta`. */
  readonly d: number;
  /** Start of the import attributes or options, or -1. */
  readonly a: number;
  /** A static import's parsed attributes as `[key, value]` pairs, or null without any. */
  readonly at?: ReadonlyArray<readonly [string, string]> | null;
}

/** Replace `source[start, end)` with `text`. */
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface LowerRules {
  /** A static import or re-export with a literal specifier. Undefined keeps it. */
  staticImport(source: string, entry: LexedImport & { readonly n: string }): Edit | undefined;
  /**
   * A dynamic `import(...)`; `entry.n` is undefined when its specifier is computed. Undefined keeps
   * it. `lower(start, end)` is `source[start, end)` with the occurrences inside it lowered: an edit
   * that spans its specifier carries it, or the nested occurrences would overlap the edit.
   */
  dynamicImport(
    source: string,
    entry: LexedImport,
    lower: (start: number, end: number) => string,
  ): Edit | undefined;
  /** `import.meta`, spanning `entry.s` to `entry.e`. Undefined keeps it. */
  meta(source: string, entry: LexedImport): Edit | undefined;
}

/** `source` with every lexed occurrence in `imports` (source order, as the lexer returns them) rewritten by `rules`. */
export function lowerModule(
  source: string,
  imports: readonly LexedImport[],
  rules: LowerRules,
): string {
  return lowerSpan(source, imports, rules, { next: 0 }, 0, source.length);
}

/**
 * `source[start, end)` with the occurrences from `imports[cursor.next]` that begin before `end`
 * rewritten by `rules`; advances `cursor` past them.
 */
function lowerSpan(
  source: string,
  imports: readonly LexedImport[],
  rules: LowerRules,
  cursor: { next: number },
  start: number,
  end: number,
): string {
  let out = "";
  let last = start;
  while (cursor.next < imports.length) {
    const entry = imports[cursor.next]!;
    if ((entry.d === -2 ? entry.s : entry.ss) >= end) break;
    cursor.next += 1;
    let edit: Edit | undefined;
    if (entry.d === -2) edit = rules.meta(source, entry);
    else if (entry.d > -1)
      edit = rules.dynamicImport(source, entry, (from, to) =>
        lowerSpan(source, imports, rules, cursor, from, to),
      );
    else if (entry.n !== undefined)
      edit = rules.staticImport(source, entry as LexedImport & { readonly n: string });
    if (edit === undefined) continue;
    if (edit.start < last || edit.end < edit.start)
      throw new RangeError(`lowering edits overlap at ${edit.start}`);
    out += source.slice(last, edit.start) + edit.text;
    last = edit.end;
  }
  return out + source.slice(last, end);
}

/** The image's layer object, installed by `web/boot.js` before any lowered module runs. */
const LAYER = "globalThis.__browserRuntime";

/** An image module's target for a literal specifier: a URL, or undefined to keep the specifier. */
export type ImageResolve = (specifier: string, statement: string) => string | undefined;

export interface ImageRules extends LowerRules {
  /** Computed `import()` calls rewritten so far. */
  readonly computedImports: number;
  /** `import.meta.resolve` occurrences rewritten so far. */
  readonly metaResolve: number;
}

/**
 * The image build's rules for the module at guest path `guest` (`label` names it in errors):
 * - a literal specifier becomes `resolve`'s URL, inside its quotes; a literal dynamic import also
 *   holds the process open through the layer's `pending` until it settles;
 * - a computed dynamic import calls the layer's `import` with the module's file URL;
 * - `import.meta.url`, `.filename` and `.dirname` become constants, and `.resolve` calls the
 *   layer's `resolve` with the file URL.
 */
export function imageRules(label: string, guest: string, resolve: ImageResolve): ImageRules {
  const fileUrl = `file://${guest}`;
  const counts = { computedImports: 0, metaResolve: 0 };
  return {
    get computedImports() {
      return counts.computedImports;
    },
    get metaResolve() {
      return counts.metaResolve;
    },
    staticImport(source, entry) {
      const url = resolve(entry.n, source.slice(entry.ss, entry.se));
      return url === undefined ? undefined : { start: entry.s, end: entry.e, text: url };
    },
    dynamicImport(source, entry, lower) {
      if (entry.n === undefined) {
        // Computed specifier: the layer maps it at runtime, relative to this module's file.
        if (entry.a > -1)
          throw new TypeError(`${label}: computed import() with options is not lowered`);
        counts.computedImports += 1;
        return {
          start: entry.ss,
          end: entry.se,
          text: `${LAYER}.import(${lower(entry.s, entry.e)}, ${JSON.stringify(fileUrl)})`,
        };
      }
      const url = resolve(entry.n, source.slice(entry.ss, entry.se));
      if (url === undefined) return undefined;
      // The import stays native; the layer only holds the process open until it settles.
      return {
        start: entry.ss,
        end: entry.se,
        text: `${LAYER}.pending(import(${JSON.stringify(url)}${source.slice(entry.e, entry.se)})`,
      };
    },
    meta(source, entry) {
      // Properties with a path meaning become constants.
      const property = /^\s*\.\s*(url|filename|dirname|resolve)(?![\w$])/u.exec(
        source.slice(entry.e),
      );
      if (property === null) return undefined;
      if (property[1] === "resolve") counts.metaResolve += 1;
      const text =
        property[1] === "url"
          ? JSON.stringify(fileUrl)
          : property[1] === "filename"
            ? JSON.stringify(guest)
            : property[1] === "dirname"
              ? JSON.stringify(guestDirname(guest))
              : `((specifier) => ${LAYER}.resolve(specifier, ${JSON.stringify(fileUrl)}))`;
      return { start: entry.s, end: entry.e + property[0].length, text };
    },
  };
}

/** The directory of absolute guest path `path` (no trailing `/`), as `path.posix.dirname` gives it. */
function guestDirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}

/**
 * ESM facade for a CommonJS module: one instance, the value of `load` (a JavaScript expression that
 * yields the module's `exports`), as its default export, and `names` (cjs-module-lexer's export
 * names, re-exports followed) as named exports.
 */
export function commonJsFacade(load: string, names: Iterable<string>): string {
  const lines = [`const m = ${load};`, "export default m;"];
  [...names]
    .filter((name) => name !== "default")
    .sort()
    .forEach((name, index) => {
      lines.push(
        `const e${index} = m[${JSON.stringify(name)}];`,
        `export { e${index} as ${JSON.stringify(name)} };`,
      );
    });
  return `${lines.join("\n")}\n`;
}

/** The image facade's `load` expression for the CommonJS module at guest path `guest`. */
export function imageCommonJsLoad(guest: string): string {
  return `${LAYER}.require(${JSON.stringify(guest)})`;
}

/**
 * The image's shim for builtin `id` (as `require` takes it: bare, or `node:` for a builtin that
 * exists only with the scheme). `names` are the builtin's export names; the Worker's native loader
 * (`native.ts` `builtin`) supplies each one or a function that refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when called,
 * and refuses the whole module with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when browser-node lacks it. The shim depends on no
 * host, so any native Worker of the image loads it.
 */
export function builtinShim(id: string, names: Iterable<string>): string {
  const exported = [...names]
    .filter((key) => key !== "default" && /^[A-Za-z_$][\w$]*$/u.test(key))
    .sort();
  return (
    `const m = globalThis.${LOADER}.builtin(${JSON.stringify(id)});\nexport default m.default;\n` +
    (exported.length > 0 ? `export const { ${exported.join(", ")} } = m.named;\n` : "")
  );
}

/** A specifier the build could not resolve: its importer refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE when evaluated. */
export function unavailableStub(specifier: string, names: Iterable<string>): string {
  const params = {
    component: "browser-node-layer",
    reason: "unresolved-import",
    subject: specifier,
  };
  const lines = [
    `const error = new Error(${JSON.stringify(`KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser Node layer cannot provide import ${specifier}`)});`,
    `Object.assign(error, { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE", fault: "system", params: ${JSON.stringify(params)}, ` +
      `repair: { id: "report-system-fault", params: ${JSON.stringify(params)} } });`,
    "throw error;",
    "export default undefined;",
  ];
  [...names]
    .sort()
    .forEach((name, index) =>
      lines.push(`let e${index};`, `export { e${index} as ${JSON.stringify(name)} };`),
    );
  return `${lines.join("\n")}\n`;
}

/** A string literal at the start of `text`, quotes included. */
const STRING = /^(?:"(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*')/u;

/** `statement` with each comment replaced by a space; its string literals are kept whole. */
function withoutComments(statement: string): string {
  let out = "";
  for (let index = 0; index < statement.length;) {
    const rest = statement.slice(index);
    const quoted = STRING.exec(rest);
    if (quoted !== null) {
      out += quoted[0];
      index += quoted[0].length;
    } else if (rest.startsWith("/*")) {
      const end = statement.indexOf("*/", index + 2);
      out += " ";
      index = end < 0 ? statement.length : end + 2;
    } else if (rest.startsWith("//")) {
      const end = rest.search(/[\r\n\u2028\u2029]/u);
      out += " ";
      index = end < 0 ? statement.length : index + end;
    } else {
      out += statement[index];
      index += 1;
    }
  }
  return out;
}

/** The value of string literal `literal` (quotes included). */
function stringValue(literal: string): string {
  return literal
    .slice(1, -1)
    .replace(
      /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n?|[\n\u2028\u2029])|([\s\S]))/gu,
      (
        _match,
        braced?: string,
        unicode?: string,
        hex?: string,
        newline?: string,
        other?: string,
      ) => {
        if (braced !== undefined) return String.fromCodePoint(Number.parseInt(braced, 16));
        if (unicode !== undefined || hex !== undefined)
          return String.fromCharCode(Number.parseInt((unicode ?? hex)!, 16));
        if (newline !== undefined) return "";
        const escapes: Record<string, string> = {
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
          v: "\v",
          0: "\0",
        };
        return escapes[other!] ?? other!;
      },
    );
}

/**
 * Names an import or re-export statement binds from its module (not `*` or the default): those its
 * `{…}` list names before the specifier. A clause after the specifier, `with { type: "json" }`,
 * names nothing.
 */
export function importedNames(statement: string): string[] {
  const text = withoutComments(statement);
  let open = -1;
  for (let index = 0; index < text.length && open < 0; index += 1) {
    // The specifier comes before any list: the statement has none.
    if (text[index] === '"' || text[index] === "'") return [];
    if (text[index] === "{") open = index;
  }
  if (open < 0) return [];
  const names: string[] = [];
  let part = "";
  for (let index = open + 1; index < text.length; index += 1) {
    const quoted = STRING.exec(text.slice(index));
    if (quoted !== null) {
      part += quoted[0];
      index += quoted[0].length - 1;
    } else if (text[index] === "," || text[index] === "}") {
      const name = listedName(part);
      if (name !== undefined && name !== "default") names.push(name);
      part = "";
      if (text[index] === "}") break;
    } else {
      part += text[index];
    }
  }
  return names;
}

/** The imported name of one list entry: `a`, `a as b`, `"str" as b`, or TypeScript's `type a`. */
function listedName(part: string): string | undefined {
  let entry = part.trim();
  if (/^type\s+(?!as\b)\S/u.test(entry)) entry = entry.replace(/^type\s+/u, "");
  const quoted = STRING.exec(entry);
  if (quoted !== null) return stringValue(quoted[0]);
  const name = /^[^\s,]+/u.exec(entry);
  return name === null ? undefined : name[0];
}

/**
 * Whether `statement` is `export * from "…"`: it re-exports every name of its module, and none of
 * those names is in the statement, so an error module standing in for that module cannot export them.
 */
export function isStarReexport(statement: string): boolean {
  return /^export\s*\*\s*from\b/u.test(withoutComments(statement));
}

/** The native loader's global in a browser-node Worker (`native.ts`). */
const LOADER = "__browserNodeLoader";

/** A static import's parsed attributes, as es-module-lexer gives them. */
export type ImportAttributes = ReadonlyArray<readonly [string, string]> | null;

/**
 * Where a runtime module's static import goes: the URL that `importModule` hands out for it, or an
 * error module's. `dropAttributes` blanks the statement's import attributes, for an error module
 * standing in for a JSON one: the browser would otherwise refuse the error module's JavaScript type.
 */
export interface RuntimeTarget {
  readonly url: string;
  readonly dropAttributes?: boolean;
}

/** Where a runtime module's static import of `specifier` goes. */
export type RuntimeTargetOf = (
  specifier: string,
  statement: string,
  attributes: ImportAttributes,
) => RuntimeTarget;

/**
 * The runtime module `source`, resolved as `moduleUrl`, lowered by browser-node's rules. Every edit
 * keeps the source's line breaks, so line numbers hold:
 * - a static import's quoted specifier becomes `target`'s URL, as a double-quoted literal;
 * - a dynamic import's `import` keyword becomes `__browserNodeLoader.importer("<moduleUrl>")`, a
 *   function that resolves its specifier against `moduleUrl` when it is called;
 * - `import.meta` becomes `__browserNodeLoader.metas["<moduleUrl>"]`, a member expression whose
 *   object makes and keeps one meta object per module on its first read. Starting with an
 *   identifier, it never joins the line before it (`f()\nimport.meta.url` stays two statements);
 *   after `new` it stays inside the constructed member expression (`new A.metas["u"].X()`
 *   constructs `X`); and the loader's global exists before any module body runs, so a function of
 *   the module that a cycle calls first reads `import.meta` as node's does.
 * A phase import (`import.source(...)`, `import.defer(...)`) is left as written. The caller lexes
 * and lowers the source with a leading `#!` line blanked (`blankHashbang`).
 */
export function lowerRuntimeModule(
  source: string,
  imports: readonly LexedImport[],
  moduleUrl: string,
  target: RuntimeTargetOf,
): string {
  return lowerModule(source, imports, runtimeRules(moduleUrl, target));
}

/**
 * `text` with a leading `#!` line (after an optional BOM) blanked to spaces up to its line break.
 * es-module-lexer reads the line as code (`#!/x` fails as a regular expression, `# don't` opens a
 * string); blanked, it is whitespace, and every offset and line stays where it was.
 */
export function blankHashbang(text: string): string {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (!text.startsWith("#!", start)) return text;
  const end = /[\r\n\u2028\u2029]/u.exec(text.slice(start));
  const stop = end === null ? text.length : start + end.index;
  return text.slice(0, start) + " ".repeat(stop - start) + text.slice(stop);
}

function runtimeRules(moduleUrl: string, target: RuntimeTargetOf): LowerRules {
  const url = JSON.stringify(moduleUrl);
  return {
    staticImport(source, entry) {
      const chosen = target(entry.n, source.slice(entry.ss, entry.se), entry.at ?? null);
      const literal = JSON.stringify(chosen.url);
      if (chosen.dropAttributes !== true || entry.a < 0)
        return { start: entry.s - 1, end: entry.e + 1, text: literal };
      // After the specifier's closing quote, the statement holds only its attributes.
      return {
        start: entry.s - 1,
        end: entry.se,
        text: literal + blank(source.slice(entry.e + 1, entry.se)),
      };
    },
    dynamicImport(source, entry) {
      if (
        source.slice(entry.ss, entry.ss + 6) !== "import" ||
        /^\s*\./u.test(source.slice(entry.ss + 6, entry.d))
      )
        return undefined;
      return { start: entry.ss, end: entry.ss + 6, text: `${LOADER}.importer(${url})` };
    },
    meta(_source, entry) {
      return { start: entry.s, end: entry.e, text: `${LOADER}.metas[${url}]` };
    },
  };
}

/** `text` with everything but its line breaks replaced by spaces. */
function blank(text: string): string {
  return text.replace(/[^\r\n]/gu, " ");
}

/** A lowered runtime module, named `url` in stack traces and DevTools. */
export function withSourceUrl(text: string, url: string): string {
  return `${text}\n//# sourceURL=${url.replace(/[\r\n]/gu, "")}\n`;
}

/**
 * A module standing in for one the loader could not provide: evaluating it throws the loader's
 * error number `id`, the original coded error object. It exports `default` and `names`, so its
 * importers link and see that error, not a missing export.
 */
export function errorModule(id: number, names: Iterable<string>): string {
  const lines = [`throw ${LOADER}.error(${id});`, "export default undefined;"];
  [...new Set(names)]
    .filter((name) => name !== "default")
    .sort()
    .forEach((name, index) =>
      lines.push(`let e${index};`, `export { e${index} as ${JSON.stringify(name)} };`),
    );
  return `${lines.join("\n")}\n`;
}

/** The facade's `load` expression for the CommonJS module resolved as `url` (`native.ts`). */
export function runtimeCommonJsLoad(url: string): string {
  return `${LOADER}.cjs(${JSON.stringify(url)})`;
}
