// scripts/gen-blueprint-tables.test.mjs — the library blueprint records are fresh, every generator
// check refuses with the file and path, versions ignore documentation, and
// derived child keys and targets are the deterministic ones catalog.md (Assemblies) states.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-blueprint-tables.mts");
const DEFINE = join(REPO, "packages/catalog/src/blueprints/define.ts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const OUTPUT = join(REPO, "packages/project-service/src/blueprints.gen.ts");

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
}

let cases = 0;

// 1. The checked-in records equal the generator's output; a stale copy fails --check.
const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `--check failed:\n${fresh.stdout}\n${fresh.stderr}`);
assert.match(fresh.stdout, /blueprint records up to date/u);
const root = mkdtempSync(join(REPO, ".tmp-blueprint-tables-"));
try {
  const copy = join(root, "blueprints.gen.ts");
  writeFileSync(copy, `${readFileSync(OUTPUT, "utf8")}\n`);
  const stale = run(["--check", "--output", copy]);
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /blueprint records are stale/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}
cases += 1;

// The remaining cases evaluate fixture blueprints in one tsx process and report JSON.
const probe = `
import { blueprintChildKeyV1, libraryTables, readBlueprint } from ${JSON.stringify(GENERATOR)};
import { blueprint, columnsOf, not, param, scope, template, when, whileSet } from ${JSON.stringify(DEFINE)};
import { LIBRARY_BLUEPRINT_RECORDS } from ${JSON.stringify(OUTPUT)};
const tables = libraryTables();
const read = (definition, within = tables) => {
  try { return { ok: true, record: readBlueprint("fixture.ts", definition, within) }; }
  catch (error) { return { ok: false, message: String(error.message) }; }
};
const actions = [template("OpenRecordAction", { select: scope("select"), rowId: scope("rowId") })];
const list = (fills = {}) => template("RecordList", { titleField: param("title"), detailField: "email", sortDescending: false,
  presentation: "table", rowActions: actions, ...fills });
const params = { collection: param.collection(), title: param.field({ of: "collection" }) };
const selection = (listFills, extra = {}) => ({ name: "Fixture", description: "A fixture.", params: { ...params, ...extra.params },
  parts: { main: template("Selection", { collection: param("collection"), list: list(listFills), detail: template("RecordDetail", { id: scope("selectedId") }) }),
    ...extra.parts } });
const contacts = template("Collection", { name: "contacts", fields: { name: { type: "text" } } });
// A board page whose required statusField the parameter pick feeds.
const board = (pick) => template("CollectionPage", { collection: param("collection"),
  list: template("RecordKanban", { titleField: param("title"), statusField: param(pick) }) });
// A collection part fed by the collection parameter and a fields parameter.
const store = template("Collection", { name: param("collection"), fields: param("shape") });
const withShape = (shape) => selection({}, { params: { shape }, parts: { store } });
// A list page over the collection the store part creates from shape, for columnsOf.
const starter = (listFills = {}, extra = {}) => ({ name: "Fixture", description: "A fixture.",
  params: { collection: param.collection(), shape: param.fields(), title: param.field({ of: "collection" }), ...extra.params },
  parts: { main: template("CollectionPage", { collection: param("collection"), list: template("RecordList", { titleField: param("title"),
    sortDescending: false, presentation: "table", ...listFills }) }), store, ...extra.parts } });
// A dashboard whose chart child is kept while the optional parameter group has a value.
const charted = (chart, extra = {}) => ({ name: "Fixture", description: "A fixture.",
  params: { collection: param.collection(), group: param.field({ of: "collection", kinds: ["enum"], optional: true }), ...extra.params },
  parts: { main: template("DashboardPage", { collection: param("collection"), chartField: param("group"), chart }) } });
const chart = template("CollectionChart", { groupField: param("group"), kind: "bar", label: "Count" });
// The store part titled by a field parameter.
const titledStore = (title) => template("Collection", { name: param("collection"), fields: param("shape"), title: param(title) });
const refusals = {
  titleOfOtherCollection: starter({}, { params: { people: param.collection(), who: param.field({ of: "people", kinds: ["text"] }) },
    parts: { store: titledStore("who") } }),
  titleWithoutKinds: starter({}, { parts: { store: titledStore("title") } }),
  titleRelationshipKind: starter({}, { params: { title: param.field({ of: "collection", kinds: ["text", "relationship"] }) },
    parts: { store: titledStore("title") } }),
  unknownParam: selection({ emptyText: param("missing") }),
  unusedParam: selection({}, { params: { spare: param.text() } }),
  whenNonToggle: selection({ rowActions: [when("collection", actions[0])] }),
  partWhenRequired: selection({}, { params: { pick: param.field({ of: "collection" }) }, parts: { board: when("pick", board("pick")) } }),
  presenceUnwrapped: charted(chart),
  jsonIntoText: selection({ emptyText: param("filter") }, { params: { filter: param.json({ optional: true }) } }),
  whileSetRequired: selection({ sortDescending: whileSet("down", "title") }, { params: { down: param.toggle({ default: true }) } }),
  unknownToggle: selection({ rowActions: [when("absent", actions[0])] }),
  whenCollection: selection({}, { params: { on: param.toggle({ default: true }) }, parts: { contacts: when("on", contacts) } }),
  outsideTemplates: { ...selection({}), parts: { main: template("CollectionPage", { collection: param("collection"),
    list: template("RecordDetail", { id: scope("id") }) }) }, params: { collection: param.collection() } },
  requiredUnfilled: selection({ presentation: undefined }),
  notProvided: { ...selection({}), parts: { main: list({ rowActions: [] }) } },
  providedAuthored: selection({ collection: "other" }),
  derivedAuthored: selection({ groupOrder: ["a"] }),
  pageAsChild: selection({ rowActions: [contacts] }),
  familyPartAsChild: selection({ rowActions: [template("TabPanelElement", {})] }),
  fieldOfOtherCollection: selection({}, { params: { other: param.collection(), title: param.field({ of: "other" }) } }),
  fieldKindsOutsideFilter: selection({ groupField: param("group") }, { params: { group: param.field({ of: "collection", kinds: ["text"] }) } }),
  partKey: selection({}, { parts: { "bad-key": contacts } }),
  scopeNotVisible: selection({ rowActions: [template("OpenRecordAction", { select: scope("chosen"), rowId: scope("rowId") })] }),
  requiredListAllWhen: selection({}, { params: { on: param.toggle({ default: true }) },
    parts: { route: template("RouteParam", { content: [when("on", actions[0])] }) } }),
  collectionIntoText: selection({ emptyText: param("collection") }),
  numberRange: selection({ limit: param("count") }, { params: { count: param.number({ min: 5, max: 1 }) } }),
  textIntoUnion: selection({ presentation: param("look") }, { params: { look: param.text() } }),
  enumOutsideUnion: selection({ presentation: param("look") }, { params: { look: param.enum({ values: ["table", "grid"] }) } }),
  numberIntoText: selection({ emptyText: param("count") }, { params: { count: param.number() } }),
  fieldsOutsideCollection: selection({ emptyText: param("shape") }, { params: { shape: param.fields() } }),
  fieldOfNonCollection: selection({}, { params: { title: param.field({ of: "title" }) } }),
  defaultFromNotUnique: selection({}, { params: { slug: param.field({ of: "collection", optional: true, defaultFrom: "title" }) } }),
  noParts: { name: "Fixture", description: "A fixture.", params: {}, parts: {} },
  fieldsDefaultKind: withShape(param.fields({ default: [{ name: "title", type: "words" }] })),
  fieldsDefaultTarget: withShape(param.fields({ default: [{ name: "owner", type: "relationship" }] })),
  fieldsDefaultShape: withShape(param.fields({ default: { title: { type: "text" } } })),
  fieldsDefaultName: withShape(param.fields({ default: ["title"] })),
  literalFieldsKind: selection({}, { parts: { contacts: template("Collection", { name: "contacts", fields: { name: { kind: "text" } } }) } }),
  columnsNotRowKeys: starter({ emptyText: columnsOf("shape", "title") }),
  columnsFirstNotFields: starter({ columns: columnsOf("title", "title") }),
  columnsSecondNotField: starter({ columns: columnsOf("shape", "shape") }),
  columnsUnpaired: starter({ columns: columnsOf("loose", "title") }, { params: { loose: param.fields() } }),
  columnsFieldOfOther: starter({ columns: columnsOf("shape", "who") }, { params: { people: param.collection(), who: param.field({ of: "people" }) } }),
  optionalIntoRequired: selection({ presentation: param("look") }, { params: { look: param.enum({ values: ["table", "cards"], optional: true }) } }),
  optionalWithDefault: selection({ emptyText: param("empty") }, { params: { empty: param.text({ default: "None", optional: true }) } }),
  optionalToggle: selection({ rowActions: [when("on", actions[0])] }, { params: { on: param.toggle({ default: true, optional: true }) } }),
  optionalFieldsIntoRequired: starter({}, { params: { shape: param.fields({ optional: true }) } }),
  componentIntoText: selection({ emptyText: param("picker") }, { params: { picker: param.component() } }),
  notIntoText: starter({ emptyText: not("on") }, { params: { on: param.toggle({ default: false }) } }),
  notOfNonToggle: starter({ sortDescending: not("title") }),
  labelsNamesNoFields: starter({}, { params: { names: param.labels({ optional: true }) },
    parts: { main: template("CollectionPage", { collection: param("collection"), labels: param("names"),
      list: template("RecordList", { titleField: param("title"), sortDescending: false, presentation: "table" }) }) } }),
  labelsOfNonFields: starter({}, { params: { names: param.labels({ of: "title", optional: true }) },
    parts: { main: template("CollectionPage", { collection: param("collection"), labels: param("names"),
      list: template("RecordList", { titleField: param("title"), sortDescending: false, presentation: "table" }) }) } }),
  labelsOfOtherCollection: starter({}, { params: { title: param.field({ of: "collection", optional: true }), people: param.collection(), names: param.labels({ of: "shape", optional: true }) },
    parts: { main: template("CollectionPage", { collection: param("people"), labels: param("names"),
      list: template("RecordList", { titleField: "name", sortDescending: false, presentation: "table" }) }) } }),
  columnsSlotOtherCollection: { name: "Fixture", description: "A fixture.", params: { ...params, people: param.collection(), shape: param.fields() },
    parts: { main: template("Selection", { collection: param("people"), list: list({ titleField: "name", columns: columnsOf("shape", "title") }),
      detail: template("RecordDetail", { id: scope("selectedId") }) }), store } },
};
// Two child-list indices whose derived keys collide (30-bit keys: a birthday search).
const seen = new Map();
let collision;
for (let index = 0; collision === undefined; index += 1) {
  const key = blueprintChildKeyV1("Fixture", "main", ["list", "rowActions", index]);
  if (seen.has(key)) collision = [seen.get(key), index];
  else seen.set(key, index);
}
refusals.keyCollision = selection({ rowActions: Array.from({ length: collision[1] + 1 }, () => actions[0]) });
const base = read(blueprint(selection({})));
// No library template has an external-reference slot yet, so
// a fixture OpenRecordAction gains an optional picker slot and a required one.
const picking = new Map(tables);
const open = tables.get("OpenRecordAction");
const pickerSlot = (id, required) => ({ id, kind: "external-reference", required, type: { kind: "opaque", text: "Component" }, scope: [], dependsOn: [],
  occurrences: [{ path: [] }] });
picking.set("OpenRecordAction", { ...open, slots: [...open.slots, pickerSlot("picker", false), pickerSlot("pickerRequired", true)] });
const picked = (fills, picker = param.component({ optional: true })) => blueprint(selection({ rowActions: [template("OpenRecordAction",
  { select: scope("select"), rowId: scope("rowId"), pickerRequired: { module: "src/pick.tsx", export: "Pick" }, ...fills })] }, { params: { picker } }));
// No library stub ships yet, so a fixture copy of RowCount lives under stubs/.
const withStub = new Map(tables);
const counted = tables.get("RowCount");
withStub.set("Starter", { ...counted, template: { ...counted.template, module: "stubs/starter.tsx", export: "Starter" } });
const out = {
  stubs: {
    part: read(blueprint(selection({}, { parts: { starter: template("Starter", {}) } })), withStub),
    child: read(blueprint(selection({ rowActions: [template("Starter", {})] })), withStub),
  },
  refusals: Object.fromEntries(Object.entries(refusals).map(([name, definition]) => [name, read(blueprint(definition))])),
  notBlueprint: read(selection({})),
  base,
  described: read(blueprint({ ...selection({}), description: "Another description.",
    params: { ...params, title: param.field({ of: "collection", doc: "Documented." }) } })),
  slotEdit: read(blueprint(selection({ sortDescending: true }))),
  withWhere: read(blueprint(selection({ where: { status: { equals: "active" } } }))),
  withPage: read(blueprint(selection({}, { parts: { page: template("CollectionPage", { collection: param("collection"), list: list({ rowActions: [] }) }) } }))),
  withCollection: read(blueprint(selection({}, { parts: { contacts } }))),
  withColumns: read(blueprint(starter({ columns: columnsOf("shape", "title") }))),
  withTitle: read(blueprint(starter({}, { params: { title: param.field({ of: "collection", kinds: ["text", "enum"] }) }, parts: { store: titledStore("title") } }))),
  withFields: read(blueprint(withShape(param.fields({ default: [{ name: "title", type: "text", required: true }, { name: "owner", type: "relationship", collection: "people" }] })))),
  withOptional: read(blueprint(selection({ emptyText: param("empty") }, { params: { empty: param.text({ optional: true }) } }))),
  // A part kept while an optional parameter is given reads it as given in a required slot.
  partWhenOptional: read(blueprint(selection({}, { params: { pick: param.field({ of: "collection", optional: true }) }, parts: { board: when("pick", board("pick")) } }))),
  withPresence: read(blueprint(charted(when("group", chart)))),
  withJson: read(blueprint(selection({ where: param("filter") }, { params: { filter: param.json({ optional: true }) } }))),
  withWhileSet: read(blueprint(selection({ sortDescending: whileSet("down", "sort"), sortField: param("sort") },
    { params: { down: param.toggle({ default: true }), sort: param.field({ of: "collection", optional: true }) } }))),
  // main is an ordinary part key: a blueprint may lack it, and it may be a collection or wrapped in when.
  ordinaryMain: {
    absent: read(blueprint({ name: "Fixture", description: "A fixture.", params: {}, parts: { other: contacts } })),
    collection: read(blueprint({ name: "Fixture", description: "A fixture.", params: { collection: param.collection(), shape: param.fields() }, parts: { main: store } })),
    when: read(blueprint({ ...selection({}), parts: { main: when("on", selection({}).parts.main) }, params: { ...params, on: param.toggle({ default: true }) } })),
  },
  picks: {
    component: read(picked({ picker: param("picker") }), picking),
    required: read(picked({ picker: param("picker") }, param.component()), picking),
    intoRequired: read(picked({ pickerRequired: param("picker") }), picking),
    textIntoReference: read(picked({ picker: param("picker") }, param.text({ optional: true })), picking),
  },
  library: LIBRARY_BLUEPRINT_RECORDS,
  keys: { list: blueprintChildKeyV1("Fixture", "main", ["list"]), action: blueprintChildKeyV1("Fixture", "main", ["list", "rowActions", 0]) },
};
console.log(JSON.stringify(out));
`;
const probed = spawnSync(TSX, ["-e", probe], {
  cwd: REPO,
  encoding: "utf8",
  timeout: 300_000,
  maxBuffer: 64 * 1024 * 1024,
});
assert.equal(probed.status, 0, probed.stdout + probed.stderr);
const result = JSON.parse(probed.stdout);

