// A scripted page observation for panel tests: the panel's own logic (labels, chooser, stale
// picks, highlights) over resolutions a test sets. The runtime that produces real resolutions is
// tested over production renderers in `client-compiler/test/page-observation.test.ts`.
import type {
  ObservationHeadV1,
  PageObservationRuntime,
} from "@karst/client-runtime/page-observation";
import {
  authoredSiteRefKey,
  observationBasisKeyV1,
  type ObservationBasisV1,
  type ObservationEventV1,
  type ObservationResolutionV1,
  type RenderedMatchV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
  type UsePathV1,
} from "@karst/atlas";

const PAGE = Symbol.for("karst.runtime-observation.page");

export const PROJECT: ObservationBasisV1 = {
  kind: "project",
  versionId: `b3:${"1".repeat(32)}`,
  clientImageId: `b3:${"9".repeat(32)}`,
};
export const SUCCESSOR: ObservationBasisV1 = {
  kind: "project",
  versionId: `b3:${"2".repeat(32)}`,
  clientImageId: `b3:${"8".repeat(32)}`,
};
export const PROGRAM: ObservationBasisV1 = {
  kind: "program-mount",
  activationId: "activation-1",
  programRevisionId: `mpr1_b3:${"a".repeat(32)}`,
  siteRosterId: `b3:${"b".repeat(32)}`,
};

export function occurrence(
  kind: SourceOccurrenceKindV1,
  basis: ObservationBasisV1,
  modulePath: string,
  localName: string,
  siteId: string,
): SourceOccurrenceV1 {
  return {
    kind,
    basis,
    site: {
      container: { kind: "declaration", declaration: { scope: "module", modulePath, localName } },
      siteId,
    },
  };
}
export const path = (...links: SourceOccurrenceV1[]): UsePathV1 => ({ links, end: null });
export const exact = (at: SourceOccurrenceV1, uses: UsePathV1): ObservationResolutionV1 => ({
  kind: "exact",
  occurrence: at,
  instance: null,
  uses,
});
const key = (at: SourceOccurrenceV1): string =>
  `${at.kind}\0${observationBasisKeyV1(at.basis)}\0${authoredSiteRefKey(at.site)}`;

export interface StubPage {
  readonly page: PageObservationRuntime;
  resolveAs(node: Node, resolution: ObservationResolutionV1): void;
  head(at: SourceOccurrenceV1, head: ObservationHeadV1): void;
  mount(
    basis: ObservationBasisV1,
    info: { readonly programId?: string; readonly container?: Node },
  ): void;
  matchesAs(at: SourceOccurrenceV1, matches: readonly RenderedMatchV1<Node>[]): void;
  /** Deliver one committed batch to subscribers. */
  emit(events: readonly ObservationEventV1[]): void;
  listeners(): number;
  /** The bases the page runs now (default: the project's). */
  setBases(bases: readonly ObservationBasisV1[]): void;
  /** How many times `resolve` was called. */
  resolves(): number;
  /** Restore the document's previous observation. */
  restore(): void;
}

/** Install a scripted observation as the document's (`installedPageObservation`). */
export function installStubPage(): StubPage {
  const slot = globalThis as Record<symbol, unknown>;
  const previous = slot[PAGE];
  const resolutions = new Map<Node, ObservationResolutionV1>();
  const heads = new Map<string, ObservationHeadV1>();
  const mounts = new Map<string, { readonly programId?: string; readonly container?: Node }>();
  const matches = new Map<string, readonly RenderedMatchV1<Node>[]>();
  const listeners = new Set<(events: readonly ObservationEventV1[]) => void>();
  let bases: readonly ObservationBasisV1[] = [PROJECT];
  let resolves = 0;
  const page = {
    tracking: true,
    bases: () => bases,
    resolve: (node: Node) => {
      resolves += 1;
      return resolutions.get(node) ?? { kind: "unavailable", reason: "unregistered-node" };
    },
    head: (at: SourceOccurrenceV1) => heads.get(key(at)),
    programMount: (basis: ObservationBasisV1) => mounts.get(observationBasisKeyV1(basis)),
    matches: (at: SourceOccurrenceV1) => matches.get(key(at)) ?? [],
    instances: () => [],
    caught: () => [],
    subscribe: (listener: (events: readonly ObservationEventV1[]) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as PageObservationRuntime;
  slot[PAGE] = page;
  return {
    page,
    resolveAs: (node, resolution) => {
      resolutions.set(node, resolution);
    },
    head: (at, head) => {
      heads.set(key(at), head);
    },
    mount: (basis, info) => {
      mounts.set(observationBasisKeyV1(basis), info);
    },
    matchesAs: (at, rows) => {
      matches.set(key(at), rows);
    },
    emit: (events) => {
      for (const listener of [...listeners]) listener(events);
    },
    listeners: () => listeners.size,
    setBases: (next) => {
      bases = next;
    },
    resolves: () => resolves,
    restore: () => {
      slot[PAGE] = previous;
    },
  };
}

/**
 * The InfoCard page: `<h3>` in InfoCard rendered by two uses in App (Orders, Customers), and a
 * catalog `Button` used in Toolbar, used in App. Returns the nodes and occurrences.
 */
export function infoCardPage(stub: StubPage, mount: HTMLElement) {
  mount.innerHTML =
    '<div class="card"><h3>Orders</h3></div><div class="card"><h3>Customers</h3></div><nav><button><span>Save</span></button></nav>';
  const [orders, customers] = [...mount.querySelectorAll("h3")];
  const heading = occurrence("intrinsic", PROJECT, "src/info-card.tsx", "InfoCard", "s3");
  const ordersUse = occurrence("component-use", PROJECT, "src/app.tsx", "App", "s4");
  const customersUse = occurrence("component-use", PROJECT, "src/app.tsx", "App", "s5");
  const buttonUse = occurrence("component-use", PROJECT, "src/toolbar.tsx", "Toolbar", "s2");
  const toolbarUse = occurrence("component-use", PROJECT, "src/app.tsx", "App", "s6");
  stub.resolveAs(orders!, exact(heading, path(ordersUse)));
  stub.resolveAs(customers!, exact(heading, path(customersUse)));
  const button = mount.querySelector("button")!;
  stub.resolveAs(button, exact(buttonUse, path(toolbarUse)));
  stub.resolveAs(button.firstElementChild!, exact(buttonUse, path(toolbarUse)));
  stub.head(heading, { kind: "intrinsic", tag: "h3" });
  const infoCard = {
    kind: "component",
    name: "InfoCard",
    members: [],
    definition: { scope: "module", modulePath: "src/info-card.tsx", localName: "InfoCard" },
  } as const;
  stub.head(ordersUse, infoCard);
  stub.head(customersUse, infoCard);
  stub.head(buttonUse, {
    kind: "package",
    name: "Button",
    members: [],
    specifier: "karst/catalog",
  });
  stub.head(toolbarUse, {
    kind: "component",
    name: "Toolbar",
    members: [],
    definition: { scope: "module", modulePath: "src/toolbar.tsx", localName: "Toolbar" },
  });
  return {
    orders: orders!,
    customers: customers!,
    button,
    heading,
    ordersUse,
    customersUse,
    buttonUse,
    toolbarUse,
  };
}
