/**
 * `src/evaluator/relaxed-entry.ts`: the one relaxed interpreter entry.
 * Only `@karst/nf-interpreter`'s program instantiation
 * imports this internal module, and it runs it only for a qualified program
 * execution; application instantiation, application qualification and
 * `"use interpreter"` source cannot select relaxed crossings. The importer
 * roster is pinned by `packages/nf-interpreter/test/record/program-instance.test.ts`.
 */
import type { NfRecordView } from "@karst/nf-core";

import type { InstanceActivationContext } from "./invocation-frame";
import {
  instantiateView,
  planInstanceUpdate,
  preparePlannedInstanceUpdate,
  prepareInstanceUpdate,
  probeInstanceUpdate,
  type InstanceEnvironment,
  type RelaxedInterpreterInstance,
  type RelaxedInstanceUpdateOptions,
  type RelaxedInstanceUpdatePlan,
  type RelaxedInstanceUpdatePlanning,
  type RelaxedInstanceUpdatePreparation,
  type RelaxedInstanceUpdateProfile,
  type RelaxedInstanceUpdateVerdict,
} from "./instance-runtime";
import type { RelaxedProfileOptions } from "./relaxed";

export function instantiateRelaxedInterpreter(
  view: NfRecordView,
  environment: InstanceEnvironment,
  activation: InstanceActivationContext,
  profile: RelaxedProfileOptions,
): RelaxedInterpreterInstance {
  return instantiateView(view, environment, activation, profile);
}

/**
 * Prepare an in-place update of a relaxed instance to `target`.
 * The caller has qualified `target` for the instance's profile.
 * `options.changedExternals` refreshes recreated external imports.
 * `profile`: a shared-profile instance's target module profiles and call grants, which
 * `@karst/nf-interpreter` has checked against the running ones.
 */
export function prepareRelaxedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  options?: RelaxedInstanceUpdateOptions,
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdatePreparation {
  return prepareInstanceUpdate(instance, target, options, profile);
}

/**
 * Plan an in-place update without preparing it: the verdict and diff
 * `prepareRelaxedInstanceUpdate` would compute, for a host that asks
 * first whether `target` updates in place. `preparePlannedRelaxedInstanceUpdate`
 * consumes the plan instead of planning again.
 */
export function planRelaxedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdatePlanning {
  return planInstanceUpdate(instance, target, profile);
}

/**
 * The verdict `planRelaxedInstanceUpdate` gives against the last committed revision,
 * also while an update is applied and unsettled. Plans nothing.
 */
export function probeRelaxedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  profile?: RelaxedInstanceUpdateProfile,
): RelaxedInstanceUpdateVerdict {
  return probeInstanceUpdate(instance, target, profile);
}

/** Prepare a planned update; a plan another committed update made stale is planned again. */
export function preparePlannedRelaxedInstanceUpdate(
  instance: RelaxedInterpreterInstance,
  plan: RelaxedInstanceUpdatePlan,
  options?: RelaxedInstanceUpdateOptions,
): RelaxedInstanceUpdatePreparation {
  return preparePlannedInstanceUpdate(instance, plan, options);
}
