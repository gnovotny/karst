#!/usr/bin/env node
// Static scan of the Node builtin members the browser runtime image references.
//
//   node scripts/browser-node-member-scan.mjs <image tree> <out.json>
//
// <image tree> is a built browser runtime image (`ensureImage`, `.karst/browser-runtime-image/tree`).
// Prints the package reach and writes `members` (builtin -> member -> the package directories, or
// `conformance` / `web/boot.js`, that reference it) and `escapes` (builtin -> directory -> count of
// bindings used other than as a member-read object). Markers: `<module>` (the module value itself is
// used), `<escapes>`, `<computed>`, `<rest>`, `<re-export-all>`.
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NODE_BUILTIN_MODULES } from "../packages/browser-runtime/src/node/guest/builtins/builtin-modules.ts";

// oxc-parser is not a direct dependency; knip (a root devDependency) pins it.
const { parseSync } = createRequire(import.meta.resolve("knip"))("oxc-parser");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SANDBOX = join(REPO, "packages/browser-runtime");
const PI = "starter/node_modules/@earendil-works/pi-coding-agent";

const [treeArg, out] = process.argv.slice(2);
if (treeArg === undefined || out === undefined) {
  throw new Error("usage: node scripts/browser-node-member-scan.mjs <image tree> <out.json>");
}
const tree = resolve(treeArg);
const boot = JSON.parse(readFileSync(join(tree, "boot.json"), "utf8"));

// The profile's substitutes (`authority.substitutes`) name only the wasm package. Each stands in
// for the package of the same name without the wasm suffix: esbuild-wasm for esbuild.
const SUBSTITUTE = new Map();
for (const pkg of Object.values(boot.authority.substitutes)) {
  const native = pkg.replace(/-wasm(?:32-wasi)?$/u, "");
  if (native === pkg) throw new Error(`substitute ${pkg} has no wasm suffix to name its package`);
  SUBSTITUTE.set(native, pkg);
}

// ---- Step 1: package reach --------------------------------------------------------------------

const SPECIFIER =
  /(?:require\s*\(\s*|import\s*\(\s*|\bfrom\s*|\bimport\s+)["']([@a-z0-9][^"'\s`$]*)["']/giu;

function packageName(specifier) {
  if (specifier.startsWith("#") || /^[a-z]+:/u.test(specifier)) return undefined;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** The `.js`/`.mjs`/`.cjs` files of one package directory, without its nested packages. */
function* packageFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* packageFiles(path);
    else if (entry.isFile() && /\.[cm]?js$/u.test(entry.name)) yield path;
  }
}

/** Node's `node_modules` lookup from `fromDir`, bounded by the tree. */
function lookup(fromDir, name) {
  for (let dir = fromDir; dir.startsWith(tree); dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dir === tree) break;
  }
  return undefined;
}

const starter = JSON.parse(readFileSync(join(tree, "starter/package.json"), "utf8"));
const entries = [
  ["karst/dist", "entry: karst release"],
  ["module-runtime", "entry: module-runtime"],
  [PI, "entry: Pi"],
  // The starter's `karst` dependency is the release `karst/dist` already stands for.
  ...Object.keys(starter.dependencies)
    .filter((name) => name !== "karst")
    .map((name) => [`starter/node_modules/${name}`, "entry: starter dependency"]),
  ...Object.keys(boot.pins.npm).map((name) => [`node_modules/${name}`, "entry: image pin"]),
];

const reached = new Map(); // absolute dir -> reason
const queue = [];
function reach(dir, why) {
  if (reached.has(dir)) return;
  reached.set(dir, why);
  queue.push(dir);
}
for (const [dir, why] of entries) {
  if (!existsSync(join(tree, dir))) throw new Error(`entry ${dir} is missing from the image tree`);
  reach(join(tree, dir), why);
}
const unresolved = new Set();
while (queue.length > 0) {
  const dir = queue.shift();
  const seen = new Set();
  for (const file of packageFiles(dir)) {
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(SPECIFIER)) {
      let name = packageName(match[1]);
      if (name === undefined || seen.has(`${name}@${dirname(file)}`)) continue;
      seen.add(`${name}@${dirname(file)}`);
      name = SUBSTITUTE.get(name) ?? name;
      const at = lookup(dirname(file), name) ?? lookup(join(tree, "karst/dist"), name);
      if (at === undefined) unresolved.add(name);
      else reach(at, `${name} from ${relative(tree, file)}`);
    }
  }
}

