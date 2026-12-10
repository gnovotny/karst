import { workCount, workObserved, workTimed } from "@karst/crypto/work";

import {
  certifiedSourceTargetV1,
  type CertifiedSourceTargetV1,
} from "./final-project-transition-codecs";
import { asReleaseImageId, type ReleaseImageId } from "./release-image";
import { validateAuthoredSiteAddress, type AuthoredSiteAddress } from "./authored-site-roster";
import type { SlotId } from "./site-table";

export type CurrentClientRuntimeLinkV1 =
  | { readonly kind: "site"; readonly site: string }
  | { readonly kind: "show"; readonly site: string; readonly branch: boolean }
  | { readonly kind: "for" | "index"; readonly site: string };
export type CurrentClientRuntimePathV1 = readonly CurrentClientRuntimeLinkV1[];
export interface CurrentClientRuntimeRenameV1 {
  readonly from: CurrentClientRuntimePathV1;
  readonly to: CurrentClientRuntimePathV1;
  readonly declarationSlot: SlotId;
}
export interface CurrentClientRuntimeDisposalV1 {
  readonly path: CurrentClientRuntimePathV1;
  readonly declarationSlot: SlotId;
}

export interface CurrentClientAuthoredSiteBindingV1 {
  readonly address: AuthoredSiteAddress;
  readonly declarationSlot: SlotId;
  /** Actual root-anchored path emitted by the current compiler. */
  readonly runtimePath: CurrentClientRuntimePathV1;
}

/**
 * Current-executor-only structural application facts. This does not grant
 * signal-origin transfer authority and deliberately has no ambiguity arm.
 */
export interface CurrentClientApplicationPlanV1 {
  readonly revision: 1;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly bindings: readonly CurrentClientAuthoredSiteBindingV1[];
  readonly renames: readonly CurrentClientRuntimeRenameV1[];
  readonly disposals: readonly CurrentClientRuntimeDisposalV1[];
}

const APPLICATION_PLAN_DOMAIN = "current-client-application-plan-v1";
const APPLICATION_PLAN_ENCODER = new TextEncoder();
const APPLICATION_PLAN_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Canonical string key for an authored site address. Shared by codecs keying on address identity. */
export function refKey(address: AuthoredSiteAddress): string {
  const container =
    address.ref.container.kind === "module"
      ? `m:${address.ref.container.modulePath}`
      : `d:${address.ref.container.declaration.modulePath}#${address.ref.container.declaration.localName}`;
  return `${address.rosterId}\0${container}\0${address.ref.siteId}`;
}

/**
 * Validate and freeze one root-anchored runtime path.
 *
 * Shared so every carrier of a runtime path — the application plan's renames
 * and disposals, and the runtime signal plan's chain moves — admits exactly the
 * same link shapes. A second spelling would let one carrier decode a link the
 * other refuses.
 */
export function validateCurrentClientRuntimePathV1(
  path: CurrentClientRuntimePathV1,
  at: string,
): CurrentClientRuntimePathV1 {
  if (!Array.isArray(path) || path.length === 0) throw new TypeError(`${at} is empty`);
  return Object.freeze(
    path.map((link, index) => {
      if (typeof link.site !== "string" || !/^s(?:0|[1-9][0-9]*)$/.test(link.site)) {
        throw new TypeError(`${at}[${index}] has an invalid canonical site token`);
      }
      if (link.kind === "show") {
        if (typeof link.branch !== "boolean") throw new TypeError(`${at}[${index}] has no branch`);
        return Object.freeze({ kind: "show" as const, site: link.site, branch: link.branch });
      }
      if (link.kind !== "site" && link.kind !== "for" && link.kind !== "index") {
        throw new TypeError(`${at}[${index}] has an invalid link kind`);
      }
      return Object.freeze({ kind: link.kind, site: link.site });
    }),
  );
}

/** Normalizes an application plan; counted per call with its row total. */
export function currentClientApplicationPlanV1(
  value: CurrentClientApplicationPlanV1,
): CurrentClientApplicationPlanV1 {
  const plan = workTimed("program.normalize-application-plan", () =>
    ownCurrentClientApplicationPlanV1(value),
  );
  if (workObserved()) {
    workCount(
      "program.normalize-application-plan.rows",
      plan.bindings.length + plan.renames.length + plan.disposals.length,
    );
  }
  return plan;
}

