/**
 * KST_RECORD_LIST_CARD_HEADER_HIDDEN: a saved `instance.create` or `instance.update` sent a
 * RecordList's `columns` (in its fills, or as an append of `columns` items) while that list shows
 * cards, and a card leaves out the line of a column whose field it shows another way
 * (`record-cards.tsx`, `lines`): the detailField (under the title), a badge's field (as its label)
 * or a groupField that is not a date (as the group heading). So that column's header never
 * renders. The titleField's column (the card's heading) and a date groupField's (a card shows its
 * line) are not named.
 *
 * Planned with the entry from what it sent and the instance's record after the write
 * (`cardHiddenHeadersV1`), kept on its outcome (`cardHeaders`) as KST_TEMPLATE_CHILDREN_REMOVED's
 * rows are, and noted on the saved result (`cardHeadersNoticesV1`).
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  instanceSlotOnlyMergedV1,
  instanceSlotOnlyV1,
} from "@karst/authoring-surface/instance-slots";
import type { SourceTargetTemplateFillsV1 } from "@karst/authoring-surface/source-target-contract";
import type { JsonValue } from "@karst/nf-core";

type Recorded = Readonly<Record<string, JsonValue>>;
const object = (value: unknown): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** How a card shows a column's field instead of as a line under its header. */
type HiddenAs = "detailField" | "badges" | "groupField";

/** One RecordList whose cards hide column headers the write sent. */
export interface CardHiddenHeadersV1 {
  readonly id: string;
  /** The RecordList's slot path in the instance (`list`, `rows[1]`); empty for the root. */
  readonly address: string;
  /** The child's key; none for the root. */
  readonly key?: string;
  readonly hidden: readonly {
    readonly key: string;
    readonly header: string;
    readonly as: HiddenAs;
  }[];
  /** The `application_write` that shows the list as a table. */
  readonly table: JsonValue;
  /** The one that keeps the cards and takes the hidden fields out of `detailField` and `badges`. */
  readonly lines?: JsonValue;
  /** The fields `lines` shows as card lines. */
  readonly shows?: readonly string[];
}

/** What a create or update sent: its `fills`, an append of `columns` items, and `override`. */
export interface CardHeadersSentV1 {
  readonly fills?: Recorded;
  readonly appendsColumns?: boolean;
  /** The update had `override`. */
  readonly override: boolean;
  /**
   * The instance is an assembly part: its writes carry `override`, since a shared parameter may
   * feed the slot, and remove no `detailField`, which a blueprint may fill.
   */
  readonly part: boolean;
}

const literalOf = (fill: JsonValue | undefined): JsonValue | undefined =>
  object(fill) && fill.kind === "literal" ? fill.value : undefined;
const fieldOf = (fill: JsonValue | undefined): string | undefined =>
  object(fill) &&
  fill.kind === "field-path" &&
  Array.isArray(fill.path) &&
  fill.path.length === 1 &&
  typeof fill.path[0] === "string"
    ? fill.path[0]
    : undefined;

/**
 * The RecordLists of instance `id` whose cards hide a column header the write gave: `record` is
 * the instance's record after the write. A list counts only when `sent.fills` holds its `columns`,
 * or the update appended `columns` items (to the instance's one RecordList), so a write that
 * changed other slots names none. `fieldType` is a field's declared type in a collection, or
 * undefined when no module declares it; a group field of unknown type is not named.
 */
