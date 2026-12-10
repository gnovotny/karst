import {
  currentClientApplicationPlanV1,
  resolveAuthoredSiteAddress,
  validateAuthoredSiteRoster,
  type AuthoredSiteRoster,
  type AuthoredSiteRef,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type CurrentClientAuthoredSiteBindingV1,
  type ReleaseImageId,
  type DirectProjectCorrespondenceV3,
} from "@karst/atlas";
import type { ClientRevisionPublicationOwnerV1 } from "@karst/authoring/project-session";

type CompiledBinding = ClientRevisionPublicationOwnerV1["authoredSiteBindings"][number];
type PlanBinding = CurrentClientAuthoredSiteBindingV1;

function refKey(ref: AuthoredSiteRef): string {
  const owner =
    ref.container.kind === "module"
      ? `m:${ref.container.modulePath}`
      : `d:${ref.container.declaration.modulePath}#${ref.container.declaration.localName}`;
  return `${owner}\0${ref.siteId}`;
}

function renderRuntimePath(
  path: ClientRevisionPublicationOwnerV1["authoredSiteBindings"][number]["runtimePath"],
): string {
  return JSON.stringify(path);
}

function compatibleRuntimePaths(
  before: ClientRevisionPublicationOwnerV1["authoredSiteBindings"][number]["runtimePath"],
  after: ClientRevisionPublicationOwnerV1["authoredSiteBindings"][number]["runtimePath"],
): boolean {
  return (
    before.length === after.length &&
    before.length > 0 &&
    before.every((link, index) => {
      const next = after[index]!;
      return (
        link.kind === next.kind &&
        (link.kind !== "show" || (next.kind === "show" && link.branch === next.branch))
      );
    })
  );
}

function sameHead(left: AuthoredSiteRoster["head"], right: AuthoredSiteRoster["head"]): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

/**
 * The predecessor closure carries only the application plan's own binding
 * shape (no `declarationBase`; a release upgrade retains no compiler
 * output), while the current closure carries the full emitted binding. Both
 * satisfy this read-only shape, so one index walk serves either.
 */
function indexedBindings<Row extends CurrentClientAuthoredSiteBindingV1>(
  value: { readonly authoredSiteBindings: readonly Row[] } | undefined,
): Map<string, readonly Row[]> {
  const result = new Map<string, readonly Row[]>();
  for (const row of value?.authoredSiteBindings ?? []) {
    const key = refKey(row.address.ref);
    const prior = result.get(key) ?? [];
    result.set(key, Object.freeze([...prior, row]));
  }
  for (const [key, rows] of result) {
    result.set(
      key,
      Object.freeze(
        [...rows].sort((left, right) => {
          const a = renderRuntimePath(left.runtimePath);
          const b = renderRuntimePath(right.runtimePath);
          return a < b ? -1 : a > b ? 1 : 0;
        }),
      ),
    );
  }
  return result;
}

function stampedBinding(
  roster: AuthoredSiteRoster,
  binding: CompiledBinding | PlanBinding,
  side: "current" | "previous",
): PlanBinding {
  const address =
    "address" in binding
      ? binding.address
      : Object.freeze({ rosterId: roster.rosterId, ref: binding.ref });
  const row = resolveAuthoredSiteAddress(roster, address, "element");
  if (
    "contentId" in binding &&
    (row.contentId !== binding.contentId ||
      JSON.stringify(row.head) !== JSON.stringify(binding.head))
  ) {
    throw new TypeError(`${side} client application binding differs from its roster row`);
  }
  if (
    row.head.kind !== "component" &&
    row.head.kind !== "lexical" &&
    row.head.kind !== "control-flow"
  ) {
    throw new TypeError(`${side} client application binds a source-only roster row`);
  }
  return Object.freeze({
    address,
    declarationSlot: binding.declarationSlot,
    runtimePath: binding.runtimePath,
  });
}

