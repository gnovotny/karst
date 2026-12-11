/**
 * The diagnostic registry: every diagnostic code, one row each.
 *
 * This module is the authority for the codes. `explain_diagnostic` serves its rows through
 * `../serving.ts`, the one `src/` reader of `REGISTRY`; `scripts/lint-diagnostics.mjs` checks it
 * against what production source emits. The rules for codes are in `docs/specs/diagnostics.md`.
 *
 * A code is a name: `KST_` plus SCREAMING_SNAKE (`KST_UNRESOLVED_IDENTIFIER`), at most 48
 * characters, stating the condition rather than the fix. A name carries no number and no group;
 * rows are grouped under section comments only for reading. A code removed from the registry is
 * gone: asking `explain_diagnostic` for it misses like any unknown code.
 *
 * A row carries:
 * - `fault`: `user` when the program author can repair it, `system` when the host, configuration
 *   or session infrastructure is at fault.
 * - `repairId`: the repair the diagnostic carries, a member of `REPAIR_IDS` (`./repair-ids.ts`), or
 *   `null`. `repairNotes` documents its params and any alternative repair ids an emitter may send
 *   instead; `lint-diagnostics` accepts an emitted repair id only when it is `repairId` or a
 *   registered id named in `repairNotes`, and accepts an emitted `system` fault on a `user` row only
 *   when `report-system-fault` is one of them.
 * - `meaning`: served verbatim by `explain_diagnostic`; a tool result never carries it. State the
 *   condition, its closed reasons and params, and what the author does; no document citations or
 *   history.
 * - `topic`: the guidance topic the repair routes to, when there is one; every result naming the
 *   code carries it.
 * - `fix`: one imperative sentence naming what the author changes; every result naming the code
 *   carries it.
 * - `retry`: `true` on a `system` row whose repair is to wait or refetch and call again, so the
 *   agent continues authoring. A `system` row without it stops for review; a `user` row never
 *   carries it.
 * - `notice`: `true` on a row that refuses nothing (a warning or a note on a result); it has no
 *   `fix` and no `retry`, and the agent continues authoring.
 * - `requires`: the teaching requirement, a predicate over `FeatureFlags` in the guidance
 *   servability grammar (`storageEnabled`, `authEnabled and authSignup = invite`, `not (…)`). A
 *   gated row is withheld from `explain_diagnostic` at a posture that does not satisfy it; admission
 *   is unchanged. `requires: null` is an explicit "taught at every posture". Every blob storage
 *   code (`STORAGE_DIAGNOSTIC_CODES` and `KST_BLOB_COLUMN_WRITE_REFUSED`) must state `requires`, so a new one is classified from its
 *   emitter rather than taught by default. Never gate a code the posture itself raises.
 */
import type { RepairId } from "./repair-ids";

/** One served registry row. */
export interface RegistryEntry {
  readonly code: string;
  readonly meaning: string;
  readonly fault: "user" | "system";
  readonly repairId: string | null;
  readonly topic?: string | null;
  readonly fix?: string;
  readonly retry?: true;
  readonly notice?: true;
  /** Teaching requirement over `FeatureFlags`, or `null` for a row taught at every posture. */
  readonly requires?: string | null;
}

interface AuthoredDiagnostic {
  readonly fault: "user" | "system";
  readonly repairId: RepairId | null;
  readonly meaning: string;
  readonly topic?: string;
  readonly fix?: string;
  readonly retry?: true;
  readonly notice?: true;
  readonly requires?: string | null;
  readonly repairNotes?: string;
}

/** @public The authored rows, read by `scripts/lint-diagnostics.mjs` and `scripts/lint-profile-registry.mjs`. */
export const DIAGNOSTICS = {
  // Gate: parse / type
  KST_PARSE_ERROR: {
    fault: "user",
    fix: "Correct the syntax at the reported span so the file parses, for example close the bracket, tag or string the parser names.",
    repairId: "fix-parse-error",
    meaning: "Source does not parse",
  },
  KST_UNSUPPORTED_SOURCE_FORM: {
    fault: "user",
    fix: "Rewrite the construct the message names into a supported form, for example move `await` into an async function or use only `import.meta.env` among `import.meta` forms.",
    repairId: "fix-parse-error",
    meaning:
      "Parses, but outside the NF coverage slice. Solid parity admits direct getter arguments, contextual nested prop writes, and a synchronous component-local zero-parameter function returning an existing getter or getter alias. Setter-bearing, recursive, parameterized, async and module-scope getter-return flows remain outside the bounded slice. An `await` or `for await` outside an async function and a `yield` outside a generator function refuse here, module top level included: the nearest enclosing function decides, and elsewhere the word is no keyword. Mark the function `async` (or `function*`), or move the expression into one. Every `import.meta` form other than `import.meta.env` (`import.meta.url`, bare `import.meta`, `import.meta?.env`) keeps this code. A value kept in module state is KST_VALUE_HELD_IN_MODULE_STATE. Remaining unsupported flows keep this code, fault axis and actionable typed repair",
  },
  KST_VALUE_HELD_IN_MODULE_STATE: {
    fault: "user",
    fix: "Keep the value in a local of the function that uses it, or pass it as an argument, instead of storing it in the module-level cell the repair names.",
    repairId: "keep-value-out-of-module-state",
    meaning:
      "When server code is analyzed for publication, the gate refuses with this code a function or capability that other definitions would read from module state they see only at its initial value (written into a container a top-level binding holds, or a top-level `let` initializer), or a value called or escaped from another module's exported `let`. The repair names the cell: keep the value in a local of the function that uses it, or pass it as an argument",
    repairNotes: "`{cell}`",
  },
  KST_ANALYZED_VALUE_TOO_LARGE: {
    fault: "user",
    fix: "Write the large data that the declaration the message names reads or builds as literal data (strings, numbers, booleans, null, and arrays and objects of those, with no calls or functions), or split it into smaller values used separately. When the message says a large literal refuses a change to its members, copy a record before changing it, or keep changing state in a `let` or the database.",
    repairId: "write-large-value-as-literal-data",
    meaning:
      "Value too large to analyze — effects analysis followed one value past a bound (its nesting depth, node count or canonical key length) while analyzing the top-level declaration the message names, in the module it names. A save refuses with this code only when its analysis reaches a declaration of that module; other saves are unaffected, and with `authoring.previewImpact` on, a preview's impact reports that module's declarations as unknown. When the exact analysis refuses at a budget (a bound above, or a work, escape or scope budget), analysis reruns with each top-level `const` written as literal data (alone or through earlier such `const`s) that holds more than 64 containers and strings kept as its outer container, so data written that way stays within the bounds; a value built by calls or holding functions is followed exactly. A change to a member of such a `const` in that rerun refuses with the exact analysis's refusal (this code after a bound above), its message naming the `const`; any other refusal in that rerun keeps its own code. Params `{localName, modulePath}`, each when known",
    repairNotes: "`{localName?, modulePath?}`",
  },
  KST_MALFORMED_WIRE_INPUT: {
    fault: "user",
    fix: "Send the normal form or wire module exactly as Karst produced it; do not hand-build or edit it.",
    repairId: "refuse-wire",
    meaning:
      "Malformed normal form or wire module input at a rehydration boundary; nothing is accepted. A Karst-side failure is KST_INTERNAL_FAULT",
  },
  KST_INTERNAL_FAULT: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A Karst invariant failed; nothing is accepted. Raised when an authoring or preparation invariant fails (`project authoring invariant failed: <reason>`), including a derivation-context change that differs in more than import resolution; when normal form, a project identity or a style-dependency graph produced inside Karst is malformed; when a mutation result's material facts exceed the result bound (`mutation-result-bytes`); when a recovered write result's envelope does not conform to `recover_write`'s output schema (`mutation-result-schema`); when the Pi bridge's MCP client throws on a call, as on a result that does not match the tool's output schema (`tool-call-threw`, the cause in the message); when a `bash` result does not fit the bound even without output (`bash-result-bytes`); when the just-bash interpreter does not load (`bash-interpreter-unavailable`, before the script runs); when a linked server invocation reports a negative or non-finite fuel or allocation count to the request meter (`invalid-meter-usage`); and when a tool's host port is not installed; and when Studio's Deploy's Cloudflare tab build fails inside Karst (`cloudflare-build`: a compiler pass or the bundler failed on a tree that compiled when accepted; `cloudflare-build-deadline`: no build within 300 s, its Worker ended; `cloudflare-build-worker`: its Worker thread failed or ran out of memory). Report it; the source cannot repair it",
    repairNotes:
      "`{reason}` (authoring and preparation invariants; `mutation-result-bytes`; `mutation-result-schema`; `tool-call-threw` of the Pi bridge; `bash-result-bytes` and `bash-interpreter-unavailable` of the `bash` protocol; `invalid-meter-usage` of the request meter; typed style-graph refusal; `cloudflare-build`, `cloudflare-build-deadline` and `cloudflare-build-worker` of the Cloudflare tab build)",
  },
  KST_IMPACT_EVIDENCE_INCOMPLETE: {
    fault: "system",
    notice: true,
    repairId: null,
    meaning:
      "Notice: impact evidence is incomplete for a subject or a class of subjects (a gap, or a declared limitation such as stylesheet files or a component body the effects analysis cannot cover), so the affected impact cells are `unknown`. The message names the axis or axes, the phase and the reason. It refuses nothing; read the impact edges as a lower bound",
  },
  KST_TYPE_ERROR: {
    fault: "user",
    fix: "Change the code at the reported location so it type-checks, applying the repair's `replacement` or `action` when it names one.",
    repairId: "resolve-type-error",
    meaning:
      "Type verdict failure — the selected installed checker's diagnostic, `tsCode` attached. For every normalized `ComponentDecl`, the project service supplies an exact `(path,name,declarationStart)` target and the oracle checks the complete function's inferred result union against the validated installed `solid-js.Element` declaration. Bare/fallthrough `void`, functions and symbols fail at the current pin; explicit `undefined`, scalars, recursive arrays, structurally assignable objects and Promises follow the installed declaration rather than a handwritten result roster. The diagnostic is attributed to authored source, never the transient witness. Intrinsic class/style values use the installed `@solidjs/web` JSX types and their exact declaration closure; optional repair metadata names the attribute, expected/actual types and a proved source action. Bare helpers typed exactly `() => string` receive an invocation repair; invalid class-object entries identify the required boolean type. A type error in a file a verified library template fill wrote is KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE; one located in any other file stays the caller's",
    repairNotes:
      '`{tsCode, attribute?: "class" ∣ "style", action?: "invoke" ∣ "use-boolean-entry", member?, expression?, replacement?, expected?, actual?}`',
  },
  KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A type error located in a file that a project template fill or catalog instance update wrote, when that fill wrote only library template code with every slot verified before the gate: the file holds none of the caller's code, so the error is Karst's. The installed checker's `tsCode` and the candidate location are attached; report the detail rather than editing the generated file",
    repairNotes: '`{reason: "generated-template-code", tsCode, …}` (verified library fill)',
  },
  KST_TYPE_CHECKER_FAILED: {
    fault: "system",
    repairId: "fix-verdict-lane-config",
    meaning:
      "Verdict-lane misconfiguration or crash (location-less tsc diagnostic, bad flags, no output; also an unanswered, failed or program-wide-error check by the selected checker; or a missing, wrong-version or unsupported-host tsrs installation, for which no other checker substitutes)",
    repairNotes: "`{tsCode}`",
  },
  KST_SOURCE_NESTING_DEPTH_EXCEEDED: {
    fault: "user",
    fix: "Split the deeply nested expression into named intermediate constants, or name the value directly instead of through a chain of const aliases.",
    repairId: "bound-recursion-depth",
    meaning:
      "Source/normal-form nesting exceeds the deterministic depth bound (`MAX_NF_DEPTH`, host-stack independent) — raised by the TS→NF parse walk and the NF printer before a host `RangeError` can",
  },
  KST_JSX_IN_SERVER_CODE: {
    fault: "user",
    fix: "Move the JSX out of the server function into a client component, and return plain data from the server function instead.",
    repairId: "fix-element-placement",
    meaning:
      'Element/fragment placement violation — JSX appears in server code: a `"use server"` function, an inline server callable or a server-tier function body. Client code admits elements and fragments wherever it admits an expression, at module scope as in callable bodies',
  },
  KST_INVALID_JSX_ATTRIBUTE_OR_CHILD: {
    fault: "user",
    fix: "Rewrite the attribute or child at the reported span as the message directs, for example drop a duplicate attribute, pass a function to an on[A-Z] attribute, or use a plain tag name.",
    repairId: "use-propvalue-attr",
    meaning:
      "JSX attribute/child grammar violation — duplicate explicit attribute, a value outside the applicable component/platform/PropValue grammar, an `on[A-Z]` value that is a string, number, boolean, template or object literal or a JSX element or fragment (never a handler; any other expression is admitted and typed by the installed checker; the candidate span is the attribute value), a `For` `keyed` value that is a literal or view rather than a boolean mode or selector, or a member/namespaced JSX name. Client code admits recursive element/fragment values through ordinary expressions, at module scope as in callable bodies; specialized platform slots still enforce their own contracts. Solid parity Stage A admits ordinary compiled component values from a `For` template and array-producing `each` expressions; malformed slot syntax remains here. Malformed bind-arrow **shape/body** steers KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED; actual catalog/Tier-0 binding failure steers KST_ELEMENT_BINDING_INVALID and installed-Solid callback type failure steers KST_TYPE_ERROR. JSX text the Solid compiler would not render identically is KST_JSX_TEXT_NOT_PRINTABLE",
  },
  KST_JSX_TEXT_NOT_PRINTABLE: {
    fault: "user",
    fix: 'Write the text as a string expression such as {"..."} or join runs split by an empty {}; for spread-content, self-close the element or omit children from the spread.',
    repairId: "rewrite-jsx-text",
    meaning:
      "JSX text has no NF form the installed Solid compiler renders identically. The repair carries the text's candidate span and a closed `reason`: `ambiguous-reference` (a character reference the compiler's HTML-parser and `html-entities` decoders do not agree on, also named in `reference`) · `non-space-whitespace` (single-line whitespace-only text that is not all spaces) · `raw-text-element` (a reference or print-escaped text under `script`, `style` or another HTML raw-text element) · `split-text` (text runs separated only by an empty expression container under a component or fragment) · `spread-content` (content that renders nothing, such as whitespace, `{}` or a comment, under an intrinsic element with a spread attribute: the compiler keeps the spread's `children` out, the printed element would render them). Rewrite the text as the message says",
    repairNotes: "`{reason, reference?}`",
  },
  KST_UNRESOLVED_IDENTIFIER: {
    fault: "user",
    fix: "Declare or import the name or fix its spelling; move a browser-only global read out of server code into client code; for `arguments`, declare a rest parameter.",
    repairId: "declare-element-reference",
    meaning:
      'Unresolved element reference or free value read. An unresolved Ident attribute or child reference attaches `declare-element-reference` `{name}` so the author declares or imports the missing handler, producer, or value. The detail names an attribute or child according to the failing context; a reference inside a client function body names the function (`unresolved identifier X in function go`). Any other free value read, in any position (component body, module top level, `typeof x`, the head of a JSX member tag such as `zz` in `<zz.Foo />`), that no import, module declaration or synthesized provider import binds and that no executor\'s global table holds refuses with the same repair (`unresolved identifier X: no import, declaration or admitted global binds it`). A server body (a `"use server"` function, an inline `"use server"` function, a function value a `"use server"` module exports, or an HTTP-method handler declared in a route file) reads only the server global table (`NODE_ESM_INTRINSICS`, the Node worker globals every supported Node defines) and names the function (`unresolved identifier X in server function load`); browser globals such as `confirm` and Node 26 additions such as `localStorage` refuse there too. A JSX component tag that no declaration or resolved import binds and that no project module exports attaches the same repair (authored-site roster derivation; a tag that a project module exports is KST_UNRESOLVED_IMPORT). An unshadowed pinned open-client ambient such as `JSON` is not unresolved; lexical/import bindings of the same spelling still win. Strict code cannot bind `arguments`, so a reference to it is the unmodelled `arguments` object: client code refuses it as an unresolved reference, and server code refuses it during effects analysis with the same repair and `name` `arguments`; declare a rest parameter instead. Missing, root, duplicate, or ill-typed DOM ids are not this code: `id` is ordinary optional authored attribute data',
    repairNotes: "`{name}`",
  },
  KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE: {
    fault: "user",
    fix: 'When the message names a field, change that field as the message says; otherwise declare the collection as `const x = collection("name", { ... })` at module top level, bound to one identifier and passing two or three arguments of plain literal data.',
    repairId: "restructure-for-statement-lane",
    meaning:
      'Collection declaration not representable as a statement. A `collection(name, descriptors, options?)` call outside a top-level declaration statement or `const` binding, a collection bound to a destructuring pattern instead of one identifier, a collection declared with `let` or `var`, a call with other than two or three arguments, or a name, descriptor or option that is not plain literal data (a plain object literal of named properties, string and boolean literals, JSON values within the nesting limit, and descriptors the shared field rules admit) refuses with `reason` `entity-field-not-representable`; so does a reference that spells the reserved collection declaration marker. Declare the collection as `const x = collection("name", { ... })` at module top level with literal arguments',
    repairNotes: "`{reason}`",
  },
  KST_DUPLICATE_DECLARATION: {
    fault: "user",
    fix: "Rename one of the two declarations of the name, or alias the import with `import { X as Y }`.",
    repairId: "rename-declaration",
    meaning:
      "Module value name bound twice. A module declares one value name twice (`duplicate declaration X`), a value import local is also a module value declaration (`import local X is also declared in <path>`), or the project declaration index finds a duplicate top-level declaration, exported declaration or import alias. `name` names the binding when known; a declaration-index refusal carries only candidate source context. Rename one declaration or alias the import",
    repairNotes: "`{name?, paths?}`",
  },
  KST_ELEMENT_BINDING_INVALID: {
    fault: "user",
    fix: "Use a component tag the catalog or project declares, fix each entry in the repair's `issues`, and bind a `useAction` invoker only as `const send = useAction(action)`.",
    repairId: "fix-element-binding",
    meaning:
      "Authored element contract/binding refusal — a component or event is absent from the injected catalog, a handler binding is invalid, or the retained catalog Tier-0 protocol refuses a projected element. Ordinary compiled component and platform prop type failures use KST_TYPE_ERROR. Callback payload compatibility follows the target's actual declarations; parameter count or annotation grants no event-to-string projection. The unused historical none/string payload helpers are not a live admission authority. Typed repair params include `view`; optional binding fields retain their existing wire shape. Tier-0 `issues` rows are `{kind, path, expected?, actual?}`, with kind missing / unknown / type / handler / children and a string-array member path.",
    repairNotes:
      "`{view, component?, event?, handler?, handlerPayload?, eventPayload?, issues?: {kind, path, expected?, actual?}[]}`",
  },
  KST_MODULE_PATH_INVALID: {
    fault: "user",
    fix: "Rename the module to a repo-relative forward-slash `.ts` or `.tsx` path without `..`, or remove one module of a `.ts`/`.tsx` twin pair.",
    repairId: "fix-path",
    meaning:
      "Project path validation failure — an authored module path is not a canonical repo-relative forward-slash `.ts` or `.tsx` path (dotted stems are allowed), is a declaration file (`.d.ts`), contains `..`/backslash residue, or duplicates another path in the same project (`@karst/nf` project-path grammar); or a `.ts` module and its `.tsx` twin (`x.ts` beside `x.tsx`) are both in the project, reason `module-twin`, with `path` the `.tsx` (or the module in a bounded derivation) and `otherPath` its twin",
    repairNotes: '`{path, reason?: "module-twin", otherPath?}`',
  },
  KST_IMPORT_EXPORT_FORM_UNSUPPORTED: {
    fault: "user",
    fix: "Export each declaration under its own name, import it with `import { X } from`, and re-export with `export { X } from` instead of default, star, namespace or `=` forms.",
    repairId: "use-named",
    meaning:
      'Module-surface refusal outside the default-client subset — anonymous or expression default exports, defaults on server declarations, default re-exports (`export { default } from`, `export { X as default } from`), star exports, and project namespace imports are not admitted; nor is a namespace import of `@solidjs/router` in interpreted server code, or a default import of the `karst` module or a `karst/*` module (either spelling refuses at normalization, before package resolution). A named client function may be exported directly as default; `export default Name` is admitted only when `Name` resolves to one same-file component. Default imports of project modules and npm packages are admitted: `import X from "./M"` and `import { default as X } from "./M"` bind `M`\'s default declaration and print as `import X from "./M"`; `import clsx from "clsx"` binds the package\'s default export. A program module admits none: its default import of a project, program or package module refuses at program assembly with params `{importingModulePath,localName,specifier}`; program entry selection is unchanged. Reserved capability namespace imports retain their existing exception.',
  },
  KST_UNRESOLVED_IMPORT: {
    fault: "user",
    fix: "Correct the import's specifier or name to an existing export, preferring one listed in `candidates`, or add the import or export the name needs.",
    repairId: "fix-import",
    meaning:
      "Import does not resolve; five cases share `fix-import`. (a) A relative import has no exported declaration at its path. A default import names the module's default declaration: when the module has none, the message says so and candidates are its named value exports; a named import of a default-only declaration refuses as in ESM, and its candidates include `default`. Deferred executable projection carries authored `specifier` and importing `candidateFile`: `missing-module` has no candidates; `missing-export` names `targetFile` and offers only its resolved value exports, including re-exports and `default` when the module has a default export. Other resolver reasons (`escape`, `not-project`) have no candidates. Normalization outside cold derivation uses the same module-local candidate list but omits `specifier`, `reason` and `targetFile`; a missing module has no candidates. (b) A `karst/*` specifier is outside the closed roster (`karst/auth`, `karst/db`, `karst/storage` and the tables of `karst/db/schema` in every file; in a client-tier file, server bodies included, also the exact classified `karst/catalog` names and the closed named exports of `karst/catalog/logic`, `karst/chat`, `karst/programs`, `karst/reactive-data` and `karst/templates`), or `@karst/*` names private workspace decomposition. Candidates list the applicable roster. (c) Another non-project specifier (package, `node:`, URL) outside a server-tier file admits only when the file's selected executor can load it; otherwise it refuses without candidates. Node kind and type annotations do not select that executor. (d) Missing-import repair finds multiple admitted package/project providers, or value repair conflicts with retained type-import authority: refuse with `specifier#export` candidates regardless of auto-repair. Early JSX checking distinguishes `missing-import` from an existing import's `missing-module`/`missing-export`; the latter names the authored `specifier` to correct or replace. `candidateStart`/`candidateEnd` locate the failing JSX; suggestions use the imported export name even when aliased. An unbound JSX tag exported by any project module always refuses with those modules as candidates: project-tag imports are never repaired, and project providers take precedence over Solid/catalog providers (project-service authored-site roster). (e) Auto-repair is off by default: a name repair could supply from exactly one Solid, catalog or project-export provider instead refuses with that exact provider. The JSX project-tag exception in (d) still applies. A free read of a global (a name any executor admits as a free read: a browser value global, a Node server-module global such as `process`, or a relaxed ambient-table row) has no provider, with auto-repair on or off, so a project export named like a global is imported explicitly. Sorted candidates are capped at 40; nonzero `omittedCandidates` reports the omitted suffix for catalog retrieval or a narrower source query",
    repairNotes:
      "`{name, candidates, omittedCandidates?, candidateFile?, candidateStart?, candidateEnd?, specifier?, reason?, targetFile?}`",
  },
  KST_GENERATED_NAME_COLLISION: {
    fault: "user",
    fix: "Rename the top-level value declaration so its name differs from every component tag used in the same file.",
    repairId: "rename-declaration",
    meaning:
      "Declaration name collides with a generated Karst type/value surface required for legit TypeScript emission — (1) an exported entity interface equals a required public generated type (`Children`, `Ctx`, `CtxDb`; file-private entities emit generated namespace identities and remain admissible); (2) a top-level value declaration (VarDecl/FuncDecl) in file F shares a bare name with a snapshot component tag used in F (module-local shadow of ambient `declare const <Tag>` → TS2604; cross-file same names are admissible; a `const` initialized by an imported Solid call that returns a component, `createContext` or `lazy` from `solid-js` or `dynamic` from `@solidjs/web`, is the definition of its own tag and is admissible); rename the declaration",
    repairNotes: "`{name}`",
  },
  KST_RESERVED_BINDING_NAME: {
    fault: "user",
    fix: "Rename the binding so it is not a strict-mode reserved word, a Solid control name such as `Show` or `For`, or a name starting with `__h_`, `__m_`, `__t_`, `__pc_` or `__pm_`.",
    repairId: "rename-declaration",
    meaning:
      "Binding name is reserved in strict module code, claims a reserved derived-identity prefix, **or** binds a platform control-flow name — (1) canonical project print emits every file as a module, so a binding reserved there (`let`, `static`, `yield`, `await`, `interface`, `eval`, `arguments`) cannot enter the executable/hash normal form; the candidate span is the binding; (2) valid TypeScript identifier spellings under the derived-inline prefixes `__h_`, `__m_`, or `__t_` are refused at every binding position (source normalize + NF/wire `isBindingNameAtom`, including ComponentParams destructured locals and channel `imports[].local`); (3) a value binding named `Show`, `For`, `Switch`, `Loading` or `Errored` at any scope (declaration, parameter, or import) other than that control's own same-name import from `solid-js` or `@solidjs/web` (`import { Show } from \"solid-js\"`): the tag always renders the Solid control, so the binding would never be what it renders; type aliases, interfaces and type parameters of those names admit; (4) a client binding spelled exactly as the name Karst emits for one of its file's module-scope bindings (`name$` and 32 hex digits of `sha256(path#name)`), refused by the Solid compile lane when it allocates that name (`ClientReservedBindingError`). Rename the declaration. A reserved word in a reference position is KST_RESERVED_WORD_REFERENCE.",
    repairNotes: "`{name}`",
  },
  KST_RESERVED_WORD_REFERENCE: {
    fault: "user",
    fix: "Rewrite the expression so it no longer reads the reserved word in `name`, renaming the value it means to an ordinary identifier.",
    repairId: "fix-parse-error",
    meaning:
      "A reference names a word reserved in strict module code (`interface`, `implements`, `let`, `static`, `yield`, `await`, `package`, `private`, ...): canonical project print emits every file as a module, where that reference does not parse. Reference positions permit `eval` and `arguments`. Repair the expression so it does not read that name.",
    repairNotes: "`{name}`",
  },
  KST_NORMALIZATION_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A normalization or type-printing invariant broke inside Karst (for example a synthesized import with no target, an inline server function without its parser record, or a project import target printed without its module path); do not edit authored source speculatively, report the detail to the host maintainer",
  },
  KST_COMPONENT_DECLARATION_FORM_INVALID: {
    fault: "user",
    fix: "Write the component as top-level `function Name(props: Props) { … }` with at most one annotated parameter, lowercase a non-component's name, and fix body declarations as the message says.",
    repairId: "use-component-body",
    meaning:
      'Component/local declaration grammar refusal — a component definition is a top-level named capitalized function, spelled `function Name(…) {…}` or as the untyped arrow const `const Name = (…) => …`, with zero or one parameter and one complete ordinary `Block`. A capitalized module-scope function value with no component form (function expression, `let` binding) refuses here with repair params `{reason:"component-declaration-form", declaration, spelling}`; a capitalized async/generator or multi-parameter function, in any of these spellings, instead carries `{reason:"not-a-component", declaration, rename}`, where `rename` is the lowercase name of an ordinary function (`_` before it when that is a reserved word) and the message names it. An exact zero-parameter function retains that signature; a present props parameter requires an annotation. Malformed component parameter shape, generator/async **component** form, more than one **component** parameter, duplicate or props-colliding binding, exported/generic/generator local function or declare-before-use violation refuses here. Ordinary component-local functions use the normal-form function parameter grammar, including multiple parameters; declaration position does not make them event handlers. A named event binding retains existing target checks and the installed type verdict. Early, multiple, branch, scalar, fragment, bare and absent returns are not component-grammar failures; invalid inferred Solid result unions report KST_TYPE_ERROR. Ordinary compiled client functions may return JSX without becoming ComponentDecls',
    repairNotes:
      "`{reason?, declaration?, spelling?, rename?}` (component/local declaration shape)",
  },
  KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION: {
    fault: "user",
    fix: "Pass the component a client arrow that calls the server function, such as `onSave={() => save(value)}`, instead of the server function's bare name.",
    repairId: "move-ctx-to-server",
    meaning:
      "Component handler tier steer — a handler prop on a custom component declared in the same module binds a server function by its bare name. Component handlers run on the client tier; call the server function from a client handler instead",
  },
  KST_SIDE_EFFECT_IMPORT_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the clause-less import or replace it with a named import of what the file uses; import a stylesheet only from a client module inside the project.",
    repairId: "remove-import",
    meaning:
      'Side-effect import refusal — a clause-less `import "./x"` names no exported declarations, and under capability-only effect has no meaning to preserve; fail-closed like the rest of the named-only surface; remove the import or use named imports',
    repairNotes: "`{specifier}`",
  },
  KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the JSX or other refused form from the inline `on*` arrow, or move its body into a named function and pass that function's name.",
    repairId: "name-this-handler",
    meaning:
      "Inline event arrow body refusal — an `on[A-Z]` arrow whose body holds JSX, or whose parameter pattern has a computed key. The arrow takes the ordinary parameter grammar otherwise (defaults, optional, rest, patterns, generics, async); handler compatibility is the installed type verdict's. The candidate span covers the offending inline arrow",
  },
  KST_PROJECT_TOO_LARGE: {
    fault: "user",
    fix: "Bring the repair's `axis` under its `limit`: delete unused files, code or styles, or for `save-source-bytes` on a later save, split the source change into smaller saves.",
    repairId: "reduce-or-split-project",
    meaning:
      "Clean-source project resource envelope exceeded — project file count, complete UTF-8 ingress bytes (including file-marker/path bytes), or parsed AST nodes exceeded its deterministic admission budget. Reduce or split the project and retry; `repair.params` reports `{axis,limit,actual}`. Authoring also raises it before commit, for a candidate headed to commit, when an accepted-history object the save writes would pass its 16 MiB envelope (`saveHistoryObjectRefusalV1`): axis `save-source-bytes` (the save's source; an asset is its own object, which the per-file limit fits) or `style-object-bytes` (a style object: the compiled CSS or the candidate accumulator)",
    repairNotes: "`{axis,limit,actual}`",
  },
  KST_SOURCE_ADMISSION_CRASHED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Source-admission host fault — normalize/terminate raised an unexpected non-`NormalizeError`, including a `RangeError` not attributed by the explicit depth guard. Authored source must not be edited speculatively; report the admission component to the host maintainer",
    repairNotes: "`{component}`",
  },
  KST_SERVER_FUNCTION_INVALID: {
    fault: "user",
    fix: "Change the server function as its `reason` says, for example pass enclosing client values as arguments, import the capability it names, or move a `db` write out of a query.",
    repairId: "fix-server-operation",
    meaning:
      "Server-function admission refusal — the declaration, argument/result transport contract, closed effect envelope, capability placement, or compiled server-module use is malformed, non-reifiable, non-static, or outside its admitted executor. Native Solid action/query declarations have their own exact source and use-site diagnostics; this code grants no authority from an unqualified `action` or `query` spelling",
    repairNotes:
      "`{reason, declaration?, callSite?, modulePath?}`; a `karst/db` read outside a server function names its module (`modulePath`) and, in a module the save parsed, its candidate position",
  },
  KST_CAPABILITY_READ_AT_MODULE_LOAD: {
    fault: "user",
    fix: "Move the read of the imported capability out of module-scope code, including functions called at module scope, into a function that runs only when called.",
    repairId: "move-capability-read-into-function",
    meaning:
      "Native server module reads an imported Karst capability during module evaluation — a capability import is read while the ESM file loads, where no request is active. Refused at publication; move the read inside a function",
    repairNotes: "`{version, module, capability}`",
  },
  KST_UNBOUND_IDENTIFIER_AT_MODULE_LOAD: {
    fault: "user",
    fix: "Move the module-scope expression that reads the name into a function, or declare the name in the module.",
    repairId: "move-load-time-read-into-function",
    meaning:
      "Native Node ESM module-scope unbound-at-load — a server module evaluates, while it LOADS, a name that no kept statement declares and that is not a Node worker intrinsic: a browser-only global (`window`), or a plain module-scope read of a declaration the emitter stripped as lowered graph data (`const twice = count() * 2` beside `const [count, setCount] = createSignal(0)`). A name nothing binds refuses earlier, at normalization (KST_UNRESOLVED_IDENTIFIER). Refused at publication, where before the version published and every route under it died at activation with a bare host `ReferenceError`; function bodies are not this rule (a browser global read there fails when the function runs), and `typeof` of an admitted global, the only `typeof` operand normalization leaves for this check, is legal without a binding. Move the evaluation inside a function, or bind the name in the module",
    repairNotes: "`{name}`",
  },
  KST_DUPLICATE_IMPORT_LOCAL: {
    fault: "user",
    fix: "Remove the conflicting import binding, or alias one of the two (`import { x as y }`) if both are needed.",
    repairId: "resolve-import-collision",
    meaning:
      "A local name is bound by multiple imports in one file. Remove or replace the conflicting import binding; alias one binding if both imports are required. Refused by NF import admission before declaration indexing. Source admission identifies the conflicting binding with candidate source coordinates.",
    repairNotes: "`{name}`",
  },
  KST_DUPLICATE_TYPE_NAME: {
    fault: "user",
    fix: "Rename one of the type aliases, interfaces or type-only imports that share the name in this file.",
    repairId: "rename-declaration",
    meaning:
      "A type name is bound more than once in one file: a type alias shares its name with another type alias or interface, or a type-only import (named or namespace) binds the name of a type alias or interface the file declares. Interfaces of one name merge and are admitted. Rename one declaration or binding. Source admission identifies the later binding with candidate source coordinates.",
    repairNotes: "`{name}`",
  },

  KST_HELPER_CALL_TARGET_UNRESOLVED: {
    fault: "user",
    fix: "Call the imported helper directly by name from the route or a top-level helper it calls, instead of passing, returning or capturing it as a value.",
    repairId: "call-project-helper-directly",
    meaning:
      "Native server route uses project-helper or Karst import authority through an indirect flow whose exact authored callable target cannot be resolved — for example, an imported callable is passed as a callback, returned, captured by a nested callable, or otherwise used as a value without a unique retained callable binding; or a nested callable captures an imported capability, table, or operator. A local identity alias is admitted when project-callable analysis proves its exact declaration and transitive authority. When that proof is unavailable, the publisher cannot determine whether the value runs without either omitting required route authority or granting authority from unreachable code, so it refuses before publication. Call the named imported helper directly from the route or another directly reached top-level helper and keep Karst authority reads in that reached top-level call chain.",
    repairNotes: "`{route,helper}`",
  },
  KST_SERVER_READS_CLIENT_ONLY_CODE: {
    fault: "user",
    fix: "Put the data server code reads in its own declaration without JSX, and build the JSX in a component or a separate declaration.",
    repairId: "move-server-data-out-of-client-code",
    meaning:
      'Server code reads client code the server module does not load: a declaration whose initializer creates JSX at module load (`export const config = { title: "Hi", icon: <b /> }` read as `config.title` by a `"use server"` function) or reads such a declaration (`const ids = items.map((i) => i.id)`), read directly, through helpers, or through state a load-time call in that initializer writes, or another module\'s declaration the server omits. Keep the data the server reads in its own declaration without JSX and build the JSX in a component or a separate declaration.',
    repairNotes: "`{route,helper}` (`helper` names the omitted declaration)",
  },
  KST_EXECUTION_PROFILE_UNSUPPORTED: {
    fault: "user",
    fix: 'Rewrite the construct the row names, in the form its message or `replacement` gives; an interpreted module keeps its live preview while you write it. Add `"use esm"` to the named module only for code with no interpreted form, such as server code that writes Drizzle `` sql`...` ``: a `"use esm"` module shows no live preview until it saves, and each project module it imports on the server needs `"use esm"` too. Keep one executor directive per module; a program module takes no `"use esm"`. For an `import()` of a package or a known npm CDN URL, add the package with `dependency_add` and import its name statically; import any other URL statically, which vendors it.',
    repairId: "choose-supported-execution-profile",
    requires: null, // taught at every posture: NF qualification can refuse at every deployment posture; always teach the selected-profile repair
    meaning:
      'NF qualification refusal — the authored interpreted code cannot be served by the selected execution profile without changing ownership, authority, projection, or supported syntax. Qualification returns every deterministic refusal and publishes no executable handle. With `delivery.ssr` on, a module server rendering reaches that is not ESM on both hosts refuses `unsupported-projection` (`projection: "ssr"`): SSR does not render interpreted modules yet; set `execution.defaultExecutor: "esm"` in karst.config.json or add `"use esm"` to the named module.',
    repairNotes:
      "`{reason, ...}` with the parameters of that reason; the SSR refusal carries `{reason, projection, modulePath, setting, value, directive, replacement}`",
  },
  KST_ADMISSION_ARTIFACT_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    requires: null, // taught at every posture: NF gate invariants are not capability-posture-dependent; always teach the system-fault route
    meaning:
      "NF admission invariant — the gate-owned project envelope or an independent re-derivation disagrees with the committed artifact. Nothing is admitted or activated. Closed `reason`: `project-envelope-mismatch` · `profile-descriptor-mismatch` · `program-ownership-mismatch` · `program-link-mismatch` · `program-canonical-source-mismatch` · `program-promotion-correspondence-mismatch` · `program-material-drift`. `profile-descriptor-mismatch`: the execution profile a record carries disagrees with the host's (interpreter, call or linking ABI, resource posture, or a module's profile), and Karst minted that descriptor (`{reason, entry?, interpreterAbi?}`). The first three `program-*` reasons are program assembly invariants, and nothing is saved: the client and server partitions disagree on the module set, a declaration or statement has no owner or two, or a cross-host row names no server entry (`{check, partition?, binding?}`); a normalized application import does not resolve to an exported declaration (`{binding, specifier}`); the printed canonical program source does not re-normalize to its module id, or its directive prologue differs from the submitted module's (`check: \"prologue\"`) (`{modulePath?, code?, check?}`). `program-promotion-correspondence-mismatch` is a program promotion invariant, and nothing is submitted. Closed `check`: `module-missing` · `module-extra` · `normal-form` (the promoted module's normal form differs from the retained module's modulo paths) · `program-root` · `unresolved` (a retained relative specifier does not resolve; with `specifier`) · `print-refused` (the printed files do not normalize; with `code`) · `print-fixpoint` (the printed source does not re-normalize to the ids it was printed from) · `execution-directives` (the directive prologue changed) (`{check, modulePath?, specifier?, code?}`). `program-material-drift` is the program requalification determinism tripwire: re-admitting a revision's unchanged source re-derived a different source-fixed material field (`check`: `abi` (the material format constant) · `attachment` · `catalogEvidence` · `modules` (a module's path, stored text or directives) · `programProfile` · `semanticEvidence`); nothing is written, no successor and no suspension, and the program stays pending (KST_PROGRAM_ACTIVATION_NOT_READY carrying KST_PROGRAM_RECONCILIATION_FAILED). Differences in occurrence-following fields (a module's NF id, which names where its imports resolve, bindings, libraries, style candidates, server entries, profiles) write a qualified successor instead",
    repairNotes: "`{reason, check?, partition?, binding?, specifier?, modulePath?, code?}`",
  },
  KST_CSS_MODULES_UNSUPPORTED: {
    fault: "user",
    fix: "Replace the `*.module.css` import with a side-effect import of an ordinary `.css` file and use its global class names.",
    repairId: "use-global-css",
    requires: null, // taught at every posture: The global-CSS boundary is deployment-posture-independent; always teach the non-module CSS repair
    meaning:
      "CSS Modules are not supported. Use an ordinary global `.css` side-effect import; a `*.module.css` file is never treated as global CSS",
    repairNotes: "`{specifier}`",
  },
  KST_AUTHORING_COORDINATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Authoring coordination or accepted-history input fault, reported as held. The authoring coordinator (`component: "project-authoring"`), the admission gate (`component: "project-admission-gate"`, `reason` the fault text) or the authoring policy (`reason`) failed unexpectedly; a preparation step failed unexpectedly (`component: "project-preparation"`, `step` the step, the stack in the service log); or a source-complete history operation received a malformed internal request, record or selector (`component: "accepted-history-input"`, `reason: "malformed-input"`), including a native re-anchor token or nonce already spent when the change commits. Before history accepts, nothing is accepted and no history or project state is mutated; a fault after history accepted is reported as `held-after-commit`, and that revision is accepted',
    repairNotes: "`AuthoringFaultParams`",
  },
  KST_HISTORY_INTEGRITY_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Accepted-history integrity failure — required durable source, project-asset, normalized-tree, admission, delivery, style, accepted-record, WAL, checkpoint, archive, or retention closure is missing, unreadable, non-canonical, divergent, or out of order. Recovery and historical loading fail closed; no operation, cache re-certification, or current-workspace fallback is used. Closed `reason`: `missing-closure` · `corrupt-closure` · `divergent-closure` · `history-gap`. The server host also raises `missing-closure` when an image or update names an interpreted server NF record, or a unit of one, that the host does not hold and no delivery or durable storage supplies; nothing is recompiled, and the host's running interpreter instance is untouched. `artifactId` names the missing unit, else the missing record. The project service treats that host refusal of an in-place program update as recoverable: the target starts as a fresh activation and the requester's lost state is reported",
    repairNotes: "`AcceptedHistoryIntegrityFaultParams`",
  },
  KST_HISTORY_WRITE_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "recover-accepted-history-write",
    meaning:
      "Accepted-history write outcome is indeterminate — an accepted-transition WAL append may have crossed its durability point, so the live writer is poisoned until cold recovery chooses the exact prior or appended durable state. No live caller may infer rejection or acceptance from the uncertain write",
    repairNotes: "`RecoverAcceptedHistoryWriteParams`",
  },
  KST_DELIVERY_PENDING: {
    fault: "system",
    repairId: "retry-pending-delivery",
    retry: true,
    meaning:
      "Accepted history is delivery-pending — the new occurrence is durably accepted while its exact delivery attempt has not settled; it remains the only pending delivery and later commits are held before WAL until exact retry completes. This is a closed pending state, not a rejection or a served-state overwrite",
    repairNotes: "`RetryPendingDeliveryParams`",
  },
  KST_DELIVERY_INTEGRITY_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Accepted-history delivery-integrity failure — a delivery receipt, atomic project-content acknowledgement, installed revision, or published artifact does not exactly correspond to the accepted occurrence and final delivery intent. The occurrence remains accepted-pending and the prior served projection remains authoritative",
    repairNotes: "`AcceptedHistoryDeliveryIntegrityFaultParams`",
  },
  KST_HISTORY_LOCATION_NOT_EMPTY: {
    fault: "system",
    repairId: "select-empty-project-history",
    meaning:
      "The project history location holds state this release can neither open nor initialize over, and the message names which: files but no `history.sqlite`, a `history.sqlite` with an invalid SQLite header, another history format (params `reason` `application-id` · `user-version` · `journal-mode` with the `found` and `expected` header values), a browser pool journal without its database, or entries where a new project's opening history goes. The host holds before decoding or changing that location. Reset starts a fresh project; only a release that reads its format opens an older-format project, so back it up first",
    repairNotes: "`SelectEmptyProjectHistoryParams`",
  },
  KST_COMMENT_PLACEMENT_UNSUPPORTED: {
    fault: "user",
    fix: "Move or delete the comment at `start`-`end` in `path`, placing it on its own line before the statement or row it describes.",
    repairId: "edit-comment-placement",
    meaning:
      "A source-bound NF comment cannot be printed with its exact bytes, order, code attachment and effective directive position, or the printed source fails comment-aware reparse equivalence. The accepted source is unchanged. Params `{path,start,end,reason}` identify the comment and closed refusal reason: `unsupported-placement` · `attachment-mismatch` · `text-mismatch` · `code-mismatch` · `directive-position`",
    repairNotes: "`{path,start,end,reason}`",
  },
  KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED: {
    fault: "user",
    fix: "Per the `reason`, replace a generator with an async function or array, call package imports and schedulers directly instead of aliasing or storing them, and rename `then`/`catch`/`finally` members.",
    repairId: "rewrite-browser-context-flow",
    meaning:
      "Browser server-module request context cannot be preserved for this source pattern. Publication refuses before activation; Node admission is unchanged. Closed `reason`: `unsupported-function-form` (a generator, a `using` declaration, or a scheduler or promise callback created in a class expression's static part or a computed pattern key while parameters or a field initializer run) · `opaque-callback-boundary` · `opaque-thenable-boundary` · `unsupported-server-render`. Return an array or use an async function in place of a generator; keep request-context callbacks out of unsupported package or native async APIs, and pass a scheduler or promise callback inline, created in a function body or a plain default. For `unsupported-server-render`, select client rendering for the browser runtime. An object whose shape only the run time knows (a computed key, spread, `__proto__`, `Object.fromEntries` or `object[key] = value`) publishes; if it has a callable `then`, `catch` or `finally`, it throws this code at run time inside its request, or fails activation at module load, carrying `fault` and no repair. A member named `then`, `catch` or `finally` written in source refuses as `opaque-thenable-boundary`. Rename the key.",
    repairNotes: "`{module,reason}`",
  },
  KST_NODE_BUILTIN_IMPORT: {
    fault: "user",
    fix: "Remove the Node builtin import, or replace it with a Karst capability (`karst/db`, `karst/storage`, `karst/auth`), an admitted package or a Web-standard global.",
    repairId: "replace-node-builtin-import",
    meaning:
      "Authored Node builtin import refused. Project admission refuses every static import binding and literal dynamic `import()` of a `node:` specifier in authored project source, client or server, compiled or interpreted, before any executor-specific admission. It refuses a bare builtin name (`fs`, `path`, the Node `builtinModules` roster) the same way in a server-tier file, where Node resolves it to the builtin; a client-tier file keeps bare names for installed packages such as `buffer` or `events`. Server emission rewrites an admitted bare name to its `node:` specifier and refuses with this code a bare name that reaches it without the opt-in. Denial is the default on both runtimes. A native project admits them only when `karst.config.json` sets `execution.nodeBuiltinImports: true`, a startup setting that a human changes and that takes effect on restart; the browser-runtime profile refuses them whatever the setting says. Repair by removing the import or replacing it with an injected Karst capability (`karst/db`, `karst/storage`, `karst/auth`), an admitted package or a Web-standard global. Params `{specifier,setting}`: `specifier` is the refused import and `setting` the native opt-in key; the candidate location params name the importing file and binding or `import()` call. Nothing is admitted. Programs keep KST_PROGRAM_IMPORT_NOT_BINDABLE `node-builtin`",
    repairNotes: "`{specifier,setting}`",
  },
  KST_COMPUTED_TYPE_KEY_UNSUPPORTED: {
    fault: "user",
    fix: "Declare the computed key's value as a module-scope `const` and write the type's key as that constant's name.",
    repairId: "name-computed-type-key",
    meaning:
      "A computed key inside a type is not an entity name. Type nodes store a computed member name or signature-parameter pattern key only as an identifier or a dotted identifier path (`[KEY]`, `[Symbol.iterator]`); a string or number literal key folds to a static name. A call, element access or other expression key has no type-node form, so `{ get [f()](): string }` and `({ [f()]: [y] }: X) => void` refuse. Params `{key}`: the key's source text; the candidate location params name it. Nothing is admitted. Repair by declaring the key as a module-scope `const` and naming that constant in the key",
    repairNotes: "`{key}`",
  },
  KST_EXECUTION_UNIT_UNDECODABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "NF unit data refused — an NF execution unit, NF record or successor message cannot be decoded. Closed `reason`: `malformed` (not JSON, wrong type, a key population that is not exactly the codec's, an undecodable embedded module, a reference that names no row, a unit that contradicts its record or projection, or a program client message whose binding is not `program-client`, whose record is not a program client record, or whose record names a unit neither the message carries nor the mount retains, or an application server message whose binding or record names another source image, a program activation, another accepted selector or another record than the authenticated activation it rides with, refused before anything is held at `binding.*` or `record.id`) · `noncanonical` (bytes read from storage are not the canonical JSON encoding, or keyed rows are out of canonical order or repeat a key) · `unsupported-abi` (the unit, record, message, linker or program profile names an ABI or wire version this build does not implement) · `id-mismatch` (`moduleId` is not the decoded module's id, or a message-carried unit or record id is not the id of its content, checked only for stored bytes). Nothing is installed, and the host's installed record is untouched. Params `{reason,field}`: `field` is the path of the first offending member, such as `bindings[2].slot`.",
    repairNotes: "`{reason,field}`",
  },
  KST_ROUTER_ROOT_CONFLICT: {
    fault: "user",
    fix: "Keep one module-level `createRouter` matching `routing.pages` (`fileRoutes(pageRoutes)` or an array literal of route objects), render it from the entry, and remove competing route code in `files`.",
    repairId: "route-root-conflict",
    meaning:
      'Router root conflict. Closed `reason`: `duplicate-root` (more than one module-level `createRouter({ routes: fileRoutes(pageRoutes) })` declaration) · `misplaced-manifest` (a module uses `virtual:file-routes` other than as the `pageRoutes` argument of that one declaration, including a default, namespace or side-effect import) · `manifest-without-file-pages` (a module imports `virtual:file-routes` without `routing.pages: "files"`) · `declared-routes` (a module-level `defineRoutes` const competes with `routing.pages: "files"`, whose one Router is `createRouter({ routes: fileRoutes(pageRoutes) })`) · `router-table` (a module-level `createRouter` whose `routes` is not `fileRoutes(…)` competes with `routing.pages: "files"`) · `router-unrendered` (no module renders the authored Router — the file-pages root or a `createRouter({ routes: [...] })` table — as a JSX tag, directly or through a named import of its declaring module (a re-export is not followed), so no page is served, or the selected client entry renders it neither directly nor through a component it renders, so pages render outside the Router; render it from the entry\'s default export: `export default function App() { return <Router>{(props) => props.children}</Router>; }`) · `several-tables` (without file pages, route rows come from more than one route call: an app has one module-level `createRouter` table, and a `defineRoutes` or `defineRoute` const it composes is declared in the same module) · `unread-table` (without file pages, the one route call is not a module-level `const` initializer or its options name no `routes`) · `unread-rows` (the Router table has rows Karst does not read: its `routes`, a `children` value or an entry of either that is no route object literal, such as `routes: make()`, `[...base, …]` or `children: { … }`; a `createRouter` options spread, computed key or `routes` method; or a lazy row other than `lazy(() => import("./page"))` or `lazy(() => import("./page"), { export: "Name" })` of a module exporting that component, with `lazy` imported from `solid-js`, written in a row or a `const` of the table\'s module, or such a lazy row in a table the server copy keeps, through a `defineRoute(...)` row, a `paths` export or another server reference, where its `import()` would run; write `routes` and each `children` as an array literal of route objects in the table\'s module, and import a page of a kept table statically). Params `{reason,files}` plus `directory` for `declared-routes` and `router-table`, and `entry` (the entry component\'s slot) for a `router-unrendered` entry that does not render the Router; `files` names every competing module, the Router\'s or the tables\' modules, or for `unread-rows` the modules holding the unread rows. Nothing is admitted.',
    repairNotes: "`{reason,files,directory?}`",
  },
  KST_ROUTER_ROOT_MISSING: {
    fault: "user",
    fix: "Declare `const Router = createRouter({ routes: fileRoutes(pageRoutes) })` in one module, importing `fileRoutes` from `@solidjs/router/fs` and `pageRoutes` from `virtual:file-routes`.",
    repairId: "route-root-missing",
    meaning:
      'File-route root missing — `routing.pages` is `"files"` and the route directory holds a page, but no module declares `const Router = createRouter({ routes: fileRoutes(pageRoutes) })` with `fileRoutes` from `@solidjs/router/fs` and `pageRoutes` from `virtual:file-routes`. Params `{directory}`. Nothing is admitted.',
    repairNotes: "`{directory}`",
  },
  KST_ROUTE_PATH_CONFLICT: {
    fault: "user",
    fix: "Rename, move or remove one of the files in `files` so each page, HTTP method export and `public/` asset serves its own path.",
    repairId: "route-pattern-conflict",
    meaning:
      'Route files match the same path. Closed `kind`: `page` (two leaf pages under `routing.pages: "files"` match the same requests after `(group)` segments, trailing slashes and parameter names are normalized, e.g. `users/[id].tsx` and `(admin)/users/[slug].tsx`; a layout and its index child, and static versus parameter or catch-all segments, are legal) · `http` (more than one file exports HTTP methods at one normalized path, whatever their methods, because upstream `createAPIHandler` refuses a duplicate path) · `http-page` (a route file exports `GET` or `HEAD` at the exact normalized path of a page in another file, so the handler would answer every direct visit to the page: under `routing.pages: "explicit"` a leaf page of the `createRouter({ routes: [...] })` table, under `pages: "files"` another route file\'s page, layouts included and optional parameters expanded; a `GET` beside a page in the same file is legal and falls through to that page when it returns `undefined`, as upstream does; other methods are legal and a catch-all page claims no exact path; params add `methods`, the conflicting method exports) · `http-asset` (a route file exports `GET` or `HEAD` at the exact path of a `public/` asset, compared case-insensitively, e.g. `src/routes/robots.txt.ts` and `public/robots.txt`; the asset answers those methods first, as upstream serves static files before routes, so the handler would never run for them; other methods are legal and a parameter or catch-all pattern claims no exact path; `files` names the route file and the asset, params add `methods`). Params `{kind,pattern,files}` with the normalized `pattern` (`:` parameter, `:?` optional, `*` catch-all; static segments lowercased, because Solid Router matches them case-insensitively). Nothing is admitted.',
    repairNotes: "`{kind,pattern,files,methods?}`",
  },
  KST_ROUTE_LAYOUT_HIDES_PAGES: {
    fault: "user",
    fix: "Render `{props.children}` in the component of the file in `file`; or, when the repair has a `suggestedFile`, move the file there so it is a page of its own.",
    repairId: "route-layout-children",
    meaning:
      "A layout shows none of its pages. Under `routing.pages: \"files\"` a page file beside a folder of the same name (`workshops/[id].tsx` beside `workshops/[id]/`) is that folder's layout, and Solid Router renders the folder's matching page as the layout's `props.children`. The layout's component certainly renders no children: it has no props parameter, or destructured props without `children` (a `props` parameter is not checked). So the pages in `pages` never show, and the layout's own path is served only through an `index` page of the folder. Params `{file,pages,suggestedFile?}`: `suggestedFile` is `<folder>/index.tsx`, where the page keeps its path, unless the folder is a `(group)` (meant as a layout; its index would serve another path) or a page already serves that path, such as the folder's own index page. Nothing is admitted.",
    repairNotes: "`{file,pages,suggestedFile?}`",
  },
  KST_ROUTE_EXPORTS_INVALID: {
    fault: "user",
    fix: 'Make the change the message gives for its `reason`, such as declaring a handler as top-level `export async function GET(event)` without "use server" or moving client-used code out of handler modules.',
    repairId: "route-export-invalid",
    meaning:
      'Route file exports are invalid. Closed `reason`: `page-export-under-explicit` (a module under the route directory exports `default` or `route` while `routing.pages` is `"explicit"`; add the page to the `createRouter({ routes: [...] })` table or select `pages: "files"`) · `config-without-page` (a `route` export without a `default` page export under file pages) · `options-only` (the only HTTP method export is `OPTIONS`; export it beside another method) · `handler-not-function` (an HTTP method export, directly or through a re-export, names something other than a top-level `function` declaration, such as `export const GET = …`; the handler is a server entry root and is analyzed as a function) · `handler-server-function` (an HTTP method export names a `"use server"` function; a handler is not a server function and mints no RPC reference, so remove the directive) · `client-import` (a client module imports, by value, side effect, re-export or `import()`, a module that runs HTTP handlers: a route file exporting methods or a module declaring a handler a route file re-exports; or that module is the client entry. Handler modules and the modules only they reach are compiled into the server code and omitted from browser output, so move what the client uses into a module that runs no handler; type-only imports are legal; params add `importers`, the importing client modules, and `exports` names the handlers the module runs. Under file pages a route file exporting both a page and methods is a client module whose browser projection omits its methods and the declarations and imports only they reach, so the refusal names a client module that imports one of its method exports by name, through a barrel, as a namespace or by `import()`; `exports` names those methods) · `page-reference` (under file pages, code a mixed route file keeps in the browser, such as its page, its `route` export or module initialization, reads one of its own method exports; upstream would ship that handler to the browser; move what both use into a function the handler and the page call) · `paths-cycle` (under file pages, a route file exporting `route` whose load reads the file-pages Router or a binding its module derives from it at load, such as `paths` from `export const { paths } = Router`: in its own top-level code, or in the top-level code of a module it loads through value or side-effect imports, barrels routed through. A read counts in a top-level initializer or statement, in a function run there (immediately called, or passed to a method call such as `xs.map(fn)`), and in the body of a function or class that top-level code calls, constructs or reads a member of (`f.call(…)`, `f.apply(…)`, a static getter), directly or through a `const` alias (`const run = f`), imported ones included; a read inside a function or component body nothing runs at load does not, nor a function passed to a call of a name such as `query(fn)`, and type-only imports and `import()` are not followed. Reading it builds the Router, which reads that page\'s `route` before it exists; read it inside a function or component body nothing calls while the page loads, or write the link as a literal path; params add `imports`, the modules from the page to the module that reads it, in import order, empty when the page itself reads it, and `calls`, each imported function called on the way as `module#function`, outermost first). Params `{file,reason,exports}`. Star and namespace re-exports are refused earlier by the project normalizer, so a route file\'s roles are always explicit. Nothing is admitted.',
    repairNotes: "`{file,reason,exports,importers?,imports?,calls?}`",
  },
  KST_ROUTE_RESERVED_HOST_PATH: {
    fault: "user",
    fix: "Rename or move the route or `public/` file in `file` so it serves a path outside the host-reserved path the repair's `reserved` names.",
    repairId: "route-host-path-conflict",
    meaning:
      "Route file or public file serves a host-owned path. A file page or HTTP entry path, or the root URL a `public/` file publishes at (`public/__karst/style/x.png` at `/__karst/style/x.png`), falls under a row of the shared reserved-host-path table (`@karst/app-host/reserved-host-paths`): for example `/health`, `/m/*`, `/_server/*`, `/__karst/*`, `/assets/*`, `/storage/*`, `/platform/*` or a browser-profile root; exact `/` is reserved for HTTP entries only. A public file under `/assets/*` is admitted, since the asset mount serves it; browser-profile admission reports public files under its own roots as KST_ROUTE_IN_HOST_NAMESPACE instead. Route patterns are compared as literal text, so a top-level parameter or catch-all claims nothing. Params `{file,path,reserved,kind}`: `reserved` is the table row id and closed `kind` is `page`, `http` or `asset`. Nothing is admitted.",
    repairNotes: "`{file,path,reserved,kind}`",
  },
  KST_PUBLIC_ASSET_PATH_INVALID: {
    fault: "user",
    fix: "Rename the `public/` file in `file` to the repair's `suggestedFile`, or to a path of lower-case letters, digits, `.`, `_` and `-`, and update the URLs that load it.",
    repairId: "rename-public-asset",
    meaning:
      "Public file name the host cannot serve. Every path segment under `public/` must be lower-case ASCII letters, digits, `.`, `_` and `-`, starting with a letter or digit: `public/Kart.glb`, `public/my file.png` and `public/.well-known/a.json` refuse, `public/kart.glb` is served at `/kart.glb`. Params `{file, suggestedFile?}`: `suggestedFile` is the lower-case path when lower-casing alone makes it servable and no project file or host-reserved path has that name. Nothing is admitted.",
    repairNotes: "`{file, suggestedFile?}`",
  },
  KST_HTTP_ROUTE_PATTERN_UNSUPPORTED: {
    fault: "user",
    fix: "Replace the optional `[[param]]` segment in the HTTP route file's path with a required `[param]`, or split it into route files with and without the segment.",
    repairId: "http-pattern-unsupported",
    meaning:
      "HTTP route pattern unsupported — an HTTP route file path has an optional parameter (`[[id]]`), which upstream `createAPIHandler` refuses when it builds the handler. Closed `reason`: `optional-parameter`. Params `{file,pattern,reason}`. Nothing is admitted.",
    repairNotes: "`{file,pattern,reason}`",
  },
  KST_ROUTE_CONFIGURATION_INVALID: {
    fault: "user",
    fix: "Export `route` as a `const` object literal or `defineFileRoute(path, { … })` over one, passing the `expected` path the file serves.",
    repairId: "route-config-invalid",
    meaning:
      'Route configuration invalid. Closed `reason`: `path-witness` (`route = defineFileRoute("<path>", …)` names a path other than the one the file serves; the argument is a type witness, never a runtime path; params `{file,reason,expected,actual}`) · `config-unread` (a file page exports `route`, but not as a `const` object literal with keyed properties or `defineFileRoute(path, { … })` over one, for example a reassignable `let route`, so its `preload`, `search`, `info` and `matchFilters` are not known; params `{file,reason}`). Nothing is admitted.',
    repairNotes: "`{file,reason,expected,actual}`",
  },
  KST_HTTP_HANDLER_PROFILE_UNSUPPORTED: {
    fault: "user",
    fix: 'Add "use esm" to the module in `file`, or for `interpreted-indirect-export` declare each handler in its route file as `export function GET`.',
    repairId: "http-profile-unsupported",
    meaning:
      "HTTP handler execution profile unsupported. Compiled (`esm`) handlers serve from the route file's emitted module; a relaxed-interpreted route file that declares the handler as its own same-named method export (`export function GET`) serves it from the server NF record under `relaxed/v10`. Any other selection is refused, naming the module the repair changes, one refusal per module and reason. Closed `reason`: `strict-interpreted` (the route file or the declaring module is strict-interpreted; strict interpretation has no HTTP request/response adapter) · `interpreted-indirect-export` (a re-exported or renamed handler whose route file or declaring module is interpreted: the interpreted entry is its route file's own export) · `handler-dependency` (a module the server interprets that HTTP handlers reach only through ESM code, from a compiled route file or an ESM helper: no interpreted HTTP entry reaches it, so the server NF record does not serve it to a compiled handler) · `interpreted-page` (under file pages, a route file that exports both a page and methods, whose page the client interpreter runs: it cannot omit the handlers from the page's unit). Params `{file,reason,methods,routeFiles}`: `file` is the refused module, `methods` the handlers it runs, `routeFiles` the route files serving them. Select the `esm` executor for `file`, or for `interpreted-indirect-export` declare each handler in its route file. Nothing is admitted.",
    repairNotes: "`{file,reason,methods,routeFiles}`",
  },
  KST_HTTP_METHOD_NAME_RESERVED: {
    fault: "user",
    fix: "Rename the component to a name that is not an HTTP method (`GET`, `POST`, `PUT`, `DELETE`, `PATCH`, `HEAD`, `OPTIONS`) and update its JSX tags.",
    repairId: "rename-declaration",
    meaning:
      "HTTP method name reserved. A top-level declaration named `HEAD`, `GET`, `POST`, `PUT`, `DELETE`, `PATCH` or `OPTIONS` is an HTTP route handler, never a component, so a JSX tag cannot name it (`function POST() { return <p />; }` used as `<POST />`). The semantic `component.rename` operation refuses renaming a component to one of these names with the same message (KST_SOURCE_OPERATION_INAPPLICABLE `component-form`). Params `{name}`. Nothing is admitted. Repair by renaming the component.",
    repairNotes: "`{name}`",
  },
  KST_LOWERCASE_EVENT_ATTRIBUTE: {
    fault: "user",
    fix: "Rename the attribute to the camelCase handler name in `replacement`, such as `onclick` to `onClick`.",
    repairId: "rename-event-attribute",
    meaning:
      'Lowercase or namespaced event attribute holds a function — an intrinsic (lowercase-tag) element attribute whose name matches `on[a-z]…` (`onclick`) or `on:…` (`on:click`) has a function expression or arrow as its value. Solid 2.0 treats these names as plain attributes, not event handlers, so the function renders as its source text and never runs on the event. Only the camelCase `on[A-Z]` form (`onClick`) binds a handler. A string value (`onclick="return 1"`) stays an ordinary attribute, and a component prop with such a name is that component\'s own prop. Params `{name,replacement,candidateStart,candidateEnd,candidateLine,candidateColumn}`: `name` is the authored attribute name, `replacement` the camelCase handler name (the installed Solid JSX event name when one exists, otherwise `on` plus the event with its first letter capitalized), and the candidate span covers the attribute name. A structural `jsx.property.set` NF operation refuses the same value with `{name,replacement}` and no span. Nothing is admitted. An `on:…` name refuses with any value, because the Solid compiler refuses that namespace.',
    repairNotes: "`{name,replacement,candidateStart,candidateEnd,candidateLine,candidateColumn}`",
  },
  KST_IMPORT_META_ENV_ACCESS_INVALID: {
    fault: "user",
    fix: "Read only `PUBLIC_`-prefixed names from `import.meta.env` without assigning to it, and read a secret as `process.env.NAME` in server code.",
    repairId: "use-public-env-name",
    meaning:
      "`import.meta.env` access refused. `import.meta.env` is the public environment object: any module may read a name that starts with `PUBLIC_`, statically (`import.meta.env.PUBLIC_DOCS_URL`, `import.meta.env?.PUBLIC_X`, `const { PUBLIC_X } = import.meta.env`) or computed (`import.meta.env[name]`). Closed `reason`: `non-public-name` (a static member, string-literal computed key or destructured key whose name does not start with `PUBLIC_`, such as `import.meta.env.SECRET`; server code reads such a name as `process.env.NAME`) · `assignment` (an assignment or update whose target is `import.meta.env` or one of its members; the object is read-only). Params `{name,reason}` and the candidate location params: `name` is the authored member name, or null for a computed key or the whole object; `candidateFile` names the module. The diagnostic never carries an environment value. Nothing is admitted.",
    repairNotes: "`{name,reason}`",
  },
  KST_CLIENT_READS_PROCESS: {
    fault: "user",
    fix: 'Read a public value as `import.meta.env.PUBLIC_NAME`, and move secret `process.env` reads into a "use server" function or an HTTP handler.',
    repairId: "move-process-read",
    meaning:
      'Client code reads `process` — a free `process` reference (an unbound identifier, or `globalThis.process`, `window.process` or `self.process`) runs as client code, on any executor. Client code has no `process`: the browser has none, and server-side rendering would read the host\'s whole environment. A reference is server code, and admitted, inside a `"use server"` function body, inside a top-level function that only server function bodies and HTTP handlers reach (HTTP handlers included), in a `"use server"` module, in a module that only `"use server"` modules and route files holding HTTP handlers and no page load, and in a declaration a mixed route file\'s browser projection omits. A module that declares a component or a default export, or that a client module imports, is client code. Preparation reads the complete project, cold and warm, and reports the first reference of each refused module. Params `{modulePath,form,declaration?}`: `form` is the spelling (`process`, `globalThis.process`), `declaration` the top-level declaration holding it (absent for a module-scope statement that declares nothing). Read a public value as `import.meta.env.PUBLIC_NAME`, and move secret reads into a `"use server"` function or an HTTP handler. Nothing is admitted.',
    repairNotes: "`{modulePath,form,declaration?}`",
  },
  KST_STRICT_MODULE_READS_ENV: {
    fault: "user",
    fix: "Move the environment read into compiled or relaxed-interpreted server code, or pass the value into the strict module as an argument.",
    repairId: "remove-strict-environment-read",
    meaning:
      "Strict-interpreted module reads an environment variable — a module the strict interpreter runs reads `process` or `import.meta.env`. Strict code receives only injected capabilities, so it reads no environment variable, `PUBLIC_` names included; compiled and relaxed-interpreted modules read them. One refusal per module, before the effects analysis refuses the read for another reason. Params `{modulePath,form,declaration?}`, as for KST_CLIENT_READS_PROCESS. Read the value in compiled or relaxed-interpreted server code, or pass it in as an argument. Nothing is admitted.",
    repairNotes: "`{modulePath,form,declaration?}`",
  },
  KST_CLASS_FORM_UNSUPPORTED: {
    fault: "user",
    fix: "Rewrite the refused class form as the message's repair says, keeping a named top-level class with plain fields, one constructor, methods and accessors.",
    repairId: "rewrite-class-form",
    meaning:
      "Class form refused — the class syntax lies outside the admitted class form: a named class declaration at module top level, `extends` of an identifier or member path, fields, one constructor, methods, getters and setters, `#private` members, instance members keyed `[Symbol.iterator]` or `[Symbol.asyncIterator]`, bodiless method overloads, and `super` calls and reads. `export default class` keeps KST_IMPORT_EXPORT_FORM_UNSUPPORTED. Params `{reason, member?}` plus the candidate source params (`candidateFile`, `candidateStart`, `candidateEnd`, …), whose span covers the refused form; `member` names the class member holding it, when the member has a static name. Closed `reason` and its repair: `private-name` (a `#x in o` brand check → `o instanceof C`) · `static-block` (move the statements into static field initializers or after the class) · `decorator` (call the function explicitly after the declaration) · `class-expression` (declare a named top-level class) · `nested-class` (move the declaration to module top level) · `call-heritage` (bind the call to a top-level `const` before the class and extend that name) · `computed-key` (a computed key other than an instance `[Symbol.iterator]` or `[Symbol.asyncIterator]`, or one the module's own `Symbol` binding shadows → use a literal key) · `parameter-property` (declare the field and assign it in the constructor) · `auto-accessor` (write a field plus get/set) · `abstract` (drop `abstract` and throw in the base method body) · `overload` (a constructor, private or computed-key overload → keep only the implementation signature, typed with a union) · `index-signature` (use a `Map` field) · `declare-field` (drop `declare`) · `optional-method` (an optional method with a body → drop the body or declare an optional field `m?: (…) => R`) · `super-write` (assign `this.x`) · `blocked-key` (rename the member; `__proto__`). Nothing is admitted.",
    repairNotes: "`{reason, member?}` plus candidate source params",
  },
  KST_SERVER_IMPORTS_CLIENT_ONLY_PACKAGE: {
    fault: "user",
    fix: "Move the code that reads the client-only package out of server functions, exported declarations and top-level statements, into a component or a module server code does not import.",
    repairId: "move-client-import-out-of-server-code",
    meaning:
      "Server code reads a package with no server copy — a server module's emitted code, or a relaxed interpreted server unit, imports a release package the server cannot load (`karst` client entries such as `karst/catalog`, or `@solidjs/signals`). Server emission drops a client-only declaration (an unexported top-level declaration that reads such a package and that kept code does not name), so a `v.object(...)` schema only components read never reaches this code. It refuses when server code (a server function, an exported declaration, a top-level statement) reads the package, when kept code names a client-only declaration, or when a client-only declaration at load calls, writes, passes, spreads or destructures another import, or a module binding kept code reads other than a `const` bound to a primitive literal. Params `{module,specifier,package,bindings,declaration?}`: `bindings` are the local names of the import, `declaration` the client-only declaration that cannot be dropped. Repair by moving that code out of server-reached code: into a component, or into a module server code does not import. Nothing is published",
    repairNotes: "`{module,specifier,package,bindings,declaration?}`",
  },
  KST_RECOVERY_ARTIFACT_AUTHORITY_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Cold recovery rebuilt owners whose client or server artifact authority id differs from the one the accepted record stores. Recovery holds and serves nothing rebuilt; the accepted record is unchanged. One diagnostic per differing side; closed `reason`: `client-artifact-authority` · `server-artifact-authority`",
    repairNotes: '`{component: "accepted-artifact-reconstruction", reason, acceptedRevisionId}`',
  },
  KST_CLIENT_ONLY_MODULE_WRITES_SERVER_STATE: {
    fault: "user",
    fix: "Move the top-level statement into the module whose state it changes, into a module server code imports, or into a function that code calls.",
    repairId: "move-load-time-write-to-server-code",
    meaning:
      "A top-level statement of a module no server code imports changes state the server reads. The server image loads only the modules server code imports, so only the browser would run the statement and the server's copy of that state would stay unchanged. The statement declares nothing and, directly or through its module's declarations, writes a property of `globalThis` (an assignment or update of `globalThis.x` or `globalThis[k]`, `Object.assign` or `Object.defineProperty` on it) or names a binding imported from a module the server runs. Reading `globalThis` or calling its methods does not count. Params `{module,statement,line?}`: `statement` is the statement's index among the module's top-level statements. Repair by moving the statement into the module whose state it changes, into a module server code imports, or into a function that code calls. Nothing is published",
    repairNotes: "`{module,statement,line?}`",
  },
  KST_SQL_ON_SQLITE_PROJECT: {
    fault: "user",
    fix: "Rewrite the SQL to collection operations from `karst/db`, or ask the user to set `data.database.kind` to `pglite` in `karst.config.json` and restart Karst.",
    repairId: "rewrite-sql-to-collections",
    meaning:
      "SQL written against the Postgres schema refused on a SQLite project (`data.database.kind: \"sqlite\"`). Project admission refuses every static import of `drizzle` from `karst/db`, of `karst/db/schema`, and of `drizzle-orm` or an entry under it (`sql`, `eq`, `drizzle-orm/pg-core`), and every literal dynamic `import()` of those modules, before any executor-specific admission. A `drizzle` reached through `import * as db` refuses at run time as KST_DRIZZLE_ON_SQLITE_AT_RUNTIME. SQL is a Postgres feature. Repair by rewriting the code to collection operations from `karst/db`, or by asking the user to set `data.database.kind` to `pglite` in `karst.config.json` and restart Karst, which opens that kind's own database and copies no data. A project switched to SQLite with this source holds its start (KST_STARTUP_UPGRADE_HELD, with this code beneath it) and repairs in place: the first candidate that rewrites the code (a folder project's save, a history-sourced project's draft edit) is the upgrade and serves without a restart. Params `{specifier,setting}`: `specifier` is the refused module and `setting` the configuration key; the candidate location params name the importing file and binding or `import()` call. Nothing is admitted",
    repairNotes: "`{specifier,setting}`",
  },
  KST_COMMIT_DIRECTIVE_INVALID: {
    fault: "user",
    fix: 'Put one `"use autocommit"` or `"use transaction"` as a plain string first in a server function or HTTP handler body; queries and programs take only `"use transaction"`.',
    repairId: "fix-commit-directive",
    meaning:
      'Commit directive refused. `"use autocommit"` and `"use transaction"` choose how an HTTP handler or a server function saves, overriding `data.database.commit`, and must be plain strings in the directive prologue of its body. Closed `reason`: `misplaced` (outside a function\'s directive prologue, at module level, parenthesized or a template) · `not-handler` (on a function that is neither an HTTP handler nor a server function) · `conflicting` (more than one in one body) · `query` (`"use autocommit"` on a query source, which writes nothing; `"use transaction"` there is allowed) · `program` (`"use autocommit"` on a program\'s server function, which runs in one transaction). Nothing is admitted.',
    repairNotes: "`{file?,directive,reason}`",
  },
  KST_OPTIMISM_ON_IMMEDIATE_SERVER_FUNCTION: {
    fault: "user",
    fix: 'Remove `withOptimism` from the call, or add `"use transaction"` to the server function it wraps.',
    repairId: "remove-optimism-or-use-transaction",
    meaning:
      '`withOptimism` wraps an immediate server function. A failed attempt rolls the optimistic update back, but the function\'s kept writes stand and are visible before it settles, so the view would disagree with the data. Nothing is admitted. Remove `withOptimism`, or make the function `"use transaction"`',
    repairNotes: "`{path,start,end,mapping}`",
  },
  KST_STARTUP_UPGRADE_HELD: {
    fault: "user",
    fix: "Repair the source the accompanying diagnostics name, or change the dependencies. In a `folder` project, edit the folder and save. In a `history` project, use the project agent's draft tools or dependency tools. The first change that passes lifts the hold.",
    repairId: "repair-held-source",
    meaning:
      "A start is held: the installed dependencies, the selected type checker or the admission configuration changed since the accepted source was accepted, and the source does not pass under the new ones. Nothing serves and the old build is not reopened. Status lists it first, followed by the refusal's own diagnostics (such as KST_DEPENDENCY_IMPORT_UNRESOLVED or KST_TYPE_ERROR), which name the files to repair. The first candidate that passes is committed as the upgrade, after which the project serves it and authoring opens, without a restart. A candidate cannot answer rename questions: one that renames a collection or field the database holds refuses with KST_RENAME_ANSWERS_INVALID `separate-saves`; repair first, then change the shape in a later save. After an installed dependency or type-checker change the held head's policy facts are unknown, so with `admission.confirmations` on a candidate that changes authored source asks for a confirmation (`impact-gaps-relevant`); after an admission configuration change alone they were recovered under the configuration that accepted the head, and a candidate asks only for an impact they show. A dependency change runs while held, and lifts the hold when the accepted source passes under it. One under which the source still fails stays installed, and its diagnostics replace the ones beneath this row. `sourceMode` `folder`: every authoring request, an agent's attach included, refuses with this code, and each save to the folder is assessed under the new context; a save that still refuses replaces the diagnostics beneath. With no diagnostics beneath it, the folder changed while the start assessed it and is assessed again, or a save passed and waits for the person's confirmation (the message says which); such a save waits as a running folder save does: status lists it as a workspace confirmation, `karst confirm` commits it as the upgrade, and a newer save replaces the request. `sourceMode` `history`: the agent attaches, and only the project target's draft edits, `accept_draft`, `discard_draft` and the dependency tools run; every other authoring request, a program write included, refuses with this code. Each draft admission assesses the complete draft source under the new context: one that still refuses answers `drafted` (`accept_draft`: `refused`) with its diagnostics and keeps the draft, and status keeps the head's rows; one that asks answers `confirmation-required`, relayed with `accept_draft {confirmation}`. With no diagnostics beneath it, the accepted source passes under the new context but asks for a confirmation (the message names the reasons): `accept_draft` on a clean draft submits it unchanged and answers `confirmation-required`, relayed the same way. A restart keeps the draft and holds again. Closed `reason`: `installed-dependencies` · `type-checker` · `admission-configuration`. Nothing is accepted until a candidate passes.",
    repairNotes:
      '`{reason: "installed-dependencies" | "type-checker" | "admission-configuration", sourceMode: "folder" | "history"}`',
  },
  KST_COLLECTION_NAME_RESERVED: {
    fault: "user",
    fix: "Rename the collection so its name does not begin with `karst_` or `sqlite_` in any case.",
    repairId: "rename-reserved-collection",
    meaning:
      "Collection name reserved on a SQLite project. A collection's table is its name in lower case, in the one file that also holds Karst's tables and indexes, so a name beginning `karst_` or `sqlite_` in any case refuses. Postgres keeps Karst's tables in their own schema and admits these names. Nothing is admitted. Rename the collection. Params `{collection,prefix}`",
    repairNotes: "`{collection,prefix}`",
  },
  KST_ROUTE_PRELOAD_ARGUMENT_COUNT: {
    fault: "user",
    fix: "Change the route `preload` call to pass the `query` an argument count its server source accepts: at least `expectedMin`, and at most `expectedMax` when that is not null.",
    repairId: "fix-args",
    meaning:
      "Route preload argument count refused — a route `preload` calls a Router `query` with fewer arguments than its server source requires or more than it takes. A source's required parameters set the minimum; optional parameters raise the maximum, and a rest parameter removes it. Params `{path,occurrence,expectedMin,expectedMax,actual}`: `expectedMax` is null for a rest source. Pass an argument count the source accepts. Nothing is admitted.",
    repairNotes: "`{path,occurrence,expectedMin,expectedMax,actual}`",
  },
  KST_CLIENT_IMPORTS_SERVER_ONLY_MODULE: {
    fault: "user",
    fix: 'Import the marked module only inside `"use server"` functions or move client code out of it; a marked page, layout or entry drops the marker and moves its server-only code to a marked module.',
    repairId: "server-only-client-import",
    meaning:
      'Client import of a `server-only` module. A module whose source holds `import "server-only"` (upstream\'s marker; the only package side-effect import admitted) and the modules only it reaches are compiled into the server code and omitted from browser output. A client module links it (a value import read outside `"use server"` functions, a side-effect import, a client read through a re-export, or an `import()` anywhere, a `"use server"` body included), it is a file page or layout the route manifest loads, or it is the client entry. A static import only `"use server"` function bodies read is a server read: the browser calls those functions remotely and links nothing of the module. Params `{file,importers}`: `file` is the marked module, `importers` the client modules that link it (empty for a file page or the client entry). Read the module only through static imports inside `"use server"` functions, or move what the client uses into a module without the marker; a marked page, layout or entry moves its server-only code into a marked module its `"use server"` functions read. A `"use server"` module\'s non-server helpers are published to the browser, so a helper that reads the marked module belongs in the marked module. Nothing is admitted.',
    repairNotes: "`{file,importers}`",
  },

  // Gate: authority kernel
  KST_AMBIENT_AUTHORITY_FORBIDDEN: {
    fault: "user",
    fix: 'Remove the call to the global the message names or use a global this executor admits; server code outside a program can add `"use esm"` to its module instead.',
    repairId: "remove-ambient-authority",
    topic: "crud-patterns#executor authority",
    meaning:
      "Ambient authority used by a declaration whose derived executor policy forbids that authority (randomness, network, host escape; capabilities are injected rather than discovered on those executors). Mere presence in source text is not enough: an ordinary compiled `open` client declaration may use admitted browser authority",
    repairNotes: "`{name,topic}`",
  },
  KST_PROTOTYPE_MEMBER_IN_SOURCE: {
    fault: "user",
    fix: "Remove the `__proto__`, `constructor` or `prototype` member, index or computed key the message names, and keep such data under a different key.",
    repairId: "remove-prototype-escape",
    meaning:
      "Prototype escape (`__proto__` / `constructor` / `prototype` member, index, or computed key) — static complement of runtime KST_PROTOTYPE_MEMBER_AT_RUNTIME",
    repairNotes: "`{key}`",
  },
  KST_SOURCE_TEXT_EXECUTION: {
    fault: "user",
    fix: "Remove the `eval` or `Function` use or the dynamic `globalThis` access the message names; call the code directly and read `globalThis` members by literal name.",
    repairId: "remove-source-text-execution",
    meaning:
      "Publisher source-text execution fence — an unshadowed ambient `eval` or `Function` direct reference, immutable alias origin, or direct/computed `globalThis` member would execute authored source text. Dynamic or opaque ambient-realm access is also refused when the publisher cannot prove a safe key or value: `form` is one of `direct-reference`, `immutable-alias`, `globalThis-property`, `globalThis-computed`, `globalThis-dynamic`, `globalThis-rest`, or `ambient-realm-value`; `callee` is `eval`, `Function`, or `unknown` for the opaque forms. Refused across the complete authored TypeScript source before native server-module load analysis; an imported or lexical same-spelled binding remains ordinary code",
    repairNotes: "`{callee,form,path}`",
  },

  // Gate: guards & concurrency
  KST_ACCEPTED_STYLE_RECONSTRUCTION_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Accepted style reconstruction disagrees with a durable object (compile output, compile input, evidence, corpus, settlement material), or cold style recovery found the accepted style material invalid. The style state is held, not replaced from current source",
    repairNotes:
      "`{component}` naming the durable object that disagrees (`cold-style-recovery` for invalid recovery material)",
  },
  KST_MODULE_DERIVATION_INVARIANT_BROKEN: {
    fault: "system",
    repairId: null,
    meaning:
      "Module derivation invariant break — an already-admitted normalized module fails a retained exhaustive derivation or declaration-move self-check; a builder defect, never authored-source fault. Element-id mint, namespace and splice-identity meanings are retired",
    repairNotes: "(invariant break, escalate)",
  },
  KST_INLINE_HANDLER_INVALID: {
    fault: "user",
    fix: "Declare or import the free name in `name` (`unresolved-ref`), or give the `on*` handler arrow an expression or block body instead of JSX (`handler-shape`).",
    repairId: "fix-lifted-node",
    meaning:
      "Compiled-closure/lift derive admission — shared closure analysis or a derived-inline handler (`__h_`) / memo (`__m_`) fails closed for a user-repairable refusal: (1) a free reference has no declaration in the occurrence's authenticated lexical environment and the occurrence's executor table does not admit it, such as a global only another tier admits (reason `unresolved-ref`; a name nothing binds and no table holds refuses KST_UNRESOLVED_IDENTIFIER earlier, at normalization); an unshadowed pinned open-client ambient such as `JSON` is not in this class; (2) a bind-position Arrow violates the shared native handler structural/body contract (reason `handler-shape`). The historical repair id `fix-lifted-node` means fix the named lexical binding or handler shape; it does not instruct a retained compiled value to become a projection. Fault `user`; sits beside KST_INLINE_HANDLER_ID_MISMATCH",
    repairNotes: "`{reason, name?, identity?}`",
  },
  KST_INLINE_HANDLER_ID_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Lifted-node and canonical-closure correspondence refusal — a derived-inline handler (`__h_`) or memo (`__m_`) fails closed at project-service derive because recompute-and-compare of the content-hash identity refuses a forged or pre-canonicalization `__m_`/`__h_` id, or shared closure analysis receives an occurrence whose canonical declaration owner, structural path, syntax-derived role, or requested executor placement disagrees with the authenticated declaration index and authority-derived placement (reason `provenance-mismatch`). A required memo read occurrence with no entry in the supplied derived projection table uses reason `missing-memo-projection`; optional `kind` names the expression kind. Failure is a producer/identity invariant break — fault **system** (mirrors KST_INTERNAL_FAULT), not a user-authored free-ref error; repair is `report-system-fault` only",
    repairNotes: "`{reason, kind?}`",
  },
  KST_AUTHORED_SITE_MATCH_AMBIGUOUS: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Canonical authored-site correspondence ambiguity report. The successful complete V2 result contains remove/add for every unproved endpoint and this bounded, canonically ordered report names available predecessor/successor addresses, candidate edges, spans, total counts and whether detail was truncated. It is informational success metadata: never a refusal, hold, confirmation requirement, delayed activation, or required repair",
    repairNotes: "(informational; no repair)",
  },
  KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Accepted artifact or durable acknowledgement correspondence failed. Building an accepted artifact found its publication carrier path unreadable or ambiguous, or its activation build inputs without artifact pins (`component: "correspondence-certificate"`, optional `path`); nothing is published. Or a folder-sourced project\'s durable source acknowledgement names a later binding incarnation than the live workspace lease (`component: "durable-acknowledgement"`, `reason: "future-binding-incarnation"`): the lease metadata was rolled back beneath it, so the binding holds before reading any acknowledged content and nothing is reconciled or installed until the lease is repaired',
    repairNotes: "`CorrespondenceFaultParams`",
  },

  // Runtime: interpreter core
  KST_FUEL_EXHAUSTED: {
    fault: "user",
    fix: 'Do less work per call (fewer loop iterations, smaller inputs); for a server function, query or HTTP entry you may instead add `"use esm"` to its module.',
    repairId: "reduce-iteration-or-split-node",
    meaning:
      'Fuel exhausted — evaluation aborted, node quarantined. An interpreted application server function, query or HTTP entry has 1,000,000 fuel per call (a plain loop of about 100,000 iterations); its refusal names the module and export that ran out and says in its message to do less work per call or add `"use esm"` to that module, which runs it as compiled JavaScript with no step budget. Params `{reason: "fuel-exhausted", modulePath, exportName, budget, directive: "use esm"}` on that server answer only; elsewhere (client, programs, module initialization) the code carries no params',
    repairNotes:
      "`{reason,modulePath,exportName,budget,directive}` on the application server answer",
  },
  KST_FROZEN_VALUE_MUTATED: {
    fault: "user",
    fix: "Change a copy instead of the read-only value: `{ ...obj }` or `[...items]` for objects and arrays, `new Set(set)` or `new Map(map)` for a Set or Map.",
    repairId: "clone-before-mutate",
    meaning: "Mutation of a frozen value (frozen inputs)",
  },
  KST_UNBOUND_IDENTIFIER_AT_RUNTIME: {
    fault: "user",
    fix: "Declare or import the name the message names, or fix its spelling.",
    repairId: "declare-before-use",
    meaning: "Unbound identifier / use before declaration",
  },
  KST_INTERPRETED_FORM_UNSUPPORTED: {
    fault: "user",
    fix: "Rewrite the form or member the message names with a supported one, or guard the failing operation (destructuring `null`, calling a non-function) so it cannot throw uncaught.",
    repairId: null,
    meaning:
      "Interpreted runtime refusal that authored `try`/`catch` cannot catch: a form or member the interpreted tier does not implement or bind (a native member such as a string's `substr`, or in a strict-profile module `[].toSorted` or `({}).toString`, refuses when read, not when called; a `Date`, `Set` or `Map` member outside its table; a key the server's narrowed `process` or `globalThis` does not hold), a strict crossing refusal (a host value strict code cannot copy, a prototype member of a host object copied into strict code), or a host throw strict code cannot attribute (a capability's uncoded throw); an internal interpreter fault is KST_INTERPRETER_EVALUATION_INVALID. The detail names the form; rewrite it. KST_INTERPRETED_FORM_UNSUPPORTED is also the cause code of an uncaught native-equivalent error: where native JS throws a `TypeError` or `RangeError` (destructuring `null`, spreading a non-iterable, calling a non-function), or a built-in throws a `SyntaxError` or `URIError` (`JSON.parse`), interpreted code throws an error `catch` receives, and only an uncaught one reports KST_INTERPRETED_FORM_UNSUPPORTED at the failing node. A server function or HTTP entry that fails with this code answers with it, and the error's text is a `read_server_failures` row, as an uncoded failure's is",
  },
  KST_INTERPRETER_EVALUATION_INVALID: {
    fault: "system",
    repairId: null,
    meaning:
      "Malformed IR or misconfigured evaluation (no budget, redeclaration, or a clock-bearing run that was not given a finite recorded reading). Also: a call through a linked callable an in-place update superseded (its message names `superseded-run`: a replaced server entry, a re-evaluated or replaced module declaration, a superseded component run or async continuation), a call into a retired linked instance or ended invocation frame, and a malformed interpreter host abort (no host-owned code, no user/system fault, or a repair that is not JSON data). KST_INTERPRETER_EVALUATION_INVALID carries no typed reason; the detail is in the message only.",
  },
  KST_EVALUATION_DEPTH_EXCEEDED: {
    fault: "user",
    fix: "Reduce the depth the message names: replace deep recursion with a loop, or flatten the deeply nested value or expression.",
    repairId: "bound-recursion-depth",
    meaning: "Deterministic depth bound exceeded (host-stack independent)",
  },
  KST_PROTOTYPE_MEMBER_AT_RUNTIME: {
    fault: "user",
    fix: "Remove the `__proto__`, `constructor` or `prototype` access or object key the message names, and keep such data under a different key.",
    repairId: "avoid-prototype-access",
    meaning: "Forbidden property access (`__proto__` / `constructor` / `prototype`)",
  },
  KST_ALLOCATION_EXHAUSTED: {
    fault: "user",
    fix: "Allocate less per call: build fewer or smaller arrays, strings and objects, or split the work across several calls.",
    repairId: "reduce-iteration-or-split-node",
    meaning:
      "Allocation exhausted — evaluation aborted, node quarantined (the deterministic alloc-hook ceiling; the allocation-grade analogue of fuel-exhaustion KST_FUEL_EXHAUSTED, and a *semantics* guarantee — distinct from the ops-grade per-request residue ceiling KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED, A3 D4 metering honesty)",
  },
  KST_CLOCK_UNAVAILABLE: {
    fault: "user",
    fix: "Pass the current time in as an explicit parameter instead of calling `Date.now()` or `new Date()` in this code.",
    repairId: null,
    meaning:
      "This interpreted evaluation context has no clock — the interpreter budget kinds `memo` and `sharedPureServer`, plus unrecognized budget kinds, refuse `Date.now()` and argument-less `new Date()`; pass time as an explicit parameter. The `memo` token names an interpreter budget class, not an imported native Solid `createMemo`, which runs on the compiled client tier. A clock-bearing interpreted host that forgot the reading is KST_INTERPRETER_EVALUATION_INVALID, not this code",
  },
  KST_CALLABLE_HANDLE_INVALID: {
    fault: "user",
    fix: 'Do not keep an interpreted function where it outlives its instance, such as a `"use esm"` module variable; pass it again from the current code on each call.',
    repairId: "reacquire-callable",
    requires: null, // taught at every posture: Callable-handle ownership is runtime identity, not deployment capability; always teach reacquisition
    meaning:
      "NF callable handle does not belong to a live owning instance — a foreign instance presented the handle, the owning instance has retired, or the value is forged rather than runtime-minted. The call refuses without retargeting or discovering another instance. Closed `reason`: `foreign-instance` · `retired-instance` · `forged-handle`",
    repairNotes: "`{reason}`",
  },
  KST_RELAXED_VALUE_AT_STRICT_CROSSING: {
    fault: "system",
    repairId: null,
    meaning:
      "A relaxed execution value reached a strict crossing without its admitted callable ABI: a raw relaxed closure/handle, an authored error's live host projection, an unadmitted executable value, or a live accessor in strict grant data. The complete crossing graph, including symbol properties and authored collection contents, is checked before copying/freezing. Ordinary data copies; authentic strict callable handles keep their ABI. Both project and program source use this boundary",
  },
  KST_HOST_STACK_EXHAUSTED: {
    fault: "user",
    fix: "Reduce the recursion depth or the nesting of values passed to host calls, for example by replacing recursion with a loop.",
    repairId: "bound-recursion-depth",
    meaning:
      "Host stack exhausted during interpreted evaluation: the evaluator's own frames overflowed the host stack inside nested relaxed entries below `maxEntryDepth` (host frames per re-entry are unbounded), or a host call, host callback or conversion the evaluator made overflowed it, in strict or relaxed code. The evaluation aborts uncatchably; an authored `catch` never receives the host's overflow error. Unlike KST_EVALUATION_DEPTH_EXCEEDED the point where it fires depends on the host's stack size",
  },
  KST_VALUE_HAS_NO_TEXT: {
    fault: "user",
    fix: "Convert only primitives to text: put a string or number, not a function, object or imported binding, in templates, `+` or `String()`, and do not read a method reference's `name` or `length`.",
    repairId: "use-primitive-text",
    meaning:
      "A value with no exact interpreted-tier text reached an ordinary string conversion: any function (host, imported, interpreted closure or bound method) in a template part or `+` operand, directly or inside an array; an object or function passed to `String()`; a function the default sort order converts; the `name` or `length` of a method reference whose native member the interpreted tier does not know; or an import cell nested in a value with no invocation frame to resolve it. Native code would print the function source, read the member's own `name` or `length`, or call the value's own `toString`; the evaluation aborts uncatchably instead of producing a different string. Primitives convert natively, and `JSON.stringify` serializes functions and resolved imports as native JSON does. Relaxed evaluation converts natively and never raises it",
  },
  KST_CLASS_INSTANCE_AT_STRICT_CROSSING: {
    fault: "user",
    fix: "Pass a plain object holding the needed values as data properties instead of the class instance or accessor-bearing object.",
    repairId: "pass-plain-data-to-strict",
    meaning:
      "A class instance or an object with prototype accessors reached a strict crossing (a strict call grant's arguments or result, a host value entering strict interpreted code). Strict code receives a copy of own data properties only, so the prototype's getters and methods would be lost (`if (e.retryable)` would read `undefined`). Refused: an instance of an authored class (relaxed interpreter), including an `Error` subclass, and any object whose prototype chain below `Object.prototype` defines a getter or setter (a compiled or library class). The detail names the class and, for an accessor, its name. Pass a plain object holding the values strict code needs as data properties. A class constructor or method passed by itself is KST_RELAXED_VALUE_AT_STRICT_CROSSING",
  },

  // Runtime: narrowing denials
  KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS: {
    fault: "user",
    fix: "Make each capability in `add` a direct call in the server function's own code, not inside a callback passed to library code, and move `Storage` calls out of HTTP handlers into a server function.",
    repairId: "sync-declaration",
    meaning:
      "Capability access outside the declared envelope — an imported capability reach (an admitted database operation through `karst/db`, a `Storage` call from `karst/storage`, or `currentUser()` from `karst/auth`) is not covered by any `EffectEdge` in the handler's `Signature`, or its lane binds no such capability (`Storage` in an HTTP handler); the membrane throws a diagnostic-shaped error and the access is denied",
    repairNotes: "`{add, remove}`",
  },

  // Runtime: signal store / disposal / mid-state migration
  KST_SETTLING_ROUND_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Break the write cycle at the listed `sites`: stop a memo or effect from writing a signal it also reads, directly or through another computation.",
    repairId: "break-write-cycle",
    meaning:
      "Solid settling-round cap exceeded. The drain stops after `limit` rounds, scans the still-dirty heaps once, and captures a bounded sorted/deduplicated authored-site set. `sitesComplete` is true only when every still-dirty authored site fit the implementation-fixed terminal count/UTF-8 envelope; false reports honest truncation and is independent of detailed-journal overflow. With the reactive journal (`execution.reactiveJournal: true`) the transaction closes as breached; without it the journal-free settling cap counts the same limit per public drain instead of per transaction, and `transaction` is the breached drain's ordinal in the document. The document permanently halts. Already-committed DOM/state remains; Solid queues are neither drained nor rolled back. Params `{transaction, rounds, limit, sites, sitesComplete}` with shape `{transaction:string, rounds:number, limit:number, sites:readonly string[], sitesComplete:boolean}`",
    repairNotes: "`{transaction, rounds, limit, sites, sitesComplete}`",
  },
  KST_AUTHORED_CODE_FAILED: {
    fault: "user",
    fix: 'Fix the code that threw in the named component or submission branch, using `causeCode` and `causeMessage` when present. When the failure\'s text starts with query "name":, the server function that query calls failed: fix that server function, not the component.',
    repairId: "fix-node-body",
    meaning:
      "Authored node-body or user-scoped operation failure — an evaluator exception, non-boolean guard, or scoped-operation denial quarantines that node. This user code is retained only for failures repairable by changing the node/scoped operation. Automatic interpreted application component boundaries report `{slot, causeCode?, nfId?, causeMessage?}` and show a local fallback when no authored `Errored` encloses the component; an enclosing app `Errored` (authored, or a package's) takes the error and shows its own fallback, and the component's boundary still publishes this code with its `slot` (for state a module creates outside every component, the component that read it), and of a managed read's failure only a server code fault (below): an answer its author wrote (a deliberate throw, a typed refusal) is not published at all, and a deterministic host or transport fault is published by the read (below); KST_UNBOUND_IDENTIFIER_AT_RUNTIME and KST_INTERPRETED_FORM_UNSUPPORTED, including the KST_INTERPRETED_FORM_UNSUPPORTED origin of an uncaught native-equivalent error, retain their code and expression identity as cause metadata; `causeMessage` is the thrown value's own message, coded or not (a primitive's string form), cut at 240 characters. A component whose managed query read failed on a runtime fault (a server function's coded answer, such as an authored throw's KST_UNCAUGHT_THROW) reports that fault's code as `causeCode` and its message as `causeMessage` instead of the KST_QUERY_PRODUCER_INVARIANT_BROKEN failure's own; so does a component that contains such a coded user fault itself (a server function's user-fault answer, or a managed read's KST_SERVER_OPERATION_INPUT_REFUSED argument refusal). The cause message is the fault's message without its code, followed by its repair params as sorted `key=value` pairs (a list as JSON). A system fault the component throws itself is not contained, and any other coded user fault (KST_STALE_SLOT_READ naming its own slot) is published under its own code. A component whose managed read failed on a deterministic host fault (the failure's `causeCode` is KST_QUERY_HOST_AUTHORITY_FAILED: the host cannot serve the read, and every retry of the same revision fails the same way) is the exception: the system KST_QUERY_PRODUCER_INVARIANT_BROKEN is published with its `slot` in place of this code, whether the component shows its fallback or an enclosing authored `Errored` takes the error, since no change to the component repairs it. A component whose managed read failed on a transport cause (`causeCode` KST_SERVER_TRANSPORT_UNAVAILABLE or KST_SERVER_OPERATION_OUTCOME_UNKNOWN) publishes that system code with its `slot` in place of this code, the same way; when the read got no answer (KST_SERVER_OPERATION_OUTCOME_UNKNOWN: the server could not be reached), its fallback is \"Could not load.\" with a Retry button instead of the code-fault one. Any other system cause of a failed read (such as KST_IMAGE_TRANSITION_PENDING, which a retry can clear) keeps this code, with that cause as `causeCode`. A server code fault is a managed read whose server function's own code failed: `causeCode` KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN (an uncoded throw), or KST_INTERPRETED_FORM_UNSUPPORTED (an interpreted server function's runtime error or an unsupported form). The reading component reports it under this code with that `causeCode` and the `causeMessage` `query \"<name>\": the server function this query calls failed, not this component`, where `<name>` is the query's Router name (the second argument of `query`), whether the component shows its fallback or an app `Errored` takes the error. Reported once per query and component: a retry that fails the same way adds no entry, so no new entry does not mean the query recovered; observe the page. `read_server_failures` has the error's text",
  },
  KST_SIGNAL_STATE_REINITIALIZED: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Runtime signal continuity: state initialized instead of transferred. Non-blocking success metadata on an installation result; never a refusal, hold, confirmation, delay or required repair. Bounded canonical report: per affected origin `{declaration, authoredPath, reason}`, total counts and `truncated`. Closed `reason`: `explicit-policy-reset` (authored identity break) · `unmatched-source` · `unmatched-target` · `untagged-creation` (a changed module's `createSignal` or `createStore` the compiler could not tag, listed from the key plan) · `ambiguous-origin` (uniqueness unprovable before first read) · `non-bijective-origin` (count already wrong before execution) · `kind-incompatible` · `state-incompatible` (unequal fingerprint, or a store whose new initial value does not fit the captured shape) · `capture-budget-exceeded` (store snapshot exceeds the bounded capture work or cannot be copied faithfully: not plain or structured-clone data) · `function-value` (the signal's value is a function; a closure over the predecessor instance never transfers) · `dynamic-key-changed` · `retained-chain-reset` (a composed link broke or reset)",
    repairNotes: "(informational; no repair)",
  },
  KST_SIGNAL_INSTALLATION_INCONSISTENT: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Runtime signal installation contradiction in Karst's own authority or proof. Closed `kind`: `context` (request, installed source, activation, image, manifest or transition do not match) · `projection-revision` · `key-plan` · `origin-inventory` (duplicate runtime IDs or private bindings, wrong owner or fingerprint) · `preparation` · `endpoint-binding` · `managed-installation` (managed apply or cleanup failed during reveal) · `single-shot-contradicted`. Found in preparation: refuse before mutation, predecessor untouched. Found during reveal: halt or restore/halt with the recovery report. `single-shot-contradicted` alone is error-severity and non-blocking: activation proceeds. An authored successor that throws keeps its originating `KST_CLIENT_REVISION_DELIVERY_REFUSED` `evaluate` diagnostic and is not this code",
    repairNotes: "`{kind}`",
  },
  KST_SERVER_OPERATION_RUNTIME_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Owner-bound invocation runtime invariant — an admitted invocation has inconsistent owner/ref/occurrence attachment, client/host identity correlation, terminal settlement, decoder pin, or disposal bookkeeping. The runtime quarantines the exact occurrence; it never blames authored domain code or substitutes a replacement identity",
    repairNotes: "`{owner?, occurrence?, invocationId?, phase?}`",
  },
  KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Live-query occurrence runtime invariant — an admitted binding violates exact owner/key switching, producer sharing, generation fencing, refetch coalescing, current-key value isolation, final-subscriber teardown, or disposal bookkeeping. The exact binding/entry is quarantined without a fallback cache or producer",
    repairNotes: "`{owner?, occurrence?, queryVersion?, phase?}`",
  },
  KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Disable the control that submits this action while a submission is pending, or wait for pending submissions to settle before submitting again.",
    repairId: "reduce-concurrent-submissions",
    meaning:
      "Router action settlement per-owner pending ceiling exceeded — one attempt would raise the exact owner/action lane above 16 nonterminal records. The client mints a correlation id, retains exactly one failed settlement record with no host `InvocationId`, and performs no transport; overlapping attempts remain legal below the ceiling",
    repairNotes: "`{owner, occurrence, pending, limit}`",
  },
  KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Stop submitting actions in a loop or burst; wait for pending submissions to settle, and disable submitting controls while their submission is pending.",
    repairId: "reduce-concurrent-submissions",
    meaning:
      "Router action settlement per-session pending ceiling exceeded — one attempt would raise the session above 256 nonterminal records. The client mints a correlation id, retains exactly one failed settlement record with no host `InvocationId`, and performs no transport",
    repairNotes: "`{owner, occurrence, pending, limit}`",
  },
  KST_ACTION_ARGUMENTS_TOO_LARGE: {
    fault: "user",
    fix: "Pass the action smaller arguments, such as an id instead of a whole record, so their encoded size stays under `limit` bytes.",
    repairId: "reduce-operation-arguments",
    meaning:
      "Router action argument-retention ceiling exceeded — the canonical encoded argument tuple exceeds the query-wire-aligned byte bound. The client mints a correlation id, retains exactly one failed settlement record with no host `InvocationId`, and performs no transport",
    repairNotes: "`{owner, occurrence, bytes, limit}`",
  },
  KST_ACTION_RESULT_TOO_LARGE: {
    fault: "user",
    fix: "Return less from the action, such as ids or one page of rows, so its encoded result stays under `limit` bytes.",
    repairId: "reduce-operation-result",
    meaning:
      "Router action result-retention ceiling exceeded — a successfully returned canonical result exceeds the client settlement ledger's 262144-byte retention bound. The record settles failed under its existing client and host identities rather than silently dropping or truncating the result",
    repairNotes: "`{owner, occurrence, bytes, limit}`",
  },
  KST_ACTION_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "restart-client-session",
    meaning:
      "Router action outcome is unknown and unrecoverable in this session — a prior nonterminal record for the exact owner/action occurrence has lost the response path and can never settle locally. A later attempt mints one failed client record and performs no transport; it never instructs the author to wait or claims reconciliation exists. Restart restores a fresh client observation only: it does not prove rollback, adopt the lost invocation or authorize automatic resubmission. Plan C's future same-token resolution replaces this path only when implemented",
    repairNotes: "`{owner, occurrence, submissionId}`",
  },
  KST_ACTION_OBSERVATION_ABORTED: {
    fault: "system",
    repairId: "retry-submission-after-remount",
    meaning:
      "Router action settlement observation aborted by declaration disposal — each still-pending record in the disposed action subtree settles failed before that action's pending and terminal records become invisible. Server work already accepted may continue independently; the diagnostic claims only that this client observation ended. Other declarations sharing the instance key are untouched. The historical repair id permits no automatic retry: remount observes current committed data without adopting the old invocation; an explicit later user command is a new request and may duplicate an unresolved write",
    repairNotes: "`{owner, occurrence, submissionId}`",
  },
  KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE: {
    fault: "user",
    fix: "Pass the action argument at `argumentIndex` as plain data from `transportSubset` (strings, numbers, arrays, plain objects, Dates, FormData), not a class instance or function.",
    repairId: "use-canonical-transport-arguments",
    meaning:
      "Router action argument is outside the canonical transport subset — structural copy or canonical encoding refused an authored argument. The same sequence allocation mints exactly one failed settlement record, no transport begins, and repair metadata identifies the argument index, safe shape, refusal reason, and admitted transport subset",
    repairNotes: "`{owner, occurrence, argumentIndex, argumentShape, reason, transportSubset}`",
  },
  KST_ACTION_RESULT_NOT_TRANSPORTABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Router action result is outside the canonical transport subset — structural copy or canonical encoding refused a successful host result. The existing pending record settles failed under its client and host identities instead of throwing or remaining pending",
    repairNotes: "`{owner, occurrence, invocationId, resultShape, reason, transportSubset}`",
  },
  KST_CLIENT_REVISION_DELIVERY_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Client revision boot or patch delivery refused — closed `kind`: `reload-required` (the successor's base library, library partition or library extension differs from the one the document evaluated (another link of the same partition installs in place), or the patch manifest names a `projectNamespaces` row the document did not install: a dynamically imported file's export list changed, or a file is imported for the first time) · `shape` (manifest, authenticated import table, or module shape is invalid) · `fetch` (a broker-owned native import rejected) · `evaluate` (loaded authored initialization or first render threw) · `dead-url` (the broker already rejected this URL in this tab) · `inapplicable` (the predecessor is not the installed image or an admitted retry/fix sibling, or the interpreted successor names an NF record other than the manifest's `interpreted.record`; the client then requests the successor again). Every arm uses `report-system-fault`. Base params are `{kind, imageId, fault}` with `fault: \"user\"` for `evaluate` and `fault: \"client\"` otherwise. Live optional context is `slot`; `fetch` adds `cause`, the browser's import error message cut at 300 characters (a link error names the export the module lacks), when it has one; patch deltas add `url`, `hash`, and optional `retryOf`; predecessor and interpreted-record mismatch add `expected` and `found`; invalid entry adds `entry`; a retired manifest field adds `executor`. `reload-required` and applicable recovery paths use exact document replacement; preparation, storage, or intent mismatch leaves last-good live and does not replace the document. An exact replacement requested for a successor whose manifest predecessor is not the document's lineage predecessor (the document missed an intermediate release) raises `inapplicable` and replaces the document without a record; the gateway serves the active release. Native Solid pairs are not carried",
    repairNotes: "with the emitted params",
  },
  KST_FAULT_SITE_UNJOINABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Unjoinable fault frame — `resolveSite(url, line, column)` found no registered site table containing that point and returns `undefined` rather than guessing a nearby site; recorded on the lane fault channel (`laneFaults()`) as well as `lastUnjoinable`. It is a fault-channel record, never the published report of a fault with a known owner: that report is KST_UNCAUGHT_REACTIVE_ERROR or the recognized runtime-coded fault's own diagnostic (`ClientExecutionError`, interpreter host abort, `InterpError`, callable-handle refusal; see KST_UNCAUGHT_REACTIVE_ERROR)",
    repairNotes:
      "`{url, line, column, slot?, causeCode?, causeMessage?}` (`slot` the fault's owner when the reporter knows one; `causeCode` the fault's code when it is coded, cut at 64 characters, `causeMessage` its message cut at 240)",
  },
  KST_DUPLICATE_REACTIVE_LIBRARY: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Two reactive library instances in one document — `globalThis[Symbol.for("karst.solid")]` already names a different library instance; the later evaluation is refused permanently',
  },
  KST_DUPLICATE_SLOT_DEFINITION: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Duplicate slot definition — `_$define` of an already-defined `SlotId` on the same `ClientExecutionContext`",
    repairNotes: "`{slot}`",
  },
  KST_STALE_SLOT_READ: {
    fault: "user",
    fix: "Remove or update the reference to the declaration `slot` names, or restore that declaration, and do not read it after its owning component is disposed.",
    repairId: "rebind-node",
    meaning:
      "Stale `_$ref` slot read: the accessor names a declaration that no longer exists. Reason `owner-disposed`: the owner that created this instance was disposed; it throws, because there is no value to produce. Reason `removed`: a **tombstone read**, a stale reference to a declaration a patch removed; it **records the fault, publishes it on the lane diagnostic channel, and renders empty**. Two scope limits: throwing on a tombstone read **halts the document** (`[REACTIVITY_HALTED]`, measured), which is why it does not throw; and it only reaches that path through a slot's own error boundary, whose loader-failure arm runs only for a non-nested `_$ref` — a nested one propagates its `LoaderFailure` to the containing slot by design, and from there an unclaimed throw is the lane unhandled-error handler's business (KST_UNCAUGHT_REACTIVE_ERROR), or a halt if no handler is installed. Neither reason resurrects the old body. A slot that was never defined is KST_SLOT_NOT_DEFINED",
    repairNotes: "`{slot, reason}`",
  },
  KST_SLOT_NOT_DEFINED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Missing `_$ref` slot: a component obtained through `_$ref(id)` with **no defined body**, a patch naming a missing slot, a registry entry that is not a slot node, or a nested streaming slot read with no reveal queue (`reason: "prime-queue-missing"`). It throws. A stale read of a declaration that existed is KST_STALE_SLOT_READ',
    repairNotes: "`{slot, reason?}`",
  },
  KST_SITE_TABLE_MODULE_URL_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Site table register without a module URL — `_$sites` / `SiteBook.register` throws `ClientExecutionError` (`KST_SITE_TABLE_MODULE_URL_MISSING`, `fault: "system"`, params `{slot}`) when `moduleUrl` is unset, so a post-boot register cannot replace a URL-tagged row with `{ url: undefined }` and reopen a URL-blind join',
    repairNotes: "`{slot}`",
  },
  KST_UNCAUGHT_REACTIVE_ERROR: {
    fault: "user",
    fix: 'Fix the code that threw at the named slot or source location. When the failure\'s text starts with query "name":, the server function that query calls failed: fix that server function, not the component.',
    repairId: "fix-node-body",
    meaning:
      "Authored reactive error — reactive code an authored slot owns threw, whether its component's boundary, an app `Errored` or no boundary caught it. When no boundary did, the lane's unhandled-error hook names the nearest authored slot/node and keeps last-good state when recovery is scoped to that slot; an error with no slot owner is KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER. Automatic ESM component boundaries also report this code and show a local fallback while healthy siblings continue, when no authored `Errored` encloses the component; at a cold first mount the page installs with that fallback, while the hook's own report fails the boot. An enclosing app `Errored` (authored, or a package's) takes the error and shows its own fallback, and the component's boundary still publishes this code with its `slot`; an app `Errored` around code no component boundary lies under (a package's, around a callback the component passed it) reports for the component that rendered it; state a module creates outside every component is reported by the component that read it. Of a managed read's failure it takes, only a server code fault is published as this code (the query's server function's own code failed; KST_AUTHORED_CODE_FAILED states the causes, the `causeMessage` that names the query and the once-per-query rule, which hold here too): an answer its author wrote (a deliberate throw, a typed refusal) is not published at all, and a deterministic host or transport fault is published by the read (below). When a component's managed read fails on a deterministic host fault (`causeCode` KST_QUERY_HOST_AUTHORITY_FAILED, which every retry of the same revision repeats), KST_QUERY_PRODUCER_INVARIANT_BROKEN is published with the component's `slot` in place of this code, whether the boundary shows its fallback or an enclosing authored `Errored` takes the error; no change to the component repairs it. A managed read that failed on a transport cause (`causeCode` KST_SERVER_TRANSPORT_UNAVAILABLE or KST_SERVER_OPERATION_OUTCOME_UNKNOWN) publishes that system code with the component's `slot` in place of this code, the same way; when the read got no answer (KST_SERVER_OPERATION_OUTCOME_UNKNOWN), the boundary's fallback is \"Could not load.\" with a Retry button. Any other system cause of a failed read (such as KST_IMAGE_TRANSITION_PENDING, which a retry can clear) keeps this code, with that cause as `causeCode`. The boundary proves the owning slot even when no source frame joins; optional source-map absence does not change this into KST_FAULT_SITE_UNJOINABLE. The same holds for the unhandled-error hook: when it names an owner and the frame joins no site, it publishes KST_UNCAUGHT_REACTIVE_ERROR `{slot, url, line, column, causeCode?, causeMessage?}`, unless the error is a recognized runtime-coded fault: a `ClientExecutionError` (other than a server function's user-fault answer or a managed read's KST_SERVER_OPERATION_INPUT_REFUSED, which the hook and the ESM boundary report as KST_UNCAUGHT_REACTIVE_ERROR at the owner with it as the cause), a minted interpreter host abort, an interpreter `InterpError` (KST_FUEL_EXHAUSTED-KST_CLASS_INSTANCE_AT_STRICT_CROSSING), an error the interpreter raised where native JS throws one (published as its KST_INTERPRETED_FORM_UNSUPPORTED origin) or a callable-handle refusal (KST_CALLABLE_HANDLE_INVALID), each recognized by its identity brand, never by a `code` property or prototype. That fault is published under its own code, fault and repair: an interpreter code's fault and repair are its row's, and a row whose repair is `—` (KST_INTERPRETER_EVALUATION_INVALID) publishes the empty repair id `\"\"`. Its params are its own row's that fit the client diagnostic subset; a `null` param is absent and is omitted (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `causeCode` for an uncoded cause). The owner slot stays only on the KST_FAULT_SITE_UNJOINABLE fault-channel record. Revision transactions still own their reveal and rollback failures. The same code reports a project render error that escapes component containment and the Karst-generated Helm root's boundary contains after the revision root's mount settled: the owner is the slot whose body threw it, else the slot its frame joins (with neither, KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER), and the application shows the root's fallback while the panel keeps running. While the mount runs, that boundary rethrows, so failures escaping component containment retain the boot mount-failure path (KST_CLIENT_REVISION_DELIVERY_REFUSED `evaluate`) and last-good rollback. This is distinct from KST_AUTHORED_CODE_FAILED, whose interpreted evaluator emitter is owned by `@karst/client-runtime`",
    repairNotes:
      "**two param shapes**, each naming where the frame landed: `{slot, nfId, span}` when the frame joined a site record, and `{slot, url, line, column, causeCode?, causeMessage?}` when it did not (at a raw location the cause is the fault's code when coded, cut at 64 characters, and its message, cut at 240; for a failed managed query read, the runtime fault its adapter refused on, such as a server function's KST_UNCAUGHT_THROW answer, instead of the KST_QUERY_PRODUCER_INVARIANT_BROKEN failure's own; for a contained server function's user-fault answer or KST_SERVER_OPERATION_INPUT_REFUSED, its code, and its message without the code followed by its repair params as sorted `key=value` pairs)",
  },
  KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Unclaimed reactive error with no slot owner — a Solid reactive error escaped every authored boundary and no authored slot owns it. From the lane's unhandled-error hook the document halts; from the Karst-generated Helm root's boundary after the revision root's mount settled, the application shows the root's fallback while the panel keeps running. An error with an authored owner is KST_UNCAUGHT_REACTIVE_ERROR",
    repairNotes:
      "`{url, line, column, causeCode?, causeMessage?}`: the raw frame location; the cause is the fault's code when coded, cut at 64 characters, and its message, cut at 240",
  },
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Site/owner identity correspondence invalid. Live closed `reason` members: `site-rename-collision` with `count` (two live instance chains rewritten onto one identity, or a rename onto a chain that is live and is not itself renamed away or disposed; colliding paths stay out of params) and `migration-plan-unstable` with `owner` (`host` or `child`: an apply that refuses a plan that already passed the pre-flush check) are emitted by the client **before flush** · `host-slot-collision` with `count` is emitted during a live render claim when two distinct live registry `SlotNode`s claim one stable host chain/ordinal without predecessor disposal or this patch's exact-successor/site-migration entitlement. Former cell/carry/reset members (`live-cell-missing`, `rename-decision-missing`, `rename-source-duplicate`, `rename-target-duplicate`, `carry-ownership-missing`, `unclaimed-carry`, `unclaimed-renamed-carry`, `reset-without-successor`) are not live. The axis is site/owner occupancy identity, not a Karst `CellKey`, carry payload, primitive-cell reset, or source ambiguity. Source ambiguity is successful remove/add with KST_AUTHORED_SITE_MATCH_AMBIGUOUS metadata",
    repairNotes: '`{reason: "site-rename-collision"',
  },
  KST_DUPLICATE_ERROR_HANDLER_INSTALL: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Duplicate lane error-handler installation — `installClientExecutionErrorHandler` was called while a live handler is installed on the fork's `setUnhandledErrorHandler`. The second installation is refused rather than replacing the first, so a second lane cannot silently take ownership of the document's unhandled-error decisions. Distinct from KST_DUPLICATE_REACTIVE_LIBRARY, which is two reactive **library** instances",
    repairNotes: "`{reason}`",
  },
  KST_DYNAMIC_IMPORT_NOT_ADMITTED: {
    fault: "user",
    fix: "Write the `import()` target as a string constant, or import that module statically in the same file. For a package or a known npm CDN URL, add the package with `dependency_add` and import its name; import any other URL statically, which vendors it.",
    repairId: "choose-admitted-import-target",
    meaning:
      "Authored dynamic import target was not admitted — an authenticated import table exists for the importing declaration, but the exact runtime specifier has no own entry. No native import or project-namespace thunk runs. Params `{importer, authoredSpecifier, tableId}`",
    repairNotes: "`{importer, authoredSpecifier, tableId}`",
  },
  KST_CLIENT_MODULE_BUDGET_EXCEEDED: {
    fault: "system",
    repairId: "reload-or-raise-client-module-budget",
    meaning:
      "Client native-module history budget exceeded — the broker synchronously refuses before native import when the complete boot image, exact successor, or admitted authored dynamic module would exceed the externally configured budget. Count-only policy enforces module records; size-sensitive policy enforces the paired module-record and emitted-UTF-8-byte ceilings, with neither dimension defaulted. Failed native imports retain their reservation because the browser may retain the failed module record. Params `{context, limitingDimension, retained, requested, budget, reloadCanFit}` name the dimension that actually refused; `reloadCanFit` is true only for an authored dynamic target when a fresh boot of the currently installed exact image plus that target fits",
    repairNotes: "with the corresponding params",
  },
  KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Split the update into smaller transactions and keep large values out of signals and stores, so each reactive transaction records less evidence.",
    repairId: "reduce-reactive-transaction",
    meaning:
      'Reactive graph evidence could not record the next operation within the host-configured active limit. Detailed recording stops, the transaction is explicitly incomplete, Solid execution continues, and later proof cannot cross it. `recordedBytes` is the amount before the rejected operation, not its size. Params `{transaction, recordedBytes, limit, operation, reason, cause, availableBytes, site?, siteTruncated?, identity?, identityTruncated?, valueKind?, attemptedBytes?, scratchBytesUsed?, hashBudgetBytes?}`; `operation` is `stimulus`, `dispose`, `recompute`, `read`, `commit`, `transition`, or `async-trim`; `reason` is `active-byte-limit`, `scratch-byte-limit`, `operation-too-large`, `unrepresentable-size`, or `value-hash-budget`; `cause` is `explicit`, `unattributed`, `async-resume`, or `async-resume-unavailable`. Site and identity are capped at 512 code units with explicit truncation flags. `attemptedBytes` appears only when known; for a value hash it is one rejected scratch charge, not an estimated whole value size. `scratchBytesUsed` counts coded hash scratch charged before refusal, and `hashBudgetBytes` is the hash\'s available budget. The browser publishes the first occurrence for each operation/reason immediately, then one summary per one-second window with `{report:"summary", occurrences, firstTransaction, lastTransaction, sitesVaried, identitiesVaried}`; the journal still marks every overflowing transaction incomplete. The rejected reactive value is not serialized.',
    repairNotes: "with the corresponding params",
  },
  KST_OPTIMISTIC_PREDICTION_INVALID: {
    fault: "user",
    fix: "Fix operation `operation` of the `predict` arrow in the `withOptimism` update for `view` so its key, fields and `by` fit the view's rows, as `reason` and `field` name.",
    repairId: "fix-optimistic-prediction",
    meaning:
      "Native optimistic prediction invalid — a portable prediction record or view operation cannot be applied without inventing data or publishing a partial result; the Router action continues. Params `{view, mapping, operation, reason, field?}` use `OptimisticPredictionRepairParams` below",
    repairNotes: "with the corresponding params",
  },
  KST_OPTIMISTIC_PREDICTION_TOO_LARGE: {
    fault: "user",
    fix: "Return fewer or smaller operations from the `predict` arrow for `view`, keep fewer submissions pending on it at once, or remove that `withOptimism` update.",
    repairId: "reduce-optimistic-projection",
    meaning:
      "Native optimistic prediction capacity exceeded — the portable adapter suppresses this view's prediction instead of truncating a batch or claiming success. Params `{view, axis, actual, limit}` use `OptimisticCapacityRepairParams` below",
    repairNotes: "with the corresponding params",
  },
  KST_HYDRATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Native hydration of the first cold root failed — the browser did not adopt the server-rendered document, so the root is not reported hydrated. `no-hydration-document`: the document carries no live Solid hydration records (`_$HY` absent or already done), refused before authored code runs. `hydration-already-started`: this document's server nodes were already hydrated once (one hydration per document), refused before authored code runs. `unclaimed-server-nodes`: when native hydration ended, server-rendered nodes remained unclaimed in Solid's claim registry. `missed-server-nodes`: every server node was claimed, but the browser cloned template nodes that found no server node while hydration was claiming. Solid's own miss path clones a detached node silently, so the page would look intact while dead; the hydrated boot rolls back instead of finalizing. `hydration-cancelled`: the installation was disposed before its deferred lazy-module claim; no late render may mutate the document. `lazy-module-preload-or-claim-failed`: a rendered lazy module failed to load or the deferred claim threw; no silent CSR fallback is reported as hydration. Closed `reason`: `no-hydration-document` · `hydration-already-started` · `unclaimed-server-nodes` · `missed-server-nodes` · `hydration-cancelled` · `lazy-module-preload-or-claim-failed`; params `{reason, renderId, unclaimed?, missed?, firstKey?}`",
    repairNotes: "`{reason, renderId, unclaimed?, missed?, firstKey?}`",
  },
  KST_EMBEDDED_HELM_MOUNT_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Embedded Helm did not mount — an island document never boots the generated Helm root, so its island runtime mounts the application's Helm (`karst/helm` `mountEmbeddedHelmPanel`, re-exported by the projected module) as its own Solid root once the document's hydration ended, and that mount threw. The application keeps running; no embedded panel appears, so the project shell's standalone panel stays. Closed `reason`: `mount-failed`; params `{reason}`",
    repairNotes: "`{reason}`",
  },

  // Runtime: machinery / ABI / renderer
  KST_ACTIVATION_TRANSACTION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Solid activation-transaction failure — a generic exception at structural patch, cold-activation, or project-browser settlement. Patch `apply` and `rollback` restore last-good before reporting; patch `cleanup` runs after commit, keeps the successor installed, exhausts callbacks, and emits one coalesced diagnostic. Cold activation uses `rollback` `{phase,imageId}` when candidate owners cannot all be restored and may emit one `cleanup` `{phase,owner,imageId}` per predecessor owner that fails after commit. The project-browser adapter additionally reports exact preparation/abort, document-host rollback, candidate disposal, and commit uncertainty with phases `prepare`, `prepare-dispose`, `abort`, `abort-dispose`, `document-host-refusal`, `document-host-rollback`, `commit`, `commit-dispose`, or `client-rollback`, plus `imageId` and the applicable `detail`, `outcome`, or inherited params. Patch params are `{component,phase,projectId?,slot?,detail?}`; `detail` (at most 240 characters) names an uncoded exception thrown during the reveal, and `slot` the slot whose successor body threw it. Coded preflight refusals remain their own diagnostics",
    repairNotes: "with the emitted boundary params",
  },

  // Runtime: browser boot and delivery
  KST_PREVIEW_ASSET_NOT_FOUND: {
    fault: "system",
    repairId: "fix-asset-path",
    meaning:
      "Preview asset miss — a GET/HEAD for `/` or `/assets/<path>` has no matching artifact asset (no active version, unknown exact-match path, or method not admitted on the asset lane); answers 404 with typed repair. The asset lane serves only Karst-built keys, which project source cannot add",
    repairNotes: "`{path}`",
  },
  KST_PREVIEW_ARTIFACT_INVALID: {
    fault: "system",
    repairId: "fix-preview-asset",
    meaning:
      "Preview artifact admission refused — fail-closed checks before activation: an `AssetEntry` that fails path-grammar / duplicate / content-id-mismatch (decoded bytes differ from its `contentId`, canonical BLAKE3) / content-type / size-budget (`admitPreviewArtifact`). The entries are Karst-built, so a refusal is a Karst build or serving fault. The route `exposure` check and its `gate-exposed-route` repair are removed with route `exposure`",
    repairNotes: "`{path, reason}`",
  },
  KST_HTTP_METHOD_NOT_ALLOWED: {
    fault: "user",
    fix: "Export a handler for `method` from the route file serving this path, or send the request with a method that path already serves, such as POST to a server function.",
    repairId: "use-admitted-method",
    meaning:
      "Method not admitted on the served surface — the request reached the host's method gate with a method no lane admits (the asset and route lanes are `GET`; the operation lane is `POST`). Answers **405**, replacing the uncoded `METHOD_NOT_ALLOWED` body that predated the anonymous perimeter (HRD-172). Distinct from KST_PREVIEW_ASSET_NOT_FOUND, which is an asset *miss* whose `fix-asset-path` repair steers at a path that is here irrelevant and unexamined; and from KST_ANONYMOUS_REQUEST_REFUSED, the anonymous perimeter's uniform refusal — a method mismatch is not a perimeter refusal. The repair params carry only the caller's own method and a fixed admitted set, identical for every path, so the envelope stays uniform across the route-existence set and is not an oracle",
    repairNotes: "`{method, admitted}`",
  },
  KST_CLIENT_REVISION_ADMISSION_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Client revision refused at its browser admission boundary or the client-executor glue — the served library cannot boot this revision. Closed `reason`: `missing-export` (the imported library module did not export a function `bootClientRevision`); `retired-executor-field` (the manifest still carries an `executor` field — a residue of the retired executor switch — which the glue refuses rather than reading); `invalid-patch-manifest` (`admitPatchManifest` refused the manifest at its one admission — the authoring wire decoder or a cold preparation, `prepareClientRevision`, including an empty library or missing plans — before the client executor runtime could see them; a project revision decode and the patch loader admit nothing again); `import-failed` (importing the base-runtime slot, `library[0].url`, rejected; this ordered slot is retained while installed specifiers resolve through separate partition roots). One code, not two, because these are the same glue refusal class with the same fault axis and repair; the reason param is the discriminator. The producer or host is at fault; the authoring model cannot repair this by editing source",
    repairNotes: "`{reason}`",
  },
  KST_RELOAD_STATE_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Reload-state capsule refused — **boot stops**. The reloaded document's boot moves the record to the displaced slot before it applies or refuses it, and a committed boot drops it, so neither a record whose scope, predecessor or successor does not match nor a capsule the client lane refuses blocks later exact reloads in the tab. Closed `reason`: `malformed` (lineage is inconsistent — `failedSuccessorId` xor nonempty `failedSlots`, or `predecessorImageId` disagreeing with the lineage base) · `cross-project` (the capsule belongs to another reload scope) · `non-crossable` (the capsule's continuity-policy id is not the one this client speaks) · `predecessor-mismatch` (the activated successor does not follow the capsule's predecessor, including a cold activation) · `failed-installation` (the capsule validated but did not install) · `stale-clear` (a `clear()` whose held capsule is not the one the caller imported) · `slot-occupied` · `storage-refused` (the browser storage medium refused to hold the record) · `preparation-mismatch` (the exact-reload preparation, record digest, scope, predecessor/successor identity or requested manifest differs from the reserved target). Every reason stops boot. `@karst/atlas` `reloadStateIntegrityNote` is the one note factory",
    repairNotes: "`{reason}`",
  },
  KST_PRODUCT_PAGE_UNPUBLISHED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Published product page has no certified Solid image — Karst\'s own host wiring, not authored code. The browser entry paints a coded stopped state instead of booting a product host; the diagnostic carries `{phase: "compose", reason: "unpublished-product"}`.',
    repairNotes: "`{phase, reason}`",
  },
  KST_LOCAL_PREVIEW_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Local preview mismatch — the editing page previewed a committed literal edit locally, and the saved release of that write runs a unit at `modulePath` whose module id (`savedModuleId`, `absent` when it runs none there) is not the candidate's (`candidateModuleId`). Karst's own builder and the host disagree, not authored code. The page shows the saved release, which is the host's result, and local previews stay off until the page reloads; edits save through the host as before. Params `{modulePath,candidateModuleId,savedModuleId}`.",
    repairNotes: "`{modulePath,candidateModuleId,savedModuleId}`",
  },

  // Styling / theming lane
  KST_OFF_TOKEN_COLOR: {
    fault: "user",
    notice: true,
    repairId: "map-to-token",
    meaning:
      "Off-token color — a project source file uses raw Tailwind palette color classes or arbitrary color literals while the selected theme defines semantic color tokens. Raw: a color utility (`bg`, `text`, `border` and its sides, `outline`, `ring`, `ring-offset`, `inset-ring`, `shadow`, `inset-shadow`, `drop-shadow`, `text-shadow`, `from`, `via`, `to`, `fill`, `stroke`, `decoration`, `caret`, `accent`, `divide`, `placeholder`) with a default-palette step (`bg-emerald-600`) or an arbitrary color literal (`bg-[#123456]`), under any variant, important flag or opacity modifier; black, white, transparent, current, inherit and `var()` values are exempt. Semantic tokens: `@theme` `--color-<name>` entries other than palette steps and those neutrals (the catalog theme's `--color-primary` …, or a project color such as `--color-brand`). An informational note, **never a rejection**: it never changes acceptance, style identity or the compiled CSS. `@karst/style-engine` derives it from the candidate occurrences that candidate discovery already recorded (no source rescan) and reports it as a style warning in the gate assessment's diagnostics while the condition holds: one row per file, for the first 8 files by path; the assessment keeps its diagnostics in their canonical encoded order, not by path. Params `{path,count,classes,classCount,fileCount}` on every assessment row: the file; its off-token occurrence count (scanner or NF sites, by the selected discovery mode); a sorted bounded sample of its off-token classes and their exact distinct count; the number of files with notes. The row of the first file by path alone adds the shared theme facts `{tokens,variables,stylesheet?}`: bounded samples of the theme's semantic token names, the page tokens first (background, foreground, card, primary, secondary, muted, accent, destructive with their `-foreground` partners, then border) and the rest by length, and of the variables they read in the same order (`--primary` for `--color-primary: var(--primary)`), and the project stylesheet the CSS entry imports first. A saved project write's result (`source_edit`, `apply_patch`, `application_write`) notes what the save added, one note per file in path order: a file whose text the save left unchanged gets none; for the others, the raw color classes among the whitespace- or quote-delimited words of the saved text's changed span that are no word of that file's text in the basis the call read; a file with none adds no note, and without that basis there is none. A note lists at most 8 of them in text order, one color utility at a time, each `bg-`, `text-` or `border-` class with an opaque literal or palette color followed by `(close to <class>)` when a catalog theme color of its role (status and tag colors included), in the saved app stylesheet's theme and mode and not set by hand outside app.update's rules, lies within OKLab distance 0.08: a tinted color only a tinted one within 30° of its hue, a near-neutral one only a near-neutral surface or text color (never destructive, status or tag), the page color `background`, `foreground` or `border` first when it is that close, else the nearest; the message states the file's distinct count when it exceeds the classes listed. Its params are `{path,classes}`, the first note adding the theme facts.",
    repairNotes:
      "`{path,classes}` on a saved result (informational: color the app's scheme with theme classes such as `bg-primary` and `text-muted-foreground`, or a `@theme` token for a color the app reuses that the theme lacks; a one-off color can stay)",
  },
  KST_CLASS_STRING_NOT_STATIC: {
    fault: "user",
    fix: 'Replace the template-built class with complete literal class strings chosen by explicit conditions, such as `cond ? "bg-primary" : "bg-muted"`.',
    repairId: "lift-dynamic-class",
    meaning:
      "Runtime-unknown class degradation — a template-built class string is not statically knowable to the v4 compiler; envelope-degraded with a repair tag (the styling analog of computed member access). Every complete literal arm in the same expression still receives a terminal result — an emitted rule, a structural-marker/catalog-owned classification, or a coded refusal — only the runtime-unknown tail is priced here.",
    repairNotes: "hoist the variants to explicit conditions",
  },
  KST_STYLE_ACTIVATION_FAILED: {
    fault: "system",
    repairId: null,
    meaning:
      "Style-activation coherence failure — a current-project style delivery failed structural validation or CSSOM application, was missing its activation port, or carried a class token the `class` attribute cannot round-trip. Reason params: `malformed-bundle` · `cssom-apply-failure` · `missing-activation-port` · `unwritable-class-token`. Explicitly excludes stale project delivery (silent preserve, no diagnostic). No user repair. `unwritable-class-token` is the activation-scoped reason for the owned-class sink: a token that is empty, whitespace-bearing, or not a string cannot be written to a `class` attribute without changing the token count, so the sink refuses the whole list and mutates nothing. **Current owners:** `@karst/client-runtime` supplies style revision, activation and owned-class refusals; `@karst/browser-shell` supplies `cssom-apply-failure` refusals from the document stylesheet adoption and the program style registry",
    repairNotes: "(invariant break, escalate)",
  },
  KST_STYLESHEET_SYNTAX_INVALID: {
    fault: "user",
    fix: "Fix or remove what `reason` names in the stylesheet at `path` (a parse error or non-admitted construct), or add a declaration to a `@utility` that holds only `@property` or `@keyframes`.",
    repairId: "fix-stylesheet-syntax",
    meaning:
      'Restricted selected-project-CSS syntax or Tailwind `@theme` semantic refusal. Reachable at `@karst/style-engine` `stylesheetSyntaxDiagnostic`. No stylesheet filename is distinguished. The program style compiler (`program-style-compiler.ts`) also refuses a requested class whose authored `@utility` declares nothing outside `@property`/`@keyframes` (`reason: "utility-without-rule"`): it has no element rule to deliver. A second optimizer pass refusing the first pass output is KST_STYLE_TRANSFER_INVARIANT_BROKEN',
    repairNotes:
      "`{reason, path, span?}` (live emitter metadata); `utility-without-rule` carries `{reason, utility, path?}`, `path` being the stylesheet defining the utility",
  },
  KST_STYLE_IMPORT_INVALID: {
    fault: "system",
    repairId: "use-required-style-import",
    meaning:
      "Pinned Tailwind stylesheet lookup refused: Karst asked the pinned virtual authority for a path it does not hold, a Karst fault. An authored import that resolves nowhere is KST_STYLE_DEPENDENCY_MISSING",
    repairNotes: "`{specifier, expectedOrder}`",
  },
  KST_STYLE_COMPILER_PIN_MISMATCH: {
    fault: "system",
    repairId: null,
    meaning:
      "Pinned compiler/authority invariant or unexpected Tailwind failure. Reachable: `assertPinnedTailwindMetadata` (`@karst/style-engine`) refuses a `StyleEngineAuthority` naming a Tailwind version or package integrity that is not the generated pin, at the PRODUCER boundary — before the authority can be projected into a format-5 checkpoint's `styleAuthority` and recorded as what that checkpoint was compiled under",
    repairNotes:
      "no authored repair — an engine/authority pin disagreement is not repairable by editing a project; the project service or the pin is wrong",
  },
  KST_STYLE_TRANSFER_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Style-transfer digest, framing, cache, preparation, project/style coherence, or style style-identity invariant.",
    repairNotes:
      "`{component, phase}` — infrastructure coherence faults are not repairable by editing authored source",
  },
  KST_STYLE_DEPENDENCY_MISSING: {
    fault: "user",
    fix: "Create the CSS file at `logicalPath`, or change the `@import` in `importer` to name an existing CSS file.",
    repairId: "create-style-dependency",
    meaning:
      "Style dependency edge is missing from the admitted frozen graph. Reachable at selected `@karst/style-engine` `resolveCssGraph`. Missing relative, package, or catalog CSS, or a non-CSS admitted source used as an import. Host files are not consulted",
    repairNotes: "`{logicalPath, importer}`",
  },
  KST_STYLE_IMPORT_CYCLE: {
    fault: "user",
    fix: "Remove one `@import` in `cycle` so no stylesheet imports itself through other stylesheets.",
    repairId: "break-style-import-cycle",
    meaning:
      "CSS import graph contains a cycle. Reachable at selected `@karst/style-engine` `resolveCssGraph`. Recursion-stack cycles refuse; diamonds reuse an already-loaded file. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{cycle}`",
  },
  KST_STYLE_PATH_ESCAPE: {
    fault: "user",
    fix: "Use a stylesheet path relative to the importing file that stays inside the project, without `../` above the root or backslashes.",
    repairId: "use-relative-style-path",
    meaning:
      "Style path traversal or authoring-root escape. Reachable at selected `@karst/style-engine` `resolveCssGraph`. `../` escapes, nested `..` walk-offs, NUL, and backslash specifiers. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{path}`",
  },
  KST_STYLE_GRAPH_TOO_LARGE: {
    fault: "user",
    fix: "Shrink the style input the refusal names: fewer or smaller stylesheets and `url()` assets, shallower `@import` nesting, narrower `@source` globs, or fewer and shorter class names.",
    repairId: "reduce-style-graph",
    meaning:
      "Style graph depth, file count, or byte envelope exceeded. Reachable at `@karst/style-engine` `inspectStyleGraphEnvelope`. The frozen-graph resolver and candidate discovery enforce this envelope. Nonfinite `actual` and `limit` values are canonicalized to closed JSON-safe tokens `NaN` · `Infinity` · `-Infinity` before the diagnostic is constructed or returned; absent own-properties, explicit `undefined`, and other non-numbers use `missing` · `undefined` · `non-number`. Negative, fractional, and ordinary over-limit values remain exact numbers and are never coerced, nulled, clamped, omitted, or lied as `-Infinity`. Integers outside `Number.isSafeInteger` use the closed token `unsafe-integer` and are never claimed exact.",
    repairNotes: "`{axis,limit,actual}`",
  },
  KST_STYLE_ROOT_ABSOLUTE_URL: {
    fault: "user",
    fix: "Replace the `/`-rooted stylesheet import or `url()` with a path relative to the stylesheet file.",
    repairId: "use-relative-asset-url",
    meaning:
      "Root-absolute project URL refused; no public-root contract. Reachable at selected `@karst/style-engine` `resolveCssGraph`. `/…` stylesheet imports, including `url(/…)`. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{url}`",
  },
  KST_STYLE_REMOTE_IMPORT: {
    fault: "user",
    fix: "Remove the remote `@import`, or copy that CSS into a project file and import it by relative path.",
    repairId: "remove-remote-style-import",
    meaning:
      "Remote or protocol-relative CSS import refused. Reachable at selected `@karst/style-engine` `resolveCssGraph`. Scheme, protocol-relative, `url(https://…)`, `data:`, `file:`, and `blob:` import specifiers. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{specifier}`",
  },
  KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED: {
    fault: "user",
    fix: "Remove `@config` and move its settings into the stylesheet as native CSS, such as `@theme` variables and `@utility` rules.",
    repairId: "replace-config-with-native-css",
    meaning:
      "`@config` refused before any module resolution. Reachable at selected `@karst/style-engine` `resolveCssGraph`, after each frozen or virtual CSS parse and before import collection. Root, nested, imported, `@reference`, package, catalog, and virtual CSS; case and CSS-ident-escaped names; quoted, unquoted, and `url()` params. Params are never module specifiers, and later sibling imports do not run. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{path,span}`",
  },
  KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED: {
    fault: "user",
    fix: "Remove `@plugin` and write what the plugin added as native CSS in the stylesheet, such as `@utility` rules.",
    repairId: "replace-plugin-with-native-css",
    meaning:
      "`@plugin` refused before any module resolution. Reachable at selected `@karst/style-engine` `resolveCssGraph`, after each frozen or virtual CSS parse and before import collection. Same surfaces as KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{path,span}`",
  },
  KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the `@source` path or `source(path)` modifier (`source(none)` and `@source inline(...)` stay allowed), or ask the user to set `style.nfCandidateDiscovery: false` in `karst.config.json`.",
    repairId: "select-tailwind-scanner",
    meaning:
      "NF mode refuses scanner-dependent `@source` paths and import `source(path)`. Reachable at selected `@karst/style-engine` `resolveCssGraph`. `source(none)` and `@source inline(...)` admit. Scanner mode records the forms without Oxide work. The selected frozen-graph resolver owns this refusal",
    repairNotes: "`{form}`",
  },
  KST_STYLE_SOURCE_OUTSIDE_GRAPH: {
    fault: "user",
    fix: "Change the `@source` or `source(...)` glob, which resolves relative to its stylesheet, so it matches at least one existing project file, or remove it.",
    repairId: "author-style-dependency",
    meaning:
      "Glob or workspace observation named a path outside the frozen logical graph. Compile expander reachable at selected `@karst/style-engine` `expandSourceSet`. Globs enumerate only frozen logical paths; workspace observation is never compile authority",
    repairNotes: "`{logicalPath}`",
  },
  KST_STYLE_TRUST_CLASS_MISSING: {
    fault: "system",
    repairId: "classify-style-trust",
    meaning:
      "Admitted style input is missing `StyleInputTrustClass`. Karst's style graph builders set the class, so a refusal is a Karst fault. Class is never inferred from spans or candidates",
    repairNotes: "`{logicalPath}`",
  },
  KST_STYLE_TRUST_CLASS_CONFLICT: {
    fault: "system",
    repairId: "reconcile-style-trust",
    meaning:
      "Admitted style input has contradictory `StyleInputTrustClass`. Karst's style graph builders set the class, so a refusal is a Karst fault. Claimed class must match the admitting resolution kind",
    repairNotes: "`{logicalPath,claimed,recorded}`",
  },
  KST_STYLE_SCANNER_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Pinned scanner failed; NF fallback is forbidden. Reachable at selected `@karst/style-engine` `discoverProjectCandidates` / `OxideScannerError`. Closed `reason` tokens: `oxide-throw` · `native-binding`. Malformed scanner wrappers, nonempty inline-token lists, and Oxide candidate/position rows use `oxide-throw`. Empty `source(none)` is success, not this code. The selected scanner mode never invokes NF. The NF candidate arm (`discoverNfProjectCandidates`) reports its refused input or a throwing harvest with `component` `nf-candidates`. The scanner's input is Karst's own source set, so no project edit repairs it; report it",
    repairNotes: '`{component: "oxide-scanner" | "nf-candidates", reason}`',
  },
  KST_CANDIDATE_DISCOVERY_MODE_INVALID: {
    fault: "system",
    repairId: "refresh-candidate-discovery",
    meaning:
      "`candidateDiscovery` names an invalid mode. Karst derives the mode from the boolean `style.nfCandidateDiscovery`, so no project setting produces this; it is a Karst fault. The invalid-mode arm uses a fixed message and a JSON-safe snapshot: valid-looking invalid strings may be exact; `null` is `<null>`; other non-strings are `<bigint>`, `<number>`, `<object>`, and so on from `typeof`, without coercing objects.",
    repairNotes: "`{tool,snapshot}`",
  },
  KST_STYLE_FILESYSTEM_SCAN_REACHED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Oxide filesystem `scan()` or live glob enumeration became reachable. Reachable at selected `@karst/style-engine` `discoverProjectCandidates` / `OxideScannerError`. Fired when a `file` key (own, inherited, or accessor), nonempty glob `sources`, or nonempty `scanner.files` / `scanner.globs` is reachable before Oxide is invoked. Repair `component` is `oxide-scanner`. Logical glob expansion outside the frozen snapshot remains KST_STYLE_SOURCE_OUTSIDE_GRAPH",
    repairNotes: "`{component}`",
  },
  KST_FINAL_CSS_UNRESOLVED_IMPORT: {
    fault: "user",
    fix: "Remove the `@import` of `specifier`, or point it at a CSS file that exists in the project.",
    repairId: "remove-unresolved-import",
    meaning:
      "Final CSS retained an unresolved `@import`. Reachable at selected `@karst/style-engine` `inspectFinalCss`. The selected worker runs this inspection after optimization",
    repairNotes: "`{specifier}`",
  },
  KST_FINAL_CSS_EXTERNAL_URL: {
    fault: "user",
    fix: "Remove the external `url()` from the stylesheet or arbitrary-value class, or add the asset to the project and reference it with a relative `url()` in a stylesheet.",
    repairId: "remove-external-ref",
    meaning:
      "Final CSS contains a live external URL. Reachable at selected `@karst/style-engine` `inspectFinalCss`. Walks declarations, custom properties, image-set, and at-rule params; HTTP(S), protocol-relative, `file:`, `blob:`, and leftover relative URLs",
    repairNotes: "`{url}`",
  },
  KST_STYLE_DATA_URL: {
    fault: "user",
    fix: "Replace the `data:` URL with a relative `url()` in a stylesheet that names an asset file added to the project.",
    repairId: "replace-data-url-with-dependency",
    meaning:
      "V1 refuses every data URL. Reachable at selected `@karst/style-engine` `inspectFinalCss`, including custom properties",
    repairNotes: "`{span}`",
  },
  KST_STYLE_LOCAL_FONT: {
    fault: "user",
    fix: "Replace the `local(...)` font source with a relative `url()` to a `.woff` or `.woff2` file added to the project.",
    repairId: "replace-local-font-with-dependency",
    meaning:
      "V1 refuses `local(...)` font sources. Reachable at selected `@karst/style-engine` `inspectFinalCss`",
    repairNotes: "`{span}`",
  },
  KST_STYLE_EXECUTABLE_CSS: {
    fault: "user",
    fix: "Remove the `expression()`, `behavior` or `-moz-binding` declaration from the stylesheet.",
    repairId: "remove-unsafe-style",
    meaning:
      "Legacy executable CSS (`expression`, `behavior`, `-moz-binding`). Reachable at selected `@karst/style-engine` `inspectFinalCss`. Completed CSS that does not parse is Karst's output and reports KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    repairNotes: "`{reason}`",
  },
  KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID: {
    fault: "system",
    repairId: "classify-style-trust",
    meaning:
      "Missing or inconsistent `StyleInputTrustClass` on a safety certificate. Karst builds the certificate input for `@karst/style-engine` `inspectFinalCss`, so a refusal is a Karst fault. Same final content policy for every closed class; no catalog bypass",
    repairNotes: "`{logicalPath}`",
  },
  KST_STYLE_ASSET_MISSING: {
    fault: "user",
    fix: "Add the asset file at `logicalPath` to the project, or fix the stylesheet `url()` that names it.",
    repairId: "add-style-asset",
    meaning:
      "Local style asset is missing from the frozen graph. Reachable at selected `@karst/style-engine` `rewriteFrozenAssets`",
    repairNotes: "`{logicalPath}`",
  },
  KST_STYLE_ASSET_URL_ESCAPE: {
    fault: "user",
    fix: "Reference the asset with a relative `url()` in a stylesheet that stays inside the project, not a `/`-rooted or `../`-escaping path and not a `url()` inside a class name.",
    repairId: "use-relative-asset-url",
    meaning:
      "Asset URL escapes the admitted graph. Reachable at selected `@karst/style-engine` `rewriteFrozenAssets` and `inspectFinalCss`. Traversal, public-root, and non-canonical origin-relative URLs; no `public/` contract",
    repairNotes: "`{url}`",
  },
  KST_STYLE_ASSET_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Use only PNG, JPEG, WOFF or WOFF2 files as stylesheet `url()` assets, and reduce their count or total size below `limit`.",
    repairId: "reduce-style-input",
    meaning:
      "Style asset MIME or byte envelope exceeded. Reachable at `@karst/style-engine` `buildColdStyleCorpus`, by the admitted project asset type of a stylesheet `url()` target (a `public/` `.ogg`, `.json` or `.svg` refuses before its bytes are read), and at `rewriteFrozenAssets`. The style roster is exact `image/png`, `image/jpeg`, `font/woff`, `font/woff2` from detached signatures/container headers; every other type (SVG/GIF/WebP/AVIF/audio/model/HTML/XML/text/script/octet-stream/unknown) and a mismatch refuse. Extensions are not authority",
    repairNotes: "`{resource,limit,actual}`",
  },
  KST_STYLE_ASSET_DUPLICATE_BYTES: {
    fault: "user",
    fix: "Keep one copy of the duplicated asset in `paths` and point every stylesheet reference at that one path.",
    repairId: "disambiguate-style-asset",
    meaning:
      "Same asset bytes at distinct paths or MIME types. Reachable at selected `@karst/style-engine` `rewriteFrozenAssets`",
    repairNotes: "`{paths}`",
  },
  KST_CSS_OPTIMIZER_WARNING: {
    fault: "user",
    fix: "Fix or remove the CSS at `span` that the warning `message` names; the warning does not block acceptance.",
    repairId: "review-optimizer-warning",
    meaning:
      "Pinned Lightning CSS warning mapped to a stable Karst diagnostic. Reachable at selected `@karst/style-engine` `optimizeCss`. Dropped `:deep`/`:slotted`/`:global` and `@position-try` warnings stay silent; remaining Lightning warnings are accepted evidence and do not refuse. Unrecovered invalid CSS is KST_STYLESHEET_SYNTAX_INVALID. The selected worker invokes the pinned two-pass Lightning preset",
    repairNotes: "`{message,span}`",
  },
  KST_CSS_OPTIMIZER_PIN_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Optimizer pin or preset disagrees with the compile-input authority. Reachable at selected `@karst/style-engine` `optimizeCss`. Lightning version, two-pass preset id, selected native binding, or installed pin mismatch. The selected worker enforces these pins",
    repairNotes: "`{component}`",
  },
  KST_EJECT_PATH_UNSAFE: {
    fault: "user",
    fix: "Rename the project file at `path` to a portable relative path with no `..`, absolute prefix, nonportable characters or (for a native export) top-level `.pi/` folder, then export again.",
    repairId: "fix-eject-path",
    meaning:
      "Eject path traversal — unsafe, nonportable, or escaping emit paths at the final portable CLI boundary (`writeEjectV5` / `ejectAcceptedProjectV1`). Graph-layer KST_MALFORMED_WIRE_INPUT is not leaked to operators",
    repairNotes: "`{path}`",
  },
  KST_EJECT_PATH_COLLISION: {
    fault: "user",
    fix: "Rename one of the colliding `paths` so no two project files share a path or differ only by letter case, then eject again.",
    repairId: "disambiguate-eject-collision",
    meaning:
      "Eject path collision — duplicate or case-colliding authored, public-asset, manifest or derived stylesheet paths at `ejectAcceptedProjectV1` / `writeEjectV5`. Distinct portable paths with identical bytes are preserved",
    repairNotes: "`{paths}`",
  },
  KST_EJECT_INTEGRITY_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Portable eject integrity fault — Karst's own export output or stored material disagrees with itself, so no project edit repairs it; nothing is written. Closed `identity`: `manifest-or-bytes` (the exported tree's `eject.json` is malformed, or a listed file is missing or drifts from its digest or length) · `output-roster` (the output files differ from the roster its manifest lists) · `export-result` (the service's export names another accepted head than its manifest) · `stylesheet` (the accepted stylesheet's bytes differ from its content id) · `accepted-material` (the accepted revision's records or material cannot be read back) · `dependency-manager` (the package manager could not record a native export's server packages, wrote no lockfile, or left the staged tree different from `eject.json`). Report it",
    repairNotes: "`{identity}`",
  },
  KST_EJECT_PROJECT_NOT_EXPORTABLE: {
    fault: "user",
    fix: "Fix what `identity` names (keep one lockfile, make `package.json` a JSON object, run karst upgrade, select an accepted revision) or export portably without `--native`, then retry.",
    repairId: "restore-eject-identity",
    meaning:
      "Eject refused — the selected accepted revision, or the export request, cannot be exported as asked; nothing is written. Closed `identity`: `current-accepted-project` (the project has no accepted revision) · `accepted-selector` (the `--revision`/`--record` pair is not an accepted revision of this project) · `name` (an empty export name) · `native-export-cannot-preserve-record-routes` (a native export, `--native`, of a revision with record routes but no plugin-default `src/App.*` root, or with an authored `src/entry-server.*`/`src/entry-client.*` the generated record-route root cannot precede) · `native-export-cannot-preserve-url-imports` (a native export of a revision with vendored URL imports: the Vite scaffold has no map from a URL to its vendored file; the portable tree keeps them) · `native-export-raw-sql-on-sqlite` (a native export with a SQLite database of a Postgres project whose module imports `drizzle-orm`, `karst/db/schema`, or `drizzle` from `karst/db`: that SQL is written against the Postgres schema; export it with a Postgres database) · `dependency-files` (a native export without an accepted `package.json`, one that is not a JSON object, or a kept `karst` dependency that is not the release archive or an exact version) · `dependency-lockfiles` (both lockfiles) · `release-policy` (npm overrides that do not begin with the running release's closure pins, a portable tree's accepted lockfile that fails the running release's package check, or a lockfile a `--karst-compatible` export's manager recorded that fails it: run karst upgrade, then eject the upgraded revision) · `release-archive` (a `file:.karst-release/karst.tgz` dependency the project has no archive for, or whose archive digest differs from the lockfile's integrity for it: run karst upgrade) · `browser-runtime-export` (the browser runtime exports npm projects only, and no `--karst-compatible` tree). `admitEjectV5` returns canonical authored source and assets, with a portable tree's accepted dependency files, for fresh preparation; retained history, normalized identities and derived CSS confer no admission authority",
    repairNotes: "`{identity}`",
  },
  KST_PREBUILT_CATALOG_CSS_STALE: {
    fault: "user",
    fix: 'Ask the user to set Catalog CSS to Compiled (`style.catalogCss: "compiled"` in `karst.config.json`) and restart; you have no tool for that setting.',
    repairId: "set-catalog-css-compiled",
    meaning:
      "Prebuilt catalog CSS cannot follow the project's breakpoint/container theme keys, custom variants or catalog utility redefinitions, or its catalog keys no longer follow project Tailwind order. Warning only; set `style.catalogCss` to `\"compiled\"` in `karst.config.json` and restart to build the catalog with the project's design system",
  },
  KST_STYLE_EPOCH_MISMATCH: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Program style request names a style epoch other than that of the release it names; nothing is compiled. Retry with the epoch of the page's current release",
  },
  KST_CATALOG_THEME_MISSING: {
    fault: "user",
    fix: 'Add `@import "karst/catalog/theme.css";` after `@import "tailwindcss";` in the repair\'s `stylesheet`, creating that file when `create` is true.',
    repairId: "import-catalog-theme",
    meaning:
      'Catalog classes need the catalog theme (`karst/catalog/theme.css`) and the project CSS does not define its semantic variables. A catalog-importing project gets a warning: prebuilt mode keeps the catalog rules (their variables then resolve to nothing the project defines), compiled mode emits no semantic rule. A project with catalog classes but no catalog import gets a warning naming those classes. Program style delivery refuses the batch for catalog classes the epoch cannot style. Repair inserts the theme import after `@import "tailwindcss"` in the project\'s main stylesheet, or creates that stylesheet',
  },

  // Native rollback capture
  KST_ROLLBACK_STATE_REINITIALIZED: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Native rollback capture: after a failed reveal, a re-created predecessor cell initialized from its authored initializer instead of its pre-attempt value. Informational; published beside the reveal failure and never a refusal, hold or required repair. Bounded canonical report: `restored` count, `totalResets`, `listed`, `truncated` and up to 64 `resets` rows, each an authored address and a reason. `reason` uses the closed KST_SIGNAL_STATE_REINITIALIZED list; the reachable values are `capture-budget-exceeded` (store snapshot exceeds the bounded capture work or cannot be copied faithfully: not plain or structured-clone data, such as a class instance or a function) · `function-value` · `untagged-creation` (the installed plan does not list the origin) · `kind-incompatible` (not transferable) · `ambiguous-origin` (a placement is not single-shot, or the cell was re-created before last-good was restored) · `unmatched-source` (nothing was captured under that identity) · `non-bijective-origin` · `state-incompatible` (the seed was refused)",
    repairNotes: "(informational; no repair)",
  },

  // Blob storage
  // Teaching: every blob storage code requires `storageEnabled`. Each is raised by `karst/storage`
  // (an exported constant and an entry in `STORAGE_DIAGNOSTIC_CODES`) except
  // KST_BLOB_COLUMN_WRITE_REFUSED, which `@karst/shape` raises from `blob-policy.ts` (also the server-host write stage).
  KST_STORAGE_QUOTA_EXCEEDED: {
    fault: "user",
    fix: "Have the user pick a smaller file, raise `maxBytes` in `Storage.grantUpload` up to the host file cap, or delete rows whose files are no longer needed.",
    repairId: "reduce-storage-usage",
    requires: "storageEnabled",
    meaning:
      "Storage over-quota — the upload would exceed tenant `totalBytes` and/or `objectCount` caps, or the grant/stream size exceeds the grant `maxBytes` / operator file-size ceiling",
    repairNotes: "`{used?,limit?,axis?}`",
  },
  KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED: {
    fault: "user",
    fix: "Add the file's MIME type to `accept` in `Storage.grantUpload` and the picker, or have the user choose a non-empty file of an accepted type.",
    repairId: "use-allowed-content-type",
    requires: "storageEnabled",
    meaning:
      "Grant-type mismatch — declared or sniffed content type is outside the grant's allowed types, or the type is unrecognized for upload admission",
    repairNotes: "`{declared?,sniffed?,allowed?}`",
  },
  KST_UPLOAD_DANGEROUS_CONTENT: {
    fault: "user",
    fix: "Ask the user for a different file, since uploads of executable, script or HTML content are refused.",
    repairId: "remove-dangerous-upload",
    requires: "storageEnabled",
    meaning:
      "Magic-byte refusal — upload bytes carry a dangerous executable/scriptable magic (or HTML-prefix polyglot) and are refused at the safety sniffer («A3»/«n»)",
    repairNotes: "`{kind?}`",
  },
  KST_UPLOAD_GRANT_INVALID: {
    fault: "user",
    fix: "Call `Storage.grantUpload` again for a fresh grant and use it for exactly one upload before it expires.",
    repairId: "request-new-upload-grant",
    requires: "storageEnabled",
    meaning:
      "Grant invalid, expired, or replayed — signature/claims/jti/tenant/principal verification failed for a user-presentable grant problem (not host-clock/JWKS infra)",
    repairNotes: "`{reason?}`",
  },
  KST_UPLOAD_HASH_MISMATCH: {
    fault: "user",
    fix: "Upload through `ConfirmedUpload`, which hashes the bytes it sends, or set `x-karst-content-sha256` to the SHA-256 of the exact request body or omit it.",
    repairId: "recompute-content-hash",
    requires: "storageEnabled",
    meaning:
      "SHA-256 mismatch — client-supplied content hash does not equal the digest of the streamed bytes («A1»)",
  },
  KST_UPLOAD_PENDING_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Attach each finished upload to its row before starting more, or wait for unattached uploads to expire, then retry the upload.",
    repairId: "await-pending-release",
    requires: "storageEnabled",
    meaning:
      "Pending-cap exceeded («A7») — the principal's in-flight pending bytes would exceed the configured fraction of tenant quota",
    repairNotes: "`{pending?,cap?}`",
  },
  KST_STORAGE_ACCESS_DENIED: {
    fault: "user",
    fix: "Pass a stored blob value from a row the caller can read, never a constructed ref, and send each `POST /storage` upload with its grant.",
    repairId: "check-storage-authorization",
    requires: "storageEnabled",
    meaning:
      "Storage authorization refusal — GET or HEAD `/storage/<hash>` denied (unknown object, pending uploader-only, private membrane refuse, or other authz miss), `POST /storage` with no grant (`missing-grant`), or `Storage.metadata` of an unknown object or one whose every reference is hidden from the caller (`not-found`)",
    repairNotes: "`{reason?}`",
  },
  KST_STORAGE_PROVIDER_INCONSISTENT: {
    fault: "system",
    repairId: "report-system-fault",
    requires: "storageEnabled",
    meaning:
      "Provider-consistency fault — ledger and byte plane disagree (object without bytes, or host grant/JWKS clock/lookup infrastructure failed: `bad-clock` / `lookup-failed`); never delete the ledger row while bytes may still exist",
    repairNotes: "`{hash?,reason?}`",
  },
  KST_STORAGE_SWEEPER_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    requires: "storageEnabled",
    meaning:
      "Sweeper fault — lifecycle sweeper hit a transaction-FATAL condition (guarded quota/pending decrement empty RETURNING, unexpected txn error) and aborted that object's txn without a partial leak",
    repairNotes: "`{hash?,reason?}`",
  },
  KST_STORAGE_REQUEST_INVALID: {
    fault: "user",
    fix: "Per `reason`, call `Storage.grantUpload({ accept, maxBytes? })` from a server function, not a Router query, with non-empty accept and maxBytes within the file cap, or declare a collection.",
    repairId: "correct-storage-request",
    requires: "storageEnabled",
    meaning:
      "Invalid storage request — client sent a malformed/invalid request or wrong method (bad body, method not allowed on the serve path, malformed storage path/JSON, an unknown `/storage/*` POST), a Storage metadata lookup of a value that is neither a content hash nor `{ref, name?}` (`bad-request`), or a refused `Storage.grantUpload` (`reason`: `bad-policy`, `accept`, `max-bytes`, or `query` in a Router query), or a grant or upload on a local project host without a project database (`no-project-database`)",
    repairNotes: "`{reason?}`",
  },
  KST_BLOB_COLUMN_WRITE_REFUSED: {
    fault: "user",
    fix: "Write and delete rows with blob fields through `create`, `update` and `remove` from `karst/db`, not `drizzle` or SQL, and never TRUNCATE a table that has a blob field.",
    repairId: null,
    requires: "storageEnabled",
    meaning:
      "Blob column write refused — DML on a blob-typed app column without operation-scoped storage-refcount authority, or a TRUNCATE of a blob-bearing table, is refused by the blob guard so storage reference counts stay exact",
  },
  KST_STORAGE_OBJECT_MISSING: {
    fault: "user",
    fix: "Upload the file again and write the `{ ref, name? }` value that upload returns into the row in the same request flow, never a held or constructed ref.",
    repairId: "reupload-or-correct-blob-ref",
    requires: "storageEnabled",
    meaning:
      "Missing storage object at attach — a well-formed content hash was never uploaded or has been reclaimed (pending TTL / orphan grace); the write cannot insert a ref because no ledger object exists. User-correctable (re-upload or correct the blob ref), never a provider/ledger consistency fault",
    repairNotes: "`{hash?,reason?}`",
  },
  KST_STORAGE_METADATA_PROTOCOL_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    requires: "storageEnabled",
    meaning:
      "Client storage metadata protocol/transport failure — HEAD metadata recovery could not obtain a valid refusal envelope or bounded metadata (malformed recovery body, unexpected full-representation GET, missing headers, or other client-side protocol fault). System fault — not a user serve refusal",
    repairNotes: "`{reason?}`",
  },
  KST_STORAGE_UPLOAD_PROTOCOL_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    requires: "storageEnabled",
    meaning:
      "Client storage upload protocol/transport failure — grant or upload fetch/network rejection, invalid/non-JSON success envelope, missing/invalid grant, invalid hash-factory digest, or invalid returned blob ref. System fault — not a user serve refusal; distinct from KST_STORAGE_METADATA_PROTOCOL_FAILED metadata-protocol failures",
    repairNotes: "`{reason?}`",
  },
  KST_STORAGE_REQUEST_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    requires: "storageEnabled",
    meaning:
      "Unexpected storage request failure — a storage route (grant, upload, serve or metadata) threw outside its typed refusals and answered the generic HTTP 500 `storage request failed`. The underlying error is not exposed",
    repairNotes: "`{reason?}`",
  },

  // Agent surface / statement wire
  KST_GUIDANCE_TOPIC_NOT_FOUND: {
    fault: "user",
    fix: "Call `get_guidance` with a topic or section from `available` (the one in `taughtBy` when present), or pass `explain_diagnostic` an exact diagnostic code.",
    repairId: "choose-available-topic",
    meaning:
      "A `get_guidance` topic or section is unknown, or `explain_diagnostic` names a code that is unknown or not served at this posture (`available` is then empty). Params `{topic, available, taughtBy?, hidden?}`: `taughtBy` is the one topic whose text names the asked word, when there is one; `hidden` is a topic this posture withholds whose subject the request names (`auth` while accounts are off, for a request naming sign-in, login or authentication), and the message then says what turns it on.",
    repairNotes: "`{topic, available, taughtBy?, hidden?}`",
  },
  KST_PROJECT_CHANGE_INVALID: {
    fault: "user",
    fix: "Correct the argument or file that `path` (or `reason`) names, re-reading source first when the basis is stale, then send the call again.",
    repairId: "fix-project-change",
    meaning:
      "A Project Change or authoring request cannot be prepared: malformed Source Change input, a malformed impact request, a missing or wrong basis or `expectedContentHash`, an edit the bound snapshot cannot take, an overlapping native reconciliation (held, with `resolve-native-overlap` choices `keep-workspace` · `accept-session` · `manual-combination`), a retained authoring attempt that is unavailable, conflicting or expired, a reprint call that would change more than 64 files or whose accepted project moved, a core tool call whose arguments fail the tool schema (including `read_page_context`), or a data tool request past its limits (a missing or over-max `limit`, too many relation hops, too large a row product, `labels` or `counts`, whole cells, or `$inc`). `reason` names the failure and `path` the offending field, file or tool. Nothing is prepared; correct the request and submit it again",
    repairNotes: "`{reason, path, editIndex?, observed?}`",
  },
  KST_ACCEPTED_HEAD_CHANGED: {
    fault: "user",
    fix: "Re-read the affected source at the new accepted head and make the edit again against it.",
    repairId: "reprepare-revision",
    meaning: "accepted head or authoring authority changed",
    repairNotes: "`{expected, actual}`",
  },
  KST_PATCH_REQUEST_INVALID: {
    fault: "user",
    fix: "Rewrite the argument of the `component` call that `field` and `reason` name, such as the envelope markers, line endings, section or hunk shape, then send it again.",
    repairId: "fix-patch-request",
    meaning:
      "Patch protocol request or Karst Patch Envelope v2 is malformed. Closed `reason`: `request-shape` · `unpaired-surrogate` · `control-character` (an added line holds a control character other than tab, LF and CR; the message names the file and the patch line:column, and `index` is that line's) · `envelope-marker` · `line-ending` · `section-shape` · `hunk-shape` · `operation-precondition` · `cursor-shape`. No source candidate is prepared",
    repairNotes: "`{component, reason, field?, index?}`",
  },
  KST_SOURCE_PATH_CONFLICT: {
    fault: "user",
    fix: "Select an existing project source file shown by `source_list`, or add the file as a whole-file write with its complete source.",
    repairId: "choose-supported-source-path",
    meaning:
      "Source operation conflicts with path presence or selects an unsupported path. For `source_edit`, `missing-source` means replace/delete targeted an absent file: use write with complete source when adding, or select an existing path. Write accepts both absent and existing paths. `deleted-in-draft` means the path exists in accepted source but this conversation's working draft deletes it: add it again as a new file or discard the draft; `source_read` of such a path refuses with it too. A `source_read` of a path that no file of the target's current revision (or working draft) holds refuses `missing-source`: the file was never written or a save removed it; a path outside the target's write membership refuses KST_SOURCE_REQUEST_INVALID instead. Closed `reason`: `invalid-path` · `path-escape` · `missing-source` · `deleted-in-draft` · `existing-source` · `unsupported-source-kind` · `directory` · `symlink` · `reserved-path`. The accepted snapshot is not widened to filesystem authority",
    repairNotes: "`{path, reason}`",
  },
  KST_PATCH_HUNK_MATCH_FAILED: {
    fault: "user",
    fix: "Copy each hunk's old lines exactly from current source, adding context lines until they match one location, or use a `source_edit` exact substring replacement.",
    repairId: "add-exact-patch-context",
    meaning:
      "An Update hunk's complete old sequence matched zero or multiple locations in its exact working-draft or patch-scratch input. Karst preserves the selected matching mode and never accepts a partial line. After zero matches, optional `partialLinePrefixes` evidence identifies up to three candidate spans where exactly one nonblank removed/context line is an exact source-line prefix and the remaining old lines match exactly. It reports bounded continuation context from that same input and recommends the complete source line or `source_edit` exact substring replacement; multiple candidates remain ambiguous. After zero matches, optional `beforeWindow {line, searchFrom, after}` reports that the hunk's lines, or its unfound `@@` line, occur exactly before its search window: `line` is the latest such match, `searchFrom` where the window starts, `after` what set it (`previous-hunk` · `context`, an `@@` line); after the previous hunk, a latest match that does not end before that hunk starts reports nothing; the message then says to put the file's hunks in file order or to fix the `@@` line. It names the matching `mode`, the closed `input` (`working-draft` · `patch-scratch`) and bounded exact one-based start lines",
    repairNotes:
      "revision 1 `{path, hunk, matches}`; revision 2 `{path, hunk, mode, input, matches, startLines, omittedStartLines, partialLinePrefixes?, beforeWindow?}`",
  },
  KST_PATCH_HUNKS_OVERLAP: {
    fault: "user",
    fix: "Merge the Update hunks `firstHunk` and `secondHunk` into one hunk, or make their old spans disjoint, then resend the patch.",
    repairId: "separate-overlapping-patch-hunks",
    meaning:
      'Two Update hunk old spans overlap in one original accepted file. No hunk in the envelope is applied. Revision 2 explicitly names `mode: "original"`',
    repairNotes:
      "revision 1 `{path, firstHunk, secondHunk}`; revision 2 `{path, firstHunk, secondHunk, mode}`",
  },
  KST_PATCH_REQUEST_TOO_LARGE: {
    fault: "user",
    fix: "Split the request into smaller calls, or shorten the path, query or read range, so the reported `axis` stays within its `limit`.",
    repairId: "reduce-patch-request",
    meaning:
      "A patch request or bounded source operation exceeded its fixed resource envelope. Closed `axis`: `envelope-utf8-bytes` · `file-operations` · `update-hunks` · `path-utf8-bytes` · `changed-utf8-bytes` · `cursor-utf8-bytes` · `read-selections` · `read-line-count` · `search-query-utf8-bytes` · `source-result-utf8-bytes` · `mutation-result-utf8-bytes` · `preview-result-utf8-bytes`",
    repairNotes: "`{axis, limit, actual}`",
  },
  KST_SOURCE_READ_TOO_LARGE: {
    fault: "user",
    fix: "Lower that selection's `lineCount` and read the rest from a later `startLine`, so one row fits in 65,536 bytes.",
    repairId: "narrow-source-read",
    meaning:
      "One exact `source_read` batch cannot fit the 65,536-byte structural MCP result bound. The claimed source range is never truncated",
    repairNotes: "`{limit, estimated, selections}`",
  },
  KST_PATCH_BASIS_STALE: {
    fault: "user",
    fix: "Repeat the `source_read`, `source_list` or `source_search` call without `cursor` to start again from the current source.",
    repairId: "refresh-patch-basis",
    meaning:
      "A patch mutation basis or unavailable source observation cursor names a different complete accepted `HeadRef`. Equal content or an A→B→A normalized project id does not restore freshness. A moved base beneath a dirty working draft is reported as `draft.invalidated` on the source-target result, not as this code",
    repairNotes: "revision 1 `{expected, actual}`; revision 2 `{dimensions}`",
  },
  KST_TOOL_INVOCATION_ID_REUSED: {
    fault: "system",
    repairId: "reconcile-invocation-identity-conflict",
    meaning:
      "One host-owned stable tool invocation id was reused with a different canonical mutation request fingerprint. The retained invocation is unchanged and no new attempt is created. The private id is not projected",
    repairNotes: '`{reason: "request-fingerprint-mismatch"}`',
  },
  KST_TOOL_INVOCATION_CONTEXT_INVALID: {
    fault: "system",
    repairId: "restore-tool-invocation-context",
    meaning:
      "Required private tool invocation context is missing, malformed, tampered, or duplicated. This is a trusted bridge/server contract fault; model-authored arguments cannot repair or select the id",
    repairNotes: "`{reason, transport}`",
  },
  KST_AGENT_MUTATION_IN_PROGRESS: {
    fault: "user",
    fix: "Wait for the other agent mutation to finish accepting, then retry the call.",
    repairId: "wait-for-held-agent-mutation",
    meaning:
      "Another retained agent mutation is accepting. Source reads remain available; a second mutation does not replace or bypass it. Nothing is parked and `consented` is never recorded, so `state` reports only `accepting`. An `accepting` invocation that lost its owner is first resumed from retained evidence by the draft coordinator, the one owner that can rebuild the working-draft context its result needs, so this refusal reports only a row that resume could not settle",
    repairNotes: "`{state}`",
  },
  KST_TOOL_INVOCATION_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "reconcile-tool-invocation",
    meaning:
      "Durable tool invocation recovery cannot yet prove accepted or refused from retained evidence. No content-equality inference or resubmission is permitted. Closed `reason`: `outcome-unknown` · `record-invalid` · `basis-blob-unavailable`. The private invocation id is not projected",
    repairNotes: "`{reason}`",
  },
  KST_ACCEPTED_SOURCE_CONTEXT_OMITTED: {
    fault: "user",
    fix: "Send the `source_read` or `source_search` request given in `request` to fetch fresh source context, without repeating the mutation.",
    repairId: "read-accepted-source",
    meaning:
      "Accepted source context was omitted to keep an ordinary mutation result within its complete MCP-wrapper bound, or an exact accepted location was unavailable. The result outcome and material facts remain authoritative; invoke the supplied bounded source observation request to obtain fresh context",
    repairNotes:
      "`{reason, request}` where closed `reason` is `context-omitted` · `exact-location-unavailable` and `request` is a closed `source_read` or `source_search` request",
  },
  KST_SOURCE_EDIT_REQUEST_INVALID: {
    fault: "user",
    fix: "Correct the `source_edit` entry at `field` and `index`: use only documented keys and modes, no unpaired surrogates, and each `write` or `delete` path at most once.",
    repairId: "fix-source-edit-request",
    meaning:
      "Source Edit protocol request is malformed. Closed `reason`: `request-shape` · `unpaired-surrogate` · `control-character` (a write's `source` or a replacement's `newText` holds a control character other than tab, LF and CR; the message names the file, the first one's line:column and its code) · `operation-precondition`. No source candidate is prepared",
    repairNotes: "`{reason, field?, index?}`",
  },
  KST_REPLACEMENT_MATCH_COUNT_MISMATCH: {
    fault: "user",
    fix: "Nothing in the call was applied: resend the whole call, changing or dropping only the named replacements. Several matches: to change one place, add the same text from its excerpt in `repair.params.excerpts` to both `oldText` and `newText` so it matches only there; to change every one, add `replaceAll: true` with `expectedMatches` set to the count the message gives. No match: copy `oldText` from `repair.params.lines`, leaving out each line's number and tab, or from a fresh `source_read`; or send the replacement under the path `repair.params.elsewhere` names if you meant that file.",
    repairId: "add-exact-replacement-context",
    meaning:
      "A literal replacement's `oldText` failed its required match count in its exact working-draft or patch-scratch input. Default requires exactly one match (overlapping occurrences count); `replaceAll:true`, which `expectedMatches` implies, requires nonzero non-overlapping matches and checks optional positive `expectedMatches`. Karst never guesses an occurrence or uses fuzzy matching. Retains up to eight exact one-based line/UTF-16-column locations, in the file the call started from (input `working-draft`) when no earlier replacement of the call changed its matches or the text its excerpts show, else in its input with the message saying `after this call's earlier replacements`. Multiple matches include up to four bounded excerpts from that same text: two surrounding lines expand only for indistinguishable surroundings, up to eight each side; match bodies are omitted with begin/end markers, cropped lines use ellipses. Each excerpt is at most 1,000 characters, total at most 4,000, further cropped to the existing diagnostic byte bounds. `truncated` and omitted counts report loss; `indistinguishable` asks the author to read the enclosing construct. The message names the first six locations (four, then none, then none and without the other-file sentence, then without the path, when the longer form passes the message bound), says nothing in the call was applied, and gives the exact retry of the whole call with only this replacement (or the refused ones: one refusal names up to eight count failures of the call, in every file; one that sets `expectedMatches` and matched, whose `oldText` a replacement of another file read and passed, names the first such file without a refused replacement of its own in `sameOldText` and adds that `expectedMatches` counts only this file and to leave its replacement there) fixed: the same excerpt text added to both `oldText` and `newText` (for a `replaceAll` mismatch, with `expectedMatches` set to the new count), or `replaceAll`/`expectedMatches`, then a Check that the resent call differs only there. A replacement that matched nothing gets `escapedNewline: true` when its `oldText` holds `\\n` as two characters (a backslash and n) and with each of those read as a line break occurs in the input, and the message says to send the whole call again with a line break in place of each backslash-n; it gets `escapedBackslash: true` instead when its `oldText` holds two backslashes in a row, the file the call started from does not hold it, and with each such pair read as one it occurs in the input, and the message says JSON writes one backslash as `\\\\` and to send the whole call again with each pair made one. Otherwise it names `changedBy`, the earliest earlier replacement of the call that changed a match the file the call started from held, or, when that file never held the `oldText`, `elsewhere`, the one other draft file that holds it (none when several do); and `lines`, the file's numbered lines (`source_read` spelling) when it has at most 40 and they fit, or the lines around its closest text (the longest span, up to 512 characters, it shares with the first 4,096 characters of `oldText`), three each side, cropped with ellipses; only a refusal's first zero match gets `lines`, and a later one names the earlier diagnostic holding the same text of its file whole, else says to read the file. A replacement Karst can skip is not refused (KST_REPLACEMENT_SKIPPED). Closed `input`: `working-draft` (the file the call started from) · `patch-scratch` (the file after this call's earlier replacements).",
    repairNotes:
      "`{path, replacement, mode, input, matches, locations, omittedLocations, replaceAll?, expectedMatches?, excerpts?, omittedExcerpts?, indistinguishable?, escapedNewline?, escapedBackslash?, changedBy?, elsewhere?, sameOldText?, lines?}`",
  },
  KST_REPLACEMENTS_OVERLAP: {
    fault: "user",
    fix: "Merge the replacements `firstReplacement` and `secondReplacement` into one, or make their original spans disjoint, then resend the edit.",
    repairId: "separate-overlapping-replacements",
    meaning:
      'Two literal replacement original spans overlap in one accepted file. No replacement in the request is applied. Explicitly names `mode: "original"`',
    repairNotes: "`{path, mode: original, firstReplacement, secondReplacement}`",
  },
  KST_SOURCE_EDIT_REQUEST_TOO_LARGE: {
    fault: "user",
    fix: "Split the edit into smaller calls, or shorten an over-long path, so the reported `axis` stays within its `limit`.",
    repairId: "reduce-source-edit-request",
    meaning:
      "A source edit exceeded its fixed resource envelope: an `apply_patch` or `source_edit` request, or the edit a `bash` call submits (at most 64 changed or removed files and 262144 UTF-8 bytes of written content). Closed `axis`: `encoded-request-utf8-bytes` · `source-utf8-bytes` · `file-operations` · `replacements` · `path-utf8-bytes` · `changed-utf8-bytes`. Params `{axis,limit,actual}`",
    repairNotes: "`{axis, limit, actual}`",
  },
  KST_CONFIRMATION_STALE: {
    fault: "user",
    fix: "Show the user the fresh `confirmation-required` reasons and relay a confirmation only after they approve; for `person-only`, ask them to answer the misfits in Studio.",
    repairId: "reconfirm-pending-change",
    meaning:
      "`accept_draft` supplied a confirmation whose assessment is not the current one, or a confirmation does not answer the misfit rows it lists. Closed `reason`: `draft-changed` · `reasons-changed` · `person-only` — an agent relayed a confirmation that lists misfits, which only the person answers (Studio or `karst confirm --choices`) · `misfits-changed` — the person's choices name other misfits than the current assessment lists. Nothing is accepted, the working draft is unchanged, and a fresh `confirmation-required` carrying the current assessment follows in the same result",
    repairNotes: "`{reason}`",
  },
  KST_WORKING_DRAFT_PENDING: {
    fault: "user",
    fix: "Call `accept_draft` to save this conversation's pending draft or `discard_draft` to drop it, then retry the call.",
    repairId: "settle-working-draft",
    meaning:
      '`reprint`, `resolve_target`, `application_read` or an `application_write` that cannot join the draft (anything but one create, rebind, remove or detach) was called, a classifier project turn started (`tool: "classifier"`), or the host submitted an element edit (`tool: "nf-edit"`, no model tool), a batch (`tool: "application_write"`, the classifier\'s several-target edits included) or an attachment save (`tool: "attachment_save"`), while this conversation\'s own working draft has pending edits. An accepted source edit would invalidate that draft and drop the edits; observations must not read a mismatched accepted basis. Nothing is read or applied. A refused write (`application_write`, an element edit, a batch, `attachment_save`) records this refusal as its call\'s result; a refused read records nothing. Either way, settle the draft and call again. `tool` names the refusing tool; `pendingCount` is the number of pending paths. Another conversation\'s dirty draft does not refuse this call; an accepted edit invalidates that draft like any accepted change',
    repairNotes: "`{tool,pendingCount}`",
  },
  KST_TOOL_ARGUMENT_WHITESPACE_STALL: {
    fault: "system",
    repairId: "retry-agent-tool-generation",
    retry: true,
    meaning:
      "Pi source-tool argument generation produced 16,384 consecutive JSON whitespace characters outside strings before submission. The bridge aborts that stream, fences its exact tool call, cancels its preview and preserves earlier completed writes and the stopped transcript. A host diagnostic is appended only after agent settlement; no partial request is repaired or submitted. In a Helm or application chat the service then starts one automatic continuation with this message, at most one such per person's message, unless the person stopped the turn too; elsewhere the person's next message resumes. Raw grammar tools and whitespace inside source strings are exempt. Closed reason `json-whitespace-stall`; params `{reason,toolName}`. The continuation sends the call again as a new complete call",
    repairNotes: "`{reason,toolName}`",
  },
  KST_TOOL_ARGUMENT_REPEATED_TOKEN: {
    fault: "system",
    repairId: "retry-agent-tool-generation",
    retry: true,
    meaning:
      "A Pi tool call's streamed arguments ended in one token of n = 1–32 characters repeated back to back for max(2,048, 128 × n) characters (at least 128 repeats) before submission (a degenerate stream, such as `]}` or `\"metadata.title\"  , ` repeated). Any tool, raw grammar tools included; raw whitespace tokens are exempt, escaped `\\n` or `\\t` runs in a JSON string are not. Pi cannot abort one call mid-stream, so the bridge aborts the turn, fences that exact tool call, cancels its preview and preserves earlier completed writes and the stopped transcript. A host diagnostic is appended only after agent settlement; nothing of the call is submitted. In a Helm or application chat the service then starts one automatic continuation with this message, at most one such per person's message, unless the person stopped the turn too; elsewhere the person's next message resumes. Closed reason `repeated-token`; params `{reason,toolName,token}`. The continuation resends the change as smaller complete calls, with long repeated text written as code (`.repeat(n)`)",
    repairNotes: "`{reason,toolName,token}`",
  },
  KST_PREVIEW_ANSWER_NOT_RECORDED: {
    fault: "user",
    fix: "Answer the current question with an offered option for every part, or for `closed` answer the confirmation the save returned, if it asks.",
    repairId: "answer-current-preview-question",
    meaning:
      "A person's answer to a streamed call's preview question was not recorded. Closed `reason`: `closed` — no question by that id is open for this conversation's call (answered, no longer needed, or the call's preview ended), or its save already took the answers given during it, so the answer could change nothing · `changed` — a newer question about the call replaced the one answered · `invalid-answer` — a part of the question is unanswered, an option is not one it offers, or a part answers what it does not ask; nothing of it is recorded. Params `{reason}`",
    repairNotes:
      "`{reason}` (`closed`: answer the confirmation the save returned, if it asks; `changed`: answer the newer question; `invalid-answer`: answer every part with the options offered)",
  },

  // Server host / RPC shell
  KST_UNCODED_INTERNAL_ERROR: {
    fault: "system",
    repairId: null,
    meaning:
      "Uncoded internal fault — an error with no stable `code` reached the request boundary (an unexpected residue/host crash); the response carries a GENERIC message while the raw error text stays server-side only (`faultOf` fallback carrier). An HTTP handler's own uncoded error ends here too: `read_server_failures` or `.karst/logs/activity.log` has its text and the fix is in the source.",
    repairNotes: "(invariant break, escalate)",
  },
  KST_REQUEST_BODY_TOO_LARGE: {
    fault: "user",
    fix: "Pass under 8 MiB of arguments to each server-function call, splitting large data across several calls.",
    repairId: "reduce-request-size",
    meaning: "Request body exceeds the streaming transport ceiling (8 MiB)",
  },
  KST_UNCAUGHT_THROW: {
    fault: "user",
    fix: "Handle the condition that makes the server code `throw` the value shown in `thrown`, or catch it with `try`/`catch` before it escapes the invocation.",
    repairId: "inspect-thrown-value",
    meaning:
      "Uncaught authored throw — strict interpreted code deliberately rejected this evaluation (`throw <value>` escaped `run()` / `callClosure()` with nothing catching it), or a marked relaxed interpreted or compiled throw of an ordinary Error or an authored Error subclass escaped its native server invocation. The compiled projection preserves the same `name: message` display the interpreter renders (the name an own string data property, else `Error`), bounded to 4,096 UTF-16 code units, with private worker provenance; caught values retain identity and diagnostic-shaped authored objects cannot adopt this code. `fault: user`. The diagnostic carries a display-string projection of the authored value (`thrown`); the raw object does not cross, so a diagnostic-shaped authored value cannot be mistaken for a host diagnostic. An error the interpreter raised itself where native JS throws one (a `TypeError` from destructuring `null`) is not an authored throw: uncaught it reports KST_INTERPRETED_FORM_UNSUPPORTED. Distinct from KST_UNCODED_INTERNAL_ERROR (uncoded internal / `system`)",
  },

  // Server host: request pipeline
  KST_VERSION_NOT_FOUND: {
    fault: "system",
    repairId: null,
    meaning:
      "Unknown or retired version — the requested `v` is not published, or has been fully drained and retired from the artifact store",
  },
  KST_SERVER_OPERATION_ROUTE_NOT_FOUND: {
    fault: "user",
    fix: 'Call a server function the current revision exports (`available` lists them), or add the `"use server"` function the caller expects.',
    repairId: "fix-route",
    meaning: "Unknown route — `path` resolves to no `RouteEntry` in the active version artifact",
    repairNotes: "`{available?}`",
  },
  KST_SERVER_ARGUMENTS_INVALID: {
    fault: "user",
    fix: "Call the server function with arguments that match its declared parameter types, fixing each entry `issues` lists.",
    repairId: "fix-args",
    meaning:
      "Args shape reject — the request body or its server-function args are malformed or use a codec, format or value the transport does not admit, the args violate the route's `argsSchema` (schema absent ⇒ pass-through), a server function with several authored parameters receives a payload that lacks one of their fields, or an auth flow's `email` is not a string with exactly one `@` and non-blank text on both sides",
    repairNotes: "`{issues?}`",
  },
  KST_SERVER_DEADLINE_EXCEEDED: {
    fault: "user",
    fix: "Make the server function finish within its deadline: bound its loops, avoid awaiting Promises that settle late or never, and start no work that runs after it returns.",
    repairId: null,
    meaning:
      "Server handler deadline exceeded — an application async invocation outran the worker-local `deadlineMs`, or an interpreted application or program server invocation outran its profile's invocation deadline, while awaiting a host Promise or running interpreted code (a loop whose host calls fuel does not meter included), and leaves the worker serviceable. If synchronous authored code blocks that exact timer, a parent watchdog terminates the generation after its bounded grace: the triggering invocation still receives KST_SERVER_DEADLINE_EXCEEDED, while sibling invocations receive the coded KST_SERVER_MODULE_UNAVAILABLE worker-crash fault",
  },
  KST_REQUEST_ALLOCATION_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Reduce what one request allocates: read fewer rows per query, build smaller arrays and strings, or split the work across several requests.",
    repairId: null,
    meaning:
      "Per-request allocation ceiling exceeded — residue memory/allocation outran the request ceiling (ops-grade, A3 D4; distinct from the semantics-grade KST_ALLOCATION_EXHAUSTED)",
  },
  KST_REQUEST_RECORD_WRITE_FAILED: {
    fault: "system",
    repairId: null,
    meaning:
      "Request-record write failure — the request record could not be durably written; the invariant that every served request is recorded is broken",
    repairNotes: "(invariant break, escalate)",
  },
  KST_ANONYMOUS_REQUEST_REFUSED: {
    fault: "user",
    fix: "Send the request to an existing app route on the app's own served origin, without forwarding headers, once the app is ready, and ask the user if it is still refused.",
    repairId: null,
    meaning:
      'Anonymous perimeter refusal — the uniform detail-free body (`{ok:false, code:"KST_ANONYMOUS_REQUEST_REFUSED", fault:"user", message:"not authorized"}`, HTTP 403) the local anonymous perimeter sends for every refused anonymous request (route, mount, and origin refusals; `AnonymousRefusalReason`). The distinguishing cause rides the perimeter refusal RECORD server-side only, coded KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN. No authorization predicate emits it since the host authorization stage was removed with seed `requires`. This is enforcement, not repair',
  },
  KST_DATABASE_ADAPTER_MISSING: {
    fault: "system",
    repairId: null,
    meaning:
      "Database adapter not wired — an admitted interpreted row read or serialized native-module builder/raw operation reached the host, but no database adapter was injected. Host misconfiguration, never a program or authorization verdict; the operation is refused before any fallback execution",
  },
  KST_PIN_POLICY_INVALID: {
    fault: "system",
    repairId: "fix-pin-policy",
    meaning:
      "Pin-policy artifact admission refused — all-or-nothing (`admitPinPolicy` over untrusted input via `parsePinPolicy`): a malformed body shape, an unknown OR admission-refused version among pins/holds (holds materialize as warm slots; resolution is the admission fence — `storeResolver` runs `admitPreviewArtifact`), a non-integer/out-of-range weight, weights summing past 100, a duplicate pin version, or any `canPin`-refused member refuses the WHOLE artifact; nothing about a refused policy reaches the live-pin set. Closed `detail` tokens: `malformed-shape` · `unknown-version` · `inadmissible-version` · `malformed-weight` · `weight-sum-exceeded` · `duplicate-version` · `canpin-refused`. The policy is operator input at the platform pin-policy mount, which no authoring tool reaches; the operator corrects it (answered 400). Resolver faults propagate uncoded, never laundered into this code",
    repairNotes: "`{detail,v?}`",
  },
  KST_ARTIFACT_COLLECTIONS_INVALID: {
    fault: "user",
    fix: "Give each collection a unique name, and point every `reference` field at a collection declared in the same project.",
    repairId: "fix-entity-decl",
    meaning:
      "Collection declaration admission refused — fail-closed checks before activation: duplicate canonical collection name in `artifact.entities`, or a generated stored `reference` field whose target collection is absent from the same artifact (`admitPreviewArtifact`). Fault `user` — collection declarations are user-authored. The stable `dangling-ref` reason and `fix-entity-decl` repair id name the retained artifact protocol, not another authored field grammar",
    repairNotes:
      '`{reason:"duplicate-name", name}` · `fix-entity-decl` `{reason:"dangling-ref", entity, field, target}`',
  },
  KST_ARGS_SCHEMA_INVALID: {
    fault: "system",
    repairId: "fix-args-schema",
    meaning:
      'Args-schema admission refused — fail-closed checks before activation: a `RouteEntry.argsSchema` is present but fails the descriptor grammar (`type:"object"`, plain-object `properties` with leaves of type string/number/integer/boolean, optional string[] `required` whose members name declared properties) (`admitPreviewArtifact`). Fault `system` — the project service produced the schema. Absent `argsSchema` admits trivially',
    repairNotes: "`{path}`",
  },
  KST_PIN_SET_FULL: {
    fault: "system",
    repairId: null,
    meaning:
      "Live-pin set at full width — ordinary activation, policy apply, or `warm` refuses before materializing a new image when its RESULTING live set (current ∪ draining ∪ new holds/image) exceeds width W; prior selection and holds stay untouched (`ServingState`, `PinSetFullError`). An idle same-version replacement counts the outgoing image as replaced, so width one can swap it. A visible act, never a silent eviction of an image carrying traffic; transient physical overshoot while replacing an idle image or a full-width policy inside one serialized act is accepted while the committed set remains ≤ W. The operator drains an image or releases a hold first (answered 400); no project source change frees a slot",
  },
  KST_SERVER_OPERATION_ARTIFACT_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Server-operation artifact, callable contract, execution vehicle, or pinned-version admission/correlation mismatch. The candidate operation is not installed or served; a prior active artifact remains unchanged",
    repairNotes: "`{callable?, operationVersion?, programId?, phase?}`",
  },
  KST_SERVER_OPERATION_INPUT_REFUSED: {
    fault: "user",
    fix: "Pass argument values the server function's parameters accept at `path`, and call it only through its import, never through a hand-built request.",
    repairId: "correct-server-operation-input",
    meaning:
      "Server-operation invocation-envelope or runtime-argument refusal — the invocation envelope is malformed, or runtime argument values fail the already-admitted transport contract. Refusal occurs before durable acceptance and executes nothing; an invalid authored contract is instead KST_SERVER_FUNCTION_INVALID, and forged, stale or retargeted identity material is KST_SERVER_OPERATION_IDENTITY_REFUSED",
    repairNotes: "`{reason, path?}`",
  },
  KST_SERVER_RESULT_NOT_TRANSPORTABLE: {
    fault: "user",
    fix: "Make the server function named `operation` return plain data at `path`: objects, arrays, strings, numbers, booleans, null or Dates, for example `Object.fromEntries(map)` for a Map, `[...set]` for a Set, an object of its fields for a class instance, and `null` for `undefined`.",
    repairId: "return-plain-data",
    meaning:
      "A server function returned a value the server-function transport does not carry, so the call fails and its caller (a page section reading a query, an action) gets no value. `path` names the first such value inside the return value (`result`, `result.paid`, `result[0].totals`) and `type` what it is: `Map`, `Set`, `function`, `symbol`, `bigint`, `undefined`, `NaN`, `Infinity`, `circular reference`, `invalid Date`, `Promise` (a missing `await`), `WeakMap`, `WeakSet`, `Proxy`, `missing` (a declared field left out), `hole` (a sparse array's empty slot), a host object (`Response`), or a class instance (`Order instance`). A query that returns nothing at all is `type` `undefined` at `result`. `expected` is the type the function's declared return type admits at `path`, when it declares one. `operation`, when the refusing caller knows it, is the function's exported name, or for a server function written inside a component, that component's name and the function's index in it (`CustomerList#0`); a program's query or a mutation route answers without it. The caller receives this refusal instead of a value; an action's writes roll back, and an immediate function's writes stay.",
    repairNotes: "`{operation?, path, type, expected?}`",
  },
  KST_SERVER_OPERATION_IDENTITY_REFUSED: {
    fault: "user",
    fix: "Reload the page to get the current server reference, and call the server function only through its import, sending no identity, attachment or selector material.",
    repairId: "use-opaque-operation-ref",
    meaning:
      "Server-operation invocation identity refusal — client material attempts to forge/stale/retarget tenant, anonymous session, program, callable, version, owner, occurrence, or invocation identity, or names a server reference the host does not serve. Refusal occurs before durable acceptance and executes nothing. A call admitted under a server execution revision that a later in-place re-import or schema revision of the same Worker superseded (its entry's contract or query producers changed, or the collection schema was swapped) refuses with reason `unknown-server-reference`. Closed `reason`: `unknown-server-reference` (no served route matches the reference) · `ambiguous-server-reference` (more than one does) · `not-opaque-ref` (the call names the operation by something other than the opaque reference the host served) · attachment or selector material in the call. The client calls the operation only through the opaque server reference the host served: reload to obtain the current one, and send no identity, attachment or selector material of its own",
    repairNotes:
      "`{reason, path?}` — `reason` is one of the closed tokens in the meaning; `path` names the refused material",
  },
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Durable invocation acceptance, attempt-fence, transaction, recovery, or atomic terminal-settlement invariant. The host fails closed and never reports a second committed domain effect as recovery. A durable-record schema mismatch may add `key` naming the unrecognized member. Phase `handler` is no invariant: the server function's own code raised an uncoded error (a package or built-in error, or a thrown value other than an Error), so `read_server_failures` or `.karst/logs/activity.log` has its text and the fix is in the source; a component whose managed read failed on it reports KST_AUTHORED_CODE_FAILED (from an ES module, KST_UNCAUGHT_REACTIVE_ERROR) with it as `causeCode`",
    repairNotes: "`{invocationId?, fence?, phase, key?}`",
  },
  KST_SERVER_TRANSPORT_UNAVAILABLE: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Server-operation transport/session infrastructure refusal with no more specific stable system code. A producer that knows no durable identity was accepted reports `pre-accept`; a client transport catch where acceptance is unknowable is KST_SERVER_OPERATION_OUTCOME_UNKNOWN. A typed user refusal preserves its originating user code instead of being laundered through this fallback. A component whose managed read failed on it publishes it with the component's `slot` and the cause's message (`managedReadSystemFault`), whether the page shows Karst's \"Could not load.\" fallback with Retry or the app's own `Errored` takes the failure; the component's code did not fail",
    repairNotes: '`{phase:"pre-accept"}`; from a failed managed read `{slot, causeMessage?}`',
  },
  KST_SERVER_OPERATION_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Server-operation outcome unknown — a client transport catch where acceptance is unknowable: the response was lost, or a prior correlated submission's outcome remains unknown. The call may have run, so this never steers at a plain retry. A component whose managed read failed on it publishes it with the component's `slot` and the cause's message, as KST_SERVER_TRANSPORT_UNAVAILABLE does; a read changes nothing, so the page's Retry reads again",
    repairNotes: '`{phase:"outcome-unknown"}`; from a failed managed read `{slot, causeMessage?}`',
  },
  KST_WRITE_IN_QUERY: {
    fault: "user",
    fix: "Move the write out of the query into a server action, and call that action from the client.",
    repairId: "move-write-out-of-query",
    meaning:
      'A query wrote: a query invocation ran a database write — a collection write (`create`, `update`, `remove` or a `Many` form), a `drizzle` `insert`, `update` or `delete`, or a raw `execute`. The Worker refuses the write before preparing or sending it, with params `{reason:"query-snapshot-write", query}` naming the query; the query\'s earlier reads ran, and nothing is written. A query only reads: move the write to a server action, or call one from the client. An author `try/catch` that catches it decides what the query answers. Coordinator `HandlerReject` publication admits this `{reason:"query-snapshot-write", query}` repair. A write the Worker\'s refusal missed, and a query\'s host authority failure, are KST_QUERY_HOST_AUTHORITY_FAILED',
    repairNotes: '`{reason:"query-snapshot-write", query}`',
  },
  KST_QUERY_HOST_AUTHORITY_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A query's host authority failed: a live-query artifact, contract, canonical vehicle, adapter, or pinned-version admission/correlation mismatch; **a host authority source the query scope is minted from being absent at serve time** (tenant, activation, program, anonymous-session incarnation, or user); **a read-only query snapshot that observed a non-empty write set or whose write the database refused (SQLSTATE 25006 `read_only_sql_transaction`, reason `query-snapshot-write`)**, which means the Worker's refusal (KST_WRITE_IN_QUERY) missed the write; **or a GET `/_server` query-snapshot identity that cannot be served**. The candidate query is not installed or served and no producer is opened, and a write-bearing snapshot does not become HTTP 200. The host-source-absence branch is a host misconfiguration, never a client act and never an authorization verdict: it carries the closed `reason` token naming which source was missing, which is host-configuration fact rather than user data, and is distinct from the client-attributed KST_LIVE_QUERY_ATTACHMENT_REFUSED it replaced. The write-set fence is also a host invariant. The GET query-snapshot identity branch is a host invariant too: an admitted `transport:\"query\"` reference with no matching projection, more than one admitted query reference row or a key that selects no single projection, or a T5 refresh route whose snapshot producer, pins, or binding cannot be served, fails closed rather than falling back to a legacy GET. Closed GET/snapshot `reason` tokens: `query-projection-missing` · `query-projection-ambiguous` · `query-producer-missing` (a direct GET's arguments fit the query's contract, but no admitted query record of its reference derives its `x-karst-query-key` or coverage key from them: the page and the host derived the key by different rules, which is a Karst defect, or the key was forged) · `query-snapshot-unavailable` · `query-snapshot-write` · `frame-snapshot-head-mismatch` (a frame refresh read whose accepted head differs from the head of the snapshot). Coordinator `HandlerReject` publication admits only the `{reason:\"query-snapshot-write\"}` repair and does not admit host-source-absence or GET query-projection identity reasons",
    repairNotes:
      '`{queryVersion?, programId?, vehicle?, phase?, reason?}` (HandlerReject-admitted write-set `{reason:"query-snapshot-write"}`)',
  },
  KST_MOUNTED_OPERATION_CONTINUITY_UNAVAILABLE: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Mounted UI operation continuity unavailable — a server-function POST under a mounted UI coverage continuation cannot reserve continuity for its operation. Reason `mount`: the mount is unknown, retired or pinned to another release image, or the correlation token is malformed. Reason `capacity`: the mount already holds 256 recent durable outcomes and pending operations, or 256 coverage tokens. Nothing runs",
    repairNotes: '`{reason: "mount" | "capacity"}`',
  },
  KST_LIVE_QUERY_ATTACHMENT_REFUSED: {
    fault: "user",
    fix: "Reload the page to get the current query reference, and call the query only through its import, adding no keys, coverage or identity material of your own.",
    repairId: "use-opaque-query-ref",
    meaning:
      "Live-query attachment refusal — client material attempts to forge, persist, retarget, or widen query, version, scope, tenant, session, owner, occurrence, or substrate coordinates. Refusal opens no entry or producer and exposes no prior-scope value. Native single-flight also refuses before the action runs when the client's route chain, leaf, params or keys do not fit the sealed route tree. A direct query read (a GET to `/_server`) refuses `active-key-arguments-invalid` when its arguments do not fit the query's contract, and `query-producer-ambiguous` when more than one admitted query record matches its key and they differ in key or version. A key that matches no admitted record is not this refusal: it is the system fault KST_QUERY_HOST_AUTHORITY_FAILED `query-producer-missing`",
    repairNotes: "`{reason}`",
  },
  KST_QUERY_PRODUCER_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Authoritative query producer/adapter invariant — a result is contract-invalid, not authoritative-complete, inconsistently ordered, correlated to the wrong key/generation, or produced by a nonconforming Memory/Zero vehicle. The bad generation closes; only a valid matching prior value may remain under the defined stale rules. A managed read whose adapter refused on a system runtime fault names that fault in `causeCode`, `causeMessage` and `causeFault` (`system`), and for a server code fault (KST_AUTHORED_CODE_FAILED) the query's Router name in `causeQuery`; one that refused on a user fault (a server function's answer, such as a filter the database layer refused) fails as that fault, under its own code, message and repair, with the same params and `causeFault` `user`, not as this code. A component's managed read that fails on a deterministic host fault (`causeCode` KST_QUERY_HOST_AUTHORITY_FAILED, which every retry of the same revision repeats) publishes this code once, with the component's `slot`, when the read fails, whether the page then shows Karst's component fallback or the app's own fallback from an enclosing authored `Errored`. The slot says where the failure surfaced; the component's source did not cause it, and no change to the component or its `Errored` repairs it",
    repairNotes:
      "`{queryVersion?, generation?, vehicle?, phase?, reason?, causeCode?, causeMessage?, causeFault?, causeQuery?, slot?}`",
  },
  KST_QUERY_SCOPE_RETIREMENT_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Query-scope retirement or server attachment invariant — authorization incarnation, serving pin, producer, subscribers, and late events did not retire or correlate transactionally. The old scope is quarantined and cannot be relabeled or exposed under the new scope",
    repairNotes: "`{queryVersion?, scope?, phase?}`",
  },
  KST_LOCAL_READINESS_FAILED: {
    fault: "system",
    repairId: "repair-local-readiness",
    meaning:
      "Durable-local readiness stage failed or timed out — the diagnostic names the exact ordered stage; the attempt opens no browser, retains prior durable state and `ACTIVE`, and stops only resources started by that attempt",
    repairNotes: "`{stage, reason}`",
  },
  KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Durable-local lifecycle isolation/cleanup/destroy invariant — exact target ownership, neighbor survival, phase recovery, durable-state preservation, or control-record-last deletion cannot be proven. The project lifecycle kernel (`@karst/project-service` `project-lifecycle.ts`) fails closed and never widens authority through a prefix, glob, or ambient project. The Project Instance Identity owner (`@karst/project-service`) raises it with `phase: "identity"` when `.karst/state/project-instance.json` and the configured database\'s record (PGlite infrastructure or managed Postgres state) name different instances (`project-instance-mismatch`), either record does not decode (`malformed-project-instance-record`, `database-record-unreadable`), the SQLite file `.karst/runtime/sqlite`, whose `project-instance` row a project with no identity record adopts, cannot be read (`database-record-unreadable`, naming the file and the failure), the mint fails (`identity-mint-port-failed`), or the first identity write does not settle (`project-instance-write-failed`); no identity is reminted. A local application host whose actual loopback listen fails with `EADDRINUSE` carries `phase: "transition"`, `reason: "application-port-in-use"`, and its string `port`; only an exact candidate endpoint match allows bounded internal-port retry after cleanup. A candidate whose host committed its shape activation and then failed to start, with the prior retained, carries `reason: "candidate-failed-after-shape-activation"` instead of `candidate-failed`, also when a later bounded retry of the same reconcile fails before launch: the prior keeps serving, but its writes to entities whose shape changed refuse KST_SHAPE_CHANGED_DURING_WRITE until a host of the candidate starts. Its repair is `retry-candidate-start` `{phase:"transition", reason, evidence, acceptedVersionId}`: reconcile the same accepted version again once the failure cause is gone. The host child reports the activation as `shapeActivated: true` on its failure row. A Studio Secrets save whose `.env` was written but did not reach the running app answers `applied: {outcome: "failed", code, reason}`, a code and a closed reason token with no message and no params, and carries this code with `reason`: `host-lost` (the command was not delivered, or the app server process ended or did not answer within the readiness timeout; host recovery relaunches it on the saved file) · `environment-apply-malformed` (the app server could not read the command; nothing changed) · `environment-apply-failed` (the host\'s apply threw) · `environment-answer-invalid` (the host\'s answer was not a code and a reason token) · `apply-failed` (the service\'s apply threw). `pages-not-updated` (the server took the values, and the promotion that gives open pages the `PUBLIC_` ones was held; the next save promotes again) carries the held promotion\'s own code, and this code only when that promotion has none. The file is saved in each case and a restart applies it.',
    repairNotes:
      "`{localAppId?, phase, reason, port?}` · `retry-candidate-start` `{phase, reason, evidence, acceptedVersionId}` · a Secrets reply's `applied`: `{code, reason}` only",
  },
  KST_LOCAL_PERIMETER_NOT_LOOPBACK: {
    fault: "system",
    repairId: "use-loopback-profile",
    meaning:
      "Anonymous local perimeter configuration is invalid or not loopback-only — a local app identity is empty or malformed, or a bind address, advertised URL, origin, CORS rule, or route exposure could reach a non-loopback client. Serving refuses before the anonymous profile is enabled. The host's `ANONYMOUS_*` environment is at fault, not the project source",
    repairNotes: "`{field, actual}`",
  },
  KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Anonymous loopback perimeter invariant — host-owned lifecycle-incarnation readiness grant, local app/request/version/scope attachment, `me:null`, end-user/operator route separation, origin enforcement, or secret exclusion is missing or inconsistent. The request or server start fails closed without existence detail",
    repairNotes: "`{phase, reason}`",
  },
  KST_CAPABILITY_USED_OUTSIDE_REQUEST: {
    fault: "user",
    fix: "Move the database, storage or other Karst capability call into a server function or handler body and `await` it before that invocation returns, not at module top level.",
    repairId: null,
    meaning:
      "Native-module request scope unavailable — a Karst capability or request-scoped host call ran while no active native-module request owned the request-local context, including module evaluation and async work escaping a settled request",
  },
  KST_ARGUMENT_PROJECTION_VERSION_UNSUPPORTED: {
    fault: "system",
    repairId: null,
    meaning:
      "Unsupported native-module argument projection version — a route names a `projectionVersion` the host does not implement, or a module route is missing required projection metadata. The artifact refuses before activation, and the descriptor is re-checked before invocation",
  },
  KST_ARGUMENT_PROJECTION_PARAMS_INVALID: {
    fault: "system",
    repairId: null,
    meaning:
      "Malformed native-module argument projection parameters — a route's `params` metadata, when present, is not an array containing only strings. A projected artifact refuses before activation, and the descriptor is re-checked before invocation",
  },
  KST_EMPTY_ROW_ID: {
    fault: "user",
    fix: "Pass the target row's real id, read from the row, instead of an empty or whitespace-only string.",
    repairId: "supply-row-id",
    meaning:
      'Empty target row id — a write op arrived with a present `targetId` / `opts.id` that is empty or whitespace-only (authored `remove("company", "")` or a host-built spec with `id: ""` / `id: " "`). Refused on shape before any row lookup, so a missing-row KST_REFERENCE_CONSTRAINT_VIOLATED is not doing this job and a literal empty or whitespace-only id cannot be selected or written. Distinct from KST_REQUEST_RECORD_WRITE_FAILED, which is the system-fault missing-`targetId` host misconfiguration',
    repairNotes: "`{op}`",
  },
  KST_SERVER_MODULE_UNAVAILABLE: {
    fault: "system",
    repairId: "republish-version",
    meaning:
      "Server module unavailable — the admitted module graph cannot be published or activated because its declared package roster is unavailable, its materialized layout/import/export is invalid, or its version worker crashed or could not drain. No route falls back to residue. Closed `reason`: `invalid-layout` · `package-unavailable` · `activation-failed` · `worker-crashed` · `version-not-loaded` · `route-not-loaded` · `disposing` · `disposal-timeout`; optional `module`/`specifier` name the failed edge",
    repairNotes: "`{version, reason, module?, specifier?}`",
  },
  KST_LEGACY_RESIDUE_ARTIFACT_REFUSED: {
    fault: "system",
    repairId: "republish-version",
    meaning:
      'Legacy residue vehicle refused at activation — a non-empty `artifact.residue` payload, or a route whose handler `kind` is the retired `"residue"` tag, reached the host admission chokepoint. Nothing is materialized, activated, or dispatched to an executor; stored bytes remain recoverable. Closed `reason`: `legacy-residue` · `legacy-residue-handler`; optional `module` names the retired handler\'s module',
    repairNotes: "`{version, reason, module?}`",
  },
  KST_WORKER_TARGET_UNAVAILABLE: {
    fault: "system",
    repairId: "republish-version",
    requires: null, // taught at every posture: Exact Worker target correspondence is required at every server posture; always teach republication
    meaning:
      "NF worker target unavailable — the linked partition is absent or its export, callable shape, or call ABI does not match the module graph loaded in the version Worker. The version is not activated and no route falls back to another executor. Closed `reason`: `partition-missing` · `export-missing` · `export-not-callable` · `call-abi-mismatch`",
    repairNotes: "`{version, reason, module?, export?}`",
  },
  KST_COLLECTION_OPERATION_INVALID: {
    fault: "user",
    fix: "Fix the part at `path` that `reason` names, retry a `stale-generation` call, and narrow `where`, `select` or `limit` for a too-large result, but leave a `cell-too-large` cell unread.",
    repairId: "correct-collection-operation",
    meaning:
      "Invalid collection operation — a named collection operation contains an unknown collection or field, invalid value, option, filter, selection, sorting or pagination, or a captured operation names a stale schema generation. Refuse before database dispatch. The data tools also refuse a result past their 60,000-byte page, returning nothing: `row-too-large` (a first row alone does not fit; its id is named), `rows-too-large` (whole cells of several rows; each row's bytes are listed: ask for fewer), `cell-too-large` (one whole cell; no call can return it whole), `result-too-large` (a `distinct`, `aggregate` or schema result: narrow `where` or lower `limit`). Closed `reason`: `unknown-collection` · `unknown-field` · `invalid-value` · `invalid-option` · `invalid-filter` · `invalid-select` · `invalid-sort` · `invalid-pagination` · `stale-generation` · `row-too-large` · `rows-too-large` · `cell-too-large` · `result-too-large`. When an `unknown-field` `data` key is a to-one relationship's name, params carry `storedKey`, the key to send its value under (`customerId` for `customer`)",
    repairNotes: "`{operation,collection?,path,reason,storedKey?}`",
  },
  KST_EMPTY_INSERT: {
    fault: "user",
    fix: "Skip the `insert(table).values(...)` call when the row array is empty, for example behind `if (rows.length > 0)`.",
    repairId: "skip-empty-insert",
    meaning:
      "Native Drizzle insert has no rows — `insert(table).values([])` supplies an empty row list, which has no INSERT statement. Admission refuses an empty array literal; a computed array has no static length, so worker capture refuses an empty one at invocation as an operation-level user rejection before any database packet is sent, never as the `KST_SERVER_MODULE_UNAVAILABLE` transport fault.",
  },
  KST_BULK_CREATE_ROWS_INVALID: {
    fault: "user",
    fix: "Correct each row `errors` lists at its `index` as its nested diagnostic says, check rows `omitted` leaves out, then resend all rows in one `createMany` or `data_create` call.",
    repairId: "correct-create-rows",
    meaning:
      "Bulk create preflight rejected one or more rows. Every row is checked with the same capture and logical shape validation as `create` before dispatch; no rows are written. `errors` lists every invalid row in ascending zero-based input order, with the first single-create diagnostic (`KST_COLLECTION_OPERATION_INVALID` or `KST_REQUIRED_FIELD_MISSING`–`KST_UNKNOWN_FIELD`, fault `user`, message and optional repair). Database constraints retain their existing transaction rejection codes",
    repairNotes:
      '`{reason:"invalid-create-rows",collection,errors:[{index,diagnostic:{code,fault,message,repair?}}]}`',
  },
  KST_RELATION_NAME_AS_STORED_KEY: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Notice: a `data_create` row, or a `data_update` `data` or `where`, named a to-one relationship by its relation name (`customer`) instead of its stored key (`customerId`, the `key` `data_schema` lists). The tool read the value under the stored key, with the values as sent; every check ran on the stored key. It refuses nothing: the result, whatever its outcome, is that of the request read with the stored key. Send the stored key next time. Read this way only when the name is no stored key of the collection, its to-one relationship stores that key, the same object does not also name the stored key, and in `data` the value is null or a row id; in where, only for null, a row id, or {equals|not_equals|in|not_in|exists} over row ids, when the related collection has no field or relation of that operator's name. A to-one relation name in `data` not read this way refuses KST_COLLECTION_OPERATION_INVALID `unknown-field` with `storedKey`. Params `{tool,collection,keys:[{from,to,at}]}`; `tool` is the data tool, `at` the request parts (`data`, `where`) the name was read in",
  },
  KST_STANDALONE_BLOB_WRITE: {
    fault: "user",
    fix: "Omit the blob field from the write or set it to `null`, since the exported database has no blob storage.",
    repairId: "omit-standalone-blob-value",
    meaning:
      "Standalone blob write without storage — a collection write supplies a non-null blob value, or a native/raw database write violates a named `karst_blob_unavailable_*` constraint. The operation rolls back; exported databases have no valid blob inventory.",
    repairNotes: "`{collection?,field?,constraint?}`",
  },
  KST_STANDALONE_DATABASE_UNAVAILABLE: {
    fault: "user",
    fix: "Set `DATABASE_URL` in the standalone app's environment, then start it again.",
    repairId: "configure-standalone-database",
    meaning:
      "Standalone database unavailable — `DATABASE_URL` is absent when the explicit standalone connector binds the collection runtime. Every data operation refuses; no fallback database or implicit migration is opened.",
    repairNotes: '`{environment:"DATABASE_URL"}`',
  },
  KST_CLOUDFLARE_VITE_PLUGIN_MISSING: {
    fault: "user",
    fix: "Run the install command the message names in the exported app, then run the Cloudflare build again.",
    repairId: "install-cloudflare-vite-plugin",
    meaning:
      "An exported SQLite app's Cloudflare build (`vite build --mode cloudflare` or `vite dev --mode cloudflare`) found no `@cloudflare/vite-plugin`. The export does not depend on it, since it brings `wrangler` and `workerd`; the message names the install command for the app's package manager, which adds the plugin and its `wrangler` peer at pinned versions. Nothing is built.",
    repairNotes: "(message only; no params)",
  },
  KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE: {
    fault: "user",
    fix: 'Remove the `"use transaction"` directive the message names, so the function saves its writes when it returns, or build the app for Node.',
    repairId: "remove-transaction-directive",
    meaning:
      "An exported SQLite app's Cloudflare build met a server function or HTTP handler with a `\"use transaction\"` directive. A Cloudflare Worker cannot keep a database transaction open while a handler awaits: D1 has no interactive transaction and a Durable Object commits only synchronously, so on Cloudflare a handler saves its writes together when it returns. The message names the function and its file. Studio's Deploy refuses with it before any export, from the accepted revision's directives, and the tab build refuses it too; the Node build of the same app keeps the directive.",
    repairNotes: "(message only; no params)",
  },
  KST_CLOUDFLARE_BUILD_UNSUPPORTED: {
    fault: "user",
    fix: "Rewrite the form the message names in the file it names, or export the project with a SQLite database and follow the Cloudflare steps in its README with Node: the plugin install command, then `build:cloudflare` and `deploy:cloudflare`.",
    repairId: "rewrite-for-cloudflare-build",
    meaning:
      "Studio's Deploy could not build the app for Cloudflare: its build met a source form it cannot build. `form` names the form and `file` the file. Nothing is deployed. The exported app's own Cloudflare build (`vite build --mode cloudflare`) may still build it.",
    repairNotes: "`{form, file}`",
  },
  KST_CLOUDFLARE_BUILD_PACKAGE_UNAVAILABLE: {
    fault: "user",
    fix: "Export the project with a SQLite database and follow the Cloudflare steps in its README with Node: the export's install fetches the package, then run the plugin install command, `build:cloudflare` and `deploy:cloudflare`.",
    repairId: "deploy-with-node",
    meaning:
      "Studio's Deploy could not build the app for Cloudflare: the build reached a package of the export's lockfile that no source it reads holds (the export's own archives and the project's installed packages; in the browser runtime also the image's packages, natively the npm registry, which may also not answer, refuse, or send an archive that fails the lockfile's integrity or cannot be unpacked), or, in the browser runtime, a compiler (`@babel/core`, `@solidjs/babel-plugin`, `lightningcss`) at a version the image does not run. `package` and `version` name the lockfile's. Nothing is deployed.",
    repairNotes: "`{package, version}`",
  },
  KST_CLOUDFLARE_API_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Studio's Deploy stopped because Cloudflare's API refused a call or answered what the deploy cannot use. Closed `reason`: `refused` (an error answer; `status` and Cloudflare's `errors`, for example 7406 when the account already holds its one D1 database) · `malformed-response` (an answer without a field the deploy needs) · `unsupported-challenge` (a proof-of-work challenge outside what the solver takes) · `no-answer` (the request failed in the network). `call` names the call. Resources created before the call stay until the temporary account expires. Never carries the account's token.",
    repairNotes: "`{reason, call, status?, errors?}`",
  },
  KST_CLOUDFLARE_RELAY_LIMITED: {
    fault: "system",
    repairId: "retry-after",
    retry: true,
    meaning:
      "Studio's Deploy stopped because the page's HTTP relay answered 429: its rate rule (shared with model calls) refused the call `call` names. Wait a few seconds, then deploy again; the next deploy creates a new temporary account.",
    repairNotes: "`{call}`",
  },
  KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE: {
    fault: "system",
    repairId: "open-with-network-relay",
    meaning:
      "Studio's Deploy needs the page's network relay, since Cloudflare's API sends no CORS headers, and this browser runtime page has none. Deploy is disabled with this reason, and a deploy that finds no relay stops with it (`call` names the call). With `reason: \"worker-relay\"` the relay runs inside a Cloudflare Worker, and Cloudflare refused the temporary-account creation (its error 1017): `api.cloudflare.com` needs a relay outside Cloudflare, as karstbox's WISP relay. Open Karst where the page has a relay: karstbox, or local dogfood with `--http-relay`.",
    repairNotes: '`{call?, reason?: "worker-relay"}`',
  },
  KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED: {
    fault: "system",
    repairId: "retry-after",
    retry: true,
    meaning:
      "Studio's Deploy builds the current accepted revision with the `PUBLIC_` environment values the preview serves for it, since the export carries no `.env`, and the preview serves no release of that revision, or serves one whose values it does not know: none yet, an earlier one while the latest change is still being delivered or failed to deliver, or a historical revision the preview is showing. Deploy is unavailable with this reason, and a deploy that finds it before its export stops with it; nothing is built or deployed. Return the preview to the latest revision, or wait until it shows the latest change, then deploy again.",
  },
  KST_CLOUDFLARE_UPDATE_RESETS_DATA: {
    fault: "user",
    fix: "Confirm that the update may empty the deployed database, or deploy again for a new link.",
    repairId: "confirm-data-reset",
    meaning:
      "Studio's Update replaces a live Cloudflare deploy in place, and the project's database schema differs from the one the deployed database records, so its data cannot be kept. Without the person's confirmation nothing is changed (`uploaded` false). With `uploaded` true the new version is up and the old one applied its schema to the unused database during the switch; updating again with the confirmation empties it.",
    repairNotes: "`{uploaded}`",
  },
  KST_CLOUDFLARE_UPDATE_RESET_FAILED: {
    fault: "system",
    repairId: "retry-after",
    retry: true,
    meaning:
      "Studio's Update uploaded the new version and then could not check the deployed database or give it the new schema: Cloudflare refused or did not answer a call, and the database's record does not show the new schema. The old data is kept unless an unanswered call landed later. The running app may fail on its data until Update runs again.",
  },
  KST_CLOUDFLARE_UPDATE_UNAVAILABLE: {
    fault: "user",
    fix: "Deploy again; it makes a new app with its own link.",
    repairId: "deploy-new-app",
    meaning:
      "Studio's Update cannot replace this Cloudflare deploy in place: Cloudflare refused its account's token (the app was claimed, or the temporary account is gone), or the deployed Worker's database or Durable Object migration differs from what this Karst builds. The running app is unchanged.",
  },
  KST_CLOUDFLARE_DEPLOY_INTERRUPTED: {
    fault: "system",
    repairId: "retry-after",
    retry: true,
    meaning:
      "Studio's Deploy was interrupted: the project's service process ended before the deploy finished, so its outcome is unknown, and for a new deploy its account's token is gone. Deploy again, or update again after an update; an account the interrupted deploy created expires on its own.",
  },
  KST_READ_AFTER_UNSAVED_WRITE: {
    fault: "user",
    fix: "Read the collection before the request first writes it, or read a written row by its id with `findById`.",
    repairId: "read-before-writing",
    meaning:
      "Read of unsaved writes — on an export that saves a request's writes when it ends (Cloudflare), a read of a collection the request has written: `find`, `findOne`, `count`, `aggregate`, `distinct`, `updateMany` or `removeMany`, a `select` or `where` that crosses a relation into it, or an `update` or `remove` `where` or rule that the unsaved row alone cannot decide (only `equals` on a stored field can). The database has not seen the writes. `findById`, `update` and `remove` by id see them. Caught, earlier writes stay",
    repairNotes: "`{entity}`",
  },
  KST_SERVER_SUCCESSOR_BASIS_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Server successor predecessor mismatch — the interpreted server successor message was computed against a `basis` record that is not the record the receiving host runs (null when it runs none). Nothing is installed or activated; the host keeps serving its current image. `runningRecordId` names the host's actual record, so the issuer can resend the record and the units that record lacks. Closed `reason`: `application` (application server delivery in the activation payload) · `program` (a program server activation or in-place update: an activation's basis must be null or a record the host holds, and `runningRecordId` is the record it staged last; an update's basis must be the record the activation runs; neither refusal spends the activation id)",
    repairNotes: "`{reason,basis,runningRecordId}`",
  },
  KST_SERVER_STATE_RESET: {
    fault: "system",
    notice: true,
    repairId: "accept-server-state-reset",
    meaning:
      "Interpreted server state reset at publication — the host started a new Worker generation for the published image instead of updating the running server interpreter instance in place, so interpreted module state starts fresh; durable data is unaffected. Not a refusal: the publication succeeded and the receipt's executor disposition (`stateReset`) carries it. Closed `reason`: `drain-timeout` (interpreted calls on the predecessor did not settle within the target profile's activation deadline, or a relaxed HTTP response body still streams on it; the old generation keeps serving them with the old record while new calls run on the new generation) · `modules-changed` (a target module is not a root file of the target project; an added module initializes in the update and a dropped one retires at commit, so neither alone resets) · `module-statement-changed` (a module-level statement that is not a declaration changed) · `module-state-written` (a load-time write to kept module state would not replay in place: a module-level statement that is not a declaration reads a changed value, or a re-evaluated or removed declaration's initializer may write a kept `let`/`var`, object-valued `const`, class with static fields or Router value; a dropped module's statement that called host code at load, such as one starting a timer through an ESM helper, counts) · `class-changed` (a class declaration changed, was added or removed, a removed module declares a class, or a class's heritage or a static initializer reads a changed value; instances keep the prototype of the class that created them, so a class is never replaced in place) · `roster-changed` (the external roster, execution profile, a host binding or an installed host value changed; `detail` names which) · `strict-record` (the running or target record has a strict module, which has no in-place updater) · `alias-rebind-failed` (the predecessor generation stopped serving between preparation and apply) · `invocation-in-flight` (a call still ran on the instance when the update would apply; a host invariant failure) · `warmed-generation` (the image was materialized for warming or a pin policy, which never updates the running instance, and was then activated) · `generation-recycled` (the image's UI cannot share the predecessor's Worker) · `execution-image-changed` (the server execution `sei1` changed in more than the collection schema an in-place schema revision swaps, or a schema revision did not apply; `detail` names the schema revision's refusal when there is one) · `environment-changed` (the project environment changed, and the image's server code restarted on a new Worker that reads the new values).",
    repairNotes: "`{reason,previousRecordId,nextRecordId,detail}`",
  },
  KST_SERVER_MODULE_INIT_FAILED: {
    fault: "user",
    fix: "Fix the named server module's top-level code so it runs without throwing and finishes quickly, moving slow load-time work into functions called later.",
    repairId: "fix-server-initializer",
    meaning:
      "Interpreted server module initialization failed — re-evaluating the target record's changed declarations during an in-place update of the server interpreter instance, or initializing every module of a fresh instance, threw (`initialization-threw`, load-time work past the activation fuel KST_FUEL_EXHAUSTED included; `causeCode` is the thrown value's diagnostic code, absent for an uncoded authored throw), or an in-place update missed the profile's activation deadline (`deadline-exceeded`). An in-place update reverts every changed declaration; the publication fails and the predecessor image keeps serving with its record and module state, and calls held during the update run on it. A fresh instance installs nothing; the delivery is held with this diagnostic and repair, and the previous revision keeps serving. A target that fails to install (decode, host qualification), a system-fault throw (on either path) and a fresh instance's missed deadline report their own codes instead.",
    repairNotes: "`{reason,recordId,causeCode?}`",
  },
  KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: {
    fault: "user",
    fix: "Return `reload(...)` or `respond(value)`, or throw `redirect(path)`, only from a server action, with no header but `revalidate` and no other `Response`.",
    repairId: "use-supported-response-helper",
    meaning:
      "Unsupported server action response — a native server call produced a `@solidjs/web` response value Karst does not carry. Karst carries exactly a server action that returns `reload(...)` (unit result) or `respond(value, ...)` (data result) with status 200 and no header other than `X-Revalidate` (and `respond`'s JSON `Content-Type`), or that throws `redirect(...)`: its writes roll back, the redirect commits as the unit-result outcome, and the client navigates as upstream's does. The `revalidate` selection and redirect are recorded with the committed result. Closed `reason`: `thrown` (a thrown helper value or `Response` other than a redirect status 301, 302, 303, 307 or 308 with a `Location`) · `unsupported-response` (a returned `redirect`, other `Response`, other status, a `reload` body, another header, a helper or `Response` as `respond`'s value, a thrown redirect with another header or a non-http(s) target, or a selection or `Location` the host cannot emit as an HTTP header value: over 4096 characters, or holding a character outside tab, `\\x20`–`\\x7e` and `\\x80`–`\\xff`) · `outside-action` (a helper result or thrown redirect from a query or an invocation that carries no response). Compiled and relaxed-interpreted executors raise the same code; the attempt rolls back and no write commits.",
    repairNotes: "`{reason}`",
  },
  KST_HTTP_ROUTE_NOT_FOUND: {
    fault: "user",
    fix: "Request a path and method a route file serves, or export that method's handler from the route file for the path; a `page` reason is the page fall-through and needs no fix.",
    repairId: "http-route-not-found",
    meaning:
      'No HTTP entry serves the request — the selected image has a route directory and its method table has no entry for the request path (`reason: "no-route"`), or the path has entries but none for the method (`reason: "method"`; `HEAD` falls back to `GET`), or, under file pages, a `GET` handler in a route file that is also a page returned `undefined` (`reason: "page"`; the handler\'s transaction commits first). Status 404, for every method including `POST`. A `page` answer carries the private `x-karst-http-page-fall-through` header; the project gateway replaces it with the document, as upstream `createAPIHandler` calls `next()` to render the page. Two unmatched paths continue instead: a `GET`/`HEAD` page navigation gets the document, and a `POST` that names one of the image\'s artifact routes reaches the server-route ladder.',
    repairNotes: "`{method,path,reason}`",
  },
  KST_HTTP_BODY_TOO_LARGE: {
    fault: "user",
    fix: "Send a request body under `limitBytes` bytes to the HTTP entry, splitting larger payloads across requests or sending files through storage uploads.",
    repairId: "http-body-too-large",
    meaning:
      "HTTP entry request body exceeds the buffered body limit (8 MiB) — the host buffers a handler's request body before the handler runs; a larger body is refused with status 413 and the handler never runs.",
    repairNotes: "`{limitBytes}`",
  },
  KST_HTTP_RESPONSE_MISSING: {
    fault: "user",
    fix: "Return a `Response`, a string or another value from a handler for a method other than `GET` and `HEAD` on every code path instead of `undefined`.",
    repairId: "http-response-missing",
    meaning:
      "HTTP handler returned no response — a handler for a method other than `GET` and `HEAD` returned `undefined`. A `GET` or `HEAD` handler that returns `undefined` answers 404 with no body, as upstream does, or falls through to its own file's page (KST_HTTP_ROUTE_NOT_FOUND `page`). Status 500; the handler's transaction rolls back.",
    repairNotes: "`{method,path,file,export}`",
  },
  KST_CAPABILITY_USED_AFTER_RETURN: {
    fault: "user",
    fix: "Await every database call before the handler or server function returns, and use no Karst capability in code that runs after it returns, such as a streamed body.",
    repairId: "http-capability-lifetime",
    meaning:
      "An HTTP handler or server function used a Karst capability after it returned, or returned with a database call it did not await — its capability scope ends when it returns. Database work still running at the return finishes, then the request fails with status 500 and its transaction rolls back, reads included. A call sent after the return cannot join. One made by a body read that settles in the turn the handler returned (the reads the head waits for) fails the request with status 500 and rolls its transaction back. One made by a later read, after the head was sent, cuts the connection; the transaction already committed and stays committed, and the host records the code with the request and image. One in code the response does not depend on rejects in that code (KST_CAPABILITY_USED_OUTSIDE_REQUEST). An immediate handler (`\"use autocommit\"`) has no transaction to roll back: its failed request keeps earlier operations' writes, and the unawaited call's writes may have saved.",
    repairNotes: "`{method,path,file,export}` for an HTTP handler; empty for a server function",
  },
  KST_HTTP_HANDLER_SUPERSEDED: {
    fault: "system",
    repairId: "retry-http-request",
    meaning:
      "HTTP entry superseded before it ran — the host matched the request under a relaxed-interpreted entry, and an in-place update of the server interpreter instance replaced that entry's authority (its capability imports or effects, which the host's transaction and capability checks read from the matched entry), or a re-import or schema revision changed the entry's contract or swapped the collection schema, before the call ran. Nothing ran and nothing committed. Status 503; a retry matches the current method table.",
    repairNotes: "`{method,path}`",
  },
  KST_HTTP_STREAM_FAILED: {
    fault: "user",
    fix: "Make the handler's response body stream emit only `Uint8Array` chunks and handle its source's errors, since a failure after the head cuts the response.",
    repairId: "http-stream-failed",
    meaning:
      "HTTP response body failed after its head was sent — the handler's response stream errored (`source-failed`) or produced a chunk that is not a `Uint8Array` (`not-bytes`). Before the head, a chunk that is not a `Uint8Array` answers status 500 and rolls the transaction back, and a stream error fails the request as a throwing handler does. After the head the host cuts the connection, and the transaction already committed and stays committed: a cut response proves no rollback. The host records the code with the request and image, never body bytes.",
    repairNotes: "`{method,path,file,export,reason}` (`reason`: `source-failed` \\",
  },
  KST_REQUEST_TRANSACTION_ABORTED: {
    fault: "user",
    fix: "Fix the failing raw `drizzle` statement, or wrap it in `transaction` from `karst/db` and catch the failure outside that call, so only its writes roll back.",
    repairId: "isolate-failed-statement",
    meaning:
      "Request transaction aborted — a database statement of a server function or HTTP handler failed outside a collection operation's savepoint (raw SQL through `drizzle`), the code caught the failure and returned, and PostgreSQL discarded every write of the request. The commit refuses instead of reporting success; a caught collection refusal leaves earlier writes intact, since each collection operation runs under its own savepoint. Status 500 before the response head. Emitted by the native export's request scope; the Karst host's request transaction uses the same code. A SQLite project has no `drizzle`, and a failed statement there leaves its transaction usable, so this does not arise on one.",
    repairNotes: "`{method?,path?}` (HTTP handlers carry `method` and `path`)",
  },
  KST_DRIZZLE_TRANSACTION_UNAVAILABLE: {
    fault: "user",
    fix: "Replace the `drizzle.transaction(...)` call with `transaction` from `karst/db` to group the writes.",
    repairId: "remove-request-transaction",
    meaning:
      "`drizzle.transaction` is unavailable on a request's database. To group writes, use `transaction` from `karst/db`. A Karst server function or HTTP handler refuses the call; an exported one also refuses a client checked out of the pool inside its request scope. Nothing the refused call would run runs, and an uncaught refusal fails the request as any throw does.",
    repairNotes: "`{}`",
  },
  KST_DRIZZLE_FORM_UNSUPPORTED: {
    fault: "user",
    fix: "Rewrite the `drizzle` query at `member` in a form Karst runs, such as running a subquery first and passing its rows, or use collection operations from `karst/db`.",
    repairId: "rewrite-sql-to-collections",
    meaning:
      "A `drizzle` form a request's database does not run. Refused in the server function before any statement is sent. Params `{member, reason}`: `member` names the builder member, root member (`$count`, `batch`), relational path (`query.Task.findMany`) or `subquery`. Closed `reason`: `unsupported-member` — outside the builders and members Karst runs (the root runs `select`, `selectDistinct`, `selectDistinctOn`, `insert`, `update`, `delete`, `execute`, `$with` and `with`; `with(...)` runs only selects; a prepared query only `execute`; `db.query` has no relations schema) · `subquery` — a query builder used inside another query (`inArray`, `exists`, a select field, `union`); run it first and pass its rows · `write-modifier` — `onConflictDoUpdate`, or `from`, `using`, `onConflictDoNothing`, `limit` or `orderBy` on a write; a write takes `values`, `set`, `where` on the row id and `returning` · `prepare-write` — `prepare` on a write · `insert-select` — `insert(...).select(...)`; insert rows through `values` · `builder-reused` — a second step on a builder that already took one; build a new query · `callback` — a function argument (`where((t) => …)`, `orderBy(fn)`); pass columns and values · `returning-columns` — `returning` with a `sql` value or another table's column · `cte` — `$with(alias).as(...)` given a write or used builder, or `with(...)` given something other than such a CTE. Rewrite the query in a form Karst runs, or with collection operations from `karst/db`",
    repairNotes: "`{member, reason}`",
  },
  KST_SERVED_IMAGE_IDENTITY_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Served-image directory disagrees with its identity — the bytes under images/<id>/ do not recompute to <id> (torn write or tamper); nothing under that v is written or flipped. Params {tenantId, v, imageId, recomputed}",
    repairNotes: "`{tenantId, v, imageId}`",
  },
  KST_SERVED_IMAGE_IDENTITY_UNREADABLE: {
    fault: "system",
    repairId: "republish-version",
    meaning:
      'Served-image identity unreadable — `reason: "record-mismatch"` (the IMAGE pointer, full recorded manifest including declared emitter/loader compatibility ABI, and reconstructed artifact bytes disagree) or `"identity-inputs-missing"` (a publish offered without an emitter identity, or a new-layout image whose manifest lacks it). Nothing is served under that v until republished',
    repairNotes: "`{tenantId, v, reason}`",
  },

  // Shape layer
  KST_REQUIRED_FIELD_MISSING: {
    fault: "user",
    fix: "Include a value for the required field named in `field` in the `insert` values.",
    repairId: "correct-write-value",
    meaning:
      "Required field missing — a non-optional declared field is absent from the write values at `insert` (the validator owns required-ness; DDL NOT NULL only guards `id`)",
    repairNotes:
      "`{entity,field,detail}`; `detail` is the shape message, which follows the code in the message",
  },
  KST_ENUM_VALUE_INVALID: {
    fault: "user",
    fix: "Write a value that is one of the members the field's `enum(...)` declaration lists.",
    repairId: "correct-write-value",
    meaning: "Enum-member violation — a value is not a declared member of an `enum(...)` field",
    repairNotes:
      "`{entity,field,detail}`; `detail` is the shape message, which follows the code in the message",
  },
  KST_FIELD_TYPE_MISMATCH: {
    fault: "user",
    fix: "Pass a value of the declared kind for the field named in `field`, such as a string, finite number, valid `Date`, or the referenced row's uuid.",
    repairId: "correct-write-value",
    meaning: "Type mismatch — a value's runtime type disagrees with the field's declared kind",
    repairNotes:
      "`{entity,field,detail}`; `detail` is the shape message, which follows the code in the message",
  },
  KST_RESERVED_FIELD_WRITTEN: {
    fault: "user",
    fix: "Remove `id` and every `_`-prefixed key from the write values, since Karst sets them.",
    repairId: "correct-write-value",
    meaning:
      "Reserved-name in write values — the values carry `id` or another `_`-prefixed platform column the author may not set",
    repairNotes:
      "`{entity,field,detail}`; `detail` is the shape message, which follows the code in the message",
  },
  KST_UNKNOWN_FIELD: {
    fault: "user",
    fix: "Remove the key named in `field` from the write values, or correct it to a field the collection declares.",
    repairId: "correct-write-value",
    meaning: "Unknown field — the write values name a field absent from the entity declaration",
    repairNotes:
      "`{entity,field,detail}`; `detail` is the shape message, which follows the code in the message",
  },
  KST_UNIQUE_FIELD_CONFLICT: {
    fault: "user",
    fix: "Write a value of `field` that no other `entity` row holds, then retry the write.",
    repairId: "deduplicate-values-and-retry",
    meaning:
      "Declared unique-field collision. In Karst a structured `23505` must name an exact constraint-roster row of kind `unique`; a primary-key row, an unknown constraint or a kind mismatch is KST_DATABASE_EXECUTION_FAILED, and provider prose is never parsed. SQLite names no constraint, so on a SQLite project a check inside the write's transaction finds the collision first and a miss is KST_DATABASE_EXECUTION_FAILED. An exported app codes a violation by the export's derived constraint name (Postgres) or SQLite's `UNIQUE constraint failed: table.column` message; a save-at-end export also checks at the operation, and a collision found only at commit fails the request",
    repairNotes: "`{entity, field}`",
  },
  KST_REFERENCE_CONSTRAINT_VIOLATED: {
    fault: "user",
    fix: "Set the reference `field` to the id of an existing `targetEntity` row, or before deleting the target remove or repoint the rows that still reference it, then retry.",
    repairId: "resolve-reference-constraint",
    meaning:
      'Referential constraint rejection: a write names a missing target (`reason:"missing-target"`), or a delete is refused by `ON DELETE RESTRICT` (`reason:"restrict-delete"`); params name `sourceEntity`, `field`, `targetEntity` and `targetId`. In Karst a structured SQLSTATE `23001` or `23503` must name an exact roster row of kind `reference` with trusted operation context, otherwise KST_DATABASE_EXECUTION_FAILED (or KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE for a retained reference); provider prose is never parsed, and on SQLite a check inside the write\'s transaction finds it first. An exported app codes a foreign-key failure by SQLSTATE or SQLite\'s message, with the params it can identify; a save-at-end export also checks at the operation, and a failure found only at commit carries none',
    repairNotes: '`{reason:"missing-target"',
  },
  KST_DATABASE_EXECUTION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Shape execution/composition system fault: write context, safe-form execution, blob-guard convergence, or physical-database execution cannot proceed safely. The executor refuses stale, inconsistent, or unauthorized data without inventing a row or falling back.",
    repairNotes: "`{component, phase?, entity?, field?}` (typed alternatives below)",
  },
  KST_EXISTING_ROWS_VIOLATE_SHAPE: {
    fault: "user",
    fix: "Fix the violating rows with `data_update` or `data_remove`, or declare the field optional, defaulted, non-unique or with its enum members kept, then retry.",
    repairId: "resolve-shape-row-violations",
    meaning:
      "Shape transition refused because existing rows violate a target rule. Activation checks the rows of every entity whose target makes a field required where it was not, newly unique, or drops enum members, including a retained field that the target declares again. A required field with a declared default first fills its NULLs with that default; a required field without one refuses when any row holds NULL. A default filled into a unique field is counted for duplicates before the fill, as if the NULLs already held it. Checks run inside the activation transaction; a refusal rolls back that transaction, including any fill and acceptance row, so schema, rows, the shape registry and the retained registry stay unchanged. `constraint` is `not-null`, `unique` (duplicate values) or `enum` (`values` lists the removed members); `rows` is the decimal count of violating rows. Repair the rows, or declare the field optional, defaulted, non-unique, or with the members kept, and retry",
    repairNotes: "`{entity, field, constraint, rows, values?:string[]}`",
  },
  KST_SHAPE_RENAMES_INVALID: {
    fault: "user",
    fix: "Correct or drop the rename the `rename` param names in `fieldRenames` or `entityRenames` on `apply_patch` or `accept_draft`, so `from` is the old name and `to` the new one.",
    repairId: "fix-shape-rename-declaration",
    meaning:
      'Declared renames (`fieldRenames` `{entity,from,to}` and `entityRenames` `{from,to}` on `apply_patch` or `accept_draft`) are malformed or do not fit the transition. A field rename names its collection by the target name. Each list is non-empty, with exact keys, non-empty names, and one rename per `from` and per `to`. `from` must be declared before the transition or retained, absent from the target; `to` must be declared by the target and not declared before; a field rename keeps the field kind and reference target (a reference to a renamed entity counts as the same target); an entity rename may not take the name or table of another retained entity. Refused before any DDL. `reason` is one of `malformed`, `duplicate-from`, `duplicate-to`, `missing-entity`, `missing-from`, `from-still-present`, `missing-to`, `to-already-existed`, `to-retained`, `type-mismatch`; `rename` is the refused rename when one is identified, as `{kind:"entity",from,to}` or `{kind:"field",entity,from,to}`. Correct or drop that rename',
    repairNotes: "`{reason, rename?}`",
  },
  KST_FIELD_TYPE_CHANGE_UNSUPPORTED: {
    fault: "user",
    fix: "Keep the field as declared and add the new type as an optional (or defaulted) field under a new name; once that save is live, copy each record's value into it with `data_update`, move reads, writes and bindings to it, and optionally remove the old field later.",
    repairId: "replace-value-mapping-with-parallel-field",
    meaning:
      "Shape transition refused because a declared field changes type or reference target (`retype-field`, `ref-retarget`) after any performable declared-rename steer has been offered first. A save maps no values, so activation and restore admission refuse it before any DDL. Add the desired declaration as a parallel field under a new name (optional or defaulted when required), copy each record's value into it with `data_update` once that save is live, rewrite reads/writes/bindings, then optionally remove the old declaration in a later version; the old column remains as a retained field. The repair's `valuePolicy` says the transition itself maps no value. Whole-app destroy is recorded only as an operator escape and loses every entity's local data",
    repairNotes: "`{entity, changes:[{kind,field?",
  },
  KST_DATABASE_IDENTIFIER_INVALID: {
    fault: "user",
    fix: "Rename the collection or field `owners` names to a distinct name of at most 63 bytes, with no backtick or `sqlite_`/`karst_` prefix, or point the reference at a declared collection.",
    repairId: "fix-entity-decl",
    meaning:
      "Canonical physical projection refused before Drizzle generation or execution. An authored entity, field, index or constraint name exceeds PostgreSQL's 63-byte UTF-8 identifier limit, two final names collide in their actual PostgreSQL catalog namespace (including the shared relation/index namespace), a name on a SQLite project cannot be held there (equal to another under ASCII case, including a template fill's new collection named like an existing one, holding a backtick or NUL, or a table or index under `sqlite_`, `karst_` or `__new_`), or a canonical `reference` targets an undeclared entity. Identifier failures report the exact final kind/name/namespace and the logical declaration owners; dangling references report the source entity, field and target. No truncated identifier, partial schema or fallback target is emitted",
    repairNotes:
      '`{reason:"physical-identifier",finalKind,finalName,namespace,owners:[{owner,entity?,field?}]}` · `fix-entity-decl` `{reason:"dangling-ref",entity,field,target}`',
  },
  KST_WRITE_TARGET_STALE: {
    fault: "user",
    fix: "Re-read the row by its `id`, then retry the update or delete only if the row still exists and still matches the write's guard.",
    repairId: "refresh-row-and-retry",
    meaning:
      "Application update or delete target is absent, or a guarded write's guard no longer matches it — the exact image-bound writer affected zero rows after the target id passed validation. One statement cannot tell a missing row from one that stopped matching, and the repair is the same. This is an ordinary stale/missing row result, not a referential constraint rejection. Uncaught, the transaction rolls back before request, storage, or change-fact attachment; caught, earlier writes are kept",
    repairNotes: "`{op,entity,id}`",
  },
  KST_COLLECTION_DECLARATIONS_INVALID: {
    fault: "user",
    fix: "Fix the `collection()` declaration as `reason` says: rename the duplicate or colliding name, point the relationship or join at a declared target, pass literal `title` and `access` options, or fix the date field's `stampWhen`.",
    repairId: "fix-collection-decl",
    meaning:
      "Invalid collection declaration graph — duplicate collection names, missing relationship targets, invalid reverse-join sources or back-references, reverse-one joins over non-unique references, generated ID-field collisions, an invalid collection title, an invalid enum `colors` map, or an invalid date `stampWhen`. The complete declaration roster refuses before projection or type generation; the declaration decoder refuses options, titles, enum colors and stamps at normalization, and a collection preset's template fill reports its refusal with the same reason and repair. Closed `reason`: `duplicate-collection` · `missing-target` · `invalid-join-source` · `invalid-back-reference` · `nonunique-reverse-one` · `generated-field-collision` · `invalid-options` (the options argument is not a plain object literal of named properties `title` and `access`) · `non-literal-title` (`title` is not a string literal) · `unknown-title-field` (the title names no authored field; `field` is the title) · `non-scalar-title` (the title names a relationship, join, json or blob field; `field` is the title, and the declaration decoder's message names the declared fields a title can name) · `invalid-enum-colors` (an enum field's `colors` is not an object from its listed values to tag palette hues; `field` is the enum field) · `invalid-stamp` (a date field's `stampWhen` is neither `\"create\"` nor one entry naming another enum, boolean or text field and a value that field holds, or the date is `required` or has a `default`; `field` is the date field)",
    repairNotes: "`{reason,collection,field?,target?}`",
  },
  KST_RETAINED_FIELD_COLLISION: {
    fault: "user",
    fix: "Declare the field with the retained column's type to get its values back, or give the field another name.",
    repairId: "resolve-retained-field-collision",
    meaning:
      "A declared field reuses the name of a retained field whose column holds another type or reference target, or a declared field rename renames onto the name a retained column holds. A removed field keeps its column and values as a retained field; declaring the name again reuses that column, so the declared type must equal the retained one (`kind`, and `entity` for references), and a rename onto it would need the column's name. Refused before any DDL. Declare the field with the retained type to get its values back, or choose another name; the retained column stays until `karst db cleanup` drops it",
    repairNotes: "`{entity, field, retainedType, declaredType}`",
  },
  KST_SHAPE_CHANGED_DURING_WRITE: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "An application write refused because activation changed the shape of an entity it writes after the writing image was bound. An image keeps serving while its successor activates; a write from it could store a value the new shape forbids, such as NULL in a field that became required or a removed enum member. Each application write transaction first holds every image entity's shape lock shared and compares the current shape registry with the image's shapes; an entity activation retained (its declaration was removed) or renamed (its registry history moved to the new name) counts as changed. Activation holds the same locks exclusively, including those of entities it retains or rebinds, so a write either commits before activation checks the rows or refuses here. Nothing is written. A read from such an image refuses the same way when it names a table or column that activation has since renamed or dropped (PostgreSQL 42P01/42703): an image reads only its own canonical projection, so the missing name means the image is superseded. A row read names its `entity`; a module query, which may read several entities, names none. Retry the request; it runs on the current image. Only hosts whose boot runs shape activation check",
    repairNotes: '`{reason:"shape-superseded", entity?}`',
  },
  KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE: {
    fault: "user",
    fix: "Declare the retained field or entity again and clear or change the values that reference the row, or request `cleanup_database` for the retained data, then retry the delete.",
    repairId: "resolve-retained-reference",
    meaning:
      'Deleting a row refused because a retained reference still names it: a retained reference field of a declared entity (`retained:"field"`), a reference field of a retained entity\'s declaration (`retained:"entity"`, an entity whose declaration was removed), or a retained reference field of a retained entity (`retained:"entity-and-field"`). A removed reference field keeps its column, values and reference constraint, and a removed entity keeps its table, rows and constraints, so their values stay correct if they are declared again; the constraint refuses deleting a row they reference. The constraint is resolved by its exact projected name against the retained registry. Nothing is deleted. Repair by `retained`: `field` — drop the retained column with `karst db cleanup`, or declare the field again and clear or change its values; `entity` — declare the entity again and clear or change the field\'s values; `entity-and-field` — declare the entity again with the field and clear or change its values. `karst db cleanup` also drops a retained entity with its table, rows and retained fields, once no table outside the cleanup references it. Then retry',
    repairNotes: '`{entity, field, targetEntity, targetId, retained:"field"',
  },
  KST_ENTITY_NAME_CASE_CHANGE: {
    fault: "user",
    fix: "Declare the case change as an `entityRenames` entry `{from, to}` on the save, or keep the collection's existing name.",
    repairId: "restore-entity-name",
    meaning:
      "An entity declaration changes only the letter case of an entity's name (`Todo` to `todo`) and the transition does not declare that entity rename. Both names map to one table, but the shape registry, retained fields and change records are keyed by the exact name, and two entities cannot share the table, so the change is a rename or nothing. Refused before any DDL. Declare the rename (an `entityRenames` entry `{from,to}` on the save) or keep the existing name",
    repairNotes: "`{entity, declaredName}`",
  },
  KST_SHAPE_ROW_RULE_INVALID: {
    fault: "user",
    fix: "Ask the person to confirm again with one option per misfit from the reassessed change, or change the `collection()` declaration so no rows misfit.",
    repairId: "resolve-shape-row-rule",
    meaning:
      "A confirmed row rule cannot be applied. A rule resolves one misfit of a shape transition: a removed enum value rows hold (`map-value`, `delete-rows`, and for a multiple enum `remove-value`, which drops the value from each set), NULLs in a field that becomes required without a default (`set-value`, `delete-rows`), duplicates under a new `unique` (`keep-one`: the lowest id of each value stays) a retained column a declared field of another type collides with (`delete-retained-column`), or, under `data.database.removedData: \"delete\"`, the stored values of a removed field or the rows of a removed entity (`delete-removed`: activation marks the retained storage and the cleanup owner drops it after the predecessor drains). `reason`: `malformed` — the rule list is not a non-empty array of exact rule records sorted by misfit id with one rule per misfit, a rule names no well-formed misfit id, or a misfit names text that is not well-formed Unicode; `invalid-option` — the action or value is not an option of the misfit (an action of another misfit kind, a `map-value` target the enum does not allow, a `set-value` value that does not validate as the field's value); `unknown-misfit` — admission received a rule for a misfit the assessment does not list (activation skips such a rule: the rows no longer need it); `delete-blocked` — `delete-rows` or `keep-one` would delete rows that declared or retained reference fields still name, listed in `blockedBy` as `{entity, field, rows}`; `creates-duplicates` — `map-value` or `set-value` writes one value of a unique field into several rows, or into a row while another row holds it; `empties-required` — `remove-value` would leave a required multiple enum without a value, in the rows the misfit's `emptying` counts; `confirmation-too-large` — admission found more misfits, options or value text than one confirmation lists (256 misfits, 1,024 options each, 1,024 bytes per value), or more rename questions than one confirmation lists (256 questions, within the confirmation's byte bound), so it asks no question it cannot carry. Refusal rolls back the activation transaction, including any rule already applied in it, so schema, rows and registries stay unchanged. `malformed` is permanent for the same rules; the other reasons depend on rows. Reassess the transition and confirm options it offers",
    repairNotes: '`{reason:"malformed"',
  },
  KST_RENAME_ANSWERS_INVALID: {
    fault: "user",
    fix: "Answer each listed question in `renames` with `unrelated` or one offered name, using each name for one question only, or declare the rename with `fieldRenames` or `entityRenames`.",
    repairId: "answer-shape-rename-questions",
    meaning:
      "Answers to rename questions cannot be taken. A rename question asks whether a field or entity the prior declared and the target removes is a rename of one the target adds; an answer renames to one offered name or says `unrelated`. `reason`: `duplicate-to` — two answers rename onto one name, or an answer renames onto a name a declared or composed rename already takes (`questions` names the answers, `to` the name); `invalid-option` — the answer is not one of its question's options (`question`, `to`); `unanswered-rename-questions` — a save with no channel for answers (an editor or workspace save, a save through the invocation engine, or a start's upgrade or a held start's repair save, which offer only `separate-saves`) leaves questions open, so it is refused at preparation rather than served with the new name empty (`questions` names them; `ways` lists how to make the change instead: `agent-declares-renames`, the project agent declares or answers it, and `separate-saves`, remove the old name in one save and add the new one in the next, which is unrelated); `composed-rename-dropped` — a warning, not a refusal: a restore composed a rename from crossed records that does not fit the target and the current database, so it is not taken (`rename`, `because` the KST_SHAPE_RENAMES_INVALID reason, `keptAs` `{entity, field?}` where the values stay retained); the restore is accepted and the warning is on its result and in the activity log. Answers to questions not listed are ignored, so they never count toward `duplicate-to`. Nothing is taken on a refusal: admission asks the same questions again beside this diagnostic, or the restore refuses until it is resubmitted. Choose each name for one question only, from the listed options",
    repairNotes: '`{reason:"duplicate-to"',
  },
  KST_DRIZZLE_ON_SQLITE_AT_RUNTIME: {
    fault: "user",
    fix: "Rewrite the `drizzle` code as collection operations from `karst/db`, or ask the user to set `data.database.kind` to `pglite` and restart Karst.",
    repairId: "use-collections-not-drizzle",
    meaning:
      '`drizzle` read at run time on a SQLite project. Project admission refuses a named import of it (KST_SQL_ON_SQLITE_PROJECT), so this is the path through `import * as db from "karst/db"`, in either executor, or a dynamic `import()` in an ESM module. The Worker\'s `drizzle` is a Postgres query builder, so every member refuses. Rewrite the code to collection operations from `karst/db`, or ask the user to set `data.database.kind` to `pglite` and restart Karst. Params `{setting}`: the configuration key that selects the database',
    repairNotes: "`{setting}`",
  },
  KST_COMMIT_MODE_CONFLICT: {
    fault: "user",
    fix: "Give caller and callee the same commit mode, bind an inline server function to a top-level `const`, or call the immediate server function outside the `transaction`.",
    repairId: "fix-commit-directive",
    meaning:
      'Two commit modes meet across a direct call. `reason`: `immediate-inside-transaction` — at run time, a server function that writes and is immediate was called inside a transaction: a `"use transaction"` caller, or a `transaction` callback from `karst/db`. The transaction\'s rollback would undo writes the function keeps, so the call refuses and writes nothing. `interpreted-direct-call` — at publish, an interpreted server function that writes is called directly from code in a different commit mode, or as an immediate function from code that uses `transaction`; an interpreted direct call cannot change its mode. `nested-inline` — at publish, server code holds an inline server function that writes in a different commit mode, or an immediate one from code that uses `transaction`, and no top-level `const` binds it, such as one declared inside another function; it runs as a plain closure and cannot change its mode. Give caller and callee the same mode, or call the immediate function outside the transaction',
    repairNotes: "`{reason, module?, callee?}`",
  },
  KST_TRANSACTION_WORK_OUTLIVED_CALLBACK: {
    fault: "user",
    fix: "Await every database call inside the `transaction` callback, and await the `transaction` call itself.",
    repairId: "keep-work-inside-transaction",
    meaning:
      "Database work outlived its `transaction` callback from `karst/db`. `reason`: `used-after-callback` — work started inside the callback reached the database after the callback ended, through a timer, an unawaited promise or a retained function; it refuses and writes nothing. `operation-still-running` — the callback returned while an operation it started was still running; the work finishes, then the transaction rolls back and `transaction` rejects with this code. `open-at-return` — the invocation's answer reached the host with a `transaction` still open; it rolls back and the request fails. An unawaited `transaction` normally finishes first and is KST_CAPABILITY_USED_AFTER_RETURN, where an immediate handler's commit stays. Await every database call inside the callback and await `transaction` itself",
    repairNotes: "`{reason}`",
  },
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "check-kept-writes",
    meaning:
      "An immediate server function ended with no recorded answer, and a repeated submission in the same session found nothing running it, for example because the database failed as the answer was being recorded. Some of its writes may have saved, and it does not run again. Read the data before repeating the work; a write the earlier run already sent can still land. After a host restart the session is new, so a repeated submission does not reach this code: it is refused, nothing runs, and the submission stays `outcome-unknown`",
    repairNotes: "`{invocationId, fence}`",
  },
  KST_STRICT_MODULE_IMPORTS_TRANSACTION: {
    fault: "user",
    fix: 'Remove `"use strict-profile"` from the module, or add `"use relaxed"` when the project or program profile is strict, or move the `transaction` call to a module that is not strict.',
    repairId: "remove-strict-transaction",
    meaning:
      'A module under `"use strict-profile"` imports `transaction` from `karst/db`. Strict interpreted code crosses only data, so its callback cannot reach the host. Nothing is published. Remove the strict directive from the module, or move the grouped writes to a module that is not strict',
    repairNotes: "`{module}`",
  },
  KST_SQLITE_FILE_REFUSED: {
    fault: "system",
    repairId: "replace-sqlite-database-file",
    meaning:
      "A host refused to open a SQLite database file, and changed nothing in it. Closed `reason`: `foreign` (the file is not SQLite, or its `application_id` is not Karst's, or it holds tables and no identity) · `other-project` (the file belongs to another Karst project, by the project instance id it recorded when first claimed) · `format` (a Karst database of a `user_version` this host does not read; nothing migrates) · `absent` (the file is gone from a project that has served from it; starting empty would hide lost data). A browser host has no file path: its database is a logical store in OPFS at `/data.sqlite`, recorded in the browser registry. A project that has served cannot simply move its database away: on a native host restore this project's file, or reset the project, which deletes it; in the browser the repair is Reset, which clears the store and its registry record together (a lost store cannot be restored). The database file is at fault, not the project source: only the user can restore it or reset the project. Params `{path,reason}`",
    repairNotes: "`{path,reason}`",
  },
  KST_DATABASE_KIND_CHANGED: {
    fault: "user",
    fix: "Ask the user to set `data.database.kind` in `karst.config.json` back to the `retained` kind and restart Karst to read the old data, or carry on with the empty database.",
    repairId: "restore-database-kind",
    meaning:
      "A start found no database of the configured `data.database.kind` and another kind's database retained in the project. Changing kind copies no data, so the app comes up empty while the old data stays unchanged. This is a notice for that service's lifetime and serving continues: set the kind back to read the old data, or carry on with the empty database. Params `{configured,retained}`",
    repairNotes: "`{configured,retained}`",
  },
  KST_DATA_TOOL_APP_UNAVAILABLE: {
    fault: "user",
    fix: "Wait for the saved revision's delivery to finish, or save source that declares the collection, then retry the data tool call.",
    repairId: "retry-after",
    meaning:
      "A data tool found no application to read or write rows through, and read or wrote nothing. Closed `reason`: `revision-not-active` (the saved revision is not the active one yet, for example while its delivery runs; retry after it is delivered) · `no-application` (no accepted revision runs, or this session serves no application database; save source that declares the collection, then retry). Params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_DATA_CREATE_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "`data_create` ended on a system fault after its write began, so whether its rows were saved is not proved. Check with `data_find` before retrying: a repeat after a commit adds the rows again. Closed `reason`: `commit-unproved`. Params `{reason,collection}`",
    repairNotes: "`{reason,collection}`",
  },
  KST_PREVIEW_BLOCKS_DATA_ACCESS: {
    fault: "user",
    fix: "Wait a few seconds for the preview or environment apply to end, then retry the request or program call.",
    repairId: "retry-after",
    meaning:
      'A request was refused because a preview of an unsaved change to the app is in progress. While a server preview is applied, an action, HTTP handler, module route, server function or immediate entry refuses at its first use of project data (a read included) or a storage write, before any statement, and a program call, activation or update refuses too. While a page shows a partial component preview (a component still being written), a server function or HTTP handler (not GET or HEAD) it calls refuses before it runs, `use: "write"`, unless effects analysis shows it writes nothing but module state and grants no upload, and a program entry call refuses `use: "program"`. Nothing was written. Queries are not refused: they read the previewed shape, as does a server function whose effects analysis shows it reads project data, writes nothing but module state and grants no upload, with effects analysis on. Writes that do not come from the app\'s code still go through (the agent\'s and Studio\'s data tools, an upload completing on a grant minted before the preview). Closed `use`: `read` (a collection read, a native select, a storage ledger read, or such a read-only server function\'s read transaction idle past its limit or ended by a landing save), `write` (a collection write, a native insert, update, delete or `execute` that writes, a staged write, or a write such a read-only server function still reached), `transaction` (an authored `transaction`, a collection operation opening one, or the first data use of an HTTP handler, module route or immediate server function, whose transaction refuses before it begins), `program`. The message is "KST_PREVIEW_BLOCKS_DATA_ACCESS: this request did not reach the app\'s data: a preview of an unsaved change to this app is in progress, and nothing can be read or written by actions until it ends, usually within a few seconds. Nothing was written. Try again shortly."; for `use: "program"` it is "KST_PREVIEW_BLOCKS_DATA_ACCESS: this program call did not run: a preview of an unsaved change to this app is in progress, and programs cannot start or run until it ends, usually within a few seconds. Try again shortly." A program call, activation or update also refuses while a change to the project environment applies in place (reason `environment-apply`, always `use: "program"`), with the message "KST_PREVIEW_BLOCKS_DATA_ACCESS: this program call did not run: a change to this app\'s environment is being applied, and programs cannot start or run until it ends, usually within a few seconds. Try again shortly." Retry once the preview or the apply ends',
    repairNotes:
      '`{reason:"preview-in-progress", use:"read"|"write"|"transaction"|"program"}` or `{reason:"environment-apply", use:"program"}`',
  },
  KST_PREVIEW_BLOCKS_UPLOAD_GRANT: {
    fault: "user",
    fix: "Wait a few seconds for the preview of the unsaved change to end, then retry the request that called `grantUpload`.",
    repairId: "retry-after",
    meaning:
      'An upload grant was refused because a preview of an unsaved change to the app is in progress. While a server preview is applied, `grantUpload` in an action, HTTP handler, module route or server function refuses before anything is signed; in a query KST_STORAGE_REQUEST_INVALID `query` answers first. An upload completing on a grant minted before the preview still goes through. The message is "KST_PREVIEW_BLOCKS_UPLOAD_GRANT: no upload was granted: a preview of an unsaved change to this app is in progress, and files cannot be stored until it ends, usually within a few seconds. Try again shortly." Retry once the preview ends',
    repairNotes: '`{reason:"preview-in-progress"}`',
  },

  // End-user identity / auth
  KST_USER_ASSERTION_INVALID: {
    fault: "system",
    fix: "Repeat the request so the gateway mints a fresh assertion; if it is refused again, ask the user to sign in again.",
    repairId: "re-authenticate",
    retry: true,
    meaning:
      "A user assertion did not verify: its signature, audience, time or claims failed, and the refusal does not say which. The gateway mints the assertion for each request, so a stale mint clears on a repeat request. A request is answered 401; a program call's answer carries the refusal",
  },
  KST_OIDC_EMAIL_UNVERIFIED: {
    fault: "user",
    fix: "Verify the email address with the identity provider, or sign in with an email code instead.",
    repairId: "re-authenticate",
    meaning:
      "OIDC sign-in with mail on refused: the provider did not report this new identity's email as verified (`email_verified` is not the boolean `true`), and with mail on no unverified account exists, so no account was created and no session given. Shown on the sign-in page, since the callback is a browser navigation. Verify the address with the provider, or sign in with an email code",
  },
  KST_ACCOUNT_STORE_UNAVAILABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "The account store at `.karst/state/auth/` is unavailable, and this never reads as signed out. While serving (503, `reason: store-fault`): a sign-out left the session valid and cleared no cookie, or a session read, sign-in, sign-up or session revocation could not reach the store; the body carries no fault detail, and retrying after the store recovers is enough. At startup, before the port listens, `karst start` reports it and ends: the auth module did not load (`load-failed`, a broken install), the store cannot be opened (`open-failed`) or take a new admin link (`store-fault`), its secret is damaged or missing beside a store that holds accounts (`secret-unreadable`), or it was written by another build (`format-version`, `pending-migrations`, `own-table-changed`); stores are not migrated, so the recovery for a store refusal is to delete `.karst/state/auth/` and restart, which loses accounts and sessions but no project data",
    repairNotes:
      "`{reason}`: `store-fault` · `load-failed` · `open-failed` · `secret-unreadable` · `format-version` · `pending-migrations` · `own-table-changed`",
  },
  KST_SIGN_IN_REQUIRED: {
    fault: "user",
    fix: "Sign in at `/__karst/sign-in`, then send the request from the page so it carries a same-origin `Origin`.",
    repairId: "re-authenticate",
    meaning:
      "Sign-in required: with auth enabled, a signed-out caller asked for a route that needs sign-in, and the route's handler did not run (HTTP 401). A state-changing request with no same-origin `Origin` counts as signed out, whatever cookie it carries. Sign in at `/__karst/sign-in` and send the request from the page",
  },
  KST_ROLE_REQUIRED: {
    fault: "user",
    fix: "Ask an admin to grant the signed-in account the role named in `role`, then retry.",
    repairId: "request-platform-role",
    meaning:
      "Role required: with auth enabled, a signed-in caller's platform role is below what the route or the change it asked for needs, and nothing changed (HTTP 403). The gate answers ahead of the route's handler; an account write that finds its caller's role gone, a `karst.config.json` replace that changes `auth`, or a no-role account's chat on a project program answers from the route. Params `{role}`: the role needed. An admin sets roles",
    repairNotes: "`{role}`: `author` · `admin` (ask an admin for that role)",
  },
  KST_SIGN_UP_REFUSED: {
    fault: "user",
    fix: "Sign up through the admin link `karst start` prints or an admin's invite, and ask the user for one if you have neither.",
    repairId: "request-new-invite",
    meaning:
      "Sign-up refused: no account was created and no session given. No admin exists yet and the request holds no admin link (with `auth.signup: \"open\"` too: the first account is the project's admin, so it needs the link `karst start` prints), or `auth.signup` is `invite` and the request holds no invite. The operator's link or an admin's invite admits the sign-up",
  },
  KST_INVITE_LINK_INVALID: {
    fault: "user",
    fix: "Ask an admin for a new invite link, or restart `karst start` for a fresh admin link while no admin exists.",
    repairId: "request-new-invite",
    meaning:
      "The invite or admin link is unknown, expired, used, replaced by a newer admin link, or bound to another email address. No account was created by this request, and any session it made was revoked. Answers opening the link and signing up or signing in with its cookie, including losing a race for one link. While no admin exists, restarting `karst start` prints a fresh admin link",
  },
  KST_LAST_ADMIN_REMOVAL: {
    fault: "user",
    fix: "Make another account an admin first, then change this admin's role.",
    repairId: "request-platform-role",
    meaning:
      "Refused with nothing changed (HTTP 409): an admin's role change on `/__karst/accounts/commands` would leave the project with no admin. Two admins demoted at once leave whichever the first change did not remove. Make another account an admin first",
    repairNotes: "`{role}`: `admin`, the role another account needs first",
  },
  KST_OIDC_ORIGIN_INSECURE: {
    fault: "user",
    fix: "Open the app on a loopback origin (`127.0.0.1` or `localhost`) or an `https` advertised origin before starting OIDC sign-in.",
    repairId: "use-loopback-profile",
    meaning:
      "OIDC sign-in refused before leaving for the provider: the served origin is neither loopback (`127.0.0.1`, `localhost`) nor an `https` advertised origin, and providers refuse a plain HTTP redirect to any other host. Password and email-code sign-in still work there. Sign in on loopback, or advertise an `https` origin",
  },
  KST_PAGE_USER_CHANGED: {
    fault: "user",
    fix: "Reload the page so it renders for the user now signed in.",
    repairId: "reload-current-release",
    meaning:
      "Page refused for another user: the request's user differs from the user its page was rendered for, because the browser signed in or out since. HTTP 409 from frames, recover, discard-promotion, navigate and route-receipt, from a mount's attach, and from an attempt-scoped `/_server` exchange; settle and retire are exempt so a page can still clean up, and a mounted page's own `/_server` requests run as their request's user. Nothing ran. The browser client reloads the document, which renders as the current user",
  },
  KST_RESET_AUTH_CONFIGURATION_UNREADABLE: {
    fault: "user",
    fix: "Fix the file at `path` (`karst.config.json` or the pending reset marker) so its `auth` block reads, then run `karst start --reset` again, or ask the user whether to delete `.karst/state/auth/`.",
    repairId: "fix-karst-configuration-file",
    meaning:
      "Reset refused before anything was deleted: `.karst/state/auth` holds accounts Reset keeps, but Reset cannot read the project's `auth` block to carry into the configuration Reset writes (`karst.config.json` is unreadable, is not a JSON object, or its `auth` value is invalid; or a pending reset's marker is unreadable; the rest of the configuration may be invalid, which Reset rewrites), and writing the starter's configuration without it would disable auth while accounts survive. Params `{path}`: the file that could not be read. Fix `karst.config.json` and reset again; to give up the accounts instead, delete `.karst/state/auth/` (a configuration with no `auth` block resets with auth disabled)",
    repairNotes: "`{path}` (fix the file and reset again, or delete `.karst/state/auth/`)",
  },

  KST_LOGIN_MAIL_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A login code never left (503): the mail transport refused it or timed out, or a server off this machine offered no TLS, and the terminal names the transport's error. No account changed, and an earlier unused code for this address may no longer work. Requesting a code again sends a new one once mail recovers",
  },
  KST_AUTH_CREDENTIAL_MISSING: {
    fault: "user",
    fix: "Ask the user to set the variable `name` in the `.env` file at `path`, then run `karst start` again.",
    repairId: "set-auth-credential",
    meaning:
      "`karst start` refused before the port listened: the project `.env` lacks a credential the `auth` block needs. An `auth.oidc` provider has no `KARST_AUTH_OIDC_<ID>_CLIENT_SECRET` (`<ID>` is the provider id uppercased, with `-` as `_`), or only one of `KARST_AUTH_SMTP_USER` and `KARST_AUTH_SMTP_PASSWORD` is set for `auth.mail` (they are optional as a pair). An empty value counts as not set. The diagnostic names the variable, never a value. Params `{path,name}`: the `.env` file and the variable",
    repairNotes: "`{path,name}` (set the variable in that file and start again)",
  },
  KST_COLLECTION_ACCESS_INVALID: {
    fault: "user",
    fix: "Fix the `access` rule part that `reason` names (at `path`) as topic auth describes; for `unknown-role`, ask the user to add the role to `auth.roles` and restart before saving the rule.",
    repairId: "fix-collection-access",
    meaning:
      'Invalid collection `access`. The declaration decoder refuses it at normalization and in a template fill, and the complete roster refuses it before projection or type generation, where it walks paths; the assessment of every save refuses a rule adding a role outside `auth.roles`, past what the accepted image already names of it. Closed `reason`: `non-literal` (`access` is not a plain object of literal data) · `unknown-key` (a key, rule form or member shape it does not admit, an empty `any` or `all` included) · `unknown-field` (`field`, `ownerField` or a `fields` key names no stored field; a relationship\'s stored key is `<name>Id`) · `unknown-path` (a path segment names no relationship, join or field) · `path-too-deep` (a path crosses more than 3 relationships and joins) · `path-revisits-collection` (a path reaches a collection twice, the rule\'s own included) · `path-not-text` (a path ends on anything but a text field) · `field-not-text` (`$userId` is compared to a field that is not text) · `literal-type-mismatch` (a literal does not fit its field\'s type) · `empty-role-list` (`{ role: [] }`) · `unknown-role` (a role is not in `auth.roles`, is not `author` or `admin`, and this rule adds to what the accepted image names of it) · `unknown-variable` (a `$` value other than `$userId`; a literal cannot start with `$`) · `owner-field-invalid` (`ownerField` is not an optional text field with no default, or `"owner"` has none) · `field-rule-depends-on-row` (a field rule uses `"owner"`, `field` or `path`; it looks at the caller only)',
    repairNotes: "`{reason,collection,path?}`, `path` locating the fault inside `access`",
  },
  KST_ACCESS_RULE_DENIED: {
    fault: "user",
    fix: "Write values the collection's `access` rule allows for this caller, such as a team the caller belongs to, or run the work in `asSystem` when it acts for no user.",
    repairId: "satisfy-access-rule",
    meaning:
      "The row a `create`, `createMany`, `update` or `updateMany` would leave fails the collection's own rule for that operation, so the operation wrote nothing, even when the code catches this: earlier writes of the invocation are kept, and this one is not. A `create` whose rule can never pass for this caller refuses before writing. Set values the rule allows, such as a team the caller belongs to, or run the work in `asSystem` when it acts for no user. The refusal names no rule content",
    repairNotes: '`{reason: "row-fails-access-rule", collection, operation}`',
  },
  KST_FIELD_ACCESS_DENIED: {
    fault: "user",
    fix: "Remove the `field` key from the write's data, or ask an admin to grant the caller the role its `access.fields` rule asks for.",
    repairId: "omit-denied-field",
    meaning:
      "An incoming key names a field whose rule in `access.fields` refuses this caller. `$inc` counts as a key. Nothing is written, and the key is never dropped silently. In `createMany` it is reported per row under KST_BULK_CREATE_ROWS_INVALID. Remove the key, or grant the caller the role the field asks for",
    repairNotes: '`{reason: "field-write-denied", collection, field}`',
  },
  KST_OWNER_FIELD_DENIED: {
    fault: "user",
    fix: "Remove the collection's `ownerField` key from the `update` or `updateMany` data, and from `create` unless it equals the caller's id.",
    repairId: "omit-owner-field",
    meaning:
      "A caller who is neither an author nor an admin named the collection's `ownerField` with a value it may not set. `create` stamps the caller's id, and passes only a value equal to it; `update` and `updateMany` refuse the key whatever its value. Nothing is written. Remove the key. In `createMany` it is reported per row under KST_BULK_CREATE_ROWS_INVALID",
    repairNotes: '`{reason: "owner-field-refused", collection, field}`',
  },
  KST_AS_SYSTEM_REFUSED: {
    fault: "user",
    fix: 'Move the `asSystem` call to a module without `"use strict-profile"`; in a user-owned program, drop `asSystem` and write data the collection rules allow for its caller.',
    repairId: "remove-as-system",
    meaning:
      "A call of `asSystem` from `karst/auth` was refused. `strict-module`: a module under `\"use strict-profile\"` imports it, and nothing is published; move the work to a module that is not strict. `user-scope-program`: a non-author's program reached it at runtime, directly or through an export it calls, and `fn` did not run; a non-author's program runs under the collection rules, so grant the caller the role or row the rule asks for",
    repairNotes: '`{reason: "strict-module", module}` or `{reason: "user-scope-program"}`',
  },
  KST_CURRENT_USER_PROVIDER_MISSING: {
    fault: "user",
    fix: "Pass `currentUser`, a function returning `{ id, roles }` or `null`, to `connect` or `installStandaloneCollectionDatabase`.",
    repairId: "provide-current-user",
    meaning:
      "An operation of an exported app reached a collection whose `access` declares rules, and `connect` from a `karst/db` database binding (`postgres`, `sqlite`, `d1`, `durable-object`), or `installStandaloneCollectionDatabase`, was given no `currentUser` provider, so the rules had no caller to read. Nothing ran. Pass `currentUser`, a synchronous function returning `{ id, roles }` or `null` for a signed-out visitor, where the app has already resolved its session. An operation that reaches no collection with `access` needs none",
    repairNotes: '`{reason: "access-without-provider"}`',
  },
  KST_WORKER_INVOCATION_ACCESS_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Auth is enabled and a Worker invocation arrived with no `access` value, the caller the collection rules read. Nothing ran. Every host invocation path sends the value, so this is a host fault: a path that misses it, a request identity no assertion verified, or a collection binding whose reader returned neither off nor a caller",
    repairNotes: '`{reason: "invocation-without-access" | "invalid-access-context"}`',
  },
  KST_ACCOUNT_DETAILS_TOO_LONG: {
    fault: "user",
    fix: "Sign up again with a `name` of at most 256 characters and an `email` of at most 320, changing them at the identity provider for single sign-on.",
    repairId: "shorten-account-details",
    meaning:
      "Account creation refused (HTTP 400): the new user's `name` is over 256 or its `email` over 320 UTF-16 code units, on any path that creates a user (password sign-up, email-code sign-in, an OIDC callback). No account was created and no session given. The values are refused, not cut, because no route changes a name or email afterwards. An OIDC callback shows it on the sign-in page, since the callback is a browser navigation, and there the name and email come from the provider. Sign up again with shorter values",
  },
  KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED: {
    fault: "user",
    fix: 'Set `auth.mail` to `"console"` in `karst.config.json`, or remove it, while the project runs on the `browser-runtime` profile.',
    repairId: "fix-karst-configuration-file",
    meaning:
      '`auth.mail` names an SMTP server with `auth.enabled: true` on the `browser-runtime` profile, whose guest reaches no mail server; configuration resolution refuses it where the profile is known. Password sign-in and `auth.mail: "console"` run there. Params `{path}`: the configuration file',
    repairNotes: '`{path}` (set `auth.mail` to `"console"` or remove it)',
  },
  KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED: {
    fault: "user",
    fix: "Remove `auth.oidc` from `karst.config.json` on the browser-runtime profile and use password sign-in there.",
    repairId: "fix-karst-configuration-file",
    meaning:
      "`auth.oidc` lists a provider with `auth.enabled: true` on the `browser-runtime` profile, whose guest reaches no identity provider; configuration resolution refuses it where the profile is known. Password sign-in runs there. Params `{path}`: the configuration file",
    repairNotes: "`{path}` (remove `auth.oidc`)",
  },

  // Eject tier 1, checkpoint/repo export (@karst/cli)
  KST_EJECT_TARGET_EXISTS: {
    fault: "user",
    fix: "Pass an output path that does not exist yet to eject.",
    repairId: "clean-target",
    meaning:
      "Eject target — output requires an absent destination; an existing destination is refused without replacing or deleting its contents",
    repairNotes:
      "select an absent output path; eject never merges, replaces or deletes an existing destination",
  },
  KST_EJECT_CONFIGURATION_MISMATCH: {
    fault: "user",
    fix: "Restore the `keys` settings in `karst.config.json` to their `recorded` values, or for the head run `karst start` to record the file's settings, then eject again.",
    repairId: "align-eject-configuration",
    meaning:
      "Karst-compatible export configuration mismatch — `karst eject --native --karst-compatible` writes the project root's `karst.config.json`, whose admission configuration differs from the one the selected accepted revision records, so the export's first capture would not reproduce that revision. Nothing is written. Restore the named settings in `karst.config.json`; for the head, `karst start` instead records the file's settings in a new head, which then exports",
    repairNotes:
      "`{keys, recorded}`: the differing `karst.config.json` settings, and each one's value in the revision (null when absent)",
  },

  // Accepted-history resolution and replay (@karst/cli src/replay/)
  KST_REPLAY_SELECTOR_NOT_FOUND: {
    fault: "user",
    fix: "Pass `karst replay accepted --request` a request id recorded for this tenant (`KARST_TENANT_ID`) under the current head's history.",
    repairId: null,
    meaning:
      "`selector-not-found` — the tenant has no request record for the replayed request id, or the record's serving version has no activation under the current head's lineage; resolution refuses",
  },
  KST_REPLAY_FAILED: {
    fault: "system",
    repairId: null,
    meaning:
      "Accepted-history replay failed without a coded refusal: the history, the activation index or the database could not be read. The message carries the underlying error.",
  },
  KST_REPLAY_SELECTOR_MISMATCH: {
    fault: "system",
    repairId: null,
    meaning:
      "`selector-mismatch` — the activation or explicit selector disagrees with the loaded accepted record, transition, predecessor, or retained closure, or one request id's records name different serving versions; resolution refuses without substituting another occurrence",
    repairNotes: "(accepted-history invariant break, escalate)",
  },

  // CLI workspace/project status and control (@karst/cli, @karst/project-service)
  KST_PROJECT_ROOT_MISSING: {
    fault: "user",
    fix: "Run the command from the directory that directly contains `karst.config.json`.",
    repairId: "run-from-project-root",
    meaning:
      "Explicit project root missing — the current directory has no direct `karst.config.json`; commands inspect the exact current directory and never search parents or descendants. Params `{cwd,marker}` with `marker` the configuration filename",
    repairNotes: "`{cwd,marker}`",
  },
  KST_PROJECT_PATH_UNSUPPORTED: {
    fault: "user",
    fix: "Move the project to a path without whitespace, then run the command there.",
    repairId: "move-project-path",
    meaning:
      "Project path unsupported on this host — on macOS `karst start` refuses a canonical project root containing whitespace, since Karst reads a child's command line through `ps`, which joins argv with spaces. Closed `reason`: `whitespace-on-macos`; params `{path,reason}`",
    repairNotes: "`{path,reason}`",
  },
  KST_CONFIGURATION_INVALID: {
    fault: "user",
    fix: "Correct what `reason` names at `path` (the `karst.config.json` file itself, its JSON, or one key's value or shape; or the `KARST_VERIFY` token) to an accepted form, then restart Karst.",
    repairId: "fix-karst-configuration",
    meaning:
      'Karst Configuration refused — `KARST_VERIFY` names an unknown comma-separated token (only `serving` is accepted; reason `unknown-key`, path `KARST_VERIFY`), `karst.config.json` is a symlink/wrong node type, the file is unreadable or malformed JSON, the closed `{data,agent,style?,delivery?,admission?,authoring?,routing?,entry?,execution?,packages?,auth?}` shape is missing, widened or unsupported, `entry` is not a canonical project module path such as `"src/app.tsx"` (reason `unsupported-entry-module`), lies outside `src/` (reason `entry-outside-source`), or lies inside `routing.directory` under `pages: "files"` (reason `entry-in-route-directory`) (absent means `src/app.tsx`, the module whose default export marks the client entry), `routing` is not exactly `{directory,pages}` with a canonical project directory such as `"src/routes"` and `pages` `"files"` or `"explicit"`, the optional closed style settings (`nfCandidateDiscovery: boolean`, `catalogCss: "prebuilt"` or `"compiled"`) are malformed, the configured style discovery mode disagrees with retained accepted state, `delivery.ssr: false` (including omission) conflicts with a retained server-owned UI root that requires an SSR bootstrap, or `authoring.autoRepair: false` is given beside `authoring.autoReprint: true` (reprint implies repair), or `execution.defaultExecutor` is `{client: "esm", server: "interpreter"}` (reason `unsupported-executor-pair`; the admitted values are `"esm"`, `"interpreter"`, the same executor on both hosts, or `{client: "interpreter", server: "esm"}`), or the `browser-runtime` profile resolves an explicit `admission.typeChecker` other than `"strada"` (reason `unsupported-type-checker`; the browser runtime has no other checker and never falls back to Strada), or an `auth` key is malformed (`auth` is closed to `enabled`, `signup`, `oidc`, `mail` and `roles`; `enabled` is not a boolean; `signup` is not `"invite"` or `"open"`; an `oidc` entry is not exactly `{id,discoveryUrl,clientId}` with an `id` of lowercase letters, digits and `-` starting with a letter (`malformed-identity`) and an absolute `http:` or `https:` `discoveryUrl` without credentials, or repeats an `id`: `duplicate-oidc-provider`; `mail` is not `"console"` or exactly `{host,port,from}` with an integer `port` from 1 to 65535; `roles` is not a list of at most 64 names, a name is not lowercase letters, digits and `-` starting with a letter (`malformed-identity`), repeats (`duplicate-role`) or is `author` or `admin` (`reserved-role-name`)), or an agent network key is malformed (`agent.network` is not `"full"` or `"allowlist"`: `unsupported-agent-network`; `agent.networkAllow` is not an array: `malformed-network-allow`; one of its entries is not an absolute `http:` or `https:` URL without credentials, query or fragment: `malformed-network-prefix`; `agent.networkRelay` is not a boolean: `malformed-network-relay`). Closed `reason`: `configuration-not-file` · `configuration-symlink` · `unreadable` · `malformed-json` · `not-object` · `unknown-key` · `missing-key` · `unsupported-data-kind` · `unsupported-catalog-prompt` · `empty-protocol-population` · `duplicate-protocol` · `malformed-identity` · `candidate-discovery-mismatch` · `conflicting-authoring-settings` · `ssr-image-requires-bootstrap` · `unsupported-executor-pair` · `unsupported-type-checker` · `unsupported-entry-module` · `entry-outside-source` · `entry-in-route-directory` · `unsupported-agent-network` · `malformed-network-allow` · `malformed-network-prefix` · `malformed-network-relay` · `duplicate-oidc-provider` · `reserved-role-name` · `duplicate-role`; params `{path,reason}`. For `ssr-image-requires-bootstrap`, restore `delivery.ssr: true` and restart; accepted history is not rewritten into a CSR image. Unknown registered identities remain distinct from this configuration refusal',
    repairNotes: "`{path,reason}`",
  },
  KST_CONTROL_SOCKET_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the user to stop the other service on the socket, move the project to a shorter path, or remove what occupies `path`, then start again.",
    repairId: "resolve-project-control-socket",
    meaning:
      "Project control socket publication refused for an operator-repairable condition — the exact below-root socket path is too long, occupied, already in use, or `.karst/sockets` is the wrong node type. No existing path is pre-unlinked. Closed `reason`: `path-too-long` · `address-in-use` · `occupied-path` · `directory-unavailable`; params `{path,reason,limit?,actual?}`",
    repairNotes: "`{path,reason,limit?,actual?}`",
  },
  KST_CONTROL_CONNECTION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project control connection/system boundary failed after explicit-root validation. Missing or connection-refused sockets are the ordinary `service: stopped` result and do not emit this code. Closed `reason`: `connect-failed` · `read-failed` · `write-failed` · `uncoded-failure` (an uncoded error a project command reports, whatever its cause); params `{component,reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_CONTROL_PROTOCOL_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project control protocol refused — the bounded newline frame is empty, oversized, invalid UTF-8/JSON/shape, names an unknown method or carries an incompatible revision, or a streamed reply (the `export` archive) was cut or differs from its terminal line's file count, byte count or SHA-256. The connection is refused without crashing the foreground service. Closed `reason`: `empty-frame` · `oversized-frame` · `invalid-utf8` · `invalid-json` · `invalid-shape` · `unknown-method` · `incompatible-revision` · `incomplete-stream`; params `{component,reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_PROJECT_HOST_OPERATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project foundation host operation failed — canonicalizing the requested root; creating, checking, shielding or cleaning the control socket; or opening the exact project-local Session state failed for a host/injected-system reason. Closed `reason`: `root-canonicalization-failed` · `control-directory-failed` · `control-bind-failed` · `control-publication-check-failed` · `control-publication-mismatch` · `control-cleanup-failed` · `session-state-failed` · `invalid-entropy` · `uncoded-failure` (an uncoded error from `start` or at the CLI bin boundary, whatever its cause); params `{component,reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_MUTATION_LEASE_UNAVAILABLE: {
    fault: "user",
    fix: "Stop the other Karst service holding this project (another `karst start`, a reset, or a karstbox tab), clear what occupies `path`, or move the project to a shorter path, then retry.",
    repairId: "resolve-project-mutation-lease",
    meaning:
      "Project Mutation Lease refused for an operator-repairable condition — the dedicated `.karst/claims/mutation.sock` path is too long, held by a responsive listener, occupied by the wrong node type or changed identity during exact stale-socket recovery. The holder never kills a PID, follows a symlink or removes a replacement. Closed `reason`: `path-too-long` · `held` · `occupied-path` · `identity-changed`; params `{path,reason,limit?,actual?}`",
    repairNotes: "`{path,reason,limit?,actual?}`",
  },
  KST_MUTATION_LEASE_HOST_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project Mutation Lease host operation failed — creating or verifying `.karst/claims`, binding or probing the private listener, exact stale recovery, publication verification or exact-identity cleanup failed for a host/injected-system reason. Closed `reason`: `directory-failed` · `bind-failed` · `probe-failed` · `recovery-failed` · `publication-check-failed` · `publication-mismatch` · `cleanup-failed` · `invalid-entropy`; params `{component,reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_AGENT_ATTACHMENT_REFUSED: {
    fault: "user",
    fix: "Wait until the project service is running and authoring is ready, then attach again (`karst agent`, or a new Studio session) to get a fresh credential.",
    repairId: "release-or-wait-for-agent-attachment",
    meaning:
      "Mutable-agent attachment refused. Several attachments may be held at once, each with its own credential: `karst agent` sessions and Helm's service-owned sessions. Closed `reason`: `held` (the project runtime is closing, the project source could not be handed to the agent writer, or the saved workspace's accepted head differs from the authoring snapshot) · `no-accepted-head` (project authoring is not ready) · `invalid-credential` (the credential or handshake is invalid, does not match the attachment, or was already consumed) · `no-live-attachment` (no attachment is live) · `unknown-attachment` (detach names an attachment that is not held); params `{path,reason}`. This lease is subordinate to the Project Mutation Lease and is not `control.sock` or `agent.sock` publication",
    repairNotes: "`{path,reason}`",
  },
  KST_AGENT_ATTACHMENT_NOT_DETACHED: {
    fault: "system",
    repairId: "restart-service",
    meaning:
      "A terminal agent attachment (`karst agent`) sent no `detach-agent` within 10 s of its agent socket closing. The grant stays held, so the project stays in agent-writer mode and folder saves are held. The caller may have ended before its cleanup, or may still run with its MCP connection lost (`karst agent` detaches only after its provider exits). Status lists it and the dev terminal prints it once. If that `karst agent` is still running, exit it: its detach releases the grant. Otherwise restart the project service (stop `karst start` and run it again). Params `{attachmentId}`",
    repairNotes: "`{attachmentId}`",
  },
  KST_PROJECT_BOOTSTRAP_REFUSED: {
    fault: "user",
    fix: "Create the entry module (`entry` in `karst.config.json`, default `src/app.tsx`), fix the source the gate refused or the `src/` layout the capture names, let file edits settle, then start again.",
    repairId: "fix-project-bootstrap",
    meaning:
      "Project bootstrap or paused saved-workspace correspondence refused — stable capture failed or was unstable, the configured entry module (`karst.config.json` `entry`, default `src/app.tsx`) is missing, or the real gate refused the captured source. Idle `start` holds an observed external save rather than admitting it. Closed `reason`: `capture-unstable` (files kept changing during capture) · `capture-failed` (the `src/` or `public/` root is missing, or the capture refused the workspace layout, such as two paths differing only in case or too many entries; the cause names it) · `entry-module-missing` · `gate-refused`; params `{path,reason}`. A malformed project-content acknowledgement is Karst's durable state and reports KST_PROJECT_HOST_OPERATION_FAILED",
    repairNotes: "`{path,reason}`",
  },
  KST_PUBLICATION_HELD: {
    fault: "system",
    repairId: "retain-prior-project-application",
    meaning:
      "Project accepted publication held because its frozen runtime inputs (`publication-frozen.ts`) are absent or corrupt, or because the publication serving merged from the authoring side's posted delta differs from the one built (`publication-crossing.ts`); the prior active and served application is retained. Closed `reason`: `accepted-frozen-input-invalid` · `crossing-mismatch`; params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_BROWSER_PORT_UNAVAILABLE: {
    fault: "user",
    fix: "Stop the process holding the port, or start again with `karst start --port <port>` and a free port from 1 to 65535.",
    repairId: "resolve-project-browser-endpoint",
    meaning:
      'Project browser endpoint refused for an operator-repairable condition — the requested port is outside 1–65535, is 0 (ephemeral hunt), or the exact `127.0.0.1` bind is already in use (on macOS also when another listener answers, or nothing replies within 500 ms, a connect to `127.0.0.1:<port>`). The owner never scans, increments or substitutes another port, and never writes a machine-global endpoint allocator. Closed `reason`: `invalid-port` · `address-in-use`; params `{host,port,reason}`. `port` is closed JSON-safe evidence: `{kind:"requested",value}` for an occupied valid port or `{kind:"invalid",classification}` where `classification` is `non-finite` · `non-integer` · `zero` · `below-range` · `above-range`. Host is always `127.0.0.1`; Karst Configuration does not store a port',
    repairNotes: "`{host,port,reason}`",
  },
  KST_BROWSER_ENDPOINT_HOST_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project browser endpoint host operation failed — exclusive loopback bind or owned-listener cleanup failed for a host/injected-system reason other than an occupied exact port. Closed `reason`: `bind-failed` · `cleanup-failed`; params `{component,reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_PROMOTION_HELD: {
    fault: "system",
    repairId: "retain-prior-project-application",
    meaning:
      "Project promotion held — the requested accepted head is stale or conflicts, another recovery is nonterminal, immutable publication or exact lifecycle truth no longer corresponds, browser reopen refused or acknowledged another release, retention cannot preserve mandatory recovery, a cursor is malformed, a gateway claim names an artifact outside the exact active release, or the worker is quiescing and no longer admits promotion work. The previous active/served release remains authoritative. Closed `reason`: `stale-accepted-head` · `accepted-head-conflict` · `nonterminal-promotion` · `publication-mismatch` · `lifecycle-mismatch` · `browser-reopen-refused` · `browser-reopen-mismatch` · `retention-limit` · `cursor-invalid` · `gateway-release-mismatch` · `worker-quiescing`; params `{reason,evidence}` with evidence bounded to 512 characters",
    repairNotes: "`{reason,evidence}`",
  },
  KST_PROMOTION_STATE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Project promotion authority failed, or an uncoded delivery failure — checksummed state is corrupt, an atomic state write failed or is uncertain, immutable publication/lifecycle truth could not be read, or the browser reopen capability threw. `receipt-archive-absent` distinguishes a missing disposable receipt archive during read-only inspection; starting the project rebuilds that exact archive from accepted history. A present corrupt archive never uses this recovery. No pending record is inferred active and the previous active/served release remains authoritative. Closed `reason`: `state-corrupt` · `receipt-archive-absent` · `state-write-failed` · `publication-authority-failed` · `lifecycle-authority-failed` · `browser-reopen-failed`; params `{component:"project-promotion",reason,evidence}` with evidence bounded to 512 characters. Delivery and the browser boot hold also raise it as the fallback for a failure that carries no code of its own, with params `{component:"project-delivery"}` and the failure text in the message',
    repairNotes: '`{component,reason,evidence}` · `{component:"project-delivery"}`',
  },
  KST_SOURCE_INSTALL_HELD: {
    fault: "user",
    fix: "Make the file at `path` match the accepted source by hand, or save again so Karst prepares a new installation plan.",
    repairId: "apply-source-plan-manually",
    meaning:
      'Accepted-source automatic installation held without acknowledgement. The accepted head and prior active/served application remain authoritative, and the exact plan is suspended after any attempted non-success until a newly prepared `(planId, WorkspaceRevisionRef)` exists. Closed `reason`: `adapter-unavailable` · `unsupported-operation` · `basis-stale` · `external-writer-observed` · `continuity-lost` · `partial` · `indeterminate` · `post-install-not-acknowledged` · `new-plan-required`; params `{component:"project-source-installation",path,reason}`',
    repairNotes: "`{component,path,reason}`",
  },
  KST_SOURCE_INSTALL_CONTRACT_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Accepted-source installation contract failed before acknowledgement. The deterministic plan was invalid or escaped confinement, the installer returned a malformed/open result that could hide missing receipts, or stable post-install observation failed. Accepted and prior active/served state remain authoritative. Closed `reason`: `plan-invalid` · `invalid-installer-result` · `observation-failed`; params `{component:"project-source-installation",path,reason}`',
    repairNotes: "`{component,path,reason}`",
  },
  KST_PROJECT_SERVICE_NOT_RUNNING: {
    fault: "user",
    fix: "Ask the user to run `pnpm start` in the project, then retry.",
    repairId: "run-pnpm-start",
    meaning:
      "Project service is not running — `karst agent` discovers the exact project and attaches to its existing control endpoint; it never starts a private service, Session or application topology. The control socket is absent or connection-refused, or the live service ended during the attachment. Params `{cwd}`. Repair is the one concise operator action `pnpm start`",
    repairNotes: "`{cwd}`",
  },
  KST_AGENT_REQUEST_RECONCILING: {
    fault: "system",
    repairId: "retry-exact-agent-request",
    retry: true,
    meaning:
      "Exact agent-request recovery is reconciling — the request-ledger row's exact accepted occurrence/record evidence is missing or conflicts, or the current accepted head moved before history commit, so the request must be retried by the same identity rather than applied as a second successor. Closed `reason`: `conflict` · `reconciling` · `stale-pre-apply-head` · `acceptance-receipt-conflict` · `acceptance-receipt-missing`; the two stable `acceptance-receipt-*` labels now mean the ledger's occurrence/record selector evidence, not an operation-row receipt; params `{requestKey,reason}`",
    repairNotes: "`{requestKey,reason}`",
  },
  KST_UNKNOWN_AGENT_CONFIGURATION: {
    fault: "user",
    fix: "Replace the unknown `identity` in `agent.protocols` or `agent.instructionSet` of `karst.config.json` with a registered protocol or instruction option; select it once, and at most one option of a group.",
    repairId: "select-registered-agent-configuration",
    meaning:
      "Unknown configured agent identity — a syntactically valid `agent.protocols` member or `agent.instructionSet` option does not name an entry in the corresponding static production registry, or an option is selected twice or with another of its group (`identity` names it). This is registry resolution after Karst Configuration syntax acceptance, distinct from KST_CONFIGURATION_INVALID. Closed `registry`: `protocol` · `instruction-set`; params and revision-2 control error arm `{path,registry,identity}`",
    repairNotes: "`{path,registry,identity}`",
  },
  KST_DUPLICATE_AGENT_TOOL_NAME: {
    fault: "user",
    fix: "Remove one of the protocols listed in `protocols` from `agent.protocols` in `karst.config.json` so each tool name comes from one protocol.",
    repairId: "select-compatible-agent-protocols",
    meaning:
      "Invalid agent protocol composition — the resolved canonical protocol population contributes one public tool name more than once, so no surface is assembled and no attachment is granted. Closed `reason`: `duplicate-tool-name`; params `{path,reason,toolName,protocols}` with `protocols` the canonical frozen protocol-identity array. The strict revision-2 control error arm carries the same identities as `protocolIds`",
    repairNotes: "`{path,reason,toolName,protocols}`",
  },
  KST_INSTALLED_PACKAGE_MISSING: {
    fault: "system",
    repairId: "regenerate-project-installation",
    meaning:
      "A required installed package, installed file or native package is absent where Node's package lookup finds it (installed files are trusted and never re-verified). The installation is at fault, not the project source: the user reinstalls Karst and the project's dependencies (a source checkout has no release metadata, so its export refuses here too). Closed `reason`: `package-missing` · `declared-input-missing` · `native-package-missing`; params `{component:\"installed-project-dependencies\",reason,subject}`",
    repairNotes: "`{component,reason,subject}`",
  },
  KST_SERVER_ACTIVATION_HANDOFF_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Project-service to server-host activation handoff refused before candidate launch or listen because the exact store activation, authenticated boot envelope, candidate binding, process coordinate, canonical shape roster, ReleaseImage/publication identity, version-local boot record, tenant path, or publication lock is absent, unreadable, malformed, unowned, or does not correspond. Closed `reason`: `missing-successor-activation-input` · `missing-durable-publication` · `candidate-manifest-mismatch` · `durable-identity-mismatch` · `record-revision-head-mismatch` · `activation-tenant-mismatch` · `activation-module-mismatch` · `canonical-shape-mismatch` · `schema-bearing-shape` · `malformed-activation-shape` · `activation-envelope-authentication-failed` · `unowned-activation-proof` · `boot-record-missing` · `boot-record-unreadable` · `boot-record-malformed` · `release-image-mismatch` · `publication-identity-mismatch` · `artifact-path-refused` · `publication-lock-refused`; params `{component:"project-host-activation-handoff",reason}`',
    repairNotes: "`{component,reason}`",
  },
  KST_DATA_CHANGE_REFUSED: {
    fault: "user",
    fix: "Act on `reason`: `refused`, do what the message says, such as narrowing `where`, changing the values, or sending the call again once the data change it names is answered; `stale`, repeat the call for a fresh preview; `not-eligible`, remove referencing rows or wait for old revisions to drain.",
    repairId: "review-database-cleanup",
    meaning:
      "Explicit database cleanup or row removal or change (`data_remove`, `data_update`) refused: no matching held confirmation, no pending deletion, another chat's data change waiting for the person's answer, a call that waited behind one the person declined (`refused`; send it again once answered, or if the answer still asks for it), more than 50 rows or a preview past 24,000 bytes (`refused`; narrow `where`, or when the new values alone are too large to show, change them through the application or a saved server function), an update whose values the operation refuses, that names no field or a blob field, or that every selected row already holds (`refused`), stale preview (including retained columns that were declared again or retained again since the preview, which the database itself refuses, and pinned rows that changed or went), a requiring revision is not already inactive and drained, a retained entity's table is still referenced by a table outside the cleanup, a pinned row is still referenced, or a changed row breaks a unique or reference rule (`not-eligible`; clean up the referencing column or entity, remove the referencing rows first, or change the values). No column, table or row is deleted or changed. Closed `reason`: `refused` · `stale` · `not-eligible`; params `{component:\"project-database-cleanup\",reason,cleanupId,operationId}`",
    repairNotes: "`{component,reason,cleanupId,operationId}`",
  },
  KST_DATA_CHANGE_NO_MATCH: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Notice: a `data_update` or `data_remove` `where` matched no row of the collection, so nothing was changed or deleted and nothing waits for the person. The result is `completed` with `matched: 0`, no `operationId` and no `preview`; the message quotes where as the tool read it (cut at 200 characters). Check the `where` values with `data_find`, for example a value's exact spelling, case or id. Params `{tool,collection}`",
  },
  KST_DATA_CHANGE_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Explicit database cleanup, row removal or row change outcome is unknown after interruption, database failure or missing commit acknowledgement. Resolve the same operation against its exact durable database completion (for rows: whether every pinned row is gone, or holds the confirmed values) before attempting the change again. Closed `reason`: `unknown`; params `{component:"project-database-cleanup",reason,cleanupId,operationId}`',
    repairNotes: "`{component,reason,cleanupId,operationId}`",
  },
  KST_PROJECT_UPGRADE_FAILED: {
    fault: "user",
    fix: "Fix the problem the message names (Karst release, lockfile, `karst` dependency, package install or re-admitted source), then rerun `karst upgrade`.",
    repairId: "retry-project-upgrade",
    meaning:
      "Explicit project release upgrade refused or failed. Closed `reason`: `release-unavailable` · `installation-invalid` · `install-failed` · `admission-failed`; params `{path,reason,backup?}`. Upgrade admits a new revision without relabeling earlier history or migrating storage formats. When installation has started, `backup` identifies the retained pre-upgrade manifest and lockfile; partial installation or admission requires repair and an explicit retry",
    repairNotes: "`{path,reason,backup?}`",
  },
  KST_BROWSER_BACKUP_REFUSED: {
    fault: "user",
    fix: "Restore a complete, unchanged karstbox backup; for `history-format`, run `karst create --from-backup` of the Karst release built from the backup's `sourceCommit`; for `reset-pending`, make a new backup after the browser's Reset finishes.",
    repairId: "use-restorable-backup",
    meaning:
      "`karst create --from-backup <backup.zip>` refused the archive before writing anything. Closed `reason`: `archive-unreadable` (not a zip, or `karst-backup.json` missing or malformed) · `schema` (not `karst.browser-backup.v1`) · `file-missing` · `file-digest` (declared or unpacked size, or SHA-256, differs from the manifest) · `file-unlisted` · `file-path` (a path that leaves its folder) · `file-conflict` (a path listed twice, two files restoring to one path, or a file where another needs a folder) · `wal-unpaired` (a `-wal` without its store's main file) · `archive-too-large` (the listed files hold more than 2 GiB) · `reset-pending` (the browser's Reset had not finished) · `history-count` (not exactly one accepted history) · `sqlite-count` (more than one SQLite store) · `pglite` (a PGlite store) · `unreadable-store` (the history or database kept raw under `unreadable/`) · `history-format` (another history format; nothing migrates) · `starter-missing` · `starter-unknown` (a starter this release does not offer); params `{path,reason,file?,sourceCommit?}`",
    repairNotes: "`{path,reason,file?,sourceCommit?}`",
  },
  KST_CONVERSATION_KEY_MISSING: {
    fault: "user",
    fix: "Ask the operator to configure the client to send its durable conversation key (`io.karst/attachment` metadata) with each call; retrying unchanged does not help.",
    repairId: "supply-attachment-key",
    meaning:
      "The attaching client supplied no trusted conversation key, so no working draft can be bound and the source target tools refuse. The key is private request metadata that never enters JSON Schema, prompt text, the manifest digest, a public result or a log. Supply the client's durable conversation key; no configuration serves a keyless client. Closed `client`: `pi` · `stdio-proxy` · `other`; params `{client}`. Retrying unchanged missing metadata does not repair it",
    repairNotes: "`{client}`",
  },
  KST_ADMISSION_REASONS_REPORTED: {
    fault: "user",
    notice: true,
    repairId: "review-admission-reasons",
    meaning:
      "Admission confirmation reasons reported without a hold — `admission.confirmations` is false, the shared admission policy computed one or more confirmation reasons, and the change was allowed. Informational and non-blocking, carried on the accepted result of every ingress (native save, Patch/Source Edit, Objects); params `{reasons}` as the canonical JSON array of the sorted unique reason identities. It never appears when confirmations are on, where the same reasons produce `confirmation-required` instead",
    repairNotes: "`{reasons}`",
  },
  KST_AGENT_CLIENT_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the operator to install or update Claude on `PATH` or reinstall Karst for the pinned Pi, or choose another client with `karst agent --harness`.",
    repairId: "install-or-select-agent-client",
    meaning:
      'Agent client unavailable — `karst agent` cannot launch the selected client. Claude is not on `PATH`, or its `claude --help` does not satisfy its reviewed client contract; or the pinned Pi is missing from the Karst install. Installing a client, reinstalling Karst or choosing another `--harness` are the operator\'s repairs, so none of these is a system fault. Closed `reason`: `client-missing` · `client-unusable` · `invalid-selection`; params `{component:"agent-provider-client",reason,harnesses}` where `harnesses` is the frozen, distinct, candidate-ordered harness array the refusal is about',
    repairNotes: "`{component,reason,harnesses}`",
  },
  KST_RUNTIME_OPERATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Project runtime operation failed outside promotion authority — a runtime owner reported a failure without its own coded diagnostic to status, readiness or authoring recovery. The diagnostic names that owner and does not claim corrupt state; KST_PROMOTION_STATE_FAILED remains promotion authority only. Closed `component`: `native-binding` (a held or cancelled native synchronization proof) · `session-opening` · `authoring-recovery` · `helm-session` (Helm session failed a command without a coded refusal, or answered one with a response Helm wire codec refuses) · `history-browser` (a history result cannot be safely projected to the browser) · `browser-pglite-registry` (the browser PGlite registry's IndexedDB read or write failed for a reason other than quota, or its compare-and-write found another record; a failed write is not acknowledged) · `browser-sqlite-registry` (the browser SQLite registry's IndexedDB read or write failed for a reason other than quota, or its compare-and-write found another record; a failed write is not acknowledged) · `browser-sqlite` (an OPFS operation of the browser SQLite Worker's pool failed for a reason other than quota, the first such failure being fatal to the Worker; the write it answers is not acknowledged and the interrupted transaction rolls back from the journal on reopen; the Worker is stopped, so the service process reopens the pool) · `browser-pglite` (an OPFS operation of the browser PGlite Worker's store failed for a reason other than quota, or opening the store failed for any reason other than a held file (a store file missing, its state unreadable or its journal torn); the write it answers is not acknowledged, a refused open never starts Postgres, and the Worker is stopped, so the service process reopens from the OPFS store) · `program-end` (a teardown step of an ended ephemeral program failed: its generation run, previews, server activations or in-memory state; the program stays ended) · `dependency-transaction` (a dependency change failed without a coded diagnostic; the kept dependency files were written back) · `configuration-commands` (the configuration route could not write `karst.config.json`; the file is unchanged unless the final rename landed) · `secrets-commands` (the secrets route could not read or write the project `.env`; the file is unchanged unless the final rename landed; the evidence is a file system error and never holds a value) · `boundary-channel` (the message port between the service's authoring and serving sides closed, or a message on it could not be read; every request pending on it in either direction was rejected or aborted without an answer, and its open response streams errored). For the browser components, quota refusals are KST_BROWSER_STORAGE_QUOTA_EXCEEDED; params `{component,evidence}` with evidence bounded to 512 characters",
    repairNotes: "`{component,evidence}`",
  },
  KST_HELM_CLIENT_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the operator to reinstall Karst so the pinned Pi is present, then start the Studio session again.",
    repairId: "reinstall-karst",
    meaning:
      "Helm agent client unavailable — the project service cannot start Helm's `pi --mode rpc` child: the pinned Pi Karst launches is missing from its install, or its process cannot be spawned. Pi is the only Helm backend, so unlike KST_AGENT_CLIENT_UNAVAILABLE there is no harness to select; `karst agent` keeps KST_AGENT_CLIENT_UNAVAILABLE. Reinstalling Karst is the operator's repair, not a system fault. Closed `reason`: `client-missing`; params `{component:\"helm-agent-client\",reason}`",
    repairNotes: "`{component,reason}`",
  },
  KST_HELM_COMMAND_REFUSED: {
    fault: "user",
    fix: "Send only an allowlisted, well-formed command within the size bounds, or for a context reason refresh the conversation and settle pending work before retrying explicitly.",
    repairId: "send-allowlisted-helm-command",
    meaning:
      'Helm command refused or transition completion unconfirmed. Admission rejects commands outside the allowlist (including a prompt, steer or follow-up that begins with the service-reserved `/karst-classifier-record` extension command: `not-allowlisted`), malformed `{id,command,expectedContextToken?}` records, oversized fields, stale conversation context, unsettled work, or a conversation id absent from this project. A navigation outcome or subsequent authoritative hydration may fail after Pi moved; this never claims that nothing happened or permits further context-sensitive work against an unverified context. Closed `reason`: `not-allowlisted` · `malformed` · `oversize` · `context-stale` · `transition-busy` · `hydration-failed` · `session-not-found` · `navigation-failed`; params `{component:"helm-commands",reason,command?}` with `command` bounded to 128 characters. Context repair means refresh the selected conversation/catalogue, settle queued/dialog/editor work, or recover authoritative hydration before explicitly retrying; retain unsent text and never automatically replay a mutation',
    repairNotes:
      "for the first three reasons; `settle-helm-context` otherwise, both `{component,reason,command?}`",
  },
  KST_HELM_ATTACHMENT_REFUSED: {
    fault: "user",
    fix: "Send the message without its attachments, or do what the reason names: choose a model that reads images, start a new chat, or answer the open question first.",
    repairId: "review-message-attachments",
    meaning:
      "A Helm message's images or text files were refused before anything reached Pi; the draft is kept. Closed `reason`: `owned-conversation` (only a Helm chat with no owner takes attachments, not a program or application chat) · `slash-command` (a message starting with `/` runs a command, which would drop them) · `no-vision` (the selected model does not list `image` among its inputs) · `images-blocked` (Pi's `images.blockImages` setting is on) · `conversation-images` (the chat would hold more than 80 images or 24 MiB of image base64 over its whole tree, past what each model request can carry: start a new chat) · `chat-question` (a message sent while the chat's `ask_questions` question is open answers it, and an answer carries text only). Text files need no model check. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_ATTACHMENT_SAVE_REFUSED: {
    fault: "user",
    fix: "Do what the reason names: choose a path under public/ or src/ whose suffix matches the attachment, write .ts, .tsx and .css files with source_edit, or name an id this chat's attachments block lists.",
    repairId: "fix-attachment-save",
    meaning:
      "`attachment_save` saved nothing and recorded nothing. Closed `reason`: `outside-roots` (`path` is not a file under `public/` or `src/`, or has an empty, `.` or `..` segment) · `reserved-path` (the `public/` file would be served at a URL the host owns, such as `/health`; `reserved` names it) · `source-file` (`.ts`, `.tsx` and `.css` files are source: write them with `source_edit`) · `suffix` (the suffix is no asset type: `public/` takes images, fonts, audio and data files such as `.png`, `.jpg`, `.svg`, `.woff2`, `.mp3`, `.json`, `.txt` and `.csv`; `src/` takes only `.png`, `.jpg`, `.jpeg`, `.woff` and `.woff2`, which a stylesheet `url()` reads) · `public-path` (a segment under `public/` is not lower-case letters, digits, `.`, `_` and `-` starting with a letter or digit; `suggestedPath` when lower-casing fixes it) · `unknown-attachment` (no attachment of this chat, or more than one, has the id) · `no-conversation` (this chat has no conversation yet) · `bytes-mismatch` (the attachment is not the type its suffix names; `expected` is the suffix it is, `.png`, `.jpg`, or `text` for a text file) · `too-large` (the attachment is over 16,777,172 bytes) · `asset-count` (the project would hold more than 4,096 assets) · `asset-bytes` (the project's assets would total more than 32,000,000 bytes). Params `{reason, expected?, suggestedPath?, reserved?}`.",
    repairNotes: "`{reason, expected?, suggestedPath?, reserved?}`",
  },
  KST_HELM_ATTACHMENT_UNREADABLE: {
    fault: "user",
    fix: "For `count-mismatch`, use another image of the conversation or ask the user to send the image again; for `duplicate-session`, remove the session file in `.karst/state/conversations/` that is a copy.",
    repairId: "review-attachment-read",
    meaning:
      "An attachment a Helm conversation holds could not be read back, so no bytes were returned rather than another attachment's. Closed `reason`: `count-mismatch` (the image id's message lists more images in its `<karst-attachments>` block than it holds, because Pi dropped one it could not decode, so the order no longer says which bytes an id names) · `duplicate-session` (two session files in the conversation store carry the conversation's id). Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_HELM_SESSION_ENDED: {
    fault: "user",
    fix: "Check the provider credentials in the `karst start` environment and Pi's `auth.json`, then send a new `start` for the Studio session.",
    repairId: "restart-helm-session",
    meaning:
      "Studio session ended — the service-owned Pi child exited without a requested `stop` or service shutdown, or the service ended it because it did not answer a command within the response deadline (the message names the command). The agent attachment is released through rollback or detach, and later Pi commands need a new `start`. Common causes are provider credentials absent from the `karst start` environment and Pi's `auth.json`, or a Pi crash; Pi's own error precedes this as a Studio notice. No Pi stderr or credential is carried. Params `{component:\"helm-session\",exitCode,signal}` with `exitCode` an integer or null and `signal` a signal name or null",
    repairNotes: "`{component,exitCode,signal}`",
  },
  KST_SSR_ACTIVATION_PENDING: {
    fault: "user",
    notice: true,
    repairId: "await-ssr-activation-revision",
    meaning:
      "SSR pending activation — `delivery.ssr` is enabled but the active image has no bound UI plan (e.g. just flipped `false`→`true`, restarted before a revision recompiled with SSR, or the project has no UI placement declarations yet). The document route serves CSR; it never silently serves CSR while SSR is enabled without reporting this. SSR takes effect at the next accepted revision that binds a UI plan (one that contains UI declarations). Informational only, never a hold; emitted through the project activity bus once per activation/promotion transition while it applies, not per request, and stops once an active image carries a bound UI plan. No params",
    repairNotes: "`{}`",
  },
  KST_SSR_BOOTSTRAP_UNAVAILABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "SSR bootstrap unavailable before any document byte — the gateway issued a bootstrap attempt for the active release but its exact host could not produce the document: the named release is no longer live on the host, the live image has no bound UI plan, no admitted UI renderer is installed, the renderer threw or returned a result outside the admitted plan (foreign route or boundary), the host was unreachable, the host answer was malformed, named another attempt/route/image, or carried markup the document contract does not admit (a hydration script other than the native one, a foreign stylesheet). The document is HTTP 500 with the failure document; no CSR fallback runs authored code. Closed `reason`: `selection-moved` · `ui-plan-absent` · `renderer-unavailable` · `renderer-fault` · `invalid-render-result` · `host-unavailable` · `invalid-host-answer`; params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_BOOTSTRAP_EXCHANGE_REFUSED: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Bootstrap exchange refused — an attempt-scoped browser exchange (application/query request, client state, diagnostic, release asset) named a bootstrap attempt that was never issued, was issued to another browser client, has ended (failed, cancelled, retired by gateway reset), or whose host lease the host released. HTTP 410; the exchange is never resolved against the current release instead, and the browser reloads the current active release. A browser recovery report refused with this code is answered HTTP 409 and never reloads the page. Closed `reason`: `not-issued` · `foreign-client` · `terminal` · `host-released`; `cause` (only with `host-released`): `pin-width-shed` · `settle-deadline` (the host released an idle lease its gateway never settled, R8 plus a 5 s grace) · `host-closed` · `cancelled`; params `{reason,cause?}`",
    repairNotes: "`{reason,cause?}`",
  },
  KST_SSR_RENDER_TIMEOUT: {
    fault: "user",
    fix: "Remove or speed up the slow or never-settling work the render waits on so the document completes within `deadlineMs`.",
    repairId: "shorten-ssr-render",
    meaning:
      "SSR render deadline expired — the issued bootstrap did not produce its document within 30 s of issue. Before the shell, owned work is cancelled and its resources released; the document is R2's failure document and later exchanges of the attempt refuse with this code. After the shell the host abandons the render and ends the document with a `deadline` witness: each section still pending fails at its boundary and recovers in the browser, reported as a failed fragment with this code. A streamed document still not complete 5 s later (a stalled host, or a reader too slow to take it) is closed without a terminal record and the attempt ends with this code. A browser recovery report refused with this code is answered HTTP 409 and never reloads the page. A host constant, not a setting. Params `{deadlineMs}`",
    repairNotes: "`{deadlineMs}`",
  },
  KST_BOOTSTRAP_RETENTION_EXPIRED: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Bootstrap retention expired — the issued release's retained resources were released 60 s after document completion because the browser did not confirm installation in time. Later exchanges of the attempt refuse with this code and the browser does an exact reload to the current active release; a browser recovery report refused with this code is answered HTTP 409 instead and never reloads the page. A host constant, not a setting. Params `{deadlineMs}`",
    repairNotes: "`{deadlineMs}`",
  },
  KST_RELOAD_TARGET_UNAVAILABLE: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Exact reload target unavailable — a host-authorized successor reload target cannot be reserved or served: the requested cursor was not issued to this browser client, it is not strictly after the client's document or installed cursor (a predecessor reload), the release is not among the recent promotions, the target was already claimed or cancelled, it expired before its document request (60 s), the host no longer has the release live or gateway admission moved while the host reserved it, or the host is unreachable. The current release is never substituted and the browser's exact-reload capsule is kept. S5 exact UI recovery after a terminal delivery fault and a promotion handoff report the same reasons from the browser: `not-issued` also covers a failed attempt with no issued delivery that could name it, and `host-unavailable` any recovery exchange that failed without a coded answer. The halted document stays fenced; a failed handoff loads the destination as an ordinary document on the current release. Closed `reason`: `not-issued` · `not-successor` · `missing` · `terminal` · `expired` · `selection-moved` · `host-unavailable`; params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_SSR_RENDER_FAILED: {
    fault: "user",
    fix: "Fix the throw in the component, effect, read or route match: an `Errored` around it shows its fallback, but the throw is still reported. Issue server reads before any `await`; keep the document under 8 MiB.",
    repairId: "fix-ssr-render",
    meaning:
      "SSR render failed in authored code — the admitted UI render worker met an authored failure without its own Karst code, including an uncaught throw while a UI module or an installed package it imports initializes. The original error text never leaves the worker; the diagnostic names only the phase. Outside every recoverable boundary it is an eligible failure (the document falls back to the exact client-side render); inside an authored `Errored` it is reported as a handled error while that boundary's authored fallback renders, and the page's render evidence (a write's `rendered`) and event log list it with the component that renders that `Errored` as `slot`; the throw is inside it. Closed `reason`: `uncaught` (an authored component, effect or read threw) · `route-match` (the authored Router's route matching threw) · `empty-shell` (the render produced no document shell) · `read-outside-render` (authored code issued a server read where nothing names a live render: after a native `await` with no Solid owner on the stack, on a runtime whose async context does not propagate, or after its render settled and was released; issue the read before the `await`, or from a computation that reads the awaited value. Before the shell it is an eligible failure, recovered by the client render) · `document-too-large` (the rendered document exceeds the 8 MiB render-message bound; after the shell the streamed document then ends without a terminal record and is incomplete); params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_SSR_DOCUMENT_NOT_ACCEPTED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Server-rendered document not accepted by the browser — `acceptBootstrap` refused the document's SSR records before any revision fetch or authored import, or the installer was asked to hydrate it with another release than the grant's (the grant's image is the server image; the browser binds to the grant's release, never to the client revision's image). For the grant reasons no server node is hydrated: the page removes the server-rendered root and starts client-side from the current release. For the terminal reasons the root was already hydrated while the document streamed: it stays interactive, every section still pending stays held on its server fallback and is never rendered, and the bootstrap does not complete. Closed `reason`: `grant-malformed` (the shell grant or its document carriers do not own) · `grant-foreign` (the grant names another browser client or another route than the document URL) · `release-mismatch` (the document's stylesheet or the release being installed differs from the grant's release) · `witness-missing` (no terminal witness; EOF is not completion. With a complete server render, the usual cause is authored raw `innerHTML` with an unclosed `<textarea>`, `<script>`, `<plaintext>` or an unterminated HTML comment: the HTML parser swallows the witness that follows the mount. Balance the markup or render it as text) · `witness-invalid` (the witness or refusal record does not bind the grant's attempt and digest) · `fragments-unsettled` (a `complete` witness arrived while streamed sections were still unsettled, or a `deadline` witness arrived after the page hydrated too late for Solid's truncation recovery; the unsettled sections stay held); params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_RELOAD_RELEASE_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Exact reload served another release than its reserved target — the browser reserved a host-authorized successor target and wrote its exact-reload record, but the reload document was served a different release (the per-port target cookie was consumed by another tab, or no target reached the document). The record cannot correspond, so it is moved to the displaced slot — kept, never applied — and the served release boots without it. Closed `reason`: `served-another-release`; params `{reason, expectedVersionId, servedVersionId}`",
    repairNotes: "`{reason, expectedVersionId, servedVersionId}`",
  },
  KST_SSR_SERVER_READ_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "SSR render-read invariant — a server read made by the admitted UI render worker could not be completed safely: the host's answer was malformed (an undecodable body, or an error envelope without a Karst code), or the query binding the read minted could not be retained for the bootstrap. Before the shell the render fails with no client-render fallback; after the S3B shell the read's section fails at its boundary and the browser recovers it. The read's value is never used. Closed `reason`: `read-response-malformed` · `binding-retention-failed`; params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_SERVER_READ_IN_MODULE_SCOPE: {
    fault: "user",
    fix: "Move the server read or managed query out of the UI module's top level into a component or query.",
    repairId: "move-read-into-component",
    meaning:
      "Server read during UI module-scope evaluation in SSR — authored module-level code of a UI module called an admitted server read or managed query while the render worker evaluated that module's scope. The worker evaluates module scope once and shares it across requests, so the value would leak between sessions. The read is refused and the scope is not cached; the failure is recoverable by the exact client render. Move the read into a component or query. Params `{referenceId}`",
    repairNotes: "`{referenceId}`",
  },
  KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Bootstrap recovery report not recorded — the browser reported the outcome of an R1 failed fragment's fresh client render for a live or installed issued attempt, but the report cannot be recorded: the named Solid hydration id is not a failed fragment of that attempt's document (an authored handled error or a section that did not fail is never recovered), the fragment's outcome was already reported (each fragment is recorded exactly once, so a late or duplicate report cannot change it), or the recovery window closed 60 s after document completion. HTTP 409; a refused report never reloads the page and never produces a recovery activity event. Attempt-level refusals keep their own codes (KST_BOOTSTRAP_EXCHANGE_REFUSED, KST_SSR_RENDER_TIMEOUT, KST_BOOTSTRAP_RETENTION_EXPIRED). Closed `reason`: `not-failed-fragment` · `already-reported` · `window-closed`; params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_SSR_REFUSED_AFTER_SHELL: {
    fault: "user",
    fix: "Repair the refusal named in `cause` as its `causeRepairId` directs, usually a source change saved as a new revision; the page reloads on the next promotion.",
    repairId: "fix-ssr-render",
    meaning:
      "SSR bootstrap refused after the shell — the streamed document's shell was already sent with HTTP 200 when a delayed section hit an authority refusal (KST_ACTION_DURING_RENDER, or a read-only-context refusal such as KST_WRITE_IN_QUERY `query-snapshot-write`, which includes the database refusing a write inside the read-only snapshot) or an image, module or execution authority failure (KST_UI_PLAN_INVALID, KST_QUERY_CAPABILITY_INVALID), or when a fault no recoverable region owns ended the render (for example a KST_SSR_RENDER_FAILED throw only the root boundary catches, or a pending section with no plan region). Any other fault in a section a recoverable region owns (for example KST_SERVER_DEADLINE_EXCEEDED, KST_SERVER_MODULE_UNAVAILABLE, KST_CAPABILITY_USED_OUTSIDE_REQUEST from the server function's own code, KST_SSR_SERVER_READ_FAILED, KST_SERVER_TRANSPORT_UNAVAILABLE or another KST_WRITE_IN_QUERY reason) does not refuse the document: that section fails at its boundary and the browser recovers it. The host stops the render at once and disposes its owned work; no byte after the stop point is written, so the refused and remaining sections keep their pending surfaces and never run in the browser. The document ends with the refusal record carrying this code instead of a completion witness; the bootstrap never completes and the page reloads on the next promotion. Reported once on the activity bus (`ui-bootstrap-failed`, outcome `refused-after-shell`); no recovery is possible. Params `{cause, causeRepairId, ...}`: `cause` is the refusing code, `causeRepairId` its repair id, and the cause's own params ride along",
    repairNotes: "`{cause, causeRepairId, ...}`",
  },
  KST_HELM_SETTINGS_FAILED: {
    fault: "user",
    fix: "Correct the selection, provider or login the `reason` names (log in with an API key or choose another model for `guest-network-unavailable`), refresh and review the settings, then retry.",
    repairId: "review-helm-settings",
    meaning:
      "Studio settings/configuration operation refused in Pi's catalog, credential, or settings stores. The diagnostic carries a closed configuration reason and caller-sanitized detail; it never carries credentials, private login answers, or raw provider payloads. `credential-conflict` means the saved credential changed during the operation; `credential-committed` means the credential may already have changed and its resulting state must be reviewed before retry. `guest-network-unavailable` means the runtime has no Node networking (the thin browser layer without a guest network relay), so a subscription login (Claude Pro/Max, ChatGPT/Codex, GitHub Copilot), a subscription-only provider's model, or an Anthropic-format (`anthropic-messages`) model of `openrouter` or `karst` (whose requests to OpenRouter's `/api/v1/messages` go over the relay) cannot reach its provider; nothing was changed. The `karst-*` reasons are Karst keys': a pasted key OpenRouter refused (`karst-key-refused`), of another workspace (`karst-key-wrong-workspace`), a management key (`karst-key-management`), one whose check or balance could not be read (`karst-key-unchecked`), a full key list (`karst-key-list-full`), a generic login for `karst` (`karst-key-login`), no saved key with balance after an exhausted request (`karst-balance-empty`), and a re-run Pi refused (`karst-retry-failed`). Closed `reason`: `invalid-input` · `unknown-provider` · `unsupported-login` · `settings-overridden` · `settings-conflict` · `credential-conflict` · `credential-committed` · `guest-network-unavailable` · `karst-key-refused` · `karst-key-wrong-workspace` · `karst-key-management` · `karst-key-unchecked` · `karst-key-list-full` · `karst-key-login` · `karst-balance-empty` · `karst-retry-failed`; params `{component:\"helm-settings\",reason}`. A store that cannot be read or written, or a configuration call that fails otherwise, is KST_HELM_SETTINGS_STORE_FAILED",
    repairNotes: "`{component,reason}`",
  },
  KST_HELM_SETTINGS_STORE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Studio settings operation failed in Pi itself: its catalog, credential or settings store could not be read or written (`store-unavailable`), or its configuration call failed for another reason (`operation-failed`, which includes a default save whose project selection is uncertain). No settings choice repairs it. The detail is caller-sanitized and never carries credentials, private login answers or raw provider payloads. Params `{component:"helm-settings",reason}`',
    repairNotes: "`{component,reason}`",
  },
  KST_PROVIDER_SESSION_IN_USE: {
    fault: "user",
    fix: "Choose an idle conversation, or stop the process that owns this one, then retry.",
    repairId: "choose-idle-provider-session",
    meaning:
      "A provider conversation or transition is already owned by another live or unverified process, or an exact claim is invalid. No provider-private path is exposed. Closed `reason`: `session-in-use` · `transition-in-use` · `claim-invalid`; params `{provider,sessionId,reason}` with a bounded opaque session ID",
    repairNotes: "`{provider,sessionId,reason}`",
  },
  KST_HELM_TURN_INTERRUPTED: {
    fault: "user",
    fix: "Resume the persisted conversation explicitly and resend the interrupted turn if it is still wanted.",
    repairId: "resume-interrupted-helm-session",
    meaning:
      "A browser Pi turn was interrupted by project-service restart. The service does not replay the turn; the persisted conversation may be resumed explicitly. Params `{sessionId}` with a bounded opaque ID",
    repairNotes: "`{sessionId}`",
  },
  KST_PROVIDER_SESSION_UNSELECTABLE: {
    fault: "user",
    fix: "Choose exactly one existing conversation (for Pi, a Studio-owned chat), or start a new conversation.",
    repairId: "choose-or-start-provider-session",
    meaning:
      "Terminal provider session selection cannot safely name one existing conversation before opening it. Closed `reason`: `no-session` · `ambiguous` · `unsafe-transition` · `selection-unavailable` · `not-development-conversation` (a terminal claims Studio-owned conversations only: a terminal Pi named an application- or program-owned conversation, whatever its policy; unified conversations U9); params `{provider,reason}`",
    repairNotes: "`{provider,reason}`",
  },
  KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Browser runtime profile refusal before browser authority is used. The supervisor selected `browser-runtime` but omitted the absolute boot config path or image version, the boot config could not be read, its selected version differed, its authority/archive metadata was invalid, or a deployed pack could not be fetched or decoded. Closed `reason`: `missing-boot-config` · `missing-image-version` · `boot-config-unreadable` · `image-version-mismatch` · `boot-config-invalid` · `boot-invalid` · `pack-invalid` · `pack-unreadable` · `opening-history-missing` · `opening-history-unreadable` · `opening-history-mismatched` (an empty history-sourced browser project under the image starter configuration has no seed beside its opening, the seed or that configuration cannot be read, or the imported seed is not the lineage of the opening on this image and is removed again) · `folder-sourced` (the configuration sets `authoring.nativeFilesystem: true`; the browser runtime opens history-sourced projects only, and the start refuses before it takes the project lease); params `{component:"browser-runtime-profile",reason}`. The launcher page refuses `page-view-unavailable` with params `{component:"karstbox-page",reason}` when it cannot load or mount its view from the image or the release library; its static screen shows the refusal and the running project still shows. Its static screen also shows `page-unavailable` (reload the page) when a module or the configuration of the page build its document names still does not load after the tab\'s reloads. Unselected boot config is inert.',
    repairNotes: "`{component,reason}`",
  },
  KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Browser accepted-history SQLite writer refusal. A second connection attempted `BEGIN IMMEDIATE` while one pool connection holds the transaction, a second service process could not acquire the store\'s exclusive browser lock, or a writable open lacked that lock. Closed `reason`: `writer-already-open` · `lock-unavailable` · `writer-lock-not-held`; params `{component:"accepted-history",reason}`.',
    repairNotes: "`{component,reason}`",
  },
  KST_BROWSER_RUNTIME_DATABASE_LOCKED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Browser database writer refused because another Worker still holds the exact OPFS store: its Web Lock, or an access handle on one of its files (`NoModificationAllowedError`, for example from a terminated writer whose handles the browser has not yet released). The service process does not open the database or replace the signed worker incarnation until the old writer is gone and the store is free. Closed `reason`: `lock-unavailable`; params `{component,reason}` with `component` `browser-pglite` (the PGlite store), `browser-sqlite` (the SQLite pool) or `browser-accounts` (project auth's account pool, from Reset only). The page's Reset raises it for a held store of any of these kinds.",
    repairNotes: "`{component,reason}`",
  },
  KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Browser runtime supervisor cannot prove an isolated boot or teardown. A failed SDK client close prevents a fresh service process from opening durable stores. Closed `reason`: `isolation-unavailable` · `boot-timeout` · `process-exit` · `teardown-failed` · `launch-failed` · `reset-failed` (the page's Reset could not delete one of the project's stores after taking its lock; nothing restarts, and Reset may be run again) · `backup-failed` (the page's Download backup could not read a store; a store a runtime holds refuses with its own lock code instead. Reading a folder opens it as a runtime does, which may create its journal, trim a partial last line and delete data files no record names; it may be run again) · `network-unsupported` (the thin runtime was given a guest network configuration it cannot use, not the `{http?,wisp?:{url,hosts?}}` relay shape; nothing starts) · `starter-bundle-invalid` (the server offers no starter bundle manifest under the requested starter name, or the bundle names another starter or image, omits or adds a file to its layout, or holds bytes other than its manifest states; nothing starts) · `starter-unoffered` (the karstbox project record names a starter this image does not offer; nothing starts, Reset is offered) · `starter-record-unreadable` (the project record cannot be read or is not a record; nothing starts, Reset is offered); params `{component:\"browser-runtime-supervisor\",reason}`.",
    repairNotes: "`{component,reason}`",
  },
  KST_SOURCE_MODE_MISMATCH: {
    fault: "user",
    fix: "Set `authoring.nativeFilesystem` in the file at `path` to the recorded `nativeFilesystem` value, or cross modes with `karst eject` or a new project.",
    repairId: "set-native-filesystem",
    meaning:
      "Project source mode differs from the accepted history's record. `authoring.nativeFilesystem` selects folder (`true`) or history (`false` or absent) sourcing, and the history records the mode it was created with; a revision 3 history records folder sourcing. The project does not open or upgrade. Changing the mode is not an upgrade: cross modes with `karst eject` or a new project. Params `{path, nativeFilesystem}`: the configuration path and the recorded value to set",
    repairNotes: "`{path,nativeFilesystem}`",
  },
  KST_SOURCE_FOLDER_IN_NEW_HISTORY_PROJECT: {
    fault: "user",
    fix: "Set `authoring.nativeFilesystem` to `true` in the file at `path` so the `src/` or `public/` folder becomes the project's sources.",
    repairId: "set-native-filesystem",
    meaning:
      "History-sourced project root holds `src/` or `public/` and no history exists yet. A history-sourced project never reads either folder, so opening would silently ignore it. Checked after the recorded mode (KST_SOURCE_MODE_MISMATCH) and before a fresh history is created. The folder may be the intended sources: select folder sourcing. Once the history records history sourcing the refusal is KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT. Params `{path, nativeFilesystem}` with `nativeFilesystem: true`",
    repairNotes: "`{path,nativeFilesystem}`",
  },
  KST_SOURCE_FOLDER_IN_RECORDED_HISTORY_PROJECT: {
    fault: "user",
    fix: "Remove or move the `src/` or `public/` folder at `path` out of the project root; run `karst eject` to another directory to get the sources as a folder.",
    repairId: "remove-project-source-folder",
    meaning:
      "History-sourced project root holds `src/` or `public/` while its accepted history records history sourcing. A history-sourced project never reads either folder, so opening would silently ignore it. Selecting folder sourcing would only raise KST_SOURCE_MODE_MISMATCH, so remove or move the folder; `karst eject` to another directory exports the sources to a folder. Params `{path, folder}`: the folder's path and closed `folder` `src` · `public`",
    repairNotes: "`{path,folder}`",
  },
  KST_SOURCE_FOLDER_REQUIRED: {
    fault: "user",
    fix: "Run `karst eject` to export the sources to a folder, or set `authoring.nativeFilesystem` to `true` if `src/` already holds this project's sources.",
    repairId: "eject-project-sources",
    meaning:
      'History-sourced project refused an operation that needs a source folder. Closed `reason`: `folder-required` (a command reads or writes the project folder); params `{command:"karst eject",reason}`',
    repairNotes: "`{command,reason}`",
  },
  KST_SOURCE_SYNC_NOT_APPLICABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Source synchronization reported `not-applicable` in a folder-sourced project. `not-applicable` is valid only when accepted history records history sourcing (`nativeFilesystem: false`); a folder-sourced project that sees it has no proof that its folder matches accepted history. The consumer that saw it (delivery, authoring result, serving recovery or status) holds instead of succeeding. Params `{component:"source-synchronization"}`',
    repairNotes: "`{component}`",
  },
  KST_PROJECT_OPENING_UNUSABLE: {
    fault: "user",
    fix: "Write a valid `karst.opening.v4` file at `path`, or restore the project's `.karst/` folder if its history was lost.",
    repairId: "write-project-opening",
    meaning:
      "History-sourced project with empty accepted history has no usable `.karst/opening.json`. Closed `reason`: `opening-missing` (the file does not exist; restore `.karst/` if its history was lost) · `opening-invalid` (unreadable, not exactly a `karst.opening.v4` opening, or content that differs from its `contentHash`). `karst eject` cannot help an empty history. Params `{path,reason}`: the opening file path",
    repairNotes: "`{path,reason}`",
  },
  KST_BROWSER_STORAGE_QUOTA_EXCEEDED: {
    fault: "user",
    fix: "Ask the user to free browser storage, or to export the project and reset, then retry the write.",
    repairId: "free-browser-storage",
    meaning:
      "Durable write refused: browser storage quota. The browser rejected a durable write with `QuotaExceededError` (surfaced as `ENOSPC` by the storage-folder handler). The write is never acknowledged, and an uncommitted transaction rolls back. Free browser storage, or export the project and reset. Closed `component`: `accepted-history` (browser SQLite) · `browser-pglite` (PGlite database) · `browser-pglite-registry` (its IndexedDB registry) · `browser-sqlite` (SQLite database pool) · `browser-sqlite-registry` (its IndexedDB registry) · `storage-folder` (a storage-backed folder mount); params `{component}`",
    repairNotes: "`{component}`",
  },
  KST_STORAGE_FOLDER_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the user to reload the page, and if the failure persists, to download a backup, then start fresh.",
    repairId: "restore-storage-folder",
    meaning:
      'Storage-backed folder unavailable or its commit failed. The folder handler could not open its browser storage, or a write did not complete, so the write was refused with `EIO` and never acknowledged. Reload the page; if it persists, download a backup, then start fresh. Closed `reason`: `unavailable` · `held` (another runtime holds the folder) · `commit-failed`; params `{component:"storage-folder",mount,reason}` with `mount` the guest mount path. Quota refusals are KST_BROWSER_STORAGE_QUOTA_EXCEEDED',
    repairNotes: "`{component,mount,reason}`",
  },
  KST_BROWSER_FEATURE_MISSING: {
    fault: "user",
    fix: "Ask the user to open Karst in a current Chrome or Firefox, in a regular window with site storage enabled, with enough free storage for the `feature` named.",
    repairId: "use-supported-browser",
    meaning:
      "Browser support check failed before any download. A feature the runtime needs is absent or blocked; the message names it. Use a current Chrome or Firefox, a regular browser window with site storage enabled for `opfs-sync-access-handle`, or free storage for `storage-quota`. Closed `feature`: `cross-origin-isolation` · `shared-array-buffer` · `opfs-sync-access-handle` · `service-worker` · `storage-quota`; params `{feature}`",
    repairNotes: "`{feature}`",
  },
  KST_BROWSER_RUNTIME_IN_OTHER_TAB: {
    fault: "user",
    fix: "Ask the user to close the other Karst tab, or to choose to use this tab instead.",
    repairId: "use-karstbox-tab",
    meaning:
      'Karst already running in another tab. Only one tab holds the runtime; this tab has not started it. Close the other tab, or use this tab instead, which asks the owner to release. Params `{component:"karstbox-page"}`',
    repairNotes: "`{component}`",
  },
  KST_BROWSER_RUNTIME_STOPPED: {
    fault: "user",
    fix: "Ask the user to restart the runtime, reload the page for `teardown-failed` or `site-updated`, or export the project and reset.",
    repairId: "restart-browser-runtime",
    meaning:
      'Browser runtime stopped; the page does not restart it automatically. Closed `reason`: `repeated-exit` (a second unexpected exit within 10 minutes; restart it, or export the project and reset) · `restart-failed` (the automatic restart after an unexpected exit failed to start) · `teardown-failed` (the old runtime\'s SDK client could not be closed, so only a page reload clears it; Reset deletes nothing until then) · `site-updated` (a redeploy removed the runtime image or page build this tab runs, so a file it loads answered 404; Restart reloads the page onto the new ones, and Export waits for that reload). Params `{component:"karstbox-page",reason}`',
    repairNotes: "`{component,reason}`",
  },
  KST_MODEL_ROUTE_NOT_FOUND: {
    fault: "user",
    fix: "Choose a model from a provider the browser runtime lists in Settings.",
    repairId: "choose-supported-model-provider",
    meaning:
      "Browser model route unknown. The browser runtime's model bridge (the local route Pi's model requests take to a provider in the browser runtime) refused a request it has no route for; nothing was sent. Pi receives it as the provider's error answer, in the provider-compatible JSON error shape with this code and reason; the service process also logs it. Pick a model from a provider the browser runtime lists in Settings. Closed `reason`: `unknown-route` (the path names no model bridge provider route; params `{reason}`) · `no-replay` (a `karst-replay` request while the project holds no replay file `.karst/state/replay.json` it can serve: the file is absent, unreadable or not a replay file; the replay route answers it in both hosts, natively on its own loopback listener; params `{reason}`) · `no-replay-result` (a replayed `photo_search` or `photo_use` asked the replay route for its recorded result and the served replay holds none it may give: it was closed, plays in another conversation, has not served that call, recorded no result for it, or the request body is over 4,096 bytes; the call fails and nothing is searched; params `{reason}`) · `model-needs-guest-network` (an Anthropic-format request to OpenRouter's `/api/v1/messages`, which goes over the guest network this runtime does not have: the thin browser layer without a guest network relay; Settings does not list these models there; params `{provider,reason}` with `provider: \"openrouter\"`)",
    repairNotes: "`{reason}` or `{provider,reason}`",
  },
  KST_REPLAY_IN_PLACE_REFUSED: {
    fault: "user",
    fix: "Load the replay by replacing the project, after asking the person when the reason is `edited`.",
    repairId: "replace-project-for-replay",
    meaning:
      "Karstbox's in-place replay load refused at its check: the page's `load` on the replay control route (`PROJECT_REPLAY_PATH`) found the project not resettable in the running service. Nothing changed but the served replay's stop. The page then asks the person first (`edited`) or replaces the project and reboots. Closed `reason`: `edited` (a `.env` key or a conversation that is not a replay's, and the replace was not confirmed) · `busy` (a conversation other than the replay's own works, a terminal holds one, one has queued sends, the replay's own turn did not end in time, or changes in flight did not settle) · `program` (a program or application conversation) · `draft` (a dirty working draft) · `confirmation-held` (a held source or data confirmation) · `configuration` (`karst.config.json` changed since the start, or the latest revision's admission configuration is not the opening's) · `accounts` (an app account) · `env-restart` (a `.env` name only a restart applies) · `database-kind` (a retained app database that is not SQLite, which only a reboot empties). Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_REPLAY_IN_PLACE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Karstbox's in-place replay load failed after its check passed. The steps before `step` stay done; no project record is written, and the page's replace and reboot clears what they left. Closed `step`: `conversations` (deleting the conversations) · `env` (emptying `.env` through Secrets) · `database` (stopping the app server and emptying the SQLite app database in place) · `restore` (restoring the opening revision, or serving it again when it changed nothing after the emptying) · `replay` (writing and opening the replay file). Params `{step}`.",
    repairNotes: "`{step}`",
  },
  KST_MODEL_ROUTE_CREDENTIAL_REFUSED: {
    fault: "user",
    fix: "Sign in to the provider again with an API key, or with its listed subscription login where the runtime has a guest network.",
    repairId: "log-in-with-api-key",
    meaning:
      "Browser model route refused the provider credential. The browser runtime's model bridge (the local route Pi's model requests take to a provider in the browser runtime) refused the request; nothing was sent. Pi receives it as the provider's error answer, in the provider-compatible JSON error shape with this code and reason; the service process also logs it. Sign in to the provider again with an API key or its listed subscription login. Closed `reason`: `credential-shape` (an Anthropic request carried neither exactly one `x-api-key` header nor one `authorization: Bearer` token, or an xAI request a credential other than a bearer) · `guest-network-unavailable` (a subscription token, Claude Pro/Max on `anthropic` or SuperGrok/X Premium on `xai`, needs the guest network, which this runtime does not have: the thin browser layer without a guest network relay). An Anthropic-format request on `openrouter` without the guest network is KST_MODEL_ROUTE_NOT_FOUND `model-needs-guest-network`. Closed `provider`: `anthropic` · `xai` (the bridge's only routes whose credential decides the transport); params `{provider,reason}`",
    repairNotes: "`{provider,reason}`",
  },
  KST_MODEL_PROVIDER_UNREACHABLE: {
    fault: "user",
    fix: "Retry once the network is back, or choose another provider or model if the provider refuses browser requests (CORS).",
    repairId: "retry-or-choose-model-provider",
    meaning:
      "Browser model route could not reach the provider. The browser runtime's model bridge (the local route Pi's model requests take to a provider in the browser runtime) could not deliver the request: a provider's CORS policy or the network refused it from the browser, or the guest network could not reach the provider. Pi receives it as the provider's error answer, in the provider-compatible JSON error shape with this code and reason; the service process also logs it. Retry when the network is back; a CORS refusal persists, so choose another provider or model. Closed `provider`: `anthropic` · `google` · `openrouter` · `xai`; params `{provider,reason}` with `reason: \"provider-unreachable\"`",
    repairNotes: "`{provider,reason}`",
  },
  KST_ROUTE_IN_HOST_NAMESPACE: {
    fault: "user",
    fix: "Move the route or public asset in `file` to a served path outside `/host/`, for example by renaming `public/host/` or changing the route path.",
    repairId: "change-authored-path",
    meaning:
      "Browser authored URL claims a host namespace. Browser-profile admission refuses explicit route declarations and public asset served URLs under `/host/`, in both single and separate modes. The root itself is reserved too. `public/host/logo.png` publishes at `/host/logo.png`. Generic catch-all routes remain admissible and yield to host routing. Computed subresource requests to these URLs address host resources normally. Params `{kind,path,file}` with closed `kind`: `route` · `public-asset`; `path` is the served URL and `file` the authored source path. Nothing is admitted.",
    repairNotes: "`{kind,path,file}`",
  },
  KST_IFRAME_HOST_NAMESPACE_NAVIGATION: {
    fault: "user",
    fix: "Point the project's link or navigation at a path outside `/host/`, or open the karstbox launcher at `/` instead.",
    repairId: "open-karstbox",
    meaning:
      'Browser project iframe navigated into a reserved host namespace; the response is 403. The HTTP host never substitutes launcher HTML for an iframe project document. Top-level guest-path navigation opens the launcher at that route and is not this refusal. Params `{reason,path,launcher}` with `reason: "host-navigation"` and `launcher: "/"`.',
    repairNotes: "`{reason,path,launcher}`",
  },
  KST_GUEST_ROUTE_UNAVAILABLE: {
    fault: "system",
    fix: "Wait for the browser runtime to serve the project again, then reload `path`.",
    repairId: "retry-browser-runtime",
    retry: true,
    meaning:
      'Browser project guest route unavailable: no live worker route serves a guest URL; the response is 503. A reload after the runtime serves the project again answers it. The HTTP host never substitutes launcher HTML for an iframe project document. Params `{reason,path,launcher}` with `reason: "route-unavailable"` and `launcher: "/"`.',
    repairNotes: "`{reason,path,launcher}`",
  },
  KST_PREVIEW_HOST_UNAVAILABLE: {
    fault: "system",
    repairId: null,
    meaning:
      "The browser preview host could not start: its service worker is unavailable, its frame failed to load or has no window, the page has no document body, the preview host was connected outside the top-level launcher, or the host reported a failure. The message names the cause. No project change repairs it; reload the page.",
  },
  KST_AUTHORING_STOPPED: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Authoring stopped — in `worker` boundary mode the authoring Worker died (an uncaught error, `ERR_WORKER_OUT_OF_MEMORY` or an unasked exit) while serving runs on. Pages keep the last served release under a delivery hold carrying this code; author routes, program requests and control commands answer it (HTTP 503), Studio turns refuse with it and a notice, and a page's server call answers it once the host child that ended with the Worker refuses the connection. `karst start` restarts the service, so wait and retry; when it is not restarted the refusal is KST_AUTHORING_STOPPED_NOT_RESTARTED. A request in flight when it stopped answers KST_AUTHORING_OUTCOME_UNKNOWN instead, unless it only reads (an author route without a body, a control status or database-cleanup inspection), which answers this code. Closed `reason`: `stopped` (the death is not yet classified) · `restarting` (the service is restarting); params `{reason}`",
    repairNotes: "`{reason}`",
  },
  KST_AUTHORING_STOPPED_NOT_RESTARTED: {
    fault: "system",
    repairId: "restart-service",
    meaning:
      "Authoring stopped and nothing restarts it — in `worker` boundary mode the authoring Worker died while serving runs on, and the service does not restart it. Pages keep the last served release under a delivery hold carrying this code; author routes, program requests and control commands answer it (HTTP 503), Studio turns refuse with it and a notice, and a page's server call answers it once the host child that ended with the Worker refuses the connection. Serving stays held until the person restarts the service (stop `karst start` and run it again), since Studio's Restart needs the authoring side. In the browser runtime the authoring Worker is a thread of the service process and Studio's Restart is a page action that restarts the whole runtime, so it is the repair there. A request in flight when it stopped answers KST_AUTHORING_OUTCOME_UNKNOWN instead, unless it only reads (an author route without a body, a control status or database-cleanup inspection), which answers this code. Closed `reason`: `crash-loop` (a second Worker death within 60 s, not restarted) · `no-supervisor` (no supervisor restarts it; does not arise in the browser runtime); params `{reason}`",
    repairNotes: "`{reason}`",
  },

  // Solid compile lane (@karst/client-executor)
  KST_CLIENT_COMPILE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Lane compile failure — `ClientCompileError` from the Solid compile lane (`transform` / `jsx` / `tag` / `imports` / `transpile` / `specifier` / `closure`). Params are `{slot, phase}`. An unmapped bare specifier is `phase: "specifier"`. A post-merge walk that finds a name the lane dropped still referenced by what it emitted is `phase: "closure"`. An ecosystem resolve miss (`phase: "transpile"`, slot `<ecosystem>`) is remapped at the project-service accept path to KST_UNLOADABLE_IMPORT_SPECIFIER. Missing client entry is KST_CLIENT_ENTRY_MISSING. Never a silent leftover import or an uncoded throw',
    repairNotes: "`{slot, phase}`",
  },
  KST_UNBOUND_COMPONENT_TAG: {
    fault: "user",
    fix: "Import the component named by `tag`, pass it in as a prop or parameter, or declare it in this file.",
    repairId: "bind-or-import-component",
    meaning:
      "Unbound component tag — a capitalized JSX tag in a client-executor declaration has no binding in that file and no same-file wrap slot. Import the component, pass it as a prop or parameter, or declare it in this file. Not KST_CLIENT_COMPILE_FAILED: an authored missing binding is a user fault with a typed repair, not a system compile failure. Params `{tag}`",
    repairNotes: "`{tag}`",
  },
  KST_DUPLICATE_LOCAL_BINDING: {
    fault: "user",
    fix: "Rename or remove the second declaration of `name` in `path` so each name is declared once in its scope.",
    repairId: "rename-duplicate-binding",
    meaning:
      "Duplicate binding — NF admitted a form JavaScript rejects as a SyntaxError (param/body `function f(x) { const x = 2 }`, two body-level `const x`, catch-binder clash). The Solid compile lane refuses with the duplicated identifier and the real file path rather than wrapping the type-strip SyntaxError as KST_CLIENT_COMPILE_FAILED at a temp path. Babel remap matches only a message that *starts* with `Identifier '…' has already been declared.` — a later occurrence of that phrase in a different failure is not this defect. Params `{name, path}`",
    repairNotes: "`{name, path}`",
  },
  KST_CLIENT_ENTRY_MISSING: {
    fault: "user",
    fix: "Add a client component to the project, or restore the deleted entry file with `source_edit` write or `discard_draft`.",
    repairId: "add-client-entry",
    meaning:
      "Revision has no client declaration to enter — the Solid compile lane found no component at any rung of the default-first entry resolver. Adding a client component is the author's repair. When the working draft deletes accepted source, the message names the pending delete and the repair params add `deleted` (those paths). Not KST_CLIENT_COMPILE_FAILED: missing an entry is a user fault, not a lane/system compile failure. Params `{action, deleted?}`.",
    repairNotes: "`{action, deleted?}`",
  },
  KST_UNLOADABLE_IMPORT_SPECIFIER: {
    fault: "user",
    fix: "Remove the import of `specifier` and drop or replace the code that uses its bindings.",
    repairId: "remove-import",
    meaning:
      "Admitted foreign specifier does not resolve in the host ecosystem closure — NF already admitted the specifier on a solid vehicle. The author removes the import. Not KST_UNRESOLVED_IMPORT: NF admission already passed. Not KST_CLIENT_COMPILE_FAILED: the author can remove the import. Also raised for an authored static or dynamic import of a Karst-internal library partition root (`@lucide/solid/#host-core`), on either executor. Params `{specifier}`",
    repairNotes: "`{specifier}`",
  },
  KST_CLIENT_ENTRY_AMBIGUOUS: {
    fault: "user",
    fix: "Export the entry component as default from `entryModule`, or leave only one component among `candidates`.",
    repairId: "name-the-client-entry",
    meaning:
      "Ambiguous client entry — more than one component matches the same resolver rung (rungs are 1–6). The resolver refuses at that rung; lower-priority fallbacks cannot pick by sort order. The message names the entry module: export the entry component as default from it. Params `{candidates,rung,entryModule}` (`entryModule`: the configured entry module, `karst.config.json` `entry`, default `src/app.tsx`)",
    repairNotes: "`{candidates,rung,entryModule}`",
  },
  KST_CLIENT_ENTRY_NOT_COMPONENT: {
    fault: "user",
    fix: "Default-export a component from the entry module: a function with a capitalized name, such as `export default function App()`, that returns JSX.",
    repairId: "export-default-component",
    meaning:
      "Invalid default client entry — the entry module's default export, selected at resolver rung 1, names a `FuncDecl`, not a `ComponentDecl`. The explicit signal refuses rather than falling through to a weaker component guess. Params `{candidates,rung}`",
    repairNotes: "`{candidates,rung}`",
  },
  KST_DATA_OPERATION_ARTIFACT_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Native Solid data-operation artifact refusal — the syntax-neutral server-reference/query/action/route/read/active-view/emission-binding carrier is malformed, duplicates an identity, loses a source/route/action/read correlation, mixes a read with the wrong query version, assigns preload arguments to a non-preload settlement class, has a cyclic or rootless route tree, carries a disagreeing required emission coordinate or active-view membership, or fails exact encoded-entry/ReleaseImageId binding. Router keys may be shared and client/server emission rosters need not be symmetric; neither is a refusal reason. No route preload, client manifest or server reference is emitted from the bad carrier. Closed `reason`: `malformed-artifact` · `duplicate-server-reference` · `duplicate-query` · `duplicate-action` · `duplicate-route` · `duplicate-read` · `duplicate-active-view` · `duplicate-export` · `missing-query-source` · `missing-action-source` · `missing-read-query` · `missing-query-use` · `missing-route` · `missing-route-parent` · `version-mismatch` · `settlement-arguments` · `route-cycle` · `route-root` · `active-view` · `roster-disagreement` · `release-image-mismatch` · `image-entry-missing` · `image-entry-digest-mismatch`; params `{reason,at}`",
    repairNotes: "`{reason,at}`",
  },
  KST_ROUTER_QUERY_SOURCE_INVALID: {
    fault: "user",
    fix: 'Bind `query(fn, key)` to one statically named read-only `"use server"` function, move `karst/db` writes into an action, and use only `key` or `keyFor(...)` in server code.',
    repairId: "bind-admitted-query-callable",
    meaning:
      'Managed Router query source refused — a resolved `@solidjs/router` `query(fn, key)` does not bind one admitted read-only `"use server"` callable. Closed `reason`: `dynamic-source` · `non-callable` · `effectful` · `lost-reference` · `ambiguous` · `unbound-projection`. Authored native syntax is screened here; KST_DATA_OPERATION_ARTIFACT_INVALID remains the later artifact-carrier refusal. Server code (a `"use server"` module or function, and each top-level declaration it references, transitively, except components and Router declarations) that references a Router query other than reading `key` or calling `keyFor(...)` refuses `lost-reference` at the reference: a compiled server module retains the callable query, which would run its source outside the action\'s envelope. Program assembly also raises `effectful` for a Router query declaration (module level or in a component body) whose source is a program server function, inline or declared in the same module, that reaches a `karst/db` write: a `create`, `createMany`, `update`, `updateMany`, `remove`, `removeMany` or `drizzle` import, a write member of a `karst/db` namespace import, or any other use of that namespace. The check is syntactic: it follows the source\'s references through declarations of the same module only, and sees no writes through application imports or other capabilities; `start`/`end` span the source. Params `{reason,path,start,end}`',
    repairNotes: "`{reason,path,start,end}`",
  },
  KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION: {
    fault: "user",
    fix: 'Declare the server function in `declaringPath` as `export const name = GET(async () => { "use server"; ... })`, in a module without a module-level `"use server"` directive.',
    repairId: "declare-get-at-definition",
    meaning:
      'Cross-module Router query source without GET at its definition — a Router `query(...)` source, or a `GET(fn)` call, reads a server function `name` that another module (`declaringPath`) declares, without `GET(...)` at its definition there. A stock Solid server accepts the GET request for the function only after a `GET(...)` or `query(...)` call in the function\'s own module has run, and a client-mode server loads only that module. Repair: declare it in `declaringPath` as `export const name = GET(async () => { "use server"; ... })`; a function of a module-level `"use server"` module moves to a module without the directive. Sources declared in the calling module are admitted. Params `{reason,name,declaringPath,path,start,end}` with `reason` `cross-module-without-get`: `path`, `start` and `end` give the zero-based span of the source or the `GET(fn)` argument.',
    repairNotes: "`{reason,name,declaringPath,path,start,end}`",
  },
  KST_QUERY_SOURCE_GET_AT_CALL_SITE: {
    fault: "user",
    fix: "Drop the call-site `GET`: pass the server function as `query(name, key)`, or call it as `name()`.",
    repairId: "drop-call-site-get",
    meaning:
      "Call-site GET over a GET definition — a `GET(fn)` call outside `fn`'s module wraps a server function `name` that its module (`declaringPath`) already defines with `GET(...)`. The call-site `GET` runs only where its own module runs and declares nothing for the function's module. Repair: drop the call-site `GET`: `query(name, key)`, or `name()` for a direct call. Params `{reason,name,declaringPath,path,start,end}` with `reason` `cross-module-without-get`: `path`, `start` and `end` give the zero-based span of the `GET(fn)` argument.",
    repairNotes: "`{reason,name,declaringPath,path,start,end}`",
  },
  KST_ROUTER_QUERY_KEY_INVALID: {
    fault: "user",
    fix: "Give the `query` a static, non-empty key without `~karst~` that differs from the declaration at `otherPath`, or reuse that declaration.",
    repairId: "bind-static-router-query-key",
    meaning:
      "Managed Router query key refused — the admitted author-visible Router key is dynamic, empty, or contains the reserved typed-cache separator `~karst~`, or a second declaration repeats an earlier one's source and key. Distinct producers may intentionally share a native Router cache key; exact source reference, arguments, scope and generation own refresh authority. One source under one key is one query version, so `duplicate-query` names the earlier declaration (`otherPath`, `otherStart`): give each declaration a distinct key or share one declaration. Closed `reason`: `dynamic-key` · `empty-key` · `reserved-key` · `duplicate-query`. No query roster is published. Params `{reason,path,start,end,routerKey?,otherPath?,otherStart?}`",
    repairNotes: "`{reason,path,start,end,routerKey?,otherPath?,otherStart?}`",
  },
  KST_QUERY_CAPABILITY_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Managed Router query runtime/projection capability refused — projection lacked artifact pins, or a certified emitted read reached boot without the one store-scoped query capability or Solid owner, or carried malformed/duplicate capability material. Closed `reason`: `missing-artifact-pins` · `missing-capability` · `duplicate-capability` · `malformed-admission` · `outside-solid-owner` · `runtime-fault` · `missing-router-revalidate` · `different-router-instance` · `server-query-called` (interpreted server code called a Router query's key-only value, which KST_ROUTER_QUERY_SOURCE_INVALID refuses at derivation) · `image-mismatch` (a binding-only successor does not follow the installed image, or the installed image moved before it committed). The fixed Router link installs its exact invalidation callback once; a missing callback or a different Router instance refuses. Params `{reason,queryId?,queryVersion?}`",
    repairNotes: "`{reason,queryId?,queryVersion?}`",
  },
  KST_COMPILE_WITNESS_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Native Solid compile witness or detached action-occurrence conservation refused — the process-local witness is malformed, or a module its derivation read is absent from or has another NF id or imports in the canonical or compile project (`identity-mismatch`; a module it did not read may differ), action-use source facts lose their exact NF correlation, the detached expected occurrence roster is malformed or disagrees with its rows, or canonical emitted occurrence bytes change before transformation. Closed `reason`: `malformed-admission` · `source-correlation` · `identity-mismatch` · `missing-occurrence` · `duplicate-occurrence` · `leftover-occurrence` · `emitted-source-mismatch`. Params `{reason,slot?,occurrenceId?}`",
    repairNotes: "`{reason,slot?,occurrenceId?}`",
  },
  KST_QUERY_CACHE_ACCESS_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the `query.set` write or computed `query` member, and stop passing the `query` factory or the Router namespace to other code.",
    repairId: "remove-managed-query-cache-authority",
    meaning:
      "Managed Router query cache authority refused — a project containing an admitted managed query writes through Router's public `query.set`, uses a computed query-factory member, leaks the query factory to unknown code or leaks a Router namespace that can expose it. Recognition follows exact imports, const aliases, re-exports and namespace chains; spelling and shadowed lookalikes do not count. Closed `reason`: `cache-write` · `dynamic-query-member` · `query-factory-escape` · `router-namespace-escape`. Params `{reason,path,start,end}`",
    repairNotes: "`{reason,path,start,end}`",
  },
  KST_ROUTER_FORM_BINDING_INVALID: {
    fault: "user",
    fix: 'Write `method="post"` literally on the form and give the action one `formData: FormData` parameter after any `.with` arguments, or call the `useAction` invoker from onSubmit.',
    repairId: "fix-router-action-form",
    meaning:
      "Native Router form binding refused — a statically admitted Router form binding must use literal POST and, after all .with prefix arguments, leave either no argument or exactly one top-level FormData or URLSearchParams argument. Dynamic, absent, GET/other methods and any other remaining tuple refuse before emission. Closed reason: `method` · `arguments`. Params `{reason,path,start,end,method,eligibility}`.",
    repairNotes: "`{reason,path,start,end,method,eligibility}`",
  },
  KST_QUERY_RENDER_OWNER_UNRESOLVED: {
    fault: "user",
    fix: "Render the uniquely named component that calls the query through a statically resolved route or component path, with at most one instance of that use on each active route.",
    repairId: "bind-static-render-owner",
    meaning:
      "Managed Router render ownership refused — the authored route or generated entry does not establish a statically resolved render path to the query-owning component, has ambiguous render ownership, or would activate multiple component instances of one lexical query use on the same leaf. A render-path `unresolved-render-owner` or `multiple-active-instances` refuses only a read of a query an optimistic mapping names; any other such read is `ordinary-revalidation` (outside the active view). An owner slot that names no component refuses `unresolved-render-owner` for any query. Preserve the query call and expose its component through a statically resolved render path; each active leaf may contain one instance of that use. Closed `reason`: `unresolved-render-owner` · `ambiguous-render-owner` · `multiple-active-instances`. Params `{reason,path,start,end}`. Corrupted admitted ownership remains KST_DATA_OPERATION_ARTIFACT_INVALID.",
    repairNotes: "`{reason,path,start,end}`",
  },
  KST_ACTION_TRANSFER_UNSUPPORTED: {
    fault: "user",
    fix: "Call the `useAction` invoker directly where it is declared, through a `const` alias, or through a static-named closure property of a plain object literal.",
    repairId: "call-action-invoker-directly",
    meaning:
      "Managed Router action transfer refused — valid authored source moves a managed action, `useAction` invoker or `useSubmissions` value somewhere Karst cannot tie its later call to exactly one action root. Supported forms are a direct call in the declaring function, a `const` alias, a static-named closure property of a plain object literal that calls the invoker (e.g. `{ run: (input) => runArchive(input) }`), and a direct call to a synchronous same-module function declaration whose body only returns the callback that calls it, given the value as a plain positional argument or a closed object-literal member. Call the invoker directly or use that factory form. Closed `reason`: `unsupported-transfer` · `ambiguous-origin` · `open-object` · `mutable-binding`. Params `{reason,path,start,end}`; the message names one-based `path:line:column`. Lost NF or printer correlation remains KST_COMPILE_WITNESS_INVALID.",
    repairNotes: "`{reason,path,start,end}`",
  },
  KST_OPTIMISTIC_MAPPING_UNSUPPORTED: {
    fault: "user",
    fix: "Rewrite the `withOptimism` update that `reason` and `field` name to a literal `predict` of `set`, `add`, `remove` or `insert` ops that never writes the view key, or remove that update.",
    repairId: "fix-optimistic-mapping",
    meaning:
      "Optimistic mapping admission refused — an authored prediction template, query vehicle, argument projection, view key or result-key projection is unsupported or cannot be tied to exactly one admitted action/query pair. Params `{path,start,end,mapping,action,query,reason,field?}` use `OptimisticMappingRepairParams` below; the native action retains its existing authority",
    repairNotes: "with the corresponding params",
  },
  KST_UI_PLAN_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "UI plan admission refused — malformed or noncanonical plan bytes, inconsistent placement or slot ownership, missing emitted module/export references, or disagreement with the enclosing image. Closed `reason`: `shape` · `reference` · `image-binding`. Params `{reason,field}`. No render authority is granted. Sealing also refuses `reference` at field `route-body-unhydrated` when a leaf route's chain has a client or unbound level outside a levelled chain (the whole project then hydrates as one client root) but the plan has no client root.",
    repairNotes: "`{reason,field}`",
  },
  KST_ACTION_DURING_RENDER: {
    fault: "user",
    fix: "Call the managed action from an event handler or before the first `await` of its caller, not during rendering; read server data in render only through a Router `query`.",
    repairId: "move-managed-operation-out-of-render",
    meaning:
      "Managed action invoked during UI rendering — initial SSR and later server UI rendering may call admitted reads, but may not invoke managed actions. Capture the action in an event handler. Params `{referenceId, reason?}`. Closed `reason`: `unscoped` — the action ran where nothing names its request (after a native `await` with no Solid owner on the stack, on a runtime whose async context does not propagate) while a UI render was active in the worker, so it cannot be told apart from that render's continuation; invoke it from an event handler, or before the first `await` of the code that calls it. Client recovery must not bypass this refusal. Generic server reads require the dedicated render-read binder; its absence retains KST_SERVER_TRANSPORT_UNAVAILABLE. Query snapshot writes retain KST_WRITE_IN_QUERY.",
    repairNotes: "`{referenceId, reason?}`",
  },
  KST_SOURCE_REQUEST_INVALID: {
    fault: "user",
    fix: "Correct the request part that `field` and `index` name to the form `expected` or the message gives, or edit the page `file` it names, then resend.",
    repairId: "fix-source-request",
    meaning:
      "Malformed source-target request or operation, field, target form, path, identifier or batch shape outside the selected roster; nothing is applied. Closed `reason`: `request-shape` · `unsupported-operation` · `unsupported-field` · `operation-precondition` · `invalid-path` · `invalid-identifier` · `missing-expect`. `invalid-path` also covers a taken route path where Karst does not number it (a page over a collection its fill reuses): `field` is `path`, and `expected`, when the path's static prefix can be numbered, names a free path such as `/tasks-2`. Under file pages a page fill goes to its route file: a taken route path, or a file that would turn a page into a layout, refuses `invalid-path` with `file` the page file to edit or move (a taken path, for a template that takes a `jsx` placement, also with `placement`, the `jsx` placement into that file's default-exported component; a page template's refusal names editing that component instead; when that component is a page part of an assembly saved before the write (not on an unsaved draft), a create's refusal also gives `move`, the `assembly.update` that moves the part to its collection's URL (keeping its URL parameters, numbered past taken URLs), which the caller sends before the create in the same operations list, and an assembly update's move of another part there gives the same `move`: for another assembly's page, numbered past the pages saved before the write too, which the message offers, if that URL should show the updated page, as a write of its own before the update is sent again; for the same assembly's page, the update itself, its `changes` as sent, with that page also placed at the URL the moved part leaves, sent again in its place; a page part the update turns on at the URL of a page part it keeps in place refuses so before planning, that page placed at its collection's URL (numbered past taken URLs); when the update also changes that page's part, which so cannot move in it, `move` is the update with the other part left where it is (turned on at that collection URL) and `swap` the placements-only update that swaps the two pages, sent after it, so the URL keeps a page between the writes; for an assembly an earlier `assembly.create` of the write makes, the refusal gives no `move` or `placement` and its message names that entry's `placements` with the part moved there (for one a recipe wrote, or whose placements a folded `assembly.update` changes, it asks only for another routePath); when an earlier part of the same create takes the URL, the refusal gives no `file` and its message names that part and the entry's `placements` with it moved under `/admin` (only another routePath for a create a recipe wrote or a folded update changes); an untouched starter placeholder page file is not taken, the fill replaces it), and a placement `path` other than the route file refuses with `expected` that file. A route placement without `path` that is no such page (a route table's page, which names its new module) refuses `invalid-path` with `field` its `path`, and `expected` a free module path when one is derived; an assembly update's route placement always names `path`. A page with neither `routePath` nor a literal `collection` to derive its URL from refuses with `field` its `routePath`. A refusal of the template or placement kind (such as a route placement on a program) wins over a missing `path`. In a `recipe.expand`, a refused `field` of an expanded entry (a taken module path or route) that only the area the recipe creates computes names that area: `field` is `params.<area>`, without `expected`, and the message asks for another area; any other refused field names the expanded entry's.",
    repairNotes: "`{component,reason,field?,index?,expected?,file?,placement?,move?,swap?}`",
  },
  KST_SOURCE_TARGET_NOT_FOUND: {
    fault: "user",
    fix: "Re-read with `application_read` or `resolve_target` and resend with a node id, address or area that the current read lists.",
    repairId: "reread-source-basis",
    meaning:
      "Source observation target is absent from the accepted roster or source AST, names a stale/non-member address, or has the wrong row kind. An expression handle whose accepted hash matches but whose span/kind/slot is absent from the AST also refuses here. The request is valid but cannot be served from this basis. Closed `reason`: `missing-target` · `stale-address` · `non-member-address` · `wrong-row-kind`. Params `{component,reason,target?,index?}` preserve the bounded target identity; `component` names the observing tool (`resolve_target` or `application_read`, whose `target` is a node id no node of the read basis has, or `area:<slug>` for an `{area}` read of no area), or `application_write`, whose `target` is the node id, module stem, assembly id (`a:…`) or `area:<slug>` an entry names that the basis does not have, with `index` that entry. A member operation's new slug is no missing target: tagging it implies the area.",
    repairNotes: "`{component,reason,target?,index?}`",
  },
  KST_SOURCE_TARGET_READ_TOO_LARGE: {
    fault: "user",
    fix: "Read less per call: request fewer facts or shorter source ranges, or read the node's source with `source_read`.",
    repairId: "narrow-read",
    meaning:
      'Source observation exceeds the shared MCP result wrapper bound and is refused without truncating a source unit. Params `{component,reason,limit,actual}` with `reason: "result-bytes"` report the measured wrapper size; `component` names the observing tool (`resolve_target`, `source-target` for another source-target read, or `application_read`, whose result exceeds the bound even with one edge or node on its page).',
    repairNotes: "`{component,reason,limit,actual}`",
  },
  KST_SOURCE_OPERATION_INAPPLICABLE: {
    fault: "user",
    fix: "Change the operation at `index` to fit the current source: edit or remove the uses in `sites` first, detach the naming record, or retarget it, then resend.",
    repairId: "fix-source-operation",
    meaning:
      "A valid source operation (an `application_write` entry, a host element edit, a catalog placement or an NF operation it lowers to) cannot be applied to the working candidate the operations before it produced, because its target (including one an earlier operation removed or moved), import binding, placement, expression, declaration, JSX form, or resulting source is unsupported or ambiguous. Stale basis cases use KST_SOURCE_TARGET_STALE. A rename or removal whose uses cannot all be proven refuses `unproven-reference`; a removal whose uses survive the complete request refuses `still-referenced`; both list `sites`, one `{path,line,kind}` per site (the module, its 1-based line, and the reference kind such as `value`, `call`, `jsx`, `write`, or the reason a site is unproven), at most 20, and `siteCount` the total (the executor emits each site as a `path:line:kind` string, which the host relays as this object): re-read the references (`application_read` `references`), edit or remove those uses first, then resend; a refactor entry refuses `target` when the source does not have the shape it edits, `placement` when a `parameter.add` would put a required parameter after an optional one, and `record-reference` when a template instance or assembly record names a binding a `rename` renames or a declaration a `component.extract` moves; its `sites` lists one `{path,line,record,id,field}` per naming record field, at most 20, with `siteCount` the total; the repair is to detach the record (`instance.detach`, `assembly.detach`) or keep the name; `module.import.ensure` whose local name is bound in the module, or resolves to a library global, refuses `collision` naming that binding. Zero-based `index` names the refusing operation. A `collection.field.add` to a collection that template instance code declares saves as that instance's update when its template adds every new field by a boolean fill (`Tasks`' `dueDate`) as the request declares it; it refuses `target` when some new field is added by no fill, or differs from its fill's declaration (`required`, `default`, `values` or the type), and the message names the difference. When a fill adds a field with the same type, `update` is the `instance.update` operation that sets those fills, with a slot inside the field's descriptor (`assigneeCollection`) taken from the field add, sent as it is; the message carries it as JSON; otherwise the repair is detaching the instance. Params `{index,operation,reason,detail,sites?,siteCount?,update?}` use `SourceOperationRepairParams` below. Normalization, type, and gate refusals retain their existing codes. `application_write` refuses with `index` the request entry and `operation` that entry's kind, also when the NF executor refused one of the operations it lowered to, and `reason: \"target\"` for an area tag, move, create, parent, update or rename the areas plan does not admit.",
    repairNotes: "`{index,operation,reason,detail,sites?,siteCount?,update?}`",
  },
  KST_SOURCE_TARGET_STALE: {
    fault: "user",
    fix: "Re-read what you edit (`source_read`, `application_read`, or the files again in `bash`), then resend the request against that fresh basis.",
    repairId: "reread-source-basis",
    meaning:
      "Source target is stale: a module listed in `expect` no longer has its expected accepted source hash, an address's roster is not the observation basis, an NF content-id node handle is absent from the observed revision, an `application_write` address is no address (`unknown-roster`), so no read returned it, or names no member of the basis roster, an `application_read` cursor was minted at another basis than the one read, or a project source-target mutation's basis is no longer the accepted head (`expected-hash`, also when another revision, such as an automatic dependency change, is accepted while the change is prepared or saved; `application_write`'s projection basis is the accepted head it names). A read returns no facts; a write accepts nothing and settles the shared revision-2 `stale` outcome. A source-target mutation or preview that carries `expectedDraft` refuses `draft-moved` when the working draft's generation or dirtiness differs from it (a `bash` write set observed before another edit landed); nothing is applied and the result is terminal for its invocation. Closed `reason`: `expected-hash` · `unknown-roster` · `node-handle` · `projection-cursor-stale` · `draft-moved`. Params `{index?,reason,path?}` use `SourceStaleRepairParams` below; `draft-moved` carries only `{reason}` (a `bash` result row lists `discardedPaths` beside the refused `edit`).",
    repairNotes: "`{index?,reason,path?}`",
  },
  KST_ROUTER_LINK_REWRITTEN: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      'Router link rewritten — a note on an `apply_patch` or `source_edit` result, **never a refusal**. "@solidjs/router" has no `A` component, and no `Link`. A written file imported one of them from "@solidjs/router", under a Router without `base`, and used it only as a link tag, with no spread, no `rel`, none of `activeClass`, `inactiveClass`, `end`, `noScroll`, `replace` or `state`, and an `href` that is an absolute path, a `#` fragment or a URL with a scheme, so its elements became `<a>` and the import specifier was removed (the import too when nothing else was left) before the gate checked the file. The working draft holds the rewritten text, also when the result is `drafted`. The Router handles same-origin links; write `<a href>` in later edits and in patch context. Params `{component,paths,elements}`: the component, the files rewritten and the elements renamed.',
  },
  KST_APPLICATION_WRITE_REWRITTEN: {
    fault: "user",
    notice: true,
    repairId: "check-rewritten-write",
    meaning:
      "Notice, never a refusal itself: Karst read a value of the sent `application_write` as the one value it stands for and checked the whole write again. The result's status is the changed write's; on `refused` nothing was saved. The message prints the sent and applied values. Params `{reason}`, the rule; after a refusal that named the one value, which occurred once in the write: `filter-preset-exists`, a relationship filter preset's `{equals:null}` as `{exists:false}`; `aggregate-entry`, an aggregate entry's `label`, `relationField`, `relationshipField` or `collection` as `header`, `parentField` or `relatedCollection`, `field` as `relatedCollection` or `valueField` by what it names, `aggregate: \"total\"` with a `valueField` as `sum`, a left-out `orderField` of `latest` or `earliest` when the related collection's one number or date field is a date, a left-out `parentField` when one relationship links, a left-out, invalid or taken `key` from the header; `field-path`, a literal field name in a field-path slot as that field's path; `picker-field-dropped`, `pickerField` left out when the project has no component for `picker`; `child-slot`, a slot of a child template sent on its parent moved into that child; `append-holder`, an `append` naming a child's template moved to the one node holding the slot; `field-order`, an assembly update's `fields` that reorders the recorded fields listed in their recorded order, the new ones after; after a KST_RECIPE_PARAM_INVALID whose every problem has one reading of one rule: `part-collection`, a recipe's collection parameter `{ref: n, part}` naming a part of a CRUD create read as `{ref: n}`, that create's collection, and `self-reference`, a recipe's RecordDetail parameter `{ref: n}` naming its own entry read as the one saved record page of its collection when no entry of the write creates one; and with no refusal before it: `entry-order`, the write's entries run in dependency order, not the order sent; `self-reference`, a `{ref: n}` naming its own entry read as the one collection earlier entries create; `relationship-option`, `hasMany: false` or `on: \"id\"` left out of a relationship field (in `collection.create`, `collection.field.add` or a blueprint's fields parameter); `collection-name` (project targets), a new snake_case collection name read as its camelCase form, with every reference to it in the write, when each place it stands names a collection and neither name is taken; and, from the planner, `enum-value-removed` (project targets), a declared enum value other than the default that a `collection.field.add` leaves out of `values` unnamed, and that no template instance names outside a list of every declared value (board columns, form options), removed as `remove` names it; the save refuses with KST_COLLECTION_FIELD_ADD_REFUSED `enum-values` when a stored record holds it, and that refusal carries no `enum-value-removed` notice, and `field-declared` (project targets), a field a `collection.field.add` gives exactly as its collection declares it (a member left at its default, such as `required: false`, counts as left out), when no entry before it but an app.update, a create or a field add of another collection may change the collection: Applied leaves it out, and a field add of only such fields changes nothing; and, from recipe expansion, `many-to-many-side-pages`, a CRUD over each ManyToMany side that was a plain collection with no page, added before the recipe so that its record page lists the links.",
    repairNotes:
      "`{reason}` (nothing to do when Applied is what the request asks for; otherwise send an `application_write` that sets the value the request asks for)",
  },
  KST_HISTORY_REQUEST_INVALID: {
    fault: "user",
    fix: "Fix or remove the request field `field` names, within the tool's bounds; for `confirmation.choices`, show the user the misfits and let them choose.",
    repairId: "fix-history-request",
    meaning:
      "Revision metadata or history control request is malformed, exceeds its bound, or names an unsupported operation. Nothing is mutated. Params `{reason,field?}` use `HistoryRequestRepairParams` below.",
    repairNotes: "`{reason,field?}`",
  },
  KST_HISTORY_STATE_CONFLICT: {
    fault: "user",
    fix: "Do what the message says for `reason`: return to latest with `view_revision`, accept or discard drafts, or re-read with `read_history` and start a new restore.",
    repairId: "resolve-history-state",
    meaning:
      "A valid history or authoring request conflicts with current project state. Historical mode blocks authoring even when activation is pending or failed; metadata operations remain available. Stale observations and a dirty source-target draft at restore or reprint (`dirty-draft`) are explicit refusals. Params `{reason}` use `HistoryStateRepairParams` below.",
    repairNotes: "`{reason}`",
  },
  KST_HISTORY_REF_AMBIGUOUS: {
    fault: "user",
    fix: "Send the ref again as `#N` with the sequence of the revision you mean from `matches`, or as a longer prefix of its revision id.",
    repairId: "disambiguate-history-ref",
    meaning:
      "A short revision reference `{ref}` in a history request (`read_history` revision or source, `view_revision`, `restore_revision`, `update_history` annotate-revision, or `--at` on the CLI) matches more than one accepted revision: its hex prefix starts several revision ids. Nothing is read or changed; a ref never resolves to a guess. A ref that matches no revision refuses KST_HISTORY_STATE_CONFLICT `missing-revision` instead. Params `{ref,matches}`: the ref as sent and up to 10 matching revisions, oldest first, each `{sequence,short,title}` (its number for `#N`, its short revision id and its title). Use a longer prefix or `#N`.",
    repairNotes: "`{ref,matches}`",
  },
  KST_SHAPE_ASSESSMENT_DATABASE_UNAVAILABLE: {
    fault: "system",
    retry: true,
    repairId: "retry-after",
    meaning:
      "An admission's shape misfit, rename or transition assessment (a save, restore or reprint that changes collection shapes) cannot read the project database right now: the PGlite database is stopped while the application borrows it, its worker is starting or stopping, or it stopped during the assessment. Nothing is admitted. Retry once the database settles. Params `{reason}` with `reason` `database-unavailable`.",
    repairNotes: "`{reason}`",
  },
  KST_HISTORY_TARGET_NOT_ACTIVATABLE: {
    fault: "user",
    fix: "Choose another history target with `view_revision`, or return to latest.",
    repairId: "choose-history-target",
    meaning:
      "The selected historical application cannot be activated from its retained admitted artifacts. Closed `reason`: `superseded` (a newer selection replaced it) · `artifacts-unavailable` · `runtime-incompatible` (the current runtime cannot run them) · `activation-failed`. Params `{reason}`. The selection remains visible and no source, schema or seed is rewound; choose another history target or return to latest.",
    repairNotes: "`{reason}`",
  },
  KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Post-bootstrap UI delivery outer protocol refused before live application — a malformed frame, wrong delivery identity or record order, payload hash mismatch, exceeded bound, false terminal proof, or EOF without a terminal witness. Closed `reason`: `shape` · `identity` · `sequence` · `payload-hash` · `limit` · `terminal-proof` · `incomplete`. Params `{reason,field}`. No refused native record reaches the visible Frames host. S5 streamed navigation reports `identity` when a navigation admission, a Router level call or a level's `delivery-open` does not match the accepted attempt. The same refusal after live application began is KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY.",
    repairNotes: "`{reason,field}`",
  },
  KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY: {
    fault: "system",
    repairId: "reload-exact-predecessor",
    meaning:
      "Post-bootstrap UI delivery outer protocol refused after live application began — a malformed frame, wrong delivery identity or record order, payload hash mismatch, exceeded bound, false terminal proof, or EOF without a terminal witness, after the delivery had already changed the visible document. Closed `reason`: `shape` · `identity` · `sequence` · `payload-hash` · `limit` · `terminal-proof` · `incomplete`. Params `{reason,field}`. No refused native record reaches the visible Frames host; the torn document closes all island operations and attempts the host-issued exact predecessor reload.",
    repairNotes: "`{reason,field}`",
  },
  KST_IMAGE_TRANSITION_PENDING: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      'A server-only image transition has closed new island actions and query refreshes while the predecessor\'s durable host outcomes drain and successor Frames stream. Params `{reason:"transition-pending"}`. The call refuses locally before network execution and can retry after the transition settles. The gateway answers the same refusal (409) to a server call under a release it no longer serves to that document, as from a page that has not yet installed a promoted successor.',
    repairNotes: "`{reason}`",
  },
  KST_UI_DELIVERY_FAILED_AFTER_APPLY: {
    fault: "system",
    repairId: "reload-exact-predecessor",
    meaning:
      'A post-bootstrap UI delivery failed after live application began. The torn document closes all island operations and attempts the host-issued exact predecessor reload. For a current route-level delivery the host selects the recovery: the last browser-confirmed completed URL and image, never a partly painted route. This includes an authored error record in a server route level that no browser-live `<Errored>` encloses (an `<Errored>` inside a server component is server-only markup). A delivery that a newer navigation retired closes `superseded` and never reports this code. Params `{reason:"terminal-ui-delivery"}`.',
    repairNotes: "`{reason}`",
  },
  KST_UI_DELIVERY_REFUSED_BEFORE_APPLY: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      'A post-bootstrap UI delivery was refused before live application. The predecessor remains selected; a successor is reported held and may retry only on a later authorized signal. In S5 a route level refused before application reaches an enclosing authored `<Errored>`; with none, the browser loads the destination as an ordinary document and reports this code (KST_UI_NAVIGATION_STEP_REFUSED when the host refused the level with a coded reason). Params `{reason:"preapplication-refusal"}`.',
    repairNotes: "`{reason}`",
  },
  KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'A native Frame write targeted an element, hole or segment placeholder inside a client-owned island, including one introduced by later markup, before the delivery\'s live application began. Params `{reason:"protected-range"}`. The record is refused before forwarding. The same refusal after live application began is KST_UI_NATIVE_WRITE_IN_ISLAND_AFTER_APPLY.',
    repairNotes: "`{reason}`",
  },
  KST_UI_NATIVE_WRITE_IN_ISLAND_AFTER_APPLY: {
    fault: "system",
    repairId: "reload-exact-predecessor",
    meaning:
      'A native Frame write targeted an element, hole or segment placeholder inside a client-owned island, including one introduced by later markup, after the delivery\'s live application began. Params `{reason:"protected-range"}`. The record is refused before forwarding; the torn document closes all island operations and attempts the host-issued exact predecessor reload.',
    repairNotes: "`{reason}`",
  },
  KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Native slot markers, occurrence address or typed slot arguments differ from the admitted island contract, before the delivery\'s live application began. Params `{reason:"slot-binding"}`. The record is refused before forwarding. The same refusal after live application began is KST_UI_SLOT_BINDING_MISMATCH_AFTER_APPLY.',
    repairNotes: "`{reason}`",
  },
  KST_UI_SLOT_BINDING_MISMATCH_AFTER_APPLY: {
    fault: "system",
    repairId: "reload-exact-predecessor",
    meaning:
      'Native slot markers, occurrence address or typed slot arguments differ from the admitted island contract, after the delivery\'s live application began. Params `{reason:"slot-binding"}`. The record is refused before forwarding; the torn document closes all island operations and attempts the host-issued exact predecessor reload.',
    repairNotes: "`{reason}`",
  },
  KST_UI_DELIVERY_SUPERSEDED: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      'A queued refresh or promotion was superseded by a newer authoritative delivery before its result became current. In S5 a route level the host ended because a commit moved its data past the render\'s accepted head is re-issued in its attempt up to three times; the next such end refuses with this code before application. Deliberate retirement by a newer navigation is a normal `superseded` outcome and is not reported. Params `{reason:"superseded"}`.',
    repairNotes: "`{reason}`",
  },
  KST_PROGRAM_HEAD_CONFLICT: {
    fault: "user",
    fix: "Re-read the program with `read_programs` and resend with `currentHead` as the expected head, as an update if the Program ID exists or a create if it is missing.",
    repairId: "refresh-program-head",
    meaning:
      "Program head conflict — `create` named a Program ID that already exists (`exists`), `update` named one that does not (`missing`), or `update`'s expected head is not the current settled head (`stale-head`). A live ephemeral program exists too: its settled in-memory head is the current head, and a durable create naming it refuses `exists` with that head, or with `currentHead` null before its first settlement. Nothing is written and no revision is overwritten; an identical retry of a save that already committed settles as saved instead. The Plan 3 activation gate raises `missing` for an unknown Program ID. Params `{reason,programId,currentHead}` use `ProgramHeadRepairParams` below.",
    repairNotes: "`{reason,programId,currentHead}`",
  },
  KST_USER_PROGRAM_REQUIRES_AUTH: {
    fault: "user",
    fix: "Create the program under a fresh Program ID, which is project-scoped, or ask the user to set `auth.enabled: true` in karst.config.json and restart.",
    repairId: "use-project-program-scope",
    meaning:
      'Program scope refused — a `user` program, one user\'s private program, is admitted only with auth enabled. With auth disabled, a create, save or update of one writes nothing. Params `{scope:"user"}`.',
    repairNotes: "`{scope}`",
  },
  KST_PROGRAM_STORE_RECORD_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program store refused a request, record or reference — the internal request is malformed or exceeds its bound, a record is malformed, tampered or unreadable, belongs to another Project Instance (clone or foreign store), does not carry its own identity or belongs to another program, is missing though a pointer or request names it, or disagrees with an existing immutable record of the same id; or the store root under `.karst/state` is not a real directory. Nothing is served from the refused record and the durable head is unchanged. Params `{reason,record}` use `ProgramStoreFaultRepairParams` below.",
    repairNotes: "`{reason,record}`",
  },
  KST_PROGRAM_SAVE_UNSETTLED: {
    fault: "system",
    retry: true,
    repairId: "retry-program-save",
    meaning:
      "Program save not settled — a durable write failed or its outcome could not be confirmed after re-reading durable state. `not-committed`: the preceding durable head and history stand. `unknown`: the write may have committed. No success was acknowledged. Params `{outcome,programId}` with `outcome` `not-committed` or `unknown`; `programId` is null only when the failure preceded identifying the program.",
    repairNotes: "`{outcome,programId}`",
  },
  KST_PROGRAM_SERVER_BINDING_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program server activation binding refused — the program server successor message (`binding.server.program`) or a native query call it bound is refused. `target-mismatch`: at activation, an external target row of the server successor is not the source image's `external-image` `esm` partition (`field` `externalTargets.<slot>`; nothing is admitted); at query call time, the selected image does not hold the authenticated native query source declaration or its executable route (`field` `nativeQuerySources.<member>`, such as `selectedImage` or `executableRoute`). `activation-reused`: the message reuses an activation id already presented to this module executor (`field` `activationId`; the executor records every id before posting the activation, a failed attempt included, and the pinned worker keeps its own advisory record); nothing is admitted. The source image is unchanged. An undecodable message, record or unit refuses KST_EXECUTION_UNIT_UNDECODABLE instead. Retired reasons (not reused): `malformed`, `noncanonical` and `unsupported-abi` (the successor decode refuses KST_EXECUTION_UNIT_UNDECODABLE), `roster-mismatch` and the digest form of `target-mismatch` (the host no longer re-links the program or recomputes a partition digest; it trusts the issuer's ids). Params `{reason,field}` use `ProgramServerBindingRepairParams` below.",
    repairNotes: "`{reason,field}`",
  },
  KST_PROGRAM_SOURCE_IMAGE_UNPROVEN: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program server source image not proved — the envelope names a source `ReleaseImageId` other than the pinned worker's image, and the live worker does not already serve that image as an unchanged-execution alias under its own `ServerExecutionImageId`. Equal names or module bytes are not correspondence. Nothing is admitted. Params `{reason,sourceReleaseImageId,pinnedReleaseImageId}` with `reason` `unproved-image-alias`.",
    repairNotes: "`{reason,sourceReleaseImageId,pinnedReleaseImageId}`",
  },
  KST_PROGRAM_EXTERNAL_BINDING_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program server external binding unavailable in the pinned source image — a server-projection link names a module that is not a served server module (`module-missing`) or an export its namespace lacks (`export-missing`), binds a non-function export with the call ABI (`export-not-callable`; the call ABI is only for function and component declarations, every other export binds live with `live-value/1`, which admits any own namespace member), or a library environment row names a package the image does not link (`package-missing`, with `module` the specifier and `export` the imported name). Submission derives each envelope against the image it names, so under an exact or alias binding this is a host invariant failure; a user-side export removal surfaces earlier through reconciliation and suspension. Application NF targets keep KST_WORKER_TARGET_UNAVAILABLE. Nothing is admitted and the source image is unchanged. Params `{reason,module,export}` use `ProgramServerTargetRepairParams` below.",
    repairNotes: "`{reason,module,export}`",
  },
  KST_PROGRAM_LINK_REFUSED: {
    fault: "user",
    fix: 'Use named imports, import into server code only modules the server image serves and no `"use server"` state into client code; on `server-image-unavailable`, wait for delivery and resubmit.',
    repairId: "revise-program-link",
    meaning:
      'Program link refused at save — a program module\'s application import cannot be bound for the projection that references it: the import is a namespace import (`namespace-import`, `projection: null`); the link crosses the wrong way (`wrong-projection`: a server-projection link to a module the accepted server image at the selector does not serve, or a client-projection link to `"use server"` module state); or the selector has no retained delivery, so no served server-module set exists to bind a server link against (`server-image-unavailable`). A missing application export refuses earlier as KST_UNRESOLVED_IMPORT. Nothing is saved. Params `{reason,projection,importingModulePath,localName,module,export}` use `ProgramLinkRepairParams` below.',
    repairNotes: "`{reason,projection,importingModulePath,localName,module,export}`",
  },
  KST_PROGRAM_SUCCESSOR_REQUIRED: {
    fault: "user",
    fix: "Edit the program so a new revision is admitted against current source, or wait for an open mount to activate it, then save or use that successor revision.",
    repairId: "resubmit-program",
    meaning:
      "Program revision runs here only through a qualified successor — re-admitting an existing revision's unchanged source at an accepted occurrence succeeds but produces different material (for example an export changed from a constant to a function, so its call ABI changed, or a new library partition), so that exact revision cannot run there; a qualified successor of the same source can. Nothing is written. A save of a live ephemeral program at the durable occurrence reports it with KST_PROGRAM_SAVE_REFUSED `incompatible`: activate the program, then save naming the successor its activation wrote. The program's head is never suspended for this; its first activation there writes the qualified successor. A live mount's reveal and an attachment entry at a new base surface this judgement as KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending` instead, since that judgement is itself the activation; the attachment entry then moves to the successor. The message names the first differing material field. Params `{reason,projection,importingModulePath,localName,module,export}`: `reason` is `successor-required` and the binding params are null.",
    repairNotes:
      '`{reason,projection,importingModulePath,localName,module,export}` (`reason: "successor-required"`, binding params null)',
  },
  KST_PROGRAM_PACKAGE_NOT_PROVIDED: {
    fault: "user",
    fix: "Call dependency_add with name set to `package`, then submit the module again; in a program chat, which has no dependency tools, drop the import or ask the user to have it added.",
    repairId: "add-direct-dependency",
    meaning:
      "Program package import refused — `missing-dependency`: a program module's projection imports a bare package the project does not already provide to that projection (client: an installed `browser-solid` export; server: an installed server-module export). Admission neither installs the package nor asks to; the repair is the `dependency_add {name}` tool call with the `package` param, after which the module is submitted again. An import a program cannot bind (a Node builtin, an unadmitted client package or export, a server capability in client code) is KST_PROGRAM_IMPORT_NOT_BINDABLE. A program module that declares a collection is KST_PROGRAM_DECLARES_COLLECTION. Nothing is saved. Params use `ProgramPackageRepairParams` below.",
    repairNotes:
      "for `missing-dependency` (call `dependency_add {name: package}`) `{reason,specifier,package,importingModulePath,projection}`",
  },
  KST_PROGRAM_DECLARES_COLLECTION: {
    fault: "user",
    fix: "Move the collection declaration into the application module targetModulePath names and import it into the program from there.",
    repairId: "move-collection-to-application",
    meaning:
      "Program declares a collection — a program module declares a collection, but the accepted application source owns all collection schemas. Move the declaration to application source and import it from there. Nothing is saved. Params `{reason,modulePath,collection,targetModulePath}`: `reason` is `canonical-schema-owner`, `modulePath` the program module, `collection` the collection name, and `targetModulePath` the first application module that declares a collection, else the first application module, else null; they use `ProgramSchemaOwnerRepairParams` below.",
    repairNotes: "`{reason,modulePath,collection,targetModulePath}`",
  },
  KST_PROGRAM_IMPORT_NOT_BINDABLE: {
    fault: "user",
    fix: "Remove the import from the program module, or bind the value another way: no Node builtins, only installed client package names, server capabilities only in server code.",
    repairId: "remove-program-import",
    meaning:
      "Program import not bindable — a program module imports something a program cannot bind. `node-builtin`: a `node:` builtin, which programs cannot bind yet. `server-package-unsupported` is a historical reason; server packages now bind through the exact admitted server host table. `client-package-unsupported`: a declared client dependency has no admitted root in the selected installed library partition or extension. The base Solid library and ecosystem packages bind only to their exact admitted identities; declaring a dependency alone does not supply runtime authority. `client-export-unsupported`: the selected library partition holds the package only as a dependency of another installed package (a held root) and offers only the names that package uses; the imported name is not one of them. `capability-unsupported`: client-projection code imports a server Karst capability. Server capabilities, including `karst/db`, `karst/auth` and `karst/storage`, require their exact admitted host bridge and the selected profile's crossing rules; `package` names the specifier's package (`karst`). Remove the import or bind the value another way. Nothing is saved. Params use `ProgramPackageRepairParams` below.",
    repairNotes: "`{reason,specifier,package,importingModulePath,projection}`",
  },
  KST_PROGRAM_SOURCE_INVALID: {
    fault: "user",
    fix: "Write one or more modules at distinct canonical paths under the target's one karst-programs/<slug>/ root, slug lowercase kebab-case; shrink an oversized program; move app files out of karst-programs/.",
    repairId: "fix-program-paths",
    meaning:
      "Program source refused — the submission has no module (`empty-program`), a path that is not a canonical module path (`invalid-path`, also an invalid Program ID with `path: null`), a path outside `karst-programs/<programId>/` (`outside-program`), a duplicate path (`duplicate-path`), admitted material over the store bound (`too-large`, `path: null`), or the accepted application source occupies the reserved `karst-programs/` root (`namespace-collision`). Nothing is saved. A program export may reuse a name another module exports (the `export-name-collision` reason is removed). Params `{reason,path}` use `ProgramSourceRepairParams` below.",
    repairNotes: "`{reason,path}`",
  },
  KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Program submission basis unavailable — no accepted source occurrence exists yet (`accepted-source-absent`), or no ready project session serves programs (`program-service-unavailable`, raised by the program agent tools). Nothing is saved. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_PROGRAM_SUBMISSION_BASIS_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program submission basis fault — accepted history answered the selector's load with another occurrence (`selector-mismatch`), or the installed dependency authority could not answer (`dependency-authority-unavailable`). Nothing is saved. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_PROGRAM_HISTORY_REQUEST_REFUSED: {
    fault: "user",
    fix: "Name a revision that read_programs lists; to promote, pick a canonical root outside karst-programs/ free of the listed `paths`, and first cut the program to at most 32 modules.",
    repairId: "revise-program-history-request",
    meaning:
      "Program restore, promotion or source read refused — the named revision is not in the program's history, or the program does not exist (`unknown-revision`; `read_programs` source reads raise it with `targetRoot: null`); the promotion target root is not a canonical project directory, lies under the reserved `karst-programs/` root, or yields a promoted path outside the module path grammar (`invalid-target-root`); a promoted path already exists in the accepted snapshot (`target-exists`, with `paths`); or the revision has more modules than one accepted source change carries (`too-many-files`, bound 32; promotion never splits into separate changes). Nothing is saved or submitted, and the program store is unchanged. Params `{reason,programId,revisionId,targetRoot,paths}` use `ProgramHistoryRepairParams` below.",
    repairNotes: "`{reason,programId,revisionId,targetRoot,paths}`",
  },
  KST_UI_NAVIGATION_STEP_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Streamed UI navigation step refused by the host. The host did not admit the current attempt's destination (`intent`), did not issue one of its route levels (`level`), or did not confirm its completed route (`receipt`). Closed `step` and `reason`: `intent` with `unmatched` (the image's Router matches no route for the URL), `unsupported` (the image's routes are not streamable, a destination level is unbound, or a level's declared search could not be validated), `adoption` (a named in-flight delivery cannot be adopted), `image-unavailable` (the mount or its image is no longer held) or `superseded` (the host already holds a newer intent); `level` with `superseded`, `issue-budget` (the level was already issued `UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1` = 4 times in its epoch), `target` (the level is outside the accepted destination or another live delivery holds it) or `image-unavailable`; `receipt` with `incomplete`, `mismatch` or `unsupported`. Params `{step,reason}`. An intent or level refusal of a route navigation precedes application: the browser loads the destination as an ordinary document, or an enclosing authored `<Errored>` receives the level refusal. Inside a levelled promotion, a level refusal before any promotion record applied also retains the predecessor (the retained promotion reports KST_UI_DELIVERY_REFUSED_BEFORE_APPLY); after one applied it is terminal and reports KST_UI_DELIVERY_FAILED_AFTER_APPLY, not this code. A receipt refusal leaves the recovery target at the last confirmed route. Answers for a retired attempt and a receipt refused as `superseded` are discarded without a diagnostic.",
    repairNotes: "`{step,reason}`",
  },
  KST_PROGRAM_ACTIVATION_NOT_STARTED: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program server activation not started — the module executor serves no live generation for the envelope's source `ReleaseImageId` under that exact alias key, or the host's serving state takes no hold on that image (retired or staged; `source-image-not-loaded`), that generation is draining, crashed or being replaced (`source-image-retiring`), the executor runs the browser guest context, which has no program server runtime (`executor-unsupported`), or the Worker's per-activation deadline handshake did not match the envelope's committed activation deadline (`handshake-malformed`). The activation id stays spent; nothing is instantiated and the source image is unchanged. Params `{reason,activationId,sourceReleaseImageId}` use `ProgramServerActivationRepairParams` below.",
    repairNotes: "`{reason,activationId,sourceReleaseImageId}`",
  },
  KST_PROGRAM_SERVER_INIT_FAILED: {
    fault: "user",
    fix: "Fix the program's server module initialization so it does not throw and finishes before the activation deadline, then edit the program again.",
    repairId: "resubmit-program",
    meaning:
      "Program server candidate initialization failed — module initialization of the admitted server projection threw (`initialization-threw`; `causeCode` is the thrown value's diagnostic code, absent for an uncoded authored throw), or the profile's activation deadline elapsed before initialization completed (`deadline-exceeded`). The deadline is cooperative: interpreted code stops at its next checkpoint, but a synchronous hang inside host ESM code can only be stopped by terminating the shared Worker (the parent watchdog; its other requests receive KST_SERVER_MODULE_UNAVAILABLE). The candidate's cells, bindings and callables are disposed; no entry is published; the application server, its compiled namespaces and every other program activation are untouched. Writes the candidate made to borrowed application state are not rolled back. An in-place update of a live activation (`updateProgram`, `POST /__karst/program-server/update`) raises the same code when re-evaluating the target's changed declarations throws or misses the activation deadline: `programRevisionId` is the target revision, every changed declaration reverts in place, and the activation keeps running its revision, entries and module state. Params `{reason,activationId,programRevisionId,causeCode}` use `ProgramServerInitializationRepairParams` below.",
    repairNotes: "`{reason,activationId,programRevisionId,causeCode}`",
  },
  KST_PROGRAM_DISPATCH_REFUSED: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program server dispatch refused — the activation id was never admitted by this executor, including all pre-restart ids (`unknown-activation`); it was admitted or attempted here but is no longer live: retiring, retired, failed initialization, or its generation retired or crashed (`retired-activation`); the host retired it to free a live-pin slot so a publication could activate (`pin-width-shed`: the host retires every activation of the oldest held non-current image, and its calls pending then refuse the same way; distinct from its owner's own retirement); or the activation publishes no entry with that id (`unknown-entry`), or an in-place update replaced its earlier entry (`superseded-entry`: a client still running that revision needs an activation of it). These refuse before execution. For `abandoned-in-flight`, the activation was disposed (retired by its owner or the host, shed, or its Worker drained at final disposal) during the invocation: the call ran and its outcome is unknown, so it is never dispatched again. Dispatch is only by host-issued activation and entry ids: no name search, public route or executor fallback. Project-service's activation owner is the only source of KST_PROGRAM_DISPATCH_REFUSED a page sees, using the client activation id (rewritten from the host's server activation id). A route the host reported unknown or retired, or one on a host that is no longer the release's, is re-established on the next call, update or report (a fresh activation of the client's revision; server module state restarts), and the refused call is retried once there; an `abandoned-in-flight` call is never retried, and the route is re-established at the next call. What reaches the page: the client activation is not issued to, or was already released by, the calling browser client (`unknown-activation`); its route was lost and its release is no longer retained, or its browser client was released while the open was in flight (`retired-activation`); the host shed its image and the release still names that host (`pin-width-shed`); a program without server entries or an entry absent from the route's revision (`unknown-entry`); or an entry an in-place update replaced, after the one retry on the client's route (`superseded-entry`); or a call whose activation was disposed while it ran (`abandoned-in-flight`, an unknown outcome; the mount keeps running). The page stops the mount on `unknown-activation`, `retired-activation` and `pin-width-shed` for its own activation. Params `{reason,activationId,entryId}` use `ProgramServerDispatchRepairParams` below.",
    repairNotes: "`{reason,activationId,entryId}`",
  },
  KST_CALLABLE_OUTSIDE_INVOCATION: {
    fault: "user",
    fix: "Call the interpreted function only while its invocation runs: await it there instead of keeping it for a timer, microtask or later request.",
    repairId: "read-during-invocation",
    meaning:
      "Interpreted server callable ran outside its invocation — an interpreted closure that crossed to host code was called with no invocation frame (`no-invocation`, for example a retained callback called from a later request) or after its own invocation ended (`drained-invocation`), in application code or a program. A call on another instance's frame refuses KST_CALLABLE_HANDLE_INVALID `foreign-instance`, and after the instance retired KST_CALLABLE_HANDLE_INVALID `retired-instance`. Interpreted `catch` cannot intercept it. An `await` continuation or `.then` callback resumes on its invocation's frame. Floating work (an async call nobody awaited, a host Promise's `then`, `catch` or `finally` callback) keeps that frame after the invocation answered until it ends, so it finishes as under `\"use esm\"`; past the invocation deadline it refuses KST_SERVER_DEADLINE_EXCEEDED instead. A synchronous host caller receives the refusal; one raised with no host caller (a timer or microtask callback, where the async context still carries the ended frame) retires only that program activation, which the executor reports, or is reported as a linked callback fault in application code, and never crashes the shared Worker. An invocation ends when its result settles and its floating work ends, at its invocation deadline (KST_SERVER_DEADLINE_EXCEEDED), or when its instance retires (KST_PROGRAM_DISPATCH_REFUSED `retired-activation` for a program); a synchronous hang inside host ESM code can only be stopped by terminating the shared Worker. Params `{reason}` with `reason` `no-invocation` or `drained-invocation`.",
    repairNotes: "`{reason}`",
  },
  KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED: {
    fault: "user",
    fix: "Move JSX out of the program's server code into a client component, and remove unsupported effects from readonly query sources.",
    repairId: "rewrite-unsupported-program-form",
    meaning:
      "Program server construct not executable — the server projection evaluated JSX, which has no server renderer (`jsx-unsupported`, `specifier: null`), or a program readonly query source has unsupported effects (`environment-unsupported`, naming the source module and export). Assembly refuses server-owned JSX at save with KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`. Server package imports are supported through exact admitted host bindings; unavailable package bindings report KST_PROGRAM_EXTERNAL_BINDING_MISSING. Params `{reason,specifier}`.",
    repairNotes: "`{reason,specifier}`",
  },
  KST_ISLAND_MODULE_SCOPE_UNSUPPORTED: {
    fault: "user",
    fix: "Move top-level side effects into an exported function called from onSettled, and move unread top-level bindings to a server-only file or delete them.",
    repairId: "move-island-scope-code",
    meaning:
      'A page with server-owned components ships the browser the module scope of each file its client components read, whole, so that scope may hold only what the browser needs. Closed `reason`: `scope-side-effect` — the file, or a file it imports for effect, has a top-level statement (`Editor.displayName = "Editor"`, `globalThis.x = 1`): move the effect into an exported function called from `onSettled`, or delete the assignment · `unused-scope-binding` — a top-level binding no client component reads: move it to a file only server code imports, or delete it. A whole-page client document admits both. Params `{reason,slot}`, `slot` naming the file\'s `<module-scope>`.',
    repairNotes: "`{reason,slot}`",
  },
  KST_PROGRAM_CLIENT_IMAGE_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program client image not established at issuance — the accepted occurrence the client record is issued from has no retained delivery naming a client artifact (`image-unavailable`), so no client image binds the source the successor would run against. Nothing is issued. Params `{reason,acceptedRevisionId,acceptedRecordId}`.",
    repairNotes: "`{reason,acceptedRevisionId,acceptedRecordId}`",
  },
  KST_PROGRAM_CLIENT_ROSTER_STALE: {
    fault: "user",
    fix: "Edit the program against current application source: re-point or drop an import whose export is gone, and adapt uses of an export whose shape changed.",
    repairId: "readmit-program",
    meaning:
      "Program client roster no longer resolves against the client image — the image's accepted source no longer declares an exported binding a saved client roster row targets (`roster-unresolved`, naming the row), or the saved client projection re-derives a different roster row, environment row or cross-host row set against it (`roster-changed`, naming the first differing roster row, or null fields for an environment or cross-host difference; for example an export changed from a constant to a function, so its call ABI changed). The saved revision is not re-linked silently; nothing is issued. Params `{reason,importingModulePath,localName,module,export}` use `ProgramClientRosterRepairParams` below.",
    repairNotes: "`{reason,importingModulePath,localName,module,export}`",
  },
  KST_PROGRAM_CLIENT_BINDING_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program client binding target unavailable in the installed image — at bind, a roster row's declaring module has no live slot (`module-missing`), the module has neither the component entry slot nor the module-scope binding (`export-missing`), a `linked-call/1` row resolves to a non-function (`export-not-callable`), the module scope threw an application error while it first initialized (`initialization-failed`; the bind result keeps the error as `cause`), a shared host binding disagrees with its environment row (`environment-unsupported`), the installed image lacks the selected base-library or exact per-specifier ecosystem namespace, its admitted identity, or the program closure cannot load under the document's existing partition/extension binding (`library-unavailable`), or that namespace lacks the imported name (`export-missing`, with `module` the specifier); or, after bind, the instantiation resolves a slot the message did not bind (`binding-missing`). No name search or fallback runs. After bind it is thrown as an interpreter host abort, which interpreted `catch` cannot intercept. Params `{reason,module,export}` use `ProgramClientTargetRepairParams` below.",
    repairNotes: "`{reason,module,export}`",
  },
  KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program client image binding not current — at bind, no client image is exactly installed (`image-unavailable`: none booted, a live patch in flight, or a successor partly landed) or the installed image is not the message's `clientReleaseImageId` (`image-mismatch`); after bind, a resolve ran after the image's supersession signal (fired synchronously before any successor slot body is visible: a patch or binding-only reveal, a cold replacement or reset), after a successor reveal started, the image changed or the store was replaced (`image-superseded`). It is thrown as an interpreter host abort; values a resolve already returned are not re-checked, so the program owner disposes on the signal. Registry slots are rewritten in place, so a stale binding would read successor declarations through the predecessor's link. A running mount instead follows a prepared or binding-only patch reveal's successor when the host's verdict qualifies its program for the successor image: the binding advances to the successor's reveal generation and nothing is disposed. The mount stops with this code when the verdict does not qualify it (`rebind-unqualified`), or when following threw (the binding's advance or the host's `onRebinding` hook), a followed successor did not install whole, or the program declarations reading a module-scope row it re-ran failed to re-evaluate (`rebind-failed`; the failure's cause is the thrown value or the KST_PROGRAM_CLIENT_UPDATE_FAILED diagnostic). A cold replacement, a live apply, a reset, or a signal during startup carries no successor and stops as `image-superseded`. The host issues a fresh successor message against the current image. Params `{reason,boundReleaseImageId,installedReleaseImageId}` use `ProgramClientImageRepairParams` below.",
    repairNotes: "`{reason,boundReleaseImageId,installedReleaseImageId}`",
  },
  KST_PROGRAM_CROSS_HOST_PORT_UNBOUND: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program client cross-host call has no dispatch port — a client cross-host cell was called before the host bound its dispatch port. The call throws an interpreter host abort synchronously instead of returning a Promise, so interpreted `catch` cannot intercept it and it stops the instance; it is not retried or routed by name. Params `{reason,entryId}` with `reason` `dispatch-unbound`.",
    repairNotes: "`{reason,entryId}`",
  },
  KST_PROGRAM_CLIENT_RENDER_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program client render refused by the host — a Solid hydration context is active (`hydration-active`: program instances render client-only, so a mount refuses before instantiating and a running instance's next entry refuses instead of claiming server nodes); the program publishes no client entry with the requested id (`entry-missing`); the installed image's served library namespace lacks a `@solidjs/web` or `solid-js` export the adapter binds (`library-incomplete`, `detail` the name); the page installs no program host (`host-missing`, `detail` the Program ID; raised by `@karst/client-executor`'s `Program` mount, which shows a visible coded stopped notice and reports a `stopped` status instead of rendering nothing; that mount reports a host whose `mount` threw as `system-abort` with the throw as `detail`); or an adapter invariant failed (`adapter-invariant`: a non-root element was never placed in its parent template, a delegated event was not registered at instantiation, an unknown environment slot, a second render of one instance); or an instance stopped on a system-fault cause that carries no reasoned program diagnostic of its own (`system-abort`, `detail` the cause's code and message: an interpreter error whose row is `system` (KST_INTERPRETER_EVALUATION_INVALID that is not a deadline, KST_RELAXED_VALUE_AT_STRICT_CROSSING), or another system-fault host abort). At mount it is a startup refusal and nothing stays mounted; during an entry it is thrown as an interpreter host abort and stops the instance. A stop whose cause is a system-fault interpreter host abort (KST_PROGRAM_CLIENT_BINDING_MISSING-KST_PROGRAM_CLIENT_RENDER_REFUSED, KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING) reports that abort's own diagnostic, not KST_PROGRAM_CLIENT_INSTANCE_STOPPED. Params `{reason,detail}` use `ProgramClientRenderRepairParams` below.",
    repairNotes: "`{reason,detail}`",
  },
  KST_PROGRAM_CLIENT_JSX_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the children attribute or textContent beside children, pass a function or assignable binding to ref, and put only functions in component position.",
    repairId: "rewrite-unsupported-program-form",
    meaning:
      "Program client JSX form not supported by the browser adapter — an intrinsic element carries a `children` attribute (`children-attribute`), `textContent` together with children (`text-content-with-children`; both are guards, since program qualification refuses them first as KST_EXECUTION_PROFILE_UNSUPPORTED kinds), a `ref` that is neither a function, an array nor an assignable binding (`ref-not-assignable`), or a component position evaluates to a non-function (`component-not-callable`, `tag` the value's type). It is thrown as an interpreter host abort while the template is built, before anything of it is revealed, and stops the instance. Params `{reason,tag}` use `ProgramClientJsxFormRepairParams` below.",
    repairNotes: "`{reason,tag}`",
  },
  KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED: {
    fault: "user",
    fix: "Reduce the work each program render, reactive read and event handler does, for example by bounding loops or splitting a large component.",
    repairId: "reduce-iteration-or-split-node",
    meaning:
      "Program client execution exceeded its resources — the instance's host-to-interpreted entries (renders, reactive reads, event handlers and other callbacks) share `invocationResources` allocation and execution-time accounting until a host timer runs. Microtask continuations cannot replenish it. Charging past `allocation` refuses `allocation-exhausted`; spending more than `deadlineMs` inside entries refuses `deadline-exceeded`. Nested execution time counts once and suspension time is free. Module initialization uses `activationResources`; disposal and synchronous update transactions retain finite independent entry budgets. Fuel exhaustion stays KST_FUEL_EXHAUSTED. It is thrown as an interpreter host abort and stops the instance, except during an update attempt that reverts. Params `{reason,budget}` use `ProgramClientResourceRepairParams` below.",
    repairNotes: "`{reason,budget}`",
  },
  KST_PROGRAM_CLIENT_INSTANCE_STOPPED: {
    fault: "user",
    fix: "Fix the program code that threw or aborted (causeCode names an abort), or catch ordinary errors in an Errored boundary, then edit the program again.",
    repairId: "resubmit-program",
    meaning:
      "Program client instance stopped on a user-fault cause — module initialization or the first render threw (`startup-failed`; the mount resolves as refused and nothing stays mounted); an interpreter or host abort ended an entry (`aborted`: fuel KST_FUEL_EXHAUSTED, nested-entry cap KST_EVALUATION_DEPTH_EXCEEDED, allocation or deadline KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED, an unsupported JSX form KST_PROGRAM_CLIENT_JSX_UNSUPPORTED, a callable-handle refusal KST_CALLABLE_HANDLE_INVALID, or another user-fault interpreter host abort); an ordinary authored or host error escaped every authored `Errored` boundary (`uncaught-error`); or an entry threw while the instance's root was disposing (`cleanup-failed`: the throw is recorded so Solid's owner walk completes, and the first one is reported after disposal). A system-fault cause (KST_INTERPRETER_EVALUATION_INVALID other than a deadline, KST_PROGRAM_CLIENT_BINDING_MISSING-KST_PROGRAM_CLIENT_RENDER_REFUSED, KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING, or a coded fault of the installed client runtime such as KST_SITE_IDENTITY_CORRESPONDENCE_INVALID) reports its own system diagnostic instead (KST_PROGRAM_CLIENT_RENDER_REFUSED `system-abort` for one without its own), because one code has one fault; a user-fault runtime fault names its code as `causeCode`. An abort never renders as an authored error: from the aborting entry on, every entry of the instance refuses with the instance's stop abort, and an entry that returns after a stop set during it throws that abort instead of returning, so no interpreted fallback runs; a static or application fallback may be built and is disposed before paint. The instance's host boundary keeps the throw from application boundaries and from halting the document's reactive system. The instance disposes its root at the next microtask; borrowed application state is untouched, and ordinary authored errors caught by an authored `Errored` keep their identity and do not stop the instance. After disposal the interpreted instance is retired: a held host-side closure entered later throws KST_INTERPRETER_EVALUATION_INVALID to its caller and runs no interpreted code. `causeCode` is the abort's code, or null for an authored or other uncoded throw. Params `{reason,activationId,programRevisionId,causeCode}` use `ProgramClientStopRepairParams` below.",
    repairNotes: "`{reason,activationId,programRevisionId,causeCode}`",
  },
  KST_PROGRAM_CLIENT_ENTRY_INVALID: {
    fault: "user",
    fix: "Give the program exactly one default export across its modules, and make it a client component.",
    repairId: "resubmit-program",
    meaning:
      "Program client entry refused — the program's client entries are every exported client component (`client:<modulePath>#<name>`), and its default mount entry is the default-exported one. Assembly refuses a program with more than one default export across its modules (`ambiguous-default`: no mount root is chosen by order) or whose default export is not a client component (`default-not-component`); nothing is saved. A program without an exported component still saves; a mount that names no entry refuses when the program has no default-exported component (`no-default-entry`, `candidates` the entries it does publish) and nothing is mounted. Params `{reason,candidates}` use `ProgramClientEntryRepairParams` below.",
    repairNotes: "`{reason,candidates}`",
  },
  KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Program cross-host link cannot bind at instantiation — a client projection carries cross-host rows but the instantiating environment binds no cross-host resolver (`resolver-missing`). Cross-host rows exist only on the client projection (server entries are dispatched by the host); linking and program qualification refuse a server partition that carries them. Each row binds only the resolver\'s cell for its exact `localSlot`; no name search or fallback runs. Rows naming one server entry share one function per instance, as the compiled `"use server"` reference is one module-scope value every importer shares. Nothing is instantiated. It is thrown as an interpreter host abort. Params `{reason,localSlot,entryId}` name the first row.',
    repairNotes: "`{reason,localSlot,entryId}`",
  },
  KST_PROGRAM_ACTIVATION_NOT_READY: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Program activation not ready — a new activation needs qualified compatibility of the saved head with the current accepted source occurrence, and that is not settled yet: startup recovery has not completed (`recovery-pending`), no source is accepted yet (`accepted-source-absent`), or no compatibility is recorded for (head, occurrence) or its settlement is incomplete (`compatibility-pending`; an activation that reports it — a page mount, a mounted program's reveal of any revision or an attachment succession — leaves a standing demand that requalifies that program at the current occurrence, following newer occurrences and retrying a fault after its backoff a bounded number of times, which is how a program's first activation after a change requalifies it; status reads report it and schedule nothing), or the running or head revision re-admits at the occurrence only through a qualified successor of the same source, which that activation's standing demand writes (`successor-pending`; the page's status re-read on the change event reopens the mount on it or shows the suspension or fault that replaced it; an attachment entry moves to it, or is suspended KST_ATTACHMENT_SUSPENDED `program-suspended` when it is behind an author's save that no successor can reach). The activation owner adds two retryable reasons: the page runs the active release but the gate is at another occurrence, because promotion of newer source has not landed (`release-pending`), and the head or its occurrence moved while the activation was being opened, whose reference is released again (`head-moved`). Nothing is activated; existing activations are untouched and source acceptance never waits on this. Params `{reason,programId,acceptedRevisionId,acceptedRecordId}` use `ProgramActivationPendingRepairParams` below.",
    repairNotes: "`{reason,programId,acceptedRevisionId,acceptedRecordId}`",
  },
  KST_PROGRAM_IMAGE_NOT_CURRENT: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Program activation asked against an image that is not current — the requested image was not delivered from the occurrence the saved head is eligible at; the activation owner answers it also for a page release that is not the gateway's active promotion, with null selector fields. Retrying the same image never succeeds: the browser installs the current release and asks again with its image. Nothing is activated; existing activations are untouched. Params `{reason,programId,acceptedRevisionId,acceptedRecordId}`, `reason` `image-not-current`.",
    repairNotes: "`{reason,programId,acceptedRevisionId,acceptedRecordId}`",
  },
  KST_PROGRAM_SUSPENDED: {
    fault: "user",
    fix: "Fix the causes in the diagnostics that follow this one, then edit the program so an admitted update clears the suspension.",
    repairId: "resubmit-program",
    meaning:
      "Program suspended against the current source — the settled compatibility of the saved head with the current accepted occurrence is `suspended`, or a suspension names the head at that occurrence. The head and its history are preserved and source continues; the suspension's own coded diagnostics follow this one and carry their typed repairs. A suspension naming another revision never suspends the head. An admitted update clears it; no model run starts. Params `{reason,programId,revisionId,acceptedRevisionId,acceptedRecordId}` use `ProgramSuspendedRepairParams` below.",
    repairNotes: "`{reason,programId,revisionId,acceptedRevisionId,acceptedRecordId}`",
  },
  KST_PROGRAM_RECONCILIATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program compatibility reconciliation fault — reconciliation could not settle one program against a durable accepted occurrence: history held the occurrence's load (`occurrence-unavailable`), preparation had no basis (`preparation-refused`, e.g. KST_PROGRAM_SUBMISSION_BASIS_FAILED), a store write stayed unconfirmed after resolving from durable state (`settlement-unsettled`, KST_PROGRAM_SAVE_UNSETTLED), a store fault (`store-fault`, KST_PROGRAM_STORE_RECORD_INVALID), or another failure (`unexpected`). The program stays ineligible (KST_PROGRAM_ACTIVATION_NOT_READY `compatibility-pending` carries this diagnostic); source serving is never held. The program's standing demand retries after a doubling backoff, a bounded number of times; after that its next activation starts a new demand, which runs once the current backoff has passed. Params `{reason,programId,causeCode,acceptedRevisionId,acceptedRecordId}` use `ProgramReconciliationFaultRepairParams` below.",
    repairNotes: "`{reason,programId,causeCode,acceptedRevisionId,acceptedRecordId}`",
  },
  KST_PROGRAM_ROW_OUTSIDE_ISLAND: {
    fault: "user",
    fix: "Remove the program's import of the named module export, which this island page does not ship to the browser.",
    repairId: "remove-program-import",
    meaning:
      "Program client roster row outside the island closure — at bind on an island document (an SSR page whose root is server-owned), the installed image holds only the application modules and declarations its islands read, and a roster row names one it does not ship (`outside-island-closure`). The same program binds on a whole-root page. Nothing is mounted. Params `{reason,module,export}` name the first such row.",
    repairNotes: "`{reason,module,export}`",
  },
  KST_PROGRAM_CALL_VALUE_NOT_JSON: {
    fault: "user",
    fix: "Pass and return only plain JSON values at the named path (no undefined members, functions, Map, Date or class instances), with arguments under 32 KiB.",
    repairId: "resubmit-program",
    meaning:
      "Program server call value is not JSON — program server calls (`POST /__karst/program-server/invoke`) carry arguments and results as JSON, like the `/_server` operation wire, and a value is one `JSON.parse(JSON.stringify(value))` would not reproduce exactly: `undefined` inside an array or object, a function or closure, symbol or bigint, a non-finite number or -0, a sparse array, a non-plain object (Map, Set, Date, class instance), an accessor or symbol key, or a cycle. The Worker checks the arguments before the entry runs (`argument-not-json`; nothing ran) and the value the program returned before it is copied out of the Worker (`result-not-json`; the call already ran and its effects stand). Nothing is coerced. A top-level `undefined` result is carried as an absent value, not refused. `path` names the first such location (`$` the whole result or the argument list, `$.a[0]` a member). The page's program mount host (`@karst/browser-shell`) gives the same `argument-not-json` verdict before sending a cross-host call, and refuses `argument-too-large` (`path` `$`) when the call's JSON request exceeds the project gateway's 32 KiB request bound; neither is sent. Params `{reason,activationId,entryId,path}`.",
    repairNotes: "`{reason,activationId,entryId,path}`",
  },
  KST_PROGRAM_SERVER_HOST_UNREACHABLE: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Program server host unreachable — project-service could not reach the host side of a program activation: a host control request (`/__karst/program-server/*`) failed in transport, timed out or answered a non-200 transport refusal, for example the host process is gone or its bearer token changed. Every host control request is bounded. An activation whose `activate` answer was lost is retired best-effort; a retirement the host could not be reached for is retried on later opens and releases while that host is active. A transport failure against a host that is no longer the active promotion's drops the route instead (KST_PROGRAM_DISPATCH_REFUSED `retired-activation`). Nothing is routed by name or to another activation. A refused call may already have run on the host; its effects stand. Params `{reason,activationId,entryId}`: `reason` is `host-unreachable`; the client activation id for a call, the server activation id for an activation, null before one is minted; `entryId` null outside a call.",
    repairNotes: "`{reason,activationId,entryId}`",
  },
  KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program server activation not established — project-service reached the host side of a program activation but could not establish it: the host answered 200 with a body that is not the protocol's answer, an uncoded activation refusal, or an activation whose id, revision, source image or published entries differ from the issued envelope (`host-answer-invalid`); the page release's client or server image could not be established from its promotion's publication and accepted delivery (`image-unavailable`); or server envelope issuance failed in project-service with an uncoded error (`issuance-failed`). An activation that differs from its envelope is retired best-effort. Nothing is routed by name or to another activation. Params `{reason,activationId,entryId}`: the client activation id for a call, the server activation id for an activation, null before one is minted; `entryId` null outside a call.",
    repairNotes: "`{reason,activationId,entryId}`",
  },
  KST_PROGRAM_SERVER_ROSTER_STALE: {
    fault: "user",
    fix: "Edit the program against current application source: re-point or drop an import whose export is gone, and adapt uses of an export whose shape changed.",
    repairId: "readmit-program",
    meaning:
      "Program server roster no longer resolves against the server image — at server successor issuance, the image's accepted source no longer declares an exported binding a saved server roster row targets (`roster-unresolved`, naming the row), or the saved server projection re-derives a different roster or environment row set against it (`roster-changed`, naming the first differing roster row, or null fields for an environment difference). Requalification normally suspends such a revision first; this refusal keeps issuance from linking something else before it has. Nothing is activated. Params `{reason,releaseImageId,importingModulePath,localName,module,export}` use `ProgramServerRosterRepairParams` below.",
    repairNotes: "`{reason,releaseImageId,importingModulePath,localName,module,export}`",
  },
  KST_PROGRAM_SERVER_UPDATE_REFUSED: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program server in-place update refused — an update of a live activation to a target revision's server successor message (`updateProgram`, `POST /__karst/program-server/update`) cannot apply in place: the message names a source image that is neither the activation's image nor an unchanged-execution alias of the activation's generation (`image-mismatch`; an activation is rekeyed in place to an alias its generation serves after an ordinary in-place update, and otherwise a source edit moves the client's route to an activation of the new image) or another execution profile (`profile-changed`); a module of the target is not a root file of the target project (`modules-changed`; an added module initializes in the update and a dropped one retires at commit, so a call to its entry refuses KST_PROGRAM_DISPATCH_REFUSED `superseded-entry`), a changed module-level statement that is not a declaration (`module-statement-changed`), a load-time write to kept module state that would not replay in place (`module-state-written`), a changed, added or removed class declaration, a removed module that declares a class, or a class whose heritage or static initializer reads a changed value (`class-changed`) or a different external roster (`roster-changed`); another update of the activation is applying (`update-in-progress`); or an invocation of the activation was still running when the update would apply (`invocation-in-flight`; the executor drains them first, so this is a host invariant failure). Nothing is applied: the activation keeps running its revision, entries and module state. The Worker also refuses an invocation dispatched while an update of its activation is applying as `update-in-progress` (the parent holds calls during an update, so this is its own guard; `detail` is the entry id). Owner guidance: after `update-in-progress`, wait a bounded delay for the pending update to settle (project-service waits 1 s) and retry once; a second one means an update the owner does not know about, so it drops the activation; `invocation-in-flight` is a host invariant failure (the executor drains the activation's calls before applying), reported as a system fault, not retried; after any other reason, activate the target with a fresh activation and route its clients there. Params `{reason,activationId,detail}` use `ProgramServerUpdateRefusalRepairParams` below.",
    repairNotes: "`{reason,activationId,detail}`",
  },
  KST_PROGRAM_MOUNT_HOST_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program mount host failed — the page's program mount host (the project browser shell's lifecycle controller) could not reach what a mount needs: the project gateway did not answer a `/__karst/program/*` request with a valid response (`gateway-unavailable`), the program runtime module did not load or the page has no served client library to bind (`runtime-unavailable`), or the page has no installed release to name in the request (`no-installed-release`). At first load the mount stops with this code and nothing is mounted; a cross-host call's Promise rejects with it. Nothing retries it automatically. Owner refusals (KST_PROGRAM_ACTIVATION_NOT_READY, KST_PROGRAM_IMAGE_NOT_CURRENT, KST_PROGRAM_SUSPENDED, KST_PROGRAM_HEAD_CONFLICT) reach the mount as they are, not as this code. The page's `karst/programs` provider resolves a generation request (`/__karst/program/{generate,generation,cancel,repair}`) that got no valid answer, or none within its 30 s bound, as a refusal with this code and `gateway-unavailable` (`programId` empty when the request named none); runner refusals (KST_PROGRAM_GENERATION_REFUSED, KST_PROGRAM_HEAD_CONFLICT, ...) reach the application as they are. Params `{reason,programId}`.",
    repairNotes: "`{reason,programId}`",
  },
  KST_SERVER_FUNCTION_SHARED_BY_QUERIES: {
    fault: "user",
    fix: "Import the server function once per query under its own local name (import { load, load as loadB }) and give each query its own binding.",
    repairId: "import-server-function-per-query",
    meaning:
      'Two Router queries in an interpreted module read the server function one import binding names (`const a = query(load, "a"); const b = query(load, "b")` over `import { load }`). The interpreted client links each imported server binding to one query; ESM admits this source. Import the function once per query under its own local name (`import { load, load as loadB }`). Params `{local, path}`: the import\'s local name and the module.',
    repairNotes: "`{local, path}`",
  },
  KST_INTERPRETED_CLIENT_UPDATE_REFUSED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Interpreted client update refused by the host — another activation/image, an inactive instance or an update already applying refuses without replacing the running revision. `preview-basis-mismatch` refuses a preview that does not name the actual saved predecessor. `state-origin-ambiguous` refuses a preview or same-revision refresh whose affected state cannot be restored exactly. An accepted revision can reset unpaired state in place. The actual saved DOM and state remain running. Params `{reason,detail}` use `ProgramClientUpdateRefusalRepairParams` below.",
    repairNotes: "`{reason,detail}`",
  },
  KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program client revision cannot update a live instance in place — a linked module of the target is not a root file of the target project (`modules-changed`), a changed module-level statement that is not a declaration (`module-statement-changed`), a load-time write to kept module state that would not replay in place (`module-state-written`: a module-level statement that is not a declaration reads a changed value, or a re-evaluated or removed declaration's initializer may write kept module state), a changed, added or removed class declaration, a removed module that declares a class, or a class whose heritage or static initializer reads a changed value (`class-changed`; an instance a predecessor stored in an application signal keeps its old prototype and refuses KST_INTERPRETER_EVALUATION_INVALID once that predecessor is disposed), a different external roster (`roster-changed`, which includes a new import of an export the roster already has: each importing binding is a row, and an import retargeted to another module that exports the same name is another row), a different execution profile (`profile-changed`), or no longer publishes a mounted entry (`entry-removed`; under an agent preview a route-level view of it counts only when the update's re-runs leave it mounted). Nothing is applied and the instance keeps running its revision; the host mounts the target fresh with a new envelope instead. Cross-host rows are not refused: a row the target adds, drops or points at another server entry (a changed server function has a new content-addressed entry id) rebinds its local to the target binding's cell for that entry id (same dispatch port and activation), readers of it re-run or re-evaluate, unchanged entries keep their cells, and a revert restores the running rows; a held call of an entry the committed revision no longer names refuses KST_INTERPRETER_EVALUATION_INVALID (untyped; its message names `superseded-run`). Params `{reason,detail}` use `ProgramClientUpdateUnsupportedRepairParams` below.",
    repairNotes: "`{reason,detail}`",
  },
  KST_PROGRAM_CLIENT_UPDATE_FAILED: {
    fault: "user",
    fix: "Fix the named declaration so its re-run does not throw; for a removed or replaced component still rendering, first remove its uses or declare it as a named function, not a factory value.",
    repairId: "resubmit-program",
    meaning:
      "Program client in-place update failed and reverted — a changed component's re-run threw or aborted, or a reactive read of the re-run threw into the instance's host boundary (`component-failed`; `declaration` the component, or null when the host boundary caught it); a changed module-level declaration's re-evaluation threw (`rebind-failed`); a component the target removes still has a live instance after the re-runs (`removed-component-live`); or a component value no declaration created (`const x = factory()`), which a re-evaluated declaration replaced, still renders after the re-runs (`replaced-component-live`; `declaration` the re-evaluated declaration). Every changed declaration returns to the running revision in place and the affected instances re-run with its bodies; signals matched by creation index and binding name keep their values. The failed attempt does not stop the instance, which keeps reporting `programRevisionId`. Ambient effects and writes to borrowed application state during the attempt are not undone. A throw while re-running the running revision stops the instance as KST_PROGRAM_CLIENT_INSTANCE_STOPPED. An application page's failed in-place update is KST_APP_CLIENT_UPDATE_FAILED. `causeCode` is the abort's or runtime fault's code, or null for an authored or other uncoded throw. Params `{reason,activationId,programRevisionId,targetRevisionId,declaration,causeCode}` use `ProgramClientUpdateFailureRepairParams` below.",
    repairNotes: "`{reason,activationId,programRevisionId,targetRevisionId,declaration,causeCode}`",
  },
  KST_APP_CLIENT_UPDATE_FAILED: {
    fault: "user",
    fix: "Fix the named declaration in project source so its re-run does not throw; for a removed or replaced component still rendering, first remove its uses or declare it as a named function.",
    repairId: "fix-client-update",
    meaning:
      "Application client in-place update failed and reverted — an in-place update of an application page's client interpreter instance (a saved release or an unsaved preview) failed: a changed component's re-run threw or aborted, or a reactive read of the re-run threw into the instance's host boundary (`component-failed`); a changed module-level declaration's re-evaluation threw (`rebind-failed`); a component the target removes still has a live instance after the re-runs (`removed-component-live`); or a component value no declaration created, which a re-evaluated declaration replaced, still renders after the re-runs (`replaced-component-live`). Every changed declaration returns to the running revision in place and the page keeps running it. Fix the named declaration in project source. A cause of system fault (a coded fault of the installed client runtime or a system abort) reports its own code instead. Params `{reason,declaration?,causeCode?,detail?}`: `declaration` the component or the re-evaluated declaration, `causeCode` the abort's or runtime fault's code (each omitted when null), `detail` the thrown value's bounded message (at most 240 characters).",
    repairNotes: "`{reason,declaration?,causeCode?,detail?}`",
  },
  KST_APP_RETIRED_CALLBACK: {
    fault: "user",
    notice: true,
    repairId: "clean-up-module-callbacks",
    meaning:
      "Application callback of a retired run refused — page code called a closure that a component run created and module state kept (a listener array, a subscription), after an update retired that run (a preview's component after the preview ended, a predecessor's after a save); the interpreter refused it (KST_INTERPRETER_EVALUATION_INVALID `superseded-run`) instead of running retired code. That call throws to its caller, so the caller's later statements and later entries of the same loop do not run; the page keeps running. A call made while a component renders fails that component's render and never stops the page: when the callback's run belongs to that component or a component around it, the page renders that component again once with fresh state, and a repeat goes up to the component whose run created the callback, which shows its fallback (the whole page when it is the entry); otherwise the calling component shows its fallback at once. Every later call through the kept entry refuses again: removing the callback in `onCleanup` keeps new entries out but does not remove one already kept, which only a reload clears. Shared module code such a run called is not retired by a preview's end and finishes; a retired run's own `await` continuations and timer callbacks refuse without this notice. Reported once per retired run. `declaration` names the component whose run created the callback. Params `{declaration}`.",
    repairNotes: "`{declaration}`",
  },
  KST_PROGRAM_MOUNT_NOT_REBOUND: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program mount not rebound across a source edit — a live mount follows an in-place reveal at once, and its post-reveal rebind then needs a qualified prepared or settled verdict at the successor's accepted occurrence for exactly the revision it runs; without one the mount stops. The successor is any release the gateway still retains a promotion record for, and the verdict for an occurrence with no record is the head's activation there: it requalifies the head on demand. The activation owner (`@karst/project-service`) answers `revision-not-judged` when the successor's verdict judges another revision (the saved head moved past the running one), and `successor-unavailable` when the rebind's server envelope cannot be issued because the occurrence the verdict judged does not load (history held it). The page's program mount host (`@karst/browser-shell`) raises `verdict-missing` when a mount asks to rebind to an image it did not follow, and `rebind-timeout` when the owner did not answer the rebind within 10 s (calls queued behind it then fail). Other refusals keep their codes (KST_PROGRAM_ACTIVATION_NOT_READY `compatibility-pending` or `successor-pending`, KST_PROGRAM_IMAGE_NOT_CURRENT, KST_PROGRAM_SUSPENDED with the suspension's diagnostics, KST_PROGRAM_HEAD_CONFLICT `missing`, KST_PROGRAM_DISPATCH_REFUSED, KST_PROGRAM_SERVER_HOST_UNREACHABLE, KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED, KST_PROGRAM_SERVER_ROSTER_STALE, and KST_PROGRAM_MOUNT_HOST_FAILED for a gateway failure). Nothing is rerouted; the mount's activation is released and a new mount opens fresh. Params `{reason,programId,activationId}` use `ProgramMountRebindRepairParams` below.",
    repairNotes: "`{reason,programId,activationId}`",
  },
  KST_PROGRAM_MOUNT_NOT_UPDATED: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Program mount not updated in place to the saved head — a live mount follows the qualified saved head in place: the activation owner (`@karst/project-service`, `POST /__karst/program/update`) gates the head for the mount's own occurrence, moves the server side first (the image's main server activation updates in place; clients still on the previous revision move to a straggler of it) and issues a client envelope for the same activation; the page reports the revision its instance then runs (`POST /__karst/program/updated`). The owner answers `server-update-failed` when the main's in-place update failed without a fresh-activation fallback (the host's diagnostic follows, e.g. KST_PROGRAM_SERVER_INIT_FAILED after it reverted; the main and the mount keep their revision, and a later attempt at the same target starts it as a fresh activation instead), `update-not-issued` when a report names a revision no pending update of this activation carries (none was issued, or a rebind replaced it), and `revision-unexpected` when the reported revision is neither the running one nor the issued target. The page's program mount host (`@karst/browser-shell`) holds the mount's cross-host calls from the update request until the report, and raises `report-failed` when an update its instance committed was not recorded (no valid answer within 10 s, or a refusal, whose codes follow): the mount's server route is not established, so the mount stops and releases its activation; and `update-timeout` when the owner's update answer or the in-place update did not settle within 10 s (the held calls would wait unbounded), which stops the mount the same way. Other refusals keep their codes (KST_PROGRAM_ACTIVATION_NOT_READY, KST_PROGRAM_IMAGE_NOT_CURRENT, KST_PROGRAM_SUSPENDED, KST_PROGRAM_HEAD_CONFLICT `missing`, KST_PROGRAM_DISPATCH_REFUSED, KST_PROGRAM_CLIENT_IMAGE_MISSING, KST_PROGRAM_CLIENT_ROSTER_STALE, KST_PROGRAM_SERVER_HOST_UNREACHABLE, KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED, KST_PROGRAM_SERVER_ROSTER_STALE, KST_PROGRAM_MOUNT_HOST_FAILED), and a refused or failed in-place client update keeps the mount's KST_INTERPRETED_CLIENT_UPDATE_REFUSED–KST_PROGRAM_CLIENT_UPDATE_FAILED; in each case the mount keeps running its revision. When the head the owner admits is the revision the activation already runs, it answers KST_PROGRAM_MOUNT_ALREADY_AT_HEAD instead. `revisionId` is the target or reported revision, or null. Params `{reason,programId,activationId,revisionId}` use `ProgramMountUpdateRepairParams` below.",
    repairNotes: "`{reason,programId,activationId,revisionId}`",
  },
  KST_PROGRAM_MOUNT_ALREADY_AT_HEAD: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Program mount already runs the saved head — the activation owner (`@karst/project-service`, `POST /__karst/program/update`) asked to update a live mount in place found that the qualified saved head it admits is the revision the activation already runs, so there is nothing to update (a race with the page's status read). The page re-reads program status and follows again; the mount keeps running. Params `{reason,programId,activationId,revisionId}`: `reason` is `head-running` and `revisionId` the running head.",
    repairNotes: "`{reason,programId,activationId,revisionId}`",
  },
  KST_PROGRAM_PREVIEW_BUSY: {
    fault: "system",
    repairId: "retry-after",
    meaning:
      "Executing program preview busy — the candidate stream binds the real saved basis, a fresh ephemeral stream epoch and qualified source, and it holds the program until it ends. `stream-busy` means another call owns the preview; it is not a write lock. Compatible current viewers receive qualified client candidates; no durable program revision, project receipt or unsaved server activation is fabricated. Unsaved server/profile changes are held until save. `server-entry-unsaved` prevents an unsaved server call; `stream-running` refuses head following while a mount previews. Retry after the stream ends. Params `{reason,programId,streamId,activationId,entryId}` use `ProgramStreamRepairParams` below.",
    repairNotes: "`{reason,programId,streamId,activationId,entryId}`",
  },
  KST_PROGRAM_PREVIEW_HEAD_MOVED: {
    fault: "system",
    repairId: "refresh-program-head",
    meaning:
      "Executing program preview stale — the program's saved head is not the head the preview stream expected, at begin or because it moved during the stream, so the stream is closed. Read the current head and begin a new stream against it. Params `{reason,programId,streamId,activationId,entryId}`: `reason` is `expected-head-moved`; they use `ProgramStreamRepairParams` below.",
    repairNotes: "`{reason,programId,streamId,activationId,entryId}`",
  },
  KST_PROGRAM_PREVIEW_REVERT_FAILED: {
    fault: "system",
    repairId: "readmit-program",
    meaning:
      "Executing program preview failed to return to saved execution — the mount's preview stream ended, but the mount cannot return to saved execution: after its revert the instance still runs streamed, unsaved code, or the mount ran only the preview and has no saved revision to return to. The mount stops and its activation is released. Params `{reason,programId,streamId,activationId,entryId}`: `reason` is `revert-failed`, `streamId` null when the owner no longer names the stream; they use `ProgramStreamRepairParams` below.",
    repairNotes: "`{reason,programId,streamId,activationId,entryId}`",
  },
  KST_PROGRAM_PREVIEW_REQUEST_INVALID: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Executing program preview request invalid — `stream-unknown`: the request names no open stream (never begun, ended or abandoned); `outcome-invalid`: an end named an outcome other than `admitted` or `abandoned`. Nothing changes. Params `{reason,programId,streamId,activationId,entryId}` use `ProgramStreamRepairParams` below.",
    repairNotes: "`{reason,programId,streamId,activationId,entryId}`",
  },
  KST_PROGRAM_GENERATION_REFUSED: {
    fault: "user",
    fix: "Wait for the program's current generation run to settle, then retry; for a retry or cancel, name a run that is unsaved or still running.",
    repairId: "retry-after",
    meaning:
      "Program generation lifecycle request refused — another run or a viewer turn already owns that conversation (`busy`; a `send` from the application API to a program conversation whose run is running is not refused but waits in its host queue), the project limit for that origin is reached (`project-run-cap`), retry names no unsaved settled run (`not-retryable`), cancel names no running run (`run-not-running`), or generation cannot serve during startup recovery/closing (`generation-unavailable`). Every program create (ingress, template fill, source target, generation) also refuses `generation-unavailable` until startup has rebuilt the Program ID registry from the generation records; a create that has no Program ID yet reports `programId` null. Reservation alone creates no executable revision. Generation uses standard source tools, permits repeated saves through normal turn end and does not lock other source writers. Params `{reason,programId,runId}`: `runId` names the run the refusal concerns (the running one, or the latest), or null.",
    repairNotes: "`{reason,programId,runId}`",
  },
  KST_PROGRAM_GENERATION_RECORD_UNREADABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Program generation record unavailable — the program attached-agent ingress (`@karst/project-service` `program-ingress.ts`) could not read a program's generation record under `.karst/state/programs/generation/` (`record-malformed`: it does not decode, names another program, or its file name is not a canonical Program ID; `read-failed`: it or its directory could not be read; another `reason` names the generation store refusal it met). A submission or restore refuses before anything is saved, because a reservation or running run cannot be ruled out; the record is never reset. `read_programs` reports the code per program (`generationUnavailable`) or, for a file that names no program, in the list's `unreadable` diagnostics, and keeps every other row. The generation runner refuses a request on an unreadable record the same way, and its `status` reports the code when the record is unreadable or a run's settlement could not be written (`write-failed`). Until a failed settlement lands, the record keeps the run running; the runner retries it on the program's next `status`, start or `cancel`, and startup recovery settles it after a restart. A record that does not decode at startup counts as marked: a create or generation run of its Program ID refuses with `record-malformed` until the record is repaired and the service restarts, because the registry is rebuilt only at startup. Params `{reason,programId,file}` use `ProgramGenerationRecordRepairParams` below.",
    repairNotes: "`{reason,programId,file}`",
  },
  KST_PROGRAM_GENERATION_UNSAVED: {
    fault: "user",
    fix: "Retry the generation run explicitly, as an interactive run when the reason is classifier-pending so its classifier question can be answered.",
    repairId: "retry-generation",
    meaning:
      "Program generation turn ended without a proven own save — startup recovery marks a running turn interrupted, or its normal turn ends unsaved (`turn-ended`), exceeds its deadline (`turn-timeout`), cannot prompt Pi (`prompt-refused`) or cannot open its conversation (`conversation-unavailable`); on a classifier project route, the classifier turn of a run that cannot ask (no `onAsk` or `interactive`, or a repair or retry run) asks the user a question (`classifier-pending`), or a classifier turn refuses (`classifier-refused`; in an interactive run also an answer to a question that went stale, carrying the KST_CLASSIFIER_QUESTION_STALE diagnostic in its detail), and the run ends without prompting Pi. An interactive run waits on its classifier question instead and resumes the classifier with the answer; a Reject or an answer that ends without a save ends it `turn-ended`, while a Cancel or a reply that is not an answer settles it `cancelled`. Persisted own saved revision evidence or exact standard invocation recovery proves a save; a competing writer moving the durable head does not. Process exit alone proves no save. Earlier completed saves and retained pending source remain intact; retry is explicit. Params `{reason,programId,runId}` use `ProgramGenerationEndedRepairParams` below.",
    repairNotes: "`{reason,programId,runId}`",
  },
  KST_TARGET_OUTSIDE_PROGRAM_GRANT: {
    fault: "user",
    fix: "Omit target to edit this conversation's program or target a program it created; for await_program, pass template or the programId of a new unnamed ephemeral program you created.",
    repairId: "use-program-conversation-tools",
    meaning:
      "Program conversation target outside its grant — every chat turn and generation run of a program conversation uses one grant: the standard roster's target-bearing source tools, whose target defaults to the conversation's program, plus catalog, program read, guidance, profile, own-program attachment tools, `await_program`, `read_page_context`, `app_observe` and `app_act`, as advertised by its compiled manifest. A source target, an `attach_program` program or an `await_program` form outside the grant refuses `target-not-granted`: another program this conversation did not create, a named create, `attach_program` without a program, the project target while `agent.programChatProjectSource` is `false`, or the conversation's own program as an `await_program` form (answering a form's last question ends an ephemeral form). Nothing is read or saved. A tool outside the grant refuses KST_TOOL_OUTSIDE_CONVERSATION_GRANT, and fork refuses KST_CONVERSATION_COMMAND_REFUSED. Params `{reason,programId,tool,target}` use `ProgramConversationRepairParams` below.",
    repairNotes: "`{reason,programId,tool,target}`",
  },
  KST_CLIENT_SOURCE_MAP_PARTIAL: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Authored client source mapping is partly unavailable. Debug-only missing origins, invalid spans/maps, canonical-input mismatch or conflicting origins leave affected locations unmapped; executable admission continues. Required source authentication and published-byte integrity failures retain their own refusals. Params use `ClientSourceMapRepairParamsV1` below.",
    repairNotes: "`{stage,path,reason}`",
  },
  KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Browser runtime cannot provide a Node module, member or import the running code needs. The runtime refuses on use, never at import, and never substitutes a plausible value: a builtin module or member the Node layer does not implement, a Pi module the image replaces because the browser runtime never reaches it (`subject` names it and what the browser runtime lacks), a specifier the image-build lowering could not resolve, or a computed dynamic import or `import.meta.resolve` it cannot map, or a process, thread or signal option the runtime cannot honor. Closed `reason`: `module-unavailable` · `member-unavailable` · `unresolved-import` · `unmapped-dynamic-import` · `spawn-option-unavailable` · `unmapped-entry` (a process or thread entry that is not an absolute path) · `second-module-instance` (runtime-written code reached a `/workspace` file the image lowered from its starter; loading its current bytes would be a second instance of a module the image runs) · `lowered-in-place` (a load from bytes of a file whose bytes are an image module's lowered text, not its original: a Karst release module lowered in place under `/runtime/karst/dist/`, or its copy in the installed starter `karst`, by a raw path, a query or fragment, or under a module hook) · `conditional-package-import` (`import.meta.resolve` of a package `#…` import whose target is conditional, which `require.resolve` would select by `require` conditions) · `require-esm` (`require` of an ES module, which the browser evaluates only asynchronously; the error's `code` is Node's `ERR_REQUIRE_ESM`, its `params` these); params `{component:\"browser-node-layer\",reason,subject}` (every source reports that component) with `subject` the module, `module.member`, specifier or refused option",
    repairNotes: "`{component,reason,subject}`",
  },

  // NF and template authoring
  KST_UNFILLED_TEMPLATE_HOLE: {
    fault: "user",
    fix: "Replace each reachable `hole()` call from `karst/templates` in the program module with the value it stands for, or remove it.",
    repairId: "remove-template-hole",
    meaning:
      "Unfilled template hole — a `hole()` call from `karst/templates` is reachable in submitted program source (one diagnostic per hole; nothing is saved). Params `{slot}`.",
    repairNotes: "`{slot}`",
  },
  KST_REQUIRED_TEMPLATE_SLOT_UNFILLED: {
    fault: "user",
    fix: "Add a fill for the required slot that `slot` names (a child slot as `parent/child`), then resend the request.",
    repairId: "supply-template-slot",
    meaning:
      "Required template slot without a fill — a template fill (an `instance.create` entry, a catalog instance update, a template form) leaves a required slot without a fill (one diagnostic per slot; nothing is placed or saved). Supply a fill for that slot. Params `{slot}`: the slot path, a child's slot named under its parent slot (`cell/row`, `actions[1]/field`).",
    repairNotes: "`{slot}`",
  },
  KST_TEMPLATE_BASIS_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Library template basis mismatch — a build-prepared `karst/templates` slot table's recorded basis (library template format and normalization version) differs from the host's, or its table does not match its recorded hash or names another template; the template is excluded and the others load. `stage` is `basis`; `reason` is `format-mismatch`, `normalization-mismatch`, `table-hash-mismatch` or `duplicate-export`; `path` is the template module path.",
    repairNotes: "`{stage,path,reason}`",
  },
  KST_TEMPLATE_FILL_TYPE_MISMATCH: {
    fault: "user",
    fix: "Fill the slot with a value of its type (a constant if the slot occurs more than once), or drop a fill that its `when` slot's value excludes.",
    repairId: "fix-template-fill",
    meaning:
      "Template fill type mismatch — a fill does not have the slot's type (checker `grammar`, or the selected installed checker `strada` or `tsrs`), an expression fill would evaluate separately at multiple occurrences of one slot, or a slot that applies only under another slot's value (`when`) is filled while that slot is filled with another value. Params `{slot,checker}`.",
    repairNotes: "`{slot,checker}`",
  },
  KST_TEMPLATE_FILL_SCOPE_MISMATCH: {
    fault: "user",
    fix: "Fill the slot with a binding visible at the slot, one of its scope bindings, or place the instance where that binding is in scope.",
    repairId: "fix-template-fill",
    meaning:
      "Template fill scope mismatch — a scope slot or expression references a binding not visible at the slot, or a scope slot cannot resolve to the intended parent binding. Params `{slot,binding,parents?}`; `parents` names the library templates whose child slot provides a root slot's binding, as `Template (slot id)`.",
    repairNotes: "`{slot,binding,parents?}`",
  },
  KST_TEMPLATE_FILL_COMBINATION_UNLISTED: {
    fault: "user",
    fix: "Give the slot a value template_read lists for its upstream fills (or the `expected` value), or remove the fill's child that names an unlisted value.",
    repairId: "fix-template-fill",
    meaning:
      "Template fill combination not listed — the fill for a dependent slot is not in the specialized table for its upstream fills (for example field `status` for collection `tasks`), conflicts with a parent-provided value, is rejected by its named schema source, or names a family part (a template listed by another template's slot `templates`) outside that slot; `slot` is `template` when the part is the fill's top-level template. In a blueprint `template_read`, an `assembly.create` or a `recipe.expand`, a refused value of a slot a parameter feeds names that parameter (the recipe's in a `recipe.expand`) as `slot` and in the message; a refused member of a value one parameter fills directly adds the member (`fields.title`), and the field a recipe's `withField` appends is its name's parameter. A value outside the slot's listed candidates lists the first 10 as `candidates` and in the message. A new collection's link field (`fields.<name>.collection` of a `CRUD` or `collection.create` fill) whose `collection` is no name, such as `{ref: n}`, lists the first 10 of the schema's collections as `candidates` and in the message. On an `instance.update`, `recorded: true` marks a value the update kept from the instance's recorded fills that the project no longer lists (for example the route a route fill names was removed); give a listed value or remove the fill's child. For a create/edit field whose input, enum options or `required` differ from the schema, `slot` names the exact `.input`, `.options` or `.required` member, `actual` is the supplied JSON value (omitted when missing), `expected` is the required JSON value (the message also prints the corrected entry for `.required`), and `options` lists the enum's values when applicable. For a relationship field named like a stored key (`customerId`), `expected` is the name to give it (`customer`) when that name is free. An aggregate entry counting the page's own collection by a relationship of it to another collection carries `belongsOn: {collection, parentField}`: the collection whose page the entry belongs on and the stored key it takes there; on a project write the message names that record page's instance and prints its update. Params `{slot,upstream,recorded?,actual?,expected?,options?,candidates?,belongsOn?}`.",
    repairNotes: "`{slot,upstream,recorded?,actual?,expected?,options?,candidates?,belongsOn?}`",
  },
  KST_CREATE_ACTION_FIELD_UNFILLED: {
    fault: "user",
    fix: 'For each field in `fields`: make it optional or give it a default in the collection schema, or give the form a fixed entry `{ name, label, fixed }` (an ImportCsvAction\'s required multiple enum takes only that, such as `fixed: ["Ana"]`); or choose a collection whose required fields all have inputs.',
    repairId: "supply-create-fields",
    meaning:
      "Create action unavailable — a required collection field (required, no default) has no catalog input and no fill-time literal. Params `{collection,fields}`.",
    repairNotes: "`{collection,fields}`",
  },
  KST_EDIT_OPERATION_REFUSED: {
    fault: "user",
    fix: 'Choose another name or target as `reason` indicates, or remove the conflicting reads first; for `prop-type`, resend with `types: {<prop>: "<type>"}`.',
    repairId: "fix-nf-operation",
    meaning:
      "NF operation refused. Closed `reason`: `unsupported-construct`; `comment-placement` (a comment attachment cannot be placed after the edit; nothing is dropped); `text-handle` (a text-position address or expression handle was used in an NF operation); `ambiguous-node` (a content-id node handle matches several nodes); `name-collision`; `capture`; `reserved-export` (exporting or moving a declaration would change what the project reads from its exports: an exported `routes` is the route table, a function a Router action is passed to must stay private, and the client entry component would change; in a program module the host also refuses a component a move to another module would export, since every exported component of a program module is a client entry, KST_PROGRAM_CLIENT_ENTRY_INVALID: the export would add one, while a component the move carries along stays unexported); `import-cycle` (a new import closes an import cycle in which a module reads a binding of another module of the cycle as it loads, before that module may have run; a function or component declaration only referenced, not called or rendered, is safe); `load-time-holder` (a `jsx.move` destination that no component or function holds: module-scope JSX, evaluated as its module loads); `kind-change` (a `rename` whose new name moves across the component boundary (a capital first letter and not an HTTP method name) for a function, a component or a `const` of one name holding one, so a component would become a function or the reverse, or at a JSX tag it renames, which would become an intrinsic element; a value may change case (`MAX` to `max`); keep the case; params add `name`, the new name); `prop-type` (a `component.extract` capture has no type the new component's props can declare; params add `prop`, the prop, and `untyped`, why: `unavailable` (no type lookup), `any` (the type is or contains `any`), `mixed` (no one type covers all its reads), `unexported` (the type names one the destination cannot import), `unmapped` (the lookup cannot locate the binding); resend with `types: {<prop>: \"<type>\"}`). The refactor entries of `application_write` add conditions to `capture` and `reserved-export`. Each repair is another name or another target, or removing the reads first. Params `{reason,path}`; a refactor's refusal adds `name` (the new name of a `name-collision`, `capture` or `kind-change`, or the reserved export of a `reserved-export`), `site` (`<path>:<line>` of the site that collides or would change binding) and, for `prop-type`, `prop` and `untyped`; an `application_write` refusal (`comment-placement` of an area tag or record) adds `index`, the request entry.",
    repairNotes: "`{reason,path,index?,name?,site?,prop?,untyped?}`",
  },
  KST_TEMPLATE_PREPARATION_FAILED: {
    fault: "user",
    fix: "Fix the template's `hole()` or `instanceKey()` use at `slot` as `reason` describes.",
    repairId: "fix-template-source",
    meaning:
      "Template preparation failed. A template that does not exist is KST_TEMPLATE_NOT_FOUND. Closed `reason`: `invalid-hole` (non-literal name/spec, bad spec member, shadowed or non-call `hole` or `instanceKey` use, an `instanceKey` call with arguments or type arguments, >1 type argument, missing type without `of`, bad `filter`/`of`/kind for the slot kind, `required: false` or `from` at a computed property key, invalid `provides`/`from`, conflicting reuse of a name); `unsupported-placement` (also a discarded `instanceKey()` value); `hole-outside-template` (also `instanceKey`); `unknown-dependency` (`of` names no slot or a wrong-kind slot, or `provides` names no slot); `dependency-cycle`; `unsupported-type` (unparsable type; expression `of` a collection or named `from` source in a project template); `module-reference` (reads a sibling module declaration). `slot` names a hole. Params `{template,reason,slot?}`.",
    repairNotes: "`{template,reason,slot?}`",
  },
  KST_TEMPLATE_NOT_FOUND: {
    fault: "user",
    fix: "Re-read the catalog, then resend with a template name `template_search` lists, or the module path and exported name of a project template; for a name the message calls a blueprint or recipe, send the form it prints.",
    repairId: "fix-template-source",
    meaning:
      "Template not found: `karst/templates` (as served under the project's auth posture) has no template of that name, the module named is not an application module, it exports no declaration of that name, or a project template table no longer matches its module's declaration. A library name that is a blueprint or (on a project) a recipe says so and prints how to name it as that. Params `{template,reason}` with `reason` `template-not-found`.",
    repairNotes: "`{template,reason}`",
  },
  KST_TEMPLATE_INSTANCE_NOT_FOUND: {
    fault: "user",
    fix: "Call template_instance_list and resend the request with an instance id it lists.",
    repairId: "reread-catalog-instances",
    meaning:
      "Template instance not found — the request names a template instance id that no placed instance carries. `template_instance_list` lists the ids; an assembly id no module's record carries is KST_ASSEMBLY_RECORD_MISSING. Params `{id,reason}` with `reason` `instance-not-found`.",
    repairNotes: "`{id,reason}`",
  },
  KST_BLUEPRINT_NOT_FOUND: {
    fault: "user",
    fix: "Resend with a blueprint name that template_search lists; for a name the message calls a recipe or template, send the form it prints.",
    repairId: "choose-catalog-blueprint",
    meaning:
      "Blueprint not found — a blueprint create or read names no library blueprint; nothing is placed. Choose a blueprint `template_search` lists. A name that is a recipe (on a project) or a template says so and prints the read or entry that names it as that, with the params sent. Params `{blueprint,reason}` with `reason` `blueprint-not-found`.",
    repairNotes: "`{blueprint,reason}`",
  },
  KST_RECIPE_NOT_FOUND: {
    fault: "user",
    fix: "Resend with a recipe name that template_search lists; for a name the message calls a blueprint or template, send the form it prints.",
    repairId: "choose-catalog-recipe",
    meaning:
      "Recipe not found — a recipe read or `recipe.expand` names no library recipe. Choose a recipe `template_search` lists. A name that is a blueprint or template, such as `CRUD`, says so and prints the read or entry that names it as that, with the params sent. Params `{recipe,reason}` with `reason` `recipe-not-found`.",
    repairNotes: "`{recipe,reason}`",
  },
  KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED: {
    fault: "user",
    fix: "Format without the locale helper (for example `toFixed` or `toISOString`), move the formatting to a client site, or place the fill in a relaxed module.",
    repairId: "fix-template-fill",
    meaning:
      "Template fill not supported on the target runtime — an expression fill calls a locale helper (`toLocaleString`, `toLocaleDateString` or `toLocaleTimeString`, whatever its receiver or arguments), which formats with the viewer's locale, where no viewer locale exists: in a strict module (the strict interpreter has no locale formatting; the module's profile is its directive, else the program profile, else the admission default) or inside an inline `\"use server\"` function. Nothing is placed or saved. Closed `runtime`: `strict` · `server`; `helper` is the called method. Repair: format without the helper (for example `toFixed` or `toISOString`), move the formatting to a client site, or place the fill in a relaxed module. Params `{slot,runtime,helper}`.",
    repairNotes: "`{slot,runtime,helper}`",
  },

  // Classifier authoring routes
  KST_CLASSIFIER_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the user to fix the classifier provider's Pi credential or network access, or pick another provider, then resend; for `over-limit`, shorten the request.",
    repairId: "configure-classifier",
    meaning:
      "Classifier unavailable — a classifier route or helper could not get an answer from the classifier on the saved classifier provider (TypeSafe, OpenRouter, Vercel AI Gateway, OpenCode or Cloudflare Workers AI, called through Pi with Pi's credential for it), so nothing was built from it. Closed `reason`: `missing-key` (Pi has no credential for the provider, or it could not be read or resolved) · `rejected-key` (HTTP 401) · `egress-unavailable` (the runtime cannot reach the provider: the browser runtime without a guest network relay for a relay-routed provider, or the network refused the connection) · `timeout` · `aborted` (Stop or cancellation before an answer) · `http-error` (any other HTTP failure) · `invalid-response` (the response, its usage or an answer failed validation) · `over-limit` (the request exceeds the option or token limits and was not sent). The diagnostic never carries the credential, request headers or the response body. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_CLASSIFIER_ROUTE_REFUSED: {
    fault: "user",
    fix: "Switch this conversation to the `agent` route, or to `classifier-then-agent` for a request without a program target or with `applicationNodes`, `references` or attachments.",
    repairId: "choose-classifier-route",
    meaning:
      "Classifier route refused — the selected route cannot run this request, so nothing was sent to the classifier or Pi. Closed `reason`: `no-target` (`classifier-only` on a conversation without a program target; `classifier-then-agent` sends such a prompt to Pi unchanged) · `controller-unavailable` (this service has no classifier controller) · `application-nodes-route` (the message carries `applicationNodes` and the route is `classifier-only`, which sends nothing to Pi; `classifier-then-agent` skips the classifier and runs Pi draft-only) · `references-route` (the same for a message whose `references` name a file, a catalog component or a node, without `applicationNodes`) · `attachments-route` (the same for a message with `images` or `files`, without either). Checked after the key, so a missing key refuses KST_CLASSIFIER_UNAVAILABLE first. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_CLASSIFIER_TURN_BUSY: {
    fault: "user",
    fix: "Wait for the running classifier turn to end, or Stop it, then send the command again.",
    repairId: "wait-for-classifier-turn",
    meaning:
      "Classifier turn busy — a classifier turn, or context selection for a prompt bound for Pi, owns this conversation, so a prompt, steer, follow-up, `classifier_answer`, compaction, tree navigation, rename or a generation run's turn is refused until the turn ends. Stop and Abort end it; nothing is queued. A `send` from the application API is not refused: it waits in the conversation's host queue and runs as its own routed turn once the conversation settles. `command` echoes the refused command type. Params `{command}`.",
    repairNotes: "`{command}`",
  },
  KST_CLASSIFIER_TURN_NOT_RECORDED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Classifier turn not recorded — the turn's `karst-classifier` record did not land in the Pi conversation, or the turn was abandoned, so its next step (handoff, question or conclusion) was not taken. Saves the turn already made stay saved. Stop, Abort or Pi's exit before or during the record cancel the turn instead (a transient notice, no code); once the record lands, a recorded handoff is still sent and the abort reaches Pi's turn. Closed `reason`: `oversize` (the record exceeds 256 KiB; refused, never truncated) · `invalid-outcome` (the controller's outcome failed the record contract) · `not-acknowledged` (Pi did not run the command as a handled extension command, or the extension reported an error or a malformed frame) · `timeout` (no acknowledgement in time) · `not-running` (Pi ended first) · `conversation-changed` (Pi's run or conversation changed since the turn began) · `abort-timeout` (the controller did not stop within the response timeout after Stop, Abort or cancel; the turn is abandoned and its late result discarded). Params `{component,reason}` with `component` `classifier-record`.",
    repairNotes: "`{component,reason}`",
  },
  KST_CLASSIFIER_ANSWER_REFUSED: {
    fault: "user",
    fix: "Answer only the newest open question, once, by its turnId in its form's shape, without applicationNodes, references or attachments; when no question is open, send a plain message instead.",
    repairId: "refresh-classifier-answer",
    meaning:
      "Classifier answer refused — a `classifier_answer` does not answer the conversation's open classifier question, so no turn starts. Closed `reason`: `no-pending` (the newest record asks nothing) · `stale-turn` (`turnId` names an older record, or the question already has an answer: one answer per `turnId`, a second concurrent one is refused here, not KST_CLASSIFIER_TURN_BUSY) · `unknown-option` (the key is not one of the pick form's options) · `not-classifier-route` (the conversation's route is now `agent`) · `run-ended` (the record belongs to a generation run that no longer waits on it) · `wrong-answer-kind` (the answer does not fit the form: `{option}` answers `pick`, `{confirm}` `confirm`, `{value}` `input`; `{cancel: true}` fits every form) · `form-values` (a message's form values do not fit the open form) · `application-nodes-question` (a message with `applicationNodes` carries an open question's form values, or replies to a waiting run's question: it is not an answer; `turnId` names the question) · `references-question` (the same for a message whose `references` name a file, a catalog component or a node, without `applicationNodes`) · `attachments-question` (a message with `images` or `files` while the newest classifier record asks a question, which a message with attachments does not answer; `turnId` names the question). Params `{reason,turnId}`.",
    repairNotes: "`{reason,turnId}`",
  },
  KST_CLASSIFIER_SESSION_ROUTE_NOT_SAVED: {
    fault: "user",
    fix: "Set the route after the conversation's Pi session starts, or clear another session's route override first.",
    repairId: "review-classifier-session-route",
    meaning:
      "Classifier session route not saved — a conversation's route override could not be set or cleared; the project route and other sessions' overrides are unchanged. Closed `reason`: `no-session` (the conversation has no Pi session yet) · `too-many-session-routes` (the saved override table is full). An unreadable `route.json` refuses KST_CLASSIFIER_SETTINGS_UNREADABLE instead, and a failed write the system-fault KST_PROJECT_HOST_OPERATION_FAILED. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_CLASSIFIER_SETTINGS_UNREADABLE: {
    fault: "user",
    fix: "Ask the user to fix or delete the unreadable `route.json` (`file` = `route`) or `classifier.json` (`file` = `settings`), then save the settings again.",
    repairId: "repair-classifier-file",
    meaning:
      "Saved route or classifier settings unreadable — `route.json` (project route and session routes, `file` = `route`) or `classifier.json` (classifier provider and toggles, `file` = `settings`) is malformed, not a regular file or otherwise cannot be read. Settings still opens and reports that block as unreadable; saving it is refused rather than overwriting the file. A classifier route reads `classifier.json` for the provider's credential, so an unreadable `classifier.json` also refuses its requests. Params `{file}`. The diagnostic never carries file content.",
    repairNotes: "`{file}`",
  },

  // Classifier controller
  KST_CLASSIFIER_REQUEST_UNCOVERED: {
    fault: "user",
    fix: "Use the `classifier-then-agent` route so Pi builds the uncovered part, or apply `ownerRepair` when the refusal carries it.",
    repairId: "use-pi-for-uncovered",
    meaning:
      "Classifier request uncovered — part of the request has no template construction, or asks for a change to an existing element or template instance that the classifier cannot make, so it builds or changes nothing. `classifier-only` refuses (in chat the user may keep a covered part as a working draft; a generation run keeps nothing); `classifier-then-agent` hands the request to Pi and records this in the packet. `reason` is closed. `part` is null when nothing is named. Params `{reason,part}`, plus `ownerRepair` `{code,id,params}` on an `unsupported-target` whose target's owner the catalog refuses to update with a named repair: the code of that refusal and its repair's id and params.",
    repairNotes: "`{reason,part,ownerRepair?}`",
  },
  KST_CLASSIFIER_EXPRESSION_NOT_ENUMERABLE: {
    fault: "user",
    fix: "Use the `classifier-then-agent` route so Pi fills the expression slot.",
    repairId: "use-pi-for-expression",
    meaning:
      "Classifier expression slot not enumerable — a chosen construction's required expression slot is outside the enumerable grammar, so it is never filled with a truncated or guessed expression. `reason` is the enumeration's code: `unsupported-slot-shape` · `opaque-slot-type` · `no-candidates` · `factor-bound-exceeded`. Routed like KST_CLASSIFIER_REQUEST_UNCOVERED. Params `{slot,reason}`.",
    repairNotes: "`{slot,reason}`",
  },
  KST_CLASSIFIER_CONTROLLER_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Classifier controller fault — the turn cannot continue for a reason that is not the user's request, so it stops and nothing is saved or written. Closed `reason`: `catalog-unavailable` (no program source target yet, or the template catalog refused) · `over-budget` (the request kind, leftover and membership questions, or one construction's slot questions, exceed one classifier request's token or option limits) · `invalid-answer` (the classifier's reply lacks an answer the controller needs) · `assembly-refused` (an assembled expression failed its grammar re-check) · `preparation-refused` (the fill set was refused for a reason other than a moved head, which surfaces as KST_PROGRAM_HEAD_CONFLICT; the message names the preparation's codes) · `no-placement` (the program has no exported function component to render into) · `unexpected-result` (the source target answered `unchanged`, `discarded`, or `drafted` on a clean draft, or refused a batch again for an assembly conflict the submission already resolved). Params `{component,reason}` with `component` `classifier-controller`.",
    repairNotes: "`{component,reason}`",
  },
  KST_CLASSIFIER_UNDECIDED: {
    fault: "user",
    fix: "Answer the question in chat, or run the generation with the `classifier-then-agent` route so Pi answers it.",
    repairId: "answer-classifier-in-chat",
    meaning:
      "The classifier undecided in a generation run — a non-interactive `classifier-only` run (no `onAsk` or `interactive`, or a repair or retry run) met a tie (on any slot, including an optional one, a membership, the request kind, the placement or a review answer), a missing required slot, or a working draft with unsaved edits (whose Accept only a user can give); such a run has no user to ask, so the run ends and nothing is kept; an interactive run asks the user instead. A template default stands in only for a missing optional slot. `question` is the slot path, the construction, `request kind`, `placement`, the review question or `working draft`. Repair: answer in chat, or use `classifier-then-agent`, whose runs hand such questions to Pi. Params `{reason,question}` with `reason` `tie` · `missing-slot` · `dirty-draft`.",
    repairNotes: "`{reason,question}`",
  },
  KST_CLASSIFIER_QUESTION_STALE: {
    fault: "user",
    fix: "Send the request again so the classifier asks against the current head, draft and schema.",
    repairId: "resend-classifier-request",
    meaning:
      "Classifier question no longer applies — an answer or a reply to a pending classifier question cannot resume it, so nothing is asked, written or saved. Closed `changed`: `head` (the program's saved head moved since the question) · `draft` (the conversation's working draft changed or was invalidated) · `schema` (the building blocks the question offered changed: the template catalog or the schema facts it specializes slots with) · `superseded` (the question is no longer the conversation's newest, or the answered question's own question is gone) · `unreadable` (the record's saved question state or the option cannot be read). Repair: send the request again. Params `{changed}`.",
    repairNotes: "`{changed}`",
  },

  // Classifier draft-aware fills, program creation and the handoff
  KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT: {
    fault: "user",
    fix: "Place the fill by `ComponentRef` or module instead of an address, or call accept_draft and address the saved source.",
    repairId: "place-in-draft-by-name",
    meaning:
      "Template placement address into a changed draft module — a fill on a dirty working draft is placed at an authenticated address (a JSX parent or sibling, or a declaration anchor) in a module the draft changed. Addresses are issued for saved source, so the node they name is exact only while the draft holds that module unchanged; nothing is placed and the draft is kept. Repair: place by `ComponentRef` or module, or accept the draft and address the saved source. Params `{path}`.",
    repairNotes: "`{path}`",
  },
  KST_DRAFT_TURN_WRITE_REFUSED: {
    fault: "user",
    fix: "Call accept_draft to save the draft, then retry the call; a source change can instead go into the draft through apply_patch, source_edit or one application_write create.",
    repairId: "edit-draft-with-source-tools",
    meaning:
      "Draft-only turn refuses a write that cannot wait in the draft — during a classifier handoff turn every edit goes to the conversation's working draft and only `accept_draft` saves. `set_program_profile` and `set_program_attachment` change no source, an `application_write` update other than a rebind carries state identity a draft cannot retain, and the host element edit (`nf-edit`, no model tool) and an `application_write` batch, which host callers also submit, name nodes of the accepted source, and `attachment_save` writes a binary asset a draft cannot hold, so none can wait for `accept_draft`; nothing is applied and the draft is kept. A catalog update or `application_write` batch against unsaved source (a working draft, or a program with no saved head) refuses the same way. Repair: call `accept_draft`, whose save ends the draft-only turn, then retry the call, or make it in the next turn; a source change can instead join the draft through Patch, Source Edit or one `application_write` create. Params `{tool}` with `tool` `set_program_profile` · `set_program_attachment` · `nf-edit` · `application_write` · `attachment_save`.",
    repairNotes: "`{tool}`",
  },

  // Classifier helpers
  KST_RESOLVE_TARGET_TOO_MANY_OPTIONS: {
    fault: "user",
    fix: "Call resolve_target again with a `kind` or an exact `module` path, or name the site exactly.",
    repairId: "narrow-resolve-target",
    meaning:
      "`resolve_target` options over the classifier's limits — a Choice that must hold every option does not fit one classifier Choice (option count; state plus question tokens). For `component`, `declaration`, `route` or no `kind` that is every candidate, and the classifier is not asked. For `jsx-site` it is the component question, or the elements of the chosen or tied components, reached when a partial shortlist does not settle the target. No option is dropped. Retry with `kind` or an exact `module` path, or name the site exactly. Params `{limit,actual}`: options that fit, options needed.",
    repairNotes: "`{limit,actual}`",
  },
  KST_CONTEXT_SELECTION_CANCELLED: {
    fault: "user",
    fix: "Send the chat prompt again.",
    repairId: "resend-prompt",
    meaning:
      "Context selection cancelled — Stop or Abort arrived while the classifier was selecting context for a chat prompt bound for Pi (helpers on), so the prompt was not sent to Pi. Context selection never refuses a prompt otherwise: when it fails or selects nothing, the prompt is sent as typed. Repair: send the prompt again. Params `{}`.",
    repairNotes: "`{}`",
  },

  // Classifier template fill sets
  KST_TEMPLATE_FILL_SET_CONFLICT: {
    fault: "system",
    repairId: "separate-template-fills",
    meaning:
      "Template fill set conflict — a fill of a multi-fill set is placed into content another fill of the same set creates: the module of a `module` placement, or a filled declaration named by a JSX parent or placement anchor. Every fill of a set is formed against the same basis, so nothing is placed or saved. It applies to a fill set outside a batch, as the classifier submits one; an `application_write` batch plans each create on what the entries before it made, so a create placed into a root an earlier entry creates (`{ref}`) does not refuse. `fill` and `creator` are the fills' indexes in the set; `path` is the module. Only a host caller (the classifier) submits such a set, so a refusal is a Karst fault; that caller saves the creating fill first, then fills the other against the new head. Params `{fill,creator,path}`.",
    repairNotes: "`{fill,creator,path}`",
  },

  // CSV import
  KST_CSV_IMPORT_REFUSED: {
    fault: "user",
    fix: "Correct the CSV row or field the params name, or split the file into imports of at most 500 data rows.",
    repairId: "correct-csv-import",
    meaning:
      "CSV import refused before invocation. Closed `reason`: `row-cap` (more than 500 data rows), `invalid-csv` (no data row, malformed quoting, row width, a bare CR line ending, NUL or invalid Unicode text, a cell over 4 KiB or a file over 1 MiB), `header-mismatch` (missing, empty, duplicate, ambiguous or unknown field header, or more than 64 columns), `invalid-value` (a cell cannot convert to its declared input kind). Nothing is submitted. Correct the indicated row or field, or split the file into imports of at most 500 rows. Params `{reason,maxRows,row,field,rows}`: maxRows is 500; row and rows are integers or null; field is a string or null. Row is the one-based CSV record number when known, and rows is the data-row count when known.",
    repairNotes: "`{reason,maxRows,row,field,rows}`",
  },

  // CSV export
  KST_CSV_EXPORT_TOO_LARGE: {
    fault: "user",
    fix: "Narrow the export's `where` filter so it matches at most 10,000 rows.",
    repairId: "reduce-csv-export",
    meaning:
      "CSV export refused after a bounded read of at most 10,001 rows found more than the 10,000-row cap. Nothing is downloaded. Narrow the export's server filter; the collection is never silently truncated. Params `{reason,maxRows,rowsAtLeast}`: reason is `row-cap`, maxRows is 10000, and rowsAtLeast is the integer count observed by the bounded read (10001).",
    repairNotes: "`{reason,maxRows,rowsAtLeast}`",
  },

  // Chart time zone
  KST_INVALID_TIME_ZONE: {
    fault: "system",
    repairId: "use-iana-time-zone",
    meaning:
      "CollectionChart's server loader refused the call-time time zone before reading: it is not a string, or `Intl.DateTimeFormat` rejects it as an IANA zone. Nothing is read; the loader returns this coded result instead of groups, and the chart shows it. The template's client passes the browser's resolved zone, so this arises from a forged call or a zone the server's ICU data lacks; no project source change repairs it. Params `{reason,timeZone}`: reason is `invalid-time-zone`; timeZone is the received string, or null when it was not a string.",
    repairNotes: "`{reason,timeZone}`",
  },

  // Ephemeral programs
  KST_PROGRAM_ENDED: {
    fault: "user",
    fix: "Stop using this Program ID: create a fresh program in its place, or tell the user it ended when this conversation cannot create one.",
    repairId: "generate-fresh-program",
    meaning:
      "Program ended (`program-ended`) — the named ephemeral program no longer exists. Raised for mounts, mutations, invocation retries, saves, history, restore, promotion, repair, status and new conversation turns that name it, and for a retried create of it. Terminal: nothing reruns or recreates it, a mount shows a stopped notice with no reopen or pending-reservation retry, and a transcript never rebuilds it. Application data it wrote remains. Closed `reason`: `discarded` (Studio's Discard ended it) · `released` (the application provider's `release` ended it) · `closed` (the application created it and no page had it open for 10 minutes; generate a fresh program) · `restart` (the service restarted before it was saved; an earlier Discard or release is not recorded across a restart). A durable head always overrides the ended marker. Params `{reason,programId}` use `ProgramEndedRepairParams` below.",
    repairNotes: "`{reason,programId}`",
  },
  KST_PROGRAM_PERSISTENCE_REFUSED: {
    fault: "user",
    fix: "Omit programId when creating an ephemeral program, and omit persistence when continuing an existing program.",
    repairId: "choose-program-persistence",
    meaning:
      "Program persistence refused (`program-persistence-refused`) — the requested persistence can never be used here. Closed `reason`: `caller-named-id` (an ephemeral create names a Program ID; ephemeral IDs are always host-minted, so the caller omits it) · `persistence-mismatch` (`generate` names a live program whose persistence differs from the requested one). Nothing is created or changed. Updates never carry persistence; only `save_program` makes a program durable. A stale basis after a save is not this code; it stays KST_PROGRAM_HEAD_CONFLICT with the actual head. Params `{reason,programId,requested,actual}` use `ProgramPersistenceRefusedRepairParams` below.",
    repairNotes: "`{reason,programId,requested,actual}`",
  },
  KST_PROGRAM_SAVE_REFUSED: {
    fault: "user",
    fix: "Stop if already saved; if incompatible, repair the head (or activate it and name its successor) and call save_program again.",
    repairId: "resolve-program-save",
    meaning:
      "Program save refused (`program-save-refused`) — `save_program`, the panel's Save or the provider's `save` was refused for a reason other than a stale head (KST_PROGRAM_HEAD_CONFLICT) or an ended program (KST_PROGRAM_ENDED). Closed `reason`: `already-durable` (the program is durable and this is not a retry of its own save, so there is nothing to save: a program created durable; in the process that saved it, a save naming any head other than the one that save named, including a head edited in afterwards; after a restart, a save naming any head other than the current durable head. A retry naming the head the in-process save named returns that save's result, and after a restart a save naming the current durable head of a program created ephemeral answers saved with `resumed`, even when that head was edited in after the save) · `incompatible` (its settled head does not qualify against the durable source selector; when it qualifies only through a successor, KST_PROGRAM_SUCCESSOR_REQUIRED `successor-required` follows and the remedy is to activate the program, then save naming the successor head). Nothing is saved, and the ephemeral source and its lifetime record remain available. A durable write that failed (`not-committed`) or whose outcome is unknown is the system-fault KST_PROGRAM_SAVE_UNSETTLED instead. Params `{reason,programId,settledHead}`.",
    repairNotes: "`{reason,programId,settledHead}`",
  },

  // Route params
  KST_RECORD_PAGE_PATH_WITHOUT_ID: {
    fault: "user",
    fix: "End the RecordPage fill's `routePath` with `/:<param>` (`/:id`, or `/:slug` with slugField `slug`), or omit `routePath` to use the derived `/<collection>/:<param>`. For an update, keep the page's parameter, or remove the page and place it again.",
    repairId: "add-record-path-id",
    meaning:
      "Record page path without its parameter — a `RecordPage` fill names an explicit `routePath` whose full path (the parent route's path plus `routePath`) has no required parameter of the name the page reads: `id`, or its `slugField`'s field (`:id?` is optional and does not count). Every URL of that route would show the alert instead of the record. Nothing is placed. An update that makes a placed record page read another parameter refuses the same way when its route lacks it; an update moves no route. Repair: end the path with `/:<param>`, or omit `routePath` for the derived `/<collection>/:<param>`. Params `{routePath,param}`.",
    repairNotes: "`{routePath,param}`",
  },
  KST_ROUTE_PARAM_MISSING: {
    fault: "user",
    fix: "Rename the route's parameter to the name RouteParam reads (`id` for RecordPage), or place the component under a Router route that declares it.",
    repairId: null,
    meaning:
      "Route param missing at run time — RouteParam's named URL parameter, or RecordPage's `id`, is undefined where it renders: the route that renders it has no such parameter (a later edit renamed the parameter or moved the component under another route), or it renders outside a Router. The template renders a `role=\"alert\"` with this code and the parameter name in place of its children; nothing reads an undefined id. Repair: rename the parameter or place the component under a route that has it. The alert carries no repair object; its text names the parameter.",
  },

  // Server function used as a client value
  KST_SERVER_FUNCTION_USED_AS_CLIENT_VALUE: {
    fault: "user",
    fix: 'For `useAction(load)`, write `const loadAction = action(load);` at module level, then `useAction(loadAction)`. For `createMemo(load)`, `createResource(load)` or `createAsync(load)`, write `const loadQuery = query(load, "load");` at module level, then `createMemo(() => loadQuery())` with `createMemo` from "solid-js"; a `load` from another module is declared there with `GET(...)`. Elsewhere, call it directly: `() => load()` in place of `load`.',
    repairId: "call-server-function-directly",
    meaning:
      'Server function used as a client value — client code uses a named `"use server"` function (a function-body directive or a `"use server"` module export) as a value, for example a `const` alias, a callback argument, an object member, a return value, a JSX handler value or a `GET(...)` wrapper `const`, and no admitted server reference binds it. Only a direct call from client code or a Router `action` source mints an operation reference; a Router `query` source mints only its query projection, and the projection rewrites only the source argument itself. Emitted client code would name an unbound function, so admission refuses. Uses inside a server function body, a `"use server"` module or a top-level helper function reached only from server function bodies (the KST_SERVER_FUNCTION_INVALID placement owner) stay on the server and are admitted. A `"use server"` module export that is not a function is KST_SERVER_MODULE_VALUE_READ_BY_CLIENT. The message names the repair for the use\'s position: the only argument of `@solidjs/router`\'s `useAction` takes a module-level `action(load)` (a `GET(...)` read is called directly instead); the only argument of `createMemo`, `createResource` or `createAsync` reads a module-level `query(load, "load")` through `createMemo(() => loadQuery())`, and the message adds the `GET(...)` declaration, or the move out of a `"use server"` module, that a source from another module needs. Elsewhere, repair: call it directly (`() => load()` in place of `load`), or name it directly as a Router source: `action(load, key)`, or `query(load, key)` in its own module (a query source from another module is declared there as `export const load = GET(async () => { "use server"; ... })`, KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION). Params `{reason,name,declaringPath,path,start,end}` with `reason` `function-value`: `declaringPath` is the module declaring the function; `path`, `start` and `end` give the zero-based span of the value use.',
    repairNotes: "`{reason,name,declaringPath,path,start,end}`",
  },
  KST_SERVER_MODULE_VALUE_READ_BY_CLIENT: {
    fault: "user",
    fix: 'Move the value to a module without "use server" and import it from both the server module and the client code.',
    repairId: "move-value-out-of-server-module",
    meaning:
      'Server module value used by client code — client code reads a `"use server"` module `const` export whose initializer is never a function, for example `export const LIMIT = 10`. A `"use server"` module\'s exports stay on the server, so client code cannot read it, and admission refuses. Move the value to a module without `"use server"` and import it from both. Params `{reason,name,declaringPath,path,start,end}` with `reason` `server-value`: `declaringPath` is the module declaring the value; `path`, `start` and `end` give the zero-based span of the value use.',
    repairNotes: "`{reason,name,declaringPath,path,start,end}`",
  },
  KST_HELD_LIBRARY_EXPORT_UNAVAILABLE: {
    fault: "user",
    fix: "Import only a name listed in the refusal's `exports`, or remove the import; a namespace or dynamic import of a held package cannot load in the browser.",
    repairId: "remove-import",
    meaning:
      "Held library export not offered — client code imports a name from a package that the selected library partition holds only as a dependency of another installed package (a held root). A held root offers only the names those packages use, so another name, a namespace import, or a dynamic import of the package cannot load in the browser; `name` is the imported name, `*` for a namespace or dynamic import. Interpreted client modules refuse the same binding at preparation; program client modules refuse it as KST_PROGRAM_IMPORT_NOT_BINDABLE `client-export-unsupported`. Server code is unaffected. Params `{specifier,name,exports}`: the package, the imported name and the names the held root offers",
    repairNotes: "`{specifier,name,exports}`",
  },

  // Attached programs
  KST_ATTACHMENT_SELECTION_MALFORMED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Attachment execution selection malformed — a composition witness or execution selection is not canonical: wrong shape or closed tag, a duplicate program, operation or binding, an id that does not derive from its content, noncanonical or oversized bytes, a binding name that is not an identifier, an accepted record whose content does not derive its id, or a current or installed selection that admission or installation did not mint. Nothing is installed. Closed `reason`: `shape` · `identity` · `noncanonical` · `duplicate`. Params `{reason,field}`.",
    repairNotes: "`{reason,field}`",
  },
  KST_ATTACHMENT_SELECTION_STALE: {
    fault: "system",
    repairId: "refresh-attachment-selection",
    meaning:
      "Attachment selection is stale or foreign — host admission found that its accepted base or project does not match the accepted record the host runs. Closed `reason`: `stale-base` (another accepted revision; a source change overtook it) · `foreign-base` (the same revision with another accepted record or roster) · `foreign-project` (another project instance). The coordinator builds the selection from the accepted record it runs, so a refusal is a Karst fault: nothing is installed, the current selection stays, and the source cannot repair it. A stale `expectedSelectionId` from the caller is KST_ATTACHMENT_REQUEST_STALE. Params `{reason,expected,actual}`.",
    repairNotes: "`{reason,expected,actual}`",
  },
  KST_ATTACHMENT_SELECTION_HOST_MISMATCH: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Attachment selection does not match this host — another host incarnation issued it, an entry's host profile is not the one this host admits for its interpreter profile (relaxed client attachments use `relaxed/v10`; strict client attachments have none), or its hook ABI differs from the version the host compiled and the `attachmentHooks` value its accepted record's admission configuration holds. Nothing is installed. Closed `reason`: `host-incarnation` · `profile` · `hook-abi`. Params `{reason,expected,actual}`.",
    repairNotes: "`{reason,expected,actual}`",
  },
  KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH: {
    fault: "system",
    repairId: "refresh-attachment-selection",
    meaning:
      "Attachment selection does not succeed the current selection — its expected predecessor or epoch differs from the host's current selection because another attach, update, detach or source succession committed first. The coordinator builds the successor from its own current selection, so a refusal is a Karst fault: nothing is installed, and the source cannot repair it. Closed `reason`: `predecessor` · `epoch`; `none` names an absent predecessor. Params `{reason,expected,actual}`.",
    repairNotes: "`{reason,expected,actual}`",
  },
  KST_ATTACHMENT_HANDLER_CONFLICT: {
    fault: "user",
    fix: "Detach one of the two programs with attach_program, or change one program's set_program_attachment so they replace different handlers.",
    repairId: "resolve-attachment-conflict",
    meaning:
      "Conflicting attachment handler replacements — two operations replace the same event handler at the same anchor, whatever their priorities; there is no last-writer-wins. The candidate is refused and the running selection is unchanged. `first` and `second` are `{programId,operationId}` in canonical operation order. Repair: detach one program or change one operation. Params `{anchor,event,first,second}`.",
    repairNotes: "`{anchor,event,first,second}`",
  },
  KST_ATTACHMENT_OPERATION_UNSUPPORTED: {
    fault: "user",
    fix: "Use insert-before, insert-after or replace-handler only where discovery marks it supported, clear a strict profile with set_program_profile, and call a binding's setter instead of assigning it.",
    repairId: "use-supported-attachment-operation",
    meaning:
      "Attachment operation unsupported — refused before activation and never approximated. Closed `reason`: `follow-up-operation` (value-operand replacement, statement hooks or server-entry hooks: not delivered) · `unknown-operation` · `unsupported-placement` (`parent-tail` with `insert-before`) · `strict-live-scope` (a strict program reads live private native scope, which has no permitted adapter) · `non-assignable-binding` (assignment to a binding whose kind is not `let`). Repair: use insert before/after a JSX child, handler replacement or attachment-local state; run the program relaxed (clear its strict profile with `set_program_profile`); or call the binding's setter. Params `{reason,programId,operationId,operation}`.",
    repairNotes: "`{reason,programId,operationId,operation}`",
  },
  KST_ATTACHMENT_HOOKS_OFF: {
    fault: "user",
    fix: "Ask the user to set `execution.attachmentHooks: true` in karst.config.json, restart Karst and reload open pages, then read the attachments again.",
    repairId: "enable-attachment-hooks",
    meaning:
      "Attachment hooks are off — `execution.attachmentHooks` is false, so the project compiles no attachment hooks, and the product agent asked for attachment anchors (`application_read` `{node, attachments: true}`). The read answers the node's `{node}` detail with this diagnostic in `diagnostics` and leaves the anchors out; `programs` is empty there, and the message says when `karst.config.json` already enables the setting and only a restart is missing. Nothing is attached. Repair: set `execution.attachmentHooks: true` in `karst.config.json`, restart, then reload open pages; this is a user action, since the product agent cannot edit the configuration file. Params `{setting,programs}`.",
    repairNotes: "`{setting,programs}`",
  },
  KST_ATTACHED_PROGRAM_UNQUALIFIED: {
    fault: "system",
    repairId: "requalify-attached-program",
    meaning:
      "Attached program not qualified by its compatibility evidence — host admission found no stored compatibility record for an entry, or the record does not qualify it. Closed `reason`: `missing` · `identity` (the record's content does not derive its id) · `project` · `program` (another program or revision) · `selector` (qualified against another accepted base) · `suspended`. The coordinator builds the entries and their records, so a refusal is a Karst fault: nothing is installed, and the source cannot repair it. Params `{reason,programId,compatibilityId}`.",
    repairNotes: "`{reason,programId,compatibilityId}`",
  },
  KST_PAGE_REFUSED_ATTACHMENT_SELECTION: {
    fault: "system",
    repairId: "refetch-attachment-selection",
    retry: true,
    meaning:
      "Page refused a delivered attachment selection — it was issued by another host incarnation than the one serving the page, for another base than the page runs, or at an epoch no newer than the installed one. Closed `reason`: `host-incarnation` · `stale-base` · `foreign-base` · `stale-epoch`. The page keeps its installed selection and refetches the current one. Params `{reason,expected,actual}`.",
    repairNotes: "`{reason,expected,actual}`",
  },
  KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED: {
    fault: "user",
    fix: "Re-anchor the operation on an intrinsic element that application_read {node, attachments: true} lists as supported for that operation.",
    repairId: "choose-supported-attachment-anchor",
    meaning:
      "Attachment anchor unsupported by its executor — an operation names an authored JSX site with no supported position or handler slot: on an ESM declaration in its emitted DOM code (the per-declaration support table of the admitted client artifact), on an interpreted declaration in its NF. Closed `operation`: `insert-before` · `insert-after` · `replace-handler` (`event` names the authored attribute, else null). Closed `reason`: `no-owner-scope` (the site is outside a component body or one keyed row callback; on ESM also inside a loop or a nested block that declares bindings) · `initializer-module` · `template-content` (inert `<template>` content) · `fragment-sibling` · `value-position` (a component, fragment, control flow, callback or template root: value composition, case 3, is not emitted) · `spread` (the parent's; on ESM also the element's own, on interpreted a handler on a spread element) · `child-property` · `marker-less-insert` · `tuple-handler` (ESM only) · `unsupported-handler` (no plain handler attribute for that event; on interpreted also two attributes for one DOM event) · `confident-sibling` (interpreted: a sibling expression the interpreter folds into the template) · `control-flow-host` (interpreted: inside a control-flow callback other than a keyed `For` row, which registers no host). Nothing is attached. Repair: anchor the operation on a supported intrinsic element named by the support table. Params `{anchor,operation,event,reason}`.",
    repairNotes: "`{anchor,operation,event,reason}`",
  },
  KST_ATTACHMENT_ANCHOR_SHAPE_UNRECOGNIZED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Attachment anchor shape unrecognized — on an ESM declaration the installed compiler backend emitted code at the anchor that the attachment hook pass does not recognize, including two attributes for one DOM event (reason `compiled-shape`). A compiler fault: the operation is refused there, and application_read lists it unsupported with this code. Params `{anchor, operation, event, reason}` as KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
    repairNotes: "`{anchor,operation,event,reason}`",
  },
  KST_ATTACHMENT_ENTRY_NOT_EXPORTED: {
    fault: "user",
    fix: "Export the entry from a program module as a function declaration or `const` arrow/function (a component for an insert, a handler for replace-handler) and never reassign it.",
    repairId: "export-attachment-entry",
    meaning:
      "Attachment entry unavailable — an operation's `entry` does not name an exported function of its program: no admitted module has that path, the module exports no such name, or the export is not a function declaration or a `const` arrow/function expression (named or `default`), or its module binding is ever reassigned, so the analyzed body might not be the one that runs. Nothing is admitted. Closed `reason`: `module-missing` · `export-missing` · `not-function` · `reassigned`. Repair: export the entry function (a component for an insert, a handler for `replace-handler`) from a module of the program. Params `{reason,operationId,entry}`.",
    repairNotes: "`{reason,operationId,entry}`",
  },
  KST_ATTACHMENT_SCOPE_ESCAPES: {
    fault: "user",
    fix: "Use the entry's scope parameter only as `scope.name` reads, calls or assignments, or destructure it with plain keys; do not pass, store, spread or index it.",
    repairId: "use-scope-members",
    meaning:
      "Attachment scope escapes its entry — the entry's first parameter (the anchor host's scope) is used other than as a non-computed member (`scope.x` read, `scope.x(…)` call, `scope.x = v` assignment) or an object pattern of plain keys (`const { a } = scope`, or the same pattern as the parameter), so its dependency contract cannot be derived. Member access inside nested callbacks is allowed. `at` is the 1-based position in the entry's module. Closed `form`: `computed-member` · `argument` (passed to a call) · `value` (stored, returned or otherwise used as a value) · `spread` · `rest` · `computed-key` · `array-pattern` · `default` (a parameter default) · `reassignment` · `delete` · `arguments` (an `arguments` read whose nearest non-arrow function is the entry, which aliases the scope). Nothing is admitted. Repair: read, call or assign named scope members directly. Params `{form,operationId,entry,at}`.",
    repairNotes: "`{form,operationId,entry,at}`",
  },
  KST_ATTACHMENT_SCOPE_BINDING_INVALID: {
    fault: "user",
    fix: "Use only bindings the anchor's host declares, give a duplicated statement distinct content, and call a binding's setter instead of assigning a non-`let` binding.",
    repairId: "use-host-scope-binding",
    meaning:
      "Attachment scope binding refused — a scope member the entry uses is not a usable binding visible at the operation's own anchor in the base's attachment support (on ESM, its host's bindings from the compiled support table). Closed `reason`: `missing` (the scope at that anchor has no binding of that name; module bindings, imports and other declarations are outside it) · `unaddressable` (the compiler cannot name one declaring roster row for it, for example a statement content-identical to another in the same declaration) · `non-assignable` (an assignment to a binding without a setter; only `let` is assignable). `kind` is the binding's syntactic kind, or null when missing. Nothing is admitted. `host` is the host's site ref: the component declaration's roster row, or the native control-flow element's row for a row callback. Repair: use a binding the host declares, give a duplicated statement distinct content, or call the binding's setter. Params `{reason,operationId,name,kind,host,at}`.",
    repairNotes: "`{reason,operationId,name,kind,host,at}`",
  },
  KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING: {
    fault: "user",
    fix: "Anchor the operation on an intrinsic element of a module-level client component that application_read {node, attachments: true} lists.",
    repairId: "choose-supported-attachment-anchor",
    meaning:
      "Attachment anchor has no support facts — the anchor is not an element of a module-level client declaration (`no-declaration`), the base has no attachment support for its declaration (`no-support-table`: no compiled support table for an ESM declaration, no client NF record for an interpreted one), or its declaration's support has no row for it (`unknown-anchor`). Nothing is admitted. Repair: anchor the operation on a supported intrinsic element named by the support table. Params `{reason,operationId,anchor}`.",
    repairNotes: "`{reason,operationId,anchor}`",
  },
  KST_ATTACHED_PROGRAM_SPANS_HOSTS: {
    fault: "user",
    fix: "Split the program so each resulting program anchors in only one component body or one row callback.",
    repairId: "split-attachment-program",
    meaning:
      "Attached program spans several hosts — in V1 every anchor of one program must resolve to the same registered host (one component body or native row callback), so the program has one environment shape. `hosts` lists each host `{host,operations}`, `host` being its site ref: the component declaration's roster row, or the native control-flow element's row for a row callback. Nothing is admitted. Repair: split the program so each one anchors in one host. Params `{hosts}`.",
    repairNotes: "`{hosts}`",
  },
  KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST: {
    fault: "user",
    fix: "Re-declare the operations with set_program_attachment on anchors copied from application_read {node, attachments: true}, then send attach_program repair with the saved head as revisionId.",
    repairId: "repair-attached-program",
    meaning:
      "Attached program suspended by requalification — on a new base, an anchor or binding no longer pairs through verified correspondence (`no-correspondence` · `ambiguous` · `removed`), has no support row (`no-declaration` · `no-support-table` · `unknown-anchor`), its operation lost its executor's support (`unsupported`, with the KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED `refusal` and the anchor's exact `next` site; also an operation only the previous executor supports when the declaration switches executor), a binding is `missing` at the host (renamed, removed or shadowed), is `unaddressable` there (no single declaring row), changed kind (`kind-changed` `{previousKind,nextKind}`; opaque bindings requalify on correspondence only) or changed its binder position in its paired row (`position-changed` `{previousPosition,nextPosition}`, for example swapped row-callback parameters), or the anchors now span several hosts (`multi-host`). Value types are never compared. Source acceptance proceeds; the program stops executing and keeps its source and history. `reasons` lists every failing anchor, binding and host. Repair: change the program's anchors or contract against the current base. Params `{programId,reasons}`.",
    repairNotes: "`{programId,reasons}`",
  },
  KST_ATTACHMENT_SUSPENDED: {
    fault: "user",
    fix: "Fix what `reason` names (the program diagnostics after it, a contract via set_program_attachment, the selection size), then attach_program repair with revisionId; program-missing needs none.",
    repairId: "repair-attached-program",
    meaning:
      "Attached program suspended — the attachment coordinator stopped an entry at a base for a reason other than its operation contract (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST), the attachment setting (KST_ATTACHMENT_SUSPENDED_HOOKS_OFF) or a disconnected basis (KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED). Closed `reason`: `program-suspended` (its exact program revision is not qualified at the base; the program diagnostics follow it) · `program-missing` (at startup a durable fact names a program or revision that no longer exists; the fact is dropped) · `contract-refused` (the revision records no contract, or it is a strict program, which has no admitted client attachment profile) · `selection-too-large` (with it the selection would exceed the delivered-selection bound, 32 KiB). Source acceptance proceeds. The suspension is durable: restoring source never resumes the entry; only an explicit repair does (KST_ATTACHMENT_REQUEST_REFUSED). Params `{reason,programId}`.",
    repairNotes: "`{reason,programId}`",
  },
  KST_ATTACHMENT_SUSPENDED_HOOKS_OFF: {
    fault: "user",
    fix: "Ask the user to turn `execution.attachmentHooks` back on, then resume the suspended programs with attach_program repair-all.",
    repairId: "enable-attachment-hooks",
    meaning:
      "Attached program suspended because attachment hooks are off — `execution.attachmentHooks` was off at startup, so every active entry suspends, and the opening retries until this is written. Source acceptance proceeds. The suspension is durable: turning the setting on again never resumes the entry by itself; once it is on, every entry suspended this way is covered by one bulk repair offer. Repair: the user enables `setting`; then make the bulk repair. Params `{reason,programId,setting}` with `reason` `setting-off`.",
    repairNotes: "`{reason,programId,setting}`",
  },
  KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED: {
    fault: "user",
    fix: "Re-declare the program's operations with set_program_attachment on anchors from roster `rosterId`, then send attach_program repair with the saved head as revisionId.",
    repairId: "declare-attachment-operations",
    meaning:
      "Attached program suspended on a disconnected basis — no walkable accepted history connects the entry's last-qualified base, or its revision's own base, to the current base: not an ancestor, an absent roster or certificate, or a link that does not join; `cause` names which, and `rosterId` the current roster. Source acceptance proceeds. The suspension is durable: restoring source never resumes the entry; only an explicit repair does. Repair: re-declare the program's operations against `rosterId`. Params `{reason,programId,cause,rosterId}` with `reason` `basis-disconnected`.",
    repairNotes: "`{reason,programId,cause,rosterId}`",
  },
  KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Attachment requalification unavailable — an entry's verdicts, a program save's attachment contract, or the coordinator's opening could not be computed. Closed `reason`: `basis-unavailable` (accepted history could not be read now: a held load or an IO failure) · `support-unavailable` (this process holds no attachment support for the base: no compiled table or retained interpreted record, or no accepted base yet) · `program-unavailable` (no program verdict or revision could be read) · `requalification-fault` (an exception inside requalification) · `admission-fault` · `facts-unavailable` (the durable selection facts could not be read at opening, or with the setting off its suspensions could not be written; nothing is attached until a retry builds the opening). The entry does not execute and stays durably active; it is retried at the next succession and on a backoff, and the fault is never written. A program save refuses with it and may be retried. Source acceptance proceeds. Params `{reason,programId}` (`programId` null outside one entry).",
    repairNotes: "`{reason,programId}`",
  },
  KST_ATTACHMENT_FACTS_WRITE_UNSETTLED: {
    fault: "system",
    repairId: "retry-attachment-selection",
    meaning:
      "Attachment selection facts write unsettled — a write of the durable selection facts record did not settle. Closed `reason`: `not-committed` (re-reading found the prior row) · `unknown` (re-reading could not settle the write). A request that hit it is refused and the running selection is unchanged; a source succession keeps the suspension in host memory and writes it at the next succession. Repair: retry the request. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_ATTACHMENT_FACTS_STORE_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Attachment selection facts store fault — the durable selection facts record could not be read or used, or a write of it conflicted. Closed `reason`: `malformed-record` · `foreign-project` · `read-failed` · `conflict` (the row moved outside the coordinator). A request that hit it is refused and the running selection is unchanged; a source succession keeps the suspension in host memory and writes it at the next succession. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_ATTACHMENT_REQUEST_REFUSED: {
    fault: "user",
    fix: "Send the attach_program action read_programs state allows (attach, update or repair), with a future epoch-ms expiresAt and declared operations; for still-suspended fix the diagnostics after it.",
    repairId: "repair-attached-program",
    meaning:
      "Attachment request refused — an attach, update, detach or repair request was refused and nothing changed. Operations to re-declare refuse KST_ATTACHMENT_OPERATIONS_INVALID, a stale selection or revision KST_ATTACHMENT_REQUEST_STALE, and attachment hooks off KST_ATTACHMENT_REFUSED_HOOKS_OFF. Closed `reason`: `not-ready` (no opening selection yet) · `program-missing` · `not-attachment-program` (the head declares no operations) · `already-attached` · `not-attached` · `invalid-expiry` (not a future safe-integer epoch-ms time) · `suspended-use-repair` (an update of a suspended entry; repair it instead) · `selection-too-large` (the selection would exceed the delivered-selection bound, 32 KiB) · `not-suspended` (a repair of an active entry) · `expired` (a repair of an entry whose expiry passed; it is detached in that request) · `still-suspended` (a repair's requalification at the current base still fails; the failing KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST/KST_ATTACHMENT_SUSPENDED diagnostics follow it) · `repair-not-available` (a bulk repair while no entry is suspended by the setting). Params `{reason,programId}` (`programId` null for a bulk repair).",
    repairNotes: "`{reason,programId}`",
  },
  KST_ATTACHMENT_OPERATIONS_INVALID: {
    fault: "user",
    fix: "Read the anchors again with application_read {node, attachments: true} and re-declare the operations with set_program_attachment against the current roster.",
    repairId: "declare-attachment-operations",
    meaning:
      "Attachment operations do not hold at the current base — an attach, update or repair request, or a program save that declares or inherits operations, was refused and nothing changed. Closed `reason`: `malformed-operations` (declared operations are not 1–64 V1 operations with slug ids, non-negative priorities, canonical anchors and entries in the program's own modules) · `stale-roster` (the declaration names another roster than the save base's; params add `{expected,actual}`) · `inherited-operations-stale` (an update that omits operations moves to a base where an anchor of the head's recorded contract no longer requalifies; params add `{reasons}` as KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST) · `basis-disconnected` (as KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED: no walkable history connects the revision's base to the current one, or for an inheriting update to the save base; params add `{cause,rosterId}`). Repair: read the attachments again and re-declare the operations against the current roster. Params `{reason,programId}` plus the additions above.",
    repairNotes:
      "`{reason,programId}` · `{expected,actual}` for `stale-roster` · `{reasons}` for `inherited-operations-stale` · `{cause,rosterId}` for `basis-disconnected`",
  },
  KST_ATTACHMENT_REQUEST_STALE: {
    fault: "user",
    fix: "Read read_programs again and retry with its current selectionId as expectedSelectionId and the revision it now reports (the head, or a repair offer's expectedRevisionId).",
    repairId: "refresh-attachment-selection",
    meaning:
      "Attachment request is stale — an attach, update, detach or repair request names a state that is no longer current, so it was refused and nothing changed. Closed `reason`: `stale-selection` (the request's expected selection named another state of the program; for a repair, its offer's selection is no longer current and does not name the current base and entry state) · `stale-revision` (the revision the request expects or names is no longer the program's head or the entry's revision). Repair: read the programs list again and retry with its current selection. Params `{reason,programId}` (`programId` null for a bulk repair).",
    repairNotes: "`{reason,programId}` (`programId` null for a bulk repair)",
  },
  KST_ATTACHMENT_REFUSED_HOOKS_OFF: {
    fault: "user",
    fix: "Ask the user to turn on `execution.attachmentHooks` and retry; for a program save, you may instead save with `attachment: null`.",
    repairId: "enable-attachment-hooks",
    meaning:
      'Attachment refused because attachment hooks are off — `execution.attachmentHooks` is off, so an attach, update, detach or repair request, or a program save by the author that declares or keeps operations, was refused and nothing changed. Only the user can enable `setting`. For a program save params add `alternative: "attachment-null"`: enable the setting, or save with `attachment: null`. Params `{reason,programId,setting}` with `reason` `hooks-off`; `programId` is null for a bulk repair.',
    repairNotes:
      "`{reason,programId,setting}` (`programId` null for a bulk repair) · `alternative` for a program save",
  },
  KST_ATTACHED_PROGRAM_OWNER_FAILED: {
    fault: "user",
    fix: "Fix the program code that `phase` and `cause` name, then move the attachment to the new head with attach_program update.",
    repairId: "repair-attached-program",
    meaning:
      "Attached program failed in one owner — one environment of an attached program (one native owner: a table, a row) threw or stopped, and that environment was disposed: its placements were removed and its handler replacements restored, so that owner's native output and dispatch run as without the program. Other owners' environments, the native rows and their unsaved state are untouched. The page aggregates these per (program, phase, stop code, cause) with an owner count and reports the first of each. Closed `phase`: `statements` (module top-level statements) · `effect` (a top-level effect) · `render` · `placement` (an entry's output could not be placed: placing it threw, or its anchor element has no parent) · `handler` (a replacement threw when dispatched; the throw propagates as a native handler's would and the owner's next event reaches native dispatch) · `cleanup` (an entry threw while the environment was disposing; disposal completes and this is reported after it) · `refresh` (after a native reveal, the environment's rendered entries re-ran in place against the successor owner, which took its continuity token, and threw; the other environments of the reveal still settle). An environment that closes or reopens fresh because its host did not continue, with nothing thrown, reports KST_ATTACHED_PROGRAM_CONTINUITY_LOST instead, and one whose host the base renders twice at one position KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS. `stopCode` is the program instance's stop code (for example KST_PROGRAM_CLIENT_INSTANCE_STOPPED) or `none`; `cause` is the thrown value's own code, else its error name, else `unknown`. Params `{programId,revisionId,phase,stopCode,cause}`.",
    repairNotes: "`{programId,revisionId,phase,stopCode,cause}`",
  },
  KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS: {
    fault: "user",
    fix: "Make the base source render the anchor's host once at its position, for example by reading `props.children` once, or re-declare the operation on an anchor whose host renders once with set_program_attachment.",
    repairId: "render-attachment-host-once",
    meaning:
      "Attached program owner ambiguous after a reveal — the base application's successor renders the host of an attached program's anchor (a component body or a native row) twice at the position its predecessor owner held, for example a component that reads `props.children` twice, so no single successor can continue that owner's environment. The cause is in the base source, not the program. The environment is disposed with its state and counted as a failing owner (`read_programs` `failing`); each successor host opens a fresh environment, and the other environments of the reveal still settle. Params `{programId,revisionId,phase}` with `phase` `refresh`.",
    repairNotes: "`{programId,revisionId,phase}`",
  },
  KST_ATTACHED_PROGRAM_CONTINUITY_LOST: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Attached program continuity lost on the page — nothing threw, but an attached program's environment or placements did not continue across a change of its host, so they start fresh. A page event, reported each time and never counted as a failing owner (not in `read_programs` `failing`); nothing needs to change. Closed `cause`: `host-rerun` (`phase` `refresh`: the base re-ran the host with no successor taking its continuity token (an unpaired component or row, an in-place edit outside a reveal; an ESM host under an interpreted parent an edit or preview re-ran included) or changed its executor, so the environment closed with its state and reopens fresh on the successor host; also once per program the page closed because the release it runs no longer selects it: a requalification answer after an in-place release that drops it, a requalification that never answered, a held update that kept failing transiently, a cold commit without a selection; a later selection opens it fresh) · `host-dropped` (`phase` `refresh`: an environment held while its host waited for async data closed because no render claimed the host; a later host opens fresh) · `repeated-element` (`phase` `placement`: a reveal moved an interpreted host whose anchor element now repeats, so its placements were removed and placed fresh at each element; the environment keeps running). While a preview or a requalification is open nothing settles or opens and a re-run interpreted host's environment waits with its state, so a reverted preview or a release continues it unreported; a host its own app removes closes unreported. Params `{programId,revisionId,phase,cause}`.",
    repairNotes: "(informational; no repair)",
  },
  KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE: {
    fault: "user",
    fix: "Export the operation's entry as a function of the program, or re-declare the operation on a current supported anchor with set_program_attachment, then update the attachment.",
    repairId: "repair-attached-program",
    meaning:
      "Attachment operation refused on the page — the page could not apply an operation to the client image it runs, so the program activates nowhere (`no-dispatcher` refuses in each owner whose handler slot received no function, and disposes that owner's environment only; on an interpreted base `no-dispatcher` and `skeleton-mismatch` refuse per element, which keeps its native output and dispatch while its environment runs on; the page counts the live refusing elements per operation). Closed `reason`: `no-support-table` (the running image carries no table for the anchor's declaration) · `unknown-anchor` · `unsupported` (the table refuses the position or handler, or the operation kind is not live in V1) · `multi-host` · `entry-missing` (the program has no client entry or owned function of that export name) · `entry-not-function` · `no-dispatcher` (the native lowering received a non-function operand for that handler slot, or for that element's event) · `skeleton-mismatch` (an interpreted element's template position contradicts the operation's placement: no intrinsic parent, a parent spread, or a tail position the placement case denies). Native output and dispatch stay. Params `{programId,revisionId,operationId,reason}`.",
    repairNotes: "`{programId,revisionId,operationId,reason}`",
  },
  KST_ATTACHED_REVISION_NOT_EXECUTING: {
    fault: "system",
    repairId: "refetch-attachment-selection",
    retry: true,
    meaning:
      "Attached revision not executing — the page asked to open a pinned program revision (`/__karst/program/open-revision`) that is not an executing entry of the host's current attachment selection for the page release's accepted base: no selection, a selection for another base, or another revision, also when the selection moved while the activation opened (that activation is released). Nothing is activated. The page opens it again once its selection, release or client image moves. Params `{programId,revisionId}`.",
    repairNotes: "`{programId,revisionId}`",
  },
  KST_ATTACHED_PROGRAM_START_FAILED: {
    fault: "system",
    repairId: "reload-current-release",
    meaning:
      "Attached program could not start on this page — its client successor did not bind (`bind`) or qualify (`qualify`) against the running client image, it names another revision than the selection entry (`revision-mismatch`), the served library lacks Solid or the attachment port (`library-incomplete`), the program runtime module could not load (`runtime`), the gateway could not be reached (`gateway`), its envelope did not decode or preparing or beginning it threw (`prepare`), committing it threw (`commit`), or the image it ran against was superseded by a native reveal (`superseded`; the page opens it again against the image it then runs, and a program whose revision the revealed selection changed detaches through the reveal and opens the new revision fresh). `causes` lists the underlying diagnostic codes in order. Native output and dispatch stay. Params `{programId,revisionId,reason,causes}`.",
    repairNotes: "`{programId,revisionId,reason,causes}`",
  },
  KST_COMPOSED_EXPORT_UNSUPPORTED: {
    fault: "user",
    fix: 'Request the export again with `composition: "base"`.',
    repairId: "export-base-only",
    meaning:
      'Composed export refused — an `export` request asked for `composition: "attachments"` (the composed application). The first delivery provides only the base-only checkpoint export, which excludes program attachments and names each excluded program, revision and status in its result; it is not a Stage-8 eject. Nothing is written. Repair: request the base-only export. Params `{composition}` (`base`).',
    repairNotes: "`{composition}`",
  },
  KST_ATTACHED_PROGRAM_UPDATE_REFUSED: {
    fault: "user",
    fix: "For update-failed, fix the code `causes` names, save it and move the attachment with attach_program update; update-refused needs no change, since the page reopens the program fresh.",
    repairId: "repair-attached-program",
    meaning:
      "Attached program update refused in place — the page prepared another revision of a running attached program as an in-place update and at least one environment could not take it: `update-refused` (its live state cannot carry, the shared profile changed, or the update was refused before running) or `update-failed` (a re-run threw and reverted). Every environment's prepared update is aborted and the program keeps running `runningRevisionId` with its state. In a selection succession the page then replaces the program instead: the running attachment detaches and a fresh open of the target revision commits with the rest (its state resets); the other programs are not held back. `causes` lists the underlying codes in order. Params `{programId,revisionId,runningRevisionId,reason,causes}`.",
    repairNotes: "`{programId,revisionId,runningRevisionId,reason,causes}`",
  },
  KST_ATTACHMENT_SUCCESSION_ABORTED: {
    fault: "system",
    repairId: "refetch-attachment-selection",
    retry: true,
    meaning:
      "Attachment selection succession aborted — the page could not move every attached program to the installed selection in one step: a program's open or preparation failed transiently (a race with a newer image or selection, KST_ATTACHED_REVISION_NOT_EXECUTING, KST_ATTACHED_PROGRAM_START_FAILED `runtime` or `gateway`, or KST_PROGRAM_SERVER_HOST_UNREACHABLE `host-unreachable` or KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED `host-answer-invalid`). Every prepared program is aborted and its activation released; removals still apply. The page keeps running `runningSelectionId` (`null`: none) and attempts the succession again once its release, image, library or selection moves. A refusal that is the program's own at this base and image does not raise this: that program is left not executing with its own coded diagnostic (an in-place update refusal becomes a replace, KST_ATTACHED_PROGRAM_UPDATE_REFUSED), the rest commits, and the page runs the target selection. `programIds` names the programs that failed, in program order; `causes` lists their diagnostics' codes. Params `{selectionId,runningSelectionId,programIds,causes}`.",
    repairNotes: "`{selectionId,runningSelectionId,programIds,causes}`",
  },
  KST_ATTACHED_PROGRAM_RETIRED_CALLBACK: {
    fault: "user",
    notice: true,
    repairId: "repair-attached-program",
    meaning:
      "Attached program callback of a retired run refused — after an in-place update committed, a callback or `await` continuation of the superseded run resumed, and the interpreter refused it (KST_INTERPRETER_EVALUATION_INVALID `superseded-run`) instead of running retired code. Only that callback's call rejects; the instance keeps running its current revision, and any server call the callback had made keeps its committed result. `cause` is the refusal's code. Params `{programId,revisionId,cause}`.",
    repairNotes: "`{programId,revisionId,cause}`",
  },

  // Named program mounts
  KST_RESET_ON_ID_MOUNT: {
    fault: "user",
    fix: "Reset through a named mount's handle; an ID mount has no binding to reset.",
    repairId: "reset-named-mount",
    meaning:
      "Reset requires a named mount. An ID mount has no name to free, so no program is ended or detached. Params `{programId}` identify the ID mount. Use a named mount's handle to reset its binding.",
    repairNotes: "`{programId}`",
  },
  KST_PROGRAM_MOUNT_SITE_UNRESOLVED: {
    fault: "user",
    fix: "Ask the user to reload the application, then start the generation again from its current mount.",
    repairId: "reload-program-mount",
    meaning:
      "Program mount site does not resolve at the page image's accepted occurrence. No generation run starts. Params `{releaseImageId,address}` carry the requested image and authored-site reference. Reload the application and generate from its current mount.",
    repairNotes: "`{releaseImageId,address}`",
  },
  KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE: {
    fault: "user",
    fix: "Ask the user to reload the application, then start the generation again from its current mount.",
    repairId: "reload-program-mount",
    meaning:
      "Program mount image is unknown or no longer retained for the page. No generation run starts and no current-source context is substituted. Params `{releaseImageId,address}` carry the requested image and authored-site reference. Reload the application.",
    repairNotes: "`{releaseImageId,address}`",
  },

  // Result types
  KST_RESULT_TYPE_UNSUPPORTED: {
    fault: "user",
    fix: 'Write the result type inline from transport primitives, literals, arrays, tuples, unions, closed objects and Date, or name a project type as import("src/<file>").<Name>.',
    repairId: "use-inline-result-type",
    meaning:
      'Result type refused before a question or form is created. The source is malformed or uses a type outside the transport grammar: unresolved bare references other than Date, intersections, index signatures, functions, unknown or unsupported tuple modifiers. Project-root import types resolve exported aliases and interfaces and their references syntax-only at the current head; missing exports, cycles and package paths refuse. Use import("src/refund").RefundAnswer rather than a bare RefundAnswer. Native FormData and URLSearchParams contracts are not question results. Params `{reason}` carry the shared NF lowering refusal; accepted types are finite transport primitives and literals, arrays, fixed tuples, unions, closed objects with optional fields, and Date.',
    repairNotes: "`{reason}`",
  },

  // Unsupported form fields
  KST_FORM_FIELD_UNSUPPORTED: {
    fault: "user",
    fix: "Change the result field `reason` names to a supported kind: no tuples or non-literal unions, and null only on string, number or Date.",
    repairId: "use-supported-form-field",
    meaning:
      "The answer contract has no supported form field mapping: a tuple, a non-literal union (including unions of objects), canonical or another unsupported field kind. Nullable string, number and Date fields are supported; boolean or object unions with null still refuse. The fill refuses before mounting and emits no approximate fields. Params `{reason}` identify the unmapped kind.",
    repairNotes: "`{reason}`",
  },
  KST_WIZARD_STEPS_INVALID: {
    fault: "user",
    fix: "List every top-level field of the result type exactly once across the Wizard `steps` groups, each group with a `label` and a non-empty `fields` array.",
    repairId: "fix-wizard-steps",
    meaning:
      "The Wizard `steps` fill does not partition the answer contract: a group is not an object with a string `label` and a non-empty `fields` array of strings, or the groups omit, repeat or name a field that is not a top-level field of the result type. The fill refuses before mounting. Params `{reason}` with `reason` `invalid-step-group`.",
    repairNotes: "`{reason}`",
  },

  // Human answer forms
  KST_QUESTION_REQUEST_INVALID: {
    fault: "user",
    fix: "Do what the message says: fix the ask_questions or await_program argument `reason` names, wait for the open question's answer (`question-open`), or finish a non-interactive run without asking.",
    repairId: "fix-question-request",
    meaning:
      "Question request refused: invalid arguments (`arguments`, including an `ask_questions` question set with a duplicate question or option label, a second recommended option, or a question with no options that refuses custom text, and an `await_program` call with both or neither of `programId` and `template`), a placement outside the mount-name grammar, non-codec props, reserved submit/cancel props or any props beside `template` (`props`), a template form's malformed `fills` or one that supplies `result` or `definition`, which the tool fills from `result` (`fills`), a second open chat-placement question in one conversation from either `ask_questions` or `await_program` (`question-open`), an answer route action the question's kind does not take: `skip` on a program question, `cancel` or `fail` on an `ask_questions` question (`action`), placement `workspace` unless the chat turn's latest message was sent from Studio: after a message the application sent, whose page has no Studio workspace, or from a generation run that may ask (`placement`), or any question from a generation run that cannot ask: a repair or retry run, or a `handle.generate` run started without `onAsk` or `interactive`, which nobody answers (`non-interactive`; a classifier question in such a run ends it KST_PROGRAM_GENERATION_UNSAVED `classifier-pending`, while an interactive run asks its classifier questions as host-rendered forms and waits for the answer). Nothing registers, and a template form refused before its create leaves no program. An ended service or a call with no live conversation is KST_QUESTION_HOST_UNAVAILABLE. Params `{reason}` identify the refusal.",
    repairNotes: "`{reason}`",
  },
  KST_QUESTION_HOST_UNAVAILABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Question host unavailable: the question service has ended (`service-ended`), or an `await_program` or `ask_questions` call reached it without a live conversation or tool-call identity, or from a conversation that has no template-form owner (`conversation-scope`; a conversation whose grant omits the tool refuses KST_TOOL_OUTSIDE_CONVERSATION_GRANT instead). Nothing registers. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },
  KST_QUESTION_PLACEMENT_OCCUPIED: {
    fault: "user",
    fix: "Choose another placement name, or wait until the open question at this name resolves.",
    repairId: "fix-question-request",
    meaning:
      'Named placement is occupied by an open question, including one from another conversation. The existing question and the name binding stay unchanged. Params `{reason: "name-busy"}`.',
    repairNotes: "`{reason}`",
  },
  KST_QUESTION_CLOSED: {
    fault: "user",
    fix: "Drop your copy of the question and stop answering it; ask a new question if you still need the answer.",
    repairId: "refresh-question",
    meaning:
      "The question has already resolved or is no longer retained, or the caller does not reach it: a program question's program or an `ask_questions` question's conversation is not the caller's to answer. A stale or unreached submit, skip, cancel or failure report cannot resolve it; close the local copy. Params `{reason: \"closed\"}`.",
    repairNotes: "`{reason}`",
  },
  KST_TEMPLATE_INSTANCE_MARKER_INVALID: {
    fault: "user",
    fix: "Restore the `@template-instance` comment to its printed form or remove it; for unknown-record, remove every marker naming `id` and keep the code.",
    repairId: "fix-instance-marker",
    meaning:
      "A template-instance marker is refused; the source candidate is refused. Params `{reason}`. `malformed`: the marker is not `@template-instance i:<key> r:<digest>` or `@template-instance-member <id> <key> <use>` (an inline JSON record included), is misplaced, or its stored record is not a valid instance record. `unknown-record`: no stored record has the root marker's digest. `record-mismatch`: the digest names another id's record. Those two add `{id,digest,start,end}`: the marker's id and digest and the comment's source span.",
    repairNotes:
      "`{reason}` (fix or remove the marker); `unknown-record` `{reason,id,digest,start,end}` (remove every marker naming `id`, the root and its `@template-instance-member` markers, and keep the code)",
  },
  KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID: {
    fault: "user",
    fix: "Remove the copied `@template-instance` root marker so each instance id has one root in its source owner.",
    repairId: "fix-instance-marker",
    meaning:
      "Duplicate template-instance root id within one source owner. The candidate is refused.",
    repairNotes: "`{id,path,reason}`",
  },
  KST_TEMPLATE_INSTANCE_MEMBER_INVALID: {
    fault: "user",
    fix: "Remove the `@template-instance-member` marker that has no root or repeats a member address, or restore the instance's root marker.",
    repairId: "fix-instance-marker",
    meaning:
      "A template-instance member has no root or repeats an instance member address. The candidate is refused.",
    repairNotes: "`{id,path,reason}`",
  },
  KST_REBIND_TARGET_MISSING: {
    fault: "user",
    fix: "Repeat the rebind with an `item` (`project:<path>#<export>`) that exists and has the instance's pinned version.",
    repairId: "rebind-catalog-instance",
    meaning:
      "Rebind target is missing or does not have the instance's pinned semantic version. Nothing changes.",
    repairNotes: "`{id,item,version}`",
  },
  KST_TEMPLATE_INSTANCE_DIVERGED: {
    fault: "user",
    fix: 'Keep the hand edits with `instance.detach`, or discard them with `instance.update` `changes.repair: {kind:"replace",discardEdits:true}`.',
    repairId: "detach-catalog-instance",
    meaning:
      'An update or rebind met hand edits it cannot keep: the code or recorded fills of the instance diverge from the seal. An `instance.update` or `assembly.update` without a repair merges with hand edits, and refuses here only where an edit and the update change the same code (`params.conflicts`); an upgrade always refuses. Recorded fills that no longer fill the template refuse with the diagnostic of that fill instead, clean or diverged. Nothing changes. The refusal offers two choices: `detach-catalog-instance` keeps the edits as ordinary code and ends catalog correspondence; `params.replace` is the `instance.update` `changes.repair` (`{kind:"replace",discardEdits:true}`) that regenerates the instance and discards the edits. The message of a refused `instance.update` without a repair prints that update with the replace repair added, then detach; any other refusal names detach first. `params.members`, when the recorded fills still regenerate, lists the members `{key,use,name,path}` whose code differs from what they generate (what replace would lose); an empty list means only imports or the recorded fills changed. `params.conflicts` lists each conflict `{member, path, slot?, reason, edit, update}`: the member, its module, the slot whose code it lies in, why (`both-changed`, `removed-changed`, `same-position`, `overlapping`, `reordered`, `added-twice`), and what the hand edit and the update each changed.',
    repairNotes:
      '`{id,replace:{kind:"replace",discardEdits:true},members?,conflicts?}` (keep the edits), or `params.replace` through `replace-catalog-instance` (discard them)',
  },
  KST_TEMPLATE_INSTANCE_MEMBER_MISSING: {
    fault: "user",
    fix: 'Recreate the members with `instance.update` `changes.repair: {kind:"replace",discardEdits:true}`, or detach the instance with `instance.detach`.',
    repairId: "replace-catalog-instance",
    meaning:
      "An expected template-instance member is missing. Normal update refuses without changing source. Params `{id,discardEdits:true,key,use}`: the instance and the first absent member's `key` and `use`.",
    repairNotes:
      "`{id,discardEdits:true,key,use}` (recreate the missing members), or `detach-catalog-instance` `{id}`",
  },
  KST_TEMPLATE_VERSION_UNAVAILABLE: {
    fault: "user",
    fix: 'Upgrade with `changes.repair: {kind:"upgrade",versions:"current"}` on `instance.update` or `assembly.update`, rebind a missing root item, or detach.',
    repairId: "upgrade-catalog-instance",
    meaning:
      "A pinned template version is unavailable. Normal update cannot reconstruct its old endpoints and refuses. An assembly part update also refuses when the blueprint version its assembly record pins is no longer in the library, since override bases come from it; the repair is then `upgrade-assembly`, or, when the blueprint is gone from the library, `detach-assembly`, each with the assembly's id. An assembly update (`params`, `placements` or `resolutions`) and `recreate` refuse the same way. `upgrade-assembly` is `assembly.update` with `changes.repair` `{kind:\"upgrade\",versions:\"current\"}`: it re-expands the library's current blueprint version with the assembly's parameters (new ones take their defaults, removed ones are dropped), moves the record's blueprint pin and every part's template pins to current and resets every part's state (KST_CLIENT_STATE_RESET). `upgrade-catalog-instance` is the same repair on `instance.update` and moves only that instance's template pins.",
    repairNotes:
      '`{id,versions:"current"}` (use current versions and reset instance state), `rebind-catalog-instance` `{id,item,version}` (root item missing), `detach-catalog-instance` `{id}`, or for an assembly\'s blueprint pin `upgrade-assembly` `{id,versions:"current"}` or `detach-assembly` `{id}` (blueprint gone)',
  },
  KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE: {
    fault: "user",
    fix: "Leave exactly one JSX use of the instance's root, move the use out of the other template instance, or edit the calls as ordinary source.",
    repairId: "fix-instance-callsite",
    meaning:
      "A catalog edit needs one JSX call site of an instance's root and there is not exactly one, or a removal would edit or unmount another template instance. Nothing changes. An update that rewrites root props, and an assembly update that turns a part off, need the root's one external JSX use; params `{id,count}`, and on the part turned off `sites`. A removal carries a closed `reason`: `uses` (the root has several JSX uses outside the removal; removal removes exactly one), `in-instance` (the one use, or other code the removal edits, such as a route row, lies in code of template instance `instance`, which the edit would diverge), or `holds-mount` (a removed member holds the JSX use of template instance `instance`, which would be left unmounted). Params `{id,count,sites,reason?,instance?}`: `id` the instance whose site it is (on `holds-mount` the removed instance holding the use), `sites` each site as `<module>#<module-level declaration>`, `count` their number.",
    repairNotes:
      "`{id,count,sites?,reason?,instance?}` (leave one reference, move the use out of the other instance, or edit the calls explicitly)",
  },
  KST_REMOVED_MEMBER_STILL_REFERENCED: {
    fault: "user",
    fix: "Remove or rewrite each listed reference first (earlier in the batch, or through the named `updates`), or keep the member.",
    repairId: "remove-instance-reference",
    meaning:
      "A removed template-instance member or declaration still has a lexical, import, type or re-export reference in the complete candidate. Every such reference is listed. Nothing changes. Params `{id,references}`: the instance id (empty for a plain `declaration.remove`) and each reference once, sorted, as `<referencing module> -> <removed module>#<removed name>`. A catalog removal sets `id` to the removed instance whose declaration the first reference names, also when the removal takes several instances (an assembly's parts). It refuses the same way for a removed collection that code outside the removal reads, writes or relates to by the application projection's edges, or that another assembly borrows: each reference is then `<source node id> -> collection:<name>`, with `id` the removed instance that declares the first one's collection. Edges list only what they find, so this check is advisory for collection names passed as plain strings. In an `application_write` batch, `updates` names the update that drops each such reference from generated code: `{kind:\"instance.update\",id}` of its template instance (an assembly part's own instance), or `{kind:\"assembly.update\",id}` of an assembly that borrows the collection.",
    repairNotes:
      "`{id,references,updates?}` (remove or rewrite the remaining references, earlier in the batch for `updates`, or retain the member)",
  },
  KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE: {
    fault: "user",
    fix: 'Move or delete the comment in `path`, or replace with `changes.repair: {kind:"replace",discardEdits:true}`; if the comment basis is missing, re-read `path` and retry.',
    repairId: "fix-instance-comment",
    meaning:
      "A catalog update cannot give an ordinary comment an exact surviving owner and print anchor, or cannot print it there. Nothing changes.",
    repairNotes:
      "`{id,path,reason}` (move or delete the comment, or explicitly replace with `discardEdits:true`)",
  },
  KST_CLIENT_STATE_RESET: {
    fault: "user",
    notice: true,
    repairId: "inspect-state-reset",
    meaning:
      "A client state site has no admitted successor correspondence and resets. A catalog upgrade deliberately resets every owned site, including unchanged code; an assembly upgrade does so for every part it updates, and a part it creates or removes has only new or only previous sites. The reset row identifies `{declaration,primitive,index,binding,derived}`; `index` is its position among the run's primitives or components of that `primitive` (the second `createSignal` it created). KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE remains the whole-target remount code.",
    repairNotes:
      "`{declaration,primitive,index}` (inspect the changed site before restoring user state)",
  },
  KST_COLLECTION_UPDATE_NOT_ADDITIVE: {
    fault: "user",
    fix: 'Keep the collection and its existing fields in the update and add only optional or defaulted fields or enum values; to remove a field, require it, make it optional or change its default, edit the collection\'s declaration in source (fill each row with data_update before requiring a field); on `enum-values-held`, add the values with `collection.field.add`; rename or remove enum values with a `collection.field.add` that names them in `rename` or `remove`; change a borrowed collection by hand; to remove the instance, repeat with `collections: "remove"`.',
    repairId: "fix-instance-collection",
    meaning:
      'A Collection instance update or upgrade changes existing collection identity or fields, or adds a required field without a default or a required relationship (`additions-only`, `id` the collection instance; the message lists each such change and its way forward). Only additions are allowed: a new field is optional, or required with a default; a new relationship is optional; an enum field may gain values, keeping every value, `required` and `default`. No candidate is built. An `application_write` `assembly.update`, or `instance.update` of a Collection instance or of the assembly part that declares the collection, that adds values to an enum field refuses `enum-values-held`, with `instances`, when other template instances (outside the updated assembly) list the values of that field (the columns of a board, the options of a form): the update would leave them behind, and the message names the `collection.field.add` that writes them too. An assembly update or upgrade refuses the same way, with `id` the assembly and `part` the collection part, when it changes the collection a created or borrowed collection part names (`collection-parameter`), or the fields of a borrowed one (`borrowed-fields`); a created part\'s `fields` change is its own collection update. A removal of a template instance whose code declares a collection refuses `removal` without `collections: "remove"`, with `collections` the names it declares; an assembly removal keeps such a part as a template instance instead. Params `{id,reason,part?,collections?,instances?}`.',
    repairNotes:
      '`{id,reason,part?,collections?,instances?}` (retain the collection and existing fields and add only fields that are optional or required with a default, or enum values; on `enum-values-held` send the `collection.field.add` the message names; change a borrowed collection by hand; repeat a removal with `collections: "remove"`, which keeps stored rows under `removedData: retain` and asks the person under `delete`)',
  },
  KST_QUESTION_FORM_FAILED: {
    fault: "user",
    fix: "Create the form program again and let it save, then call await_program with its new programId, or pass `template` (Form or Wizard) instead of `programId`.",
    repairId: "repair-question-form",
    meaning:
      "The form cannot continue: authoring ended without a settled revision or its host mount failed. The question resolves form-failed once with the stop diagnostic. Params `{reason}` name the failure.",
    repairNotes: "`{reason}`",
  },
  KST_FORM_FIELD_PATH_INCOMPATIBLE: {
    fault: "user",
    fix: "Point the `multiline` path at a string field, or the `dateTime` path at a Date field, of the result type.",
    repairId: "use-supported-form-field-path",
    meaning:
      "A Form or Wizard multiline/dateTime path names no compatible field. The fill refuses without emitting approximate controls. Params `{hole, path, expected}` name multiline/string or dateTime/Date.",
    repairNotes: "`{hole, path, expected}`",
  },

  // Application conversations
  KST_APP_CONVERSATION_NOT_FOUND: {
    fault: "user",
    fix: "Open an application chat id the application created; development and program conversations are not reachable from application code.",
    repairId: "open-app-conversation",
    meaning:
      "Application chat not found — an application caller opened a conversation id that names no conversation, or names a development or program conversation. Application callers reach application-owned chats only; this limits the API and is not an access boundary. Nothing is created and no route or instructions are stored. Params `{id}` echo the requested id.",
    repairNotes: "`{id}`",
  },
  KST_TOOL_OUTSIDE_CONVERSATION_GRANT: {
    fault: "user",
    fix: "Do the work with a tool this conversation's grant serves, or ask the user to run `tool` from a conversation whose preset grants it.",
    repairId: "use-conversation-tools",
    meaning:
      "Tool outside the conversation's grant — an agent called a tool its conversation's grant does not serve, in any conversation: a tool its preset excludes (`reduced`: project history, database cleanup, dependency tools, program restore and program profiles; `program`: the same without program profiles, plus `save_program` and `reprint`), `await_program`, `read_page_context`, `app_observe`, `app_act` and `read_server_failures` on a terminal attachment (it has no question host), `read_server_failures` without the project target, `application_read` and `application_write` in a program chat without project source, or a name no tool carries. Nothing runs. Params `{tool,preset}`: the tool name and the conversation's preset (`development`, `reduced` or `program`).",
    repairNotes: "`{tool,preset}`",
  },
  KST_CONVERSATION_COMMAND_REFUSED: {
    fault: "user",
    fix: 'Do not send `command` in this chat; if the application needs it, open the chat without `policy: "reduced"` or a fixed `route`, and never fork a program chat.',
    repairId: "use-supported-conversation-command",
    meaning:
      "Conversation command refused by its policy — a browser command in the conversation's refused set: the `reduced` preset refuses fork, rename (`set_session_name`), tree navigation (`navigate_tree`, including the reserved `/karst-tree` prompt) and `confirm_operation`; an application that fixed its route in `open` adds `classifier_route`. A program chat refuses fork under every preset: the generation record links exactly one conversation to a program (bound-program rule, `preset` is `program`). Compaction and model or thinking changes still work. Nothing changes. Params `{command,preset}`: the command and the conversation's preset.",
    repairNotes: "`{command,preset}`",
  },
  KST_CONVERSATION_INSTRUCTION_SET_GONE: {
    fault: "user",
    fix: "Start a new chat; this one can be read but not continued.",
    repairId: "start-new-conversation",
    meaning:
      "This Studio chat used the instruction options `instructionSet` (a list of option ids), which this build cannot compose: an option was removed, or two of them now share a group. A Studio chat keeps the options it was created with, so its attach refuses instead of falling back to the project's; no agent starts. Program and application chats store none and attach with the project's, so they never refuse this way. A bad `agent.instructionSet` in `karst.config.json` is KST_UNKNOWN_AGENT_CONFIGURATION instead. Params `{conversationId,instructionSet}`.",
    repairNotes: "`{conversationId,instructionSet}`",
  },
  KST_SEND_CANCELLED: {
    fault: "user",
    fix: "Send the message again if it is still wanted.",
    repairId: "resend-prompt",
    meaning:
      "Send cancelled — `cancel` from the application API (or the panel) arrived while an application API `send` it follows had not reached Pi or the classifier yet: the send was still starting the conversation's Pi, waiting for the restart that applies changed instructions, waiting to hold the agent writer, or had just been taken off the host queue. Nothing was sent. A send whose reply was `{queued:true}` is cleared by the same cancel without a reply of its own. Repair: send the message again if it is still wanted. Params `{}`.",
    repairNotes: "`{}`",
  },

  // Catalog assignment and relationship options
  KST_NO_SIGNED_IN_USER: {
    fault: "user",
    fix: "Ask the user to set `auth.enabled` in `karst.config.json` and restart, or to sign in; otherwise set the field another way.",
    repairId: "enable-auth",
    meaning:
      "AssignToMeAction has no signed-in user, so there is no user id to assign. The server throws before updating the record; confirmation stays open and does not refresh. Params `{field}`. Repair `enable-auth` covers two cases: with auth disabled, the user sets `auth.enabled` in `karst.config.json` and restarts (the agent has no tool for it); with auth enabled and the visitor signed out, the visitor signs in. Otherwise set the field another way.",
    repairNotes: "`{field}`",
  },
  KST_RELATIONSHIP_OPTIONS_TOO_MANY: {
    fault: "user",
    fix: "Feed the picker from a `find` on the target collection whose `where` and `limit` keep at most 500 records, instead of `relationshipOptions`.",
    repairId: "narrow-relationship-options",
    meaning:
      "`karst/db` `relationshipOptions`, the catalog pickers' option loader, found more than 500 target records. It reads at most 501 and throws instead of returning a shortened list; the picker shows the failure with no options. Params `{collection,limit}`. Filter the list another way or wait for searchable options.",
    repairNotes: "`{collection,limit}`",
  },

  // Blueprints
  KST_ASSEMBLY_MEMBERSHIP_CONFLICT: {
    fault: "user",
    fix: "Resubmit the edit without the `@template-instance` and `@template-instance-member` markers of the instance that claims the part (usually a copy); with several claimants, keep one.",
    repairId: "detach-catalog-instance",
    meaning:
      "Assembly membership conflicts. The assembly record's `parts` map is the one authority: a part root's backlink `{id,part}` must name the instance that record lists as `present` for the part. An instance whose backlink the record does not agree with (it lists another instance for the part, lists the part as off, skipped, detached or borrowed, or has no such part; a copied part with a fresh instance id is the common case) gets its own row naming it and the claim as `{id,assembly,part}`. A backlink whose assembly has no record is not refused (the part reads its assembly as missing), unless several instances claim one part of it: one row then lists every claimant as `{id,assembly,part,ids}` with `id` the lexicographically last of `ids`, and the caller chooses which to detach. A `present` part no instance carries is not refused either; it reads `missing`. Two records with one assembly id are KST_DUPLICATE_ASSEMBLY_ID, and their backlinks are not judged. The source candidate is refused.",
    repairNotes: "`{id,assembly,part,ids?}` (detach the instance from the assembly)",
  },
  KST_BLUEPRINT_PARAM_INVALID: {
    fault: "user",
    fix: "Fix `params`: drop unknown names, move `topLevel` ones beside `params`, supply missing ones, give each its declared kind, and list recorded fields first.",
    repairId: "supply-blueprint-param",
    meaning:
      "A blueprint create names a parameter the blueprint does not declare, gives a value of the wrong kind, or omits one that has no default. Nothing is placed. Kinds: `collection` and `field` take a non-empty string (a field's stored key, such as `ownerId` for a link field `owner`), `fields` an ordered list of fields, each an object with a unique non-empty `name`, a `type` and its other `collection()` members, `multiline: true` only on a `text` field (a field object carries no order and is refused), `text` a string, `number` a number within its bounds, `enum` one of its values, `toggle` a boolean, `labels` an object mapping field names to non-empty labels, `fieldNames` (such as createFields) a list of field names, each listed once; both name only fields their `fields` parameter declares, and `fieldNames` must list every required field that has no default. Whether a field exists and has an allowed kind is checked by the slot it fills. In a `recipe.expand`, `param` and the message name the recipe parameter that feeds the blueprint's. An assembly update's `params` also refuse with reason `order` when a `fields` value lists the assembly's recorded fields in another order: the collection declares them in the recorded order, so the recorded fields it keeps must come first in that order (`order`), new ones after them. An update whose part refuses a form slot fed by a `fieldNames` parameter that leaves out a field the collection's declaration requires with no default (as after a `source_edit` made it required) refuses with reason `required`, when the slot's refusal names one of those fields as left out: when the refused `assembly.update` gives the parameter, the message names the value to set at `changes.params.<param>` in that entry, which keeps its other changes (`set {path,value}`); else it prints the `assembly.update` that appends the fields, to send first, alone, before resending the refused write (`operation`). Either way it offers the other reading, a default in the field's declaration with `source_edit`, whose value is the user's. An assembly update whose given `fields` list a recorded field its collection's declaration no longer holds, as after a `source_edit` removed it, refuses with reason `removed-field`: the list may repeat the recorded entry or mean to put the field back. The message prints both writes: the `assembly.update` without those fields (`keep`, its given parameters with them left out of `fields` and of the `fieldNames` and `labels` parameters of it), which keeps them removed, and the `collection.field.add` of each collection's such fields as given (`restore`), to send alone before the update, which puts them back; a required one without a default refuses as printed until it gets a `default` or `required: false`, which the message says at that write; a create-stamped date given `required` or a `default` is put back without them, and the message says why and to leave them out of the update too. Params `{blueprint,param,reason,unknown?,topLevel?,order?,fields?,set?,operation?,keep?,restore?}` with reason `unknown`, `kind`, `missing`, `order`, `required` or `removed-field` (`fields` the left-out or removed fields). Every undeclared name is reported in one diagnostic: `param` is the first, `unknown` lists all of them and `topLevel` those that are tool arguments (`template`, `placements`, `metadata`, `target`, `basis`, `name`, `confirmation`) given inside `params`, which belong at the top level.",
    repairNotes:
      "`{blueprint,param,reason,unknown?,topLevel?,order?,fields?,set?,operation?,keep?,restore?}` (drop the unknown parameters, move `topLevel` ones beside `params`, supply a value of the declared kind, list the recorded fields first in `order`, for `required` set `set.value` at `set.path` in the refused entry or send `operation` first, or for `removed-field` send `keep`, or `restore` then the update)",
  },
  KST_BLUEPRINT_PLACEMENT_INVALID: {
    fault: "user",
    fix: "Create on a project target, drop placements for unknown or borrowed parts, turn an off part on with the parameter `param` names or drop its placement, and give each other part one of its kind at a free path outside other parts' code in `placements` or `changes.placements`.",
    repairId: "fix-assembly-placement",
    meaning:
      "A blueprint cannot be placed: it creates pages or collections and the target is a program (`target`), a part placement names an unknown part or has the wrong kind for its part (a page part takes a route, a collection part a new module, a component part a new module, declaration or JSX placement; `invalid`), a placement is given for a collection part that borrows an existing collection (`invalid`), a component part has no placement (`missing`), a placement is given for a part a create's or upgrade's parameters leave out (`part-off`, checked after unknown parts; `param` names the toggle to set or the optional parameter to give, and on a create the message first names a kept part of the same template without a placement when exactly one exists), or a part is placed into a module or declaration another part of the same blueprint creates (`in-assembly`), which would change that part's code. Two parts the request places in new modules (a route or new-module placement) at the same path or at `.ts`/`.tsx` twins, or one at the path or twin of an existing module, refuse `collision` naming both paths, `path` and `otherPath`, and `otherPart` when another part chose it; a part without a placement takes a default path clear of every other path and twin instead. A placement into what another entry of the same create set makes is KST_TEMPLATE_FILL_SET_CONFLICT. An assembly update checks the `placements` it is given for the parts it turns on or moves, and an assembly upgrade also for those it adds or replaces, the same way (`invalid`, `in-assembly`), and a part's stored placement for `in-assembly`; there a part is placed into another when the placement's module is one a part creates, or the component, declaration, node or parent route component it names is a part's member. A page part an update moves to another route refuses `unmovable` with `path` when its old page file (`path`) holds code that is not the part's, or when its code cannot come back as it is in the target page file (`path`), for example when its members span modules or read a declaration of the old file that cannot follow them. Nothing is placed. Params `{blueprint,reason,part?,param?,path?,otherPath?,otherPart?}`.",
    repairNotes:
      "`{blueprint,reason,part?,param?,path?,otherPath?,otherPart?}` (create on a project target, or supply another placement for the part in `placements` of `assembly.create` or `changes.placements` of `assembly.update`)",
  },
  KST_ASSEMBLY_OVERRIDE_CONFLICT: {
    fault: "user",
    fix: 'Repeat the same `assembly.update` with `changes.resolutions["<part>:<address>"]` set to one of the row\'s `options` (`keep` or `take`) for each conflict.',
    repairId: "resolve-assembly-override",
    meaning:
      'An assembly update or upgrade conflicts with a part override: the re-expanded blueprint sets the override\'s address differently from the base the override recorded, or no longer has the address (its node was toggled off or the new blueprint version dropped it, or the node\'s template no longer has the slot). One row per conflicting address. Nothing changes. Params `{part,address,options}`: the part key, the override address (`root/<slot>` or `<child key>/<slot>`), and the offered resolutions, `["keep","take"]`, or `["take"]` when the address is gone.',
    repairNotes:
      '`{part,address,options}` (repeat the same `assembly.update` with `changes.resolutions["<part>:<address>"]` set to `keep`, which keeps the override\'s value over the new blueprint value and needs the part clean, or `take`, which drops the override)',
  },
  KST_ASSEMBLY_PART_MISSING: {
    fault: "user",
    fix: 'Repeat the `assembly.update` with `changes.repair: {kind:"recreate",part}` (or `skip`), or detach the assembly with `assembly.detach`.',
    repairId: "recreate-assembly-part",
    meaning:
      "An assembly part is missing: no instance carries a part the assembly record lists as `present`. An assembly update or upgrade refuses; an update of another part does not. An upgrade to another blueprint version names `skip-assembly-part`, since `recreate` restores at the pinned version; the part is recreated after the upgrade. Nothing changes. Params `{id,part}`: the assembly id and the missing part key.",
    repairNotes:
      '`{id,part}` (`assembly.update` `changes.repair` `{kind:"recreate",part}`: restore the part from accepted history), `skip-assembly-part` `{id,part}` (`changes.repair` `{kind:"skip",part}`: leave the part out of later assembly updates), or `detach-assembly` `{id}` (`assembly.detach`: detach the assembly)',
  },
  KST_ASSEMBLY_PART_NOT_RECREATABLE: {
    fault: "user",
    fix: "Release the part from the assembly with `assembly.detach` and its `part` key.",
    repairId: "detach-assembly",
    meaning:
      "The `recreate` repair cannot restore a blueprint part: no accepted revision holds the instance the assembly record names for it with its backlink to this assembly and part, an accepted revision on the way cannot be loaded or normalized (the message names it; its diagnostics follow this one), the assembly record names no instance for it, its instance id is in use, or the restored code no longer places: its root name is taken, an import it reads has no target, a declaration of its old module it reads is not in the target module unchanged, its members span several modules, accepted history routes its page at no single path, or its menu item there is not a plain label and href. A part that was clean in that revision is placed again from the assembly's current expansion with its overrides; one that had diverged is restored as it was. Nothing changes. Params `{id,part}`: the assembly id and the part key.",
    repairNotes: "`{id,part}` (`assembly.detach` with `part`: release the part from the assembly)",
  },
  KST_BLUEPRINT_COLLECTION_MISMATCH: {
    fault: "user",
    fix: "Do the first option the message gives, step by step.",
    repairId: "fix-blueprint-collection",
    meaning:
      "A blueprint collection part cannot use an existing collection. At create, the part names an existing collection whose source declaration does not fit the fields the part declares (through `fields`): a field is missing there, has another kind, links to another target collection (a relationship or join), joins on another field (a join's `on`), or is an enum lacking a declared value. Required-ness, extra enum values and fields the part does not declare are ignored; a fitting collection is borrowed instead (the part reads `borrowed` and creates nothing). An assembly upgrade checks every borrowed part the same way against the new version's fields, and also refuses when the new version's part is no longer a collection part with declared fields, or no module declares the collection any more (then `fields` is empty, and `collection` is empty when the part names none). A collection preset fill with fixed fields (`Tasks`, `Notes`, `CommentCollection`) whose collection name is taken is checked the same way: a fitting collection is reused (the fill writes nothing), an unfitting one refuses with params `{template,collection,fields,reasons}`. The message names each field with the parameter it came from (in a `recipe.expand`, the recipe and its parameter: LinkedRecords' `relation` for its link) and, for a missing relationship or join, the existing collection's fields that already link to the same target; when the parameters can fix every field (set a missing link's name to one of those fields; leave a missing field out of a field list unless a field parameter such as `titleField` names it; give a field list's field the collection's scalar type or target, or drop the enum values it lacks), it numbers those steps for using the collection as it is, then names a new collection under a free name; otherwise it numbers the new collection, then names changing the existing collection first (an upgrade: changing it by hand, or declaring it again when no module declares it). Nothing changes. Params `{blueprint,part,collection,fields,reasons}`: `fields` lists each missing or mismatched field; `reasons` gives one `{field,reason}` per field, `reason` `missing` (with `collection` and `links`, the existing fields to that target, for a declared relationship or join, and `usedBy`, the field parameter naming it), `kind`, `target` or `on` (with `has` and `declared`), or `values` (with `lacks`); an upgrade's part that is no longer a collection part, or whose collection no module declares, gives no `reasons`.",
    repairNotes:
      "`{blueprint,part,collection,fields,reasons}` or `{template,collection,fields,reasons}` (rename or leave out the named fields, give the collection a free name, or change the existing collection by hand)",
  },
  KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE: {
    fault: "user",
    fix: "Repeat the `assembly.update` with a placement for the part in `changes.placements.<part>`.",
    repairId: "fix-assembly-placement",
    meaning:
      "A part an assembly update turns back on, or `recreate` places again, cannot be placed where the assembly record stored it, or a component part an assembly upgrade adds, or creates again because its root template changed, has no placement: no placement is stored or given for a component part (`missing`), or the stored one no longer resolves (`unresolved`): its parent route or JSX component is gone, its new module path is taken, or it is of the wrong kind for the part's template after a blueprint version changed it (a page takes a route, a collection a new module, a component no route). Nothing changes. Params `{blueprint,part,reason}`.",
    repairNotes:
      "`{blueprint,part,reason}` (repeat the `assembly.update` with `changes.placements.<part>`)",
  },
  KST_REMOVAL_LEAVES_DEPENDENTS: {
    fault: "user",
    fix: "First remove or move what `reason` names (child routes, declarations, record, importers, menu link) or detach the instance; turn an assembly part off with `assembly.update`.",
    repairId: "fix-route-removal",
    meaning:
      "An NF removal would leave dependents behind: `route.remove` names a route with child routes or one whose menu link cannot be read, or `module.remove` names a module that still has declarations, an assembly record or an importer that survives the batch. Nothing changes. Params `{path,reason}`: the route's full path or the module path, and `child-routes`, `menu`, `declarations`, `assembly-record` or `importers`. A catalog removal refuses `child-routes` for a root whose route row is a layout and, with `id` the instance, `file-page` for a root that is a layout page file's default export (`path` the file; a page file's default export goes with its file) and `use-children` for a root whose one JSX use has children or JSX in its props (`path` its module, `sites` the use as `<module>#<module-level declaration>`). An `area.delete` refuses `file-page` for a hand-written page file's default export or HTTP route handler it would delete, with `id` its node id and `path` its module. An instance removal of an assembly part refuses `assembly-part`, with `id` the assembly, `part` and `instance`, and `path` the part root's module.",
    repairNotes:
      "`{path,reason,id?,sites?}` (remove or move the child routes, declarations, record or importers first, or edit the menu; or detach the part or instance), or for `assembly-part` `remove-assembly` `{path,reason,id,part,instance}` (`assembly.update` turns the part off; `assembly.remove` removes the assembly)",
  },

  // Application conversations (browser)
  KST_CONVERSATION_API_OUTSIDE_BROWSER: {
    fault: "user",
    fix: "Call `conversations.open` from client-only code such as `onSettled`; for `generate` with `onAsk` or `interactive`, import `karst/chat` or drop those options.",
    repairId: "open-conversation-on-client",
    meaning:
      "A conversation API ran where it cannot: `conversations.open` or `conversations.list` from `karst/chat` was called during server rendering, on a page without the Karst runtime's conversations implementation (`karst.conversations.v1` revision 3, which `karst/chat` installs when it loads in a browser), or on a page without a project client identity (an ejected or exported app). The promise rejects with this coded refusal; nothing is opened. `<Chat>`, `<CompactChat>` and `<ChatRoot>` render nothing there instead of refusing. Open conversations from client-only code such as `onSettled`. A mount handle's `generate` with `onAsk` or `interactive` resolves with this refusal as data before any request is sent when the page has no conversations implementation (an ejected app, or a page that loads no `karst/chat`), since nothing on the page could show the run's questions: drop `onAsk` and `interactive`, or import `karst/chat` in the application.",
    repairNotes: "`{}`",
  },
  KST_CONVERSATION_REQUEST_FAILED: {
    fault: "system",
    repairId: "retry-conversation-request",
    meaning:
      "An application conversation request failed in transit: the project gateway did not answer `open`, `list`, `send`, `cancel` or a classifier answer with a decodable reply (`transport`), or Pi answered the command with an error (`pi-error`). Whether the request took effect is unknown; the conversation's state shows what the service applied. Params `{reason}`.",
    repairNotes: "`{reason}`",
  },

  // Record routes
  KST_ROUTE_RECORD_NOT_STATIC: {
    fault: "user",
    fix: 'Write the route\'s `info` as an object literal with `record: "<collection>"` as a string literal, or drop `info.record`.',
    repairId: "fix-route-record",
    meaning:
      "A route's `info.record` cannot be read: `info` is not an object literal whose members are all keyed (a reference such as `info: INFO`, a spread, a method), or its `record` is not a string literal (`info: { record: NAME }`). Project-service admission reads `info.record` statically to map a collection to its record page; the revision is refused. Params `{path,reason}`: the route's full path and `non-literal`.",
    repairNotes:
      '`{path,reason}` (write `info: { record: "<collection>" }` with a string literal, or drop `info.record`)',
  },
  KST_ROUTE_RECORD_UNKNOWN_COLLECTION: {
    fault: "user",
    fix: "Set `info.record` to one of the names in `collections`, or drop `info.record`.",
    repairId: "retarget-route-record",
    meaning:
      "A route's `info.record` names no collection the revision declares: a misspelled name, or a collection removed while a route still names it. The revision is refused. Params `{path,record,collections}`: the route's full path, the named record, and the declared collection names.",
    repairNotes:
      "`{path,record,collections}` (drop `info.record`, or set it to one of `collections`)",
  },
  KST_ROUTE_RECORD_PATH_INVALID: {
    fault: "user",
    fix: "Give the route a full path whose only parameter is `:id` or a unique text field of the collection, such as `/recipes/:slug`, or drop `info.record`; a link fills the parameter with recordSlug of the value, so the page matches by recordSlug.",
    repairId: "fix-route-record",
    meaning:
      "A route declares `info.record` but its full path's only parameter does not name one record: reason `path`, the path has no parameter or more than one (`/people`, `/people/:id?`, `/people/*rest`, or `/orgs/:org/people/:id` under a parameterised parent); reason `key-field`, its one parameter is neither `:id` nor a text field of the collection declared `unique: true` (`/people/:personId`). A record link fills that parameter from the record, its id or that field. Each full path of a route object several parents share is checked. The revision is refused. Params `{path,reason,record,param?}`: the failing full path, `path` or `key-field`, the record, and for `key-field` the parameter.",
    repairNotes:
      "`{path,reason,record,param?}` (give the route an `:id`-only full path, or name a unique text field such as `:slug`; or drop `info.record`; a record page under a parameterised parent stays unlinked)",
  },
  KST_ROUTE_RECORD_MISMATCH: {
    fault: "user",
    fix: "Make the route's `info.record` (`info.list` for a list page) the same string literal as the page's `collection`, editing the route's `info` or the page's `collection` fill.",
    repairId: "fix-route-record",
    meaning:
      "A route whose `component` names a RecordPage catalog instance's module-level declaration directly declares an `info.record` other than that instance's `collection` fill (or the fill is not a literal, and `collection` is absent). A component reached through a wrapper or lazy loader is not checked. The revision is refused. A RecordPage `instance.update` that changes `collection` rewrites a route that already declares `info.record`. Params `{path,reason,record,collection?}`: the route's full path, `record-page`, the declared record and the page's collection.",
    repairNotes:
      "`{path,reason,record,collection?}` (set `info.record` to the page's collection, or update the page's `collection`)",
  },

  // Catalog assemblies
  KST_ASSEMBLY_RECORD_INVALID: {
    fault: "user",
    fix: "Restore the `@assembly` comment at `start`..`end` to its printed form or remove the extra or operand copy; for unknown-record, remove it and keep the module's code.",
    repairId: "fix-assembly-record",
    meaning:
      "A module's `@assembly` record is refused. `malformed`: the comment is not `@assembly a:<key> r:<digest>` (an inline JSON record included), or its stored record is not exactly `{id,blueprint,params,parts,borrowed,seal}` in their forms (the detail names the field). `unknown-record`: no stored record has the marker's digest. `record-mismatch`: the digest names another id's record; both add `{id,digest}`. `duplicate`: the module holds a second record; the span is the second one. `operand`: the source of an NF operation holds a record; only a module holds one, written by `module.assembly.set`. The tag alone makes a comment the record, and its owner is the module wherever the comment stands, between top-level statements or inside one. The source candidate is refused. Params `{reason,start,end}`: the reason and the comment's source span. A JSDoc block whose `@assembly` tag starts a later line instead of the block is `malformed`. NF that holds an `Assembly` node in a `Module` anywhere but as its last statement, or with malformed atoms, refuses with this code and no params; an `Assembly` under any other parent refuses KST_MALFORMED_WIRE_INPUT.",
    repairNotes:
      "`{reason,start,end}` (fix the record, or remove the extra comment or the operand's record; for `unknown-record`, remove the marker and keep the module's code)",
  },
  KST_DUPLICATE_ASSEMBLY_ID: {
    fault: "user",
    fix: "Remove the copied module's `@assembly` marker; make a second assembly with `assembly.create` instead of copying.",
    repairId: "fix-assembly-record",
    meaning:
      "Two modules' assembly records carry one assembly id, as after copying an assembly module. No record is then the authority for the id, so its parts' backlinks are not judged (KST_ASSEMBLY_MEMBERSHIP_CONFLICT). The source candidate is refused; one row per duplicated id. Params `{reason,id,paths}`: `duplicate-id`, the assembly id and every module whose record carries it, sorted.",
    repairNotes:
      "`{reason,id,paths}` (remove the copy's `@assembly` marker; a second assembly comes from `assembly.create`)",
  },
  KST_ASSEMBLY_RECORD_MISSING: {
    fault: "user",
    fix: 'Restore the record with `assembly.update` `changes.repair: {kind:"replace"}`, or release its instances with `assembly.detach`; for a reread, check assembly_list.',
    repairId: "replace-assembly-record",
    meaning:
      'No module holds the record of the assembly a request names or needs: its module was removed, or its `@assembly` marker deleted. Template instances whose backlink names the id keep reading it as `assembly: {id,part,record:"missing"}`, and saving source is not refused. Refused, with nothing saved: an assembly read, an assembly update (parameters, placements, resolutions, upgrade, skip, recreate) by that id, an assembly removal (`assembly.remove`) by that id, and a fills update of a template instance that names it, since override bases come from the record. Not refused: that instance\'s own `replace`, `upgrade` and `rebind`, which read only its own record, and its detach, which removes its markers. Nothing stands in for the record: no owner is inferred from a surviving part and no record is rebuilt from the parts. The `replace` repair (`assembly.update` `changes.repair` `{kind:"replace"}`) prints the `@assembly` marker naming the record the newest accepted revision holds, at the module path it had there, creating that module again when it is gone; it re-expands nothing and touches no part. `replace` while a module holds the record is a request-shape refusal (KST_SOURCE_REQUEST_INVALID). `assembly.detach` instead removes every surviving backlink that names it, and with a part key only that part\'s; each instance stays a template instance. When `replace` finds no accepted revision that holds the record, cannot read a revision on the way (the message names it; its diagnostics follow this one), finds the module that held the record now holding another assembly\'s, or finds an accepted record that does not list an instance that names the assembly as `present` for the part it names (saved, that record would refuse every catalog request, KST_ASSEMBLY_MEMBERSHIP_CONFLICT), or finds one that lists `present` an instance that lives on without naming the assembly (it was released; the part would read `missing` with its instance id in use), it refuses with this code and the detach as the only repair. An id that no record carries and no instance names has nothing to release and names a reread; `replace` restores its record only when no instance the accepted record lists `present` exists (the record and its parts were removed together), and refuses a detached assembly, whose instances are no longer its parts. A part the accepted record lists `off`, `skipped`, `detached` or `borrowed`, and a `present` part whose instance is gone, does not stop the restore. Params `{id}`.',
    repairNotes:
      "`{id}` (restore the last accepted record), or `detach-assembly` `{id}` (release the instances; the only repair when no accepted record can be restored), or `reread-catalog-instances` `{id}` (nothing names the id; `assembly_list` lists the assemblies)",
  },
  KST_ASSEMBLY_SHARED_PARAM_SLOT: {
    fault: "user",
    fix: "Change the named `params` with `assembly.update` of `id`, or repeat the same `instance.update` with `changes.override: true` to change this part alone.",
    repairId: "update-assembly-params",
    meaning:
      "A fills update of one assembly part would change a slot that the blueprint fills straight from a parameter another part of the same assembly also reads. Saved as asked, it would stay in that part as an override and leave the other parts behind. A slot is such a slot when its value in the pinned blueprint is a direct parameter reference, at `root/<slot>` or `<child key>/<slot>`; a slot a computed fill feeds (a list's columns) is the part's own and is never refused. Another part reads the parameter through a direct parameter fill or as a declared input of a computed fill, at any depth of the nodes the assembly's parameters keep; the other parts are those the expansion at the assembly's current parameters keeps, without the parts the record lists `detached`. The slot changes when the request gives it a value other than its recorded one and other than the value the parameter gives it, so resending a read fill set, or returning an overridden slot to the parameter's value, is not refused. A child's slot also changes when the request gives the root slot that holds the child without the child as recorded: the child left out, given under another key or no key, or given another template. A child given under its key and recorded template with the slot left out is not judged: planning refuses it (KST_REQUIRED_TEMPLATE_SLOT_UNFILLED). Refused before the part is planned; nothing is saved. A template instance outside an assembly, and a part released from one, is never refused. A parameter that names the collection of a present or borrowed collection part is not the assembly's to change either (KST_COLLECTION_UPDATE_NOT_ADDITIVE `collection-parameter`): it is listed in `unchangeable` and left out of `params`, and when every named parameter is such a one the repair is `override-assembly-part`, which offers no assembly update. A collection part's own name slot is not judged: no update of the part renames its collection, with or without `override` (KST_COLLECTION_UPDATE_NOT_ADDITIVE). Params `{id,params?,unchangeable?,instance,part,slots,parts,override}`: the assembly id, the parameters to change there (names only; absent on `override-assembly-part`), the named parameters an assembly update cannot change, the instance and part key the request addressed, the slot addresses it would change, the other parts that read those parameters, and `override:true`, the field that makes the same request change this part alone.",
    repairNotes:
      "`{id,params,unchangeable?,instance,part,slots,parts,override:true}` (change the named parameters with `assembly.update` of `id`, which updates every part in one save; or repeat the same `instance.update` with `changes.override:true`, which records the change as this part's override), or `override-assembly-part` `{id,unchangeable,instance,part,slots,parts,override:true}` (no assembly update can change the parameters; repeat the same `instance.update` with `changes.override:true`)",
  },

  // Slot pointer notices on source writes
  KST_TEMPLATE_INSTANCE_EDITED: {
    fault: "user",
    notice: true,
    repairId: "use-template-slot",
    meaning:
      "A saved source write to a project or a program changed code that a template instance generated; hand edits make the instance read diverged. For each changed template the message names the slots that make such changes without an edit, the `instance.update` that sets one and, for a child-list slot, the append that adds a child; on a program the first operation's sentence names the program target. A later update or field add keeps the hand edits, or refuses and names the repairs. When a project instance stores columns or form fields of a collection, the message also names that collection's `collection.field.add`. It refuses nothing. Params `{id, path, collection?}`: `collection` is the field add's collection.",
    repairNotes:
      "`{id,path,collection?}` (`instance.update` with the chosen slot's fill, or for a new field `collection.field.add` of `collection`)",
  },
  KST_ASSEMBLY_PART_REMOVED: {
    fault: "user",
    notice: true,
    repairId: "detach-assembly",
    meaning:
      "A saved source write removed the root declaration of an assembly part's template instance, so the assembly reads that part `missing`. Until the part is released, an `assembly.update` of the assembly refuses (KST_ASSEMBLY_PART_MISSING), and so does a `collection.field.add` on a collection another of its parts declares (KST_SOURCE_OPERATION_INAPPLICABLE, naming the detach); the message names both. It names the `assembly.detach` that releases the part and keeps the write; on a program its sentence names the program target to send it with. It refuses nothing. Params `{id, part, instance, path}`.",
    repairNotes: "`{id,part}` (`assembly.detach` with `part`: release the part)",
  },
  KST_RECORD_ROUTE_REMOVED: {
    fault: "user",
    notice: true,
    repairId: "keep-record-route",
    meaning:
      'A saved project write removed the last page route whose `info.record` names a collection that a list page (`info.list`) still lists, as a hand rewrite of a record page that drops its `route` export does, read from the record and list routes the basis and saved images carry. `recordHref` of that collection now returns undefined, so the list pages stop linking each title to its record. A route whose assembly part the write turned off (`assembly.update`) or whose assembly it removed (`assembly.remove`) gets none: that removes the page and the links on purpose. Any other write that drops it, an `application_write` too, gets it. The message names the page file that served the route (file pages) and, when that page should still show one record, the `route` export to put back in it (`export const route = { info: { record: "<collection>" } };`), or to recreate it with when the write deleted it, else `info.record` on the route at its URL. It refuses nothing. Params `{collection, route, file?, lists}`: the collection, the URL of its record route before the write, the basis page file that served it, and the full paths of its list pages.',
    repairNotes:
      "`{collection,route,file?,lists}` (put back `info: { record: collection }` in the route export of `file`, recreating it if deleted, or on the route at `route`; or leave the titles unlinked)",
  },
  KST_TEMPLATE_INSTANCE_MARKERS_REMOVED: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "A saved source write left no module holding the root declaration of a template instance that is no part of an assembly. No marker of the instance is left, so it no longer exists: `template_instance_list` leaves it out, and `instance.update` and `template_instance_read` of its id refuse KST_TEMPLATE_INSTANCE_NOT_FOUND. Any of its code that the write kept is ordinary code: change it with source edits. A draft that holds an `instance.remove` or `instance.detach` carries the notice on the write that saves it. It refuses nothing. Params `{id, path}`: the instance and the module that held its root.",
  },
  KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE: {
    fault: "user",
    notice: true,
    repairId: "use-template-slot",
    meaning:
      "A saved `application_write` `collection.field.add` wrote its new fields into an existing template instance (a `places` row with outcome `written`). The message lists the slots of that instance's templates that build further changes with no code edit and, per template with value slots, the `instance.update` that sets one, which keeps the new fields. One notice per written instance; one whose templates, slots and steps an earlier notice of the result printed names that notice's instance and prints only its own operations. It refuses nothing. Params `{id, path, declarations, template, slot?, key?, slots}`: `slot` and `key` name the child for a member, `slots` the listed slot names.",
    repairNotes:
      "`{id,path,declarations,template,slot?,key?,slots}` (`instance.update` with the chosen slots' fills)",
  },
  KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE: {
    fault: "user",
    notice: true,
    repairId: "write-skipped-field-lists",
    meaning:
      "A saved `application_write` `collection.field.add` added its fields to the collection but skipped lists of a template instance they belong in (`places` rows with outcome `skipped`): a hand edit changed the lists where the new entries go, its update refuses, a list shows its default columns, an assembly part's override holds the list, the page's `askFields` narrows the create form the field add wrote and does not name them (`asked`, at address `askFields`), or the place cannot take them. A hand-edited instance whose edits change other code is written, merged (`merged: true`), with no notice. The message names the lists, why, and the fix: one `instance.update` that writes them (for such a list it discards every hand edit; copying the update's new entries into the code keeps them), sent after the named repair when the update refuses, the `assembly.update` of the parameter that feeds a borrowing assembly part's list (Dashboard's `listColumns`), or a hand edit of the lists; an `asked` place's update (on an assembly part whose blueprint feeds `askFields` from a parameter, the `assembly.update` of that parameter) is printed on its own line, to send only when the request wants the create form to ask for the new fields. Sending the field add again refuses, since the collection now holds the fields. One notice per instance; a reason an earlier notice of the result gave is named by that notice's instance. It refuses nothing. Params `{id, reasons, addresses, path?, update?}`: `reasons` are the places reasons, `update` the operation to send.",
    repairNotes:
      "`{id,reasons,addresses,path?,update?}` (send `update` with `application_write`, or add the fields to the lists at `addresses` in `path` by hand)",
  },
  KST_FIELD_ADD_BADGE_AVAILABLE: {
    fault: "user",
    notice: true,
    repairId: "show-field-badge",
    meaning:
      "A saved `application_write` `collection.field.add` added a boolean field to a collection whose lists an assembly's parameter can label (CRUD's `badges`: a label beside each record's title while the field is true), and that parameter does not name the field (`places` rows with outcome `skipped`, reason `badges`, at each list's badges slot). The field add never sets it: the field shows as a column only. The message names the assembly, the new fields, the modules of those lists and the `assembly.update` of that parameter: its existing entries first and unchanged, then one entry per new field labelled with its readable label; to send only when the request wants a label, each new field's label changed to the request's words, or kept when the request names no text. One notice per assembly; none when the same write's `assembly.update` of that assembly sets the parameter. It refuses nothing. Params `{id, fields, paths, update}`: `id` the assembly, `fields` the new boolean fields, `paths` the list modules, `update` the operation to send.",
    repairNotes:
      "`{id,fields,paths,update}` (when the request wants a label, set each `fields` entry's label in `update` to the request's text or keep it, leave the other entries unchanged, and send `update` with `application_write`)",
  },
  KST_FIELD_ADD_COLUMN_HEADER: {
    fault: "user",
    notice: true,
    repairId: "set-column-header",
    meaning:
      "A saved `application_write` `collection.field.add` gave each new field a column in a list it wrote (a `places` row with outcome `written`) or in a list of the collection's owning assembly whose blueprint labels its fields (CRUD's `labels`, outcome `follows`). The message names the header each column got (the new entry's, or the field's readable label) and prints the writes that change it, as KST_COLLECTION_FIELD_ADD_REFUSED `name-taken` prints them: one `assembly.update` of the labels parameter (its recorded labels kept), and one `instance.update` per written instance of its lists' columns (all columns kept, `override` on an assembly part), each header a placeholder (`<new header>`, or `<new NAME header>` for several fields), to send only when the request names other header text. One notice per field add; none when no list shows a new column through a write the field add can name. It refuses nothing. Params `{fields, writes}`: the new fields with a column, the operations to send.",
    repairNotes:
      "`{fields,writes}` (replace each placeholder in `writes` with the header text the request names and send them in one `application_write`)",
  },
  KST_FIELD_ADD_ENUM_VALUES_MERGED: {
    fault: "user",
    notice: true,
    repairId: "check-merged-enum-values",
    meaning:
      "Notice on a saved `application_write` `collection.field.add`, **never a refusal**: its `rename` mapped two or more declared values of an enum field to one value, or one onto a value the field keeps, so their records now hold that one value and can no longer be told apart. The save is as sent. One notice per field add, with one line per merged-into value naming the values merged into it; a one-to-one rename gets none. It then prints the one `collection.field.add` that lists every merged value again, a plain widening (the merged records keep the merged-into value, so the person says which to set back). Params `{collection, field, merges, write}`, `merges` each `{from, to}`.",
    repairNotes:
      "`{collection,field,merges,write}` (nothing to do when the request asked for each merge of `merges`; otherwise send `write` with `application_write` and ask the person which merged records to set back)",
  },

  // Classifier element edits
  KST_EDIT_INSIDE_TEMPLATE_INSTANCE: {
    fault: "user",
    fix: "Change the instance through a slot with `instance.update`. For `inside`, make a change no slot builds as a source edit of `path`; later updates keep it unless they change the same code. For `reference`, `holds` and `carried`, detach with `instance.detach` first, which ends its catalog updates for good.",
    repairId: "edit-template-instance",
    meaning:
      "An `nf-edit` names a node inside a template instance: the node's module-level declaration is the instance's root or one of its listed members. Every node an operation names is read: the edited element or value, and a `jsx.move`'s destination parent and sibling. These operations do not change instance code; a source edit of it saves, the instance reads `diverged`, and later updates keep the edit unless they change the same code. The edit is refused whether the instance is clean or already diverged, and `scope: \"all\"` does not admit it. The JSX reference to a declaration an instance owns is refused the same way, though the instance does not own that code: an update of the instance rewrites the reference's attributes and children. So is a named node that is such a reference or lies inside one (its attributes or children), except a `jsx.move` sibling, which only marks a position and may be the reference itself; and an edit that takes away code holding such a reference: a removed, moved or replaced node's subtree, the value a `jsx.property.set` or `jsx.property.remove` replaces, or the children a `jsx.content.set` replaces. A `jsx.move` to another module that carries an unexported declaration along or exports it (the executor's result `declarations`) is refused when an instance owns that declaration (the message names it and the change), and when a declaration it carries along holds such a reference. Any other node in code the instance does not own is not refused. A refactor entry of `application_write` is checked by the same rule after the executor applies it, plus a seal comparison. Params `{instance,path,name,reason,key?,slot?,slots?}`: the instance id, the module and name of the owning declaration, and which case refused. `reason` is closed: `inside`, a named node lies in a declaration the instance owns, and when the owning template has slots to list, the message lists them (a refused `jsx.property.set` or `jsx.property.remove` whose `name` is a slot first), for a member then its enclosing template's, each with the `instance.update` that sets its slots, `slots` names them, and `key` and `slot` name a member's child, and for a change no slot builds the message names a source edit of the module; `reference`, a named node is the reference or lies inside it; `holds`, the code the edit takes away (a removed, moved or replaced subtree, a replaced attribute value or children, or a declaration a move carries along) holds the reference; `carried`, a cross-module `jsx.move` or a `component.extract` would move or export a declaration the instance owns; `reads`, a refactor changes a binding the instance reads through an alias, so its seal changes (`path` and `name` are the instance root's).",
    repairNotes:
      "`{instance,path,name,reason,key?,slot?,slots?}` (change a slot with `instance.update`; for `inside` with no slot that builds the change, make it as a source edit of `path`, which later updates keep unless they change the same code; for `reference`, `holds` and `carried`, detach the instance with `instance.detach` first, which ends its catalog updates for good; for `reads`, remove the aliased reads from the instance first, or leave the change)",
  },
  KST_EDIT_SCOPE_AMBIGUOUS: {
    fault: "user",
    fix: 'Ask the user; resubmit the same edit with `scope: "all"` if they agree to change every place, otherwise leave it.',
    repairId: "confirm-element-edit-scope",
    meaning:
      "An `nf-edit` changes a place the host cannot prove renders once, and the edit does not say `scope: \"all\"`, which covers every place of the edit. The places are: an element operation's or `jsx.remove`'s element; a `jsx.move`'s element at its source and where the move puts it (the message names the destination); an `expression.replace`'s expression, which in a module-level declaration reports `scope` `module` with `reason` `module-level`, since every importer may read it, and elsewhere is evaluated as often as an element at its place renders. A batch reads a removed element and a moved element's source on the accepted source, and an element operation's element, a moved element's destination and a replaced value at the node the executor's result names for it, where the batch left it, since another entry can add a use of its component or shift its place. A changed class or text then shows at every place the element appears, so the user decides. A refactor entry (`rename`, `parameter.add`, `parameter.remove`, `component.extract`) changes every use by definition, has no `scope` and is not checked. Params `{path,scope,reason}`.",
    repairNotes:
      '`{path,scope,reason}` (ask the user; submit the same edit with `scope: "all"` when they agree to change every place, or leave it)',
  },

  // Classifier collection field edits
  KST_COLLECTION_FIELD_ADD_REFUSED: {
    fault: "user",
    fix: "Rename a taken field, make a new field optional or give it a `default`, name a declared collection, or fix the descriptor `rule` names; on enum-values, send that field alone with its new value list, naming each declared value it leaves out in `rename` or `remove`, or take the step the message names; on no-declaration or fields-form, edit the declaration first.",
    repairId: "fix-collection-field",
    meaning:
      "The fields cannot be added to the named collection declaration. `reason` is closed. `no-declaration`: the module does not hold exactly one `collection(...)` declaration with that name. `fields-form`: the declaration's fields argument is not an object literal whose members are all keyed; a spread, a reference or a computed key leaves the complete field list unknown. `name-taken`: a new field's name or its stored key is already a field or a stored key of the collection, is given twice in the operation, or is reserved; a relationship `x` is stored as `xId`, and `id` and names starting with `_` are reserved. On an `application_write` a declared field the entry gives with other members than declared (other than an enum values or decimals change) is `name-taken` too; its message first says to leave the field out to keep the declaration, then prints the `source_edit` whose replacement declares each such field as sent, when the field's entry text (its key, a colon and a descriptor ending in `}`) occurs once in the module and the field rules admit the field as sent beside the declared fields and the entry's new ones, which the message sends first (a field they refuse, as a create-stamped date given `required` or a `default`, is left out of the `source_edit`, which the gate would refuse, and the message gives its rule first); a field declared exactly as sent refuses only when the collection could not be read before the write or an entry before the field add may change it, which the message says. `required-without-default`: a new field says `required: true` and gives no `default`, so existing records would have no value; a required relationship is always this refusal, because a relationship takes no default. `missing-target`: a relationship or join names a collection the working revision does not declare. `invalid-field`: the descriptor breaks another rule of the collection field roster (`collectionFieldRefusalV1`, `@karst/nf-schema`), named by `rule`: the validator's reason (`invalid-name`, `invalid-descriptor`, `invalid-type`, `invalid-member`, `relationship-name`, `invalid-enum-values`, `invalid-enum-colors`, `invalid-default`, `invalid-stamp`); a default that is not a literal the source can hold is `invalid-default` too. `enum-values` (`application_write` only): an entry names a declared enum field, so it must change its values (add values, or rename or remove declared ones, each named in `rename {old: new}` or `remove [old]`), and does not: its `type` is not `enum`, its `values` leave out a declared value that `rename` and `remove` do not name (on a project target only the default, or a value a template instance names outside a list of every declared value (board columns, form options), such as in a filter preset, a count card's or an aggregate column's `where`, or a relationship path's filter, or any value when the instances cannot be read; another such value is removed (KST_APPLICATION_WRITE_REWRITTEN `enum-value-removed`), and the save refuses when stored records hold it, its message counting them and naming no `path`), or change nothing, a `rename` or `remove` names an undeclared value or one `values` still lists, a renamed value's new name is not in `values` (a new name, or a kept value: a merge, which saves with KST_FIELD_ADD_ENUM_VALUES_MERGED) or is renamed too (a chain, a swap, or a value renamed to itself; the message prints the field adds that rename one after another), the default is removed, its `required` or `default` differ from the declared ones (a renamed default under its new name), it gives a member other than `name`, `type`, `values`, `rename`, `remove`, `colors`, `required`, `default` and `unique: false`, or `colors` that is not an object, or the field add lists other fields beside it; or the field is declared in ordinary source without literal values or colors (change them with source_edit) or with colors given (send it without colors, then set them with source_edit), or by a template that fixes its values (Tasks; detach it first). The message says which. The whole operation refuses on its first such field. Params `{path?,collection,reason,field?,rule?}`: the module (absent on the save's refusal), the collection name, the reason, the refused field's name when one field is at fault, and the roster rule on `invalid-field`.",
    repairNotes:
      "`{path,collection,reason,field?,rule?}` (give another name, make the field optional or give it a default, or name a declared collection; on `enum-values` send the field alone with its new value list, naming each declared value it leaves out in `rename` or `remove`, or follow the message; on `no-declaration` and `fields-form` change the declaration as ordinary source first)",
  },
  KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE: {
    fault: "user",
    fix: "Send the field add as an `application_write` `collection.field.add` entry, which updates the instance (its `fields` slot or a fill that adds the field) or its assembly's `fields` parameter. If none adds the field, make the change as a source edit of `path`; later updates keep it unless they change the same code.",
    repairId: "edit-template-instance",
    meaning:
      "An `nf-edit`'s `collection.field.add` names a collection a template instance declares: the declaration is the instance's root or one of its listed members. This operation does not change instance code; a source edit of the declaration saves, the instance reads `diverged`, and later updates keep the edit unless they change the same code, as for KST_EDIT_INSIDE_TEMPLATE_INSTANCE. The fields of that collection change through the instance's update (its `fields` slot, or a fill that adds the field) or the `fields` parameter of the assembly that owns the instance; an `application_write` `collection.field.add` picks that update and writes it. The check runs where the target's NF is, after the NF executor accepted the operation and before anything is prepared. Params `{instance,path,name,collection}`: the instance id, the module and local name of the owning declaration, and the collection name.",
    repairNotes:
      "`{instance,path,name,collection}` (send an `application_write` `collection.field.add`, which changes the instance's `fields` slot or fills with `instance.update`, or its assembly's `fields` parameter with `assembly.update`; if none adds the field, make the change as a source edit of `path`, which later updates keep unless they change the same code; detach the instance with `instance.detach` only to end its catalog updates for good)",
  },

  // Batch conflicts
  KST_BATCH_CONFLICT: {
    fault: "user",
    fix: "Give each object's changes in one entry: merge the two entries, make one of the changes in a later write, or leave one entry out.",
    repairId: "fix-batch-conflict",
    meaning:
      "Two entries of one batch change the same object, or one changes code the other removes, so the batch has no single result; or (`entry-order`) the entries name collections in an order no move fixes: a cycle, each naming a collection another creates, or a move that would change which entry a `{ref: n}` names. `reason` is closed.",
    repairNotes:
      "`{reason,entries,id?,path?,part?,instance?,keys?}` (give one object's changes in one entry: merge the two entries, change an assembly's part in a later write than the assembly, place the part outside the updated instance, or leave one of the two entries out)",
  },

  // Page source observation and page context
  KST_SOURCE_OCCURRENCE_UNAVAILABLE: {
    fault: "system",
    repairId: "choose-source-target",
    meaning:
      "A rendered node's source occurrence, or the next link of its component-use path, is unavailable. Nothing is guessed. `reason` is closed. `tracking-off`: the project runs with `execution.runtimeTracking: false`. `unregistered-node`: the node has no registration and no registered ancestor in its use context, such as DOM a library creates with `document.createElement` itself, a node outside the project's runtime roots (a retained inactive route; page capture skips Helm roots), or server-rendered output with no evidence attribute: a cacheable (epoch-free) region artifact, interpreted or program SSR, or an element past the server's evidence bounds. `provisional`: the node is output that is not a saved revision, such as an uncommitted render or a program mount running a streamed candidate or first preview; the host resolves no source basis for it and it is no durable edit target. `use-unavailable`: the use that placed the output is not known, such as a module-helper component use, a direct handle call, or a route level the Router places below the first. `basis-unknown`: the host cannot resolve the named basis, such as an activation it did not issue or no longer retains. `evidence-unavailable`: a server-rendered node whose evidence row is not usable: its render attempt's evidence was refused (KST_SSR_EVIDENCE_MALFORMED), or a delivery that replaces its region failed after it began applying. `claim-mismatch`: hydration claimed a server-rendered node for a client occurrence other than the one its server row names. Params `{reason}`.",
    repairNotes:
      "`{reason}` (find the target among source candidates, or ask the user to choose it in the target form or name it in the request)",
  },
  KST_PAGE_CONTEXT_ROWS_STALE: {
    fault: "system",
    notice: true,
    repairId: null,
    meaning:
      "Notice: automatic page-context rows were dropped because a source basis they reference changed after capture. A row is stale when any basis it references changed: its occurrence's, a use link's, or its component's. A server-rendered row's project basis includes its promotion cursor, so any promotion makes it stale. Rows whose bases are unchanged are kept. A basis the host cannot resolve counts as changed. Params `{bases,instances,elements}`: the changed bases and the dropped component instances and element rows.",
  },
  KST_PAGE_SELECTION_STALE: {
    fault: "user",
    fix: "Ask the user to pick the element again on the current page, then send the request again.",
    repairId: "reselect-page-element",
    meaning:
      "An explicit page selection names a source basis that changed after it was picked, or source the classifier cannot join to the current source facts: a server-rendered row from another promotion cursor, or a page served from another accepted head than the one classifier reads (between a save and its serving). It is not replaced by a similar current element, automatic rows or project-wide candidates: the request waits until the user picks it again. A page whose tracking value differs from the running one (KST_RUNTIME_TRACKING_MISMATCH) blocks the same way for each pick that carried source. Params `{selections}`: the selections' positions in the received snapshot, ascending.",
    repairNotes: "`{selections}` (ask the user to pick the element again on the current page)",
  },
  KST_PAGE_CONTEXT_TRUNCATED: {
    fault: "system",
    notice: true,
    repairId: null,
    meaning:
      "Notice: the page context leaves some mounted source unlisted; candidates are searched more widely. `reasons` lists the snapshot's closed markers that cut rows: `instances-bound`, `elements-bound` (rows cut by the page-context size bound, which keeps explicit selections, then an observation's targets, then mounted components, then in-viewport rows, then other rows), `unregistered-node` (output the page could not observe), `unresolved-node` (observed output that resolved to no source: provisional, a broken use chain, a claim mismatch or an unknown basis). A cut text, route, title or target name, value or href (`text-bound`), a table or list cut at its 30 lines (`rows-bound`) and an observation's cut targets (`targets-bound`) keep every row and raise no notice. Params `{reasons}`.",
  },
  KST_RUNTIME_TRACKING_OFF: {
    fault: "user",
    notice: true,
    repairId: "enable-runtime-tracking",
    meaning:
      "Notice: page source links are unavailable because the project runs with `execution.runtimeTracking: false`. Route and title are kept; targets come from named-page and project-wide source candidates. Params `{setting}`.",
    repairNotes:
      "`{setting}` (set `execution.runtimeTracking` to `true` in the project configuration when page-aware targeting is wanted)",
  },
  KST_PAGE_SELECTION_OUTSIDE_CHAT: {
    fault: "user",
    fix: "Ask the user to make this edit from the project chat, or from the chat of the program `programId` names.",
    repairId: "open-program-chat",
    meaning:
      "An explicit page selection has no link in the basis this chat writes: the element and every component use on its path belong to the project or to another program. Nothing is written. `owner` names the owner of the selected element: `project`, or `program` with its `programId`. Params `{owner,programId?}`.",
    repairNotes: "`{owner,programId?}` (edit it from the project chat or from that program's chat)",
  },
  KST_RUNTIME_TRACKING_MISMATCH: {
    fault: "user",
    fix: "Ask the user to reload the project page, then pick the element again.",
    repairId: "reload-current-release",
    meaning:
      "The page runs with another `execution.runtimeTracking` value than the running project revision, so its page source evidence is not used. Params `{setting,page,running}`: the setting and the two values.",
    repairNotes: "`{setting,page,running}` (reload the project page)",
  },
  KST_ERROR_BOUNDARY_CAUGHT: {
    fault: "user",
    notice: true,
    repairId: "fix-caught-error",
    meaning:
      "Notice on a page observation or page context: an error boundary of the app (an authored `Errored`, or one a catalog component renders) caught an error thrown by project code and shows its fallback instead of its content, so that part of the page is broken although no save or tool call failed. Read the component that threw, fix the code that throws, save, and observe the route again; the notice is gone once the boundary shows its content. A deliberate throw is reported too: render that state (empty, not found) without throwing. Karst's own component boundary reports KST_AUTHORED_CODE_FAILED instead. At most 8 notices per page, one per error a boundary's fallback still shows at capture. Params `{route,component,boundary,message}`: components as `modulePath#Name`, `message` cut at 240 characters. For a failed managed read, `message` is the read's cause message when it has one: a server function's thrown answer, or `query \"<name>\": the server function this query calls failed, not this component` when that query's server function's own code failed, which is fixed in the server function, not in `component`.",
    repairNotes:
      '`{route,component,boundary,message}` (fix the code in `component` that throws `message`, or for a `message` that starts with query "name": the server function that query calls; save, and observe `route` again)',
  },
  KST_PAGE_CONTEXT_MALFORMED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A page-context snapshot or observation record is malformed: over its byte bound (the UTF-8 length of the value's JSON encoding), not JSON, an extra or missing key, an index outside its dictionary, a duplicated dictionary row, a path link that is not a component use, an ambiguous resolution with fewer than two distinct candidates, text over its bound, a non-canonical site reference, or source rows from a page with tracking off. Params `{field}`: the first malformed field.",
    repairNotes: "`{field}`",
  },
  KST_PAGE_SNAPSHOT_UNAVAILABLE: {
    fault: "user",
    fix: "Call read_page_context with a snapshot id from this conversation's page-context summaries, or ask the user to send the request again from the page.",
    repairId: "use-page-snapshot",
    meaning:
      "A page-context snapshot id its conversation does not keep: Pi's `read_page_context` named an id no message of the conversation carried, or one older than the conversation's 32 most recent snapshots; or a classifier answer resumes a question asked with a snapshot whose stored record cannot be read (the question's snapshot is never evicted). Kept snapshots are stored with the conversation (`karst-page-context` session entries) and read again after a restart, after tree navigation and in a fork. Nothing is read or resumed; the page is not captured again. Params `{snapshotId}`.",
    repairNotes:
      "`{snapshotId}` (read a snapshot id named in this conversation's page-context summaries, or send the request again from the page)",
  },
  KST_PAGE_CONTEXT_NOT_RECORDED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Message record not landed: a message's validated page context (`component` `page-context-record`, a `karst-page-context` entry) or its attached text files (`attachments-record`, a `karst-attachments` entry) did not land in its Pi conversation, so the message was not sent to Pi or the classifier. Closed `reason`: `oversize` (the record exceeds 512 KiB) · `not-acknowledged` (Pi did not run the record command, the extension reported an error, or its acknowledgement did not parse) · `timeout` (no acknowledgement in time) · `not-running` (Pi ended first). Params `{component,reason}`.",
    repairNotes: "`{component,reason}`",
  },
  KST_SSR_EVIDENCE_MALFORMED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Server-rendered observation evidence of one render attempt (a bootstrap document or one region delivery) is malformed as a table, so it is downgraded rather than refused. The table is checked in the browser where its rows are used (the bootstrap document-block decoder, a region delivery's evidence attempt): not JSON or over 1 MiB (document block only; the UTF-8 length of its JSON), an extra or missing key, a tuple of the wrong length, an attempt other than the one its carrier grants, an `offset` that is not the attempt's next position (a lost, repeated or reordered table), an index outside its dictionary, a container or site named twice in the attempt, an instance whose component is not a declaration or whose use is not a component use, a parent that does not precede its instance, a count bound exceeded, or a non-canonical site reference. The delivery continues: the document or region still renders, streams and hydrates. The attempt keeps the rows it accepted before the refusal and accepts no later table; its other server-rendered nodes resolve unavailable `evidence-unavailable` (KST_SOURCE_OCCURRENCE_UNAVAILABLE). The refusal is reported as the browser work mark `browser.observation-evidence-refused`, not shown in the UI. Not this code: a frame's `observation` value that is not a plain JSON object, nests more than 8 deep or exceeds 1 MiB fails its frame like any malformed field (KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `shape` on a region delivery, KST_SSR_BOOTSTRAP_UNAVAILABLE `invalid-host-answer` on the bootstrap answer). Params `{field}`: the structural path of the first malformed field.",
    repairNotes: "`{field}`",
  },
  KST_RESERVED_ATTRIBUTE: {
    fault: "user",
    fix: "Rename or remove the authored `data-tro` or `data-tro-table` attribute.",
    repairId: "rename-reserved-attribute",
    meaning:
      "An authored intrinsic element names an attribute reserved for server-rendered page evidence: `data-tro` (the per-element index) or `data-tro-table` (the evidence document block), in any letter case. Refused at compile time for literal attributes of compiled declarations, in both projections whatever `execution.runtimeTracking` is, so the setting never changes admission. With tracking on, a spread that names one is filtered instead (the attribute is omitted) on both targets, except in module-scope JSX. Interpreted units are not checked. The browser reads only gateway-written blocks (direct children of `<body>`) and adopts a `data-tro` key only while its render attempt is open and only for that attempt's id, so an authored lookalike that escapes compilation is ignored. Params `{name}`: the reserved name.",
    repairNotes: "`{name}` (rename or remove the authored attribute)",
  },

  // Packages from the lockfile
  KST_MULTIPLE_LOCKFILES: {
    fault: "user",
    fix: "Delete the lockfile of the package manager the project does not use, keeping one of `package-lock.json` and `pnpm-lock.yaml`.",
    repairId: "remove-lockfile",
    meaning:
      "Two lockfiles: the project root holds both `package-lock.json` and `pnpm-lock.yaml`, so no single package manager owns resolution. Nothing else is read. Params `{lockfiles}`: both file names",
    repairNotes: "`{lockfiles}` (delete the lockfile of the manager the project does not use)",
  },
  KST_DEPENDENCY_FILE_MALFORMED: {
    fault: "user",
    fix: "Correct the file `file` names (`package.json` or `.karst/vendor/lock.json`), or regenerate the lockfile with npm 7+ or pnpm 9+; for lockfile-workspace, install outside the pnpm workspace.",
    repairId: "fix-dependency-file",
    meaning:
      "Dependency file unreadable or unsupported. Closed `reason`: `manifest-malformed` (`package.json` is not a UTF-8 JSON object, or a dependency group or `packageManager` has the wrong type) · `lockfile-malformed` (the lockfile is not UTF-8 JSON or YAML of its format, an entry has the wrong shape, or a required edge names an entry the lockfile lacks) · `lockfile-version` (`package-lock.json` `lockfileVersion` other than `3`, or `pnpm-lock.yaml` `lockfileVersion` other than `'9.0'`) · `lockfile-workspace` (`pnpm-lock.yaml` has importers besides `.`: the project is part of a pnpm workspace). When `packageManager` is set, pnpm writes its own lock as a first YAML document; the project's lock is the last document. Params `{file,reason,detail}`: `detail` names the field or edge at fault, or the version found (`absent` when missing)",
    repairNotes:
      "`{file,reason,detail}` (correct `package.json`; regenerate the lockfile with a supported manager: npm 7 or later writes version 3, pnpm 9 or later writes `'9.0'`; for `lockfile-workspace`, install the project outside the workspace)",
  },
  KST_RELEASE_PACKAGE_ENTRY_INVALID: {
    fault: "user",
    fix: "Remove or change the dependency that needs another copy or version of the release package, and restore a missing or changed release package entry with `karst upgrade`.",
    repairId: "keep-release-package",
    meaning:
      "Release package entry wrong. Only the lockfile is checked. Each direct release package (`karst`, the Solid core, `@solidjs/router` and the other packages the release fixes in `package.json`) has exactly one entry, at the release's version; `karst` is satisfied by the local release archive `file:.karst-release/karst.tgz` whatever version it records, or by the release's own version from the registry. Each library-partition closure pin (`release-metadata.json` `libraryPartition.pins`) holds as an edge: some instance of the pin's `parent@parentVersion` exists, and every such instance resolves the pinned dependency to an instance at the pinned version. Other copies of a closure-only package, such as a project's own older version, are admitted. Closed `reason`: `missing` (no entry for a direct release package) · `duplicate` (a second entry, such as the nested copy a manager adds for a range that excludes the release's version) · `version` (the one entry is at another version) · `pin` (a pin's parent is absent at its version, or one of its instances resolves the dependency elsewhere). Params `{package,expected,reason,entries}`, plus `{parent,parentEntry}` for `pin`: `package` and `expected` are the release package or pinned dependency and its version; `entries` lists the entries found as `{key,version}` (`key` the npm lock location or pnpm snapshot key): every entry of that name for a direct package, the dependency the failing parent resolves to for `pin`; `parent` is the pin's `name@version` and `parentEntry` the failing parent instance, or null when none exists",
    repairNotes:
      "`{package,expected,reason,entries,parent?,parentEntry?}` (remove or change the dependency that needs another copy or version of the release package; release packages change only through `karst upgrade`)",
  },
  KST_RELEASE_ARCHIVE_MISMATCH: {
    fault: "user",
    fix: "Run `karst upgrade` in the project: it installs the running release's archive and records its lockfile entry in a new revision.",
    repairId: "upgrade-project-release",
    meaning:
      "A package manager install refused before it ran, nothing installed: the lockfile's `karst` entry for the release archive `file:.karst-release/karst.tgz` names another build than the project's own archive. npm and pnpm install a `file:` tarball from their content cache by the lockfile's integrity, so the install would run that other build, such as a karstbox backup's browser build. Closed `reason`: `integrity` (the archive's SHA-512 differs from the entry's `integrity`) · `missing` (the entry records an integrity and the project has no archive). Raised before every manager install of a local project: the start's install of the accepted files and a dependency change's install",
    repairNotes:
      "`{file,reason,recorded,archive}` (`file` the lockfile, `recorded` the entry's integrity, `archive` the archive's integrity or null when missing; run `karst upgrade`)",
  },
  KST_DEPENDENCY_SOURCE_UNSUPPORTED: {
    fault: "user",
    fix: 'Declare `package` by a registry version range (`"^1.2.0"`) or an `https:` tarball URL; for no-integrity, reinstall so the lock records the integrity.',
    repairId: "use-registry-dependency",
    meaning:
      "Dependency source unsupported: a dependency is a registry package or an `https:` tarball whose lock entry records its integrity. Closed `reason`: `npm-alias` (an `npm:` specifier in `package.json`, an npm lock entry whose `name` differs from its location, or a pnpm edge to a package of another name) · `local` (a `file:`, `link:`, `portal:`, `workspace:` or path specifier, an npm `link` entry, or a pnpm `link:`, `file:` or directory entry; the release's `karst` archive `file:.karst-release/karst.tgz` is admitted) · `git` (a git URL or hosted shorthand such as `github:owner/repo` or `owner/repo`, an npm `git+` resolution, or a pnpm git or `gitHosted` resolution) · `http` (an `http:` specifier, or a recorded archive URL outside the registry that is not `https:`; the registry is `https://registry.npmjs.org/` unless the caller names the project's) · `no-integrity` (a recorded `https:` archive outside the registry without an `integrity`: npm `resolved` with no `integrity`, or a pnpm `resolution` with a `tarball` and no `integrity`). Params `{package,specifier,reason,file,entry}`: `file` is the dependency file and `entry` the manifest field (`dependencies.x`) or lock entry at fault",
    repairNotes:
      '`{package,specifier,reason}` (declare the package by a registry version range, such as `"x": "^1.2.0"`, or by an `https:` tarball URL, in place of the aliased, local, git or `http:` source; for `no-integrity`, reinstall so the manager records the archive\'s integrity)',
  },
  KST_PROJECT_PATCH_UNSUPPORTED: {
    fault: "user",
    fix: "Remove the listed entries from `patchedDependencies` and their patch files, then reinstall.",
    repairId: "remove-project-patch",
    meaning:
      "Project-added patch: `pnpm-lock.yaml` `patchedDependencies` names a patch the release does not own. Release-owned patches (`RELEASE_PATCHES`) are admitted. Params `{patches}`: the refused keys (`name@version`), sorted",
    repairNotes:
      "`{patches}` (remove the entries from `patchedDependencies` and their patch files, then reinstall; release patches stay)",
  },
  KST_IMPORT_NOT_DIRECT_DEPENDENCY: {
    fault: "user",
    fix: "Add `package` as a direct dependency with dependency_add, or import a package the root `package.json` already declares.",
    repairId: "add-direct-dependency",
    meaning:
      "Authored bare import names no direct dependency. An authored bare import must name a package in `dependencies`, `devDependencies`, `optionalDependencies` or `peerDependencies` of the root `package.json`, or a release package (closure pins included); profiles may narrow this further, and strict interpretation keeps its own binding rule. Closed `reason`: `transitive-only` (the lockfile holds the package only as a dependency of another package; pnpm does not link it for the project either) · `not-installed` (no lock entry names it). Params `{specifier,package,reason}`",
    repairNotes:
      "`{package,specifier}` (add `package` as a direct dependency of the root `package.json`, with `dependency_add`, or import a package the project already declares)",
  },

  // Installed packages in the browser
  KST_DEPENDENCY_COMPUTED_REQUIRE: {
    fault: "user",
    fix: "Use another version of `package`, or another package, whose build has no computed `require` or glob-shaped import.",
    repairId: "replace-dependency",
    meaning:
      'Computed `require`: a file the specifier\'s build reaches calls `require` with an argument that is not a string literal, or a `require` or `import()` whose argument is a string concatenation or template (`"./b" + n`), which the bundler would expand over files and does not through the resolver, so no bundled module can answer it. Params `{slot,phase,specifier,reason,detail}`: `reason` is `computed-require`; `detail` names the file, line and call',
    repairNotes:
      "`{package,version}` (use another version or package; `package` is the specifier's package)",
  },
  KST_DEPENDENCY_NODE_BUILTIN: {
    fault: "user",
    fix: "Use another version of `package`, or another package, that does not import Node builtins in the browser.",
    repairId: "replace-dependency",
    meaning:
      "Node builtin: the specifier's build imports a Node builtin (`fs`, `node:fs`, ...) that its package's `browser` field does not replace. Params as KST_DEPENDENCY_COMPUTED_REQUIRE with `reason` `builtin`; `detail` names the importing file and the builtin",
    repairNotes: "`{package,version}` (as KST_DEPENDENCY_COMPUTED_REQUIRE)",
  },
  KST_DEPENDENCY_SECOND_INSTANCE: {
    fault: "user",
    fix: "Import the partition's root of that package instead of an internal file, or use another version or package.",
    repairId: "replace-dependency",
    meaning:
      "Second instance: the specifier's build reaches a file of a release package (`karst`, `drizzle-orm`) or of a package instance the partition holds, other than a root or held root the partition serves, so the page would hold a second copy of its state. Solid core and the Router always load as the partition's instance. Params as KST_DEPENDENCY_COMPUTED_REQUIRE with `reason` `partition-instance`; `detail` names the file",
    repairNotes:
      "`{package,version}` (as KST_DEPENDENCY_COMPUTED_REQUIRE; or import the partition's root of that package instead)",
  },
  KST_DEPENDENCY_NOT_LOCKED: {
    fault: "user",
    fix: "Install the dependencies again so `node_modules` matches the lockfile and the lock records `package`.",
    repairId: "reinstall-dependencies",
    meaning:
      "Not locked: the specifier's build reached an installed package the lockfile does not record at that version (npm by location; pnpm by the importer's lock edge, else a unique `name@version`), or the project has no lockfile, so no binding identity can be derived from the lock. Params as KST_DEPENDENCY_COMPUTED_REQUIRE with `reason` `not-locked`; `detail` names the package and its directory",
    repairNotes:
      "`{package,version}` (install the dependencies again so `node_modules` matches the lockfile; `package` is the unrecorded package)",
  },
  KST_DEPENDENCY_IMPORT_UNRESOLVED: {
    fault: "user",
    fix: "Use another version of `package`, or another package, whose imports resolve in its installation.",
    repairId: "replace-dependency",
    meaning:
      "Unresolved import: a file the specifier's build reaches imports a relative path, package subpath or export that its installation does not hold, a used named import of a name the base Solid library does not export (from `solid-js`, `@solidjs/web` or `@solidjs/signals`; a namespace member read of one is `undefined`), or a package whose `package.json` is invalid. A `require` of a package no `node_modules` directory holds stays a runtime `require`, which throws where a guarded optional dependency expects it to. Params as KST_DEPENDENCY_COMPUTED_REQUIRE with `reason` `unresolved-import`; `detail` names the importing file, the specifier and the resolver's failure",
    repairNotes: "`{package,version}` (as KST_DEPENDENCY_COMPUTED_REQUIRE)",
  },

  // Dependency install and dependency files
  KST_DEPENDENCY_NOT_INSTALLED: {
    fault: "user",
    fix: "Run `command` by hand and correct what it reports; for no-lockfile, install with npm or pnpm to create a lockfile; for release-package, first remove the named packages from the project.",
    repairId: "reinstall-dependencies",
    meaning:
      "Dependency change not installed. Closed `reason`: `no-lockfile` (the project root holds neither `package-lock.json` nor `pnpm-lock.yaml`, so no manager owns its dependencies) · `install-failed` (the install exited non-zero or could not start, such as a dependency that does not resolve or a registry that cannot be reached; the message carries the tail of the manager's output) · `files-changed` (the dependency files changed during each of three installs) · `not-installed` (a source-checkout start refused because packages the project's `package-lock.json` records are absent from `node_modules` or installed at another version; the message names their lock locations) · `release-package` (a source-checkout start refused because the project's lock or `node_modules` holds its own `karst` or release package, which the source runtime serves; the message names them). Params `{manager,reason,command}`: `manager` is `pnpm`, `npm` or null (null for `not-installed` and `release-package`); `command` the install run, or for `not-installed` and `release-package` the command that installs the project's lock, `\"\"` for `no-lockfile` and `files-changed`",
    repairNotes:
      "`{manager,reason,command}` (run the install by hand and correct what it reports; a held `install-failed` or `files-changed` is installed again by the audit or after a hand-run install)",
  },
  KST_DEPENDENCY_FILE_UNUSABLE: {
    fault: "user",
    fix: "Replace `file` with a regular UTF-8 file within the bounds or remove it; for write-back-failed, copy the kept files back into the project root.",
    repairId: "fix-dependency-file",
    meaning:
      "Dependency file cannot be used: a root dependency file or `.karst/vendor/` entry could not be read or recorded as an accepted dependency file. Closed `reason`: `not-regular` (not a regular file) · `unreadable` (the read failed) · `not-utf8` (a text dependency file that is not UTF-8) · `too-large` (one file exceeds the per-file bound) · `too-many-files` (more files than the bound) · `total-too-large` (the files together exceed the total bound) · `write-back-failed` (start installed the accepted dependency files and could not write back the files edited while the service was stopped; `file` names the project-relative directory, under `.karst/state/dependency-edits/`, that keeps a copy of them). A file the dependency model refuses keeps its own code (KST_MULTIPLE_LOCKFILES–KST_PROJECT_PATCH_UNSUPPORTED). Params `{file,reason}`: the path at fault and why",
    repairNotes:
      "`{file,reason}` (replace the entry with a regular UTF-8 file within the bounds, or remove it; for `write-back-failed`, copy the kept files back into the project root)",
  },

  // Dependency transaction
  KST_INSTALL_SCRIPT_SKIPPED: {
    fault: "user",
    notice: true,
    repairId: "replace-dependency",
    meaning:
      "Warning: an installed package has an install script that was not run, because strict script policy is off and the package is not allowlisted (npm `allowScripts`, pnpm `allowBuilds`). The package is installed without running it and the change continues; code that needs the script's output may fail at run time. Params `{package,version}`",
    repairNotes:
      "`{package,version}` (allowlist the package for scripts, or choose another package)",
  },
  KST_DEPENDENCY_CHANGE_ADMISSION_FAILED: {
    fault: "user",
    fix: "Fix the source the admission failure names, or choose other packages or versions, then request the dependency change again.",
    repairId: "revise-dependency-change",
    meaning:
      "Dependency change refused by admission: the candidate packages installed, but the build or type-check of the accepted source under them failed. The kept dependency files were written back and installed, so the project is as before the change; the message carries the admission failure. Params `{changeId,origin}`: the change and what started it (`add` · `remove` · `update` · `observed` · `restore` · `vendor`, vendoring URL imports).",
    repairNotes:
      "`{changeId,origin}` (choose different packages or versions, or change the source the failure names, then request the change again)",
  },
  KST_DEPENDENCY_CHANGE_NOT_APPROVED: {
    fault: "user",
    fix: "Ask the user before requesting the change again; a human confirms it with `karst confirm` or in Studio.",
    repairId: "request-dependency-approval",
    meaning:
      "Dependency change not approved: a held change was declined by a human, or a newer change replaced it before it was confirmed. Nothing was installed. Closed `reason`: `declined` · `superseded`. Params `{changeId,reason}`",
    repairNotes:
      "`{changeId,reason}` (request the change again; a human confirms it with `karst confirm` or in Studio)",
  },
  KST_DEPENDENCY_REQUEST_INVALID: {
    fault: "user",
    fix: "Name a package the root `package.json` declares, change release packages with `karst upgrade`, or retry once the session is ready.",
    repairId: "fix-dependency-request",
    meaning:
      "A `dependency_add`, `dependency_remove` or `dependency_update` request cannot run; nothing changed. Closed `reason`: `release-package` (release packages change only with `karst upgrade`) · `not-declared` (remove or update of a name the root `package.json` does not declare) · `no-dependencies` (update with no project dependency) · `unavailable` (the session runs no dependency transaction: it is not ready yet, or it is a history-sourced project outside the browser runtime; `package` is empty for an update without a name). Params `{operation,package,reason}`: `operation` is `add`, `remove` or `update`",
    repairNotes:
      "`{operation,package,reason}` (name a package the project declares, use `karst upgrade` for a release package, or, when `unavailable`, retry once the session is ready)",
  },
  KST_BROWSER_RUNTIME_PNPM_UNSUPPORTED: {
    fault: "user",
    fix: "Replace `pnpm-lock.yaml` with a `package-lock.json` at the same versions, or delete it so the Karst installer resolves a new one.",
    repairId: "convert-to-package-lock",
    meaning:
      "Browser pnpm project: the project root holds `pnpm-lock.yaml`, and the browser runtime's Karst installer installs and resolves only `package-lock.json`. Closed `phase`: `launch` (the launch cannot install the lock, so the project service does not start) · `change` (a `dependency_add`, `dependency_remove` or `dependency_update`, an observed change or a restore that changes dependency files; nothing changed). Params `{phase}`",
    repairNotes:
      "`{phase}` (convert the project to `package-lock.json` where a manager runs, with the versions of `pnpm-lock.yaml`, and delete `pnpm-lock.yaml`; or delete `pnpm-lock.yaml` and the Karst installer resolves a new `package-lock.json` within the ranges `package.json` declares)",
  },

  // URL imports
  KST_CDN_URL_IMPORT: {
    fault: "user",
    fix: "Run dependency_add with `package` and `range`, then import `specifier` instead of the URL; for a release package, only change the import.",
    repairId: "install-cdn-package",
    meaning:
      "URL import of a known npm CDN refused: esm.sh, unpkg.com, cdn.jsdelivr.net (`/npm/`), ga.jspm.io or jspm.dev name a registry package, which the project installs instead, so authored source keeps one form and Solid stays one instance. Params `{url,package,specifier,range?}`: the package and import specifier the URL names, and the range its version gives (`@4` is `^4`, a full version or range is kept; absent without a version). For a release package (`solid-js`, `@solidjs/router`, ...) only the import changes",
    repairNotes:
      "`{url,package,specifier,range?}` (run `dependency_add` with `package` and `range`, unless it is a release package, then import `specifier` instead of the URL)",
  },
  KST_URL_IMPORT_NOT_VENDORED: {
    fault: "user",
    fix: "Wait for the gate to vendor `urls`, then act on KST_URL_IMPORTS_NOW_VENDORED or KST_URL_VENDORING_FAILED.",
    repairId: "vendor-url-import",
    meaning:
      "URL import not vendored: `.karst/vendor/lock.json` does not record the URL. The gate fetches it and every module it imports into `.karst/vendor/` as a dependency change. Params `{url,urls}`: `url` is the import refused here, `urls` every URL of the change the lock lacks (sorted, `url` among them), which one vendoring change fetches",
    repairNotes:
      "`{url,urls}` (none: the gate vendors `urls` and reports KST_URL_IMPORTS_NOW_VENDORED, or KST_URL_VENDORING_FAILED when vendoring failed)",
  },
  KST_URL_IMPORT_UNSUPPORTED: {
    fault: "user",
    fix: "Install a registry package with dependency_add and import it instead of the URL, or copy the module into the project.",
    repairId: "replace-url-import",
    meaning:
      "URL import refused where Karst does not vendor or bind URLs. Closed `reason`: `browser-runtime` (the browser runtime, whose page CSP lists exact origins) · `unavailable` (the service runs no dependency changes) · `interpreted-server` (interpreted server code binds packages, and a vendored URL is none). Params `{url,reason}`",
    repairNotes:
      "`{url,reason}` (install a registry package with `dependency_add`, or copy the module into the project)",
  },
  KST_URL_VENDORING_FAILED: {
    fault: "user",
    fix: "Correct or replace the URL; for network, submit the change again once the host is reachable.",
    repairId: "fix-url-import",
    meaning:
      "Vendoring a URL import failed; nothing was written. Closed `reason`: `network` (the request failed or timed out) · `status` (a response other than 2xx; `status` names it) · `not-utf8` (the module is not UTF-8 text) · `too-large` (the module, or its `content-length`, exceeds the per-file dependency bound; nothing past the bound is read) · `too-many-files` (the vendored files would exceed the dependency file count) · `graph-too-large` (the fetched modules would exceed the aggregate dependency bytes). Params `{url,importedBy?,reason,status?}`: `url` is the module that failed, `importedBy` the vendored module that imports it (absent for the authored URL)",
    repairNotes:
      "`{url,reason}` (correct or replace the URL; for `network`, submit again once the host is reachable)",
  },
  KST_URL_IMPORT_UNTYPED: {
    fault: "user",
    notice: true,
    repairId: "accept-untyped-url-import",
    meaning:
      "Warning: a vendored URL import sent no `X-TypeScript-Types` header, so its imports are typed `any`. The change was accepted. Params `{url}`",
    repairNotes: "`{url}` (none required; declare the types in the project to check its uses)",
  },
  KST_URL_IMPORTS_NOW_VENDORED: {
    fault: "user",
    fix: "Read the source again on the new basis and submit the change again.",
    repairId: "resubmit-vendored-change",
    meaning:
      "The URL imports a submitted change was refused for (KST_URL_IMPORT_NOT_VENDORED) are vendored: the vendoring change was accepted, or another change had already vendored them. The submitted change settles `stale`; nothing of it was accepted. Params `{urls,acceptedRevisionId?}`: the vendored URLs and the vendoring revision (absent when nothing new was accepted)",
    repairNotes:
      "`{urls,acceptedRevisionId?}` (reread the source on the new basis and submit the change again)",
  },
  KST_VENDORED_FILE_MISMATCH: {
    fault: "user",
    fix: "Restore `path` from the accepted revision, or remove its row from `.karst/vendor/lock.json` and the file so the next change fetches the URL again.",
    repairId: "restore-vendored-file",
    meaning:
      "A file `.karst/vendor/lock.json` records is missing or holds other bytes than the sha384 the lock records, so the dependency state cannot be read. Closed `reason`: `missing` · `changed`. Params `{url,path,reason}`: the URL the file was vendored from and its project path",
    repairNotes:
      "`{url,path}` (restore the file from the accepted revision, or remove its row and file so the next change fetches the URL again)",
  },

  // Live Helm and catalog edits
  KST_SWAP_BUILD_FAILED: {
    fault: "user",
    fix: "Fix the checkout file at `path` so the build passes; the watcher rebuilds on the next save.",
    repairId: "fix-build",
    meaning:
      "Swap build failed: a generator, the `karst/helm` or `karst/catalog` export build, or the incremental catalog declaration emit failed for a checkout change. Nothing was sent to the service; it keeps serving. A generator failure before a restart also skips the restart. Closed `phase`: `generator` · `export` · `declarations`. Params `{path,phase}`: `path` is the changed checkout file that started the build",
    repairNotes:
      "`{path}` (fix the file so the build passes; the watcher rebuilds on the next save)",
  },
  KST_SWAP_ADOPTION_REFUSED: {
    fault: "user",
    fix: "Fix the change the cause names, in the coded diagnostic that follows or, for a file error, the file at `path`; the watcher swaps again on the next save.",
    repairId: "fix-build",
    meaning:
      "Swap adoption refused: the service could not adopt the rebuilt libraries because of the build (a file of the overlay that cannot be read, or a user-fault cause such as accepted source that does not admit under them). The serving owners are kept and no revision is recorded. A coded diagnostic of the cause follows it. Params `{path?}`: the file the cause names, when known. A cause that is Karst's is KST_SWAP_ADOPTION_FAILED",
    repairNotes:
      "`{path?}` (fix the change the cause names; the watcher swaps again on the next save)",
  },
  KST_SWAP_ADOPTION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      'Swap adoption failed in Karst: preparing the candidate partition, panel library or style owners failed uncoded or with a system-fault cause (such as KST_STYLE_COMPILER_PIN_MISMATCH when the overlay theme does not match the catalog style contract), or no native folder session is ready, or the service is closing its swaps. The serving owners are kept and no revision is recorded. A coded diagnostic of the cause follows it when there is one. Params `{component: "library-swap"}`',
    repairNotes: "`{component}`",
  },
  KST_RESTART_STARTED: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "Restart started: a changed checkout file is read by something a swap cannot replace, so the supervisor stops `karst-source start`, runs the generators the change needs, prepares the runtime and starts it again. A running `karst-source agent` must be restarted. Closed `consumer`: `service` · `child-process` · `runtime` · `export` · `browser-shell` · `declarations` · `ssr` · `build-tooling` · `workspace`. Params `{path,consumer}`",
    repairNotes: "(informational; no repair)",
  },

  // Helm project settings
  KST_CONFIGURATION_CHANGED_ON_DISK: {
    fault: "user",
    fix: "Read `karst.config.json` again and repeat the change on its current contents.",
    repairId: "reload-karst-configuration",
    meaning:
      "Configuration file changed on disk: a `set` or `replace` named a basis digest other than the SHA-256 of the current `karst.config.json` bytes, so the file changed since the editor read it. Nothing was written; a hand edit is never overwritten. Params `{path}`: the configuration file",
    repairNotes: "`{path}` (read the file again and repeat the change on its current contents)",
  },

  // Browser configuration
  KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY: {
    fault: "user",
    fix: "Leave this configuration file unchanged; change the setting in the image's template or starter bundle instead.",
    repairId: "use-browser-runtime-template",
    meaning:
      "Configuration edit refused in the browser runtime: a project's configuration comes from the selected starter bundle (the image's template with the starter's routing) or the harness's `workspaceFiles` override, and every start writes it again, so a `set` or `replace` would vanish at the next start. Nothing was written. `status` still reads the file. Params `{path}`: the configuration file",
    repairNotes:
      "`{path}` (the setting changes only in the image's template or the starter bundle; a native project's file stays editable)",
  },

  // Helm project restart and reset
  KST_RESTART_CONFIGURATION_INVALID: {
    fault: "user",
    fix: "Correct `karst.config.json` (in Studio's raw editor or by hand) until `karst inspect` no longer reports it invalid, then restart.",
    repairId: "fix-karst-configuration-file",
    meaning:
      "Restart refused: `karst.config.json` is invalid (`karst inspect` reports `invalid`), so a restarted service could not start. The refusal also carries the configuration's own diagnostic (KST_CONFIGURATION_INVALID or KST_UNKNOWN_AGENT_CONFIGURATION). Params `{path}`: the configuration file",
    repairNotes:
      "`{path}` (correct the file, in Studio's raw editor or by hand, until `karst inspect` no longer reports it invalid, then restart)",
  },
  KST_AGENT_RUNS_ACTIVE: {
    fault: "user",
    fix: "Confirm with the user that running agent turns may end, then send the request again with `endRuns: true`.",
    repairId: "end-agent-runs",
    meaning:
      "Restart or Reset refused: a Pi conversation is starting or running a turn, and the request did not say `endRuns: true`. Closed `action`: `restart` · `reset`. Params `{action}`",
    repairNotes:
      "`{action}` (confirm, then send the request again with `endRuns: true`; the service aborts every turn before it closes)",
  },
  KST_STARTER_RECORD_UNUSABLE: {
    fault: "user",
    fix: "Create a new project with `karst create`, or delete the files to discard by hand instead of using Reset.",
    repairId: "recreate-project",
    meaning:
      "Reset refused: the project has no usable starter record (`.karst/starter.json`, written by `karst create` and `pnpm spawn --source`): it is absent, unreadable, or not a `karst.starter.v1` record of a starter this release ships, so Reset cannot know what to write. Nothing was deleted or closed. Params `{path}`: the starter record path",
    repairNotes:
      "`{path}` (create a new project with `karst create`, or delete the files to discard by hand)",
  },
  KST_RESET_INCOMPLETE: {
    fault: "user",
    fix: "Run `command` (`karst start --reset`) to finish the reset.",
    repairId: "reset-project-again",
    meaning:
      "A Reset did not complete: `.karst/reset-pending` exists because a reset stopped before it wrote the starter and removed the marker, so the project holds a part-deleted tree. `karst start` refuses to start, and a reset that fails part-way exits with this code. Params `{path,command}`: the marker path and the command that runs Reset again (`karst start --reset`)",
    repairNotes:
      "`{path,command}` (run `command`; it deletes again, writes the starter and starts the service)",
  },
  KST_NO_RESET_PENDING: {
    fault: "user",
    fix: "Run `karst start` and reset the project from Studio's Project section instead of `--reset`.",
    repairId: "reset-from-helm",
    meaning:
      "`karst start --reset` refused: no reset is pending (`.karst/reset-pending` is absent), so there is nothing to finish. `--reset` only completes a reset that stopped part-way (KST_RESET_INCOMPLETE); a project is reset from Studio's Project section. Nothing was deleted. Params `{path}`: the marker path",
    repairNotes: "`{path}` (run `karst start` and use Reset in Studio's Project section)",
  },
  KST_RESET_MANAGED_DATABASE: {
    fault: "user",
    fix: "Remove the managed database by hand and set `data.database.kind` to `pglite`, or start a new project with `karst create`.",
    repairId: "reset-database-by-hand",
    meaning:
      "Reset refused: the running service's database is not stored in the project folder (`data.database.kind` is `postgres-managed`, not `pglite` or `sqlite`). Reset deletes only the project folder's own database, so a managed database would outlive the history it belongs to. Nothing was closed or deleted. Params `{kind}`: the database kind",
    repairNotes:
      "`{kind}` (remove the managed database yourself and switch `data.database.kind` to `pglite`, or start a new project with `karst create`)",
  },

  // Application projection areas
  KST_AREA_INCONSISTENT: {
    fault: "user",
    fix: "Send the `application_write` operation the repair names, supplying any field it leaves out, or edit the area record comment in `path` by hand.",
    repairId: "apply-application-operation",
    meaning:
      "Area problem in the application projection. The projection keeps working as each reason states, and the gate never refuses on area grounds. Closed `reason`: `near-duplicate-slug` (two slugs at edit distance 1, or differing only by a trailing `s`; both areas stand) · `unknown-parent` (a record's `parent` names a slug no tag or record names; the area is a root) · `parent-cycle` (records' parents form a cycle; the edge from the last slug in sort order is dropped) · `conflicting-module-default` (a module's detached `@area` blocks name different slugs; the module has no default) · `conflicting-tags` (a declaration's attached `@area` tags name two slugs; it counts as untagged) · `malformed-record` (an `@area-record` that is not JSON or has unknown fields; it is ignored, and tags can still imply the area) · `invalid-slug` (a tag or record slug outside `[a-z][a-z0-9-]*`, or an `@area` line without exactly one slug; it is ignored) · `duplicate-record` (two records for one slug; neither record's fields are used) · `member-tag` (a hand-written `@area` tag on a template-instance member, not its root; it is ignored). Fields `{reason,nodes,paths?}`: `nodes` are the node ids named (area nodes included; empty for a record-only problem), `paths` the module paths named",
    repairNotes:
      "`{operation,node?,module?,area?,slug?,name?,description?,parent?,path?}` (send that `application_write` operation; a field the projection cannot choose, such as the slug for a conflicting module default, is absent) or `edit-area-record-by-hand` `{path}` (edit the record's comment in that module)",
  },

  // Public batch
  KST_AREA_DELETE_REFUSED: {
    fault: "user",
    fix: "In an earlier revision, settle each listed node as the message says (member.tag, member.move or member.untag it, change or remove its user, or dissolve the child area), then delete again.",
    repairId: "revise-area-delete",
    meaning:
      "An `area.delete` cannot delete its area; nothing is saved. One diagnostic per reason, each listing every node at fault for it. Closed `reason`: `used` (a kept node uses a member, by a `uses`, `renders` or `invokes` edge or a collection edge; a kept node rendering a deleted instance root included) · `entry` (an explicit member is the routes table or a candidate of the selected client entry) · `template` (a kept instance's record, or its child-template fills, names a project template that is a member) · `inferred` (an inferred member is reached from kept code or an entry point, or kept code carries a `dynamic-import` mark or a module-level dynamic import) · `child-area` (an area record names the slug as `parent`) · `split-assembly` (an assembly in the area has a part tagged elsewhere, or a part tagged into the area belongs to an assembly that stays). Params `{reason,index,area,nodes}`: the reason, the entry, the area's slug and the node ids at fault",
    repairNotes:
      "`{reason,index,area,nodes}` (tag the member into the area, move it, dissolve or delete the child area, or change or remove the user, or untag the entry point, in an earlier revision)",
  },
  KST_APPLICATION_REFERENCE_UNRESOLVED: {
    fault: "user",
    fix: "Point `ref` at an earlier entry that creates what the field takes (with its recipe `key` for a recipe.expand, a present `part` for an assembly), or send the change in a later revision by id.",
    repairId: "fix-application-reference",
    meaning:
      "A reference `{ref, key?, part?}` in an `application_write` entry does not resolve; nothing is saved. Closed `reason`: `forward` (the ref names its own entry or a later one; refused when the request is owned) · `kind` (entry `ref` created nothing the field takes: it is no create, an area position names an entry other than an `area.create`, a fill slot that takes no collection holds a reference, or an assembly is named without `part` where a collection or a root is meant) · `part` (no such part, or a part that is `borrowed` or `off`) · `fold` (an entry that would merge into a create has no create equivalent: removing a created object; an `instance.update` with `override`, `params`, `placements`, `resolutions` or `partFills`, or an `assembly.update` with `fills`, `override`, `resolutions` or `partFills` (a host input, which carries override addresses `at`); an update with `append`, refused when the request is owned; a member operation or update naming one `part` of a created assembly; a `collection.field.add` to the collection a template instance or an assembly part of the same batch declares; or folded content naming an entry that does not come before the create it joins) · `key` (a reference to a `recipe.expand` entry without `key`, or with `key` to another entry, refused when the request is owned; or a `key` the recipe writes no entry for, refused when it expands). Params `{reason,index,field,ref,key?,part?}`: the reason, the entry, its request-relative field (`operations[2].id`), the referenced entry, the recipe key and the part",
    repairNotes:
      "`{reason,index,field,ref,key?,part?}` (name an earlier entry that creates what the field takes, with the recipe key of a `recipe.expand` entry's entry, or send the change in a later revision against the created object's id)",
  },

  // Area recipes
  KST_RECIPE_PARAM_INVALID: {
    fault: "user",
    fix: "Remove or rename each `unknown` parameter and give every other listed one a value from its `candidates` or of its kind; for no-area, tag the collection into an area first.",
    repairId: "fix-recipe-params",
    meaning:
      "`recipe-param`: a recipe's parameter values do not expand; nothing is saved. Every bad parameter is listed at once, each with its closed `reason`: `unknown` (the recipe declares no parameter of that name) · `missing` (a required parameter without a value or default, or a left-out optional `instance` parameter while several instances could fill it) · `kind` (a value of the wrong kind: a blueprint kind as KST_BLUEPRINT_PARAM_INVALID states it, an area slug outside `[a-z][a-z0-9-]*`, a component or instance id that is not a string, a parameter used as a route path that is not a static path) · `unknown-collection` (a `collection({fromArea})` value names no collection at the basis or created by an earlier entry of the write, or its `{ref: n}` no `collection.create` or `CRUD` create before the recipe) · `unknown-instance` (an `instance` value names no template instance, or its `{ref: n}` no record page an earlier `CRUD` create of the write makes, or the parameter takes no reference) · `holds` (the instance does not hold exactly one node of the parameter's `holds` template, or that node or the referenced record page reads another collection than the `of` parameter's); on either, for a RecordDetail parameter whose collection parameter names a collection, the message names the saved record pages of that collection, its `candidates`, to set the parameter to · `unknown-component` (a `component` value names no component node) · `routed` (the component is the selected client entry's or a route's, a table row's or a page file's default export, which another component must not render) · `not-exported` (the component's module does not export it) · `area-exists` (the area the recipe creates is named by a tag or record already, or created by another entry of the request, which the message names) · `unknown-area` (an area parameter the recipe does not create names no area) · `no-area` (`area: {of}` names a collection that belongs to no area) · `no-record-page` (a ManyToMany side has no record page and Karst cannot add its CRUD: the side has other pages, several fields could title it, or none can; the message prints the `assembly.update` that adds a CRUD's record page, to send first in its own write, or the CRUD `assembly.create` to send before the recipe (with `withListPage: false` when another page lists the side), or says to add a title field). Params `{recipe,problems,index?}`: `problems` lists `{param,reason,candidates?}` in the recipe's parameter order, `candidates` being the values the projection offers in its place; `index` is the `recipe.expand` entry's",
    repairNotes:
      "`{recipe,problems,index?}` (give each listed parameter one of its candidates or a value of its kind; tag a collection into an area first for `no-area`)",
  },
  KST_APPEND_TARGET_NOT_UNIQUE: {
    fault: "user",
    fix: "Name a template the object holds once and a child-list slot of it, send other changes in a separate update, or give the slot's whole value with fills.",
    repairId: "revise-append",
    meaning:
      "`append-target`: an `append` has no one target; nothing is saved. Closed `reason`: `none` (no node of the template in the instance, or in the assembly's present parts; when exactly one node has a child-list slot of that name, the message prints the corrected update with that node's template) · `several` (more than one node of the template; `nodes` lists each one's override address, `<node>/<slot>`, behind `<part>:` in an assembly) · `slot` (the template has no slot of that id, or the slot is not a child list) · `combined` (the update also gives `fills`, `override`, `params`, `placements`, `resolutions`, `partFills` or a repair, which would settle after the slot's children are read). Params `{reason,id,template,slot,nodes?}`: the reason, the instance or assembly id, the template item (`library:<name>` or `project:<path>#<export>`), the slot and the addresses",
    repairNotes:
      "`{reason,id,template,slot,nodes?}` (name a template the object holds once and a child-list slot of it, send the other changes in an update of their own, or give the slot's whole value with fills in the update of the instance that holds the node)",
  },

  // Agent bash protocol
  KST_BASH_LIMIT_EXCEEDED: {
    fault: "user",
    fix: "Split the script, bound its output with `head`, or narrow its search, then rerun it.",
    repairId: "narrow-bash-script",
    meaning:
      "A `bash` script (or a `bash` preview) hit an interpreter execution limit: command count, loop iterations, call depth, output size, parse size or time under just-bash's `hardened` profile. Nothing is submitted; the paths the script changed under `/project` are listed in `discardedPaths`. Params `{limit,discardedPaths}`: `limit` is the interpreter's message.",
    repairNotes:
      "`{limit,discardedPaths}` (split the script, bound its output with `head`, or narrow its search; then rerun it)",
  },
  KST_BASH_WROTE_NON_UTF8: {
    fault: "user",
    fix: "Write `path` as UTF-8 text, then rerun the script.",
    repairId: "write-utf8-source",
    meaning:
      "A `bash` script that exited 0 wrote bytes under `/project` that are not valid UTF-8. Source is text, so nothing is submitted; the paths the script changed are listed in `discardedPaths`. Params `{path,discardedPaths}`: `path` is the first file that is not UTF-8.",
    repairNotes: "`{path,discardedPaths}` (write the file as UTF-8 text; then rerun the script)",
  },
  // Project source-target faults
  KST_SOURCE_TARGET_OPERATION_FAILED: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "Source-target operation failed — the project service could not prepare, recover or commit a source-target change for a host reason: the accepted head was unavailable or the derivation context changed at the same head, recovery did not restore the accepted basis, a preparation still required a cold derivation after recovery, or the target threw a value that is not an error. Nothing is saved. `reason` names a cold-required step's cold reason (for example `incremental-resolution-proof-missing`), `target-authoring` for a non-error throw, else `project-target-authoring`",
    repairNotes: "`{reason}`",
  },

  // Router action pending flags
  KST_ACTION_PENDING_SIGNAL_UNSUPPORTED: {
    fault: "user",
    fix: "Declare the pending flag with `createOptimistic(false)` from `solid-js` instead of `createSignal`; the `setter(false)` call may stay.",
    repairId: "use-create-optimistic",
    topic: "server-operations#actions, queries and visible state",
    meaning:
      "Router action pending flag refused — in one function an unexported `createSignal` setter is called as `setter(true);` and reaches a Router action invoker call in the same synchronous tick (no `await`, `yield`, `return`, `throw`, `break` or `continue`, branch body, short-circuit or conditional arm between them or in the call's arguments), a `setter(false);` runs after the call on every normal path (in the `finally` of a `try` holding the call, or a later statement nothing returns past), and every reference to the setter is such a call. The action call may also be made through a same-module helper: the Set and Reset sit in the helper around a direct call of its plain parameter, the helper is unexported and only ever called directly, and every call of it passes an inline callback that reaches the action call in its first tick, in straight-line order. The action's transition holds both writes until it settles, so the flag never shows while the action is pending and cannot block a second submission. Declare the flag with `createOptimistic(false)` imported from `solid-js`; it shows at once and reverts when the action settles, and the `setter(false)` call may stay. Params `{path,start,end,setter,getter,declaration,call}`: `start`/`end` is the `setter(true)` call, `declaration` and `call` are `{start,end}` spans of the flag's declaration and the action call (in the helper form, the first matched callback's); the message names the call's one-based `path:line:column` and, in the helper form, the helper.",
    repairNotes: "`{path,start,end,setter,getter,declaration,call}`",
  },

  // Preview answers at the save
  KST_PREVIEW_ANSWERS_AT_SAVE: {
    fault: "user",
    notice: true,
    repairId: "review-preview-answers",
    meaning:
      "Preview answers at the save — a note on a streamed `application_write`, `source_edit` or `apply_patch` result, **never a refusal**, about what the person answered on the call's streaming card while its arguments arrived. Closed `reason`: `applied` (on a saved result: the save carried those answers and asked nothing again: a consent covering every subject of the policy reasons, and the misfit choices and rename answers it applied) · `declined` (on a `confirmation-required` result: the person declined a subject the save still changes, or any subject when the save cannot name its own; nothing is saved, and a relayed `confirmation` does not override it). Params `{reason,reasons?,subjects,count,consent?,choices?,renames?}`: the approved reasons, at most 8 subject labels `{kind,path,name?,site?,event?,edge?}` and the number of subjects in all, and the person's answers during the call: `consent` (false once they declined a subject), misfit choices by misfit id, rename answers by rename question id",
    repairNotes:
      "`{reason,subjects,count}` (`applied`: nothing to do; `declined`: leave the declined objects as they are, or ask the person before sending the change again)",
  },

  // A stamp rule over existing records
  KST_STAMPED_DATE_LEFT_EMPTY: {
    fault: "user",
    notice: true,
    repairId: "backfill-stamped-date",
    meaning:
      'A saved project write added a date field\'s `stampWhen` rule, with `collection.field.add` or a declaration edit, over a collection that holds records, and the rule fills none of them: `"create"` dates only records created afterwards, and `{ field: value }` only records whose field changes to the value afterwards. The records the save\'s database read counted stay without the date, and a `where` on it (a `days` or `months` window) leaves them out. A note on the result, never a refusal. The message prints the `where` that lists those records. For a conditional rule, whose date is writable, the backfill is `data_update` by id on each listed record, or one `data_update` with that `where` when one date suits all; filling an empty date runs at once. For `"create"`, which `data_update` refuses to write, the field is first declared without `stampWhen` with `source_edit`, then filled so, then the rule goes back; the records keep their dates. Params `{collection, field, stampWhen, rows}`: the collection, the date field, its rule as the declaration writes it (`"create"` or `{ <field>: <value> }`), and the records left without a date (for an existing field, those without a value; for a conditional rule, those already at its value).',
    repairNotes:
      '`{collection,field,stampWhen,rows}` (data_update each listed record\'s date, for "create" with the field declared without stampWhen meanwhile; or leave the records without a date)',
  },

  // Required field over rows without values
  KST_REQUIRED_FIELD_ROW_VALUES: {
    fault: "user",
    notice: true,
    repairId: "fill-required-field-per-row",
    meaning:
      "Required field over rows without values — a note on a `confirmation-required` save, **never a refusal**, one per `not-null` misfit whose options include a typed `set-value` (not a blob or reference field): the person's options give every row the same value or delete the rows, so the note gives the agent's own route to a value per row: save the field without `required`, with the fields the old values are read from declared (put back if the change removed them); fill each row with `data_update` by id (filling an empty value runs at once); then save the field `required` and remove the field it replaced, if any. Params `{entity,field,rows}`: the collection, the field and the rows without a value",
    repairNotes:
      "`{entity,field,rows}` (save the field optional, data_update each row, then save it required)",
  },

  // Source edit replacement skipped
  KST_REPLACEMENT_SKIPPED: {
    fault: "user",
    notice: true,
    repairId: "check-skipped-replacement",
    meaning:
      "A `source_edit` replacement whose change the file already holds was skipped instead of refusing the call; the rest of the call applied and was checked as usual. It refuses nothing. One of: its `oldText` equals its `newText` (`identical`); or, in `ordered` mode, its matches in the file the call started from satisfy its required count and each lie inside the span one earlier replacement of the call rewrote, and that replacement's `newText` holds its non-empty `newText` in the match's place, anchored on one side: it begins with the earlier `oldText`'s text from the span's start to the match, then this `newText`, then the character that followed the match; or it ends with the character that preceded the match, this `newText`, then the earlier `oldText`'s text from the match to the span's end (`rewritten`); or, in `ordered` mode, it repeats the replacement right before it, without `replaceAll`, and the copies are as many as that first copy's matches, none overlapping, and changing every match leaves no `oldText`, so the first copy changed every match as one replaceAll (`merged`; one notice names all the copies); or, in `ordered` mode, a zero-match one whose change an earlier edit of the dirty working draft made: the file the call started from holds no `oldText`, the saved file the draft is based on holds it as often as it requires, and the file holds its non-empty `newText` in each of those places once, with the 32 characters before and after the saved `oldText` (fewer only at the file's edges; a 32-character side that repeats with a shorter period does not anchor), text the saved file does not hold (`drafted`). The message names the replacement and why. Its `replacements` row has `matches: 0`, `changed: 0` and `skipped`, with `by`, the earlier replacement, for `rewritten` and `merged`. Params `{path, replacement, reason, by?}`: the file, the file-local replacement index (a merge's first skipped copy), `identical` · `rewritten` · `merged` · `drafted`, and the earlier replacement.",
    repairNotes:
      "`{path, replacement, reason, by?}` (nothing to do when the file holds the text you meant; otherwise read it with `source_read` and send that edit again)",
  },

  // Read line prefix in a source edit
  KST_READ_LINE_PREFIX_IN_EDIT: {
    fault: "user",
    fix: "Send the edit text without the `source_read` line-number-and-tab prefix.",
    repairId: "strip-read-line-prefix",
    meaning:
      "Read line prefix in a source edit — an `apply_patch` hunk or a `source_edit` replacement matched nothing, and its first line starts with the line prefix `source_read` serves (the line number, then a tab), which is not source. Nothing changed; the prefix is never stripped silently. Params `{path,prefix,hunk|replacement}`: the file, the copied prefix, and the 0-based hunk of the envelope or replacement of the file",
    repairNotes: "`{path,prefix,hunk|replacement}` (send the text without the prefix)",
  },

  // Tool group not granted
  KST_TOOL_GROUP_NOT_GRANTED: {
    fault: "user",
    fix: "Call load_tools with only the groups listed in `granted`.",
    repairId: "load-granted-tool-group",
    meaning:
      "Tool group not granted — `load_tools` named a group this conversation is not granted, so it loaded nothing. Its tools stay undeclared. Params `{groups,granted}`: the refused group names and the groups the conversation may load",
    repairNotes:
      "`{groups,granted}` (load only granted groups; a tool in no granted group cannot be loaded)",
  },

  // Link to a path no route serves
  KST_LINK_PATH_UNROUTED: {
    fault: "user",
    notice: true,
    repairId: "serve-or-change-link",
    meaning:
      'No route serves this path — an informational note on a saved project result, **never a refusal**: the save stands. A literal link in the saved source names a root-relative path no page route serves: the `href` of an intrinsic `<a>` or of an `AppNav` item (`karst/catalog`), or the first argument of the function `useNavigate()` from `@solidjs/router` returns, written as a string literal, or as a template literal that starts with text (`` `/authors/${slug}` ``), whose text before the first substitution is the start of the path; other computed values are not read. The path part is matched as the Router matches it; the start of a template is unserved when no page pattern can match any path with that start (the substitution may be empty, so a page at the start itself serves it), and a start whose query or hash began names one path; without a Router (no `createRouter` table, no file pages) the app has no router and its entry renders on every path, so only `/` counts as served for the note. No note where the answer is not certain: a route without a literal path, with a spread or computed key, or with match filters, a Router configuration that can change matching (`base`, `transformUrl`, `history`, or a namespace import), a reserved host path, a path a module under the route directory or a `public/` file could answer, a hash-only, query-only or relative link, or one with a scheme or host. Under file pages, a path only a route-directory module with no default export and no HTTP method export or re-export matches is no page: the note names that module (`pageless`) and says to give it a default-export component. Reported for the links of each module the save added or changed, and, when the route table or anything else the answer reads changed, for links elsewhere the save made dead; one row per link, sorted by file, line and column, at most 8. `file`, `line` and `col` locate the link\'s value, or for a plain attribute string (`href="/x"`) the attribute name. Params `{href,path,element,count,prefix?,generatedRoot?,pageless?}`: the value as written (for a template, its text before the first substitution), its path part (for a template whose start ends in its path, that start), the link form (`a`, `AppNav`, `navigate`), the number of such links the save reported, `prefix: true` for a template whose start ends in its path, `generatedRoot: true` when the app has no router, and `pageless` the route-directory module that is no page',
    repairNotes:
      "`{href,path,element,count,prefix?,generatedRoot?,pageless?}` (create the route with `application_write` `route.create`, or under file pages add the page file; or change the link to a served path)",
  },

  // Recipe link taken from fields
  KST_RECIPE_LINK_FROM_FIELDS: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "A saved `application_write`'s `recipe.expand` took its link from `fields`: the one relationship to the target there, while the link's name parameter (LinkedRecords' `relation`) named the new collection or its area, the reverse side. The field's name and `required` are the link's, and the parameter's value went unused, since it names the link field on the new collection's records — a note on the result, **never a refusal**: the save stands. The message names the entry, the field and the unused value.",
    repairNotes: "(informational; no repair)",
  },

  // Link collection no page lists
  KST_LINK_COLLECTION_UNLISTED: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "A saved `application_write`'s `collection.create` made a collection with two or more relationships and the batch has no CRUD over it, so no page lists its records — a note on the result, **never a refusal**: the save stands. The message prints, for a collection each of whose records pairs one record of each side, the ManyToMany `recipe.expand` over its first two relationships, its other fields its own (with `required`) and titled by its title field when that is an own field of a title kind, else by the first such field; sent in a later write, its CRUD reuses the collection and each side's record page lists the links. Otherwise it says to list them with a CRUD `assembly.create` of the collection. A collection with no own field of a title kind gets no note.",
    repairNotes: "(informational; send the printed entry)",
  },
  KST_BORROWED_COLLECTION_TITLE_KEPT: {
    fault: "user",
    notice: true,
    repairId: null,
    meaning:
      "A saved `application_write`'s `assembly.create` borrows an existing collection whose declared title is not the one its blueprint's collection part fills from a parameter (a CRUD's `titleField`) — a note on the result, **never a refusal**: the save stands. A borrowed collection is never changed, so it keeps its title (none: a link to its records shows the record id). A `collection.create` takes the `titleField` of the first later `assembly.create` of its write that borrows it, so that pair gets no note. The message prints the write that titles it: when another assembly's part declares the collection, the `assembly.update` of that assembly's title parameter (a CRUD's `titleField`); for a `collection.create`'s `Collection` instance, the `instance.update` of its `title` slot; else the source_edit that sets `title` in the options of its `collection()`, naming the module.",
    repairNotes:
      "(informational; send the printed assembly.update or instance.update, or make the printed source_edit)",
  },

  // Created component nothing renders
  KST_INSTANCE_UNRENDERED: {
    fault: "user",
    notice: true,
    repairId: "render-template-instance",
    meaning:
      "A saved `application_write` `instance.create` with an `existing-module` placement declared its component in a module where no JSX uses it (`unrendered: true` on its entry), so no page shows it — a note on the result, **never a refusal**: the save stands. When the module exports a component by default, the message prints one write to send as printed: an `instance.remove` of the instance, then an `instance.create` of the same template and recorded fills under the same name with a `jsx` placement last inside that component, which moves the declarations to their own module and renders them there. Otherwise it prints the same write with `<module>` and `<Component>` in the placement to fill in. Params `{id,name,path,page?,operations}`: the instance, its component, the module, the default-exported component and the printed operations.",
    repairNotes:
      "`{id,name,path,page?,operations}` (send `operations` as one `application_write`, with `<module>` and `<Component>` filled in when `page` is absent)",
  },

  // An update's child list removed recorded children
  KST_TEMPLATE_CHILDREN_REMOVED: {
    fault: "user",
    notice: true,
    repairId: "revise-append",
    meaning:
      "A saved `application_write` `instance.update` sent a child-list slot whose list left out children the slot held, so the update removed them: a sent list replaces the slot's children — a note on the result, **never a refusal**: the save stands. The message names the removed children by key and template and prints the `append` that adds them back with their recorded fills after the slot's current children; `changes.append` adds a child and keeps the current ones. Params `{id,address,removed,operation}`: the instance, the slot's address (`<node>/<slot>`), the removed keys and the printed operation.",
    repairNotes:
      "`{id,address,removed,operation}` (send `operation` to put the removed children back; to add a child, send `changes.append`)",
  },

  // A cards list hides a column header the write sent
  KST_RECORD_LIST_CARD_HEADER_HIDDEN: {
    fault: "user",
    notice: true,
    repairId: "show-card-header",
    meaning:
      "A saved `application_write` `instance.create` or `instance.update` sent `columns` to a RecordList (the instance's own, or a child such as a CollectionPage's `list`), in its fills or as an append of `columns` items, whose presentation after the write is `cards`, and a card leaves out the line of a column whose field it shows another way: the `detailField` (under the title), a `badges` field (as its label) or a `groupField` that is not a date (as the group heading). So that column's header never renders — a note on the result, **never a refusal**: the save stands. A table, the `titleField`'s column (the card's heading) and a date `groupField`'s column (a card shows its line) get none. The message names every hidden header, then prints the `instance.update` that sets `presentation` to `table`, and, when a hidden field is the `detailField` or a badge's, one that keeps the cards and removes that field from `detailField` or `badges`, so it shows as a card line under its header; a group's header has only the table write. The writes carry `override` when the update did or the instance is an assembly part, and a part's cards write keeps its `detailField`. The message ends with an `app_observe` check",
    repairNotes:
      "`{id,address,headers,table,lines?}` (`address` is the RecordList's slot path in the instance, empty for the root; send `table` or `lines` as one `application_write`)",
  },

  // A write left fields the declaration no longer holds out of recorded lists
  KST_TEMPLATE_STALE_FIELDS_DROPPED: {
    fault: "user",
    notice: true,
    repairId: "check-dropped-fields",
    meaning:
      "A saved `application_write` updated an assembly or template instance whose recorded field lists still named fields its collection no longer declares, as after a `source_edit` removed them from the declaration — a note on the result, **never a refusal**: the save stands. Such an entry names nothing, so the write left it out of each list it kept from the record: an assembly's recorded parameters the update did not give (`fields`, `createFields`, `labels`), and the field lists of the instance's fills it kept (`askFields`, form fields, columns, filters, labels). A list the write gives stands as given, and a field a given `fields` parameter or field add lists again counts as declared. The pages no longer show the field; the database keeps its stored values. The message names the collection, the fields and each list. Params `{lists}`: each list as `{id,collection,address,fields,entries}`, an assembly parameter as `params.<name>`, a fill by its `template_read` address, `entries` the left-out entries as recorded (an array's items, or a labels object's members), authored labels and headers included.",
    repairNotes:
      "`{lists}` (nothing to send when the field was removed on purpose; if it was renamed, add the new name to each list that should show it, taking labels and headers from `entries`)",
  },

  // A write put back fields a source edit removed from a declaration
  KST_TEMPLATE_REMOVED_FIELDS_RESTORED: {
    fault: "user",
    notice: true,
    repairId: "check-restored-fields",
    meaning:
      "A saved `application_write` `collection.field.add` gave again fields that a `source_edit` had removed from the declaration of a collection an assembly owns — a note on the result, **never a refusal**: the save stands. The field add names each field, so putting it back is the one reading: the declaration holds it again as the write gives it, where the fill's member order puts it (possibly last), and the declaration's other hand edits stay. An `assembly.update` whose `fields` list such a field refuses instead (KST_BLUEPRINT_PARAM_INVALID `removed-field`). The message names the collection and the fields. Params `{restored}`: each as `{id,collection,fields}`, `id` the assembly.",
    repairNotes:
      "`{restored}` (nothing to send when the field was meant to come back; to remove it again, edit the declaration with `source_edit`)",
  },

  // Home page still the starter's placeholder
  KST_HOME_PAGE_STILL_PLACEHOLDER: {
    fault: "user",
    notice: true,
    repairId: "place-home-page",
    meaning:
      "A saved `application_write` added static pages, and `/` still serves the recorded starter's placeholder page unchanged (file pages only; the empty starter's `src/routes/index.tsx`) — a note on the result, **never a refusal**: the save stands. A page placed at `/` replaces that placeholder. The message leads with the move of the page that shows what the request's home page shows: send its printed write, at most one, since `/` holds one page, skipping a page whose URL the request gives, since the move ends that URL. Only when none of the new pages shows it, write `/` by hand with the printed `source_edit`, which keeps every URL. For each new page an assembly part holds, the message prints the one write that moves it there: an `assembly.update` with `changes.placements.<part>` `{kind:\"route\",routePath:\"/\"}`, which keeps the assembly, its records, its other pages and what later writes added to them; the page's old path stops serving. Params `{file,pages}`: the `/` page file, and each new page as `{path,file,instance?,assembly?,part?}`.",
    repairNotes:
      "`{file,pages}` (send one printed write, for the page that shows what the request's home shows and has no URL the request gives; else write `file` with the printed `source_edit`; a moved page's old path stops serving)",
  },

  // A save left / with no page
  KST_HOME_PAGE_REMOVED: {
    fault: "user",
    notice: true,
    repairId: "place-home-page",
    meaning:
      "A saved project write left `/` with no page: a page served `/` before the save and none serves it after, so the app answers `/` with its not-found page — a note on the result, **never a refusal**: the save stands. An `assembly.update` that turns a part off (`withReadOnlyPage: false` on a CRUD whose read-only page was at `/`) is the usual cause. The message leads with the move of the page that shows what the request's home page shows: send its printed write, at most one, since `/` holds one page, skipping a page whose URL the request gives, since the move ends that URL. Only when none of those pages shows it, add a page at `/` that keeps every URL (under file pages the printed `source_edit` of `file`: a whole-file write, or, when `exists`, a replace that keeps the file's other code; else a `route.create`) that shows what the request's home page shows and links the other pages it needs. For each page an assembly part still holds at a URL without parameters, the message prints the one write that moves it to `/`: an `assembly.update` with `changes.placements.<part>` `{kind:\"route\",routePath:\"/\"}`; the page's old path stops serving. Params `{file?,exists?,pages}`: the page file to add under file pages, `exists: true` when that file is still there without serving `/`, and each movable page as `{path,assembly,part}`.",
    repairNotes:
      "`{file?,exists?,pages}` (send one printed write, for the page that shows what the request's home shows and has no URL the request gives; else add a page at `/`; a moved page's old path stops serving)",
  },

  // No Router table
  KST_ROUTER_TABLE_MISSING: {
    fault: "user",
    fix: "For route.remove or route.record, drop the operation; otherwise add a `createRouter({ routes })` table rendered by the entry's default export, or use file pages, then repeat it.",
    repairId: "add-router-table",
    meaning:
      "No Router table — a route operation (`route.create`, `route.layout`, `route.record`, `route.remove` or `route.link`, from `application_write` or a page fill) edits the `routes` array of a module-level `createRouter({ routes: [...] })` const, and the project has none and its pages are not files. Without a Router the app's entry renders on every path. Nothing changes. Params `{index,operation,entry}`: the operation's position in the batch, its kind and the client entry module",
    repairNotes:
      '`{index,operation,entry}` (for `route.create`, `route.layout` and `route.link`: move the content `entry`\'s default export renders into a page component such as `Home`, add `const Router = createRouter({ routes: [{ path: "/", component: Home }] })` from `@solidjs/router`, render `<Router>{(props) => props.children}</Router>` from the default export, and repeat the operation; or use file pages. For `route.remove` and `route.record`: no route renders the component, so there is no route to edit)',
  },

  // Visual editor
  KST_HELM_EDIT_DURING_AGENT_TURN: {
    fault: "user",
    fix: "Wait for the agent's turn to end, then save again with a fresh `requestId`.",
    repairId: "wait-for-agent-turn",
    meaning:
      "Studio edit refused while an agent edits: a service conversation's turn or generation run holds the project's agent writer, so a new Studio projection write (`/__karst/application/write`) saved nothing. A terminal attachment (`karst agent`) holds the writer without locking; its edits and Studio's meet as a stale basis (KST_SOURCE_TARGET_STALE) instead. A `requestId` that already has an outcome returns it. Studio's history status names the lock as `agentEditing`. Params `{}`",
    repairNotes: "`{}` (save again, with a fresh `requestId`, once the turn ends)",
  },
  KST_APP_STYLESHEET_NOT_UNIQUE: {
    fault: "user",
    fix: "Import `karst/catalog/theme.css` from exactly one stylesheet (`src/app.css` in the starter), then send app.update again, or read the app stylesheet again and write only to the path that read names.",
    repairId: "keep-one-app-stylesheet",
    meaning:
      "No single app stylesheet: `application_write` `app.update` with a theme, or Helm's app stylesheet routes (`/__karst/application/stylesheet`, `/__karst/application/stylesheet/write`), found no accepted `.css` file importing `karst/catalog/theme.css` (`reason: none`) or more than one (`several`), or a write named another path than the one (`path`). Nothing was saved. Params `{reason}`",
    repairNotes:
      "`{reason}` (import `karst/catalog/theme.css` from exactly one stylesheet, then read again)",
  },
  KST_APP_SETTINGS_UNEDITABLE: {
    fault: "user",
    fix: '`missing`: create `src/app-config.ts` with `import type { AppConfig } from "karst/catalog"; export const app: AppConfig = {};` and call `provideApp(app)` in the client entry. `form` in `src/app-config.ts`: write `app` as one object literal of `name: "..."` properties with no spread. `form` in a stylesheet: set the theme by hand there (light colors in `:where(:root):not(.dark)`, dark in `:where(:root).dark`, fonts, radius and mode in `:root`). Then send app.update again.',
    repairId: "restore-app-settings-form",
    meaning:
      "An `application_write` `app.update` found no place to write a setting, and nothing was saved. `reason: missing`: the project has no `src/app-config.ts`. `reason: form`: the file at `path` has a shape app.update does not edit: `src/app-config.ts` exports no `const app` object literal, the object spreads another object or holds only comments, or the field is a method or shorthand; or the app stylesheet has an unclosed comment, string or block, or a `}` that closes no block, or a rule on the root sets the variable with more weight than app.update's rules (`!important`, `html.dark`), so no value app.update writes would show. Params `{reason, path}`",
    repairNotes: "`{reason, path}` (`missing` or `form`, and the file app.update would write)",
  },
  KST_APP_THEME_LOW_CONTRAST: {
    fault: "user",
    notice: true,
    repairId: "raise-theme-contrast",
    meaning:
      "Notice on a saved `application_write` `app.update`, **never a refusal**: in the theme the write left (the preset with the app's color overrides over it), text in the `foreground` token on the `background` token (such as `primary-foreground` on `primary`) has a WCAG contrast under 4.5:1 in `mode`. The pairs are background, card, primary, secondary, accent, destructive, sidebar, sidebar-primary and sidebar-accent with their `-foreground`, popover with `popover-foreground`, `muted-foreground` on background and on `muted`, and `foreground` and `muted-foreground` on `card` and on `popover`, which catalog parts also draw there; a pair is checked when the app sets one of its colors and the write changed one of them, or changed the preset. `ratio` is rounded down. `move` is the color to change: `background` for page text on a `card` or `popover` the app set when that text reads on `background`, else `foreground`. Params `{mode, background, foreground, ratio, move}`",
    repairNotes:
      "`{mode, background, foreground, ratio, move}` (send app.update with theme.colors for `light` or theme.darkColors for `dark`, setting `foreground` or `background` further from the other in lightness; for page text on `card` or `popover`, `move: background` sets that surface nearer `background` and `move: foreground` sets the text further from the surface; until no note names the pair)",
  },

  KST_STYLESHEET_RULES: {
    fault: "user",
    notice: true,
    repairId: "use-theme-colors",
    meaning:
      "Notice on a saved project write, **never a refusal**: the rules the save added to an app stylesheet (a project `.css` file importing `karst/catalog/theme.css`) declare raw colors. A counted rule has a selector naming a class, an id or an element, outside `@theme`, `@keyframes`, `@utility`, `@font-face` and `@property`; the theme scopes app.update writes (`:root`, `:where(:root):not(.dark)`, `:where(:root).dark`), a rule of only custom properties whose selector lists `.dark` and theme scopes only (`.dark`, `:root, .dark`) and app.update's heading-font rule in `@layer base` are not counted. Every rule nested in a counted rule counts, and declarations directly in an at-rule nested in a rule count as that rule's. A rule is added when its enclosing at-rules and selectors and its selector occur more often in the saved sheet than in the basis's, so a changed declaration adds none. Raw colors, in the added rules' declarations with strings and `url()` blanked: each hex color, and each `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()` or `oklch()` whose arguments hold no `var()` (a nested `calc()` may), so a relative color from a variable is none; named colors are not counted. Added rules without one give no notice. Params `{path, rules, colors}`: the added rules and the raw colors in them",
    repairNotes:
      "`{path, rules, colors}` (color elements with the theme's semantic classes or `@theme` tokens, so they follow a theme change; keep stylesheet rules for markup the app does not write and effects utilities cannot express)",
  },
  KST_APP_THEME_DROPPED: {
    fault: "user",
    notice: true,
    repairId: "restore-app-theme",
    meaning:
      "Notice on a saved project write, **never a refusal**: the app stylesheet no longer states a theme value its basis stated where `application_write` `app.update` writes it (`readAppThemeV1`): the preset, a non-`system` mode, a light or dark color, the body or heading font, or the radius. A value changed to another is not dropped. A lone `app.update`, every `application_write` batch (in a batch only `app.update` writes a stylesheet) and Helm's projection writes (a person's own edits, such as Settings → Appearance) get none; neither does a basis with no single app stylesheet or a sheet the scanner cannot read. Params `{path, dropped}`: the saved app stylesheet (the basis's when none) and each dropped value's `app.update` theme field (`preset`, `mode`, `colors`, `darkColors`, `fonts.body`, `fonts.heading`, `radius`)",
    repairNotes:
      "`{path, dropped}` (send `app.update` with theme setting the dropped values again, or restore their lines in the stylesheet)",
  },

  // Project environment file
  KST_ENV_FILE_LINE_INVALID: {
    fault: "user",
    fix: "Correct or remove line `line` of `path` by hand so it is a comment, a blank, or a `NAME=value` with a valid, unreserved, unrepeated name, closed quotes and UTF-8 text.",
    repairId: "fix-project-env-file",
    meaning:
      "A line of the project `.env` is not `NAME=value`, a comment or blank, so the app server was not started, or Studio's Secrets section saved nothing (a save waits until the file reads cleanly, since the next app server start would refuse the line). The diagnostic names the file and line, never the line's text. Closed `reason`: `no-equals` · `invalid-name` (the name does not match `[A-Za-z_][A-Za-z0-9_]*` or is longer than 256 characters) · `reserved-name` (`DATABASE_URL` or a `PG*` name, which the app server takes from its database connection, never from `.env`) · `unterminated-quote` (a value opens a quote the line does not close) · `nul-character` · `invalid-utf8` (the line's bytes are not UTF-8; the first such line is named) · `duplicate-name` (a later line repeats an earlier name). Params `{path,line,reason}`: the file, the 1-based line number and the reason",
    repairNotes:
      "`{path,line,reason}` (correct or remove the line by hand; the next delivery attempt or restart reads the file again)",
  },

  // Helm Secrets
  KST_ENV_FILE_CHANGED_ON_DISK: {
    fault: "user",
    fix: "Read `.env` again and repeat the change on its current contents.",
    repairId: "reload-project-env",
    meaning:
      "Project `.env` changed on disk: a `set` named a basis digest other than the SHA-256 of the current `.env` bytes (of no bytes when the file is absent), so the file changed since Studio read it. Nothing was written; a hand edit is never overwritten. Params `{path}`: the `.env` file",
    repairNotes: "`{path}` (read the file again and repeat the change on its current contents)",
  },
  KST_SECRET_CHANGE_INVALID: {
    fault: "user",
    fix: "Correct change `change` (a valid unreserved name, one change per name, a single-line value, a removal of a name `.env` holds) and save again; for not-regular-file, edit `.env` by hand.",
    repairId: "revise-secret-change",
    meaning:
      "A Secrets change cannot be applied, so nothing was written. Closed `reason`: `invalid-name` (the name does not match `[A-Za-z_][A-Za-z0-9_]*` or is longer than 256 characters) · `reserved-name` (`DATABASE_URL` or a `PG*` name, as KST_ENV_FILE_LINE_INVALID; the name is not echoed) · `unrepresentable-value` (the value holds a line break, a carriage return or NUL, or text that is not valid UTF-16) · `duplicate-name` (two changes of the request name one entry) · `unknown-name` (a removal names no entry) · `not-regular-file` (`.env` is a symbolic link or not a regular file, so replacing it would not write where it points; a `.env` directory refuses `status` too). Params `{path,reason,change?}`: the `.env` file, the reason and, for a per-change reason, the change's 0-based position in the request",
    repairNotes:
      "`{path,reason,change?}` (correct that change and save again; for `not-regular-file`, edit the file by hand)",
  },

  // Karst installer
  KST_PACKAGE_NOT_FOUND: {
    fault: "user",
    fix: "Correct the package name, or remove the dependency that requires it.",
    repairId: "check-dependency-name",
    meaning:
      "Package not found: the registry answered HTTP 404 for the package's metadata, or a `file:` archive dependency (the release's `karst` archive) holds a `package.json` naming another package. In a browser the registry's 404 carries no CORS header, so the same failure arrives as KST_REGISTRY_UNAVAILABLE `network`. Params `{package,range,requiredBy}`: `range` is the requested range (`latest` for `dependency_add` without one); `requiredBy` is the npm lock location of the dependent, `\"\"` for the root `package.json`",
    repairNotes:
      "`{package,range,requiredBy}` (correct the package name, or remove the dependency that requires it)",
  },
  KST_REGISTRY_UNAVAILABLE: {
    fault: "system",
    repairId: "retry-dependency-install",
    meaning:
      "Registry or archive unavailable. Closed `reason`: `network` (the request failed before a response: offline, DNS, TLS, CORS, or a 404 in a browser) · `status` (an HTTP status other than success; metadata 404 is KST_PACKAGE_NOT_FOUND) · `malformed` (metadata that is not a JSON object with `versions`, or a version without `dist.tarball` and an integrity or `shasum`) · `missing-file` (a `file:` archive the lockfile names is absent from the project). Params `{package,url,reason,status}`: `status` is the HTTP status, null otherwise",
    repairNotes:
      "`{url}` (retry when the registry is reachable; for `missing-file`, restore the archive, `.karst-release/karst.tgz` for `karst`)",
  },
  KST_NO_VERSION_SATISFIES_RANGE: {
    fault: "user",
    fix: "Declare a range that includes a published version, such as `^<latest>`, or update the dependent that requires the range.",
    repairId: "change-dependency-range",
    meaning:
      "No published version satisfies a range: no version of the package matches it, or a dist-tag it names does not exist. A version outside the range is never substituted. Params `{package,range,requiredBy,latest}`: `requiredBy` as for KST_PACKAGE_NOT_FOUND; `latest` is the package's `latest` dist-tag, null when it has none",
    repairNotes:
      "`{package,range,latest}` (declare a range that includes a published version, such as `^<latest>`, or update the dependent that requires the range)",
  },
  KST_ARCHIVE_INTEGRITY_MISMATCH: {
    fault: "user",
    fix: "Re-resolve `package` with dependency_update so the lock records the registry's current archive.",
    repairId: "update-dependency",
    meaning:
      "Archive integrity mismatch: the downloaded archive's digest in the strongest algorithm the entry's `integrity` names (sha512, sha384, sha256, then sha1) matches none of its hashes, or the entry records no `integrity`. Params `{package,version,location,url,expected,actual}`: `location` is the lock location; `expected` the recorded integrity or null; `actual` the computed digest",
    repairNotes:
      "`{package}` (re-resolve the entry with `dependency_update`, which records the registry's current archive; a mismatch on a recorded archive can also mean the archive was replaced)",
  },
  KST_ARCHIVE_ENTRY_UNSUPPORTED: {
    fault: "user",
    fix: "Use another version of `package`, or another package, whose archive holds only regular files.",
    repairId: "replace-dependency",
    meaning:
      'Unsupported archive entry: the package archive is not gzip-compressed tar, or holds an entry the installer does not write. Closed `reason`: `format` (not gzip, a truncated or malformed tar header, a base-256 size) · `link` (a symbolic or hard link) · `type` (a device, FIFO or other non-file entry; directories, pax and GNU long-name headers are read) · `path` (an absolute path, a `..` segment, a backslash, or a path that is both a file and a directory, such as `a` and `a/b`). The whole archive is checked before anything is written. Params `{package,version,entry,reason}`: `entry` is the archive path, `""` for `format`',
    repairNotes:
      "`{package,version}` (use another version or package; the installer writes only regular files)",
  },
  KST_PEER_EXCLUDES_RELEASE_VERSION: {
    fault: "user",
    notice: true,
    repairId: "choose-compatible-version",
    meaning:
      "Warning: a package's peer range excludes the release package's version. The package installs against the release's copy (no second copy is added; an absent release peer is placed at the release's version, closure pins included) and the install continues; code that relies on the excluded range may fail at run time. Params `{package,location,peer,range,release}`: the dependent, its lock location, the release package, the peer range and the release's version",
    repairNotes:
      "`{package,peer,range}` (choose a version of `package` whose peer range includes the release's `peer`, or keep it and accept the warning)",
  },
  KST_RELEASE_PATCH_NOT_APPLICABLE: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "A release-owned patch (`RELEASE_PATCHES`) does not apply to the verified archive of its exact package version: the file it names is absent or a hunk's source lines differ. The archive passed its integrity check, so the release is at fault. Nothing is written. Also raised when Pi loads its agent loop and the installed `@earendil-works/pi-agent-core` is another version than the release's patched copy (`dist/pi-agent-core/`) and lacks the patch: the release loads neither loop. Params `{package,version,patch,file}`: the patched package, its version (the installed one for Pi's loop), the patch path and the file at fault",
    repairNotes: "`{package,version,patch,file}`",
  },
  KST_PEER_CONFLICT: {
    fault: "user",
    fix: "Change the dependency on `peer` to a version inside `range`, or choose a version of `package` whose peer range includes `found`.",
    repairId: "resolve-peer-conflict",
    meaning:
      "Peer conflict: a package's peer (required or optional) is installed beside it at a version outside its peer range, and the peer is not a release package (those are KST_PEER_EXCLUDES_RELEASE_VERSION). A peer is shared with the package's siblings, so the installer neither nests a private copy nor substitutes a version; npm refuses the same tree (`ERESOLVE`). Peers of a newly placed package are placed with it, so a later dependent with an incompatible range nests its own copy instead. Params `{package,location,peer,range,found,foundLocation}`: the dependent and its lock location, the peer, its range, and the installed copy's version and location",
    repairNotes:
      "`{package,peer,range,found}` (change the dependency on `peer` to a version inside `range`, or choose a version of `package` whose peer range includes `found`)",
  },

  // Karst installer: overrides and closure pins
  KST_OVERRIDE_CONFLICTS_DIRECT_DEPENDENCY: {
    fault: "user",
    fix: "Declare `package` at exactly `override` or at a range the override rule does not match; for a project override, change or remove it.",
    repairId: "change-dependency-range",
    meaning:
      "An npm override holds a direct dependency of the root `package.json` at another spec: a rule whose key matches the dependency's declared range has a value other than that range. npm refuses the manifest (`EOVERRIDE`), so the installer refuses it before resolving. A release closure pin is such a rule (`dependency@^pin`), so a direct dependency on a pinned package is accepted only when declared at exactly the pin; `dependency_add` without a range saves the pin when its rule matches. Params `{package,range,override}`: the dependency, its declared range and the override's value",
    repairNotes:
      "`{package,range,override}` (declare the dependency at exactly `override`, or a range the rule's key does not match; for a project override, remove or change the override)",
  },
  KST_RELEASE_PIN_OUTSIDE_RANGE: {
    fault: "user",
    notice: true,
    repairId: "choose-compatible-version",
    meaning:
      "Warning: a release closure pin holds a dependency's edge at a version outside the edge's own range. npm applies a pin's top-level rule (`dependency@^pin`) to every edge whose range intersects `^pin`, so an edge asking for a newer release, such as `^7.0.0` against the pin `7.0.0-next.7`, resolves the older pin. The install continues; code that relies on the newer release may fail at run time. Params `{package,location,dependency,range,pin}`: the dependent and its lock location, the pinned dependency, the edge's range and the pin",
    repairNotes:
      "`{package,dependency,range}` (choose a version of `package` whose range for `dependency` includes the pin, or keep it and accept the warning)",
  },
  KST_RELEASE_PIN_CONFLICT: {
    fault: "system",
    repairId: "report-system-fault",
    meaning:
      "The release's closure pins hold one dependency at two versions. npm holds each pin with one top-level override per dependency, which cannot hold two versions, so the release is at fault: release assembly refuses it, and the installer, `karst create`, `karst upgrade` and eject refuse such a release's pins. Params `{dependency,versions}`: the dependency and two of its pinned versions",
    repairNotes: "`{dependency,versions}`",
  },
  KST_AUTHORING_OUTCOME_UNKNOWN: {
    fault: "system",
    repairId: "retry-with-same-request-id",
    meaning:
      "Outcome unknown — the authoring side stopped (KST_AUTHORING_STOPPED, KST_AUTHORING_STOPPED_NOT_RESTARTED) while this request was crossing to it, so it may or may not have taken effect: a history commit is one SQLite transaction, applied whole or not at all. Retry with the same request identity once the service restarted: a Helm projection write's `requestId` and a history command's `operationId` are recorded in the history commit, so a retry of a committed one returns its first outcome and one that did not commit runs. A request without such an identity is read back before it is sent again. A page's server call that may have reached the host child that ended with the Worker answers it too. Agent tool calls on `agent.sock` answer KST_TOOL_INVOCATION_OUTCOME_UNKNOWN instead. Params `{request}`: the member it called, bounded to 128 characters",
    repairNotes: "`{request}`",
  },

  // `app_observe` and `app_act`
  KST_APP_OBSERVATION_UNAVAILABLE: {
    fault: "user",
    fix: "Per `reason`: fix the arguments; retry later if busy or timed out; if detached, ask the person to open the project page; if interrupted, read the earlier observation; else say what was not checked.",
    repairId: "follow-app-refusal",
    meaning:
      "An `app_observe` or `app_act` call answered no observation of the app: it did not run in a browser tab, or its request ended early. Closed `reason`: `arguments` (the call's arguments are malformed; the message names the field) · `app-use-off` (the person turned off \"Agent can use the app\" for this chat before sending the message) · `app-detached` (no tab ran the request to an observation, and the message says which case: the turn's message was not sent from a page that shows the app, such as the standalone panel, a terminal or a provider session; the sender's tab has no connected document open on this conversation; the tab's document left during the request and no new document of the same tab joined the conversation within 10 seconds; or the tab answered that its page could not observe, or the service did not take its snapshot) · `tab-busy` (the tab is running another conversation's request; a tab runs one at a time) · `app-timeout` (the tab did not answer within the limit: 60 seconds for an observation, 60 seconds plus 6 seconds a step for actions) · `stopped-by-user` (the person pressed Stop on the tab's frame; it also answers the conversation's calls waiting behind that request) · `interrupted-by-user` (the person's own click or key in the app ended an earlier request of the same assistant message, whose result ended `interrupted-by-user`; this call waited behind it and did not run). A request that had begun may carry `from`, the `steps` that ran, `stepRunning` (the step its document had started when it went away or the request ended) and `visibility`. Params `{reason,tool}`: `tool` is `app_observe` or `app_act`",
    repairNotes:
      "`{reason,tool}` (`arguments`: correct the call; `app-detached`: when the message says no tab can run the request or its document left, ask the person to open the project page with this chat, then call again; when it says the tab answered, say what was not checked; `tab-busy`, `app-timeout`: call again later; `app-use-off`, `stopped-by-user`: do not use the app unless the person asks, and say what was not checked; `interrupted-by-user`: read the earlier result's observation before acting again)",
  },

  // `photo_search` and `photo_use`
  // `user`, though the site or Unsplash refused: the agent goes on without photos, as `fix` says. A
  // `system` row without `retry` stops it for review, and `retry` makes it wait and call again.
  KST_PHOTO_SEARCH_UNAVAILABLE: {
    fault: "user",
    fix: "Finish the work without more photos, keep the ones `photo_use` already returned, and tell the user photo search was unavailable.",
    repairId: "continue-without-photos",
    meaning:
      "A `photo_search` or `photo_use` call got no answer from Unsplash. Closed `reason`: `hourly-limit` (karstbox's shared cap of Unsplash calls in any 60 minutes is used up) · `visitor-limit` (this visitor's share of it is) · `counter-unavailable` (karstbox could not count the call, so it did not send it) · `provider-limit` (Unsplash answered that the key's hourly limit is reached) · `key-rejected` (Unsplash refused the host's access key) · `unavailable` (Unsplash or karstbox's route did not answer, or not as expected). `photo_use` still returns the photos it reported before the refusal. Go on without photos; the limits free up as calls age past an hour",
    repairNotes: "`{reason}`",
  },
  KST_PHOTO_NOT_FOUND: {
    fault: "user",
    fix: "Call `photo_search` again and pass ids from its result to `photo_use`.",
    repairId: "search-photos-again",
    meaning:
      "`photo_use` named a photo id that no `photo_search` result the service holds has: an id from memory, from before the project service restarted, or from a search the service has since dropped (it holds the last 500 photos). Nothing was reported to Unsplash and no URL was returned. Search again and use the ids it returns",
    repairNotes: "`{ids}`",
  },
} as const satisfies Readonly<Record<string, AuthoredDiagnostic>>;

type Served<T> = {
  readonly [K in keyof T & string]: {
    readonly code: K;
    readonly meaning: string;
    readonly fault: T[K] extends { readonly fault: infer F } ? F : never;
    readonly repairId: T[K] extends { readonly repairId: infer R } ? R : null;
    readonly topic?: string | null;
    readonly fix?: string;
    readonly retry?: true;
    readonly notice?: true;
    readonly requires: string | null;
  };
};

function serve<const T extends Readonly<Record<string, AuthoredDiagnostic>>>(rows: T): Served<T> {
  const served: Record<string, RegistryEntry> = {};
  for (const [code, row] of Object.entries(rows)) {
    if (row.meaning.includes("{{"))
      throw new Error(`${code} meaning carries an unrecognized {{…}} marker`);
    served[code] = Object.freeze({
      code,
      meaning: row.meaning,
      fault: row.fault,
      repairId: row.repairId,
      ...(row.topic === undefined ? {} : { topic: row.topic }),
      ...(row.fix === undefined ? {} : { fix: row.fix }),
      ...(row.retry === undefined ? {} : { retry: row.retry }),
      ...(row.notice === undefined ? {} : { notice: row.notice }),
      requires: row.requires ?? null,
    });
  }
  return Object.freeze(served) as Served<T>;
}

const served = serve(DIAGNOSTICS);

/** The served rows' type, keyed by code, with each row's literal fault and repair id types. */
export type RegistryContract = typeof served;

/** The served rows, keyed by code. */
export const REGISTRY: Readonly<Record<string, RegistryEntry>> = served;