// 2. Each A4 check refuses, naming the file and the path.
const expected = {
  unknownParam: /parts\.main\.list\.emptyText: unknown parameter "missing"/u,
  unusedParam: /params\.spare is unused/u,
  whenNonToggle: /rowActions\[0\]: when names collection, a collection parameter, not a toggle/u,
  partWhenRequired:
    /parts\.board: when names pick, a required field parameter: a part's when names a toggle or an optional parameter/u,
  presenceUnwrapped:
    /parts\.main\.chart\.groupField: optional parameter group feeds the required slot CollectionChart\.groupField/u,
  jsonIntoText: /emptyText: a json parameter cannot fill RecordList\.emptyText/u,
  whileSetRequired:
    /sortDescending: whileSet takes an optional parameter after its toggle, not "title"/u,
  unknownToggle: /rowActions\[0\]: unknown parameter "absent"/u,
  whenCollection: /parts\.contacts: when cannot wrap the Collection part/u,
  outsideTemplates:
    /parts\.main\.list: RecordDetail is not one of list's templates \(RecordList, RecordKanban\)/u,
  requiredUnfilled: /parts\.main\.list: required slot RecordList\.presentation is unfilled/u,
  notProvided: /parts\.main: required slot RecordList\.collection is unfilled/u,
  textIntoUnion: /presentation: a text parameter cannot fill RecordList\.presentation/u,
  enumOutsideUnion: /presentation: enum look has values outside table \| cards/u,
  numberIntoText: /emptyText: a number parameter cannot fill RecordList\.emptyText/u,
  fieldsOutsideCollection:
    /emptyText: a fields parameter cannot fill RecordList\.emptyText \(only Collection\.fields\)/u,
  fieldOfNonCollection: /params\.title: of must name a collection parameter/u,
  noParts: /parts needs at least one part/u,
  keyCollision: /rowActions\[\d+\]: derived child key c:[a-z2-7]{6} collides in part main/u,
  providedAuthored:
    /parts\.main\.list\.collection: RecordList\.collection is provided by the parent template/u,
  derivedAuthored:
    /parts\.main\.list\.groupOrder: the fill completes RecordList\.groupOrder \(from: group-order\)/u,
  pageAsChild:
    /rowActions\[0\]: Collection is a page or collection template, placed only as a part root/u,
  titleOfOtherCollection:
    /parts\.store\.title: field parameter who is a field of people, but Collection creates another collection/u,
  titleWithoutKinds:
    /parts\.store\.title: field parameter title titles a collection, so its kinds are among text, number, boolean, date, enum/u,
  titleRelationshipKind:
    /parts\.store\.title: field parameter title titles a collection, so its kinds are among/u,
  familyPartAsChild: /rowActions\[0\]: TabPanelElement is a family part of another template/u,
  fieldOfOtherCollection:
    /parts\.main\.list\.titleField: field parameter title is a field of other, but RecordList\.titleField reads another collection/u,
  fieldKindsOutsideFilter:
    /groupField: field parameter group admits kinds outside RecordList\.groupField's groupable filter/u,
  partKey: /parts\.bad-key: a part key is a lowerCamel identifier/u,
  scopeNotVisible:
    /rowActions\[0\]\.select: scope binding "chosen" is not visible at OpenRecordAction\.select/u,
  requiredListAllWhen:
    /parts\.route\.content: the required list content needs an item outside when/u,
  collectionIntoText: /emptyText: a collection parameter cannot fill RecordList\.emptyText/u,
  numberRange: /params\.count: min must not exceed max/u,
  fieldsDefaultKind:
    /params\.shape\.default\.title: a field declaration needs a type among text, /u,
  fieldsDefaultTarget:
    /params\.shape\.default\.owner: a relationship field names its target collection/u,
  fieldsDefaultShape:
    /params\.shape\.default: a fields value is an ordered list of \{ name, type, \.\.\. \} fields/u,
  fieldsDefaultName: /params\.shape\.default\[0\]: a field needs a name/u,
  literalFieldsKind: /parts\.contacts\.fields\.name: a field declaration needs a type/u,
  columnsNotRowKeys: /parts\.main\.list\.emptyText: columnsOf fills only a row-keys slot/u,
  columnsFirstNotFields:
    /parts\.main\.list\.columns: columnsOf takes a fields parameter first, not the field parameter title/u,
  columnsSecondNotField:
    /parts\.main\.list\.columns: columnsOf takes a field parameter second, not the fields parameter shape/u,
  columnsUnpaired:
    /parts\.main\.list\.columns: columnsOf needs a Collection part fed by loose and a collection parameter/u,
  columnsFieldOfOther:
    /parts\.main\.list\.columns: field parameter who is a field of people, but shape declares collection collection/u,
  columnsSlotOtherCollection:
    /parts\.main\.list\.columns: columnsOf reads collection collection, but RecordList\.columns reads another collection/u,
  optionalIntoRequired:
    /parts\.main\.list\.presentation: optional parameter look feeds the required slot RecordList\.presentation/u,
  optionalWithDefault: /params\.empty: an optional parameter has no default/u,
  optionalToggle: /params\.on: an optional parameter has no default/u,
  optionalFieldsIntoRequired:
    /parts\.store\.fields: optional parameter shape feeds the required slot Collection\.fields/u,
  componentIntoText: /emptyText: a component parameter cannot fill RecordList\.emptyText/u,
  notIntoText: /parts\.main\.list\.emptyText: not fills only a boolean slot/u,
  notOfNonToggle: /parts\.main\.list\.sortDescending: not takes a toggle parameter, not "title"/u,
  labelsNamesNoFields:
    /params\.names: labels names its fields by of \(a fields parameter\) or fields \(a list\), one of them/u,
  labelsOfNonFields: /params\.names: of must name a fields parameter, not "title"/u,
  defaultFromNotUnique:
    /params\.slug: defaultFrom names a field parameter of the same of, on an optional unique field/u,
  labelsOfOtherCollection:
    /parts\.main\.labels: labels parameter names names fields of shape, but CollectionPage\.labels reads another collection/u,
};
for (const [name, pattern] of Object.entries(expected)) {
  const refused = result.refusals[name];
  assert.equal(refused.ok, false, `${name} was accepted`);
  assert.match(refused.message, /^fixture\.ts: /u, name);
  assert.match(refused.message, pattern, name);
}
assert.deepEqual(Object.keys(result.refusals).sort(), Object.keys(expected).sort());
assert.equal(result.notBlueprint.ok, false);
assert.match(result.notBlueprint.message, /the default export is not blueprint/u);
cases += 1;

