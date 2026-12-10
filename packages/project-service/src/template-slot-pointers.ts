/**
 * Slot pointers: what a write result says when it changes code a template instance generated.
 * A saved source write that changes an instance's root or member declarations carries
 * KST_TEMPLATE_INSTANCE_EDITED, and one that leaves no module holding an instance's root
 * KST_ASSEMBLY_PART_REMOVED for an assembly part and KST_TEMPLATE_INSTANCE_MARKERS_REMOVED for an
 * instance of no assembly. Each slot notice names the owning template's pointer slots (`HoleSpec`
 * `pointer: true`) that apply under its recorded fills and the `instance.update` that sets them.
 * The edited notice names the slots alone, and for a project instance that stores column or form
 * field lists of a collection (`storedFieldListCollectionV1`) that collection's `collection.field.add`.
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE `inside` (`insideSlotStepsV1`) and a field add that wrote an
 * instance (KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE) list each slot with its `doc`'s first sentence
 * and numbered steps; two or more templates with value slots get the edited notice's sentence and
 * update each (`valueStep`). A saved field add that skipped an instance's lists names them and the update
 * that writes them (KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE).
 *
 * Pure over NF the caller holds: the top-level statements of the named modules and their
 * markers, and the shipped library tables. Nothing here parses, seals or fills.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ApplicationFieldPlaceV1 } from "@karst/authoring-surface/application-projection-contract";
import { instanceSlotOnlyMergedV1 } from "@karst/authoring-surface/instance-slots";
import type { SourceTargetTemplateFillsV1 } from "@karst/authoring-surface/source-target-contract";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  assemblyRecordFromNodeV1,
  assemblyRecordNodeV1,
  catalogItemTemplateV1,
  declarationNameV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  type DeclNode,
  type InstanceRecordV1,
  type JsonValue,
  type NormNode,
} from "@karst/nf-core";
import { Assembly, CollectionDecl, Instance, InstanceMember, StrLit } from "@karst/nf-core/nodes";
import { collectionDeclarationCall } from "@karst/nf-transform/decl-shape";
import type { NormFile, TemplateSlotTable } from "@karst/nf-transform";
import { storedFieldListCollectionV1 } from "./collection-places.js";

/** A pointer slot: one of `kind` `child-list` is printed as an append, any other as a value. */
type PointerSlot = Pick<TableSlot, "id" | "kind" | "doc">;

type Recorded = Readonly<Record<string, JsonValue>>;
type TableSlot = TemplateSlotTable["slots"][number];
const object = (value: unknown): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);

let tables: ReadonlyMap<string, TemplateSlotTable> | undefined;
/** A library template's shipped table, by item (`library:<Name>`); none for a project template. */
function tableOf(item: string): TemplateSlotTable | undefined {
  if (!item.startsWith("library:")) return undefined;
  tables ??= new Map(
    libraryTemplateRecords().map((record) => [record.export, record.table as TemplateSlotTable]),
  );
  return tables.get(item.slice("library:".length));
}

/** The first sentence of `doc`: up to its first period followed by white space, or all of it. */
function firstSentence(doc: string): string {
  const end = /\.(?=\s)/u.exec(doc);
  return end === null ? doc : doc.slice(0, end.index + 1);
}

/** False when `slot`'s `when` names a slot that `fills` records as another literal value. */
function applies(slot: TableSlot, fills: Recorded): boolean {
  const fill = slot.when === undefined ? undefined : fills[slot.when.slot];
  return !(object(fill) && fill.kind === "literal" && fill.value !== slot.when!.value);
}

const templateName = (item: string): string =>
  item.startsWith("library:")
    ? item.slice("library:".length)
    : item.slice(item.lastIndexOf("#") + 1);

/** One step from a fill tree down to a child: its slot, and its list and place for a child-list item. */
interface Step {
  readonly slot: string;
  readonly row: Recorded;
  readonly items?: readonly Recorded[];
  readonly index?: number;
}

/** The steps from `fills` down to the child whose key is `key`, or undefined. */
function stepsTo(
  fills: Recorded,
  key: string,
  at: readonly Step[] = [],
): readonly Step[] | undefined {
  for (const [slot, value] of Object.entries(fills)) {
    if (!object(value)) continue;
    const rows =
      value.kind === "child-template"
        ? [{ slot, row: value }]
        : value.kind === "child-list" && Array.isArray(value.items)
          ? value.items.flatMap((row, index) =>
              object(row) ? [{ slot, row, items: value.items as Recorded[], index }] : [],
            )
          : [];
    for (const step of rows) {
      const path = [...at, step];
      if (step.row.key === key) return path;
      if (object(step.row.fills)) {
        const inner = stepsTo(step.row.fills, key, path);
        if (inner !== undefined) return inner;
      }
    }
  }
  return undefined;
}

/** A top-level declaration that carries an instance marker. */
interface Marked {
  readonly path: string;
  readonly name: string;
  /** The declaration's NF content id. */
  readonly id: string;
  /** The marker: its NF id changes when a catalog operation rewrites the record; a root's holds it. */
  readonly marker: NonNullable<ReturnType<typeof instanceMetadataV1>>;
  readonly instance: string;
  /** `root`, or the member's child key. */
  readonly key: string;
  readonly use: string;
}

const keyOf = (row: Marked): string => `${row.instance}\0${row.key}\0${row.use}`;

/** The top-level `statement` of module `path` as a marked declaration, or undefined without a marker. */
function markedAt(path: string, statement: NormNode): Marked | undefined {
  const marker = instanceMetadataV1(statement);
  if (marker === undefined) return undefined;
  const root = Instance.is(marker);
  return {
    path,
    name: declarationNameV1(statement as DeclNode) ?? "",
    id: statement.id,
    marker,
    instance: root ? Instance.id(marker) : InstanceMember.id(marker),
    key: root ? "root" : InstanceMember.key(marker),
    use: root ? "0" : InstanceMember.use(marker),
  };
}

