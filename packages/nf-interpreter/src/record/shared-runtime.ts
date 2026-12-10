import {
  INTERPRETER_ABI,
  type InstanceEnvironment,
  type RelaxedInterpreterInstance,
  type RelaxedInstanceUpdate,
  type RelaxedInstanceUpdateOptions,
  type RelaxedInstanceUpdatePlan,
  type RelaxedInstanceUpdatePreparation,
  type RelaxedInstanceUpdateRefusal,
  type RelaxedInstanceUpdateVerdict,
} from "../evaluator/instance-runtime";
import {
  callStrictDataGrant,
  copyStrictCrossingData,
  isStrictGrantPromise,
} from "../evaluator/strict-data";
import {
  InterpError,
  mintInterpreterHostAbort,
  type InterpreterHostAbort,
} from "../evaluator/errors";
import { relaxedAmbientTable } from "../evaluator/relaxed-ambient";
import type { InstanceActivationContext } from "../evaluator/invocation-frame";
import type { RelaxedControls, RelaxedJsxHost, RelaxedProfileOptions } from "../evaluator/relaxed";
// The one relaxed program entry. This module is its only importer and runs it only for a
// host-composed shared execution.
import {
  instantiateRelaxedInterpreter as relaxedEntry,
  planRelaxedInstanceUpdate as relaxedPlan,
  preparePlannedRelaxedInstanceUpdate as relaxedPlannedUpdate,
  probeRelaxedInstanceUpdate as relaxedProbe,
} from "../evaluator/relaxed-entry";

import {
  encodeSharedNfExecutionProfile,
  type CrossHostLinkRequirement,
  type NfRecordView,
  type SharedHostBinding,
  type SharedNfExecutionProfile,
} from "@karst/nf-core";

import { sharedNfExecutionSlotOf, type QualifiedSharedNfExecution } from "./host-qualification";
import {
  sharedHostRegistrySlot,
  sharedHostBindingKey,
  sharedHostBindingIdentity,
  sharedCallGrantIdentity,
  type SharedHostBindingRegistry,
} from "./shared-bindings";

/**
 * Host inputs of one relaxed interpreter instance. The
 * projection adapter supplies them; the record, profile and ambient table
 * come from the qualified execution.
 */
export interface InterpreterActivation extends InstanceActivationContext {
  /** Exact link resolution and callable exposure for this instance. */
  readonly environment: InstanceEnvironment;
  /** One host-to-interpreted entry minted by the evaluator: a fresh frame and meter. */
  readonly enter: RelaxedProfileOptions["enter"];
  /** Optional host frame for module initialization (`RelaxedProfileOptions.initialize`). */
  readonly initialize?: RelaxedProfileOptions["initialize"];
  readonly jsx: RelaxedJsxHost;
  /**
   * Activation-stable host values: exactly the host rows of the qualified
   * projection's ambient table, as own data properties
   * (`readRelaxedAmbientHostValues`). Any other key set refuses.
   */
  readonly ambient: Readonly<Record<string, unknown>>;
  /** Host stack budget for nested host-to-interpreted entries (KST_EVALUATION_DEPTH_EXCEEDED). */
  readonly maxEntryDepth?: number;
  /** Registration of Promises the instance creates or receives (`RelaxedProfileOptions.ownPromise`). */
  readonly ownPromise?: RelaxedProfileOptions["ownPromise"];
  /** Holds of later interpreted work on a frame (`RelaxedProfileOptions.holdFrame`). */
  readonly holdFrame?: RelaxedProfileOptions["holdFrame"];
  readonly continuationRefused?: RelaxedProfileOptions["continuationRefused"];
  readonly invokeHost?: RelaxedProfileOptions["invokeHost"];
  /**
   * Runtime tracking: evaluate the occurrence view and pass each element's
   * source occurrence to `jsx` (`RelaxedProfileOptions.occurrences`). Absent: off.
   */
  readonly occurrences?: boolean;
}

function activationFault(detail: string): InterpError {
  return new InterpError("KST_INTERPRETER_EVALUATION_INVALID", detail);
}

export type CrossHostAbortReason = "resolver-missing";

/**
 * KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING: an instantiation whose cross-host rows cannot bind:
 * the rows need the environment's `resolveCrossHost`.
 * Names the first row; nothing is instantiated. A server projection never
 * carries rows (server entries are dispatched by the host): linking and
 * qualification refuse such a partition first.
 */
