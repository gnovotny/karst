// scripts/gen-recipe-tables.test.mjs — the library recipe records are fresh, each generator check
// refuses with the file and path, and an accepted recipe records its
// entries in application_write form with `$recipe` holes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const GENERATOR = join(HERE, "gen-recipe-tables.mts");
const BLUEPRINTS = join(HERE, "gen-blueprint-tables.mts");
const TEMPLATES = join(HERE, "gen-template-tables.mts");
const DEFINE = join(REPO, "packages/catalog/src/recipes/define.ts");
const TSX = join(REPO, "node_modules", ".bin", "tsx");
const OUTPUT = join(REPO, "packages/authoring-surface/src/recipes.gen.ts");

function run(args) {
  return spawnSync(TSX, [GENERATOR, ...args], { cwd: REPO, encoding: "utf8", timeout: 300_000 });
}

let cases = 0;

// 1. The checked-in records equal the generator's output; a stale copy fails --check.
const fresh = run(["--check"]);
assert.equal(fresh.status, 0, `--check failed:\n${fresh.stdout}\n${fresh.stderr}`);
assert.match(fresh.stdout, /recipe records up to date/u);
const root = mkdtempSync(join(REPO, ".tmp-recipe-tables-"));
try {
  const copy = join(root, "recipes.gen.ts");
  writeFileSync(copy, `${readFileSync(OUTPUT, "utf8")}\n`);
  const stale = run(["--check", "--output", copy]);
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /recipe records are stale/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}
cases += 1;

