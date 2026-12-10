// @vitest-environment jsdom
//
// Native Router navigation over admitted route-level Frames, end to end in the browser
// runtime: the real Router (next.31) and Frames (rc.11 fork), the island runtime's per-level
// Router (`ui-route-navigation.ts`) and the shell's navigation coordinator
// (`browser-shell/src/project-ui-navigation.ts`). The host is TEST-LOCAL: the correlation
// ledger (`UiNavigationCorrelationV1`) admits intents and issues levels, and each level delivery is
// a hand-driven admitted NDJSON stream (open, envelope/native pairs, terminal witness).
//
// Route table:
//   shell     ""              server  pathless app shell (Router's pathless route: no segment)
//   project   "/projects/:id" server  project layout; its outlet holds the client level
//   client    "/"             client  ProjectClient: editable island, provider, authored Errored/Loading
//   tasks     "/tasks"        server  leaf layout
//   tasksLeaf "/"             client  Leaf (consumes the provider)
//   settings  "/settings"     server  leaf layout
//   settingsLeaf "/"          client  Leaf
//   other     "/other"        server  a sibling of the project layout (replaces the client level)
//   item      "/items/:itemId" server leaf with a child-only param
//   section   "/sections"     client  Section: a client sub-layout whose child owns a param
//   sectionItem "/:itemId"    server  leaf below the client sub-layout
//
// The project layout's `Island` crossing (plan slot) renders in the tasks level with `island: true`.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createContext,
  Errored,
  getOwner,
  Loading,
  onCleanup,
  useContext,
} from "solid-js";
import { render, type JSX } from "@solidjs/web";
import { applyFrameResponse, createFrameHost } from "@solidjs/web/frames";
import {
  browserHistory,
  createBeforeLeave,
  createRouter,
  defineRoutes,
  serverRouteComponent,
  useBeforeLeave,
  useNavigate,
} from "@solidjs/router";
import { hashCanonicalId } from "@karst/crypto";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  UiDeliveryProtocolErrorV1,
  UiDeliveryTranscriptV1,
  UiNavigationCorrelationV1,
  admitUiPlanV1,
  authoredSiteRoster,
  encodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryDigestV1,
  encodeUiDeliveryLineV1,
  encodeUiPlanV1,
  uiDeliveryPayloadHashV1,
  uiNativeSlotAddressV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  type AuthoredSiteRosterRow,
  type NativeSolidDataOperations,
  type UiDeliveryFrameV1,
  type UiDeliveryOpenV1,
  type UiNavigationIntentV1,
  type UiPlanV1,
  type UiRouteLevelTargetV1,
} from "@karst/atlas";

import {
  createUiRouteLevels,
  uiAuthoredErrorOwnerV1,
  uiServerRouteBrandV1,
} from "../../src/image/ui-route-navigation";
import {
  publishRecordRoutesV1,
  retractRecordRouteMapV1,
} from "../../src/image-shared/record-routes";
import { recordHref } from "../../../catalog/src/solid/record-routes";
import { installClientExecution } from "../../src/image/install";
import { beginPatch } from "../../src/image/patch-transaction";
import * as backend from "../../src/image/web-backend";
import type { SiteRecord, SlotId } from "@karst/atlas";
import { createProjectUiNavigation } from "../../../browser-shell/src/project-ui-navigation";
import {
  ProjectUiRecoveryUnavailableErrorV1,
  type ProjectBrowserTransport,
} from "../../../browser-shell/src/project-browser-transport";
import type { ProjectBrowserReleaseV1 } from "../../../browser-shell/src/project-browser-protocol";
import type { ProjectUiRecoverRequestV1 } from "../../../browser-shell/src/project-ui-delivery-protocol";

/** Solid's frame wire: a slot record of one batch. */
function wireSlot(slot: { readonly key: string; readonly args: unknown }): Record<string, unknown> {
  return { [`slot:${slot.key}`]: { kind: "slot", args: slot.args } };
}

/** Solid's frame wire: a batch holding the root's markup. */
function wireHtml(id: string, version: number, value: string) {
  return { id, version, r: { "": { kind: "html", value } } };
}

/** What a wire message is, for ordered assertions: its type, or its batch's first record. */
function wireKind(chunk: { readonly type?: string; readonly r?: object }): string {
  if (chunk.type !== undefined) return chunk.type;
  const [first] = Object.keys(chunk.r ?? {});
  return first === "" ? "html" : (first ?? "empty");
}

const encoder = new TextEncoder();
const digest = (value: string) => hashCanonicalId("b3:", encoder.encode(value));
const imageId = digest("image-A");
const versionId = digest("version-A");
const clientId = `pbc1_${"1".repeat(32)}`;
const cursor = { epoch: "host", seq: 1 };
// The certified server-only successor B a levelled promotion streams.
const imageB = digest("image-B");
const versionB = digest("version-B");
const cursorB = { epoch: "host", seq: 2 };
const scope = `cse1_${digest("scope")}`;
const release: ProjectBrowserReleaseV1 = {
  projectId: `npr2_b3:${"3".repeat(32)}`,
  versionId,
  publicationRef: `pp1_b3:${"4".repeat(32)}`,
  revision: {
    path: "/assets/client-revision.json",
    digest: digest("revision"),
    bytes: 8,
    mediaType: "application/json",
  },
  stylesheet: {
    path: "/__karst/stylesheet/style.css",
    digest: digest("style"),
    bytes: 5,
    mediaType: "text/css",
  },
} as ProjectBrowserReleaseV1;
const releaseB: ProjectBrowserReleaseV1 = { ...release, versionId: versionB };

// ---------------------------------------------------------------- admitted plan and native data