function ownCurrentClientApplicationPlanV1(
  value: CurrentClientApplicationPlanV1,
): CurrentClientApplicationPlanV1 {
  if (
    value.revision !== 1 ||
    !Array.isArray(value.bindings) ||
    !Array.isArray(value.renames) ||
    !Array.isArray(value.disposals)
  ) {
    throw new TypeError("current client application plan is malformed");
  }
  const sourceTarget = certifiedSourceTargetV1(value.sourceTarget);
  const imageId = asReleaseImageId(value.imageId);
  const predecessorImageId =
    value.predecessorImageId === null ? null : asReleaseImageId(value.predecessorImageId);
  if ((sourceTarget.correspondenceId === undefined) !== (predecessorImageId === null)) {
    throw new TypeError("current client application predecessor differs from source target");
  }
  const ownPath = validateCurrentClientRuntimePathV1;
  const render = (path: CurrentClientRuntimePathV1): string => JSON.stringify(path);
  const compatibleRenamePaths = (
    from: CurrentClientRuntimePathV1,
    to: CurrentClientRuntimePathV1,
  ): boolean =>
    from.length === to.length &&
    from.every((link, index) => {
      const next = to[index]!;
      return (
        link.kind === next.kind &&
        (link.kind !== "show" || (next.kind === "show" && link.branch === next.branch))
      );
    });
  const ownSlot = (value: unknown, at: string): SlotId => {
    if (typeof value !== "string" || value.length === 0) throw new TypeError(`${at} is invalid`);
    return value;
  };
  const renames = value.renames.map((row, index) =>
    Object.freeze({
      from: ownPath(row.from, `renames[${index}].from`),
      to: ownPath(row.to, `renames[${index}].to`),
      declarationSlot: ownSlot(row.declarationSlot, `renames[${index}].declarationSlot`),
    }),
  );
  const disposals = value.disposals.map((row, index) =>
    Object.freeze({
      path: ownPath(row.path, `disposals[${index}].path`),
      declarationSlot: ownSlot(row.declarationSlot, `disposals[${index}].declarationSlot`),
    }),
  );
  if (renames.some((row) => !compatibleRenamePaths(row.from, row.to))) {
    throw new TypeError("current client application rename is structurally incompatible");
  }
  const seen = new Set<string>();
  const bindings = value.bindings.map((binding, index) => {
    const address = validateAuthoredSiteAddress(binding.address);
    if (
      address.rosterId !== sourceTarget.rosterId ||
      !Array.isArray(binding.runtimePath) ||
      binding.runtimePath.length === 0
    ) {
      throw new TypeError(`current client application binding[${index}] is malformed`);
    }
    const runtimePath = ownPath(binding.runtimePath, `bindings[${index}].runtimePath`);
    const key = `${refKey(address)}\0${render(runtimePath)}`;
    if (seen.has(key)) throw new TypeError("current client application binding is duplicated");
    seen.add(key);
    return Object.freeze({
      address,
      declarationSlot: ownSlot(binding.declarationSlot, `bindings[${index}].declarationSlot`),
      runtimePath,
    });
  });
  bindings.sort((left, right) => {
    const a = `${refKey(left.address)}\0${render(left.runtimePath)}`;
    const b = `${refKey(right.address)}\0${render(right.runtimePath)}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const renameKey = (row: CurrentClientRuntimeRenameV1) =>
    `${render(row.from)}\0${render(row.to)}\0${row.declarationSlot}`;
  const disposalKey = (row: CurrentClientRuntimeDisposalV1) =>
    `${render(row.path)}\0${row.declarationSlot}`;
  const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  renames.sort((left, right) => compare(renameKey(left), renameKey(right)));
  disposals.sort((left, right) => compare(disposalKey(left), disposalKey(right)));
  if (
    renames.some((row, index) => index > 0 && renameKey(row) === renameKey(renames[index - 1]!))
  ) {
    throw new TypeError("current client application rename is duplicated");
  }
  if (
    disposals.some(
      (row, index) => index > 0 && disposalKey(row) === disposalKey(disposals[index - 1]!),
    )
  ) {
    throw new TypeError("current client application disposal is duplicated");
  }
  return Object.freeze({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    bindings: Object.freeze(bindings),
    renames: Object.freeze(renames),
    disposals: Object.freeze(disposals),
  });
}

/** Canonical bytes used when another identity-bearing carrier binds this plan. */
export function encodeCurrentClientApplicationPlanV1(
  value: CurrentClientApplicationPlanV1,
): Uint8Array {
  return APPLICATION_PLAN_ENCODER.encode(
    JSON.stringify([APPLICATION_PLAN_DOMAIN, currentClientApplicationPlanV1(value)]),
  );
}

export function decodeCurrentClientApplicationPlanV1(
  bytes: Uint8Array,
): CurrentClientApplicationPlanV1 {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("current client application plan bytes must be Uint8Array");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(APPLICATION_PLAN_DECODER.decode(bytes)) as unknown;
  } catch {
    throw new TypeError("current client application plan bytes are malformed");
  }
  if (!Array.isArray(decoded) || decoded.length !== 2 || decoded[0] !== APPLICATION_PLAN_DOMAIN) {
    throw new TypeError("current client application plan domain is invalid");
  }
  const plan = currentClientApplicationPlanV1(decoded[1] as CurrentClientApplicationPlanV1);
  const canonical = encodeCurrentClientApplicationPlanV1(plan);
  if (canonical.length !== bytes.length || canonical.some((byte, index) => byte !== bytes[index])) {
    throw new TypeError("current client application plan bytes are noncanonical");
  }
  return plan;
}
