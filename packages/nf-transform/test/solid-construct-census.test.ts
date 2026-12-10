import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { componentParts } from "./support/node-parts";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";
import { clientInputForRevision } from "../../client-compiler/src/index";
import { compileRevisionImage } from "../../authoring/src/client-revision";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { asReleaseImageId, forItemLink, indexLink, showLink, siteLink } from "@karst/atlas";
import ts from "@typescript/typescript6";
import { beforeAll, describe, expect, test } from "vitest";

import { normalizeSource, normalizeProjectModules } from "./solid-source";
import { emitProjectDialectDts } from "../src/dts";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { NormalizeError, type Repair } from "../src/proto";
import { typecheckProjectFiles } from "../src/testing";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

type Verdict =
  | "admitted-at-2a"
  | "refused-at-2a"
  | "already-admitted"
  | "deleted-upstream"
  | "retired-at-stage-3";
type ChainKind = "site" | "show" | "for-item" | "ordinal" | "none";

let clientEcosystemBuilder: NonNullable<
  Parameters<typeof compileRevisionImage>[0]["clientEcosystemBuilder"]
>;

beforeAll(async () => {
  const [library, ecosystem] = await Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]);
  clientEcosystemBuilder = Object.assign(async () => ecosystem, { library });
});

export interface CensusRow {
  readonly construct: string;
  readonly signature: string;
  readonly nfToday: string;
  readonly verdict: Verdict;
  readonly chain: ChainKind;
  readonly refusalCode: string | null;
  readonly closingStage: string;
  readonly evidence: string;
  readonly source: string | null;
  readonly additionalSources?: readonly Readonly<{ path: string; source: string }>[];
  readonly expectedAuthoredImportTargets?: readonly string[];
  /** Generic NF carriers expected for the row; never a native semantic leaf. */
  readonly expectedGenericKinds?: readonly string[];
  readonly refusalRepair?: Repair;
}