/** Project verified source correspondence onto the current executor's actual emitted paths. */
export function deriveCurrentClientApplicationPlanV1(input: {
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly current: ClientRevisionPublicationOwnerV1;
  readonly currentRoster: AuthoredSiteRoster;
  /**
   * A release upgrade retains only its prior application plan's own binding
   * shape, not compiler output, so this accepts either that shape or the
   * full emitted binding.
   */
  readonly previous?: { readonly authoredSiteBindings: readonly (CompiledBinding | PlanBinding)[] };
  readonly previousRoster?: AuthoredSiteRoster;
  readonly correspondence?: DirectProjectCorrespondenceV3;
}): CurrentClientApplicationPlanV1 {
  const currentRoster = validateAuthoredSiteRoster(input.currentRoster);
  const previousRoster =
    input.previousRoster === undefined
      ? undefined
      : validateAuthoredSiteRoster(input.previousRoster);
  if (
    currentRoster.rosterId !== input.sourceTarget.rosterId ||
    !sameHead(currentRoster.head, input.sourceTarget.head)
  ) {
    throw new TypeError("current client application roster differs from source target");
  }
  if (
    (input.previous === undefined) !== (previousRoster === undefined) ||
    (input.previous === undefined) !== (input.predecessorImageId === null)
  ) {
    throw new TypeError("current client application predecessor closure is incomplete");
  }
  const currentBindings = input.current.authoredSiteBindings.map((binding) =>
    stampedBinding(currentRoster, binding, "current"),
  );
  const previousBindings = input.previous?.authoredSiteBindings.map((binding) =>
    stampedBinding(previousRoster!, binding, "previous"),
  );
  const previous = indexedBindings(
    previousBindings === undefined ? undefined : { authoredSiteBindings: previousBindings },
  );
  const current = indexedBindings({ authoredSiteBindings: currentBindings });
  const renames: CurrentClientApplicationPlanV1["renames"][number][] = [];
  const disposals: CurrentClientApplicationPlanV1["disposals"][number][] = [];
  const disposeBinding = (binding: PlanBinding): void => {
    disposals.push(
      Object.freeze({
        path: binding.runtimePath,
        declarationSlot: binding.declarationSlot,
      }),
    );
  };
  const dispose = (ref: AuthoredSiteRef): void => {
    for (const binding of previous.get(refKey(ref)) ?? []) disposeBinding(binding);
  };
  if (input.correspondence !== undefined) {
    const correspondence = input.correspondence;
    if (
      previousRoster === undefined ||
      correspondence.correspondenceId !== input.sourceTarget.correspondenceId ||
      correspondence.previousRosterId !== previousRoster.rosterId ||
      correspondence.nextRosterId !== currentRoster.rosterId ||
      !sameHead(correspondence.fromHead, previousRoster.head) ||
      !sameHead(correspondence.toHead, currentRoster.head)
    ) {
      throw new TypeError("current client application correspondence differs from source target");
    }
    // A preserved row has one binding per placement of its declaration. Pair each predecessor
    // placement with the successor binding of the paired row under its TRANSLATED parent path,
    // top-down, never by sort order: once edited declarations keep their sites, a
    // placing declaration's usages can shift (`s9`, `s10` becoming `s10`, `s11`), and sorted
    // position would swap the two placements' instances. A placement with no counterpart under
    // its translated parent is disposed on its own.
    const successorOf = new Map<string, AuthoredSiteRef>();
    for (const row of correspondence.authoredSites) {
      if (row.kind === "preserve") successorOf.set(refKey(row.previous), row.next);
      else if (row.kind !== "add") dispose(row.previous);
    }
    // A placement is its row, its parent path and its own link pattern: a `<Show>` binds one path
    // per branch and a `<For>` one per row body and fallback, all under one parent.
    const placementKey = (
      next: string,
      parent: string,
      path: PlanBinding["runtimePath"],
    ): string => {
      const link = path.at(-1)!;
      return JSON.stringify([next, parent, link.kind, link.kind === "show" ? link.branch : null]);
    };
    const successors = new Map<string, PlanBinding | null>();
    for (const [key, bindings] of current) {
      for (const binding of bindings) {
        const placement = placementKey(
          key,
          renderRuntimePath(binding.runtimePath.slice(0, -1)),
          binding.runtimePath,
        );
        // Two successor bindings of one placement cannot be told apart.
        successors.set(placement, successors.has(placement) ? null : binding);
      }
    }
    const pending = [...previous]
      .flatMap(([key, bindings]) => {
        const next = successorOf.get(key);
        return next === undefined
          ? []
          : bindings.map((binding) => [refKey(next), binding] as const);
      })
      .sort(
        ([, left], [, right]) =>
          left.runtimePath.length - right.runtimePath.length ||
          (renderRuntimePath(left.runtimePath) < renderRuntimePath(right.runtimePath) ? -1 : 1),
      );
    const empty = renderRuntimePath(Object.freeze([]));
    const translation = new Map<string, string>([[empty, empty]]);
    for (const [next, from] of pending) {
      const parent = translation.get(renderRuntimePath(from.runtimePath.slice(0, -1)));
      const to =
        parent === undefined
          ? undefined
          : (successors.get(placementKey(next, parent, from.runtimePath)) ?? undefined);
      if (
        to === undefined ||
        to.declarationSlot !== from.declarationSlot ||
        !compatibleRuntimePaths(from.runtimePath, to.runtimePath)
      ) {
        disposeBinding(from);
        continue;
      }
      translation.set(renderRuntimePath(from.runtimePath), renderRuntimePath(to.runtimePath));
      if (renderRuntimePath(from.runtimePath) === renderRuntimePath(to.runtimePath)) continue;
      renames.push(
        Object.freeze({
          from: from.runtimePath,
          to: to.runtimePath,
          declarationSlot: from.declarationSlot,
        }),
      );
    }
  } else if (input.previous !== undefined) {
    throw new TypeError("successor client application omitted verified correspondence");
  } else if (input.sourceTarget.correspondenceId !== undefined) {
    throw new TypeError("opening current client application names a correspondence");
  }
  const bindings = currentBindings;
  return currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget: input.sourceTarget,
    imageId: input.imageId,
    predecessorImageId: input.predecessorImageId,
    bindings,
    renames,
    disposals,
  });
}
