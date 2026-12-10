import type { InvocationFrame } from "./invocation-frame";
import type { RelaxedAmbientTable } from "./relaxed-ambient";
import type { RelaxedSourceOccurrence } from "./occurrence-view";
import type { RelaxedInterpreterInstance } from "./instance-runtime";

/**
 * Qualified relaxed profile options.
 *
 * Only the relaxed interpreter entry (`src/evaluator/relaxed-entry.ts`, imported
 * solely by `@karst/nf-interpreter` for a qualified project or program execution)
 * accepts them. Source directives and defaults select a profile through that
 * qualification. The public `Interpreter` constructor and the bounded
 * `instantiateInterpreter` entry retain strict copy/freeze/recode crossings.
 */
export interface RelaxedProfileOptions {
  readonly crossing: "relaxed";
  /** Qualified source-selected profiles, total over this activation's modules. */
  readonly moduleProfiles?: ReadonlyMap<string, "relaxed" | "strict">;
  /** Exact host-admitted strict calls into relaxed module declarations. */
  readonly callGrants?: readonly import("@karst/nf-core").SharedCallGrant[];
  /**
   * Runs one host-to-interpreted entry that the evaluator itself mints (a
   * reactive read thunk). The host supplies a fresh frame and meter; the frame
   * ends when `run` returns. For an `await` continuation, `resumeFrame` is the
   * frame its suspended segment ran on, so a host without an async carrier can
   * restore that invocation; a host with one may ignore it.
   */
  readonly enter: <T>(run: (frame: InvocationFrame) => T, resumeFrame?: InvocationFrame) => T;
  /**
   * Runs one module's initialization in a frame the host supplies (for
   * example inside its invocation carrier, so a callback the host calls back
   * during initialization finds a frame). It must charge the activation meter.
   * `instance` is the instance being initialized: an exposed closure the host
   * calls back during initialization runs through its `invokeCallable`
   * (`invoke` refuses until initialization completes). Absent: initialization
   * runs in a frame built from the activation context, and a host callback
   * during initialization has no instance to reach.
   */
  readonly initialize?: <T>(
    run: (frame: InvocationFrame) => T,
    instance: RelaxedInterpreterInstance,
  ) => T;
  readonly jsx: RelaxedJsxHost;
  /** The exact ambient table and its activation-stable host values. */
  readonly ambient: RelaxedAmbientOptions;
  /**
   * Called with each native Promise the instance creates (an async call's)
   * or receives from a host call or `new` (including a `.then`
   * derivative), so the host can attribute a rejection nobody handles to
   * this instance. Absent: nothing is registered.
   */
  readonly ownPromise?: (promise: Promise<unknown>) => void;
  /**
   * Called when interpreted work that may run later on `frame` starts: an async call, released
   * once its Promise settles (or its first segment aborts), and a host Promise's `then`, `catch`
   * or `finally` given an interpreted callback, released after the receiver's reactions ran. The
   * host may keep the frame's invocation open while it holds work. Absent: nothing is held.
   */
  readonly holdFrame?: (frame: InvocationFrame) => () => void;
  /**
   * Called when an `await` continuation of a retired body refuses (KST_INTERPRETER_EVALUATION_INVALID: the instance retired,
   * or an in-place update superseded the body), with the async call's Promise that refusal
   * rejects, before it rejects. The host reports the refusal; absent, the rejection is all.
   */
  readonly continuationRefused?: (refusal: Error, promise: Promise<unknown>) => void;
  /**
   * Host-owned lifecycle adapter around exact native calls; never changes imported identities.
   * `args` is this call's own outbound array, which `invoke` applies as it then stands: the host
   * may replace an argument before invoking (a managed query read passed by value).
   */
  readonly invokeHost?: (
    callable: Function,
    args: readonly unknown[],
    invoke: () => unknown,
    site: import("./instance-runtime").RelaxedInstanceHostCallSite,
  ) => unknown;
  /** Test-only negative controls. Both default to false. */
  readonly controls?: RelaxedControls;
  /** Host stack budget: nested host-to-interpreted entries before KST_EVALUATION_DEPTH_EXCEEDED (default `MAX_ENTRY_DEPTH`, 128, set below measured stack headroom). */
  readonly maxEntryDepth?: number;
  /**
   * Default off: evaluate the record view's occurrence view (`occurrence-view.ts`) and pass each
   * Element's exact source occurrence to the JSX host as the trailing `occurrence` argument. The
   * client adapter always sets it: runtime tracking and component-use state
   * origins read it. Evaluation results, fuel and allocation charges, NF bytes and
   * the nodes hosts see (`hostCallSite().callNode`) are the same with it on and off.
   */
  readonly occurrences?: boolean;
}