assert.equal(result.partWhenOptional.ok, true, result.partWhenOptional.message);
assert.equal(result.partWhenOptional.record.parts.board.when, "pick");
assert.deepEqual(result.partWhenOptional.record.parts.board.fills.list.fills.statusField, {
  kind: "field-path",
  param: "pick",
});
cases += 1;

// A validate-only source keeps the authored value.
assert.equal(result.withWhere.ok, true, result.withWhere.message);
assert.deepEqual(result.withWhere.record.parts.main.fills.list.fills.where, {
  kind: "literal",
  value: { status: { equals: "active" } },
});

// `main` has no privilege: a blueprint without it, a collection part named main and a main part under when are ordinary.
assert.deepEqual(
  Object.keys(result.ordinaryMain.absent.record?.parts ?? {}),
  ["other"],
  result.ordinaryMain.absent.message,
);
assert.equal(
  result.ordinaryMain.collection.record?.parts.main.template,
  "Collection",
  result.ordinaryMain.collection.message,
);
assert.equal(
  result.ordinaryMain.when.record?.parts.main.when,
  "on",
  result.ordinaryMain.when.message,
);
cases += 1;

// 3. The version ignores the description and parameter docs and changes with a slot edit.
assert.equal(result.base.ok, true, result.base.message);
assert.match(result.base.record.version, /^v:[0-9a-f]{32}$/u);
assert.equal(result.described.record.version, result.base.record.version);
assert.notEqual(result.described.record.description, result.base.record.description);
assert.notEqual(result.slotEdit.record.version, result.base.record.version);
cases += 1;