export function cardHiddenHeadersV1(
  id: string,
  record: { readonly item: string; readonly fills: Recorded },
  sent: CardHeadersSentV1,
  fieldType: (collection: string, field: string) => string | undefined,
): readonly CardHiddenHeadersV1[] {
  const rows: CardHiddenHeadersV1[] = [];
  const write = (fills: SourceTargetTemplateFillsV1): JsonValue => ({
    operations: [
      {
        kind: "instance.update",
        id,
        changes: {
          ...(sent.override || sent.part ? { override: true } : {}),
          fills: fills as unknown as JsonValue,
        },
      },
    ],
  });
  const hiddenOf = (fills: Recorded, address: string, key: string | undefined): void => {
    if (literalOf(fills.presentation) !== "cards") return;
    const columns = literalOf(fills.columns);
    if (!Array.isArray(columns)) return;
    const collection = literalOf(fills.collection);
    const title = fieldOf(fills.titleField);
    const detail = fieldOf(fills.detailField);
    const badgeList = literalOf(fills.badges);
    const badges = (Array.isArray(badgeList) ? badgeList : []).filter(object);
    const group = fieldOf(fills.groupField);
    // A date group's card keeps its line; any other group shows the value as its heading.
    const groupHides =
      group !== undefined &&
      typeof collection === "string" &&
      (fieldType(collection, group) ?? "date") !== "date";
    const hidden = columns.flatMap((column): CardHiddenHeadersV1["hidden"][number][] => {
      if (!object(column) || typeof column.key !== "string" || typeof column.header !== "string")
        return [];
      const { key: name, header } = column;
      if (name === title) return [];
      if (name === detail) return [{ key: name, header, as: "detailField" }];
      if (badges.some((row) => row.field === name)) return [{ key: name, header, as: "badges" }];
      return name === group && groupHides ? [{ key: name, header, as: "groupField" }] : [];
    });
    if (hidden.length === 0) return;
    const at = (slot: string) => (address === "" ? slot : `${address}/${slot}`);
    const table = instanceSlotOnlyV1(record.fills, at("presentation"), {
      kind: "literal",
      value: "table",
    });
    if (table === undefined) return;
    // The hidden fields taken out of detailField and badges, so each shows as a line.
    const lineWrites: SourceTargetTemplateFillsV1[] = [];
    const shows: string[] = [];
    if (!sent.part && hidden.some((row) => row.as === "detailField")) {
      const only = instanceSlotOnlyV1(record.fills, at("detailField"), null as never);
      if (only !== undefined) {
        lineWrites.push(only);
        shows.push(detail!);
      }
    }
    if (hidden.some((row) => row.as === "badges")) {
      const kept = badges.filter((badge) => !hidden.some((row) => row.key === badge.field));
      // A part keeps the slot, which the blueprint may fill: an empty list, not a removal.
      const only = instanceSlotOnlyV1(
        record.fills,
        at("badges"),
        (kept.length === 0 && !sent.part ? null : { kind: "literal", value: kept }) as never,
      );
      if (only !== undefined) {
        lineWrites.push(only);
        shows.push(...hidden.filter((row) => row.as === "badges").map((row) => row.key));
      }
    }
    const lines = lineWrites.reduce<SourceTargetTemplateFillsV1 | undefined>(
      (merged, row) => (merged === undefined ? row : instanceSlotOnlyMergedV1(merged, row)),
      undefined,
    );
    rows.push({
      id,
      address,
      ...(key === undefined ? {} : { key }),
      hidden,
      table: write(table),
      ...(lines === undefined ? {} : { lines: write(lines), shows }),
    });
  };
  const visit = (
    item: unknown,
    fills: Recorded,
    given: Recorded | undefined,
    address: string,
    key: string | undefined,
  ): void => {
    if (
      item === "library:RecordList" &&
      (sent.appendsColumns === true || (given !== undefined && Object.hasOwn(given, "columns")))
    )
      hiddenOf(fills, address, key);
    if (given === undefined && sent.appendsColumns !== true) return;
    const at = (slot: string) => (address === "" ? slot : `${address}/${slot}`);
    for (const [slot, value] of Object.entries(fills)) {
      if (!object(value)) continue;
      const sentSlot = given?.[slot];
      if (value.kind === "child-template" && object(value.fills)) {
        const inner =
          object(sentSlot) && sentSlot.kind === "child-template" && object(sentSlot.fills)
            ? sentSlot.fills
            : undefined;
        visit(value.item, value.fills, inner, at(slot), keyOf(value));
      } else if (value.kind === "child-list" && Array.isArray(value.items)) {
        const items =
          object(sentSlot) && sentSlot.kind === "child-list" && Array.isArray(sentSlot.items)
            ? sentSlot.items.filter(object)
            : [];
        value.items.forEach((child, position) => {
          if (!object(child) || !object(child.fills)) return;
          // A sent child names its recorded one by key, or a create's by position.
          const match =
            items.find((row) => row.key !== undefined && row.key === child.key) ??
            (items[position]?.key === undefined ? items[position] : undefined);
          visit(
            child.item,
            child.fills,
            object(match?.fills) ? match.fills : undefined,
            at(`${slot}[${position}]`),
            keyOf(child),
          );
        });
      }
    }
  };
  visit(record.item, record.fills, sent.fills, "", undefined);
  return rows;
}