export interface RelaxedAmbientOptions {
  readonly table: RelaxedAmbientTable;
  /**
   * Exactly the table's `host`/`activation` rows as own data properties
   * (`readRelaxedAmbientHostValues`). Any other key set refuses instantiation.
   */
  readonly values: Readonly<Record<string, unknown>>;
}

export interface RelaxedControls {
  /** Evaluate every dynamic JSX position once, as if it were static. */
  readonly staticReactiveReads?: boolean;
  /** Restore message-only recoding of host throws and `UncaughtThrow` exits. */
  readonly recodeHostThrows?: boolean;
}

/**
 * The browser adapter's projection of evaluated JSX. The evaluator classifies
 * each position syntactically with the installed compiler's rules; the host
 * maps each classification to the runtime calls compiled Solid emits.
 */
export interface RelaxedJsxHost {
  /**
   * Lowercase intrinsic element. `root` is false only for an Element NF node
   * that is a direct element child of another intrinsic Element; the compiler
   * puts those in the parent's template. The host defers binding non-root
   * elements and binds a whole template, in compiled order, at its root.
   */
  element(
    tag: string,
    props: readonly RelaxedJsxProp[],
    children: readonly RelaxedJsxValue[],
    root: boolean,
    /**
     * Passed only with `RelaxedProfileOptions.occurrences`: this element's authored occurrence,
     * whose `path` is the `occurrencePath` of its authored site roster row in the unit of `root`; null
     * when the occurrence view does not reach the node.
     */
    occurrence?: RelaxedSourceOccurrence | null,
    /**
     * Passed only with {@link RelaxedJsxHost.attachment}: the scope this element's JSX evaluated
     * in, for an attachment accessor (`RelaxedInterpreterInstance.attachmentScope`).
     */
    scope?: RelaxedElementScope,
  ): unknown;
  /** Component value: an imported host component or an exposed interpreted component. */
  component(
    component: unknown,
    props: readonly RelaxedJsxProp[],
    children: readonly RelaxedJsxValue[],
    /** The component element's occurrence, as for `element`. */
    occurrence?: RelaxedSourceOccurrence | null,
  ): unknown;
  fragment(children: readonly RelaxedJsxValue[]): unknown;
  /**
   * Dormant attachment hooks (`execution.attachmentHooks`). Absent, the evaluator does no
   * attachment work: no invocation registers a host and no element scope is captured.
   */
  readonly attachment?: RelaxedAttachmentHooks;
}

/**
 * Attachment host registration, by lexical closure tags. Two kinds of closure are tagged where the
 * evaluator creates them: a component's (every `ComponentDecl`), and a function written as the
 * content of a component element (its roster row tells a `For`, whatever its local name). Every invocation of a tagged closure asks the host for its host
 * registration, under the Solid owner current then, and maps its invocation scope to the answer.
 * An element's host is the answer of the nearest mapped scope up the scope chain its JSX evaluated
 * in, wherever and whenever that JSX runs (a render prop another component calls, a function
 * passed as `For` children, a memo recomputed in a flush). Each answer is opaque to the evaluator;
 * null hosts nothing and stops the walk (a nested component, a callback that is no host).
 */