// 4. Child keys derive from the blueprint path: lowercase, unique per part, stable; parameter fills
// keep their slot's fill kind; `when` is recorded on the kept node.
const main = result.base.record.parts.main;
assert.equal(main.fills.list.key, result.keys.list);
assert.equal(main.fills.list.fills.rowActions.items[0].key, result.keys.action);
assert.deepEqual(main.fills.collection, { kind: "literal", param: "collection" });
assert.deepEqual(main.fills.list.fills.titleField, { kind: "field-path", param: "title" });
assert.deepEqual(main.fills.list.fills.detailField, { kind: "field-path", path: ["email"] });
for (const record of result.library) {
  for (const [part, entry] of Object.entries(record.parts)) {
    const keys = [];
    const walk = (fills) => {
      for (const fill of Object.values(fills)) {
        for (const child of fill.kind === "child-template"
          ? [fill]
          : fill.kind === "child-list"
            ? fill.items
            : []) {
          keys.push(child.key);
          walk(child.fills);
        }
      }
    };
    walk(entry.fills);
    // A Collection part has no child templates.
    assert.ok(
      keys.length > 0 || entry.template === "Collection",
      `${record.name}.${part} has child keys`,
    );
    for (const key of keys) assert.match(key, /^c:[a-z2-7]{6}$/u);
    assert.equal(new Set(keys).size, keys.length, `${record.name}.${part} keys are unique`);
  }
}
const md = result.library.find((record) => record.name === "MasterDetail");
assert.equal(md.parts.main.fills.list.fills.rowActions.items.at(-1).when, "withRemove");
const pages = result.library.find((record) => record.name === "RecordPages");
assert.equal(pages.parts.record.when, "withRecordPage");
cases += 1;