/** The marked top-level declarations of `file`, in statement order. */
function markedOf(file: NormFile): readonly Marked[] {
  return moduleStatements(file.nf).flatMap((statement) => markedAt(file.path, statement) ?? []);
}

/** The root of instance `id`: among `rows`, else the first `files` hold. */
function rootOf(
  id: string,
  rows: readonly Marked[],
  files: readonly NormFile[],
): Marked | undefined {
  const own = (row: Marked) => row.instance === id && row.key === "root";
  const found = rows.find(own);
  if (found !== undefined) return found;
  for (const file of files) {
    const row = markedOf(file).find(own);
    if (row !== undefined) return row;
  }
  return undefined;
}

/** The root's record, parsed from its marker. */
const recordOf = (root: Marked): InstanceRecordV1 =>
  instanceRecordFromNodeV1(root.marker as Parameters<typeof instanceRecordFromNodeV1>[0]);

/** The template a marked declaration is code of, with the steps from the root's fills to its child. */
interface Owner {
  readonly declaration: string;
  /** `root`, or the child's key. */
  readonly key: string;
  readonly item: string;
  readonly steps: readonly Step[];
  /** The owner's recorded fills: the root record's, or its child row's. */
  readonly fills: Recorded;
  /** Its pointer slots that apply under `fills`. */
  readonly slots: readonly PointerSlot[];
}

/** The template at the end of `steps` from `record`'s fills (the root with no step), as `declaration`'s owner. */
function ownerAt(
  record: InstanceRecordV1,
  steps: readonly Step[],
  declaration: string,
): Owner | undefined {
  const child = steps.at(-1)?.row;
  const item = child === undefined ? record.item : child.item;
  if (typeof item !== "string") return undefined;
  const fills = child === undefined ? record.fills : object(child.fills) ? child.fills : {};
  const slots = (tableOf(item)?.slots ?? []).filter(
    (slot) => slot.pointer === true && applies(slot, fills),
  );
  const key = child === undefined ? "root" : (child.key as string);
  return { declaration, key, item, steps, fills, slots };
}

function ownerOf(record: InstanceRecordV1, row: Marked): Owner | undefined {
  const steps = row.key === "root" ? [] : stepsTo(record.fills, row.key);
  return steps === undefined ? undefined : ownerAt(record, steps, row.name);
}

/**
 * The owners among `rows`, declarations of the instance `record` records, that list a slot: one
 * per template node, named by the first of the declarations a child has (one per use).
 */
function ownersOf(record: InstanceRecordV1, rows: readonly Marked[]): readonly Owner[] {
  const seen = new Set<string>();
  return rows.flatMap((row) => {
    if (seen.has(row.key)) return [];
    seen.add(row.key);
    const owner = ownerOf(record, row);
    return owner === undefined || owner.slots.length === 0 ? [] : [owner];
  });
}

/**
 * The `instance.update` that sets a slot of `owner`'s template: its one `"<slot>"` entry nested
 * along its child's steps, with `<value>` printed bare for the model to fill.
 */
function operationText(id: string, owner: Owner): string {
  const fills: Record<string, JsonValue> = {};
  const place = (into: Record<string, JsonValue>, steps: readonly Step[]): void => {
    const [step, ...rest] = steps;
    if (step === undefined) {
      into["<slot>"] = { kind: "literal", value: "<value>" };
      return;
    }
    const child = (row: Recorded): Record<string, JsonValue> => ({
      ...(typeof row.key === "string" ? { key: row.key } : {}),
      template: catalogItemTemplateV1(row.item as string),
      fills: {},
    });
    if (step.items === undefined) {
      const held = (into[step.slot] ??= { kind: "child-template", ...child(step.row) }) as Record<
        string,
        Record<string, JsonValue>
      >;
      place(held.fills!, rest);
      return;
    }
    const held = (into[step.slot] ??= {
      kind: "child-list",
      items: step.items.map(child),
    }) as { items: Record<string, Record<string, JsonValue>>[] };
    place(held.items[step.index!]!.fills!, rest);
  };
  place(fills, owner.steps);
  return JSON.stringify({
    kind: "instance.update",
    id,
    changes: { fills },
  }).replaceAll('"<value>"', "<value>");
}

/**
 * The slot lines of one template: each slot with its doc sentence, or, once `listed` holds the
 * template (an earlier notice of this result printed them), one line naming them.
 */
function slotLines(template: string, slots: readonly PointerSlot[], listed: Set<string>): string[] {
  if (listed.has(template))
    return [`${template} slots as listed above: ${slots.map((slot) => slot.id).join(", ")}`];
  listed.add(template);
  return slots.map((slot) =>
    slot.doc === undefined ? `- ${slot.id}` : `- ${slot.id}: ${firstSentence(slot.doc)}`,
  );
}

/** A library item's table as the collection places read it. */
const itemTable = (item: string) => {
  const table = tableOf(item);
  return table === undefined ? undefined : { table };
};
/** The collection whose field add writes the stored columns and forms of the instance `record` records. */
const fieldCollection = (record: InstanceRecordV1): string | undefined =>
  storedFieldListCollectionV1(record, itemTable);

/**
 * The edited notice's line naming the `collection.field.add` of `collection`, printed with a bare
 * `<field>`.
 */
function fieldAddLine(collection: string): string {
  const operation = JSON.stringify({
    kind: "collection.field.add",
    collection,
    fields: ["<field>"],
  }).replace('"<field>"', "<field>");
  return `To add a field to ${collection}, send application_write with ${operation}, <field> replaced by the field as JSON, such as {"name":"dueDate","type":"date"}. It also adds the field to this instance's columns and forms; its result names any list skipped.`;
}

const englishList = (names: readonly string[], word = "and"): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;

const SEND_STEP =
  "Replace \"<slot>\" with that slot's name and <value> with its value as JSON, shaped like its example. A value replaces the slot's whole current value, so a list names every entry to keep. To set several slots, add one entry per slot.";