export interface CrossHostAbortDiagnostic {
  readonly code: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING";
  readonly fault: "system";
  readonly reason: CrossHostAbortReason;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly reason: CrossHostAbortReason;
      readonly localSlot: string;
      readonly entryId: string;
    };
  };
}

/** The KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING abort of `link`; a host that resolves cross-host cells itself raises it too. */
export function crossHostAbort(
  reason: CrossHostAbortReason,
  link: CrossHostLinkRequirement,
): InterpreterHostAbort {
  return mintInterpreterHostAbort({
    code: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { reason, localSlot: link.localSlot, entryId: link.entryId },
    },
    detail: `Cross-host link ${link.localSlot} refused (${reason})`,
  });
}

export interface SharedActivation extends InterpreterActivation {
  readonly hostRegistry: SharedHostBindingRegistry;
}

/**
 * What a shared instance's environment resolves through: the running revision's environment rows,
 * module profiles and host rows, and the installed values they bind. An in-place update swaps it
 * while it applies, so a module the target adds resolves its own rows.
 */
interface SharedLookup {
  readonly view: NfRecordView;
  readonly moduleProfiles: ReadonlyMap<string, "relaxed" | "strict">;
  readonly hostBindings: readonly SharedHostBinding[];
  readonly values: ReadonlyMap<string, unknown>;
  /** The first environment row of a slot and its first host binding of a profile, indexed on first use. */
  readonly environmentRow: (
    slot: string,
  ) => NfRecordView["partition"]["environment"][number] | undefined;
  readonly hostBinding: (
    slot: string,
    profile: "relaxed" | "strict" | undefined,
  ) => SharedHostBinding | undefined;
}

interface SharedInstanceState {
  profile: SharedNfExecutionProfile;
  /** The registry whose installed values the running rows bind. */
  hostRegistry: SharedHostBindingRegistry;
  lookup: SharedLookup;
  /** The last committed `profile` and `lookup`; an applied update that has not settled replaces only those. */
  committed: Pick<SharedInstanceState, "profile" | "lookup">;
}

const sharedInstances = new WeakMap<RelaxedInterpreterInstance, SharedInstanceState>();

function lookupOf(
  view: NfRecordView,
  profile: SharedNfExecutionProfile,
  values: ReadonlyMap<string, unknown>,
): SharedLookup {
  let environment: Map<string, NfRecordView["partition"]["environment"][number]> | undefined;
  let bindings: Map<string, SharedHostBinding> | undefined;
  return {
    view,
    moduleProfiles: new Map(profile.modules.map((row) => [row.modulePath, row.profile])),
    hostBindings: profile.hostBindings,
    values,
    environmentRow(slot) {
      if (environment === undefined) {
        environment = new Map();
        for (const row of view.partition.environment)
          if (!environment.has(row.localSlot)) environment.set(row.localSlot, row);
      }
      return environment.get(slot);
    },
    hostBinding(slot, moduleProfile) {
      if (bindings === undefined) {
        bindings = new Map();
        for (const row of profile.hostBindings) {
          const key = JSON.stringify([row.slot, row.profile]);
          if (!bindings.has(key)) bindings.set(key, row);
        }
      }
      return moduleProfile === undefined
        ? undefined
        : bindings.get(JSON.stringify([slot, moduleProfile]));
    },
  };
}

/** Source storage does not choose evaluator semantics; only retained qualification can enter. */
export function instantiateSharedInterpreter(
  execution: QualifiedSharedNfExecution,
  activation: SharedActivation,
): RelaxedInterpreterInstance {
  return instantiateSharedExecution(execution, activation, undefined);
}