// A fields parameter feeds a Collection part's fields as a literal parameter fill; its default is recorded.
assert.equal(result.withFields.ok, true, result.withFields.message);
assert.deepEqual(result.withFields.record.parts.store, {
  template: "Collection",
  fills: {
    name: { kind: "literal", param: "collection" },
    fields: { kind: "literal", param: "shape" },
  },
});
assert.deepEqual(result.withFields.record.params.shape, {
  kind: "fields",
  default: [
    { name: "title", type: "text", required: true },
    { name: "owner", type: "relationship", collection: "people" },
  ],
});
assert.deepEqual(result.withFields.record.targets, ["project"]);
cases += 1;

// A columnsOf fill is a computed fill naming its fields and field parameters; the library CRUD uses it.
assert.equal(result.withColumns.ok, true, result.withColumns.message);
assert.deepEqual(result.withColumns.record.parts.main.fills.list.fills.columns, {
  kind: "literal",
  compute: "columns-of",
  params: ["shape", "title"],
});
const crud = result.library.find((record) => record.name === "CRUD");
assert.deepEqual(crud.parts.main.fills.list.fills.columns, {
  kind: "literal",
  compute: "columns-of",
  params: ["fields", "titleField"],
});
assert.equal(crud.parts.main.fills.list.fills.detailField, undefined);
cases += 1;

