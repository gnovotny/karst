# Authored dialect

## Scope

The authored dialect is the TypeScript and Solid a project author, human or product agent, may
write in project source, and the closed set of forms the system refuses. It owns:

- the rule that decides every construct: Solid 2, with Solid Router, is the dialect;
- the statement, expression, declaration, module and JSX forms normalization admits, and the
  diagnostic each refused form carries;
- native intrinsic elements: tag spelling and classification, admission through the installed
  Solid JSX declarations, the `className` input alias, authored `id` as ordinary data, and
  lowercase event attributes;
- `class` and `style` value forms;
- the `node:` builtin import policy, `import.meta.env` and `process`;
- the profile registry: one judged row per authored construct against a pinned Solid
  comparison target, its exclusions and its lint.

How admitted source is represented, printed and identified is [NF / IR](nf-ir.md)'s. Which
executor and interpreter profile runs a module, the strict and relaxed host binding tables and
server functions are [Execution](execution.md)'s. The order of admission stages, the type
checker's selection and verdict mechanics and URL import vendoring are
[Preparation & admission](preparation-and-admission.md)'s. The `execution.nodeBuiltinImports`
setting is listed in [Project](project.md); its policy is stated here. The Tailwind pipeline, stylesheet selection and KST_CLASS_STRING_NOT_STATIC are
[Styling](styling.md)'s. File routes are [Client delivery](client-delivery.md)'s; Solid data
operations and `karst/db` are [Data](data.md)'s; catalog components are [Catalog](catalog.md)'s.
Host-side enforcement that no authored program spells is not a dialect rule.

The modules are `packages/nf-transform/src/`: `normalize.ts` (TypeScript and TSX to NF, every
KST_UNSUPPORTED_SOURCE_FORM `unsupported` arm, the JSX attribute walk), `handler-value.ts` (lowercase event
attributes), `class-attribute-alias.ts` and `project-rewrites.ts` (the `className` alias, its
opt-in source rewrite, the hydration-island refusal), `project.ts` (Node builtin policy) and
`dts.ts` (the `className` typing augmentation). `packages/nf-core/src/`
holds `native-intrinsic.ts` (`isNativeIntrinsicTagName`), `kinds.ts` (the operator sets) and
`platform-controls.ts`. `packages/authoring/src/project-derive.ts` resolves JSX tags and
`component-instances.ts` holds the component-body gates. Native type admission is the installed
checker verdict (`packages/authoring/src/project-installed-checker-verdict.ts`), with class and
style repairs from `packages/ts-checker/src/intrinsic-type-repair.ts`. The profile registry is
`packages/authoring-surface/src/registry/profile.ts` with types in `packages/authoring-surface/src/profile.ts`, validated by
`scripts/lint-profile-registry.mjs` and rendered by `scripts/gen-guidance.mjs`. The served guidance topic
`packages/authoring-surface/guidance/gaps-and-restrictions.md` teaches the refused forms and their alternatives.

## Contract

### Refusals

A refused form never admits and never degrades silently. Normalization throws `NormalizeError`
(`packages/nf-transform/src/proto.ts`) with a stable code, a detail naming the form and a typed
repair; the repair params carry `candidateStart`, `candidateEnd`, `candidateLine` and
`candidateColumn` for the authored span. The terminal arm reports
`unsupported syntax in normal form v0.1: <SyntaxKind>`; a form with a known alternative reports a
message naming it. Derivation refusals (`ComponentGateError`, `component-instances.ts`) and the
type verdict (KST_TYPE_ERROR) use the same diagnostic shape. Refusals address the author's bytes, not
a repaired or reprinted copy.

### The `className` alias

`canonicalClassAttributeName(name)` maps `className` to `class` and leaves every other name.
`classNameAttributeNameSpans(sourceFile)` returns the spans of JSX attribute names spelled
`className` in source order; the `className-to-class` rewrite rule (`project-rewrites.ts`) edits
exactly those spans when auto-repair is on. The dialect declarations and the project's
`karst-env.d.ts` augment `@solidjs/web/jsx-runtime` `JSX.ElementAttributes<T>` with
`className?: JSX.ElementAttributes<T>["class"]` (`emitClassNameAliasAugmentation`, `dts.ts`), so
stored source that keeps the alias type-checks.

### Profile registry

`packages/authoring-surface/src/registry/profile.ts` exports `PROFILE` (one `ProfileRow` per construct),
`OUT_OF_UNIVERSE` (roster members with no row, each a `ProfileExclusion` with its reason) and
`ROSTER_EXPANSIONS`. A row records the construct, its roster claims (`rosterOrigin`, or `null`
for an addition no roster names), owner, comparison target and version, classification, how far
normalization decides its member list (`normalizationMemberAuthority`: `full` · `partial` · `none`),
observable obligations, documented divergence, behavioral family, eject mapping, its authored
members (each with a label, a summary, an `exercises` pin and admitting witness modules), a
`baseline` module exercising no member, and pinned refusals (code, reason tail, source).

| Classification | Relationship to the pinned comparison |
|---|---|
| `exact` | Same observable behavior for the admitted slice. |
| `strengthened` | Same behavior plus a stricter guarantee. |
| `adapted` | A different interface to the same concept. |
| `divergent` | Materially different behavior under a shared or nearby name. |
| `unsupported` | No admitted corresponding construct. |

The rosters the registry accounts for are `PROFILE_ROSTERS` in `scripts/lint-profile-registry.mjs`:
`AUTHORED_DECLARATION_KINDS`, `ACTION_DECL_KINDS`, `QUERY_DECL_KINDS`,
`SERVER_OPERATION_DECLARATION_KINDS` and `SERVER_QUERY_DECLARATION_KINDS`, read from the
`@karst/nf-core` index exports.

### Diagnostics