export const CENSUS: readonly CensusRow[] = [
  {
    construct: "JSX member tag",
    signature: "<Popover.Root>",
    nfToday: "ordinary member-expression component tag",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "F35 normalize.ts jsxName",
    source:
      'import * as Solid from "solid-js";\nexport function App(props: {}) { return <Solid.Switch><div>y</div></Solid.Switch>; }\n',
  },
  {
    construct: "arrow in a non-slot PropValue",
    signature: '<Text title={() => "x"}/>',
    nfToday: "ordinary function-valued component prop",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "F36 normalize.ts propValue fallthrough",
    source:
      'function Child(props: { title: () => string }) { return <div>{props.title()}</div>; }\nexport function App(props: {}) { return <Child title={() => "x"}/>; }\n',
  },
  {
    construct: "Show",
    signature: "<Show when={read} fallback={view}>",
    nfToday: "platform Element Show",
    verdict: "already-admitted",
    chain: "show",
    refusalCode: null,
    closingStage: "—",
    evidence: "control-flow-nf show-basic",
    source:
      'import { Show, createSignal } from "solid-js";\nexport function App(props: {}) { const [v, setV] = createSignal(true); return <Show when={v()} fallback={<div>n</div>}><div>x</div></Show>; }\n',
  },
  {
    construct: "For key=",
    signature: "<For each={read} key={(item) => key}>",
    nfToday: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD — old slot name after the keyed rename",
    verdict: "retired-at-stage-3",
    chain: "none",
    refusalCode: null,
    closingStage: "2a Task 5 dialect (rename key → keyed)",
    evidence: "F53; leaving two spellings alive is the failure",
    source: null,
  },
  {
    construct: "For keyed={fn}",
    signature: "<For each={read} keyed={(item) => key}>",
    nfToday: "platform Element For + keyFn slot (renamed from key)",
    verdict: "already-admitted",
    chain: "for-item",
    refusalCode: null,
    closingStage: "—",
    evidence: "F53 slot rename; cc3/for-keyed",
    source:
      'import { For, createMemo } from "solid-js";\nexport function App(props: {}) { const l = createMemo(() => [1]); return <For each={l()} keyed={(x) => x}>{(x) => <div>{x}</div>}</For>; }\n',
  },
  {
    construct: "For keyed={false}",
    signature: "<For each={read} keyed={false}>",
    nfToday: "BoolLit index form; admitted on every parse since D1 removed the executor gate",
    verdict: "already-admitted",
    chain: "ordinal",
    refusalCode: null,
    closingStage: "2c Task 7 D1 (one client backend; the gate is gone)",
    evidence: "F46 / F52; indexLink is the constructor",
    source:
      'import { For, createMemo } from "solid-js";\nexport function App(props: {}) { const l = createMemo(() => [1]); return <For each={l()} keyed={false}>{(x) => <div>{x}</div>}</For>; }\n',
  },
  {
    construct: "Index",
    signature: "<Index each={read}> (Solid 1.x)",
    nfToday: "deleted upstream — not exported; sits in a /* Not Implemented */ block",
    verdict: "deleted-upstream",
    chain: "none",
    refusalCode: null,
    closingStage: "deleted upstream",
    evidence: "packages/solid-kernel/solid/src/index.ts Not Implemented; F52",
    source: null,
  },
  {
    construct: "Switch",
    signature: "<Switch fallback={view}>",
    nfToday: "ordinary imported Solid control",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "the original construct enumeration omits Switch",
    source:
      'import { Switch, createSignal } from "solid-js";\nexport function App(props: {}) { const [v, setV] = createSignal(1); return <Switch fallback={<div>x</div>}><div>{v()}</div></Switch>; }\n',
  },
  {
    construct: "Match",
    signature: "<Match when={read}>",
    nfToday: "silent Element (F40); no platform contract",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "2b Switch/Match identity (N-way branch; D2 has only t|f)",
    evidence: "F40 silent-success class; same closing stage as Switch",
    source:
      'import { Match, createSignal } from "solid-js";\nexport function App(props: {}) { const [v, setV] = createSignal(true); return <Match when={v()}><div>x</div></Match>; }\n',
  },
  {
    construct: "Dynamic",
    signature: "<Dynamic component={Comp}/>",
    nfToday: "KST_UNRESOLVED_IDENTIFIER unresolved component identifier (not exported at the pin)",
    verdict: "retired-at-stage-3",
    chain: "none",
    refusalCode: null,
    closingStage: "2b Dynamic identity (component identity varies at runtime)",
    evidence: "no Dynamic export in solid/src; site token undefined",
    source: null,
  },
  {
    construct: "Loading",
    signature: "<Loading fallback={view}>",
    nfToday: "ordinary imported Solid control",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "platform contracts are Show|For only",
    source:
      'import { Loading } from "solid-js";\nexport function App(props: {}) { return <Loading fallback={<div>x</div>}><div>y</div></Loading>; }\n',
  },
  {
    construct: "Errored",
    signature: "<Errored fallback={view}>",
    nfToday: "ordinary imported Solid control",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "same JsxElement fallback class as Loading/Switch",
    source:
      'import { Errored } from "solid-js";\nexport function App(props: {}) { return <Errored fallback={<div>x</div>}><div>y</div></Errored>; }\n',
  },
  {
    construct: "Repeat",
    signature: "<Repeat count={n}>",
    nfToday: "silent Element (F40); no platform contract",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "2b Repeat identity (count-keyed instances; 2a admits only For's ordinal/keyed)",
    evidence:
      "F40 silent-success class; function child is KST_INVALID_JSX_ATTRIBUTE_OR_CHILD (not this row's source)",
    source:
      'import { Repeat } from "solid-js";\nexport function App(props: {}) { return <Repeat count={3}><div>x</div></Repeat>; }\n',
  },
  {
    construct: "Reveal",
    signature: "<Reveal>",
    nfToday: "silent Element (F40); no platform contract",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "2b Reveal / Loading order",
    evidence: "F40 silent-success class; named refusal of a 2a chain link",
    source:
      'import { Reveal } from "solid-js";\nexport function App(props: {}) { return <Reveal><div>x</div></Reveal>; }\n',
  },
  {
    construct: "createSignal (component body)",
    signature: "const [v, setV] = createSignal(init)",
    nfToday: "ordinary VarDecl/Call with both binder names",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "2c Task 7 D1 (one client backend; the gate is gone)",
    evidence:
      "was KST_COMPONENT_DECLARATION_FORM_INVALID only when the parse was not told executor:solid",
    source:
      'import { createSignal } from "solid-js";\nexport function C(props: {}) { const [n, setN] = createSignal(0); return <div>{n()}</div>; }\n',
  },
  {
    construct: "createEffect (component body)",
    signature: "createEffect(compute, apply?)",
    nfToday: "ordinary ExprStmt/VarDecl Call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "2c Task 7 D1 (one client backend; the gate is gone)",
    evidence: "once refused (a retired code) only when the parse was not told executor:solid",
    source:
      'import { createEffect } from "solid-js";\nexport function C(props: {}) { createEffect(() => {}); return <div/>; }\n',
  },
  {
    construct: "createRenderEffect",
    signature: "createRenderEffect(fn)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary imported call remains ordinary compiled-client syntax",
    source:
      'import { createRenderEffect } from "solid-js";\nexport function C(props: {}) { createRenderEffect(() => {}); return <div/>; }\n',
  },
  {
    construct: "createOptimistic",
    signature: "createOptimistic(fn)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary imported call remains ordinary compiled-client syntax",
    source:
      'import { createOptimistic } from "solid-js";\nexport function C(props: {}) { const n = createOptimistic(() => 0); return <div>{n()}</div>; }\n',
  },
  {
    construct: "children",
    signature: "children(() => props.children)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary imported call remains ordinary compiled-client syntax",
    source:
      'import { children } from "solid-js";\nexport function C(props: {}) { const c = children(() => props); return <div/>; }\n',
  },
  {
    construct: "createUniqueId",
    signature: "createUniqueId()",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary imported call remains ordinary compiled-client syntax",
    source:
      'import { createUniqueId } from "solid-js";\nexport function C(props: {}) { const id = createUniqueId(); return <div>{id}</div>; }\n',
  },
  {
    construct: "untrack",
    signature: "untrack(fn)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary imported call remains ordinary compiled-client syntax",
    source:
      'import { untrack } from "solid-js";\nexport function C(props: {}) { const n = untrack(() => 1); return <div>{n}</div>; }\n',
  },
  {
    construct: "createContext (component body)",
    signature: "const Ctx = createContext(default)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary compiled-client context construction",
    source:
      'import { createContext } from "solid-js";\nexport function C(props: {}) { const Ctx = createContext(0); return <div/>; }\n',
  },
  {
    construct: "useContext (component body)",
    signature: "useContext(Ctx)",
    nfToday: "ordinary compiled-client syntax",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "implicit query-read classifier no longer claims imported calls",
    source:
      'import { createContext, useContext } from "solid-js";\nconst Ctx = createContext(0);\nexport function C(props: {}) { const v = useContext(Ctx); return <div>{v}</div>; }\n',
  },
  {
    construct: "onCleanup (component body)",
    signature: "onCleanup(fn)",
    nfToday: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary component-body expression statement",
    source:
      'import { onCleanup } from "solid-js";\nexport function C(props: {}) { onCleanup(() => {}); return <div/>; }\n',
  },
  {
    construct: "flush",
    signature: "flush()",
    nfToday: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary component-body expression statement",
    source:
      'import { flush } from "solid-js";\nexport function C(props: {}) { flush(); return <div/>; }\n',
  },
  {
    construct: "createComponent",
    signature: "createComponent(Comp, props)",
    nfToday: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary component-body expression statement",
    source:
      'import { createComponent } from "solid-js";\nfunction Child(props: {}) { return <div/>; }\nexport function C(props: {}) { createComponent(Child, {}); return <div/>; }\n',
  },
  {
    construct: "createStore (component body)",
    signature: "const [s, setS] = createStore(init)",
    nfToday: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "ordinary destructuring VarDecl",
    source:
      'import { createStore } from "solid-js";\nexport function C(props: {}) { const [s, setS] = createStore({ a: 1 }); return <div>{s.a}</div>; }\n',
  },
  {
    construct: "lazy",
    signature: 'const C = lazy(() => import("./x"))',
    nfToday: "KST_UNSUPPORTED_SOURCE_FORM ImportKeyword",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 authenticated import table",
    evidence: "DynamicImport NF kind; native import is rewritten by the client executor",
    source:
      'import { lazy } from "solid-js";\nexport function App(props: {}) { const Comp = lazy(() => import("./child").then((module) => ({ default: module.Child }))); return <Comp/>; }\n',
    additionalSources: [
      {
        path: "app/child.tsx",
        source: "export function Child(props: {}) { return <div>child</div>; }\n",
      },
    ],
    expectedAuthoredImportTargets: ["./child", "solid-js"],
  },
  {
    construct: "Solid action (generator)",
    signature: "action(function* () { yield … })",
    nfToday: "ordinary imported Solid action with a generic FunctionExpr carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence:
      "parity-tail T3/T5A; resolved solid-js import retains the generic FunctionExpr callback",
    source: `import { action } from "solid-js";
export function App(props: {}) {
  const save = action(function* () { yield; return 1; });
  return <div/>;
}
`,
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "signal()",
    signature: "const [n, setN] = createSignal(init)",
    nfToday: "retired; native createSignal is ordinary VarDecl/Call",
    verdict: "retired-at-stage-3",
    chain: "none",
    refusalCode: null,
    closingStage: "2a Task 5 delete-list (replaced by createSignal)",
    evidence: "DECL_KIND_CALLEES.signal",
    source: null,
  },
  {
    construct: "createMemo",
    signature: "const n = createMemo(() => value)",
    nfToday: "ordinary VarDecl/Call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "—",
    evidence: "DECL_KIND_CALLEES.createMemo",
    source:
      'import { createMemo } from "solid-js";\nexport function App(props: {}) { const n = createMemo(() => 1); return <div>{n()}</div>; }\n',
  },
  {
    construct: "effect()",
    signature: "const n = effect(() => { … })",
    nfToday: "retired; native createEffect is ordinary Call",
    verdict: "retired-at-stage-3",
    chain: "none",
    refusalCode: null,
    closingStage: "2a Task 5 delete-list (replaced by two-phase createEffect)",
    evidence: "DECL_KIND_CALLEES.effect",
    source: null,
  },
  {
    construct: "component site",
    signature: "<Comp/> (project-local or imported)",
    nfToday: "Element; site token minted by Task 6",
    verdict: "admitted-at-2a",
    chain: "site",
    refusalCode: null,
    closingStage: "2a Task 6 identity transform",
    evidence: "D2 site link; siteLink()",
    source: null,
  },
  {
    construct: "batch",
    signature: "batch(fn) (Solid 1.x)",
    nfToday: "deleted upstream — not exported; comment says flush",
    verdict: "deleted-upstream",
    chain: "none",
    refusalCode: null,
    closingStage: "deleted upstream",
    evidence: "solid/src/index.ts Not Implemented; Solid 2 export is flush",
    source: null,
  },
  {
    construct: "Suspense",
    signature: "<Suspense> (Solid 1.x)",
    nfToday: "deleted upstream — replaced by Loading",
    verdict: "deleted-upstream",
    chain: "none",
    refusalCode: null,
    closingStage: "deleted upstream",
    evidence: "solid/src/index.ts Not Implemented",
    source: null,
  },
  {
    construct: "ordinary callback ref",
    signature: "ref={(element) => local = element}",
    nfToday: "ordinary Attr with Arrow value",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "production lane keeps callback ref syntax",
    source: `export function App(props: {}) {
  let input: HTMLInputElement;
  return <input ref={(element) => { input = element; }} />;
}\n`,
  },
  {
    construct: "Router component",
    signature: "<Router>…</Router>",
    nfToday: "ordinary imported component and call surface",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "compileRevisionImage bundles the pinned @solidjs/router package",
    source: `import { appRouter as Router } from "./router";
export function App(props: {}) { return <Router/>; }\n`,
    additionalSources: [
      {
        path: "app/router.tsx",
        source: `import { createRouter } from "@solidjs/router";
export const appRouter = createRouter({ routes: [{ path: "/", component: () => "home" }] });\n`,
      },
    ],
  },
  {
    construct: "native timers and sensors",
    signature: "setTimeout / matchMedia / globalThis",
    nfToday: "ordinary compiled-client calls",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 open-client authority",
    evidence: "derived compiled-client-open policy",
    source: `import { onCleanup } from "solid-js";
export function App(props: {}) {
  const timer = setTimeout(() => {}, 1);
  const media = globalThis.matchMedia("(prefers-reduced-motion)");
  onCleanup(() => clearTimeout(timer));
  return <div>{media.matches ? "reduced" : "full"}</div>;
}\n`,
  },
  {
    construct: "signal-backed selection",
    signature: "selected() ? <A/> : <B/>",
    nfToday: "ordinary conditional read in compiled JSX",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "production lane keeps signal-backed selection",
    source: `import { createSignal } from "solid-js";
export function App(props: {}) {
  const [selected, setSelected] = createSignal(true);
  return <div>{selected() ? "a" : "b"}</div>;
}\n`,
  },
  {
    construct: "literal dynamic import",
    signature: 'import("solid-js")',
    nfToday: "DynamicImport with literal admitted-table selector",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 authenticated import table",
    evidence: "specifier rewrite removes native import syntax",
    source: `import { createSignal } from "solid-js";
export function App(props: {}) {
  const load = () => import("solid-js");
  return <div onClick={load}>load</div>;
}\n`,
  },
  {
    construct: "computed admitted dynamic import",
    signature: "import(choice())",
    nfToday: "DynamicImport with runtime exact-table selector",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3/Task 4 authenticated import table",
    evidence: "compiler emits only the importer's compile-known admitted targets",
    source: `import { Ref } from "@solid-primitives/refs";
import { createSignal } from "solid-js";
export function App(props: { ecosystem: boolean }) {
  const load = () => import(props.ecosystem ? "@solid-primitives/refs" : "solid-js");
  return <div onClick={load}>load</div>;
}\n`,
    expectedAuthoredImportTargets: ["@solid-primitives/refs", "solid-js"],
  },
  {
    construct: "ordinary function expression",
    signature: "const f = function () { return 1 }",
    nfToday: "generic ordinary FunctionExpr carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; FunctionExpr carrier",
    source: `export function App(props: {}) {
  const f = function () { return 1; };
  return <div>{f()}</div>;
}
`,
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "generator function expression",
    signature: "const f = function* () { yield 1 }",
    nfToday: "generic generator FunctionExpr carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; generator FunctionExpr carrier",
    source: `export function App(props: {}) {
  const f = function* () { yield 1; };
  return <div/>;
}
`,
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "async arrow",
    signature: "const f = async () => 1",
    nfToday: "generic async Arrow carrier under a const VarDecl",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; module-scope async Arrow carrier (stays an Arrow)",
    source: `const f = async () => 1;
export function App(props: {}) { return <div/>; }
`,
    expectedGenericKinds: ["Arrow"],
  },
  {
    construct: "async function expression",
    signature: "const f = async function () { return 1 }",
    nfToday: "generic async FunctionExpr carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; async FunctionExpr carrier",
    source: `export function App(props: {}) {
  const f = async function () { return 1; };
  return <div/>;
}
`,
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "async generator function expression",
    signature: "const f = async function* () { yield 1 }",
    nfToday: "generic async-generator FunctionExpr carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; async-generator FunctionExpr carrier",
    source: `export function App(props: {}) {
  const f = async function* () { yield 1; };
  return <div/>;
}
`,
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "async function declaration",
    signature: "async function load() { return 1 }",
    nfToday: "generic async FuncDecl carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; async FuncDecl marker",
    source: `async function load() { return 1; }
export function App(props: {}) { return <div/>; }
`,
    expectedGenericKinds: ["FuncDecl"],
  },
  {
    construct: "async generator declaration",
    signature: "async function* stream() { yield 1 }",
    nfToday: "generic async-generator FuncDecl carrier",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T0A; async-generator FuncDecl marker",
    source: `async function* stream() { yield 1; }
export function App(props: {}) { return <div/>; }
`,
    expectedGenericKinds: ["FuncDecl"],
  },
  {
    construct: "createMemo async arrow",
    signature: "createMemo(async () => 1)",
    nfToday: "generic async Arrow callback carrier inside an ordinary createMemo call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; imported createMemo retains the generic async Arrow callback",
    source:
      'import { createMemo } from "solid-js";\nexport function App(props: {}) { const n = createMemo(async () => 1); return <div/>; }\n',
    expectedGenericKinds: ["Arrow"],
  },
  {
    construct: "createMemo async generator",
    signature: "createMemo(async function* () { yield 1 })",
    nfToday:
      "generic async-generator FunctionExpr callback carrier inside an ordinary createMemo call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence:
      "parity-tail T3/T5A; imported createMemo retains the generic async-generator FunctionExpr callback",
    source:
      'import { createMemo } from "solid-js";\nexport function App(props: {}) { const n = createMemo(async function* () { yield 1; }); return <div/>; }\n',
    expectedGenericKinds: ["FunctionExpr"],
  },
  {
    construct: "named async generator with for await",
    signature: "async function* stream() { for await (const value of values()) yield value }",
    nfToday: "generic async-generator FuncDecl with a ForOf await marker",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; named async-generator and for-await carriers",
    source: `async function* values() { yield 1; }
async function* stream() {
  for await (const value of values()) yield value;
}
export function App(props: {}) { return <div/>; }
`,
    expectedGenericKinds: ["FuncDecl", "ForOf"],
  },
  {
    construct: "for await",
    signature: "for await (const value of values) { … }",
    nfToday: "generic ForOf carrier with its await marker",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; ForOf await marker",
    source: `export async function stream(values: AsyncIterable<number>) {
  "use server";
  for await (const value of values) { void value; }
}
export function App(props: {}) { return <div/>; }
`,
    expectedGenericKinds: ["FuncDecl", "ForOf"],
  },
  {
    construct: "switch statement",
    signature: "switch (n) { case 1: … default: … }",
    nfToday: "SwitchStmt with ordered SwitchClause children",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T3 source round-trip",
    evidence: "parity-tail T3; SwitchStmt canonical source round-trip",
    source: `export function App(props: {}) {
  let label = "x";
  switch (1) {
    case 1:
      label = "one";
      break;
    default:
      label = "other";
  }
  return <div>{label}</div>;
}
`,
    expectedGenericKinds: ["SwitchStmt"],
  },
  {
    construct: "optional member",
    signature: "obj?.a",
    nfToday: "generic OptionalChain with a ChainMember segment",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; optional ChainMember",
    source: `export function App(props: {}) {
  const obj: { a?: number } = {};
  return <div>{obj?.a}</div>;
}
`,
    expectedGenericKinds: ["OptionalChain"],
  },
  {
    construct: "optional index",
    signature: "obj?.[key]",
    nfToday: "generic OptionalChain with a ChainIndex segment",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; optional ChainIndex",
    source: `export function App(props: {}) {
  const obj: { [k: string]: number } | null = null;
  const key = "a";
  return <div>{obj?.[key]}</div>;
}
`,
    expectedGenericKinds: ["OptionalChain"],
  },
  {
    construct: "optional call",
    signature: "fn?.()",
    nfToday: "generic OptionalChain with a ChainCall segment",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; optional ChainCall",
    source: `export function App(props: {}) {
  const fn: (() => number) | undefined = undefined;
  return <div>{fn?.()}</div>;
}
`,
    expectedGenericKinds: ["OptionalChain"],
  },
  {
    construct: "grouped optional chain",
    signature: "(obj?.a).b",
    nfToday: "generic Member around a terminated OptionalChain",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "parity-tail T5A immediate conformance",
    evidence: "parity-tail T3/T5A; terminated optional-chain grouping counterexample",
    source: `export function App(props: {}) {
  const obj: { a?: { b: number } } = {};
  return <div>{(obj?.a).b}</div>;
}
`,
    expectedGenericKinds: ["Member", "OptionalChain"],
  },
  {
    construct: "createOptimisticStore",
    signature: "createOptimisticStore(init)",
    nfToday: "ordinary imported Solid call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "parity-tail T1A; ordinary aliased import; already-admitted callbacks",
    source:
      'import { createOptimisticStore as optimisticStore } from "solid-js";\nexport function C(props: {}) { const [s, setS] = optimisticStore({ a: 1 }); return <div>{s.a}</div>; }\n',
  },
  {
    construct: "createProjection",
    signature: "createProjection(fn, seed)",
    nfToday: "ordinary imported Solid call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "parity-tail T1A; ordinary aliased import; already-admitted callbacks",
    source:
      'import { createProjection as projectedStore } from "solid-js";\nexport function C(props: {}) { const s = projectedStore((draft) => { draft; }, { a: 1 }); return <div>{s.a}</div>; }\n',
  },
  {
    construct: "createErrorBoundary",
    signature: "createErrorBoundary(fn, fallback)",
    nfToday: "ordinary imported Solid call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "parity-tail T1A; ordinary aliased import; already-admitted callbacks",
    source:
      'import { createErrorBoundary as errorBoundary } from "solid-js";\nexport function C(props: {}) { const view = errorBoundary(() => 1, (_err, _reset) => 0); return <div>{view()}</div>; }\n',
  },
  {
    construct: "createLoadingBoundary",
    signature: "createLoadingBoundary(fn, fallback)",
    nfToday: "ordinary imported Solid call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "parity-tail T1A; ordinary aliased import; already-admitted callbacks",
    source:
      'import { createLoadingBoundary as loadingBoundary } from "solid-js";\nexport function C(props: {}) { const view = loadingBoundary(() => 1, () => 0); return <div>{view()}</div>; }\n',
  },
  {
    construct: "createRevealOrder",
    signature: "createRevealOrder(fn)",
    nfToday: "ordinary imported Solid call",
    verdict: "already-admitted",
    chain: "none",
    refusalCode: null,
    closingStage: "Stage 3 ordinary Solid corpus",
    evidence: "parity-tail T1A; ordinary aliased import; already-admitted callbacks",
    source:
      'import { createRevealOrder as revealOrder } from "solid-js";\nexport function C(props: {}) { const view = revealOrder(() => 1); return <div>{view}</div>; }\n',
  },
];