// A field parameter of the created collection, of scalar kinds, fills the Collection title as a literal parameter fill; CRUD's titleField does.
assert.equal(result.withTitle.ok, true, result.withTitle.message);
assert.deepEqual(result.withTitle.record.parts.store.fills.title, {
  kind: "literal",
  param: "title",
});
assert.deepEqual(crud.parts.collection.fills.title, { kind: "literal", param: "titleField" });
cases += 1;

// 5. Optional and component parameters: an optional parameter is recorded
// and may feed an optional slot; a component parameter fills an external-reference slot by name.
// A child under when of an optional parameter is kept while it has a value, so the parameter may
// feed the child's required slot; a json parameter fills a where slot as a literal parameter fill.
assert.equal(result.withPresence.ok, true, result.withPresence.message);
assert.equal(result.withPresence.record.parts.main.fills.chart.when, "group");
assert.deepEqual(result.withPresence.record.parts.main.fills.chart.fills.groupField, {
  kind: "field-path",
  param: "group",
});
assert.equal(result.withWhileSet.ok, true, result.withWhileSet.message);
assert.deepEqual(result.withWhileSet.record.parts.main.fills.list.fills.sortDescending, {
  kind: "literal",
  compute: "while-set",
  params: ["down", "sort"],
});
assert.equal(result.withJson.ok, true, result.withJson.message);
assert.deepEqual(result.withJson.record.parts.main.fills.list.fills.where, {
  kind: "literal",
  param: "filter",
});
assert.equal(result.withOptional.ok, true, result.withOptional.message);
assert.deepEqual(result.withOptional.record.params.empty, { kind: "text", optional: true });
assert.deepEqual(result.withOptional.record.parts.main.fills.list.fills.emptyText, {
  kind: "literal",
  param: "empty",
});
for (const name of ["component", "required"]) {
  const pick = result.picks[name];
  assert.equal(pick.ok, true, pick.message);
  const fills = pick.record.parts.main.fills.list.fills.rowActions.items[0].fills;
  assert.deepEqual(fills.picker, { kind: "external-reference", param: "picker" });
  assert.deepEqual(fills.pickerRequired, {
    kind: "external-reference",
    module: "src/pick.tsx",
    export: "Pick",
  });
}
assert.deepEqual(result.picks.component.record.params.picker, {
  kind: "component",
  optional: true,
});
assert.equal(result.picks.intoRequired.ok, false);
assert.match(
  result.picks.intoRequired.message,
  /rowActions\[0\]\.pickerRequired: optional parameter picker feeds the required slot OpenRecordAction\.pickerRequired/u,
);
assert.equal(result.picks.textIntoReference.ok, false);
assert.match(
  result.picks.textIntoReference.message,
  /rowActions\[0\]\.picker: a text parameter cannot fill OpenRecordAction\.picker/u,
);

// A stub is neither a part nor a child.
assert.equal(result.stubs.part.ok, false);
assert.match(
  result.stubs.part.message,
  /^fixture\.ts: parts\.starter: Starter is a stub, which writes no instance record; it is never a blueprint part$/u,
);
assert.equal(result.stubs.child.ok, false);
assert.match(
  result.stubs.child.message,
  /^fixture\.ts: parts\.main\.list\.rowActions\[0\]: Starter is a stub, which writes no instance record; it is never a child$/u,
);
cases += 1;

// 6. Targets: screen-only blueprints run on both targets; a page or collection part is project-only.
assert.deepEqual(result.base.record.targets, ["project", "program"]);
assert.deepEqual(result.withPage.record.targets, ["project"]);
assert.deepEqual(result.withCollection.record.targets, ["project"]);
assert.deepEqual(md.targets, ["project", "program"]);
assert.deepEqual(pages.targets, ["project"]);
cases += 1;

console.log(`gen-blueprint-tables.test: ${cases} cases passed`);