// ---- Steps 2-3: member scan -------------------------------------------------------------------

// Every builtin name, and the ones that also load without the `node:` scheme.
const BUILTINS = new Set(NODE_BUILTIN_MODULES.map((id) => id.replace(/^node:/u, "")));
const BARE = new Set(NODE_BUILTIN_MODULES.filter((id) => !id.startsWith("node:")));

/** The builtin a specifier names: `node:x`, bare `x`, or the image shim `layer/builtin/x.js`. */
function builtinOf(specifier) {
  if (typeof specifier !== "string") return undefined;
  const shim = /(?:^|\/)layer\/builtin\/(.+)\.js$/u.exec(specifier);
  if (shim) return shim[1];
  if (specifier.startsWith("node:")) {
    const id = specifier.slice(5);
    return BUILTINS.has(id) ? id : undefined;
  }
  return BARE.has(specifier) ? specifier : undefined;
}

// Files that name no builtin are not parsed.
const MENTIONS_BUILTIN = new RegExp(
  `["'\`](?:node:)?(?:${[...BUILTINS].map((id) => id.replaceAll("/", "\\/")).join("|")})["'\`]|layer/builtin/`,
  "u",
);

const members = {}; // id -> Map(member -> Set(group))
const escapes = {}; // id -> group -> count
/** @type {{ scanned: number, parsed: number, failed: string[] }} */
const files = { scanned: 0, parsed: 0, failed: [] };

function add(id, member, group) {
  const byMember = (members[id] ??= new Map());
  if (!byMember.has(member)) byMember.set(member, new Set());
  byMember.get(member).add(group);
}

const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const POSITION = new Set(["parent", "type", "start", "end", "range", "loc"]);

function children(node) {
  const result = [];
  for (const key in node) {
    if (POSITION.has(key)) continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === "string") result.push(item);
    } else if (value && typeof value.type === "string") result.push(value);
  }
  return result;
}

function patternNames(pattern, names) {
  if (!pattern) return;
  switch (pattern.type) {
    case "Identifier":
      names.push(pattern.name);
      break;
    case "ObjectPattern":
      for (const p of pattern.properties)
        patternNames(p.type === "RestElement" ? p.argument : p.value, names);
      break;
    case "ArrayPattern":
      for (const p of pattern.elements) patternNames(p, names);
      break;
    case "AssignmentPattern":
      patternNames(pattern.left, names);
      break;
    case "RestElement":
      patternNames(pattern.argument, names);
      break;
  }
}

/** Names declared in a function or program scope; block scopes fold into their function. */
function declared(scope) {
  const names = new Set();
  const add = (pattern) => {
    const found = [];
    patternNames(pattern, found);
    for (const name of found) names.add(name);
  };
  if (FUNCTION.has(scope.type)) {
    for (const param of scope.params) add(param);
    if (scope.type === "FunctionExpression" && scope.id) names.add(scope.id.name);
  }
  const stack = FUNCTION.has(scope.type) ? [scope.body] : [...scope.body];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.type === "VariableDeclarator") add(node.id);
    else if (node.type === "FunctionDeclaration" && node.id) {
      names.add(node.id.name);
      continue;
    } else if (node.type === "ClassDeclaration" && node.id) names.add(node.id.name);
    else if (node.type === "ImportDeclaration")
      for (const s of node.specifiers) names.add(s.local.name);
    else if (node.type === "CatchClause") add(node.param);
    if (FUNCTION.has(node.type)) continue;
    stack.push(...children(node));
  }
  return names;
}

const INTEROP_WRAPPER =
  /^(?:__toESM|__importDefault|__importStar|_interopRequireDefault|_interopRequireWildcard|__toCommonJS|_interop_require_default|_interop_require_wildcard|interopDefault|__require)$/u;