/** Package-internal shared entry; only the test-control subpath supplies controls. */
export function instantiateSharedExecution(
  execution: QualifiedSharedNfExecution,
  activation: SharedActivation,
  controls: RelaxedControls | undefined,
): RelaxedInterpreterInstance {
  const slot = sharedNfExecutionSlotOf(execution);
  const registry = sharedHostRegistrySlot(activation.hostRegistry);
  if (slot === undefined || registry === undefined)
    throw activationFault("shared execution or host registry has no retained slot");
  const evidence = new Map(
    registry.bindings.map((row) => [sharedHostBindingKey(row), sharedHostBindingIdentity(row)]),
  );
  const admittedRegistry = sharedHostRegistrySlot(slot.hostRegistry)!;
  for (const row of slot.profile.hostBindings) {
    if (evidence.get(sharedHostBindingKey(row)) !== sharedHostBindingIdentity(row))
      throw activationFault("installed host binding differs from admitted identity/export/adapter");
    if (
      !Object.is(
        registry.values.get(sharedHostBindingKey(row)),
        admittedRegistry.values.get(sharedHostBindingKey(row)),
      )
    )
      throw activationFault("supplied export differs from the host-qualified installed binding");
  }
  for (const grant of slot.profile.callGrants) {
    if (
      !registry.grants.some(
        (row) => sharedCallGrantIdentity(row) === sharedCallGrantIdentity(grant),
      )
    )
      throw activationFault("host call grant differs from admitted material");
  }
  const table = relaxedAmbientTable(slot.profile.relaxed.id, slot.profile.projection);
  if (
    table === undefined ||
    slot.profile.relaxed.interpreterAbi !== INTERPRETER_ABI ||
    slot.profile.strict.interpreterAbi !== INTERPRETER_ABI
  )
    throw activationFault("shared profile interpreter ABI mismatch");
  const first = slot.view.partition.crossHostLinks?.[0];
  if (first !== undefined && activation.environment.resolveCrossHost === undefined)
    throw crossHostAbort("resolver-missing", first);
  const lookup = lookupOf(slot.view, slot.profile, registry.values);
  const state: SharedInstanceState = {
    profile: slot.profile,
    hostRegistry: activation.hostRegistry,
    lookup,
    committed: { profile: slot.profile, lookup },
  };
  const environment: InstanceEnvironment = {
    ...activation.environment,
    resolveEnvironment(name, _frame) {
      // A slot names one importing module, whose profile is fixed by admission.
      const { moduleProfiles, values } = state.lookup;
      const requirement = state.lookup.environmentRow(name);
      const profile =
        requirement === undefined ? undefined : moduleProfiles.get(requirement.importingModulePath);
      const row = state.lookup.hostBinding(name, profile);
      if (row === undefined) throw activationFault("environment slot has no admitted host binding");
      const value = values.get(sharedHostBindingKey(row));
      if (profile === "relaxed") return value;
      if (row.operation !== "call") return copyStrictCrossingData(value);
      // Strict modules run on their own evaluator, so the host lifecycle hooks are applied here: the
      // host guards the exact installed callable, and owns the eventual result's rejection.
      const site = {
        binding: null,
        callNode: null,
        readSite: null,
        modulePath: requirement!.importingModulePath,
        module: null,
        nativeDeclaration: null,
        owner: null,
      };
      return (...args: unknown[]) => {
        const invoke = () => callStrictDataGrant(value as Function, args);
        const result =
          activation.invokeHost === undefined
            ? invoke()
            : activation.invokeHost(value as Function, args, invoke, site);
        if (isStrictGrantPromise(result)) activation.ownPromise?.(result);
        return result;
      };
    },
    resolveExternal(binding, frame) {
      const value = activation.environment.resolveExternal(binding, frame);
      if (state.lookup.moduleProfiles.get(binding.from.modulePath) === "relaxed") return value;
      // Exact external callable slots are already host-issued strict call grants.
      if (binding.callAbi !== "linked-call/1") return copyStrictCrossingData(value);
      if (typeof value !== "function")
        throw activationFault("strict external call slot resolved noncallable data");
      return (...args: unknown[]) => {
        const result = callStrictDataGrant(value, args);
        if (isStrictGrantPromise(result)) activation.ownPromise?.(result);
        return result;
      };
    },
  };
  const instance = relaxedEntry(slot.view, environment, activation, {
    crossing: "relaxed",
    enter: activation.enter,
    ...(activation.initialize === undefined ? {} : { initialize: activation.initialize }),
    jsx: activation.jsx,
    ambient: { table, values: activation.ambient },
    moduleProfiles: state.lookup.moduleProfiles,
    callGrants: slot.profile.callGrants,
    ...(controls === undefined ? {} : { controls }),
    ...(activation.maxEntryDepth === undefined ? {} : { maxEntryDepth: activation.maxEntryDepth }),
    ...(activation.ownPromise === undefined ? {} : { ownPromise: activation.ownPromise }),
    ...(activation.holdFrame === undefined ? {} : { holdFrame: activation.holdFrame }),
    ...(activation.continuationRefused === undefined
      ? {}
      : { continuationRefused: activation.continuationRefused }),
    ...(activation.invokeHost === undefined ? {} : { invokeHost: activation.invokeHost }),
    ...(activation.occurrences === true ? { occurrences: true } : {}),
  });
  sharedInstances.set(instance, state);
  return instance;
}