const LEVELS = [
  ["shell", "", ["project", "other"], "server", "Shell"],
  ["project", "/projects/:id", ["client"], "server", "Project"],
  ["client", "/", ["tasks", "settings", "item", "section"], "client", "ProjectClient"],
  ["tasks", "/tasks", ["tasksLeaf"], "server", "Tasks"],
  ["tasksLeaf", "/", [], "client", "Leaf"],
  ["settings", "/settings", ["settingsLeaf"], "server", "Settings"],
  ["settingsLeaf", "/", [], "client", "SettingsLeaf"],
  ["other", "/other", [], "server", "Other"],
  ["item", "/items/:itemId", [], "server", "Item"],
  ["section", "/sections", ["sectionItem"], "client", "Section"],
  ["sectionItem", "/:itemId", [], "server", "SectionItem"],
] as const;
const PARAMS: Record<string, readonly string[]> = {
  shell: [],
  project: ["id"],
  client: ["id"],
  tasks: ["id"],
  tasksLeaf: ["id"],
  settings: ["id"],
  settingsLeaf: ["id"],
  other: [],
  item: ["id", "itemId"],
  section: ["id"],
  sectionItem: ["id", "itemId"],
};
/** `Island` is a client declaration the tasks level crosses into (a plan slot), not a route level. */
const names = [...new Set(LEVELS.map((level) => level[4])), "Island"];
const rows: AuthoredSiteRosterRow[] = names.map((localName, index) => ({
  kind: "declaration",
  nfKind: "ComponentDecl",
  ref: { container: { kind: "module", modulePath: "app.tsx" }, siteId: `s${index}` },
  sourceParent: null,
  occurrencePath: [{ parentKind: "Module", role: "statement", index }],
  contentId: digest(localName),
  span: { start: index * 100, end: index * 100 + 90 },
  declarations: [{ scope: "module", modulePath: "app.tsx", localName }],
}));
const roster = authoredSiteRoster({
  revision: 1,
  head: {
    sessionId: "s",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${digest("project").slice(3)}`,
  },
  rows,
});
const siteOf = (name: string) => rows[names.indexOf(name as never)]!.ref;
const nativeData = {
  revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  serverReferences: [],
  queries: [],
  actions: [],
  reads: [],
  activeView: [],
  exports: [],
  router: {
    rootRouteId: "shell",
    routes: LEVELS.map(([routeId, pathContract, children]) => ({
      routeId,
      pathContract,
      children: [...children],
      preloadQueryUseSiteIds: [],
    })),
  },
  routes: LEVELS.map(([routeId, pathContract], index) => ({
    routeId,
    pathContract,
    ...(index === 0
      ? {}
      : {
          parentRouteId: LEVELS.find((level) =>
            (level[2] as readonly string[]).includes(routeId),
          )![0],
        }),
  })),
};
const nativeBytes = encodeNativeSolidDataOperations(nativeData as never);
const browserEntryKey = `assets/${digest("browser").slice(3)}.js`;
const ISLAND_SLOT = { container: { kind: "module", modulePath: "app.tsx" }, siteId: "s99" };
const ISLAND_OCCURRENCE = {
  entryKey: "ui/server.js",
  declarationSlot: "app.tsx#Tasks",
  siteId: "s99",
  kind: "site",
} as const;
/** The tasks level's island crossing: its native slot address (`uiNativeSlotAddressV1`). */
const ISLAND_ADDRESS = uiNativeSlotAddressV1({ occurrence: ISLAND_OCCURRENCE } as never);
/** Its single occurrence key: the address, then the percent-encoded address as Frames' `$key`. */
const ISLAND_KEY = `${ISLAND_ADDRESS}#${encodeURIComponent(ISLAND_ADDRESS).replace(/%[0-9A-F]{2}/gu, (part) => part.toLowerCase())}`;
/**
 * `search`: levels that declare a search schema; `unbound`: levels Karst cannot stream;
 * `island`: the tasks level crosses into the client `Island` declaration; `component`: a route whose
 * component is another route's (one component, two route sites); `location`: location-reading levels.
 */
const makePlan = (
  options: {
    search?: readonly string[];
    unbound?: readonly string[];
    island?: boolean;
    entity?: boolean;
    component?: Readonly<Record<string, string>>;
    location?: readonly string[];
  } = {},
): UiPlanV1 =>
  admitUiPlanV1({
    revision: 1,
    sourceRosterId: roster.rosterId,
    compilerInputId: digest("inputs"),
    nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeBytes),
    browserEntryKey,
    entry: {
      server: { entryKey: "ui/server.js", exportName: "default", declarationSlot: "app.tsx#Shell" },
      client: null,
    },
    modules: [
      { entryKey: "ui/server.js", digest: digest("server"), side: "server" },
      { entryKey: browserEntryKey, digest: digest("browser"), side: "client" },
    ],
    sites: names.map((name) => {
      const client =
        name === "Island" || LEVELS.find((level) => level[4] === name)![3] === "client";
      return {
        site: siteOf(name),
        placement: client ? "client" : "server",
        initial: "ssr",
        server: {
          entryKey: "ui/server.js",
          exportName: "default",
          declarationSlot: `app.tsx#${name}`,
        },
        client: client
          ? { entryKey: browserEntryKey, exportName: "default", declarationSlot: `app.tsx#${name}` }
          : null,
        errorOwner: null,
        recovery: client ? "native-client" : "authored-error",
        queryUseSiteIds: [],
        reasons: [],
      };
    }),
    slots:
      options.island === true
        ? [
            {
              site: ISLAND_SLOT,
              parent: siteOf("Tasks"),
              component: siteOf("Island"),
              occurrence: ISLAND_OCCURRENCE,
              inputs: options.entity ? [{ name: "item", channel: "native-data" }] : [],
              key: options.entity ? "entity" : "single",
              ...(options.entity ? { entityKey: { input: "item", path: ["identity", "id"] } } : {}),
            },
          ]
        : [],
    regions: [],
    routeIds: LEVELS.map((level) => level[0]).sort(),
    queryUseSiteIds: [],
    routes: LEVELS.map(([routeId, , , render, name]) =>
      options.unbound?.includes(routeId)
        ? {
            routeId,
            component: null,
            render: "unbound" as const,
            params: PARAMS[routeId],
            search: false,
            slots: [],
            regions: [],
          }
        : {
            routeId,
            component: siteOf(options.component?.[routeId] ?? name),
            render,
            params: PARAMS[routeId],
            search: options.search?.includes(routeId) === true,
            ...(options.location?.includes(routeId) === true ? { location: true as const } : {}),
            slots: options.island === true && routeId === "tasks" ? [ISLAND_SLOT] : [],
            regions: [],
          },
    ).sort((a, b) => (a.routeId < b.routeId ? -1 : 1)),
    renderAuthority: "permissive-node-managed-reads",
    retention: "ineligible",
  });
const plan = makePlan();
const clientModules = [
  { entryKey: browserEntryKey, digest: digest("browser"), exportName: "*" },
  { entryKey: browserEntryKey, digest: digest("browser"), exportName: "default" },
];

const addressOf = (routeId: string, params: Record<string, string>) =>
  uiRouteLevelFrameAddressV1({ frameId: uiRouteLevelFrameIdV1(routeId), params });
const levelParams = (routeId: string, id: string, itemId?: string): Record<string, string> =>
  PARAMS[routeId]!.length === 0
    ? {}
    : PARAMS[routeId]!.includes("itemId")
      ? { id, itemId: itemId! }
      : { id };

// ---------------------------------------------------------------- test-local host

/** Server level markup; the outlet is Router's `children` slot range, after the level's island crossing if any. */
function levelHtml(
  routeId: string,
  id: string,
  label: string,
  island: boolean | readonly string[] = false,
): string {
  return (
    `<section data-view="${routeId}" data-id="${id}" data-label="${label}">${routeId} ${id} ${label}` +
    (island
      ? (island === true ? [ISLAND_KEY] : island)
          .map((key) => `<!--slot:${key}:start--><!--slot:${key}:end-->`)
          .join("")
      : "") +
    `<!--slot:children:start--><!--slot:children:end--></section>`
  );
}
/** Whether a plan's level renders the island crossing. */
const crosses = (selected: UiPlanV1, routeId: string): boolean =>
  selected.routes!.find((route) => route.routeId === routeId)!.slots.length !== 0;

/** Native Frame occurrence and revived props for the admitted entity selector. */
function islandRecords(
  plan: UiPlanV1,
  inputs: Map<string, unknown>,
  entities: readonly (string | number)[] = [1, "1"],
) {
  return plan.slots[0]?.key === "entity"
    ? entities.map((id) => {
        const key = `${ISLAND_ADDRESS}#${typeof id === "string" ? "s" : "n"}:${encodeURIComponent(
          String(id),
        ).replace(/%[0-9A-F]{2}/gu, (part) => part.toLowerCase())}`;
        const ref = `arg:${key}:item`;
        inputs.set(ref, { identity: { id } });
        return { key, args: { item: { $ref: ref } } };
      })
    : [{ key: ISLAND_KEY, args: {} }];
}

interface HostDelivery {
  readonly id: string;
  readonly routeId: string;
  readonly epoch: number;
  readonly target: UiRouteLevelTargetV1;
  readonly address: string;
  readonly signal: AbortSignal;
  html(label: string, entities?: readonly (string | number)[]): void;
  /** Native `complete` plus the terminal witness. */
  done(): void;
  error(message: string): void;
  abort(reason: "render-failed" | "superseded"): void;
  /** Raw outer line, for protocol faults. */
  raw(frame: UiDeliveryFrameV1): void;
}

function createHost(options: { ignoreAbort?: boolean; plan: UiPlanV1 }) {
  const planDigest = hashCanonicalId("b3:", encodeUiPlanV1(options.plan));
  const correlation = new UiNavigationCorrelationV1({
    url: { pathname: "/projects/7/tasks", search: "" },
    releaseImageId: imageId,
    versionId,
  });
  const intents: UiNavigationIntentV1[] = [];
  const slotInputs = new Map<string, unknown>();
  const deliveries: HostDelivery[] = [];
  const settled: Array<[string, string]> = [];
  const receipts: Array<{ epoch: number; result: string }> = [];
  const waiters = new Set<() => void>();
  let sequence = 0;
  let holdAdmission: Promise<void> | undefined;
  let holdOpen: Promise<void> | undefined;
  let holdDiscard: Promise<void> | undefined;
  const discardedPromotions: number[] = [];
  const recoveryRequests: ProjectUiRecoverRequestV1[] = [];
  const control: {
    refuse: boolean;
    fail?: unknown;
    refusePromotion?: "unsupported" | "image-unavailable";
    refuseLevel?: string;
    refuseReceipt?: "superseded" | "incomplete" | "mismatch" | "unsupported";
    recoveryUnavailable?: string;
    mismatchPromotion?: boolean;
  } = { refuse: false };
  const handoffs: string[] = [];
  const diagnostics: unknown[] = [];
  const destination = (pathname: string, promoted = false, search = "") => {
    if (pathname === "/other") {
      return {
        releaseImageId: imageId,
        versionId,
        clientScopeEpoch: scope,
        route: { pathname, search: "", routeId: "other" },
        levels: ["shell", "other"].map((routeId) => ({
          routeId,
          frameId: uiRouteLevelFrameIdV1(routeId),
          params: {},
        })),
      };
    }
    const match = /^\/projects\/([^/]+)\/(tasks|settings|(items|sections)\/([^/]+))$/u.exec(
      pathname,
    );
    if (match === null) return undefined;
    const [, id, path, under, itemId] = match;
    const leaf = itemId === undefined ? path! : under === "items" ? "item" : "sectionItem";
    // A level whose route declares a search schema carries the host-validated search output
    // (here: the query's own keys, canonical JSON).
    const query = Object.fromEntries(
      [...new URLSearchParams(search)].sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    const levels = ["shell", "project", leaf].map((routeId) => ({
      routeId,
      frameId: uiRouteLevelFrameIdV1(routeId),
      params: levelParams(routeId, id!, itemId),
      ...(options.plan.routes!.find((route) => route.routeId === routeId)!.search
        ? { search: query }
        : {}),
    }));
    return {
      releaseImageId: promoted ? imageB : imageId,
      versionId: promoted ? versionB : versionId,
      clientScopeEpoch: scope,
      route: { pathname, search, routeId: itemId === undefined ? `${leaf}Leaf` : leaf },
      levels,
    };
  };
  const notify = () => {
    for (const wake of [...waiters]) wake();
  };
  const transport = {
    async navigateUi(intent: UiNavigationIntentV1) {
      intents.push(intent);
      await holdAdmission;
      if (control.fail !== undefined) throw control.fail;
      const selected = destination(
        intent.url.pathname,
        intent.promotion !== undefined,
        intent.url.search,
      );
      if (intent.promotion !== undefined && control.refusePromotion !== undefined) {
        return {
          revision: 1,
          kind: "navigation-refused",
          epoch: intent.epoch,
          reason: control.refusePromotion,
        };
      }
      if (selected === undefined || control.refuse)
        return {
          revision: 1,
          kind: "navigation-refused",
          epoch: intent.epoch,
          reason: "unmatched",
        };
      const admission = correlation.accept(intent, selected).admission;
      return intent.promotion !== undefined &&
        control.mismatchPromotion &&
        admission.kind === "navigation-accepted"
        ? { ...admission, releaseImageId: imageId }
        : admission;
    },
    async discardUiPromotion(epoch: number) {
      discardedPromotions.push(epoch);
      await holdDiscard;
      return correlation.cancel(epoch)
        ? { revision: 1, kind: "promotion-discarded", epoch }
        : { revision: 1, kind: "promotion-discard-refused", epoch, reason: "superseded" };
    },
    async openUiFrames(
      request: { epoch: number; routeId: string },
      _release: unknown,
      signal: AbortSignal,
    ) {
      await holdOpen;
      if (control.refuseLevel !== undefined) {
        return new Response(
          JSON.stringify({ revision: 1, kind: "refused", reason: control.refuseLevel }),
          { status: 409 },
        );
      }
      const id = `udd1_${(++sequence).toString(16).padStart(32, "0")}`;
      const issued = correlation.issue(id, request);
      if (issued.kind === "refused") {
        // The host's coded issue refusal (`ui-frame-delivery.ts` `#issueLevel`).
        const reason =
          issued.reason === "budget"
            ? "navigation-issue-budget"
            : issued.reason === "superseded"
              ? "navigation-superseded"
              : "navigation-target";
        return new Response(JSON.stringify({ revision: 1, kind: "refused", reason }), {
          status: 409,
        });
      }
      const address = uiRouteLevelFrameAddressV1(issued.target);
      const accepted = intents.find((intent) => intent.epoch === issued.epoch)!;
      // A promotion level streams under B at B's cursor; its predecessor is the mounted A.
      const promoted = accepted.promotion !== undefined;
      const open: UiDeliveryOpenV1 = {
        revision: 1,
        kind: "delivery-open",
        deliveryId: id,
        browserClientId: clientId,
        releaseImageId: promoted ? imageB : imageId,
        versionId: promoted ? versionB : versionId,
        cursor: accepted.promotion ?? cursor,
        servingPinId: "pin",
        predecessorImageId: imageId,
        predecessorVersionId: versionId,
        predecessorPinId: "pin",
        clientScopeEpoch: scope,
        route: destination(accepted.url.pathname, promoted, accepted.url.search)!.route,
        targetFrameId: address,
        targetOccurrenceId: issued.target.routeId,
        navigation: { epoch: issued.epoch, target: issued.target },
        uiPlanDigest: planDigest,
        nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeBytes),
        clientModules,
      } as UiDeliveryOpenV1;
      const transcript = new UiDeliveryTranscriptV1();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      const line = (frame: UiDeliveryFrameV1): void => {
        try {
          transcript.accept(frame);
        } catch {
          /* raw faults bypass the host transcript */
        }
        try {
          controller.enqueue(encodeUiDeliveryLineV1(frame));
        } catch {
          /* closed by abort */
        }
      };
      line(open);
      let index = 0;
      const record = (payload: Record<string, unknown>): void => {
        const text = JSON.stringify({ id: address, version: 1, ...payload });
        line({
          revision: 1,
          kind: "record-envelope",
          deliveryId: id,
          index: index++,
          nativeKind: (payload.type ?? "records") as never,
          frameId: address,
          address: typeof payload.key === "string" ? payload.key : null,
          payloadHash: uiDeliveryPayloadHashV1(text),
          dependencyAcceptanceDigest: digest("accepted"),
        });
        line({ revision: 1, kind: "native-record", deliveryId: id, payload: text });
      };
      const id7 = [issued.target.params.id, issued.target.params.itemId]
        .filter((part) => part !== undefined)
        .join("/");
      const delivery: HostDelivery = {
        id,
        routeId: issued.target.routeId,
        epoch: issued.epoch,
        target: issued.target,
        address,
        signal,
        html: (label, entities) => {
          const island = crosses(options.plan, issued.target.routeId);
          const slots = island ? islandRecords(options.plan, slotInputs, entities) : [];
          for (const slot of slots) record({ r: wireSlot(slot) });
          record({
            r: {
              "": {
                kind: "html",
                value: levelHtml(
                  issued.target.routeId,
                  id7,
                  label,
                  slots.map((slot) => slot.key),
                ),
              },
            },
          });
        },
        done: () => {
          record({ r: { ":complete": true } });
          line({
            revision: 1,
            kind: "delivery-complete",
            deliveryId: id,
            recordCount: transcript.recordCount,
            finalHash: transcript.finalHash,
            addressedSetDigest: transcript.addressedSetDigest,
          });
          try {
            controller.close();
          } catch {
            /* aborted */
          }
        },
        error: (message) => record({ r: { ":error": { message } } }),
        abort: (reason) => {
          line({ revision: 1, kind: "delivery-abort", deliveryId: id, reason });
          try {
            controller.close();
          } catch {
            /* aborted */
          }
        },
        raw: (frame) => {
          try {
            controller.enqueue(encodeUiDeliveryLineV1(frame));
          } catch {
            /* closed */
          }
        },
      };
      if (!options.ignoreAbort) {
        signal.addEventListener("abort", () => {
          try {
            controller.error(signal.reason);
          } catch {
            /* closed */
          }
        });
      }
      deliveries.push(delivery);
      notify();
      return new Response(body, {
        headers: { "content-type": "application/x-ndjson", "x-karst-ui-delivery-id": id },
      });
    },
    async settleUiDelivery(request: {
      deliveryId: string;
      outcome: "complete" | "released" | "terminal" | "superseded";
    }) {
      settled.push([request.deliveryId, request.outcome]);
      correlation.settle(request.deliveryId, request.outcome);
    },
    async receiptUi(receipt: Parameters<UiNavigationCorrelationV1["receipt"]>[0]) {
      const result =
        control.refuseReceipt === undefined
          ? correlation.receipt(receipt)
          : {
              revision: 1,
              kind: "route-receipt-refused",
              epoch: receipt.epoch,
              reason: control.refuseReceipt,
            };
      receipts.push({ epoch: receipt.epoch, result: result.kind });
      return result;
    },
    // The host's recovery target: its ledger's last confirmed completed route (URL and image).
    async recoverUiDelivery(request: ProjectUiRecoverRequestV1) {
      recoveryRequests.push(request);
      if (control.recoveryUnavailable !== undefined)
        throw new ProjectUiRecoveryUnavailableErrorV1(control.recoveryUnavailable);
      return { url: correlation.confirmed.url };
    },
    // The host's handoff reservation: the host-held image at the newest URL.
    async handoffUi(url: { pathname: string; search: string }) {
      handoffs.push(url.pathname + url.search);
      if (control.recoveryUnavailable !== undefined)
        throw new ProjectUiRecoveryUnavailableErrorV1(control.recoveryUnavailable);
      return { url };
    },
    async postDiagnostic(_release: unknown, diagnostic: unknown) {
      diagnostics.push(diagnostic);
    },
  } as unknown as ProjectBrowserTransport;
  return {
    transport,
    correlation,
    intents,
    deliveries,
    settled,
    receipts,
    diagnostics,
    handoffs,
    slotInputs,
    recoveryRequests,
    discardedPromotions,
    get recoveries() {
      return recoveryRequests.length;
    },
    /** The admission exchange rejects with this error (transport, gateway or answer codec). */
    set fail(error: unknown) {
      control.fail = error;
    },
    get refuse() {
      return control.refuse;
    },
    set refuse(value: boolean) {
      control.refuse = value;
    },
    set refusePromotion(reason: "unsupported" | "image-unavailable" | undefined) {
      control.refusePromotion = reason;
    },
    /** Every level request is answered with the host's coded issue refusal `reason` (HTTP 409). */
    set refuseLevel(reason: string | undefined) {
      control.refuseLevel = reason;
    },
    set refuseReceipt(
      reason: "superseded" | "incomplete" | "mismatch" | "unsupported" | undefined,
    ) {
      control.refuseReceipt = reason;
    },
    /** Exact recovery and handoff reservations fail with this KST_RELOAD_TARGET_UNAVAILABLE reason. */
    set recoveryUnavailable(reason: string | undefined) {
      control.recoveryUnavailable = reason;
    },
    hold(until: Promise<void>) {
      holdAdmission = until;
    },
    holdDiscards(until: Promise<void>) {
      holdDiscard = until;
    },
    set mismatchPromotion(value: boolean) {
      control.mismatchPromotion = value;
    },
    /** Level requests wait here before the host issues them (the browser level stays unissued). */
    holdOpens(until: Promise<void> | undefined) {
      holdOpen = until;
    },
    /** The next delivery opened for this level after `count` deliveries. */
    async level(routeId: string, after = 0): Promise<HostDelivery> {
      for (;;) {
        const found = deliveries.slice(after).find((delivery) => delivery.routeId === routeId);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => {
          const wake = () => {
            waiters.delete(wake);
            resolve();
          };
          waiters.add(wake);
        });
      }
    },
  };
}

// ---------------------------------------------------------------- browser document

const log: string[] = [];
const Ctx = createContext<{ inst: number; id: () => string }>();
let islandSeq = 0;
let leafSeq = 0;
let navigateTo:
  | ((to: string, options?: { replace?: boolean; scroll?: boolean }) => void)
  | undefined;
/** An authored `useBeforeLeave` in the client level refuses every leave while set. */
let blockLeave = false;

function ProjectClient(props: { params: { id: string }; children?: JSX.Element }) {
  const inst = ++islandSeq;
  log.push(`island-mount:${inst}`);
  onCleanup(() => log.push(`island-cleanup:${inst}`));
  navigateTo = useNavigate();
  useBeforeLeave((event) => {
    if (blockLeave) event.preventDefault();
  });
  return (
    <Ctx value={{ inst, id: () => props.params.id }}>
      <div data-island={inst}>
        <input id="draft" value="seed" />
      </div>
      <nav>
        <a id="to-7-tasks" href="/projects/7/tasks">
          7 tasks
        </a>
        <a id="to-7-settings" href="/projects/7/settings">
          7 settings
        </a>
        <a id="to-7-settings-replace" href="/projects/7/settings" replace noscroll>
          7 settings replace
        </a>
        <a id="to-8-tasks" href="/projects/8/tasks">
          8 tasks
        </a>
      </nav>
      <Errored
        fallback={(error) => <p data-errored>{String((error() as Error | undefined)?.message)}</p>}
      >
        <Loading fallback={<p data-leaf-loading>leaf loading</p>}>{props.children}</Loading>
      </Errored>
    </Ctx>
  );
}

function Leaf() {
  const ctx = useContext(Ctx);
  const inst = ++leafSeq;
  log.push(`leaf-mount:${inst}`);
  onCleanup(() => log.push(`leaf-cleanup:${inst}`));
  return <p data-leaf={inst}>leaf of {ctx.id()}</p>;
}

/**
 * The client declarations as the island runtime mounts them: admitted declarations in one client
 * store (`_$ref`), whose bodies clone through the runtime's stable-host `template` and whose authored
 * `<Errored>`/`<Loading>` are site-linked (`_$at`), as the compiled browser module emits them. The
 * project layout renders the outlet inside both, so every level below it runs under that chain.
 */
interface StoreDeclarations {
  readonly components: Record<string, unknown>;
  readonly slots: ReadonlyMap<string, unknown>;
  readonly store: ReturnType<typeof installClientExecution>;
  /** The client level's declaration and a body revision of it (`version` on `[data-client]`). */
  readonly client: SlotId;
  readonly clientBody: (version: string) => (props: { children?: unknown }) => unknown;
}

function storeDeclarations(): StoreDeclarations {
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  const site = (id: string, decl: string): SiteRecord => ({
    id,
    nfId: `nf-${id}`,
    decl: decl as SlotId,
    span: [1, 0, 2, 0],
  });
  const shellTemplate = backend.template(
    `<div data-client><input id="draft" value="seed"><nav><a id="to-7-tasks" href="/projects/7/tasks">7 tasks</a>` +
      `<a id="to-7-settings" href="/projects/7/settings">7 settings</a><a id="to-other" href="/other">other</a></nav></div>`,
  );
  const outletTemplate = backend.template(`<div data-outlet></div>`);
  const fallbackTemplate = backend.template(`<p data-errored></p>`);
  const leafTemplate = backend.template(`<p data-leaf><input class="leaf-draft"></p>`);
  const probeTemplate = backend.template(`<b data-probe><input class="island-draft"></b>`);
  // An admitted ecosystem child: hoisted and keyed by its site chain. Both declarations use `s0`.
  // Its own DOM is stock (an npm component is not compiled against the Karst backend).
  function Eco(props: { label: string }) {
    const node = document.createElement("i");
    node.dataset.eco = props.label;
    return node;
  }
  const client = "app.tsx#ProjectClient" as SlotId;
  const clientBody = (version: string) => (props: { children?: unknown }) => {
    const inst = ++islandSeq;
    log.push(`island-mount:${inst}`);
    onCleanup(() => log.push(`island-cleanup:${inst}`));
    navigateTo = useNavigate();
    const root = shellTemplate() as HTMLElement;
    root.dataset.version = version;
    // Before the static `<nav>`, as compiled JSX would place it: two trailing `null`-marker inserts
    // would share one dynamic run.
    backend.insert(
      root,
      createComponent(
        store._$at(Eco as never, site("s0", client), "site") as never,
        { label: "layout" } as never,
      ),
      root.querySelector("nav"),
    );
    backend.insert(
      root,
      createComponent(
        store._$at(Errored as never, site("s1", client), "site") as never,
        {
          fallback: (error: () => unknown) => {
            const node = fallbackTemplate();
            backend.insert(node, () => String((error() as Error | undefined)?.message));
            return node;
          },
          get children() {
            return createComponent(
              store._$at(Loading as never, site("s2", client), "site") as never,
              {
                get children() {
                  const outlet = outletTemplate();
                  backend.insert(outlet, () => props.children);
                  return outlet;
                },
              },
            );
          },
        } as never,
      ),
      null,
    );
    return root;
  };
  store._$define(client, clientBody("v1"));
  const leaf = "app.tsx#Leaf" as SlotId;
  store._$define(leaf, () => {
    const inst = ++leafSeq;
    log.push(`leaf-mount:${inst}`);
    onCleanup(() => log.push(`leaf-cleanup:${inst}`));
    const node = leafTemplate();
    backend.insert(
      node,
      [
        `leaf ${inst}`,
        createComponent(
          store._$at(Eco as never, site("s0", leaf), "site") as never,
          { label: "leaf" } as never,
        ),
      ],
      null,
    );
    return node;
  });
  const sectionTemplate = backend.template(`<div data-section><input class="section-draft"></div>`);
  const section = "app.tsx#Section" as SlotId;
  let sections = 0;
  store._$define(section, (props: { children?: unknown }) => {
    const inst = ++sections;
    log.push(`section-mount:${inst}`);
    onCleanup(() => log.push(`section-cleanup:${inst}`));
    const node = sectionTemplate();
    backend.insert(node, () => props.children, null);
    return node;
  });
  const island = "app.tsx#Island" as SlotId;
  let probes = 0;
  store._$define(island, (props: { item?: { identity: { id: string | number } } }) => {
    const inst = ++probes;
    log.push(`probe-mount:${inst}`);
    onCleanup(() => log.push(`probe-cleanup:${inst}`));
    const node = probeTemplate() as HTMLElement;
    if (props.item !== undefined) node.dataset.entity = JSON.stringify(props.item.identity.id);
    backend.insert(
      node,
      [
        `probe ${inst}`,
        createComponent(
          store._$at(Eco as never, site("s0", island), "site") as never,
          { label: "probe" } as never,
        ),
      ],
      null,
    );
    return node;
  });
  return {
    components: {
      ProjectClient: store._$ref(client),
      Leaf: store._$ref(leaf),
      SettingsLeaf: store._$ref(leaf),
      Section: store._$ref(section),
    },
    slots: new Map([[ISLAND_ADDRESS, store._$ref(island)]]),
    store,
    client,
    clientBody,
  };
}

const api = Object.freeze({
  createRouter,
  defineRoutes,
  browserHistory,
  createBeforeLeave,
  serverRouteComponent,
});

async function settle(ms = 0): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, ms));
}