| Code | Meaning |
|---|---|
| KST_PARSE_ERROR | Source does not parse. |
| KST_UNSUPPORTED_SOURCE_FORM | Parses, but outside the NF coverage slice; also every `import.meta` form but `import.meta.env`, an `await` outside an async function or a `yield` outside a generator function, and hydration-island heads. |
| KST_TYPE_ERROR | The selected installed checker's type verdict, including native tag, attribute, event, ref and class/style types; optional repair names the attribute, expected and actual types. |
| KST_SOURCE_NESTING_DEPTH_EXCEEDED | Source or NF nesting exceeds `MAX_NF_DEPTH` (1,500). |
| KST_INVALID_JSX_ATTRIBUTE_OR_CHILD | JSX attribute or child grammar: duplicate attribute, namespaced tag, value outside a slot grammar, a literal event or `For.keyed` value, an uninvoked getter in `Show.when`. |
| KST_UNRESOLVED_IDENTIFIER | Unresolved element reference. |
| KST_ELEMENT_BINDING_INVALID | Element binding refused: a tag that resolves to no component, a platform control slot outside its grammar, or an event handler bound to a mutable `useAction` invoker. |
| KST_IMPORT_EXPORT_FORM_UNSUPPORTED | Module surface outside the admitted subset: anonymous or expression defaults, defaults on server declarations, default re-exports, renamed exports, star exports, namespace imports of project modules, default imports of `karst` and `karst/*` modules; any default import in a program module. |
| KST_UNRESOLVED_IMPORT | Import does not resolve. |
| KST_RESERVED_BINDING_NAME | A binding name reserved under strict module rules, under a derived prefix `__h_`, `__m_`, `__t_`, `__pc_`, `__pm_`, or a platform control-flow name; or a client binding spelled as the name Karst emits for a module-scope binding of its file (`name$` and 32 hex digits of its path hash), refused by the Solid compile lane. |
| KST_COMPONENT_DECLARATION_FORM_INVALID | Component or local declaration grammar. |
| KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION | A server function bound by name as a handler prop of a custom component declared in the same module. |
| KST_SIDE_EFFECT_IMPORT_UNSUPPORTED | A side-effect import of a package; a CSS import in a `"use server"` module or escaping the project ([Styling](styling.md)). |
| KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED | An inline event arrow whose body holds JSX or whose parameter pattern has a computed key. |
| KST_SERVER_FUNCTION_INVALID | Server-function admission: a misplaced `"use server"` directive or a template-literal marker; a named server function that is nested, unnamed or bodiless (an overload), has a modifier other than `export`/`async` or a default, destructured or pattern-rest parameter, is a generator or a component, or returns JSX; a marked object method; an inline server function outside its grammar; client code capturing a nested server function; a collection operation outside a compiled server function. |
| KST_NODE_BUILTIN_IMPORT | Authored Node builtin import refused; repair `replace-node-builtin-import` `{specifier,setting}`. |
| KST_SQL_ON_SQLITE_PROJECT | SQL against the Postgres schema on a SQLite project; repair `rewrite-sql-to-collections` `{specifier,setting}`. |
| KST_COLLECTION_NAME_RESERVED | A collection name with a prefix SQLite reserves; repair `rename-reserved-collection` `{collection,prefix}`. |
| KST_LOWERCASE_EVENT_ATTRIBUTE | A lowercase event attribute on a native element holds a function, or an `on:` attribute has any value; repair `rename-event-attribute`. |
| KST_IMPORT_META_ENV_ACCESS_INVALID | `import.meta.env` read of a non-`PUBLIC_` name, or a write to it. |
| KST_CLIENT_READS_PROCESS | Client code reads `process`. |
| KST_PROTOTYPE_MEMBER_IN_SOURCE | `__proto__`, `constructor` or `prototype` member, index or prop-path key in a component body. |
| KST_JSX_TEXT_NOT_PRINTABLE | JSX text the Solid compiler would not render identically to its NF form; repair `rewrite-jsx-text` `{reason, reference?}`. |
| KST_RESERVED_WORD_REFERENCE | A reference reads a word reserved under strict module rules; repair `fix-parse-error` `{name}`. |
| KST_DUPLICATE_TYPE_NAME | A type name bound twice in one file (a type alias beside another type declaration, or a type-only import); repair `rename-declaration` `{name}`. |
| KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE | A `collection()` declaration that is not a top-level `const` binding with literal arguments; repair `restructure-for-statement-lane` `{reason}`. |
| KST_DUPLICATE_DECLARATION | A module value name bound twice: two value declarations, or a value import and a value declaration; repair `rename-declaration` `{name?}`. |

There is no native intrinsic gate. No code repeats a TypeScript error. A write in a read position
admits.

## Rules

### Solid is the dialect

- Solid 2 and Solid Router are the specification. A construct Solid spells is written with
  Solid's spelling: Karst has no wrapper or renamed form of it. The one input alias Karst
  accepts beyond Solid is `className` for `class`, which lowers to Solid's spelling before NF.
- A Karst refusal of valid Solid is a defect, not a documented divergence. A profile row
  classified `adapted` or `divergent` records where Karst differs from its comparison target;
  the `className` row is `divergent` because Karst accepts more than Solid (the alias) and
  prices dynamic class values, not because it refuses valid Solid.
- Exact API compatibility, TypeScript source coverage and production-path behavior are separate
  axes; admitting a construct's spelling is not a claim on the other two.
- Native tag, attribute, event, ref and component-prop validity come from the installed Solid
  declarations through the type verdict (KST_TYPE_ERROR). Karst keeps no tag, attribute, event or
  ARIA roster of its own.

### Statements and expressions