/**
 * The `instance.update` that adds a child to the child-list `slot` (bare `"<slot>"` for the model
 * to name) of the one `item` node of instance `id`, with `"<Template>"` and `<fills>` bare.
 */
function appendText(id: string, item: string, slot = "<slot>"): string {
  return JSON.stringify({
    kind: "instance.update",
    id,
    changes: {
      append: {
        template: catalogItemTemplateV1(item),
        slot,
        children: [{ template: { library: "<Template>" }, fills: "<fills>" }],
      },
    },
  }).replace('"<fills>"', "<fills>");
}

/** `owner`'s child-list slots, by name. */
const listSlots = (owner: Owner): readonly string[] =>
  owner.slots.flatMap((slot) => (slot.kind === "child-list" ? [slot.id] : []));
/** `owner`'s other slots, by name. */
const valueSlots = (owner: Owner): readonly string[] =>
  owner.slots.flatMap((slot) => (slot.kind === "child-list" ? [] : [slot.id]));

/**
 * One template's value step: the sentence that names `owner`'s value slots and says how its
 * operation is sent (`send`), then that `instance.update`. A lone value slot is printed in place
 * of `"<slot>"`, which leaves only <value> to fill.
 */
function valueStep(id: string, owner: Owner, send: string): readonly [string, string] {
  const values = valueSlots(owner);
  const operation = operationText(id, owner);
  const lone = values.length === 1 ? values[0]! : undefined;
  return [
    `To set ${englishList(values, "or")} (${templateName(owner.item)}), send ${send}, ${
      lone === undefined
        ? '"<slot>" replaced by the slot\'s name and <value> by its value as JSON. A value'
        : "<value> replaced by the slot's value as JSON. The value"
    } replaces the slot's whole value, so a list names every entry to keep.`,
    lone === undefined ? operation : operation.replace('"<slot>"', JSON.stringify(lone)),
  ];
}

/**
 * The lines of step 2, which sends `how` (the tool with its operation), with the operations that
 * set `owners`' slots: the `instance.update` that sets a value slot, for two or more templates
 * with value slots one `valueStep` each, and per template with child-list slots the append that
 * adds a child to one, which keeps the slot's current children where a sent list replaces them.
 * `named`, a refused edit's property, goes first when it is a child-list slot.
 */
function sendLines(
  id: string,
  owners: readonly Owner[],
  how: string,
  named?: string,
): readonly string[] {
  const lines: string[] = [];
  const step = (text: string) => lines.push(lines.length === 0 ? `2. Send ${how}. ${text}` : text);
  const append = (owner: Owner, slots: readonly string[]) => {
    const many = slots.length > 1;
    const names = englishList(slots, "or");
    step(
      `${lines.length === 0 ? `It adds a child to ${names}` : `To add a child to ${names}, which ${many ? "hold" : "holds"} child templates, send this operation instead: it adds the child`} after the slot's current children and keeps them. Replace ${many ? '"<slot>" with that slot\'s name, ' : ""}"<Template>" with the child template that does what the user asked, such as one a slot's line above names, and <fills> with that template's fills as template_read lists them.`,
    );
    lines.push(appendText(id, owner.item, many ? undefined : slots[0]));
  };
  const first =
    named === undefined ? undefined : owners.find((owner) => listSlots(owner).includes(named));
  if (first !== undefined) append(first, [named!]);
  const values = owners.filter((owner) => valueSlots(owner).length > 0);
  if (values.length === 1) {
    // Beside child-list slots, the value step names its slots, so none of those goes in "<slot>".
    const send = owners.some((owner) => listSlots(owner).length > 0)
      ? SEND_STEP.replace(
          "that slot's name",
          `the name of ${englishList(valueSlots(values[0]!), "or")}`,
        )
      : SEND_STEP;
    step(
      `${lines.length === 0 ? "" : "To set another slot, send this operation instead. "}${send}`,
    );
    lines.push(operationText(id, values[0]!));
  } else
    for (const owner of values) {
      const opens = lines.length === 0;
      const [sentence, operation] = valueStep(id, owner, opens ? how : "this operation instead");
      lines.push(opens ? `2. ${sentence}` : sentence, operation);
    }
  for (const owner of owners) {
    const slots = listSlots(owner).filter((slot) => owner !== first || slot !== named);
    if (slots.length > 0) append(owner, slots);
  }
  return lines;
}
const CHECK_STEP =
  'Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.';

/** The params every slot list carries: the first listed template, its child, and every listed slot. */
function slotParams(owners: readonly Owner[]): Readonly<Record<string, JsonValue>> {
  const first = owners[0]!;
  const last = first.steps.at(-1);
  return {
    template: templateName(first.item),
    ...(last === undefined ? {} : { slot: last.slot, key: last.row.key as string }),
    slots: [...new Set(owners.flatMap((owner) => owner.slots.map((slot) => slot.id)))],
  };
}

/**
 * How a notice's printed operation is sent: with the tool and, for `program`, its target, since
 * an omitted target is the conversation's default and outside a program chat that is the project.
 */
const sendWith = (program: string | undefined): string =>
  `application_write with ${program === undefined ? "" : `target ${JSON.stringify({ kind: "program", programId: program })} and `}this operation`;

/**
 * KST_TEMPLATE_INSTANCE_EDITED for instance `id`: the saved write's `where` (`{declarations} in
 * {path}`), what a later update does, then per template of `owners` the `instance.update` that sets
 * one of its value slots and the append that adds a child to one of its child-list slots, each
 * slot named in the sentence of the operation that takes it, and the field add of `collection`.
 * The first operation's sentence names the tool, and `program`'s target.
 */