interface BootOptions {
  readonly ignoreAbort?: boolean;
  readonly plan?: UiPlanV1;
  /** Client route components this image lacks. */
  readonly missing?: readonly string[];
  /** A document without the per-level Router (one island root Frame): the coordinator never sees a native side. */
  readonly unlevelled?: boolean;
  /** Client route components by declaration name, and the island table, replacing the plain test components. */
  readonly components?: Readonly<Record<string, unknown>>;
  readonly slots?: ReadonlyMap<string, unknown>;
  /** Keep the production `isTrusted` check: every jsdom-dispatched event is then synthetic. */
  readonly untrusted?: boolean;
}

function boot(options: BootOptions = {}) {
  history.replaceState(null, "", "/projects/7/tasks");
  const scrolls = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  const selectedPlan = options.plan ?? plan;
  const host = createHost({ ...options, plan: selectedPlan });
  const frameHost = createFrameHost({ resolve: (ref) => host.slotInputs.get(ref.$ref) });
  // Every record that reaches the native Frames host through the guarded host.
  const nativeApplied: Array<{ type: string; id: string; version: number; html?: string }> = [];
  const nativeApply = frameHost.apply.bind(frameHost);
  frameHost.apply = (chunk) => {
    nativeApplied.push(chunk as never);
    nativeApply(chunk);
  };
  // The adopted bootstrap document's level stores (document adoption writes them at version 0).
  for (const routeId of ["shell", "project", "tasks"]) {
    const route = selectedPlan.routes!.find((row) => row.routeId === routeId)!;
    const address = route.search
      ? `${uiRouteLevelFrameIdV1(routeId)}:bootstrap`
      : addressOf(routeId, levelParams(routeId, "7"));
    const island = crosses(selectedPlan, routeId);
    const slots = island ? islandRecords(selectedPlan, host.slotInputs) : [];
    for (const slot of slots)
      frameHost.apply({ id: address, version: 0, r: wireSlot(slot) } as never);
    frameHost.apply(
      wireHtml(
        address,
        0,
        levelHtml(
          routeId,
          levelParams(routeId, "7").id ?? "",
          "boot",
          slots.map((slot) => slot.key),
        ),
      ),
    );
  }
  const mount = document.createElement("main");
  document.body.append(mount);
  const documentPath: string[] = [];
  const halted: string[] = [];
  const recovered: string[] = [];
  const handedOff: string[] = [];
  let levels: ReturnType<typeof createUiRouteLevels> | undefined;
  const navigation = createProjectUiNavigation({
    transport: host.transport,
    browserClientId: clientId,
    mounted: () =>
      levels === undefined
        ? undefined
        : {
            plan: selectedPlan,
            planDigest: hashCanonicalId("b3:", encodeUiPlanV1(selectedPlan)),
            nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeBytes),
            clientModuleSet: JSON.stringify(clientModules),
            imageId,
            release,
            root: mount,
            ...(options.unlevelled === true ? {} : { navigation: levels.native }),
          },
    cursor: () => cursor,
    documentNavigate: (url, replace) => {
      documentPath.push(`${url.pathname}${url.search}${replace ? " replace" : ""}`);
    },
    documentReload: () => {
      documentPath.push("reload");
    },
    halt: () => {
      halted.push("halt");
    },
    recover: (url) => {
      recovered.push(url.pathname);
    },
    handoff: (url, replace, traversal) => {
      handedOff.push(
        `${url.pathname}${url.search}${replace ? " replace" : ""}${traversal ? " traversal" : ""}`,
      );
    },
    settleDeadlineMs: 50,
  });
  const components: Record<string, unknown> = {
    ...(options.components ?? { ProjectClient, Leaf, SettingsLeaf: Leaf }),
  };
  for (const name of options.missing ?? []) delete components[name];
  levels = createUiRouteLevels({
    api,
    plan: selectedPlan,
    nativeData: nativeData as unknown as NativeSolidDataOperations,
    frameHost,
    port: navigation.port,
    slots: options.slots ?? new Map(),
    ...(options.untrusted === true ? {} : { trusted: () => true }),
    clientComponent: (site) =>
      components[
        names[
          rows.findIndex(
            (row) => row.ref === site || JSON.stringify(row.ref) === JSON.stringify(site),
          )
        ]!
      ],
  });
  const dispose = render(() => (levels!.router as (props: object) => JSX.Element)({}), mount);
  cleanups.push(() => {
    dispose();
    navigation.dispose();
    mount.remove();
  });
  const text = (selector: string) => mount.querySelector(selector)?.textContent ?? null;
  const views = () =>
    [...mount.querySelectorAll("[data-view]")].map(
      (element) =>
        `${(element as HTMLElement).dataset.view}#${(element as HTMLElement).dataset.id}:${(element as HTMLElement).dataset.label}`,
    );
  return {
    host,
    navigation,
    mount,
    documentPath,
    scrolls,
    halted,
    recovered,
    handedOff,
    text,
    views,
    levels,
    nativeApplied,
    enable() {
      expect(
        navigation.enable({
          url: { pathname: "/projects/7/tasks", search: "" },
          releaseImageId: imageId,
          versionId,
        }),
      ).toBe(options.unlevelled !== true);
    },
    click(id: string) {
      mount
        .querySelector<HTMLAnchorElement>(`#${id}`)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    },
  };
}

/**
 * A staged successor B for `navigation.promote`. B shares A's routes and plan (a certified
 * server-only successor); `events` records the stage's life: staged, bound, committed or aborted.
 */
