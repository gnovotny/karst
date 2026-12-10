/**
 * The Solid-shaped profile registry: one row per authored construct, judged against a pinned
 * Solid comparison target. Hand-authored. `scripts/lint-profile-registry.mjs` validates it (field
 * content, member pins and labels, the refusal/authority coupling, roster accounting, refusal
 * codes against the diagnostic registry) and executes every witness through `deriveProject`:
 * member witnesses and baselines admit, refusal sources refuse with their pinned code and
 * reason tail. `scripts/gen-guidance.mjs`
 * renders each row's authored members into its marker-delimited guidance block.
 *
 * Adding a construct: add a row here, or an `OUT_OF_UNIVERSE` entry, for every new member of a
 * roster in `scripts/lint-profile-registry.mjs` `PROFILE_ROSTERS`; a roster member claimed by neither
 * fails the lint.
 */
import type { ProfileExclusion, ProfileRosterExpansion, ProfileRow } from "../profile";

export const PROFILE: Readonly<Record<string, ProfileRow>> = {
  signal: {
    construct: "signal",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "signal" }],
    owner:
      "ordinary `VarDecl`/`Call` normalization (`packages/nf-transform/src/normalize.ts`) plus the generated `Call` accessors for its `TypeArgs` type arguments. Installed `solid-js` declarations own overloads and `SignalOptions`.",
    comparisonTarget: "`createSignal`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; read off `packages/solid-kernel/signals/src/signals.ts` (`createSignal` overloads and `SignalOptions`)",
    classification: "exact",
    normalizationMemberAuthority: "none",
    observableObligations:
      "a read inside a tracking scope subscribes that scope and a write re-runs it. Normalization sees a spelling, not a graph. Installed types check options, computed initializers, and setter values.",
    documentedDivergence:
      "none. The authored form is the installed native tuple call, including non-literal initializers, computed overloads, options, generics, and ordinary bindings. Installed TypeScript and the Solid runtime own the overload, equality, and ownership behavior. Read-position purity is a separate positional gate.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "identity: `const [editing, setEditing] = createSignal(false)`, `editing()` and `setEditing(v)`.",
    authoredMembers: [
      {
        member: "()",
        summary: "the read",
        exercises: "editing()",
        witnesses: [
          `// file: app/main.tsx
import { createMemo, createSignal } from "solid-js";

export function EditorPanel() {
  const [editing, setEditing] = createSignal(false);
  const label = createMemo(() => (editing() ? "on" : "off"));
  return <span>{label()}</span>;
}
`,
        ],
      },
      {
        member: "setEditing(…)",
        summary: "the write",
        exercises: "setEditing(true)",
        witnesses: [
          `// file: app/main.tsx
import { createSignal } from "solid-js";

export function EditorPanel() {
  const [editing, setEditing] = createSignal(false);
  function beginEdit() {
    setEditing(true);
  }
  return <button onClick={beginEdit}>Edit</button>;
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createSignal } from "solid-js";

export function EditorPanel() {
  const [editing, setEditing] = createSignal(false);
  return <button>Save</button>;
}
`,
    refusals: [],
  },
  createMemo: {
    construct: "createMemo",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "createMemo" }],
    owner:
      "ordinary `VarDecl`/`Call` normalization plus the generated `Call` accessors. Installed `solid-js` `createMemo` overloads own previous-value parameters, `MemoOptions`, and async compute results.",
    comparisonTarget: "`createMemo`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; read off `packages/solid-kernel/signals/src/signals.ts` (`createMemo` overloads and `MemoOptions`)",
    classification: "exact",
    normalizationMemberAuthority: "none",
    observableObligations:
      "memoized — recomputed when a tracked read changes. The installed runtime and type verdict own read-onlyness and lazy/async scheduling. Inline read expressions may also be content-hash lifted for analysis.",
    documentedDivergence:
      "none for the authored call. Previous-value parameters, options, generics, and async computes are ordinary `Call` arguments with installed TypeScript and runtime behavior.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "`const matches = createMemo(() => …)` — one-to-one, and the read spelling `matches()` is already Solid's.",
    authoredMembers: [
      {
        member: "()",
        summary: "the read",
        exercises: "each={matches()}",
        witnesses: [
          `// file: app/main.tsx
import { createMemo, createSignal, For } from "solid-js";

export function RosterPanel() {
  const [query, setQuery] = createSignal("");
  const matches = createMemo(() => [query()]);
  return (
    <For each={matches()} keyed={(match) => match}>
      {(match) => <span>{match()}</span>}
    </For>
  );
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createMemo, createSignal } from "solid-js";

export function RosterPanel() {
  const [query, setQuery] = createSignal("");
  const matches = createMemo(() => [query()]);
  return <button>Save</button>;
}
`,
    refusals: [],
  },
  handler: {
    construct: "handler",
    rosterOrigin: null,
    owner:
      "`lowerBodyFunction` (`packages/nf-transform/src/normalize.ts`) owns the component-local function grammar: the ordinary parameter grammar, and KST_COMPONENT_DECLARATION_FORM_INVALID for a generator or exported body declaration. The JSX attribute walk in `normalize.ts` refuses a literal `on[A-Z]` value (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD) and an inline arrow whose body holds JSX (KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED). Handler and event payload compatibility is the selected installed checker's verdict (KST_TYPE_ERROR).",
    comparisonTarget: "a plain function handed to `onClick`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; camelCase event syntax and ordinary async functions remain the selected target",
    classification: "strengthened",
    normalizationMemberAuthority: "partial",
    observableObligations:
      "the handler is passed to Solid as written and receives the browser event unchanged; server work goes through a server function. A bound handler fires only while its element is mounted. Not witnessed at derivation.",
    documentedDivergence:
      "Ordinary component-local functions use the normal-form function parameter grammar, including multiple parameters, and may be synchronous or `async`. Their declaration position does not impose an event-handler parameter shape. Inline event arrows take the ordinary parameter grammar (defaults, optional, rest and patterns included); handler compatibility is checked by installed types. Local functions may be generic and are hoisted as in JavaScript; exported and generator local functions refuse KST_COMPONENT_DECLARATION_FORM_INVALID. An `on[A-Z]` value is any expression evaluated at the element, as in Solid, except a string, number, boolean, template or object literal or a JSX element or fragment (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD), which is never a handler. `const archiveAll = () => { … }` stays a `VarDecl` holding its `Arrow` and prints back as an arrow, a different NF from `function archiveAll() { … }`.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "identity — the declaration is already a plain synchronous or async function and prints as one, and `onClick={archiveAll}` is Solid's own spelling. The literal-value and export strengthening dissolves on eject.",
    authoredMembers: [
      {
        member: "on<Event>={…}",
        summary: "the bound handler reference",
        exercises: "onClick={archiveAll}",
        witnesses: [
          `// file: app/main.tsx
import { createSignal } from "solid-js";

export function ArchivePanel() {
  const [editing, setEditing] = createSignal(false);
  function archiveAll() {
    setEditing(false);
  }
  return <button onClick={archiveAll}>Archive</button>;
}
`,
          `// file: app/main.tsx
import { createSignal } from "solid-js";

export function ArchivePanel() {
  const [editing, setEditing] = createSignal(false);
  async function archiveAll() {
    await Promise.resolve();
    setEditing(false);
  }
  return <button onClick={archiveAll}>Archive</button>;
}
`,
          `// file: app/main.tsx
import { createSignal } from "solid-js";

export function ArchivePanel() {
  const [editing, setEditing] = createSignal(false);
  function applyArchived(next: boolean, extra: boolean) {
    setEditing(next && extra);
  }
  function archiveAll() {
    applyArchived(false, true);
  }
  return <button onClick={archiveAll}>Archive</button>;
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createSignal } from "solid-js";

export function ArchivePanel() {
  const [editing, setEditing] = createSignal(false);
  function archiveAll() {
    setEditing(false);
  }
  return <button>Save</button>;
}
`,
    refusals: [
      {
        code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        reason:
          "event attribute onClick holds a StrLit literal, which is never a handler; pass a function, for example onClick={() => save()}",
        member: "on<Event>={…}",
        source: `// file: app/main.tsx
export function ArchivePanel() {
  return <button onClick="archiveAll()">Archive</button>;
}
`,
      },
      {
        code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
        reason:
          "bind-position arrow body is outside the handler body slice (JSX is not admitted); remove the JSX, or move the body into a named function and pass its name",
        member: "on<Event>={…}",
        source: `// file: app/main.tsx
export function ArchivePanel() {
  return <button onClick={() => <span />}>Archive</button>;
}
`,
      },
    ],
  },
  effect: {
    construct: "effect",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "effect" }],
    owner:
      "ordinary `VarDecl`/`ExprStmt`/`Call` normalization plus the generated `Call` accessors. Installed `solid-js` `createEffect` overloads own the compute/apply split, `{ effect, error }` bundles, `EffectOptions`, and returned cleanup.",
    comparisonTarget: "`createEffect`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; read off `packages/solid-kernel/signals/src/signals.ts` (`createEffect`, `createRenderEffect`, `createTrackedEffect`)",
    classification: "exact",
    normalizationMemberAuthority: "none",
    observableObligations:
      "compute tracks; apply runs untracked and may return cleanup. Phase, error routing, and disposal live at the installed runtime. Normalization preserves the call.",
    documentedDivergence:
      "none for the authored two-phase call. Installed types and runtime own the compute/apply contract, options, error routing, and cleanup.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "identity — `createEffect(compute, apply)` including a returned cleanup. Dropping the apply argument is not a Solid-compatible eject.",
    authoredMembers: [
      {
        member: "() => { … }",
        summary: "the tracked compute",
        exercises: "if (editing())",
        witnesses: [
          `// file: app/main.tsx
import { createEffect, createSignal } from "solid-js";

export function EditRow() {
  const [editing, setEditing] = createSignal(false);
  const focusIt = createEffect(
    () => {
      if (editing()) {
        editing();
      }
    },
    () => {},
  );
  return <button>Save</button>;
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createEffect } from "solid-js";

export function EditRow() {
  const focusIt = createEffect(() => {}, () => {});
  return <button>Save</button>;
}
`,
    refusals: [],
  },
  component: {
    construct: "component",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "component" }],
    owner:
      "`lowerComponent` owns declaration-shape KST_COMPONENT_DECLARATION_FORM_INVALID refusals and retains one complete ordinary `Block`; recognition is every top-level named capitalized `function` and its untyped arrow-const spelling `const Name = (…) => …`, independent of return syntax. The mandatory verdict of the selected installed checker checks the result and JSX uses and attributes KST_TYPE_ERROR to authored source. The props parameter has a **different** structural owner, `componentParams`, and is the `props` row. Normalization's historical absence of a member-use check is superseded by the installed verdict.",
    comparisonTarget:
      "a Solid component function assignable to the installed `solid-js.Element` result contract",
    comparisonVersion:
      "`solid-js@2.0.0-rc.5` — `solidjs/solid@5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; the validated installed declaration closure is the verdict authority",
    classification: "strengthened",
    normalizationMemberAuthority: "partial",
    observableObligations:
      "Normalization witnesses that the complete block survives, but not the installed-Solid result verdict or runtime behavior. The oracle must check every normalized target, including an unused component, against the exact installed `solid-js.Element`; this admits the pin's scalars, explicit `undefined`, recursive arrays, structural objects and Promises while rejecting `void`, functions and symbols. At execution, the body runs **once per mounted instance** through the compiled Solid ES-module vehicle; Karst adds stable instance identity derived from definition path, instantiation sites and `For` keys, plus transactional disposal for graph patches and reactive removal. Normalization sees no type witness, instance, mount or disposal, so those obligations are recorded here and asserted elsewhere.",
    documentedDivergence:
      "Karst recognizes a top-level named capitalized `function`, and its untyped arrow-const spelling `const Name = (…) => …`, as a `ComponentDecl` (the arrow spelling prints back as an arrow): zero or one parameter, an optional declared return annotation retained as type nodes, and a complete block inside the admitted TypeScript/TSX coverage slice. A capitalized module-scope function value with no `ComponentDecl` form (a declarator type such as `const Card: Component<P> = …`, a function expression, or a `let`/`var` binding) refuses KST_COMPONENT_DECLARATION_FORM_INVALID with the converging spelling. Compiled-client lowercase functions, lowercase arrow consts, and inline arrows and function expressions also admit JSX results as ordinary callables. A component may be private, named-exported, default-exported, or both named- and default-exported. One present parameter must be typed and may use any ordinary identifier; its annotation reaches the selected checker intact, including generic aliases and intersections. Early/multiple returns, branch returns, fragments, scalars, explicit `undefined`, nested component values and post-return statements retain ordinary source order. Result and props validity come from installed declarations, not a Karst type subset. Declaration shape still refuses more than one parameter; anonymous/expression default (KST_IMPORT_EXPORT_FORM_UNSUPPORTED) and `async` refuse under their owning codes. Explicit JSX type arguments (`<SelectValue<string>>`) reach installed type checking. Historical normalization examples of invalid calls or JSX props that admitted before the verdict are now refused through KST_TYPE_ERROR.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "near-identity — the declaration is already a Solid component function and prints its props parameter and complete block unchanged. What has **no** Solid spelling is the strengthening: run-once survives (it is Solid's own model), while graph-derived stable instance identity and transactional disposal do not, and an ejected component keeps only what Solid's owner tree gives it.",
    authoredMembers: [
      {
        member: "<Name />",
        summary: "the element instantiation",
        exercises: "<CompanyPanel />",
        witnesses: [
          `// file: app/main.tsx
export function CompanyPanel() {
  return <button>Save</button>;
}
const page = <CompanyPanel />;
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
export function CompanyPanel() {
  return <button>Save</button>;
}
`,
    refusals: [
      {
        code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
        reason:
          "a component definition takes zero or one parameter; if `CompanyPanel` is not a component, rename it `companyPanel`",
        member: null,
        source: `// file: app/main.tsx
export function CompanyPanel(props: { label: string }, extra: string) {
  return <button>Save</button>;
}
`,
      },
    ],
  },
  props: {
    construct: "props",
    rosterOrigin: null,
    owner:
      'The parameter\'s shape is `componentParams` (`packages/nf-transform/src/normalize.ts`), which records a present parameter as a `ComponentParams` node — annotated `<local>: T` as `["props", <local>]`, destructured `{ p: l, … }: T` as `["destructured", prop, local, …]` in source order — while an exact zero-parameter component omits the node. Body reads through either spelling retain the original prop path as `PropRead`, so NF analysis can recover the relationship. Canonical print and client emission preserve the authored parameter spelling; the metadata is not a runtime rewrite. The complete annotation and JSX calls reach the mandatory verdict of the selected installed checker for ordinary typing. The retained registry pins below use source spellings; canonical printing is exercised by the owning NF tests.',
    comparisonTarget: "Solid props",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; the reviewed comparison basis (Conventions 8); native property-read and destructuring behavior is exercised by `packages/authoring-surface/test/guidance-fences-conformance.test.ts`",
    classification: "adapted",
    normalizationMemberAuthority: "partial",
    observableObligations:
      'props are native Solid inputs. Reading `props.label` in a tracking scope follows later changes; destructuring a component parameter or assigning a setup-time local captures the current value. Normalization preserves both spellings and does not prove that runtime distinction. It also does not enforce readonlyness: `props.label = "x"` inside an action body admits at normalization. NF still records a destructured read as a `PropRead` rooted at the original prop name; that is analysis provenance, not a promise that the emitted destructure stays reactive. Normalization admits `props.sublabel` against `props: { label: string }`; the installed verdict later refuses the missing member.',
    documentedDivergence:
      "runtime read and capture behavior is Solid's. The accepted component parameter form is zero parameters or one typed parameter using an ordinary identifier or admitted destructuring. `ComponentParams` and `PropRead` retain the source-to-prop relationship for impact analysis and canonical round-trip without changing the emitted JavaScript. Unsupported source patterns retain their coded diagnostics.",
    behavioralFamily: "component-nf",
    ejectMapping:
      "identity for both accepted spellings. `props.label` remains a tracked property read; `{ heading }` remains an ordinary Solid/JavaScript destructure and therefore keeps its authored setup-time capture semantics.",
    authoredMembers: [
      {
        member: "props.<name>",
        summary: "the path read",
        exercises: "props.label",
        witnesses: [
          `// file: app/main.tsx
export function LabelRow(props: { label: string; heading: string }) {
  return <span>{props.label}</span>;
}
`,
        ],
      },
      {
        member: "{ <name> }",
        summary: "the destructured alias",
        exercises: "{ heading }",
        witnesses: [
          `// file: app/main.tsx
export function LabelRow({ heading }: { label: string; heading: string }) {
  return <span>{heading}</span>;
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
export function LabelRow(props: { label: string; heading: string }) {
  return <button>Save</button>;
}
`,
    refusals: [
      {
        code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
        reason: "destructured props do not admit rest or default bindings",
        member: "{ <name> }",
        source: `// file: app/main.tsx
export function LabelRow({ heading = "x" }: { heading?: string }) {
  return <span>{heading}</span>;
}
`,
      },
      {
        code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
        reason:
          "a component definition takes zero or one parameter; if `CompanyPanel` is not a component, rename it `companyPanel`",
        member: null,
        source: `// file: app/main.tsx
export function CompanyPanel(props: {}, extra: {}) {
  return <button>Save</button>;
}
`,
      },
      {
        code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
        reason: "a present component parameter must be annotated — its annotation is the contract",
        member: null,
        source: `// file: app/main.tsx
export function CompanyPanel(props) {
  return <button>Save</button>;
}
`,
      },
      {
        code: "KST_UNRESOLVED_IDENTIFIER",
        reason: "unresolved element child identifier props",
        member: null,
        source: `// file: app/main.tsx
const page = <span>{props.label}</span>;
`,
      },
    ],
  },
  onCleanup: {
    construct: "onCleanup",
    rosterOrigin: null,
    owner:
      "ordinary `Call` admission with resolved `solid-js` provenance. The current Solid owner records and releases the cleanup.",
    comparisonTarget: "`onCleanup`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; the reviewed comparison basis (Conventions 8); read off `packages/solid-kernel/signals/src/signals.ts:83`",
    classification: "exact",
    normalizationMemberAuthority: "none",
    observableObligations:
      "the current Solid owner records the callback and runs it on owner disposal. Component and root owners may register cleanup directly. The installed signature and owner checks apply.",
    documentedDivergence:
      "none. The imported call uses the pinned Solid implementation, owner semantics, and `Disposable` signature.",
    behavioralFamily: "component-runtime",
    ejectMapping:
      "identity — the imported call and its enclosing ordinary Solid owner transfer unchanged.",
    authoredMembers: [
      {
        member: "onCleanup(<fn>)",
        summary: "the current Solid owner's cleanup registration",
        exercises: "onCleanup(() => void timer)",
        witnesses: [
          `// file: app/main.tsx
import { onCleanup } from "solid-js";

export function TickerPanel() {
  const timer = 0;
  onCleanup(() => void timer);
  return <button>Watch</button>;
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { onCleanup } from "solid-js";

export function TickerPanel() {
  const timer = 0;
  return <button>Watch</button>;
}
`,
    refusals: [],
  },
  Show: {
    construct: "Show",
    rosterOrigin: null,
    owner:
      'The slot roster is `PLATFORM_CONTROLS` (`packages/nf-core/src/platform-controls.ts`), which declares `Show` with four lowering slots — `when` (`read`), `keyed` (`value`), `fallback` (`view`), `children` (`children`). The selected installed checker owns ordinary prop requiredness. A `value` slot is known to admission and invisible to lowering: `keyed` keeps the ordinary-attribute normal form and the installed Solid declaration types it. `fallback` and undeclared attributes take any value, which the installed Solid declaration types. Normalization (`packages/nf-transform/src/normalize.ts`) refuses an arrow on an undeclared attribute, a template/prop binding called as a readable in `when`, and, in `enforcePlatformReadSlotKinds`, a getter named in `when` without a call. The reserved-name rule is a further place: binding lowering refuses any value binding named `Show` other than `import { Show } from "solid-js"` or from `"@solidjs/web"` (KST_RESERVED_BINDING_NAME).',
    comparisonTarget: "`Show`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; the reviewed comparison basis (Conventions 8); read off `packages/solid-kernel/solid/src/client/flow.ts:163-210`",
    classification: "adapted",
    normalizationMemberAuthority: "partial",
    observableObligations:
      'Normalization closes the **value grammar** of both declared members but not the **name** list: an undeclared scalar attribute (`unless="loading"`) ADMITS and is simply printed back, so `partial` rather than `full`. The declared `keyed` lowers and prints the same way. `<Show>` with no `when` at all ADMITS at normalization; the installed verdict later checks requiredness. `fallback` takes any value; the installed verdict types it. A user module declaring `export function Show() {…}` refuses KST_RESERVED_BINDING_NAME at normalization. Whether the guarded subtree mounts and unmounts with `when`, and whether it renders at most one copy, are runtime obligations, not normalization facts.',
    documentedDivergence:
      "`Show` is a CLOSED platform kind resolving ahead of user scope in the tag ladder, not a component you can import, shadow or pass around. `keyed` is a declared `value` slot that lowers as an ordinary boolean attribute. The callback child `<Show when={user()}>{(u) => …}</Show>` is retained, and production contract admission accepts both `keyed` and a callback child as present content (`show-keyed-callback-tier0.test.ts`); the installed Solid verdict decides whether the control accepts a function child. `when={editing}`, a getter named without a call, refuses; Solid would test the function's truthiness. **At the 2.0 pin both Solid-side facts hold, one with a changed shape.** `keyed` is still a declared `Show` prop (`packages/solid-kernel/solid/src/client/flow.ts:183`, `:189`, `:195`). This row does not measure its runtime effect. The callback child survives but its payload changed: without `keyed` the child now receives an **accessor**, `(item: Accessor<NonNullable<T>>) => Element` (`flow.ts:24`, `:199-204`), rather than the narrowed value 1.9 passed.",
    behavioralFamily: "control-flow-nf",
    ejectMapping:
      "direct — Solid's `<Show when={…} fallback={…}>` with the same children. The `fallback` subtree, which lowers into a prop slot in the Karst IR, becomes an ordinary JSX prop value again. Nothing about the fused/lowered representation survives ejection.",
    authoredMembers: [
      {
        member: "when",
        summary: "the guard read",
        exercises: "when={editing()}",
        witnesses: [
          `// file: app/main.tsx
import { createSignal, Show } from "solid-js";

const [editing, setEditing] = createSignal(false);
const root = (
  <Show when={editing()}>
    <span id="i">hi</span>
  </Show>
);
`,
        ],
      },
      {
        member: "fallback",
        summary: "the alternate branch",
        exercises: "<Show fallback={",
        witnesses: [
          `// file: app/main.tsx
import { createSignal, Show } from "solid-js";

const [ready, setReady] = createSignal(false);
const root = (
  <Show fallback={<span id="f">loading</span>} when={ready()}>
    <span id="i">hi</span>
  </Show>
);
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createSignal, Show } from "solid-js";

const [editing, setEditing] = createSignal(false);
const root = (
  <Show>
    <span id="i">hi</span>
  </Show>
);
`,
    refusals: [
      {
        code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        reason: 'platform read slot when names "editing" without reading it; a read is "editing()"',
        member: "when",
        source: `// file: app/main.tsx
import { createSignal, Show } from "solid-js";

const [editing, setEditing] = createSignal(false);
const root = (
  <Show when={editing}>
    <span id="i">hi</span>
  </Show>
);
`,
      },
      {
        code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        reason:
          "platform read slot when cannot call a template/prop binding as a readable — use a prop-path read (e.g. when={item.path})",
        member: "when",
        source: `// file: app/main.tsx
const rows = createMemo(() => [{ name: "Acme" }]);
const list = (
  <For each={rows()}>
    {(row) => (
      <Show when={row()}>
        <span id="i">hi</span>
      </Show>
    )}
  </For>
);
`,
      },
      {
        code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        reason:
          "arrow-valued attribute keyed is admissible only on a platform key slot or bind-position on[A-Z] attribute",
        member: null,
        source: `// file: app/main.tsx
import { createSignal, Show } from "solid-js";

const [editing, setEditing] = createSignal(false);
const root = (
  <Show when={editing()} keyed={(x) => x}>
    <span id="i">hi</span>
  </Show>
);
`,
      },
    ],
  },
  For: {
    construct: "For",
    rosterOrigin: null,
    owner:
      "The slot roster is `PLATFORM_CONTROLS` (`packages/nf-core/src/platform-controls.ts`), which declares `For` with four lowering slots — `each` (`each`), `keyed` (`keyFn`), `fallback` (`view`), `children` (`template`). The selected installed checker owns ordinary prop requiredness. Normalization refuses a literal or view `keyed` value, keeps the `each` expression and the optional view-typed fallback, and refuses an async template; project-service derive preserves the selected installed RC5 mode. The former derive-only explicit-key requirement and its code are retired.",
    comparisonTarget: "`For`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1`; installed `types/client/flow.d.ts` owns the three `keyed` overloads",
    classification: "adapted",
    normalizationMemberAuthority: "partial",
    observableObligations:
      "A non-entity `each` with no `keyed` selector selects RC5's default mode and passes normalization and derive. The installed verdict requires `each`. Normalization closes the selected lowering grammar but not the name list, so `bogus={companyRows()}` still admits at normalization. Template identity, iteration behavior and re-keying after data change remain post-normalization obligations and are covered by the differential family.",
    documentedDivergence:
      "Stage A implements the exact installed RC5 keying overloads. Default/`keyed={true}` passes the raw item plus an index accessor; `keyed={false}` passes an item accessor plus a stable numeric index; a key-function mode passes accessors for both child arguments while the selector itself receives the raw item. The child may take any parameter list the installed overload accepts (optional, rest and generic parameters included), and ordinary component values are valid callback results. `each` accepts ordinary array-producing expressions without a synthesized memo. Optional `For.fallback` is the installed Solid empty-list view slot. The template remains an identity-bearing inline definition rather than a hoisted function, so the row remains `adapted`.",
    behavioralFamily: "control-flow-nf",
    ejectMapping:
      "`each`, `keyed`, optional `fallback`, the child and its ordinary result eject unchanged to the installed RC5 `For` overload. The template's Karst identity metadata has no authored Solid spelling and does not alter the emitted callback.",
    authoredMembers: [
      {
        member: "each",
        summary: "the iterated read",
        exercises: "each={companyRows()}",
        witnesses: [
          `// file: app/main.tsx
import { createMemo, For } from "solid-js";

const companyRows = createMemo(() => [{ name: "Acme" }]);
const companyList = (
  <For each={companyRows()}>
    {(row) => <span>{row.name}</span>}
  </For>
);
`,
        ],
      },
      {
        member: "keyed",
        summary: "the explicit key selector",
        exercises: "keyed={(label) => label}",
        witnesses: [
          `// file: app/main.tsx
import { createMemo, For } from "solid-js";

const labels = createMemo(() => ["a", "b"]);
const labelList = (
  <For each={labels()} keyed={(label) => label}>
    {(label) => <span>{label}</span>}
  </For>
);
`,
        ],
      },
      {
        member: "fallback",
        summary: "the empty-list view",
        exercises: "<For each={rows()} fallback={",
        witnesses: [
          `// file: app/main.tsx
import { createMemo, For } from "solid-js";

const rows = createMemo(() => [{ name: "Acme" }]);
const list = (
  <For each={rows()} fallback={<span id="f">none</span>}>
    {(row) => <span>{row.name}</span>}
  </For>
);
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createMemo, For } from "solid-js";

const companyRows = createMemo(() => [{ name: "Acme" }]);
const companyList = (
  <For>
    {(row) => <span>{row.name}</span>}
  </For>
);
`,
    refusals: [
      {
        code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        reason: "platform key slot keyed takes a boolean keyed mode or a key selector",
        member: "keyed",
        source: `// file: app/main.tsx
import { For } from "solid-js";

export function LabelList() {
  return (
    <For each={["a", "b"]} keyed="label">
      {(label) => <span>{label}</span>}
    </For>
  );
}
`,
      },
    ],
  },
  className: {
    construct: "className",
    rosterOrigin: null,
    owner:
      "Project normalization accepts `className` as an input alias and canonicalizes it to `class` before NF identity. It preserves class value spelling, order and duplicates verbatim; the pinned Tailwind compiler is the sole candidate authority after normalization. Normalization still prices a dynamic value — one KST_CLASS_STRING_NOT_STATIC per site, collected by `collectClassDegrades` (`packages/nf-transform/src/class-degrade.ts`) and carried on the admission result — but it does not own a static utility subset. Candidate compilation lives in `@karst/style-engine` and does not run at normalization.",
    comparisonTarget: "`class`",
    comparisonVersion:
      "Solid 2.0.0-rc.5 — exact installed `@solidjs/web` JSX declarations and native class application, pinned by the native class/style conformance tests.",
    classification: "divergent",
    normalizationMemberAuthority: "none",
    observableObligations:
      "Native value types, helper evaluation and reactive class application follow the installed Solid JSX declarations and runtime. Candidate discovery, compilation and stylesheet publication follow the pinned Tailwind pipeline; native Tailwind scanning is the default, and runtime-only constructed names do not acquire generated utilities. These are post-normalization obligations, not claims established by the historical normalization witnesses below. The open compiled client has no containment boundary.",
    documentedDivergence:
      "Solid and Karst both store and emit `class`; Karst additionally accepts `className` at authoring ingress because product models commonly carry React priors. That alias is absent from NF and DOM. A dynamic value is priced because its runtime-only tail cannot be compiled. The full installed Solid class value type is admitted, including boolean-entry objects and recursive arrays. Explicit `cn(...)` calls, imported from `karst/catalog`, remain available for class composition.",
    behavioralFamily: "pinned-tailwind-authority",
    ejectMapping:
      'canonical `class="…"` ejects unchanged. Tailwind\'s compiled stylesheet carries the utility semantics. Native class values and expression structure eject unchanged, including object and array composition; the input-only `className` alias has already canonicalized to `class`.',
    authoredMembers: [
      {
        member: "className",
        summary: "the utility class string, static or reactive",
        exercises: '"className":"p-4"',
        witnesses: [
          `// file: app/main.tsx
const box = <button className="p-4">Acme</button>;
`,
          `// file: app/main.tsx
const panel = <button className="p-4">Acme</button>;
`,
          `// file: app/main.tsx
import { createMemo } from "solid-js";

const cls = createMemo(() => "p-4");
const box = <button className="p-4">Acme</button>;
const dyn = <button className={cls()}>Acme</button>;
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
const box = <button>Acme</button>;
`,
    refusals: [],
  },
  InlineServerCallableDecl: {
    construct: "InlineServerCallableDecl",
    rosterOrigin: [
      { roster: "SERVER_OPERATION_DECLARATION_KINDS", member: "InlineServerCallableDecl" },
    ],
    owner:
      'First-statement function or module `"use server"` marks server ownership. A function directive may occur on a sync or async named declaration or anonymous arrow/function expression in any ordinary expression position; its canonical authored site, not its wrapper or generated binding, owns identity. The module form marks and registers the evaluated exported callable, including its ordinary wrapper, rather than selecting an inner function by inspection. `InlineServerCallableDecl` (named) and `InlineServerFunction` (anonymous expression), server-marked `FuncDecl`, and direct evaluated module exports are representation and publication adapters; none selects execution. Module-level `"use esm"` and `"use interpreter"` constrain execution, and absence of either leaves selection to the gate. Direct authored server functions use the canonical transport grammar regardless of parameter and result annotations. The ESM server tier permits ordinary Node authority while Karst capabilities remain narrowed. Forced interpreter ownership applies the NF qualification and never falls back to ESM.',
    comparisonTarget: 'Solid 2.0 core `"use server"` function',
    comparisonVersion:
      "Solid 2.0.0-rc.5 at `5eb3250a55c9665d2a2487ffa69a91b3f063d4c1` — **and this row's pin is an installed production input.** Solid 2.0 moves server functions out of the metaframework and into core: the directive is compiled by the build plugin and backed by installed `@solidjs/web@2.0.0-rc.5` `./server-functions` / `./server-functions/server`. The checkable declarations are `registerServerReference` (`types/server-functions/server.d.ts:416`), `GET` (`:418`), and `handleServerFunctionRequest` (`:451`). Workspace consumers depend on that `@solidjs/web` pin; the rc.0 `documentation/solid-2.0/` and `dom-expressions/next/…/server.js` line citations are not the current authority.",
    classification: "adapted",
    normalizationMemberAuthority: "full",
    observableObligations:
      "the declaration is **accepted durably before it runs** and settles exactly one outcome the client can read; runtime arguments are re-validated against the already-admitted tuple contract (KST_SERVER_OPERATION_INPUT_REFUSED); the body executes on the server tier where named collection operations and the imported native `drizzle` facade share admitted reads, durable write staging and request authority; the projection is an opaque `ServerFunctionRef` that carries no route, handle, `ctx`, principal, scope or credential and that authored code cannot manufacture, enumerate, persist, retarget or inspect; calling the declaration from server code stays an ordinary local call and creates no transport. **None of this is witnessed at normalization** — every one of them is a runtime or transport obligation, and normalization sees only the declaration's shape.",
    documentedDivergence:
      "Karst admits first-statement module and function directives; a later directive refuses. Sync and async function-scoped forms are both admitted. Source `async` controls ordinary JavaScript suspension but does not change server transport, authority, publication or execution. Parameter and result annotations are retained TypeScript information and do not change direct-call runtime behavior. Function-scoped anonymous expressions remain in their ordinary wrapper/scope on the client and receive a private generated server binding; direct enclosing-function captures refuse, while module bindings retain normal shared-cell semantics. A module-scoped directive registers the evaluated export and does not unwrap decorators; an opaque/decorated export used through managed transport derives its callable shape from an explicit function type on the exported binding, never from an inner callback. Durable compiled writes use named collection operations or native `drizzle` from `karst/db`, with generated native tables imported from `karst/db/schema`. Compiled server functions may perform ordinary Node operations, including authored validation and guards, while admitted Karst capabilities stay narrowed. Transport validation and independent source-to-callable-to-route admission are additional Karst obligations.",
    behavioralFamily: "v01-server-operation-query",
    ejectMapping:
      'a Solid 2.0 core `"use server"` function is a near-direct target for the declaration itself. Eject must additionally emit Karst\'s canonical server-side transport validation and admitted collection and native Drizzle boundary. Type annotations do not alter that runtime validation. At the 2.0 pin installed `@solidjs/web/server-functions` registers and dispatches the function (`registerServerReference`, `handleServerFunctionRequest`) and leaves those checks to authored server code.',
    authoredMembers: [
      {
        member: '"use server"',
        summary: "the function- or module-scoped directive",
        exercises: '"use server";',
        witnesses: [
          `// file: app/main.tsx
import { action } from "@solidjs/router";
async function echoLabel(value: string): Promise<string> {
  "use server";
  return value;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
          `// file: app/main.tsx
import { action } from "@solidjs/router";
function echoLabel(value: string): string {
  "use server";
  return value;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
          `// file: app/main.tsx
import { action } from "@solidjs/router";
async function echoLabel(value) {
  "use server";
  return value;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
          `// file: app/main.tsx
import { action } from "@solidjs/router";
function echoLabel(value: Date): Date {
  "use server";
  return value;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
          `// file: app/main.tsx
async function dropShipment(id: string): Promise<void> {
  "use server";
}
`,
        ],
      },
    ],
    baseline: `// file: app/main.tsx
import { createSignal } from "solid-js";

function shipmentLabel(value: string): string {
  return value;
}

export function ShipmentForm() {
  const [editing, setEditing] = createSignal(false);
  return <button>Save</button>;
}
`,
    refusals: [
      {
        code: "KST_SERVER_FUNCTION_INVALID",
        reason: "must be the first statement of the module",
        member: '"use server"',
        source: `// file: app/main.tsx
import { action } from "@solidjs/router";
const prefix = "echo";
"use server";
async function echoLabel(value: string): Promise<string> {
  return value;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
      },
      {
        code: "KST_SERVER_FUNCTION_INVALID",
        reason: "must be the first non-empty function directive statement",
        member: '"use server"',
        source: `// file: app/main.tsx
import { action } from "@solidjs/router";
async function echoLabel(value: string): Promise<string> {
  const trimmed = value;
  "use server";
  return trimmed;
}

export function LabelForm() {
  const echo = action(echoLabel);
  return <button>Save</button>;
}
`,
      },
    ],
  },
};

/** Roster members whose accounting expands through another declared roster. */
export const ROSTER_EXPANSIONS: readonly ProfileRosterExpansion[] = [];

/** Roster members with no active row: outside the comparison universe or explicitly quarantined. */
export const OUT_OF_UNIVERSE: Readonly<Record<string, ProfileExclusion>> = {
  "server-operation-coarse-identity": {
    construct: "server-operation-coarse-identity",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "server-operation" }],
    reason:
      "Authored-project inventory coarse identity, not one Solid construct. `InlineServerCallableDecl` remains an active row; current action leaves are accounted separately below",
  },
  "server-query-coarse-identity": {
    construct: "server-query-coarse-identity",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "server-query" }],
    reason:
      "Authored-project inventory coarse identity, not one Solid construct. Current Router query leaves are accounted separately below",
  },
  "native-action-guidance": {
    construct: "native-action-guidance",
    rosterOrigin: [
      { roster: "ACTION_DECL_KINDS", member: "CoreActionDecl" },
      { roster: "ACTION_DECL_KINDS", member: "RouterClientActionDecl" },
      { roster: "ACTION_DECL_KINDS", member: "RouterServerActionDecl" },
    ],
    reason:
      "Current native Solid action leaves. Guidance is owned by exact resolved `solid-js` / `@solidjs/router` imports and native use-site/execution projection, not a Karst-authored profile row",
  },
  "native-query-guidance": {
    construct: "native-query-guidance",
    rosterOrigin: [
      { roster: "QUERY_DECL_KINDS", member: "RouterClientQueryDecl" },
      { roster: "QUERY_DECL_KINDS", member: "RouterServerQueryDecl" },
      { roster: "SERVER_QUERY_DECLARATION_KINDS", member: "RouterServerQueryDecl" },
    ],
    reason:
      "Current native Router query leaves. Guidance is owned by the exact resolved import, native use-site records, and managed query projection, not a Karst-authored profile row",
  },
  entity: {
    construct: "entity",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "entity" }],
    reason:
      "no pinned Solid comparison target — Karst-only data-model surface (`collection(name, fields)`) selected by an ordinary `karst/db` import. Solid has no collection schema or collection declaration",
  },
  fn: {
    construct: "fn",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "fn" }],
    reason:
      "no pinned Solid comparison target — a plain function declaration. Its nearest Solid analogue is an ordinary function, which is the language rather than a framework surface, so there is nothing to classify a divergence against",
  },
  class: {
    construct: "class",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "class" }],
    reason:
      "no pinned Solid comparison target — a plain top-level class declaration. Its nearest Solid analogue is an ordinary class, which is the language rather than a framework surface, so there is nothing to classify a divergence against",
  },
  enum: {
    construct: "enum",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "enum" }],
    reason:
      "no pinned Solid comparison target — a plain top-level TypeScript enum declaration. Its nearest Solid analogue is an ordinary enum, which is the language rather than a framework surface, so there is nothing to classify a divergence against",
  },
  bind: {
    construct: "bind",
    rosterOrigin: [{ roster: "AUTHORED_DECLARATION_KINDS", member: "bind" }],
    reason:
      '**not an authored spelling.** The roster kind is the lowered event wire (`{ stmt: "bind", view, event, action }`); what an author writes is the `on*` attribute, which is in universe as the `handler` row. Out of universe as a *construct*, covered as a *spelling*',
  },
};
