// Compile a module body into a callable function, named so devtools can find it.
//
// `new Function(params, code)` gives V8 an anonymous script, and everything that
// runs inside it is stamped with where it was *compiled* rather than what it is:
//
//   at inner (eval at compileModuleFunctionWith (worker-cqtaabdx.js:116661:16), <anonymous>:5:3)
//
// which names the bundle, not the module, keeps the file out of the Sources tree,
// and gives breakpoints nothing to attach to. A `//# sourceURL=` pragma is all
// V8 needs to treat the script as its own file:
//
//   at inner (/proj/node_modules/foo/index.js:5:3)
//
// and devtools lists it at that path, with breakpoints that survive reloads.
//
// The URL is a bare vfs path, not a `file://` URL, because that is the form node
// itself puts in stack traces — anything that parses a frame back into a path to
// read it (code-frame printers, source-map-support, test runners) expects a path
// there.
//
// Indirect eval rather than `new Function` because of line numbers: V8 counts the
//
//   function anonymous(require,module
//   ) {
//
// preamble it synthesizes for `new Function` as part of the script, so every
// frame inside it reports two lines lower than the file it came from. The wrapper
// below is one line with no trailing newline, so body line N stays line N.
// That's exact for CJS — the only edit is renaming a dynamic `import` in place, on
// its own line — so a CJS frame's line matches the real file, and its column too
// unless an `import(` precedes it on that line. ES modules are not compiled here:
// the browser loads them from a URL (native.ts).

// Calling through anything but the bare `eval` identifier compiles in global
// scope, exactly as `new Function` does: the module body must not see this
// module's locals, and must not inherit the bundle's strict mode — sloppy is what
// CJS gets in node, and plenty of dependencies need it (`with`, implicit globals,
// octal literals). The `(0, eval)` spelling keeps that true even if a minifier
// ever inlines this binding; a bare `eval(code)` would be a *direct* eval.
import { nodePrimordials as p } from "../node-primordials";

// oxlint-disable-next-line eslint/no-eval -- indirect eval is how CommonJS source compiles (see above)
const nativeEval = globalThis.eval;
const indirectEval = (code: string): any => nativeEval(code);

/** The browser's own `import()`: every ES module this Worker runs (see native.ts). */
export const nativeImport = indirectEval("(specifier) => import(specifier)") as (
  specifier: string,
) => Promise<unknown>;

/** The browser's own `import(specifier, { with: { type: "json" } })`: a JSON module (see native.ts). */
export const nativeImportJson = indirectEval(
  '(specifier) => import(specifier, { with: { type: "json" } })',
) as (specifier: string) => Promise<unknown>;

// `//# sourceURL=` runs to the end of the line, so a newline in a path would
// close the pragma and leak the remainder back into the script.
function sanitizeSourceURL(path: string): string {
  return p.StringPrototypeReplace(path, /[\r\n]/g, "");
}

/**
 * Compiles a CommonJS module body as a function of `params`, with `binding` in scope of the body
 * but not among its parameters: returns `(value) => the module function`, whose body sees `binding`
 * as `value`. For a name the module's source has been rewritten to use (see cjs.ts), without
 * changing the wrapper's arity or `arguments` that the module can observe. Still one line ahead of
 * the body. The newline before the closing `}` is load-bearing: a source whose last line is a `//`
 * comment with no trailing newline (a `//# sourceMappingURL=` pragma, which most bundled files end
 * with) would otherwise swallow the closing brace.
 */
export function compileModuleFunctionWith(
  binding: string,
  params: string[],
  code: string,
  path: string,
): (value: unknown) => Function {
  let src =
    `(function (${binding}) { return function (${p.ArrayPrototypeJoin(params, ", ")}) {` +
    code +
    `\n} })\n//# sourceURL=${sanitizeSourceURL(path)}`;
  return indirectEval(src) as (value: unknown) => Function;
}

// node's syntax detection for a `.js` file whose metadata names no format (`ShouldRetryAsESM`,
// src/node_contextify.cc): the file is compiled as CommonJS, and only a compile that throws one of
// these messages makes it an ES module. Both runtimes are V8, so the messages are the same. No
// JavaScript parser runs on the Worker's stack (deeply nested generated files overflowed one), and
// a `require` decides an ambiguous file on the compile that loads it, so its source is parsed once.
/** Syntax only an ES module has: the file is one. */
const MODULE_SYNTAX = [
  "Cannot use import statement outside a module",
  "Unexpected token 'export'",
  "Cannot use 'import.meta' outside a module",
];
/** Errors in CommonJS that an ES module may not have: the file is one if it compiles as one. */
const MAYBE_MODULE = [
  "Identifier 'module' has already been declared",
  "Identifier 'exports' has already been declared",
  "Identifier 'require' has already been declared",
  "Identifier '__filename' has already been declared",
  "Identifier '__dirname' has already been declared",
  "await is only valid in async functions and the top level bodies of modules",
  // Top-level await inside an expression (`f(await x)`, `if (await x)`).
  "missing ) after argument list",
  "SyntaxError: Unexpected",
];

// Function constructors compile a body without running it, and a body cannot close its
// function early, so no source text runs while its format is decided.
const NativeFunction = Function;
const NativeAsyncFunction = (async () => {}).constructor as new (...args: string[]) => Function;
const NativeSyntaxError = SyntaxError;

function mentionsAny(message: string, texts: readonly string[]): boolean {
  for (let i = 0; i < texts.length; i++)
    if (p.StringPrototypeIncludes(message, texts[i])) return true;
  return false;
}

/**
 * Whether `error`, thrown compiling `code` as CommonJS, makes `code` an ES module, as node decides.
 * For an error that CommonJS alone throws, node compiles the file as a module; here its body is
 * compiled as a strict async function, which accepts every ES module without static `import` or
 * `export` declarations or `import.meta` (those three answer on their own message). It is
 * looser than a module (it accepts a top-level `return`, `new.target`, an HTML comment, or
 * `await` as a name inside a nested function), so such a file, which node reports with the
 * CommonJS error, fails to compile as an ES module instead; it fails either way.
 */
export function compileErrorMeansModule(error: unknown, code: string): boolean {
  if (!(error instanceof NativeSyntaxError)) return false;
  const message = `SyntaxError: ${error.message}`;
  if (mentionsAny(message, MODULE_SYNTAX)) return true;
  if (!mentionsAny(message, MAYBE_MODULE)) return false;
  try {
    new NativeAsyncFunction(`"use strict";\n${code}`);
    return true;
  } catch (moduleError) {
    return (
      moduleError instanceof NativeSyntaxError && mentionsAny(moduleError.message, MODULE_SYNTAX)
    );
  }
}

/** node's `containsModuleSyntax`: whether `code` (no `#!` line) is an ES module by its syntax. */
export function containsModuleSyntax(code: string): boolean {
  try {
    new NativeFunction("exports", "require", "module", "__filename", "__dirname", code);
    return false;
  } catch (error) {
    return compileErrorMeansModule(error, code);
  }
}