/** The profile header: every field but the module, host binding and call grant rows. */
const headerBytes = (profile: SharedNfExecutionProfile): Uint8Array =>
  encodeSharedNfExecutionProfile({
    ...profile,
    modules: [],
    hostBindings: [],
    callGrants: [],
  });

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

/** Why `next` cannot update an instance admitted under `previous` in place, else undefined. */
function profileChange(
  previous: Pick<SharedInstanceState, "profile" | "lookup">,
  next: SharedNfExecutionProfile,
  nextValues: ReadonlyMap<string, unknown>,
): string | undefined {
  if (!sameBytes(headerBytes(previous.profile), headerBytes(next)))
    return "execution profile changed";
  // Rows both revisions hold must be equal; a row only one holds belongs to a module or binding
  // the target adds or drops, and is checked against the target's admitted registry. Profile rows
  // are frozen (the codec's decode), and a warm encoding reuses the running profile's row objects,
  // so a row that is the same object is equal and is not compared field by field.
  const modules = previous.lookup.moduleProfiles;
  for (const row of next.modules) {
    const before = modules.get(row.modulePath);
    if (before !== undefined && before !== row.profile)
      return `module ${row.modulePath} changed profile`;
  }
  const bindings = new Map(
    previous.profile.hostBindings.map((row) => [sharedHostBindingKey(row), row]),
  );
  for (const row of next.hostBindings) {
    const key = sharedHostBindingKey(row);
    const before = bindings.get(key);
    if (before === undefined) continue;
    if (before !== row && sharedHostBindingIdentity(before) !== sharedHostBindingIdentity(row))
      return `host binding ${row.slot} changed`;
    if (!Object.is(previous.lookup.values.get(key), nextValues.get(key)))
      return `installed host value of ${row.slot} changed`;
  }
  const grantKey = (row: SharedNfExecutionProfile["callGrants"][number]): string =>
    JSON.stringify([row.from.modulePath, row.from.localName]);
  const grants = new Map(previous.profile.callGrants.map((row) => [grantKey(row), row]));
  for (const row of next.callGrants) {
    const before = grants.get(grantKey(row));
    if (
      before !== undefined &&
      before !== row &&
      sharedCallGrantIdentity(before) !== sharedCallGrantIdentity(row)
    )
      return `call grant ${row.from.modulePath}#${row.from.localName} changed`;
  }
  return undefined;
}

/** A shared update's plan (`planSharedInstanceUpdate`). Opaque. */
export interface SharedInstanceUpdatePlan {
  readonly execution: QualifiedSharedNfExecution;
}

export type SharedInstanceUpdatePlanning =
  | { readonly ok: true; readonly plan: SharedInstanceUpdatePlan }
  | RelaxedInstanceUpdateRefusal;

interface SharedPlanState {
  readonly instance: RelaxedInterpreterInstance;
  /** The running rows the plan was checked against. */
  readonly base: SharedLookup;
  readonly lookup: SharedLookup;
  readonly inner: RelaxedInstanceUpdatePlan;
}

const sharedPlans = new WeakMap<SharedInstanceUpdatePlan, SharedPlanState>();

/**
 * Plan an in-place update of a shared instance: the verdict `prepareSharedInstanceUpdate` would
 * return, and the interpreter's plan, which a later `prepareSharedInstanceUpdate` with the same
 * execution consumes instead of planning again. A change of the profile header, of a retained
 * module's profile, or of a retained host binding, installed value or call grant needs a fresh
 * admitted activation and correspondence handoff (`roster-changed`).
 */
