/**
 * Page codec for the attachment support tables a client revision carries.
 * With `execution.attachmentHooks` on,
 * `client-revision.json` carries `attachmentSupport`: one `{slot, table}` row per declaration
 * slot of the image, in slot order, exactly as the compiler emitted them
 * (`client-compiler` `compile/attachment-hooks.ts`, covered by the executable owner authority).
 * The page resolves an operation's anchor against the tables of the image it actually runs, so
 * the host sends no derived mapping. Only the fields live placement reads are checked and kept.
 */
import { decodeAuthoredSiteRef, encodeAuthoredSiteRef, type AuthoredSiteRef } from "@karst/atlas";
import type {
  AttachmentAnchorSupportViewV1,
  AttachmentSupportTablesV1,
  AttachmentSupportTableViewV1,
} from "@karst/client-runtime/program-attachment-activation";

const PLACEMENTS = new Set(["static-sibling", "parent-tail"]);

function fail(at: string): never {
  throw new TypeError(`project client revision attachment support ${at} is invalid`);
}

function object(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(at);
  return value as Record<string, unknown>;
}

function ordinal(value: unknown, at: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail(at);
  return value;
}

function position(value: unknown, at: string): AttachmentAnchorSupportViewV1["before"] {
  const row = object(value, at);
  if (typeof row.placement === "string" && PLACEMENTS.has(row.placement)) {
    return Object.freeze({ placement: row.placement as "static-sibling" | "parent-tail" });
  }
  if (typeof row.refused === "string") return Object.freeze({ refused: row.refused });
  return fail(at);
}

/** The tables of one image by declaration slot; undefined when the revision carries none. */
export function ownAttachmentSupportV1(value: unknown): AttachmentSupportTablesV1 | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail("roster");
  const tables = new Map<string, AttachmentSupportTableViewV1>();
  let previous: string | undefined;
  for (const [index, entry] of value.entries()) {
    const row = object(entry, `row ${index}`);
    if (typeof row.slot !== "string" || (previous !== undefined && previous >= row.slot))
      fail(`row ${index} slot`);
    previous = row.slot;
    const slot = row.slot;
    const table = object(row.table, `${row.slot} table`);
    if (table.revision !== 2 || !Array.isArray(table.anchors)) fail(`${row.slot} table`);
    const anchors = table.anchors.map(
      (item: unknown, anchor: number): AttachmentAnchorSupportViewV1 => {
        const at = `${slot} anchor ${anchor}`;
        const support = object(item, at);
        if (!Array.isArray(support.handlers)) fail(at);
        let ref: AuthoredSiteRef;
        try {
          ref = decodeAuthoredSiteRef(encodeAuthoredSiteRef(support.ref as AuthoredSiteRef));
        } catch {
          fail(`${at} ref`);
        }
        const handlers = support.handlers.map((handler: unknown, slot: number) => {
          const h = object(handler, `${at} handler ${slot}`);
          if (typeof h.event !== "string") fail(`${at} handler ${slot}`);
          if (typeof h.refused === "string")
            return Object.freeze({ event: h.event, refused: h.refused });
          const ordinalValue = ordinal(h.handler, `${at} handler ${slot}`);
          if (ordinalValue === null) fail(`${at} handler ${slot}`);
          return Object.freeze({ event: h.event, handler: ordinalValue });
        });
        return Object.freeze({
          ref,
          host: ordinal(support.host, `${at} host`),
          element: ordinal(support.element, `${at} element`),
          before: position(support.before, `${at} before`),
          after: position(support.after, `${at} after`),
          handlers: Object.freeze(handlers),
        });
      },
    );
    tables.set(row.slot, Object.freeze({ revision: 2 as const, anchors: Object.freeze(anchors) }));
  }
  return tables;
}
