// scripts/gen-catalog-component-classes.test.mjs — the component class reader over the shapes it
// accepts and the shapes it leaves without an entry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The generator is TypeScript; use the same loader as catalog generation.
if (process.env.KARST_COMPONENT_CLASSES_TEST !== "1") {
  const result = spawnSync(
    fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url)),
    [fileURLToPath(import.meta.url)],
    {
      encoding: "utf8",
      timeout: 300_000,
      env: { ...process.env, KARST_COMPONENT_CLASSES_TEST: "1" },
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  process.stdout.write(result.stdout);
  process.exit(0);
}
const { default: ts } = await import("@typescript/typescript6");
const {
  main,
  readComponentClasses,
  readComponentElements,
  renderComponentClasses,
  rendersChildrenOnce,
  tableIsCurrent,
} = await import("./gen-catalog-component-classes.mts");

const FIXTURE = "/fixture.tsx";
const SOURCE = `
import { Dynamic, Portal } from "@solidjs/web";
declare function cn(...parts: unknown[]): string;
declare function cva(base: unknown, config?: unknown): (selection?: unknown) => string;
declare function omit<T>(props: T, ...keys: string[]): T;
declare function merge<T>(...sources: T[]): T;
declare const elsewhere: string;

const recipe = cva("inline-flex text-sm", {
  variants: {
    tone: { plain: "bg-primary hover:bg-primary/90", loud: ["bg-destructive", "text-white"] },
    size: { sm: "h-9 text-xs", lg: "h-11" },
  },
  defaultVariants: { tone: "plain", size: "sm" },
});
const compound = cva("flex", { variants: { tone: { plain: "a" } }, compoundVariants: [] });

export const Recipe = (props: any) => {
  const others = omit(props, "tone", "size", "class");
  return <button class={cn(recipe({ tone: props.tone, size: props.size }), props.class)} {...others} />;
};
export function Plain(props: any) {
  const others = omit(props, "class");
  return <div class="wrapper"><h3 class={cn("text-lg", "font-semibold", props.class)} {...others} /></div>;
}
export const Fixed = (props: any) => <a class={cn(recipe({ tone: "loud" }), "underline", props.class)} />;
export const Defaulted = (raw: any) => {
  const props = merge({ size: "lg" as const }, raw);
  return <button class={cn(recipe({ tone: props.tone ?? "loud", size: props.size }), props.class)} />;
};
export const CallerFirst = (props: any) => <div class={cn(props.class, "p-4")} />;
export const PassThrough = (props: any) => <div class={props.class} />;

export const Alias = Plain;
export const NoClass = (props: any) => <div class="p-4">{props.children}</div>;
export const Twice = (props: any) => <div class={props.class}><span class={cn("x", props.class)} /></div>;
export const Elsewhere = (props: any) => <div title={props.class} />;
export const Wrapped = (props: any) => <Plain class={cn("x", props.class)} />;
export const Polymorphic = (props: any) => <div as={Plain} class={props.class} />;
export const Spread = (props: any) => <div class={cn("x", props.class)} {...props} />;
export const Template = (props: any) => <div class={\`x \${props.class}\`} />;
export const Conditional = (props: any) => <div class={cn("x", props.round && "rounded-full", props.class)} />;
export const Compound = (props: any) => <div class={cn(compound({ tone: props.tone }), props.class)} />;
export const Renamed = (props: any) => <div class={cn(recipe({ tone: props.kind, size: props.size }), props.class)} />;
export const FromContext = (props: any) => <div class={cn(recipe({ tone: elsewhere || props.tone }), props.class)} />;
export const UnknownDefault = (raw: any) => {
  const props = merge({ tone: elsewhere }, raw);
  return <div class={cn(recipe({ tone: props.tone, size: props.size }), props.class)} />;
};
export const FixedAfter = (props: any) => <div class={cn(recipe({ tone: props.tone, size: "lg" }), props.class)} />;
export const LiteralAfter = (props: any) => <div class={cn(recipe({ tone: props.tone, size: props.size }), "p-4", props.class)} />;

declare const someObject: any;
const spaced = cva("  flex   gap-2 ", { variants: { tone: { plain: " p-1   m-1 " } } });
const fixed = { role: "note" };
const toggled = { classList: { hidden: true } };
export const OnPrimitive = (props: any) => <Primitive.Root class={cn("x", props.class)} />;
export const AsLiteral = (props: any) => <Primitive.Root as="span" class={cn("x", props.class)} />;
export const ConstantSpread = (props: any) => <div class={cn("x", props.class)} {...fixed} />;
export const Spaced = (props: any) => <div class={cn(spaced({ tone: props.tone }), props.class)} />;
export const RawSelector = (raw: any) => {
  const props = merge({ size: "lg" }, raw);
  return <button class={cn(recipe({ tone: props.tone, size: raw.size }), props.class)} />;
};
export const Optional = (props: any) => <Show when={props.open}><div class={cn("x", props.class)} /></Show>;
export const AndAlso = (props: any) => <section>{props.open && <div class={cn("x", props.class)} />}</section>;
export const WithBackdrop = (props: any) => <Primitive.Root><span class="backdrop" /><div class={cn("x", props.class)} /></Primitive.Root>;

export const ClassList = (props: any) => <div class={cn("bg-primary", props.class)} classList={{ "bg-red-500": props.danger }} />;
export const ClassToggle = (props: any) => <div class={cn("x", props.class)} class:hidden={props.off} />;
export const ClassListSpread = (props: any) => <div class={cn("x", props.class)} {...toggled} />;
export const ClassDefault = (raw: any) => {
  const props = merge({ class: "bg-red-500 text-2xl" }, raw);
  return <div class={cn("p-4", props.class)} />;
};
export const OpaqueDefault = (raw: any) => {
  const props = merge(someObject, raw);
  return <div class={cn("p-4", props.class)} />;
};
export const Ternary = (props: any) => props.open ? <div class={cn("x", props.class)} /> : <span />;
export const EarlyReturn = (props: any) => {
  if (props.empty) return <span />;
  return <div class={cn("x", props.class)} />;
};
export const Fallback = (props: any) => <Show when={props.open} fallback={<p />}><div class={cn("x", props.class)} /></Show>;
export const Matched = (props: any) => <Switch><Match when={props.open}><div class={cn("x", props.class)} /></Match></Switch>;
export const InCallback = (props: any) => <For each={items}>{() => <li class={cn("x", props.class)} />}</For>;
export const AsProp = (props: any) => <Plain title={<div class={cn("x", props.class)} />} />;
export const Held = (props: any) => {
  const button = <button class={cn("x", props.class)} />;
  return <Show when={props.tip} fallback={button}><div>{button}</div></Show>;
};
export const SecondSpread = (props: any) => <div class={cn("a", props.class)}><Plain {...props} /></div>;
export const SecondSpreadRest = (props: any) => {
  const rest = omit(props, "title");
  return <div class={cn("a", props.class)}><span {...rest} /></div>;
};

declare const items: number[];
declare function helper(value: unknown): unknown;
export const SpreadRest = (props: any) => {
  const others = omit(props, "class");
  return <div class={props.class} {...others} />;
};
export const ReadInside = (props: any) => {
  const rest = omit(props as any, "children");
  return <Primitive.Root {...rest}><Show when={props.open}><div>{props.children}</div></Show></Primitive.Root>;
};
export const ThroughComponent = (props: any) => <ReadInside open><SpreadRest>{props.children}</SpreadRest></ReadInside>;
export const AsChildrenProp = (props: any) => <SpreadRest children={props.children} />;
export const PrimitiveAlias = Primitive.Root;
export const ComponentAlias = SpreadRest;
export const ReadTwice = (props: any) => <div>{props.children}{props.children}</div>;
export const SpreadAndRead = (props: any) => <div {...props}><span>{props.children}</span></div>;
export const InLoop = (props: any) => <ul><For each={items}>{() => <li>{props.children}</li>}</For></ul>;
export const InMap = (props: any) => <ul>{items.map(() => <li>{props.children}</li>)}</ul>;
export const UnderFor = (props: any) => <For each={items}>{props.children}</For>;
export const ThroughRepeating = (props: any) => <InLoop>{props.children}</InLoop>;
export const OtherProp = (props: any) => <SpreadRest title={props.children} />;
export const PassedOn = (props: any) => <div>{helper(props)}</div>;
export const PolymorphicHost = (props: any) => <Primitive.Root as={InLoop}>{props.children}</Primitive.Root>;
export const Destructured = ({ children }: any) => <div>{children}</div>;
export const NoChildren = (props: any) => <div class={props.class} />;
export const Recursive = (props: any) => <Recursive>{props.children}</Recursive>;

declare function createContext(): any;
declare function __exportAll(all: unknown): any;
declare function dataset(): object;
declare function createComponent(component: unknown, props: unknown): any;
// The readable source of \`Primitive.Root\`: a polymorphic primitive that defaults to a button.
function PolyBase(props: any) {
  const others = omit(props, "as");
  if (!props.as) throw new Error("as");
  return <Dynamic {...others} component={props.as} />;
}
function PrimitiveButton(props: any) {
  const others = omit(merge({ type: "button" }, props), "ref");
  return <PolyBase as="button" {...others} {...dataset()} />;
}
// \`Primitive.ValueLabel\`: it writes its own text, so the caller's children never render.
function PrimitiveValueLabel(props: any) {
  return <PolyBase as="div" {...dataset()} {...props}>{"value"}</PolyBase>;
}
// \`Primitive.Bare\`: it hands on \`as\` and \`class\` only, so no other prop reaches what \`as\` names.
function PrimitiveBare(props: any) {
  return <PolyBase as={props.as} class={props.class} />;
}
// \`Primitive.Group\`: it drops \`tone\` before rendering what a use's \`as\` names.
function PrimitiveGroup(props: any) {
  const others = omit(props, "tone");
  return <PolyBase as="div" {...others} />;
}
const Ctx = createContext();
const parts = __exportAll({ Root: () => Plain });
export const Forwarding = (props: any) => {
  const others = omit(props, "class");
  return <Primitive.Root class={cn("x", props.class)} {...others} />;
};
export const AsOmitted = (props: any) => <Primitive.Root {...omit(props, "as")} />;
export const AsDefault = (props: any) => <Primitive.Root as={props.as ?? "a"} />;
export const SpreadThenAs = (props: any) => <Primitive.Root {...props} as="section" />;
export const InContext = (props: any) => <Ctx value={1}><span {...props} /></Ctx>;
export const FromParts = (props: any) => <parts.Root {...props} />;
export const AsVariable = (props: any) => <Primitive.Root as={Plain} />;
export const OpaqueSpread = (props: any) => <Primitive.Root {...someObject} />;
export const HolderCall = (props: any) => <Primitive.Root {...helper(props)} />;
export const OtherCall = (props: any) => <Primitive.Root {...helper(1)} />;
export const NoDefault = (props: any) => <PolyBase {...props} />;
export const Fragmented = (props: any) => <><div {...props} /></>;

interface Context<T> { readonly value?: T }
declare const Typed: Context<number>;
declare function createMemo<T>(fn: () => T): () => T;
// A call spread of a binding that copies the caller's props may carry \`as\` and \`children\`.
export const MemoSpread = (props: any) => {
  const others = omit(props, "class");
  const plain = createMemo(() => ({ ...others }));
  return <Primitive.Root {...plain()} />;
};
export const MemoChain = (props: any) => {
  const others = omit(props, "class");
  const copy = { ...others };
  const plain = createMemo(() => copy);
  return <Primitive.Root {...plain()} />;
};
export const MemoShorthand = (props: any) => {
  const others = omit(props, "class");
  const plain = createMemo(() => ({ others }).others);
  return <Primitive.Root {...plain()} />;
};
export const MemoUnfollowed = (props: any, second: any) => {
  const plain = createMemo(() => second);
  return <Primitive.Root {...plain()} />;
};
export const MemoCycle = (props: any) => {
  const a: any = createMemo(() => b());
  const b: any = createMemo(() => a());
  return <Primitive.Root {...a()} />;
};
export const LocalInert = (props: any) => {
  const attributes = createMemo(() => ({ role: "note" }));
  return <Primitive.Root {...attributes()} />;
};
export const DefaultAfterOmit = (props: any) => <Primitive.Root {...merge({ as: "a" }, omit(props, "as"))} />;
export const DefaultForwarded = (props: any) => <Primitive.Root {...merge({ as: "a" }, props)} />;
export const DefaultOverFallback = (raw: any) => {
  const props = merge({ as: "nav" }, raw);
  return <Primitive.Root as={props.as ?? "a"} />;
};
export const InProvider = (props: any) => <Ctx.Provider value={1}><p {...props} /></Ctx.Provider>;
export const InTyped = (props: any) => <Typed value={1}><ul {...props} /></Typed>;
export const Wrapper = (props: any) => <div class="outer"><table {...omit(props, "class")} /></div>;
export const ReadInShow = (props: any) => <section><Show when={props.open}><em>{props.children}</em></Show></section>;
export const ShowAround = (props: any) => <section><Show when={props.open}>{props.children}</Show></section>;
export const ChildrenAttribute = (props: any) => <div><Plain children={props.children} /></div>;
export const ThroughPrimitive = (props: any) => <Primitive.Root>{props.children}</Primitive.Root>;
export const Overridden = (props: any) => <div {...props}><span /></div>;
// A catalog component given the caller's class unchanged: read as that component, with the
// variants forwarded under its names and the ones fixed here in the base (IconButton over Button).
export const OnCatalog = (props: any) => <Recipe class={props.class} tone="loud" size={props.size ?? "lg"} />;
export const AsCatalog = (props: any) => {
  const others = omit(props, "as", "class", "tone", "size");
  return <Primitive.Root as={Recipe} class={props.class} tone={props.tone} size={props.size} {...others} />;
};
// A spread that keeps \`as\` may replace the delegate.
export const AsKeptBySpread = (props: any) => {
  const others = omit(props, "class", "tone", "size");
  return <Primitive.Root as={Recipe} class={props.class} tone={props.tone} size={props.size} {...others} />;
};
// A primitive that drops a variant prop: every use renders the delegate's default.
export const AsDropping = (props: any) => {
  const others = omit(props, "as", "class", "tone", "size");
  return <Primitive.Group as={Recipe} class={props.class} tone={props.tone} size={props.size} {...others} />;
};
// A primitive that never spreads the props: \`tone\` does not reach the delegate.
export const AsBare = (props: any) => {
  const others = omit(props, "as", "class", "tone", "size");
  return <Primitive.Bare as={Recipe} class={props.class} tone={props.tone} size={props.size} {...others} />;
};
// A wrapper that sets a variant prop after its spread: every use is \`loud\`.
const LoudForwarder = (props: any) => <Primitive.Root {...props} tone="loud" />;
export const ThroughLoud = (props: any) => {
  const others = omit(props, "as", "class", "tone", "size");
  return <LoudForwarder as={Recipe} class={props.class} tone={props.tone} size={props.size} {...others} />;
};
export const SelfDelegate = (props: any) => <SelfDelegate class={props.class} />;
// The prop type allows one tone: the entry lists that one.
export const NarrowTone = (props: { class?: string; tone?: "loud"; size?: "sm" | "lg" }) => (
  <Recipe class={props.class} tone={props.tone ?? "loud"} size={props.size} />
);
// A wrapper that only forwards to the primitive keeps \`as={Recipe}\` readable (the catalog TooltipTrigger).
const Forwarder = (props: any) => {
  const others = omit(props, "ref");
  return <Primitive.Root ref={props.ref} {...others} />;
};
export const ThroughForwarder = (props: any) => {
  const others = omit(props, "as", "class", "tone", "size");
  return <Forwarder as={Recipe} class={props.class} tone={props.tone} size={props.size ?? "lg"} {...others} />;
};
export const CatalogWithCn = (props: any) => <Recipe class={cn("x", props.class)} />;
export const VariantRenamed = (props: any) => <Recipe class={props.class} tone={props.kind} />;
export const VariantSpread = (props: any) => {
  const others = omit(props, "class");
  return <Recipe class={props.class} {...others} />;
};
export const FixedAfterForwarded = (props: any) => <Recipe class={props.class} tone={props.tone} size="lg" />;
// A root that renders only its children inside a context, with parts attached (a Kobalte root),
// and content that portals out (a tooltip's content).
function RootOnly(props: any) {
  return <Ctx value={1}>{props.children}</Ctx>;
}
const Rooted = Object.assign(RootOnly, { Part: Plain });
function Portalled(props: any) {
  return <Show when={props.open}><Portal>{props.children}</Portal></Show>;
}
export const BesidePortal = (props: any) => (
  <Rooted>
    <section>{props.children}</section>
    <Portalled><i /></Portalled>
  </Rooted>
);
export const SpreadIntoRoot = (props: any) => <Rooted {...omit(props, "class")} />;
// Portalled JSX children replace the spread's: a use's children are never rendered.
export const PortalOnlyChildren = (props: any) => (
  <Rooted {...omit(props, "class")}><Portalled><i /></Portalled></Rooted>
);
export const ThroughPortalOnly = (props: any) => <PortalOnlyChildren><section>{props.children}</section></PortalOnlyChildren>;
// A Kobalte part that writes its own content in place of the caller's children.
export const ValueLabel = (props: any) => <Primitive.ValueLabel {...props} />;

// \`solid-js\`'s \`children()\` helper (Kobalte's toggle and switch children): read once through
// \`resolved()\`, also as a function child; read twice, or wrapped, it is not proven.
function ResolvedChild(props: any) {
  const resolved = children(() => {
    const body = props.children;
    return typeof body === "function" ? body(props.state) : body;
  });
  return <>{resolved()}</>;
}
export const ThroughResolved = (props: any) => <section><ResolvedChild state={1}>{props.children}</ResolvedChild></section>;
function ResolvedTwice(props: any) {
  const resolved = children(() => props.children);
  return <>{resolved()}{resolved()}</>;
}
export const ThroughResolvedTwice = (props: any) => <ResolvedTwice>{props.children}</ResolvedTwice>;
function ResolvedWrapped(props: any) {
  const resolved = children(() => [props.children, props.children]);
  return <>{resolved()}</>;
}
export const ThroughResolvedWrapped = (props: any) => <ResolvedWrapped>{props.children}</ResolvedWrapped>;

// A provider a factory returns (Kobalte's \`createDomCollection\`), written with \`createComponent\`.
function createThing() {
  const Provider = (props: any) => createComponent(Ctx, { value: 1, get children() { return props.children; } });
  return { Provider, other: 1 };
}
const { Provider } = createThing();
export const InFactoryProvider = (props: any) => <Provider><p>{props.children}</p></Provider>;
function createDoubled() {
  const Provider = (props: any) => createComponent(Ctx, { get children() { return [props.children, props.children]; } });
  return { Provider };
}
const { Provider: Doubled } = createDoubled();
export const InDoubledProvider = (props: any) => <Doubled><p>{props.children}</p></Doubled>;

// Exclusive branches each reading once (Kobalte's menu: \`fallback={others.children}\`), and not.
export const ShowEither = (props: any) => <Show when={props.open} fallback={props.children}><section>{props.children}</section></Show>;
export const ShowBoth = (props: any) => <section><Show when={props.open}>{props.children}</Show>{props.children}</section>;
export const SwitchEither = (props: any) => (
  <Switch fallback={props.children}>
    <Match when={props.a}><p>{props.children}</p></Match>
    <Match when={props.b}>{props.children}</Match>
  </Switch>
);
export const SameMatch = (props: any) => <Switch><Match when={props.a}><p>{props.children}</p>{props.children}</Match></Switch>;

// A function child or element children at one place (Kobalte's resizable), and that place plus another.
export const FunctionOrElement = (props: any) => <div>{typeof props.children === "function" ? props.children(1) : props.children}</div>;
export const FunctionAndElement = (props: any) => <div>{typeof props.children === "function" ? props.children(1) : props.children}{props.children}</div>;

// The getter read once in a local function called once (Kobalte's patched resizable), also as a
// function declaration; called twice, the getter read again beside it, or called in a callback,
// it is not proven.
export const LocalRender = (props: any) => {
  const renderChildren = () => {
    const body = props.children;
    return typeof body === "function" ? body(1) : body;
  };
  return <div>{renderChildren()}</div>;
};
export function LocalRenderDeclared(props: any) {
  function renderChildren() {
    return props.children;
  }
  return <div>{renderChildren()}</div>;
}
export const LocalRenderTwice = (props: any) => {
  const renderChildren = () => props.children;
  return <div>{renderChildren()}{renderChildren()}</div>;
};
export const LocalRenderBeside = (props: any) => {
  const renderChildren = () => {
    const body = props.children;
    return typeof body === "function" ? body(1) : body;
  };
  return <div>{renderChildren()}{props.children}</div>;
};
export const LocalRenderReadTwice = (props: any) => {
  const renderChildren = () => {
    const body = props.children;
    return typeof body === "function" ? body(props.children) : body;
  };
  return <div>{renderChildren()}</div>;
};
export const LocalRenderNested = (props: any) => {
  const renderChildren = () => props.children;
  return <div>{(() => renderChildren())()}</div>;
};
export const LocalRenderPassed = (props: any) => {
  const renderChildren = () => props.children;
  return <div>{[1].map(renderChildren)}</div>;
};
// A local function or the props escaping through a shorthand property, and a read straight off a
// derivation written in place, beside a plain read.
export const ShorthandLocal = (props: any) => {
  const r = () => props.children;
  const o = { r };
  return <div>{r()}{o.r()}</div>;
};
export const ShorthandLocalEscapes = (props: any) => {
  const r = () => props.children;
  props.onRender?.({ r });
  return <div>{r()}</div>;
};
export const ShorthandHolder = (props: any) => {
  const o = { props };
  return <div>{props.children}{o.props.children}</div>;
};
export const MergedRead = (props: any) => <div>{props.children}{merge({}, props).children}</div>;
export const OmittedRead = (props: any) => <div>{props.children}{omit(props, "x").children}</div>;

// Two returns are exclusive (Kobalte's menubar trigger), and a component called with the props
// renders them as a use given them would; called twice it is not proven.
function Inner(props: any) {
  return <div {...props} />;
}
export const EarlyLink = (props: any) => {
  if (Object.hasOwn(props, "href")) return <Ctx value={1}><Inner {...props} /></Ctx>;
  return Inner(props);
};
export const CalledTwice = (props: any) => <div>{Inner(props)}{Inner(props)}</div>;
// A getter's own \`return\` is not a branch of the component's, and a read bound to a name is
// not a place: each renders the children twice.
export const GetterBeside = (props: any) => {
  const x = createComponent(Ctx, { get children() { return props.children; } });
  return <div>{x}{props.children}</div>;
};
export const AliasTwice = (props: any) => {
  const c = props.children;
  return <div>{c}{c}</div>;
};
export const AliasUnread = (props: any) => {
  const c = props.children;
  return <div data-c={c.length} />;
};
// A name bound once is followed to its reads: one read, or reads in exclusive branches (the
// sidebar menu button's \`fallback={button}\`), and a read rendered unless it is nullish.
export const AliasOnce = (props: any) => {
  const c = props.children;
  return <div>{c}</div>;
};
export const BoundEither = (props: any) => {
  const button = <div {...props} />;
  return <Show when={props.tip} fallback={button}><section>{button}</section></Show>;
};
export const OrDefault = (props: any) => <div>{props.children ?? "Back"}</div>;

// \`Dynamic\` given the caller's \`as\`: with a fallback tag it renders the children once; without
// one, a use without \`as\` renders nothing.
export const DynamicFallback = (props: any) => <Dynamic component={props.as ?? "p"} {...omit(props, "as")} />;
export const DynamicNoFallback = (props: any) => <Dynamic component={props.as} {...omit(props, "as")} />;
// Its element: \`p\` and polymorphic when the props type has no \`component\` a spread could carry.
export const TypedText = (props: { as?: "p" | "span"; class?: string; children?: any }) => {
  const others = omit(props, "as", "class");
  return <Dynamic component={props.as ?? "p"} class={props.class} {...others} />;
};
export const UntypedText = (props: any) => {
  const others = omit(props, "as", "class");
  return <Dynamic component={props.as ?? "p"} class={props.class} {...others} />;
};
export const ThroughSpread = (props: any) => <SpreadIntoRoot><nav>{props.children}</nav></SpreadIntoRoot>;
export const TwoBesideRoot = (props: any) => <Rooted><a /><b /></Rooted>;
export const OnceInContext = (props: any) => <Ctx value={1}><p>{props.children}</p></Ctx>;
export const OnceWithElementRead = (props: any) => <div aria-label={props["aria-label"]}>{props.children}</div>;
export const OnceThroughAs = (props: any) => <Primitive.Root as={Plain}>{props.children}</Primitive.Root>;
export const WithFallback = (props: any) => <section><Show when={props.open} fallback={<i />}><em>{props.children}</em></Show></section>;
`;
// Declarations at the paths the generator recognizes: an unstyled primitive and \`solid-js\`.
const LIBRARIES = {
  "/node_modules/@kobalte/core/index.d.ts":
    "declare const Primitive: { Root(props: any): any; ValueLabel(props: any): any; Group(props: any): any; Bare(props: any): any };",
  "/node_modules/solid-js/index.d.ts": [
    ...["Show", "For", "Switch", "Match"].map(
      (name) => `declare function ${name}(props: any): any;`,
    ),
    "declare function children(fn: () => unknown): () => any;",
  ].join("\n"),
};