function editedNotice(input: {
  readonly id: string;
  readonly path: string;
  readonly where: string;
  /** The listed templates' owners: those with pointer slots. */
  readonly owners: readonly Owner[];
  /** The collection whose field add writes the instance's stored columns and forms. */
  readonly collection: string | undefined;
  /** The program the write saved, which takes no field add; undefined for the project. */
  readonly program: string | undefined;
}): GateDiagnostic {
  const { id, collection, program } = input;
  const lines = [
    `Saved. This write changed code that template instance ${id} generated: ${input.where}.`,
    `Hand edits make ${id} read diverged. A later ${program === undefined ? "update or field add" : "update"} keeps them, or refuses and names the repairs.`,
    "For a later change a slot below makes, use it instead of editing; template_read gives slot types and docs.",
  ];
  let printed = false;
  /** How the next operation is sent: the first with the tool, a later one in its place. */
  const send = (): string => {
    if (printed) return "this operation instead";
    printed = true;
    return sendWith(program);
  };
  for (const owner of input.owners)
    if (valueSlots(owner).length > 0) lines.push(...valueStep(id, owner, send()));
  for (const owner of input.owners) {
    const lists = listSlots(owner);
    if (lists.length === 0) continue;
    const many = lists.length > 1;
    lines.push(
      `To add a child to ${englishList(lists, "or")} (${templateName(owner.item)}), send ${send()}, ${many ? '"<slot>" replaced by the slot\'s name, "<Template>"' : '"<Template>" replaced'} by the child template's name and <fills> by its fills, keyed by the slots template_read lists for it.`,
      appendText(id, owner.item, many ? undefined : lists[0]),
    );
  }
  if (collection !== undefined) lines.push(fieldAddLine(collection));
  return {
    code: "KST_TEMPLATE_INSTANCE_EDITED",
    fault: "user",
    message: lines.join("\n"),
    repair: {
      id: "use-template-slot",
      params: { id, path: input.path, ...(collection === undefined ? {} : { collection }) },
    },
  };
}

const fileAt = (files: readonly NormFile[], path: string): NormFile | undefined =>
  files.find((file) => file.path === path);

/**
 * KST_TEMPLATE_INSTANCE_EDITED, KST_ASSEMBLY_PART_REMOVED and KST_TEMPLATE_INSTANCE_MARKERS_REMOVED
 * for a saved source write from `basis` to `saved` that wrote `paths`, of `program` or the project.
 * A marked declaration of those modules changed when the saved modules
 * hold no declaration of its instance, key and use, or hold one with another NF id; one notice per
 * instance whose root the saved modules still hold, when one of its changed templates lists a
 * slot. A root no saved module holds is a removed part, while the saved assembly record lists the
 * part present with it, and for an instance of no assembly its removed markers. Reads the markers
 * of `paths`' top-level statements in the basis, and returns when it finds none; then those of the
 * saved modules. Only a changed instance has its root found (in the basis modules when `paths` do
 * not hold it) and its record parsed, and only a removed part's assembly record is parsed.
 */
export function savedSlotPointerNoticesV1(input: {
  readonly basis: readonly NormFile[];
  readonly saved: readonly NormFile[];
  readonly paths: readonly string[];
  readonly program?: string;
}): readonly GateDiagnostic[] {
  const marked = (files: readonly NormFile[]) =>
    input.paths.flatMap((path) => {
      const file = fileAt(files, path);
      return file === undefined ? [] : markedOf(file);
    });
  const before = marked(input.basis);
  if (before.length === 0) return [];
  const after = new Map(marked(input.saved).map((row) => [keyOf(row), row]));
  const changed = new Map<string, Marked[]>();
  for (const row of before) {
    if (after.get(keyOf(row))?.id === row.id) continue;
    changed.set(row.instance, [...(changed.get(row.instance) ?? []), row]);
  }
  const notices: GateDiagnostic[] = [];
  const changedPaths = new Set(input.paths);
  for (const [id, rows] of changed) {
    const root = rootOf(id, before, input.basis);
    if (root === undefined) continue;
    const kept = after.get(keyOf(root));
    // A rewritten record is a catalog operation's regeneration (an accepted instance.update), no hand edit.
    if (kept !== undefined && kept.marker.id !== root.marker.id) continue;
    // A root in a module the write left alone still stands.
    if (changedPaths.has(root.path) && kept === undefined) {
      const removed = removedNotice(root, input.saved, input.program);
      if (removed !== undefined) notices.push(removed);
      continue;
    }
    const record = recordOf(root);
    const owners = ownersOf(record, rows);
    if (owners.length === 0) continue;
    const modules = [...new Set(rows.map((row) => row.path))];
    notices.push(
      editedNotice({
        id,
        path: modules[0]!,
        owners,
        collection: input.program === undefined ? fieldCollection(record) : undefined,
        program: input.program,
        where: modules
          .map(
            (path) =>
              `${englishList(rows.filter((row) => row.path === path).map((row) => row.name))} in ${path}`,
          )
          .join(", and "),
      }),
    );
  }
  return notices;
}

/** The collection the root declaration of instance `id` declares in `saved`, when it is a collection declaration. */
function declaredCollectionOf(id: string, saved: readonly NormFile[]): string | undefined {
  const root = rootOf(id, [], saved);
  const file = root === undefined ? undefined : fileAt(saved, root.path);
  if (file === undefined) return undefined;
  for (const statement of moduleStatements(file.nf)) {
    if (declarationNameV1(statement as DeclNode) !== root!.name) continue;
    const call = collectionDeclarationCall(statement);
    const name = call === undefined ? undefined : CollectionDecl.name(call);
    return name !== undefined && StrLit.is(name) ? StrLit.value(name) : undefined;
  }
  return undefined;
}

/**
 * The notice of a write that left no saved module holding `root`: for an instance of no assembly
 * KST_TEMPLATE_INSTANCE_MARKERS_REMOVED (a save holds no member marker without its root, so every
 * marker of the instance is gone), and KST_ASSEMBLY_PART_REMOVED when it is a part the saved
 * assembly record still lists present; on `program` its detach is sent with the program's target.
 */
