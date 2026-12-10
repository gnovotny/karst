/**
 * Admission of one post-bootstrap Frames delivery before native application: the delivery-open
 * authority check and the per-record native ownership guard.
 * Refresh and promotion deliveries target the document root Frame; navigation deliveries target one route level's
 * Frame (`UiNativeLevelGuardV1`).
 */
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  checkUiNavigationOpenV1,
  uiNativeSlotAddressV1,
  type UiDeliveryOpenV1,
  type UiDeliveryRecordEnvelopeV1,
  type UiNavigationAdmissionV1,
  type UiPlanV1,
  type UiRouteLevelTargetV1,
} from "@karst/atlas";
import { workCount, workEnd, workStart } from "@karst/crypto/work";

import {
  sameProjectBrowserCursor,
  type ProjectBrowserCursorV1,
  type ProjectBrowserReleaseV1,
} from "./project-browser-protocol";

/**
 * The host's complete client module/export set for one plan, in wire order, encoded once per
 * revision at its decode; every delivery open of that revision compares its own encoding with it.
 */
export function uiClientModulesEncodingV1(plan: UiPlanV1): string {
  return JSON.stringify(uiClientModules(plan));
}

function uiClientModules(plan: UiPlanV1): UiDeliveryOpenV1["clientModules"] {
  const digests = new Map(
    plan.modules
      .filter((module) => module.side === "client")
      .map((module) => [module.entryKey, module.digest]),
  );
  const result = new Map<string, UiDeliveryOpenV1["clientModules"][number]>();
  const add = (entryKey: string, exportName: string): void => {
    const digest = digests.get(entryKey);
    if (digest === undefined) throw new TypeError("UI client export is outside the admitted plan");
    result.set(`${entryKey}\0${exportName}`, { entryKey, digest, exportName });
  };
  if (plan.browserEntryKey === undefined) throw new TypeError("UI browser entry is absent");
  for (const module of plan.modules) if (module.side === "client") add(module.entryKey, "*");
  add(plan.browserEntryKey, "default");
  if (plan.entry.client !== null) add(plan.entry.client.entryKey, plan.entry.client.exportName);
  for (const site of plan.sites)
    if (site.client !== null) add(site.client.entryKey, site.client.exportName);
  workCount("browser.ui-client-modules.rows", result.size);
  return [...result.values()].sort((a, b) =>
    `${a.entryKey}\0${a.exportName}`.localeCompare(`${b.entryKey}\0${b.exportName}`),
  );
}

interface UiDeliveryOpenAuthority {
  readonly open: UiDeliveryOpenV1;
  readonly clientId: string;
  readonly imageId: string;
  readonly release: ProjectBrowserReleaseV1;
  readonly cursor: ProjectBrowserCursorV1;
  readonly plan: UiPlanV1;
  /** The installed revision's issuer plan digest, decoded from its digest-bound revision document. */
  readonly planDigest: string;
  /** The installed revision's native index digest, verified with its complete part closure at decode. */
  readonly nativeDataDigest: string;
  /** The installed revision's `uiClientModulesEncodingV1`, computed once at decode. */
  readonly clientModuleSet: string;
  readonly predecessorImageId: string;
}

/** Image, plan, native data and the complete client module set, common to every open. */
function assertInstalledAuthority(input: UiDeliveryOpenAuthority): void {
  const start = workStart();
  const { open, release, plan } = input;
  if (
    open.browserClientId !== input.clientId ||
    open.releaseImageId !== input.imageId ||
    open.versionId !== release.versionId ||
    !sameProjectBrowserCursor(open.cursor, input.cursor) ||
    open.predecessorImageId !== input.predecessorImageId ||
    open.uiPlanDigest !== input.planDigest ||
    (open.route.routeId !== null && !plan.routeIds.includes(open.route.routeId)) ||
    open.nativeDataDigest !== input.nativeDataDigest ||
    JSON.stringify(open.clientModules) !== input.clientModuleSet
  ) {
    throw new TypeError("UI delivery open differs from installed document authority");
  }
  workEnd("browser.ui-delivery-open-authority", start);
}