export function planSharedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  execution: QualifiedSharedNfExecution,
): SharedInstanceUpdatePlanning {
  const slot = sharedNfExecutionSlotOf(execution);
  const state = sharedInstances.get(instance);
  if (slot === undefined || state === undefined)
    throw activationFault("shared update requires retained qualification and instance");
  const nextRegistry = sharedHostRegistrySlot(slot.hostRegistry)!;
  const change = profileChange(state, slot.profile, nextRegistry.values);
  if (change !== undefined)
    return {
      ok: false,
      reason: "roster-changed",
      detail: `${change}; prepare a correspondence handoff`,
    };
  const lookup = lookupOf(slot.view, slot.profile, nextRegistry.values);
  const planned = relaxedPlan(instance, slot.view, {
    moduleProfiles: lookup.moduleProfiles,
    callGrants: slot.profile.callGrants,
  });
  if (!planned.ok) return planned;
  const plan: SharedInstanceUpdatePlan = Object.freeze({ execution });
  sharedPlans.set(plan, { instance, base: state.lookup, lookup, inner: planned.plan });
  return { ok: true, plan };
}

/**
 * `planSharedInstanceUpdate`'s verdict against the instance's last committed revision, also while
 * an update is applied and not yet committed or reverted: the verdict once that update reverts.
 * Plans and changes nothing.
 */
export function probeSharedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  execution: QualifiedSharedNfExecution,
): RelaxedInstanceUpdateVerdict {
  const slot = sharedNfExecutionSlotOf(execution);
  const state = sharedInstances.get(instance);
  if (slot === undefined || state === undefined)
    throw activationFault("shared update requires retained qualification and instance");
  const values = sharedHostRegistrySlot(slot.hostRegistry)!.values;
  const change = profileChange(state.committed, slot.profile, values);
  if (change !== undefined)
    return {
      ok: false,
      reason: "roster-changed",
      detail: `${change}; prepare a correspondence handoff`,
    };
  const lookup = lookupOf(slot.view, slot.profile, values);
  return relaxedProbe(instance, slot.view, {
    moduleProfiles: lookup.moduleProfiles,
    callGrants: slot.profile.callGrants,
  });
}

/**
 * Prepare an in-place update of a shared instance (`planSharedInstanceUpdate` states when it
 * refuses). `plan`: this instance's plan of this execution; it is planned again when the
 * instance has since moved to other rows, so the result equals fresh planning. Rows of a module
 * or binding the target adds resolve from the target's admitted registry; while the update
 * applies, the instance resolves through the target's rows, and a revert restores the running ones.
 */
export function prepareSharedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  execution: QualifiedSharedNfExecution,
  options?: RelaxedInstanceUpdateOptions,
  plan?: SharedInstanceUpdatePlan,
): RelaxedInstanceUpdatePreparation {
  const slot = sharedNfExecutionSlotOf(execution);
  const state = sharedInstances.get(instance);
  if (slot === undefined || state === undefined)
    throw activationFault("shared update requires retained qualification and instance");
  let planned = plan === undefined ? undefined : sharedPlans.get(plan);
  if (plan !== undefined && (planned?.instance !== instance || plan.execution !== execution)) {
    throw activationFault("shared update plan belongs to another instance or execution");
  }
  if (planned === undefined || planned.base !== state.lookup) {
    const planning = planSharedInstanceUpdate(instance, execution);
    if (!planning.ok) return planning;
    planned = sharedPlans.get(planning.plan)!;
  }
  const { lookup } = planned;
  const prepared = relaxedPlannedUpdate(instance, planned.inner, options);
  if (!prepared.ok) return prepared;
  const inner = prepared.update;
  const running = {
    profile: state.profile,
    hostRegistry: state.hostRegistry,
    lookup: state.lookup,
  };
  const restore = (): void => {
    state.profile = running.profile;
    state.hostRegistry = running.hostRegistry;
    state.lookup = running.lookup;
  };
  let settled = false;
  const update: RelaxedInstanceUpdate = {
    diff: inner.diff,
    replaced: inner.replaced,
    apply(evaluate, revision) {
      if (state.lookup !== running.lookup)
        throw activationFault(
          "an in-place update applies only to the revision it was prepared from",
        );
      state.profile = slot.profile;
      state.hostRegistry = slot.hostRegistry;
      state.lookup = lookup;
      try {
        inner.apply(evaluate, revision);
      } catch (error) {
        restore();
        throw error;
      }
    },
    revert(restoreOwners) {
      if (settled) return;
      settled = true;
      if (state.lookup === lookup) restore();
      inner.revert(restoreOwners);
    },
    commit() {
      inner.commit();
      settled = true;
      state.committed = { profile: state.profile, lookup: state.lookup };
    },
  };
  return { ok: true, update: Object.freeze(update) };
}
