import type { SiteId, SiteRecord, SiteTable, SlotId } from "@karst/atlas";

import { ClientExecutionError, recordAttributionMiss } from "./faults";

export type SiteRegistration = {
  readonly slot: SlotId;
  readonly url: string;
  readonly table: SiteTable;
};

export type SiteBook = {
  readonly register: (slot: SlotId, table: SiteTable) => void;
  readonly snapshot: (slot: SlotId) => SiteRegistration | undefined;
  readonly restore: (slot: SlotId, registration: SiteRegistration | undefined) => void;
  readonly dispose: () => void;
};

const books = new Set<Map<SlotId, SiteRegistration>>();
let moduleUrl: string | undefined;
let lastMiss: ClientExecutionError | undefined;

/**
 * The declaration slot each registered site record belongs to.
 *
 * `SiteRecord.decl` is a LOCAL name (`"App"`), not a `SlotId`, so a record cannot name its own
 * slot; and a site id is minted per authored-site container, so `s3` exists once in `App` and again
 * in `Panel` of the same module. The only place the pair is known is
 * `_$sites(slot, table)`, which registers one table per declaration with its own record objects.
 * `runtime/chain.ts` keeps the record that built each chain link and resolves it here.
 *
 * Weak on the record: the table dies with its module, and a re-registered declaration brings fresh
 * record objects rather than mutating these.
 */
const slotByRecord = new WeakMap<SiteRecord, SlotId>();

/** The declaration slot whose `_$sites` table holds this exact record, if it was registered. */
export function slotOfSiteRecord(record: SiteRecord): SlotId | undefined {
  return slotByRecord.get(record);
}

/** Slot recorded on the fault channel when resolveSite cannot join. */
const UNJOINABLE_SLOT: SlotId = "unjoinable";

export function setSiteModuleUrl(url: string | undefined): void {
  moduleUrl = url;
}

export function currentSiteModuleUrl(): string | undefined {
  return moduleUrl;
}

export function createSiteBook(): SiteBook {
  const bySlot = new Map<SlotId, SiteRegistration>();
  books.add(bySlot);
  return {
    register(slot, table) {
      // A register after boot-clear (moduleUrl unset) would store
      // { url: undefined } and resolveSite would skip the URL predicate.
      if (moduleUrl === undefined) {
        throw new ClientExecutionError(
          "KST_SITE_TABLE_MODULE_URL_MISSING",
          `site table register without a module URL: ${slot}`,
          "system",
          { slot },
        );
      }
      bySlot.set(slot, { slot, url: moduleUrl, table });
      for (const record of Object.values(table)) slotByRecord.set(record, slot);
    },
    snapshot(slot) {
      return bySlot.get(slot);
    },
    restore(slot, registration) {
      if (registration === undefined) bySlot.delete(slot);
      else bySlot.set(slot, registration);
    },
    dispose() {
      bySlot.clear();
      books.delete(bySlot);
    },
  };
}

export function clearSiteTables(): void {
  for (const book of books) book.clear();
  books.clear();
  lastMiss = undefined;
}

export function lastUnjoinable(): ClientExecutionError | undefined {
  return lastMiss;
}

function spanContains(span: SiteRecord["span"], line: number, column: number): boolean {
  const [startLine, startCol, endLine, endCol] = span;
  if (line < startLine || line > endLine) return false;
  if (line === startLine && column < startCol) return false;
  if (line === endLine && column > endCol) return false;
  return true;
}

/**
 * The fault whose frame is being joined, as diagnostic params: a miss records it. `causeCode` is
 * its code when it is coded; `slot` is its owner when the reporter knows one (the published report
 * then names the slot, and only this fault-channel record keeps it beside a foreign code).
 */
export interface FaultCauseParams {
  readonly slot?: string;
  readonly causeCode?: string;
  readonly causeMessage?: string;
}

export function resolveSite(
  url: string,
  line: number,
  column: number,
  /** Read only on a miss. */
  cause?: () => FaultCauseParams,
): { readonly slot: SlotId; readonly site: SiteId; readonly record: SiteRecord } | undefined {
  for (const bySlot of books) {
    for (const entry of bySlot.values()) {
      if (entry.url !== undefined && entry.url !== url) continue;
      for (const record of Object.values(entry.table)) {
        if (spanContains(record.span, line, column)) {
          lastMiss = undefined;
          return { slot: entry.slot, site: record.id, record };
        }
      }
    }
  }
  // Never guess a nearby site. The miss is on the fault channel.
  lastMiss = new ClientExecutionError(
    "KST_FAULT_SITE_UNJOINABLE",
    `unjoinable fault frame ${url}:${line}:${column}`,
    "system",
    { url, line: String(line), column: String(column), ...cause?.() },
  );
  recordAttributionMiss(UNJOINABLE_SLOT, lastMiss);
  return undefined;
}