/** The builtin an expression evaluates to, when it is a require or import of one. */
function requireId(expression) {
  if (!expression) return undefined;
  switch (expression.type) {
    case "AwaitExpression":
      return requireId(expression.argument);
    case "ParenthesizedExpression":
      return requireId(expression.expression);
    case "SequenceExpression":
      return requireId(expression.expressions.at(-1));
    case "ImportExpression":
      return builtinOf(expression.source?.value);
    case "CallExpression":
      break;
    default:
      return undefined;
  }
  const callee = expression.callee;
  const argument = expression.arguments[0];
  const name =
    callee.type === "Identifier"
      ? callee.name
      : callee.type === "MemberExpression" && !callee.computed
        ? callee.property.name
        : undefined;
  if (name === "getBuiltinModule" || (name && /require$/iu.test(name))) {
    const id = builtinOf(argument?.value);
    if (id) return id;
  }
  // createRequire(...)("x")
  if (
    callee.type === "CallExpression" &&
    callee.callee.type === "Identifier" &&
    callee.callee.name.endsWith("createRequire")
  ) {
    return builtinOf(argument?.value);
  }
  if (name && INTEROP_WRAPPER.test(name)) return requireId(argument);
  return undefined;
}

function propertyName(member) {
  if (!member.computed)
    return member.property.type === "Identifier" ? member.property.name : undefined;
  if (member.property.type === "Literal" && typeof member.property.value === "string")
    return member.property.value;
  return "<computed>";
}

/** Records `b.m`, or `m` for `b.default.m`. */
function addMemberRead(id, node, parent, group) {
  const key = propertyName(node);
  if (key === "default" && parent?.type === "MemberExpression" && parent.object === node)
    add(id, propertyName(parent), group);
  else add(id, key, group);
}

/** Identifier positions that are not a read of the binding. */
function isBindingRead(node, parent) {
  switch (parent.type) {
    case "VariableDeclarator":
      return parent.id !== node;
    case "Property":
      return !(parent.key === node && !parent.computed && !parent.shorthand);
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
      return false;
    case "MemberExpression":
      return !(parent.property === node && !parent.computed);
    case "AssignmentExpression":
      return parent.left !== node;
    default:
      return true;
  }
}

function scanFile(file, group) {
  const code = readFileSync(file, "utf8");
  files.scanned++;
  if (!MENTIONS_BUILTIN.test(code)) return;
  let program;
  try {
    const result = parseSync(file, code, { sourceType: "unambiguous", lang: "js" });
    if (result.errors.some((e) => e.severity === "Error") && !result.program?.body?.length) {
      files.failed.push(relative(tree, file));
      return;
    }
    program = result.program;
  } catch (error) {
    files.failed.push(`${relative(tree, file)}: ${error.message}`);
    return;
  }
  files.parsed++;

  // Pass 1: direct member uses, and bindings of builtin values per function scope.
  const bindings = new Map(); // scope node -> Map(name -> id)
  const bind = (scope, name, id) => {
    if (!bindings.has(scope)) bindings.set(scope, new Map());
    bindings.get(scope).set(name, id);
  };
  const visit = (node, scopes, parent) => {
    if (FUNCTION.has(node.type)) scopes = [...scopes, node];
    const scope = scopes.at(-1);
    switch (node.type) {
      case "ImportDeclaration": {
        const id = builtinOf(node.source.value);
        if (!id) break;
        for (const s of node.specifiers) {
          const imported =
            s.type === "ImportSpecifier" ? (s.imported.name ?? s.imported.value) : "default";
          if (imported === "default" || s.type === "ImportNamespaceSpecifier")
            bind(scopes[0], s.local.name, id);
          else add(id, imported, group);
        }
        break;
      }
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration": {
        const id = builtinOf(node.source?.value);
        if (!id) break;
        if (node.type === "ExportAllDeclaration") add(id, "<re-export-all>", group);
        else for (const s of node.specifiers) add(id, s.local.name ?? s.local.value, group);
        break;
      }
      case "VariableDeclarator": {
        const id = requireId(node.init);
        if (!id) break;
        if (node.id.type === "Identifier") bind(scope, node.id.name, id);
        else if (node.id.type === "ObjectPattern") {
          for (const p of node.id.properties) {
            if (p.type === "RestElement") {
              add(id, "<rest>", group);
              continue;
            }
            const key = p.computed ? "<computed>" : (p.key.name ?? p.key.value);
            if (key === "default" && p.value.type === "Identifier") bind(scope, p.value.name, id);
            else add(id, key, group);
          }
        }
        break;
      }
      case "AssignmentExpression": {
        const id = requireId(node.right);
        if (id && node.left.type === "Identifier") bind(scope, node.left.name, id);
        break;
      }
      case "MemberExpression": {
        const id = requireId(node.object);
        if (id) addMemberRead(id, node, parent, group);
        break;
      }
      case "ImportExpression":
      case "CallExpression": {
        const id = requireId(node);
        const consumed =
          parent &&
          (parent.type === "VariableDeclarator" ||
            parent.type === "MemberExpression" ||
            parent.type === "AssignmentExpression" ||
            parent.type === "AwaitExpression" ||
            (parent.type === "CallExpression" && parent.arguments[0] === node));
        if (id && !consumed) add(id, "<module>", group);
        break;
      }
    }
    for (const child of children(node)) visit(child, scopes, node);
  };
  visit(program, [program], undefined);
  if (bindings.size === 0) return;

  // Pass 2: resolve identifier uses lexically, at function scope.
  const declarations = new Map();
  const resolveBinding = (name, scopes) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const scope = scopes[i];
      const id = bindings.get(scope)?.get(name);
      if (id) return id;
      if (!declarations.has(scope)) declarations.set(scope, declared(scope));
      if (declarations.get(scope).has(name)) return undefined;
    }
    return undefined;
  };
  const use = (node, scopes, parent) => {
    if (FUNCTION.has(node.type)) scopes = [...scopes, node];
    if (node.type === "MemberExpression" && node.object.type === "Identifier") {
      const id = resolveBinding(node.object.name, scopes);
      if (id) {
        addMemberRead(id, node, parent, group);
        if (node.computed) use(node.property, scopes, node);
        return;
      }
    }
    if (node.type === "Identifier" && parent && isBindingRead(node, parent)) {
      const id = resolveBinding(node.name, scopes);
      if (id) {
        const byGroup = (escapes[id] ??= {});
        byGroup[group] = (byGroup[group] ?? 0) + 1;
        add(id, "<escapes>", group);
      }
    }
    for (const child of children(node)) use(child, scopes, node);
  };
  use(program, [program], undefined);
}