function removedNotice(
  root: Marked,
  saved: readonly NormFile[],
  program: string | undefined,
): GateDiagnostic | undefined {
  const record = recordOf(root);
  const backlink = record.assembly;
  if (backlink === undefined) {
    const { id } = record;
    return {
      code: "KST_TEMPLATE_INSTANCE_MARKERS_REMOVED",
      fault: "user",
      message: `Saved. This write removed the markers of template instance ${id} (${root.name}, a ${templateName(record.item)}) from ${root.path}, so ${id} no longer exists: instance.update and template_instance_read of it now refuse. Any of its code that this write kept is ordinary code; change it with source edits.`,
      params: { id, path: root.path },
    };
  }
  // Only the module whose assembly marker carries the backlink's id has its record parsed.
  for (const file of saved) {
    const node = assemblyRecordNodeV1(file.nf);
    if (node === undefined || Assembly.id(node) !== backlink.id) continue;
    const parts = assemblyRecordFromNodeV1(node).parts;
    const part = parts[backlink.part];
    if (part?.state !== "present" || part.instance !== record.id) return undefined;
    const { id, part: key } = backlink;
    // A missing part also refuses a field add on a collection another part declares (`collection-places.ts`).
    const declared = Object.entries(parts).flatMap(([other, row]) =>
      other === key || row.state !== "present" || row.instance === undefined
        ? []
        : (declaredCollectionOf(row.instance, saved) ?? []),
    );
    const blocked =
      declared.length === 0
        ? ""
        : `, and so does a collection.field.add on collection ${englishList(declared)}`;
    const collection = record.fills.collection;
    const over =
      object(collection) && collection.kind === "literal" && typeof collection.value === "string"
        ? ` over collection ${collection.value}`
        : "";
    return {
      code: "KST_ASSEMBLY_PART_REMOVED",
      fault: "user",
      message: [
        `Saved. This write removed template instance ${record.id} (${root.name}, a ${templateName(record.item)}${over}) from ${root.path}.`,
        `It was part ${key} of assembly ${id}. Until you release the part, an assembly.update of ${id} refuses${blocked}.`,
        `To keep this write in its place, release the part${program === undefined ? "" : `: send ${sendWith(program)}`}:`,
        JSON.stringify({ kind: "assembly.detach", id, part: key }),
        'Check: the result\'s status is "saved".',
      ].join("\n"),
      repair: {
        id: "detach-assembly",
        params: { id, part: key, instance: record.id, path: root.path },
      },
    };
  }
  return undefined;
}

/**
 * KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE: the notice that names the slots of instance `id`'s
 * `owners` for a field add that wrote `shown`. When an earlier notice of the result printed the
 * same templates, slots and step sentences (`printed`, by that text, holds its instance), this one
 * names that instance and prints only its own operations, in the same order.
 */
function writtenNotice(input: {
  readonly id: string;
  readonly shown: readonly Marked[];
  readonly owners: readonly Owner[];
  readonly listed: Set<string>;
  readonly printed: Map<string, string>;
}): GateDiagnostic {
  const { id, shown, owners, listed, printed } = input;
  const modules = [...new Set(shown.map((row) => row.path))];
  const where = modules
    .map(
      (path) =>
        `${englishList(shown.filter((row) => row.path === path).map((row) => row.name))} in ${path}`,
    )
    .join(", and ");
  const lines = [
    `Saved. This collection.field.add wrote its new fields into code that template instance ${id} generated: ${where}.`,
  ];
  const steps = sendLines(id, owners, sendWith(undefined));
  const operation = (line: string) => line.startsWith("{");
  const shape = [
    ...owners.map((owner) => `${owner.item} ${owner.slots.map((slot) => slot.id).join()}`),
    ...steps.filter((line) => !operation(line)),
  ].join("\n");
  const earlier = printed.get(shape);
  if (earlier !== undefined)
    lines.push(
      `Slots and steps as listed above for ${earlier}. Step 2's operations for ${id}, in the same order:`,
      ...steps.filter(operation),
    );
  else {
    printed.set(shape, id);
    for (const owner of owners) {
      const template = templateName(owner.item);
      lines.push(
        `${owner.declaration} is a ${template}. These ${template} slots build changes with no code edit:`,
        ...slotLines(template, owner.slots, listed),
      );
    }
    lines.push(
      `The new fields are in the slots of ${id}, so a later instance.update keeps them.`,
      "1. If the user asked for more than the new fields, find the slot above that builds it. If no slot builds it, or nothing more was asked, skip the steps below.",
      ...steps,
      "3. Make any part of the request that no slot builds with a code edit after step 2 saves.",
      `4. ${CHECK_STEP}`,
    );
  }
  return {
    code: "KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE",
    fault: "user",
    message: lines.join("\n"),
    repair: {
      id: "use-template-slot",
      params: {
        id,
        path: modules[0]!,
        declarations: shown.map((row) => row.name),
        ...slotParams(owners),
      },
    },
  };
}

/**
 * KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE for a saved `collection.field.add` that wrote instances
 * (its `places` rows with outcome `written`): one notice per instance whose root the saved modules
 * `files` hold, listing the slots of its declarations' templates, when one lists a slot; a later
 * instance with an earlier one's templates, slots and steps refers to it (`writtenNotice`). An
 * instance whose only written places are value colors or number decimals (`field-colors`,
 * `field-decimals`) gets none: the new fields reach no list of it.
 */
