// Page-context fixtures: snapshots as a page encodes them, and the host's
// running bases as a port whose values a test changes.
import {
  encodePageContextV1,
  type ProgramObservationSourceBasisV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type PageContextIncompleteReasonV1,
  type PageContextSnapshotV1,
  type PageContextCaptureV1,
  type PageTargetCaptureV1,
  type RenderedInstanceV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";

import type { PageContextHostPortV1 } from "@karst/classifier/page-context-host";

const hex = (digit: string) => digit.repeat(32);
export const RUNNING_VERSION = `b3:${hex("1")}` as const;
/** The running record's promotion cursor: what a current server row names. */
export const RUNNING_CURSOR = Object.freeze({ epoch: "epoch-1", seq: 3 });
/** The running release's client image: what a current client registration names. */
const RUNNING_IMAGE = `b3:${hex("9")}` as const;
export const PROJECT_PAGE: ObservationBasisV1 = {
  kind: "project",
  versionId: RUNNING_VERSION,
  clientImageId: RUNNING_IMAGE,
};
/** A head no source facts have: these ports' project links join nothing. */
const UNJOINED_HEAD = Object.freeze({
  sessionId: "unjoined",
  walEpoch: "unjoined",
  seq: 0,
  projectId: `npr2_b3:${hex("0")}` as const,
});
/** The program mount of program `orders` on the page. */
export const ORDERS_MOUNT: ObservationBasisV1 = {
  kind: "program-mount",
  activationId: "activation-orders",
  programRevisionId: `mpr1_b3:${hex("a")}`,
  siteRosterId: `b3:${hex("b")}`,
};
export const ORDERS_SOURCE: ProgramObservationSourceBasisV1 = {
  kind: "program",
  programId: "orders",
  revisionId: `mpr1_b3:${hex("a")}`,
  sourceId: `b3:${hex("c")}`,
};
/** A second program's mount. */
export const BILLING_MOUNT: ObservationBasisV1 = {
  kind: "program-mount",
  activationId: "activation-billing",
  programRevisionId: `mpr1_b3:${hex("d")}`,
  siteRosterId: `b3:${hex("e")}`,
};
const BILLING_SOURCE: ProgramObservationSourceBasisV1 = {
  kind: "program",
  programId: "billing",
  revisionId: `mpr1_b3:${hex("d")}`,
  sourceId: `b3:${hex("f")}`,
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

/** An exact resolution of `at`, placed by `uses` (innermost first). */
export function exact(
  at: SourceOccurrenceV1,
  ...uses: SourceOccurrenceV1[]
): ObservationResolutionV1 {
  return { kind: "exact", occurrence: at, instance: null, uses: { links: uses, end: null } };
}

/** The project `<h3>` of `InfoCard`, rendered by the project use `App` s4 (Orders) or s5 (Customers). */
export const H3 = occurrence("intrinsic", PROJECT_PAGE, "src/info-card.tsx", "InfoCard", "s3");
export const ORDERS_USE = occurrence("component-use", PROJECT_PAGE, "src/app.tsx", "App", "s4");
export const CUSTOMERS_USE = occurrence("component-use", PROJECT_PAGE, "src/app.tsx", "App", "s5");
/** A program `orders` use of the project `InfoCard`, and an element of the program itself. */
export const ORDERS_CARD_USE = occurrence(
  "component-use",
  ORDERS_MOUNT,
  "src/index.tsx",
  "OrdersPage",
  "s2",
);
export const ORDERS_CELL = occurrence(
  "intrinsic",
  ORDERS_MOUNT,
  "src/index.tsx",
  "OrdersPage",
  "s7",
);
export const BILLING_CELL = occurrence(
  "intrinsic",
  BILLING_MOUNT,
  "src/index.tsx",
  "BillingPage",
  "s1",
);

/** A mounted instance of `InfoCard` placed by `uses` (innermost first). */
export function mounted(...uses: SourceOccurrenceV1[]): MountedInstanceV1 {
  return {
    instance: {} as RenderedInstanceV1,
    parent: null,
    uses: { links: uses, end: null },
    mount: uses.length > 0 ? "use" : "entry",
    component: {
      basis: PROJECT_PAGE,
      declaration: { scope: "module", modulePath: "src/info-card.tsx", localName: "InfoCard" },
    },
  };
}

export interface PageFixtureV1 {
  readonly route?: string;
  readonly tracking?: boolean;
  readonly automatic?: boolean;
  readonly bases?: readonly ObservationBasisV1[];
  readonly instances?: readonly MountedInstanceV1[];
  readonly elements?: readonly {
    readonly resolution: ObservationResolutionV1;
    readonly text: string;
    readonly inViewport?: boolean;
  }[];
  readonly selections?: readonly {
    readonly resolution: ObservationResolutionV1;
    readonly text: string;
    readonly part?: string | null;
  }[];
  /** An observation's targets; none: a send-time snapshot. */
  readonly targets?: readonly PageTargetCaptureV1[];
  /** Errors the page's error boundaries show a fallback for. */
  readonly caught?: PageContextCaptureV1["caught"];
  readonly incomplete?: readonly {
    readonly reason: PageContextIncompleteReasonV1;
    readonly count: number;
  }[];
}

/** A snapshot of `/orders` as the page encodes it. */
export function pageSnapshot(fixture: PageFixtureV1 = {}): PageContextSnapshotV1 {
  return encodePageContextV1({
    route: fixture.route ?? "/orders?page=2",
    title: "Orders",
    tracking: fixture.tracking ?? true,
    automatic: fixture.automatic ?? true,
    bases: fixture.bases ?? [PROJECT_PAGE, ORDERS_MOUNT],
    instances: fixture.instances ?? [],
    elements: (fixture.elements ?? []).map((row) => ({
      ...row,
      inViewport: row.inViewport ?? true,
    })),
    selections: (fixture.selections ?? []).map((row) => ({ ...row, part: row.part ?? null })),
    ...(fixture.targets === undefined ? {} : { targets: fixture.targets }),
    ...(fixture.caught === undefined ? {} : { caught: fixture.caught }),
    incomplete: fixture.incomplete ?? [],
  }).snapshot;
}

/** The host's running bases; a test changes `state` to move them. `current` counts per-program lookups. */
export function pagePort(
  state: {
    tracking: boolean;
    version: string | undefined;
    image?: string;
    serverCursor?: { epoch: string; seq: number } | undefined;
    programs: Map<string, ProgramObservationSourceBasisV1 | null>;
  } = {
    tracking: true,
    version: RUNNING_VERSION,
    serverCursor: RUNNING_CURSOR,
    programs: new Map([
      ["orders", ORDERS_SOURCE],
      ["billing", BILLING_SOURCE],
    ]),
  },
) {
  const lookups: string[] = [];
  const mounts = new Map(
    [
      [ORDERS_MOUNT, ORDERS_SOURCE],
      [BILLING_MOUNT, BILLING_SOURCE],
    ].map(([mount, source]) => [JSON.stringify(mount), source as ProgramObservationSourceBasisV1]),
  );
  const port: PageContextHostPortV1 = {
    get tracking() {
      return state.tracking;
    },
    runningSource: () =>
      state.version === undefined || state.serverCursor === undefined
        ? undefined
        : {
            versionId: state.version,
            clientImageId: state.image ?? RUNNING_IMAGE,
            head: UNJOINED_HEAD,
            serverCursor: state.serverCursor,
          },
    programBasis: async (basis) => mounts.get(JSON.stringify(basis)),
    async programCurrent(programId) {
      lookups.push(programId);
      return state.programs.get(programId) ?? null;
    },
  };
  return { port, state, lookups };
}