export interface RelaxedAttachmentHooks {
  /** A run of component closure `closure` starts. */
  component(closure: unknown): unknown;
  /**
   * A function written as a component element's content starts. `occurrence`: the element's;
   * `single`: the function is that element's only function content child (several share its row,
   * so none is a host). Undefined: the element is no `For` and the function an arbitrary callback.
   */
  row(occurrence: RelaxedSourceOccurrence | null, single: boolean): unknown;
}

/**
 * The scope one intrinsic element's JSX evaluated in, captured for an attachment accessor: only
 * the instance that captured it issues an accessor over it.
 */
export interface RelaxedElementScope {
  /** The element's lexical attachment host (`RelaxedAttachmentHooks`); null or undefined: none. */
  readonly host: unknown;
  readonly __relaxedElementScope: unique symbol;
}

/**
 * Every function the evaluator hands the host (reads, condition parts, static
 * arrows, event handlers, row callbacks, component values) is already a host
 * function: interpreted closures cross through `exposeClosure` first.
 */
export type RelaxedJsxValue =
  | {
      readonly kind: "static";
      readonly value: unknown;
      /** True where compiled output wraps the inserted value in `scope()` (e.g. a `{() => x}` child). */
      readonly scoped: boolean;
      /**
       * True when the source position is a literal the compiler can bake into
       * the template (string/number/boolean literal, `JsxText`). An identifier
       * or other expression evaluated once is not literal: compiled output
       * inserts it or writes it one-shot instead of baking it.
       */
      readonly literal: boolean;
      /** True when the value came from evaluating JSX (element, component, fragment). */
      readonly jsx?: true;
    }
  | {
      readonly kind: "dynamic";
      /** Re-evaluates the expression in its captured scope under a fresh `enter`. */
      readonly read: () => unknown;
      /** The compiler's `scope()` predicate for this position (call-shaped holes, `.children` reads). */
      readonly scoped: boolean;
      /**
       * True when the expression is itself JSX (an element, component or
       * fragment) in a component prop/children position. Compiled output builds
       * it inline inside the getter; other dynamic multi-children get `memo`.
       */
      readonly jsx?: true;
      /**
       * Present exactly where the compiler memoizes the condition: a dynamic
       * test with a dynamic branch (`utils.ts` condition transform).
       */
      readonly condition?: RelaxedJsxCondition;
    };

/**
 * A memoized JSX condition. The host builds `memo(() => !!test())` and selects
 * `whenTrue`/`whenFalse` lazily. For `a && b`, `whenTrue` reads `b` and `whenFalse`
 * re-reads `a`, as compiled output does. Each read runs under a fresh `enter`.
 */
export interface RelaxedJsxCondition {
  readonly test: () => unknown;
  readonly whenTrue: RelaxedJsxConditionBranch;
  readonly whenFalse: RelaxedJsxConditionBranch;
}

/**
 * A condition branch: a read, or a nested condition the compiler rewrote inline, whose memo
 * the host creates each time the branch is selected (`memo(() => !!b)() ? <X /> : b`).
 */
export type RelaxedJsxConditionBranch = (() => unknown) | RelaxedJsxCondition;

export type RelaxedJsxProp =
  | {
      readonly kind: "attr";
      readonly name: string;
      readonly value: RelaxedJsxValue;
      /**
       * Present on one member the installed compiler splits out of an
       * intrinsic `style={{…}}` / `class={{…}}` object literal (babel
       * `_styleProperty` / `_classProperty`); `name` is then the key. Compiled
       * output writes it with `setStyleProperty(el, name, v)` /
       * `el.classList.toggle(name, !!v)`: one-shot when the value is static,
       * otherwise inside the element's batched effect, guarded per key.
       */
      readonly property?: "style" | "class";
    }
  | { readonly kind: "spread"; readonly value: RelaxedJsxValue }
  | {
      readonly kind: "ref";
      readonly value: RelaxedJsxValue;
      /**
       * Present when the ref expression is an assignable binding. Compiled
       * output applies a function/array ref value and otherwise assigns the
       * element to the binding; the host calls `assign(el)` for that case.
       */
      readonly assign?: (element: unknown) => void;
    };