/** Refresh/promotion: the document root Frame at the document's own route. */
export function assertUiDeliveryOpen(
  input: UiDeliveryOpenAuthority & Readonly<{ pathname: string; search: string }>,
): void {
  assertInstalledAuthority(input);
  const { open } = input;
  if (
    open.targetFrameId !== UI_NATIVE_FRAME_ROOT_ID_V1 ||
    open.targetOccurrenceId !== "entry" ||
    // A route-level open is never a refresh/promotion.
    open.navigation !== null ||
    open.route.pathname !== input.pathname ||
    open.route.search !== input.search
  ) {
    throw new TypeError("UI delivery open differs from installed document authority");
  }
}

/**
 * Level delivery: same installed authority, plus the navigation correlation check against the accepted
 * attempt that issued it (KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `identity` on any difference).
 */
export function assertUiNavigationOpen(
  input: UiDeliveryOpenAuthority &
    Readonly<{
      admission: Extract<UiNavigationAdmissionV1, { kind: "navigation-accepted" }>;
      target: UiRouteLevelTargetV1;
    }>,
): void {
  checkUiNavigationOpenV1(input.open, { admission: input.admission, target: input.target });
  assertInstalledAuthority(input);
}

const UI_SLOT_MARKER = /^slot:(.+):(start|end)$/u;
const UI_HOLE_MARKER = /^lh:[^/].*$/u;
/** Router's outlet: the one client position a server route level fills natively (`children`). */
const UI_OUTLET_SLOT = "children";

export class UiNativeGuardErrorV1 extends TypeError {
  constructor(
    readonly code:
      | "KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY"
      | "KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY",
    readonly reason: "protected-range" | "slot-binding",
    message: string,
  ) {
    super(message);
  }
}
/** A protocol or native-guard refusal's code once the delivery's live application began. */
export const UI_FAULT_AFTER_APPLICATION_CODES = Object.freeze({
  KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY: "KST_UI_DELIVERY_PROTOCOL_REFUSED_AFTER_APPLY",
  KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY: "KST_UI_NATIVE_WRITE_IN_ISLAND_AFTER_APPLY",
  KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY: "KST_UI_SLOT_BINDING_MISMATCH_AFTER_APPLY",
} as const);
function protectedUiRange(message: string): never {
  throw new UiNativeGuardErrorV1(
    "KST_UI_NATIVE_WRITE_IN_ISLAND_BEFORE_APPLY",
    "protected-range",
    message,
  );
}
function invalidUiSlot(message: string): never {
  throw new UiNativeGuardErrorV1(
    "KST_UI_SLOT_BINDING_MISMATCH_BEFORE_APPLY",
    "slot-binding",
    message,
  );
}

function uiSlotForAddress(
  address: string,
  plan: UiPlanV1,
  admitted?: ReadonlySet<string>,
): UiPlanV1["slots"][number] | undefined {
  return plan.slots.find((slot) => {
    const base = uiNativeSlotAddressV1(slot);
    if (admitted !== undefined && !admitted.has(base)) return false;
    // The server passes the stable site address as RC9's `$key`. RC9 appends that
    // percent-encoded key to the slot prop name, including for a single occurrence.
    if (slot.key === "single") {
      const encoded = encodeURIComponent(base).replace(/%[0-9A-F]{2}/gu, (part) =>
        part.toLowerCase(),
      );
      return address === `${base}#${encoded}`;
    }
    if (!address.startsWith(`${base}#`)) return false;
    // RC9 encodes a typed $key after the site address. Percent escapes are lower-case hex.
    const key = address.slice(base.length + 1);
    return (
      /^(?:s|n):(?:[A-Za-z0-9_.-]|%[0-9a-f]{2,4})*$/u.test(key) &&
      (key.startsWith("s:") || key.length > 2)
    );
  });
}

function uiPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function assertUiSlotArgs(
  record: Record<string, unknown>,
  slot: UiPlanV1["slots"][number],
  address: string,
  frameId: string,
): void {
  const args = uiPlainRecord(record.args);
  if (args === undefined || Object.keys(args).length !== slot.inputs.length) {
    invalidUiSlot("UI native slot arguments differ from the admitted input contract");
  }
  for (const input of slot.inputs) {
    if (!Object.hasOwn(args, input.name)) {
      invalidUiSlot("UI native slot input is missing");
    }
    const value = args[input.name];
    const marker = uiPlainRecord(value);
    const ref = marker?.$ref;
    const frame = marker?.$frame;
    const refBase = `arg:${address}:${input.name}`;
    const valid =
      input.channel === "string"
        ? typeof value === "string"
        : input.channel === "number"
          ? typeof value === "number" && Number.isFinite(value)
          : input.channel === "boolean"
            ? typeof value === "boolean"
            : input.channel === "null"
              ? value === null
              : input.channel === "server-jsx"
                ? marker !== undefined &&
                  Object.keys(marker).length === 1 &&
                  frame === `${frameId}.${address}.${input.name}`
                : // RC9 has only one $ref carrier. No native-async/reference producer is admitted by the island
                  // current placement proof, and their semantic types cannot be inferred from this marker.
                  input.channel === "native-data" &&
                  marker !== undefined &&
                  Object.keys(marker).length === 1 &&
                  typeof ref === "string" &&
                  (ref === refBase ||
                    (/^@[1-9][0-9]*$/u.test(ref.slice(refBase.length)) && ref.startsWith(refBase)));
    if (!valid) invalidUiSlot(`UI native slot input channel differs from plan: ${input.name}`);
  }
}

type SlotAdmission = (address: string) => boolean;

/** RC9 parses each HTML value with a template before collecting slot comments. */
function inspectUiMarkup(
  html: string,
  doc: Document,
  admitted: SlotAdmission,
): ReadonlyMap<string, boolean> {
  const template = doc.createElement("template");
  template.innerHTML = html;
  const targets = new Map<string, boolean>();
  const seen = new Set<string>();
  const walk = (parent: ParentNode, inheritedProtected: boolean): void => {
    let activeSlot: string | undefined;
    for (const node of parent.childNodes) {
      let protectedRange = inheritedProtected || activeSlot !== undefined;
      if (node.nodeType === 8) {
        const data = (node as Comment).data;
        if (data.startsWith("slot:")) {
          const marker = UI_SLOT_MARKER.exec(data);
          if (marker === null || !admitted(marker[1]!) || inheritedProtected) {
            invalidUiSlot("UI HTML contains an unadmitted or nested slot marker");
          }
          const address = marker[1]!;
          if (marker[2] === "start") {
            if (activeSlot !== undefined || seen.has(address))
              invalidUiSlot("UI HTML has overlapping slots");
            seen.add(address);
            activeSlot = address;
          } else {
            if (activeSlot !== address) invalidUiSlot("UI HTML has an unpaired slot end");
            activeSlot = undefined;
          }
          continue;
        }
        if (UI_HOLE_MARKER.test(data)) {
          const target = `hole:${data}`;
          targets.set(target, protectedRange || targets.get(target) === true);
        }
      }
      protectedRange = inheritedProtected || activeSlot !== undefined;
      if (node.nodeType === 1) {
        const element = node as Element;
        if (element.tagName === "TEMPLATE" && element.id.startsWith("pl-")) {
          const target = `placeholder:${element.id}`;
          targets.set(target, protectedRange || targets.get(target) === true);
        }
        const attr = element.getAttribute("data-lha");
        if (attr !== null) {
          const target = `attr:${attr}`;
          targets.set(target, protectedRange || targets.get(target) === true);
        }
        walk(element, protectedRange);
        if (element.tagName === "TEMPLATE")
          walk((element as HTMLTemplateElement).content, protectedRange);
      }
    }
    if (activeSlot !== undefined) invalidUiSlot("UI HTML has an unpaired slot start");
  };
  walk(template.content, false);
  return targets;
}

/**
 * Native attr/hole lookup descends through client ranges, so locate and fence them first. A level
 * Frame does not descend into a nested Frame (its child level lives inside the outlet range).
 */