// The remaining cases evaluate fixture recipes in one tsx process and report JSON.
const probe = `
import { libraryBlueprints, readRecipe, renderRecipes } from ${JSON.stringify(GENERATOR)};
import { libraryTables } from ${JSON.stringify(BLUEPRINTS)};
import { readTemplate } from ${JSON.stringify(TEMPLATES)};
import { append, assembly, columnsOf, firstSet, instance, param, path, present, recipe, ref, scope, storedKey, template, when, withField } from ${JSON.stringify(DEFINE)};
const tables = libraryTables();
const blueprints = libraryBlueprints();
const read = (definition, within = tables) => {
  try { return { ok: true, record: readRecipe("fixture.ts", recipe(definition), within, blueprints) }; }
  catch (error) { return { ok: false, message: String(error.message) }; }
};
// Linked records: a new area, a CRUD assembly with the link field, and while targetDetail is present
// a RelatedRecordList appended to that instance's RecordDetail.
const related = (fills = {}) => template("RelatedRecordList", { id: scope("id"), relatedCollection: param("collection"),
  parentField: storedKey("relation"), columns: [{ key: "title", header: "Title" }], ...fills });
const linkedParams = {
  area: param.area(), collection: param.collection(), fields: param.fields(),
  titleField: param.field({ of: "collection", kinds: ["text"] }),
  target: param.collection({ fromArea: true }), relation: param.text(),
  targetDetail: param.instance({ holds: "RecordDetail", of: "target", optional: true }),
  picker: param.component({ optional: true }),
};
const crudParams = { collection: param("collection"),
  fields: withField("fields", { name: param("relation"), type: "relationship", collection: param("target") }),
  titleField: param("titleField"), picker: param("picker"), pickerField: when(present("picker"), storedKey("relation")) };
const linked = ({ params = {}, crud = {}, children = [related()], entries = {}, listed } = {}) => ({ name: "Linked", description: "A fixture.", roles: ["list"],
  params: { ...linkedParams, ...params }, area: { create: param("area") },
  entries: { crud: assembly("CRUD", { ...crudParams, ...crud }),
    listed: listed ?? when(present("targetDetail"), append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, children)), ...entries } });
// Tasks: a collection create whose ref a record page reads, and an optional assignees collection.
const taskParams = { area: param.area({ default: "tasks" }), assignees: param.collection({ fromArea: true, optional: true }),
  withDueDate: param.toggle({ default: false }) };
const taskFills = { priority: true, dueDate: when("withDueDate", true), assignee: present("assignees"),
  assigneeCollection: when(present("assignees"), param("assignees")) };
const page = (fills = {}, routePath = path("/", param("area"), "/:id")) => instance("RecordPage", { collection: ref("tasks"), detail: template("RecordDetail", { id: scope("id") }), ...fills },
  { placement: { kind: "route", path: path("src/", param("area"), "/record.tsx"), routePath } });
const tasksEntry = instance("Tasks", taskFills, { placement: { kind: "new-module", path: "src/tasks.ts" } });
const routed = (routePath) => taskArea({ params: { listPath: param.text({ optional: true }) }, entries: { tasks: tasksEntry, page: page({}, routePath) } });
// A record page whose detail fills a literal slot and a child list with values expansion computes.
const detailed = (fills) => taskArea({ params: { label: param.text({ optional: true }) }, entries: { tasks: tasksEntry,
  page: page({ detail: template("RecordDetail", { id: scope("id"), ...fills }) }) } });
const taskArea = ({ params = {}, fills = {}, entries } = {}) => ({ name: "TaskArea", description: "A fixture.", roles: ["list"], params: { ...taskParams, ...params },
  area: { create: param("area") },
  entries: entries ?? { tasks: instance("Tasks", { ...taskFills, ...fills }, { placement: { kind: "new-module", path: path("src/", param("area"), "/tasks.ts") } }),
    page: page() } });
const refusals = {
  // Unknown and unused parameters.
  unknownParam: linked({ crud: { titleField: param("missing") } }),
  unknownFillParam: linked({ children: [related({ relatedCollection: param("missing") })] }),
  unusedParam: linked({ params: { spare: param.text() } }),
  // Parameter kinds against slots and blueprint parameters; a text parameter fills a field slot only through storedKey.
  textIntoField: linked({ children: [related({ parentField: param("relation") })] }),
  textIntoCollectionParam: linked({ crud: { collection: param("relation") } }),
  storedKeyUndeclared: linked({ crud: { fields: param("fields") } }),
  // Entry inputs against the batch entry schemas.
  batchShape: taskArea({ entries: { tasks: instance("Tasks", taskFills, { placement: { kind: "elsewhere", path: "src/tasks.ts" } }) } }),
  // Templates, stubs and blueprints that exist.
  unknownTemplate: taskArea({ entries: { tasks: instance("Nope", {}, { placement: { kind: "new-module", path: "src/x.tsx" } }) } }),
  unknownBlueprint: linked({ listed: assembly("Nope", {}) }),
  unknownHolds: linked({ params: { targetDetail: param.instance({ holds: "Nope", of: "target", optional: true }) } }),
  // Child templates by the blueprint generator's rules.
  childRequiredUnfilled: linked({ children: [related({ parentField: undefined })] }),
  childScopeNotVisible: linked({ children: [related({ id: scope("rowId") })] }),
  childNotAdmitted: linked({ children: [template("RecordPage", { collection: "x", detail: template("RecordDetail", { id: scope("id") }) })] }),
  childProvided: linked({ children: [related({ collection: param("target") })] }),
  // The key area names the area a recipe creates.
  reservedKey: taskArea({ entries: { area: instance("Tasks", taskFills, { placement: { kind: "new-module", path: "src/tasks.ts" } }) } }),
  // Refs name an earlier key.
  forwardRef: taskArea({ entries: { page: page(), tasks: instance("Tasks", taskFills, { placement: { kind: "new-module", path: "src/tasks.ts" } }) } }),
  refPartOfInstance: taskArea({ entries: { tasks: instance("Tasks", taskFills, { placement: { kind: "new-module", path: "src/tasks.ts" } }),
    page: page({ collection: ref("tasks", "main") }) } }),
  // An entry's when condition is a toggle or present(optional parameter); only present(p) makes p present inside
  // the entry, and a ref to a conditional entry comes from an entry under the same condition.
  // Optional parameters feed only what their absence may leave unset.
  whenPresentRequired: linked({ listed: when(present("relation"), append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [related()])) }),
  whenNotToggle: linked({ listed: when("relation", append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [related()])) }),
  whenToggleAppend: linked({ params: { withList: param.toggle({ default: true }) },
    listed: when("withList", append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [related()])) }),
  whenNested: linked({ listed: when(present("targetDetail"), when(present("targetDetail"), append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [related()]))) }),
  refToWhenEntry: taskArea({ entries: { tasks: when("withDueDate", tasksEntry), page: page() } }),
  refToOtherWhenEntry: taskArea({ params: { withPage: param.toggle({ default: true }) },
    entries: { tasks: when("withDueDate", tasksEntry), page: when("withPage", page()) } }),
  optionalIntoRequiredSlot: taskArea({ entries: { tasks: instance("Tasks", taskFills, { placement: { kind: "new-module", path: "src/tasks.ts" } }),
    page: instance("RecordPage", { collection: param("assignees"), detail: template("RecordDetail", { id: scope("id") }) },
      { placement: { kind: "new-module", path: "src/page.tsx" } }) } }),
  optionalIntoRequiredParam: linked({ params: { maybe: param.collection({ optional: true }) }, crud: { collection: param("maybe"), titleField: "title" } }),
  optionalAppendWithoutWhen: linked({ listed: append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [related()]) }),
  optionalMemberOn: taskArea({ fills: { assignee: true, assigneeCollection: param("assignees") } }),
  whenRequiredParam: linked({ crud: { collection: when(present("picker"), param("collection")) } }),
  // Roles come from the construction-pool vocabulary, each once.
  unknownRole: { ...taskArea(), roles: ["dashboard"] },
  repeatedRole: { ...taskArea(), roles: ["list", "list"] },
  noRole: { ...taskArea(), roles: [] },
  // columnsOf reads the collection an assembly pairs its fields parameter with.
  columnsOtherCollection: linked({ children: [related({ relatedCollection: param("target"), columns: columnsOf("fields", "titleField") })] }),
  // firstSet: two or more values, each but the last one that may be unset, the last as its place requires; never in a slot.
  firstSetOne: routed(firstSet(param("listPath"))),
  firstSetAlwaysSet: routed(firstSet(path("/", param("area"), "/:id"), param("listPath"))),
  firstSetLastUnset: routed(firstSet(param("listPath"), when("withDueDate", "/due/:id"))),
  firstSetInSlot: taskArea({ fills: { assigneeCollection: when(present("assignees"), firstSet(param("assignees"), "people")) } }),
  // Inside a literal slot's value an array item may be left out, a member may not; a child's when takes a toggle.
  literalOptionalMember: detailed({ fields: [{ key: "title", header: param("label") }] }),
  literalWhenMember: detailed({ fields: [{ key: "title", header: when("withDueDate", "Title") }] }),
  childWhenPresent: detailed({ actions: [when(present("assignees"), template("EditRecordAction", { rowId: scope("rowId") }))] }),
  // A required literal list keeps an item that is always set; a field object holds no recipe values;
  // an appended child is kept or left out with its append entry.
  requiredLiteralUnset: linked({ params: { withX: param.toggle({ default: true }) },
    children: [related({ columns: [when("withX", { key: "title", header: "Title" })] })] }),
  fieldObjectHoles: taskArea({ entries: { things: instance("Collection", { name: "things", fields: { title: { type: "text", required: when("withDueDate", true) } } },
    { placement: { kind: "new-module", path: "src/things.ts" } }) } }),
  appendChildWhen: linked({ params: { withX: param.toggle({ default: true }) }, children: [when("withX", related())] }),
  // relatedLists: on one CRUD entry, with an except naming a text parameter; singularOf names a required collection.
  relatedListsNotCrud: linked({ listed: assembly("RecordPages", { collection: param("collection"), fields: param("fields"), titleField: param("titleField") }, { relatedLists: {} }) }),
  relatedListsExcept: linked({ entries: { crud: assembly("CRUD", crudParams, { relatedLists: { except: "target" } }) } }),
  singularOfText: linked({ params: { relation: param.text({ singularOf: "relation" }) } }),
  withFieldTwice: linked({ crud: { fields: withField("fields", { name: param("relation"), type: "relationship", collection: param("target") },
    { name: param("relation"), type: "relationship", collection: param("target") }) } }),
};
// The inline Starter stub, read as the template generator reads a stub module.
const withStub = new Map(tables);
withStub.set("Starter", readTemplate("starter.tsx", ${JSON.stringify('import { hole } from "karst/templates";\nexport function Starter() { const title = hole<string>("title"); return <h1>{title}</h1>; }\n')}, "stubs").table);
const out = {
  refusals: Object.fromEntries(Object.entries(refusals).map(([name, definition]) => [name, read(definition)])),
  notRecipe: (() => { try { readRecipe("fixture.ts", linked(), tables, blueprints); return { ok: true }; } catch (error) { return { ok: false, message: String(error.message) }; } })(),
  linked: read(linked()),
  // Two fields added by one withField, a singularOf name, and related lists except the link.
  pair: read({ name: "Pair", description: "A fixture.", roles: ["list"],
    params: { collection: param.collection(), fields: param.fields(), titleField: param.field({ of: "collection", kinds: ["text"] }),
      left: param.collection({ fromArea: true }), right: param.collection({ fromArea: true }),
      leftField: param.text({ singularOf: "left" }), rightField: param.text() },
    area: { of: "left" },
    entries: { crud: assembly("CRUD", { collection: param("collection"), titleField: param("titleField"),
      fields: withField("fields", { name: param("leftField"), type: "relationship", collection: param("left"), required: true },
        { name: param("rightField"), type: "relationship", collection: param("right"), required: true }) },
      { relatedLists: { except: "rightField", headings: "other" } }) } }),
  columns: read(linked({ children: [related({ columns: columnsOf("fields", "titleField") })] })),
  tasks: read(taskArea()),
  // A toggle when: the entry and a ref from an entry under the same condition.
  toggleEntries: read(taskArea({ entries: { tasks: when("withDueDate", tasksEntry), page: when("withDueDate", page()) } })),
  firstSet: read(routed(firstSet(param("listPath"), when("withDueDate", "/due/:id"), path("/", param("area"), "/:id")))),
  literalHoles: read(detailed({ fields: [{ key: "title", header: firstSet(param("label"), "Title") }, when("withDueDate", { key: "dueDate", header: "Due" })],
    actions: [when("withDueDate", template("EditRecordAction", { rowId: scope("rowId") }))] })),
  // An optional parameter feeds a slot active only through an optional member under its presence.
  presenceMember: read(taskArea({ fills: { assigneeCollection: param("assignees") } })),
  // Comments-style area: { of } a collection parameter.
  ofArea: read({ name: "HostSection", description: "A fixture.", roles: ["list"], params: { host: param.collection({ fromArea: true }),
    hostDetail: param.instance({ holds: "RecordDetail", of: "host" }) }, area: { of: "host" },
    entries: { listed: append(param("hostDetail"), { template: "RecordDetail", slot: "sections" },
      [template("RelatedRecordList", { id: scope("id"), relatedCollection: param("host"), parentField: "parent", columns: [{ key: "title", header: "Title" }] })]) } }),
  empty: renderRecipes([]),
  // An instance entry fills a stub; an instance parameter cannot hold one.
  stubs: {
    filled: read({ name: "StarterArea", description: "A fixture.", roles: ["list"], params: { area: param.area() }, area: { create: param("area") },
      entries: { start: instance("Starter", { title: "Open tasks" }, { placement: { kind: "new-module", path: path("src/", param("area"), "/start.tsx") } }) } }, withStub),
    held: read({ ...linked(), params: { ...linkedParams, targetDetail: param.instance({ holds: "Starter", of: "target", optional: true }) } }, withStub),
  },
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

// 2. Each check refuses, naming the file and the path.
const expected = {
  unknownParam: /entries\.crud\.params\.titleField: unknown parameter "missing"/u,
  unknownFillParam:
    /entries\.listed\.children\[0\]\.relatedCollection: unknown parameter "missing"/u,
  unusedParam: /params\.spare is unused/u,
  textIntoField:
    /entries\.listed\.children\[0\]\.parentField: a text parameter cannot fill RelatedRecordList\.parentField/u,
  textIntoCollectionParam:
    /entries\.crud\.params\.collection: a text parameter cannot feed CRUD\.collection, a collection parameter/u,
  storedKeyUndeclared:
    /entries\.crud\.params\.pickerField: storedKey\(relation\) needs a withField that declares a field named by relation/u,
  batchShape: /entries\.tasks: the batch refuses the entry: .*placement/u,
  unknownTemplate: /entries\.tasks: unknown library template or stub "Nope"/u,
  unknownBlueprint: /entries\.listed: unknown library blueprint "Nope"/u,
  unknownHolds: /params\.targetDetail: holds names no library template: "Nope"/u,
  childRequiredUnfilled:
    /entries\.listed\.children\[0\]: required slot RelatedRecordList\.parentField is unfilled/u,
  childScopeNotVisible:
    /entries\.listed\.children\[0\]\.id: scope binding "rowId" is not visible at RelatedRecordList\.id/u,
  childNotAdmitted:
    /entries\.listed\.children\[0\]: RecordPage is a page or collection template, placed only as a part root/u,
  childProvided:
    /entries\.listed\.children\[0\]\.collection: RelatedRecordList\.collection is provided by the parent template/u,
  reservedKey: /entries\.area: the entry key area is reserved for the area a recipe creates/u,
  forwardRef: /entries\.page\.collection: ref names "tasks", which is no earlier entry/u,
  refPartOfInstance:
    /entries\.page\.collection: ref names part main of tasks, which is no assembly/u,
  whenPresentRequired:
    /entries\.listed: present\(relation\) names a parameter that is not optional/u,
  whenNotToggle: /entries\.listed: when names relation, a text parameter, not a toggle/u,
  whenToggleAppend:
    /entries\.listed\.id: optional parameter targetDetail names the instance, so the entry needs when\(present\("targetDetail"\), \.\.\.\)/u,
  whenNested:
    /entries\.listed: an entry is instance\(\.\.\.\), assembly\(\.\.\.\) or append\(\.\.\.\), optionally in when\(condition, \.\.\.\)/u,
  refToWhenEntry:
    /entries\.page\.collection: ref names tasks, which when\("withDueDate", \.\.\.\) leaves out while page is kept/u,
  refToOtherWhenEntry:
    /entries\.page\.collection: ref names tasks, which when\("withDueDate", \.\.\.\) leaves out while page is kept/u,
  optionalIntoRequiredSlot:
    /entries\.page\.collection: optional parameter assignees feeds the required slot RecordPage\.collection/u,
  optionalIntoRequiredParam:
    /entries\.crud\.params\.collection: optional parameter maybe feeds the required parameter CRUD\.collection/u,
  optionalAppendWithoutWhen:
    /entries\.listed\.id: optional parameter targetDetail names the instance, so the entry needs when\(present\("targetDetail"\), \.\.\.\)/u,
  optionalMemberOn:
    /entries\.tasks\.assigneeCollection: optional parameter assignees feeds the required slot Tasks\.assigneeCollection/u,
  whenRequiredParam:
    /entries\.crud\.params\.collection: when may leave the required parameter CRUD\.collection unset/u,
  unknownRole: /roles: "dashboard" is not one of collection, create form/u,
  repeatedRole: /roles names a role twice/u,
  noRole: /roles must name at least one role/u,
  columnsOtherCollection:
    /entries\.listed\.children\[0\]\.columns: columnsOf reads collection collection, but RelatedRecordList\.columns reads another collection/u,
  firstSetOne: /entries\.page\.placement\.routePath: firstSet takes two or more values/u,
  firstSetAlwaysSet:
    /entries\.page\.placement\.routePath\.firstSet\[0\]: the value is always set, so the values after it are never used/u,
  firstSetLastUnset:
    /entries\.page\.placement\.routePath\.firstSet\[1\]: when leaves a value unset that must be set/u,
  firstSetInSlot:
    /entries\.tasks\.assigneeCollection: firstSet feeds only a placement, a name or a value inside a literal slot's array or object, not a slot/u,
  literalOptionalMember:
    /entries\.page\.detail\.fields\[0\]\.header: optional parameter label feeds a value its absence cannot leave unset/u,
  literalWhenMember:
    /entries\.page\.detail\.fields\[0\]\.header: when leaves a value unset that must be set/u,
  childWhenPresent:
    /entries\.page\.detail\.actions\[0\]: a child's when takes a toggle, not present\(assignees\)/u,
  requiredLiteralUnset:
    /entries\.listed\.children\[0\]\.columns: the required list columns needs an item that is always set/u,
  fieldObjectHoles:
    /entries\.things\.fields: a field object is a literal; give the fields as a fields parameter/u,
  appendChildWhen:
    /entries\.listed\.children\[0\]: an appended child takes no when; put the append entry in when\(\.\.\.\)/u,
  relatedListsNotCrud: /entries\.listed\.relatedLists: only a CRUD entry takes related lists/u,
  relatedListsExcept: /entries\.crud\.relatedLists\.except names a text parameter/u,
  singularOfText:
    /params\.relation: singularOf must name a required collection parameter, not "relation"/u,
  withFieldTwice:
    /entries\.crud\.params\.fields\.added\[1\]\.name: withField adds param:relation twice/u,
};
for (const [name, pattern] of Object.entries(expected)) {
  const refused = result.refusals[name];
  assert.equal(refused.ok, false, `${name} was accepted`);
  assert.match(refused.message, /^fixture\.ts: /u, name);
  assert.match(refused.message, pattern, name);
}
assert.deepEqual(Object.keys(result.refusals).sort(), Object.keys(expected).sort());
assert.equal(result.notRecipe.ok, false);
assert.match(result.notRecipe.message, /the default export is not recipe/u);
cases += 1;

// 3. Linked records: parameters as declared, the area to create, entries in order with holes; the
// optional append is kept while its parameter is present; children carry no keys.
assert.equal(result.linked.ok, true, result.linked.message);
const linked = result.linked.record;
assert.deepEqual(linked.area, { create: "area" });
assert.deepEqual(linked.params.target, { kind: "collection", fromArea: true });
assert.deepEqual(linked.params.targetDetail, {
  kind: "instance",
  holds: "RecordDetail",
  of: "target",
  optional: true,
});
assert.deepEqual(
  linked.entries.map(({ key, condition }) => [key, condition]),
  [
    ["crud", undefined],
    ["listed", { present: "targetDetail" }],
  ],
);
assert.deepEqual(linked.entries[0].entry, {
  kind: "assembly.create",
  blueprint: "CRUD",
  params: {
    collection: { $recipe: "param", param: "collection" },
    fields: {
      $recipe: "with-field",
      fields: "fields",
      added: [
        {
          name: { $recipe: "param", param: "relation" },
          type: "relationship",
          collection: { $recipe: "param", param: "target" },
        },
      ],
    },
    titleField: { $recipe: "param", param: "titleField" },
    picker: { $recipe: "param", param: "picker" },
    pickerField: {
      $recipe: "when",
      condition: { present: "picker" },
      value: { $recipe: "stored-key", param: "relation", type: "relationship" },
    },
  },
});
assert.deepEqual(linked.entries[1].entry, {
  kind: "instance.update",
  id: { $recipe: "param", param: "targetDetail" },
  changes: {
    append: {
      template: { library: "RecordDetail" },
      slot: "sections",
      children: [
        {
          template: { library: "RelatedRecordList" },
          fills: {
            id: { kind: "scope-binding", name: "id" },
            relatedCollection: { $recipe: "param", param: "collection", fill: "literal" },
            parentField: {
              $recipe: "stored-key",
              param: "relation",
              type: "relationship",
              fill: "field-path",
            },
            columns: { kind: "literal", value: [{ key: "title", header: "Title" }] },
          },
        },
      ],
    },
  },
});
// columnsOf over the fields parameter the CRUD entry pairs with its collection parameter (through withField).
assert.equal(result.columns.ok, true, result.columns.message);
assert.deepEqual(result.columns.record.entries[1].entry.changes.append.children[0].fills.columns, {
  $recipe: "columns-of",
  fields: "fields",
  title: "titleField",
  fill: "literal",
});
cases += 1;

// 4. Tasks: a create's ref fills a collection slot; conditions and presence in fills; paths in placements.
assert.equal(result.tasks.ok, true, result.tasks.message);
const [tasks, page] = result.tasks.record.entries.map(({ entry }) => entry);
assert.deepEqual(tasks, {
  kind: "instance.create",
  template: { library: "Tasks" },
  fills: {
    priority: { kind: "literal", value: true },
    dueDate: {
      $recipe: "when",
      condition: { toggle: "withDueDate" },
      value: { kind: "literal", value: true },
    },
    assignee: { $recipe: "present", param: "assignees", fill: "literal" },
    assigneeCollection: {
      $recipe: "when",
      condition: { present: "assignees" },
      value: { $recipe: "param", param: "assignees", fill: "literal" },
    },
  },
  placement: {
    kind: "new-module",
    path: { $recipe: "path", parts: ["src/", { $recipe: "param", param: "area" }, "/tasks.ts"] },
  },
});
assert.deepEqual(page.fills.collection, { $recipe: "ref", key: "tasks" });
assert.deepEqual(page.fills.detail, {
  kind: "child-template",
  template: { library: "RecordDetail" },
  fills: { id: { kind: "scope-binding", name: "id" } },
});
assert.deepEqual(page.placement.routePath, {
  $recipe: "path",
  parts: ["/", { $recipe: "param", param: "area" }, "/:id"],
});
assert.deepEqual(result.tasks.record.params.area, { kind: "area", default: "tasks" });
assert.deepEqual(
  result.tasks.record.entries.map(({ condition }) => condition),
  [undefined, undefined],
);
assert.equal(result.toggleEntries.ok, true, result.toggleEntries.message);
assert.deepEqual(
  result.toggleEntries.record.entries.map(({ key, condition }) => [key, condition]),
  [
    ["tasks", { toggle: "withDueDate" }],
    ["page", { toggle: "withDueDate" }],
  ],
);
assert.equal(result.presenceMember.ok, true, result.presenceMember.message);
assert.deepEqual(result.presenceMember.record.entries[0].entry.fills.assigneeCollection, {
  $recipe: "param",
  param: "assignees",
  fill: "literal",
});
// firstSet records its values in order, each read as its place allows.
assert.equal(result.firstSet.ok, true, result.firstSet.message);
assert.deepEqual(result.firstSet.record.entries[1].entry.placement.routePath, {
  $recipe: "first-set",
  values: [
    { $recipe: "param", param: "listPath" },
    { $recipe: "when", condition: { toggle: "withDueDate" }, value: "/due/:id" },
    { $recipe: "path", parts: ["/", { $recipe: "param", param: "area" }, "/:id"] },
  ],
});
cases += 1;

// A literal slot's value keeps the values expansion computes inside it, and a child list's item its
// toggle: expansion leaves out an array item or a child while its condition is false.
assert.equal(result.literalHoles.ok, true, result.literalHoles.message);
const detail = result.literalHoles.record.entries[1].entry.fills.detail.fills;
assert.deepEqual(detail.fields, {
  kind: "literal",
  value: [
    {
      key: "title",
      header: { $recipe: "first-set", values: [{ $recipe: "param", param: "label" }, "Title"] },
    },
    {
      $recipe: "when",
      condition: { toggle: "withDueDate" },
      value: { key: "dueDate", header: "Due" },
    },
  ],
});
assert.deepEqual(detail.actions, {
  kind: "child-list",
  items: [
    {
      $recipe: "when",
      condition: { toggle: "withDueDate" },
      value: {
        template: { library: "EditRecordAction" },
        fills: { rowId: { kind: "scope-binding", name: "rowId" } },
      },
    },
  ],
});
cases += 1;

// 4b. withField adds its fields in order; a singularOf parameter and related lists are recorded.
assert.equal(result.pair.ok, true, result.pair.message);
assert.deepEqual(result.pair.record.params.leftField, { kind: "text", singularOf: "left" });
assert.deepEqual(result.pair.record.entries[0].relatedLists, {
  except: "rightField",
  headings: "other",
});
assert.deepEqual(result.pair.record.entries[0].entry.params.fields, {
  $recipe: "with-field",
  fields: "fields",
  added: ["left", "right"].map((side) => ({
    name: { $recipe: "param", param: `${side}Field` },
    type: "relationship",
    collection: { $recipe: "param", param: side },
    required: true,
  })),
});
cases += 1;

// 5. A recipe that adds to the area of a collection parameter; no recipe writes an empty table.
assert.equal(result.ofArea.ok, true, result.ofArea.message);
assert.deepEqual(result.ofArea.record.area, { of: "host" });
assert.match(
  result.empty,
  /export const LIBRARY_RECIPE_RECORDS = deepFreeze<readonly LibraryRecipeRecordV1\[\]>\(\[\]\);/u,
);
assert.equal(result.stubs.filled.ok, true, result.stubs.filled.message);
assert.deepEqual(result.stubs.filled.record.entries[0].entry.template, { library: "Starter" });
assert.deepEqual(result.stubs.filled.record.entries[0].entry.fills, {
  title: { kind: "literal", value: "Open tasks" },
});
assert.equal(result.stubs.held.ok, false);
assert.match(
  result.stubs.held.message,
  /^fixture\.ts: params\.targetDetail: holds names the stub Starter, which writes no instance record$/u,
);
cases += 1;

console.log(`gen-recipe-tables.test: ${cases} cases passed`);