function scanAll(paths, group) {
  for (const file of paths) {
    try {
      scanFile(file, group);
    } catch (error) {
      files.failed.push(`${relative(tree, file)}: ${error.message}`);
    }
  }
}

for (const dir of reached.keys()) scanAll(packageFiles(dir), relative(tree, dir));
scanAll([join(SANDBOX, "web/boot.js")], "web/boot.js");
const conformance = join(SANDBOX, "harness/runtime/node-conformance");
scanAll(
  readdirSync(conformance)
    .filter((name) => name.endsWith(".cjs"))
    .map((name) => join(conformance, name)),
  "conformance",
);

// ---- Output -----------------------------------------------------------------------------------

// fromEntries: member names such as `__proto__` stay own keys.
const table = Object.fromEntries(
  Object.keys(members)
    .sort()
    .map((id) => [
      id,
      Object.fromEntries(
        [...members[id]].sort(([a], [b]) => (a < b ? -1 : 1)).map(([m, g]) => [m, [...g].sort()]),
      ),
    ]),
);
writeFileSync(
  out,
  `${JSON.stringify(
    {
      image: { version: boot.version, payloadCommit: boot.payloadSource?.commit },
      reach: {
        reached: Object.fromEntries([...reached].map(([dir, why]) => [relative(tree, dir), why])),
        unresolved: [...unresolved].sort(),
      },
      files,
      members: table,
      escapes,
    },
    null,
    1,
  )}\n`,
);

console.log(`image ${boot.version} (payload ${boot.payloadSource?.commit ?? "unknown"})`);
console.log(`substitutes: ${[...SUBSTITUTE].map(([a, b]) => `${a} -> ${b}`).join(", ")}`);
console.log(
  `reach: ${reached.size} package directories from ${entries.length} entries; ` +
    `${unresolved.size} bare specifiers unresolved`,
);
for (const dir of [...reached.keys()].map((d) => relative(tree, d)).sort()) console.log(`  ${dir}`);
console.log(
  `scan: ${files.scanned} files, ${files.parsed} parsed, ${files.failed.length} failed; ` +
    `${Object.keys(table).length} builtins -> ${out}`,
);
for (const failure of files.failed) console.error(`  failed: ${failure}`);
if (files.failed.length > 0) process.exitCode = 1;