function inspectUiLiveTarget(
  root: ParentNode,
  target: string,
  ownFrameId?: string,
): "outside" | "inside" | "absent" {
  let found: "outside" | "inside" | "absent" = "absent";
  const walk = (parent: ParentNode, inheritedProtected: boolean): void => {
    let activeSlot: string | undefined;
    for (const node of parent.childNodes) {
      if (node.nodeType === 8) {
        const marker = UI_SLOT_MARKER.exec((node as Comment).data);
        if (marker !== null) {
          if (marker[2] === "start") activeSlot = marker[1];
          else if (activeSlot === marker[1]) activeSlot = undefined;
        }
        if (target === `hole:${(node as Comment).data}`) {
          found = inheritedProtected || activeSlot !== undefined ? "inside" : "outside";
        }
      }
      if (node.nodeType === 1) {
        const element = node as Element;
        if (element.tagName === "TEMPLATE" && target === `placeholder:${element.id}`) {
          found = inheritedProtected || activeSlot !== undefined ? "inside" : "outside";
        }
        const attr = element.getAttribute("data-lha");
        if (attr !== null && target === `attr:${attr}`) {
          found = inheritedProtected || activeSlot !== undefined ? "inside" : "outside";
        }
        const nested =
          ownFrameId !== undefined &&
          element.hasAttribute("data-fid") &&
          element.getAttribute("data-fid") !== ownFrameId;
        if (!nested) walk(element, inheritedProtected || activeSlot !== undefined);
      }
      if (found === "inside") return;
    }
  };
  walk(root, false);
  return found;
}

/** What the guard must check for one keyed record of a native wire batch. */
interface UiNativeWrite {
  /** Markup this record writes. */
  readonly html?: string;
  /** The existing position this record writes into. */
  readonly target?: string;
  /** A gate on a segment the sink may have inlined: its placeholder need never exist. */
  readonly optional?: true;
  readonly slot?: { readonly key: string; readonly record: Record<string, unknown> };
  /** The Frame's own terminal record. */
  readonly closesFrame?: true;
}

/**
 * Classifies one record by its key (`frame-sink.ts`, the sink's call-site map). A key outside that
 * map is refused: an unrecognised native write must not reach the Frame unchecked.
 */
function uiNativeWrite(key: string, value: unknown): UiNativeWrite {
  const html = (): string => {
    const text = uiPlainRecord(value)?.value;
    if (typeof text !== "string") throw new TypeError("UI native HTML is missing");
    return text;
  };
  if (key === ":complete" || key === ":error") return { closesFrame: true };
  if (key === ":bound") return {};
  if (key === "") return { html: html() };
  const separator = key.indexOf(":");
  const kind = key.slice(0, separator);
  const rest = key.slice(separator + 1);
  if (rest.length > 0 || kind === "seg") {
    if (kind === "slot") {
      const record = uiPlainRecord(value);
      if (record === undefined) throw new TypeError("UI native slot record is not an object");
      return { slot: { key: rest, record } };
    }
    if (kind === "attr") return { target: `attr:${rest}` };
    if (kind === "hole") {
      return rest.endsWith(":error") ? {} : { html: html(), target: `hole:${rest}` };
    }
    if (kind === "seg") {
      if (rest.endsWith(":assets") || rest.endsWith(":error")) return {};
      for (const gate of [":reveal", ":fallback"]) {
        if (rest.endsWith(gate) && rest.length > gate.length) {
          return { target: `placeholder:pl-${rest.slice(0, -gate.length)}`, optional: true };
        }
      }
      if (rest.length > 0) return { html: html(), target: `placeholder:pl-${rest}` };
    }
  }
  throw new TypeError(`UI native record key is not admitted: ${key}`);
}

/** One route level's Frame: its address, admitted island slots and live boundary element. */
export interface UiNativeLevelGuardV1 {
  /** The delivery's `targetFrameId`: every native record of the level carries it as `id`. */
  readonly frameId: string;
  /** Base native addresses of the island slots inside this level's server render closure. */
  readonly slots: ReadonlySet<string>;
  /** The level's mounted Frame element, if Router mounted it yet. */
  readonly root: () => ParentNode | undefined;
}

/**
 * One guard per delivery retains unresolved native targets until later markup is checked.
 * `level` selects the route-level form: records address the level's Frame; only its own island
 * slots and Router's `children` outlet are admitted; targets written by this delivery's own markup
 * are admitted before Router mounts the level (records arrive in parallel with Router).
 */
