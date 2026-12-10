import type { NormNode } from "@karst/nf-core";

import type { Scope } from "./env";
import { provideInterpSlots } from "./interp";
import { provideInstanceRuntimeSlots } from "./instance-runtime";
import {
  provideValueSlots,
  type Closure,
  type ClosureReceiver,
  type InvocationBinding,
  type MethodRef,
} from "./values";
import type { InvocationFrame } from "./invocation-frame";

/**
 * WeakMap slot tables for {@link Closure} / {@link MethodRef}.
 *
 * Accessors are module-private. This file is the unique uncaught `provide*`
 * call site: it binds write-only constructor hooks into `values.ts`, read
 * access into `interp.ts` (`invoke` / `dispatchMethod`), and linked binding
 * and entry access into `instance-runtime.ts`. Each `provide*` locks after the
 * first call. A relative import of this module — including by absolute path
 * or from another package — cannot recover `receiver` or `env`.
 * `values.ts` does not re-export the accessors.
 *
 * This file is a hub, not a leaf. Its first value import is `./interp`,
 * which re-imports `./slots`, so a hostile module that evaluates first can
 * win the `provide*` write. Safety is not the lock alone, and not evaluation
 * order alone. It is: unique uncaught `provide*` call in this file + every
 * consumer statically imports `./slots`. A successful load implies this file
 * won. A successful steal implies the load threw — the interpreter never
 * starts, so `dispatchMethod` never runs attacker accessors.
 *
 * `dispatchMethod` holds the bound `methodRefSlots` function and calls it
 * directly: no lock check, map lookup, or allocation on the per-call path.
 * The receiver is the live WeakMap value; it is not copied.
 *
 * The roster in `quarantine-firewall.test.ts` pins both halves: only the
 * interpreter and linked runtime consumers may import
 * this file, and each `provide*` has
 * exactly one call site (this file).
 */
export type ClosureSlots = {
  params: readonly string[];
  body: NormNode;
  env: Scope;
  name: string | undefined;
  /** Full Param nodes — defaults, rest and destructuring bind from these. */
  paramNodes: readonly NormNode[];
  lifetime?: ClosureLifetime;
  /** Created without an own `prototype` (an arrow, method, async or bound function). */
  withoutPrototype: boolean;
  /** Relaxed profile only: an `async` function body. */
  async?: true;
  /** Relaxed profile only: a sync generator function body. */
  generator?: true;
  /** Relaxed profile only: how the closure binds `this`. */
  receiver?: ClosureReceiver;
};

/**
 * What a closure's calls are bound to. `refusal` is the KST_INTERPRETER_EVALUATION_INVALID detail once
 * inactive (a program run lifetime an in-place update superseded); absent,
 * the instance-retired detail. `reverted`: it ended because the update that ran it reverted
 * (`RelaxedRunLifetime.revert`), which retires only that update's code (`Interpreter.released`).
 */
export type ClosureLifetime = {
  active: boolean;
  readonly refusal?: string;
  readonly reverted?: boolean;
};

export type MethodRefSlots = {
  receiver: unknown;
  method: string;
};

export type InvocationBindingSlots = {
  kind: "environment" | "external";
  resolve: (frame: InvocationFrame) => unknown;
};

const CLOSURE_SLOTS = new WeakMap<Closure, ClosureSlots>();
const METHOD_REF_SLOTS = new WeakMap<MethodRef, MethodRefSlots>();
const INVOCATION_BINDING_SLOTS = new WeakMap<InvocationBinding, InvocationBindingSlots>();
/**
 * An import adapter (`InstanceEnvironment.importCallable`) mapped to the
 * host function it wraps. Ordinary equality compares an imported callable by
 * the wrapped function (#1010), so `external() === external` holds as natively.
 */
const IMPORTED_CALLABLE_TARGETS = new WeakMap<object, Function>();

function setClosureSlots(c: Closure, slots: ClosureSlots): void {
  CLOSURE_SLOTS.set(c, slots);
}

function closureSlots(c: Closure): ClosureSlots {
  return CLOSURE_SLOTS.get(c)!;
}

function setMethodRefSlots(m: MethodRef, slots: MethodRefSlots): void {
  METHOD_REF_SLOTS.set(m, slots);
}

function methodRefSlots(m: MethodRef): MethodRefSlots {
  return METHOD_REF_SLOTS.get(m)!;
}

function setInvocationBindingSlots(
  binding: InvocationBinding,
  slots: InvocationBindingSlots,
): void {
  INVOCATION_BINDING_SLOTS.set(binding, slots);
}

function invocationBindingSlots(binding: InvocationBinding): InvocationBindingSlots | undefined {
  return INVOCATION_BINDING_SLOTS.get(binding);
}

function setImportedCallableTarget(adapter: object, target: Function): void {
  IMPORTED_CALLABLE_TARGETS.set(adapter, target);
}

function importedCallableTarget(value: unknown): unknown {
  return typeof value === "function" || (typeof value === "object" && value !== null)
    ? (IMPORTED_CALLABLE_TARGETS.get(value) ?? value)
    : value;
}

provideValueSlots({
  setClosureSlots,
  setMethodRefSlots,
});
provideInterpSlots({
  closureSlots,
  importedCallableTarget,
  invocationBindingSlots,
  methodRefSlots,
});
provideInstanceRuntimeSlots({
  closureSlots,
  setImportedCallableTarget,
  setInvocationBindingSlots,
});