export function writtenSlotPointerNoticesV1(input: {
  readonly files: readonly NormFile[];
  readonly places: readonly ApplicationFieldPlaceV1[];
}): readonly GateDiagnostic[] {
  const wanted = new Set(
    input.places.flatMap((place) =>
      "instance" in place && place.outcome === "written" && !colorsPlace(place)
        ? [place.instance]
        : [],
    ),
  );
  if (wanted.size === 0) return [];
  const rows = input.files.flatMap((file) =>
    markedOf(file).filter((row) => wanted.has(row.instance)),
  );
  const listed = new Set<string>();
  const printed = new Map<string, string>();
  return [...wanted].flatMap((id) => {
    const mine = rows.filter((row) => row.instance === id);
    const root = rootOf(id, mine, []);
    const owners = root === undefined ? [] : ownersOf(recordOf(root), mine);
    const shown = mine.filter((row) => owners.some((owner) => owner.key === row.key));
    return owners.length === 0 ? [] : [writtenNotice({ id, shown, owners, listed, printed })];
  });
}

/** Whether `place` is a slot that records value colors or number decimals (`field-colors`, `field-decimals`). */
function colorsPlace(place: { readonly address: string; readonly template: string }): boolean {
  const slot = place.address.slice(place.address.lastIndexOf("/") + 1);
  const from = tableOf(place.template)?.slots.find((row) => row.id === slot)?.from;
  return from === "field-colors" || from === "field-decimals";
}

type SkippedPlace = Extract<
  ApplicationFieldPlaceV1,
  { readonly instance: string; readonly outcome: "skipped" }
>;

/** Why a field add left an instance's lists without its new fields, for the skips that leave a list the fields belong in. */
const SKIP_CAUSES: Readonly<Partial<Record<SkippedPlace["reason"], string>>> = {
  blocked: "a hand edit in the instance changed these lists where the new entries go",
  "default-list": "the list shows its default columns, which a new field does not join",
  override: "an override or blueprint value of its assembly part holds them",
  borrowed:
    "the instance is a part of an assembly that does not own this collection, and that assembly's blueprint or an override of the part sets these lists or leaves them on their default columns",
  steps: "the create form is split into steps, and a new input would be in none",
  shown: "the list shows columns that no stored list can hold",
  asked:
    "this slot names the fields the page's create form asks for, and the new fields are not in it, so the create form does not ask for them",
};

/** Why a field add's update left a `blocked` instance's lists, by its refusal's code; another code prints the refusal. */
const BLOCKED_CAUSES: Readonly<Record<string, string>> = {
  KST_TEMPLATE_INSTANCE_DIVERGED: SKIP_CAUSES.blocked!,
  KST_TEMPLATE_INSTANCE_MEMBER_MISSING: "a hand edit deleted a member of the instance",
  KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE:
    "a comment in the instance's code has no place in the updated code",
};

/** `rows`' places, as the message names them. */
const placesText = (rows: readonly SkippedPlace[]): string =>
  englishList(rows.map((row) => `${row.address} (${templateName(row.template)})`));

/**
 * KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE for a saved `collection.field.add` whose `places` skipped
 * lists the new fields belong in: one notice per instance, naming the lists, why (a cause an
 * earlier notice printed, by that notice's instance), and the fix. A
 * filter bar, a kind the place cannot hold, a card list, an instance the batch removes and
 * hand-written code are left out, and so is a `blocked` list without an `update` (one its update
 * would not write either). The places' `update`s merge into one `instance.update`, and a borrowing
 * part's lists' parameter updates into one `assembly.update`; a place
 * without one is a hand edit of the lists in the instance's module, read from `files`.
 */