export function createUiNativeRecordGuard(
  plan: UiPlanV1,
  root: HTMLElement,
  level?: UiNativeLevelGuardV1,
) {
  const frameId = level?.frameId ?? UI_NATIVE_FRAME_ROOT_ID_V1;
  const admitted: SlotAdmission =
    level === undefined
      ? (address) => uiSlotForAddress(address, plan) !== undefined
      : (address) =>
          address === UI_OUTLET_SLOT || uiSlotForAddress(address, plan, level.slots) !== undefined;
  const doc =
    level === undefined ? root.ownerDocument : (root.ownerDocument ?? globalThis.document);
  let nativeVersion: number | undefined;
  let frameOpen = false;
  /** Unresolved targets, each true when it must exist by the terminal proof. */
  const pending = new Map<string, boolean>();
  const markupTargets = new Map<string, boolean>();
  const position = (target: string): "outside" | "inside" | "absent" => {
    const written = markupTargets.get(target);
    if (written !== undefined) return written ? "inside" : "outside";
    if (level !== undefined) {
      const live = level.root();
      return live === undefined ? "absent" : inspectUiLiveTarget(live, target, frameId);
    }
    return root.childNodes === undefined ? "absent" : inspectUiLiveTarget(root, target);
  };
  return Object.freeze({
    accept(payload: string, envelope: UiDeliveryRecordEnvelopeV1): void {
      const message = uiPlainRecord(JSON.parse(payload));
      if (message === undefined) throw new TypeError("UI native record is not an object");
      const version = message.version;
      const address = typeof message.key === "string" ? message.key : null;
      const records = uiPlainRecord(message.r);
      const kind = message.type ?? (records === undefined ? undefined : "records");
      if (
        kind !== envelope.nativeKind ||
        message.id !== frameId ||
        !Number.isSafeInteger(version) ||
        (version as number) <= 0 ||
        (nativeVersion !== undefined && nativeVersion !== version) ||
        address !== envelope.address
      ) {
        throw new TypeError("UI native record differs from its admitted envelope");
      }
      nativeVersion = version as number;
      if (kind === "start") frameOpen = true;
      for (const target of pending.keys()) {
        const found = position(target);
        if (found === "inside") protectedUiRange("UI pending native write entered a client slot");
        if (found === "outside") pending.delete(target);
      }
      if (records === undefined) return;
      const writes = Object.entries(records).map(([key, value]) => uiNativeWrite(key, value));
      // The whole batch's markup first: a batch's targets may name what its own markup writes.
      for (const write of writes) {
        if (write.html === undefined) continue;
        if (doc === undefined && (plan.slots.length > 0 || write.html.includes("slot:"))) {
          throw new TypeError("UI native markup cannot be inspected");
        }
        if (doc !== undefined) {
          const targets = inspectUiMarkup(write.html, doc, admitted);
          for (const target of pending.keys()) {
            const found = targets.get(target);
            if (found === true) protectedUiRange("UI pending native write enters a client slot");
          }
          for (const [target, inside] of targets)
            markupTargets.set(target, inside || markupTargets.get(target) === true);
        }
      }
      for (const write of writes) {
        if (write.closesFrame) frameOpen = false;
        if (write.slot !== undefined) {
          const { key: slotAddress, record } = write.slot;
          if (level !== undefined && slotAddress === UI_OUTLET_SLOT) {
            const args = uiPlainRecord(record.args);
            if (args === undefined || Object.keys(args).length !== 0)
              invalidUiSlot("UI route outlet takes no arguments");
          } else {
            const slot = uiSlotForAddress(slotAddress, plan, level?.slots);
            if (slot === undefined)
              invalidUiSlot("UI native slot address is outside the admitted island map");
            assertUiSlotArgs(record, slot, slotAddress, frameId);
          }
        }
        if (write.target !== undefined) {
          const found = position(write.target);
          if (found === "inside") protectedUiRange("UI native write enters a client slot");
          if (found === "absent") {
            pending.set(write.target, pending.get(write.target) === true || !write.optional);
          }
        }
      }
    },
    /**
     * Before the guarded source ends cleanly. Solid rc.10+ answers a clean end with a started,
     * uncompleted Frame by writing its own error records into the host; an errored source
     * writes none, so an open Frame must fail the source instead.
     */
    closeRecords(): void {
      if (frameOpen)
        throw new TypeError("UI native Frame did not complete before its terminal proof");
    },
    complete(): void {
      for (const [target, required] of pending) {
        if (required && position(target) !== "outside") {
          throw new TypeError("UI native target was never admitted by markup");
        }
      }
    },
  });
}