const PERMANENT_EXCEPTION_MATRIX = [
  { construct: "var declaration", source: "var x = 1;\n", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  { construct: "debugger statement", source: "debugger;\n", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  {
    construct: "with statement",
    source: "with (scope) { value; }\n",
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  },
] as const;

/** Baseline evidence for the Solid compiler parity cases. These are
 * deliberately inline fixtures: the baseline must remain reproducible without
 * depending on the historical prototype commit. */
const GATE_A_CASES = [
  {
    name: "H1 inline native DOM handler",
    source: `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  props.subscribe(() => draft());
  return <input onInput={event => setDraft(event.currentTarget.value)} />;
}
`,
    code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
    detail:
      "bind-position arrow must use the compatible inline form: zero parameters, or one bare required parameter annotated with the exact primitive string keyword",
    repair: { id: "name-this-handler" },
  },
  {
    name: "H2 component-local named native DOM handler",
    source: `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  function edit(event: { currentTarget: { value: string } }) {
    setDraft(event.currentTarget.value);
  }
  props.subscribe(() => draft());
  return <input onInput={edit} />;
}
`,
    code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    detail:
      "a component body function is a handler and takes zero parameters, or one bare required parameter annotated with the exact primitive string keyword",
    repair: { id: "use-component-body" },
  },
  {
    name: "H3 destructured native DOM handler",
    source: `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  props.subscribe(() => draft());
  return <input onInput={({ currentTarget }) => setDraft(currentTarget.value)} />;
}
`,
    code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
    detail:
      "bind-position arrow must use the compatible inline form: zero parameters, or one bare required parameter annotated with the exact primitive string keyword",
    repair: { id: "name-this-handler" },
  },
] as const;

const GATE_A_CONTROLS = [
  {
    name: "W1 nested prop member write",
    source: `export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  props.raw.text = "lost draft";
  return <div>{props.raw.text}</div>;
}
`,
  },
  {
    name: "S1 direct getter call argument completed by Task 2",
    source: `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  props.subscribe(draft);
  return <div>{draft()}</div>;
}
`,
  },
  {
    name: "S2 getter returned from local function",
    source: `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const [draft, setDraft] = createSignal("");
  function expose() { return draft; }
  props.subscribe(expose());
  return <div>{draft()}</div>;
}
`,
  },
  {
    name: "W2 literal bracket nested prop member write",
    source: `export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  props.raw["text"] = "lost draft";
  return <div>{props.raw.text}</div>;
}
`,
  },
  {
    name: "W3 local alias nested prop member write",
    source: `export function App(props: { subscribe: (read: () => string) => () => void; raw: { text: string } }) {
  const alias = props.raw;
  alias.text = "lost draft";
  return <div>{props.raw.text}</div>;
}
`,
  },
] as const;

const GATE_A_HISTORICAL_HELPER_WRAPPER = `import { createSignal } from "solid-js";
function inputHandler(write: (value: string) => void) {
  return (event: { currentTarget: { value: string } }) => write(event.currentTarget.value);
}
export function App(props: { subscribe: (read: () => string) => () => void }) {
  const [draft, setDraft] = createSignal("");
  const edit = inputHandler((text: string) => setDraft(text));
  props.subscribe(() => draft());
  return <input onInput={edit} />;
}
`;

/** Opening evidence for the handler, JSON-serialization and For families.
 * Independently reproduced with normalizeSource; case IDs and
 * first-diagnostic envelopes are the current temporary baselines. */
const GATE_B_CASES = [
  {
    name: "H4 inline async native DOM handler",
    source: `export function App(props: {}) {
  return <button onClick={async () => { await Promise.resolve(); }} />;
}
`,
    code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED",
    detail:
      "bind-position arrow must use the compatible inline form: zero parameters, or one bare required parameter annotated with the exact primitive string keyword",
    fault: "user",
    repair: { id: "name-this-handler" },
  },
  {
    name: "H5 component-local async native DOM handler",
    source: `export function App(props: {}) {
  async function click() { await Promise.resolve(); }
  return <button onClick={click} />;
}
`,
    code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    detail: "a component body function is not async and is not exported",
    fault: "user",
    repair: { id: "use-component-body" },
  },
  {
    name: "F1 For template string result",
    source: `import { For, createSignal } from "solid-js";
export function App(props: {}) {
  const [rows, setRows] = createSignal([{ title: "a" }]);
  return <For each={rows()}>{row => row.title}</For>;
}
`,
    code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    detail: "a template arrow body must be a single JSX element or fragment",
    fault: "user",
    repair: undefined,
  },
  {
    name: "F2 For each from createLoadingBoundary",
    source: `import { For, createLoadingBoundary } from "solid-js";
export function App(props: {}) {
  const visible = createLoadingBoundary(
    () => [{ title: "a" }],
    () => [{ title: "loading" }],
  );
  return <For each={visible()}>{(row) => <div>{row.title}</div>}</For>;
}
`,
    code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    detail:
      'platform read slot each requires a readable declaration (signal or createMemo); "visible" is a variable',
    fault: "user",
    repair: undefined,
  },
] as const;

const TASK_1_HANDLER_CASES = [...GATE_A_CASES.slice(0, 3), ...GATE_B_CASES.slice(0, 2)] as const;

const GATE_B_CONTROLS = [
  {
    name: "H4 sync zero-parameter inline handler",
    source: `export function App(props: {}) {
  return <button onClick={() => {}} />;
}
`,
  },
  {
    name: "H5 sync component-local named handler",
    source: `export function App(props: {}) {
  function click() {}
  return <button onClick={click} />;
}
`,
  },
  {
    name: "H5 top-level async handler bound as onClick",
    source: `async function click() { await Promise.resolve(); }
export function App(props: {}) {
  return <button onClick={click} />;
}
`,
  },
  {
    name: "G1 JSON.stringify of a local memo",
    source: `import { createMemo } from "solid-js";
export function App(props: {}) {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{JSON.stringify(rows())}</main>;
}
`,
  },
  {
    name: "G1 JSON.stringify inside createMemo",
    source: `import { createMemo } from "solid-js";
export function App(props: {}) {
  const rows = createMemo(() => [{ title: "a" }]);
  const text = createMemo(() => JSON.stringify(rows()));
  return <main>{text()}</main>;
}
`,
  },
  {
    name: "G1 lexical JSON shadow",
    source: `import { createMemo } from "solid-js";
export function App(props: {}) {
  const JSON = { stringify: (value: unknown) => String(value) };
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{JSON.stringify(rows())}</main>;
}
`,
  },
  {
    name: "F1 For template JSX wrapper",
    source: `import { For, createSignal } from "solid-js";
export function App(props: {}) {
  const [rows, setRows] = createSignal([{ title: "a" }]);
  return <For each={rows()}>{row => <div>{row.title}</div>}</For>;
}
`,
  },
  {
    name: "F2 For each from createMemo",
    source: `import { For, createMemo } from "solid-js";
export function App(props: {}) {
  const visible = createMemo(() => [{ title: "a" }]);
  return <For each={visible()}>{(row) => <div>{row.title}</div>}</For>;
}
`,
  },
  {
    name: "F2 For each from createMemo keyed={false}",
    source: `import { For, createMemo } from "solid-js";
export function App(props: {}) {
  const visible = createMemo(() => [{ title: "a" }]);
  return <For each={visible()} keyed={false}>{(row) => <div>{row().title}</div>}</For>;
}
`,
  },
  {
    name: "F2 For each from createMemo keyed function",
    source: `import { For, createMemo } from "solid-js";
export function App(props: {}) {
  const visible = createMemo(() => [{ title: "a" }]);
  return <For each={visible()} keyed={(row) => row.title}>{(row) => <div>{row().title}</div>}</For>;
}
`,
  },
] as const;

const GATE_B_FOR_DTS_CASES = [
  {
    name: "F2 keyed=false generated declaration blocker",
    source: GATE_B_CONTROLS.find((row) => row.name === "F2 For each from createMemo keyed={false}")!
      .source,
    codes: [2322, 2349],
    firstDetail: "Property 'keyed' does not exist",
    laterDetail: "has no call signatures",
  },
  {
    name: "F2 key-function generated declaration blocker",
    source: GATE_B_CONTROLS.find(
      (row) => row.name === "F2 For each from createMemo keyed function",
    )!.source,
    codes: [2322, 7006, 2349],
    firstDetail: "Property 'keyed' does not exist",
    laterDetail: "Parameter 'row' implicitly has an 'any' type",
  },
] as const;
const GATE_B_REMAINING_REFUSALS = GATE_B_CASES.filter(
  ({ name }) =>
    !name.startsWith("H4 ") &&
    !name.startsWith("H5 ") &&
    !name.startsWith("F1 ") &&
    !name.startsWith("F2 "),
);
const GATE_B_FOR_PARITY_CASES = GATE_B_CASES.filter(
  ({ name }) => name.startsWith("F1 ") || name.startsWith("F2 "),
);

const CENSUS_IMAGE = asReleaseImageId(`b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

const ADMITTED = CENSUS.filter((r) => r.verdict === "already-admitted");
const ADMITTED_LINKS = CENSUS.filter(
  (r) => (r.verdict === "admitted-at-2a" || r.verdict === "already-admitted") && r.chain !== "none",
);
// `For keyed={fn}` is NOT here: the `key` -> `keyed` rename landed, so the
// arrow form is `already-admitted` today rather than admitted-at-2a. Its row still
// carries `chain: "for-item"`; it is just no longer in this window's set.
// `For keyed={false}` LEFT this set when the project executor was removed, so
// the BoolLit index form is admitted on every parse and the row is
// `already-admitted`. Its `ordinal` chain link is unchanged and is still pinned
// through ADMITTED_LINKS below.
const ADMITTED_AT_2A_CHAIN: Readonly<Record<string, ChainKind>> = {
  "component site": "site",
};
const PANEL_OWED = [
  "Match",
  "Repeat",
  "Reveal",
  "Errored",
  "createRenderEffect",
  "createOptimistic",
  "children",
  "createUniqueId",
  "untrack",
  "flush",
  "createComponent",
] as const;

const PARITY_TAIL_EXPORTS = [
  "createOptimisticStore",
  "createProjection",
  "createErrorBoundary",
  "createLoadingBoundary",
  "createRevealOrder",
] as const;

const PARITY_TAIL_EXPORT_ALIASES = {
  createOptimisticStore: "optimisticStore",
  createProjection: "projectedStore",
  createErrorBoundary: "errorBoundary",
  createLoadingBoundary: "loadingBoundary",
  createRevealOrder: "revealOrder",
} as const satisfies Record<(typeof PARITY_TAIL_EXPORTS)[number], string>;

function moduleSurface(code: string): {
  readonly exports: ReadonlySet<string>;
  readonly imports: readonly Readonly<{ imported: string; local: string; specifier: string }>[];
} {
  const source = ts.createSourceFile(
    "published.js",
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const exports = new Set<string>();
  const imports: Array<{ imported: string; local: string; specifier: string }> = [];
  for (const statement of source.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause !== undefined &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) exports.add(element.name.text);
    }
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      for (const element of statement.importClause.namedBindings.elements) {
        imports.push({
          imported: (element.propertyName ?? element.name).text,
          local: element.name.text,
          specifier: statement.moduleSpecifier.text,
        });
      }
    }
  }
  return { exports, imports };
}

async function caught(source: string): Promise<NormalizeError | null> {
  return normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => null,
    (e: unknown) => e as NormalizeError,
  );
}

function containsKind(node: NormNode, kind: string): boolean {
  return node.kind === kind || node.children.some((child) => containsKind(child, kind));
}

const NORMALIZATION_OPTIONS = { admitsVehicleSpecifier: () => true };

describe("construct census against normalize.ts today", () => {
  test("opening rosters retain exact case and control membership", () => {
    expect(GATE_B_CASES).toHaveLength(4);
    expect(GATE_B_CASES.map(({ name }) => name)).toEqual([
      "H4 inline async native DOM handler",
      "H5 component-local async native DOM handler",
      "F1 For template string result",
      "F2 For each from createLoadingBoundary",
    ]);
    expect(new Set(GATE_B_CASES.map(({ name }) => name)).size).toBe(4);

    expect(GATE_B_CONTROLS).toHaveLength(10);
    expect(GATE_B_CONTROLS.map(({ name }) => name)).toEqual([
      "H4 sync zero-parameter inline handler",
      "H5 sync component-local named handler",
      "H5 top-level async handler bound as onClick",
      "G1 JSON.stringify of a local memo",
      "G1 JSON.stringify inside createMemo",
      "G1 lexical JSON shadow",
      "F1 For template JSX wrapper",
      "F2 For each from createMemo",
      "F2 For each from createMemo keyed={false}",
      "F2 For each from createMemo keyed function",
    ]);
    expect(new Set(GATE_B_CONTROLS.map(({ name }) => name)).size).toBe(10);
  });

  test.each(GATE_A_CONTROLS)(
    "baseline control: $name normalizes and parse(print(g)) round-trips",
    async ({ source }) => {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const reparsed = await normalizeSource(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(deepEqualNode(g, reparsed)).toBe(true);
    },
  );

  test("baseline control: historical helper/wrapper normalizes and round-trips", async () => {
    const g = await normalizeSource(GATE_A_HISTORICAL_HELPER_WRAPPER, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const reparsed = await normalizeSource(
      printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(g, reparsed)).toBe(true);
  });

  test.each(GATE_B_REMAINING_REFUSALS)(
    "opening refusal: $name reproduces the current diagnostic contract",
    async ({ source, code, detail, fault, repair }) => {
      const err = await caught(source);
      expect(err).toBeInstanceOf(NormalizeError);
      expect(err?.code).toBe(code);
      expect(err?.detail).toBe(detail);
      expect(err?.fault).toBe(fault);
      expect(err?.repair).toEqual(repair);
    },
  );

  test.each(TASK_1_HANDLER_CASES)(
    "handler admission: $name normalizes and parse(print(g)) round-trips",
    async ({ source }) => {
      const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      });
      const printed = printProject(project);
      const reparsed = await normalizeProjectModules(
        printed.map(({ path, text }) => ({ path, source: text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
      );
      expect(deepEqualNode(project.files[0]!.nf, reparsed.files[0]!.nf)).toBe(true);
    },
  );

  test("the native DOM handler cases pass one installed-client typecheck without synthesized any", async () => {
    const sources = TASK_1_HANDLER_CASES.map(({ source }, index) => ({
      path: `app/h${index + 1}.tsx`,
      source: source.replace("function App", `function AppH${index + 1}`),
    }));
    const project = await normalizeProjectModules(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const diagnostics = typecheckProjectFiles(
      printProject(project),
      emitProjectDialectDts({ topicNames: ["storage"] }),
      "karst-task-1-handlers-dts-",
      { jsxImportSource: "@solidjs/web" },
    );
    expect(
      diagnostics.map(({ code, messageText }) => ({
        code,
        detail: ts.flattenDiagnosticMessageText(messageText, "\n"),
      })),
    ).toEqual([]);
  }, 30_000);

  test("handler admission keeps native event payload typing separate from structural handler shape", async () => {
    const source = `import { createSignal } from "solid-js";
export function App(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <input onInput={(value: string) => setDraft(value)} />;
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const diagnostics = typecheckProjectFiles(
      printProject(project),
      emitProjectDialectDts({ topicNames: ["storage"] }),
      "karst-task-1-native-payload-dts-",
      { jsxImportSource: "@solidjs/web" },
    );
    expect(
      diagnostics.some(
        ({ code, messageText }) =>
          code === 2322 &&
          ts.flattenDiagnosticMessageText(messageText, "\n").includes("EventHandlerUnion"),
      ),
    ).toBe(true);
  }, 20_000);

  test.each(GATE_B_FOR_PARITY_CASES)(
    "compiler parity: $name normalizes and round-trips",
    async ({ source }) => {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const reparsed = await normalizeSource(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(deepEqualNode(g, reparsed)).toBe(true);
    },
  );
  test.each(GATE_B_CONTROLS)(
    "opening control: $name normalizes and parse(print(g)) round-trips",
    async ({ source }) => {
      const sources = [{ path: "app/main.tsx", source }];
      const project = await normalizeProjectModules(sources, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      });
      const g = project.files.find((file) => file.path === "app/main.tsx")!.nf;
      const printed = printProject(project);
      const reparsedProject = await normalizeProjectModules(
        printed.map(({ path, text }) => ({ path, source: text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
      );
      const reparsed = reparsedProject.files.find((file) => file.path === "app/main.tsx")!.nf;
      expect(deepEqualNode(g, reparsed)).toBe(true);
    },
  );

  test.each(GATE_B_FOR_DTS_CASES)(
    "compiler parity: $name passes installed Solid typechecking",
    async ({ source }) => {
      const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      });
      const printed = printProject(project);
      const dts = emitProjectDialectDts({ topicNames: ["storage"] });

      const diagnostics = typecheckProjectFiles(printed, dts, "karst-gate-b-for-dts-", {
        jsxImportSource: "@solidjs/web",
      });
      expect(diagnostics).toEqual([]);
    },
    20_000,
  );

  test("Installed For types admits RC5 structural object elements", async () => {
    // Auto-repair defaults off, so the fixture imports For explicitly.
    const source =
      'import { For } from "solid-js";\nconst root = <For each={["a"]}>{(item) => ({ item })}</For>;';
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    expect(
      typecheckProjectFiles(
        printProject(project),
        emitProjectDialectDts({ topicNames: ["storage"] }),
        "karst-gate-b-for-object-result-",
        { jsxImportSource: "@solidjs/web" },
      ),
    ).toEqual([]);
  }, 20_000);

  test("Installed For types rejects non-array each, wrong item mode use, and callable results", async () => {
    // One module per refusal in one project, so one program checks all of them.
    const negatives = {
      "app/non-array-each.tsx":
        'import { For } from "solid-js";\nconst root = <For each={1}>{(item) => item}</For>;',
      "app/default-item-called.tsx":
        'import { For } from "solid-js";\nconst root = <For each={["a"]}>{(item) => item()}</For>;',
      "app/index-item-as-value.tsx":
        'import { For } from "solid-js";\nconst root = <For each={["a"]} keyed={false}>{(item) => item.toUpperCase()}</For>;',
      "app/callable-result.tsx":
        'import { For } from "solid-js";\nconst root = <For each={["a"]}>{(item) => () => item}</For>;',
    };
    const project = await normalizeProjectModules(
      Object.entries(negatives).map(([path, source]) => ({ path, source })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const diagnostics = typecheckProjectFiles(
      printProject(project),
      emitProjectDialectDts({ topicNames: ["storage"] }),
      "karst-gate-b-for-negative-",
      { jsxImportSource: "@solidjs/web" },
    );
    for (const path of Object.keys(negatives)) {
      expect(
        diagnostics.filter((d) => d.file?.fileName.endsWith(`/${path}`) === true).length,
        path,
      ).toBeGreaterThan(0);
    }
    expect(
      diagnostics.filter(
        (d) =>
          !Object.keys(negatives).some((path) => d.file?.fileName.endsWith(`/${path}`) === true),
      ),
    ).toEqual([]);
  }, 20_000);
  test("JSON.stringify(rows()) stays an ordinary call, not a capture or constant", async () => {
    const source = GATE_B_CONTROLS.find(
      ({ name }) => name === "G1 JSON.stringify of a local memo",
    )!.source;
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("JSON.stringify(rows())");
    expect(printed).not.toContain("__pc_");
    expect(printed).not.toMatch(/stringify\(\s*\[\{\s*title:\s*"a"\s*\}\]\s*\)/);
  });

  test("child-position unknown names keep typed KST_UNRESOLVED_IDENTIFIER with child wording", async () => {
    const err = await caught(`import { createMemo } from "solid-js";
export function App(props: {}) {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{NotAGlobal.stringify(rows())}</main>;
}
`);
    expect(err).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      fault: "user",
      detail: "unresolved element child identifier NotAGlobal",
      repair: { id: "declare-element-reference", params: { name: "NotAGlobal" } },
    });
  });

  test("attribute-position unknown names keep the attribute wording", async () => {
    const err = await caught(`export function App(props: {}) {
  return <div title={missing} />;
}
`);
    expect(err).toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      fault: "user",
      detail: "unresolved element attribute identifier missing",
      repair: { id: "declare-element-reference", params: { name: "missing" } },
    });
  });

  test("admits another pinned built-in besides JSON", async () => {
    const source = `import { createMemo } from "solid-js";
export function App(props: {}) {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{Object.keys(rows())}</main>;
}
`;
    const sources = [{ path: "app/main.tsx", source }];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const g = project.files.find((file) => file.path === "app/main.tsx")!.nf;
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "app/main.tsx")!.text).toContain(
      "Object.keys(rows())",
    );
    const reparsedProject = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    const reparsed = reparsedProject.files.find((file) => file.path === "app/main.tsx")!.nf;
    expect(deepEqualNode(g, reparsed)).toBe(true);
  });

  test("a direct getter call argument stays the original Ident", async () => {
    const source = GATE_A_CONTROLS.find(
      ({ name }) => name === "S1 direct getter call argument completed by Task 2",
    )!.source;
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("props.subscribe(draft);");
    expect(printed).not.toContain("props.subscribe(draft());");
    expect(printed).not.toContain("props.subscribe(() => draft());");
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(graph, reparsed)).toBe(true);
  });

  test("ordinary setter identities may be passed as direct arguments", async () => {
    const source = `import { createSignal } from "solid-js";
export function App(props: { subscribe: (read: () => string) => () => void }) {
  const [draft, setDraft] = createSignal("");
  props.subscribe(setDraft);
  return <div>{draft()}</div>;
}
`;
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "props.subscribe(setDraft)",
    );
  });

  const S2_SUBSCRIBE_PROPS =
    "props: { subscribe: (read: () => string) => () => void; raw: { text: string } }";

  const s2Component = (body: string): string =>
    `import { createSignal } from "solid-js";\nexport function App(${S2_SUBSCRIBE_PROPS}) {\n${body}\n}\n`;

  const findKinds = (
    node: NormNode,
    kind: string,
    pred?: (candidate: NormNode) => boolean,
  ): NormNode[] => {
    const found: NormNode[] = [];
    const walk = (current: NormNode): void => {
      if (current.kind === kind && (pred === undefined || pred(current))) found.push(current);
      for (const child of current.children) walk(child);
    };
    walk(node);
    return found;
  };

  const exposeDecl = (graph: NormNode, componentName = "App"): NormNode => {
    const component = graph.children.find(
      (child) => child.kind === "ComponentDecl" && child.atoms[0] === componentName,
    );
    expect(component, componentName).toBeDefined();
    const decl = componentParts(component!).block.children.find(
      (child) => child.kind === "FuncDecl" && child.atoms[0] === "expose",
    );
    expect(decl, `${componentName}.expose`).toBeDefined();
    return decl!;
  };

  test("returned getter: keeps FuncDecl/Return[Ident]/Call and parse(print(g)) ≅ g", async () => {
    const source = GATE_A_CONTROLS.find(
      ({ name }) => name === "S2 getter returned from local function",
    )!.source;
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("function expose()");
    expect(printed).toContain("return draft;");
    expect(printed).not.toContain("return draft();");
    expect(printed).toContain("props.subscribe(expose());");
    expect(printed).not.toContain("props.subscribe(draft);");
    expect(printed).not.toContain("props.subscribe(draft());");
    expect(printed).not.toContain("props.subscribe(() => draft());");
    const expose = exposeDecl(graph);
    const returned = findKinds(expose, "Return");
    expect(returned).toHaveLength(1);
    expect(returned[0]!.children[0]).toMatchObject({ kind: "Ident", atoms: ["draft"] });
    const subscribe = findKinds(
      graph,
      "Call",
      (node) =>
        (node.children[0]?.kind === "Member" || node.children[0]?.kind === "PropRead") &&
        (node.children[0].atoms[0] === "subscribe" || node.children[0].atoms.includes("subscribe")),
    );
    expect(subscribe.length).toBeGreaterThan(0);
    expect(subscribe[0]!.children[2]).toMatchObject({ kind: "Call" });
    expect(subscribe[0]!.children[2]!.children[0]).toMatchObject({
      kind: "Ident",
      atoms: ["expose"],
    });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(graph, reparsed)).toBe(true);
  });

  test("returned getter: named-arrow spelling stays an arrow and keeps the getter return", async () => {
    // A const arrow stays `VarDecl(Ident, Arrow)` and prints as authored.
    const spellings = [
      { line: "  const expose = () => draft;", block: false },
      { line: "  const expose = () => { return draft; };", block: true },
    ] as const;
    for (const { line, block } of spellings) {
      const source = s2Component(`  const [draft, setDraft] = createSignal("");
${line}
  props.subscribe(expose());
  return <div>{draft()}</div>;`);
      const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed, line).not.toContain("function expose");
      expect(printed, line).toContain(
        block ? "const expose = () => {" : "const expose = () => draft;",
      );
      if (block) expect(printed, line).toContain("return draft;");
      expect(printed, line).toContain("props.subscribe(expose());");
      const component = graph.children.find(
        (child) => child.kind === "ComponentDecl" && child.atoms[0] === "App",
      )!;
      const decl = componentParts(component).block.children.find(
        (child) => child.kind === "VarDecl" && child.children[0]?.atoms[0] === "expose",
      );
      expect(decl, line).toBeDefined();
      expect(decl!.children[0], line).toMatchObject({ kind: "Ident", atoms: ["expose"] });
      const arrow = decl!.children.find((child) => child.kind === "Arrow")!;
      expect(arrow, line).toBeDefined();
      expect(containsKind(graph, "FuncDecl"), line).toBe(false);
      const returned = block
        ? findKinds(arrow, "Return")[0]!.children[0]
        : arrow.children.find((child) => child.kind === "Ident");
      expect(returned, line).toMatchObject({ kind: "Ident", atoms: ["draft"] });
      expect(
        deepEqualNode(
          graph,
          await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        ),
        line,
      ).toBe(true);
    }
  });

  test("returned getter: preserves getter identity through alias, local receipt, and repeated calls", async () => {
    const source = s2Component(`  const [draft, setDraft] = createSignal("");
  const getter = draft;
  function expose() { return getter; }
  const received = expose();
  const again = expose();
  props.subscribe(expose());
  props.subscribe(received);
  props.subscribe(again);
  return <div>{draft()}</div>;`);
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("return getter;");
    expect(printed).toContain("const received = expose();");
    expect(printed).toContain("const again = expose();");
    expect(printed).toContain("props.subscribe(expose());");
    expect(printed).toContain("props.subscribe(received);");
    expect(printed).toContain("props.subscribe(again);");
    expect(printed).not.toContain("props.subscribe(expose()());");
    expect(printed).not.toContain("return getter();");
    expect(
      deepEqualNode(
        graph,
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ),
    ).toBe(true);
  });

  test("returned getter: admits immediate and later invocation of the returned getter", async () => {
    const source = s2Component(`  const [draft, setDraft] = createSignal("");
  function expose() { return draft; }
  expose()();
  const later = expose();
  later();
  props.subscribe(expose());
  return <div>{draft()}</div>;`);
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("expose()();");
    expect(printed).toContain("const later = expose();");
    expect(printed).toContain("later();");
    expect(printed).toContain("props.subscribe(expose());");
    expect(
      deepEqualNode(
        graph,
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ),
    ).toBe(true);
  });

  test("returned getter: two component declarations keep separate expose/draft structure", async () => {
    const source = `import { createSignal } from "solid-js";
export function First(${S2_SUBSCRIBE_PROPS}) {
  const [draft, setDraft] = createSignal("a");
  function expose() { return draft; }
  props.subscribe(expose());
  return <div>{draft()}</div>;
}
export function Second(${S2_SUBSCRIBE_PROPS}) {
  const [draft, setDraft] = createSignal("b");
  function expose() { return draft; }
  props.subscribe(expose());
  return <div>{draft()}</div>;
}
`;
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const first = graph.children.find(
      (child) => child.kind === "ComponentDecl" && child.atoms[0] === "First",
    )!;
    const second = graph.children.find(
      (child) => child.kind === "ComponentDecl" && child.atoms[0] === "Second",
    )!;
    expect(first).not.toBe(second);
    const firstSignal = componentParts(first).block.children.find(
      (child) => child.kind === "VarDecl" && child.children[0]?.children[0]?.atoms[0] === "draft",
    );
    const secondSignal = componentParts(second).block.children.find(
      (child) => child.kind === "VarDecl" && child.children[0]?.children[0]?.atoms[0] === "draft",
    );
    expect(firstSignal?.kind).toBe("VarDecl");
    expect(secondSignal?.kind).toBe("VarDecl");
    expect(firstSignal).not.toBe(secondSignal);
    expect(exposeDecl(graph, "First")).not.toBe(exposeDecl(graph, "Second"));
    expect(
      deepEqualNode(
        graph,
        await normalizeSource(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ),
    ).toBe(true);
  });

  test("ordinary getter and setter identities may be returned from authored callables", async () => {
    const module = await normalizeSource(
      s2Component(`  const [draft, setDraft] = createSignal("");
  function expose() { return draft; }
  props.subscribe(expose());
  return <div>{draft()}</div>;`),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "return draft;",
    );
  });

  test("returned getter: still refuses component-body use of a later const getter factory", async () => {
    const source = s2Component(`  const [draft, setDraft] = createSignal("");
  props.subscribe(expose());
  const expose = () => draft;
  return <div>{draft()}</div>;`);
    const error = await caught(source);
    expect(error).toMatchObject({
      code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
      detail:
        "component body declaration `expose` is used before it is declared; move its declaration above this one",
    });
  });

  test("returned getter: module-scope getter return is ordinary source", async () => {
    const source = `import { createSignal } from "solid-js";
const [draft, setDraft] = createSignal("");
function expose() { return draft; }
export function App(${S2_SUBSCRIBE_PROPS}) {
  props.subscribe(expose());
  return <div>{draft()}</div>;
}
`;
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "return draft;",
    );
  });

  test("returned getter: eager-read and wrapper mutations are not the identity-preserving form", async () => {
    const eager = await normalizeSource(
      s2Component(`  const [draft, setDraft] = createSignal("");
  function expose() { return draft(); }
  props.subscribe(() => expose());
  return <div>{draft()}</div>;`),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(eager, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "return draft();",
    );
    expect(printModule(eager, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain(
      "props.subscribe(expose());",
    );
    const wrapper = await normalizeSource(
      s2Component(`  const [draft, setDraft] = createSignal("");
  function expose() { return () => draft(); }
  props.subscribe(expose());
  return <div>{draft()}</div>;`),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const returned = findKinds(exposeDecl(wrapper), "Return")[0]!.children[0];
    expect(returned?.kind).toBe("Arrow");
  });

  test("refused-at-2a membership is the pinned empty red roster", () => {
    // Empty since generic-carrier admission. A new refused-at-2a row turns this red and
    // must bring its own refusal case.
    expect(CENSUS.filter((r) => r.verdict === "refused-at-2a")).toEqual([]);
  });

  test("every previously omitted public export has a non-null executable row", () => {
    expect(PARITY_TAIL_EXPORTS).toHaveLength(5);
    expect(PARITY_TAIL_EXPORTS).toEqual([
      "createOptimisticStore",
      "createProjection",
      "createErrorBoundary",
      "createLoadingBoundary",
      "createRevealOrder",
    ]);
    expect(Object.keys(PARITY_TAIL_EXPORT_ALIASES).sort()).toEqual([...PARITY_TAIL_EXPORTS].sort());
    for (const name of PARITY_TAIL_EXPORTS) {
      const row = CENSUS.find((r) => r.construct === name);
      const alias = PARITY_TAIL_EXPORT_ALIASES[name];
      expect(row, name).toBeDefined();
      expect(row!.source, name).not.toBeNull();
      expect(row!.verdict, name).toBe("already-admitted");
      expect(alias, name).not.toBe(name);
      expect(row!.source, name).toContain(`import { ${name} as ${alias} } from "solid-js"`);
      expect(row!.source, name).toContain(`${alias}(`);
    }
  });

  test.each(ADMITTED)(
    "$construct compiles through daemon publication and parse(print(g)) ≅ g",
    async (row) => {
      expect(row.source, row.construct).not.toBeNull();
      const sources = [
        { path: "app/main.tsx", source: row.source! },
        ...(row.additionalSources ?? []),
      ];
      const project = await normalizeProjectModules(sources, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...NORMALIZATION_OPTIONS,
      });
      const mainFile = project.files.find((file) => file.path === "app/main.tsx")!;
      const g = mainFile.nf;
      const printed = printProject(project);
      const printedSources = printed.map(({ path, text }) => ({ path, source: text }));
      const reparsedProject = await normalizeProjectModules(printedSources, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...NORMALIZATION_OPTIONS,
      });
      const reparsedMain = reparsedProject.files.find((file) => file.path === "app/main.tsx")!;
      const reparsed = reparsedMain.nf;
      expect(deepEqualNode(g, reparsed)).toBe(true);
      // A previously omitted public export keeps its ordinary alias through normalize and print.
      const parityAlias = (PARITY_TAIL_EXPORT_ALIASES as Readonly<Record<string, string>>)[
        row.construct
      ];
      if (parityAlias !== undefined) {
        const name = row.construct;
        expect(mainFile.imports, name).toEqual([
          { imported: name, local: parityAlias, specifier: "solid-js" },
        ]);
        expect(printedSources.find(({ path }) => path === "app/main.tsx")!.source, name).toContain(
          `import { ${name} as ${parityAlias} } from "solid-js"`,
        );
        expect(reparsedMain.imports, name).toEqual(mainFile.imports);
      }
      for (const kind of row.expectedGenericKinds ?? []) {
        expect(containsKind(g, kind), `${row.construct}: generic carrier ${kind}`).toBe(true);
        expect(
          containsKind(reparsed, kind),
          `${row.construct}: reparsed generic carrier ${kind}`,
        ).toBe(true);
      }
      const projectId = `corpus-${row.construct.replace(/[^A-Za-z0-9]+/g, "-")}`;
      const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(
        project,
        Object.freeze({
          sessionId: "solid-construct-census",
          walEpoch: "solid-construct-census-v1",
          seq: 0,
          projectId: `npr2_b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      );
      const clientInput = clientInputForRevision({
        project,
        projectId,
        routing: undefined,
        authoredSiteRoster,
      });
      expect(clientInput.declarations.length).toBeGreaterThan(0);
      const published = new Map<string, Uint8Array>();
      const manifest = await compileRevisionImage({
        project,
        projectId,
        authoredSiteRoster,
        clientEcosystemBuilder,
        ports: {
          publish: async (modules) => {
            for (const module of modules) published.set(module.url, module.bytes);
            return { imageId: CENSUS_IMAGE };
          },
        },
      });
      const coldBytes = published.get(manifest.cold.url);
      expect(coldBytes?.byteLength).toBeGreaterThan(0);
      for (const ref of manifest.library) {
        expect(published.has(ref.url), `${row.construct}: ${ref.url}`).toBe(true);
      }
      if (parityAlias !== undefined) {
        // The cold module imports the export under its alias, and exactly one published
        // library module exports it.
        const name = row.construct;
        expect(manifest.library.length, name).toBeGreaterThan(0);
        expect(moduleSurface(new TextDecoder().decode(coldBytes)).imports, name).toContainEqual({
          imported: name,
          local: parityAlias,
          specifier: expect.stringMatching(
            new RegExp(`^/m/r/b3-[a-f0-9]{${CANONICAL_DIGEST_HEX_LENGTH}}\\.js$`),
          ),
        });
        const exporters = manifest.library.filter((ref) =>
          moduleSurface(new TextDecoder().decode(published.get(ref.url))).exports.has(name),
        );
        expect(exporters, `${name}: published library export count`).toHaveLength(1);
      }
      if (row.expectedAuthoredImportTargets !== undefined) {
        const targets = manifest.authoredImportTables
          ?.flatMap((table) => table.entries.map((entry) => entry.authoredSpecifier))
          .sort();
        expect(targets, row.construct).toEqual([...row.expectedAuthoredImportTargets].sort());
      }
    },
  );

  test("every admitted row with a chain link has its constructor", () => {
    const kinds = new Set(ADMITTED_LINKS.map((r) => r.chain));
    expect(kinds.has("show")).toBe(true);
    expect(kinds.has("for-item")).toBe(true);
    expect(kinds.has("ordinal")).toBe(true);
    expect(kinds.has("site")).toBe(true);
    expect(showLink("s3", true)).toBe("show:s3:t");
    expect(forItemLink("s4", "todo-1")).toBe("s4[todo-1]");
    expect(indexLink("s5", 0)).toBe("s5#0");
    expect(siteLink("s7")).toBe("s7");
  });

  test("Index is deleted upstream, not unsupported by Karst", () => {
    const row = CENSUS.find((r) => r.construct === "Index");
    expect(row?.verdict).toBe("deleted-upstream");
    expect(row?.nfToday).toMatch(/deleted upstream/i);
    expect(row?.nfToday).not.toMatch(/unsupported by Karst/i);
    expect(row?.closingStage).toBe("deleted upstream");
  });

  test("every admitted-at-2a row pins its chain-link kind", () => {
    const rows = CENSUS.filter((r) => r.verdict === "admitted-at-2a");
    expect(rows.map((r) => r.construct).sort()).toEqual(Object.keys(ADMITTED_AT_2A_CHAIN).sort());
    for (const row of rows) {
      expect(row.chain, row.construct).toBe(ADMITTED_AT_2A_CHAIN[row.construct]);
    }
  });

  test("admitted-at-2a rows neither refuse nor succeed silently", () => {
    // The silent-success set used to be exactly `For keyed={false}` -- a meaningless BoolLit
    // attribute that normalized and round-tripped while meaning nothing. It was given a
    // refusal; then the executor was deleted and the index form became unconditionally
    // admitted with a meaning (ordinal keying), so the row is now `already-admitted`.
    // The only admitted-at-2a row left ("component site") has no refusal and no standalone
    // authored spelling. A new admitted-at-2a row with a refusal or a source turns this red
    // and must bring its own refusal or round-trip case.
    expect(
      CENSUS.filter((r) => r.verdict === "admitted-at-2a").map((r) => ({
        construct: r.construct,
        refusalCode: r.refusalCode,
        source: r.source,
      })),
    ).toEqual([{ construct: "component site", refusalCode: null, source: null }]);
    // The row that left, pinned by where it went rather than by its absence.
    const wasSilent = CENSUS.find((r) => r.construct === "For keyed={false}")!;
    expect(wasSilent.verdict).toBe("already-admitted");
    expect(wasSilent.refusalCode).toBeNull();
    expect(wasSilent.chain).toBe("ordinal");
  });

  test("every panel-named author-facing construct has a Step-5-executable row", () => {
    for (const name of PANEL_OWED) {
      const row = CENSUS.find((r) => r.construct === name);
      expect(row, name).toBeDefined();
      expect(row!.source, name).not.toBeNull();
      if (row!.verdict === "refused-at-2a") {
        expect(row!.refusalCode, name).not.toBeNull();
      }
      if (row!.verdict === "already-admitted") {
        expect(row!.closingStage, name).not.toBe("—");
        expect(row!.chain, name).toBe("none");
      }
    }
  });

  test("grammar-level refusals F35 and F36 are in the census", () => {
    expect(CENSUS.some((r) => r.evidence.includes("F35"))).toBe(true);
    expect(CENSUS.some((r) => r.evidence.includes("F36"))).toBe(true);
  });

  test.each(PERMANENT_EXCEPTION_MATRIX)(
    "permanent exception: $construct refuses with $code",
    async ({ source, code }) => {
      const err = await caught(source);
      expect(err).toBeInstanceOf(NormalizeError);
      expect(err?.code).toBe(code);
    },
  );
});

describe("native TypeScript source forms", () => {
  const TODO_TYPE = "type Todo = { id: number; title: string; done: boolean };";

  const findKind = (node: NormNode, kind: string): NormNode | undefined => {
    if (node.kind === kind) return node;
    for (const child of node.children) {
      const hit = findKind(child, kind);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  test("createSignal<Todo[]>([]) round-trips and is not a plain-call refusal", async () => {
    const source = `import { createSignal } from "solid-js";
${TODO_TYPE}
export function App(props: {}) {
  const [todos, setTodos] = createSignal<Todo[]>([]);
  return <div>{todos().length}</div>;
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const g = project.files[0]!.nf;
    const signal = findKind(g, "VarDecl")!;
    const call = signal.children[2]!;
    expect(call.children.map((child) => child.kind)).toEqual(["Ident", "TypeArgs", "ArrayLit"]);
    const typeArg = call.children[1]!.children[0]!;
    const element = typeArg.children[0]!.children[0]!;
    expect([typeArg.kind, typeArg.children[0]!.kind, element.kind]).toEqual([
      "TypeAnn",
      "ArrayType",
      "TypeRef",
    ]);
    expect(element.atoms).toEqual(["Todo"]);
    const printed = printProject(project);
    expect(printed[0]!.text).toContain("createSignal<Todo[]>([])");
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    expect(deepEqualNode(g, reparsed.files[0]!.nf)).toBe(true);
  });

  test("as assertions in initializer, read, For.each, and event positions round-trip", async () => {
    const source = `import { For, createSignal } from "solid-js";
${TODO_TYPE}
export function App(props: {}) {
  const [todos, setTodos] = createSignal([] as Todo[]);
  const [title, setTitle] = createSignal("");
  const rows = todos() as Todo[];
  return (
    <div>
      <For each={todos() as Todo[]}>{(todo) => <div>{todo.title}</div>}</For>
      <input onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)} />
      <span>{rows.length}</span>
    </div>
  );
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const g = project.files[0]!.nf;
    expect(findKind(g, "AsExpr")).toBeDefined();
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain("[] as Todo[]");
    expect(printed).toContain("todos() as Todo[]");
    expect(printed).toContain("e.currentTarget as HTMLInputElement");
    const reparsed = await normalizeProjectModules(
      printProject(project).map(({ path, text }) => ({ path, source: text })),
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    expect(deepEqualNode(g, reparsed.files[0]!.nf)).toBe(true);
  });

  test("installed types accept valid Todo updates and reject incompatible or erased forms", async () => {
    const source = `import { createSignal } from "solid-js";
${TODO_TYPE}
export function App(props: {}) {
  const [todos, setTodos] = createSignal<Todo[]>([]);
  const add = () => setTodos([{ id: 1, title: "x", done: false }]);
  return <div>{todos().length}<button onClick={add}>Add</button></div>;
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const printed = printProject(project);
    const dts = emitProjectDialectDts({ topicNames: ["storage"] });
    expect(printed[0]!.text).toContain("createSignal<Todo[]>([])");
    expect(printed[0]!.text).not.toMatch(/\bany\b/);
    const incompatible = printed.map((file) => ({
      ...file,
      path: "app/incompatible.tsx",
      text: file.text
        .replace('setTodos([{ id: 1, title: "x", done: false }])', "setTodos(0)")
        .replace("{todos().length}", "{(todos() as number).toFixed()}"),
    }));
    expect(incompatible[0]!.text).toContain("setTodos(0)");
    expect(incompatible[0]!.text).toContain("todos() as number");

    const erased = printed.map((file) => ({
      ...file,
      path: "app/erased.tsx",
      text: file.text.replace("createSignal<Todo[]>([])", "createSignal([])"),
    }));
    expect(erased[0]!.text).not.toContain("createSignal<Todo[]>");
    const diagnostics = typecheckProjectFiles(
      [...printed, ...incompatible, ...erased],
      dts,
      "karst-t2-n1-types-",
      { jsxImportSource: "@solidjs/web" },
    );
    expect(diagnostics.some(({ file }) => file?.fileName.endsWith("app/main.tsx"))).toBe(false);
    expect(
      diagnostics
        .filter(({ file }) => file?.fileName.endsWith("app/incompatible.tsx"))
        .map(({ code }) => code),
    ).toEqual(expect.arrayContaining([2769, 2352]));
    expect(diagnostics.some(({ file }) => file?.fileName.endsWith("app/erased.tsx"))).toBe(true);
  }, 90_000);
});