const keyOf = (value: Recorded): string | undefined =>
  typeof value.key === "string" ? value.key : undefined;

/** Whether `value` is an entry's `cardHeaders`: a non-empty array of closed rows. */
export function cardHiddenHeadersFitV1(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (row) =>
        object(row) &&
        Object.keys(row).every((name) =>
          ["id", "address", "key", "hidden", "table", "lines", "shows"].includes(name),
        ) &&
        typeof row.id === "string" &&
        typeof row.address === "string" &&
        (row.key === undefined || typeof row.key === "string") &&
        object(row.table) &&
        (row.lines === undefined) === (row.shows === undefined) &&
        (row.lines === undefined || object(row.lines)) &&
        (row.shows === undefined ||
          (Array.isArray(row.shows) && row.shows.every((name) => typeof name === "string"))) &&
        Array.isArray(row.hidden) &&
        row.hidden.length > 0 &&
        row.hidden.every(
          (hidden) =>
            object(hidden) &&
            typeof hidden.key === "string" &&
            typeof hidden.header === "string" &&
            (hidden.as === "detailField" || hidden.as === "badges" || hidden.as === "groupField"),
        ),
    )
  );
}

const englishList = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const quotedList = (names: readonly string[]): string =>
  englishList(names.map((name) => JSON.stringify(name)));

/** One notice per RecordList of `rows` (`cardHiddenHeadersV1`). */
export function cardHeadersNoticesV1(
  rows: readonly CardHiddenHeadersV1[],
): readonly GateDiagnostic[] {
  return rows.map((row): GateDiagnostic => {
    const headers = row.hidden.map((hidden) => hidden.header);
    const one = headers.length === 1;
    const who =
      row.address === ""
        ? row.id
        : `${row.id}'s ${row.address}${row.key === undefined ? "" : ` (key ${row.key})`}`;
    // The columns the cards write shows as lines: a group's, and a part's detailField's, stay hidden.
    const fields = row.shows ?? [];
    const lined = row.hidden.filter((hidden) => fields.includes(hidden.key));
    const badgesOnly = lined.every((hidden) => hidden.as === "badges");
    const check = `app_observe on the page shows ${quotedList(headers)}`;
    const message = [
      `Saved, but the cards of ${who} do not show the column header${one ? "" : "s"} ${quotedList(headers)}.`,
      row.lines === undefined
        ? `To show ${one ? "it" : "them"}, send this application_write.`
        : `To show ${one ? "it" : "them"}, send one of these application_writes.`,
      "A table:",
      JSON.stringify(row.table),
      ...(row.lines === undefined
        ? [`After this write, check: ${check}.`]
        : [
            `Cards, with ${englishList(fields)} as ${fields.length === 1 ? "a card line" : "card lines"}${badgesOnly ? (fields.length === 1 ? " instead of a badge" : " instead of badges") : ""}:`,
            JSON.stringify(row.lines),
            lined.length === row.hidden.length
              ? `After either write, check: ${check}.`
              : `After the table write, check: ${check}; after the cards write, it shows ${quotedList(lined.map((hidden) => hidden.header))}.`,
          ]),
    ].join("\n");
    return {
      code: "KST_RECORD_LIST_CARD_HEADER_HIDDEN",
      fault: "user",
      message,
      repair: {
        id: "show-card-header",
        params: {
          id: row.id,
          address: row.address,
          headers,
          table: row.table,
          ...(row.lines === undefined ? {} : { lines: row.lines }),
        },
      },
    };
  });
}