export function skippedFieldAddNoticesV1(input: {
  readonly files: readonly NormFile[];
  readonly places: readonly ApplicationFieldPlaceV1[];
}): readonly GateDiagnostic[] {
  const groups = new Map<string, SkippedPlace[]>();
  for (const row of input.places) {
    if (!("instance" in row) || row.outcome !== "skipped" || SKIP_CAUSES[row.reason] === undefined)
      continue;
    if (row.reason === "blocked" && row.update === undefined) continue;
    groups.set(row.instance, [...(groups.get(row.instance) ?? []), row]);
  }
  /** Each cause an earlier notice printed, with its instance. */
  const given = new Map<string, string>();
  return [...groups].map(([id, rows]) => {
    const root = rootOf(id, [], input.files);
    const path = root?.path ?? `the code of ${id}`;
    type ParamsUpdate = {
      readonly kind: "assembly.update";
      readonly changes: { readonly params: Readonly<Record<string, unknown>> };
    };
    /** A borrowing part's list a parameter feeds: its update is that parameter's `assembly.update`. */
    const fed = (row: SkippedPlace) =>
      row.update?.kind === "assembly.update" && row.reason !== "asked";
    const cause = (row: SkippedPlace) =>
      fed(row)
        ? `the instance is a part of an assembly that does not own this collection, and that assembly's ${Object.keys((row.update as ParamsUpdate).changes.params).join(", ")} parameter sets these lists`
        : row.reason !== "blocked"
          ? SKIP_CAUSES[row.reason]!
          : (BLOCKED_CAUSES[row.repair?.code ?? ""] ??
            `its update refuses: ${row.repair?.message.replace(/\.$/u, "") ?? "it cannot be updated"}`);
    const causes = [...new Set(rows.map(cause))];
    /** `text`, or the instance of the earlier notice that printed it. */
    const stated = (text: string): string => {
      const earlier = given.get(text);
      if (earlier === undefined) given.set(text, id);
      return earlier === undefined || earlier === id
        ? text
        : `the reason given above for ${earlier}`;
    };
    const where = `template instance ${id}${root === undefined ? "" : ` (${root.name} in ${root.path})`}`;
    const lines =
      causes.length === 1
        ? [
            `Saved, but this collection.field.add did not add its new fields to ${placesText(rows)} of ${where}: ${stated(causes[0]!)}.`,
          ]
        : [
            `Saved, but this collection.field.add did not add its new fields to these lists of ${where}:`,
            ...causes.map(
              (text) =>
                `- ${placesText(rows.filter((row) => cause(row) === text))}: ${stated(text)}.`,
            ),
          ];
    type Update = { readonly changes: { readonly fills: SourceTargetTemplateFillsV1 } };
    // An `asked` slot's update is printed alone, to send only when the request wants the form to
    // ask for the fields; on an assembly part it may be the assembly.update of a parameter.
    const asked = rows.filter((row) => row.reason === "asked" && row.update !== undefined);
    const sent = rows.filter(
      (row) => row.update !== undefined && row.reason !== "asked" && !fed(row),
    );
    const params = rows.filter(fed);
    const manual = rows.filter((row) => row.update === undefined);
    const paramsUpdate =
      params.length === 0
        ? undefined
        : params
            .map((row) => row.update as ParamsUpdate)
            .reduce((merged, row) => ({
              ...merged,
              changes: { params: { ...merged.changes.params, ...row.changes.params } },
            }));
    const update =
      sent.length === 0
        ? undefined
        : sent
            .map((row) => row.update as Update)
            .reduce((merged, row) => ({
              ...merged,
              changes: {
                ...merged.changes,
                fills: instanceSlotOnlyMergedV1(merged.changes.fills, row.changes.fills),
              },
            }));
    if (update !== undefined) {
      const json = JSON.stringify(update);
      const reason = sent[0]!.reason;
      const discards = reason === "blocked" && "repair" in update.changes;
      lines.push(
        discards
          ? `If every hand edit in ${id} can go, send application_write with ${json}: it rebuilds ${id} from its slots and adds the new fields to those lists. To keep the hand edits, copy the new entries (the last ones of each list in that operation) into the matching lists in ${path} by hand.`
          : reason === "blocked"
            ? `After that repair, send application_write with ${json}.`
            : `To add them${manual.length + params.length === 0 ? "" : ` to ${placesText(sent)}`}, send application_write with ${json}.`,
      );
    }
    if (paramsUpdate !== undefined)
      lines.push(
        `If the request wants ${placesText(params)} to show the new fields, send application_write with this operation in operations: ${JSON.stringify(paramsUpdate)}. If it leaves them out on purpose, leave it.`,
      );
    for (const row of asked)
      lines.push(
        `If the request wants the create form to ask for the new fields, send application_write with this operation in operations: ${JSON.stringify(row.update)}. If the form asks for fewer fields on purpose, as a title-only add box does, leave it.`,
      );
    if (manual.length > 0)
      lines.push(
        `To show them${sent.length + params.length + asked.length === 0 ? " there" : ` in ${placesText(manual)}`}, add them to those lists in ${path} by hand. A later instance.update of ${id} keeps those hand edits.`,
      );
    const sendable = update ?? paramsUpdate ?? asked[0]?.update;
    return {
      code: "KST_FIELD_ADD_SKIPPED_TEMPLATE_INSTANCE",
      fault: "user",
      message: lines.join("\n"),
      repair: {
        id: "write-skipped-field-lists",
        params: {
          id,
          reasons: [...new Set(rows.map((row) => row.reason))],
          addresses: rows.map((row) => row.address),
          ...(root === undefined ? {} : { path: root.path }),
          ...(sendable === undefined ? {} : { update: sendable as unknown as JsonValue }),
        },
      },
    };
  });
}

/**
 * KST_FIELD_ADD_BADGE_AVAILABLE for a saved `collection.field.add` whose `places` skipped lists'
 * badges slots (`badges`): one notice per assembly, naming the modules of those lists, the new
 * boolean fields (the update's badges the saved assembly record `files` hold does not list) and
 * the `assembly.update` of the parameter that feeds them.
 */
export function fieldAddBadgeNoticesV1(input: {
  readonly files: readonly NormFile[];
  readonly places: readonly ApplicationFieldPlaceV1[];
}): readonly GateDiagnostic[] {
  type Update = {
    readonly kind: "assembly.update";
    readonly id: string;
    readonly changes: { readonly params: Readonly<Record<string, readonly JsonValue[]>> };
  };
  const fieldOf = (row: JsonValue | undefined) =>
    object(row) && typeof row.field === "string" ? row.field : undefined;
  const groups = new Map<string, { update: Update; readonly instances: string[] }>();
  for (const row of input.places)
    if ("instance" in row && row.outcome === "skipped" && row.reason === "badges") {
      const update = row.update as unknown as Update;
      const group = groups.get(update.id);
      if (group === undefined) {
        groups.set(update.id, { update, instances: [row.instance] });
        continue;
      }
      group.instances.push(row.instance);
      // Two field adds of the batch that reach one assembly: one update with both entries' badges.
      const [param, value] = Object.entries(group.update.changes.params)[0]!;
      const more = (update.changes.params[param] ?? []).filter(
        (entry) => !value.some((held) => fieldOf(held) === fieldOf(entry)),
      );
      if (more.length > 0)
        group.update = { ...group.update, changes: { params: { [param]: [...value, ...more] } } };
    }
  return [...groups].flatMap(([id, { update, instances }]): GateDiagnostic[] => {
    const [param, value] = Object.entries(update.changes.params)[0]!;
    const node = input.files
      .map((file) => assemblyRecordNodeV1(file.nf))
      .find((row) => row !== undefined && Assembly.id(row) === id);
    const recorded = node === undefined ? undefined : assemblyRecordFromNodeV1(node).params[param];
    const before = new Set(Array.isArray(recorded) ? recorded.map(fieldOf) : []);
    const existing = value.flatMap((row) => {
      const field = fieldOf(row);
      return field !== undefined && before.has(field) ? [field] : [];
    });
    const added = value.filter((row) => {
      const field = fieldOf(row);
      return field !== undefined && !before.has(field);
    });
    const fields = added.map((row) => fieldOf(row)!);
    if (fields.length === 0) return [];
    const paths = [
      ...new Set(instances.flatMap((instance) => rootOf(instance, [], input.files)?.path ?? [])),
    ];
    const one = fields.length === 1;
    const named = englishList(fields);
    const lists = paths.length === 0 ? "its lists" : `the lists in ${englishList(paths)}`;
    const kept = one ? JSON.stringify((added[0] as Recorded).label) : "the given labels";
    const lines = [
      `Saved. Assembly ${id} can also show ${named} as a label beside the title of each record whose field is true, in ${lists}: its ${param} parameter does not list ${one ? "it" : "them"} yet.`,
      `If the request wants ${one ? "a label" : "labels"}, set "label" in the ${named} ${one ? "entry" : "entries"} of this operation to the text the request asks for, such as "label":"Plant-based" for a "Plant-based" label, or keep ${kept} when it names no text, then send application_write with it in operations: ${JSON.stringify(update)}. Before sending, check that the ${named} ${one ? "entry has" : "entries have"} the label text you chose${existing.length === 0 ? "" : ` and that the entries for ${englishList(existing)} are unchanged`}. If the request wants no label, leave it.`,
    ];
    return [
      {
        code: "KST_FIELD_ADD_BADGE_AVAILABLE",
        fault: "user",
        message: lines.join("\n"),
        repair: {
          id: "show-field-badge",
          params: {
            id,
            fields,
            paths,
            update: update as unknown as JsonValue,
          },
        },
      },
    ];
  });
}