const host = ts.createCompilerHost({});
const readFile = host.getSourceFile.bind(host);
host.getSourceFile = (name, ...rest) =>
  name === FIXTURE
    ? ts.createSourceFile(name, SOURCE, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    : name in LIBRARIES
      ? ts.createSourceFile(name, LIBRARIES[name], ts.ScriptTarget.Latest, true)
      : readFile(name, ...rest);
const program = ts.createProgram({
  rootNames: [FIXTURE, ...Object.keys(LIBRARIES)],
  options: { jsx: ts.JsxEmit.Preserve, noLib: true, noResolve: true },
  host,
});
const checker = program.getTypeChecker();
const exported = new Map(
  checker
    .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(FIXTURE)))
    .map((symbol) => [symbol.getName(), symbol]),
);
// The readable sources of the \`Primitive\` parts, as \`kobalteSource\` gives Kobalte's.
const SOURCES = {
  "Primitive.Root": "PrimitiveButton",
  "Primitive.ValueLabel": "PrimitiveValueLabel",
  "Primitive.Group": "PrimitiveGroup",
  "Primitive.Bare": "PrimitiveBare",
};
const primitive = (_checker, name) => {
  const source = SOURCES[name.getText()];
  return source === undefined
    ? undefined
    : {
        checker,
        declaration: program
          .getSourceFile(FIXTURE)
          .statements.find(
            (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === source,
          ),
      };
};
const read = (name) => readComponentClasses(checker, name, exported.get(name), primitive);

const tone = { plain: "bg-primary hover:bg-primary/90", loud: "bg-destructive text-white" };
const size = { sm: "h-9 text-xs", lg: "h-11" };
const facts = (
  component,
  base,
  variants = {},
  defaults = {},
  mergesCallerClassLast = true,
  callerClassOnRoot = true,
) => ({ component, base, variants, defaults, mergesCallerClassLast, callerClassOnRoot });

// 1. A recipe: base, classes per variant value in declared order, and the recipe's defaults.
assert.deepEqual(
  read("Recipe"),
  facts("Recipe", "inline-flex text-sm", { tone, size }, { tone: "plain", size: "sm" }),
);
assert.deepEqual(Object.keys(read("Recipe").variants), ["tone", "size"]);
// 2. Class strings on the element that takes the caller's class, which need not be the root; then
//    a class on it does not cover what the root wraps around it.
assert.deepEqual(read("Plain"), facts("Plain", "text-lg font-semibold", {}, {}, true, false));
// 3. A variant the caller cannot set is part of the base, in the order the recipe applies it.
assert.deepEqual(
  read("Fixed"),
  facts("Fixed", "inline-flex text-sm bg-destructive text-white h-9 text-xs underline"),
);
// 4. Defaults given by `merge` and by `??` replace the recipe's.
assert.deepEqual(
  read("Defaulted"),
  facts("Defaulted", "inline-flex text-sm", { tone, size }, { tone: "loud", size: "lg" }),
);
// 5. The caller's class is merged last only when it is the last argument.
assert.deepEqual(read("CallerFirst"), facts("CallerFirst", "p-4", {}, {}, false));
assert.deepEqual(read("PassThrough"), facts("PassThrough", ""));
// 5a. The element may be an unstyled primitive, also one told to render a host tag, and may take a
//     constant spread that carries no class.
for (const name of ["OnPrimitive", "AsLiteral", "ConstantSpread"])
  assert.deepEqual(read(name), facts(name, "x"), name);
// 5b. Variant classes are spaced as the base is.
assert.deepEqual(read("Spaced"), facts("Spaced", "flex gap-2", { tone: { plain: "p-1 m-1" } }));
// 5c. A `merge` default applies to a variant only when the recipe reads the merged object.
assert.deepEqual(
  read("RawSelector"),
  facts("RawSelector", "inline-flex text-sm", { tone, size }, { tone: "plain", size: "sm" }),
);
// 5d. An element that renders with the class or not at all is read; what renders it is around it.
for (const name of ["Optional", "AndAlso"])
  assert.deepEqual(read(name), facts(name, "x", {}, {}, true, false), name);
// 5e. A backdrop beside the element, inside what the component renders, is not under the class.
assert.deepEqual(read("WithBackdrop"), facts("WithBackdrop", "x", {}, {}, true, false));

// 5f. A catalog component given the caller's class unchanged, directly or as a primitive's (also a
//     forwarding wrapper's) `as`, is read as that component: its base, the variants forwarded under
//     their names with this component's defaults, the ones fixed here in the base.
assert.deepEqual(
  read("OnCatalog"),
  facts("OnCatalog", "inline-flex text-sm bg-destructive text-white", { size }, { size: "lg" }),
);
for (const [name, defaults] of [
  ["AsCatalog", { tone: "plain", size: "sm" }],
  ["ThroughForwarder", { tone: "plain", size: "lg" }],
])
  assert.deepEqual(
    read(name),
    facts(name, "inline-flex text-sm", { tone, size }, defaults, true, true),
    name,
  );

// 5g. A forwarded variant lists only the values this component's prop type allows.
assert.deepEqual(
  read("NarrowTone"),
  facts(
    "NarrowTone",
    "inline-flex text-sm",
    { tone: { loud: tone.loud }, size },
    { tone: "loud", size: "sm" },
  ),
);

// 6. Every other shape has no entry.
for (const [name, gap] of [
  ["Alias", "not-a-component-function"],
  ["NoClass", "takes-no-class"],
  ["Twice", "class-read-more-than-once"],
  ["Elsewhere", "class-outside-class-attribute"],
  ["Wrapped", "styled-host"],
  ["Polymorphic", "styled-host"],
  ["Spread", "spread-may-carry-class"],
  ["Template", "class-expression"],
  ["Conditional", "computed-class"],
  ["Compound", "recipe-shape"],
  ["Renamed", "variant-selector"],
  ["FromContext", "variant-selector"],
  ["UnknownDefault", "variant-default"],
  ["FixedAfter", "classes-after-variants"],
  ["LiteralAfter", "classes-after-variants"],
  ["ClassList", "class-list"],
  ["ClassToggle", "class-list"],
  ["ClassListSpread", "spread-may-carry-class"],
  ["ClassDefault", "class-default"],
  ["OpaqueDefault", "class-default"],
  ["Ternary", "not-always-rendered"],
  ["EarlyReturn", "not-always-rendered"],
  ["Fallback", "not-always-rendered"],
  ["Matched", "not-always-rendered"],
  ["InCallback", "not-always-rendered"],
  ["AsProp", "not-always-rendered"],
  // Rendered on both branches, but through a name the reader does not follow.
  ["Held", "not-always-rendered"],
  ["SecondSpread", "class-on-another-element"],
  // A delegate is read only when it takes the class unchanged and each variant by its own name.
  ["CatalogWithCn", "styled-host"],
  ["VariantRenamed", "variant-selector"],
  ["VariantSpread", "variant-selector"],
  ["FixedAfterForwarded", "classes-after-variants"],
  // The delegate is read only when nothing between may change what reaches it: a spread that
  // keeps \`as\`, a primitive that drops a variant prop, a wrapper attribute after its spread, and a
  // component that delegates to itself.
  ["AsKeptBySpread", "styled-host"],
  ["AsDropping", "variant-dropped"],
  ["AsBare", "variant-dropped"],
  ["ThroughLoud", "styled-host"],
  ["SelfDelegate", "styled-host"],
  ["SecondSpreadRest", "class-on-another-element"],
])
  assert.deepEqual(read(name), { component: name, gap }, name);

// 7. A component renders its children once when they go to one place that no function or loop
//    encloses and every component around it renders them once.
const once = (name) =>
  rendersChildrenOnce(checker, exported.get(name).valueDeclaration, undefined, primitive);
const ONCE = [
  "SpreadRest",
  "ReadInside",
  "ThroughComponent",
  "AsChildrenProp",
  "PrimitiveAlias",
  "ComponentAlias",
  "Plain",
  "Alias",
  // A context renders its children where it is; `props["name"]` is a plain read.
  "OnceInContext",
  "OnceWithElementRead",
  // `as={Plain}`: the primitive hands the children to a component that renders them once.
  "OnceThroughAs",
  // JSX children replace the spread's, so the read inside them is the one place.
  "SpreadAndRead",
  // The \`children()\` helper, a factory's provider, exclusive branches, a function child's
  // ternary, exclusive returns, and \`Dynamic\` with a fallback tag.
  "ThroughResolved",
  "InFactoryProvider",
  "ShowEither",
  "SwitchEither",
  "FunctionOrElement",
  "LocalRender",
  "LocalRenderDeclared",
  "EarlyLink",
  "DynamicFallback",
  "AliasOnce",
  "BoundEither",
  "OrDefault",
];
const NOT_ONCE = [
  "ReadTwice",
  "InLoop",
  "InMap",
  "UnderFor",
  "ThroughRepeating",
  "OtherProp",
  "PassedOn",
  "PolymorphicHost",
  "Destructured",
  "NoChildren",
  "Recursive",
  // A primitive whose own JSX children replace the caller's, and the same in a component.
  "ValueLabel",
  "Overridden",
  "PortalOnlyChildren",
  // Each recovered shape read twice or in a way it does not prove.
  "ThroughResolvedTwice",
  "ThroughResolvedWrapped",
  "InDoubledProvider",
  "ShowBoth",
  "SameMatch",
  "FunctionAndElement",
  "LocalRenderTwice",
  "LocalRenderBeside",
  "LocalRenderReadTwice",
  "LocalRenderNested",
  "LocalRenderPassed",
  "ShorthandLocal",
  "ShorthandLocalEscapes",
  "ShorthandHolder",
  "MergedRead",
  "OmittedRead",
  "CalledTwice",
  "DynamicNoFallback",
  "GetterBeside",
  "AliasTwice",
  "AliasUnread",
];
for (const name of ONCE) assert.equal(once(name), true, name);
for (const name of NOT_ONCE) assert.equal(once(name), false, name);

// 8. The root a component renders outermost and the element its children land in: intrinsic tags,
//    through components, contexts and a primitive's readable source; polymorphic when the caller's
//    `as` reaches a polymorphic element. `[tag, polymorphic]`, or undefined when unknown.
const elements = (name) =>
  readComponentElements(checker, exported.get(name).valueDeclaration, primitive);
const element = (row) => (row === undefined ? undefined : { tag: row[0], polymorphic: row[1] });
const ELEMENTS = {
  Recipe: [
    ["button", false],
    ["button", false],
  ],
  Plain: [
    ["div", false],
    ["h3", false],
  ],
  Wrapped: [["div", false], undefined],
  Alias: [
    ["div", false],
    ["h3", false],
  ],
  ComponentAlias: [
    ["div", false],
    ["div", false],
  ],
  OnPrimitive: [["button", false], undefined],
  AsLiteral: [["span", false], undefined],
  PrimitiveAlias: [
    ["button", true],
    ["button", true],
  ],
  Forwarding: [
    ["button", true],
    ["button", true],
  ],
  AsOmitted: [
    ["button", false],
    ["button", false],
  ],
  AsDefault: [["a", true], undefined],
  SpreadThenAs: [
    ["section", false],
    ["section", false],
  ],
  InContext: [
    ["span", false],
    ["span", false],
  ],
  FromParts: [
    ["div", false],
    ["h3", false],
  ],
  NoDefault: [
    [undefined, true],
    [undefined, true],
  ],
  ThroughComponent: [
    ["button", false],
    ["div", false],
  ],
  LocalInert: [["button", false], undefined],
  DefaultAfterOmit: [
    ["a", false],
    ["a", false],
  ],
  DefaultForwarded: [
    ["a", true],
    ["a", true],
  ],
  DefaultOverFallback: [["nav", true], undefined],
  InProvider: [
    ["p", false],
    ["p", false],
  ],
  InTyped: [
    ["ul", false],
    ["ul", false],
  ],
  Wrapper: [
    ["div", false],
    ["table", false],
  ],
  ReadInShow: [
    ["section", false],
    ["em", false],
  ],
  ShowAround: [
    ["section", false],
    ["section", false],
  ],
  ChildrenAttribute: [
    ["div", false],
    ["h3", false],
  ],
  ThroughPrimitive: [
    ["button", false],
    ["button", false],
  ],
  Overridden: [["div", false], undefined],
  WithFallback: [["section", false], undefined],
  ReadTwice: [["div", false], undefined],
  InLoop: [["ul", false], undefined],
  Fragmented: [undefined, ["div", false]],
  MemoCycle: [["button", false], undefined],
  // `as={Plain}`: the primitive renders that component, without `as`, at its own root.
  AsVariable: [["div", false], undefined],
  // A root that renders only its children (here through `Object.assign`): the use's root is the
  // one element it is given beside portals, or what a use of a component spreading into it gives.
  BesidePortal: [
    ["section", false],
    ["section", false],
  ],
  ThroughSpread: [
    ["nav", false],
    ["nav", false],
  ],
  // Portalled JSX children replace the spread's: no root through it, only the use's own element.
  ThroughPortalOnly: [undefined, ["section", false]],
  // \`Dynamic\` with the caller's \`as\` and a fallback tag, from props that cannot carry \`component\`.
  TypedText: [
    ["p", true],
    ["p", true],
  ],
};
for (const [name, [root, children]] of Object.entries(ELEMENTS))
  assert.deepEqual(elements(name), { root: element(root), children: element(children) }, name);
const UNKNOWN = [
  // Untyped props may carry \`component\` through the spread.
  "UntypedText",
  "TwoBesideRoot",
  "PortalOnlyChildren",
  "Ternary",
  "EarlyReturn",
  "OpaqueSpread",
  "HolderCall",
  "Recursive",
  "MemoSpread",
  "OtherCall",
  "MemoChain",
  "MemoShorthand",
  "MemoUnfollowed",
];
for (const name of UNKNOWN)
  assert.deepEqual(elements(name), { root: undefined, children: undefined }, name);
assert.deepEqual(readComponentElements(checker, exported.get("OnPrimitive").valueDeclaration), {
  root: undefined,
  children: undefined,
});

// 9. The table is keyed by component and keeps variant order; the children list and the roots follow it.
const rendered = renderComponentClasses(
  [read("Recipe"), read("Plain")],
  ["Plain"],
  [
    { component: "Recipe", rootTag: "button", rootPolymorphic: false },
    { component: "Optional", childrenTag: "div", childrenPolymorphic: false },
  ],
);
assert.match(
  rendered,
  /^\/\/ Generated by scripts\/gen-catalog-component-classes\.mts; do not edit\.\n/u,
);
assert.ok(
  rendered.indexOf('"plain"') < rendered.indexOf('"loud"') &&
    rendered.indexOf('"Recipe"') < rendered.indexOf('"Plain"'),
);
assert.match(
  rendered,
  /CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE: readonly string\[\] = \[\n  "Plain"\n\];\n/u,
);
assert.match(
  rendered,
  /CATALOG_COMPONENT_ROOTS: Readonly<Partial<Record<string, CatalogComponentRootV1>>> = \{\n  "Recipe": \{\n    "component": "Recipe",\n    "rootTag": "button",\n    "rootPolymorphic": false\n  \},\n  "Optional": \{\n    "component": "Optional",\n    "childrenTag": "div",\n    "childrenPolymorphic": false\n  \}\n\};\n$/u,
);

assert.match(
  rendered,
  /not in an entry:\n(?: \*.*\n)*? \* - A variant prop given `null`(?:.*\n)+? \* - `as` on a use(?:.*\n)+? \* - The class merge between `size-\*` and `h-\*`\/`w-\*` is one-way/u,
);

// 10. Check mode reports a missing or different table and writes nothing; generation replaces only
//    a table the generator wrote.
const directory = mkdtempSync(join(tmpdir(), "catalog-component-classes-"));
try {
  const output = join(directory, "component-classes.gen.ts");
  assert.equal(tableIsCurrent(rendered, true, output), false);
  assert.equal(existsSync(output), false);
  assert.equal(tableIsCurrent(rendered, false, output), true);
  assert.equal(readFileSync(output, "utf8"), rendered);
  assert.equal(tableIsCurrent(rendered, true, output), true);
  const stale = rendered.replace('"text-lg font-semibold"', '"text-lg"');
  assert.notEqual(stale, rendered);
  writeFileSync(output, stale);
  assert.equal(tableIsCurrent(rendered, true, output), false);
  assert.equal(readFileSync(output, "utf8"), stale);
  assert.equal(tableIsCurrent(rendered, false, output), true);
  assert.equal(readFileSync(output, "utf8"), rendered);
  writeFileSync(output, "export const mine = 1;\n");
  assert.throws(() => tableIsCurrent(rendered, false, output), /output is not generator-owned/u);
} finally {
  rmSync(directory, { recursive: true, force: true });
}

// 11. Unknown arguments are a usage error.
assert.equal(await main(["--bogus"]), 2);

console.log(
  `catalog component classes: 17 readable shapes and 38 gaps passed; children once: ${ONCE.length} accepted and ${NOT_ONCE.length} not; elements: ${
    Object.keys(ELEMENTS).length
  } read and ${UNKNOWN.length} unknown`,
);