function promotionOf(options: { plan?: UiPlanV1; stage?: Promise<void>; bindError?: Error } = {}) {
  const events: string[] = [];
  const selected = options.plan ?? plan;
  const request = {
    release: releaseB,
    cursor: cursorB,
    async stage(signal: AbortSignal) {
      events.push("stage");
      await options.stage;
      if (signal.aborted) events.push("stage-preempted");
      return {
        plan: selected,
        planDigest: hashCanonicalId("b3:", encodeUiPlanV1(selected)),
        nativeDataDigest: nativeSolidDataOperationsEntryDigestV1(nativeBytes),
        clientModuleSet: JSON.stringify(clientModules),
        bindServerImage(image: string) {
          events.push(`bind:${image === imageB ? "B" : image}`);
          if (options.bindError !== undefined) throw options.bindError;
        },
        commit() {
          events.push("commit");
        },
        abort() {
          events.push("abort");
        },
      };
    },
  };
  return { request, events };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  log.length = 0;
  islandSeq = 0;
  leafSeq = 0;
  blockLeave = false;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("route-level Router over admitted Frames", () => {
  it("pins Router's serverRouteComponent brand that the level error adapter replaces", () => {
    const source = Object.assign(() => undefined, { key: "pinned" });
    const component = serverRouteComponent(source as never);
    const brand = uiServerRouteBrandV1(component);
    expect(brand.call).toBe(source);
    const router = createRouter({ routes: defineRoutes([{ path: "/x", component }]) });
    // Router reads the same brand it mounts through: `keysFor` resolves the brand's call key.
    expect(router.keysFor("/x")).toEqual(["pinned"]);
    expect(() => uiServerRouteBrandV1(() => undefined)).toThrow(/brand changed/);
  });

  it("a client level between server levels stays live: its levels' islands and client children are root instances", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true }), ...declared });
    await settle();
    // Before the fix the leaf's and the island's first hosts inherited the layout's Errored/Loading
    // chain and claimed the layout's outlet host: KST_SITE_IDENTITY_CORRESPONDENCE_INVALID in the layout's Errored.
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
    expect([page.text("[data-probe]"), page.text("[data-leaf]")]).toEqual(["probe 1", "leaf 1"]);
    // The layout and the leaf are separate root instances with an ecosystem child at `s0` each.
    // Keyed by chain text alone, the leaf reclaimed the layout's live child: `<p data-leaf><i
    // data-eco="layout">`, the layout lost its own, and nothing was reported.
    const ecos = (): string[] =>
      [...page.mount.querySelectorAll<HTMLElement>("[data-eco]")].map((node) => {
        const parent = node.parentElement!;
        const owner = parent.hasAttribute("data-leaf")
          ? "leaf"
          : parent.hasAttribute("data-client")
            ? "client"
            : parent.hasAttribute("data-probe")
              ? "probe"
              : "?";
        return `${owner}>${node.dataset.eco}`;
      });
    expect(ecos()).toEqual(["client>layout", "probe>probe", "leaf>leaf"]);
    const layoutEco = page.mount.querySelector('[data-eco="layout"]');
    expect(log).toEqual(["island-mount:1", "probe-mount:1", "leaf-mount:1"]);
    page.enable();

    // Child-only navigation below the client level: Router retains it (native route.key retention).
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    const outlet = page.mount.querySelector("[data-outlet]");
    draft.value = "typed";
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("S");
    settings.done();
    await settle();
    expect(page.host.deliveries.map((delivery) => delivery.routeId)).toEqual(["settings"]);
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(page.mount.querySelector("[data-outlet]")).toBe(outlet);
    expect(page.text("[data-leaf]")).toBe("leaf 2");
    // A fresh leaf root constructs its own child; the retained layout keeps the same instance.
    expect(ecos()).toEqual(["client>layout", "leaf>leaf"]);
    expect(page.mount.querySelector('[data-eco="layout"]')).toBe(layoutEco);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);

    // Back to tasks: a fresh island instance and leaf under the same retained layout.
    page.click("to-7-tasks");
    const tasks = await page.host.level("tasks", 1);
    tasks.html("T");
    tasks.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);
    expect([page.text("[data-probe]"), page.text("[data-leaf]")]).toEqual(["probe 2", "leaf 3"]);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 2, result: "route-confirmed" });

    // A navigation that replaces the client level disposes it with its levels.
    page.click("to-other");
    const other = await page.host.level("other");
    other.html("O");
    other.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "other#:O"]);
    expect(page.mount.querySelector("[data-client]")).toBeNull();
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 3, result: "route-confirmed" });

    // Returning streams both server levels and mounts a fresh client level between them.
    navigateTo!("/projects/7/tasks");
    const project = await page.host.level("project", 3);
    const again = await page.host.level("tasks", 3);
    expect(
      page.host.deliveries
        .filter((delivery) => delivery.epoch === 4)
        .map((delivery) => delivery.routeId)
        .sort(),
    ).toEqual(["project", "tasks"]);
    project.html("P");
    again.html("T2");
    project.done();
    again.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.views()).toEqual(["shell#:boot", "project#7:P", "tasks#7:T2"]);
    expect([page.text("[data-probe]"), page.text("[data-leaf]")]).toEqual(["probe 3", "leaf 4"]);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 4, result: "route-confirmed" });
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual([
      "island-mount:1",
      "island-cleanup:1",
      "island-mount:2",
    ]);
    expect(page.halted).toEqual([]);
    expect(page.documentPath).toEqual([]);
  });

  /**
   * Patching the client layout re-runs its body, which re-reads `props.children`, and Router
   * re-creates the levels below it: the tasks level and its client leaf. A bare mount's root key
   * is fresh per mount, so the leaf would reset. A client level's root is keyed by its exact route
   * match instead (`chain.ts` "Root instances"), so the re-created leaf is the exact successor and
   * keeps its nested host.
   */
  async function patchClient(declared: StoreDeclarations, version: string): Promise<unknown[]> {
    const reports: unknown[] = [];
    const tx = beginPatch(
      { write: [declared.client], add: [], remove: [] },
      {
        store: declared.store,
        report: (diagnostic) => reports.push(diagnostic),
        applicationPlan: { renames: [], disposals: [] },
      },
    );
    tx.land(declared.client, declared.clientBody(version));
    expect(await tx.settled).toEqual({ landed: [declared.client], failed: [] });
    await settle();
    return reports;
  }

  it("#999: a layout patch retains the exact server island input and ecosystem child", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true }), ...declared });
    await settle();
    const input = page.mount.querySelector<HTMLInputElement>(".island-draft")!;
    const eco = page.mount.querySelector('[data-eco="probe"]');
    input.value = "island draft";
    for (const version of ["v2", "v3"]) {
      expect(await patchClient(declared, version)).toEqual([]);
      expect(page.mount.querySelector(".island-draft")).toBe(input);
      expect(input.value).toBe("island draft");
      expect(page.mount.querySelector('[data-eco="probe"]')).toBe(eco);
    }
    expect(page.halted).toEqual([]);
  });

  it("#999: repeated entities retain their own state on patch and reorder, and a new entity starts fresh", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true, entity: true }), ...declared });
    await settle();
    page.enable();
    const rows = () => [...page.mount.querySelectorAll<HTMLElement>("[data-probe]")];
    const [number, string] = rows();
    expect(rows().map((row) => row.dataset.entity)).toEqual(["1", '"1"']);
    const numberInput = number!.querySelector<HTMLInputElement>("input")!;
    const stringInput = string!.querySelector<HTMLInputElement>("input")!;
    numberInput.value = "number draft";
    stringInput.value = "string draft";
    const numberEco = number!.querySelector<HTMLElement>("[data-eco]")!;
    const stringEco = string!.querySelector<HTMLElement>("[data-eco]")!;
    numberEco.dataset.state = "number state";
    stringEco.dataset.state = "string state";
    expect(await patchClient(declared, "v2")).toEqual([]);
    expect(rows()[0]).toBe(number);
    expect(rows()[1]).toBe(string);
    expect(numberInput.value).toBe("number draft");
    expect(stringInput.value).toBe("string draft");

    expect(page.navigation.refresh()).toBe(true);
    await expect.poll(() => page.host.deliveries.length).toBe(3);
    for (const delivery of page.host.deliveries) {
      delivery.html("reordered", ["1", 1]);
      delivery.done();
    }
    // A reorder morphs live content through the frames client's lazy `wire` tier.
    await expect.poll(() => page.views().at(-1)).toBe("tasks#7:reordered");
    await settle();
    expect(page.host.diagnostics).toEqual([]);
    expect(rows()[0]).toBe(string);
    expect(rows()[1]).toBe(number);
    expect(await patchClient(declared, "v3")).toEqual([]);
    expect(rows()[0]).toBe(string);
    expect(rows()[1]).toBe(number);
    expect(number!.querySelector("[data-eco]")).toBe(numberEco);
    expect(string!.querySelector("[data-eco]")).toBe(stringEco);
    expect([numberEco.dataset.state, stringEco.dataset.state]).toEqual([
      "number state",
      "string state",
    ]);

    expect(page.navigation.refresh()).toBe(true);
    await expect.poll(() => page.host.deliveries.length).toBe(6);
    for (const delivery of page.host.deliveries.slice(3)) {
      delivery.html("replaced", ["1", "new"]);
      delivery.done();
    }
    await settle();
    expect(rows()[0]).toBe(string);
    expect(rows()[1]).not.toBe(number);
    expect(rows()[1]!.querySelector<HTMLInputElement>("input")!.value).toBe("");
    expect(stringInput.value).toBe("string draft");
    expect(page.halted).toEqual([]);
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
  });

  it("#999: an entity input without its admitted key refuses with a coded diagnostic", async () => {
    const page = boot({ plan: makePlan({ island: true, entity: true }), ...storeDeclarations() });
    await settle();
    const key = `${ISLAND_ADDRESS}#n:1`;
    const ref = `arg:${key}:item`;
    page.host.slotInputs.set(ref, { identity: {} });
    page.levels!.host.apply({
      id: addressOf("tasks", { id: "7" }),
      version: 0,
      r: wireSlot({ key, args: { item: { $ref: ref } } }),
    } as never);
    await settle();
    expect(page.text("[data-errored]")).toContain(
      "KST_UI_PLAN_INVALID: invalid UI plan reference at frame-slot-key",
    );
    expect(page.mount.querySelector(".island-draft")).toBeNull();
  });

  for (const change of ["params", "search", "route"] as const) {
    it(`#999: an island recreated after a changed ${change} never receives the predecessor's state`, async () => {
      const declared = storeDeclarations();
      const page = boot({
        plan: makePlan({ island: true, search: change === "search" ? ["tasks"] : [] }),
        ...declared,
      });
      await settle();
      page.enable();
      const input = page.mount.querySelector<HTMLInputElement>(".island-draft")!;
      const eco = page.mount.querySelector('[data-eco="probe"]');
      input.value = "old target draft";
      navigateTo!(
        change === "params"
          ? "/projects/8/tasks"
          : change === "search"
            ? "/projects/7/tasks?q=new"
            : "/projects/7/settings",
      );
      await expect.poll(() => page.host.deliveries.length).toBe(change === "params" ? 2 : 1);
      for (const delivery of page.host.deliveries) {
        delivery.html("new");
        delivery.done();
      }
      await settle();
      if (change === "route") {
        expect(page.mount.querySelector(".island-draft")).toBeNull();
        page.click("to-7-tasks");
        const tasks = await page.host.level("tasks", 1);
        tasks.html("returned");
        tasks.done();
        await settle();
      }
      const successor = page.mount.querySelector<HTMLInputElement>(".island-draft")!;
      expect(successor).not.toBeNull();
      expect(successor).not.toBe(input);
      expect(successor.value).toBe("");
      expect(page.mount.querySelector('[data-eco="probe"]')).not.toBe(eco);
      // This new exact target now has continuity of its own.
      successor.value = "new target draft";
      expect(await patchClient(declared, "v2")).toEqual([]);
      expect(page.mount.querySelector(".island-draft")).toBe(successor);
      expect(successor.value).toBe("new target draft");
      expect(page.halted).toEqual([]);
    });
  }

  it("a patched client layout keeps its client leaf's nested host: the leaf root is keyed by its route match", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true }), ...declared });
    await settle();
    const input = page.mount.querySelector<HTMLInputElement>(".leaf-draft")!;
    input.value = "typed";
    const leafEco = page.mount.querySelector('[data-eco="leaf"]');

    expect(await patchClient(declared, "v2")).toEqual([]);

    expect(page.mount.querySelector<HTMLElement>("[data-client]")?.dataset.version).toBe("v2");
    // Router re-created the leaf (a new instance ran its body) ...
    expect(log.filter((entry) => entry.startsWith("leaf")).sort()).toEqual([
      "leaf-cleanup:1",
      "leaf-mount:1",
      "leaf-mount:2",
    ]);
    expect(page.text("[data-leaf]")).toBe("leaf 2");
    // ... and its successor reclaimed the predecessor's host and ecosystem child.
    expect(page.mount.querySelector(".leaf-draft")).toBe(input);
    expect(input.value).toBe("typed");
    expect(page.mount.querySelector('[data-eco="leaf"]')).toBe(leafEco);
    expect(page.halted).toEqual([]);
  });

  /**
   * After a client navigation the levels below the layout were mounted by Router for that
   * navigation, not at boot. The shell binds a level of the current destination whose content is
   * complete synchronously (`residentLevel`), so the leaf Router re-creates renders inside the
   * patch and reclaims exactly as a boot-mounted one does.
   */
  for (const [name, route] of [
    ["returned to after navigating away (tasks -> settings -> tasks)", "tasks"],
    ["mounted by a navigation (settings)", "settings"],
  ] as const) {
    it(`a patched client layout keeps a leaf ${name}`, async () => {
      const declared = storeDeclarations();
      const page = boot({ plan: makePlan({ island: true }), ...declared });
      await settle();
      page.enable();
      page.click("to-7-settings");
      const settings = await page.host.level("settings");
      settings.html("S");
      settings.done();
      await settle();
      if (route === "tasks") {
        page.click("to-7-tasks");
        const tasks = await page.host.level("tasks", 1);
        tasks.html("T");
        tasks.done();
        await settle();
      }
      expect(page.views().at(-1)).toBe(route === "tasks" ? "tasks#7:T" : "settings#7:S");
      const input = page.mount.querySelector<HTMLInputElement>(".leaf-draft")!;
      input.value = "typed";
      const leafEco = page.mount.querySelector('[data-eco="leaf"]');

      expect(await patchClient(declared, "v2")).toEqual([]);

      expect(page.mount.querySelector<HTMLElement>("[data-client]")?.dataset.version).toBe("v2");
      expect(page.mount.querySelector(".leaf-draft")).toBe(input);
      expect(input.value).toBe("typed");
      expect(page.mount.querySelector('[data-eco="leaf"]')).toBe(leafEco);
      expect(page.halted).toEqual([]);
    });
  }

  for (const [kind, admission] of [
    ["refresh", "pending"],
    ["navigation", "pending"],
    ["refresh", "accepted"],
  ] as const) {
    it(`#1002: a layout patch during ${kind} with ${admission} admission keeps the complete server level and client leaf state`, async () => {
      const declared = storeDeclarations();
      const page = boot({ plan: makePlan({ island: true }), ...declared });
      await settle();
      page.enable();
      const input = page.mount.querySelector<HTMLInputElement>(".leaf-draft")!;
      input.value = "typed";
      const leafEco = page.mount.querySelector('[data-eco="leaf"]');
      const islandInput = page.mount.querySelector<HTMLInputElement>(".island-draft")!;
      const islandEco = page.mount.querySelector('[data-eco="probe"]');
      islandInput.value = "island draft";
      let admit!: () => void;
      page.host.hold(
        new Promise<void>((resolve) => {
          admit = resolve;
        }),
      );
      if (kind === "refresh") expect(page.navigation.refresh()).toBe(true);
      else navigateTo!("/projects/7/tasks?q=1");
      await settle();
      expect(page.host.intents).toHaveLength(1);
      expect(page.host.deliveries).toEqual([]);
      if (admission === "accepted") {
        admit();
        await expect.poll(() => page.host.deliveries.length).toBe(3);
      }
      // Only a new native render receives the predecessor-binding exception. Bare calls and
      // existing dynamic re-evaluations still wait for admission or the refresh's first record.
      const request = { routeId: "tasks", params: { id: "7" }, search: false };
      expect(page.navigation.port.level(request)).toBeInstanceOf(Promise);
      expect(page.navigation.port.level({ ...request, firstRender: false })).toBeInstanceOf(
        Promise,
      );

      expect(await patchClient(declared, "v2")).toEqual([]);

      expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
      expect(page.mount.querySelector(".leaf-draft")).toBe(input);
      expect(input.value).toBe("typed");
      expect(page.mount.querySelector(".island-draft")).toBe(islandInput);
      expect(islandInput.value).toBe("island draft");
      expect(page.mount.querySelector('[data-eco="probe"]')).toBe(islandEco);
      expect(page.mount.querySelector('[data-eco="leaf"]')).toBe(leafEco);
      expect(page.host.receipts).toEqual([]);
      if (admission === "pending") admit();
      if (kind === "refresh") {
        await expect.poll(() => page.host.deliveries.length).toBe(3);
        expect(page.host.deliveries.map((delivery) => delivery.routeId)).toEqual([
          "shell",
          "project",
          "tasks",
        ]);
        for (const delivery of page.host.deliveries) {
          delivery.html("R");
          delivery.done();
        }
      }
      await settle();
      expect(page.views()).toEqual(
        kind === "refresh"
          ? ["shell#:R", "project#7:R", "tasks#7:R"]
          : ["shell#:boot", "project#7:boot", "tasks#7:boot"],
      );
      expect(page.mount.querySelector(".leaf-draft")).toBe(input);
      expect(input.value).toBe("typed");
      expect(page.mount.querySelector(".island-draft")).toBe(islandInput);
      expect(islandInput.value).toBe("island draft");
      expect(page.mount.querySelector('[data-eco="probe"]')).toBe(islandEco);
      expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
      expect(page.host.intents).toHaveLength(1);
      expect(page.halted).toEqual([]);
      expect(page.host.diagnostics).toEqual([]);
    });
  }

  for (const reason of ["params", "search", "location", "departed"] as const) {
    it(`#1002: pending admission does not bind predecessor content across ${reason}`, async () => {
      const page = boot({
        plan: makePlan(
          reason === "search"
            ? { search: ["tasks"] }
            : reason === "location"
              ? { location: ["tasks"] }
              : {},
        ),
      });
      await settle();
      page.enable();
      page.host.hold(new Promise<void>(() => undefined));
      if (reason === "search" || reason === "params") expect(page.navigation.refresh()).toBe(true);
      else navigateTo!(reason === "departed" ? "/projects/7/settings" : "/projects/7/tasks?q=1");
      await settle();
      expect(
        page.navigation.port.level({
          routeId: "tasks",
          params: { id: reason === "params" ? "8" : "7" },
          search: reason === "search",
          firstRender: true,
        }),
      ).toBeInstanceOf(Promise);
      expect(page.host.deliveries).toEqual([]);
      expect(page.host.receipts).toEqual([]);
    });
  }

  it("#1002: pending admission never synchronously rebinds a live level toward an unpresented destination", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.host.hold(new Promise<void>(() => undefined));
    page.click("to-7-settings");
    await settle();
    // Project is common to both destinations, but Router still presents tasks. Rebinding a live
    // dynamic during that transition must keep the ordinary admitted resolution path.
    expect(
      page.navigation.port.level({
        routeId: "project",
        params: { id: "7" },
        search: false,
        firstRender: true,
      }),
    ).toBeInstanceOf(Promise);
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.host.deliveries).toEqual([]);
  });

  it("#1002: pending admission does not bind complete content that already unmounted", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("S");
    settings.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    page.host.hold(new Promise<void>(() => undefined));
    page.click("to-7-tasks");
    await settle();
    expect(
      page.navigation.port.level({
        routeId: "tasks",
        params: { id: "7" },
        search: false,
        firstRender: true,
      }),
    ).toBeInstanceOf(Promise);
    expect(page.host.deliveries).toHaveLength(1);
    expect(page.host.receipts).toHaveLength(1);
  });

  it("#1002: pending admission does not bind partial content, including a retired delivery's paint", async () => {
    const page = boot({ ignoreAbort: true });
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("partial");
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:partial"]);
    page.host.hold(new Promise<void>(() => undefined));
    navigateTo!("/projects/7/settings?q=1");
    await settle();
    const request = { routeId: "settings", params: { id: "7" }, search: false, firstRender: true };
    expect(page.navigation.port.level(request)).toBeInstanceOf(Promise);
    expect(settings.signal.aborted).toBe(false);
    navigateTo!("/projects/7/tasks");
    await settle();
    expect(settings.signal.aborted).toBe(true);
    navigateTo!("/projects/7/settings?q=2");
    await settle();
    expect(page.navigation.port.level(request)).toBeInstanceOf(Promise);
    settings.html("late");
    settings.done();
    await settle();
    expect(page.nativeApplied.some((chunk) => chunk.html?.includes("late"))).toBe(false);
    expect(page.host.receipts).toEqual([]);
  });

  it("#1002: pending promotion never binds A's complete mounted content as B", async () => {
    const page = boot();
    await settle();
    page.enable();
    let admit!: () => void;
    page.host.hold(
      new Promise<void>((resolve) => {
        admit = resolve;
      }),
    );
    const promoted = promotionOf();
    const outcome = page.navigation.promote(promoted.request);
    await settle();
    expect(page.host.intents).toMatchObject([{ promotion: cursorB }]);
    const request = { routeId: "tasks", params: { id: "7" }, search: false, firstRender: true };
    expect(page.navigation.port.level(request)).toBeInstanceOf(Promise);
    admit();
    await expect.poll(() => page.host.deliveries.length).toBe(3);
    expect(page.navigation.port.level(request)).toBeInstanceOf(Promise);
    expect(page.host.receipts).toEqual([]);
    for (const delivery of page.host.deliveries) {
      delivery.html("B");
      delivery.done();
    }
    await settle();
    expect(await outcome).toBe("committed");
    expect(page.views()).toEqual(["shell#:B", "project#7:B", "tasks#7:B"]);
  });

  it("a leaf whose route match changed since it mounted resets when a patch re-creates it", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true }), ...declared });
    await settle();
    page.enable();
    const input = page.mount.querySelector<HTMLInputElement>(".leaf-draft")!;
    input.value = "typed";

    // Router keeps the client level and its leaf across a params change (same route keys): the
    // leaf mounted under project 7 now shows project 8.
    navigateTo!("/projects/8/tasks");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    project.html("P8");
    tasks.html("T8");
    project.done();
    tasks.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#8:P8", "tasks#8:T8"]);
    expect(page.mount.querySelector(".leaf-draft")).toBe(input);

    // Its root key names the match it mounted with (project 7); the successor Router re-creates
    // carries project 8, so it is a fresh root and resets.
    expect(await patchClient(declared, "v2")).toEqual([]);
    const successor = page.mount.querySelector<HTMLInputElement>(".leaf-draft")!;
    expect(successor).not.toBe(input);
    expect(successor.value).toBe("");
    expect(page.halted).toEqual([]);
  });

  it("a client sub-layout keys on its own params: a patch above it after its child's param changed keeps its state", async () => {
    const declared = storeDeclarations();
    const page = boot({ plan: makePlan({ island: true }), ...declared });
    await settle();
    page.enable();
    navigateTo!("/projects/7/sections/1");
    const one = await page.host.level("sectionItem");
    one.html("I1");
    one.done();
    await settle();
    const input = page.mount.querySelector<HTMLInputElement>(".section-draft")!;
    input.value = "typed";
    // Router keeps the sub-layout across its child's param change.
    navigateTo!("/projects/7/sections/2");
    const two = await page.host.level("sectionItem", 1);
    two.html("I2");
    two.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "sectionItem#7/2:I2"]);
    expect(page.mount.querySelector(".section-draft")).toBe(input);

    // The layout patch re-creates the sub-layout with params {id 7, itemId 2}. Its own match is
    // {id 7}, unchanged since it mounted, so the successor reclaims its state.
    expect(await patchClient(declared, "v2")).toEqual([]);
    expect(page.mount.querySelector<HTMLElement>("[data-client]")?.dataset.version).toBe("v2");
    expect(log.filter((entry) => entry.startsWith("section")).sort()).toEqual([
      "section-cleanup:1",
      "section-mount:1",
      "section-mount:2",
    ]);
    expect(page.mount.querySelector(".section-draft")).toBe(input);
    expect(input.value).toBe("typed");
    expect(page.halted).toEqual([]);
  });

  it("a client level's authored Errored receives the authored error record of a server level it encloses", async () => {
    const page = boot({ plan: makePlan({ island: true }), ...storeDeclarations() });
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("E");
    settings.error("settings render failed");
    settings.done();
    await settle();
    expect(page.text("[data-errored]")).toBe("settings render failed");
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(page.halted).toEqual([]);
    // The level render alone delivers it to the authored Errored; the native Frame never receives
    // the record.
    expect(
      page.nativeApplied.filter((chunk) => chunk.id === settings.address).map(wireKind),
    ).not.toContain(":error");
    expect(page.recovered).toEqual([]);
    // The errored level is never receipted; the confirmed route stays.
    expect(page.host.settled).toEqual([[settings.id, "complete"]]);
    expect(page.host.receipts).toEqual([]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
    // The retained layout stays live: the next navigation below it replaces the fallback.
    page.click("to-7-tasks");
    const tasks = await page.host.level("tasks");
    tasks.html("T");
    tasks.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual(["island-mount:1"]);
  });

  it("boots from the adopted document levels without any server call", async () => {
    const page = boot();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
    expect(page.text("[data-leaf]")).toBe("leaf of 7");
    expect(page.host.intents).toEqual([]);
    expect(page.host.deliveries).toEqual([]);
  });

  it("sibling link streams only the changed level, keeps the island and paints before its terminal proof", async () => {
    const page = boot();
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    draft.focus();
    const trace: string[] = [];
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    expect(
      page.host.intents.map((intent) => [intent.epoch, intent.url.pathname, intent.adopt]),
    ).toEqual([[1, "/projects/7/settings", []]]);
    // Shell and project are retained: only the changed level is issued.
    expect(page.host.deliveries.map((delivery) => delivery.routeId)).toEqual(["settings"]);
    settings.html("first");
    await settle();
    trace.push(page.views().join(","));
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:first"]);
    expect(location.pathname).toBe("/projects/7/settings");
    expect(page.host.receipts).toEqual([]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
    settings.done();
    await settle();
    expect(page.host.settled).toEqual([[settings.id, "complete"]]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/settings");
    // The common island kept its instance, input and focus; the departed leaf disposed once.
    expect(page.mount.querySelector<HTMLInputElement>("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(document.activeElement).toBe(draft);
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual(["island-mount:1"]);
    expect(log.filter((entry) => entry.startsWith("leaf-cleanup"))).toEqual(["leaf-cleanup:1"]);
    expect(page.text("[data-leaf]")).toBe("leaf of 7");
    expect(page.documentPath).toEqual([]);
  });

  it("C supersedes a painted B: B is retired at once, C issues its levels in parallel, late B records are inert", async () => {
    const page = boot({ ignoreAbort: true });
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    draft.focus();
    page.click("to-7-settings");
    const b = await page.host.level("settings");
    b.html("B");
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:B"]);
    page.click("to-8-tasks");
    const project = await page.host.level("project", 1);
    const tasks = await page.host.level("tasks", 1);
    // Both changed levels were issued at acceptance, before either painted; B is not adopted.
    expect(
      page.host.intents.map((intent) => [intent.epoch, intent.url.pathname, intent.adopt]),
    ).toEqual([
      [1, "/projects/7/settings", []],
      [2, "/projects/8/tasks", []],
    ]);
    expect(page.host.deliveries.map((delivery) => [delivery.epoch, delivery.routeId])).toEqual([
      [1, "settings"],
      [2, "project"],
      [2, "tasks"],
    ]);
    expect(b.signal.aborted).toBe(true);
    await settle();
    expect(page.host.settled).toEqual([[b.id, "superseded"]]);
    const trace: string[] = [];
    const step = (label: string) =>
      trace.push(`${label}: ${page.views().join(",")} receipts=${page.host.receipts.length}`);
    step("C issued");
    project.html("C");
    await settle();
    step("C project painted");
    tasks.html("C");
    await settle();
    step("C tasks painted");
    // Forged late B traffic on its (retired) stream: record, authored error, completion.
    b.html("late");
    b.error("late B error");
    b.done();
    await settle();
    step("late B");
    project.done();
    await settle();
    step("C project complete");
    expect(page.host.receipts).toEqual([]);
    tasks.done();
    await settle();
    step("C tasks complete");
    // Router's transition holds the whole destination until every changed level painted, so
    // the page never shows C's project over B's settings level, and the receipt waits for both
    // terminal witnesses.
    expect(trace).toEqual([
      "C issued: shell#:boot,project#7:boot,settings#7:B receipts=0",
      "C project painted: shell#:boot,project#7:boot,settings#7:B receipts=0",
      "C tasks painted: shell#:boot,project#8:C,tasks#8:C receipts=0",
      "late B: shell#:boot,project#8:C,tasks#8:C receipts=0",
      "C project complete: shell#:boot,project#8:C,tasks#8:C receipts=0",
      "C tasks complete: shell#:boot,project#8:C,tasks#8:C receipts=1",
    ]);
    expect(page.views()).toEqual(["shell#:boot", "project#8:C", "tasks#8:C"]);
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/8/tasks");
    expect(page.host.settled).toEqual([
      [b.id, "superseded"],
      [project.id, "complete"],
      [tasks.id, "complete"],
    ]);
    expect(page.documentPath).toEqual([]);
    // The client level under the re-parameterized project level is the same island instance.
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(document.activeElement).toBe(draft);
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual(["island-mount:1"]);
    expect(page.text("[data-leaf]")).toBe("leaf of 8");
  });

  it("a superseded level that began applying retires its server evidence under its own Frame", async () => {
    // The page observation as the shell reaches it: each delivery's evidence handle is recorded.
    const key = Symbol.for("karst.runtime-observation.page");
    const scope = globalThis as Record<symbol, unknown>;
    const prior = scope[key];
    const handles: { id: string; failed: Element[]; applied: Element[] }[] = [];
    scope[key] = {
      tracking: true,
      serverAttempt: (_body: Element, id: string) => {
        const handle = { id, failed: [] as Element[], applied: [] as Element[] };
        handles.push(handle);
        return {
          accept: () => undefined,
          applied: (root: Element) => handle.applied.push(root),
          failed: (root: Element) => handle.failed.push(root),
        };
      },
    };
    try {
      const page = boot({ ignoreAbort: true });
      await settle();
      page.enable();
      page.click("to-7-settings");
      const b = await page.host.level("settings");
      b.html("B");
      await settle();
      const root = page.mount.querySelector(`[data-fid="${b.address}"]`);
      expect(root).not.toBeNull();
      page.click("to-8-tasks");
      await page.host.level("tasks", 1);
      await settle();
      const ofB = handles.find((handle) => handle.id === b.id)!;
      expect(ofB.failed).toEqual([root]);
      expect(ofB.applied).toEqual([]);
    } finally {
      scope[key] = prior;
    }
  });

  it("a history traversal streams the destination back without a document request", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("S");
    settings.done();
    await settle();
    history.back();
    const tasks = await page.host.level("tasks");
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/settings"],
      [2, "/projects/7/tasks"],
    ]);
    tasks.html("T");
    tasks.done();
    await settle();
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);
    expect(page.host.receipts).toEqual([
      { epoch: 1, result: "route-confirmed" },
      { epoch: 2, result: "route-confirmed" },
    ]);
    expect(page.documentPath).toEqual([]);
  });

  it("C clicked while B is pending writes history with C's own replace and scroll", async () => {
    const page = boot();
    await settle();
    page.enable();
    const push = vi.spyOn(history, "pushState");
    const replace = vi.spyOn(history, "replaceState");
    page.click("to-8-tasks");
    await page.host.level("project");
    page.click("to-7-settings-replace");
    const settings = await page.host.level("settings");
    expect(page.host.intents.map((intent) => intent.url.pathname)).toEqual([
      "/projects/8/tasks",
      "/projects/7/settings",
    ]);
    settings.html("C");
    await settle();
    expect(location.pathname).toBe("/projects/7/settings");
    expect(push).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(page.scrolls).not.toHaveBeenCalled();
    settings.done();
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
  });

  it("a synthetic or non-input event is no user navigation: C inherits pending B's history policy", async () => {
    for (const via of ["synthetic click", "message event"] as const) {
      const page = boot({ untrusted: via === "synthetic click" });
      await settle();
      page.enable();
      const push = vi.spyOn(history, "pushState");
      const replace = vi.spyOn(history, "replaceState");
      page.click("to-8-tasks");
      await page.host.level("project");
      if (via === "synthetic click") page.click("to-7-settings-replace");
      else {
        const listener = () => navigateTo!("/projects/7/settings", { replace: true });
        window.addEventListener("message", listener, { once: true });
        window.dispatchEvent(new Event("message"));
      }
      const settings = await page.host.level("settings");
      settings.html("C");
      settings.done();
      await settle();
      expect(location.pathname).toBe("/projects/7/settings");
      // B's push, never C's replace: B's entry stays.
      expect(push.mock.calls.map((call) => call[2])).toEqual(["/projects/7/settings"]);
      expect(replace.mock.calls.filter((call) => call[2] !== undefined && call[2] !== "")).toEqual(
        [],
      );
      vi.restoreAllMocks();
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("a same-URL click writes nothing and leaves nothing pending: the next navigation starts its own policy", async () => {
    const page = boot();
    await settle();
    page.enable();
    const push = vi.spyOn(history, "pushState");
    const replace = vi.spyOn(history, "replaceState");
    page.click("to-7-tasks");
    await settle();
    expect(page.host.intents).toEqual([]);
    expect(push).not.toHaveBeenCalled();
    // Outside any user event with nothing pending: this navigation's own policy (replace), which
    // its authored redirect hop inherits.
    navigateTo!("/projects/8/tasks", { replace: true });
    await page.host.level("project");
    navigateTo!("/projects/7/settings");
    const settings = await page.host.level("settings");
    settings.html("R");
    settings.done();
    await settle();
    expect(location.pathname).toBe("/projects/7/settings");
    expect(push).not.toHaveBeenCalled();
    expect(
      replace.mock.calls.map((call) => call[2]).filter((url) => url !== undefined && url !== ""),
    ).toEqual(["/projects/7/settings"]);
  });

  it("programmatic navigation streams like a link; link hover and focus make no server-route call", async () => {
    const page = boot();
    await settle();
    page.enable();
    for (const type of ["mouseover", "mousemove", "pointerover", "focusin", "touchstart"]) {
      page.mount.querySelector("#to-8-tasks")!.dispatchEvent(new Event(type, { bubbles: true }));
    }
    await settle(5);
    expect(page.host.intents).toEqual([]);
    expect(page.host.deliveries).toEqual([]);
    navigateTo!("/projects/7/settings");
    const settings = await page.host.level("settings");
    settings.html("P");
    settings.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:P"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(page.documentPath).toEqual([]);
  });

  it("routes a current level's authored error record to the nearest authored Errored and withholds the receipt", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("E");
    settings.error("settings render failed");
    settings.done();
    await settle();
    expect(page.text("[data-errored]")).toBe("settings render failed");
    expect(page.mount.querySelector("#draft")).not.toBeNull();
    expect(page.halted).toEqual([]);
    // An errored level is not a completed route level.
    expect(page.host.receipts).toEqual([]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
  });

  it("an error record under a level no authored Errored covers is an application fault, never a halted root", async () => {
    const console_ = vi.spyOn(console, "error");
    const page = boot();
    await settle();
    page.enable();
    page.click("to-8-tasks");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    // The worker's shape of an authored level error: the level's own record, then completion.
    project.html("P");
    project.error("Internal Server Error");
    project.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.halted).toEqual(["halt"]);
    expect(page.host.settled).toEqual(expect.arrayContaining([[project.id, "terminal"]]));
    expect(page.recovered).toEqual(["/projects/7/tasks"]);
    expect(tasks.signal.aborted).toBe(true);
    expect(page.host.receipts).toEqual([]);
    expect(page.host.diagnostics).toMatchObject([{ code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY" }]);
    expect(console_.mock.calls.some((args) => /REACTIVITY_HALTED/u.test(String(args[0])))).toBe(
      false,
    );
    // The level render alone owns the level's error record: rc.15 Frames would rethrow it from the
    // native Frame.
    expect(
      page.nativeApplied.filter((chunk) => chunk.id === project.address).map(wireKind),
    ).not.toContain(":error");
  });

  it("a pre-application fault reaches the authored Errored; a post-application fault halts and recovers exactly", async () => {
    const pre = boot();
    await settle();
    pre.enable();
    pre.click("to-7-settings");
    const refused = await pre.host.level("settings");
    refused.raw({ revision: 1, kind: "native-record", deliveryId: refused.id, payload: "{}" });
    await settle();
    expect(pre.text("[data-errored]")).toMatch(
      /KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY: UI delivery sequence at native-record.unpaired/u,
    );
    expect(pre.halted).toEqual([]);
    expect(pre.host.settled).toEqual([[refused.id, "released"]]);
    for (const cleanup of cleanups.splice(0)) cleanup();

    const post = boot();
    await settle();
    post.enable();
    post.click("to-7-settings");
    const failed = await post.host.level("settings");
    failed.html("partial");
    await settle();
    failed.abort("render-failed");
    await settle();
    expect(post.halted).toEqual(["halt"]);
    expect(post.host.settled).toEqual([[failed.id, "terminal"]]);
    expect(post.recovered).toEqual(["/projects/7/tasks"]);
    expect(post.host.receipts).toEqual([]);
  });

  it("only an authored Errored is a level's error owner, never a Karst component or Helm root boundary", () => {
    const seen: Record<string, boolean> = {};
    const Probe = (props: { name: string }) => {
      seen[props.name] = uiAuthoredErrorOwnerV1(getOwner());
      return null;
    };
    // A project component renders inside its automatic component boundary (the registry's slot).
    const store = installClientExecution();
    store._$define("app/main.tsx#Probe", Probe);
    const Slot = store._$ref("app/main.tsx#Probe") as (props: { name: string }) => JSX.Element;
    // The generated Helm root wraps the entry in a system Errored, not an authored one.
    const helmRoot = `${"p".repeat(4)}#host-helm-root` as SlotId;
    store._$define(helmRoot, () => (
      <Errored fallback={() => null}>
        <Slot name="helm-root" />
      </Errored>
    ));
    const mount = document.createElement("div");
    document.body.append(mount);
    const dispose = render(
      () => (
        <>
          <Probe name="bare" />
          <Slot name="slot" />
          <Errored fallback={() => null}>
            <Loading fallback={null}>
              <Probe name="authored" />
            </Loading>
          </Errored>
          <Errored fallback={() => null}>
            <Slot name="authored-outside-slot" />
          </Errored>
          {store._$ref(helmRoot)({}) as JSX.Element}
        </>
      ),
      mount,
    );
    dispose();
    store.dispose();
    expect(seen).toEqual({
      bare: false,
      slot: false,
      authored: true,
      "authored-outside-slot": true,
      "helm-root": false,
    });
  });

  it("a level refused before application with no authored Errored takes the document path, never halting", async () => {
    const console_ = vi.spyOn(console, "error");
    const page = boot();
    await settle();
    page.enable();
    // Shell and project render above the island's authored Errored; tasks and settings below it.
    expect(
      ["shell", "project", "tasks"].map((routeId) => page.levels!.native.errorOwned(routeId)),
    ).toEqual([false, false, true]);
    page.click("to-8-tasks");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    // A render failure before the level's first record (the KST_ACTION_DURING_RENDER shape).
    project.abort("render-failed");
    await settle();
    expect(page.documentPath).toEqual(["/projects/8/tasks"]);
    expect(page.host.diagnostics).toMatchObject([
      {
        code: "KST_UI_DELIVERY_REFUSED_BEFORE_APPLY",
        repairId: "retry-after",
        params: { reason: "preapplication-refusal" },
      },
    ]);
    expect(tasks.signal.aborted).toBe(true);
    expect(page.host.settled).toEqual(
      expect.arrayContaining([
        [project.id, "released"],
        [tasks.id, "superseded"],
      ]),
    );
    expect(page.host.settled).toHaveLength(2);
    // Late traffic of the retired sibling is inert; no receipt, no halt, no error owner.
    tasks.html("late");
    tasks.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.host.receipts).toEqual([]);
    expect(page.halted).toEqual([]);
    expect(page.recovered).toEqual([]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
    expect(console_.mock.calls.some((args) => /REACTIVITY_HALTED/u.test(String(args[0])))).toBe(
      false,
    );
    // Reactivity is alive: a newer navigation still streams over the same document.
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("S");
    settings.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(page.documentPath).toEqual(["/projects/8/tasks"]);
    expect(console_.mock.calls.some((args) => /REACTIVITY_HALTED/u.test(String(args[0])))).toBe(
      false,
    );
  });

  it("an uncovered pre-application refusal on a traversal reloads the document", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-8-tasks");
    for (const routeId of ["project", "tasks"]) {
      const delivery = await page.host.level(routeId);
      delivery.html("B");
      delivery.done();
    }
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    history.back();
    const project = await page.host.level("project", 2);
    unpaired(project);
    await settle();
    expect(page.documentPath).toEqual(["reload"]);
    expect(page.host.diagnostics).toMatchObject([
      { code: "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY" },
    ]);
    expect(page.halted).toEqual([]);
    expect(page.host.receipts).toHaveLength(1);
  });

  it("a refused intent takes the document path to the destination", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.host.refuse = true;
    page.click("to-7-settings");
    await settle();
    expect(page.documentPath).toEqual(["/projects/7/settings"]);
    expect(page.host.deliveries).toEqual([]);
    // An invalid destination is its own code, never supersession (KST_UI_DELIVERY_SUPERSEDED) or a delivery fault.
    expect(page.host.diagnostics).toMatchObject([
      {
        code: "KST_UI_NAVIGATION_STEP_REFUSED",
        repairId: "report-system-fault",
        params: { step: "intent", reason: "unmatched" },
      },
    ]);
  });

  it("a level the host refuses with a coded reason takes the document path and reports that reason", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.host.refuseLevel = "navigation-issue-budget";
    // The project level renders above the island's authored Errored: no error owner shows it.
    page.click("to-8-tasks");
    await settle();
    expect(page.documentPath).toEqual(["/projects/8/tasks"]);
    expect(page.host.diagnostics).toMatchObject([
      { code: "KST_UI_NAVIGATION_STEP_REFUSED", params: { step: "level", reason: "issue-budget" } },
    ]);
    expect(page.halted).toEqual([]);
  });

  it("a refused route receipt is reported unless the host already retired the attempt", async () => {
    for (const [reason, reported] of [
      ["mismatch", true],
      ["superseded", false],
    ] as const) {
      const page = boot();
      await settle();
      page.enable();
      page.host.refuseReceipt = reason;
      page.click("to-7-settings");
      const settings = await page.host.level("settings");
      settings.html("S");
      settings.done();
      await settle();
      expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-receipt-refused" }]);
      // The recovery target stays the bootstrap route; the displayed route is not claimed confirmed.
      expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
      expect(page.host.diagnostics).toEqual(
        reported
          ? [
              expect.objectContaining({
                code: "KST_UI_NAVIGATION_STEP_REFUSED",
                params: { step: "receipt", reason },
              }),
            ]
          : [],
      );
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("an admission exchange that fails takes the document path and reports why, never silently", async () => {
    const page = boot();
    await settle();
    page.enable();
    // An integration run found this shape: the answer's nested route id exceeded the codec bound.
    page.host.fail = new UiDeliveryProtocolErrorV1("shape", "route.routeId");
    page.click("to-7-settings");
    await settle();
    expect(page.documentPath).toEqual(["/projects/7/settings"]);
    expect(page.host.deliveries).toEqual([]);
    expect(page.host.diagnostics).toMatchObject([
      {
        code: "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY",
        params: { reason: "shape", field: "route.routeId" },
      },
    ]);
  });

  it("C adopts B's in-flight delivery of a level both render and confirms only with it complete", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-8-tasks");
    const project = await page.host.level("project");
    const bTasks = await page.host.level("tasks");
    project.html("B");
    await settle();
    navigateTo!("/projects/8/settings");
    const settings = await page.host.level("settings");
    expect(page.host.intents.map((intent) => [intent.epoch, intent.adopt])).toEqual([
      [1, []],
      [2, [project.id]],
    ]);
    expect(bTasks.signal.aborted).toBe(true);
    expect(project.signal.aborted).toBe(false);
    // Only the level C does not share was issued for C.
    expect(
      page.host.deliveries
        .filter((delivery) => delivery.epoch === 2)
        .map((delivery) => delivery.routeId),
    ).toEqual(["settings"]);
    settings.html("C");
    settings.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#8:B", "settings#8:C"]);
    expect(page.host.receipts).toEqual([]);
    project.done();
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/8/settings");
  });

  const unpaired = (delivery: HostDelivery) =>
    delivery.raw({ revision: 1, kind: "native-record", deliveryId: delivery.id, payload: "{}" });

  it("a single-root-Frame island document never enables streaming: every route change keeps the document path", async () => {
    const page = boot({ unlevelled: true });
    await settle();
    page.enable();
    expect(page.navigation.active).toBe(false);
    expect(page.navigation.streamable(new URL("/projects/7/settings", location.origin))).toBe(
      false,
    );
    page.click("to-7-settings");
    await settle();
    expect(page.documentPath).toEqual(["/projects/7/settings"]);
    expect(page.host.intents).toEqual([]);
    expect(location.pathname).toBe("/projects/7/tasks");
  });

  it("a destination with an unbound level or a client level this image lacks takes the document path", async () => {
    for (const options of [
      { missing: ["SettingsLeaf"] },
      { plan: makePlan({ unbound: ["settings"] }) },
    ]) {
      const page = boot(options);
      await settle();
      page.enable();
      expect(page.navigation.streamable(new URL("/projects/7/settings", location.origin))).toBe(
        false,
      );
      expect(page.navigation.streamable(new URL("/projects/8/tasks", location.origin))).toBe(true);
      page.click("to-7-settings");
      await settle();
      expect(page.documentPath).toEqual(["/projects/7/settings"]);
      expect(page.host.intents).toEqual([]);
      expect(location.pathname).toBe("/projects/7/tasks");
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("a bare level call at the bootstrap epoch is not mounted content: the level is still issued", async () => {
    const page = boot();
    await settle();
    page.enable();
    // Router's call surface (a preload) for a level the bootstrap document does not show.
    expect(
      page.navigation.port.level({ routeId: "settings", params: { id: "7" }, search: false }),
    ).toBe(addressOf("settings", { id: "7" }));
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    await settle();
    expect(page.host.receipts).toEqual([]);
    settings.html("S");
    settings.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
  });

  it("a level's routed error leaves with it: leave and return after a pre-application refusal or an error record", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const refused = await page.host.level("settings");
    unpaired(refused);
    await settle();
    expect(page.text("[data-errored]")).toMatch(/KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/u);
    page.click("to-7-tasks");
    const tasks = await page.host.level("tasks");
    tasks.html("T");
    tasks.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);

    page.click("to-7-settings");
    const failing = await page.host.level("settings", 2);
    failing.html("E");
    failing.error("settings render failed");
    await settle();
    expect(page.text("[data-errored]")).toBe("settings render failed");
    page.click("to-7-tasks");
    const back = await page.host.level("tasks", 3);
    back.html("T2");
    back.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();

    page.click("to-7-settings");
    const again = await page.host.level("settings", 4);
    again.html("S");
    again.done();
    await settle();
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 5, result: "route-confirmed" });
    expect(page.halted).toEqual([]);
  });

  it("refresh re-issues the destination in place; a bootstrap-local search level streams and rebinds", async () => {
    const page = boot();
    await settle();
    page.enable();
    expect(page.navigation.refresh()).toBe(true);
    const shell = await page.host.level("shell");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/tasks"],
    ]);
    for (const [delivery, label] of [
      [shell, "R"],
      [project, "R"],
      [tasks, "R"],
    ] as const) {
      delivery.html(label);
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:R", "project#7:R", "tasks#7:R"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    for (const cleanup of cleanups.splice(0)) cleanup();

    // The bootstrap document cannot know a search level's host-validated address. Its refresh is a
    // level delivery like any other: the admission names the address and the level rebinds to it.
    const local = boot({ plan: makePlan({ search: ["tasks"] }) });
    await settle();
    local.enable();
    const draft = local.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    expect(local.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
    expect(local.navigation.refresh()).toBe(true);
    const localTasks = await local.host.level("tasks");
    expect(localTasks.target.search).toEqual({});
    const localShell = await local.host.level("shell");
    const localProject = await local.host.level("project");
    for (const [delivery, label] of [
      [localShell, "R"],
      [localProject, "R"],
      [localTasks, "R"],
    ] as const) {
      delivery.html(label);
      delivery.done();
    }
    await settle();
    expect(local.documentPath).toEqual([]);
    expect(local.views()).toEqual(["shell#:R", "project#7:R", "tasks#7:R"]);
    expect(local.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(local.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    // Bound to its host address now: the next refresh re-issues it in place, with no rebinding.
    expect(local.navigation.refresh()).toBe(true);
    const again = await local.host.level("tasks", 3);
    expect(again.address).toBe(localTasks.address);
    again.html("R2");
    again.done();
    for (const delivery of local.host.deliveries.slice(3))
      if (delivery !== again) {
        delivery.html("R2");
        delivery.done();
      }
    await settle();
    expect(local.views()).toEqual(["shell#:R2", "project#7:R2", "tasks#7:R2"]);
    expect(local.host.receipts.at(-1)).toEqual({ epoch: 2, result: "route-confirmed" });
  });

  it("an action committing during a pending navigation refreshes the destination once it is current", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("C");
    await settle();
    // The action commits after C's level was requested: C continues, nothing is retired or re-sent.
    expect(page.navigation.refresh()).toBe(true);
    expect(page.navigation.refresh()).toBe(true);
    await settle();
    expect(settings.signal.aborted).toBe(false);
    expect(page.host.intents.map((intent) => intent.epoch)).toEqual([1]);
    settings.done();
    await settle();
    // C is current and confirmed first; then one coalesced refresh of the current destination (not
    // the departed tasks route) re-issues every level whose content predates the change.
    expect(page.host.receipts[0]).toEqual({ epoch: 1, result: "route-confirmed" });
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/settings"],
      [2, "/projects/7/settings"],
    ]);
    const refreshed = page.host.deliveries.filter((delivery) => delivery.epoch === 2);
    expect(refreshed.map((delivery) => delivery.routeId)).toEqual(["shell", "project", "settings"]);
    for (const delivery of refreshed) {
      delivery.html("R");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:R", "project#7:R", "settings#7:R"]);
    expect(page.host.receipts).toEqual([
      { epoch: 1, result: "route-confirmed" },
      { epoch: 2, result: "route-confirmed" },
    ]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/settings");
    expect(page.documentPath).toEqual([]);
  });

  it("an action committed before C's levels were requested is in C's snapshot: only kept levels refresh", async () => {
    const page = boot();
    await settle();
    page.enable();
    let admit!: () => void;
    page.host.hold(
      new Promise<void>((resolve) => {
        admit = resolve;
      }),
    );
    page.click("to-7-settings");
    await settle();
    expect(page.host.intents).toHaveLength(1);
    expect(page.navigation.refresh()).toBe(true);
    admit();
    const settings = await page.host.level("settings");
    settings.html("C");
    settings.done();
    await settle();
    const refreshed = page.host.deliveries.filter((delivery) => delivery.epoch === 2);
    expect(refreshed.map((delivery) => delivery.routeId)).toEqual(["shell", "project"]);
    for (const delivery of refreshed) {
      delivery.html("R");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:R", "project#7:R", "settings#7:C"]);
    expect(page.host.intents).toHaveLength(2);
  });

  it("a level the host ended as superseded by a commit is re-issued in its attempt, not halted", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("B-head");
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:B-head"]);
    // A durable action committed while the level rendered; its later reads were refused.
    settings.abort("superseded");
    const again = await page.host.level("settings", 1);
    expect(again.epoch).toBe(1);
    expect(page.host.intents).toHaveLength(1);
    await settle();
    expect(page.halted).toEqual([]);
    expect(page.host.settled).toEqual([[settings.id, "superseded"]]);
    // The retired delivery's partial paint stays until the re-issued one writes the same address.
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:B-head"]);
    again.html("fresh");
    again.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:fresh"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(page.documentPath).toEqual([]);
    expect(page.mount.querySelector("[data-errored]")).toBeNull();
  });

  it("a level superseded on every re-issue faults after three re-issues with a coded diagnostic", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    for (let delivery = 0; delivery < 4; delivery += 1) {
      const settings = await page.host.level("settings", delivery);
      expect(settings.epoch).toBe(1);
      settings.abort("superseded");
      await settle();
    }
    await settle();
    // One delivery and three re-issues in the same attempt; the fourth supersession is a fault.
    expect(page.host.deliveries.map((delivery) => delivery.routeId)).toEqual([
      "settings",
      "settings",
      "settings",
      "settings",
    ]);
    expect(page.host.intents).toHaveLength(1);
    expect(page.host.settled.map(([, outcome]) => outcome)).toEqual([
      "superseded",
      "superseded",
      "superseded",
      "released",
    ]);
    expect(page.host.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_UI_DELIVERY_SUPERSEDED",
        repairId: "retry-after",
        params: { reason: "superseded" },
      }),
    );
    expect(page.text("[data-errored]")).toBe(
      "UI route level render was superseded by committed data",
    );
    expect(page.halted).toEqual([]);
    expect(page.host.receipts).toEqual([]);
  });

  it("a refresh owed across a pre-application failure runs once, then stays idle until the next change", async () => {
    const page = boot();
    await settle();
    page.enable();
    const failTasks = (epoch: number) => {
      for (const delivery of page.host.deliveries.filter((row) => row.epoch === epoch)) {
        if (delivery.routeId === "tasks")
          delivery.raw({
            revision: 1,
            kind: "native-record",
            deliveryId: delivery.id,
            payload: "{}",
          });
        else {
          delivery.html(`R${epoch}`);
          delivery.done();
        }
      }
    };
    // An action commits: refresh 1 of the current destination. A second commit while it streams is owed.
    expect(page.navigation.refresh()).toBe(true);
    await expect.poll(() => page.host.deliveries.length).toBe(3);
    expect(page.navigation.refresh()).toBe(true);
    // Refresh 1's tasks level is refused before application under the authored Errored; the owed
    // refresh runs once against the current destination.
    failTasks(1);
    await expect.poll(() => page.host.deliveries.filter((row) => row.epoch === 2).length).toBe(3);
    // It fails the same way. The tasks address still holds the bootstrap's older completed content,
    // yet no further refresh follows: at most one owed refresh per change count.
    failTasks(2);
    await settle(5);
    await settle(5);
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/tasks"],
      [2, "/projects/7/tasks"],
    ]);
    expect(page.host.deliveries).toHaveLength(6);
    expect(page.text("[data-errored]")).toMatch(/KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/u);
    expect(page.halted).toEqual([]);
    expect(page.documentPath).toEqual([]);
    // The next change owes exactly one new refresh.
    expect(page.navigation.refresh()).toBe(true);
    await settle();
    expect(page.host.intents.map((intent) => intent.epoch)).toEqual([1, 2, 3]);
  });

  it("a navigation adopts refresh deliveries for levels it keeps and retires the rest; an unrequested one stays owed", async () => {
    const page = boot();
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    expect(page.navigation.refresh()).toBe(true);
    const shell = await page.host.level("shell");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    shell.html("R");
    tasks.html("R");
    await settle();
    // C keeps shell and project, so their in-flight refresh deliveries are adopted even after
    // paint; the departing tasks refresh is retired without waiting.
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    expect(page.host.intents.map((intent) => [intent.epoch, intent.adopt])).toEqual([
      [1, []],
      [2, [shell.id, project.id].sort()],
    ]);
    expect(tasks.signal.aborted).toBe(true);
    expect(shell.signal.aborted).toBe(false);
    for (const delivery of [shell, project, settings]) {
      delivery.html("C");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:C", "project#7:C", "settings#7:C"]);
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    // Every level of the destination already includes the change: nothing is owed.
    expect(page.host.intents).toHaveLength(2);
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    for (const cleanup of cleanups.splice(0)) cleanup();

    // A refresh level retired before its host request was issued cannot be adopted; the kept
    // layout it would have refreshed is refreshed once the destination is current.
    const held = boot();
    await settle();
    held.enable();
    let open!: () => void;
    held.host.holdOpens(
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    expect(held.navigation.refresh()).toBe(true);
    await settle();
    held.click("to-7-settings");
    await settle();
    expect(held.host.intents.map((intent) => [intent.epoch, intent.adopt])).toEqual([
      [1, []],
      [2, []],
    ]);
    held.host.holdOpens(undefined);
    open();
    const heldSettings = await held.host.level("settings");
    heldSettings.html("C");
    heldSettings.done();
    await settle();
    expect(held.host.receipts[0]).toEqual({ epoch: 2, result: "route-confirmed" });
    const owed = held.host.deliveries.filter((delivery) => delivery.epoch === 3);
    expect(owed.map((delivery) => delivery.routeId)).toEqual(["shell", "project"]);
    expect(held.host.intents.at(-1)?.url.pathname).toBe("/projects/7/settings");
  });

  it("a refused intent keeps its replace; a same-URL click after a pre-application refusal navigates again", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.host.refuse = true;
    page.click("to-7-settings-replace");
    await settle();
    expect(page.documentPath).toEqual(["/projects/7/settings replace"]);
    for (const cleanup of cleanups.splice(0)) cleanup();

    const retry = boot();
    await settle();
    retry.enable();
    retry.click("to-7-settings");
    const refused = await retry.host.level("settings");
    unpaired(refused);
    await settle();
    expect(retry.text("[data-errored]")).toMatch(/KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/u);
    retry.click("to-7-settings");
    const again = await retry.host.level("settings", 1);
    expect(retry.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/settings"],
      [2, "/projects/7/settings"],
    ]);
    again.html("R");
    again.done();
    await settle();
    expect(retry.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:R"]);
    expect(retry.mount.querySelector("[data-errored]")).toBeNull();
    expect(retry.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
  });

  it("a late admission answer for an older epoch is inert", async () => {
    const page = boot();
    await settle();
    page.enable();
    let admitB!: () => void;
    page.host.hold(
      new Promise<void>((resolve) => {
        admitB = resolve;
      }),
    );
    page.click("to-7-settings");
    await settle();
    page.host.hold(Promise.resolve());
    page.click("to-8-tasks");
    const project = await page.host.level("project");
    const tasks = await page.host.level("tasks");
    admitB();
    await settle();
    expect(page.host.intents.map((intent) => intent.epoch)).toEqual([1, 2]);
    expect(page.host.deliveries.map((delivery) => delivery.epoch)).toEqual([2, 2]);
    for (const delivery of [project, tasks]) {
      delivery.html("C");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#8:C", "tasks#8:C"]);
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(page.documentPath).toEqual([]);
  });

  it("C's pre-application fault after B painted reaches C's error owner, never halts, and keeps the confirmed route", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const b = await page.host.level("settings");
    b.html("B");
    await settle();
    page.click("to-7-tasks");
    const c = await page.host.level("tasks");
    unpaired(c);
    await settle();
    expect(page.text("[data-errored]")).toMatch(/KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/u);
    expect(page.halted).toEqual([]);
    expect(page.recovered).toEqual([]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
    expect(page.host.receipts).toEqual([]);
    expect(page.host.settled).toEqual([
      [b.id, "superseded"],
      [c.id, "released"],
    ]);
  });

  it("fault then retirement keeps the fault's policy; retirement then a late fault is inert", async () => {
    const faulted = boot();
    await settle();
    faulted.enable();
    faulted.click("to-7-settings");
    const c = await faulted.host.level("settings");
    unpaired(c);
    await settle();
    faulted.click("to-8-tasks");
    await faulted.host.level("project", 1);
    await settle();
    expect(faulted.host.settled).toEqual([[c.id, "released"]]);
    expect(faulted.halted).toEqual([]);
    for (const cleanup of cleanups.splice(0)) cleanup();

    const retired = boot({ ignoreAbort: true });
    await settle();
    retired.enable();
    retired.click("to-7-settings");
    const b = await retired.host.level("settings");
    b.html("B");
    await settle();
    retired.click("to-8-tasks");
    await retired.host.level("project", 1);
    await settle();
    // B had applied records; its late abort and a protocol fault after retirement change nothing.
    b.abort("render-failed");
    unpaired(b);
    await settle();
    expect(retired.halted).toEqual([]);
    expect(retired.recovered).toEqual([]);
    expect(retired.mount.querySelector("[data-errored]")).toBeNull();
    expect(retired.host.settled).toEqual([[b.id, "superseded"]]);
  });

  it("a fault after C painted, observed before a newer navigation, keeps the terminal policy; B never becomes recovery", async () => {
    const page = boot({ ignoreAbort: true });
    await settle();
    page.enable();
    page.click("to-7-settings");
    const a = await page.host.level("settings");
    a.html("A");
    a.done();
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    // B paints partially; C supersedes it while B's stream stays open, and paints.
    page.click("to-7-tasks");
    const b = await page.host.level("tasks", 1);
    b.html("B");
    await settle();
    page.click("to-8-tasks");
    const project = await page.host.level("project", 2);
    const tasks = await page.host.level("tasks", 2);
    project.html("C");
    tasks.html("C");
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#8:C", "tasks#8:C"]);
    // C's fault after its first paint and before its terminal proof is observed first.
    tasks.abort("render-failed");
    await settle();
    expect(page.halted).toEqual(["halt"]);
    const intents = page.host.intents.length;
    const deliveries = page.host.deliveries.length;
    // Then a newer navigation to B's URL, and late B traffic: neither streams, retires C or recovers B.
    page.click("to-7-tasks");
    b.html("late");
    b.error("late B");
    b.done();
    await settle();
    expect(page.host.intents).toHaveLength(intents);
    expect(page.host.deliveries).toHaveLength(deliveries);
    expect(page.host.settled.filter(([id]) => id === tasks.id)).toEqual([[tasks.id, "terminal"]]);
    expect(page.host.settled.filter(([id]) => id === b.id)).toEqual([[b.id, "superseded"]]);
    // The host's recovery target is A, the last confirmed route; B's and C's paint never confirmed.
    expect(page.host.recoveries).toBe(1);
    expect(page.recovered).toEqual(["/projects/7/settings"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(page.halted).toEqual(["halt"]);
    // The halted document leaves the newer navigation to the document path (the product fences the
    // mount, so only a traversal can still arrive); nothing of B's late stream reached the page.
    expect(page.documentPath).toEqual(["/projects/7/tasks"]);
    expect(page.nativeApplied.some((chunk) => chunk.html?.includes("late") === true)).toBe(false);
  });

  it("a child-only param change keeps every layout level and re-renders only its leaf; a layout param replaces the layout", async () => {
    const page = boot();
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    navigateTo!("/projects/7/items/1");
    const one = await page.host.level("item");
    one.html("I1");
    one.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "item#7/1:I1"]);
    const section = (routeId: string) => page.mount.querySelector(`[data-view="${routeId}"]`);
    const [shell, project] = [section("shell"), section("project")];
    navigateTo!("/projects/7/items/2");
    const two = await page.host.level("item", 1);
    // Only the leaf's args changed: Router keeps the layouts, so only the leaf level is issued.
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/items/1"],
      [2, "/projects/7/items/2"],
    ]);
    expect(page.host.deliveries.map((delivery) => [delivery.epoch, delivery.routeId])).toEqual([
      [1, "item"],
      [2, "item"],
    ]);
    expect(two.address).not.toBe(one.address);
    two.html("I2");
    two.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "item#7/2:I2"]);
    expect(section("shell")).toBe(shell);
    expect(section("project")).toBe(project);
    expect(page.host.receipts).toEqual([
      { epoch: 1, result: "route-confirmed" },
      { epoch: 2, result: "route-confirmed" },
    ]);
    expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/items/2");
    // A layout-relevant param replaces the layout level (and every level below it), not the shell.
    navigateTo!("/projects/8/items/2");
    const layout = await page.host.level("project");
    const leaf = await page.host.level("item", 2);
    expect(
      page.host.deliveries
        .filter((delivery) => delivery.epoch === 3)
        .map((delivery) => delivery.routeId),
    ).toEqual(["project", "item"]);
    for (const delivery of [layout, leaf]) {
      delivery.html("P8");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#8:P8", "item#8/2:P8"]);
    expect(section("shell")).toBe(shell);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 3, result: "route-confirmed" });
    // The client route level between them is native Router's: kept, with its island state.
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual(["island-mount:1"]);
    expect(page.documentPath).toEqual([]);
  });

  it("a search change re-renders exactly the levels that declare a search schema; a hash change renders nothing", async () => {
    const page = boot({ plan: makePlan({ search: ["tasks"] }) });
    await settle();
    page.enable();
    navigateTo!("/projects/7/tasks?q=a");
    const a = await page.host.level("tasks");
    expect(a.target.search).toEqual({ q: "a" });
    a.html("A");
    a.done();
    await settle();
    navigateTo!("/projects/7/tasks?q=b");
    const b = await page.host.level("tasks", 1);
    expect(b.target.search).toEqual({ q: "b" });
    expect(b.address).not.toBe(a.address);
    // Shell and project declare no schema: their args and addresses did not change.
    expect(page.host.deliveries.map((delivery) => [delivery.epoch, delivery.routeId])).toEqual([
      [1, "tasks"],
      [2, "tasks"],
    ]);
    b.html("B");
    b.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:B"]);
    expect(page.host.receipts).toEqual([
      { epoch: 1, result: "route-confirmed" },
      { epoch: 2, result: "route-confirmed" },
    ]);
    navigateTo!("/projects/7/tasks?q=b#section");
    await settle();
    expect(location.hash).toBe("#section");
    expect(page.host.intents).toHaveLength(2);
    expect(page.host.deliveries).toHaveLength(2);
    for (const cleanup of cleanups.splice(0)) cleanup();

    // Without any schema a search change renders no level; the URL still confirms.
    const plain = boot();
    await settle();
    plain.enable();
    navigateTo!("/projects/7/tasks?q=a");
    await settle();
    expect(
      plain.host.intents.map((intent) => [intent.epoch, intent.url.pathname, intent.url.search]),
    ).toEqual([[1, "/projects/7/tasks", "?q=a"]]);
    expect(plain.host.deliveries).toEqual([]);
    expect(plain.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:boot"]);
    expect(plain.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(plain.navigation.confirmed?.url).toEqual({
      pathname: "/projects/7/tasks",
      search: "?q=a",
    });
  });

  it("a level that reads Router location renders again on every URL change at its unchanged address", async () => {
    const page = boot({ plan: makePlan({ location: ["project"] }) });
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    const section = (routeId: string) => page.mount.querySelector(`[data-view="${routeId}"]`);
    const shell = section("shell");
    // A sibling leaf: Router keeps the project level (same args), yet its content is re-issued.
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    const project = await page.host.level("project");
    expect(project.address).toBe(addressOf("project", { id: "7" }));
    expect(
      page.host.deliveries.map((delivery) => [delivery.epoch, delivery.routeId]).sort(),
    ).toEqual([
      [1, "project"],
      [1, "settings"],
    ]);
    settings.html("S");
    settings.done();
    await settle();
    // Completion waits for the re-rendered layout.
    expect(page.host.receipts).toEqual([]);
    project.html("P1");
    project.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:P1", "settings#7:S"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    // A search-only change re-renders it alone; a hash-only change renders nothing.
    navigateTo!("/projects/7/settings?q=a");
    const again = await page.host.level("project", 2);
    expect(
      page.host.deliveries
        .filter((delivery) => delivery.epoch === 2)
        .map((delivery) => delivery.routeId),
    ).toEqual(["project"]);
    again.html("P2");
    again.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:P2", "settings#7:S"]);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 2, result: "route-confirmed" });
    navigateTo!("/projects/7/settings?q=a#top");
    await settle();
    expect(page.host.deliveries).toHaveLength(3);
    // Navigations never re-rendered the unmarked shell.
    expect(section("shell")).toBe(shell);
    // A refresh at the same URL keeps the ordinary rule: every level whose content predates the
    // change, the marked one once, at its unchanged address.
    expect(page.navigation.refresh()).toBe(true);
    await expect
      .poll(() => page.host.deliveries.filter((delivery) => delivery.epoch === 3).length)
      .toBe(3);
    const refreshed = page.host.deliveries.filter((delivery) => delivery.epoch === 3);
    expect(refreshed.map((delivery) => delivery.routeId).sort()).toEqual([
      "project",
      "settings",
      "shell",
    ]);
    expect(refreshed.find((delivery) => delivery.routeId === "project")!.address).toBe(
      project.address,
    );
    for (const delivery of refreshed) {
      delivery.html("R");
      delivery.done();
    }
    await settle();
    expect(page.views()).toEqual(["shell#:R", "project#7:R", "settings#7:R"]);
    expect(page.host.receipts.at(-1)).toEqual({ epoch: 3, result: "route-confirmed" });
    expect(page.host.intents.map((intent) => intent.epoch)).toEqual([1, 2, 3]);
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(page.documentPath).toEqual([]);
    for (const cleanup of cleanups.splice(0)) cleanup();

    // Another URL never adopts its in-flight delivery: it rendered the older URL.
    const racing = boot({ plan: makePlan({ location: ["project"] }) });
    await settle();
    racing.enable();
    racing.click("to-7-settings");
    const stale = await racing.host.level("project");
    await racing.host.level("settings");
    stale.html("old");
    await settle();
    navigateTo!("/projects/7/tasks");
    const fresh = await racing.host.level("project", 2);
    expect(racing.host.intents.map((intent) => intent.adopt)).toEqual([[], []]);
    expect(stale.signal.aborted).toBe(true);
    expect(fresh.epoch).toBe(2);
    // The retired delivery's late completion is inert; the fresh one paints and completes the route.
    stale.html("late");
    stale.done();
    fresh.html("new");
    fresh.done();
    await settle();
    expect(racing.views()).toEqual(["shell#:boot", "project#7:new", "tasks#7:boot"]);
    expect(racing.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(racing.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
    expect(racing.documentPath).toEqual([]);
  });

  it("two route sites of one component are distinct levels with their own address, owner and disposal", async () => {
    const page = boot({ plan: makePlan({ component: { settings: "Tasks" } }) });
    await settle();
    page.enable();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    expect(settings.address).not.toBe(addressOf("tasks", { id: "7" }));
    settings.html("S");
    settings.done();
    await settle();
    // Router keys a level by its route, never its component: the tasks level departed.
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:S"]);
    const leaves = () => log.filter((entry) => entry.startsWith("leaf")).sort();
    expect(leaves()).toEqual(["leaf-cleanup:1", "leaf-mount:1", "leaf-mount:2"]);
    page.click("to-7-tasks");
    // Its departed completed content is not reused: the level is delivered again.
    const tasks = await page.host.level("tasks");
    tasks.html("T");
    tasks.done();
    await settle();
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);
    expect(leaves()).toEqual([
      "leaf-cleanup:1",
      "leaf-cleanup:2",
      "leaf-mount:1",
      "leaf-mount:2",
      "leaf-mount:3",
    ]);
    expect(page.host.receipts).toEqual([
      { epoch: 1, result: "route-confirmed" },
      { epoch: 2, result: "route-confirmed" },
    ]);
  });

  it("native retirement drops every later record of the delivery at the guarded host, including the clean-EOF sweep", async () => {
    const page = boot();
    await settle();
    const address = addressOf("settings", { id: "9" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const records = async function* () {
      yield JSON.stringify({ type: "start", id: address, version: 1 });
      yield JSON.stringify(wireHtml(address, 1, "<p>live</p>"));
      await gate;
      yield JSON.stringify(wireHtml(address, 1, "<p>late</p>"));
    };
    const delivery = page.levels!.native.deliver({
      routeId: "settings",
      address,
      records: records(),
    });
    await delivery.firstApplied;
    const live = page.nativeApplied.filter((chunk) => chunk.id === address).map(wireKind);
    expect(live).toEqual(["start", "html"]);
    delivery.retire();
    release();
    // Forged traffic for the retired delivery reaching the host `_$SC` handlers use: a record, and a
    // started Frame whose source ends cleanly (rc.10+ answers with its own error record).
    const encoder = new TextEncoder();
    const framed = (record: object): Uint8Array => {
      const bytes = encoder.encode(JSON.stringify(record));
      return new Uint8Array([
        ...encoder.encode(`;0x${bytes.length.toString(16).padStart(8, "0")};`),
        ...bytes,
      ]);
    };
    for (const version of [1, 2]) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(framed({ type: "start", id: address, version }));
          controller.enqueue(framed(wireHtml(address, version, "<p>forged</p>")));
          controller.close();
        },
      });
      await applyFrameResponse(
        new Response(body, { headers: { "X-Frame-Stream": address } }),
        page.levels!.host,
        { version },
      ).catch(() => undefined);
    }
    await settle();
    expect(page.nativeApplied.filter((chunk) => chunk.id === address).map(wireKind)).toEqual(live);
    expect(page.nativeApplied.some((chunk) => /late|forged/u.test(JSON.stringify(chunk)))).toBe(
      false,
    );
  });

  it("a level's opening links data record (Router next.39+) is not its first visible record", async () => {
    const page = boot();
    await settle();
    const address = addressOf("settings", { id: "9" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const records = async function* () {
      yield JSON.stringify({ type: "start", id: address, version: 1 });
      yield JSON.stringify({
        type: "data",
        id: address,
        version: 1,
        key: "links",
        initial: true,
        node: { t: 0, s: 1 },
      });
      await gate;
      yield JSON.stringify(wireHtml(address, 1, "<p>live</p>"));
    };
    const delivery = page.levels!.native.deliver({
      routeId: "settings",
      address,
      records: records(),
    });
    let painted = false;
    void delivery.firstApplied.then(() => {
      painted = true;
    });
    await settle();
    expect(page.nativeApplied.filter((chunk) => chunk.id === address).map(wireKind)).toEqual([
      "start",
      "data",
    ]);
    expect(painted).toBe(false);
    release();
    await delivery.firstApplied;
    expect(page.nativeApplied.filter((chunk) => chunk.id === address).map(wireKind)).toEqual([
      "start",
      "data",
      "html",
    ]);
    delivery.retire();
  });
});

describe("exact recovery, levelled promotion and history edges", () => {
  const complete = (deliveries: readonly HostDelivery[], label: string): void => {
    for (const delivery of deliveries) {
      delivery.html(label);
      delivery.done();
    }
  };
  const levelsOf = async (page: ReturnType<typeof boot>, routeIds: readonly string[], after = 0) =>
    Promise.all(routeIds.map((routeId) => page.host.level(routeId, after)));

  it("a post-application fault recovers at the host's last confirmed route, never the browser's location", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    complete([await page.host.level("settings")], "S");
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    page.click("to-8-tasks");
    const project = await page.host.level("project", 1);
    project.html("partial");
    await settle();
    project.abort("render-failed");
    await settle();
    expect(page.halted).toEqual(["halt"]);
    expect(page.host.recoveries).toBe(1);
    // The host's ledger names the recovery URL; the browser's location (8/tasks) is never claimed.
    expect(page.recovered).toEqual(["/projects/7/settings"]);
    expect(page.documentPath).toEqual([]);
  });

  it("unavailable exact recovery is reported with its KST_RELOAD_TARGET_UNAVAILABLE reason; the halted document stays fenced", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.host.recoveryUnavailable = "expired";
    page.click("to-8-tasks");
    const project = await page.host.level("project");
    project.html("partial");
    await settle();
    project.abort("render-failed");
    await settle();
    expect(page.halted).toEqual(["halt"]);
    expect(page.recovered).toEqual([]);
    expect(page.documentPath).toEqual([]);
    // The active fault and the unavailable recovery are distinct outcomes.
    expect(page.host.diagnostics).toMatchObject([
      { code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY" },
      {
        code: "KST_RELOAD_TARGET_UNAVAILABLE",
        repairId: "reload-current-release",
        params: { reason: "expired" },
      },
    ]);
  });

  it("a levelled promotion streams every level under B at B's cursor and commits B at its route receipt", async () => {
    const page = boot();
    await settle();
    page.enable();
    const draft = page.mount.querySelector<HTMLInputElement>("#draft")!;
    draft.value = "typed";
    const promotion = promotionOf();
    const outcome = page.navigation.promote(promotion.request);
    const deliveries = await levelsOf(page, ["shell", "project", "tasks"]);
    expect(page.host.intents).toMatchObject([
      { epoch: 1, url: { pathname: "/projects/7/tasks" }, adopt: [], promotion: cursorB },
    ]);
    expect(promotion.events).toEqual(["stage", "bind:B"]);
    complete(deliveries, "B");
    await settle();
    expect(await outcome).toBe("committed");
    expect(promotion.events).toEqual(["stage", "bind:B", "commit"]);
    expect(page.views()).toEqual(["shell#:B", "project#7:B", "tasks#7:B"]);
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    expect(page.navigation.confirmed?.releaseImageId).toBe(imageB);
    // Client levels and their state stay: B re-renders only the server levels.
    expect(page.mount.querySelector("#draft")).toBe(draft);
    expect(draft.value).toBe("typed");
    expect(log.filter((entry) => entry.startsWith("island"))).toEqual(["island-mount:1"]);
    expect(page.halted).toEqual([]);
    expect(page.documentPath).toEqual([]);
  });

  it("a newer intent before B applied aborts the stage, keeps A, and B runs again at the newest destination", async () => {
    const page = boot();
    await settle();
    page.enable();
    const promotion = promotionOf();
    const outcome = page.navigation.promote(promotion.request);
    const promoted = await levelsOf(page, ["shell", "project", "tasks"]);
    page.click("to-7-settings");
    await settle();
    // The route intent did not wait: staged work aborted and A's gate reopened at once.
    expect(promotion.events).toEqual(["stage", "bind:B", "abort"]);
    expect(promoted.every((delivery) => delivery.signal.aborted)).toBe(true);
    expect(
      page.host.intents.map((intent) => [
        intent.epoch,
        intent.url.pathname,
        intent.promotion !== undefined,
      ]),
    ).toEqual([
      [1, "/projects/7/tasks", true],
      [2, "/projects/7/settings", false],
    ]);
    complete([await page.host.level("settings", 3)], "A");
    await settle();
    expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
    expect(page.navigation.confirmed?.releaseImageId).toBe(imageId);
    // Once the destination settled, the promotion runs again from staging at the new destination.
    const again = await levelsOf(page, ["shell", "project", "settings"], 4);
    expect(page.host.intents.at(-1)).toMatchObject({
      epoch: 3,
      url: { pathname: "/projects/7/settings" },
      promotion: cursorB,
    });
    complete(again, "B");
    await settle();
    expect(await outcome).toBe("committed");
    expect(promotion.events).toEqual(["stage", "bind:B", "abort", "stage", "bind:B", "commit"]);
    expect(page.views()).toEqual(["shell#:B", "project#7:B", "settings#7:B"]);
    expect(page.halted).toEqual([]);
  });

  it("a newer intent after B applied fences and hands off at the newest URL; nothing rolls back to A", async () => {
    for (const traversal of [false, true]) {
      const page = boot();
      await settle();
      page.enable();
      if (traversal) {
        page.click("to-7-settings");
        complete([await page.host.level("settings")], "A");
        await settle();
      }
      const after = page.host.deliveries.length;
      const promotion = promotionOf();
      const outcome = page.navigation.promote(promotion.request);
      const promoted = await levelsOf(
        page,
        ["shell", "project", traversal ? "settings" : "tasks"],
        after,
      );
      promoted[0]!.html("B");
      await settle();
      if (traversal) history.back();
      else page.click("to-8-tasks");
      await settle();
      expect(await outcome).toBe("handoff");
      expect(page.halted).toEqual(["halt"]);
      expect(promoted.every((delivery) => delivery.signal.aborted)).toBe(true);
      // The host reserved its held image at the newest URL; the document loads it there.
      expect(page.host.handoffs).toEqual([traversal ? "/projects/7/tasks" : "/projects/8/tasks"]);
      expect(page.handedOff).toEqual([
        traversal ? "/projects/7/tasks traversal" : "/projects/8/tasks",
      ]);
      // No A-side rollback: the staged successor is neither committed nor aborted in place.
      expect(promotion.events).toEqual(["stage", "bind:B"]);
      expect(page.host.intents.filter((intent) => intent.promotion === undefined)).toHaveLength(
        traversal ? 1 : 0,
      );
      expect(page.documentPath).toEqual([]);
      expect(page.host.diagnostics).toEqual([]);
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("a handoff the host cannot reserve takes the plain document path and reports KST_RELOAD_TARGET_UNAVAILABLE, not a delivery refusal", async () => {
    const page = boot();
    await settle();
    page.enable();
    const after = page.host.deliveries.length;
    const outcome = page.navigation.promote(promotionOf().request);
    const promoted = await levelsOf(page, ["shell", "project", "tasks"], after);
    promoted[0]!.html("B");
    await settle();
    page.host.recoveryUnavailable = "selection-moved";
    page.click("to-8-tasks");
    await settle();
    expect(await outcome).toBe("handoff");
    expect(page.handedOff).toEqual([]);
    expect(page.documentPath).toEqual(["/projects/8/tasks"]);
    expect(page.host.diagnostics).toMatchObject([
      { code: "KST_RELOAD_TARGET_UNAVAILABLE", params: { reason: "selection-moved" } },
    ]);
  });

  it("a coded host refusal of a promotion level re-issued after B applied is terminal, not a navigation refusal", async () => {
    const page = boot();
    await settle();
    page.enable();
    const outcome = page.navigation.promote(promotionOf().request);
    const [shell, project] = await levelsOf(page, ["shell", "project", "tasks"]);
    shell!.html("B");
    await settle();
    page.host.refuseLevel = "navigation-issue-budget";
    shell!.abort("superseded");
    await settle();
    expect(await outcome).toBe("terminal");
    expect(page.halted).toEqual(["halt"]);
    expect(page.host.diagnostics).toMatchObject([
      { code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY", repairId: "reload-exact-predecessor" },
    ]);
    expect(page.host.settled).toContainEqual([project!.id, "terminal"]);
    expect(page.recovered).toEqual(["/projects/7/tasks"]);
  });

  it("B stays applied after a painted promotion level is re-issued: a later fault is terminal, a newer intent hands off", async () => {
    for (const next of ["fault", "unissued", "intent"] as const) {
      const page = boot();
      await settle();
      page.enable();
      const promotion = promotionOf();
      const outcome = page.navigation.promote(promotion.request);
      const [shell, project, tasks] = await levelsOf(page, ["shell", "project", "tasks"]);
      shell!.html("B");
      await settle();
      expect(page.views()[0]).toBe("shell#:B");
      // A commit moved the shell's data: the painted delivery is replaced by an unpainted one.
      const openUiFrames = page.host.transport.openUiFrames!;
      if (next === "unissued") {
        page.host.transport.openUiFrames = async () => {
          page.host.transport.openUiFrames = openUiFrames;
          throw new TypeError("level request failed");
        };
      }
      shell!.abort("superseded");
      await settle();
      if (next === "intent") {
        await page.host.level("shell", 3);
        page.click("to-8-tasks");
        await settle();
        expect(await outcome).toBe("handoff");
        expect(page.handedOff).toEqual(["/projects/8/tasks"]);
        expect(page.host.intents.filter((intent) => intent.promotion === undefined)).toEqual([]);
      } else {
        if (next === "fault") (await page.host.level("shell", 3)).abort("render-failed");
        await settle();
        // B's partial DOM is on screen: never `retained`, never A reopened under it.
        expect(await outcome).toBe("terminal");
        expect(page.host.recoveries).toBe(1);
        expect(page.recovered).toEqual(["/projects/7/tasks"]);
        // An unissued level names the failure through another issued level of its attempt.
        const named = next === "fault" ? (await page.host.level("shell", 3)).id : project!.id;
        expect(page.host.settled).toContainEqual([named, "terminal"]);
        expect(tasks!.signal.aborted).toBe(true);
      }
      expect(page.halted).toEqual(["halt"]);
      expect(promotion.events).toEqual(["stage", "bind:B"]);
      expect(page.documentPath).toEqual([]);
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  for (const unavailable of [false, true]) {
    it(`recovers by accepted epoch when every painted promotion level was superseded before re-issue${unavailable ? " and reports unavailable recovery" : ""}`, async () => {
      const page = boot();
      await settle();
      page.enable();
      // Confirm a route beyond bootstrap so recovery cannot accidentally hardcode the boot URL.
      page.click("to-7-settings");
      complete([await page.host.level("settings")], "A");
      await settle();
      const promotion = promotionOf();
      const outcome = page.navigation.promote(promotion.request);
      const promoted = await levelsOf(page, ["shell", "project", "settings"], 1);
      for (const delivery of promoted) delivery.html("B");
      await settle();
      expect(page.views()).toEqual(["shell#:B", "project#7:B", "settings#7:B"]);
      const replacements: Array<{ signal: AbortSignal; refuse(error: unknown): void }> = [];
      page.host.transport.openUiFrames = (_request, _release, signal) =>
        new Promise<Response>((_resolve, reject) => {
          replacements.push({ signal, refuse: reject });
        });
      for (const delivery of promoted) delivery.abort("superseded");
      await settle();
      expect(replacements).toHaveLength(3);
      expect(page.host.settled.slice(1)).toEqual(
        promoted.map((delivery) => [delivery.id, "superseded"]),
      );
      expect(page.halted).toEqual([]);
      if (unavailable) page.host.recoveryUnavailable = "expired";
      replacements[0]!.refuse(new TypeError("level request failed before issue"));
      await settle();
      expect(await outcome).toBe("terminal");
      expect(page.halted).toEqual(["halt"]);
      expect(replacements.every((replacement) => replacement.signal.aborted)).toBe(true);
      expect(page.host.recoveryRequests).toEqual([{ revision: 1, kind: "recover", epoch: 2 }]);
      // Superseded delivery IDs do not become synthetic terminal settlements.
      expect(page.host.settled.slice(1)).toEqual(
        promoted.map((delivery) => [delivery.id, "superseded"]),
      );
      expect(page.recovered).toEqual(unavailable ? [] : ["/projects/7/settings"]);
      expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
      expect(promotion.events).toEqual(["stage", "bind:B"]);
      expect(page.documentPath).toEqual([]);
      expect(page.host.diagnostics).toMatchObject(
        unavailable
          ? [
              { code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY" },
              { code: "KST_RELOAD_TARGET_UNAVAILABLE", params: { reason: "expired" } },
            ]
          : [{ code: "KST_UI_DELIVERY_FAILED_AFTER_APPLY" }],
      );
      for (const replacement of replacements.slice(1))
        replacement.refuse(new TypeError("late request failure"));
      await settle();
      expect(page.host.recoveryRequests).toHaveLength(1);
      expect(page.host.diagnostics).toHaveLength(unavailable ? 2 : 1);
    });
  }

  it("a promotion the host refuses before application keeps A: unsupported reloads, anything else retains", async () => {
    for (const [reason, expected] of [
      ["unsupported", "reload"],
      ["image-unavailable", "retained"],
    ] as const) {
      const page = boot();
      await settle();
      page.enable();
      page.host.refusePromotion = reason;
      const promotion = promotionOf();
      expect(await page.navigation.promote(promotion.request)).toBe(expected);
      expect(promotion.events).toEqual(["stage", "abort"]);
      expect(page.host.deliveries).toEqual([]);
      expect(page.halted).toEqual([]);
      // A stays the navigable image.
      page.host.refusePromotion = undefined;
      page.click("to-7-settings");
      complete([await page.host.level("settings")], "A");
      await settle();
      expect(page.host.receipts).toEqual([{ epoch: 2, result: "route-confirmed" }]);
      expect(page.navigation.confirmed?.releaseImageId).toBe(imageId);
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("discards a promotion admission before any level when its identity or staged binding fails, keeping A", async () => {
    for (const fault of ["identity", "binding"] as const) {
      const page = boot();
      await settle();
      page.enable();
      const before = page.views();
      page.host.mismatchPromotion = fault === "identity";
      const promotion = promotionOf(
        fault === "binding" ? { bindError: new Error("staged binding failed") } : {},
      );
      expect(await page.navigation.promote(promotion.request)).toBe(
        fault === "identity" ? "retained" : "reload",
      );
      expect(page.host.discardedPromotions).toEqual([1]);
      expect(page.host.deliveries).toEqual([]);
      expect(promotion.events.at(-1)).toBe("abort");
      expect(page.views()).toEqual(before);
      expect(page.halted).toEqual([]);
      expect(page.host.recoveries).toBe(0);
      expect(
        page.host.correlation.receipt({
          revision: 1,
          kind: "route-receipt",
          epoch: 1,
          url: { pathname: "/projects/7/tasks", search: "" },
          releaseImageId: imageB,
          deliveries: [],
        }),
      ).toMatchObject({ kind: "route-receipt-refused", reason: "superseded" });
      expect(page.navigation.confirmed?.releaseImageId).toBe(imageId);
      expect(page.host.diagnostics).toHaveLength(1);
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("a delayed discard cannot end a newer intent or the promotion restarted after it", async () => {
    const page = boot();
    await settle();
    page.enable();
    let release!: () => void;
    page.host.holdDiscards(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    page.host.mismatchPromotion = true;
    const promotion = promotionOf();
    const outcome = page.navigation.promote(promotion.request);
    await settle();
    expect(page.host.discardedPromotions).toEqual([1]);
    page.host.mismatchPromotion = false;
    page.click("to-7-settings");
    complete([await page.host.level("settings")], "A");
    await settle();
    const levels = await levelsOf(page, ["shell", "project", "settings"], 1);
    expect(page.host.intents.map((intent) => intent.epoch)).toEqual([1, 2, 3]);
    release();
    await settle();
    expect(promotion.events).toEqual(["stage", "abort", "stage", "bind:B"]);
    complete(levels, "B");
    expect(await outcome).toBe("committed");
    expect(page.navigation.confirmed?.releaseImageId).toBe(imageB);
    expect(page.host.recoveries).toBe(0);
  });

  it("Back and Forward while B is partially applied retire B and stream each traversal target", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    const partial = await page.host.level("settings");
    partial.html("B");
    await settle();
    history.back();
    const tasks = await page.host.level("tasks");
    expect(partial.signal.aborted).toBe(true);
    complete([tasks], "T");
    await settle();
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "tasks#7:T"]);
    history.forward();
    const settings = await page.host.level("settings", 2);
    complete([settings], "F");
    await settle();
    expect(location.pathname).toBe("/projects/7/settings");
    expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:F"]);
    expect(page.host.intents.map((intent) => [intent.epoch, intent.url.pathname])).toEqual([
      [1, "/projects/7/settings"],
      [2, "/projects/7/tasks"],
      [3, "/projects/7/settings"],
    ]);
    expect(page.host.receipts).toEqual([
      { epoch: 2, result: "route-confirmed" },
      { epoch: 3, result: "route-confirmed" },
    ]);
    expect(page.documentPath).toEqual([]);
  });

  it("a numeric traversal streams the destination two entries back", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    complete([await page.host.level("settings")], "S");
    await settle();
    page.click("to-8-tasks");
    complete(await levelsOf(page, ["project", "tasks"], 1), "E");
    await settle();
    expect(location.pathname).toBe("/projects/8/tasks");
    history.go(-2);
    complete(await levelsOf(page, ["project", "tasks"], 3), "G");
    await settle();
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.views()).toEqual(["shell#:boot", "project#7:G", "tasks#7:G"]);
    expect(page.host.intents.map((intent) => intent.url.pathname)).toEqual([
      "/projects/7/settings",
      "/projects/8/tasks",
      "/projects/7/tasks",
    ]);
    expect(page.host.receipts.map((receipt) => receipt.result)).toEqual([
      "route-confirmed",
      "route-confirmed",
      "route-confirmed",
    ]);
  });

  it("an authored redirect while B is pending inherits B's history policy: one entry, the entry B left intact", async () => {
    const page = boot();
    await settle();
    page.enable();
    const push = vi.spyOn(history, "pushState");
    const replace = vi.spyOn(history, "replaceState");
    page.click("to-8-tasks");
    await page.host.level("project");
    // Outside any user event: Router's redirect hop of B, whatever options the redirect names.
    navigateTo!("/projects/7/settings", { replace: true });
    complete([await page.host.level("settings")], "R");
    await settle();
    expect(location.pathname).toBe("/projects/7/settings");
    expect(push.mock.calls.map((call) => call[2])).toEqual(["/projects/7/settings"]);
    expect(replace.mock.calls.filter((call) => call[2] !== undefined)).toEqual([]);
    history.back();
    await settle();
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.host.intents.map((intent) => intent.url.pathname)).toEqual([
      "/projects/8/tasks",
      "/projects/7/settings",
      "/projects/7/tasks",
    ]);
  });

  it("a search change streams its search level; a hash-only change makes no server call", async () => {
    const page = boot({ plan: makePlan({ search: ["tasks"] }) });
    await settle();
    page.enable();
    navigateTo!("/projects/7/tasks?q=1");
    const tasks = await page.host.level("tasks");
    expect(tasks.target.search).toEqual({ q: "1" });
    expect(page.host.intents.map((intent) => intent.url)).toEqual([
      { pathname: "/projects/7/tasks", search: "?q=1" },
    ]);
    complete([tasks], "Q");
    await settle();
    expect(location.search).toBe("?q=1");
    expect(page.host.receipts).toEqual([{ epoch: 1, result: "route-confirmed" }]);
    navigateTo!("/projects/7/tasks?q=1#notes");
    await settle();
    expect(location.hash).toBe("#notes");
    expect(page.host.intents).toHaveLength(1);
    expect(page.documentPath).toEqual([]);
  });

  it("an authored useBeforeLeave block keeps the route; a blocked Back restores its entry without a phantom", async () => {
    const page = boot();
    await settle();
    page.enable();
    page.click("to-7-settings");
    complete([await page.host.level("settings")], "S");
    await settle();
    const length = history.length;
    blockLeave = true;
    page.click("to-8-tasks");
    await settle();
    expect(location.pathname).toBe("/projects/7/settings");
    history.back();
    await settle(5);
    expect(location.pathname).toBe("/projects/7/settings");
    expect(history.length).toBe(length);
    expect(page.host.intents).toHaveLength(1);
    blockLeave = false;
    history.back();
    complete([await page.host.level("tasks")], "T");
    await settle();
    expect(location.pathname).toBe("/projects/7/tasks");
    expect(page.host.intents.map((intent) => intent.url.pathname)).toEqual([
      "/projects/7/settings",
      "/projects/7/tasks",
    ]);
    expect(page.documentPath).toEqual([]);
  });

  it("a refusal after B disposed the predecessor level takes the document path; nothing claims to restore it", async () => {
    for (const traversal of [false, true]) {
      const page = boot();
      await settle();
      page.enable();
      page.click("to-7-settings");
      const partial = await page.host.level("settings");
      partial.html("B");
      await settle();
      // A's tasks level is gone from the document: B's partial settings level replaced it.
      expect(page.views()).toEqual(["shell#:boot", "project#7:boot", "settings#7:B"]);
      page.host.refuse = true;
      if (traversal) history.back();
      else page.click("to-8-tasks");
      await settle();
      expect(page.documentPath).toEqual([traversal ? "reload" : "/projects/8/tasks"]);
      expect(page.halted).toEqual([]);
      expect(page.recovered).toEqual([]);
      expect(page.host.recoveries).toBe(0);
      expect(page.host.receipts).toEqual([]);
      expect(page.navigation.confirmed?.url.pathname).toBe("/projects/7/tasks");
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });
});

describe("levelled navigation record links", () => {
  it("a client level that navigation mounts reads the document's record routes and follows a successor", async () => {
    // The island revision publishes its native rows before the Router mounts (`record-routes.test.tsx`).
    const rows = (path: string) => ({
      rootRouteId: "root",
      routes: [
        { routeId: "root", pathContract: "/", children: ["person"], preloadQueryUseSiteIds: [] },
        {
          routeId: "person",
          pathContract: path,
          children: [],
          preloadQueryUseSiteIds: [],
          record: "people",
        },
      ],
    });
    const published = publishRecordRoutesV1(rows("/people/:id"));
    let mounts = 0;
    const RecordLeaf = () => {
      mounts += 1;
      return (
        <a data-record="" href={recordHref("people", "p 1")}>
          person
        </a>
      );
    };
    const page = boot({ components: { ProjectClient, Leaf, SettingsLeaf: RecordLeaf } });
    await settle();
    page.enable();
    expect(page.mount.querySelector("[data-record]")).toBeNull();
    page.click("to-7-settings");
    const settings = await page.host.level("settings");
    settings.html("S");
    settings.done();
    await settle();
    const link = page.mount.querySelector("[data-record]");
    expect(link?.getAttribute("href")).toBe("/people/p%201");
    const successor = publishRecordRoutesV1(rows("/staff/:id"));
    await settle();
    expect(page.mount.querySelector("[data-record]")).toBe(link);
    expect(link?.getAttribute("href")).toBe("/staff/p%201");
    expect(mounts).toBe(1);
    retractRecordRouteMapV1(published);
    retractRecordRouteMapV1(successor);
  });
});