- Admitted statements: `const` and `let` declarations (identifier, array or object pattern),
  expression statements, blocks, `return`, `throw`, `try`/`catch`/`finally`, `if`, `while`,
  `for…of` and `for await…of` with one declaration, C-style `for`, `switch`, unlabelled `break`
  and `continue`, named function declarations (sync, async, generator, async generator) and, at
  module top level, their bodiless overload signatures (`[export] function f(a: string): string;`,
  erased; the strict interpreter refuses them KST_EXECUTION_PROFILE_UNSUPPORTED naming `"use relaxed"`, and a server
  function's overloads refuse KST_SERVER_FUNCTION_INVALID), `type`
  aliases and `interface`s (interfaces of one name merge, and a type alias sharing a type name
  refuses KST_DUPLICATE_TYPE_NAME; one below module top level that reuses a name the module binds as a type, a
  type alias, interface, class, enum or import, refuses KST_UNSUPPORTED_SOURCE_FORM), and at module top level only,
  named class declarations, enum declarations and `declare global` blocks.
- A `declare global` block holds interfaces, type aliases and `var`, `let` or `const`
  declarations with a type and no initializer. They are global, bind no module name, and every
  executor erases the block, except the strict interpreter, which refuses it KST_EXECUTION_PROFILE_UNSUPPORTED naming
  `"use relaxed"`. A bare identifier read of such a variable refuses KST_UNRESOLVED_IDENTIFIER; `globalThis.x` and
  `window.x` read it as in TypeScript. A namespace, enum,
  class, function, modifier or other declaration in the block refuses KST_UNSUPPORTED_SOURCE_FORM naming it. An
  edit to a module holding one checks the whole project.
- A class declaration admits `extends` with an identifier or member-path operand; instance and
  static fields, with or without initializer, optional (`x?: T`) or definite (`x!: T`); one
  constructor; instance and static methods, getters and setters; `#private` fields, methods and
  accessors, instance or static, read, called and written as `this.#x` (`this.#f?.()` included);
  instance members keyed `[Symbol.iterator]` or `[Symbol.asyncIterator]` (`*[Symbol.iterator]()`)
  in a module that does not bind `Symbol`; bodiless method overload signatures and bodiless
  optional methods (`m?(): void;`), erased as function overloads are; `super(...)` in a derived constructor and `super.x` /
  `super[k]` reads in members; type parameters, `implements` and the erased modifiers `public`,
  `private`, `protected`, `readonly` and `override`. It behaves as the installed TypeScript at
  `target: ESNext`: fields use define semantics and an optional field is an own property holding
  `undefined`. A member key written as a string starting with `#`, `#constructor`, and a `#x`
  inside an optional chain (`a?.#x`) refuse KST_UNSUPPORTED_SOURCE_FORM. Other class forms refuse KST_CLASS_FORM_UNSUPPORTED with a
  typed repair ([reasons](diagnostics.md#kst_class_form_unsupported-reason-details)): a `#x in o` brand check,
  static blocks, decorators, class expressions, nested class declarations, call heritage, other
  computed member keys, parameter properties, `accessor` fields, `abstract`, constructor, private
  and computed-key overloads, index signatures, `declare` fields, optional methods with a body,
  `super.x = v` writes and a `__proto__` member key. `export default class` refuses KST_IMPORT_EXPORT_FORM_UNSUPPORTED. The
  relaxed interpreter runs `#private` and computed-key members; the strict one refuses them with
  every class form KST_EXECUTION_PROFILE_UNSUPPORTED.
- An enum declaration (`enum` or `const enum`) names its members with identifiers or string
  literals. A member initializer is a string literal, or a numeric constant expression: number
  literals, numeric members of the same enum declared earlier (`A`, `E.A` or `E["A"]`), and unary
  `+` `-` and binary `+` `-` `*` `/` `%` over these. Bitwise operators, `~` and `**` refuse with
  every other expression. A string under an operator, a read of a string member and a value of
  `-0` refuse: the client and server emitters build different objects for them (`+"7"` is `"7"` on
  one, `-0` is `0` on the server). A member valued `Infinity` or `NaN` refuses when its module
  binds that name: both emitters write the value as the identifier. A member without an
  initializer takes the previous number plus one, 0 first. It behaves as the installed TypeScript
  emits it under `isolatedModules`: an object holding each member's value and, for a number, the
  member's name under that value (`E[0]` is `"A"`); a `const enum` is the same object, not
  inlined. A nested enum, `declare enum`, two enums of one name, a computed or numeric member name
  and any other initializer refuse KST_UNSUPPORTED_SOURCE_FORM. Strict interpretation refuses an enum KST_EXECUTION_PROFILE_UNSUPPORTED
  ([Interpreter limits](interpreter-limits.md)).
- Admitted expressions: literals except BigInt, template literals, `this`, identifiers,
  member and index access, optional chains (`?.` member, index and call), calls, `new` (no spread
  argument), arrows and function expressions (sync or async; function expressions also generator),
  object literals with properties, shorthand, spread, computed keys and methods, array literals
  with spread, conditional, unary `-` `+` `!` `~` `typeof` `void`, update `++`/`--`, `as`, non-null `!`,
  `await` and `yield`, dynamic `import()` with one specifier, destructuring assignment, and JSX.
  A destructuring assignment (`[a, b] = [b, a]`, `({ k: o.x = 1, ...rest } = v)`) takes a plain `=`;
  its leaves are identifiers, member and index targets or nested patterns, with holes, defaults and
  a last rest element (an object rest writes no pattern). A compound operator on a pattern refuses
  KST_UNSUPPORTED_SOURCE_FORM. Analysis reads each element in JavaScript's order (the leaf's object and key
  expression, the element read, the default, the key's conversion to a property key, the store),
  as it reads a plain `=` (object, key expression, right side, key conversion, store), so a leaf
  writes a module `let` as a plain `=` does. Relaxed interpretation runs it in the same order,
  except that it converts a member leaf's key before the element read, as it does for a plain `=`;
  no completing program observes the difference, since a primitive key runs no authored code and
  an object key refuses KST_INTERPRETED_FORM_UNSUPPORTED.
  A regex literal keeps its authored pattern and flags (`/a/` and `/\x61/` differ) and is a fresh
  `RegExp` per evaluation. The relaxed interpreter admits `import()` only of a module of the same
  partition, and strict interpretation refuses `import()`, object-literal methods, regex literals and
  destructuring assignment ([Interpreter limits](interpreter-limits.md)).
- Admitted operators: binary `,` `+` `-` `*` `/` `%` `<` `<=` `>` `>=` `==` `!=` `===` `!==` `in`
  `instanceof` `&` `|` `^` `<<` `>>` `>>>` `**`; logical `&&` `||` `??`; assignment `=` `+=` `-=`
  `*=` `/=` `%=` `&=` `|=` `^=` `<<=` `>>=` `>>>=` `**=` (`kinds.ts`). A unary or `await` left
  operand of `**` keeps its parentheses (`(-a) ** b`); `**` groups to the right.
- `await` and `for await` outside an async function, and `yield` outside a generator function,
  refuse KST_UNSUPPORTED_SOURCE_FORM; the nearest enclosing function decides. In any other function the word is no
  keyword (`await <b />` does not parse, `await (x)` is a call), and module evaluation is
  synchronous and is no generator body. The NF executor refuses an edit that leaves one so placed,
  whether it inserts it or moves it or removes its function's `async` or `*`.
- Parameters may be optional (`a?: T`), defaulted, destructured or rest. In binding patterns a
  computed key refuses KST_UNSUPPORTED_SOURCE_FORM and a rest target must be a simple identifier. A function, method
  or function expression may declare TypeScript's `this` parameter first
  (`function f(this: HTMLElement, e: MouseEvent)`): it types the receiver, takes no argument and
  is erased, so `onClick={f}` runs `f` with the element as `this`. One placed later refuses
  KST_UNSUPPORTED_SOURCE_FORM, as does one on a getter or setter. A server function's (named, inline or a
  `"use server"` module's exported function expression) refuses KST_SERVER_FUNCTION_INVALID, a component's KST_COMPONENT_DECLARATION_FORM_INVALID,
  and an arrow's, which binds a parameter named `this`, KST_RESERVED_BINDING_NAME. Type parameters may
  carry constraints and defaults; `in`/`out` variance refuses KST_UNSUPPORTED_SOURCE_FORM, and so does `const` on a
  type alias or interface type parameter.
- Everything else refuses KST_UNSUPPORTED_SOURCE_FORM, including:
  `namespace`, `declare` outside `declare global`, `var` and `using` declarations, definite-assignment `!` declarators,
  `do…while`, `for…in`, labels, `debugger`, `delete`, logical compound assignments,
  BigInt literals, object-literal getters and setters, `new.target`, `satisfies`, array holes and shorthand initializers outside
  an assignment pattern, and tagged
  templates outside a server function body.
- `import.meta.env` is the one admitted `import.meta` form. It is the public environment object:
  a read of a name starting `PUBLIC_` admits; any other static name, and any assignment to it,
  refuses KST_IMPORT_META_ENV_ACCESS_INVALID.
- Client code has no `process`; a free `process` read in code that runs on the client refuses
  KST_CLIENT_READS_PROCESS. Server code reads `process.env`.
- Nesting deeper than `MAX_NF_DEPTH` refuses KST_SOURCE_NESTING_DEPTH_EXCEEDED before a host stack overflow can occur.

### Modules and imports

- Named imports and exports are admitted. `export *`, renamed exports (`export { f as g }`),
  default re-exports, anonymous and expression defaults, and namespace imports of project modules
  refuse KST_IMPORT_EXPORT_FORM_UNSUPPORTED. `export default` is admitted only on a named client function declaration, or
  as `export default Name` for one same-file component.
- Default imports of project modules bind that module's default declaration; default imports of
  npm packages (`import clsx from "clsx"`) bind the package's default export. Both spellings
  (`import X from` and `import { default as X } from`) print as `import X from`. Default imports
  of `karst` and `karst/*` modules refuse KST_IMPORT_EXPORT_FORM_UNSUPPORTED. A program module admits no default import: program
  assembly refuses one with KST_IMPORT_EXPORT_FORM_UNSUPPORTED `{importingModulePath,localName,specifier}`.
- As in ESM, a named import of a default-only declaration (`import { App }` against
  `export default function App`) and a default import of a module with no default refuse KST_UNRESOLVED_IMPORT;
  the detail names the form the module does export, and a module's repair candidates include
  `default` when it has one (`defaultImportMismatchDetailV1`, `boundExportNames`, `project.ts`).
- A named or default binding of an import statement other than `import type` takes its mode from
  its use, not its spelling: it is a value binding when the module reads its local in a value
  position (an expression, a component JSX tag or `use:` directive, a router `action` or `query`
  a declaration wraps, or the `karst/db` `collection` marker) and no module value declaration binds
  the name, and a type binding otherwise (`moduleValueReadsV1`, `import-routing.ts`). A read of a
  name a module value declaration also binds does not upgrade a `{ type X }` binding: it reads the
  declaration. As in
  TypeScript, an intrinsic tag (`<title>`) reads no binding, and a tag a parameter or local binds
  reads that binding. `import { Accessor, createSignal } from "solid-js"` with `Accessor` read only
  in types prints as `import { type Accessor, createSignal }`; an unread default binding prints as
  `import { type default as X } from`, so a later edit that reads it keeps the statement. A read
  `{ type X }` is a value binding (the checker refuses that text, TS1361). Only value bindings enter the import manifest, so neither executor imports or binds a
  type binding, and an import whose bindings are all type bindings neither evaluates nor binds its
  target, as TypeScript's import elision does. Its package stays on the client library roster,
  which follows the statement's form ([Client delivery](client-delivery.md)). A namespace import
  keeps its spelling's mode.
- An `import()` is constant when its specifier is a string literal, a template literal without
  substitutions, a `+` of these, or a name the module binds exactly once, to a `const` initialized
  with one, when every `import()` of that name is in the `const`'s scope (`constantImportSpecifierV1`,
  nf-core `static-string.ts`). Every reader of `import()` specifiers (the import checks below,
  URL imports ([Project](project.md#url-imports)), server placement and helper ownership, effects
  analysis, interpreted linking and the client import table
  ([Client delivery](client-delivery.md#components-and-elements-at-runtime))) treats it as the
  literal it equals; any other `import()` is checked only by the table when it runs.
- A constant project `import()` specifier that resolves to no project module refuses KST_UNRESOLVED_IMPORT
  `fix-import` `{specifier, reason: "missing-module"}`.
- A type binding names a type or value export of its target: a misspelled name, or a project name
  with no export, refuses KST_UNRESOLVED_IMPORT `fix-import`. A value read of a type-only export refuses
  KST_UNRESOLVED_IMPORT.
- As in ESM, a value import binding and a module value declaration of one name refuse KST_DUPLICATE_DECLARATION
  `rename-declaration` `{name}`; a type binding beside a value of its name is admitted.
- `karst/*` specifiers are a closed roster: in every file `karst/auth`, `karst/db`, `karst/storage` and
  `karst/db/schema` tables; in a client-tier file (server bodies included) also the classified `karst/catalog` names
  and the named exports of `karst/catalog/logic`, `karst/chat`, `karst/programs`, `karst/reactive-data` and
  `karst/templates`. `@karst/*` is private. Others refuse KST_UNRESOLVED_IMPORT. A type binding is also admitted from the type
  roster (`AUTHOR_IMPORTABLE_TYPE_EXPORTS`; `karst/catalog` has `AppConfig` and `RecordColors`).
- Authored Node builtin imports are denied by default on every runtime. Every static value import
  binding and constant `import()` of a `node:` specifier refuses KST_NODE_BUILTIN_IMPORT, in client and server
  files, compiled or interpreted, before any executor-specific admission. In a server-tier file a
  bare builtin name (`fs`, `path`, the `NODE_BUILTIN_MODULE_NAMES` roster in `project.ts`) refuses
  the same way; in a client file a bare name is an ordinary package (`buffer`, `events`). A type
  binding of a builtin is admitted.
- A native project admits them only when `karst.config.json` sets
  `execution.nodeBuiltinImports: true`, a startup setting a human changes and that takes effect on
  restart; admission passes it to normalization as `nodeBuiltinImports: "admitted"`. Server
  emission rewrites an admitted bare name to its `node:` specifier and refuses with KST_NODE_BUILTIN_IMPORT a
  bare name that reaches it without the opt-in. The browser runtime refuses them whatever the
  setting. Programs refuse them with KST_PROGRAM_IMPORT_NOT_BINDABLE `node-builtin`.
- KST_NODE_BUILTIN_IMPORT carries `{specifier,setting}` and the importing file's candidate span. Repairs remove
  the import or replace it with a Karst capability (`karst/db`, `karst/storage`,
  `karst/auth`), an admitted package or a Web-standard global.
- With `databaseEngine: "sqlite"` in the admission configuration, normalization refuses KST_SQL_ON_SQLITE_PROJECT for
  a static value import of `drizzle` from `karst/db`, of `karst/db/schema`, or of `drizzle-orm` or an entry
  under it, and for a constant `import()` of the last two. Paths that re-read admitted source pass no
  engine, among them an upgrade's derivation of the accepted head (`rereadAdmitted`), so a folder
  project's held start clears on the first save that rewrites the import; a history-sourced project's
  message says to set the kind back and restart first. `drizzle` reached through a
  namespace, in either executor, refuses at run time (KST_DRIZZLE_ON_SQLITE_AT_RUNTIME): the Worker installs a
  refuser as that export only, so collection installation is unaffected. A collection whose lower-case
  name starts `karst_` or `sqlite_` refuses KST_COLLECTION_NAME_RESERVED; every Karst table and index in the file takes
  `karst_`, so this keeps a collection's table out of Karst's.
- A side-effect import (`import "…"`) of a package refuses KST_SIDE_EFFECT_IMPORT_UNSUPPORTED. A project `.ts` or `.tsx`
  side-effect import admits, and so does a project CSS side-effect import outside a
  `"use server"` module; what CSS it selects is [Styling](styling.md)'s.
- A JSX head naming `NoHydration`, `Hydration` or `HydrationScript` from `solid-js` or
  `@solidjs/web` refuses KST_UNSUPPORTED_SOURCE_FORM: island hydration is not supported.

### Declarations

- A component is a top-level named capitalized `function` or arrow const
  `const Name = (…) => …`, with zero or one parameter; an arrow's expression body is admitted as a
  block returning it. A present parameter needs a type annotation, unless the arrow const's
  declarator carries a type. Any declarator type is admitted, including `: any`, function types,
  `VoidComponent` and `FlowComponent` (`const Name: Component<P> = (props) => …`); it resolves in
  the module scope, not the component's, and the checker reads it as the props contract, so a use passing
  a wrong prop refuses KST_TYPE_ERROR at the use. An NF props edit (`rename` with `prop`,
  `parameter.add`) of such a component refuses with reason `target`. A capitalized async, generator
  or multi-parameter function, a function expression or `let` binding in component position, and
  malformed parameter shapes refuse
  KST_COMPONENT_DECLARATION_FORM_INVALID with a typed `reason`. An async, generator or
  multi-parameter function value takes reason `not-a-component` in every spelling, a `let` binding
  or function expression included, and its message and `rename` name the lowercase spelling (with a
  leading `_` when that is a reserved word: `In` → `_in`); any other function expression or `let` binding
  takes `component-declaration-form` with the component spelling. Props locals and block declarations share one namespace; a
  duplicate binding refuses KST_COMPONENT_DECLARATION_FORM_INVALID. Return shape is not component grammar: early, multiple,
  branch, bare and absent returns are kept as written, an optional declared return type is kept,
  and the complete function's inferred result is checked against the installed `solid-js`
  `Element` by the verdict (KST_TYPE_ERROR).
- Component-local functions use the ordinary parameter grammar and may be generic. A
  component-local generator function, an exported body declaration, and a setup-time read of a
  component-local binding before its initialization (the read JavaScript would throw on), in the
  body, in a Solid callback that runs during setup (`createMemo(() => later)`) or in a helper that
  setup calls (`const value = readLater();`), refuse KST_COMPONENT_DECLARATION_FORM_INVALID. Function declarations are hoisted
  as in JavaScript.
- `Show`, `For`, `Switch`, `Loading` and `Errored` always resolve to Solid's control-flow
  components. A value binding of one of those names at any scope (a declaration, a parameter, or
  an import) refuses KST_RESERVED_BINDING_NAME with repair `rename-declaration` `{name}`, unless it is that control's
  own same-name import from `solid-js` or `@solidjs/web`, which re-exports it
  (`import { Show } from "solid-js"`). Type aliases, interfaces and type parameters of those
  names admit.
- Binding names reserved under strict module rules, and names under `__h_`, `__m_`, `__t_`,
  `__pc_` or `__pm_`, refuse KST_RESERVED_BINDING_NAME.
- A `"use server"` directive is the first non-empty statement of its module or function body
  (empty `;` statements are skipped); after any other statement, `"use strict"` included, it
  refuses KST_SERVER_FUNCTION_INVALID. What a server function may do is [Execution](execution.md)'s.
- A named server function is a top-level function declaration with a body whose first non-empty
  statement is `"use server"`; in a `"use server"` module every exported named function
  declaration is one without its own directive. Its only modifiers are `export` and `async`, and
  each parameter is a plain identifier, optional (`x?`) admitted, with an optional final rest
  parameter (`...args`) that binds exactly the arguments the caller sent past the named ones, so
  `args.length` tells an omitted argument from an explicit `undefined`. A nested, unnamed or
  bodiless (overload) declaration, another modifier, a default or destructured parameter, a rest
  parameter whose target is a pattern, a generator, a capitalized (component) name, a JSX return,
  and a `"use server"` object method refuse KST_SERVER_FUNCTION_INVALID.
- A top-level `const f = GET(fn)` outside a `"use server"` module, with `GET` the
  `@solidjs/web/server-functions` import (a named import under any local name, or `S.GET` of a
  namespace import) and `fn` an arrow or function expression whose body opens with `"use server"`,
  is the named server function `f`, under the rules above ([NF IR](nf-ir.md#representation) has its
  node). A function expression is anonymous or named `f`. A type annotation on `f`, a function
  expression of another name, a generator, and a modifier other than `async` refuse
  KST_SERVER_FUNCTION_INVALID; so do the shape as one declarator of a multi-declarator `const`
  (declare `f` in its own `const` statement) and a `"use server"` module export initialized by
  `GET(...)`, which Solid cannot build because every such export is already a server function. A
  comment inside the definition head (`export /* c */ const f = GET(`, `const f /* c */ =`,
  `GET(/* c */ async`, `GET( // c`) refuses KST_COMMENT_PLACEMENT_UNSUPPORTED when the module is
  printed. A server module emits the definition as `const f = fn` (`stripTierMarker`); the host's
  transport serves `f`, and client code binds it as any named server function.
- An inline server function is an arrow or anonymous, non-generator function expression, sync or
  `async`, with a block body whose first non-empty statement is the one `"use server"` directive.
  A named or generator function expression, a second directive, a template-literal marker, and a
  parameter that is not a required plain identifier refuse KST_SERVER_FUNCTION_INVALID. Only an `async` one may
  `await`.

### JSX

- Duplicate attribute names refuse KST_INVALID_JSX_ATTRIBUTE_OR_CHILD, compared after the `className` alias resolves.
- Spread attributes keep source order: a later explicit attribute wins over an earlier spread.
- Namespaced tag names (`<svg:rect>`) refuse KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. Namespaced attribute names
  (`xmlns:xlink`) keep their exact key.
- JSX, fragments included, is an ordinary value anywhere in client code, module scope included
  (`const header = <h1 />`, run once at load); in server code it refuses KST_JSX_IN_SERVER_CODE.
- `ref` takes any expression Solid accepts: an identifier, an arrow callback, a forwarded prop
  (`ref={props.ref}`), a member (`ref={obj.el}`), a call (`ref={mk()}`) or an array. It is an
  ordinary Solid ref evaluated at the element, never a read-position lift. In a program (interpreted) program, qualification refuses any other ref form (a
  conditional, `??` or `||`, an optional chain, JSX) with KST_EXECUTION_PROFILE_UNSUPPORTED kind `ref-expression`
  ([NF / IR](nf-ir.md)).
- On a native element, an attribute named `on[a-z]…` whose value is a function or arrow, or named
  `on:…` with any value, refuses KST_LOWERCASE_EVENT_ATTRIBUTE with the camelCase replacement: Solid 2 treats a lowercase
  name as a plain attribute, so the function would render as text, and its compiler refuses the
  namespace. A string `on[a-z]…` value stays an attribute, and a component prop of that name is the
  component's own. Solid's compiler also refuses `oncapture:`, `attr:`, `bool:`, `use:` and
  `classList` on a native element, which surfaces as a JSX compile failure carrying its message.
- JSX text with no NF form that the Solid compiler renders identically refuses KST_JSX_TEXT_NOT_PRINTABLE with
  `rewrite-jsx-text` and a closed `reason`: `ambiguous-reference`, `non-space-whitespace`,
  `raw-text-element`, `split-text` or `spread-content`. `spread-content` is content that renders
  nothing (whitespace, `{}`, a comment) under an intrinsic element with a spread attribute: the
  compiler passes `spread(el, props, true)` from the raw children and keeps the spread's
  `children` out, while the printed element, with that content dropped, would render them.

How the values below are represented (prop reads, lifted read expressions, platform slots,
component declarations) is [NF / IR](nf-ir.md)'s.

### Attribute and child values

- In client code, attribute values and expression children are ordinary expressions, JSX included;
  an identifier resolves lexically, by import or as an open-client ambient name, else KST_UNRESOLVED_IDENTIFIER.
- A constant expression that is not a literal (`{1 + 2}`, `{{ ["x"]: 1 }}`) in an attribute or
  child admits. It stays inline at its authored site with no memo lift.
- A write (assignment, update or setter call) in an attribute, child, `ref` or control slot
  expression admits and runs whenever Solid evaluates that expression, as in stock Solid's
  production build: `{setTotal(count() * 10)}` sets `total` on every change of `count`.
- A spread attribute keeps an ordinary expression. Admission never evaluates it; the Solid
  compiler owns merging, getters, events, refs and children, and the type verdict checks the
  merged props.
- An object literal value admits property and spread members
  (`style={{ ...props.style, color: c() }}`), and an array literal value admits spread elements
  (`items={[...xs(), 9]}`). Canonical print writes the literal back as written. A method or
  accessor member, or an array hole, at the top level of that literal refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD; a
  component value that contains JSX takes the general expression path instead.
- Ordinary value-attribute calls (`class={makeClass()}`, `title={makeTitle()}`) and
  expression-child calls (`<Text>{revenue()}</Text>`) keep their call, whatever component-body or
  top-level function they name; the type verdict checks the result. A bare call of a
  function-valued prop as a child (`{renderItem()}`) calls it through its prop read. Derivation resolves
  the actual binding, so a signal or memo getter keeps its read edge and a helper is never
  mistaken for a getter. Admission never calls a helper.

### Event handlers

- An `on[A-Z]` attribute takes any expression, evaluated at the element and passed as written:
  an identifier, a member (`onClick={api.press}`, no receiver binding), a call returning the
  handler (`onClick={api.make(setCount)}`), a conditional, `undefined`, a bound-handler array or
  an inline arrow. A string, number, boolean, template or object literal, or a JSX element or
  fragment, is never a handler and refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD; programs are not type-checked, so this stays a refusal.
- An inline arrow takes the ordinary parameter grammar (defaults, optional, rest, patterns, type
  parameters) and may be async. A JSX body or a computed key in a parameter pattern refuses
  KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED.
- A native element's handler receives the browser event unchanged. Handler and payload
  compatibility is the type verdict's (KST_TYPE_ERROR), for catalog components too: there is no
  contract registry, and the installed Solid checker verdict checks their declared events.
  Parameter shape or annotation projects nothing.

### Props

- In a component, `props.<prop>.<path>` with an annotated parameter, and `<alias>.<path>` or
  `<alias>` with a destructured one, are reactive prop reads. Function parameters, block, catch,
  loop and template bindings shadow the props local as in JavaScript.
- A nested prop write `props.raw.text = value` is an ordinary mutation of the receiver
  `props.raw`: the receiver is resolved before the right-hand side, plain `=` never reads the
  final member, and compound assignment reads it first. Writing the prop itself
  (`props.label = value`) refuses KST_UNSUPPORTED_SOURCE_FORM.
- The full parameter annotation is kept, including unions, callbacks, children, project aliases
  and type-only imports. The type verdict checks the body and every JSX use against it; Karst
  derives no second props model. The open client passes prop and callback references as they are,
  without cloning, freezing or serializing.

### Control-flow components

- `Show.when` takes an ordinary expression, constants included. A known signal or memo getter
  named without being called (`when={editing}`) refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
- `For.each` takes any expression; installed overloads decide array and keyed-mode
  compatibility. Derivation neither evaluates it nor wraps it.
- `For.keyed` takes `true`, `false` or any selector expression (`keyed={keyOf}`); a literal or JSX
  value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
- The `For` child callback takes any parameter list the installed overload accepts (optional,
  rest and type parameters included); the `keyed` mode decides which are accessors. An async
  callback refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. It may return any component value.
- `fallback` on `Show`, `For`, `Switch` and `Loading` takes any component value; `Errored.fallback`
  also takes a callback receiving the error accessor and a reset function. Installed types decide
  renderability and signatures.
- `Match`, `Repeat` and `Reveal` are ordinary Solid components.

### Lexical values on the open client

- Compiled client code keeps lexical values at their authored JavaScript evaluation site: a
  closure, a component-local value or an object-literal method is passed and called as written,
  with no capture recipe, serialization, cloning or freezing (`packages/nf-core/src/closure-analysis.ts`).
  An unknown binding, an ambiguous managed root or a missing semantic join refuses with its code
  rather than dropping a dependency.
- A signal or memo getter passed as an argument is passed as the function, unread. A local
  function may return a getter, and a same-module factory may receive getters, setters and action
  invokers and return a handler.
- After lexical and import resolution, an unshadowed name in `PINNED_OPEN_CLIENT_AMBIENT_NAMES`
  (`packages/nf-core/src/deterministic-stdlib.ts`: ECMAScript globals such as `JSON` and `Intl`,
  and the browser value globals) is an ambient reference, not a capture. A local, parameter or
  import of the same name wins. Interpreted modules use their own tables ([Execution](execution.md)).
  A free read nothing binds and no admission table holds refuses KST_UNRESOLVED_IDENTIFIER in normalization; a
  global the client table does not admit refuses KST_INLINE_HANDLER_INVALID `unresolved-ref`. A capability
  namespace such as `fetch` defers to the ambient-authority check only in `injected-only` code
  ([Ambient authority policies](execution.md#ambient-authority-policies)).

### Native intrinsic elements

- A tag is a native intrinsic when it starts with a lowercase ASCII letter or contains `-`, and
  contains neither `.` nor `:` (`isNativeIntrinsicTagName`). Dotted heads are value components.
  A lowercase import or local does not shadow an intrinsic tag, as in TypeScript.
- The NF key is the tag spelling, case preserved: `<button>` is `button`, `<foreignObject>` is
  `foreignObject`. There is no namespace prefix. Solid derives the DOM namespace from JSX context.
- Tag membership, attribute and property types, event handler types and ref types are admitted
  only by the type verdict against the exact installed Solid JSX declarations. Normalization
  checks syntax and structure only; tag resolution classifies the tag as intrinsic
  (`checkResolvedTier0`, `project-derive.ts`).
- Attribute values use the ordinary expression grammar: literals, named values, props,
  signals and memos, helper calls, callbacks. Runtime values, event payloads and ref delivery are
  Solid's. Admission never runs a helper to learn a value. A string `"false"` in a `data-*` or
  ARIA attribute stays the string; nothing coerces it through an HTML boolean table.
- The admission rules for `className`, `id` and JSX text are stated only in this spec;
  [NF / IR](nf-ir.md) owns how the admitted forms are stored and printed.
- `className` is an input-only alias of `class` on every JSX element. It lowers to `class` before
  duplicate detection, hashing, candidate harvest and execution, so `<div className="p-4">` and
  `<div class="p-4">` have the same NF and identity, and print spells `class`. Both on one element
  refuse as duplicates. With auto-repair off the stored source keeps `className`; with it on, the
  attribute name is rewritten in place and no other byte changes. No `classname` DOM attribute is
  emitted. Executors read only `class`; none repairs the alias.
- An authored `id` is an ordinary optional attribute: preserved byte for byte, projected to the
  DOM, part of NF content, and inert to source matching. It joins no declaration namespace and
  carries no element continuity.

### Class and style values

- `class` takes the installed `JSX.ClassValue`: string, number, boolean, `null`, `undefined`,
  boolean-entry objects (`Record<string, boolean | undefined>`), or arrays of these, plus the
  removal values `false` and `undefined`.
- `style` takes a string, a `JSX.CSSProperties` object (`csstype.PropertiesHyphen` names, plus
  `-${string}` custom properties with string, number or `undefined` values), or `false` or
  `undefined`. There is no camelCase alias and no implicit pixel unit.
- A class or style value may come from any admitted expression, including a call of a
  zero-argument helper that reads a signal. Passing the helper itself is a type error, with an
  `invoke` repair when its type is exactly `() => string`.
- NF keeps class-object keys, entry order and expressions; Solid splits tokens at runtime. Only an
  authored helper such as `cn` (a `karst/catalog` export, imported like any other) merges class
  strings. Style-object entries keep their order and are
  neither sorted nor flattened. Class token spelling, order and duplicates are identity-bearing.
- How class strings become CSS is [Styling](styling.md)'s.

### Component-body gates

- In a component body, a `__proto__`, `constructor` or `prototype` member access, index key or
  prop-path segment refuses KST_PROTOTYPE_MEMBER_IN_SOURCE.

### Profile registry

- The registry is descriptive. A row that disagrees with the gate is a row defect; no row admits
  a construct, changes a classification or renames anything.
- A construct belongs to the registry iff a pinned Solid or Solid Router comparison target can be
  named for it. A roster member without one is an `OUT_OF_UNIVERSE` entry with its reason. A
  lowered form that is not an authored spelling (`bind`) is an exclusion too.
- Every member of every roster in `PROFILE_ROSTERS` is claimed exactly once, by a row, an
  exclusion or an expansion, and every claim names a real member of a declared roster. A new
  declaration kind that nothing claims fails the lint. A claim lives on the entry that owns it: a
  row's `rosterOrigin` lists `{roster, member}` claims, possibly several, or is `null` and claims
  nothing; an exclusion claims at least one member. An expansion (`ROSTER_EXPANSIONS`) is itself
  the claim on its member, and its target roster's members are claimed like any roster's; an
  expansion naming an undeclared or empty target roster, or forming a cycle, fails the lint
  (`rosterAccountingProblems`).
- `scripts/lint-profile-registry.mjs` (run in CI) executes every witness through `deriveProject`
  (normalization and derivation, no type verdict or publication): each member witness and each
  baseline admits, and each refusal source refuses with its pinned code and a message whose text,
  without the leading `KST_NAME: ` and the trailing ` (candidate …)` locator, ends with the pinned
  reason. It also refuses: a blank judgment field; a classification or
  `normalizationMemberAuthority` outside its axis; an `exact` row whose `documentedDivergence` does not open
  with `none` or `no divergence`; a member without a witness or `exercises` pin; a pin present in
  a sibling member's witness or in the row's baseline; a member label spelling a name its pin
  does not carry, or a `<…>` placeholder that names no declared slot; `none` beside a refusal, or
  `full`/`partial` with no refusal; a refusal naming an undeclared member or without reason or
  source; a refusal code the diagnostics registry does not serve; any roster accounting gap.
- `scripts/gen-guidance.mjs` renders each placed row's members into its marker-delimited block in
  the guidance topics; `--check` refuses a stale block, a marker naming no row and a second
  marker for one construct. Prose outside a marker is not checked against the registry.

## Limits

- Witnesses execute only through derivation, so no row pins a type-verdict or publication-stage
  refusal. The judgment columns are transcribed, not proved, and `exercises` pins are checked
  against member labels, not against derived NF. Only the `InlineServerCallableDecl` block is
  placed in served guidance.
- Rows record Solid `2.0.0-rc.5` as their comparison basis; the installed releases are
  `@solidjs/web` `2.0.0-rc.21` and `@solidjs/router` `2.0.0-next.44`
  ([ENVIRONMENT.md](../ENVIRONMENT.md)). A re-pin needs review of every row.
- The `className` typing augmentation covers native element attributes only; on a component the
  alias type-checks only if the component's props accept `className`, although normalization
  lowers it to `class` there too.
- Refused valid TypeScript and Solid, each a dialect defect: the KST_UNSUPPORTED_SOURCE_FORM list above, the KST_CLASS_FORM_UNSUPPORTED
  class forms (`#x in o` among them), `export default class`, renamed and star exports, a generic arrow written
  `<T>(x: T) => x` in a `.tsx` file (TypeScript's parse error; `<T,>` admits, and a `.ts` file
  admits both), a type below module top level that reuses a module-scope type name (no reader
  models a block's type scope), `.constructor` reads in component
  bodies, and an enum member initializer outside the admitted constant forms (a call, a member
  of another enum, a read of a string member, a bitwise operator).
- A `using` declaration refuses KST_UNSUPPORTED_SOURCE_FORM with the `var` message.
- `children` written as an attribute of `Show`, `For` or another control (`<Show children={…} />`)
  refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: NF holds a control's children only in content position, and interpreted
  programs refuse a `children` attribute.
- A Solid Router `query`/`action` declaration carries its contract in its exact initializer call;
  a declarator annotation, a cast or an optional call there refuses KST_UNSUPPORTED_SOURCE_FORM.
- The dialect declarations also emit `declare const zid` (`emitRawLanguageHeads`); it is not
  in any `PROFILE_ROSTERS` roster, so profile accounting does not cover it.
- KST_SIDE_EFFECT_IMPORT_UNSUPPORTED's registry meaning says every clause-less import refuses; a project `.ts` side-effect
  import admits.
- KST_UNSUPPORTED_SOURCE_FORM's registry meaning lists setter-bearing, recursive, parameterized, async and
  module-scope getter-return flows as refused; normalization and derivation admit them.

## Decisions

- `**`, `**=` and the interpreter's `Math.pow`, `exp`, `log`, `log2`, `log10`, `cbrt` and `hypot`
  run on every executor as the host engine computes them: no path needs
  server and client to compute the same number, so last-bit drift between engines is no fault.
  Rejected: the client-only fence (backlog #97), which refused the forms on every executor.
- An import binding's mode follows its use: normalization, NF operations and re-admission settle
  it, so `import { Accessor }` read only in types is a type binding and no executor links a name
  the package exports only as a type (BUGS #1482). Rejected: keeping the spelling's mode and
  eliding type-position bindings in client emit, which left the NF, the manifest and project
  validation claiming a value import that no executor loads.

- A write in a read position admits: in Solid's production build, which
  Karst serves, it lands identically in stock Solid, the ESM client and the interpreted client, and
  nothing in Karst relies on reads being pure. Rejected: a refusal of such writes, which missed
  equivalent writes Karst admitted (a `For each`, a helper called from a child) and refused values
  that write nothing (`title={String(setX)}`).
- Module-scope JSX is ordinary client JSX: view roots refused Solid that
  renders (`{header}` in a component); keeping them with their own grammar was rejected.
- Profile accounting resolves each roster member through a claim its registry entry makes, checked
  in both directions, because roster member names and construct names follow different conventions
  and an unchecked transcription goes stale silently. Name equality and a central alias table were
  rejected: the first resolves too few members, the second is another hand-kept enumeration.
- `className` is accepted as input and lowered to `class` before NF, because models often write
  React-shaped JSX and Solid renders `className` as a literal `classname` attribute. Storing the
  alias and repairing it in executors was rejected: non-canonical NF would reach every consumer.
- Default imports of project modules and npm packages bind the default export as in ESM, so the
  conventional `import App from "./App"` works on the first attempt and ejected source stays valid
  ESM. Refusing default imports was rejected: agents wrote them first and then had to rewrite the
  module.
- A server function may end in a rest parameter, which the transport contract carries as a `rest`
  tail, because the rest array is the named binding that shows how many arguments the caller sent
  (an omitted trailing argument against an explicit `undefined`) and the effects analyzer follows
  it like any parameter. Parameter defaults stay refused: they bind omission and `undefined` alike
  and would add a contract form for no observable difference.
- Content that renders nothing under an intrinsic element with a spread refuses (`spread-content`)
  instead of carrying a has-children flag through NF and print, because the stock compiler's
  `spread(el, props, true)` depends on raw children that normalization drops, and the flag would
  add an NF field for an edge form.
- Only named top-level class declarations are admitted, because correspondence, the roster
  and the reload rule identify a class by its declaration name, and an expression
  can mint a new class per evaluation. Rejected: admitting class expressions and nested classes,
  each of which needs those consumers to follow class values through data flow.
- Class fields behave as the installed TypeScript at `target: ESNext` on every executor (define
  semantics; a type-only, optional or definite field is an own `undefined`), so the checker, client
  and server agree on `Object.keys`, `in` and a shadowed base accessor. Rejected: each emitter's
  default, which drops type-only fields on the client and assigns fields on the server.
- The setup-time read check (KST_COMPONENT_DECLARATION_FORM_INVALID) follows a helper's body at each call with that call's
  argument facts and caller scope, and reuses a completed walk of the same function only when
  everything it read from outside itself is unchanged (`createNativeLexicalAnalysis`), so verdicts
  stay call-site exact and a helper chain costs linear, not exponential, work. The check is
  Karst's, not a checker duplicate: TypeScript reports no read inside a called helper. Rejected: merging each parameter's facts over all call sites, which drops a function
  passed at only one site and accepts a read TypeScript does not report either
  (normalize call-site walks design).