/**
 * What KST_EDIT_INSIDE_TEMPLATE_INSTANCE `inside` says of a source edit of instance `id`'s code, which
 * saves and which a later update merges with.
 */
export const insideSourceEditV1 = (id: string): string =>
  `It saves, and a later update of ${id} keeps it; an update that changes the same code refuses and names it. Detach the instance only to end its catalog updates for good.`;

/**
 * KST_EDIT_INSIDE_TEMPLATE_INSTANCE `inside`'s steps for the owned declaration at `path`'s statement
 * `index` of the basis `files`: the owning template's slots that apply under its recorded fills,
 * `property` first when it names one of them (a refused `jsx.property.set` or
 * `jsx.property.remove`), then for a member those of its enclosing template, and the operation that
 * sets them; with the params they add (`key` and `slot` name the member's child). The root is
 * read among `owned`, the instance's owned declarations. Undefined when the declaration carries no
 * marker or nothing is listed.
 */
export function insideSlotStepsV1(input: {
  readonly files: readonly NormFile[];
  readonly owned: readonly {
    readonly instance: string;
    readonly path: string;
    readonly index: number;
  }[];
  readonly instance: string;
  readonly path: string;
  readonly name: string;
  readonly index: number;
  readonly property?: { readonly name: string; readonly sent: "set" | "remove" };
}): { readonly text: string; readonly params: Readonly<Record<string, JsonValue>> } | undefined {
  const at = (path: string, index: number): Marked | undefined => {
    const file = fileAt(input.files, path);
    const statement = file === undefined ? undefined : moduleStatements(file.nf)[index];
    return statement === undefined ? undefined : markedAt(path, statement);
  };
  const row = at(input.path, input.index);
  if (row === undefined) return undefined;
  let root = row.key === "root" ? row : undefined;
  for (const other of input.owned)
    if (root === undefined && other.instance === row.instance) {
      const marked = at(other.path, other.index);
      if (marked?.key === "root") root = marked;
    }
  const record = root === undefined ? undefined : recordOf(root);
  const owner = record === undefined ? undefined : ownerOf(record, row);
  if (owner === undefined) return undefined;
  const named =
    input.property === undefined
      ? undefined
      : tableOf(owner.item)?.slots.find(
          (slot) => slot.id === input.property!.name && applies(slot, owner.fills),
        );
  const slots = [
    ...(named === undefined ? [] : [named]),
    ...owner.slots.filter((slot) => slot.id !== named?.id),
  ];
  // A member's enclosing template (the root, or the child its steps pass last) builds what
  // surrounds it, such as a RecordDetail's aggregateFields beside its RelatedRecordList section.
  const enclosing =
    owner.steps.length === 0 ? undefined : ownerAt(record!, owner.steps.slice(0, -1), input.name);
  const owners: readonly Owner[] = [
    ...(slots.length === 0 ? [] : [{ ...owner, slots }]),
    // One of the same template would print a second sentence naming the same template and slots.
    ...(enclosing === undefined || enclosing.slots.length === 0 || enclosing.item === owner.item
      ? []
      : [enclosing]),
  ];
  if (owners.length === 0) return undefined;
  const property = named === undefined ? undefined : input.property!;
  const listed = new Set<string>();
  const lines = [
    ...owners.flatMap((listedOwner) => {
      const template = templateName(listedOwner.item);
      return [
        listedOwner === enclosing
          ? `${input.name} sits in a ${template}. These ${template} slots build changes with no code edit:`
          : `${input.name} is a ${template}${property === undefined ? "" : `, and ${property.name} is one of its slots`}. These ${template} slots build changes with no code edit:`,
        ...slotLines(template, listedOwner.slots, listed),
      ];
    }),
    `1. Find the slot above that builds what the user asked for${
      property === undefined
        ? ""
        : `; for this edit it is ${property.name}${property.sent === "set" && named!.kind !== "child-list" ? ", with the value you sent as JSON" : ""}`
    }. The update in step 2 keeps the earlier hand edits in ${input.instance}; if one changed the code that slot builds, the update refuses and names it. If no slot builds it, make the change as a source edit of ${input.path} instead of steps 2 and 3. ${insideSourceEditV1(input.instance)}`,
    ...sendLines(
      input.instance,
      owners,
      `${sendWith(undefined)} instead of the refused edit`,
      // A refused set of a child-list slot leads with that slot's append; a remove does not add.
      property?.sent === "set" ? property.name : undefined,
    ),
    `3. ${CHECK_STEP}`,
  ];
  // `key` and `slot` name the member's own child, also when only its enclosing template lists slots.
  const { template: _template, ...params } = slotParams([{ ...owner, slots }, ...owners]);
  return { text: lines.join("\n"), params };
}
